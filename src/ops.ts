import { nearestColorIndex, parseHexColor } from "./palette.js";
import { MAX_CANVAS_SIZE, validateSlice9 } from "./sprite.js";
import type { CanvasState, PixelTuple } from "./types.js";

/**
 * Drawing operations on an indexed canvas. Shapes are clipped at the canvas edge (only single pixels given by
 * coordinate are strict), and every colour index is checked against the palette.
 */

export function assertColor(c: CanvasState, colorIndex: number): void {
  if (!Number.isInteger(colorIndex) || colorIndex < 0 || colorIndex >= c.palette.length) {
    throw new Error(`colorIndex ${colorIndex} out of bounds [0, ${c.palette.length - 1}].`);
  }
}

function assertInt(label: string, n: number): void {
  if (!Number.isInteger(n)) {
    throw new Error(`${label} must be an integer, got ${n}.`);
  }
}

function inside(c: CanvasState, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < c.width && y < c.height;
}

/** Sets one pixel if it's on the canvas; returns 1 if set. */
function plot(c: CanvasState, x: number, y: number, ci: number): number {
  if (!inside(c, x, y)) return 0;
  c.pixels[y][x] = ci;
  return 1;
}

/** Strict: every pixel must be on the canvas (a coordinate list is never "roughly right"). */
export function setPixels(c: CanvasState, pixels: PixelTuple[]): number {
  if (!Array.isArray(pixels) || pixels.length === 0) {
    throw new Error("pixels must be a non-empty array of [x, y, colorIndex].");
  }
  for (const [x, y, ci] of pixels) {
    if (!Number.isInteger(x) || x < 0 || x >= c.width) {
      throw new Error(`x coordinate ${x} out of bounds [0, ${c.width - 1}].`);
    }
    if (!Number.isInteger(y) || y < 0 || y >= c.height) {
      throw new Error(`y coordinate ${y} out of bounds [0, ${c.height - 1}].`);
    }
    assertColor(c, ci);
  }
  for (const [x, y, ci] of pixels) c.pixels[y][x] = ci;
  return pixels.length;
}

/** Filled rectangle, or its 1-pixel border; trimmed at the canvas edge. */
export function rect(
  c: CanvasState,
  x: number,
  y: number,
  w: number,
  h: number,
  ci: number,
  filled = true
): number {
  [["x", x], ["y", y], ["width", w], ["height", h]].forEach(([l, n]) => assertInt(l as string, n as number));
  if (w < 1 || h < 1) throw new Error(`Rectangle size must be at least 1x1, got ${w}x${h}.`);
  assertColor(c, ci);
  let n = 0;
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      const edge = yy === y || yy === y + h - 1 || xx === x || xx === x + w - 1;
      if (filled || edge) n += plot(c, xx, yy, ci);
    }
  }
  return n;
}

/** Bresenham line between two points (inclusive), trimmed at the canvas edge. */
export function line(c: CanvasState, x0: number, y0: number, x1: number, y1: number, ci: number): number {
  [x0, y0, x1, y1].forEach((n, i) => assertInt(["x1", "y1", "x2", "y2"][i], n));
  assertColor(c, ci);
  let n = 0;
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let x = x0;
  let y = y0;
  for (;;) {
    n += plot(c, x, y, ci);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
  return n;
}

/** Pixels (as a mask) of the ellipse that fits the box x, y, w, h; a w x w box gives a circle. */
function ellipseMask(x: number, y: number, w: number, h: number): Set<string> {
  const mask = new Set<string>();
  const cx = x + w / 2;
  const cy = y + h / 2;
  const rx = w / 2;
  const ry = h / 2;
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      const nx = (xx + 0.5 - cx) / rx;
      const ny = (yy + 0.5 - cy) / ry;
      if (nx * nx + ny * ny <= 1.0001) mask.add(`${xx},${yy}`);
    }
  }
  return mask;
}

