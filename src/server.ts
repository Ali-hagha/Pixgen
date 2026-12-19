import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolProfile } from "./cli.js";
import { INSTRUCTIONS, registerPrompts } from "./prompts.js";
import { registerResources } from "./resources.js";
import { registerAnimationTools } from "./tools/animation.js";
import { createToolContext, type ToolContext } from "./tools/context.js";
import { registerDrawTools } from "./tools/draw.js";
import { registerExportTools } from "./tools/export.js";
import { registerPaletteTools } from "./tools/palette.js";
import { registerPreviewTools } from "./tools/preview.js";
import { registerStackTools } from "./tools/stack.js";
import { registerTilesetTools } from "./tools/tileset.js";
import { PIXGEN_VERSION } from "./version.js";
import { Workspace } from "./workspace.js";

/** Tools in the order clients list them, grouped as the docs show them (tools/gen-docs.mjs reads this). */
export const TOOL_GROUPS: ReadonlyArray<{ title: string; register: (ctx: ToolContext) => void }> = [
  { title: "Palettes & Setup", register: registerPaletteTools },
  { title: "Draw & Edit", register: registerDrawTools },
  { title: "Preview & Lint", register: registerPreviewTools },
  { title: "Animation & Layers", register: registerAnimationTools },
  { title: "Sprite Stacks", register: registerStackTools },
  { title: "Tilesets", register: registerTilesetTools },
  { title: "Export & Import", register: registerExportTools },
];

/**
 * The --tools core profile: enough to draw, check, stack and export, for clients where a long tool list costs too much.
 * It covers every tool the server instructions mention, so they stay true.
 */
export const CORE_TOOLS: ReadonlySet<string> = new Set([
  "list_palettes",
  "create_palette",
  "create_sprite",
  "draw",
  "preview",
  "lint_sprite",
  "clone_sprite",
  "undo",
  "create_stack",
  "preview_stack",
  "export_png",
  "export_spritesheet",
]);

/** The server as tool modules see it, registering only the tools in allow. */
function withToolFilter(server: McpServer, allow: ReadonlySet<string>): McpServer {
  return new Proxy(server, {
    get(target, prop, receiver) {
      if (prop === "registerTool") {
        return (name: string, ...rest: unknown[]) =>
          allow.has(name) ? (target.registerTool as (...args: unknown[]) => unknown)(name, ...rest) : undefined;
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Builds the MCP server: the tools of the chosen profile (default full) and every prompt, working inside ws. */
export function createPixgenServer(
  ws: Workspace = Workspace.discover(),
  opts: { tools?: ToolProfile } = {}
): McpServer {
  const server = new McpServer({ name: "pixgen", version: PIXGEN_VERSION }, { instructions: INSTRUCTIONS });
  const tools = opts.tools === "core" ? withToolFilter(server, CORE_TOOLS) : server;
  const ctx = createToolContext(tools, ws);
  for (const group of TOOL_GROUPS) group.register(ctx);
  registerPrompts(server);
  registerResources(server, ws);
  return server;
}
