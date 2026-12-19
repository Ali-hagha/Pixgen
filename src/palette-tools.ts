import { parseHexColor } from "./palette.js";
import type { RGBA } from "./types.js";

/** Colour ramps, palette file import (.gpl, .hex, .pal, Adobe .ase, pasted lists) and colour distance. */

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const toHex = (r: number, g: number, b: number) =>
  `#${[r, g, b]
    .map((v) =>
      Math.round(Math.min(255, Math.max(0, v)))
        .toString(16)
        .padStart(2, "0")
    )
    .join("")}`.toUpperCase();

function rgbToHsl({ r, g, b }: RGBA): [number, number, number] {
  const [rr, gg, bb] = [r / 255, g / 255, b / 255];
  const max = Math.max(rr, gg, bb);
  const min = Math.min(rr, gg, bb);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === rr ? (gg - bb) / d + (gg < bb ? 6 : 0) : max === gg ? (bb - rr) / d + 2 : (rr - gg) / d + 4;
  h *= 60;
  return [h, s, l];
}

function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] =
    hue < 60
      ? [c, x, 0]
      : hue < 120
        ? [x, c, 0]
        : hue < 180
          ? [0, c, x]
          : hue < 240
            ? [0, x, c]
            : hue < 300
              ? [x, 0, c]
              : [c, 0, x];
  return toHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

/** Signed shortest turn from hue a to hue b, in degrees (-180..180). */
const turn = (a: number, b: number) => ((((b - a) % 360) + 540) % 360) - 180;

/**
 * Shades of a base colour from dark to light. Shadows turn towards blue and highlights towards yellow by up to
 * hueShift degrees, and the ends lose a little saturation, as pixel artists usually shade. The base is one of them.
 */
export function generateRamp(base: string, count: number, hueShift = 20): string[] {
  if (!Number.isInteger(count) || count < 2 || count > 16) throw new Error(`count must be 2..16, got ${count}.`);
  const [h, s, l] = rgbToHsl(parseHexColor(base).rgba);
  const mid = Math.floor((count - 1) / 2);
  const darkest = Math.max(0.06, l * 0.25);
  const lightest = Math.min(0.95, l + (1 - l) * 0.75);
  return Array.from({ length: count }, (_, i) => {
    if (i === mid) return parseHexColor(base).normalized.slice(0, 7);
    const t = i < mid ? -(mid - i) / mid : (i - mid) / (count - 1 - mid); // -1 darkest .. 1 lightest
    const target = t < 0 ? 240 : 60;
    const shift = Math.min(Math.abs(hueShift * t), Math.abs(turn(h, target))) * Math.sign(turn(h, target));
    const light = t < 0 ? l + (l - darkest) * t : l + (lightest - l) * t;
    return hslToHex(h + shift, clamp01(s * (1 - 0.2 * Math.abs(t))), clamp01(light));
  });
}

export interface ImportedColor {
  name: string;
  hex: string;
}

/** Hex colours in any text: "#ff0044", "ff0044" (one per line, as in Lospec .hex files) or a pasted list. */
export function parseHexText(text: string): ImportedColor[] {
  const found = text.match(/#?\b[0-9a-fA-F]{6}\b/g) ?? [];
  return found.map((h, i) => ({ name: `color_${i + 1}`, hex: `#${h.replace("#", "").toUpperCase()}` }));
}

/** GIMP palette (.gpl): "GIMP Palette", then lines of "R G B name". */
export function parseGpl(text: string): ImportedColor[] {
  if (!/^GIMP Palette/.test(text.trimStart()))
    throw new Error("Not a GIMP palette (it should start with 'GIMP Palette').");
  const out: ImportedColor[] = [];
  for (const line of text.split(/\r?\n/).slice(1)) {
    const m = line.match(/^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})\s*(.*)$/);
    if (!m) continue;
    const name = m[4]!.trim();
    out.push({
      name: name && name !== "Untitled" ? name : `color_${out.length + 1}`,
      hex: toHex(+m[1]!, +m[2]!, +m[3]!),
    });
  }
  return out;
}

