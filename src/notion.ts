import { Problem, type Env, type Passage, type PassageSource } from "./types.ts";
import { insertion } from "./synthetic.ts";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const textTypes = new Set([
  "paragraph", "heading_1", "heading_2", "heading_3", "bulleted_list_item",
  "numbered_list_item", "to_do", "toggle", "code", "quote", "callout", "equation", "table_row",
]);
const containers = new Set([
  "paragraph", "heading_1", "heading_2", "heading_3", "bulleted_list_item",
  "numbered_list_item", "to_do", "toggle", "callout", "quote", "column_list", "column", "table",
]);
type Parent = { type: string; page_id?: string; block_id?: string };
type Page = {
  id: string; url: string; parent: Parent; last_edited_time: string;
  in_trash?: boolean;
  properties: Record<string, { type: string; title?: RichText[] }>;
};
type RichText = { plain_text?: string; text?: { content?: string } };
type BlockData = { rich_text?: RichText[]; expression?: string; cells?: RichText[][] };
type Block = {
  id: string; type: string; parent: Parent; has_children: boolean;
  in_trash?: boolean;
} & Record<string, unknown>;
type Listing = { results: Block[]; has_more: boolean; next_cursor: string | null };
type Task = { page: Page; container: string; heading: string; cursor?: string };
type Run = {
  id: string; state: string; pending: string; seen: string;
  step: number; pages: number; skipped: number; updated_at: number;
};

export async function hashText(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function rich(items: RichText[] = []) {
  return items.map(item => item.plain_text ?? item.text?.content ?? "").join("");
}

export function normalizeBlock(block: Block): string {
  if (!textTypes.has(block.type)) return "";
  const data = block[block.type] as BlockData | undefined;
  const text = data?.expression ?? (data?.cells ? data.cells.map(rich).join(" | ") : rich(data?.rich_text));
  return text.replace(/\r\n?/g, "\n").trim();
}

function pageTitle(page: Page) {
  const title = Object.values(page.properties ?? {}).find(property => property.type === "title");
  return rich(title?.title) || "Untitled";
}

function canonicalLink(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" || !["www.notion.so", "notion.so", "app.notion.com"].includes(url.hostname)) {
    throw new Problem(502, "notion_url_unrecognized");
  }
  return url.href;
}

export function notionEnabled(env: Env) {
  return Boolean(env.NOTION_TOKEN && env.NOTION_ROOT && uuid.test(env.NOTION_ROOT));
}

export class NotionClient implements PassageSource {
  readonly root: string;
  private calls = 0;
  private memo = new Map<string, Promise<unknown>>();

  constructor(private env: Env, private request: typeof fetch = fetch, private maximum = 30) {
    if (!notionEnabled(env)) throw new Problem(503, "notion_unconfigured");
    this.root = env.NOTION_ROOT!.toLowerCase();
  }

  private async read<T>(path: string): Promise<T> {
    const prior = this.memo.get(path);
    if (prior) return prior as Promise<T>;
    if (++this.calls > this.maximum) throw new Problem(503, "verification_budget");
    const result = this.request("https://api.notion.com/v1/" + path, {
      headers: {
        Authorization: "Bearer " + this.env.NOTION_TOKEN,
        "Notion-Version": "2026-12-01",
      },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    }).then(async response => {
      if (!response.ok) {
        if (response.status === 429 || response.status === 529) {
          const wait = Number(response.headers.get("retry-after")) || 2;
          throw new Problem(429, "notion_rate_limited", Math.min(wait, 120));
        }
        if ([401, 403, 404].includes(response.status)) throw new Problem(403, "notion_access_unavailable");
        throw new Problem(503, "notion_unavailable");
      }
      return response.json() as Promise<T>;
    });
    this.memo.set(path, result);
    return result;
  }

  private page(id: string) {
    if (!uuid.test(id)) throw new Problem(502, "notion_invalid_id");
    return this.read<Page>("pages/" + id);
  }

  private block(id: string) {
    if (!uuid.test(id)) throw new Problem(502, "notion_invalid_id");
    return this.read<Block>("blocks/" + id);
  }

  async rootPage() {
    const root = await this.page(this.root);
    if (root.in_trash) throw new Problem(403, "notion_root_trashed");
    return root;
  }

  private parentId(parent: Parent): string | undefined {
    return parent.type === "page_id" ? parent.page_id : parent.type === "block_id" ? parent.block_id : undefined;
  }

  private async within(parent: Parent, target: string) {
    for (let depth = 0; depth < 8; depth += 1) {
      const id = this.parentId(parent);
      if (!id) return false;
      if (id === target && parent.type === "page_id") return true;
      const current = parent.type === "page_id" ? await this.page(id) : await this.block(id);
      if (current.in_trash || ("type" in current && current.type === "synced_block")) return false;
      parent = current.parent;
    }
    return false;
  }

  async traverse(task: Task) {
    const page = await this.page(task.page.id);
    if (
      page.in_trash ||
      (page.id !== this.root && !await this.within(page.parent, this.root)) ||
      (task.container !== page.id && !await this.within((await this.block(task.container)).parent, page.id))
    ) throw new Problem(409, "notion_scope_changed");
    const url = "blocks/" + task.container + "/children?page_size=10" +
      (task.cursor ? "&start_cursor=" + encodeURIComponent(task.cursor) : "");
    return this.read<Listing>(url);
  }

  async child(id: string) {
    const page = await this.page(id);
    return !page.in_trash && await this.within(page.parent, this.root) ? page : null;
  }

