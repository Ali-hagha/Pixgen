import { PNG } from "pngjs";
import { nearestColorIndex, parseHexColor } from "./palette.js";
import { MAX_CANVAS_SIZE, newCanvas } from "./sprite.js";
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
export function importPng(bytes: Buffer, name: string, palette: string[], paletteProfile?: string): ImportResult {
  const { width, height } = readPngSize(bytes);
  if (width < 1 || height < 1 || width > MAX_CANVAS_SIZE || height > MAX_CANVAS_SIZE) {
    throw new Error(`The PNG is ${width}x${height}; sprites can be 1..${MAX_CANVAS_SIZE} on each side.`);
  }
  let png: PNG;
  try {
    png = PNG.sync.read(bytes);
  } catch (err) {
    throw new Error(`Couldn't read the PNG: ${(err as Error).message}`);
  }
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
      const [r, g, b, a] = [png.data[o]!, png.data[o + 1]!, png.data[o + 2]!, png.data[o + 3]!];
      if (a < 128) continue;
      const hit = exact.get(`${r},${g},${b}`);
      if (hit !== undefined) {
        canvas.pixels[y]![x] = hit;
      } else {
        canvas.pixels[y]![x] = nearestColorIndex(canvas.palette, r, g, b);
        snapped++;
      }
    }
  }
  return { canvas, snapped };
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Width and height from the IHDR chunk, read before decoding so a huge image is refused without allocating it. */
export function readPngSize(bytes: Buffer): { width: number; height: number } {
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.toString("latin1", 12, 16) !== "IHDR") {
    throw new Error("The file is not a PNG.");
  }
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}
