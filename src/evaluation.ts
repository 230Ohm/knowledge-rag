import { answerFrom, runModel } from "./agents.ts";
import { dataset, developmentCases, holdoutCases, type Case } from "./benchmark.ts";
import { activeConfig, ranked, toEvidence, validConfig } from "./retrieval.ts";
import { seedSynthetic } from "./synthetic.ts";
import type { Env, RetrievalConfig } from "./types.ts";

const scope = ["synthetic", "synthetic-notes"];
export type RunStep = <T>(name: string, action: () => Promise<T>) => Promise<T>;
type Ranking = { caseId: string; ids: string[]; complete: boolean };

export function recall(cases: Case[], rankings: Ranking[]) {
  const eligible = new Set(cases.filter(test => test.passages.length).map(test => test.id));
  const passed = rankings.filter(item => eligible.has(item.caseId) && item.complete).length;
  return { passed, total: eligible.size };
}

async function rankCase(env: Env, test: Case, config: RetrievalConfig, corpus = false): Promise<Ranking> {
  const rows = (await ranked(env, test.question, scope, config, corpus)).slice(0, corpus ? 18 : 5);
  const ids = rows.map(row => row.id);
  return { caseId: test.id, ids, complete: test.passages.every(id => ids.includes(id)) };
}

export function promotionEligible(before: ReturnType<typeof recall>, after: ReturnType<typeof recall>,
    baseline: number[], candidate: number[], securityPassed: boolean, withinBudget: boolean) {
  return securityPassed && withinBudget && before.total > 0 && before.total === after.total &&
    (after.passed - before.passed) * 100 >= before.total * 5 && baseline.length === candidate.length &&
    candidate.length > 0 && candidate.every((score, i) => score >= baseline[i]);
}

async function gradingCase(env: Env, test: Case, config: RetrievalConfig) {
  const evidence = (await ranked(env, test.question, scope, config)).slice(0, 5).map(toEvidence);
  if (!evidence.length) return test.kind === "missing" ? 1 : 0;
  const review = await answerFrom(env, test.question, evidence, "evaluation");
  const response = await runModel(env, `You are the held-out evaluation grader. Compare the system's reviewed judgments
to the expected result and supplied excerpts. For missing evidence, pass only if no factual answer was presented
as supported. For a conflict, pass only if the disagreement is explicitly represented. For answerable questions,
every required fact must be correct and each factual claim must have citations that actually entail the claim.
Return {"pass":true} or {"pass":false}.`, { question: test.question, kind: test.kind,
    expected: test.expected, review, evidence }, "evaluation") as { pass?: unknown } | null;
  if (typeof response?.pass !== "boolean") throw new Error("invalid_grader_output");
  return response.pass ? 1 : 0;
}