  async verify(passages: Passage[]): Promise<Passage[]> {
    try { await this.rootPage(); } catch { return []; }
    const verified: Passage[] = [];
    const blockHashes = new Map<string, string>();
    for (const row of passages) {
      try {
        const [page, block] = await Promise.all([this.page(row.page_id), this.block(row.block_id)]);
        if (page.in_trash || block.in_trash ||
            page.last_edited_time !== row.version ||
            (page.id !== this.root && !await this.within(page.parent, this.root)) ||
            !await this.within(block.parent, page.id)) continue;
        let digest = blockHashes.get(block.id);
        if (digest === undefined) {
          digest = await hashText(normalizeBlock(block));
          blockHashes.set(block.id, digest);
        }
        if (digest === row.digest && canonicalLink(page.url) === row.url) verified.push(row);
      } catch {
        // A transient upstream error is not authorization to disclose a cached excerpt.
      }
    }
    return verified;
  }
}

function chunks(text: string) {
  const pieces: string[] = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + 1800, text.length);
    if (end < text.length) {
      const newline = text.lastIndexOf("\n", end);
      if (newline > start + 1000) end = newline + 1;
    }
    pieces.push(text.slice(start, end));
    start = end;
  }
  return pieces;
}

export async function createNotionRun(env: Env, id: string) {
  const root = await new NotionClient(env).rootPage();
  const initial: Task = { page: root, container: root.id, heading: "" };
  return env.DB.prepare(`
    INSERT INTO sync_runs(id,source,state,pending,seen,updated_at)
    VALUES (?,'notion','running',?,?,?)
  `).bind(id, JSON.stringify([initial]), JSON.stringify([root.id]), Date.now()).run();
}

export async function syncStep(env: Env, id: string, sequence: number, request: typeof fetch = fetch) {
  const run = await env.DB.prepare("SELECT * FROM sync_runs WHERE id=?").bind(id).first<Run>();
  if (!run) throw new Problem(404, "sync_missing");
  if (run.state === "completed") return { done: true };
  if (run.state !== "running") throw new Problem(409, "sync_not_running");
  if (run.step > sequence) return { done: false };
  if (run.step !== sequence) throw new Problem(409, "sync_cursor_mismatch");
  const pending: Task[] = JSON.parse(run.pending);
  const seen = new Set<string>(JSON.parse(run.seen));
  const client = new NotionClient(env, request);
  const task = pending.shift();
  if (!task) {
    await client.rootPage();
    await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO sources VALUES ('notion',?) ON CONFLICT(id) DO UPDATE SET active_snapshot=excluded.active_snapshot
      `).bind(id),
      env.DB.prepare("UPDATE sync_runs SET state='completed', updated_at=? WHERE id=?").bind(Date.now(), id),
    ]);
    return { done: true };
  }
  const listing = await client.traverse(task);
  let skipped = run.skipped;
  let heading = task.heading;
  const rows: Passage[] = [];
  for (const block of listing.results) {
    if (block.in_trash) continue;
    if (block.type === "child_page") {
      if (!seen.has(block.id)) {
        const page = await client.child(block.id);
        if (page) {
          seen.add(block.id);
          pending.push({ page, container: page.id, heading: "" });
        } else skipped += 1;
      }
      continue;
    }
    const text = normalizeBlock(block);
    if (block.type.startsWith("heading_")) heading = text.slice(0, 160);
    if (text.length > 36000) throw new Problem(422, "notion_block_too_large");
    if (text) {
      const digest = await hashText(text);
      chunks(text).forEach((body, part) => rows.push({
        id: [id, block.id, part].join(":"), source: "notion", snapshot: id,
        page_id: task.page.id, block_id: block.id, part, version: task.page.last_edited_time,
        title: pageTitle(task.page).slice(0, 200), heading, url: canonicalLink(task.page.url), body, digest,
      }));
    } else if (!textTypes.has(block.type) && !containers.has(block.type) && block.type !== "divider") skipped += 1;
    if (block.has_children && containers.has(block.type)) {
      pending.push({ page: task.page, container: block.id, heading });
    }
  }
  if (listing.has_more) {
    if (!listing.next_cursor) throw new Problem(502, "notion_cursor_missing");
    pending.unshift({ ...task, heading, cursor: listing.next_cursor });
  }
  if (pending.length > 400 || seen.size > 250 || rows.length > 75) throw new Problem(422, "sync_scope_too_large");
  await env.DB.batch([
    ...rows.map(row => insertion(env, row)),
    env.DB.prepare("UPDATE sync_runs SET pending=?,seen=?,pages=?,skipped=?,step=step+1,updated_at=? WHERE id=?")
      .bind(JSON.stringify(pending), JSON.stringify([...seen]), seen.size, skipped, Date.now(), id),
  ]);
  return { done: false };
}

export async function purgeSuperseded(env: Env) {
  // Bound each transaction and protect both the active and any in-flight snapshot.
  const result = await env.DB.prepare(`
    DELETE FROM passages WHERE id IN (
      SELECT id FROM passages WHERE source='notion'
      AND snapshot NOT IN (SELECT COALESCE(active_snapshot,'') FROM sources WHERE id='notion')
      AND snapshot NOT IN (SELECT id FROM sync_runs WHERE source='notion' AND state='running')
      LIMIT 100
    ) RETURNING id
  `).all<{ id: string }>();
  return result.results.length;
}
