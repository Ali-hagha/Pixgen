import {
  checkDuration,
  checkLayerName,
  checkTags,
  cloneDoc,
  DEFAULT_FRAME_MS,
  getDoc,
  MAX_FRAMES,
  MAX_LAYERS,
  setDoc,
} from "./doc.js";
import { TRANSPARENT_HEX, validatePalette } from "./palette.js";
import { parseTilesetInfo } from "./tileset.js";
import type { AnimationTag, CanvasState, LayerInfo, Slice9Insets, SpriteDoc, TilesetInfo } from "./types.js";

/** One character per palette index in sprite files and ASCII previews ('.' is transparent). */
export const SYMBOLS = ".123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
export const MAX_COLORS = SYMBOLS.length;
export const MAX_CANVAS_SIZE = 128;

/**
 * A sprite on disk (`*.pxdef.json`). Rows are strings, one character per pixel, so a change to a sprite is a
 * readable line diff in git. Version 1 has one image in `rows`; version 2 (written only when a sprite has frames,
 * layers or tags) has `frames` instead, each with `rows`, or with `cels` (one rows array per layer) when there are
 * several layers.
 */
export interface SpriteFile {
  format: "pxdef";
  version: 1 | 2;
  name: string;
  width: number;
  height: number;
  paletteProfile?: string;
  slice9?: Slice9Insets;
  palette: string[];
  rows?: string[];
  tileset?: TilesetInfo;
  layers?: LayerInfo[];
  frames?: Array<{ durationMs?: number; rows?: string[]; cels?: string[][] }>;
  tags?: AnimationTag[];
}

export const LATEST_SPRITE_VERSION = 2;

export function validateSlice9(slice9: unknown, width: number, height: number): Slice9Insets {
  if (!Array.isArray(slice9) || slice9.length !== 4) {
    throw new Error("slice9 must be a 4-element array [left, top, right, bottom].");
  }
  const nums = slice9.map((n, i) => {
    if (!Number.isInteger(n) || n < 0) {
      throw new Error(`slice9[${i}] must be a non-negative integer, got ${n}.`);
    }
    return n as number;
  }) as Slice9Insets;
  if (nums[0] + nums[2] >= width) {
    throw new Error(`slice9 horizontal insets (${nums[0]} + ${nums[2]}) must be less than width (${width}).`);
  }
  if (nums[1] + nums[3] >= height) {
    throw new Error(`slice9 vertical insets (${nums[1]} + ${nums[3]}) must be less than height (${height}).`);
  }
  return nums;
}

function assertSize(label: string, n: number): void {
  if (!Number.isInteger(n) || n < 1 || n > MAX_CANVAS_SIZE) {
    throw new Error(`Canvas ${label} must be an integer between 1 and ${MAX_CANVAS_SIZE}, got ${n}.`);
  }
}

export function newCanvas(
  name: string,
  width: number,
  height: number,
  palette: string[],
  paletteProfile?: string,
  slice9?: Slice9Insets
): CanvasState {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error("Sprite name must be a non-empty string.");
  }
  assertSize("width", width);
  assertSize("height", height);
  const validated = validatePalette(palette);
  if (validated.length > MAX_COLORS) {
    throw new Error(`A palette can have at most ${MAX_COLORS} entries (one symbol each), got ${validated.length}.`);
  }
  const validSlice9 = slice9 ? validateSlice9(slice9, width, height) : undefined;
  return {
    name: trimmed,
    width,
    height,
    pixels: Array.from({ length: height }, () => Array<number>(width).fill(0)),
    palette: validated,
    ...(paletteProfile ? { paletteProfile } : {}),
    ...(validSlice9 ? { slice9: validSlice9 } : {}),
  };
}

export function cloneCanvas(c: CanvasState): CanvasState {
  return {
    ...c,
    pixels: c.pixels.map((row) => [...row]),
    palette: [...c.palette],
    ...(c.slice9 ? { slice9: [...c.slice9] as Slice9Insets } : {}),
    ...(c.doc ? { doc: cloneDoc(c.doc) } : {}),
    ...(c.tileset ? { tileset: structuredClone(c.tileset) } : {}),
  };
}

const toRows = (grid: number[][]) => grid.map((row) => row.map((i) => SYMBOLS[i]).join(""));

export function toSpriteFile(c: CanvasState): SpriteFile {
  const head = {
    format: "pxdef" as const,
    version: (c.doc || c.tileset ? 2 : 1) as 1 | 2,
    name: c.name,
    width: c.width,
    height: c.height,
    ...(c.paletteProfile ? { paletteProfile: c.paletteProfile } : {}),
    ...(c.slice9 ? { slice9: [...c.slice9] as Slice9Insets } : {}),
    palette: c.palette,
  };
  if (!c.doc && !c.tileset) return { ...head, rows: toRows(c.pixels) };
  const { layers, frames, tags } = getDoc(c);
  const layered = layers.length > 1;
  return {
    ...head,
    ...(c.tileset ? { tileset: structuredClone(c.tileset) } : {}),
    ...(c.doc ? { layers: layers.map((l) => ({ name: l.name, visible: l.visible })) } : {}),
    frames: frames.map((f) =>
      layered
        ? { durationMs: f.durationMs, cels: f.cels.map(toRows) }
        : { durationMs: f.durationMs, rows: toRows(f.cels[0]!) }
    ),
    ...(tags.length
      ? { tags: tags.map((t) => ({ name: t.name, from: t.from, to: t.to, direction: t.direction })) }
      : {}),
  };
}

