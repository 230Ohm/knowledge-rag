import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";

const destination = new URL("../.env", import.meta.url);
const owner = randomBytes(32).toString("hex");
const agent = randomBytes(32).toString("hex");

try {
  writeFileSync(destination, "KNOWLEDGE_RAG_OWNER_KEY=" + owner + "\nKNOWLEDGE_RAG_AGENT_KEY=" + agent + "\n", {
    mode: 0o600, flag: "wx",
  });
  console.log("Created .env with owner and read-only agent keys.");
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  console.log("An existing .env was preserved.");
}
