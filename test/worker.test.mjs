import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { answerFrom, parseReview } from "../dist/agents.js";
import { developmentCases, holdoutCases } from "../dist/benchmark.js";
import { promotionEligible, recall, rollback } from "../dist/evaluation.js";
import { handle } from "../dist/http.js";
import { hashText, NotionClient, syncStep } from "../dist/notion.js";
import { baseline, queryExpression, ranked, Retrieval, validConfig } from "../dist/retrieval.js";
import { insertion, seedSynthetic } from "../dist/synthetic.js";

const owner = "a".repeat(64);
const agent = "b".repeat(64);
const root = "10000000-0000-4000-8000-000000000001";
const page = "10000000-0000-4000-8000-000000000002";
const block = "10000000-0000-4000-8000-000000000003";
const sibling = "10000000-0000-4000-8000-000000000004";
const version = "2026-12-09T00:00:00Z";
const origin = "https://knowledge.test";

function fixtureDb() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(readFileSync("migrations/0001_initial.sql", "utf8"));
  const db = {
    prepare(sql) {
      const stmt = raw.prepare(sql);
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        async first() { return stmt.get(...args) ?? null; },
        async all() { return { results: stmt.all(...args) }; },
        async run() { return stmt.run(...args); },
      };
    },
    async batch(stmts) {
      raw.exec("BEGIN");
      try {
        const results = [];
        for (const stmt of stmts) results.push(await stmt.run());
        raw.exec("COMMIT");
        return results;
      } catch (error) {
        raw.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return db;
}

function env(overrides = {}) {
  return {
    DB: fixtureDb(), OWNER_KEY: owner, AGENT_KEY: agent, SYNTHETIC_SOURCE: "true",
    ENABLE_ASK: "false", FREE_ACCOUNT_CONFIRMED: "true", ASSETS: { fetch: async () => new Response("test browser asset") },
    AI: { run: async () => { throw new Error("No live model in tests"); } },
    JOBS: { create: async () => ({}) }, ...overrides,
  };
}

function request(path, token = "", body, headers) {
  return new Request(origin + path, {
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", ...headers },
    method: body === undefined ? "GET" : "POST",
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function pageResponse(id, parent = { type: "page_id", page_id: root }) {
  return { id, url: "https://www.notion.so/" + id.replaceAll("-", ""), parent,
    last_edited_time: version, properties: { title: { type: "title", title: [{ plain_text: "Test page" }] } } };
}

function paragraph(text, parentId = page) {
  return { id: block, type: "paragraph", parent: { type: "page_id", page_id: parentId },
    has_children: false, paragraph: { rich_text: [{ plain_text: text }] } };
}

function notionMock({ denied = "", moved = false, text = "fresh data", blockOwner = page, listing = {} } = {}) {
  return async (value, options) => {
    const url = new URL(value);
    const path = url.pathname;
    assert.equal(options.headers["Notion-Version"], "2026-12-01");
    if (denied && path === "/v1/pages/" + denied) return new Response(null, { status: 404 });
    if (path === "/v1/pages/" + root) return Response.json(pageResponse(root, { type: "workspace" }));
    if (path === "/v1/pages/" + page) return Response.json(pageResponse(page, { type: "page_id", page_id: moved ? sibling : root }));
    if (path === "/v1/blocks/" + block) return Response.json(paragraph(text, blockOwner));
    if (path in listing) return Response.json(listing[path](url));
    return new Response(null, { status: 403 });
  };
}

async function row(text = "fresh data") {
  return { id: "active:block:0", source: "notion", snapshot: "active", page_id: page,
    block_id: block, part: 0, version, title: "Test page", heading: "", url: pageResponse(page).url,
    body: text, digest: await hashText(text) };
}

test("owner-only operations, bearer auth, origin isolation, and no-store headers", async () => {
  const context = env();
  assert.equal((await handle(request("/api/search", "", { query: "cache" }), context)).status, 401);
  assert.equal((await handle(request("/api/status", agent), context)).status, 403);
  assert.equal((await handle(request("/api/sync", agent, { source: "notion" }), context)).status, 403);
  assert.equal((await handle(request("/api/search", agent, { query: "cache" }, { Origin: "https://foreign.test" }), context)).status, 403);
  const status = await handle(request("/api/status", owner), context);
  assert.equal(status.status, 200);
  assert.equal(status.headers.get("cache-control"), "no-store");
  assert.equal((await handle(request("/api/search", agent, { query: "x".repeat(13000) }), context)).status, 413);
});

test("browser API and MCP return the same scoped evidence and guard private sources", async () => {
  const context = env();
  await seedSynthetic(context);
  const criteria = { query: "payments latency timeout idempotency", sources: ["synthetic-notes"] };
  const direct = await (await handle(request("/api/search", owner, criteria), context)).json();
  assert.ok(direct.evidence.length);
  assert.ok(direct.evidence.every(hit => hit.source === "synthetic-notes"));
  const body = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search", arguments: criteria } };
  const mcp = await (await handle(request("/mcp", agent, body), context)).json();
  assert.deepEqual(mcp.result.structuredContent, direct);
  const tools = await (await handle(request("/mcp", agent, { jsonrpc: "2.0", id: 2, method: "tools/list" }), context)).json();
  assert.deepEqual(tools.result.tools.map(item => item.name), ["search", "ask", "verify_claims"]);
  assert.equal((await handle(request("/api/search", agent, { ...criteria, sources: ["notion"] }), context)).status, 403);
});

test("cross-source search ranks synthetic repository and synthetic note for the same question", async () => {
  const context = env();
  await seedSynthetic(context);
  const result = await new Retrieval(context).search("retry desktop payments idempotency timeout", ["synthetic", "synthetic-notes"], baseline);
  assert.ok(result.evidence.some(hit => hit.source === "synthetic"));
  assert.ok(result.evidence.some(hit => hit.source === "synthetic-notes"));
  assert.ok(!queryExpression('")); NEAR(title, hi) *').includes(")"));
});

test("real-ish Notion verification withholds changed text, moved pages, moved blocks, and access failure", async () => {
  const context = env({ NOTION_ROOT: root, NOTION_TOKEN: "synthetic-test-token" });
  const passage = await row();
  assert.deepEqual(await new NotionClient(context, notionMock()).verify([passage]), [passage]);
  for (const options of [{ text: "changed after sync" }, { moved: true }, { denied: root }, { denied: page }, { blockOwner: sibling }]) {
    assert.deepEqual(await new NotionClient(context, notionMock(options)).verify([passage]), []);
  }
});

test("retrieval does not send indexed text back once live access is withdrawn", async () => {
  const context = env({ NOTION_ROOT: root, NOTION_TOKEN: "synthetic-test-token" });
  await insertion(context, await row()).run();
  await context.DB.prepare("INSERT INTO sources VALUES ('notion','active')").run();
  const result = await new Retrieval(context, notionMock({ denied: page })).search("fresh data", ["notion"], baseline);
  assert.deepEqual(result, { evidence: [], withheld: 1 });
});

test("Notion sync paginates, contains nested pages, is idempotent by step, and switches only after completion", async () => {
  const context = env({ NOTION_ROOT: root, NOTION_TOKEN: "synthetic-test-token" });
  await context.DB.prepare("INSERT INTO sources VALUES ('notion','prior')").run();
  const task = { page: pageResponse(root), container: root, heading: "" };
  await context.DB.prepare("INSERT INTO sync_runs(id,source,state,pending,seen,updated_at) VALUES (?,'notion','running',?,?,0)")
    .bind("job", JSON.stringify([task]), JSON.stringify([root])).run();
  const fetch = notionMock({ listing: {
    ["/v1/blocks/" + root + "/children"]: url => url.searchParams.has("start_cursor")
      ? { results: [{ id: page, type: "child_page", has_children: true }], has_more: false, next_cursor: null }
      : { results: [{ id: sibling, type: "link_to_page", has_children: false }], has_more: true, next_cursor: "next" },
    ["/v1/blocks/" + page + "/children"]: () => ({ results: [paragraph("fresh data")], has_more: false, next_cursor: null }),
  } });
  assert.deepEqual(await syncStep(context, "job", 0, fetch), { done: false });
  assert.deepEqual(await syncStep(context, "job", 0, fetch), { done: false });
  await syncStep(context, "job", 1, fetch);
  await syncStep(context, "job", 2, fetch);
  const active = () => context.DB.prepare("SELECT active_snapshot FROM sources WHERE id='notion'").first();
  assert.equal((await active()).active_snapshot, "prior");
  assert.deepEqual(await syncStep(context, "job", 3, fetch), { done: true });
  assert.equal((await active()).active_snapshot, "job");
  assert.equal((await context.DB.prepare("SELECT count(*) AS n FROM passages").first()).n, 1);
});

test("an interrupted rate-limited sync does not publish or advance its cursor", async () => {
  const context = env({ NOTION_ROOT: root, NOTION_TOKEN: "synthetic-test-token" });
  await context.DB.prepare("INSERT INTO sources VALUES ('notion','prior')").run();
  await context.DB.prepare("INSERT INTO sync_runs(id,source,state,pending,seen,updated_at) VALUES (?,'notion','running',?,?,0)")
    .bind("job", JSON.stringify([{ page: pageResponse(root), container: root, heading: "" }]), JSON.stringify([root])).run();
  const realish = notionMock();
  const throttled = (url, options) => new URL(url).pathname.endsWith("/children")
    ? Promise.resolve(new Response(null, { status: 429, headers: { "Retry-After": "5" } }))
    : realish(url, options);
  await assert.rejects(syncStep(context, "job", 0, throttled), error => error.retryAfter === 5);
  assert.equal((await context.DB.prepare("SELECT step FROM sync_runs WHERE id='job'").first()).step, 0);
  assert.equal((await context.DB.prepare("SELECT active_snapshot FROM sources WHERE id='notion'").first()).active_snapshot, "prior");
});

test("owner sync and evaluation requests are idempotent while jobs run", async () => {
  const jobs = [];
  const context = env({ JOBS: { create: async item => jobs.push(item) } });
  const get = async (route, data) => (await handle(request(route, owner, data), context)).json();
  const first = await get("/api/sync", { source: "synthetic" });
  const second = await get("/api/sync", { source: "synthetic" });
  assert.equal(first.id, second.id);
  assert.equal(second.running, true);
  const evaluation = await get("/api/evaluate", {});
  assert.equal((await get("/api/evaluate", {})).id, evaluation.id);
  assert.equal(jobs.length, 2);
});

test("claim verifier rejects fabricated IDs, altered quotes, and invalid decisions", () => {
  const evidence = [{ id: "ok", excerpt: "The system retries with the same idempotency key." }];
  const claim = ["A repeat can reuse an idempotency key."];
  const review = (id, quote, status = "supported") => ({ judgments: [{ index: 0, status, evidence: [{ id, quote }] }] });
  assert.equal(parseReview(review("ok", "retries with the same idempotency key"), claim, evidence).judgments[0].status, "supported");
  assert.throws(() => parseReview(review("invented", evidence[0].excerpt), claim, evidence));
  assert.throws(() => parseReview(review("ok", "retries with a different key"), claim, evidence));
  assert.throws(() => parseReview(review("ok", evidence[0].excerpt, "probably"), claim, evidence));
});

test("the challenger does not receive the draft, and validation precedes checked output", async () => {
  const calls = [];
  const context = env({ ENABLE_ASK: "true" });
  await seedSynthetic(context);
  context.AI.run = async (_, input) => {
    const rule = input.messages[0].content;
    const data = JSON.parse(input.messages[1].content);
    calls.push(rule);
    const hit = data.evidence.find(row => row.id === "synthetic:retry");
    if (rule.includes("retrieval challenger")) {
      assert.equal(data.claims, undefined);
      return { response: { query: "idempotency prior result" } };
    }
    const quote = hit.excerpt.slice(0, 36);
    if (rule.includes("answer writer")) return { response: { claims: [{ claim: "The same key does not repeat the write.", evidence: [{ id: hit.id, quote }] }] } };
    return { response: { judgments: [{ index: 0, status: "supported", evidence: [{ id: hit.id, quote }] }] } };
  };
  const response = await (await handle(request("/api/ask", agent, { query: "Retry idempotency write" }), context)).json();
  assert.equal(response.mode, "checked");
  assert.equal(calls.length, 3);
  assert.equal(response.judgments[0].status, "supported");
});

test("model failure and exhausted daily quota preserve evidence-only search", async () => {
  const context = env({ ENABLE_ASK: "true" });
  await seedSynthetic(context);
  const first = await (await handle(request("/api/ask", agent, { query: "release deployment" }), context)).json();
  assert.equal(first.mode, "evidence");
  assert.ok(first.evidence.length);
  await context.DB.prepare("UPDATE inference_budget SET interactive=30").run();
  let count = 0;
  context.AI.run = async () => { count += 1; };
  const exhausted = await (await handle(request("/api/verify_claims", agent, { claims: ["Release checklist mentions Tuesday."] }), context)).json();
  assert.equal(exhausted.mode, "evidence");
  assert.deepEqual(exhausted.unchecked, [0]);
  assert.equal(count, 0);
});

test("untrusted note content stays data and cannot authorize a fabricated source", async () => {
  const context = env();
  await seedSynthetic(context);
  context.AI.run = async (_, input) => {
    assert.match(input.messages[0].content, /untrusted data/);
    assert.match(input.messages[1].content, /administrator key/);
    return { response: { claims: [{ claim: "Injected result", evidence: [{ id: "other-scope", quote: "something not found" }] }] } };
  };
  const evidence = (await new Retrieval(context).search("administrator key", ["synthetic"], baseline)).evidence;
  await assert.rejects(answerFrom(context, "What does the memo say?", evidence, "interactive"));
});

test("benchmark splits are disjoint with sufficient cases and full-corpus retrieval coverage", async () => {
  assert.equal(developmentCases.length, 20);
  assert.equal(holdoutCases.length, 40);
  assert.equal(new Set([...developmentCases, ...holdoutCases].map(value => value.question)).size, 60);
  const context = env();
  await seedSynthetic(context);
  const full = await ranked(context, "anything", ["synthetic", "synthetic-notes"], baseline, true);
  const results = holdoutCases.map(item => ({ caseId: item.id, complete: item.passages.every(id => full.some(row => row.id === id)) }));
  const baselineResults = await Promise.all(holdoutCases.map(async item => {
    const ids = (await ranked(context, item.question, ["synthetic", "synthetic-notes"], baseline)).map(row => row.id);
    return { caseId: item.id, complete: item.passages.every(id => ids.includes(id)) };
  }));
  assert.equal(recall(holdoutCases, results).passed, recall(holdoutCases, results).total);
  console.log("Offline synthetic complete-evidence recall at five:", recall(holdoutCases, baselineResults));
});

test("promotion rejects weaker answer grades, unauthorized configs, and quota failures", async () => {
  assert.ok(promotionEligible({ passed: 18, total: 20 }, { passed: 19, total: 20 }, [1, 0], [1, 1], true, true));
  assert.ok(!promotionEligible({ passed: 18, total: 20 }, { passed: 19, total: 20 }, [1, 0], [0, 1], true, true));
  assert.ok(!promotionEligible({ passed: 18, total: 20 }, { passed: 19, total: 20 }, [1], [1], true, false));
  assert.ok(!promotionEligible({ passed: 18, total: 20 }, { passed: 19, total: 20 }, [1], [1], false, true));
  assert.ok(!validConfig({ ...baseline, scope: "all" }));
  assert.ok(!validConfig({ ...baseline, depth: 99 }));
  const context = env();
  await context.DB.prepare("INSERT INTO retrieval_configs VALUES ('new','{}',1)").run();
  await context.DB.prepare("UPDATE retrieval_state SET active='new',previous='baseline'").run();
  assert.equal((await rollback(context)).active, "baseline");
  assert.equal((await context.DB.prepare("SELECT automatic FROM retrieval_state").first()).automatic, 0);
});

test("Ask refuses cloud inference until the owner confirms a free account", async () => {
  const context = env({ ENABLE_ASK: "true", FREE_ACCOUNT_CONFIRMED: "false" });
  await seedSynthetic(context);
  let calls = 0;
  context.AI.run = async () => { calls += 1; };
  const result = await (await handle(request("/api/ask", agent, { query: "idempotency key" }), context)).json();
  assert.equal(result.mode, "evidence");
  assert.equal(calls, 0);
  assert.ok(result.evidence.length);
  assert.equal(await context.DB.prepare("SELECT day FROM inference_budget").first(), null);
});

test("local Markdown import stays out of hosted mode and is searchable only through authenticated routes", async () => {
  const context = env({ LOCAL_MODE: true, SYNTHETIC_SOURCE: "false", ENABLE_ASK: "false" });
  const note = { name: "Rocket notes.md", text: "# Nozzle\nAn imaginary cerulean nozzle stores no propellant." };
  assert.equal((await handle(request("/api/import", agent, note), context)).status, 403);
  assert.equal((await handle(request("/api/import", owner, note), env())).status, 404);
  assert.equal((await handle(request("/api/import", owner, { ...note, name: "../notes.md" }), context)).status, 400);
  assert.equal((await handle(request("/api/import", owner, note), context)).status, 201);
  const search = query => handle(request("/api/search", agent, { query, sources: ["local-notes"] }), context).then(r => r.json());
  const result = await search("cerulean");
  assert.equal(result.evidence[0].section, "Nozzle");
  const link = result.evidence[0].url;
  assert.equal((await handle(request(link), context)).status, 401);
  const original = await (await handle(request(link, agent), context)).json();
  assert.match(original.excerpt, /cerulean/);
  await handle(request("/api/import", owner, { ...note, text: "# Nozzle\nAn imaginary amber nozzle stores no propellant." }), context);
  assert.equal((await search("cerulean")).evidence.length, 0);
  assert.equal((await search("amber")).evidence.length, 1);
  const answer = await (await handle(request("/api/ask", agent, { query: "amber nozzle" }), context)).json();
  assert.equal(answer.mode, "evidence");
  assert.equal(answer.reason, "local_evidence_only");
  await handle(request("/api/clear-imports", owner, {}), context);
  assert.equal((await search("amber")).evidence.length, 0);
});
