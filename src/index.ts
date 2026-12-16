#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { formatCliHelp, parseCliArgs } from "./cli.js";
import { createPixgenServer } from "./server.js";
import { PIXGEN_VERSION } from "./version.js";
import { Workspace } from "./workspace.js";

async function main() {
  let parsed;
  try {
    parsed = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  if (parsed.action === "help") {
    console.log(formatCliHelp());
    return;
  }
  if (parsed.action === "version") {
    console.log(`pixgen ${PIXGEN_VERSION}`);
    return;
  }

  const ws = Workspace.discover(process.cwd(), process.env, {
    root: parsed.root,
    strictRoot: parsed.strictRoot,
  });
  const server = createPixgenServer(ws);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("Fatal error starting pixgen MCP server:", err);
  process.exit(1);
});
