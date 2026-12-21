import { PNG } from "pngjs";
import { assertImageSize } from "./limits.js";
import { parseHexColor } from "./palette.js";
import { gray, type ScaledOptions, scaledImage } from "./render.js";
import type { CanvasState } from "./types.js";

/** Images for judging art rather than just seeing it: one sprite every way at once, and two versions side by side. */

const PAGE = "#15171c";
const LIGHT = "#d9dde3";
const DARK = "#1b1d24";
/** The tile colour render_sheet uses behind sprites. */
const NEUTRAL = "#33383f";
const MARK = "#ff00ff";
const GAP = 8;

/** Rows of images, each centred vertically in its row, on the page colour. */
export function layout(rows: PNG[][]): PNG {
  const rowSize = (row: PNG[]) => ({
    width: row.reduce((n, p) => n + p.width, 0) + GAP * (row.length - 1),
    height: Math.max(...row.map((p) => p.height)),
  });
  const sizes = rows.map(rowSize);
  const width = Math.max(...sizes.map((s) => s.width));
  const height = sizes.reduce((n, s) => n + s.height, 0) + GAP * (rows.length - 1);
  assertImageSize(width, height, "preview", "Use a smaller scale.");
  const page = new PNG({ width, height, colorType: 6 });
  const { r, g, b } = parseHexColor(PAGE).rgba;
  for (let i = 0; i < page.data.length; i += 4) page.data.set([r, g, b, 255], i);
  let y = 0;
  rows.forEach((row, i) => {
    let x = 0;
    for (const image of row) {
      PNG.bitblt(image, page, 0, 0, image.width, image.height, x, y + ((sizes[i]!.height - image.height) >> 1));
      x += image.width + GAP;
    }
    y += sizes[i]!.height + GAP;
  });
  return page;
}

/**
 * One sprite, large, then the checks an artist makes: 1x, 2x and 3x; and at 3x in greyscale, as a silhouette, and on a
 * light and a dark background.
 */
export function renderReview(c: CanvasState, o: ScaledOptions = {}): Buffer {
  const silhouette = { ...c, palette: c.palette.map((hex, i) => (i === 0 ? hex : "#000000")) };
  const checks = layout([
    [1, 2, 3].map((scale) => scaledImage(c, { scale, background: NEUTRAL })),
    [
      scaledImage(c, { scale: 3, background: NEUTRAL, grayscale: true }),
      scaledImage(silhouette, { scale: 3, background: LIGHT }),
    ],
    [scaledImage(c, { scale: 3, background: LIGHT }), scaledImage(c, { scale: 3, background: DARK })],
  ]);
  return PNG.sync.write(layout([[scaledImage(c, o), checks]]));
}

export interface PixelDiff {
  /** Pixels whose colour differs, by hex rather than by index, so recolouring the palette counts too. */
  changed: number;
  bounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
  /** changed[y][x], over the larger of the two sizes (both aligned at the top left). */
  mask: boolean[][];
}

export function diffSprites(before: CanvasState, after: CanvasState): PixelDiff {
  const width = Math.max(before.width, after.width);
  const height = Math.max(before.height, after.height);
  // undefined off the canvas; transparent pixels are index 0 in every palette
  const at = (c: CanvasState, x: number, y: number) => c.palette[c.pixels[y]?.[x] ?? 0];
  const out: PixelDiff = { changed: 0, bounds: null, mask: [] };
  for (let y = 0; y < height; y++) {
    const row: boolean[] = [];
    for (let x = 0; x < width; x++) {
      const differs = at(before, x, y) !== at(after, x, y);
      row.push(differs);
      if (!differs) continue;
      out.changed++;
      const b = out.bounds;
      out.bounds = b
        ? {
            minX: Math.min(b.minX, x),
            minY: Math.min(b.minY, y),
            maxX: Math.max(b.maxX, x),
            maxY: Math.max(b.maxY, y),
          }
        : { minX: x, minY: y, maxX: x, maxY: y };
    }
    out.mask.push(row);
  }
  return out;
}

/** Before, after, and after in grey with changed pixels marked; then before and after again at 1x and 2x. */
export function renderCompare(before: CanvasState, after: CanvasState, diff: PixelDiff, o: ScaledOptions = {}): Buffer {
  const height = diff.mask.length;
  const width = diff.mask[0]!.length;
  // The after image in grey, faded towards the page so the marks stand out, plus one colour for the marks
  const faded = after.palette.map((hex, i) => {
    if (i === 0) return hex;
    const l = Math.round(gray(parseHexColor(hex).rgba).r * 0.5 + 40);
    return `#${l.toString(16).padStart(2, "0").repeat(3)}`;
  });
  const marks: CanvasState = {
    name: after.name,
    width,
    height,
    palette: [...faded, MARK],
    pixels: diff.mask.map((row, y) => row.map((changed, x) => (changed ? faded.length : (after.pixels[y]?.[x] ?? 0)))),
  };
  const small = (c: CanvasState) =>
    [1, 2].map((scale) => scaledImage(c, { scale, background: NEUTRAL, grayscale: o.grayscale }));
  return PNG.sync.write(
    layout([
      [scaledImage(before, o), scaledImage(after, o), scaledImage(marks, { ...o, grayscale: false })],
      [...small(before), ...small(after)],
    ])
  );
}
