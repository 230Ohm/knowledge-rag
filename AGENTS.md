# Local credentials

Use `.env.example` for configuration discovery. Leave the contents of `.env`, `.env.*` secret variants, and `.dev.vars` files out of assistant context, tool output, and logs. Verify key handling with synthetic test keys, file permissions, and Git ignore checks. Keep the owner credential in the server process. Codex MCP clients use the separate read-only credential.
