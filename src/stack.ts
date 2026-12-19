import { PNG } from "pngjs";
import { encodeAnimatedGif, MAX_GIF_SIDE } from "./gif.js";
import { parseHexColor } from "./palette.js";
import { CHECK_A, CHECK_B, gray } from "./render.js";
import type { CanvasState, RGBA } from "./types.js";

export const MAX_STACK_SLICES = 200;
export const MAX_STACK_FRAMES = 72;
export const DEFAULT_LAYER_SPACING = 1;
export const DEFAULT_Y_SCALE = 0.75;
export const DEFAULT_STACK_BACKGROUND = "#7F8B99";
const MAX_SHEET_PIXELS = 16_000_000;
const MAX_GIF_PIXELS = 32_000_000;
const MARGIN = 2;
const SHADOW_ON_TRANSPARENT: RGBA = { r: 0x11, g: 0x13, b: 0x1c, a: 255 };
const GAP: RGBA = { r: 0x15, g: 0x17, b: 0x1c, a: 255 };

export interface StackOptions {
  /** Screen pixels between slices at 1x, 0.5..4 (default 1). Offsets are rounded to whole pixels. */
  layerSpacing?: number;
  /** Vertical squash from the camera pitch, 0.25..1 (default 0.75; 1 looks straight down). */
  yScale?: number;
  /** Repeat each slice on the rows up to the next one, so walls have no gaps (default true). */
  fillGaps?: boolean;
  /** Draw the bottom slice's silhouette one pixel lower, behind the stack (default true). */
  groundShadow?: boolean;
  /** A hex colour, "checker" or "transparent" (default "#7F8B99"). */
  background?: string;
  grayscale?: boolean;
  /** Whole-number zoom, 1..16 (default 4). */
  scale?: number;
}

export interface StackFrames {
  width: number;
  height: number;
  /** One RGBA buffer per angle at 1x, transparent where nothing was drawn. All share the same size and crop. */
  frames: Uint8Array[];
}

/** Count angles spread evenly over a full turn, starting at 0. */
export function evenAngles(count: number): number[] {
  return Array.from({ length: count }, (_, i) => (i * 360) / count);
}

/** Throws unless every slice has the same size, so they all turn around the same centre. */
export function checkStackSlices(slices: CanvasState[]): void {
  if (slices.length === 0) throw new Error("A stack needs at least one slice.");
  if (slices.length > MAX_STACK_SLICES) {
    throw new Error(`A stack can have at most ${MAX_STACK_SLICES} slices, got ${slices.length}.`);
  }
  const { width, height, name } = slices[0]!;
  const odd = slices.find((s) => s.width !== width || s.height !== height);
  if (odd) {
    throw new Error(
      `All slices must be the same size: '${odd.name}' is ${odd.width}x${odd.height}, but '${name}' is ` +
        `${width}x${height}. Use resize_sprite to match them.`
    );
  }
}

export function checkStackProjection(layerSpacing: number, yScale: number): void {
  if (!(layerSpacing >= 0.5 && layerSpacing <= 4)) {
    throw new Error(`layerSpacing must be from 0.5 to 4, got ${layerSpacing}.`);
  }
  if (!(yScale >= 0.25 && yScale <= 1)) throw new Error(`yScale must be from 0.25 to 1, got ${yScale}.`);
}

function resolveBackground(background: string): RGBA | "checker" | undefined {
  if (background === "transparent") return undefined;
  if (background === "checker") return "checker";
  const c = parseHexColor(background).rgba;
  if (c.a !== 255) {
    throw new Error(`background must be an opaque hex colour, "checker" or "transparent", got "${background}".`);
  }
  return c;
}

function layerOffset(z: number, spacing: number): number {
  return Math.round(z * spacing);
}

/** Every slice drawing from bottom to top: which slice, and how many pixels up. */
function stackLayers(count: number, spacing: number, fillGaps: boolean): Array<{ z: number; rise: number }> {
  const layers: Array<{ z: number; rise: number }> = [];
  for (let z = 0; z < count; z++) {
    const from = layerOffset(z, spacing);
    const to = fillGaps && z < count - 1 ? Math.max(from, layerOffset(z + 1, spacing) - 1) : from;
    for (let rise = from; rise <= to; rise++) layers.push({ z, rise });
  }
  return layers;
}

