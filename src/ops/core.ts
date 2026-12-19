import { MAX_COORD } from "../limits.js";
import type { CanvasState } from "../types.js";

/** Checks and pixel plotting shared by every drawing operation. */

export function assertColor(c: CanvasState, colorIndex: number, label = "color"): void {
  if (!Number.isInteger(colorIndex) || colorIndex < 0 || colorIndex >= c.palette.length) {
    throw new Error(
      `${label}=${colorIndex} isn't in this sprite's palette (0..${c.palette.length - 1}; 0 is transparent). ` +
        "get_ascii_preview lists the colours."
    );
  }
}

export function assertInt(label: string, n: number): void {
  if (!Number.isInteger(n)) {
    throw new Error(`${label} must be an integer, got ${n}.`);
  }
  if (Math.abs(n) > MAX_COORD) {
    throw new Error(`${label} must be between -${MAX_COORD} and ${MAX_COORD}, got ${n}.`);
  }
}

/** assertInt for each named value, e.g. assertInts({ x, y, width, height }). */
export function assertInts(values: Record<string, number>): void {
  for (const [label, n] of Object.entries(values)) assertInt(label, n);
}

/** Rows or columns from start (inclusive) to end (exclusive), trimmed to 0..size widened by margin on both sides. */
export function clipRange(start: number, end: number, size: number, margin = 0): [number, number] {
  return [Math.max(start, -margin), Math.min(end, size + margin)];
}

export function inside(c: CanvasState, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < c.width && y < c.height;
}

/** Sets one pixel if it's on the canvas; returns 1 if set. */
export function plot(c: CanvasState, x: number, y: number, ci: number): number {
  if (!inside(c, x, y)) return 0;
  c.pixels[y]![x] = ci;
  return 1;
}
