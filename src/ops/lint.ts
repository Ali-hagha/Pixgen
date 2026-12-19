import { parseHexColor } from "../palette.js";
import { colorDistance } from "../palette-tools.js";
import type { CanvasState } from "../types.js";
import { inside } from "./core.js";
import { contentBounds } from "./transform.js";

/** Sprite inspection: lint report and colour counts. */

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

export interface SpriteLintReport {
  orphanPixels: Array<[number, number]>;
  colorsUsed: number;
  opaquePixels: number;
  fillRatio: number;
  bounds: { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number } | null;
  luminanceSpread: number;
  warnings: string[];
}

/** Inspects a sprite for orphan 1px noise, margin/fill ratio, palette count, and contrast spread. */
export function lintSprite(c: CanvasState): SpriteLintReport {
  const orphanPixels: Array<[number, number]> = [];
  const used = new Set<number>();
  let opaquePixels = 0;

  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      const ci = c.pixels[y]![x]!;
      if (ci === 0) continue;
      opaquePixels++;
      used.add(ci);

      const hasNeighbor = NEIGHBOURS.some(([dx, dy]) => inside(c, x + dx, y + dy) && c.pixels[y + dy]![x + dx]! !== 0);
      if (!hasNeighbor) orphanPixels.push([x, y]);
    }
  }

  let minLum = 255;
  let maxLum = 0;
  for (const ci of used) {
    const { r, g, b } = parseHexColor(c.palette[ci]!).rgba;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (lum < minLum) minLum = lum;
    if (lum > maxLum) maxLum = lum;
  }

  const bounds = contentBounds(c);
  const fillRatio = opaquePixels / (c.width * c.height);
  const luminanceSpread = used.size > 0 ? Math.round(maxLum - minLum) : 0;
  const warnings: string[] = [];

  if (opaquePixels === 0) warnings.push("Sprite is completely empty.");
  if (orphanPixels.length > 0) {
    warnings.push(
      `${orphanPixels.length} isolated 1px orphan pixel(s): ${orphanPixels
        .slice(0, 4)
        .map(([x, y]) => `(${x},${y})`)
        .join(", ")}`
    );
  }
  if (used.size > 0 && used.size < 3 && c.width >= 16) {
    warnings.push(`Only ${used.size} colour(s) used; consider adding highlight/shadow shading.`);
  }
  if (used.size >= 2 && luminanceSpread < 35) {
    warnings.push(`Low luminance contrast spread (${luminanceSpread}/255); sprite may look flat in greyscale.`);
  }
  const close = closeColorPairs(
    c.palette,
    [...used].sort((a, b) => a - b)
  );
  if (close.length > 0) {
    warnings.push(
      `Colours that look almost the same: ${close
        .slice(0, 4)
        .map(([a, b]) => `[${a}] and [${b}]`)
        .join(", ")}; merge them or push them apart.`
    );
  }

  return { orphanPixels, colorsUsed: used.size, opaquePixels, fillRatio, bounds, luminanceSpread, warnings };
}

/** Delta E below which two colours are hard to tell apart at pixel scale. */
export const CLOSE_COLOR_DELTA = 6;

/** Pairs of the given palette indices whose colours are perceptually too close. */
export function closeColorPairs(palette: string[], indices: number[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < indices.length; i++)
    for (let j = i + 1; j < indices.length; j++) {
      const a = indices[i]!;
      const b = indices[j]!;
      if (colorDistance(palette[a]!, palette[b]!) < CLOSE_COLOR_DELTA) out.push([a, b]);
    }
  return out;
}

/** Counts of colours in use (index -> pixels), for summaries and palette checks. */
export function colorCounts(c: CanvasState): Map<number, number> {
  const m = new Map<number, number>();
  for (const row of c.pixels) for (const i of row) m.set(i, (m.get(i) ?? 0) + 1);
  return m;
}
