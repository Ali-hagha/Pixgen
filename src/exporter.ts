import * as fs from "node:fs/promises";
import * as path from "node:path";
import { forEachCel } from "./doc.js";
import { colorCounts } from "./ops.js";
import { type PackLayout, packSprites } from "./packer.js";
import type { PaletteProfile } from "./palette.js";
import { renderPngBuffer } from "./render.js";
import { cloneCanvas } from "./sprite.js";
import { checkStackProjection, checkStackSlices, DEFAULT_LAYER_SPACING, DEFAULT_Y_SCALE } from "./stack.js";
import type { CanvasState, DefoldProjectCheckResult, ExportResult, TagDirection } from "./types.js";
import { PIXGEN_VERSION } from "./version.js";
import type { Workspace } from "./workspace.js";

export { renderPngBuffer };

/** Marks atlases Pixgen wrote, so it never overwrites one it didn't. */
export const ATLAS_MARKER = "# Written by pixgen export_to_defold";
export const MULTI_ATLAS_MARKER = "# Written by pixgen export_defold_atlas";

function isPixgenAtlas(content: string): boolean {
  return content.startsWith("# Written by pixgen");
}

/** A one-image Defold .atlas with extrude_borders: 2 (prevents texture bleed). */
export function generateAtlasContent(imageResourcePath: string): string {
  return [
    ATLAS_MARKER,
    "images {",
    `  image: "${imageResourcePath}"`,
    "}",
    "margin: 0",
    "extrude_borders: 2",
    "inner_padding: 0",
    "",
  ].join("\n");
}

/** Value of key under [section] in an ini file (game.project); keys in other sections don't count. */
export function extractIniValue(content: string, section: string, key: string): string | undefined {
  let current = "";
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const sec = line.match(/^\[(.+)\]$/);
    if (sec) {
      current = sec[1]!.trim();
      continue;
    }
    if (current !== section) continue;
    const eq = line.indexOf("=");
    if (eq > 0 && line.slice(0, eq).trim() === key) return line.slice(eq + 1).trim();
  }
  return undefined;
}

/**
 * Walks up from startDir to a Defold game.project and checks that [graphics] default_texture_min_filter and
 * default_texture_mag_filter are "nearest", so pixel art stays sharp.
 */
export async function checkDefoldGameProject(startDir: string): Promise<DefoldProjectCheckResult> {
  let dir = path.resolve(startDir);
  for (;;) {
    const candidate = path.join(dir, "game.project");
    try {
      if ((await fs.stat(candidate)).isFile()) {
        const content = await fs.readFile(candidate, "utf8");
        const minFilter = extractIniValue(content, "graphics", "default_texture_min_filter");
        const magFilter = extractIniValue(content, "graphics", "default_texture_mag_filter");
        const isNearest = minFilter === "nearest" && magFilter === "nearest";
        const result: DefoldProjectCheckResult = {
          found: true,
          projectRoot: dir,
          gameProjectPath: candidate,
          minFilter,
          magFilter,
          isNearest,
        };
        if (!isNearest) {
          result.warning =
            `Defold project found at ${candidate}, but texture filtering is not set to 'nearest' ` +
            `(default_texture_min_filter=${minFilter ?? "unset"}, default_texture_mag_filter=${magFilter ?? "unset"}). ` +
            `Sprites will appear blurry in Defold until you set both to 'nearest' under [graphics] in game.project.`;
        }
        return result;
      }
    } catch {
      // not here; keep walking up
    }
    const parent = path.dirname(dir);
    if (parent === dir) return { found: false, isNearest: false };
    dir = parent;
  }
}

/** Throws if the sprite uses a colour that isn't in its palette file. */
export function checkAgainstProfile(canvas: CanvasState, profile: PaletteProfile): void {
  const allowed = new Set(profile.palette);
  const bad: string[] = [];
  for (const [idx] of colorCounts(canvas)) {
    if (idx !== 0 && !allowed.has(canvas.palette[idx]!)) bad.push(`[${idx}] ${canvas.palette[idx]}`);
  }
  if (bad.length) {
    throw new Error(
      `'${canvas.name}' uses colours that aren't in palette '${profile.name}': ${bad.join(", ")}. ` +
        `Use set_palette with the palette file, or replace those colours.`
    );
  }
}

