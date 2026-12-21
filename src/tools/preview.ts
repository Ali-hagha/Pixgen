import { z } from "zod";
import { celView, checkFrame, frameCanvas, frameCount, layerCount } from "../doc.js";
import { motionHints } from "../motion.js";
import { colorCounts, lintHints, lintSprite, SAME_SILHOUETTE, silhouetteOverlap } from "../ops.js";
import { celHash, describeCalls, findCel, parseRecipe, recipePath } from "../recipe.js";
import { renderScaled, renderSheet, type ScaledOptions } from "../render.js";
import { diffSprites, renderCompare, renderReview } from "../review.js";
import { asciiPreview } from "../sprite.js";
import type { CanvasState } from "../types.js";
import type { ToolContext } from "./context.js";
import { ANN, safe, text } from "./context.js";
import { frameArg, int, pathArg } from "./schemas.js";

/** Characters of saved steps in one preview. */
const MAX_LISTED = 20_000;

/** Previews and linting: get_ascii_preview, preview, render_sheet, lint_sprite. */
export function registerPreviewTools(ctx: ToolContext): void {
  const { server, ws } = ctx;

  /** One frame of a sprite, flattened (frame 0 unless given). */
  async function loadFrame(p: string, frame?: number) {
    const c = await ws.loadSprite(p);
    if (frame === undefined) return { c: frameCount(c) > 1 ? frameCanvas(c, 0) : c, all: c };
    checkFrame(c, frame);
    return { c: frameCanvas(c, frame), all: c };
  }
  const frameNote = (all: Parameters<typeof frameCount>[0], f = 0) =>
    frameCount(all) > 1 ? ` Frame ${f} of ${frameCount(all)} (see preview_animation).` : "";

  /** preview's `against`: the same frame of another sprite, or of this one before its last change. */
  async function compare(
    path: string,
    against: string,
    after: CanvasState,
    all: CanvasState,
    frame: number,
    look: ScaledOptions
  ) {
    const previous = against === "previous";
    const other = previous ? await ws.previousSprite(path) : await ws.loadSprite(against);
    if (!other) throw new Error(`${path} has no previous version: it hasn't been changed since it was made.`);
    const label = previous ? "the previous version" : against;
    if (frame >= frameCount(other)) {
      throw new Error(`${label} has no frame ${frame} to compare with (it has ${frameCount(other)}).`);
    }
    const before = frameCanvas(other, frame);
    const diff = diffSprites(before, after);
    const png = renderCompare(before, after, diff, look);
    const b = diff.bounds;
    const size = (c: CanvasState) => `${c.width}x${c.height}`;
    const changed = b
      ? `${diff.changed} pixel(s) differ, within x ${b.minX}..${b.maxX}, y ${b.minY}..${b.maxY}.`
      : `No pixels differ${frameCount(all) > 1 ? " in this frame" : ""}.`;
    const resized = size(before) === size(after) ? "" : ` Size: ${size(before)} -> ${size(after)}.`;
    const undo = previous && b ? " If it was better before, use undo." : "";
    return {
      content: [
        { type: "image" as const, data: png.toString("base64"), mimeType: "image/png" },
        {
          type: "text" as const,
          text: `Left to right: ${label}, '${after.name}' now, changed pixels in magenta. Below: both at 1x and 2x, in the same order. ${changed}${resized}${undo}${frameNote(all, frame)}`,
        },
      ],
    };
  }

  /** The steps draw's edits can change in one frame, layer by layer. */
  async function savedSteps(path: string, all: CanvasState, frame: number): Promise<string> {
    const file = await ws.loadRecipe(path);
    const recipe = file ? parseRecipe(file) : undefined;
    const lines: string[] = [];
    for (let layer = 0; layer < layerCount(all); layer++) {
      const cel = findCel(recipe, frame, layer, celHash(celView(all, frame, layer)));
      const name = layerCount(all) > 1 ? ` of layer ${layer} (${all.doc!.layers[layer]!.name})` : "";
      if (cel?.calls.length) lines.push(`Saved steps${name}:`, ...describeCalls(cel.calls));
      else if (recipe?.cels.some((r) => r.frame === frame && r.layer === layer && r.calls.length)) {
        lines.push(`The saved steps${name} are out of date: the art was changed outside draw since.`);
      } else lines.push(`No saved steps${name}.`);
    }
    const out = lines.join("\n");
    return out.length > MAX_LISTED ? `${out.slice(0, MAX_LISTED)}... (cut; the rest is in ${recipePath(path)})` : out;
  }

  const hintLines = (hints: string[]) =>
    hints.length ? ["Hints (look at each; leave it if it's intended):", ...hints.map((h) => `  - ${h}`)] : [];

  /** Hints about sprites in the set that are easy to mistake for this one. */
  async function similarSprites(path: string, c: CanvasState, others: string[]): Promise<string[]> {
    const self = ws.resolveRead(path);
    const out: string[] = [];
    for (const p of others) {
      if (ws.resolveRead(p) === self) continue;
      const overlap = silhouetteOverlap(c, (await loadFrame(p)).c);
      if (overlap >= SAME_SILHOUETTE) {
        out.push(`Nearly the same silhouette as ${p} (${Math.round(overlap * 100)}% overlap).`);
      }
    }
    return out;
  }

  server.registerTool(
    "get_ascii_preview",
    {
      description:
        "Return a read-only ASCII text view of one sprite frame with coordinate rulers and palette legend. Errors if the file or frame does not exist. Use preview for a zoomed PNG image.",
      annotations: ANN.readOnly,
      inputSchema: { path: pathArg, frame: frameArg },
    },
    safe(async (a) => {
      const { c, all } = await loadFrame(a.path, a.frame);
      return text(asciiPreview(c) + frameNote(all, a.frame));
    })
  );

  server.registerTool(
    "preview",
    {
      description:
        "Look at a sprite: returns a zoomed image with a pixel grid. Check every change this way before exporting; use review to judge it and against to see whether a change helped.",
      annotations: ANN.readOnly,
      inputSchema: {
        path: pathArg,
        scale: int().min(1).max(32).optional().default(8),
        grid: z.boolean().optional().default(true),
        background: z.string().optional().describe('Hex colour behind transparent pixels (default "checker")'),
        grayscale: z.boolean().optional().default(false),
        showSlice9: z.boolean().optional().default(true),
        frame: frameArg,
        review: z
          .boolean()
          .optional()
          .describe("Also show it at 1x, 2x, 3x, in greyscale, as a silhouette, and on light and dark"),
        against: z
          .string()
          .min(1)
          .optional()
          .describe('Compare side by side with another sprite, or "previous" (before the last change)'),
        recipe: z.boolean().optional().describe("Also list its saved drawing steps, to change with draw's edits"),
      },
    },
    safe(async (a) => {
      if (a.recipe && a.against) throw new Error("Give recipe or against, not both.");
      const { c, all } = await loadFrame(a.path, a.frame);
      const look = {
        scale: a.scale,
        grid: a.grid,
        background: a.background ?? "checker",
        grayscale: a.grayscale,
        showSlice9: a.showSlice9,
      };
      const reviewNote =
        " Right, from the top: 1x, 2x, 3x; greyscale, silhouette; on light, on dark (3x). Is the shape clear at 1x and as a silhouette? Do the parts separate in greyscale?";
      if (a.against) {
        const cmp = await compare(a.path, a.against, c, all, a.frame ?? 0, look);
        if (!a.review) return cmp;
        const rev = renderReview(c, look);
        return {
          content: [
            cmp.content[0]!,
            { type: "image" as const, data: rev.toString("base64"), mimeType: "image/png" },
            {
              type: "text" as const,
              text: `First image: ${cmp.content[1]!.text}\nSecond image: review view.${reviewNote}`,
            },
          ],
        };
      }
      const png = a.review ? renderReview(c, look) : renderScaled(c, look);
      const layout = a.review ? reviewNote : "";
      const used = [...colorCounts(c).keys()].filter((i) => i !== 0).length;
      return {
        content: [
          { type: "image", data: png.toString("base64"), mimeType: "image/png" },
          {
            type: "text",
            text: `'${c.name}' ${c.width}x${c.height} at ${a.scale}x, ${used} colour(s) used.${frameNote(all, a.frame)}${layout}${a.recipe ? `\n${await savedSteps(a.path, all, a.frame ?? 0)}` : ""}`,
          },
        ],
      };
    })
  );

  server.registerTool(
    "render_sheet",
    {
      description:
        "Render multiple sprites side by side in one image for batch review, optionally saving the PNG to outPath. Always returns an inline PNG image plus a summary of rendered sprites; when outPath is set, writes/overwrites that file. Unlike preview (single sprite) or export_spritesheet (1x asset + JSON), this is for visual inspection.",
      annotations: ANN.writeIdempotent,
      inputSchema: {
        paths: z.array(z.string().min(1)).min(1).max(100).describe("Sprite files to render side by side"),
        outPath: z.string().optional().describe("Optional PNG output path; overwrites existing file"),
        scale: int().min(1).max(32).optional().default(4).describe("Integer zoom factor"),
        columns: int().min(1).optional().describe("Sprites per row (default: auto grid)"),
        background: z.string().optional().describe('Tile colour behind each sprite (default "#33383f")'),
        grayscale: z.boolean().optional().default(false).describe("Render in grayscale to check value contrast"),
      },
    },
    safe(async (a) => {
      const canvases = await Promise.all(a.paths.map((p) => ws.loadSprite(p)));
      const png = renderSheet(canvases, {
        scale: a.scale,
        columns: a.columns,
        background: a.background,
        grayscale: a.grayscale,
      });
      let note = "";
      if (a.outPath) note = ` Written to ${ws.display(await ws.writeFile(a.outPath, png))}.`;
      return {
        content: [
          { type: "image", data: png.toString("base64"), mimeType: "image/png" },
          {
            type: "text",
            text: `Sheet of ${canvases.length} sprite(s) at ${a.scale}x: ${canvases.map((c) => c.name).join(", ")}.${note}`,
          },
        ],
      };
    })
  );

  server.registerTool(
    "lint_sprite",
    {
      description:
        "Check a sprite for 1px orphan pixels, fill ratio, colour count, and luminance contrast. Read-only; checks every frame unless frame is set and returns metrics plus warnings (or Status: OK), and hints: possible noise, jagged edges, outline gaps, cut-off art and slips between frames, which are sometimes intended.",
      annotations: ANN.readOnly,
      inputSchema: {
        path: pathArg,
        frame: frameArg.describe("Frame to check (default: every frame)"),
        others: z
          .array(z.string().min(1))
          .min(1)
          .max(100)
          .optional()
          .describe("Rest of the set: hints at sprites with nearly the same silhouette"),
      },
    },
    safe(async (a) => {
      const all = await ws.loadSprite(a.path);
      const frames = a.frame !== undefined ? [a.frame] : Array.from({ length: frameCount(all) }, (_, i) => i);
      if (a.frame !== undefined) checkFrame(all, a.frame);
      const hintsFor = (f: number) => (all.tileset ? [] : lintHints(frameCanvas(all, f)));
      const similar = await similarSprites(a.path, frameCanvas(all, frames[0]!), a.others ?? []);
      if (frames.length > 1) {
        const lines = [`Lint '${all.name}' (${all.width}x${all.height}), ${frames.length} frames:`];
        let warned = 0;
        for (const f of frames) {
          const r = lintSprite(frameCanvas(all, f));
          if (r.warnings.length) warned++;
          lines.push(`  frame ${f}: ${r.warnings.length ? r.warnings.join(" ") : "OK"}`);
        }
        lines.push(warned ? `Status: ${warned} frame(s) with warnings` : "Status: OK");
        lines.push(
          ...hintLines([
            ...motionHints(all),
            ...frames.flatMap((f) => hintsFor(f).map((h) => `frame ${f}: ${h}`)),
            ...similar,
          ])
        );
        return text(lines.join("\n"));
      }
      const c = frameCanvas(all, frames[0]!);
      const r = lintSprite(c);
      const box = r.bounds ? `${r.bounds.width}x${r.bounds.height} at (${r.bounds.minX},${r.bounds.minY})` : "empty";
      const lines = [
        `Lint '${c.name}' (${c.width}x${c.height}): ${r.colorsUsed} colour(s), ${Math.round(r.fillRatio * 100)}% filled, bounds ${box}, luminance spread ${r.luminanceSpread}/255.`,
      ];
      if (r.warnings.length) {
        lines.push("Warnings:");
        for (const w of r.warnings) lines.push(`  - ${w}`);
      } else {
        lines.push("Status: OK");
      }
      lines.push(...hintLines([...hintsFor(frames[0]!), ...similar]));
      return text(lines.join("\n"));
    })
  );
}
