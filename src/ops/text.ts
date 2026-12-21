import type { CanvasState } from "../types.js";
import { assertColor, assertInts, clipRange, plot } from "./core.js";

/** Bitmap text and gradients. */

export type FontName = "3x5" | "5x7";

interface Font {
  width: number;
  height: number;
  glyphs: Map<string, string[]>;
}

/** Glyphs as rows of 0/1 separated by "/". Lower case letters use the capitals. */
const FONT_3X5: Record<string, string> = {
  A: "010/101/111/101/101",
  B: "110/101/110/101/110",
  C: "011/100/100/100/011",
  D: "110/101/101/101/110",
  E: "111/100/110/100/111",
  F: "111/100/110/100/100",
  G: "011/100/101/101/011",
  H: "101/101/111/101/101",
  I: "111/010/010/010/111",
  J: "001/001/001/101/010",
  K: "101/101/110/101/101",
  L: "100/100/100/100/111",
  M: "101/111/111/101/101",
  N: "110/101/101/101/101",
  O: "010/101/101/101/010",
  P: "110/101/110/100/100",
  Q: "010/101/101/110/011",
  R: "110/101/110/101/101",
  S: "011/100/010/001/110",
  T: "111/010/010/010/010",
  U: "101/101/101/101/111",
  V: "101/101/101/101/010",
  W: "101/101/111/111/101",
  X: "101/101/010/101/101",
  Y: "101/101/010/010/010",
  Z: "111/001/010/100/111",
  "0": "111/101/101/101/111",
  "1": "010/110/010/010/111",
  "2": "110/001/010/100/111",
  "3": "110/001/010/001/110",
  "4": "101/101/111/001/001",
  "5": "111/100/110/001/110",
  "6": "011/100/111/101/111",
  "7": "111/001/010/010/010",
  "8": "111/101/111/101/111",
  "9": "111/101/111/001/110",
  " ": "000/000/000/000/000",
  ".": "000/000/000/000/010",
  ",": "000/000/000/010/100",
  "!": "010/010/010/000/010",
  "?": "110/001/010/000/010",
  ":": "000/010/000/010/000",
  "-": "000/000/111/000/000",
  "+": "000/010/111/010/000",
  "/": "001/001/010/100/100",
  "'": "010/010/000/000/000",
  "(": "001/010/010/010/001",
  ")": "100/010/010/010/100",
  "=": "000/111/000/111/000",
  "%": "101/001/010/100/101",
  "<": "001/010/100/010/001",
  ">": "100/010/001/010/100",
  "*": "000/101/010/101/000",
  _: "000/000/000/000/111",
};

const FONT_5X7: Record<string, string> = {
  A: "01110/10001/10001/11111/10001/10001/10001",
  B: "11110/10001/10001/11110/10001/10001/11110",
  C: "01110/10001/10000/10000/10000/10001/01110",
  D: "11110/10001/10001/10001/10001/10001/11110",
  E: "11111/10000/10000/11110/10000/10000/11111",
  F: "11111/10000/10000/11110/10000/10000/10000",
  G: "01110/10001/10000/10111/10001/10001/01111",
  H: "10001/10001/10001/11111/10001/10001/10001",
  I: "01110/00100/00100/00100/00100/00100/01110",
  J: "00111/00010/00010/00010/00010/10010/01100",
  K: "10001/10010/10100/11000/10100/10010/10001",
  L: "10000/10000/10000/10000/10000/10000/11111",
  M: "10001/11011/10101/10101/10001/10001/10001",
  N: "10001/10001/11001/10101/10011/10001/10001",
  O: "01110/10001/10001/10001/10001/10001/01110",
  P: "11110/10001/10001/11110/10000/10000/10000",
  Q: "01110/10001/10001/10001/10101/10010/01101",
  R: "11110/10001/10001/11110/10100/10010/10001",
  S: "01111/10000/10000/01110/00001/00001/11110",
  T: "11111/00100/00100/00100/00100/00100/00100",
  U: "10001/10001/10001/10001/10001/10001/01110",
  V: "10001/10001/10001/10001/10001/01010/00100",
  W: "10001/10001/10001/10101/10101/10101/01010",
  X: "10001/10001/01010/00100/01010/10001/10001",
  Y: "10001/10001/10001/01010/00100/00100/00100",
  Z: "11111/00001/00010/00100/01000/10000/11111",
  "0": "01110/10001/10011/10101/11001/10001/01110",
  "1": "00100/01100/00100/00100/00100/00100/01110",
  "2": "01110/10001/00001/00010/00100/01000/11111",
  "3": "11111/00010/00100/00010/00001/10001/01110",
  "4": "00010/00110/01010/10010/11111/00010/00010",
  "5": "11111/10000/11110/00001/00001/10001/01110",
  "6": "00110/01000/10000/11110/10001/10001/01110",
  "7": "11111/00001/00010/00100/01000/01000/01000",
  "8": "01110/10001/10001/01110/10001/10001/01110",
  "9": "01110/10001/10001/01111/00001/00010/01100",
  " ": "00000/00000/00000/00000/00000/00000/00000",
  ".": "00000/00000/00000/00000/00000/01100/01100",
  ",": "00000/00000/00000/00000/01100/00100/01000",
  "!": "00100/00100/00100/00100/00100/00000/00100",
  "?": "01110/10001/00001/00010/00100/00000/00100",
  ":": "00000/01100/01100/00000/01100/01100/00000",
  "-": "00000/00000/00000/11111/00000/00000/00000",
  "+": "00000/00100/00100/11111/00100/00100/00000",
  "/": "00001/00001/00010/00100/01000/10000/10000",
  "'": "00100/00100/01000/00000/00000/00000/00000",
  "(": "00010/00100/01000/01000/01000/00100/00010",
  ")": "01000/00100/00010/00010/00010/00100/01000",
  "=": "00000/00000/11111/00000/11111/00000/00000",
  "%": "11000/11001/00010/00100/01000/10011/00011",
  "<": "00010/00100/01000/10000/01000/00100/00010",
  ">": "01000/00100/00010/00001/00010/00100/01000",
  "*": "00000/00100/10101/01110/10101/00100/00000",
  _: "00000/00000/00000/00000/00000/00000/11111",
};

