import { PNG } from "pngjs";
import { nearestColorIndex, parseHexColor } from "./palette.js";
import { newCanvas } from "./sprite.js";
import type { CanvasState } from "./types.js";

export interface ImportResult {
  canvas: CanvasState;
  /** Pixels whose colour wasn't exactly in the palette and were snapped to the nearest one. */
  snapped: number;
}

/**
 * Turns PNG bytes back into an indexed sprite. Pixels under half opacity become transparent; every other pixel
 * takes the nearest palette colour.
 */
export function importPng(
  bytes: Buffer,
  name: string,
  palette: string[],
  paletteProfile?: string
): ImportResult {
  const png = PNG.sync.read(bytes);
  const canvas = newCanvas(name, png.width, png.height, palette, paletteProfile);
  const exact = new Map<string, number>();
  canvas.palette.forEach((hex, i) => {
    if (i === 0) return;
    const c = parseHexColor(hex).rgba;
    exact.set(`${c.r},${c.g},${c.b}`, i);
  });
  let snapped = 0;
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const o = (y * png.width + x) * 4;
      const [r, g, b, a] = [png.data[o], png.data[o + 1], png.data[o + 2], png.data[o + 3]];
      if (a < 128) continue;
      const hit = exact.get(`${r},${g},${b}`);
      if (hit !== undefined) {
        canvas.pixels[y][x] = hit;
      } else {
        canvas.pixels[y][x] = nearestColorIndex(canvas.palette, r, g, b);
        snapped++;
      }
    }
  }
  return { canvas, snapped };
}
