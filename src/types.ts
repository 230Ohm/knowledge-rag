export type SqlValue = string | number | null;
export interface Statement {
  bind(...values: SqlValue[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}
export interface Database {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<unknown[]>;
}
export interface Env {
  DB: Database;
  AI: { run(model: string, input: object): Promise<unknown> };
  LOCAL_MODE?: boolean;
  ASSETS: { fetch(request: Request): Promise<Response> };
  JOBS: { create(options: { id: string; params: Job }): Promise<unknown> };
  OWNER_KEY?: string;
  AGENT_KEY?: string;
  NOTION_TOKEN?: string;
  NOTION_ROOT?: string;
  SYNTHETIC_SOURCE?: string;
  ENABLE_ASK?: string;
  FREE_ACCOUNT_CONFIRMED?: string;
  ENABLE_AUTO_PROMOTION?: string;
}
export type Job =
  | { type: "sync"; id: string; source: "notion" | "synthetic" }
  | { type: "evaluate"; id: string };

export interface Passage {
  id: string;
  source: string;
  snapshot: string;
  page_id: string;
  block_id: string;
  part: number;
  version: string;
  title: string;
  heading: string;
  url: string;
  body: string;
  digest: string;
}
export interface Evidence {
  id: string;
  source: string;
  document: string;
  version: string;
  locator: string;
  title: string;
  section: string;
  url: string;
  excerpt: string;
}
export interface RetrievalConfig {
  title: number;
  heading: number;
  depth: number;
  expand: boolean;
}
export interface PassageSource {
  verify(passages: Passage[]): Promise<Passage[]>;
}
export const SOURCE_IDS = ["notion", "synthetic", "synthetic-notes", "local-notes"] as const;

export class Problem extends Error {
  constructor(public status: number, public code: string, public retryAfter?: number) {
    super(code);
  }
}
