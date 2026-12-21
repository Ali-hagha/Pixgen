import fs from "node:fs/promises";
import { z } from "zod";
import { readAseprite } from "../aseprite.js";
import { forEachCel } from "../doc.js";
import { MAX_PNG_FILE_BYTES } from "../limits.js";
import { closeColorPairs } from "../ops/lint.js";
import { getBuiltinPalette, listBuiltinPalettes, parseHexColor, parsePaletteProfile } from "../palette.js";
import {
  generateRamp,
  type ImportedColor,
  nearestPerceptual,
  parseAdobeAse,
  parseGpl,
  parseHexText,
  parseJascPal,
} from "../palette-tools.js";
import { cloneCanvas, MAX_CANVAS_SIZE, newCanvas, SYMBOLS, validateSlice9 } from "../sprite.js";
import type { Slice9Insets } from "../types.js";
import type { ToolContext } from "./context.js";
import { ANN, defaultName, paletteLines, rampLines, safe, text } from "./context.js";
import { int, paletteIndex, pathArg, slice9Schema } from "./schemas.js";

/** Palettes and sprite setup: create_sprite, set_palette, list_palettes, create_palette, load_palette_profile, set_slice9. */
export function registerPaletteTools(ctx: ToolContext): void {
  const { server, ws, editAll, saved, paletteFor, assertWritable } = ctx;

  server.registerTool(
    "create_sprite",
    {
      description:
        "Create a sprite file (default 16x16, max 128x128). Colours from palettePreset, paletteProfile (a palette file) or palette (hex list, index 0 = #00000000). Won't replace a file unless overwrite.",
      annotations: ANN.write,
      inputSchema: {
        path: pathArg,
        width: int().min(1).max(MAX_CANVAS_SIZE).optional().default(16),
        height: int().min(1).max(MAX_CANVAS_SIZE).optional().default(16),
        name: z.string().optional().describe("Sprite name (default: the file name)"),
        paletteProfile: z.string().optional().describe("Palette file path, e.g. art/palette.json"),
        palettePreset: z
          .string()
          .optional()
          .describe("Built-in starter palette key, e.g. pico8, sweetie16, gameboy, 1bit, default"),
        palette: z.array(z.string()).optional(),
        slice9: slice9Schema.optional(),
        overwrite: z.boolean().optional().default(false),
      },
    },
    safe(async (a) => {
      const abs = await assertWritable(a.path, a.overwrite);
      const pal = await paletteFor(a);
      const canvas = newCanvas(
        a.name ?? defaultName(a.path),
        a.width,
        a.height,
        pal.palette,
        pal.profile,
        a.slice9 as Slice9Insets | undefined
      );
      await ws.saveSprite(a.path, canvas, { recipe: null });
      return text(
        `Created '${canvas.name}' (${canvas.width}x${canvas.height}) at ${ws.display(abs)} with ${canvas.palette.length} colours:\n` +
          paletteLines(canvas, pal.names) +
          rampLines(pal.ramps)
      );
    })
  );

  server.registerTool(
    "set_palette",
    {
      description:
        'Replace a sprite\'s palette in every frame and layer. match "index" (default) keeps pixel indices (ones past the end become transparent); "nearest" moves each pixel to the closest new colour. map forces chosen indices, e.g. {"3": 5}.',
      annotations: ANN.writeIdempotent,
      inputSchema: {
        path: pathArg,
        paletteProfile: z.string().optional(),
        palettePreset: z.string().optional(),
        colors: z.array(z.string()).min(2).optional(),
        match: z.enum(["index", "nearest"]).optional().default("index"),
        map: z
          .record(z.string().regex(/^\d+$/, "keys are old palette indices"), paletteIndex())
          .optional()
          .describe("Old index -> new index, applied before match"),
      },
    },
    safe(async (a) => {
      const pal = await paletteFor({
        palette: a.colors,
        paletteProfile: a.paletteProfile,
        palettePreset: a.palettePreset,
      });
      const forced = new Map<number, number>();
      for (const [from, to] of Object.entries(a.map ?? {})) {
        if (to >= pal.palette.length) {
          throw new Error(`map sends ${from} to ${to}, but the new palette has indices 0..${pal.palette.length - 1}.`);
        }
        forced.set(Number(from), to);
      }
      let cleared = 0;
      let moved = 0;
      let summary = "";
      const work = cloneCanvas(await ws.loadSprite(a.path));
      forEachCel(work, (c) => {
        const next = newCanvas(c.name, c.width, c.height, pal.palette, pal.profile);
        const lookup = new Map<number, number>();
        const target = (i: number): number => {
          if (i === 0) return 0;
          const known = lookup.get(i);
          if (known !== undefined) return known;
          let to = forced.get(i);
          if (to === undefined && a.match === "nearest" && i < c.palette.length) {
            to = nearestPerceptual(pal.palette, c.palette[i]!);
          }
          if (to === undefined) to = i < next.palette.length ? i : 0;
          lookup.set(i, to);
          return to;
        };
        for (let y = 0; y < c.height; y++)
          for (let x = 0; x < c.width; x++) {
            const from = c.pixels[y]![x]!;
            const to = target(from);
            if (from !== 0 && to === 0) cleared++;
            else if (to !== from) moved++;
            next.pixels[y]![x] = to;
          }
        Object.assign(c, next);
        if (!pal.profile) delete c.paletteProfile;
        summary = paletteLines(next, pal.names) + rampLines(pal.ramps);
      });
      const notes = [
        `Palette set (${pal.palette.length} colours)`,
        moved ? `${moved} pixel(s) moved to new indices` : "",
        cleared ? `${cleared} pixel(s) cleared` : "",
      ].filter(Boolean);
      return saved(a.path, work, `${notes.join("; ")}.\n${summary}\n`);
    })
  );

  server.registerTool(
    "generate_ramp",
    {
      description:
        "Make a shading ramp from one colour, dark to light, with hue shifting (shadows lean blue, highlights lean yellow). Read-only unless addTo is set, which appends missing entries to that palette file (never overwrites existing colours) and errors above max palette size. Returns the hex ramp; for creating a full palette file, use create_palette.",
      annotations: ANN.appendIdempotent,
      inputSchema: {
        base: z.string().describe("Base colour, e.g. #3A9D5D; it is kept as the middle shade"),
        count: z.number().int().min(2).max(16).optional().default(5).describe("Number of shades in the ramp"),
        hueShift: z.number().min(0).max(90).optional().default(20).describe("Degrees of hue turn at the ends"),
        name: z.string().min(1).optional().describe('Colour name prefix (default "ramp"): ramp_1 is the darkest'),
        addTo: z.string().optional().describe("Palette file (.json) to append the ramp to"),
      },
    },
    safe(async (a) => {
      const ramp = generateRamp(a.base, a.count, a.hueShift);
      const prefix = a.name ?? "ramp";
      const lines = ramp.map((hex, i) => `  ${prefix}_${i + 1} ${hex}`);
      if (!a.addTo) return text(`Ramp from ${a.base}, dark to light:\n${lines.join("\n")}`);
      const abs = ws.resolveRead(a.addTo);
      const existing = await ws.loadPaletteProfile(a.addTo);
      const raw = JSON.parse(await fs.readFile(abs, "utf8")) as {
        colors: Array<{ name: string; hex: string }>;
        ramps?: Record<string, string[]>;
      };
      const have = new Set(existing.palette.map((h) => h.slice(0, 7)));
      const skipped: string[] = [];
      ramp.forEach((hex, i) => {
        const colorName = `${prefix}_${i + 1}`;
        if (have.has(hex) || existing.names.includes(colorName)) skipped.push(colorName);
        else raw.colors.push({ name: colorName, hex });
      });
      if (raw.colors.length > SYMBOLS.length - 1) {
        throw new Error(
          `${ws.display(abs)} would have ${raw.colors.length} colours; a palette holds at most ${SYMBOLS.length - 1}.`
        );
      }
      // Remember which colours form the ramp, under whatever names they have in the file
      const members = ramp.map((hex) => raw.colors.find((c) => parseHexColor(c.hex).normalized.startsWith(hex))?.name);
      const recorded = !Object.hasOwn(existing.ramps, prefix) && members.every((m) => m !== undefined);
      if (recorded) raw.ramps = { ...raw.ramps, [prefix]: members as string[] };
      const content = `${JSON.stringify(raw, null, 2)}\n`;
      const p = parsePaletteProfile(content, ws.display(abs));
      await ws.writeFile(a.addTo, content);
      return text(
        `Added ${ramp.length - skipped.length} colour(s) to ${ws.display(abs)} (${p.palette.length} entries)${
          skipped.length ? `; skipped ${skipped.join(", ")} (colour or name already there)` : ""
        }:\n${p.palette.map((hex, i) => `  ${SYMBOLS[i]} [${i}] ${hex} ${p.names[i]}`).join("\n")}${rampLines(p.ramps)}`
      );
    })
  );

  server.registerTool(
    "import_palette",
    {
      description:
        "Create a palette JSON file from a GIMP .gpl, JASC .pal, Lospec .hex, Adobe .ase, Aseprite file, or pasted hex colours (text). Drops duplicate colours and rejects existing files unless overwrite is true; pass either file or text (both or neither errors). Returns numbered palette entries; unlike create_palette, this parses external files or raw hex lists.",
      annotations: ANN.write,
      inputSchema: {
        path: z
          .string()
          .min(1)
          .regex(/(?<!\.pxdef)\.json$/i, "must end in .json (and not .pxdef.json, which is for sprites)")
          .describe("Palette file to write, e.g. art/palette.json"),
        file: z.string().min(1).optional().describe("Palette file to read"),
        text: z.string().optional().describe('Hex colours instead of a file, e.g. "#1a1c2c #5d275d ..."'),
        name: z.string().min(1).optional().describe("Palette name (default: file name)"),
        overwrite: z.boolean().optional().default(false).describe("Replace existing palette file"),
      },
    },
    safe(async (a) => {
      if (Boolean(a.file) === (a.text !== undefined)) throw new Error("Give either file or text.");
      const abs = await assertWritable(a.path, a.overwrite);
      let colors: Array<{ name: string; hex: string }>;
      if (a.file) {
        const src = ws.resolveRead(a.file);
        let size: number;
        try {
          size = (await fs.stat(src)).size;
        } catch {
          throw new Error(`No palette file at ${ws.display(src)}.`);
        }
        if (size > MAX_PNG_FILE_BYTES) throw new Error(`${ws.display(src)} is too large for a palette.`);
        colors = readPaletteFile(await fs.readFile(src), a.file);
      } else colors = parseHexText(a.text!);
      const unique = uniqueColors(colors);
      if (unique.length === 0) throw new Error("No colours found.");
      if (unique.length > SYMBOLS.length - 1) {
        throw new Error(`Found ${unique.length} colours; a palette holds at most ${SYMBOLS.length - 1}.`);
      }
      const content = `${JSON.stringify({ name: a.name ?? defaultName(a.path), colors: unique }, null, 2)}\n`;
      const p = parsePaletteProfile(content, "palette");
      await ws.writeFile(a.path, content);
      const dropped = colors.length - unique.length;
      const close = closeColorPairs(p.palette, p.palette.map((_, i) => i).slice(1));
      return text(
        [
          `Imported ${unique.length} colour(s) into '${p.name}' at ${ws.display(abs)}${dropped ? ` (${dropped} repeat(s) dropped)` : ""}:`,
          ...p.palette.map((hex, i) => `  ${SYMBOLS[i]} [${i}] ${hex} ${p.names[i]}`),
          ...(close.length
            ? [
                `  NOTE: some colours look almost the same: ${close
                  .slice(0, 4)
                  .map(([x, y]) => `[${x}] and [${y}]`)
                  .join(", ")}`,
              ]
            : []),
        ].join("\n")
      );
    })
  );

  server.registerTool(
    "list_palettes",
    {
      description:
        "List the built-in palettes (default, pico8, sweetie16, gameboy, 1bit) with each colour's index and name. Read-only lookup taking no arguments; use load_palette_profile to inspect one preset or file.",
      annotations: ANN.readOnly,
      inputSchema: {},
    },
    safe(async () => {
      const presets = listBuiltinPalettes();
      const blocks = presets.map(({ key, profile }) => {
        const header = `${key} — ${profile.name} (${profile.palette.length} entries, pass palettePreset: "${key}")`;
        const entries = profile.palette.map((hex, i) => `  ${SYMBOLS[i]} [${i}] ${hex} ${profile.names[i]}`);
        return [header, ...entries].join("\n") + rampLines(profile.ramps);
      });
      return text(blocks.join("\n\n"));
    })
  );

  server.registerTool(
    "create_palette",
    {
      description:
        "Create a palette file of named colours for sprites to share via paletteProfile; returns each colour's index. Index 0 (transparent) is added for you.",
      annotations: ANN.write,
      inputSchema: {
        path: z
          .string()
          .min(1)
          .regex(/(?<!\.pxdef)\.json$/i, "must end in .json (and not .pxdef.json, which is for sprites)")
          .describe("Palette file, e.g. art/palette.json"),
        name: z.string().min(1).optional().describe("Palette name (default: the file name)"),
        colors: z
          .array(z.object({ name: z.string().min(1), hex: z.string() }))
          .min(1)
          .max(SYMBOLS.length - 1)
          .describe('Opaque, unique colours, e.g. [{"name": "outline", "hex": "#1A1C2C"}]'),
        ramps: z
          .record(z.string().min(1), z.array(z.string()))
          .optional()
          .describe('Colour names dark to light, for steps to use by name, e.g. {"red": ["dark_red", "red", "pink"]}'),
        overwrite: z
          .boolean()
          .optional()
          .default(false)
          .describe("Sprites keep the colours they were made with: run set_palette on them after changing a palette"),
      },
    },
    safe(async (a) => {
      const abs = await assertWritable(a.path, a.overwrite);
      const content = `${JSON.stringify({ name: a.name ?? defaultName(a.path), colors: a.colors, ramps: a.ramps }, null, 2)}\n`;
      const p = parsePaletteProfile(content, "palette");
      await ws.writeFile(a.path, content);
      return text(
        `Created palette '${p.name}' at ${ws.display(abs)} (${p.palette.length} entries):\n` +
          p.palette.map((hex, i) => `  ${SYMBOLS[i]} [${i}] ${hex} ${p.names[i]}`).join("\n") +
          rampLines(p.ramps)
      );
    })
  );

  server.registerTool(
    "load_palette_profile",
    {
      description:
        "Read a palette file or built-in preset and return its numbered colour entries. Read-only lookup returning [index] hex name lines (index 0 = transparent). Pass exactly one of path or palettePreset (both or neither errors). Use list_palettes to browse presets, set_palette to apply a palette to a sprite, or preview to render pixels.",
      annotations: ANN.readOnly,
      inputSchema: {
        path: z
          .string()
          .min(1)
          .optional()
          .describe("Palette JSON file relative to root; mutually exclusive with palettePreset"),
        palettePreset: z
          .string()
          .optional()
          .describe("Built-in preset key from list_palettes; mutually exclusive with path"),
      },
    },
    safe(async (a) => {
      if (a.path && a.palettePreset) {
        throw new Error("Give either path or palettePreset, not both.");
      }
      if (!a.path && !a.palettePreset) {
        throw new Error("Give either path or palettePreset.");
      }
      const p = a.palettePreset ? getBuiltinPalette(a.palettePreset) : await ws.loadPaletteProfile(a.path!);
      const label = a.palettePreset ? `preset:${a.palettePreset} (${p.name})` : `'${p.name}'`;
      return text(
        `Palette ${label} (${p.palette.length} entries):\n` +
          p.palette.map((hex, i) => `  ${SYMBOLS[i]} [${i}] ${hex} ${p.names[i]}`).join("\n") +
          rampLines(p.ramps)
      );
    })
  );

  server.registerTool(
    "set_slice9",
    {
      description:
        "Set or clear 9-slice insets [left, top, right, bottom] in place across all frames and layers for UI panels and buttons. Reversible with undo; errors if insets exceed the sprite dimensions. Returns the updated insets or clear confirmation.",
      annotations: ANN.writeIdempotent,
      inputSchema: {
        path: pathArg,
        slice9: slice9Schema.nullable().describe("Insets [left, top, right, bottom], or null to clear"),
      },
    },
    safe(async (a) =>
      editAll(a.path, (c) => {
        if (a.slice9 === null) {
          delete c.slice9;
          return "Cleared slice9 insets.";
        }
        c.slice9 = validateSlice9(a.slice9, c.width, c.height);
        return `Set slice9 to [${c.slice9.join(", ")}].`;
      })
    )
  );
}