/** Ellipse inscribed in the box (filled, or only its 1-pixel outline); trimmed at the canvas edge. */
export function ellipse(
  c: CanvasState,
  x: number,
  y: number,
  w: number,
  h: number,
  ci: number,
  filled = true
): number {
  [["x", x], ["y", y], ["width", w], ["height", h]].forEach(([l, n]) => assertInt(l as string, n as number));
  if (w < 1 || h < 1) throw new Error(`Ellipse box must be at least 1x1, got ${w}x${h}.`);
  assertColor(c, ci);
  const mask = ellipseMask(x, y, w, h);
  let n = 0;
  if (filled) {
    for (const key of mask) {
      const [xx, yy] = key.split(",").map(Number);
      n += plot(c, xx, yy, ci);
    }
    return n;
  }
  // Outline: pixels on the edge of the mask...
  const edge = new Set<string>();
  for (const key of mask) {
    const [xx, yy] = key.split(",").map(Number);
    if (
      !mask.has(`${xx - 1},${yy}`) ||
      !mask.has(`${xx + 1},${yy}`) ||
      !mask.has(`${xx},${yy - 1}`) ||
      !mask.has(`${xx},${yy + 1}`)
    ) {
      edge.add(key);
    }
  }
  // ...minus doubled corners: a pixel whose only edge neighbours are one beside it and one above/below it, which
  // touch each other diagonally, so the line stays one pixel thick and connected without it.
  const has = (xx: number, yy: number) => edge.has(`${xx},${yy}`);
  for (const key of edge) {
    const [xx, yy] = key.split(",").map(Number);
    const around: Array<[number, number]> = [];
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && has(xx + dx, yy + dy)) around.push([dx, dy]);
    const corner =
      around.length === 2 &&
      around.some(([dx, dy]) => dy === 0 && dx !== 0) &&
      around.some(([dx, dy]) => dx === 0 && dy !== 0);
    if (!corner) n += plot(c, xx, yy, ci);
  }
  return n;
}

/** Fills the 4-connected area of the colour at (x, y) with ci. */
export function floodFill(c: CanvasState, x: number, y: number, ci: number): number {
  assertInt("x", x);
  assertInt("y", y);
  if (!inside(c, x, y)) {
    throw new Error(`Fill start (${x}, ${y}) is outside the ${c.width}x${c.height} canvas.`);
  }
  assertColor(c, ci);
  const target = c.pixels[y][x];
  if (target === ci) return 0;
  let n = 0;
  const stack: Array<[number, number]> = [[x, y]];
  while (stack.length) {
    const [px, py] = stack.pop()!;
    if (!inside(c, px, py) || c.pixels[py][px] !== target) continue;
    c.pixels[py][px] = ci;
    n++;
    stack.push([px + 1, py], [px - 1, py], [px, py + 1], [px, py - 1]);
  }
  return n;
}

/** Copies one half onto the other, mirrored. With an odd width the middle column stays as it is. */
export function mirrorX(c: CanvasState, from: "left" | "right" = "left"): number {
  let n = 0;
  const half = Math.floor(c.width / 2);
  for (let y = 0; y < c.height; y++) {
    for (let i = 0; i < half; i++) {
      const left = i;
      const right = c.width - 1 - i;
      if (from === "left") c.pixels[y][right] = c.pixels[y][left];
      else c.pixels[y][left] = c.pixels[y][right];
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
    if (from === "top") c.pixels[bottom] = [...c.pixels[top]];
    else c.pixels[top] = [...c.pixels[bottom]];
    n += c.width;
  }
  return n;
}

/**
 * Draws a 1-pixel outline around everything that isn't transparent: each transparent pixel touching a coloured
 * one (side by side, or also diagonally with corners=true) becomes ci.
 */
export function outline(c: CanvasState, ci: number, corners = false): number {
  assertColor(c, ci);
  if (ci === 0) throw new Error("The outline colour can't be transparent (index 0).");
  const dirs: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  if (corners) dirs.push([1, 1], [1, -1], [-1, 1], [-1, -1]);
  const targets: Array<[number, number]> = [];
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      if (c.pixels[y][x] !== 0) continue;
      if (dirs.some(([dx, dy]) => inside(c, x + dx, y + dy) && c.pixels[y + dy][x + dx] !== 0)) {
        targets.push([x, y]);
      }
    }
  }
  for (const [x, y] of targets) c.pixels[y][x] = ci;
  return targets.length;
}

