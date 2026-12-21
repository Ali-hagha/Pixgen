import { parseHexColor } from "../palette.js";
import { colorDistance } from "../palette-tools.js";
import type { CanvasState } from "../types.js";
import { inside } from "./core.js";
import { contentBounds } from "./transform.js";

/**
 * Lint hints: things that are often mistakes but sometimes meant, kept apart from lintSprite's warnings. Each check
 * leans towards staying quiet, since a hint that is usually wrong teaches agents to ignore all of them.
 */

type Point = [x: number, y: number];

const SIDES: readonly Point[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
const AROUND: readonly Point[] = [...SIDES, [1, 1], [1, -1], [-1, 1], [-1, -1]];

const at = (c: CanvasState, x: number, y: number) => (inside(c, x, y) ? c.pixels[y]![x]! : 0);

function luminance(hex: string): number {
  const { r, g, b } = parseHexColor(hex).rgba;
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function eachPixel(c: CanvasState, fn: (x: number, y: number, color: number) => void): void {
  for (let y = 0; y < c.height; y++)
    for (let x = 0; x < c.width; x++) if (c.pixels[y]![x] !== 0) fn(x, y, c.pixels[y]![x]!);
}

/** The same colour again within this many pixels makes it a texture or a pattern, not a slip. */
const STRAY_REACH = 3;
/** Above this colour distance from its surroundings, a lone pixel looks like a deliberate accent. */
const STRAY_MAX_DELTA = 25;

/**
 * Single pixels inside the sprite that match none of their 8 neighbours. Accents are left out: the lightest and darkest
 * colours (glints, eyes), strong contrasts, and colours repeated nearby (textures, rivets).
 */
export function strayPixels(c: CanvasState): Point[] {
  const used = new Set<number>();
  eachPixel(c, (_x, _y, color) => used.add(color));
  const byLight = [...used].sort((a, b) => luminance(c.palette[a]!) - luminance(c.palette[b]!));
  const accents = new Set([byLight[0], byLight.at(-1)]);
  const out: Point[] = [];
  eachPixel(c, (x, y, color) => {
    if (accents.has(color)) return;
    const near = AROUND.map(([dx, dy]) => at(c, x + dx, y + dy));
    if (near.some((n) => n === 0 || n === color)) return;
    if (near.some((n) => colorDistance(c.palette[n]!, c.palette[color]!) > STRAY_MAX_DELTA)) return;
    for (let dy = -STRAY_REACH; dy <= STRAY_REACH; dy++)
      for (let dx = -STRAY_REACH; dx <= STRAY_REACH; dx++) if ((dx || dy) && at(c, x + dx, y + dy) === color) return;
    out.push([x, y]);
  });
  return out;
}

/** The silhouette seen from one side: how far in the first opaque pixel is, for each row or column. */
function edgeProfile(c: CanvasState, side: "top" | "bottom" | "left" | "right"): Array<{ depth: number; at: Point }> {
  const vertical = side === "top" || side === "bottom";
  const length = vertical ? c.width : c.height;
  const reach = vertical ? c.height : c.width;
  const out: Array<{ depth: number; at: Point }> = [];
  for (let i = 0; i < length; i++) {
    for (let depth = 0; depth < reach; depth++) {
      const inward = side === "top" || side === "left" ? depth : reach - 1 - depth;
      const p: Point = vertical ? [i, inward] : [inward, i];
      if (at(c, p[0], p[1]) === 0) continue;
      out.push({ depth, at: p });
      break;
    }
  }
  return out;
}

/**
 * Places where the silhouette stutters: a 1px bump or dent in a flat run, or a 1px step between two much longer ones on
 * a slope. Curves and slopes drawn with steadily changing runs pass.
 */
export function jaggedEdges(c: CanvasState): Point[] {
  const found = new Map<string, Point>();
  for (const side of ["top", "bottom", "left", "right"] as const) {
    const profile = edgeProfile(c, side);
    const runs: Array<{ depth: number; length: number; at: Point }> = [];
    for (const p of profile) {
      const last = runs.at(-1);
      if (last && last.depth === p.depth) last.length++;
      else runs.push({ depth: p.depth, length: 1, at: p.at });
    }
    for (let i = 1; i < runs.length - 1; i++) {
      const [a, b, d] = [runs[i - 1]!, runs[i]!, runs[i + 1]!];
      const into = b.depth - a.depth;
      const out = d.depth - b.depth;
      if (b.length !== 1 || Math.abs(into) !== 1 || Math.abs(out) !== 1) continue;
      const bump = into === -out && a.length >= 3 && d.length >= 3;
      const stutter = into === out && a.length >= 3 && d.length >= 3;
      if (bump || stutter) found.set(b.at.join(), b.at);
    }
  }
  return [...found.values()];
}

/**
 * The colour a sprite is outlined with: it covers most of the pixels next to transparency, is rarely used elsewhere, and
 * is darker than what it encloses. Undefined for sprites without one outline colour.
 */
function outlineColor(c: CanvasState): { color: number; gaps: Point[] } | undefined {
  const total = new Map<number, number>();
  const onEdge = new Map<number, Point[]>();
  let edges = 0;
  eachPixel(c, (x, y, color) => {
    total.set(color, (total.get(color) ?? 0) + 1);
    if (!SIDES.some(([dx, dy]) => inside(c, x + dx, y + dy) && at(c, x + dx, y + dy) === 0)) return;
    edges++;
    onEdge.set(color, [...(onEdge.get(color) ?? []), [x, y]]);
  });
  const [color, points] = [...onEdge].sort((a, b) => b[1].length - a[1].length)[0] ?? [];
  if (color === undefined || !points || edges < 12) return undefined;
  if (points.length < edges * 0.85 || points.length < total.get(color)! * 0.6) return undefined;
  const others = [...total.keys()].filter((i) => i !== color);
  if (others.length === 0 || others.some((i) => luminance(c.palette[i]!) < luminance(c.palette[color]!) - 10)) {
    return undefined;
  }
  // A speck on its own is an orphan pixel, which lintSprite already reports
  const attached = ([x, y]: Point) => SIDES.some(([dx, dy]) => at(c, x + dx, y + dy) !== 0);
  return { color, gaps: [...onEdge].filter(([i]) => i !== color).flatMap(([, p]) => p.filter(attached)) };
}

/** Pixels where an otherwise complete outline is missing. */
export function outlineGaps(c: CanvasState): Point[] {
  const gaps = outlineColor(c)?.gaps ?? [];
  // More than a few is a choice: a part drawn without an outline, such as a flame
  return gaps.length <= 4 ? gaps : [];
}

/** Sides of the canvas that cut an outlined sprite off: its inner colours touch the edge, where the outline would be. */
export function clippedSides(c: CanvasState): string[] {
  const outline = outlineColor(c)?.color;
  if (outline === undefined) return [];
  const cut = (points: Point[]) => {
    const colors = points.map(([x, y]) => at(c, x, y)).filter((i) => i !== 0);
    return colors.some((i) => i !== outline);
  };
  const xs = Array.from({ length: c.width }, (_, x) => x);
  const ys = Array.from({ length: c.height }, (_, y) => y);
  const sides: Array<[string, Point[]]> = [
    ["top", xs.map((x) => [x, 0])],
    ["bottom", xs.map((x) => [x, c.height - 1])],
    ["left", ys.map((y) => [0, y])],
    ["right", ys.map((y) => [c.width - 1, y])],
  ];
  return sides.filter(([, points]) => cut(points)).map(([name]) => name);
}

/** How much two silhouettes overlap once both are trimmed and centred: 0 (nothing shared) to 1 (the same shape). */
export function silhouetteOverlap(a: CanvasState, b: CanvasState): number {
  const [ba, bb] = [contentBounds(a), contentBounds(b)];
  if (!ba || !bb) return 0;
  const width = Math.max(ba.width, bb.width);
  const height = Math.max(ba.height, bb.height);
  const filled = (c: CanvasState, box: typeof ba, x: number, y: number) => {
    const px = x - ((width - box.width) >> 1);
    const py = y - ((height - box.height) >> 1);
    return px >= 0 && py >= 0 && px < box.width && py < box.height && at(c, box.minX + px, box.minY + py) !== 0;
  };
  let both = 0;
  let either = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [inA, inB] = [filled(a, ba, x, y), filled(b, bb, x, y)];
      if (inA && inB) both++;
      if (inA || inB) either++;
    }
  return both / either;
}

/** Overlap from which two sprites are easily mistaken for each other at game size. */
export const SAME_SILHOUETTE = 0.92;

const list = (points: Point[]) =>
  points
    .slice(0, 6)
    .map(([x, y]) => `(${x},${y})`)
    .join(", ") + (points.length > 6 ? ", ..." : "");

/** Every hint for one sprite, as sentences. Full tiles and tilesets have no silhouette, so they get none. */
export function lintHints(c: CanvasState): string[] {
  if (c.tileset || c.pixels.every((row) => row.every((i) => i !== 0))) return [];
  const hints: string[] = [];
  const stray = strayPixels(c);
  if (stray.length) hints.push(`Lone pixels that match nothing around them, possibly noise: ${list(stray)}.`);
  const jagged = jaggedEdges(c);
  if (jagged.length) hints.push(`The edge stutters (a 1px bump or step between longer runs): ${list(jagged)}.`);
  const gaps = outlineGaps(c);
  if (gaps.length) hints.push(`The outline has gaps: ${list(gaps)}.`);
  const clipped = clippedSides(c);
  if (clipped.length) hints.push(`The art may be cut off by the canvas edge: ${clipped.join(", ")}.`);
  return hints;
}