/** Colours from a palette file, by its contents or extension. */
function readPaletteFile(bytes: Buffer, label: string): ImportedColor[] {
  if (bytes.toString("latin1", 0, 4) === "ASEF") return parseAdobeAse(bytes);
  if (bytes.length > 6 && bytes.readUInt16LE(4) === 0xa5e0) {
    const { canvas } = readAseprite(bytes, "palette");
    return canvas.palette.slice(1).map((hex, i) => ({ name: `color_${i + 1}`, hex: hex.slice(0, 7) }));
  }
  const body = bytes.toString("utf8");
  if (/^\s*GIMP Palette/.test(body)) return parseGpl(body);
  if (/^\s*JASC-PAL/.test(body)) return parseJascPal(body);
  if (/\.(hex|txt)$/i.test(label) || /^[\s#0-9a-fA-F,;]*$/.test(body)) return parseHexText(body);
  throw new Error(
    `${label}: not a palette format Pixgen knows (.gpl, .pal, .hex, .ase, .aseprite or a list of hex colours).`
  );
}

/** Drops repeated colours and makes names unique. */
function uniqueColors(colors: ImportedColor[]): ImportedColor[] {
  const seen = new Set<string>();
  const names = new Set<string>(["transparent"]);
  const out: ImportedColor[] = [];
  for (const c of colors) {
    const hex = c.hex.toUpperCase();
    if (seen.has(hex)) continue;
    seen.add(hex);
    let name = c.name;
    for (let n = 2; names.has(name); n++) name = `${c.name}_${n}`;
    names.add(name);
    out.push({ name, hex });
  }
  return out;
}