/** Replaces every pixel of one colour with another. */
export function replaceColor(c: CanvasState, fromIndex: number, toIndex: number): number {
  assertColor(c, fromIndex);
  assertColor(c, toIndex);
  let n = 0;
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      if (c.pixels[y][x] === fromIndex) {
        c.pixels[y][x] = toIndex;
        n++;
      }
    }
  }
  return n;
}

export function clear(c: CanvasState): number {
  for (const row of c.pixels) row.fill(0);
  return c.width * c.height;
}

/** Checks if (px, py) lies inside a rounded rectangle of bounds (x, y, w, h) with corner radius r. */
function inRoundedRect(px: number, py: number, x: number, y: number, w: number, h: number, r: number): boolean {
  if (px < x || py < y || px >= x + w || py >= y + h) return false;
  if (r <= 0) return true;
  const rx = Math.min(r, Math.floor(w / 2));
  const ry = Math.min(r, Math.floor(h / 2));
  const rr = Math.min(rx, ry);
  if (rr <= 0) return true;
  // Determine if pixel is in one of the 4 corner squares of size rr x rr
  const left = px < x + rr;
  const right = px >= x + w - rr;
  const top = py < y + rr;
  const bottom = py >= y + h - rr;
  if (!(left || right) || !(top || bottom)) return true;
  const cx = left ? x + rr : x + w - rr;
  const cy = top ? y + rr : y + h - rr;
  const dx = px + 0.5 - cx;
  const dy = py + 0.5 - cy;
  return dx * dx + dy * dy <= rr * rr - 0.6;
}

/** Filled or 1-pixel bordered rounded rectangle, trimmed at the canvas edge. */
export function roundedRect(
  c: CanvasState,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  ci: number,
  filled = true
): number {
  [["x", x], ["y", y], ["width", w], ["height", h], ["radius", radius]].forEach(([l, n]) =>
    assertInt(l as string, n as number)
  );
  if (w < 1 || h < 1) throw new Error(`Rounded rectangle size must be at least 1x1, got ${w}x${h}.`);
  if (radius < 0) throw new Error(`radius must be non-negative, got ${radius}.`);
  assertColor(c, ci);
  let n = 0;
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      if (!inRoundedRect(xx, yy, x, y, w, h, radius)) continue;
      if (filled) {
        n += plot(c, xx, yy, ci);
      } else {
        const edge =
          !inRoundedRect(xx - 1, yy, x, y, w, h, radius) ||
          !inRoundedRect(xx + 1, yy, x, y, w, h, radius) ||
          !inRoundedRect(xx, yy - 1, x, y, w, h, radius) ||
          !inRoundedRect(xx, yy + 1, x, y, w, h, radius);
        if (edge) n += plot(c, xx, yy, ci);
      }
    }
  }
  return n;
}

/** 2-color checker or ordered 2x2 Bayer pattern inside a rectangle (optionally only over already-colored pixels). */
export function dither(
  c: CanvasState,
  x: number,
  y: number,
  w: number,
  h: number,
  colorA: number,
  colorB: number,
  pattern: "checker" | "bayer25" | "bayer75" = "checker",
  onlyNonZero = false
): number {
  [["x", x], ["y", y], ["width", w], ["height", h]].forEach(([l, n]) => assertInt(l as string, n as number));
  if (w < 1 || h < 1) throw new Error(`Dither region must be at least 1x1, got ${w}x${h}.`);
  assertColor(c, colorA);
  assertColor(c, colorB);
  let n = 0;
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      if (!inside(c, xx, yy)) continue;
      if (onlyNonZero && c.pixels[yy][xx] === 0) continue;
      const mx = ((xx % 2) + 2) % 2;
      const my = ((yy % 2) + 2) % 2;
      let useB = false;
      if (pattern === "checker") useB = (mx + my) % 2 === 1;
      else if (pattern === "bayer25") useB = mx === 1 && my === 1;
      else useB = !(mx === 0 && my === 0);
      c.pixels[yy][xx] = useB ? colorB : colorA;
      n++;
    }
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
      const ci = src[y][x];
      if (ci === 0) continue;
      let nx = x + dx;
      let ny = y + dy;
      if (wrap) {
        nx = ((nx % c.width) + c.width) % c.width;
        ny = ((ny % c.height) + c.height) % c.height;
      }
      if (inside(c, nx, ny)) {
        c.pixels[ny][nx] = ci;
        n++;
      }
    }
  }
  return n;
}

