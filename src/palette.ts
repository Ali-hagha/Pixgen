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
  if (typeof input !== "string") {
    throw new Error(`Invalid hex color ${JSON.stringify(input)}: must be a string such as "#FF0000".`);
  }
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
    rHex = raw[0]!.repeat(2);
    gHex = raw[1]!.repeat(2);
    bHex = raw[2]!.repeat(2);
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
    throw new Error(`Invalid hex color "${input}": expected #RGB, #RRGGBB, or #RRGGBBAA.`);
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
    throw new Error("Palette must contain at least 2 entries: index 0 (#00000000) and at least 1 opaque color.");
  }

  const normalizedPalette: string[] = [];

  for (let i = 0; i < colors.length; i++) {
    const { normalized, rgba } = parseHexColor(colors[i]!);

    if (i === 0) {
      if (rgba.a !== 0 || normalized !== TRANSPARENT_HEX) {
        throw new Error(`Palette index 0 must be pure transparency (${TRANSPARENT_HEX}), got "${colors[i]}".`);
      }
      normalizedPalette.push(TRANSPARENT_HEX);
    } else {
      if (rgba.a === 0) {
        throw new Error(`Palette index ${i} ("${colors[i]}") is fully transparent. Only index 0 may be transparent.`);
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
  /** Named shading ramps: palette indices, dark to light. Empty when the file has none. */
  ramps: Record<string, number[]>;
}

/**
 * Parses a palette profile:
 *   { "name": "farm", "colors": [ { "name": "outline", "hex": "#2b1d1a" }, ... ], "ramps": { "red": ["dark_red", "red"] } }
 * Colours must be opaque and unique; names must be unique. ramps is optional and lists colour names, dark to light.
 */
export function parsePaletteProfile(text: string, label = "palette profile"): PaletteProfile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`${label} is not valid JSON: ${(err as Error).message}`);
  }
  const obj = raw as { name?: unknown; colors?: unknown; ramps?: unknown };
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
  return { name: obj.name, palette, names, ramps: parseRamps(obj.ramps, names, label) };
}

