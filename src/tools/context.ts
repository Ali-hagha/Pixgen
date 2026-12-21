import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  allFrames,
  celView,
  checkFrame,
  commitCel,
  forEachCel,
  frameCount,
  frameDurations,
  getDoc,
  layerCount,
  resolveTarget,
} from "../doc.js";
import { checkAgainstProfile, type SpritesheetInputSprite } from "../exporter.js";
import { MAX_JSON_FILE_BYTES, MAX_STEPS_PER_CALL } from "../limits.js";
import { applyStep, type DrawStep, type Light, mapColors, namedColors, usesNames } from "../ops.js";
import { DEFAULT_PALETTE, getBuiltinPalette, type PaletteProfile, PRESET_PREFIX } from "../palette.js";
import {
  baseCanvas,
  baseRows,
  type CelRecipe,
  celHash,
  countSteps,
  type DrawCall,
  editCalls,
  findCel,
  moveCall,
  parseRecipe,
  RECIPE_FORMAT,
  type Recipe,
  type RecipeEdit,
  type RecipeStep,
  recipePath,
  serializeRecipe,
} from "../recipe.js";
import { cloneCanvas, SYMBOLS } from "../sprite.js";
import { findThinDetails, type StackOptions } from "../stack.js";
import { extractTile, putTile } from "../tileset.js";
import type { CanvasState } from "../types.js";
import type { Workspace } from "../workspace.js";
import { parseSteps } from "./schemas.js";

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