/** A frame big enough for every angle, and the point in it that the bottom slice turns around. */
function stackGeometry(slices: CanvasState[], spacing: number, yScale: number) {
  const { width: sw, height: sh } = slices[0]!;
  const halfW = Math.ceil(Math.hypot(sw, sh) / 2);
  const halfH = Math.ceil((Math.hypot(sw, sh) * yScale) / 2);
  // Odd-sized slices turn around the middle of a pixel, even ones around a pixel corner
  const pivotX = MARGIN + halfW + (sw % 2) / 2;
  const pivotY = MARGIN + halfH + layerOffset(slices.length - 1, spacing) + (sh % 2) / 2;
  return {
    pivotX,
    pivotY,
    fullW: 2 * (MARGIN + halfW) + 1,
    fullH: Math.ceil(pivotY) + halfH + 1 + MARGIN,
  };
}

function rotation(deg: number): { cos: number; sin: number } {
  const theta = (deg * Math.PI) / 180;
  // Rounding away float noise keeps quarter turns exact
  return { cos: Math.round(Math.cos(theta) * 1e12) / 1e12, sin: Math.round(Math.sin(theta) * 1e12) / 1e12 };
}

/**
 * Draws a stack of slices (bottom first) at each angle, in degrees clockwise on screen. Every frame is cropped to one
 * box that fits all the angles, so a sequence turns in place without jitter.
 */