export type ResizeAnchor =
  | "top-left"
  | "top"
  | "top-right"
  | "left"
  | "center"
  | "right"
  | "bottom-left"
  | "bottom"
  | "bottom-right";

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
      if (c.pixels[y][x] === 0) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  return maxX >= minX
    ? { minX, minY, maxX, maxY, width: maxX - minX + 1, height: maxY - minY + 1 }
    : null;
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
      const ci = c.pixels[sy][sx];
      const dx = sx + horiz;
      const dy = sy + vert;
      if (dx >= 0 && dx < width && dy >= 0 && dy < height) {
        next[dy][dx] = ci;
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
  padding = 0
): { oldWidth: number; oldHeight: number; minX: number; minY: number; width: number; height: number } {
  assertInt("padding", padding);
  if (padding < 0) throw new Error(`padding must be >= 0, got ${padding}.`);

  const bounds = contentBounds(c);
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
      next[sy - bounds.minY + padding][sx - bounds.minX + padding] = c.pixels[sy][sx];
    }
  }

  c.width = width;
  c.height = height;
  c.pixels = next;
  return { oldWidth, oldHeight, minX: bounds.minX, minY: bounds.minY, width, height };
}

/** Copies pixels from src canvas (sub-region sx, sy, sw, sh) onto dest at (destX, destY). */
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
  mapColors: "index" | "nearest" = "index"
): number {
  const copyW = sw ?? src.width - sx;
  const copyH = sh ?? src.height - sy;
  [
    ["x", destX],
    ["y", destY],
    ["sx", sx],
    ["sy", sy],
    ["width", copyW],
    ["height", copyH],
  ].forEach(([l, n]) => assertInt(l as string, n as number));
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
    const { normalized, rgba } = parseHexColor(src.palette[srcIndex]);
    const exact = dest.palette.findIndex((hex, idx) => idx > 0 && hex === normalized);
    const destIndex = exact > 0 ? exact : nearestColorIndex(dest.palette, rgba.r, rgba.g, rgba.b);
    mappedIndex.set(srcIndex, destIndex);
    return destIndex;
  };

  let n = 0;
  for (let row = 0; row < copyH; row++) {
    const srcY = sy + row;
    if (srcY < 0 || srcY >= src.height) continue;
    for (let col = 0; col < copyW; col++) {
      const srcX = sx + col;
      if (srcX < 0 || srcX >= src.width) continue;
      const ci = src.pixels[srcY][srcX];
      if (skipZero && ci === 0) continue;
      n += plot(dest, destX + col, destY + row, resolveIndex(ci));
    }
  }
  return n;
}

/**
 * Selective outline: places a 1-pixel border on transparent pixels adjacent to coloured pixels, choosing
 * map[neighborColor] ?? fallbackColor. Priority goes to orthogonal neighbors before diagonals.
 */
export function selOutline(
  c: CanvasState,
  map: Record<string, number>,
  fallbackColor: number,
  corners = false
): number {
  assertColor(c, fallbackColor);
  for (const v of Object.values(map)) {
    assertColor(c, v);
    if (v === 0) throw new Error("Selective outline target cannot be transparent (index 0).");
  }
  const ortho: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const diag: Array<[number, number]> = corners ? [[1, 1], [1, -1], [-1, 1], [-1, -1]] : [];
  const writes: Array<[number, number, number]> = [];
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      if (c.pixels[y][x] !== 0) continue;
      let hitNeighbor = 0;
      for (const [dx, dy] of ortho) {
        if (inside(c, x + dx, y + dy) && c.pixels[y + dy][x + dx] !== 0) {
          hitNeighbor = c.pixels[y + dy][x + dx];
          break;
        }
      }
      if (!hitNeighbor) {
        for (const [dx, dy] of diag) {
          if (inside(c, x + dx, y + dy) && c.pixels[y + dy][x + dx] !== 0) {
            hitNeighbor = c.pixels[y + dy][x + dx];
            break;
          }
        }
      }
      if (!hitNeighbor) continue;
      const outColor = map[String(hitNeighbor)] ?? fallbackColor;
      if (outColor !== 0) writes.push([x, y, outColor]);
    }
  }
  for (const [x, y, ci] of writes) c.pixels[y][x] = ci;
  return writes.length;
}

