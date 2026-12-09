import assert from "node:assert/strict";
import { startLocal } from "./serve.mjs";

const app = await startLocal({ port: 0 });
try {
  const home = await fetch(app.url);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Knowledge RAG/);

  const post = async (path, key, body) => fetch(app.url + path, {
    method: "POST",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  assert.equal((await post("/api/search", "", { query: "idempotency" })).status, 401);
  const added = await post("/api/import", app.ownerKey, {
    name: "smoke-test.md", text: "# Local\nA synthetic violet sensor reports temperature.",
  });
  assert.equal(added.status, 201);
  const found = await post("/mcp", app.agentKey, {
    jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "search", arguments: { query: "violet", sources: ["local-notes"] } },
  });
  assert.equal(found.status, 200);
  const value = await found.json();
  assert.match(value.result.structuredContent.evidence[0].excerpt, /violet sensor/);
  const answer = await post("/api/ask", app.agentKey, { query: "violet" });
  assert.equal((await answer.json()).reason, "local_evidence_only");
  console.log("Local HTTP, authenticated import, MCP, and evidence-only Ask passed.");
} finally {
  await new Promise((resolve, reject) => app.server.close(error => error ? reject(error) : resolve()));
}
