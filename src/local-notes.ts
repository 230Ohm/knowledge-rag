import { hashText } from "./notion.ts";
import { insertion } from "./synthetic.ts";
import { Problem, type Env, type Passage } from "./types.ts";

export async function importNote(env: Env, name: unknown, input: unknown) {
  if (!env.LOCAL_MODE || typeof name !== "string" || name.length > 150 ||
      !/^[^/\\\x00-\x1f]+\.(md|txt)$/i.test(name) || typeof input !== "string") {
    throw new Problem(400, "invalid_note");
  }
  const text = input.replace(/\r\n?/g, "\n").trim();
  if (!text || new TextEncoder().encode(text).length > 48_000) {
    throw new Problem(400, "invalid_note");
  }
  const title = name.replace(/\.(md|txt)$/i, "");
  const page = await hashText(name.toLowerCase());
  const version = await hashText(text);
  const known = await env.DB.prepare("SELECT count(DISTINCT page_id) AS total FROM passages WHERE source='local-notes'")
    .first<{ total: number }>();
  if ((known?.total ?? 0) >= 50 &&
      !await env.DB.prepare("SELECT id FROM passages WHERE source='local-notes' AND page_id=? LIMIT 1").bind(page).first()) {
    throw new Problem(413, "local_note_limit");
  }

  const passages: Omit<Passage, "digest">[] = [];
  let section = title;
  let pending: string[] = [];
  let code = false;
  const flush = () => {
    const content = pending.join("\n").trim();
    pending = [];
    for (let offset = 0; offset < content.length;) {
      let end = Math.min(offset + 1600, content.length);
      if (end < content.length) {
        const boundary = content.lastIndexOf("\n", end);
        if (boundary > offset + 800) end = boundary + 1;
      }
      const part = passages.length;
      passages.push({
        id: "local:" + page + ":" + part, source: "local-notes", snapshot: "local",
        page_id: page, block_id: String(part), part, version, title, heading: section,
        url: "/local-sources/" + page + "/" + part, body: content.slice(offset, end),
      });
      offset = end;
    }
  };

  for (const line of text.split("\n")) {
    if (/^\s*```/.test(line)) code = !code;
    const heading = code ? null : /^#{1,6}\s+(.+)$/.exec(line);
    if (heading) {
      flush();
      section = heading[1].slice(0, 160);
    }
    pending.push(line);
  }
  flush();

  if (passages.length > 100) throw new Problem(413, "local_note_has_too_many_sections");
  await env.DB.batch([
    env.DB.prepare("DELETE FROM passages WHERE source='local-notes' AND page_id=?").bind(page),
    ...passages.map(item => insertion(env, { ...item, digest: version })),
    env.DB.prepare("INSERT INTO sources VALUES ('local-notes','local') ON CONFLICT(id) DO NOTHING"),
  ]);
  return { title, excerpts: passages.length, storage: "memory" };
}

export async function readLocalSource(env: Env, path: string) {
  const match = /^\/local-sources\/([0-9a-f]{64})\/(\d{1,3})$/.exec(path);
  if (!match) throw new Problem(404, "local_source_missing");
  const item = await env.DB.prepare(`
    SELECT title, heading, body AS excerpt FROM passages WHERE source='local-notes' AND page_id=? AND part=?
  `).bind(match[1], Number(match[2])).first<{ title: string; heading: string; excerpt: string }>();
  if (!item) throw new Problem(404, "local_source_missing");
  return item;
}
