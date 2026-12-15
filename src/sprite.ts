import { TRANSPARENT_HEX, validatePalette } from "./palette.js";
import type { CanvasState, Slice9Insets } from "./types.js";

/** One character per palette index in sprite files and ASCII previews ('.' is transparent). */
export const SYMBOLS =
  ".123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
export const MAX_COLORS = SYMBOLS.length;
export const MAX_CANVAS_SIZE = 128;

/**
 * A sprite on disk (`*.pxdef.json`). Rows are strings, one character per pixel, so a change to a sprite is a
 * readable line diff in git.
 */
export interface SpriteFile {
  format: "pxdef";
  version: 1;
  name: string;
  width: number;
  height: number;
  paletteProfile?: string;
  slice9?: Slice9Insets;
  palette: string[];
  rows: string[];
}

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
    throw new Error(
      `Canvas ${label} must be an integer between 1 and ${MAX_CANVAS_SIZE}, got ${n}.`
    );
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
    throw new Error(
      `A palette can have at most ${MAX_COLORS} entries (one symbol each), got ${validated.length}.`
    );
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
  };
}

export function toSpriteFile(c: CanvasState): SpriteFile {
  return {
    format: "pxdef",
    version: 1,
    name: c.name,
    width: c.width,
    height: c.height,
    ...(c.paletteProfile ? { paletteProfile: c.paletteProfile } : {}),
    ...(c.slice9 ? { slice9: [...c.slice9] as Slice9Insets } : {}),
    palette: c.palette,
    rows: c.pixels.map((row) => row.map((i) => SYMBOLS[i]).join("")),
  };
}

export function serializeSprite(c: CanvasState): string {
  return JSON.stringify(toSpriteFile(c), null, 2) + "\n";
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
  if (!f || f.format !== "pxdef" || f.version !== 1) {
    throw new Error(`${label} is not a pxdef v1 sprite file.`);
  }
  if (!Array.isArray(f.palette) || !Array.isArray(f.rows)) {
    throw new Error(`${label} needs "palette" and "rows" arrays.`);
  }
  const width = f.width ?? 0;
  const height = f.height ?? 0;
  const canvas = newCanvas(
    String(f.name ?? ""),
    width,
    height,
    f.palette,
    f.paletteProfile,
    f.slice9
  );
  if (f.rows.length !== height) {
    throw new Error(`${label}: expected ${height} rows, found ${f.rows.length}.`);
  }
  f.rows.forEach((row, y) => {
    if (typeof row !== "string" || row.length !== width) {
      throw new Error(`${label}: row ${y} must be a string of ${width} characters.`);
    }
    for (let x = 0; x < width; x++) {
      const idx = SYMBOLS.indexOf(row[x]);
      if (idx < 0 || idx >= canvas.palette.length) {
        throw new Error(
          `${label}: row ${y} column ${x} uses '${row[x]}', which isn't a colour in this sprite's palette.`
        );
      }
      canvas.pixels[y][x] = idx;
    }
  });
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
    lines.push(`${String(y).padStart(labelWidth, "0")}: ${pixels[y].map((i) => SYMBOLS[i]).join("")}`);
  }
  lines.push("", "Palette:");
  palette.forEach((hex, i) => {
    lines.push(`  ${SYMBOLS[i]} = [${i}] ${hex === TRANSPARENT_HEX ? `${hex} (transparent)` : hex}`);
  });
  return lines.join("\n");
}