export function renderStackFrames(slices: CanvasState[], angles: number[], opts: StackOptions = {}): StackFrames {
  checkStackSlices(slices);
  const spacing = opts.layerSpacing ?? DEFAULT_LAYER_SPACING;
  const yScale = opts.yScale ?? DEFAULT_Y_SCALE;
  checkStackProjection(spacing, yScale);
  if (angles.length === 0 || angles.length > MAX_STACK_FRAMES) {
    throw new Error(`Give from 1 to ${MAX_STACK_FRAMES} angles, got ${angles.length}.`);
  }
  if (!angles.every(Number.isFinite)) throw new Error("Angles must be finite numbers of degrees.");
  const background = resolveBackground(opts.background ?? DEFAULT_STACK_BACKGROUND);

  const { width: sw, height: sh } = slices[0]!;
  const { pivotX, pivotY, fullW, fullH } = stackGeometry(slices, spacing, yScale);

  const shadow: RGBA =
    background && background !== "checker"
      ? {
          r: Math.round(background.r * 0.6),
          g: Math.round(background.g * 0.6),
          b: Math.round(background.b * 0.6),
          a: 255,
        }
      : SHADOW_ON_TRANSPARENT;
  const palettes = slices.map((s) => s.palette.map((hex) => parseHexColor(hex).rgba));
  let minX = fullW;
  let minY = fullH;
  let maxX = -1;
  let maxY = -1;

  const full = angles.map((deg) => {
    const buf = new Uint8Array(fullW * fullH * 4);
    const { cos, sin } = rotation(deg);
    const reachX = Math.ceil((Math.abs(cos) * sw + Math.abs(sin) * sh) / 2);
    const reachY = Math.ceil(((Math.abs(sin) * sw + Math.abs(cos) * sh) * yScale) / 2);

    const drawSlice = (z: number, centerY: number, solid?: RGBA) => {
      const { pixels } = slices[z]!;
      const y0 = Math.max(0, Math.floor(centerY - reachY));
      const y1 = Math.min(fullH - 1, Math.ceil(centerY + reachY));
      const x0 = Math.max(0, Math.floor(pivotX - reachX));
      const x1 = Math.min(fullW - 1, Math.ceil(pivotX + reachX));
      for (let y = y0; y <= y1; y++) {
        const dy = (y + 0.5 - centerY) / yScale;
        for (let x = x0; x <= x1; x++) {
          const dx = x + 0.5 - pivotX;
          const sx = Math.floor(dx * cos + dy * sin + sw / 2);
          const sy = Math.floor(-dx * sin + dy * cos + sh / 2);
          if (sx < 0 || sy < 0 || sx >= sw || sy >= sh) continue;
          const idx = pixels[sy]![sx]!;
          if (idx === 0) continue;
          const c = solid ?? palettes[z]![idx]!;
          const o = (y * fullW + x) * 4;
          buf[o] = c.r;
          buf[o + 1] = c.g;
          buf[o + 2] = c.b;
          buf[o + 3] = 255;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    };

    if (opts.groundShadow ?? true) drawSlice(0, pivotY + 1, shadow);
    for (const { z, rise } of stackLayers(slices.length, spacing, opts.fillGaps ?? true)) drawSlice(z, pivotY - rise);
    return buf;
  });

  if (maxX < 0) throw new Error("Every slice in the stack is empty, so there is nothing to draw.");
  const width = maxX - minX + 1 + MARGIN * 2;
  const height = maxY - minY + 1 + MARGIN * 2;
  const frames = full.map((src) => {
    const dst = new Uint8Array(width * height * 4);
    for (let y = minY; y <= maxY; y++) {
      const from = (y * fullW + minX) * 4;
      dst.set(src.subarray(from, from + (maxX - minX + 1) * 4), ((y - minY + MARGIN) * width + MARGIN) * 4);
    }
    return dst;
  });
  return { width, height, frames };
}

/** Copies a 1x frame into dst at (ox, oy), zoomed, over the background. */
function paintFrame(
  dst: Uint8Array,
  dstWidth: number,
  ox: number,
  oy: number,
  stack: StackFrames,
  frame: Uint8Array,
  scale: number,
  background: RGBA | "checker" | undefined,
  grayscale: boolean
): void {
  const cell = Math.max(1, Math.floor(scale / 2));
  for (let y = 0; y < stack.height * scale; y++) {
    for (let x = 0; x < stack.width * scale; x++) {
      const s = (Math.floor(y / scale) * stack.width + Math.floor(x / scale)) * 4;
      let c: RGBA | undefined;
      if (frame[s + 3]) c = { r: frame[s]!, g: frame[s + 1]!, b: frame[s + 2]!, a: 255 };
      else if (background === "checker") c = (Math.floor(x / cell) + Math.floor(y / cell)) % 2 ? CHECK_A : CHECK_B;
      else c = background;
      if (!c) continue;
      if (grayscale) c = gray(c);
      const o = ((oy + y) * dstWidth + ox + x) * 4;
      dst[o] = c.r;
      dst[o + 1] = c.g;
      dst[o + 2] = c.b;
      dst[o + 3] = c.a;
    }
  }
}

function checkScale(scale: number): void {
  if (!Number.isInteger(scale) || scale < 1 || scale > 16) {
    throw new Error(`scale must be an integer from 1 to 16, got ${scale}.`);
  }
}

/** The stack at each angle, side by side on one PNG. */
export function renderStackTurntable(
  slices: CanvasState[],
  angles: number[],
  opts: StackOptions & { columns?: number } = {}
): Buffer {
  const scale = opts.scale ?? 4;
  checkScale(scale);
  const stack = renderStackFrames(slices, angles, opts);
  const background = resolveBackground(opts.background ?? DEFAULT_STACK_BACKGROUND);
  const columns = Math.max(1, Math.min(opts.columns ?? 4, angles.length));
  const rows = Math.ceil(angles.length / columns);
  const gap = Math.max(2, scale * 2);
  const cellW = stack.width * scale;
  const cellH = stack.height * scale;
  const width = columns * cellW + (columns + 1) * gap;
  const height = rows * cellH + (rows + 1) * gap;
  if (width * height > MAX_SHEET_PIXELS) {
    throw new Error(
      `The turntable would be ${width}x${height}, which is too large. Use a smaller scale or fewer angles.`
    );
  }

  const png = new PNG({ width, height, colorType: 6 });
  // Gaps and unused cells; a transparent background stays transparent everywhere
  png.data.fill(0);
  if (background) {
    const c = opts.grayscale ? gray(GAP) : GAP;
    for (let o = 0; o < png.data.length; o += 4) png.data.set([c.r, c.g, c.b, c.a], o);
  }
  stack.frames.forEach((frame, i) => {
    const ox = gap + (i % columns) * (cellW + gap);
    const oy = gap + Math.floor(i / columns) * (cellH + gap);
    paintFrame(png.data, width, ox, oy, stack, frame, scale, background, opts.grayscale ?? false);
  });
  return PNG.sync.write(png);
}

/** One full turn of the stack as a looping GIF. */
export function renderStackGif(
  slices: CanvasState[],
  opts: StackOptions & { frames?: number; fps?: number } = {}
): Buffer {
  const scale = opts.scale ?? 4;
  checkScale(scale);
  const count = opts.frames ?? 24;
  if (!Number.isInteger(count) || count < 2 || count > MAX_STACK_FRAMES) {
    throw new Error(`A turning GIF needs from 2 to ${MAX_STACK_FRAMES} frames, got ${count}.`);
  }
  const stack = renderStackFrames(slices, evenAngles(count), opts);
  const background = resolveBackground(opts.background ?? DEFAULT_STACK_BACKGROUND);
  const width = stack.width * scale;
  const height = stack.height * scale;
  if (width > MAX_GIF_SIDE || height > MAX_GIF_SIDE || width * height * count > MAX_GIF_PIXELS) {
    throw new Error(
      `The GIF would be ${count} frames of ${width}x${height}, which is too large. Use a smaller scale or fewer frames.`
    );
  }
  const frames = stack.frames.map((frame) => {
    const rgba = new Uint8Array(width * height * 4);
    paintFrame(rgba, width, 0, 0, stack, frame, scale, background, opts.grayscale ?? false);
    return { width, height, rgba };
  });
  return encodeAnimatedGif(frames, { fps: opts.fps });
}

/** A 1px-thin detail that should be visible at some angles but is mostly skipped there. */
export interface ThinDetail {
  /** Lowest and highest slice (0 = bottom) that the detail spans. */
  firstSlice: number;
  lastSlice: number;
  /** Palette index in the lowest slice, and its colour. */
  colorIndex: number;
  hex: string;
  /** Bounding box, both ends included. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** For a 2px-wide detail with holes: the empty pixels of its box, in the first slice that has any. */
  missing?: Array<[x: number, y: number]>;
  /** Angles where it drops out, in degrees. */
  angles: number[];
}

const CHECK_ANGLES = 24;
const SUBSAMPLES = 3;
const MAX_CHECK_SAMPLES = 400_000_000;
/** Ignore details smaller on screen than this many pixels: losing them is hard to see. */
const MIN_EXPECTED = 1.5;
const LOST_BELOW = 0.35;

/**
 * Finds 1px-thin details that drop out as the stack turns. Each screen pixel shows only the slice pixel under its centre,
 * so a thin detail can fall between centres. This compares what the centres hit with the area the detail really covers,
 * at 24 angles. Returns undefined when the stack is too large to check quickly.
 */
export function findThinDetails(slices: CanvasState[], opts: StackOptions = {}): ThinDetail[] | undefined {
  checkStackSlices(slices);
  const spacing = opts.layerSpacing ?? DEFAULT_LAYER_SPACING;
  const yScale = opts.yScale ?? DEFAULT_Y_SCALE;
  checkStackProjection(spacing, yScale);
  const { width: sw, height: sh } = slices[0]!;

  // Split each slice into connected areas of one colour, joining areas that continue into the next slice up
  const parent: number[] = [];
  const thin: boolean[] = [];
  const areas: Array<{ z: number; colorIndex: number; x0: number; y0: number; x1: number; y1: number }> = [];
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  const labels: Int32Array[] = [];
  slices.forEach((slice, z) => {
    const { pixels, palette } = slice;
    const label = new Int32Array(sw * sh).fill(-1);
    for (let start = 0; start < label.length; start++) {
      const color = pixels[Math.floor(start / sw)]![start % sw]!;
      if (color === 0 || label[start]! >= 0) continue;
      const id = areas.length;
      const area = { z, colorIndex: color, x0: sw, y0: sh, x1: 0, y1: 0 };
      parent.push(id);
      thin.push(true);
      areas.push(area);
      const todo = [start];
      label[start] = id;
      while (todo.length) {
        const at = todo.pop()!;
        const x = at % sw;
        const y = Math.floor(at / sw);
        area.x0 = Math.min(area.x0, x);
        area.x1 = Math.max(area.x1, x);
        area.y0 = Math.min(area.y0, y);
        area.y1 = Math.max(area.y1, y);
        const same = (nx: number, ny: number) => nx >= 0 && ny >= 0 && nx < sw && ny < sh && pixels[ny]![nx]! === color;
        if (same(x + 1, y) && same(x, y + 1) && same(x + 1, y + 1)) thin[id] = false;
        for (const [nx, ny] of [
          [x + 1, y],
          [x - 1, y],
          [x, y + 1],
          [x, y - 1],
        ] as const) {
          const next = ny * sw + nx;
          if (same(nx, ny) && label[next]! < 0) {
            label[next] = id;
            todo.push(next);
          }
        }
      }
    }
    if (z > 0) {
      const below = slices[z - 1]!;
      const belowLabel = labels[z - 1]!;
      for (let i = 0; i < label.length; i++) {
        const here = label[i]!;
        const under = belowLabel[i]!;
        if (here < 0 || under < 0) continue;
        if (palette[areas[here]!.colorIndex] !== below.palette[areas[under]!.colorIndex]) continue;
        parent[find(here)] = find(under);
      }
    }
    labels.push(label);
  });

  // A detail is only thin if it is thin in every slice it spans
  const details = new Map<number, ThinDetail & { thin: boolean }>();
  areas.forEach((a, id) => {
    const root = find(id);
    const d = details.get(root);
    if (!d) {
      details.set(root, {
        firstSlice: a.z,
        lastSlice: a.z,
        colorIndex: a.colorIndex,
        hex: slices[a.z]!.palette[a.colorIndex]!,
        x0: a.x0,
        y0: a.y0,
        x1: a.x1,
        y1: a.y1,
        angles: [],
        thin: thin[id]!,
      });
      return;
    }
    d.lastSlice = Math.max(d.lastSlice, a.z);
    d.x0 = Math.min(d.x0, a.x0);
    d.y0 = Math.min(d.y0, a.y0);
    d.x1 = Math.max(d.x1, a.x1);
    d.y1 = Math.max(d.y1, a.y1);
    d.thin &&= thin[id]!;
  });
  if (![...details.values()].some((d) => d.thin)) return [];
  areas.forEach((a, id) => {
    const d = details.get(find(id))!;
    if (!d.thin || d.missing || Math.min(a.x1 - a.x0, a.y1 - a.y0) !== 1) return;
    d.missing = [];
    for (let y = a.y0; y <= a.y1; y++) {
      for (let x = a.x0; x <= a.x1; x++) if (labels[a.z]![y * sw + x] !== id) d.missing.push([x, y]);
    }
  });

  const layers = stackLayers(slices.length, spacing, opts.fillGaps ?? true).reverse();
  const { pivotX, pivotY, fullW, fullH } = stackGeometry(slices, spacing, yScale);
  const perLayer = (sw + sh) ** 2 * yScale * SUBSAMPLES ** 2;
  if (perLayer * layers.length * CHECK_ANGLES > MAX_CHECK_SAMPLES) return undefined;

  const roots = areas.map((_, id) => find(id));
  const W = fullW * SUBSAMPLES;
  const H = fullH * SUBSAMPLES;
  const middle = (SUBSAMPLES - 1) / 2;
  for (const deg of evenAngles(CHECK_ANGLES)) {
    const { cos, sin } = rotation(deg);
    const reachX = Math.ceil((Math.abs(cos) * sw + Math.abs(sin) * sh) / 2);
    const reachY = Math.ceil(((Math.abs(sin) * sw + Math.abs(cos) * sh) * yScale) / 2);
    const taken = new Uint8Array(W * H);
    const covered = new Map<number, number>();
    const drawn = new Map<number, number>();
    // Top layer first: whatever claims a sample is what you'd see there
    for (const { z, rise } of layers) {
      const centerY = pivotY - rise;
      const label = labels[z]!;
      const y0 = Math.max(0, Math.floor(centerY - reachY) * SUBSAMPLES);
      const y1 = Math.min(H, (Math.ceil(centerY + reachY) + 1) * SUBSAMPLES);
      const x0 = Math.max(0, Math.floor(pivotX - reachX) * SUBSAMPLES);
      const x1 = Math.min(W, (Math.ceil(pivotX + reachX) + 1) * SUBSAMPLES);
      for (let y = y0; y < y1; y++) {
        const dy = ((y + 0.5) / SUBSAMPLES - centerY) / yScale;
        for (let x = x0; x < x1; x++) {
          if (taken[y * W + x]) continue;
          const dx = (x + 0.5) / SUBSAMPLES - pivotX;
          const sx = Math.floor(dx * cos + dy * sin + sw / 2);
          const sy = Math.floor(-dx * sin + dy * cos + sh / 2);
          if (sx < 0 || sy < 0 || sx >= sw || sy >= sh) continue;
          const id = label[sy * sw + sx]!;
          if (id < 0) continue;
          taken[y * W + x] = 1;
          const root = roots[id]!;
          covered.set(root, (covered.get(root) ?? 0) + 1);
          // The middle sample of each pixel is the one the renderer uses
          if (x % SUBSAMPLES === middle && y % SUBSAMPLES === middle) drawn.set(root, (drawn.get(root) ?? 0) + 1);
        }
      }
    }
    for (const [root, samples] of covered) {
      const expected = samples / SUBSAMPLES ** 2;
      const d = details.get(root)!;
      if (d.thin && expected >= MIN_EXPECTED && (drawn.get(root) ?? 0) <= expected * LOST_BELOW) d.angles.push(deg);
    }
  }
  return [...details.values()].filter((d) => d.thin && d.angles.length > 0).map(({ thin: _, ...d }) => d);
}
