import * as fs from "node:fs/promises";
import * as path from "node:path";
import { type McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { listBuiltinPalettes, type PaletteProfile } from "./palette.js";
import { renderScaled } from "./render.js";
import { stepJsonSchemas } from "./tools/schemas.js";
import type { Workspace } from "./workspace.js";

/**
 * MCP resources, so clients can browse without a tool call:
 *   pixgen://sprite/<path>    every .pxdef.json under the root: the sprite file plus a PNG preview
 *   pixgen://palette/<key>    the built-in palettes, in the palette-profile format
 *   pixgen://reference/draw-steps    the full schema of every draw step (tools/list shortens some)
 */

export const SPRITE_URI_PREFIX = "pixgen://sprite/";
export const PALETTE_URI_PREFIX = "pixgen://palette/";
export const DRAW_STEPS_URI = "pixgen://reference/draw-steps";

/** Most sprites listed, and how deep to look, so a huge folder can't stall resources/list. */
export const MAX_LISTED_SPRITES = 500;
const MAX_DEPTH = 8;
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage"]);
const PREVIEW_SIDE = 256;

/** Sprite files under dir, as root-relative paths with forward slashes, sorted. */
export async function findSprites(dir: string, limit = MAX_LISTED_SPRITES): Promise<string[]> {
  const found: string[] = [];
  async function walk(current: string, depth: number): Promise<void> {
    if (depth > MAX_DEPTH || found.length >= limit) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (found.length >= limit) return;
      if (entry.name.startsWith(".")) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(full, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith(".pxdef.json")) {
        found.push(path.relative(dir, full).split(path.sep).join("/"));
      }
    }
  }
  await walk(dir, 0);
  return found;
}

const spriteUri = (rel: string) => SPRITE_URI_PREFIX + rel.split("/").map(encodeURIComponent).join("/");

function paletteJson(profile: PaletteProfile): string {
  const colors = profile.palette.slice(1).map((hex, i) => ({ name: profile.names[i + 1], hex }));
  const ramps = Object.fromEntries(
    Object.entries(profile.ramps).map(([name, list]) => [name, list.map((i) => profile.names[i])])
  );
  const file = { name: profile.name, colors, ...(Object.keys(ramps).length ? { ramps } : {}) };
  return `${JSON.stringify(file, null, 2)}\n`;
}

export function registerResources(server: McpServer, ws: Workspace): void {
  for (const { key, profile } of listBuiltinPalettes()) {
    server.registerResource(
      `palette-${key}`,
      `${PALETTE_URI_PREFIX}${key}`,
      {
        title: `${profile.name} palette`,
        description: `Built-in palette (${profile.palette.length - 1} colours). Use it with palettePreset: "${key}".`,
        mimeType: "application/json",
      },
      async (uri) => ({ contents: [{ uri: uri.href, mimeType: "application/json", text: paletteJson(profile) }] })
    );
  }

  server.registerResource(
    "draw-steps",
    DRAW_STEPS_URI,
    {
      title: "Draw steps",
      description: "Full JSON Schema of every step the draw tool accepts.",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: `${JSON.stringify(Object.fromEntries(stepJsonSchemas()), null, 2)}\n`,
        },
      ],
    })
  );

  const base = ws.root ?? process.cwd();
  server.registerResource(
    "sprite",
    new ResourceTemplate(`${SPRITE_URI_PREFIX}{+path}`, {
      list: async () => ({
        resources: (await findSprites(base)).map((rel) => ({
          uri: spriteUri(rel),
          name: rel,
          mimeType: "application/json",
        })),
      }),
    }),
    {
      title: "Sprites",
      description: "Sprite files under the Pixgen root, each with a PNG preview.",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const raw = Array.isArray(variables.path) ? variables.path.join("/") : String(variables.path ?? "");
      const rel = decodeURIComponent(raw);
      // Resources never reach outside the root, whatever strictRoot says for tools
      const abs = ws.resolveInsideRoot(rel);
      const canvas = await ws.loadSprite(abs);
      const scale = Math.max(1, Math.min(8, Math.floor(PREVIEW_SIDE / Math.max(canvas.width, canvas.height))));
      const png = renderScaled(canvas, { scale, background: "checker", showSlice9: true });
      return {
        contents: [
          { uri: uri.href, mimeType: "application/json", text: await fs.readFile(abs, "utf8") },
          { uri: `${uri.href}#preview`, mimeType: "image/png", blob: png.toString("base64") },
        ],
      };
    }
  );
}
