import * as fs from "node:fs/promises";
import * as path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  checkAgainstProfile,
  exportDefoldAtlas,
  exportPng,
  exportSpritesheet,
  exportStack,
  exportToDefold,
  exportVariants,
  type DefoldPlayback,
  type SpritesheetInputSprite,
} from "./exporter.js";
import { gifDelayCs } from "./gif.js";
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
import { DEFAULT_PALETTE, getBuiltinPalette, listBuiltinPalettes, parsePaletteProfile, PRESET_PREFIX } from "./palette.js";
import { renderScaled, renderSheet } from "./render.js";
import { asciiPreview, cloneCanvas, MAX_CANVAS_SIZE, newCanvas, SYMBOLS, validateSlice9 } from "./sprite.js";
import {
  DEFAULT_LAYER_SPACING,
  DEFAULT_STACK_BACKGROUND,
  DEFAULT_Y_SCALE,
  evenAngles,
  findThinDetails,
  MAX_STACK_FRAMES,
  MAX_STACK_SLICES,
  renderStackGif,
  renderStackTurntable,
  type StackOptions,
} from "./stack.js";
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

function angleList(angles: number[]): string {
  return angles.map((d) => `${Math.round(d * 10) / 10}°`).join(", ");
}

const pathArg = z
  .string()
  .min(1)
  .describe("Sprite file, e.g. art/src/items/veg_1.pxdef.json (relative to the Pixgen root)");
const int = () => z.number().int();
const color = () => int().min(0).describe("Palette index (0 = transparent)");

const slice9Schema = z.tuple([int().min(0), int().min(0), int().min(0), int().min(0)]).describe("9-slice insets [left, top, right, bottom]");

const stackPathsArg = z
  .array(pathArg)
  .min(1)
  .max(MAX_STACK_SLICES)
  .describe("Slice sprites ordered bottom to top, all the same size. A path may repeat.");
const layerSpacingArg = z
  .number()
  .min(0.5)
  .max(4)
  .optional()
  .default(DEFAULT_LAYER_SPACING)
  .describe("Screen pixels between slices at 1x");
const yScaleArg = z
  .number()
  .min(0.25)
  .max(1)
  .optional()
  .default(DEFAULT_Y_SCALE)
  .describe("Vertical squash from the camera angle; 1 = straight down");

const stackLookArgs = {
  layerSpacing: layerSpacingArg,
  yScale: yScaleArg,
  fillGaps: z.boolean().optional().default(true).describe("Repeat slices so layerSpacing above 1 leaves no gaps"),
  groundShadow: z.boolean().optional().default(true),
  background: z
    .string()
    .optional()
    .default(DEFAULT_STACK_BACKGROUND)
    .describe('Opaque hex colour, "checker" or "transparent"'),
  grayscale: z.boolean().optional().default(false).describe("Check light/dark contrast without colour"),
  scale: int().min(1).max(16).optional().default(4),
};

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

/** Sent to clients on connection, so agents learn the workflow without a user picking a prompt. */
const INSTRUCTIONS = [
  "Pixgen draws indexed pixel art. Sprites are small files; pixels are palette indices, (0, 0) is top-left, 0 is transparent.",
  "",
  "Usual order: choose a palette (list_palettes, or create_palette for your own), create_sprite, draw, then look at the result with preview and fix it before exporting. Always look: drawing without previewing gives poor art.",
  "",
  "3D-looking objects that turn (sprite stacks): flat horizontal slices drawn bottom to top, each a little higher on screen. Use create_palette, then create_stack to draw every slice and see the result in one call; fix single slices with draw and check with preview_stack.",
  "- Height on screen is about slices x layerSpacing. Real objects are often lower than expected: a car about 28px wide needs roughly 13 slices.",
  "- Centre the object on the canvas with its front facing up (y = 0), so it turns in place.",
  "- Walls are the edges of slices. Put side details (wheels, windows, lights) on the outermost pixels, at least 2px deep, or they flicker when turned.",
  "- A slice hides whatever is under it. Make upper slices smaller to show the tops of lower ones, such as a hood in front of a cabin.",
].join("\n");

