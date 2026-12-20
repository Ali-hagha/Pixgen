import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  allFrames,
  celView,
  commitCel,
  forEachCel,
  frameCount,
  frameDurations,
  getDoc,
  layerCount,
  resolveTarget,
} from "../doc.js";
import { checkAgainstProfile, type SpritesheetInputSprite } from "../exporter.js";
import { applyStep, type DrawStep } from "../ops.js";
import { DEFAULT_PALETTE, getBuiltinPalette, PRESET_PREFIX } from "../palette.js";
import { cloneCanvas, SYMBOLS } from "../sprite.js";
import { findThinDetails, type StackOptions } from "../stack.js";
import { extractTile, putTile } from "../tileset.js";
import type { CanvasState } from "../types.js";
import type { Workspace } from "../workspace.js";

export type ToolResult = {
  content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;
  isError?: boolean;
};

/** Standard MCP tool annotation presets (all tools are local-only: openWorldHint is always false). */
export const ANN = {
  /** Pure read-only lookup or preview with no file writes. */
  readOnly: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  /** Overwrites or replaces existing state/files idempotently (including optional-output previews). */
  writeIdempotent: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  /** Modifies or creates files non-idempotently (e.g. overwrite guard default false, draw/edit ops). */
  write: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  /** Appends missing entries without overwriting or deleting existing ones. */
  appendIdempotent: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  /** Reversible history navigation (undo / redo). */
  history: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
} as const;

export function text(t: string): ToolResult {
  return { content: [{ type: "text", text: t }] };
}