/** Adds 1px top-left inner highlight and bottom-right inner shadow along opaque edges (or a specific color index). */
export function bevel(c: CanvasState, highlightColor: number, shadowColor: number, onlyIndex?: number): number {
  assertColor(c, highlightColor);
  assertColor(c, shadowColor);
  if (onlyIndex !== undefined) assertColor(c, onlyIndex);
  const isTarget = (x: number, y: number) =>
    inside(c, x, y) && (onlyIndex !== undefined ? c.pixels[y][x] === onlyIndex : c.pixels[y][x] !== 0);
  const writes: Array<[number, number, number]> = [];
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      if (!isTarget(x, y)) continue;
      const emptyTopLeft = !isTarget(x, y - 1) || !isTarget(x - 1, y);
      const emptyBotRight = !isTarget(x, y + 1) || !isTarget(x + 1, y);
      if (emptyBotRight && shadowColor !== 0) writes.push([x, y, shadowColor]);
      else if (emptyTopLeft && highlightColor !== 0) writes.push([x, y, highlightColor]);
    }
  }
  for (const [x, y, ci] of writes) c.pixels[y][x] = ci;
  return writes.length;
}

export interface PanelStyle {
  fill: number;
  outline: number;
  highlight: number;
  shadow: number;
  /** Thickness of the bottom shadow (default 1). 0 leaves it out, e.g. for a pressed button. */
  bottom?: number;
  /** Pixels cut from each corner, in steps (default 1). */
  cut?: number;
}

/**
 * Pixel-art UI panel, from the outside in: a 1-pixel outline with stepped corners, a highlight on the top and left, a
 * shadow on the right and bottom, then the fill. Swap highlight and shadow for a recessed slot.
 */
export function panel(c: CanvasState, x: number, y: number, w: number, h: number, style: PanelStyle): number {
  const { fill, outline: edge, highlight, shadow, bottom = 1, cut = 1 } = style;
  [["x", x], ["y", y], ["width", w], ["height", h], ["bottom", bottom], ["cut", cut]].forEach(([l, n]) =>
    assertInt(l as string, n as number)
  );
  if (bottom < 0 || cut < 0) throw new Error("bottom and cut must be non-negative.");
  if (w < 2 * cut + 3 || h < 2 * cut + 3 + bottom) {
    throw new Error(`Panel ${w}x${h} is too small for cut ${cut} and bottom ${bottom}.`);
  }
  [fill, edge, highlight, shadow].forEach((ci) => assertColor(c, ci));
  // Distance in from the nearest corner, stepped: a pixel is inside when it clears the cut on one axis or the other
  const inPanel = (px: number, py: number) => {
    const ix = Math.min(px - x, x + w - 1 - px);
    const iy = Math.min(py - y, y + h - 1 - py);
    return ix >= 0 && iy >= 0 && ix + iy >= cut;
  };
  let n = 0;
  for (let py = y; py < y + h; py++) {
    for (let px = x; px < x + w; px++) {
      if (!inPanel(px, py)) continue;
      const border = !inPanel(px - 1, py) || !inPanel(px + 1, py) || !inPanel(px, py - 1) || !inPanel(px, py + 1);
      let ci = fill;
      if (border) ci = edge;
      else if (py >= y + h - 1 - bottom) ci = shadow;
      else if (py === y + 1 || px === x + 1) ci = highlight;
      else if (px === x + w - 2 && bottom > 0) ci = shadow;
      n += plot(c, px, py, ci);
    }
  }
  return n;
}