export function createPixgenServer(ws: Workspace = Workspace.discover()): McpServer {
  const server = new McpServer({ name: "pixgen", version: PIXGEN_VERSION }, { instructions: INSTRUCTIONS });

  /** Loads a sprite, applies fn to a copy, saves it (with undo), and reports. Nothing changes if fn throws. */
  async function edit(p: string, fn: (c: CanvasState) => string): Promise<ToolResult> {
    const canvas = await ws.loadSprite(p);
    const work = cloneCanvas(canvas);
    const summary = fn(work);
    const abs = await ws.saveSprite(p, work);
    return text(`${summary} Saved ${ws.display(abs)}.`);
  }

  async function loadBlitSources(steps: DrawStep[]): Promise<Map<string, CanvasState>> {
    const sources = new Map<string, CanvasState>();
    for (const s of steps) {
      if (s.op === "blit" && !sources.has(s.src)) sources.set(s.src, await ws.loadSprite(s.src));
    }
    return sources;
  }

  /** Applies every step to c, returning what each one did. c may be half-drawn if this throws. */
  function applySteps(c: CanvasState, steps: DrawStep[], sources: Map<string, CanvasState>): string[] {
    return steps.map((s, i) => {
      try {
        return `${s.op} ${applyStep(c, s, sources)}`;
      } catch (err) {
        throw new Error(`Step ${i + 1} (${s.op}) failed, nothing was changed: ${(err as Error).message}`);
      }
    });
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
      const sources = await loadBlitSources(steps);
      return edit(a.path, (c) => `Applied ${steps.length} step(s): ${applySteps(c, steps, sources).join(", ")} pixel(s).`);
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
    "create_palette",
    {
      description:
        "Create a palette file of named colours that many sprites can share through paletteProfile. Returns the index of " +
        "each colour, for use in draw steps. Index 0 (transparent) is added for you. Refuses to replace an existing file " +
        "unless overwrite is true.",
      inputSchema: {
        path: z
          .string()
          .min(1)
          .regex(/(?<!\.pxdef)\.json$/i, "must end in .json (and not .pxdef.json, which is for sprites)")
          .describe("Palette file, e.g. art/palette.json"),
        name: z.string().min(1).optional().describe("Palette name (default: the file name)"),
        colors: z
          .array(z.object({ name: z.string().min(1), hex: z.string() }))
          .min(1)
          .max(SYMBOLS.length - 1)
          .describe('Opaque, unique colours, e.g. [{"name": "outline", "hex": "#1A1C2C"}]'),
        overwrite: z
          .boolean()
          .optional()
          .default(false)
          .describe("Sprites keep the colours they were made with: run set_palette on them after changing a palette"),
      },
    },
    safe(async (a) => {
      const abs = await assertWritable(a.path, a.overwrite);
      const content = JSON.stringify({ name: a.name ?? defaultName(a.path), colors: a.colors }, null, 2) + "\n";
      const p = parsePaletteProfile(content, "palette");
      await ws.writeFile(a.path, content);
      return text(
        `Created palette '${p.name}' at ${ws.display(abs)} (${p.palette.length} entries):\n` +
          p.palette.map((hex, i) => `  ${SYMBOLS[i]} [${i}] ${hex} ${p.names[i]}`).join("\n")
      );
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
    "export_stack",
    {
      description:
        "Export a sprite stack for engines that draw the slices themselves: one 1x strip <name>.png (bottom slice first) " +
        "plus <name>.stack.json with slice positions, layerSpacing and yScale.",
      inputSchema: {
        paths: stackPathsArg,
        outputDir: z.string().min(1),
        name: z.string().min(1),
        direction: z.enum(["horizontal", "vertical"]).optional().default("horizontal"),
        extrude: int().min(0).max(8).optional().default(0),
        layerSpacing: layerSpacingArg,
        yScale: yScaleArg,
      },
    },
    safe(async (a) => {
      const slices = await Promise.all(a.paths.map((p) => loadForExport(p)));
      const r = await exportStack(ws, slices, {
        outputDir: a.outputDir,
        name: a.name,
        direction: a.direction,
        extrude: a.extrude,
        layerSpacing: a.layerSpacing,
        yScale: a.yScale,
      });
      return text(
        `Exported a stack of ${r.sliceCount} slice(s) (${r.width}x${r.height}, ${a.direction}):\n` +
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

  /** Lines warning about details too thin to survive turning. paths[z] is the file drawn at layer z. */
  async function thinDetailLines(slices: CanvasState[], paths: string[], look: StackOptions): Promise<string[]> {
    const found = findThinDetails(slices, look);
    if (!found) return ["Not checked for details that disappear when turned: the stack is too large."];
    if (found.length === 0) return [];
    const shown = 12;
    const range = (a: number, b: number) => (a === b ? `${a}` : `${a}..${b}`);
    const lines: string[] = [];
    for (const d of found.slice(0, shown)) {
      const slice = slices[d.firstSlice];
      let label = `colour ${d.colorIndex} (${d.hex})`;
      if (slice.paletteProfile) {
        try {
          const profile = await ws.loadPaletteProfile(slice.paletteProfile);
          if (profile.palette[d.colorIndex] === d.hex) label = `${profile.names[d.colorIndex]} [${d.colorIndex}]`;
        } catch {
          // the hex colour is enough
        }
      }
      // The box alone can look thick enough when the shape inside it isn't
      let shape = "";
      if (d.missing && d.missing.length <= 6) {
        shape = ` (that box has gaps: also fill ${d.missing.map(([x, y]) => `[${x}, ${y}]`).join(", ")})`;
      } else if (d.x1 > d.x0 && d.y1 > d.y0) {
        shape = " (a 1px line inside that box)";
      }
      const files = new Set(paths.slice(d.firstSlice, d.lastSlice + 1).map((p) => defaultName(p)));
      lines.push(
        `  - ${label} at x=${range(d.x0, d.x1)}, y=${range(d.y0, d.y1)}${shape} in ${[...files].join(", ")}: ` +
          `mostly disappears at ${angleList(d.angles)}`
      );
    }
    if (found.length > shown) lines.push(`  - and ${found.length - shown} more`);
    return [
      `WARNING: ${found.length} detail(s) are only 1px thin and drop out at some angles. Fix them with draw by making ` +
        "each at least 2px deep, towards the middle of the object, in every slice listed. Then run preview_stack again:",
      ...lines,
    ];
  }

  server.registerTool(
    "create_stack",
    {
      description:
        "Draw a whole sprite stack in one call and see it turned: a 3D-looking object made of flat horizontal slices. " +
        "Writes slice_00.pxdef.json (bottom), slice_01... into dir and returns an image at 8 angles. If anything fails, " +
        "no files are written. Centre the object with its front facing up. Put side details on the outermost pixels, at " +
        "least 2px deep; the reply warns about any that disappear at some angles. Afterwards, fix slices with draw and check with preview_stack.",
      inputSchema: {
        dir: z.string().min(1).describe("Folder for the slices, e.g. art/truck/slices"),
        width: int().min(1).max(MAX_CANVAS_SIZE).optional().default(32),
        height: int().min(1).max(MAX_CANVAS_SIZE).optional().default(32).describe("Canvas height of each slice (the object's length)"),
        paletteProfile: z.string().optional().describe("Palette file path (see create_palette)"),
        palettePreset: z.string().optional().describe("Built-in starter palette key, e.g. pico8"),
        palette: z.array(z.string()).optional().describe("Hex list; index 0 must be #00000000"),
        slices: z
          .array(
            z.object({
              from: int().min(0).optional().describe("Start from a copy of this earlier slice (0 = first in this list)"),
              steps: z.array(stepSchema).max(200).optional().describe("Drawing steps, the same as in the draw tool"),
              repeat: int().min(1).max(MAX_STACK_SLICES).optional().describe("Use this slice for several layers (default 1)"),
            })
          )
          .min(1)
          .max(MAX_STACK_SLICES)
          .describe("Slices from bottom to top"),
        ...stackLookArgs,
        overwrite: z.boolean().optional().default(false).describe("Replace slice files that already exist"),
      },
    },
    safe(async (a) => {
      const pal = await paletteFor(a);
      const canvases: CanvasState[] = [];
      const files: string[] = [];
      const order: number[] = [];
      for (const [n, spec] of a.slices.entries()) {
        const steps = (spec.steps ?? []) as DrawStep[];
        const name = `slice_${String(n).padStart(2, "0")}`;
        if (spec.from !== undefined && spec.from >= n) {
          throw new Error(`Slice ${n}: from must be an earlier slice (below ${n}), got ${spec.from}.`);
        }
        if (spec.from === undefined && steps.length === 0) throw new Error(`Slice ${n} needs steps, from, or both.`);
        const canvas =
          spec.from === undefined
            ? newCanvas(name, a.width, a.height, pal.palette, pal.profile)
            : { ...cloneCanvas(canvases[spec.from]), name };
        try {
          applySteps(canvas, steps, await loadBlitSources(steps));
        } catch (err) {
          throw new Error(`Slice ${n}: ${(err as Error).message}`);
        }
        canvases.push(canvas);
        files.push(path.join(a.dir, `${name}.pxdef.json`));
        for (let i = 0; i < (spec.repeat ?? 1); i++) order.push(n);
      }

      // Everything that can fail comes before the first write
      const angles = evenAngles(8);
      const layers = order.map((n) => canvases[n]);
      const png = renderStackTurntable(layers, angles, a);
      const warnings = await thinDetailLines(layers, order.map((n) => files[n]), a);
      const targets: string[] = [];
      for (const f of files) targets.push(await assertWritable(f, a.overwrite));
      for (const [n, f] of files.entries()) await ws.saveSprite(f, canvases[n]);

      const shown = targets.map((t) => ws.display(t));
      const lines = [
        `Created ${files.length} slice file(s), ${order.length} layer(s) tall. Angles shown: ${angleList(angles)}.`,
        `Paths for preview_stack and export_stack, bottom to top:`,
        JSON.stringify(order.map((n) => shown[n])),
        ...warnings,
      ];
      const written = new Set(targets.map((t) => path.basename(t)));
      const extra = (await fs.readdir(path.dirname(targets[0])))
        .filter((f) => /^slice_\d+\.pxdef\.json$/.test(f) && !written.has(f))
        .sort();
      if (extra.length) lines.push(`Note: older slices are still in this folder and aren't part of this stack: ${extra.join(", ")}.`);
      return {
        content: [
          { type: "image", data: png.toString("base64"), mimeType: "image/png" },
          { type: "text", text: lines.join("\n") },
        ],
      };
    })
  );

  server.registerTool(
    "preview_stack",
    {
      description:
        "Preview a sprite stack: same-size slices drawn bottom to top and turned, so flat sprites read as one 3D object. " +
        "To draw a new stack, use create_stack. Warns about details so thin that they disappear at some angles. " +
        "Returns an image of the object at several angles. Can also write that PNG (outPath) and a looping GIF of a full turn (outGifPath).",
      inputSchema: {
        paths: stackPathsArg,
        frames: int().min(1).max(MAX_STACK_FRAMES).optional().describe("Evenly spaced angles to show (default 8)"),
        angles: z
          .array(z.number())
          .min(1)
          .max(MAX_STACK_FRAMES)
          .optional()
          .describe("Exact angles in degrees, clockwise (instead of frames)"),
        ...stackLookArgs,
        columns: int().min(1).optional().default(4),
        outPath: z.string().min(1).optional().describe("Also write the PNG here"),
        outGifPath: z.string().min(1).optional().describe("Also write a looping GIF of a full turn here"),
        gifFrames: int().min(2).max(MAX_STACK_FRAMES).optional().default(24),
        fps: z.number().min(1).max(60).optional().default(12.5).describe("GIF speed"),
      },
    },
    safe(async (a) => {
      if (a.frames !== undefined && a.angles) throw new Error("Give either frames or angles, not both.");
      const slices = await Promise.all(a.paths.map((p) => ws.loadSprite(p)));
      const angles = a.angles ?? evenAngles(a.frames ?? 8);
      const look = {
        layerSpacing: a.layerSpacing,
        yScale: a.yScale,
        fillGaps: a.fillGaps,
        groundShadow: a.groundShadow,
        background: a.background,
        grayscale: a.grayscale,
        scale: a.scale,
      };
      // Render everything before writing, so a failure leaves no files behind
      const png = renderStackTurntable(slices, angles, { ...look, columns: a.columns });
      const warnings = await thinDetailLines(slices, a.paths, look);
      const gif = a.outGifPath ? renderStackGif(slices, { ...look, frames: a.gifFrames, fps: a.fps }) : undefined;
      const lines = [
        `Stack of ${slices.length} slice(s) at ${a.scale}x, angles (left to right, top to bottom): ` +
          `${angleList(angles)}.`,
      ];
      if (a.outPath) lines.push(`  PNG: ${ws.display(await ws.writeFile(a.outPath, png))}`);
      if (a.outGifPath && gif) {
        const fps = Math.round(1000 / gifDelayCs(a.fps)) / 10;
        lines.push(
          `  GIF: ${ws.display(await ws.writeFile(a.outGifPath, gif))} ` +
            `(${a.gifFrames} frames at ${fps} fps, ${Math.ceil(gif.length / 1024)} KB)`
        );
      }
      lines.push(...warnings);
      return {
        content: [
          { type: "image", data: png.toString("base64"), mimeType: "image/png" },
          { type: "text", text: lines.join("\n") },
        ],
      };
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
                "3. Silhouette & massing: Block out the primary silhouette cleanly using `draw` (`pixmap`, `ellipse`, `rect`, `rounded_rect`, or `line` + `fill`), keeping 1-2 px transparent margin if an outline will be added.",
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

  server.registerPrompt(
    "create-sprite-stack",
    {
      title: "Create Sprite Stack",
      description: "Workflow for building a 3D-looking object from stacked flat slices, then previewing it turning.",
      argsSchema: {
        subject: z.string().optional().describe("The object to build (e.g. 'police car', 'wooden crate')"),
        size: z.string().optional().describe("Slice canvas size (e.g. '32x32')"),
        slices: z.string().optional().describe("Approximate number of slices (e.g. '10')"),
      },
    },
    async (args) => {
      const subject = args.subject || "small object";
      const size = args.size || "32x32";
      const slices = args.slices || "8-12";
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Build a sprite stack of: ${subject} (${size} slices, about ${slices} of them).`,
                "",
                "A sprite stack is a set of horizontal cross-sections, drawn bottom to top with a small upward offset.",
                "",
                "Workflow:",
                "1. Proportions: decide the width, length and height in pixels first. Height on screen is about slices x layerSpacing, so a low object needs few slices.",
                "2. Palette: make one palette for every slice with `create_palette` (or pick one from `list_palettes`). Keep touching parts clearly different in brightness.",
                `3. Draw: call \`create_stack\` with every slice from bottom to top at ${size}, the object centred and its front facing up. Use \`from\` to build on an earlier slice and \`repeat\` for straight walls.`,
                "4. Details: only the edges of a slice show as walls, so put side details (wheels, windows, lights) on the outermost pixels, at least 2px deep so they do not flicker when turned.",
                "5. Inspect: look at the image `create_stack` returns, then call `preview_stack` with `grayscale: true`. Check every angle for proportions, readable details and a clear front, and fix every thin detail the reply warns about.",
                "6. Refine: fix slices with `draw` and preview again until it reads well at every angle.",
                "7. Export: `export_stack` for engines that stack slices at runtime, `export_defold_atlas` for Defold, and `preview_stack` with `outGifPath` for a turning GIF.",
              ].join("\n"),
            },
          },
        ],
      };
    }
  );

  return server;
}
