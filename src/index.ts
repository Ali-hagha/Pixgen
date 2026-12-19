#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { type CliParseResult, formatCliHelp, parseCliArgs, parseToolProfile } from "./cli.js";
import { runExport } from "./cli-export.js";
import { createPixgenServer } from "./server.js";
import { PIXGEN_VERSION } from "./version.js";
import { Workspace } from "./workspace.js";

async function main() {
  let parsed: CliParseResult;
  try {
    parsed = parseCliArgs(process.argv.slice(2));
    if (parsed.action === "run" && !parsed.tools && process.env.PIXGEN_TOOLS) {
      parsed.tools = parseToolProfile(process.env.PIXGEN_TOOLS.trim(), "PIXGEN_TOOLS");
    }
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

  if (parsed.action === "export") {
    try {
      process.exitCode = await runExport(parsed);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
    return;
  }

  const ws = Workspace.discover(process.cwd(), process.env, {
    root: parsed.root,
    strictRoot: parsed.strictRoot,
    allowAnyPath: parsed.allowAnyPath,
  });
  const server = createPixgenServer(ws, { tools: parsed.tools });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("Fatal error starting pixgen MCP server:", err);
  process.exit(1);
});
