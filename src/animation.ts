import { PNG } from "pngjs";
import { flattenFrame, frameDurations } from "./doc.js";
import { encodeAnimatedGif, MAX_GIF_SIDE } from "./gif.js";
import { assertImageSize } from "./limits.js";
import { parseHexColor } from "./palette.js";
import { CHECK_A, CHECK_B } from "./render.js";
import type { CanvasState, RGBA } from "./types.js";

/** Previews of a sprite's frames: an onion-skin contact strip and an animated GIF. */

export interface AnimationPreviewOptions {
  scale?: number;
  /** Shows the previous frame faintly behind each frame. Default true. */
  onionSkin?: boolean;
  /** Hex colour behind the sprite, or "checker" (default). */
  background?: string;
  columns?: number;
}

const MAX_GIF_PIXELS = 32_000_000;

function checkScale(scale: number): void {
  if (!Number.isInteger(scale) || scale < 1 || scale > 16) {
    throw new Error(`scale must be an integer from 1 to 16, got ${scale}.`);
  }
}

function backgroundAt(bg: RGBA | "checker", x: number, y: number, cell: number): RGBA {
  if (bg !== "checker") return bg;
  return (Math.floor(x / cell) + Math.floor(y / cell)) % 2 ? CHECK_A : CHECK_B;
}

function mix(a: RGBA, b: RGBA, t: number): RGBA {
  return {
    r: Math.round(a.r + (b.r - a.r) * t),
    g: Math.round(a.g + (b.g - a.g) * t),
    b: Math.round(a.b + (b.b - a.b) * t),
    a: 255,
  };
}

/** The given frames (in play order) side by side, wrapping after `columns`, each with the one before it ghosted in. */
export function renderAnimationStrip(c: CanvasState, frames: number[], o: AnimationPreviewOptions = {}): Buffer {
  const scale = o.scale ?? 4;
  checkScale(scale);
  if (frames.length === 0) throw new Error("No frames to show.");
  const columns = Math.max(1, Math.min(o.columns ?? 8, frames.length));
  const rows = Math.ceil(frames.length / columns);
  const gap = Math.max(2, scale);
  const cw = c.width * scale;
  const ch = c.height * scale;
  const width = columns * cw + (columns + 1) * gap;
  const height = rows * ch + (rows + 1) * gap;
  assertImageSize(width, height, "animation preview", "Use a smaller scale or fewer frames.");
  const bg: RGBA | "checker" =
    !o.background || o.background === "checker" ? "checker" : parseHexColor(o.background).rgba;
  const colors = c.palette.map((hex) => parseHexColor(hex).rgba);
  const grids = new Map<number, number[][]>();
  const grid = (f: number) => {
    let g = grids.get(f);
    if (!g) {
      g = flattenFrame(c, f);
      grids.set(f, g);
    }
    return g;
  };

  const png = new PNG({ width, height, colorType: 6 });
  png.data.fill(0);
  for (let i = 0; i < png.data.length; i += 4) png.data.set([0x15, 0x17, 0x1c, 255], i);
  const cell = Math.max(1, Math.floor(scale / 2));
  frames.forEach((f, n) => {
    const ox = gap + (n % columns) * (cw + gap);
    const oy = gap + Math.floor(n / columns) * (ch + gap);
    const cur = grid(f);
    const prev =
      o.onionSkin !== false && frames.length > 1 ? grid(frames[(n - 1 + frames.length) % frames.length]!) : null;
    for (let y = 0; y < c.height; y++)
      for (let x = 0; x < c.width; x++) {
        const ci = cur[y]![x]!;
        const pi = prev ? prev[y]![x]! : 0;
        for (let sy = 0; sy < scale; sy++)
          for (let sx = 0; sx < scale; sx++) {
            const px = x * scale + sx;
            const py = y * scale + sy;
            let col: RGBA;
            if (ci !== 0) col = colors[ci]!;
            else {
              col = backgroundAt(bg, px, py, cell);
              if (pi !== 0) col = mix(col, colors[pi]!, 0.3);
            }
            png.data.set([col.r, col.g, col.b, 255], ((oy + py) * width + ox + px) * 4);
          }
      }
  });
  return PNG.sync.write(png);
}

/** The frames as an animated GIF, each shown for its own duration. */
export function renderAnimationGif(
  c: CanvasState,
  frames: number[],
  o: { scale?: number; background?: string } = {}
): Buffer {
  const scale = o.scale ?? 4;
  checkScale(scale);
  const width = c.width * scale;
  const height = c.height * scale;
  if (width > MAX_GIF_SIDE || height > MAX_GIF_SIDE || width * height * frames.length > MAX_GIF_PIXELS) {
    throw new Error(`A GIF of ${frames.length} frames at ${width}x${height} is too large. Use a smaller scale.`);
  }
  const bg = o.background && o.background !== "transparent" ? parseHexColor(o.background).rgba : undefined;
  const colors = c.palette.map((hex) => parseHexColor(hex).rgba);
  const durations = frameDurations(c);
  return encodeAnimatedGif(
    frames.map((f) => {
      const g = flattenFrame(c, f);
      const rgba = new Uint8Array(width * height * 4);
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const ci = g[Math.floor(y / scale)]![Math.floor(x / scale)]!;
          const col = ci !== 0 ? colors[ci]! : bg;
          if (col) rgba.set([col.r, col.g, col.b, 255], (y * width + x) * 4);
        }
      return { width, height, rgba, delayCs: durations[f]! / 10 };
    })
  );
}
