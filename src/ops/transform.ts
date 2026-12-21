import { nearestColorIndex, parseHexColor } from "../palette.js";
import { MAX_CANVAS_SIZE, validateSlice9 } from "../sprite.js";
import type { CanvasState } from "../types.js";
import { assertColor, assertInt, assertInts, inside, plot } from "./core.js";

/** Moving and resizing pixels: mirror, shift, resize, crop and blit. */

/** Copies one half onto the other, mirrored. With an odd width the middle column stays as it is. */
export function mirrorX(c: CanvasState, from: "left" | "right" = "left"): number {
  let n = 0;
  const half = Math.floor(c.width / 2);
  for (let y = 0; y < c.height; y++) {
    for (let i = 0; i < half; i++) {
      const left = i;
      const right = c.width - 1 - i;
      if (from === "left") c.pixels[y]![right] = c.pixels[y]![left]!;
      else c.pixels[y]![left] = c.pixels[y]![right]!;
      n++;
    }
  }
  return n;
}

export function mirrorY(c: CanvasState, from: "top" | "bottom" = "top"): number {
  let n = 0;
  const half = Math.floor(c.height / 2);
  for (let i = 0; i < half; i++) {
    const top = i;
    const bottom = c.height - 1 - i;
    if (from === "top") c.pixels[bottom] = [...c.pixels[top]!];
    else c.pixels[top] = [...c.pixels[bottom]!];
    n += c.width;
  }
  return n;
}

/** Shifts every pixel by (dx, dy), clipping at edges or wrapping modulo dimensions when wrap=true. */
export function shift(c: CanvasState, dx: number, dy: number, wrap = false): number {
  assertInt("dx", dx);
  assertInt("dy", dy);
  const src = c.pixels.map((r) => [...r]);
  for (const row of c.pixels) row.fill(0);
  let n = 0;
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      const ci = src[y]![x]!;
      if (ci === 0) continue;
      let nx = x + dx;
      let ny = y + dy;
      if (wrap) {
        nx = ((nx % c.width) + c.width) % c.width;
        ny = ((ny % c.height) + c.height) % c.height;
      }
      if (inside(c, nx, ny)) {
        c.pixels[ny]![nx] = ci;
        n++;
      }
    }
  }
  return n;
}

export type ResizeAnchor =
  "top-left" | "top" | "top-right" | "left" | "center" | "right" | "bottom-left" | "bottom" | "bottom-right";

export interface ContentBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

/** Returns tight bounding box of non-transparent pixels, or null if the canvas is completely empty. */
export function contentBounds(c: CanvasState): ContentBounds | null {
  let minX = c.width;
  let minY = c.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      if (c.pixels[y]![x]! === 0) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  return maxX >= minX ? { minX, minY, maxX, maxY, width: maxX - minX + 1, height: maxY - minY + 1 } : null;
}

function makeEmptyGrid(width: number, height: number): number[][] {
  return Array.from({ length: height }, () => Array<number>(width).fill(0));
}

/** Resizes a canvas to (width, height), keeping artwork aligned to anchor. Pixels outside new bounds are clipped. */
export function resizeCanvas(
  c: CanvasState,
  width: number,
  height: number,
  anchor: ResizeAnchor = "top-left",
  opts: { clearSlice9IfInvalid?: boolean } = {}
): { oldWidth: number; oldHeight: number; clippedPixels: number; clearedSlice9: boolean } {
  assertInt("width", width);
  assertInt("height", height);
  if (width < 1 || width > MAX_CANVAS_SIZE || height < 1 || height > MAX_CANVAS_SIZE) {
    throw new Error(`Canvas size must be 1..${MAX_CANVAS_SIZE}, got ${width}x${height}.`);
  }

  let clearedSlice9 = false;
  if (c.slice9) {
    try {
      validateSlice9(c.slice9, width, height);
    } catch (err) {
      if (opts.clearSlice9IfInvalid) {
        delete c.slice9;
        clearedSlice9 = true;
      } else {
        throw new Error(`${(err as Error).message} Pass clearSlice9IfInvalid: true to clear slice9 when shrinking.`);
      }
    }
  }

  const oldWidth = c.width;
  const oldHeight = c.height;
  const horiz =
    anchor === "top-left" || anchor === "left" || anchor === "bottom-left"
      ? 0
      : anchor === "top-right" || anchor === "right" || anchor === "bottom-right"
        ? width - oldWidth
        : Math.floor((width - oldWidth) / 2);
  const vert =
    anchor === "top-left" || anchor === "top" || anchor === "top-right"
      ? 0
      : anchor === "bottom-left" || anchor === "bottom" || anchor === "bottom-right"
        ? height - oldHeight
        : Math.floor((height - oldHeight) / 2);

  const next = makeEmptyGrid(width, height);
  let clippedPixels = 0;
  for (let sy = 0; sy < oldHeight; sy++) {
    for (let sx = 0; sx < oldWidth; sx++) {
      const ci = c.pixels[sy]![sx]!;
      const dx = sx + horiz;
      const dy = sy + vert;
      if (dx >= 0 && dx < width && dy >= 0 && dy < height) {
        next[dy]![dx] = ci;
      } else if (ci !== 0) {
        clippedPixels++;
      }
    }
  }

  c.width = width;
  c.height = height;
  c.pixels = next;
  return { oldWidth, oldHeight, clippedPixels, clearedSlice9 };
}

