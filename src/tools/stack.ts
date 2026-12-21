import * as fs from "node:fs/promises";
import * as path from "node:path";
import { z } from "zod";
import { exportStack } from "../exporter.js";
import { gifDelayCs } from "../gif.js";
import { MAX_STEPS_PER_CALL } from "../limits.js";
import type { DrawStep } from "../ops.js";
import { cloneCanvas, MAX_CANVAS_SIZE, newCanvas } from "../sprite.js";
import { evenAngles, MAX_STACK_FRAMES, MAX_STACK_SLICES, renderStackGif, renderStackTurntable } from "../stack.js";
import type { CanvasState } from "../types.js";
import type { ToolContext } from "./context.js";
import { ANN, angleList, safe, text } from "./context.js";
import { int, layerSpacingArg, looseStepsArg, parseSteps, stackLookArgs, stackPathsArg, yScaleArg } from "./schemas.js";

/** Sprite stacks: create_stack, preview_stack, export_stack. */
export function registerStackTools(ctx: ToolContext): void {
  const { server, ws, loadBlitSources, applySteps, paletteFor, assertWritable, loadForExport, thinDetailLines } = ctx;

  server.registerTool(
    "create_stack",
    {
      description:
        "Draw a sprite stack (a 3D-looking object made of flat slices, bottom to top) in one call and see it at 8 angles. Writes slice_00.pxdef.json upwards into dir; writes nothing if any slice fails. Warns about details too thin to survive turning.",
      annotations: ANN.write,
      inputSchema: {
        dir: z.string().min(1).describe("Folder for the slices, e.g. art/truck/slices"),
        width: int().min(1).max(MAX_CANVAS_SIZE).optional().default(32),
        height: int()
          .min(1)
          .max(MAX_CANVAS_SIZE)
          .optional()
          .default(32)
          .describe("Canvas height of each slice (the object's length)"),
        paletteProfile: z.string().optional().describe("Palette file path (see create_palette)"),
        palettePreset: z.string().optional().describe("Built-in starter palette key, e.g. pico8"),
        palette: z.array(z.string()).optional().describe("Hex list; index 0 must be #00000000"),
        slices: z
          .array(
            z.object({
              from: int()
                .min(0)
                .optional()
                .describe("Start from a copy of this earlier slice (0 = first in this list)"),
              steps: looseStepsArg.optional(),
              repeat: int()
                .min(1)
                .max(MAX_STACK_SLICES)
                .optional()
                .describe("Use this slice for several layers (default 1)"),
            })
          )
          .min(1)
          .max(MAX_STACK_SLICES)
          .describe("Slices from bottom to top"),
        ...stackLookArgs,
        overwrite: z.boolean().optional().default(false).describe("Replace slice files that already exist"),
      },
    },
    safe(async (a) => {
      const pal = await paletteFor(a);
      const { palette, names, ramps } = pal;
      const profile = names && ramps ? { name: "", palette, names, ramps } : undefined;
      const canvases: CanvasState[] = [];
      const files: string[] = [];
      const order: number[] = [];
      const totalSteps = a.slices.reduce((sum, spec) => sum + (spec.steps?.length ?? 0), 0);
      if (totalSteps > MAX_STEPS_PER_CALL) {
        throw new Error(
          `create_stack got ${totalSteps} drawing steps in total; the limit is ${MAX_STEPS_PER_CALL}. ` +
            `Use from to build on earlier slices, or create fewer slices and edit the rest with draw.`
        );
      }
      const totalLayers = a.slices.reduce((sum, spec) => sum + (spec.repeat ?? 1), 0);
      if (totalLayers > MAX_STACK_SLICES) {
        throw new Error(`A stack can have at most ${MAX_STACK_SLICES} layers (counting repeat), got ${totalLayers}.`);
      }
      for (const [n, spec] of a.slices.entries()) {
        let steps: DrawStep[];
        try {
          steps = parseSteps(spec.steps ?? []) as DrawStep[];
        } catch (err) {
          throw new Error(`Slice ${n}: ${(err as Error).message}`);
        }
        const name = `slice_${String(n).padStart(2, "0")}`;
        if (spec.from !== undefined && spec.from >= n) {
          throw new Error(`Slice ${n}: from must be an earlier slice (below ${n}), got ${spec.from}.`);
        }
        if (spec.from === undefined && steps.length === 0) throw new Error(`Slice ${n} needs steps, from, or both.`);
        const canvas =
          spec.from === undefined
            ? newCanvas(name, a.width, a.height, pal.palette, pal.profile)
            : { ...cloneCanvas(canvases[spec.from]!), name };
        try {
          applySteps(canvas, steps, { sources: await loadBlitSources(steps), profile });
        } catch (err) {
          throw new Error(`Slice ${n}: ${(err as Error).message}`);
        }
        canvases.push(canvas);
        files.push(path.join(a.dir, `${name}.pxdef.json`));
        for (let i = 0; i < (spec.repeat ?? 1); i++) order.push(n);
      }

      // Everything that can fail comes before the first write
      const angles = evenAngles(8);
      const layers = order.map((n) => canvases[n]!);
      const png = renderStackTurntable(layers, angles, a);
      const warnings = await thinDetailLines(
        layers,
        order.map((n) => files[n]!),
        a
      );
      const targets: string[] = [];
      for (const f of files) targets.push(await assertWritable(f, a.overwrite));
      for (const [n, f] of files.entries()) await ws.saveSprite(f, canvases[n]!);

      const shown = targets.map((t) => ws.display(t));
      const lines = [
        `Created ${files.length} slice file(s), ${order.length} layer(s) tall. Angles shown: ${angleList(angles)}.`,
        `Paths for preview_stack and export_stack, bottom to top:`,
        JSON.stringify(order.map((n) => shown[n])),
        ...warnings,
      ];
      const written = new Set(targets.map((t) => path.basename(t)));
      const extra = (await fs.readdir(path.dirname(targets[0]!)))
        .filter((f) => /^slice_\d+\.pxdef\.json$/.test(f) && !written.has(f))
        .sort();
      if (extra.length)
        lines.push(`Note: older slices are still in this folder and aren't part of this stack: ${extra.join(", ")}.`);
      return {
        content: [
          { type: "image", data: png.toString("base64"), mimeType: "image/png" },
          { type: "text", text: lines.join("\n") },
        ],
      };
    })
  );

  server.registerTool(
    "preview_stack",
    {
      description:
        "Show slices stacked and turned at several angles, with thin-detail warnings. Can also save the PNG (outPath) and a looping GIF (outGifPath).",
      annotations: ANN.writeIdempotent,
      inputSchema: {
        paths: stackPathsArg,
        frames: int().min(1).max(MAX_STACK_FRAMES).optional().describe("Evenly spaced angles to show (default 8)"),
        angles: z
          .array(z.number())
          .min(1)
          .max(MAX_STACK_FRAMES)
          .optional()
          .describe("Exact angles in degrees, clockwise (instead of frames)"),
        ...stackLookArgs,
        columns: int().min(1).optional().default(4),
        outPath: z.string().min(1).optional().describe("Also write the PNG here"),
        outGifPath: z.string().min(1).optional().describe("Also write a looping GIF of a full turn here"),
        gifFrames: int().min(2).max(MAX_STACK_FRAMES).optional().default(24),
        fps: z.number().min(1).max(60).optional().default(12.5).describe("GIF speed"),
      },
    },
    safe(async (a) => {
      if (a.frames !== undefined && a.angles) throw new Error("Give either frames or angles, not both.");
      const slices = await Promise.all(a.paths.map((p) => ws.loadSprite(p)));
      const angles = a.angles ?? evenAngles(a.frames ?? 8);
      const look = {
        layerSpacing: a.layerSpacing,
        yScale: a.yScale,
        fillGaps: a.fillGaps,
        groundShadow: a.groundShadow,
        background: a.background,
        grayscale: a.grayscale,
        scale: a.scale,
      };
      // Render everything before writing, so a failure leaves no files behind
      const png = renderStackTurntable(slices, angles, { ...look, columns: a.columns });
      const warnings = await thinDetailLines(slices, a.paths, look);
      const gif = a.outGifPath ? renderStackGif(slices, { ...look, frames: a.gifFrames, fps: a.fps }) : undefined;
      const lines = [
        `Stack of ${slices.length} slice(s) at ${a.scale}x, angles (left to right, top to bottom): ` +
          `${angleList(angles)}.`,
      ];
      if (a.outPath) lines.push(`  PNG: ${ws.display(await ws.writeFile(a.outPath, png))}`);
      if (a.outGifPath && gif) {
        const fps = Math.round(1000 / gifDelayCs(a.fps)) / 10;
        lines.push(
          `  GIF: ${ws.display(await ws.writeFile(a.outGifPath, gif))} ` +
            `(${a.gifFrames} frames at ${fps} fps, ${Math.ceil(gif.length / 1024)} KB)`
        );
      }
      lines.push(...warnings);
      return {
        content: [
          { type: "image", data: png.toString("base64"), mimeType: "image/png" },
          { type: "text", text: lines.join("\n") },
        ],
      };
    })
  );

  server.registerTool(
    "export_stack",
    {
      description:
        "Export a stack for game engines: a 1x strip <name>.png (bottom first) and <name>.stack.json with slice positions.",
      annotations: ANN.writeIdempotent,
      inputSchema: {
        paths: stackPathsArg,
        outputDir: z.string().min(1),
        name: z.string().min(1),
        direction: z.enum(["horizontal", "vertical"]).optional().default("horizontal"),
        extrude: int().min(0).max(8).optional().default(0),
        layerSpacing: layerSpacingArg,
        yScale: yScaleArg,
      },
    },
    safe(async (a) => {
      const slices = await Promise.all(a.paths.map((p) => loadForExport(p)));
      const r = await exportStack(ws, slices, {
        outputDir: a.outputDir,
        name: a.name,
        direction: a.direction,
        extrude: a.extrude,
        layerSpacing: a.layerSpacing,
        yScale: a.yScale,
      });
      return text(
        `Exported a stack of ${r.sliceCount} slice(s) (${r.width}x${r.height}, ${a.direction}):\n` +
          `  PNG:  ${ws.display(r.pngPath)}\n` +
          `  JSON: ${ws.display(r.jsonPath)}`
      );
    })
  );
}