/** Stamps pixels written as text: one string per row, one character per pixel, looked up in key ('.' and ' ' skip). */
export function pixmap(c: CanvasState, x: number, y: number, rows: string[], key: Record<string, number>): number {
  assertInt("x", x);
  assertInt("y", y);
  if (!Array.isArray(rows) || rows.length === 0) throw new Error("rows must be a non-empty array of strings.");
  for (const [ch, ci] of Object.entries(key)) {
    if (ch.length !== 1 || ch === "." || ch === " ") throw new Error(`key '${ch}' must be one character, not '.' or ' '.`);
    assertColor(c, ci);
  }
  const pixels: PixelTuple[] = [];
  rows.forEach((row, dy) =>
    [...row].forEach((ch, dx) => {
      if (ch === "." || ch === " ") return;
      if (!Object.prototype.hasOwnProperty.call(key, ch)) throw new Error(`row ${dy}: '${ch}' is not in key.`);
      pixels.push([x + dx, y + dy, key[ch]]);
    })
  );
  return setPixels(c, pixels);
}

/** Places a drop-shadow pixel at (x + dx, y + dy) on transparent pixels beneath opaque pixels. */
export function dropShadow(c: CanvasState, shadowColor: number, dx = 0, dy = 1): number {
  assertColor(c, shadowColor);
  if (shadowColor === 0) throw new Error("shadowColor cannot be transparent (index 0).");
  assertInt("dx", dx);
  assertInt("dy", dy);
  const writes: Array<[number, number]> = [];
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      if (c.pixels[y][x] === 0) continue;
      const sx = x + dx;
      const sy = y + dy;
      if (inside(c, sx, sy) && c.pixels[sy][sx] === 0) writes.push([sx, sy]);
    }
  }
  for (const [x, y] of writes) c.pixels[y][x] = shadowColor;
  return writes.length;
}

export interface SpriteLintReport {
  orphanPixels: Array<[number, number]>;
  colorsUsed: number;
  opaquePixels: number;
  fillRatio: number;
  bounds: { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number } | null;
  luminanceSpread: number;
  warnings: string[];
}

/** Inspects a sprite for orphan 1px noise, margin/fill ratio, palette count, and contrast spread. */
export function lintSprite(c: CanvasState): SpriteLintReport {
  const orphanPixels: Array<[number, number]> = [];
  const used = new Set<number>();
  let opaquePixels = 0;

  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      const ci = c.pixels[y][x];
      if (ci === 0) continue;
      opaquePixels++;
      used.add(ci);

      const hasNeighbor = [
        [1, 0], [-1, 0], [0, 1], [0, -1],
        [1, 1], [1, -1], [-1, 1], [-1, -1],
      ].some(([dx, dy]) => inside(c, x + dx, y + dy) && c.pixels[y + dy][x + dx] !== 0);
      if (!hasNeighbor) orphanPixels.push([x, y]);
    }
  }

  let minLum = 255;
  let maxLum = 0;
  for (const ci of used) {
    const { r, g, b } = parseHexColor(c.palette[ci]).rgba;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (lum < minLum) minLum = lum;
    if (lum > maxLum) maxLum = lum;
  }

  const bounds = contentBounds(c);
  const fillRatio = opaquePixels / (c.width * c.height);
  const luminanceSpread = used.size > 0 ? Math.round(maxLum - minLum) : 0;
  const warnings: string[] = [];

  if (opaquePixels === 0) warnings.push("Sprite is completely empty.");
  if (orphanPixels.length > 0) {
    warnings.push(`${orphanPixels.length} isolated 1px orphan pixel(s): ${orphanPixels.slice(0, 4).map(([x, y]) => `(${x},${y})`).join(", ")}`);
  }
  if (used.size > 0 && used.size < 3 && c.width >= 16) {
    warnings.push(`Only ${used.size} colour(s) used; consider adding highlight/shadow shading.`);
  }
  if (used.size >= 2 && luminanceSpread < 35) {
    warnings.push(`Low luminance contrast spread (${luminanceSpread}/255); sprite may look flat in greyscale.`);
  }

  return { orphanPixels, colorsUsed: used.size, opaquePixels, fillRatio, bounds, luminanceSpread, warnings };
}

