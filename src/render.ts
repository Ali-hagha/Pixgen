import { PNG } from "pngjs";
import { assertImageSize } from "./limits.js";
import { parseHexColor } from "./palette.js";
import type { CanvasState, RGBA } from "./types.js";

/** Renders a canvas to PNG bytes at 1x: what ships in the game. */
export function renderPngBuffer(canvas: CanvasState): Buffer {
  return renderScaled(canvas, { scale: 1 });
}

export interface ScaledOptions {
  scale?: number;
  /** Thin lines between pixels (only drawn at scale >= 4). */
  grid?: boolean;
  /** Background behind transparent pixels: a hex colour, "checker", or undefined for real transparency. */
  background?: string | "checker";
  grayscale?: boolean;
  /** Draws cyan/magenta 9-slice guide lines when canvas.slice9 is set and scale >= 3. */
  showSlice9?: boolean;
}

export function gray(c: RGBA): RGBA {
  const l = Math.round(0.299 * c.r + 0.587 * c.g + 0.114 * c.b);
  return { r: l, g: l, b: l, a: c.a };
}

function put(png: PNG, x: number, y: number, c: RGBA): void {
  const o = (y * png.width + x) * 4;
  png.data[o] = c.r;
  png.data[o + 1] = c.g;
  png.data[o + 2] = c.b;
  png.data[o + 3] = c.a;
}

export const CHECK_A: RGBA = { r: 0x3a, g: 0x3a, b: 0x44, a: 255 };
export const CHECK_B: RGBA = { r: 0x50, g: 0x50, b: 0x5c, a: 255 };
const GRID: RGBA = { r: 0x00, g: 0x00, b: 0x00, a: 90 };
const SLICE_GUIDE: RGBA = { r: 0x00, g: 0xe5, b: 0xff, a: 200 };

function blend(under: RGBA, over: RGBA): RGBA {
  const a = over.a / 255;
  return {
    r: Math.round(over.r * a + under.r * (1 - a)),
    g: Math.round(over.g * a + under.g * (1 - a)),
    b: Math.round(over.b * a + under.b * (1 - a)),
    a: Math.max(under.a, over.a),
  };
}

/** Draws one canvas into png at (ox, oy), scaled, with the given background for transparent pixels. */
function drawInto(png: PNG, canvas: CanvasState, ox: number, oy: number, o: ScaledOptions): void {
  const scale = o.scale ?? 1;
  const colors = canvas.palette.map((h) => parseHexColor(h).rgba);
  const bg = o.background && o.background !== "checker" ? parseHexColor(o.background).rgba : undefined;
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const idx = canvas.pixels[y]![x]!;
      for (let sy = 0; sy < scale; sy++) {
        for (let sx = 0; sx < scale; sx++) {
          let c: RGBA;
          if (idx !== 0) c = colors[idx]!;
          else if (o.background === "checker") {
            const cell = Math.max(1, Math.floor(scale / 2));
            c = (Math.floor((x * scale + sx) / cell) + Math.floor((y * scale + sy) / cell)) % 2 ? CHECK_A : CHECK_B;
          } else if (bg) c = bg;
          else c = { r: 0, g: 0, b: 0, a: 0 };
          if (o.grid && scale >= 4 && (sx === 0 || sy === 0)) c = blend(c.a ? c : CHECK_A, GRID);
          put(png, ox + x * scale + sx, oy + y * scale + sy, o.grayscale ? gray(c) : c);
        }
      }
    }
  }
}

export function renderScaled(canvas: CanvasState, o: ScaledOptions = {}): Buffer {
  return PNG.sync.write(scaledImage(canvas, o));
}

/** renderScaled as pixels, for building larger images. */
export function scaledImage(canvas: CanvasState, o: ScaledOptions = {}): PNG {
  const scale = o.scale ?? 1;
  if (!Number.isInteger(scale) || scale < 1 || scale > 32) {
    throw new Error(`scale must be an integer from 1 to 32, got ${scale}.`);
  }
  const png = new PNG({ width: canvas.width * scale, height: canvas.height * scale, colorType: 6 });
  drawInto(png, canvas, 0, 0, { ...o, scale });
  if (o.showSlice9 && canvas.slice9 && scale >= 3) {
    const [left, top, right, bottom] = canvas.slice9;
    const xLines = [left * scale, (canvas.width - right) * scale - 1];
    const yLines = [top * scale, (canvas.height - bottom) * scale - 1];
    for (const gx of xLines) {
      if (gx >= 0 && gx < png.width) {
        for (let y = 0; y < png.height; y++) put(png, gx, y, o.grayscale ? gray(SLICE_GUIDE) : SLICE_GUIDE);
      }
    }
    for (const gy of yLines) {
      if (gy >= 0 && gy < png.height) {
        for (let x = 0; x < png.width; x++) put(png, x, gy, o.grayscale ? gray(SLICE_GUIDE) : SLICE_GUIDE);
      }
    }
  }
  return png;
}

export interface SheetOptions {
  scale?: number;
  columns?: number;
  /** Colour behind each sprite (the game's tile colour), and of the gaps between them. */
  background?: string;
  gapColor?: string;
  gap?: number;
  grayscale?: boolean;
}

/** Many sprites side by side on one image, for reviewing a whole batch at once. */
export function renderSheet(canvases: CanvasState[], o: SheetOptions = {}): Buffer {
  if (canvases.length === 0) throw new Error("A sheet needs at least one sprite.");
  const scale = o.scale ?? 4;
  if (!Number.isInteger(scale) || scale < 1 || scale > 32) {
    throw new Error(`scale must be an integer from 1 to 32, got ${scale}.`);
  }
  const columns = Math.max(1, Math.min(o.columns ?? canvases.length, canvases.length));
  const rows = Math.ceil(canvases.length / columns);
  const gap = o.gap ?? Math.max(2, scale * 2);
  const cellW = Math.max(...canvases.map((c) => c.width)) * scale;
  const cellH = Math.max(...canvases.map((c) => c.height)) * scale;
  const width = columns * cellW + (columns + 1) * gap;
  const height = rows * cellH + (rows + 1) * gap;
  assertImageSize(
    width,
    height,
    "sheet",
    "Use a smaller scale, set columns, or split the sprites over several sheets."
  );
  const png = new PNG({ width, height, colorType: 6 });
  const gapC = parseHexColor(o.gapColor ?? "#15171c").rgba;
  const bg = o.background ?? "#33383f";
  const bgC = parseHexColor(bg).rgba;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) put(png, x, y, o.grayscale ? gray(gapC) : gapC);
  canvases.forEach((c, i) => {
    const col = i % columns;
    const row = Math.floor(i / columns);
    const cx = gap + col * (cellW + gap);
    const cy = gap + row * (cellH + gap);
    for (let y = 0; y < cellH; y++)
      for (let x = 0; x < cellW; x++) put(png, cx + x, cy + y, o.grayscale ? gray(bgC) : bgC);
    // Centre smaller sprites in their cell
    const ox = cx + Math.floor((cellW - c.width * scale) / 2);
    const oy = cy + Math.floor((cellH - c.height * scale) / 2);
    drawInto(png, c, ox, oy, { scale, background: bg, grayscale: o.grayscale });
  });
  return PNG.sync.write(png);
}
