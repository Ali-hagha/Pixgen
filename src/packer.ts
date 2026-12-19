import { PNG } from "pngjs";
import { assertImageSize } from "./limits.js";
import { parseHexColor } from "./palette.js";
import type { CanvasState, RGBA } from "./types.js";

export type PackLayout = "grid" | "tight";

export interface PackInput {
  name: string;
  canvas: CanvasState;
}

export interface PackOptions {
  layout?: PackLayout;
  columns?: number;
  padding?: number;
  extrude?: number;
  maxWidth?: number;
}

export interface PackedFrame {
  name: string;
  canvas: CanvasState;
  /** Content x position inside the packed PNG (excludes extrude border). */
  x: number;
  /** Content y position inside the packed PNG (excludes extrude border). */
  y: number;
  w: number;
  h: number;
}

export interface PackedSheet {
  width: number;
  height: number;
  frames: PackedFrame[];
  pngBuffer: Buffer;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(Math.max(n, min), max);
}

function putPixel(png: PNG, x: number, y: number, c: RGBA): void {
  const o = (y * png.width + x) * 4;
  png.data[o] = c.r;
  png.data[o + 1] = c.g;
  png.data[o + 2] = c.b;
  png.data[o + 3] = c.a;
}

/**
 * Deterministically packs native-resolution (1x) sprites into a single RGBA spritesheet PNG.
 * Supports uniform `grid` strips/tables and height-sorted shelf `tight` packing, plus edge `extrude`.
 */
export function packSprites(inputs: PackInput[], opts: PackOptions = {}): PackedSheet {
  if (inputs.length === 0) {
    throw new Error("At least one sprite is required to pack a spritesheet.");
  }

  const seenNames = new Set<string>();
  for (const item of inputs) {
    if (seenNames.has(item.name)) {
      throw new Error(
        `Duplicate sprite name "${item.name}" across inputs; each frame in a sheet must have a unique name.`
      );
    }
    seenNames.add(item.name);
  }

  const layout = opts.layout ?? "grid";
  const padding = opts.padding ?? 0;
  const extrude = opts.extrude ?? 0;
  const maxWidth = opts.maxWidth ?? 2048;

  if (!Number.isInteger(padding) || padding < 0 || padding > 64) {
    throw new Error(`padding must be an integer 0..64, got ${padding}.`);
  }
  if (!Number.isInteger(extrude) || extrude < 0 || extrude > 8) {
    throw new Error(`extrude must be an integer 0..8, got ${extrude}.`);
  }
  if (!Number.isInteger(maxWidth) || maxWidth < 1) {
    throw new Error(`maxWidth must be a positive integer, got ${maxWidth}.`);
  }

  let width = 0;
  let height = 0;
  const frames: PackedFrame[] = Array(inputs.length);

  if (layout === "grid") {
    const columns = opts.columns ?? inputs.length;
    if (!Number.isInteger(columns) || columns < 1) {
      throw new Error(`columns must be a positive integer, got ${columns}.`);
    }
    const cols = Math.min(columns, inputs.length);
    const rows = Math.ceil(inputs.length / cols);
    const cellW = Math.max(...inputs.map((s) => s.canvas.width)) + extrude * 2;
    const cellH = Math.max(...inputs.map((s) => s.canvas.height)) + extrude * 2;
    width = cols * cellW + (cols - 1) * padding;
    height = rows * cellH + (rows - 1) * padding;

    inputs.forEach((item, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const slotX = col * (cellW + padding);
      const slotY = row * (cellH + padding);
      frames[i] = {
        name: item.name,
        canvas: item.canvas,
        x: slotX + extrude,
        y: slotY + extrude,
        w: item.canvas.width,
        h: item.canvas.height,
      };
    });
  } else {
    // Sort a view of indices deterministically by height descending, then width descending, then name.
    const order = inputs
      .map((item, idx) => ({ item, idx }))
      .sort(
        (a, b) =>
          b.item.canvas.height - a.item.canvas.height ||
          b.item.canvas.width - a.item.canvas.width ||
          a.item.name.localeCompare(b.item.name)
      );

    let curX = 0;
    let curY = 0;
    let shelfH = 0;

    for (const { item, idx } of order) {
      const slotW = item.canvas.width + extrude * 2;
      const slotH = item.canvas.height + extrude * 2;
      if (slotW > maxWidth) {
        throw new Error(
          `Sprite '${item.name}' (${slotW}px wide including extrude ${extrude}) exceeds maxWidth (${maxWidth}).`
        );
      }
      const nextX = curX === 0 ? 0 : curX + padding;
      if (curX > 0 && nextX + slotW > maxWidth) {
        curY += shelfH + padding;
        curX = 0;
        shelfH = 0;
      }
      const slotX = curX === 0 ? 0 : curX + padding;
      const slotY = curY;
      frames[idx] = {
        name: item.name,
        canvas: item.canvas,
        x: slotX + extrude,
        y: slotY + extrude,
        w: item.canvas.width,
        h: item.canvas.height,
      };
      curX = slotX + slotW;
      if (curX > width) width = curX;
      if (slotH > shelfH) shelfH = slotH;
    }
    height = curY + shelfH;
  }

  assertImageSize(width, height, "spritesheet", "Use fewer sprites, more columns, or a smaller maxWidth.");
  const png = new PNG({ width, height, colorType: 6 });
  for (const frame of frames) {
    const rgbaPalette = frame.canvas.palette.map((hex) => parseHexColor(hex).rgba);
    const startX = -extrude;
    const endX = frame.w + extrude - 1;
    const startY = -extrude;
    const endY = frame.h + extrude - 1;

    for (let dy = startY; dy <= endY; dy++) {
      const sy = clamp(dy, 0, frame.h - 1);
      for (let dx = startX; dx <= endX; dx++) {
        const sx = clamp(dx, 0, frame.w - 1);
        const ci = frame.canvas.pixels[sy]![sx]!;
        if (ci === 0) continue;
        putPixel(png, frame.x + dx, frame.y + dy, rgbaPalette[ci]!);
      }
    }
  }

  return { width, height, frames, pngBuffer: PNG.sync.write(png) };
}
