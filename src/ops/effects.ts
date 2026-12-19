import type { CanvasState } from "../types.js";
import { assertColor, assertInt, assertInts, clipRange, inside, plot } from "./core.js";

/** Effects that read the existing art: outlines, dithering, bevels, drop shadows and UI panels. */

/**
 * Draws a 1-pixel outline around everything that isn't transparent: each transparent pixel touching a coloured
 * one (side by side, or also diagonally with corners=true) becomes ci.
 */
export function outline(c: CanvasState, ci: number, corners = false): number {
  assertColor(c, ci);
  if (ci === 0) throw new Error("The outline colour can't be transparent (index 0).");
  const dirs: Array<[number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  if (corners) dirs.push([1, 1], [1, -1], [-1, 1], [-1, -1]);
  const targets: Array<[number, number]> = [];
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      if (c.pixels[y]![x]! !== 0) continue;
      if (dirs.some(([dx, dy]) => inside(c, x + dx, y + dy) && c.pixels[y + dy]![x + dx]! !== 0)) {
        targets.push([x, y]);
      }
    }
  }
  for (const [x, y] of targets) c.pixels[y]![x] = ci;
  return targets.length;
}

/** 2-color checker or ordered 2x2 Bayer pattern inside a rectangle (optionally only over already-colored pixels). */
export function dither(
  c: CanvasState,
  x: number,
  y: number,
  w: number,
  h: number,
  colorA: number,
  colorB: number,
  pattern: "checker" | "bayer25" | "bayer75" = "checker",
  onlyNonZero = false
): number {
  assertInts({ x, y, width: w, height: h });
  if (w < 1 || h < 1) throw new Error(`Dither region must be at least 1x1, got ${w}x${h}.`);
  assertColor(c, colorA, "colorA");
  assertColor(c, colorB, "colorB");
  let n = 0;
  const [y0, y1] = clipRange(y, y + h, c.height);
  const [x0, x1] = clipRange(x, x + w, c.width);
  for (let yy = y0; yy < y1; yy++) {
    for (let xx = x0; xx < x1; xx++) {
      if (onlyNonZero && c.pixels[yy]![xx]! === 0) continue;
      const mx = ((xx % 2) + 2) % 2;
      const my = ((yy % 2) + 2) % 2;
      let useB = false;
      if (pattern === "checker") useB = (mx + my) % 2 === 1;
      else if (pattern === "bayer25") useB = mx === 1 && my === 1;
      else useB = !(mx === 0 && my === 0);
      c.pixels[yy]![xx] = useB ? colorB : colorA;
      n++;
    }
  }
  return n;
}

/**
 * Selective outline: places a 1-pixel border on transparent pixels adjacent to coloured pixels, choosing
 * map[neighborColor] ?? fallbackColor. Priority goes to orthogonal neighbors before diagonals.
 */
export function selOutline(
  c: CanvasState,
  map: Record<string, number>,
  fallbackColor: number,
  corners = false
): number {
  assertColor(c, fallbackColor, "fallbackColor");
  for (const v of Object.values(map)) {
    assertColor(c, v);
    if (v === 0) throw new Error("Selective outline target cannot be transparent (index 0).");
  }
  const ortho: Array<[number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  const diag: Array<[number, number]> = corners
    ? [
        [1, 1],
        [1, -1],
        [-1, 1],
        [-1, -1],
      ]
    : [];
  const writes: Array<[number, number, number]> = [];
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      if (c.pixels[y]![x]! !== 0) continue;
      let hitNeighbor = 0;
      for (const [dx, dy] of ortho) {
        if (inside(c, x + dx, y + dy) && c.pixels[y + dy]![x + dx]! !== 0) {
          hitNeighbor = c.pixels[y + dy]![x + dx]!;
          break;
        }
      }
      if (!hitNeighbor) {
        for (const [dx, dy] of diag) {
          if (inside(c, x + dx, y + dy) && c.pixels[y + dy]![x + dx]! !== 0) {
            hitNeighbor = c.pixels[y + dy]![x + dx]!;
            break;
          }
        }
      }
      if (!hitNeighbor) continue;
      const outColor = map[String(hitNeighbor)] ?? fallbackColor;
      if (outColor !== 0) writes.push([x, y, outColor]);
    }
  }
  for (const [x, y, ci] of writes) c.pixels[y]![x] = ci;
  return writes.length;
}