function checkName(spriteName: string): string {
  const trimmed = spriteName.trim();
  if (!trimmed || /[\\/]/.test(trimmed) || trimmed.includes("..")) {
    throw new Error(`Invalid spriteName "${spriteName}": must be a plain filename without path separators.`);
  }
  return trimmed;
}

/** Writes only `<spriteName>.png` into outputDir. */
export async function exportPng(
  ws: Workspace,
  canvas: CanvasState,
  outputDir: string,
  spriteName: string
): Promise<string> {
  const name = checkName(spriteName);
  return ws.writeFile(path.join(outputDir, `${name}.png`), renderPngBuffer(canvas));
}

async function resolveDefoldResourceBase(
  ws: Workspace,
  outDir: string
): Promise<{ base: string; projectCheck: DefoldProjectCheckResult; warnings: string[] }> {
  const warnings: string[] = [];
  const projectCheck = await checkDefoldGameProject(outDir);
  let base: string;
  if (projectCheck.found && projectCheck.projectRoot) {
    base = projectCheck.projectRoot;
  } else if (ws.root) {
    base = ws.root;
    warnings.push(`No game.project found above ${outDir}; the atlas path assumes the Pixgen root is the project root.`);
  } else {
    base = outDir;
    warnings.push(
      `No game.project found above ${outDir}; the atlas path assumes the PNG sits at the project root. Fix it if not.`
    );
  }
  return { base, projectCheck, warnings };
}

function toDefoldResourcePath(base: string, filePath: string): string {
  return `/${path.relative(base, filePath).split(path.sep).join("/")}`;
}

async function writeSafeAtlas(ws: Workspace, atlasPath: string, content: string, warnings: string[]): Promise<boolean> {
  try {
    const existing = await fs.readFile(atlasPath, "utf8");
    if (!isPixgenAtlas(existing)) {
      warnings.push(`Kept the existing ${atlasPath}: Pixgen didn't write it, so it won't overwrite it.`);
      return false;
    }
  } catch {
    // no atlas yet
  }
  await ws.writeFile(atlasPath, content);
  return true;
}

/**
 * Writes `<spriteName>.png` and a one-image `<spriteName>.atlas` into outputDir. An existing atlas that Pixgen
 * didn't write is kept, not overwritten.
 */
export async function exportToDefold(
  ws: Workspace,
  canvas: CanvasState,
  outputDir: string,
  spriteName: string
): Promise<ExportResult> {
  const name = checkName(spriteName);
  const pngPath = await exportPng(ws, canvas, outputDir, name);
  const outDir = path.dirname(pngPath);
  const atlasPath = path.join(outDir, `${name}.atlas`);

  const { base, projectCheck, warnings } = await resolveDefoldResourceBase(ws, outDir);
  const atlasImageResourcePath = toDefoldResourcePath(base, pngPath);
  const atlasWritten = await writeSafeAtlas(ws, atlasPath, generateAtlasContent(atlasImageResourcePath), warnings);
  return { pngPath, atlasPath, atlasImageResourcePath, atlasWritten, projectCheck, warnings };
}

export type SpritesheetFormat = "pixgen" | "aseprite-hash" | "aseprite-array";

export interface SpritesheetAnimationInput {
  name: string;
  frames: string[];
  /** Overrides the frames' own durations. */
  fps?: number;
  loop?: boolean;
  direction?: TagDirection;
}

export interface SpritesheetInputSprite {
  inputPath: string;
  absPath: string;
  displayPath: string;
  canvas: CanvasState;
  /** How long this frame shows in an animation (default 100 ms). */
  durationMs?: number;
}

export interface ExportSpritesheetOptions {
  outputDir: string;
  sheetName: string;
  layout?: PackLayout;
  columns?: number;
  padding?: number;
  extrude?: number;
  maxWidth?: number;
  format?: SpritesheetFormat;
  animations?: SpritesheetAnimationInput[];
}

export interface SpritesheetExportResult {
  pngPath: string;
  jsonPath: string;
  width: number;
  height: number;
  frameCount: number;
}

/**
 * Packs 1..200 sprites into `<sheetName>.png` at 1x native resolution and writes `<sheetName>.json`
 * in either `pixgen`, `aseprite-hash`, or `aseprite-array` format.
 */
