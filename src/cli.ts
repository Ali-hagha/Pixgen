import { PIXGEN_VERSION } from "./version.js";

export type ToolProfile = "core" | "full" | "animation" | "tileset" | "godot" | "defold";
export const TOOL_PROFILES: readonly ToolProfile[] = ["core", "full", "animation", "tileset", "godot", "defold"];

export function parseToolProfile(value: string, source: string): ToolProfile {
  if ((TOOL_PROFILES as readonly string[]).includes(value)) return value as ToolProfile;
  throw new Error(`${source} must be one of ${TOOL_PROFILES.join(", ")}, got "${value}".`);
}

export type CliParseResult =
  | { action: "help" }
  | { action: "version" }
  | { action: "run"; root?: string; strictRoot?: boolean; allowAnyPath?: boolean; tools?: ToolProfile }
  | { action: "export"; inputs: string[]; out?: string; scale: number; watch: boolean };

export function formatCliHelp(): string {
  return [
    `pixgen v${PIXGEN_VERSION} — AI-Agent Pixel Art Studio MCP Server`,
    "",
    "Usage:",
    "  pixgen [options]                          Run the MCP server (stdio)",
    "  pixgen export <file|dir>... [options]     Export sprite files to PNG (animated: frame strip + GIF)",
    "",
    "Export options:",
    "  --out <dir>         Write here (default: next to each sprite file)",
    "  --scale <n>         Pixel size, 1..16 (default 1)",
    "  --watch             Export again whenever a sprite file changes",
    "",
    "Options:",
    "  --root <dir>        Workspace root (default: the current directory). Writes stay inside it.",
    "  --strict-root       Also refuse reads outside the workspace root",
    "  --allow-any-path    Allow writes anywhere, as before v2.0 (not recommended)",
    "  --tools <profile>   full (default), core, animation, tileset, godot, or defold",
    "  -v, --version       Print version and exit",
    "  -h, --help          Show this help message and exit",
    "",
    "Environment:",
    "  PIXGEN_ROOT            Workspace root directory",
    "  PIXGEN_STRICT_ROOT     Set to 1 or true to enforce root containment on reads too",
    "  PIXGEN_ALLOW_ANY_PATH  Set to 1 or true to allow writes outside the root",
    "  PIXGEN_TOOLS           Tool profile: full, core, animation, tileset, godot, or defold",
    "",
    "Config file:",
    '  Place a pixgen.config.json in your project with { "root": ".", "strictRoot": false, "allowAnyPath": false }.',
    "  Precedence: CLI flags > environment variables > pixgen.config.json.",
  ].join("\n");
}

function parseExportArgs(argv: string[]): CliParseResult {
  const inputs: string[] = [];
  let out: string | undefined;
  let scale = 1;
  let watch = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const value = (flag: string) => {
      const v = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++i];
      if (!v || v.startsWith("-")) throw new Error(`Missing value after ${flag}.`);
      return v;
    };
    if (arg === "-h" || arg === "--help") return { action: "help" };
    if (arg === "--watch") watch = true;
    else if (arg === "--out" || arg.startsWith("--out=")) out = value("--out");
    else if (arg === "--scale" || arg.startsWith("--scale=")) {
      const v = value("--scale");
      scale = Number(v);
      if (!Number.isInteger(scale) || scale < 1 || scale > 16) throw new Error(`--scale must be 1..16, got ${v}.`);
    } else if (arg.startsWith("-")) throw new Error(`Unknown export option: ${arg}. Run pixgen --help for usage.`);
    else inputs.push(arg);
  }
  if (inputs.length === 0) throw new Error("pixgen export needs at least one sprite file or directory.");
  return { action: "export", inputs, out, scale, watch };
}

export function parseCliArgs(argv: string[]): CliParseResult {
  if (argv[0] === "export") return parseExportArgs(argv.slice(1));
  let root: string | undefined;
  let strictRoot: boolean | undefined;
  let allowAnyPath: boolean | undefined;
  let tools: ToolProfile | undefined;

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
    if (arg === "--allow-any-path") {
      allowAnyPath = true;
      continue;
    }
    if (arg === "--tools" || arg.startsWith("--tools=")) {
      const value = arg === "--tools" ? argv[++i] : arg.slice("--tools=".length);
      if (!value || value.startsWith("-")) {
        throw new Error(`Missing profile after --tools (${TOOL_PROFILES.join(", ")}).`);
      }
      tools = parseToolProfile(value, "--tools");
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

  return { action: "run", root, strictRoot, allowAnyPath, tools };
}
