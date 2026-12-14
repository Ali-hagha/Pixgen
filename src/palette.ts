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