export async function exportSpritesheet(
  ws: Workspace,
  sprites: SpritesheetInputSprite[],
  opts: ExportSpritesheetOptions
): Promise<SpritesheetExportResult> {
  const sheetName = checkName(opts.sheetName);
  const format: SpritesheetFormat = opts.format ?? "pixgen";
  const packed = packSprites(
    sprites.map((s) => ({ name: s.canvas.name, canvas: s.canvas })),
    {
      layout: opts.layout,
      columns: opts.columns,
      padding: opts.padding,
      extrude: opts.extrude,
      maxWidth: opts.maxWidth,
    }
  );

  // Build lookup so animations can reference frames by sprite name, input path, display path, or absolute path.
  const refToIndex = new Map<string, number>();
  sprites.forEach((s, idx) => {
    refToIndex.set(s.canvas.name, idx);
    refToIndex.set(s.inputPath, idx);
    refToIndex.set(s.displayPath, idx);
    refToIndex.set(s.absPath, idx);
  });

  const frameDurations = sprites.map((s) => s.durationMs ?? 100);
  const resolvedAnimations: Array<{
    name: string;
    indices: number[];
    names: string[];
    fps: number;
    loop: boolean;
    direction: TagDirection;
  }> = [];

  if (opts.animations) {
    const animNames = new Set<string>();
    for (const anim of opts.animations) {
      if (!anim.name.trim()) throw new Error("Animation name must be non-empty.");
      if (animNames.has(anim.name)) throw new Error(`Duplicate animation name "${anim.name}".`);
      animNames.add(anim.name);
      if (!anim.frames.length) throw new Error(`Animation "${anim.name}" must contain at least one frame.`);

      if (anim.fps !== undefined && (!Number.isFinite(anim.fps) || anim.fps <= 0)) {
        throw new Error(`Animation "${anim.name}": fps must be > 0, got ${anim.fps}.`);
      }
      const indices: number[] = [];
      const names: string[] = [];

      for (const ref of anim.frames) {
        const idx = refToIndex.get(ref);
        if (idx === undefined) {
          throw new Error(`Animation "${anim.name}" references unknown frame "${ref}" (not in paths).`);
        }
        indices.push(idx);
        names.push(packed.frames[idx]!.name);
        if (anim.fps !== undefined) frameDurations[idx] = Math.max(1, Math.round(1000 / anim.fps));
      }
      // Without fps, the frames keep their own durations; fps reports their average
      const fps =
        anim.fps ??
        Math.round((1000 * indices.length * 100) / indices.reduce((n, i) => n + frameDurations[i]!, 0)) / 100;

      if (format !== "pixgen") {
        for (let i = 1; i < indices.length; i++) {
          if (indices[i]! !== indices[i - 1]! + 1) {
            throw new Error(
              `Animation "${anim.name}" frames must be consecutive in paths order when exporting ${format} (Aseprite frameTags only encode contiguous from..to ranges).`
            );
          }
        }
      }

      resolvedAnimations.push({
        name: anim.name,
        indices,
        names,
        fps,
        loop: anim.loop ?? true,
        direction: anim.direction ?? "forward",
      });
    }
  }

  const imageFilename = `${sheetName}.png`;
  const pngPath = await ws.writeFile(path.join(opts.outputDir, imageFilename), packed.pngBuffer);

  let jsonPayload: unknown;
  if (format === "pixgen") {
    const framesObj: Record<
      string,
      {
        frame: { x: number; y: number; w: number; h: number };
        sourceSize: { w: number; h: number };
        slice9?: [number, number, number, number];
      }
    > = {};
    for (const f of packed.frames) {
      framesObj[f.name] = {
        frame: { x: f.x, y: f.y, w: f.w, h: f.h },
        sourceSize: { w: f.w, h: f.h },
        ...(f.canvas.slice9 ? { slice9: f.canvas.slice9 } : {}),
      };
    }

    const animsObj: Record<
      string,
      { frames: string[]; fps: number; loop: boolean; durations: number[]; direction?: TagDirection }
    > = {};
    for (const a of resolvedAnimations) {
      animsObj[a.name] = {
        frames: a.names,
        fps: a.fps,
        loop: a.loop,
        durations: a.indices.map((i) => frameDurations[i]!),
        ...(a.direction !== "forward" ? { direction: a.direction } : {}),
      };
    }

    jsonPayload = {
      meta: {
        app: "pixgen",
        version: PIXGEN_VERSION,
        image: imageFilename,
        format: "RGBA8888",
        size: { w: packed.width, h: packed.height },
        scale: 1,
      },
      frames: framesObj,
      ...(resolvedAnimations.length > 0 ? { animations: animsObj } : {}),
    };
  } else {
    const buildAseFrame = (f: (typeof packed.frames)[number], idx: number) => ({
      frame: { x: f.x, y: f.y, w: f.w, h: f.h },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: f.w, h: f.h },
      sourceSize: { w: f.w, h: f.h },
      duration: frameDurations[idx]!,
    });

    const framesField =
      format === "aseprite-hash"
        ? Object.fromEntries(packed.frames.map((f, idx) => [f.name, buildAseFrame(f, idx)]))
        : packed.frames.map((f, idx) => ({ filename: f.name, ...buildAseFrame(f, idx) }));

    const slices = packed.frames
      .map((f, idx) => {
        if (!f.canvas.slice9) return undefined;
        const [left, top, right, bottom] = f.canvas.slice9;
        return {
          name: f.name,
          color: "#0000ffff",
          keys: [
            {
              frame: idx,
              bounds: { x: 0, y: 0, w: f.w, h: f.h },
              center: { x: left, y: top, w: f.w - left - right, h: f.h - top - bottom },
            },
          ],
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    const meta: Record<string, unknown> = {
      app: "pixgen",
      version: PIXGEN_VERSION,
      image: imageFilename,
      format: "RGBA8888",
      size: { w: packed.width, h: packed.height },
      scale: "1",
    };

    if (resolvedAnimations.length > 0) {
      meta.frameTags = resolvedAnimations.map((a) => ({
        name: a.name,
        from: a.indices[0]!,
        to: a.indices[a.indices.length - 1]!,
        direction: a.direction,
      }));
    }
    if (slices.length > 0) {
      meta.slices = slices;
    }

    jsonPayload = { frames: framesField, meta };
  }

  const jsonPath = await ws.writeFile(
    path.join(opts.outputDir, `${sheetName}.json`),
    `${JSON.stringify(jsonPayload, null, 2)}\n`
  );

  return { pngPath, jsonPath, width: packed.width, height: packed.height, frameCount: packed.frames.length };
}

/** Widest or tallest stack strip: a texture size most GPUs support. */
export const MAX_STACK_STRIP = 4096;

export interface ExportStackOptions {
  outputDir: string;
  name: string;
  direction?: "horizontal" | "vertical";
  extrude?: number;
  layerSpacing?: number;
  yScale?: number;
}

export interface StackExportResult {
  pngPath: string;
  jsonPath: string;
  width: number;
  height: number;
  sliceCount: number;
}

/**
 * Writes a sprite stack (slices ordered bottom to top) as one 1x strip `<name>.png`, plus `<name>.stack.json` with each
 * slice's position and the suggested projection. The same sprite may appear at several heights.
 */
export async function exportStack(
  ws: Workspace,
  slices: CanvasState[],
  opts: ExportStackOptions
): Promise<StackExportResult> {
  const name = checkName(opts.name);
  checkStackSlices(slices);
  const layerSpacing = opts.layerSpacing ?? DEFAULT_LAYER_SPACING;
  const yScale = opts.yScale ?? DEFAULT_Y_SCALE;
  checkStackProjection(layerSpacing, yScale);
  const direction = opts.direction ?? "horizontal";
  const extrude = opts.extrude ?? 0;

  const first = slices[0]!;
  const side = direction === "horizontal" ? first.width : first.height;
  const length = (side + extrude * 2) * slices.length;
  if (length > MAX_STACK_STRIP) {
    throw new Error(
      `The strip would be ${length}px long; the limit is ${MAX_STACK_STRIP}px. Use export_spritesheet with columns instead.`
    );
  }

  const packed = packSprites(
    // The position makes each name unique, so one sprite can be reused at several heights
    slices.map((canvas, z) => ({ name: `${String(z).padStart(2, "0")}_${canvas.name}`, canvas })),
    { layout: "grid", columns: direction === "horizontal" ? slices.length : 1, extrude }
  );
  const image = `${name}.png`;
  const pngPath = await ws.writeFile(path.join(opts.outputDir, image), packed.pngBuffer);
  const meta = {
    format: "pixgen-stack",
    version: 1,
    name,
    image,
    direction,
    sliceCount: slices.length,
    sliceWidth: first.width,
    sliceHeight: first.height,
    layerSpacing,
    yScale,
    frames: packed.frames.map((f, z) => ({ z, name: f.name, x: f.x, y: f.y, w: f.w, h: f.h })),
  };
  const jsonPath = await ws.writeFile(
    path.join(opts.outputDir, `${name}.stack.json`),
    `${JSON.stringify(meta, null, 2)}\n`
  );
  return { pngPath, jsonPath, width: packed.width, height: packed.height, sliceCount: slices.length };
}

export type DefoldPlayback =
  | "PLAYBACK_ONCE_FORWARD"
  | "PLAYBACK_LOOP_FORWARD"
  | "PLAYBACK_ONCE_BACKWARD"
  | "PLAYBACK_LOOP_BACKWARD"
  | "PLAYBACK_ONCE_PINGPONG"
  | "PLAYBACK_LOOP_PINGPONG";

export interface DefoldAtlasAnimationSpec {
  id: string;
  frames: SpritesheetInputSprite[];
  fps?: number;
  playback?: DefoldPlayback;
  flipHorizontal?: boolean;
  flipVertical?: boolean;
}

export interface ExportDefoldAtlasOptions {
  outputDir: string;
  atlasName: string;
  imagesDir?: string;
  images?: SpritesheetInputSprite[];
  animations?: DefoldAtlasAnimationSpec[];
  margin?: number;
  extrudeBorders?: number;
  innerPadding?: number;
}

export interface DefoldAtlasExportResult {
  atlasPath: string;
  pngPaths: string[];
  atlasWritten: boolean;
  imageCount: number;
  animationCount: number;
  projectCheck: DefoldProjectCheckResult;
  warnings: string[];
}

/**
 * Exports static images and flipbook animations into individual native PNGs plus one combined Defold `.atlas`.
 * Deduplicates sprites referenced across multiple animations while rejecting basename collisions across distinct paths.
 */
export async function exportDefoldAtlas(
  ws: Workspace,
  opts: ExportDefoldAtlasOptions
): Promise<DefoldAtlasExportResult> {
  const atlasName = checkName(opts.atlasName);
  const staticImages = opts.images ?? [];
  const animations = opts.animations ?? [];
  if (staticImages.length === 0 && animations.length === 0) {
    throw new Error("export_defold_atlas requires at least one image or animation.");
  }

  const margin = opts.margin ?? 0;
  const extrudeBorders = opts.extrudeBorders ?? 2;
  const innerPadding = opts.innerPadding ?? 0;
  const pngOutDir = opts.imagesDir ? path.join(opts.outputDir, opts.imagesDir) : opts.outputDir;

  const exportedByAbs = new Map<string, { pngPath: string; resourcePath: string; name: string }>();
  const exportedByName = new Map<string, string>();
  const pngPaths: string[] = [];

  const atlasAbs = ws.resolveWrite(path.join(opts.outputDir, `${atlasName}.atlas`));
  const { base, projectCheck, warnings } = await resolveDefoldResourceBase(ws, path.dirname(atlasAbs));

  async function ensureExported(sprite: SpritesheetInputSprite): Promise<string> {
    const existing = exportedByAbs.get(sprite.absPath);
    if (existing) return existing.resourcePath;

    const pngName = checkName(sprite.canvas.name);
    const ownerAbs = exportedByName.get(pngName);
    if (ownerAbs && ownerAbs !== sprite.absPath) {
      throw new Error(
        `Duplicate sprite name "${pngName}" for distinct source paths (${ws.display(ownerAbs)} vs ${sprite.displayPath}).`
      );
    }

    const pngPath = await exportPng(ws, sprite.canvas, pngOutDir, pngName);
    const resourcePath = toDefoldResourcePath(base, pngPath);
    exportedByAbs.set(sprite.absPath, { pngPath, resourcePath, name: pngName });
    exportedByName.set(pngName, sprite.absPath);
    pngPaths.push(pngPath);
    return resourcePath;
  }

  const lines: string[] = [MULTI_ATLAS_MARKER];
  for (const img of staticImages) {
    const res = await ensureExported(img);
    lines.push("images {", `  image: "${res}"`, "}");
  }

  const seenAnimIds = new Set<string>();
  for (const anim of animations) {
    const id = anim.id.trim();
    if (!id) throw new Error("Animation id must be non-empty.");
    if (seenAnimIds.has(id)) throw new Error(`Duplicate Defold animation id "${id}".`);
    seenAnimIds.add(id);
    if (!anim.frames.length) throw new Error(`Animation "${id}" must include at least one frame.`);

    const fps = anim.fps ?? 10;
    const playback = anim.playback ?? "PLAYBACK_LOOP_FORWARD";
    const flipH = anim.flipHorizontal ? 1 : 0;
    const flipV = anim.flipVertical ? 1 : 0;

    lines.push("animations {", `  id: "${id}"`);
    for (const frame of anim.frames) {
      const res = await ensureExported(frame);
      lines.push("  images {", `    image: "${res}"`, "  }");
    }
    lines.push(
      `  playback: ${playback}`,
      `  fps: ${fps}`,
      `  flip_horizontal: ${flipH}`,
      `  flip_vertical: ${flipV}`,
      "}"
    );
  }

  lines.push(`margin: ${margin}`, `extrude_borders: ${extrudeBorders}`, `inner_padding: ${innerPadding}`, "");
  const atlasWritten = await writeSafeAtlas(ws, atlasAbs, lines.join("\n"), warnings);

  return {
    atlasPath: atlasAbs,
    pngPaths,
    atlasWritten,
    imageCount: exportedByAbs.size,
    animationCount: animations.length,
    projectCheck,
    warnings,
  };
}

export interface VariantSpec {
  name: string;
  /** Maps source colour index (string key) -> target colour index. */
  replaceMap: Record<string, number>;
  /** Optional directory for saving variant .pxdef.json sources alongside PNGs. */
  sourceDir?: string;
}

/**
 * Exports one or more colour-swapped variants from a template sprite into outputDir (and optionally saves
 * their .pxdef.json files into sourceDir so atlases/sources stay in sync).
 */
export async function exportVariants(
  ws: Workspace,
  template: CanvasState,
  outputDir: string,
  variants: VariantSpec[],
  profile?: PaletteProfile
): Promise<Array<{ name: string; pngPath: string; sourcePath?: string }>> {
  const results: Array<{ name: string; pngPath: string; sourcePath?: string }> = [];
  for (const v of variants) {
    const work = cloneCanvas(template);
    work.name = checkName(v.name);
    // Apply swaps via snapshot lookup so chained swaps (e.g. 2->3, 3->4) don't collide
    const mapping = new Map<number, number>();
    for (const [k, to] of Object.entries(v.replaceMap)) {
      const from = Number(k);
      if (!Number.isInteger(from) || from < 0 || from >= work.palette.length) {
        throw new Error(`Variant '${v.name}': invalid source colorIndex ${k}.`);
      }
      if (!Number.isInteger(to) || to < 0 || to >= work.palette.length) {
        throw new Error(`Variant '${v.name}': invalid target colorIndex ${to}.`);
      }
      mapping.set(from, to);
    }
    // Every frame and layer, so a saved animated variant is swapped throughout
    forEachCel(work, (cel) => {
      for (let y = 0; y < cel.height; y++) {
        for (let x = 0; x < cel.width; x++) {
          const next = mapping.get(cel.pixels[y]![x]!);
          if (next !== undefined) cel.pixels[y]![x] = next;
        }
      }
    });
    if (profile) checkAgainstProfile(work, profile);
    const pngPath = await exportPng(ws, work, outputDir, work.name);
    let sourcePath: string | undefined;
    if (v.sourceDir) {
      sourcePath = await ws.saveSprite(path.join(v.sourceDir, `${work.name}.pxdef.json`), work);
    }
    results.push({ name: work.name, pngPath, sourcePath });
  }
  return results;
}
