import { NotionClient, notionEnabled } from "./notion.ts";
import { SOURCE_IDS, type Env, type Evidence, type Passage, type RetrievalConfig } from "./types.ts";

export const baseline: RetrievalConfig = { title: 4, heading: 2, depth: 5, expand: false };

const synonyms: Record<string, string> = {
  retry: "idempotency", idempotency: "retry", deadline: "timeout", timeout: "deadline",
  frequency: "cutoff", cutoff: "frequency", gain: "interest", interest: "compounding",
  shutdown: "cleanup", ownership: "lifetime", lifetime: "ownership", mutation: "mutable",
};
const stop = new Set(("what which when where how who does did is are it a an the to for of on in from and or " +
  "with about at as be can could would should if this that tell me show we explain difference between").split(" "));

export function queryExpression(query: string, expand = false): string {
  const tokens = [...new Set((query.toLowerCase().match(/[\p{L}\p{N}]{2,30}/gu) ?? [])
    .filter(word => !stop.has(word)))].slice(0, 10);
  if (expand) {
    for (const word of [...tokens]) if (synonyms[word] && !tokens.includes(synonyms[word])) tokens.push(synonyms[word]);
  }
  return tokens.slice(0, 16).map(term => '"' + term + '"').join(" OR ");
}

export function validConfig(value: unknown): value is RetrievalConfig {
  if (!value || typeof value !== "object") return false;
  const c = value as Partial<RetrievalConfig>;
  return Object.keys(c).length === 4 &&
    typeof c.title === "number" && Number.isInteger(c.title) && c.title >= 1 && c.title <= 8 &&
    typeof c.heading === "number" && Number.isInteger(c.heading) && c.heading >= 1 && c.heading <= 6 &&
    typeof c.depth === "number" && Number.isInteger(c.depth) && c.depth >= 3 && c.depth <= 8 &&
    typeof c.expand === "boolean";
}

export async function activeConfig(env: Env) {
  const row = await env.DB.prepare(`
    SELECT c.id,c.config FROM retrieval_configs c JOIN retrieval_state s ON s.active=c.id WHERE s.singleton=1
  `).first<{ id: string; config: string }>();
  const config: unknown = row ? JSON.parse(row.config) : undefined;
  return { id: row?.id ?? "baseline", config: validConfig(config) ? config : baseline };
}

export function sourceScope(env: Env, requested?: string[]) {
  const allowed = SOURCE_IDS.filter(source => source === "notion" ? !env.LOCAL_MODE && notionEnabled(env)
    : source === "local-notes" ? env.LOCAL_MODE === true
    : env.SYNTHETIC_SOURCE === "true");
  return allowed.filter(source => requested === undefined || requested.includes(source));
}

export async function ranked(env: Env, query: string, scope: string[], config: RetrievalConfig, corpus = false) {
  if (!scope.length) return [];
  const inScope = scope.map(() => "?").join(",");
  if (corpus) {
    return (await env.DB.prepare(`
      SELECT p.* FROM passages p JOIN sources s ON s.id=p.source AND s.active_snapshot=p.snapshot
      WHERE p.source IN (${inScope}) ORDER BY p.id LIMIT 18
    `).bind(...scope).all<Passage>()).results;
  }
  const match = queryExpression(query, config.expand);
  if (!match) return [];
  return (await env.DB.prepare(`
    SELECT p.* FROM passage_fts JOIN passages p ON p.rowid=passage_fts.rowid
    JOIN sources s ON s.id=p.source AND s.active_snapshot=p.snapshot
    WHERE p.source IN (${inScope}) AND passage_fts MATCH ?
    ORDER BY bm25(passage_fts,?,?,1),p.id LIMIT ?
  `).bind(...scope, match, config.title, config.heading, config.depth).all<Passage>()).results;
}

export const toEvidence = (row: Passage): Evidence => ({
  id: row.id, source: row.source, document: row.page_id, version: row.version, locator: row.block_id,
  title: row.title, section: row.heading, url: row.url, excerpt: row.body,
});

export class Retrieval {
  private notion?: NotionClient;
  constructor(private env: Env, private request: typeof fetch = fetch) {}

  async search(query: string, scope: string[], config: RetrievalConfig) {
    const rows = await ranked(this.env, query, scope, config);
    const notionRows = rows.filter(row => row.source === "notion");
    if (notionRows.length && !this.notion) this.notion = new NotionClient(this.env, this.request);
    const verified = new Set((await this.notion?.verify(notionRows) ?? []).map(row => row.id));
    const evidence = rows.filter(row => row.source !== "notion" || verified.has(row.id)).map(toEvidence);
    return { evidence, withheld: rows.length - evidence.length };
  }
}