function parseRamps(raw: unknown, names: string[], label: string): Record<string, number[]> {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${label}: "ramps" must be an object such as { "red": ["dark_red", "red"] }.`);
  }
  const ramps = Object.entries(raw).map(([ramp, list]): [string, number[]] => {
    if (!ramp || !Array.isArray(list) || list.length < 2 || list.length > 16) {
      throw new Error(`${label}: ramp "${ramp}" must list 2 to 16 colour names, dark to light.`);
    }
    const indices = list.map((name) => {
      const i = typeof name === "string" ? names.indexOf(name) : -1;
      if (i < 1) throw new Error(`${label}: ramp "${ramp}" uses "${name}", which isn't one of the palette's colours.`);
      return i;
    });
    if (new Set(indices).size < indices.length) throw new Error(`${label}: ramp "${ramp}" lists a colour twice.`);
    return [ramp, indices];
  });
  return Object.fromEntries(ramps);
}

export const PRESET_PREFIX = "preset:";

const BUILTIN_PALETTE_DEFS: Array<{
  key: string;
  name: string;
  colors: Array<{ name: string; hex: string }>;
  ramps?: Record<string, string[]>;
}> = [
  {
    key: "default",
    name: "Pixgen Default (8-color)",
    colors: [
      { name: "outline", hex: "#1A1C2C" },
      { name: "highlight", hex: "#FFFFFF" },
      { name: "crimson", hex: "#B13E53" },
      { name: "orange", hex: "#EF7D57" },
      { name: "gold", hex: "#FFCD75" },
      { name: "green", hex: "#38B764" },
      { name: "deep_blue", hex: "#29366F" },
    ],
  },
  {
    key: "pico8",
    name: "PICO-8 (16-color)",
    colors: [
      { name: "black", hex: "#000000" },
      { name: "dark_blue", hex: "#1D2B53" },
      { name: "dark_purple", hex: "#7E2553" },
      { name: "dark_green", hex: "#008751" },
      { name: "brown", hex: "#AB5236" },
      { name: "dark_gray", hex: "#5F574F" },
      { name: "light_gray", hex: "#C2C3C7" },
      { name: "white", hex: "#FFF1E8" },
      { name: "red", hex: "#FF004D" },
      { name: "orange", hex: "#FFA300" },
      { name: "yellow", hex: "#FFEC27" },
      { name: "green", hex: "#00E436" },
      { name: "blue", hex: "#29ADFF" },
      { name: "indigo", hex: "#83769C" },
      { name: "pink", hex: "#FF77A8" },
      { name: "peach", hex: "#FFCCAA" },
    ],
    ramps: {
      red: ["dark_purple", "red", "pink"],
      brown: ["dark_purple", "brown", "orange", "peach"],
      gold: ["brown", "orange", "yellow"],
      green: ["dark_blue", "dark_green", "green"],
      blue: ["dark_blue", "indigo", "blue"],
      skin: ["brown", "peach", "white"],
      gray: ["dark_blue", "dark_gray", "light_gray", "white"],
    },
  },
  {
    key: "sweetie16",
    name: "Sweetie 16",
    colors: [
      { name: "black", hex: "#1A1C2C" },
      { name: "purple", hex: "#5D275D" },
      { name: "red", hex: "#B13E53" },
      { name: "orange", hex: "#EF7D57" },
      { name: "yellow", hex: "#FFCD75" },
      { name: "light_green", hex: "#A7F070" },
      { name: "green", hex: "#38B764" },
      { name: "dark_teal", hex: "#257179" },
      { name: "dark_blue", hex: "#29366F" },
      { name: "blue", hex: "#3B5DC9" },
      { name: "light_blue", hex: "#41A6F6" },
      { name: "cyan", hex: "#73EFF7" },
      { name: "white", hex: "#F4F4F4" },
      { name: "light_gray", hex: "#94B0C2" },
      { name: "gray", hex: "#566C86" },
      { name: "dark_gray", hex: "#333C57" },
    ],
    ramps: {
      red: ["purple", "red", "orange", "yellow"],
      gold: ["red", "orange", "yellow"],
      green: ["dark_teal", "green", "light_green"],
      blue: ["dark_blue", "blue", "light_blue", "cyan"],
      gray: ["dark_gray", "gray", "light_gray", "white"],
    },
  },
  {
    key: "gameboy",
    name: "Game Boy DMG (4-shade)",
    colors: [
      { name: "darkest_green", hex: "#0F380F" },
      { name: "dark_green", hex: "#306230" },
      { name: "light_green", hex: "#8BAC0F" },
      { name: "lightest_green", hex: "#9BBC0F" },
    ],
    ramps: { green: ["darkest_green", "dark_green", "light_green", "lightest_green"] },
  },
  {
    key: "1bit",
    name: "1-Bit Monochrome",
    colors: [
      { name: "black", hex: "#000000" },
      { name: "white", hex: "#FFFFFF" },
    ],
  },
];

const BUILTIN_PALETTES = new Map<string, PaletteProfile>(
  BUILTIN_PALETTE_DEFS.map((def) => [
    def.key,
    parsePaletteProfile(JSON.stringify({ name: def.name, colors: def.colors, ramps: def.ramps }), `preset:${def.key}`),
  ])
);

/** Returns true when a paletteProfile reference points to a built-in preset (`preset:<name>`). */
export function isBuiltinPaletteRef(ref: string): boolean {
  return ref.startsWith(PRESET_PREFIX);
}

/** Returns a clone of a built-in starter palette profile by key (`default`, `pico8`, `sweetie16`, `gameboy`, `1bit`). */
export function getBuiltinPalette(name: string): PaletteProfile {
  const key = name.startsWith(PRESET_PREFIX) ? name.slice(PRESET_PREFIX.length) : name;
  const found = BUILTIN_PALETTES.get(key);
  if (!found) {
    const keys = Array.from(BUILTIN_PALETTES.keys()).join(", ");
    throw new Error(`Unknown palette preset "${name}". Available presets: ${keys}.`);
  }
  return {
    name: found.name,
    palette: [...found.palette],
    names: [...found.names],
    ramps: structuredClone(found.ramps),
  };
}

/** Lists all built-in starter palettes in registration order. */
export function listBuiltinPalettes(): Array<{ key: string; profile: PaletteProfile }> {
  return BUILTIN_PALETTE_DEFS.map((def) => ({
    key: def.key,
    profile: getBuiltinPalette(def.key),
  }));
}

/** Index of the opaque palette colour closest to (r, g, b), by squared RGB distance. Never returns 0. */
export function nearestColorIndex(palette: string[], r: number, g: number, b: number): number {
  let best = 1;
  let bestDist = Infinity;
  for (let i = 1; i < palette.length; i++) {
    const c = parseHexColor(palette[i]!).rgba;
    const d = (c.r - r) ** 2 + (c.g - g) ** 2 + (c.b - b) ** 2;
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}
