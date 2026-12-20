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

const ESSENTIAL_TOOLS = [
  "list_palettes",
  "create_palette",
  "create_sprite",
  "draw",
  "preview",
  "lint_sprite",
  "clone_sprite",
  "undo",
  "export_png",
  "export_spritesheet",
] as const;

const ANIMATION_TOOLS = [
  "edit_frames",
  "edit_layers",
  "preview_animation",
  "export_aseprite",
  "import_aseprite",
] as const;

const TILESET_TOOLS = ["create_tileset", "generate_autotile", "preview_tiling", "export_tileset"] as const;

/**
 * The --tools core profile: enough to draw, check, stack and export, for clients where a long tool list costs too much.
 * It covers every tool the server instructions mention, so they stay true.
 */
export const CORE_TOOLS: ReadonlySet<string> = new Set([...ESSENTIAL_TOOLS, "create_stack", "preview_stack"]);

/** Named subsets selectable via --tools / PIXGEN_TOOLS (default: full). */
export const TOOL_PRESETS: Readonly<Record<Exclude<ToolProfile, "full">, ReadonlySet<string>>> = {
  core: CORE_TOOLS,
  animation: new Set([...ESSENTIAL_TOOLS, ...ANIMATION_TOOLS]),
  tileset: new Set([...ESSENTIAL_TOOLS.filter((t) => t !== "export_spritesheet"), ...TILESET_TOOLS]),
  godot: new Set([
    ...ESSENTIAL_TOOLS,
    "export_to_godot",
    "edit_frames",
    "edit_layers",
    "preview_animation",
    "set_slice9",
    ...TILESET_TOOLS,
    "export_variants",
  ]),
  defold: new Set([
    ...ESSENTIAL_TOOLS,
    "export_to_defold",
    "export_defold_atlas",
    "edit_frames",
    "edit_layers",
    "preview_animation",
    "set_slice9",
    ...TILESET_TOOLS,
    "export_variants",
  ]),
};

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
  const allow = opts.tools && opts.tools !== "full" ? TOOL_PRESETS[opts.tools] : undefined;
  const tools = allow ? withToolFilter(server, allow) : server;
  const ctx = createToolContext(tools, ws);
  for (const group of TOOL_GROUPS) group.register(ctx);
  registerPrompts(server);
  registerResources(server, ws);
  return server;
}