export function errorResult(err: unknown): ToolResult {
  const message = err instanceof Error ? err.message : String(err);
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

export function safe<A>(fn: (args: A) => Promise<ToolResult>): (args: A) => Promise<ToolResult> {
  return async (args: A) => {
    try {
      return await fn(args);
    } catch (err) {
      return errorResult(err);
    }
  };
}

export function paletteLines(c: CanvasState, names?: string[]): string {
  return c.palette
    .map(
      (hex, i) =>
        `  ${SYMBOLS[i]} [${i}] ${hex}${names?.[i] ? ` ${names[i]}` : ""}${i === 0 && names?.[0] !== "transparent" ? " (transparent)" : ""}`
    )
    .join("\n");
}

export function defaultName(spritePath: string): string {
  return path
    .basename(spritePath)
    .replace(/\.pxdef\.json$/i, "")
    .replace(/\.json$/i, "");
}

export function angleList(angles: number[]): string {
  return angles.map((d) => `${Math.round(d * 10) / 10}°`).join(", ");
}

/** Helpers the tool modules share. They close over the workspace, so each server gets its own. */
export function createToolContext(server: McpServer, ws: Workspace) {
  /**
   * Loads a sprite, applies fn to one cel (frame and layer) of a copy, saves it (with undo), and reports. Nothing
   * changes if fn throws. A sprite with several layers needs target.layer.
   */
  async function edit(
    p: string,
    edit: (c: CanvasState) => string,
    target: { frame?: number; layer?: number; tile?: number } = {}
  ): Promise<ToolResult> {
    const work = cloneCanvas(await ws.loadSprite(p));
    let where = target.tile !== undefined ? ` tile ${target.tile}` : "";
    // With a tile, fn sees just that tile, with (0, 0) at its top-left corner
    const fn =
      target.tile === undefined
        ? edit
        : (c: CanvasState) => {
            const t = extractTile(c, target.tile!);
            const summary = edit(t);
            putTile(c, target.tile!, t);
            return summary;
          };
    if (!work.doc && target.frame === undefined && target.layer === undefined) {
      const summary = fn(work);
      return saved(p, work, where ? `${summary} (in${where})` : summary);
    }
    const [frame, layer] = resolveTarget(work, target);
    const view = celView(work, frame, layer);
    const summary = fn(view);
    commitCel(work, frame, layer, view);
    if (frameCount(work) > 1) where += ` frame ${frame}`;
    if (layerCount(work) > 1) where += ` layer ${layer} (${work.doc!.layers[layer]!.name})`;
    return saved(p, work, where ? `${summary} (in${where})` : summary);
  }

  /** Like edit, but fn runs on every frame and layer: for changes to the whole sprite such as resizing. */
  async function editAll(p: string, fn: (c: CanvasState) => string): Promise<ToolResult> {
    const work = cloneCanvas(await ws.loadSprite(p));
    const summary = forEachCel(work, fn);
    const cels = frameCount(work) * layerCount(work);
    return saved(p, work, cels > 1 ? `${summary} Applied to all ${cels} frame/layer images.` : summary);
  }

  async function saved(p: string, c: CanvasState, summary: string): Promise<ToolResult> {
    const abs = await ws.saveSprite(p, c);
    return text(`${summary} Saved ${ws.display(abs)}.`);
  }

  async function loadBlitSources(steps: DrawStep[]): Promise<Map<string, CanvasState>> {
    const sources = new Map<string, CanvasState>();
    for (const s of steps) {
      if (s.op === "blit" && !sources.has(s.src)) sources.set(s.src, await ws.loadSprite(s.src));
    }
    return sources;
  }

  /** Applies every step to c, returning what each one did. c may be half-drawn if this throws. */
  function applySteps(c: CanvasState, steps: DrawStep[], sources: Map<string, CanvasState>): string[] {
    return steps.map((s, i) => {
      try {
        return `${s.op} ${applyStep(c, s, sources)}`;
      } catch (err) {
        throw new Error(`Step ${i + 1} (${s.op}) failed, nothing was changed: ${(err as Error).message}`);
      }
    });
  }

  async function paletteFor(args: { palette?: string[]; paletteProfile?: string; palettePreset?: string }) {
    const chosen = [
      args.palette ? "palette/colors" : undefined,
      args.paletteProfile ? "paletteProfile" : undefined,
      args.palettePreset ? "palettePreset" : undefined,
    ].filter((x): x is string => Boolean(x));
    if (chosen.length > 1) {
      throw new Error(`Give only one palette source, not both ${chosen.join(" and ")}.`);
    }
    if (args.palettePreset) {
      const profile = getBuiltinPalette(args.palettePreset);
      return {
        palette: profile.palette,
        names: profile.names,
        profile: `${PRESET_PREFIX}${args.palettePreset}`,
      };
    }
    if (args.paletteProfile) {
      const profile = await ws.loadPaletteProfile(args.paletteProfile);
      return { palette: profile.palette, names: profile.names, profile: args.paletteProfile };
    }
    return { palette: args.palette ?? DEFAULT_PALETTE, names: undefined, profile: undefined };
  }

  async function assertWritable(p: string, overwrite: boolean): Promise<string> {
    const abs = ws.resolveWrite(p);
    if (!overwrite) {
      try {
        await fs.stat(abs);
        throw new Error(`${ws.display(abs)} already exists. Pass overwrite: true to replace it, or edit it.`);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
    }
    return abs;
  }

  async function loadForExport(p: string): Promise<CanvasState> {
    const c = await ws.loadSprite(p);
    if (c.paletteProfile) {
      const profile = await ws.loadPaletteProfile(c.paletteProfile);
      forEachCel(cloneCanvas(c), (cel) => checkAgainstProfile(cel, profile));
    }
    return c;
  }

  async function loadSpriteInput(p: string): Promise<SpritesheetInputSprite> {
    const canvas = await loadForExport(p);
    const absPath = ws.resolveRead(p);
    return { inputPath: p, absPath, displayPath: ws.display(absPath), canvas };
  }

  /**
   * A sprite as export inputs: one per frame (named <name>_<frame> when animated, with its duration), plus its tags.
   * A sprite with one frame gives one input, exactly as loadSpriteInput.
   */
  async function loadSpriteFrames(p: string) {
    const base = await loadSpriteInput(p);
    const full = base.canvas;
    const n = frameCount(full);
    if (n === 1) return { base, frames: [base], tags: [], animated: false };
    const durations = frameDurations(full);
    const frames: SpritesheetInputSprite[] = allFrames(full).map((canvas, i) => ({
      inputPath: `${p}#${i}`,
      absPath: `${base.absPath}#${i}`,
      displayPath: `${base.displayPath}#${i}`,
      canvas,
      durationMs: durations[i],
    }));
    return { base, frames, tags: getDoc(full).tags, animated: true };
  }

  function defoldStatusLines(
    projectCheck: { found: boolean; isNearest: boolean; gameProjectPath?: string; warning?: string },
    warnings: string[]
  ): string[] {
    const lines: string[] = [];
    if (projectCheck.found) {
      lines.push(
        projectCheck.isNearest
          ? `  Defold check: OK (nearest texture filtering enabled in ${projectCheck.gameProjectPath})`
          : `  WARNING: ${projectCheck.warning}`
      );
    } else {
      lines.push(
        "  Defold check: No game.project found in parent directories. Ensure [graphics] default_texture_min_filter = nearest and default_texture_mag_filter = nearest."
      );
    }
    for (const w of warnings) lines.push(`  WARNING: ${w}`);
    return lines;
  }

  /** Lines warning about details too thin to survive turning. paths[z] is the file drawn at layer z. */
  async function thinDetailLines(slices: CanvasState[], paths: string[], look: StackOptions): Promise<string[]> {
    const found = findThinDetails(slices, look);
    if (!found) return ["Not checked for details that disappear when turned: the stack is too large."];
    if (found.length === 0) return [];
    const shown = 12;
    const range = (a: number, b: number) => (a === b ? `${a}` : `${a}..${b}`);
    const lines: string[] = [];
    for (const d of found.slice(0, shown)) {
      const slice = slices[d.firstSlice]!;
      let label = `colour ${d.colorIndex} (${d.hex})`;
      if (slice.paletteProfile) {
        try {
          const profile = await ws.loadPaletteProfile(slice.paletteProfile);
          if (profile.palette[d.colorIndex] === d.hex) label = `${profile.names[d.colorIndex]} [${d.colorIndex}]`;
        } catch {
          // the hex colour is enough
        }
      }
      // The box alone can look thick enough when the shape inside it isn't
      let shape = "";
      if (d.missing && d.missing.length <= 6) {
        shape = ` (that box has gaps: also fill ${d.missing.map(([x, y]) => `[${x}, ${y}]`).join(", ")})`;
      } else if (d.x1 > d.x0 && d.y1 > d.y0) {
        shape = " (a 1px line inside that box)";
      }
      const files = new Set(paths.slice(d.firstSlice, d.lastSlice + 1).map((p) => defaultName(p)));
      lines.push(
        `  - ${label} at x=${range(d.x0, d.x1)}, y=${range(d.y0, d.y1)}${shape} in ${[...files].join(", ")}: ` +
          `mostly disappears at ${angleList(d.angles)}`
      );
    }
    if (found.length > shown) lines.push(`  - and ${found.length - shown} more`);
    return [
      `WARNING: ${found.length} detail(s) are only 1px thin and drop out at some angles. Fix them with draw by making ` +
        "each at least 2px deep, towards the middle of the object, in every slice listed. Then run preview_stack again:",
      ...lines,
    ];
  }

  return {
    server,
    ws,
    edit,
    editAll,
    saved,
    loadBlitSources,
    applySteps,
    paletteFor,
    assertWritable,
    loadForExport,
    loadSpriteFrames,
    defoldStatusLines,
    thinDetailLines,
  };
}

export type ToolContext = ReturnType<typeof createToolContext>;
