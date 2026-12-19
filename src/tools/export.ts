import * as fs from "node:fs/promises";
import { z } from "zod";
import { readAseprite, writeAseprite } from "../aseprite.js";
import { checkFrame, frameCanvas, frameCount } from "../doc.js";
import {
  type DefoldPlayback,
  exportDefoldAtlas,
  exportPng,
  exportSpritesheet,
  exportToDefold,
  exportVariants,
} from "../exporter.js";
import { exportToGodot } from "../godot.js";
import { importPng } from "../importer.js";
import { MAX_LIST_ITEMS, MAX_PNG_FILE_BYTES } from "../limits.js";
import { frameSummary } from "./animation.js";
import type { ToolContext } from "./context.js";
import { defaultName, safe, text } from "./context.js";
import { color, frameArg, imageSide, int, pathArg } from "./schemas.js";

/** Exports and PNG import: export_png, export_to_defold, export_spritesheet, export_defold_atlas, export_variants, import_png. */
export function registerExportTools(ctx: ToolContext): void {
  const { server, ws, paletteFor, loadForExport, loadSpriteFrames, defoldStatusLines } = ctx;

  server.registerTool(
    "export_png",
    {
      description: "Write <spriteName>.png at 1x into outputDir. Refuses colours outside the sprite's palette file.",
      inputSchema: {
        path: pathArg,
        outputDir: z.string().min(1),
        spriteName: z.string().optional().describe("File name without extension (default: the sprite name)"),
        frame: frameArg,
      },
    },
    safe(async (a) => {
      const full = await loadForExport(a.path);
      if (a.frame !== undefined) checkFrame(full, a.frame);
      const c = frameCanvas(full, a.frame ?? 0);
      const out = await exportPng(ws, c, a.outputDir, a.spriteName ?? c.name);
      const n = frameCount(full);
      const note = n > 1 ? ` That's frame ${a.frame ?? 0} of ${n}; export_spritesheet exports them all.` : "";
      return text(`Exported '${c.name}' (${c.width}x${c.height}) to ${ws.display(out)}.${note}`);
    })
  );

  server.registerTool(
    "export_to_defold",
    {
      description:
        "Write <spriteName>.png and a one-image Defold <spriteName>.atlas, and check game.project uses nearest filtering.",
      inputSchema: {
        path: pathArg,
        outputDir: z.string().min(1),
        spriteName: z.string().optional(),
      },
    },
    safe(async (a) => {
      const c = await loadForExport(a.path);
      const r = await exportToDefold(ws, c, a.outputDir, a.spriteName ?? c.name);
      const lines = [
        `Exported '${c.name}' (${c.width}x${c.height}):`,
        `  PNG:   ${ws.display(r.pngPath)}`,
        `  Atlas: ${ws.display(r.atlasPath)}${r.atlasWritten ? "" : " (kept as it was)"} (image: "${r.atlasImageResourcePath}")`,
        ...defoldStatusLines(r.projectCheck, r.warnings),
      ];
      return text(lines.join("\n"));
    })
  );

  server.registerTool(
    "export_spritesheet",
    {
      description:
        "Pack sprites at 1x into <sheetName>.png and <sheetName>.json (pixgen or Aseprite format), with optional animations. An animated sprite adds every frame and an animation per tag.",
      inputSchema: {
        paths: z.array(pathArg).min(1).max(200),
        outputDir: z.string().min(1),
        sheetName: z.string().min(1),
        layout: z.enum(["grid", "tight"]).optional().default("grid"),
        columns: int().min(1).optional(),
        padding: int().min(0).max(64).optional().default(0),
        extrude: int().min(0).max(8).optional().default(0),
        maxWidth: imageSide().optional().default(2048),
        format: z.enum(["pixgen", "aseprite-hash", "aseprite-array"]).optional().default("pixgen"),
        animations: z
          .array(
            z.object({
              name: z.string().min(1),
              frames: z.array(z.string().min(1)).min(1).max(MAX_LIST_ITEMS),
              fps: z.number().positive().optional(),
              loop: z.boolean().optional(),
            })
          )
          .max(MAX_LIST_ITEMS)
          .optional(),
      },
    },
    safe(async (a) => {
      const loaded = await Promise.all(a.paths.map((p) => loadSpriteFrames(p)));
      const inputs = loaded.flatMap((l) => l.frames);
      // An animated sprite brings its frames and an animation per tag (or one for the whole sprite)
      const animated = loaded.filter((l) => l.animated);
      const animations = (a.animations ?? []).map((anim) => ({
        ...anim,
        frames: anim.frames.flatMap((ref) => {
          const hit = animated.find((l) => [l.base.inputPath, l.base.canvas.name, l.base.displayPath].includes(ref));
          return hit ? hit.frames.map((f) => f.canvas.name) : [ref];
        }),
      }));
      const taken = new Set(animations.map((x) => x.name));
      for (const l of animated) {
        const name = l.base.canvas.name;
        const ranges = l.tags.length
          ? l.tags.map((t) => ({ label: animated.length > 1 ? `${name}_${t.name}` : t.name, ...t }))
          : [{ label: name, from: 0, to: l.frames.length - 1, direction: "forward" as const }];
        for (const r of ranges) {
          if (taken.has(r.label)) continue;
          taken.add(r.label);
          animations.push({
            name: r.label,
            frames: l.frames.slice(r.from, r.to + 1).map((f) => f.canvas.name),
            direction: r.direction,
          } as (typeof animations)[number]);
        }
      }
      const r = await exportSpritesheet(ws, inputs, {
        outputDir: a.outputDir,
        sheetName: a.sheetName,
        layout: a.layout,
        columns: a.columns,
        padding: a.padding,
        extrude: a.extrude,
        maxWidth: a.maxWidth,
        format: a.format,
        animations,
      });
      return text(
        `Exported ${r.frameCount} frame(s) (${r.width}x${r.height}, layout=${a.layout}, format=${a.format})` +
          `${animations.length ? `, animations: ${animations.map((x) => x.name).join(", ")}` : ""}:\n` +
          `  PNG:  ${ws.display(r.pngPath)}\n` +
          `  JSON: ${ws.display(r.jsonPath)}`
      );
    })
  );

  server.registerTool(
    "export_defold_atlas",
    {
      description:
        "Export sprites and flipbook animations as PNGs plus one Defold <atlasName>.atlas, sharing duplicate frames. An animated sprite in images becomes a flipbook per tag. Never overwrites an atlas Pixgen didn't write.",
      inputSchema: {
        outputDir: z.string().min(1),
        atlasName: z.string().min(1),
        imagesDir: z.string().min(1).optional().describe("Optional subdirectory inside outputDir for exported PNGs"),
        images: z.array(pathArg).max(MAX_LIST_ITEMS).optional(),
        animations: z
          .array(
            z.object({
              id: z.string().min(1),
              frames: z.array(pathArg).min(1).max(MAX_LIST_ITEMS),
              fps: int().min(1).optional(),
              playback: z
                .enum([
                  "PLAYBACK_ONCE_FORWARD",
                  "PLAYBACK_LOOP_FORWARD",
                  "PLAYBACK_ONCE_BACKWARD",
                  "PLAYBACK_LOOP_BACKWARD",
                  "PLAYBACK_ONCE_PINGPONG",
                  "PLAYBACK_LOOP_PINGPONG",
                ])
                .optional(),
              flipHorizontal: z.boolean().optional(),
              flipVertical: z.boolean().optional(),
            })
          )
          .max(MAX_LIST_ITEMS)
          .optional(),
        margin: int().min(0).optional().default(0),
        extrudeBorders: int().min(0).max(8).optional().default(2),
        innerPadding: int().min(0).optional().default(0),
      },
    },
    safe(async (a) => {
      const staticInputs = [];
      const animInputs = [];
      const notes: string[] = [];
      // An animated sprite among images becomes flipbooks: one per tag, or one for the whole sprite
      for (const p of a.images ?? []) {
        const l = await loadSpriteFrames(p);
        if (!l.animated) {
          staticInputs.push(l.base);
          continue;
        }
        const name = l.base.canvas.name;
        const ranges = l.tags.length
          ? l.tags.map((t) => ({ id: `${name}_${t.name}`, ...t }))
          : [{ id: name, from: 0, to: l.frames.length - 1, direction: "forward" as const }];
        for (const r of ranges) {
          const frames = l.frames.slice(r.from, r.to + 1);
          const ms = frames.map((f) => f.durationMs ?? 100);
          if (ms.some((m) => m !== ms[0])) {
            notes.push(`'${r.id}' has frames of different lengths; Defold flipbooks use one fps, so it plays evenly.`);
          }
          animInputs.push({
            id: r.id,
            frames,
            fps: Math.max(1, Math.round((1000 * ms.length) / ms.reduce((n, m) => n + m, 0))),
            playback: (r.direction === "pingpong"
              ? "PLAYBACK_LOOP_PINGPONG"
              : r.direction === "reverse"
                ? "PLAYBACK_LOOP_BACKWARD"
                : "PLAYBACK_LOOP_FORWARD") as DefoldPlayback,
          });
        }
      }
      for (const anim of a.animations ?? []) {
        const frames = [];
        for (const p of anim.frames) frames.push(...(await loadSpriteFrames(p)).frames);
        animInputs.push({
          id: anim.id,
          frames,
          fps: anim.fps,
          playback: anim.playback as DefoldPlayback | undefined,
          flipHorizontal: anim.flipHorizontal,
          flipVertical: anim.flipVertical,
        });
      }
      const r = await exportDefoldAtlas(ws, {
        outputDir: a.outputDir,
        atlasName: a.atlasName,
        imagesDir: a.imagesDir,
        images: staticInputs,
        animations: animInputs,
        margin: a.margin,
        extrudeBorders: a.extrudeBorders,
        innerPadding: a.innerPadding,
      });
      const lines = [
        `Exported Defold atlas '${a.atlasName}' (${r.imageCount} unique PNG(s), ${r.animationCount} animation(s)):`,
        `  Atlas: ${ws.display(r.atlasPath)}${r.atlasWritten ? "" : " (kept as it was)"}`,
        `  PNGs:  ${r.pngPaths.map((p) => ws.display(p)).join(", ")}`,
        ...defoldStatusLines(r.projectCheck, [...r.warnings, ...notes]),
      ];
      return text(lines.join("\n"));
    })
  );

  server.registerTool(
    "export_to_godot",
    {
      description:
        "Godot 4: pack sprites into <sheetName>.png plus a .tres per sprite (AtlasTexture, or SpriteFrames with an animation per tag for animated ones), and check project.godot uses Nearest filtering.",
      inputSchema: {
        paths: z.array(pathArg).min(1).max(200),
        outputDir: z.string().min(1),
        sheetName: z.string().min(1),
      },
    },
    safe(async (a) => {
      const sprites = [];
      for (const p of a.paths) {
        const l = await loadSpriteFrames(p);
        const c = l.base.canvas;
        sprites.push({
          name: c.name,
          frames: l.frames.map((f) => f.canvas),
          durations: l.frames.map((f) => f.durationMs ?? 100),
          tags: l.tags,
          slice9: c.slice9,
        });
      }
      const r = await exportToGodot(ws, sprites, { outputDir: a.outputDir, sheetName: a.sheetName });
      const lines = [`Exported ${sprites.length} sprite(s) for Godot:`, `  Texture: ${ws.display(r.pngPath)}`];
      for (const res of r.resources) {
        lines.push(`  ${res.type}: ${ws.display(res.path)}${res.written ? "" : " (kept as it was)"}`);
      }
      for (const s of sprites) {
        if (s.slice9) {
          const [l, t, rt, b] = s.slice9;
          lines.push(
            `  '${s.name}' is 9-slice: on a NinePatchRect set patch_margin left ${l}, top ${t}, right ${rt}, bottom ${b}.`
          );
        }
      }
      lines.push(
        r.project.found
          ? r.project.isNearest
            ? `  Godot check: OK (Nearest filtering in ${r.project.projectFile})`
            : ""
          : ""
      );
      for (const w of r.warnings) lines.push(`  WARNING: ${w}`);
      return text(lines.filter(Boolean).join("\n"));
    })
  );

  server.registerTool(
    "export_variants",
    {
      description:
        "Export colour-swapped copies of one sprite (e.g. button states) as PNGs, and optionally as sprite files.",
      inputSchema: {
        path: pathArg,
        outputDir: z.string().min(1),
        variants: z
          .array(
            z.object({
              name: z.string().min(1),
              replaceMap: z.record(z.string(), color()),
              sourceDir: z.string().optional(),
            })
          )
          .min(1)
          .max(MAX_LIST_ITEMS),
      },
    },
    safe(async (a) => {
      const c = await loadForExport(a.path);
      const profile = c.paletteProfile ? await ws.loadPaletteProfile(c.paletteProfile) : undefined;
      const results = await exportVariants(ws, c, a.outputDir, a.variants, profile);
      return text(
        `Exported ${results.length} variant(s) from '${c.name}': ` +
          results.map((r) => `${r.name} -> ${ws.display(r.pngPath)}`).join(", ")
      );
    })
  );

  server.registerTool(
    "import_png",
    {
      description:
        "Turn a PNG into a sprite file: pixels under half opacity become transparent, the rest snap to the nearest palette colour.",
      inputSchema: {
        png: z.string().min(1).describe("PNG file to read"),
        path: pathArg,
        paletteProfile: z.string().optional(),
        palettePreset: z.string().optional(),
        palette: z.array(z.string()).optional(),
        name: z.string().optional(),
      },
    },
    safe(async (a) => {
      const pal = await paletteFor(a);
      const pngAbs = ws.resolveRead(a.png);
      let size: number;
      try {
        size = (await fs.stat(pngAbs)).size;
      } catch {
        throw new Error(`No PNG at ${ws.display(pngAbs)}.`);
      }
      if (size > MAX_PNG_FILE_BYTES) {
        throw new Error(
          `${ws.display(pngAbs)} is ${Math.ceil(size / 1024 / 1024)} MB; import_png reads PNGs up to ${MAX_PNG_FILE_BYTES / 1024 / 1024} MB.`
        );
      }
      const bytes = await fs.readFile(pngAbs);
      const { canvas, snapped } = importPng(bytes, a.name ?? defaultName(a.path), pal.palette, pal.profile);
      const abs = await ws.saveSprite(a.path, canvas);
      return text(
        `Imported ${a.png} as '${canvas.name}' (${canvas.width}x${canvas.height}) into ${ws.display(abs)}` +
          (snapped
            ? `; ${snapped} pixel(s) weren't exact palette colours and were snapped to the nearest.`
            : "; every pixel matched the palette.")
      );
    })
  );

  server.registerTool(
    "import_aseprite",
    {
      description:
        "Turn an .aseprite/.ase file into a sprite file, keeping frames, durations, layers (and their visibility) and tags. Replaces the sprite file if it exists (undo works).",
      inputSchema: {
        file: z.string().min(1).describe(".aseprite or .ase file to read"),
        path: pathArg,
        name: z.string().optional(),
      },
    },
    safe(async (a) => {
      const abs = ws.resolveRead(a.file);
      let size: number;
      try {
        size = (await fs.stat(abs)).size;
      } catch {
        throw new Error(`No Aseprite file at ${ws.display(abs)}.`);
      }
      if (size > MAX_PNG_FILE_BYTES) {
        throw new Error(`${ws.display(abs)} is over ${MAX_PNG_FILE_BYTES / 1024 / 1024} MB.`);
      }
      const { canvas, warnings } = readAseprite(await fs.readFile(abs), a.name ?? defaultName(a.path));
      const saved = await ws.saveSprite(a.path, canvas);
      const lines = [
        `Imported ${a.file} as '${canvas.name}' (${canvas.width}x${canvas.height}, ${canvas.palette.length - 1} colours) into ${ws.display(saved)}: ${frameSummary(canvas)}.`,
        ...warnings.map((w) => `  WARNING: ${w}`),
      ];
      return text(lines.join("\n"));
    })
  );

  server.registerTool(
    "export_aseprite",
    {
      description: "Write a sprite as an indexed .aseprite file with its frames, durations, layers and tags.",
      inputSchema: {
        path: pathArg,
        outPath: z.string().min(1).describe("File to write, e.g. art/hero.aseprite"),
      },
    },
    safe(async (a) => {
      if (!/\.(aseprite|ase)$/i.test(a.outPath)) throw new Error("outPath must end in .aseprite or .ase.");
      const c = await loadForExport(a.path);
      const out = await ws.writeFile(a.outPath, writeAseprite(c));
      return text(`Wrote '${c.name}' (${frameSummary(c)}) to ${ws.display(out)}.`);
    })
  );
}
