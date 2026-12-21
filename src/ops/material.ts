import type { CanvasState } from "../types.js";
import { assertColor, assertInt } from "./core.js";
import { type ShapeStyle, shape } from "./shape.js";

/**
 * Steps that move pixels along a ramp instead of painting them: shade (folds, contact shadows) and texture (wood,
 * weave). Both only touch pixels that already have one of the ramp's colours, so outlines and other parts stay as they
 * are, and the light a shape was drawn with still shows through a texture.
 */

/** Pixels a step may change: 1 for yes, one byte per pixel, row by row. */
export type Area = Uint8Array;

export type ShadeStyle = {
  /** Dark to light. */
  ramp: number[];
  /** Places to move along the ramp: negative is darker. */
  by: number;
} & Partial<Pick<ShapeStyle, "kind" | "points" | "widths">>;

export const TEXTURES = ["wood", "weave"] as const;
export type Texture = (typeof TEXTURES)[number];

export interface TextureStyle {
  pattern: Texture;
  /** Dark to light. */
  ramp: number[];
  /** Width of a plank or strand, in pixels. */
  size?: number;
  /** Wood: which way the planks run. */
  direction?: "horizontal" | "vertical";
  /** Wood: changes where the grain falls. */
  seed?: number;
}

/** Position of each ramp colour, dark to light. */
function rampPlaces(c: CanvasState, ramp: number[]): Map<number, number> {
  if (ramp.length < 2) throw new Error("ramp needs at least 2 colours, dark to light.");
  const places = new Map<number, number>();
  ramp.forEach((ci, i) => {
    assertColor(c, ci, `ramp[${i}]`);
    if (ci === 0) throw new Error("ramp can't include transparent (0).");
    if (places.has(ci)) throw new Error(`ramp lists colour ${ci} twice.`);
    places.set(ci, i);
  });
  return places;
}

/** Moves every pixel of the ramp's colours inside the area by move(x, y, box) places; returns how many changed. */
function moveAlongRamp(
  c: CanvasState,
  ramp: number[],
  area: Area | undefined,
  plan: (box: { x: number; y: number; width: number; height: number }) => (x: number, y: number) => number
): number {
  const places = rampPlaces(c, ramp);
  const found: Array<[number, number, number]> = [];
  let [x0, y0, x1, y1] = [c.width, c.height, -1, -1];
  for (let y = 0; y < c.height; y++)
    for (let x = 0; x < c.width; x++) {
      if (area && !area[y * c.width + x]) continue;
      const place = places.get(c.pixels[y]![x]!);
      if (place === undefined) continue;
      found.push([x, y, place]);
      [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
    }
  if (found.length === 0) {
    throw new Error("No pixel there has a colour of this ramp. Draw the part in ramp colours first.");
  }
  const move = plan({ x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 });
  let n = 0;
  for (const [x, y, place] of found) {
    const to = Math.max(0, Math.min(ramp.length - 1, place + move(x, y)));
    if (to === place) continue;
    c.pixels[y]![x] = ramp[to]!;
    n++;
  }
  return n;
}

/** Darkens or lightens part of the art along a ramp, inside a shape if one is given. */
export function shade(c: CanvasState, s: ShadeStyle, area?: Area): number {
  assertInt("by", s.by);
  if (s.by === 0) throw new Error("by can't be 0: use -1 for one place darker, 1 for one lighter.");
  if (!s.kind !== !s.points) throw new Error("Give kind and points together, as in shape, or neither.");
  if (s.widths && !s.kind) throw new Error("widths needs kind stroke and points.");
  let within = area;
  if (s.kind && s.points) {
    within = shapeArea(c, { kind: s.kind, points: s.points, widths: s.widths, ramp: [1] });
    if (area) within = within.map((on, i) => on & area[i]!);
  }
  return moveAlongRamp(c, s.ramp, within, () => () => s.by);
}

/** The pixels a shape covers, without its outline. */
export function shapeArea(c: CanvasState, s: ShapeStyle): Area {
  const blank: CanvasState = {
    ...c,
    palette: ["#00000000", "#000000FF", "#FFFFFFFF"],
    pixels: Array.from({ length: c.height }, () => Array<number>(c.width).fill(0)),
  };
  shape(blank, { ...s, ramp: [1], outline: s.outline === undefined ? undefined : 2 });
  return Uint8Array.from(blank.pixels.flat(), (v) => (v === 1 ? 1 : 0));
}

/** A repeatable number from 0 up to 1 for each (seed, a, b). */
function noise(seed: number, a: number, b: number): number {
  let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(a + 1, 0xc2b2ae35) ^ Math.imul(b + 1, 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

export function texture(c: CanvasState, s: TextureStyle, area?: Area): number {
  const { pattern, direction = "horizontal", seed = 1 } = s;
  const size = s.size ?? (pattern === "wood" ? 5 : 3);
  assertInt("size", size);
  assertInt("seed", seed);
  if (size < 2) throw new Error(`size must be at least 2, got ${size}.`);
  if (pattern !== "wood" && s.direction) throw new Error("direction only works with pattern wood.");
  return moveAlongRamp(c, s.ramp, area, (box) => {
    if (pattern === "weave") return weave(box.x, box.y, size);
    const across = direction === "horizontal" ? wood(box.height, size, seed) : wood(box.width, size, seed);
    return direction === "horizontal" ? (x, y) => across(x - box.x, y - box.y) : (x, y) => across(y - box.y, x - box.x);
  });
}

/** Planks of about the given width that fit the area exactly: a dark seam, a lit edge below it, and short grain lines. */
function wood(extent: number, size: number, seed: number): (along: number, across: number) => number {
  const planks = Math.max(1, Math.round(extent / size));
  const starts = Array.from({ length: planks + 1 }, (_, i) => Math.round((i * extent) / planks));
  return (along, across) => {
    let plank = 0;
    while (across >= starts[plank + 1]!) plank++;
    const row = across - starts[plank]!;
    const width = starts[plank + 1]! - starts[plank]!;
    if (row === width - 1 && plank < planks - 1) return -2;
    if (row === 0) return 1;
    // Grain only on every other row, so lines never clump together
    if (row % 2 === 1 || row >= width - 1) return 0;
    const start = Math.floor(noise(seed, plank, row) * 8);
    const piece = Math.floor((along + start) / 8);
    const at = (along + start) % 8;
    const length = 2 + Math.floor(noise(seed, across, piece + 100) * 4);
    return noise(seed, piece, across + 200) < 0.6 && at < length ? -1 : 0;
  };
}

/** Strands crossing over and under each other: raised ones run across, lit on top; the ones between sit lower. */
function weave(x0: number, y0: number, size: number): (x: number, y: number) => number {
  return (x, y) => {
    const [cx, cy] = [Math.floor((x - x0) / size), Math.floor((y - y0) / size)];
    const [ix, iy] = [(x - x0) % size, (y - y0) % size];
    if ((cx + cy) % 2 === 0) return iy === 0 ? 1 : iy === size - 1 ? -1 : 0;
    return ix === 0 || ix === size - 1 ? -2 : -1;
  };
}