/** Adds 1px top-left inner highlight and bottom-right inner shadow along opaque edges (or a specific color index). */
export function bevel(c: CanvasState, highlightColor: number, shadowColor: number, onlyIndex?: number): number {
  assertColor(c, highlightColor, "highlight");
  assertColor(c, shadowColor, "shadow");
  if (onlyIndex !== undefined) assertColor(c, onlyIndex, "onlyIndex");
  const isTarget = (x: number, y: number) =>
    inside(c, x, y) && (onlyIndex !== undefined ? c.pixels[y]![x]! === onlyIndex : c.pixels[y]![x]! !== 0);
  const writes: Array<[number, number, number]> = [];
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      if (!isTarget(x, y)) continue;
      const emptyTopLeft = !isTarget(x, y - 1) || !isTarget(x - 1, y);
      const emptyBotRight = !isTarget(x, y + 1) || !isTarget(x + 1, y);
      if (emptyBotRight && shadowColor !== 0) writes.push([x, y, shadowColor]);
      else if (emptyTopLeft && highlightColor !== 0) writes.push([x, y, highlightColor]);
    }
  }
  for (const [x, y, ci] of writes) c.pixels[y]![x] = ci;
  return writes.length;
}

export interface PanelStyle {
  fill: number;
  outline: number;
  highlight: number;
  shadow: number;
  /** Thickness of the bottom shadow (default 1). 0 leaves it out, e.g. for a pressed button. */
  bottom?: number;
  /** Pixels cut from each corner, in steps (default 1). */
  cut?: number;
}

/**
 * Pixel-art UI panel, from the outside in: a 1-pixel outline with stepped corners, a highlight on the top and left, a
 * shadow on the right and bottom, then the fill. Swap highlight and shadow for a recessed slot.
 */
export function panel(c: CanvasState, x: number, y: number, w: number, h: number, style: PanelStyle): number {
  const { fill, outline: edge, highlight, shadow, bottom = 1, cut = 1 } = style;
  assertInts({ x, y, width: w, height: h, bottom, cut });
  if (bottom < 0 || cut < 0) throw new Error("bottom and cut must be non-negative.");
  if (w < 2 * cut + 3 || h < 2 * cut + 3 + bottom) {
    throw new Error(`Panel ${w}x${h} is too small for cut ${cut} and bottom ${bottom}.`);
  }
  for (const [label, ci] of Object.entries({ fill, outline: edge, highlight, shadow })) assertColor(c, ci, label);
  // Distance in from the nearest corner, stepped: a pixel is inside when it clears the cut on one axis or the other
  const inPanel = (px: number, py: number) => {
    const ix = Math.min(px - x, x + w - 1 - px);
    const iy = Math.min(py - y, y + h - 1 - py);
    return ix >= 0 && iy >= 0 && ix + iy >= cut;
  };
  let n = 0;
  const [y0, y1] = clipRange(y, y + h, c.height);
  const [x0, x1] = clipRange(x, x + w, c.width);
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      if (!inPanel(px, py)) continue;
      const border = !inPanel(px - 1, py) || !inPanel(px + 1, py) || !inPanel(px, py - 1) || !inPanel(px, py + 1);
      let ci = fill;
      if (border) ci = edge;
      else if (py >= y + h - 1 - bottom) ci = shadow;
      else if (py === y + 1 || px === x + 1) ci = highlight;
      else if (px === x + w - 2 && bottom > 0) ci = shadow;
      n += plot(c, px, py, ci);
    }
  }
  return n;
}

/** Places a drop-shadow pixel at (x + dx, y + dy) on transparent pixels beneath opaque pixels. */
export function dropShadow(c: CanvasState, shadowColor: number, dx = 0, dy = 1): number {
  assertColor(c, shadowColor);
  if (shadowColor === 0) throw new Error("shadowColor cannot be transparent (index 0).");
  assertInt("dx", dx);
  assertInt("dy", dy);
  const writes: Array<[number, number]> = [];
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      if (c.pixels[y]![x]! === 0) continue;
      const sx = x + dx;
      const sy = y + dy;
      if (inside(c, sx, sy) && c.pixels[sy]![sx]! === 0) writes.push([sx, sy]);
    }
  }
  for (const [x, y] of writes) c.pixels[y]![x] = shadowColor;
  return writes.length;
}
