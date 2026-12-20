import { z } from "zod";
import { checkFrame, frameCanvas, frameCount } from "../doc.js";
import { colorCounts, lintSprite } from "../ops.js";
import { renderScaled, renderSheet } from "../render.js";
import { asciiPreview } from "../sprite.js";
import type { ToolContext } from "./context.js";
import { ANN, safe, text } from "./context.js";
import { frameArg, int, pathArg } from "./schemas.js";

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
        "Look at a sprite: returns a zoomed image with a pixel grid. Check every change this way before exporting.",
      annotations: ANN.readOnly,
      inputSchema: {
        path: pathArg,
        scale: int().min(1).max(32).optional().default(8),
        grid: z.boolean().optional().default(true),
        background: z.string().optional().describe('Hex colour behind transparent pixels (default "checker")'),
        grayscale: z.boolean().optional().default(false),
        showSlice9: z.boolean().optional().default(true),
        frame: frameArg,
      },
    },
    safe(async (a) => {
      const { c, all } = await loadFrame(a.path, a.frame);
      const png = renderScaled(c, {
        scale: a.scale,
        grid: a.grid,
        background: a.background ?? "checker",
        grayscale: a.grayscale,
        showSlice9: a.showSlice9,
      });
      const used = [...colorCounts(c).keys()].filter((i) => i !== 0).length;
      return {
        content: [
          { type: "image", data: png.toString("base64"), mimeType: "image/png" },
          {
            type: "text",
            text: `'${c.name}' ${c.width}x${c.height} at ${a.scale}x, ${used} colour(s) used.${frameNote(all, a.frame)}`,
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
        "Check a sprite for 1px orphan pixels, fill ratio, colour count, and luminance contrast. Read-only; checks every frame unless frame is set and returns metrics plus warnings (or Status: OK).",
      annotations: ANN.readOnly,
      inputSchema: { path: pathArg, frame: frameArg.describe("Frame to check (default: every frame)") },
    },
    safe(async (a) => {
      const all = await ws.loadSprite(a.path);
      const frames = a.frame !== undefined ? [a.frame] : Array.from({ length: frameCount(all) }, (_, i) => i);
      if (a.frame !== undefined) checkFrame(all, a.frame);
      if (frames.length > 1) {
        const lines = [`Lint '${all.name}' (${all.width}x${all.height}), ${frames.length} frames:`];
        let warned = 0;
        for (const f of frames) {
          const r = lintSprite(frameCanvas(all, f));
          if (r.warnings.length) warned++;
          lines.push(`  frame ${f}: ${r.warnings.length ? r.warnings.join(" ") : "OK"}`);
        }
        lines.push(warned ? `Status: ${warned} frame(s) with warnings` : "Status: OK");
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
      return text(lines.join("\n"));
    })
  );
}
