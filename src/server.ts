import * as fs from "node:fs/promises";
import * as path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  checkAgainstProfile,
  exportDefoldAtlas,
  exportPng,
  exportSpritesheet,
  exportToDefold,
  exportVariants,
  type DefoldPlayback,
  type SpritesheetInputSprite,
} from "./exporter.js";
import { importPng } from "./importer.js";
import {
  applyStep,
  colorCounts,
  cropToContent,
  lintSprite,
  rect,
  resizeCanvas,
  setPixels,
  type DrawStep,
  type ResizeAnchor,
} from "./ops.js";
import { DEFAULT_PALETTE, getBuiltinPalette, listBuiltinPalettes, PRESET_PREFIX } from "./palette.js";
import { renderScaled, renderSheet } from "./render.js";
import { asciiPreview, cloneCanvas, MAX_CANVAS_SIZE, newCanvas, SYMBOLS, validateSlice9 } from "./sprite.js";
import type { CanvasState, PixelTuple, Slice9Insets } from "./types.js";
import { UNDO_DEPTH, Workspace } from "./workspace.js";
import { PIXGEN_VERSION } from "./version.js";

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
    mapColors: z
      .enum(["index", "nearest"])
      .optional()
      .describe("'index' copies raw palette indices (default); 'nearest' maps source colors to closest destination palette colors"),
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
  const server = new McpServer({ name: "pixgen", version: PIXGEN_VERSION });

  /** Loads a sprite, applies fn to a copy, saves it (with undo), and reports. Nothing changes if fn throws. */
  async function edit(p: string, fn: (c: CanvasState) => string): Promise<ToolResult> {
    const canvas = await ws.loadSprite(p);
    const work = cloneCanvas(canvas);
    const summary = fn(work);
    const abs = await ws.saveSprite(p, work);
    return text(`${summary} Saved ${ws.display(abs)}.`);
  }

  async function paletteFor(args: { palette?: string[]; paletteProfile?: string; palettePreset?: string }) {
    const chosen = [
      args.palette ? "palette/colors" : undefined,
      args.paletteProfile ? "paletteProfile" : undefined,
      args.palettePreset ? "palettePreset" : undefined,
    ].filter((x): x is string => Boolean(x));
    if (chosen.length > 1) {
      throw new Error(`Give only one palette source, not both ${chosen.join(" and ")}.`);
    }
    if (args.palettePreset) {
      const profile = getBuiltinPalette(args.palettePreset);
      return {
        palette: profile.palette,
        names: profile.names,
        profile: `${PRESET_PREFIX}${args.palettePreset}`,
      };
    }
    if (args.paletteProfile) {
      const profile = await ws.loadPaletteProfile(args.paletteProfile);
      return { palette: profile.palette, names: profile.names, profile: args.paletteProfile };
    }
    return { palette: args.palette ?? DEFAULT_PALETTE, names: undefined, profile: undefined };
  }

  async function assertWritable(p: string, overwrite: boolean): Promise<string> {
    const abs = ws.resolveWrite(p);
    if (!overwrite) {
      try {
        await fs.stat(abs);
        throw new Error(`${ws.display(abs)} already exists. Pass overwrite: true to replace it, or edit it.`);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
    }
    return abs;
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
        palettePreset: z.string().optional().describe("Built-in starter palette key, e.g. pico8, sweetie16, gameboy, 1bit, default"),
        palette: z.array(z.string()).optional(),
        slice9: slice9Schema.optional(),
        overwrite: z.boolean().optional().default(false),
      },
    },
    safe(async (a) => {
      const abs = await assertWritable(a.path, a.overwrite);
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
        palettePreset: z.string().optional(),
        colors: z.array(z.string()).min(2).optional(),
      },
    },
    safe(async (a) => {
      const pal = await paletteFor({
        palette: a.colors,
        paletteProfile: a.paletteProfile,
        palettePreset: a.palettePreset,
      });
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
    "resize_sprite",
    {
      description:
        "Resize a sprite's canvas in place (1..128 per axis), positioning existing pixels by anchor and clipping overflow (undo works).",
      inputSchema: {
        path: pathArg,
        width: int().min(1).max(MAX_CANVAS_SIZE),
        height: int().min(1).max(MAX_CANVAS_SIZE),
        anchor: z
          .enum(["top-left", "top", "top-right", "left", "center", "right", "bottom-left", "bottom", "bottom-right"])
          .optional()
          .default("top-left"),
        clearSlice9IfInvalid: z.boolean().optional().default(false),
      },
    },
    safe(async (a) =>
      edit(a.path, (c) => {
        const res = resizeCanvas(c, a.width, a.height, a.anchor as ResizeAnchor, {
          clearSlice9IfInvalid: a.clearSlice9IfInvalid,
        });
        const extras: string[] = [];
        if (res.clippedPixels > 0) extras.push(`${res.clippedPixels} non-transparent pixel(s) clipped`);
        if (res.clearedSlice9) extras.push("slice9 cleared");
        return `Resized '${c.name}' from ${res.oldWidth}x${res.oldHeight} to ${c.width}x${c.height} (anchor: ${a.anchor})${extras.length ? `; ${extras.join(", ")}` : ""}.`;
      })
    )
  );

  server.registerTool(
    "crop_sprite",
    {
      description:
        "Trim transparent borders tightly around a sprite's non-transparent artwork, with optional uniform padding (undo works).",
      inputSchema: {
        path: pathArg,
        padding: int().min(0).optional().default(0),
      },
    },
    safe(async (a) =>
      edit(a.path, (c) => {
        const res = cropToContent(c, a.padding);
        return `Cropped '${c.name}' from ${res.oldWidth}x${res.oldHeight} to ${res.width}x${res.height} (origin was (${res.minX},${res.minY}), padding ${a.padding}).`;
      })
    )
  );

  server.registerTool(
    "clone_sprite",
    {
      description:
        "Duplicate an existing sprite file to a new path cleanly (great for animation frames or variants), setting name (default: destination filename).",
      inputSchema: {
        src: pathArg.describe("Source sprite file to copy"),
        dest: pathArg.describe("Destination sprite file path"),
        name: z.string().optional().describe("Optional new sprite name (default: destination filename)"),
        overwrite: z.boolean().optional().default(false),
      },
    },
    safe(async (a) => {
      await assertWritable(a.dest, a.overwrite);
      const srcCanvas = await ws.loadSprite(a.src);
      const copy = cloneCanvas(srcCanvas);
      copy.name = (a.name ?? defaultName(a.dest)).trim();
      if (!copy.name) throw new Error("Sprite name must be a non-empty string.");
      const savedAbs = await ws.saveSprite(a.dest, copy);
      return text(
        `Cloned '${srcCanvas.name}' (${copy.width}x${copy.height}) from ${ws.display(ws.resolveRead(a.src))} to ${ws.display(savedAbs)} as '${copy.name}'.`
      );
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
    "list_palettes",
    {
      description:
        "List built-in starter palette presets (default, pico8, sweetie16, gameboy, 1bit) with each colour's index, hex value, and name.",
      inputSchema: {},
    },
    safe(async () => {
      const presets = listBuiltinPalettes();
      const blocks = presets.map(({ key, profile }) => {
        const header = `${key} — ${profile.name} (${profile.palette.length} entries, pass palettePreset: "${key}")`;
        const entries = profile.palette.map((hex, i) => `  ${SYMBOLS[i]} [${i}] ${hex} ${profile.names[i]}`);
        return [header, ...entries].join("\n");
      });
      return text(blocks.join("\n\n"));
    })
  );

  server.registerTool(
    "load_palette_profile",
    {
      description:
        'Show a palette file ({"name", "colors": [{"name", "hex"}, ...]}; index 0 transparent is implicit) or a built-in palettePreset with each colour\'s index.',
      inputSchema: {
        path: z.string().min(1).optional(),
        palettePreset: z.string().optional(),
      },
    },
    safe(async (a) => {
      if (a.path && a.palettePreset) {
        throw new Error("Give either path or palettePreset, not both.");
      }
      if (!a.path && !a.palettePreset) {
        throw new Error("Give either path or palettePreset.");
      }
      const p = a.palettePreset ? getBuiltinPalette(a.palettePreset) : await ws.loadPaletteProfile(a.path!);
      const label = a.palettePreset ? `preset:${a.palettePreset} (${p.name})` : `'${p.name}'`;
      return text(
        `Palette ${label} (${p.palette.length} entries):\n` +
          p.palette.map((hex, i) => `  ${SYMBOLS[i]} [${i}] ${hex} ${p.names[i]}`).join("\n")
      );
    })
  );

  async function loadForExport(p: string): Promise<CanvasState> {
    const c = await ws.loadSprite(p);
    if (c.paletteProfile) checkAgainstProfile(c, await ws.loadPaletteProfile(c.paletteProfile));
    return c;
  }

  async function loadSpriteInput(p: string): Promise<SpritesheetInputSprite> {
    const canvas = await loadForExport(p);
    const absPath = ws.resolveRead(p);
    return { inputPath: p, absPath, displayPath: ws.display(absPath), canvas };
  }

  function defoldStatusLines(
    projectCheck: { found: boolean; isNearest: boolean; gameProjectPath?: string; warning?: string },
    warnings: string[]
  ): string[] {
    const lines: string[] = [];
    if (projectCheck.found) {
      lines.push(
        projectCheck.isNearest
          ? `  Defold check: OK (nearest texture filtering enabled in ${projectCheck.gameProjectPath})`
          : `  WARNING: ${projectCheck.warning}`
      );
    } else {
      lines.push(
        "  Defold check: No game.project found in parent directories. Ensure [graphics] default_texture_min_filter = nearest and default_texture_mag_filter = nearest."
      );
    }
    for (const w of warnings) lines.push(`  WARNING: ${w}`);
    return lines;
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
        ...defoldStatusLines(r.projectCheck, r.warnings),
      ];
      return text(lines.join("\n"));
    })
  );

  server.registerTool(
    "export_spritesheet",
    {
      description:
        "Pack 1..200 sprites at 1x native resolution into <sheetName>.png + <sheetName>.json (pixgen, aseprite-hash, or aseprite-array format), supporting grid/tight layouts, extrude, slice9, and animations.",
      inputSchema: {
        paths: z.array(pathArg).min(1).max(200),
        outputDir: z.string().min(1),
        sheetName: z.string().min(1),
        layout: z.enum(["grid", "tight"]).optional().default("grid"),
        columns: int().min(1).optional(),
        padding: int().min(0).max(64).optional().default(0),
        extrude: int().min(0).max(8).optional().default(0),
        maxWidth: int().min(1).optional().default(2048),
        format: z.enum(["pixgen", "aseprite-hash", "aseprite-array"]).optional().default("pixgen"),
        animations: z
          .array(
            z.object({
              name: z.string().min(1),
              frames: z.array(z.string().min(1)).min(1),
              fps: z.number().positive().optional(),
              loop: z.boolean().optional(),
            })
          )
          .optional(),
      },
    },
    safe(async (a) => {
      const inputs = await Promise.all(a.paths.map((p) => loadSpriteInput(p)));
      const r = await exportSpritesheet(ws, inputs, {
        outputDir: a.outputDir,
        sheetName: a.sheetName,
        layout: a.layout,
        columns: a.columns,
        padding: a.padding,
        extrude: a.extrude,
        maxWidth: a.maxWidth,
        format: a.format,
        animations: a.animations,
      });
      return text(
        `Exported ${r.frameCount} frame(s) (${r.width}x${r.height}, layout=${a.layout}, format=${a.format}):\n` +
          `  PNG:  ${ws.display(r.pngPath)}\n` +
          `  JSON: ${ws.display(r.jsonPath)}`
      );
    })
  );

  server.registerTool(
    "export_defold_atlas",
    {
      description:
        "Export multiple static sprites and/or flipbook animations into native PNGs plus one combined Defold <atlasName>.atlas, deduplicating shared frames and checking [graphics] nearest filtering. Never overwrites an atlas Pixgen didn't write.",
      inputSchema: {
        outputDir: z.string().min(1),
        atlasName: z.string().min(1),
        imagesDir: z.string().min(1).optional().describe("Optional subdirectory inside outputDir for exported PNGs"),
        images: z.array(pathArg).optional(),
        animations: z
          .array(
            z.object({
              id: z.string().min(1),
              frames: z.array(pathArg).min(1),
              fps: int().min(1).optional(),
              playback: z
                .enum([
                  "PLAYBACK_ONCE_FORWARD",
                  "PLAYBACK_LOOP_FORWARD",
                  "PLAYBACK_ONCE_PINGPONG",
                  "PLAYBACK_LOOP_PINGPONG",
                ])
                .optional(),
              flipHorizontal: z.boolean().optional(),
              flipVertical: z.boolean().optional(),
            })
          )
          .optional(),
        margin: int().min(0).optional().default(0),
        extrudeBorders: int().min(0).max(8).optional().default(2),
        innerPadding: int().min(0).optional().default(0),
      },
    },
    safe(async (a) => {
      const staticInputs = await Promise.all((a.images ?? []).map((p) => loadSpriteInput(p)));
      const animInputs = await Promise.all(
        (a.animations ?? []).map(async (anim) => ({
          id: anim.id,
          frames: await Promise.all(anim.frames.map((p) => loadSpriteInput(p))),
          fps: anim.fps,
          playback: anim.playback as DefoldPlayback | undefined,
          flipHorizontal: anim.flipHorizontal,
          flipVertical: anim.flipVertical,
        }))
      );
      const r = await exportDefoldAtlas(ws, {
        outputDir: a.outputDir,
        atlasName: a.atlasName,
        imagesDir: a.imagesDir,
        images: staticInputs,
        animations: animInputs,
        margin: a.margin,
        extrudeBorders: a.extrudeBorders,
        innerPadding: a.innerPadding,
      });
      const lines = [
        `Exported Defold atlas '${a.atlasName}' (${r.imageCount} unique PNG(s), ${r.animationCount} animation(s)):`,
        `  Atlas: ${ws.display(r.atlasPath)}${r.atlasWritten ? "" : " (kept as it was)"}`,
        `  PNGs:  ${r.pngPaths.map((p) => ws.display(p)).join(", ")}`,
        ...defoldStatusLines(r.projectCheck, r.warnings),
      ];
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
        palettePreset: z.string().optional(),
        palette: z.array(z.string()).optional(),
        name: z.string().optional(),
      },
    },
    safe(async (a) => {
      const pal = await paletteFor(a);
      const bytes = await fs.readFile(ws.resolveRead(a.png));
      const { canvas, snapped } = importPng(bytes, a.name ?? defaultName(a.path), pal.palette, pal.profile);
      const abs = await ws.saveSprite(a.path, canvas);
      return text(
        `Imported ${a.png} as '${canvas.name}' (${canvas.width}x${canvas.height}) into ${ws.display(abs)}` +
          (snapped ? `; ${snapped} pixel(s) weren't exact palette colours and were snapped to the nearest.` : "; every pixel matched the palette.")
      );
    })
  );

  server.registerPrompt(
    "create-pixel-sprite",
    {
      title: "Create Pixel Sprite",
      description: "Step-by-step workflow for crafting a clean, readable pixel-art sprite in Pixgen.",
      argsSchema: {
        subject: z.string().optional().describe("What the sprite represents (e.g. 'iron sword', 'slime enemy')"),
        size: z.string().optional().describe("Target canvas size (e.g. '16x16', '24x24')"),
        palettePreset: z.string().optional().describe("Starter palette preset key or profile path"),
      },
    },
    async (args) => {
      const subject = args.subject || "pixel-art sprite";
      const size = args.size || "16x16";
      const palNote = args.palettePreset
        ? `Use palette preset/profile "${args.palettePreset}".`
        : "Call `list_palettes` (or `load_palette_profile` on a project palette file) to pick a restrained palette first.";
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Create a ${size} pixel-art sprite for: ${subject}.`,
                "",
                "Follow this workflow carefully:",
                `1. Palette: ${palNote}`,
                `2. Setup: Call \`create_sprite\` at ${size} (do not mix raw hexes outside the palette).`,
                "3. Silhouette & massing: Block out the primary silhouette cleanly using `draw` (`pixmap`, `fill_ellipse`, `polygon`, or `fill_rect`), keeping 1-2 px transparent margin if an outline will be added.",
                "4. Shading & highlights: Add form volume (top-left light source convention unless specified) using midtones, core shadows, and 1-2px specular accents; avoid noisy dithering or orphan 1px pixels.",
                "5. Outline: Apply `outline` or `sel_outline` (or intentional dark silhouette edges) so the sprite reads against varied backgrounds.",
                "6. Inspect & lint: Call BOTH `preview` (scale >= 8) and `lint_sprite` to verify readability, contrast, fill ratio, and orphan count.",
                "7. Refine & export: Fix any issues with `draw`/`crop_sprite`/`undo`, then export (`export_png`, `export_to_defold`, or `export_spritesheet`).",
              ].join("\n"),
            },
          },
        ],
      };
    }
  );

  server.registerPrompt(
    "create-ui-panel",
    {
      title: "Create 9-Slice UI Panel",
      description: "Workflow for building a 9-slice UI button or panel plus interactive state variants.",
      argsSchema: {
        subject: z.string().optional().describe("UI element name (e.g. 'primary button', 'dialog panel')"),
        size: z.string().optional().describe("Base canvas size before 9-slice stretching (e.g. '24x24')"),
      },
    },
    async (args) => {
      const subject = args.subject || "UI panel";
      const size = args.size || "24x24";
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Build a reusable 9-slice ${subject} (${size}).`,
                "",
                "Workflow:",
                "1. Inspect available palettes with `list_palettes` or `load_palette_profile`.",
                `2. Call \`create_sprite\` (${size}) with explicit \`slice9\` insets \`[left, top, right, bottom]\` matching border + corner bevel thickness.`,
                "3. Use `draw` with the `panel` step (`fill`, `outline`, `highlight`, `shadow`, `bottom`, `cut`) to construct crisp corners and borders.",
                "4. Visually verify guides by calling `preview` with `showSlice9: true` and `scale: 8`, plus `lint_sprite`.",
                "5. Use `export_variants` with `replaceMap` to generate consistent interactive states (e.g., hover, pressed, disabled) or colour themes cleanly, and verify slice9 metadata in `export_spritesheet` if needed.",
              ].join("\n"),
            },
          },
        ],
      };
    }
  );

  server.registerPrompt(
    "create-animation-frames",
    {
      title: "Create Animation Frames",
      description: "Workflow for authoring consistent multi-frame sprite animations and packing them into sheets or Defold atlases.",
      argsSchema: {
        subject: z.string().optional().describe("Animation name/subject (e.g. 'player_walk', 'coin_spin')"),
        frames: z.string().optional().describe("Number of frames (e.g. '4')"),
      },
    },
    async (args) => {
      const subject = args.subject || "character animation";
      const frameCount = args.frames || "4";
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Author a ${frameCount}-frame animation sequence for: ${subject}.`,
                "",
                "Workflow:",
                "1. Create and polish frame 01 (`<name>_01.pxdef.json`) first so proportions, palette, and anchor position are locked.",
                "2. Duplicate subsequent frames with `clone_sprite` (`<name>_02.pxdef.json`, etc.) rather than redrawing from scratch.",
                "3. Modify poses per frame using `draw` (use `shift`, `blit`, `pixmap`, and `sel_outline`) keeping feet/pivot anchored consistently.",
                "4. Review all frames side-by-side at scale with `render_sheet` (plus `lint_sprite` per frame) to catch silhouette jumps or jitter.",
                "5. Export the sequence using `export_spritesheet` (e.g. layout `grid`, format `aseprite-hash` or `pixgen`, with `animations`) and/or `export_defold_atlas` with `animations`.",
              ].join("\n"),
            },
          },
        ],
      };
    }
  );

  return server;
}
