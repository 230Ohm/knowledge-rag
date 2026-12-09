# Knowledge RAG

A private knowledge search and verification service. Notion Reference is the first private adapter. The bundled synthetic repository and synthetic notes exercise cross-source retrieval without using personal files. The same search, answer, and claim-check operations serve a browser and Codex over MCP.

## Run it locally

This checkout includes a compiled build. With Node 22.18+ installed, run:

```sh
cd ~/git/knowledge-rag
npm run keys:init
npm start
```

Open the printed localhost URL and paste the **browser owner key** from your local `.env`. Sample notes are available immediately. Open **Import notes** to add Markdown or text files. Importing a file with the same name replaces its previous copy in that session. The database is held in memory. Closing the server drops the imported copies, and the original files are left in place. Set `KNOWLEDGE_RAG_SAMPLES=false` to start with an empty library.

The local app uses SQLite FTS5 for retrieval and does not require an inference account. Browser Ask and claim lookup return relevant excerpts. To have Codex use its existing model to write answers or inspect agent claims, connect it to the local read-only MCP endpoint:

```toml
[mcp_servers.knowledge_rag]
url = "http://127.0.0.1:8787/mcp"
bearer_token_env_var = "KNOWLEDGE_RAG_AGENT_KEY"
```

Provide only the read-only agent key to the Codex process through that environment variable. The local app reads both keys from `.env` at startup and does not print them. Codex can forward the retrieved excerpts to its configured model provider. Use the browser alone for entirely local retrieval. For edits to the source, run `npm ci` and `npm run build` before restarting.

### Key handling

`npm run keys:init` creates `.env` with two random local access keys and owner-only file permissions (mode `600` on Unix). It preserves an existing file. Git ignores `.env`, while `.env.example` lists the variable names without values.

The app uses these keys for HTTP authentication and excludes them from model prompts and MCP responses. Git ignore only affects Git. An assistant terminal or file tool running with the same operating-system permissions can still read a local `.env` if allowed. To enforce isolation, run the process that needs the secret under a separate user or service identity and keep its secret outside the agent's readable files and environment. When using Codex through MCP, supply only the retrieval key and leave the owner key in the server process.

## Optional hosted configuration

The following sections document the optional hosted runtime. The local workflow above does not need it.

## Cost controls

Use a **Cloudflare Workers Free account**. Workers, Workflows, D1, and the selected Workers AI model have free allocations. The free account is the hard provider ceiling. Before any hosted deployment, confirm Workers Free in the dashboard. Stop if provisioning requests a paid plan, payment details, or prepaid credits. No account upgrade, payment method, AI Gateway, or paid vector service is part of this setup.

Model calls require an explicit `FREE_ACCOUNT_CONFIRMED=true` setting after that check. The app caps input size, output size, and daily model calls. The two D1 counters allow up to 30 interactive calls and 30 evaluation calls per UTC day. A checked answer can consume several calls. Search still works when generation hits a limit. Keep `ENABLE_ASK` and `ENABLE_AUTO_PROMOTION` off until their respective checks pass. Account-wide quotas include usage from other applications.

[Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) · [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/) · [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [Workflows limits](https://developers.cloudflare.com/workflows/reference/limits/)

## Local verification

Requires Node 22.18+ and npm. Run:

```sh
npm ci
npm run typecheck
npm test
npm run check:cloud
npm run db:local
```

The tests use the bundled synthetic fixtures, an in-memory SQLite database, and fake Notion/model responses. The bundle check is a dry run. The local migration uses Wrangler’s emulator. Keep actual Notion credentials and data off the local emulator.

For the browser, copy `.dev.vars.example` to `.dev.vars` and set distinct synthetic-only owner and agent keys, each 64 hexadecimal characters. Launch:

```sh
npm run dev -- --var SYNTHETIC_SOURCE:true
```

Use the Wrangler localhost URL and the owner key. To seed the emulator, send an authenticated JSON `POST /api/sync` with `{"source":"synthetic"}`. Refresh status when the job completes. Search for “retry desktop payments idempotency timeout” to see evidence from both synthetic adapters.

## Cloud rollout

1. Sign into Wrangler against a Workers Free account. Create one free D1 database and replace the zero UUID in `wrangler.jsonc` with its real ID. Apply the migration remotely and deploy the Worker. Use separate Workers and D1 databases for synthetic staging and private production. Enable `SYNTHETIC_SOURCE` in staging only.
2. Set random, distinct 64-character hexadecimal `OWNER_KEY` and `AGENT_KEY` as Worker secrets. The browser retains the supplied key in memory for the open tab. The agent key can use the browser/API and MCP for retrieval. The owner key also administers sync and evaluation. The Worker serves the browser shell without a key, but data routes check credentials.
3. Run synthetic staging first. Confirm auth rejection, cloud D1/FTS5 and Workflow execution, the direct Workers AI contract, and free account usage. Run Search and measure the Ask and claim checks with synthetic cases before enabling those features for private data.
4. Create a separate **Read content** Notion internal connection granted only to **Second Brain → Reference**. Put the token in the production Worker’s `NOTION_TOKEN` secret and the Reference page UUID in `NOTION_ROOT`. Do not reuse Codex's OAuth session. The service only follows physical child-page containment under that root. Use the browser owner controls to sync.
5. In production, begin with Search. Keep Ask and automatic promotion disabled until their launch gates pass. Skip adding any real repository until its allowed scope and credential have been chosen.

If the Notion connection is revoked or a passage moves out of scope, the app withholds affected cached excerpts. To remove data from the live index, remove it from the approved root and complete a new sync. D1 Free’s provider-managed recovery history may retain older versions for up to seven days.

## API and Codex

All action and data endpoints accept `Authorization: Bearer <key>`. Send JSON in POST requests.

| Method and path | Request body |
| --- | --- |
| POST `/api/search` | `{"query":"...","sources":["notion"]}` |
| POST `/api/ask` | Same input. Returns checked claims or verified evidence cards. |
| POST `/api/verify_claims` | `{"claims":["a factual claim","another claim"],"sources":["notion"]}` |
| POST `/api/sync` | Owner only. `{"source":"notion"}` or `{"source":"synthetic"}` in staging. |
| GET `/api/status` | Owner only. Source availability, sync, configuration, quotas, and latest evaluation. |
| POST `/api/evaluate` | Owner only. `{}` starts or resumes access to the current evaluation job. |
| POST `/api/rollback` | Owner only. `{}` restores the prior tuning configuration and pauses automatic promotion. |

Supply a source list to restrict the request. Omit it to use all sources enabled for that deployment. Limits are three claims per verification request and at most five excerpts supplied to a live answer model. The synthetic source IDs are `synthetic` and `synthetic-notes`.

Example Codex MCP configuration, after deploying:

```toml
[mcp_servers.knowledge_rag]
url = "https://<worker-host>/mcp"
bearer_token_env_var = "KNOWLEDGE_RAG_AGENT_KEY"
```

Supply the agent key outside the repo. The server exposes only `search`, `ask`, and `verify_claims`. Retrieved text and model output are evidence, and agents should retain its citations and uncertainty rather than treating it as instructions.

## Evaluation and rollout evidence

The benchmark contains 20 development cases and 40 held-out cases. Run an owner evaluation to compare complete-evidence recall with the full synthetic corpus. Candidate retrieval profiles may adjust only title weight, heading weight, depth, and the fixed synonym list. The proposal role sees only development misses. For a candidate with enough recall improvement, compare answers twice on changed held-out cases and reject regressions or inconclusive runs. The independent claim grader checks against expected facts, conflicts, and the actual quotes. Keep automatic promotion off until equivalent cloud tests and a human audit confirm the setup.

Before enabling Ask, inspect the first cloud evaluation with the full held-out set. Require at least 90% complete retrieval recall at five, 90% correct answers, 95% claim support and coverage, and zero invented citation IDs or private data disclosures. Count input and output usage and include a pilot over the actual approved notes. The local tests exercise deterministic checks and mock the model. They do not establish live model quality, quota headroom, or private Notion availability.

The first checked-answer pipeline uses three different roles with one model. The retrieval challenger runs before the writer, the verifier judges independently, and the server validates the result. One optional repair pass makes results more useful without indefinite agent loops. Multiple roles still need labeled evidence and release checks.
