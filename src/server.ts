import * as fs from "node:fs/promises";
import * as path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { checkAgainstProfile, exportPng, exportToDefold, exportVariants } from "./exporter.js";
import { importPng } from "./importer.js";
import { applyStep, colorCounts, lintSprite, rect, setPixels, type DrawStep } from "./ops.js";
import { DEFAULT_PALETTE } from "./palette.js";
import { renderScaled, renderSheet } from "./render.js";
import { asciiPreview, cloneCanvas, MAX_CANVAS_SIZE, newCanvas, SYMBOLS, validateSlice9 } from "./sprite.js";
import type { CanvasState, PixelTuple, Slice9Insets } from "./types.js";
import { UNDO_DEPTH, Workspace } from "./workspace.js";

type ToolResult = {
  content: Array<
    | { type: "text"; text: string }
    | { type: "image"; data: string; mimeType: string }
  >;
  isError?: boolean;
};

function text(t: string): ToolResult {
  return { content: [{ type: "text", text: t }] };
}

function errorResult(err: unknown): ToolResult {
  const message = err instanceof Error ? err.message : String(err);
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

function safe<A>(fn: (args: A) => Promise<ToolResult>): (args: A) => Promise<ToolResult> {
  return async (args: A) => {
    try {
      return await fn(args);
    } catch (err) {
      return errorResult(err);
    }
  };
}

function paletteLines(c: CanvasState, names?: string[]): string {
  return c.palette
    .map((hex, i) => `  ${SYMBOLS[i]} [${i}] ${hex}${names?.[i] ? ` ${names[i]}` : ""}${i === 0 ? " (transparent)" : ""}`)
    .join("\n");
}

function defaultName(spritePath: string): string {
  return path.basename(spritePath).replace(/\.pxdef\.json$/i, "").replace(/\.json$/i, "");
}

const pathArg = z
  .string()
  .min(1)
  .describe("Sprite file, e.g. art/src/items/veg_1.pxdef.json (relative to the Pixgen root)");
const int = () => z.number().int();
const color = () => int().min(0).describe("Palette index (0 = transparent)");

const slice9Schema = z.tuple([int().min(0), int().min(0), int().min(0), int().min(0)]).describe("9-slice insets [left, top, right, bottom]");

const stepSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("pixels"),
    pixels: z.array(z.tuple([int(), int(), int()])).min(1).describe("[[x, y, colorIndex], ...]"),
  }),
  z.object({
    op: z.literal("rect"),
    x: int(), y: int(), width: int().min(1), height: int().min(1), color: color(),
    filled: z.boolean().optional().describe("false = 1-pixel border only (default true)"),
  }),
  z.object({
    op: z.literal("rounded_rect"),
    x: int(), y: int(), width: int().min(1), height: int().min(1), radius: int().min(0), color: color(),
    filled: z.boolean().optional().describe("false = 1-pixel border only (default true)"),
  }),
  z.object({ op: z.literal("line"), x1: int(), y1: int(), x2: int(), y2: int(), color: color() }),
  z.object({
    op: z.literal("ellipse"),
    x: int(), y: int(), width: int().min(1), height: int().min(1), color: color(),
    filled: z.boolean().optional().describe("false = 1-pixel outline only (default true)"),
  }),
  z.object({ op: z.literal("fill"), x: int(), y: int(), color: color() }),
  z.object({
    op: z.literal("dither"),
    x: int(), y: int(), width: int().min(1), height: int().min(1),
    colorA: color(), colorB: color(),
    pattern: z.enum(["checker", "bayer25", "bayer75"]).optional(),
    onlyNonZero: z.boolean().optional(),
  }),
  z.object({ op: z.literal("shift"), dx: int(), dy: int(), wrap: z.boolean().optional() }),
  z.object({
    op: z.literal("blit"),
    src: z.string().min(1).describe("Source sprite path to stamp onto this sprite"),
    x: int().optional(), y: int().optional(),
    sx: int().optional(), sy: int().optional(),
    width: int().min(1).optional(), height: int().min(1).optional(),
    skipZero: z.boolean().optional(),
  }),
  z.object({ op: z.literal("mirror_x"), from: z.enum(["left", "right"]).optional() }),
  z.object({ op: z.literal("mirror_y"), from: z.enum(["top", "bottom"]).optional() }),
  z.object({
    op: z.literal("outline"),
    color: color(),
    corners: z.boolean().optional().describe("Also outline diagonal neighbours (default false)"),
  }),
  z.object({
    op: z.literal("sel_outline"),
    map: z.record(z.string(), color()).describe("Map neighbor colorIndex (as string) -> outline colorIndex"),
    fallbackColor: color(),
    corners: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("bevel"),
    highlight: color(),
    shadow: color(),
    onlyIndex: color().optional(),
  }),
  z.object({
    op: z.literal("drop_shadow"),
    color: color(),
    dx: int().optional(),
    dy: int().optional(),
  }),
  z.object({
    op: z.literal("panel"),
    x: int(), y: int(), width: int().min(3), height: int().min(3),
    fill: color(), outline: color(), highlight: color(), shadow: color(),
    bottom: int().min(0).optional().describe("Thickness of the bottom shadow (default 1; 0 = pressed)"),
    cut: int().min(0).optional().describe("Pixels cut from each corner, in steps (default 1)"),
  }),
  z.object({
    op: z.literal("pixmap"),
    x: int().optional(), y: int().optional(),
    rows: z.array(z.string()).min(1).describe("One string per row, one character per pixel ('.' or ' ' = skip)"),
    key: z.record(z.string(), color()).describe("Character -> colour index"),
  }),
  z.object({ op: z.literal("replace"), from: color(), to: color() }),
  z.object({ op: z.literal("clear") }),
]);