function buildFont(src: Record<string, string>): Font {
  const glyphs = new Map(Object.entries(src).map(([ch, rows]) => [ch, rows.split("/")]));
  const first = glyphs.get("A")!;
  return { width: first[0]!.length, height: first.length, glyphs };
}

const FONTS: Record<FontName, Font> = { "3x5": buildFont(FONT_3X5), "5x7": buildFont(FONT_5X7) };

/** Size of text in a font: monospaced, 1px between letters and lines. */
export function measureText(text: string, font: FontName = "3x5"): { width: number; height: number } {
  const f = FONTS[font];
  const lines = text.split("\n");
  const longest = Math.max(...lines.map((l) => l.length));
  return {
    width: longest > 0 ? longest * (f.width + 1) - 1 : 0,
    height: lines.length * (f.height + 1) - 1,
  };
}

/** Writes text with its top-left at (x, y); "\n" starts a new line. Returns the pixels set. */
export function drawText(
  c: CanvasState,
  x: number,
  y: number,
  text: string,
  ci: number,
  font: FontName = "3x5"
): number {
  assertInts({ x, y });
  assertColor(c, ci);
  const f = FONTS[font];
  const unknown = [...new Set([...text.toUpperCase()].filter((ch) => ch !== "\n" && !f.glyphs.has(ch)))];
  if (unknown.length > 0) {
    throw new Error(
      `The ${font} font has no ${unknown.map((ch) => JSON.stringify(ch)).join(", ")}. It has A-Z, 0-9 and ${[...f.glyphs.keys()].filter((k) => !/[A-Z0-9]/.test(k)).join(" ")}`
    );
  }
  let n = 0;
  text.split("\n").forEach((line, li) => {
    [...line.toUpperCase()].forEach((ch, i) => {
      const rows = f.glyphs.get(ch)!;
      const gx = x + i * (f.width + 1);
      const gy = y + li * (f.height + 1);
      rows.forEach((row, ry) => {
        for (let rx = 0; rx < row.length; rx++) if (row[rx] === "1") n += plot(c, gx + rx, gy + ry, ci);
      });
    });
  });
  return n;
}

/** 4x4 ordered dither: each cell's place in the order pixels switch colour, 0..15. */
export const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

export type GradientDirection = "down" | "up" | "right" | "left" | "radial";

/**
 * Fills a rectangle with a gradient through the given colours (first at the start, or at the centre when radial),
 * blending neighbouring colours with a 4x4 ordered (Bayer) dither unless dither is false.
 */
export function gradient(
  c: CanvasState,
  x: number,
  y: number,
  w: number,
  h: number,
  colors: number[],
  direction: GradientDirection = "down",
  ditherOn = true,
  onlyNonZero = false
): number {
  assertInts({ x, y, width: w, height: h });
  if (w < 1 || h < 1) throw new Error(`Gradient region must be at least 1x1, got ${w}x${h}.`);
  if (colors.length < 2) throw new Error("A gradient needs at least 2 colours.");
  colors.forEach((ci, i) => {
    assertColor(c, ci, `colors[${i}]`);
  });
  const steps = colors.length - 1;
  const [y0, y1] = clipRange(y, y + h, c.height);
  const [x0, x1] = clipRange(x, x + w, c.width);
  let n = 0;
  for (let yy = y0; yy < y1; yy++) {
    for (let xx = x0; xx < x1; xx++) {
      if (onlyNonZero && c.pixels[yy]![xx]! === 0) continue;
      const u = w > 1 ? (xx - x) / (w - 1) : 0;
      const v = h > 1 ? (yy - y) / (h - 1) : 0;
      let t: number;
      if (direction === "down") t = v;
      else if (direction === "up") t = 1 - v;
      else if (direction === "right") t = u;
      else if (direction === "left") t = 1 - u;
      else t = Math.min(1, Math.hypot(u * 2 - 1, v * 2 - 1));
      const p = t * steps;
      const base = Math.min(Math.floor(p), steps);
      const frac = p - base;
      let idx: number;
      if (!ditherOn) idx = Math.round(p);
      else {
        const threshold = (BAYER4[((yy % 4) + 4) % 4]![((xx % 4) + 4) % 4]! + 0.5) / 16;
        idx = frac > threshold ? base + 1 : base;
      }
      c.pixels[yy]![xx] = colors[Math.min(idx, steps)]!;
      n++;
    }
  }
  return n;
}
