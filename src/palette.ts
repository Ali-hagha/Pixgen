import type { RGBA } from "./types.js";

export const TRANSPARENT_HEX = "#00000000";

export const DEFAULT_PALETTE: string[] = [
  TRANSPARENT_HEX,
  "#1A1C2C", // dark outline
  "#FFFFFF", // white highlight
  "#B13E53", // crimson
  "#EF7D57", // orange
  "#FFCD75", // gold
  "#38B764", // green
  "#29366F", // deep blue
];

/**
 * Parses and normalizes a hex color string.
 * Accepts #RGB, #RRGGBB, or #RRGGBBAA.
 * Returns normalized #RRGGBBAA (uppercase) and RGBA components.
 */
export function parseHexColor(input: string): { normalized: string; rgba: RGBA } {
  const trimmed = input.trim();
  if (!trimmed.startsWith("#")) {
    throw new Error(`Invalid hex color "${input}": must start with '#'.`);
  }

  const raw = trimmed.slice(1);
  let rHex: string;
  let gHex: string;
  let bHex: string;
  let aHex: string;

  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    rHex = raw[0] + raw[0];
    gHex = raw[1] + raw[1];
    bHex = raw[2] + raw[2];
    aHex = "FF";
  } else if (/^[0-9a-fA-F]{6}$/.test(raw)) {
    rHex = raw.slice(0, 2);
    gHex = raw.slice(2, 4);
    bHex = raw.slice(4, 6);
    aHex = "FF";
  } else if (/^[0-9a-fA-F]{8}$/.test(raw)) {
    rHex = raw.slice(0, 2);
    gHex = raw.slice(2, 4);
    bHex = raw.slice(4, 6);
    aHex = raw.slice(6, 8);
  } else {
    throw new Error(
      `Invalid hex color "${input}": expected #RGB, #RRGGBB, or #RRGGBBAA.`
    );
  }

  const r = parseInt(rHex, 16);
  const g = parseInt(gHex, 16);
  const b = parseInt(bHex, 16);
  const a = parseInt(aHex, 16);

  const normalized = `#${rHex}${gHex}${bHex}${aHex}`.toUpperCase();
  return { normalized, rgba: { r, g, b, a } };
}

/**
 * Validates and normalizes a full palette array.
 * - Must have at least 2 entries (index 0 transparent + at least 1 color).
 * - Index 0 must be pure transparency (#00000000).
 * - All non-zero indices must be fully opaque (alpha === 255) to prevent edge halos.
 */
export function validatePalette(colors: string[]): string[] {
  if (!Array.isArray(colors) || colors.length < 2) {
    throw new Error(
      "Palette must contain at least 2 entries: index 0 (#00000000) and at least 1 opaque color."
    );
  }

  const normalizedPalette: string[] = [];

  for (let i = 0; i < colors.length; i++) {
    const { normalized, rgba } = parseHexColor(colors[i]);

    if (i === 0) {
      if (rgba.a !== 0 || normalized !== TRANSPARENT_HEX) {
        throw new Error(
          `Palette index 0 must be pure transparency (${TRANSPARENT_HEX}), got "${colors[i]}".`
        );
      }
      normalizedPalette.push(TRANSPARENT_HEX);
    } else {
      if (rgba.a === 0) {
        throw new Error(
          `Palette index ${i} ("${colors[i]}") is fully transparent. Only index 0 may be transparent.`
        );
      }
      if (rgba.a !== 255) {
        throw new Error(
          `Palette index ${i} ("${colors[i]}") has partial alpha (${rgba.a}/255). Semi-transparent colors are disallowed to prevent edge halos.`
        );
      }
      normalizedPalette.push(normalized);
    }
  }

  return normalizedPalette;
}

/** A shared palette file: named colours, index 0 (transparent) is implicit. */
export interface PaletteProfile {
  name: string;
  /** Full palette with index 0 = transparent, ready for a sprite. */
  palette: string[];
  /** Name of each palette index ("transparent" for 0). */
  names: string[];
}

/**
 * Parses a palette profile:
 *   { "name": "farm", "colors": [ { "name": "outline", "hex": "#2b1d1a" }, ... ] }
 * Colours must be opaque and unique; names must be unique.
 */
export function parsePaletteProfile(text: string, label = "palette profile"): PaletteProfile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`${label} is not valid JSON: ${(err as Error).message}`);
  }
  const obj = raw as { name?: unknown; colors?: unknown };
  if (!obj || typeof obj.name !== "string" || !Array.isArray(obj.colors) || obj.colors.length === 0) {
    throw new Error(`${label} needs a "name" and a non-empty "colors" array.`);
  }
  const names = ["transparent"];
  const hexes = [TRANSPARENT_HEX];
  for (const [i, entry] of (obj.colors as unknown[]).entries()) {
    const e = entry as { name?: unknown; hex?: unknown };
    if (!e || typeof e.name !== "string" || !e.name || typeof e.hex !== "string") {
      throw new Error(`${label}: colour ${i + 1} needs a "name" and a "hex".`);
    }
    if (names.includes(e.name)) {
      throw new Error(`${label}: colour name "${e.name}" is used twice.`);
    }
    names.push(e.name);
    hexes.push(e.hex);
  }
  const palette = validatePalette(hexes);
  const seen = new Set<string>();
  palette.forEach((hex, i) => {
    if (seen.has(hex)) {
      throw new Error(`${label}: "${names[i]}" repeats colour ${hex}.`);
    }
    seen.add(hex);
  });
  return { name: obj.name, palette, names };
}

/** Index of the opaque palette colour closest to (r, g, b), by squared RGB distance. Never returns 0. */
export function nearestColorIndex(palette: string[], r: number, g: number, b: number): number {
  let best = 1;
  let bestDist = Infinity;
  for (let i = 1; i < palette.length; i++) {
    const c = parseHexColor(palette[i]).rgba;
    const d = (c.r - r) ** 2 + (c.g - g) ** 2 + (c.b - b) ** 2;
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}
