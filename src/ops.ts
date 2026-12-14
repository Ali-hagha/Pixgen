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

/** One step of a `draw` call. */
export type DrawStep =
  | { op: "pixels"; pixels: PixelTuple[] }
  | { op: "rect"; x: number; y: number; width: number; height: number; color: number; filled?: boolean }
  | { op: "line"; x1: number; y1: number; x2: number; y2: number; color: number }
  | { op: "ellipse"; x: number; y: number; width: number; height: number; color: number; filled?: boolean }
  | { op: "fill"; x: number; y: number; color: number }
  | { op: "mirror_x"; from?: "left" | "right" }
  | { op: "mirror_y"; from?: "top" | "bottom" }
  | { op: "outline"; color: number; corners?: boolean }
  | { op: "replace"; from: number; to: number }
  | { op: "clear" };

export function applyStep(c: CanvasState, s: DrawStep): number {
  switch (s.op) {
    case "pixels":
      return setPixels(c, s.pixels);
    case "rect":
      return rect(c, s.x, s.y, s.width, s.height, s.color, s.filled ?? true);
    case "line":
      return line(c, s.x1, s.y1, s.x2, s.y2, s.color);
    case "ellipse":
      return ellipse(c, s.x, s.y, s.width, s.height, s.color, s.filled ?? true);
    case "fill":
      return floodFill(c, s.x, s.y, s.color);
    case "mirror_x":
      return mirrorX(c, s.from ?? "left");
    case "mirror_y":
      return mirrorY(c, s.from ?? "top");
    case "outline":
      return outline(c, s.color, s.corners ?? false);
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