/** The palette's named ramps for a tool reply, or nothing when it has none. */
export function rampLines(ramps?: Record<string, number[]>): string {
  const list = Object.entries(ramps ?? {}).map(([name, colors]) => `${name} [${colors.join(", ")}]`);
  return list.length ? `\nRamps, dark to light: ${list.join(", ")}` : "";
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

/** What draw, set_pixels and fill_rect ask for. */
export interface DrawRequest {
  frame?: number;
  frames?: number[] | "all";
  layer?: number;
  /** [dx, dy] for each frame. */
  offsets?: Array<[number, number]>;
  edits?: RecipeEdit[];
  call?: DrawCall;
}

/** A blit source: the image being drawn, as it was before the call. */
const SELF = ".";

/** Longest recipe Pixgen keeps, safely under the size of JSON file it reads. */
const MAX_RECIPE_LENGTH = MAX_JSON_FILE_BYTES / 2;

const byPlace = (a: CelRecipe, b: CelRecipe) => a.frame - b.frame || a.layer - b.layer;

/** Puts back every pixel outside the mask; returns how many changed pixels it put back. */
function applyMask(c: CanvasState, before: number[][], mask: { rect?: number[]; colors?: number[] }): number {
  const [mx, my, mw, mh] = mask.rect ?? [0, 0, c.width, c.height];
  const allowed = mask.colors ? new Set(mask.colors) : undefined;
  let kept = 0;
  for (let y = 0; y < c.height; y++)
    for (let x = 0; x < c.width; x++) {
      const old = before[y]![x]!;
      const inRect = x >= mx! && y >= my! && x < mx! + mw! && y < my! + mh!;
      if ((inRect && (!allowed || allowed.has(old))) || c.pixels[y]![x] === old) continue;
      c.pixels[y]![x] = old;
      kept++;
    }
  return kept;
}

/** Helpers the tool modules share. They close over the workspace, so each server gets its own. */
export function createToolContext(server: McpServer, ws: Workspace) {
  /** Loads a sprite, runs fn on every frame and layer of a copy, saves it (with undo), and reports. Nothing changes if fn throws. */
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

  /** The sprites blit steps copy from. "." is the image being drawn, which the caller has. */
  async function loadBlitSources(
    steps: ReadonlyArray<{ op: string; src?: unknown }>,
    loaded = new Map<string, CanvasState>()
  ): Promise<Map<string, CanvasState>> {
    for (const s of steps) {
      if (s.op !== "blit" || typeof s.src !== "string" || s.src === SELF || loaded.has(s.src)) continue;
      loaded.set(s.src, await ws.loadSprite(s.src));
    }
    return loaded;
  }

  /**
   * Applies every step to c, returning what each one did. c may be half-drawn if this throws. Names in the steps are
   * looked up in profile; blits from "." copy c as it is now.
   */
  function applySteps(
    c: CanvasState,
    steps: DrawStep[],
    opts: {
      sources: Map<string, CanvasState>;
      /** What "." means, when c is only part of it (a tile). */
      self?: CanvasState;
      light?: Light;
      profile?: PaletteProfile;
      label?: (index: number) => string;
    }
  ): string[] {
    const memory = {};
    const find = namedColors(c, opts.profile);
    const sources = new Map(opts.sources);
    if (steps.some((s) => s.op === "blit" && s.src === SELF)) sources.set(SELF, cloneCanvas(opts.self ?? c));
    return steps.map((s, i) => {
      try {
        return `${s.op} ${applyStep(c, mapColors(s, find), sources, opts.light, memory)}`;
      } catch (err) {
        const label = opts.label?.(i) ?? `Step ${i + 1}`;
        throw new Error(`${label} (${s.op}) failed, nothing was changed: ${(err as Error).message}`);
      }
    });
  }

  /** The palette file behind c, read only when one of the steps or masks names a colour. */
  async function profileFor(c: CanvasState, named: Array<object | undefined>): Promise<PaletteProfile | undefined> {
    if (!c.paletteProfile || !named.some((s) => s && usesNames(s))) return undefined;
    return ws.loadPaletteProfile(c.paletteProfile);
  }

  /** Runs one draw call on an image; returns what each step did and how many pixels its mask kept. */
  async function runCall(
    c: CanvasState,
    call: DrawCall,
    sources: Map<string, CanvasState>,
    label?: (index: number) => string
  ): Promise<{ done: string[]; kept: number }> {
    const steps = call.steps as unknown as DrawStep[];
    await loadBlitSources(steps, sources);
    const profile = await profileFor(c, [...steps, call.mask]);
    const at = call.tile === undefined ? c : extractTile(c, call.tile);
    const before = call.mask ? at.pixels.map((row) => [...row]) : undefined;
    const mask = call.mask && mapColors(call.mask, namedColors(c, profile));
    const done = applySteps(at, steps, { sources, self: c, light: call.light, profile, label });
    const kept = before ? applyMask(at, before, mask as { rect?: number[]; colors?: number[] }) : 0;
    if (call.tile !== undefined) putTile(c, call.tile, at);
    return { done, kept };
  }

  /** Draws saved calls onto their base; undefined when the base no longer fits the sprite. */
  async function replay(like: CanvasState, base: string[] | undefined, calls: DrawCall[]) {
    const c = baseCanvas(like, base);
    if (!c) return undefined;
    const sources = new Map<string, CanvasState>();
    let first = 1;
    for (const call of calls) {
      const from = first;
      const label = (i: number) => `Saved step #${from + i}`;
      const steps = parseSteps(call.steps, label) as unknown as RecipeStep[];
      await runCall(c, { ...call, steps }, sources, label);
      first += steps.length;
    }
    return c;
  }

  /** Which frames a draw call is for, in order. */
  function targetFrames(c: CanvasState, { frame, frames, edits, offsets }: DrawRequest): number[] {
    if (frame !== undefined && frames !== undefined) throw new Error("Give frame or frames, not both.");
    const named = (edits ?? []).flatMap((e) => (e.frame === undefined ? [] : [e.frame]));
    let list: number[];
    if (frames === "all") list = Array.from({ length: frameCount(c) }, (_, i) => i);
    else if (frames) list = frames;
    else if (frame === undefined && named.length && named.length === edits!.length) list = [...new Set(named)];
    else list = [frame ?? 0];
    if (new Set(list).size < list.length) throw new Error("frames lists a frame twice.");
    for (const f of [...list, ...named]) checkFrame(c, f);
    const missing = named.find((f) => !list.includes(f));
    if (missing !== undefined) {
      throw new Error(
        `An edit is for frame ${missing}, but this call draws on frame ${list.join(", ")}. Add it to frames.`
      );
    }
    if (offsets && offsets.length !== list.length) {
      throw new Error(`offsets needs one [dx, dy] per frame: ${list.length} frame(s), got ${offsets.length}.`);
    }
    return list;
  }

  /**
   * Draws on one layer of one or more frames, keeping the sprite's recipe up to date: first the edits to saved steps,
   * if any, then the new call. The recipe only counts while the pixels are the ones it made. If something else changed
   * them, edits are refused, and a new call starts the recipe over from the art as it is. Nothing is saved unless every
   * frame works.
   */
  async function drawCall(
    p: string,
    request: DrawRequest,
    say: (done: string[], kept: number) => string
  ): Promise<ToolResult> {
    const work = cloneCanvas(await ws.loadSprite(p));
    const frames = targetFrames(work, request);
    const [, layer] = resolveTarget(work, { frame: frames[0], layer: request.layer });
    const stored = await ws.loadRecipe(p);
    const recipe = stored ? parseRecipe(stored) : undefined;
    const saved = new Map(frames.map((f) => [f, findCel(recipe, f, layer, celHash(celView(work, f, layer)))]));
    if (frames.length > 1) {
      const count = frames.reduce(
        (n, f) => n + (request.call?.steps.length ?? 0) + (request.edits ? countSteps(saved.get(f)?.calls ?? []) : 0),
        0
      );
      if (count > MAX_STEPS_PER_CALL) {
        throw new Error(
          `That is ${count} steps over ${frames.length} frames; the limit is ${MAX_STEPS_PER_CALL} a call. Draw on fewer frames at a time.`
        );
      }
    }

    const drawn: CelRecipe[] = [];
    const told = new Map<string, number[]>();
    for (const [i, frame] of frames.entries()) {
      const edits = request.edits?.filter((e) => e.frame === undefined || e.frame === frame);
      const [dx, dy] = request.offsets?.[i] ?? [0, 0];
      let call = request.call;
      if (request.offsets && !call) call = dx || dy ? { steps: [{ op: "shift", dx, dy }] } : undefined;
      else if (call && (dx || dy)) call = moveCall(call, dx, dy);
      if (!call && !edits?.length) continue;
      const cel = celView(work, frame, layer);
      const lines: string[] = [];
      try {
        drawn.push(
          await drawCel(
            p,
            { cel, frame, layer, recipe, own: saved.get(frame), alone: !work.doc },
            edits,
            call,
            say,
            lines
          )
        );
      } catch (err) {
        if (frames.length === 1) throw err;
        throw new Error(`Frame ${frame}, so nothing was changed in any frame: ${(err as Error).message}`);
      }
      commitCel(work, frame, layer, cel);
      const line = lines.join(" ");
      told.set(line, [...(told.get(line) ?? []), frame]);
    }
    if (drawn.length === 0) throw new Error("Nothing to do: every offset is [0, 0].");

    const others = (recipe?.cels ?? []).filter(
      (r) =>
        !drawn.some((d) => d.frame === r.frame && d.layer === r.layer) &&
        r.frame < frameCount(work) &&
        r.layer < layerCount(work)
    );
    const write = () =>
      serializeRecipe({ format: RECIPE_FORMAT, version: 1, cels: [...others, ...drawn].sort(byPlace) });
    let file = write();
    const notes: string[] = [];
    const tooLong = file.length > MAX_RECIPE_LENGTH;
    if (tooLong || drawn.some((d) => countSteps(d.calls) > MAX_STEPS_PER_CALL)) {
      for (const d of drawn) {
        if (!tooLong && countSteps(d.calls) <= MAX_STEPS_PER_CALL) continue;
        d.base = baseRows(celView(work, d.frame, d.layer));
        d.calls = [];
      }
      file = write();
      notes.push("There were too many steps to keep, so saved steps start over: edits can't reach the ones so far.");
    }
    if (stored === undefined)
      notes.push(`Steps weren't saved: ${recipePath(p)} isn't a Pixgen recipe, so it was left alone.`);

    let where = request.call?.tile === undefined ? "" : ` tile ${request.call.tile}`;
    if (work.doc) {
      if (frameCount(work) > 1 && frames.length === 1) where += ` frame ${frames[0]}`;
      if (layerCount(work) > 1) where += ` layer ${layer} (${work.doc.layers[layer]!.name})`;
    }
    const said =
      frames.length === 1
        ? [...told.keys()].join("")
        : [...told].map(([line, list]) => `Frame ${list.join(", ")}: ${line}`).join("\n");
    const abs = await ws.saveSprite(p, work, { recipe: file.length > MAX_RECIPE_LENGTH ? null : file });
    return text(`${[said, ...notes].join(" ")}${where ? ` (in${where})` : ""} Saved ${ws.display(abs)}.`);
  }

  /** Draws on one image and returns its new recipe. lines gets what to tell the agent. */
  async function drawCel(
    p: string,
    at: {
      cel: CanvasState;
      frame: number;
      layer: number;
      recipe?: Recipe;
      own?: CelRecipe;
      /** The sprite has no other frames or layers, so a blit from its own file copies this image. */
      alone: boolean;
    },
    edits: RecipeEdit[] | undefined,
    call: DrawCall | undefined,
    say: (done: string[], kept: number) => string,
    lines: string[]
  ): Promise<CelRecipe> {
    const { cel, frame, layer, recipe } = at;
    let saved = at.own;
    if (edits?.length) saved = await redraw(p, cel, saved, edits, recipe !== undefined, lines);
    if (call) {
      const self = at.alone ? ws.resolveRead(p) : undefined;
      const steps = call.steps.map((s) =>
        self && s.op === "blit" && ws.resolveRead(String(s.src)) === self ? { ...s, src: SELF } : s
      );
      const base = saved ? saved.base : baseRows(cel);
      const { done, kept } = await runCall(cel, { ...call, steps }, new Map());
      lines.push(say(done, kept));
      if (!saved && recipe?.cels.some((r) => r.frame === frame && r.layer === layer)) {
        lines.push(
          "Its saved steps start over from here, because the art was last changed some other way: edits only reach steps from this call on."
        );
      }
      saved = { frame, layer, base, hash: "", calls: [...(saved?.calls ?? []), { ...call, steps }] };
    }
    return { ...saved!, frame, layer, hash: celHash(cel) };
  }

  /** Makes the edits and redraws cel from its recipe, once the recipe is known to give the art as it is. */
  async function redraw(
    p: string,
    cel: CanvasState,
    saved: CelRecipe | undefined,
    edits: RecipeEdit[],
    hasRecipe: boolean,
    lines: string[]
  ): Promise<CelRecipe> {
    const instead = "Nothing was changed. Draw the change with steps instead";
    if (!saved) {
      throw new Error(
        hasRecipe
          ? `The saved steps of ${p} no longer match its pixels: the art was changed outside draw since, and redrawing would undo that. ${instead}, or undo that change first.`
          : `${p} has no saved steps to edit. ${instead}.`
      );
    }
    const same = (a: CanvasState, b: CanvasState) => celHash(a) === celHash(b);
    let now: CanvasState | undefined;
    let why = "";
    try {
      now = await replay(cel, saved.base, saved.calls);
    } catch (err) {
      why = ` (${(err as Error).message})`;
    }
    if (!now || !same(now, cel)) {
      throw new Error(
        `Redrawing the saved steps of ${p} no longer gives the same art${why}: a sprite they copy from, the palette or Pixgen has changed. ${instead}.`
      );
    }
    const calls = editCalls(
      saved.calls,
      edits,
      (step, label) => parseSteps([step], () => `Saved step ${label}`)[0] as unknown as RecipeStep
    );
    const next = (await replay(cel, saved.base, calls))!;
    let changed = 0;
    for (let y = 0; y < cel.height; y++)
      for (let x = 0; x < cel.width; x++) if (next.pixels[y]![x] !== cel.pixels[y]![x]) changed++;
    cel.pixels = next.pixels;
    lines.push(`Redrew ${countSteps(calls)} saved step(s) with ${edits.length} edit(s): ${changed} pixel(s) changed.`);
    return { ...saved, calls };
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
        ramps: profile.ramps,
        profile: `${PRESET_PREFIX}${args.palettePreset}`,
      };
    }
    if (args.paletteProfile) {
      const profile = await ws.loadPaletteProfile(args.paletteProfile);
      return { palette: profile.palette, names: profile.names, ramps: profile.ramps, profile: args.paletteProfile };
    }
    return { palette: args.palette ?? DEFAULT_PALETTE, names: undefined, ramps: undefined, profile: undefined };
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
    editAll,
    saved,
    loadBlitSources,
    applySteps,
    drawCall,
    paletteFor,
    assertWritable,
    loadForExport,
    loadSpriteFrames,
    defoldStatusLines,
    thinDetailLines,
  };
}

export type ToolContext = ReturnType<typeof createToolContext>;