/** JASC palette (.pal, as Paint Shop Pro and Aseprite write it): "JASC-PAL", "0100", the count, then "R G B" lines. */
export function parseJascPal(text: string): ImportedColor[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  if (lines[0] !== "JASC-PAL") throw new Error("Not a JASC palette (it should start with 'JASC-PAL').");
  const count = Number.parseInt(lines[2] ?? "", 10);
  const out: ImportedColor[] = [];
  for (const line of lines.slice(3, 3 + (Number.isFinite(count) ? count : lines.length))) {
    const m = line.match(/^(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})/);
    if (m) out.push({ name: `color_${out.length + 1}`, hex: toHex(+m[1]!, +m[2]!, +m[3]!) });
  }
  return out;
}

function labToRgb(L: number, a: number, b: number): [number, number, number] {
  let y = (L + 16) / 116;
  let x = a / 500 + y;
  let z = y - b / 200;
  const f = (t: number) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
  [x, y, z] = [f(x) * 0.95047, f(y), f(z) * 1.08883];
  const lin = [
    x * 3.2406 + y * -1.5372 + z * -0.4986,
    x * -0.9689 + y * 1.8758 + z * 0.0415,
    x * 0.0557 + y * -0.204 + z * 1.057,
  ];
  const [r, g, bl] = lin.map((v) => 255 * (v > 0.0031308 ? 1.055 * v ** (1 / 2.4) - 0.055 : 12.92 * v));
  return [r!, g!, bl!];
}

/** Adobe Swatch Exchange (.ase): RGB, CMYK, Lab and grey swatches; groups are flattened. */
export function parseAdobeAse(bytes: Buffer): ImportedColor[] {
  if (bytes.toString("latin1", 0, 4) !== "ASEF") throw new Error("Not an Adobe Swatch Exchange file.");
  const count = bytes.readUInt32BE(8);
  let p = 12;
  const out: ImportedColor[] = [];
  for (let i = 0; i < count && p + 6 <= bytes.length; i++) {
    const type = bytes.readUInt16BE(p);
    const len = bytes.readUInt32BE(p + 2);
    const start = p + 6;
    if (type === 0x0001) {
      const nameLen = bytes.readUInt16BE(start);
      let name = "";
      for (let c = 0; c < nameLen - 1; c++) name += String.fromCharCode(bytes.readUInt16BE(start + 2 + c * 2));
      let q = start + 2 + nameLen * 2;
      const model = bytes.toString("latin1", q, q + 4);
      q += 4;
      const f = (n: number) => bytes.readFloatBE(q + n * 4);
      let rgb: [number, number, number];
      if (model === "RGB ") rgb = [f(0) * 255, f(1) * 255, f(2) * 255];
      else if (model === "CMYK") rgb = [0, 1, 2].map((n) => 255 * (1 - f(n)) * (1 - f(3))) as [number, number, number];
      else if (model === "Gray") rgb = [f(0) * 255, f(0) * 255, f(0) * 255];
      else if (model === "LAB ") rgb = labToRgb(f(0) * 100, f(1), f(2));
      else throw new Error(`Unknown colour model '${model}' in the swatch file.`);
      out.push({ name: name.trim() || `color_${out.length + 1}`, hex: toHex(...rgb) });
    }
    p = start + len;
  }
  return out;
}

/** CIE Lab of a colour, for perceptual distances. */
export function toLab({ r, g, b }: RGBA): [number, number, number] {
  const lin = [r, g, b].map((v) => {
    const c = v / 255;
    return c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92;
  });
  const [lr, lg, lb] = lin as [number, number, number];
  const x = (lr * 0.4124 + lg * 0.3576 + lb * 0.1805) / 0.95047;
  const y = lr * 0.2126 + lg * 0.7152 + lb * 0.0722;
  const z = (lr * 0.0193 + lg * 0.1192 + lb * 0.9505) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

/** Perceptual distance between two colours (CIE76 delta E; under about 2.3 is hard to tell apart). */
export function colorDistance(a: string, b: string): number {
  const [l1, a1, b1] = toLab(parseHexColor(a).rgba);
  const [l2, a2, b2] = toLab(parseHexColor(b).rgba);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

/** Index of the palette colour nearest to hex by perceptual distance (never 0, the transparent entry). */
export function nearestPerceptual(palette: string[], hex: string): number {
  let best = 1;
  let bestD = Infinity;
  for (let i = 1; i < palette.length; i++) {
    const d = colorDistance(palette[i]!, hex);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}