/** One step of a `draw` call. */
export type DrawStep =
  | { op: "pixels"; pixels: PixelTuple[] }
  | { op: "rect"; x: number; y: number; width: number; height: number; color: number; filled?: boolean }
  | { op: "rounded_rect"; x: number; y: number; width: number; height: number; radius: number; color: number; filled?: boolean }
  | { op: "line"; x1: number; y1: number; x2: number; y2: number; color: number }
  | { op: "ellipse"; x: number; y: number; width: number; height: number; color: number; filled?: boolean }
  | { op: "fill"; x: number; y: number; color: number }
  | { op: "dither"; x: number; y: number; width: number; height: number; colorA: number; colorB: number; pattern?: "checker" | "bayer25" | "bayer75"; onlyNonZero?: boolean }
  | { op: "shift"; dx: number; dy: number; wrap?: boolean }
  | {
      op: "blit";
      src: string;
      x?: number;
      y?: number;
      sx?: number;
      sy?: number;
      width?: number;
      height?: number;
      skipZero?: boolean;
      mapColors?: "index" | "nearest";
    }
  | { op: "mirror_x"; from?: "left" | "right" }
  | { op: "mirror_y"; from?: "top" | "bottom" }
  | { op: "outline"; color: number; corners?: boolean }
  | { op: "sel_outline"; map: Record<string, number>; fallbackColor: number; corners?: boolean }
  | { op: "bevel"; highlight: number; shadow: number; onlyIndex?: number }
  | { op: "drop_shadow"; color: number; dx?: number; dy?: number }
  | ({ op: "panel"; x: number; y: number; width: number; height: number } & PanelStyle)
  | { op: "pixmap"; x?: number; y?: number; rows: string[]; key: Record<string, number> }
  | { op: "replace"; from: number; to: number }
  | { op: "clear" };

export function applyStep(c: CanvasState, s: DrawStep, resolvedSources?: Map<string, CanvasState>): number {
  switch (s.op) {
    case "pixels":
      return setPixels(c, s.pixels);
    case "rect":
      return rect(c, s.x, s.y, s.width, s.height, s.color, s.filled ?? true);
    case "rounded_rect":
      return roundedRect(c, s.x, s.y, s.width, s.height, s.radius, s.color, s.filled ?? true);
    case "line":
      return line(c, s.x1, s.y1, s.x2, s.y2, s.color);
    case "ellipse":
      return ellipse(c, s.x, s.y, s.width, s.height, s.color, s.filled ?? true);
    case "fill":
      return floodFill(c, s.x, s.y, s.color);
    case "dither":
      return dither(c, s.x, s.y, s.width, s.height, s.colorA, s.colorB, s.pattern ?? "checker", s.onlyNonZero ?? false);
    case "shift":
      return shift(c, s.dx, s.dy, s.wrap ?? false);
    case "blit": {
      const src = resolvedSources?.get(s.src);
      if (!src) throw new Error(`Blit source '${s.src}' was not preloaded.`);
      return blitCanvas(
        c,
        src,
        s.x ?? 0,
        s.y ?? 0,
        s.sx ?? 0,
        s.sy ?? 0,
        s.width,
        s.height,
        s.skipZero ?? true,
        s.mapColors ?? "index"
      );
    }
    case "mirror_x":
      return mirrorX(c, s.from ?? "left");
    case "mirror_y":
      return mirrorY(c, s.from ?? "top");
    case "outline":
      return outline(c, s.color, s.corners ?? false);
    case "sel_outline":
      return selOutline(c, s.map, s.fallbackColor, s.corners ?? false);
    case "bevel":
      return bevel(c, s.highlight, s.shadow, s.onlyIndex);
    case "drop_shadow":
      return dropShadow(c, s.color, s.dx ?? 0, s.dy ?? 1);
    case "panel":
      return panel(c, s.x, s.y, s.width, s.height, s);
    case "pixmap":
      return pixmap(c, s.x ?? 0, s.y ?? 0, s.rows, s.key);
    case "replace":
      return replaceColor(c, s.from, s.to);
    case "clear":
      return clear(c);
  }
}

/** Counts of colours in use (index -> pixels), for summaries and palette checks. */
export function colorCounts(c: CanvasState): Map<number, number> {
  const m = new Map<number, number>();
  for (const row of c.pixels) for (const i of row) m.set(i, (m.get(i) ?? 0) + 1);
  return m;
}