export function serializeSprite(c: CanvasState): string {
  return `${JSON.stringify(toSpriteFile(c), null, 2)}\n`;
}

/** Parses and validates a sprite file's text. Throws with a clear message on anything malformed. */
export function parseSprite(text: string, label = "sprite"): CanvasState {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`${label} is not valid JSON: ${(err as Error).message}`);
  }
  const f = raw as Partial<SpriteFile>;
  if (f?.format !== "pxdef" || (f.version !== 1 && f.version !== 2)) {
    const newer = f?.format === "pxdef" && typeof f.version === "number" && f.version > LATEST_SPRITE_VERSION;
    throw new Error(
      newer
        ? `${label} is a pxdef version ${f.version} file; this Pixgen reads up to version ${LATEST_SPRITE_VERSION}. Update Pixgen.`
        : `${label} is not a pxdef sprite file.`
    );
  }
  if (!Array.isArray(f.palette)) throw new Error(`${label} needs a "palette" array.`);
  if (f.paletteProfile !== undefined && typeof f.paletteProfile !== "string") {
    throw new Error(`${label}: "paletteProfile" must be a string.`);
  }
  const width = f.width ?? 0;
  const height = f.height ?? 0;
  const canvas = newCanvas(String(f.name ?? ""), width, height, f.palette, f.paletteProfile, f.slice9);

  const parseRows = (rows: unknown, where: string): number[][] => {
    if (!Array.isArray(rows)) throw new Error(`${label}: ${where} needs a "rows" array.`);
    if (rows.length !== height) throw new Error(`${label}: ${where} has ${rows.length} rows, expected ${height}.`);
    return rows.map((row, y) => {
      if (typeof row !== "string" || row.length !== width) {
        throw new Error(`${label}: ${where} row ${y} must be a string of ${width} characters.`);
      }
      return Array.from({ length: width }, (_, x) => {
        const idx = SYMBOLS.indexOf(row[x]!);
        if (idx < 0 || idx >= canvas.palette.length) {
          throw new Error(
            `${label}: ${where} row ${y} column ${x} uses '${row[x]}', which isn't a colour in this sprite's palette.`
          );
        }
        return idx;
      });
    });
  };

  if (f.version === 1) {
    canvas.pixels = parseRows(f.rows, "the sprite");
    return canvas;
  }

  if (!Array.isArray(f.frames) || f.frames.length < 1 || f.frames.length > MAX_FRAMES) {
    throw new Error(`${label}: a version 2 sprite needs a "frames" array of 1..${MAX_FRAMES} frames.`);
  }
  const rawLayers = f.layers ?? [{ name: "Layer 1", visible: true }];
  if (!Array.isArray(rawLayers) || rawLayers.length < 1 || rawLayers.length > MAX_LAYERS) {
    throw new Error(`${label}: "layers" must list 1..${MAX_LAYERS} layers.`);
  }
  const layers: LayerInfo[] = [];
  for (const [i, l] of rawLayers.entries()) {
    if (typeof l?.name !== "string") throw new Error(`${label}: layer ${i} needs a name.`);
    layers.push({ name: checkLayerName(l.name, layers), visible: l.visible !== false });
  }
  const doc: SpriteDoc = {
    layers,
    frames: f.frames.map((fr, i) => {
      const durationMs = fr?.durationMs ?? DEFAULT_FRAME_MS;
      try {
        checkDuration(durationMs);
      } catch (err) {
        throw new Error(`${label}: frame ${i}: ${(err as Error).message}`);
      }
      if (layers.length === 1 && fr?.rows) return { durationMs, cels: [parseRows(fr.rows, `frame ${i}`)] };
      if (!Array.isArray(fr?.cels) || fr.cels.length !== layers.length) {
        throw new Error(`${label}: frame ${i} needs "cels" with one rows array per layer (${layers.length}).`);
      }
      return { durationMs, cels: fr.cels.map((rows, li) => parseRows(rows, `frame ${i} layer ${li}`)) };
    }),
    tags: (Array.isArray(f.tags) ? f.tags : []).map((t) => ({
      name: String(t?.name ?? ""),
      from: t?.from,
      to: t?.to,
      direction: t?.direction ?? "forward",
    })),
  };
  try {
    checkTags(doc);
  } catch (err) {
    throw new Error(`${label}: ${(err as Error).message}`);
  }
  setDoc(canvas, doc);
  if (f.tileset !== undefined) {
    try {
      canvas.tileset = parseTilesetInfo(f.tileset, width, height);
    } catch (err) {
      throw new Error(`${label}: ${(err as Error).message}`);
    }
  }
  return canvas;
}

export function asciiPreview(c: CanvasState): string {
  const { width, height, pixels, palette, name } = c;
  const lines: string[] = [`Canvas: ${name} (${width}x${height})`];
  const labelWidth = Math.max(2, String(height - 1).length);
  const indent = " ".repeat(labelWidth + 2);
  if (width > 10) {
    lines.push(indent + Array.from({ length: width }, (_, x) => Math.floor(x / 10) % 10).join(""));
  }
  lines.push(indent + Array.from({ length: width }, (_, x) => x % 10).join(""));
  for (let y = 0; y < height; y++) {
    lines.push(`${String(y).padStart(labelWidth, "0")}: ${pixels[y]!.map((i) => SYMBOLS[i]).join("")}`);
  }
  lines.push("", "Palette:");
  palette.forEach((hex, i) => {
    lines.push(`  ${SYMBOLS[i]} = [${i}] ${hex === TRANSPARENT_HEX ? `${hex} (transparent)` : hex}`);
  });
  return lines.join("\n");
}
