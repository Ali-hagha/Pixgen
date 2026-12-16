import { PIXGEN_VERSION } from "./version.js";

export type CliParseResult =
  | { action: "help" }
  | { action: "version" }
  | { action: "run"; root?: string; strictRoot?: boolean };

export function formatCliHelp(): string {
  return [
    `pixgen v${PIXGEN_VERSION} — AI-Agent Pixel Art Studio MCP Server`,
    "",
    "Usage:",
    "  pixgen [options]",
    "",
    "Options:",
    "  --root <dir>     Set the workspace root directory (overrides PIXGEN_ROOT and config)",
    "  --strict-root    Restrict both reads and writes to the workspace root",
    "  -v, --version    Print version and exit",
    "  -h, --help       Show this help message and exit",
    "",
    "Environment:",
    "  PIXGEN_ROOT         Workspace root directory",
    "  PIXGEN_STRICT_ROOT  Set to 1 or true to enforce root containment on reads too",
    "",
    "Config file:",
    '  Place a pixgen.config.json in your project with { "root": ".", "strictRoot": false }.',
    "  Precedence: CLI flags > environment variables > pixgen.config.json.",
  ].join("\n");
}

export function parseCliArgs(argv: string[]): CliParseResult {
  let root: string | undefined;
  let strictRoot: boolean | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      return { action: "help" };
    }
    if (arg === "-v" || arg === "--version") {
      return { action: "version" };
    }
    if (arg === "--strict-root") {
      strictRoot = true;
      continue;
    }
    if (arg === "--root") {
      const next = argv[++i];
      if (!next || next.startsWith("-")) {
        throw new Error("Missing directory argument after --root.");
      }
      root = next;
      continue;
    }
    if (arg.startsWith("--root=")) {
      const value = arg.slice("--root=".length);
      if (!value) {
        throw new Error("Missing directory argument after --root=.");
      }
      root = value;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}. Run pixgen --help for usage.`);
  }

  return { action: "run", root, strictRoot };
}
