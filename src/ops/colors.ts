import type { PaletteProfile } from "../palette.js";
import type { CanvasState } from "../types.js";

/** Colours by name: turns names in drawing steps into palette indices, and ramp names into lists of them. */

export type ColorRef = number | string;
type Loose = Record<string, unknown>;

/** Step fields that hold one colour. */
const COLOR_FIELDS = [
  "color",
  "colorA",
  "colorB",
  "fallbackColor",
  "highlight",
  "shadow",
  "onlyIndex",
  "fill",
  "outline",
] as const;

interface Lookup {
  color(ref: ColorRef, label: string): number;
  ramp(name: string): number[];
}

/** A copy of a step (or a draw mask) with every colour looked up. */
export function mapColors<T extends object>(step: T, find: Lookup): T {
  const s = { ...step } as Loose;
  const list = (refs: unknown, label: string) =>
    (refs as ColorRef[]).map((ref, i) => find.color(ref, `${label}[${i}]`));
  for (const field of COLOR_FIELDS) if (s[field] !== undefined) s[field] = find.color(s[field] as ColorRef, field);
  if (s.op === "replace") for (const field of ["from", "to"]) s[field] = find.color(s[field] as ColorRef, field);
  if (s.op === "pixels") {
    s.pixels = (s.pixels as Array<[number, number, ColorRef]>).map(([x, y, ref], i) => [
      x,
      y,
      find.color(ref, `pixels[${i}]`),
    ]);
  }
  if (s.ramp !== undefined) s.ramp = typeof s.ramp === "string" ? find.ramp(s.ramp) : list(s.ramp, "ramp");
  if (s.colors !== undefined) s.colors = list(s.colors, "colors");
  if (s.key !== undefined) {
    s.key = Object.fromEntries(
      Object.entries(s.key as Record<string, ColorRef>).map(([ch, ref]) => [ch, find.color(ref, `key "${ch}"`)])
    );
  }
  if (s.map !== undefined) {
    // Keys are always strings, so digits there mean an index
    s.map = Object.fromEntries(
      Object.entries(s.map as Record<string, ColorRef>).map(([from, to]) => [
        /^\d+$/.test(from) ? from : find.color(from, "map"),
        find.color(to, `map "${from}"`),
      ])
    );
  }
  if (s.clip !== undefined) s.clip = mapColors(s.clip as Loose, find);
  return s as T;
}

/** Whether a step or mask names any colour or ramp. */
export function usesNames(step: object): boolean {
  let found = false;
  mapColors(step, {
    color: (ref) => {
      if (typeof ref === "string") found = true;
      return 0;
    },
    ramp: () => {
      found = true;
      return [];
    },
  });
  return found;
}

/** Looks names up in a sprite's palette file, or explains why it can't. */
export function namedColors(c: CanvasState, profile: PaletteProfile | undefined): Lookup {
  const named = () => {
    if (profile) return profile;
    throw new Error(
      "This sprite's palette has no colour names; use palette indices, or set_palette with a palette file."
    );
  };
  const index = (name: string, label: string): number => {
    const { names, palette } = named();
    const i = names.indexOf(name);
    if (i < 0) throw new Error(`${label}: no colour is named "${name}". ${suggest(name, names)}`);
    if (palette[i] !== c.palette[i]) {
      throw new Error(
        `${label}: "${name}" is ${palette[i]} in the palette file, but this sprite was made with other colours. ` +
          "Run set_palette on it, or use palette indices."
      );
    }
    return i;
  };
  return {
    color: (ref, label) => (typeof ref === "number" ? ref : index(ref, label)),
    ramp: (name) => {
      const p = named();
      const ramp = Object.hasOwn(p.ramps, name) ? p.ramps[name] : undefined;
      if (ramp) return ramp.map((i) => index(p.names[i]!, `ramp "${name}"`));
      const ramps = Object.keys(p.ramps);
      const single = p.names.includes(name) ? ` For that one colour, use ["${name}"].` : "";
      throw new Error(
        `ramp: this palette has no ramp named "${name}".${single} ` +
          (ramps.length ? suggest(name, ramps) : "List its colours instead, dark to light.")
      );
    },
  };
}

/** "Did you mean ...?" with the closest name when one is close, then the names there are. */
export function suggest(name: string, names: string[]): string {
  const plain = (s: string) => s.toLowerCase().replace(/[\s-]+/g, "_");
  const near = names
    .map((n) => ({ n, d: distance(plain(name), plain(n)) }))
    .sort((a, b) => a.d - b.d)
    .at(0);
  const close = near && near.d <= Math.max(1, Math.floor(name.length / 2.5)) ? `Did you mean "${near.n}"? ` : "";
  const shown = names.slice(0, 24).join(", ");
  return `${close}Names: ${shown}${names.length > 24 ? `, and ${names.length - 24} more` : ""}.`;
}

/** Edit distance. Names are short, and longer ones are cut, so the work stays small. */
function distance(a: string, b: string): number {
  const [s, t] = [a.slice(0, 40), b.slice(0, 40)];
  let row = Array.from({ length: t.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s.length; i++) {
    const next = [i];
    for (let j = 1; j <= t.length; j++)
      next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (s[i - 1] === t[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[t.length]!;
}