/** Crops transparent margins around artwork, adding optional uniform transparent padding. */
export function cropToContent(
  c: CanvasState,
  padding = 0,
  given?: ContentBounds | null
): { oldWidth: number; oldHeight: number; minX: number; minY: number; width: number; height: number } {
  assertInt("padding", padding);
  if (padding < 0) throw new Error(`padding must be >= 0, got ${padding}.`);

  const bounds = given === undefined ? contentBounds(c) : given;
  if (!bounds) {
    throw new Error("Cannot crop an empty canvas (all pixels are transparent).");
  }

  const width = bounds.width + padding * 2;
  const height = bounds.height + padding * 2;
  if (width > MAX_CANVAS_SIZE || height > MAX_CANVAS_SIZE) {
    throw new Error(`Cropped size ${width}x${height} exceeds max ${MAX_CANVAS_SIZE}x${MAX_CANVAS_SIZE}.`);
  }

  const oldWidth = c.width;
  const oldHeight = c.height;

  if (c.slice9) {
    const [left, top, right, bottom] = c.slice9;
    const croppedRightMargin = oldWidth - 1 - bounds.maxX;
    const croppedBottomMargin = oldHeight - 1 - bounds.maxY;
    const adjusted: [number, number, number, number] = [
      Math.max(0, left - bounds.minX + padding),
      Math.max(0, top - bounds.minY + padding),
      Math.max(0, right - croppedRightMargin + padding),
      Math.max(0, bottom - croppedBottomMargin + padding),
    ];
    c.slice9 = validateSlice9(adjusted, width, height);
  }

  const next = makeEmptyGrid(width, height);
  for (let sy = bounds.minY; sy <= bounds.maxY; sy++) {
    for (let sx = bounds.minX; sx <= bounds.maxX; sx++) {
      next[sy - bounds.minY + padding]![sx - bounds.minX + padding] = c.pixels[sy]![sx]!;
    }
  }

  c.width = width;
  c.height = height;
  c.pixels = next;
  return { oldWidth, oldHeight, minX: bounds.minX, minY: bounds.minY, width, height };
}

/**
 * Copies pixels from src canvas (sub-region sx, sy, sw, sh) onto dest. The region is flipped first, then turned
 * clockwise, and (destX, destY) is where the top-left corner of the result goes.
 */
