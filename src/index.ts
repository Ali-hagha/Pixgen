#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createPixgenServer } from "./server.js";

async function main() {
  const server = createPixgenServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("Fatal error starting pixgen MCP server:", err);
  process.exit(1);
});