export function createPixgenServer(ws: Workspace = Workspace.discover()): McpServer {
  const server = new McpServer({ name: "pixgen", version: "2.0.0" });

  /** Loads a sprite, applies fn to a copy, saves it (with undo), and reports. Nothing changes if fn throws. */
  async function edit(p: string, fn: (c: CanvasState) => string): Promise<ToolResult> {
    const canvas = await ws.loadSprite(p);
    const work = cloneCanvas(canvas);
    const summary = fn(work);
    const abs = await ws.saveSprite(p, work);
    return text(`${summary} Saved ${ws.display(abs)}.`);
  }

  async function paletteFor(args: { palette?: string[]; paletteProfile?: string }) {
    if (args.palette && args.paletteProfile) {
      throw new Error("Give either palette or paletteProfile, not both.");
    }
    if (args.paletteProfile) {
      const profile = await ws.loadPaletteProfile(args.paletteProfile);
      return { palette: profile.palette, names: profile.names, profile: args.paletteProfile };
    }
    return { palette: args.palette ?? DEFAULT_PALETTE, names: undefined, profile: undefined };
  }

  server.registerTool(
    "create_sprite",
    {
      description:
        "Create a new sprite file (indexed pixels, top-left (0, 0)). Default 16x16, max " +
        `${MAX_CANVAS_SIZE}x${MAX_CANVAS_SIZE}. Colours come from paletteProfile (a palette file, recommended) or palette ` +
        "(hex list, index 0 must be #00000000). Refuses to replace an existing file unless overwrite is true.",
      inputSchema: {
        path: pathArg,
        width: int().min(1).max(MAX_CANVAS_SIZE).optional().default(16),
        height: int().min(1).max(MAX_CANVAS_SIZE).optional().default(16),
        name: z.string().optional().describe("Sprite name (default: the file name)"),
        paletteProfile: z.string().optional().describe("Palette file path, e.g. art/palette.json"),
        palette: z.array(z.string()).optional(),
        slice9: slice9Schema.optional(),
        overwrite: z.boolean().optional().default(false),
      },
    },
    safe(async (a) => {
      const abs = ws.resolveWrite(a.path);
      if (!a.overwrite) {
        try {
          await fs.stat(abs);
          throw new Error(`${ws.display(abs)} already exists. Pass overwrite: true to replace it, or edit it.`);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
        }
      }
      const pal = await paletteFor(a);
      const canvas = newCanvas(
        a.name ?? defaultName(a.path),
        a.width,
        a.height,
        pal.palette,
        pal.profile,
        a.slice9 as Slice9Insets | undefined
      );
      await ws.saveSprite(a.path, canvas);
      return text(
        `Created '${canvas.name}' (${canvas.width}x${canvas.height}) at ${ws.display(abs)} with ${canvas.palette.length} colours:\n` +
          paletteLines(canvas, pal.names)
      );
    })
  );

  server.registerTool(
    "set_palette",
    {
      description:
        "Replace a sprite's palette from a palette file or a hex list. Pixels whose index no longer exists become transparent.",
      inputSchema: {
        path: pathArg,
        paletteProfile: z.string().optional(),
        colors: z.array(z.string()).min(2).optional(),
      },
    },
    safe(async (a) => {
      const pal = await paletteFor({ palette: a.colors, paletteProfile: a.paletteProfile });
      return edit(a.path, (c) => {
        const next = newCanvas(c.name, c.width, c.height, pal.palette, pal.profile);
        let cleared = 0;
        for (let y = 0; y < c.height; y++)
          for (let x = 0; x < c.width; x++) {
            if (c.pixels[y][x] < next.palette.length) next.pixels[y][x] = c.pixels[y][x];
            else cleared++;
          }
        Object.assign(c, next);
        if (!pal.profile) delete c.paletteProfile;
        return `Palette set (${next.palette.length} colours)${cleared ? `; ${cleared} pixel(s) cleared` : ""}.\n${paletteLines(next, pal.names)}\n`;
      });
    })
  );

  server.registerTool(
    "set_pixels",
    {
      description: "Set individual pixels: [[x, y, colorIndex], ...]. Every coordinate must be on the canvas.",
      inputSchema: { path: pathArg, pixels: z.array(z.tuple([int(), int(), int()])).min(1) },
    },
    safe(async (a) => edit(a.path, (c) => `Set ${setPixels(c, a.pixels as PixelTuple[])} pixel(s).`))
  );

  server.registerTool(
    "fill_rect",
    {
      description: "Fill a rectangle at top-left (x, y); the part outside the canvas is trimmed.",
      inputSchema: { path: pathArg, x: int(), y: int(), width: int().min(1), height: int().min(1), colorIndex: color() },
    },
    safe(async (a) =>
      edit(a.path, (c) => `Filled ${rect(c, a.x, a.y, a.width, a.height, a.colorIndex)} pixel(s).`)
    )
  );

  server.registerTool(
    "set_slice9",
    {
      description: "Set or clear 9-slice insets [left, top, right, bottom] in native pixels for UI panels/buttons.",
      inputSchema: {
        path: pathArg,
        slice9: slice9Schema.nullable(),
      },
    },
    safe(async (a) =>
      edit(a.path, (c) => {
        if (a.slice9 === null) {
          delete c.slice9;
          return "Cleared slice9 insets.";
        }
        c.slice9 = validateSlice9(a.slice9, c.width, c.height);
        return `Set slice9 to [${c.slice9.join(", ")}].`;
      })
    )
  );

  server.registerTool(
    "draw",
    {
      description:
        "Apply several drawing steps in one call, in order. If any step fails, nothing changes. Steps: " +
        "pixels, rect, rounded_rect, line, ellipse, fill, dither, shift, blit, mirror_x, mirror_y, outline, " +
        "sel_outline, bevel, drop_shadow, panel, pixmap, replace, clear. Shapes are trimmed at the canvas edge.",
      inputSchema: { path: pathArg, steps: z.array(stepSchema).min(1).max(200) },
    },
    safe(async (a) => {
      const steps = a.steps as DrawStep[];
      const resolvedSources = new Map<string, CanvasState>();
      for (const s of steps) {
        if (s.op === "blit" && !resolvedSources.has(s.src)) {
          resolvedSources.set(s.src, await ws.loadSprite(s.src));
        }
      }
      return edit(a.path, (c) => {
        const parts: string[] = [];
        steps.forEach((s, i) => {
          try {
            parts.push(`${s.op} ${applyStep(c, s, resolvedSources)}`);
          } catch (err) {
            throw new Error(`Step ${i + 1} (${s.op}) failed, nothing was changed: ${(err as Error).message}`);
          }
        });
        return `Applied ${steps.length} step(s): ${parts.join(", ")} pixel(s).`;
      });
    })
  );

  server.registerTool(
    "undo",
    {
      description: `Restore a sprite to its version before the last change (up to ${UNDO_DEPTH} steps, while the server runs).`,
      inputSchema: { path: pathArg },
    },
    safe(async (a) => {
      const left = await ws.undo(a.path);
      return text(`Undone. ${left} more undo step(s) available for ${a.path}.`);
    })
  );

  server.registerTool(
    "get_ascii_preview",
    {
      description: "Text view of a sprite with row/column rulers and the palette legend.",
      inputSchema: { path: pathArg },
    },
    safe(async (a) => text(asciiPreview(await ws.loadSprite(a.path))))
  );

  server.registerTool(
    "preview",
    {
      description:
        "Look at a sprite: returns it as an image, zoomed (default 8x) with a pixel grid, transparent pixels as a checkerboard " +
        "or over a background colour (e.g. the game's tile colour).",
      inputSchema: {
        path: pathArg,
        scale: int().min(1).max(32).optional().default(8),
        grid: z.boolean().optional().default(true),
        background: z.string().optional().describe('Hex colour behind transparent pixels (default "checker")'),
        grayscale: z.boolean().optional().default(false),
        showSlice9: z.boolean().optional().default(true),
      },
    },
    safe(async (a) => {
      const c = await ws.loadSprite(a.path);
      const png = renderScaled(c, {
        scale: a.scale,
        grid: a.grid,
        background: a.background ?? "checker",
        grayscale: a.grayscale,
        showSlice9: a.showSlice9,
      });
      const used = [...colorCounts(c).keys()].filter((i) => i !== 0).length;
      return {
        content: [
          { type: "image", data: png.toString("base64"), mimeType: "image/png" },
          { type: "text", text: `'${c.name}' ${c.width}x${c.height} at ${a.scale}x, ${used} colour(s) used.` },
        ],
      };
    })
  );

  server.registerTool(
    "render_sheet",
    {
      description:
        "Put many sprites side by side on one image (for reviewing a batch), over the game's tile colour. " +
        "Returns the image, and also writes it to outPath when given.",
      inputSchema: {
        paths: z.array(z.string().min(1)).min(1).max(100),
        outPath: z.string().optional(),
        scale: int().min(1).max(32).optional().default(4),
        columns: int().min(1).optional(),
        background: z.string().optional().describe('Tile colour behind each sprite (default "#33383f")'),
        grayscale: z.boolean().optional().default(false),
      },
    },
    safe(async (a) => {
      const canvases = await Promise.all(a.paths.map((p) => ws.loadSprite(p)));
      const png = renderSheet(canvases, {
        scale: a.scale,
        columns: a.columns,
        background: a.background,
        grayscale: a.grayscale,
      });
      let note = "";
      if (a.outPath) note = ` Written to ${ws.display(await ws.writeFile(a.outPath, png))}.`;
      return {
        content: [
          { type: "image", data: png.toString("base64"), mimeType: "image/png" },
          { type: "text", text: `Sheet of ${canvases.length} sprite(s) at ${a.scale}x: ${canvases.map((c) => c.name).join(", ")}.${note}` },
        ],
      };
    })
  );

  server.registerTool(
    "load_palette_profile",
    {
      description:
        'Show a palette file ({"name", "colors": [{"name", "hex"}, ...]}; index 0 transparent is implicit) with each colour\'s index.',
      inputSchema: { path: z.string().min(1) },
    },
    safe(async (a) => {
      const p = await ws.loadPaletteProfile(a.path);
      return text(
        `Palette '${p.name}' (${p.palette.length} entries):\n` +
          p.palette.map((hex, i) => `  ${SYMBOLS[i]} [${i}] ${hex} ${p.names[i]}`).join("\n")
      );
    })
  );

  async function loadForExport(p: string): Promise<CanvasState> {
    const c = await ws.loadSprite(p);
    if (c.paletteProfile) checkAgainstProfile(c, await ws.loadPaletteProfile(c.paletteProfile));
    return c;
  }

  server.registerTool(
    "export_png",
    {
      description:
        "Write the sprite as <spriteName>.png (1x) into outputDir, nothing else. Refuses colours that aren't in the sprite's palette file.",
      inputSchema: {
        path: pathArg,
        outputDir: z.string().min(1),
        spriteName: z.string().optional().describe("File name without extension (default: the sprite name)"),
      },
    },
    safe(async (a) => {
      const c = await loadForExport(a.path);
      const out = await exportPng(ws, c, a.outputDir, a.spriteName ?? c.name);
      return text(`Exported '${c.name}' (${c.width}x${c.height}) to ${ws.display(out)}.`);
    })
  );

  server.registerTool(
    "export_to_defold",
    {
      description:
        "Write <spriteName>.png and a one-image <spriteName>.atlas (extrude_borders: 2) into outputDir, and check the " +
        "Defold project's [graphics] texture filtering. Never overwrites an atlas Pixgen didn't write.",
      inputSchema: {
        path: pathArg,
        outputDir: z.string().min(1),
        spriteName: z.string().optional(),
      },
    },
    safe(async (a) => {
      const c = await loadForExport(a.path);
      const r = await exportToDefold(ws, c, a.outputDir, a.spriteName ?? c.name);
      const lines = [
        `Exported '${c.name}' (${c.width}x${c.height}):`,
        `  PNG:   ${ws.display(r.pngPath)}`,
        `  Atlas: ${ws.display(r.atlasPath)}${r.atlasWritten ? "" : " (kept as it was)"} (image: "${r.atlasImageResourcePath}")`,
      ];
      if (r.projectCheck.found) {
        lines.push(
          r.projectCheck.isNearest
            ? `  Defold check: OK (nearest texture filtering enabled in ${r.projectCheck.gameProjectPath})`
            : `  WARNING: ${r.projectCheck.warning}`
        );
      } else {
        lines.push(
          "  Defold check: No game.project found in parent directories. Ensure [graphics] default_texture_min_filter = nearest and default_texture_mag_filter = nearest."
        );
      }
      for (const w of r.warnings) lines.push(`  WARNING: ${w}`);
      return text(lines.join("\n"));
    })
  );

  server.registerTool(
    "lint_sprite",
    {
      description:
        "Inspect a sprite for 1px orphan noise, bounding-box fill ratio, colour count, and luminance contrast spread.",
      inputSchema: { path: pathArg },
    },
    safe(async (a) => {
      const c = await ws.loadSprite(a.path);
      const r = lintSprite(c);
      const box = r.bounds ? `${r.bounds.width}x${r.bounds.height} at (${r.bounds.minX},${r.bounds.minY})` : "empty";
      const lines = [
        `Lint '${c.name}' (${c.width}x${c.height}): ${r.colorsUsed} colour(s), ${Math.round(r.fillRatio * 100)}% filled, bounds ${box}, luminance spread ${r.luminanceSpread}/255.`,
      ];
      if (r.warnings.length) {
        lines.push("Warnings:");
        for (const w of r.warnings) lines.push(`  - ${w}`);
      } else {
        lines.push("Status: OK");
      }
      return text(lines.join("\n"));
    })
  );

  server.registerTool(
    "export_variants",
    {
      description:
        "Export colour-swapped variants from one template sprite (e.g. green/amber/wood/disabled UI buttons) into outputDir (and optionally save .pxdef.json sources into sourceDir).",
      inputSchema: {
        path: pathArg,
        outputDir: z.string().min(1),
        variants: z
          .array(
            z.object({
              name: z.string().min(1),
              replaceMap: z.record(z.string(), color()),
              sourceDir: z.string().optional(),
            })
          )
          .min(1),
      },
    },
    safe(async (a) => {
      const c = await loadForExport(a.path);
      const profile = c.paletteProfile ? await ws.loadPaletteProfile(c.paletteProfile) : undefined;
      const results = await exportVariants(ws, c, a.outputDir, a.variants, profile);
      return text(
        `Exported ${results.length} variant(s) from '${c.name}': ` +
          results.map((r) => `${r.name} -> ${ws.display(r.pngPath)}`).join(", ")
      );
    })
  );

  server.registerTool(
    "import_png",
    {
      description:
        "Turn a PNG (e.g. touched up in a pixel editor) into a sprite file: pixels under half opacity become transparent, " +
        "every other pixel takes the nearest palette colour. Replaces the sprite file if it exists (undo works).",
      inputSchema: {
        png: z.string().min(1).describe("PNG file to read"),
        path: pathArg,
        paletteProfile: z.string().optional(),
        palette: z.array(z.string()).optional(),
        name: z.string().optional(),
      },
    },
    safe(async (a) => {
      const pal = await paletteFor(a);
      const bytes = await fs.readFile(ws.resolve(a.png));
      const { canvas, snapped } = importPng(bytes, a.name ?? defaultName(a.path), pal.palette, pal.profile);
      const abs = await ws.saveSprite(a.path, canvas);
      return text(
        `Imported ${a.png} as '${canvas.name}' (${canvas.width}x${canvas.height}) into ${ws.display(abs)}` +
          (snapped ? `; ${snapped} pixel(s) weren't exact palette colours and were snapped to the nearest.` : "; every pixel matched the palette.")
      );
    })
  );

  return server;
}