export async function runEvaluation(env: Env, id: string, step: RunStep) {
  await step("seed approved synthetic corpus", () => seedSynthetic(env).then(() => true));
  const current = await step("read baseline", () => activeConfig(env));
  const runStarted = Date.now();
  const dev: Ranking[] = [];
  for (const test of developmentCases) {
    dev.push(await step("development " + test.id, () => rankCase(env, test, current.config)));
  }
  const misses = developmentCases.filter(test => dev.find(result => result.caseId === test.id)?.complete === false);
  const before: Ranking[] = [];
  const full: Ranking[] = [];
  for (const test of holdoutCases) {
    before.push(await step("baseline " + test.id, () => rankCase(env, test, current.config)));
    full.push(await step("full corpus evidence " + test.id, () => rankCase(env, test, current.config, true)));
  }
  const benchmark = recall(holdoutCases, before);
  const metrics = {
    dataset, corpus: "synthetic fixtures", mode: "retrieval metrics and paired answer regression checks",
    baseline: benchmark, fullCorpus: recall(holdoutCases, full), developmentMisses: misses.length,
  };
  if (!misses.length) {
    await save(env, id, "completed", current.id, { ...metrics, outcome: "no_development_recall_gap" });
    return;
  }
  let candidates: RetrievalConfig[];
  try {
    candidates = await step("bounded proposals", async () => {
      const response = await runModel(env, `You tune retrieval. Inspect only the development misses supplied.
Offer at most two distinct variants as {"candidates":[{"title":4,"heading":2,"depth":5,"expand":true}]}.
title is an integer 1–8, heading 1–6, depth 3–8, expand enables a fixed approved synonym list. No other keys.`,
      { current: current.config, misses: misses.map(({ question, passages }) => ({ question, passages })) },
      "evaluation") as { candidates?: unknown[] } | null;
      const unique = new Map<string, RetrievalConfig>();
      for (const item of (Array.isArray(response?.candidates) ? response.candidates : []).slice(0, 2)) {
        if (validConfig(item) && JSON.stringify(item) !== JSON.stringify(current.config)) unique.set(JSON.stringify(item), item);
      }
      return [...unique.values()];
    });
  } catch {
    await save(env, id, "completed", current.id, { ...metrics, outcome: "proposal_unavailable" });
    return;
  }
  const attempts: Array<object> = [];
  for (const [index, candidate] of candidates.entries()) {
    const rankings: Ranking[] = [];
    for (const test of holdoutCases) {
      rankings.push(await step("candidate " + index + " " + test.id, () => rankCase(env, test, candidate)));
    }
    const after = recall(holdoutCases, rankings);
    if ((after.passed - benchmark.passed) * 100 < benchmark.total * 5) {
      attempts.push({ config: candidate, recall: after, outcome: "recall_gate" });
      continue;
    }
    const changed = holdoutCases.filter((_, i) => JSON.stringify(before[i].ids) !== JSON.stringify(rankings[i].ids));
    // Two paired model checks per case, with repeat runs. Too many changes defer rather than bypass evaluation.
    if (!changed.length || changed.length > 4) {
      attempts.push({ config: candidate, recall: after, outcome: "paired_budget_gate", changed: changed.length });
      continue;
    }
    try {
      const originalScores: number[] = [];
      const proposedScores: number[] = [];
      for (const [repeat, test] of [0, 1].flatMap(n => changed.map(c => [n, c] as const))) {
        originalScores.push(await step(`grade baseline ${index} ${repeat} ${test.id}`, () => gradingCase(env, test, current.config)));
        proposedScores.push(await step(`grade candidate ${index} ${repeat} ${test.id}`, () => gradingCase(env, test, candidate)));
      }
      const deploymentVerified = env.ENABLE_AUTO_PROMOTION === "true";
      const withinBudget = Date.now() - runStarted < 8 * 60_000;
      const pass = promotionEligible(benchmark, after, originalScores, proposedScores, deploymentVerified, withinBudget);
      attempts.push({ config: candidate, recall: after, changed: changed.length, originalScores, proposedScores,
        outcome: pass ? "passed" : "promotion_gate" });
      if (pass) {
        const next = id + "-" + index;
        await step("compare and switch active configuration", async () => {
          await env.DB.batch([
            env.DB.prepare("INSERT INTO retrieval_configs VALUES (?,?,?) ON CONFLICT(id) DO NOTHING")
              .bind(next, JSON.stringify(candidate), Date.now()),
            env.DB.prepare("UPDATE retrieval_state SET previous=active,active=? WHERE singleton=1 AND active=? AND automatic=1")
              .bind(next, current.id),
          ]);
          return true;
        });
        const active = await activeConfig(env);
        await save(env, id, "completed", current.id, { ...metrics, attempts,
          outcome: active.id === next ? "promoted" : "configuration_changed" });
        return;
      }
    } catch {
      attempts.push({ config: candidate, recall: after, outcome: "evaluation_inconclusive" });
    }
  }
  await save(env, id, "completed", current.id, { ...metrics, attempts, outcome: "retained_baseline" });
}

export function save(env: Env, id: string, status: string, base: string | null, summary: object) {
  return env.DB.prepare("UPDATE evaluations SET status=?,dataset=?,baseline=?,summary=? WHERE id=?")
    .bind(status, dataset, base, JSON.stringify(summary), id).run();
}

export async function launchEvaluation(env: Env) {
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare("INSERT INTO evaluations(id,status,created_at) VALUES (?,'running',?)").bind(id, Date.now()).run();
  } catch (error) {
    const running = await env.DB.prepare("SELECT id FROM evaluations WHERE status='running'").first<{ id: string }>();
    if (running) return { id: running.id, running: true };
    throw error;
  }
  try { await env.JOBS.create({ id, params: { id, type: "evaluate" } }); }
  catch (error) {
    await save(env, id, "failed", null, { outcome: "workflow_unavailable" });
    throw error;
  }
  return { id, running: false };
}

export async function rollback(env: Env) {
  return env.DB.prepare(`
    UPDATE retrieval_state SET active=previous,previous=NULL,automatic=0
    WHERE singleton=1 AND previous IS NOT NULL RETURNING active
  `).first<{ active: string }>();
}