export function blitCanvas(
  dest: CanvasState,
  src: CanvasState,
  destX = 0,
  destY = 0,
  sx = 0,
  sy = 0,
  sw?: number,
  sh?: number,
  skipZero = true,
  mapColors: "index" | "nearest" = "index",
  flip?: "h" | "v",
  rotate: 0 | 90 | 180 | 270 = 0
): number {
  const copyW = sw ?? src.width - sx;
  const copyH = sh ?? src.height - sy;
  assertInts({ x: destX, y: destY, sx, sy, width: copyW, height: copyH });
  if (copyW < 1 || copyH < 1) throw new Error(`Blit region must be at least 1x1, got ${copyW}x${copyH}.`);

  const mappedIndex = new Map<number, number>([[0, 0]]);
  const resolveIndex = (srcIndex: number): number => {
    if (mapColors === "index" || srcIndex === 0) {
      assertColor(dest, srcIndex);
      return srcIndex;
    }
    const cached = mappedIndex.get(srcIndex);
    if (cached !== undefined) return cached;
    if (srcIndex < 0 || srcIndex >= src.palette.length) {
      throw new Error(`Source colorIndex ${srcIndex} out of bounds [0, ${src.palette.length - 1}].`);
    }
    const { normalized, rgba } = parseHexColor(src.palette[srcIndex]!);
    const exact = dest.palette.findIndex((hex, idx) => idx > 0 && hex === normalized);
    const destIndex = exact > 0 ? exact : nearestColorIndex(dest.palette, rgba.r, rgba.g, rgba.b);
    mappedIndex.set(srcIndex, destIndex);
    return destIndex;
  };

  // Where a pixel of the region lands, counted from the result's top-left corner
  const place = (col: number, row: number): [number, number] => {
    const x = flip === "h" ? copyW - 1 - col : col;
    const y = flip === "v" ? copyH - 1 - row : row;
    if (rotate === 90) return [copyH - 1 - y, x];
    if (rotate === 180) return [copyW - 1 - x, copyH - 1 - y];
    if (rotate === 270) return [y, copyW - 1 - x];
    return [x, y];
  };

  let n = 0;
  // Only rows and columns that exist in the source can copy anything
  const [row0, row1] = [Math.max(0, -sy), Math.min(copyH, src.height - sy)];
  const [col0, col1] = [Math.max(0, -sx), Math.min(copyW, src.width - sx)];
  for (let row = row0; row < row1; row++) {
    const srcY = sy + row;
    if (srcY < 0 || srcY >= src.height) continue;
    for (let col = col0; col < col1; col++) {
      const srcX = sx + col;
      if (srcX < 0 || srcX >= src.width) continue;
      const ci = src.pixels[srcY]![srcX]!;
      if (skipZero && ci === 0) continue;
      const [dx, dy] = place(col, row);
      n += plot(dest, destX + dx, destY + dy, resolveIndex(ci));
    }
  }
  return n;
}

/** Flips the whole canvas, horizontally (h) or vertically (v); 9-slice insets follow. */
export function flipCanvas(c: CanvasState, axis: "h" | "v"): number {
  if (axis === "h") c.pixels = c.pixels.map((row) => [...row].reverse());
  else c.pixels = [...c.pixels].reverse().map((row) => [...row]);
  if (c.slice9) {
    const [l, t, r, b] = c.slice9;
    c.slice9 = axis === "h" ? [r, t, l, b] : [l, b, r, t];
  }
  return c.width * c.height;
}

/** Rotates the whole canvas clockwise by 90, 180 or 270 degrees; width and height swap for 90 and 270. */
export function rotateCanvas(c: CanvasState, degrees: 90 | 180 | 270): number {
  for (let turn = 0; turn < degrees / 90; turn++) {
    const { width: w, height: h } = c;
    const src = c.pixels;
    c.pixels = Array.from({ length: w }, (_, ny) => Array.from({ length: h }, (_, nx) => src[h - 1 - nx]![ny]!));
    c.width = h;
    c.height = w;
    if (c.slice9) {
      const [l, t, r, b] = c.slice9;
      c.slice9 = [b, l, t, r];
    }
  }
  return c.width * c.height;
}

/** Scales the whole canvas up by a whole number (nearest neighbour), up to the canvas size limit. */
export function scaleCanvas(c: CanvasState, factor: number): number {
  if (!Number.isInteger(factor) || factor < 2)
    throw new Error(`scale must be a whole number of at least 2, got ${factor}.`);
  const w = c.width * factor;
  const h = c.height * factor;
  if (w > MAX_CANVAS_SIZE || h > MAX_CANVAS_SIZE) {
    throw new Error(
      `Scaling ${c.width}x${c.height} by ${factor} gives ${w}x${h}; the limit is ${MAX_CANVAS_SIZE} per side.`
    );
  }
  const src = c.pixels;
  c.pixels = Array.from({ length: h }, (_, y) =>
    Array.from({ length: w }, (_, x) => src[Math.floor(y / factor)]![Math.floor(x / factor)]!)
  );
  c.width = w;
  c.height = h;
  if (c.slice9) c.slice9 = c.slice9.map((v) => v * factor) as typeof c.slice9;
  return w * h;
}
