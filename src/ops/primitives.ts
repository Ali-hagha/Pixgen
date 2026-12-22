import type { CanvasState, PixelTuple } from "../types.js";
import { assertColor, assertInt, assertInts, clipRange, inside, plot } from "./core.js";

/** Basic shapes: pixels, rectangles, lines, ellipses, flood fill and text pixmaps. Shapes are clipped at the canvas edge (only single pixels given by coordinate are strict). */

/** Strict: every pixel must be on the canvas (a coordinate list is never "roughly right"). */
export function setPixels(c: CanvasState, pixels: PixelTuple[]): number {
  if (!Array.isArray(pixels) || pixels.length === 0) {
    throw new Error("pixels must be a non-empty array of [x, y, colorIndex].");
  }
  for (const [x, y, ci] of pixels) {
    if (!Number.isInteger(x) || x < 0 || x >= c.width) {
      throw new Error(`x=${x} is outside the ${c.width}x${c.height} canvas (x must be 0..${c.width - 1}).`);
    }
    if (!Number.isInteger(y) || y < 0 || y >= c.height) {
      throw new Error(`y=${y} is outside the ${c.width}x${c.height} canvas (y must be 0..${c.height - 1}).`);
    }
    assertColor(c, ci);
  }
  for (const [x, y, ci] of pixels) c.pixels[y]![x] = ci;
  return pixels.length;
}

/** Filled rectangle, or its 1-pixel border; trimmed at the canvas edge. */
export function rect(c: CanvasState, x: number, y: number, w: number, h: number, ci: number, filled = true): number {
  assertInts({ x, y, width: w, height: h });
  if (w < 1 || h < 1) throw new Error(`Rectangle size must be at least 1x1, got ${w}x${h}.`);
  assertColor(c, ci);
  let n = 0;
  const [y0, y1] = clipRange(y, y + h, c.height);
  const [x0, x1] = clipRange(x, x + w, c.width);
  for (let yy = y0; yy < y1; yy++) {
    for (let xx = x0; xx < x1; xx++) {
      const edge = yy === y || yy === y + h - 1 || xx === x || xx === x + w - 1;
      if (filled || edge) n += plot(c, xx, yy, ci);
    }
  }
  return n;
}

/** Bresenham line between two points (inclusive), trimmed at the canvas edge. */
export function line(c: CanvasState, x0: number, y0: number, x1: number, y1: number, ci: number): number {
  assertInts({ x1: x0, y1: y0, x2: x1, y2: y1 });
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
function ellipseMask(x: number, y: number, w: number, h: number, cw: number, ch: number): Set<string> {
  const mask = new Set<string>();
  const cx = x + w / 2;
  const cy = y + h / 2;
  const rx = w / 2;
  const ry = h / 2;
  // Two pixels of margin past the canvas so the outline and its corner clean-up see the same neighbours as unclipped
  const [y0, y1] = clipRange(y, y + h, ch, 2);
  const [x0, x1] = clipRange(x, x + w, cw, 2);
  for (let yy = y0; yy < y1; yy++) {
    for (let xx = x0; xx < x1; xx++) {
      const nx = (xx + 0.5 - cx) / rx;
      const ny = (yy + 0.5 - cy) / ry;
      if (nx * nx + ny * ny <= 1.0001) mask.add(`${xx},${yy}`);
    }
  }
  return mask;
}

/** Ellipse inscribed in the box (filled, or only its 1-pixel outline); trimmed at the canvas edge. */
export function ellipse(c: CanvasState, x: number, y: number, w: number, h: number, ci: number, filled = true): number {
  assertInts({ x, y, width: w, height: h });
  if (w < 1 || h < 1) throw new Error(`Ellipse box must be at least 1x1, got ${w}x${h}.`);
  assertColor(c, ci);
  const mask = ellipseMask(x, y, w, h, c.width, c.height);
  let n = 0;
  if (filled) {
    for (const key of mask) {
      const [xx = 0, yy = 0] = key.split(",").map(Number);
      n += plot(c, xx, yy, ci);
    }
    return n;
  }
  // Outline: pixels on the edge of the mask...
  const edge = new Set<string>();
  for (const key of mask) {
    const [xx = 0, yy = 0] = key.split(",").map(Number);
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
    const [xx = 0, yy = 0] = key.split(",").map(Number);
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
    throw new Error(
      `Fill start (${x}, ${y}) is outside the ${c.width}x${c.height} canvas (x 0..${c.width - 1}, y 0..${c.height - 1}).`
    );
  }
  assertColor(c, ci);
  const target = c.pixels[y]![x]!;
  if (target === ci) return 0;
  let n = 0;
  const stack: Array<[number, number]> = [[x, y]];
  while (stack.length) {
    const [px, py] = stack.pop()!;
    if (!inside(c, px, py) || c.pixels[py]![px]! !== target) continue;
    c.pixels[py]![px] = ci;
    n++;
    stack.push([px + 1, py], [px - 1, py], [px, py + 1], [px, py - 1]);
  }
  return n;
}

/** Replaces every pixel of one colour with another. */
export function replaceColor(c: CanvasState, fromIndex: number, toIndex: number): number {
  assertColor(c, fromIndex, "from");
  assertColor(c, toIndex, "to");
  let n = 0;
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      if (c.pixels[y]![x]! === fromIndex) {
        c.pixels[y]![x] = toIndex;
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
  assertInts({ x, y, width: w, height: h, radius });
  if (w < 1 || h < 1) throw new Error(`Rounded rectangle size must be at least 1x1, got ${w}x${h}.`);
  if (radius < 0) throw new Error(`radius must be non-negative, got ${radius}.`);
  assertColor(c, ci);
  let n = 0;
  const [y0, y1] = clipRange(y, y + h, c.height);
  const [x0, x1] = clipRange(x, x + w, c.width);
  for (let yy = y0; yy < y1; yy++) {
    for (let xx = x0; xx < x1; xx++) {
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

/** Stamps pixels written as text: one string per row, one character per pixel, looked up in key ('.' and ' ' skip). */
export function pixmap(c: CanvasState, x: number, y: number, rows: string[], key: Record<string, number>): number {
  assertInt("x", x);
  assertInt("y", y);
  if (!Array.isArray(rows) || rows.length === 0) throw new Error("rows must be a non-empty array of strings.");
  for (const [ch, ci] of Object.entries(key)) {
    if (ch.length !== 1) throw new Error(`key '${ch}' must be one character.`);
    // '.' and ' ' always mean "leave this pixel", which a key can say again but not change
    if ((ch === "." || ch === " ") && ci !== 0)
      throw new Error(`key '${ch}' can only be 0: '.' and ' ' leave pixels as they are. Use another character.`);
    assertColor(c, ci);
  }
  const pixels: PixelTuple[] = [];
  rows.forEach((row, dy) => {
    [...row].forEach((ch, dx) => {
      if (ch === "." || ch === " ") return;
      if (!Object.hasOwn(key, ch)) throw new Error(`row ${dy}: '${ch}' is not in key.`);
      pixels.push([x + dx, y + dy, key[ch]!]);
    });
  });
  return setPixels(c, pixels);
}
