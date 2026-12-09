import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { openLocalDatabase } from "./database.mjs";
import { handle } from "../dist/http.js";
import { seedSynthetic } from "../dist/synthetic.js";

const paths = new Map([
  ["/", ["index.html", "text/html"]],
  ["/style.css", ["style.css", "text/css"]],
  ["/app.js", ["app.js", "text/javascript"]],
]);

const disabled = async () => { throw new Error("Operation requires a separately configured hosted runtime"); };

export async function startLocal({ port = 8787, ownerKey = randomBytes(32).toString("hex"),
    agentKey = randomBytes(32).toString("hex"), samples = true } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid server port.");
  if (![ownerKey, agentKey].every(key => /^[0-9a-f]{64}$/i.test(key)) || ownerKey === agentKey) {
    throw new Error("Use two different 64-character hexadecimal keys.");
  }
  const DB = openLocalDatabase();
  const env = {
    LOCAL_MODE: true, OWNER_KEY: ownerKey, AGENT_KEY: agentKey, DB,
    SYNTHETIC_SOURCE: String(samples), ENABLE_ASK: "false", ENABLE_AUTO_PROMOTION: "false",
    FREE_ACCOUNT_CONFIRMED: "false", AI: { run: disabled }, JOBS: { create: disabled },
    ASSETS: {
      async fetch(request) {
        const asset = paths.get(new URL(request.url).pathname);
        if (!asset) return new Response(null, { status: 404 });
        const [file, contentType] = asset;
        return new Response(await readFile(new URL("../public/" + file, import.meta.url)), {
          headers: { "Content-Type": contentType + "; charset=utf-8" },
        });
      },
    },
  };
  try {
    if (samples) await seedSynthetic(env);
    const server = createServer(async (incoming, outgoing) => {
      const authority = "127.0.0.1:" + server.address().port;
      // Restrict accepted hostnames to prevent DNS rebinding into a localhost service.
      if (incoming.headers.host !== authority || !incoming.url?.startsWith("/") || incoming.url.startsWith("//")) {
        outgoing.writeHead(400, { "Cache-Control": "no-store" }).end();
        return;
      }
      try {
        const request = new Request("http://" + authority + incoming.url, {
          method: incoming.method, headers: incoming.headers,
          ...(incoming.method === "GET" || incoming.method === "HEAD"
            ? {} : { body: Readable.toWeb(incoming), duplex: "half" }),
        });
        const response = await handle(request, env);
        outgoing.writeHead(response.status, Object.fromEntries(response.headers));
        outgoing.end(Buffer.from(await response.arrayBuffer()));
      } catch {
        if (!outgoing.headersSent) outgoing.writeHead(400, { "Cache-Control": "no-store" });
        outgoing.end();
      }
    });
    server.on("close", () => DB.close());
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
    return { server, url: "http://127.0.0.1:" + server.address().port, ownerKey, agentKey };
  } catch (error) {
    DB.close();
    throw error;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    if (!process.env.KNOWLEDGE_RAG_OWNER_KEY || !process.env.KNOWLEDGE_RAG_AGENT_KEY) {
      throw new Error("Set the owner and agent keys in .env first.");
    }
    const local = await startLocal({
      port: process.env.PORT === undefined ? 8787 : Number(process.env.PORT),
      ownerKey: process.env.KNOWLEDGE_RAG_OWNER_KEY,
      agentKey: process.env.KNOWLEDGE_RAG_AGENT_KEY,
      samples: process.env.KNOWLEDGE_RAG_SAMPLES !== "false",
    });
    console.log("Knowledge RAG · " + local.url);
    console.log("Codex MCP endpoint: " + local.url + "/mcp");
    console.log("Imported notes are held in memory until the server stops.");
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => local.server.close());
  } catch (error) {
    console.error("Could not start Knowledge RAG: " + error.message);
    process.exitCode = 1;
  }
}
