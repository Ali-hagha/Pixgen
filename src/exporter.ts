import * as fs from "node:fs/promises";
import * as path from "node:path";
import { colorCounts, replaceColor } from "./ops.js";
import type { PaletteProfile } from "./palette.js";
import { renderPngBuffer } from "./render.js";
import { cloneCanvas } from "./sprite.js";
import type { Workspace } from "./workspace.js";
import type { CanvasState, DefoldProjectCheckResult, ExportResult } from "./types.js";

export { renderPngBuffer };

/** Marks atlases Pixgen wrote, so it never overwrites one it didn't. */
export const ATLAS_MARKER = "# Written by pixgen export_to_defold";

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
      current = sec[1].trim();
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
    if (idx !== 0 && !allowed.has(canvas.palette[idx])) bad.push(`[${idx}] ${canvas.palette[idx]}`);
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
  const warnings: string[] = [];
  const pngPath = await exportPng(ws, canvas, outputDir, name);
  const outDir = path.dirname(pngPath);
  const atlasPath = path.join(outDir, `${name}.atlas`);

  const projectCheck = await checkDefoldGameProject(outDir);
  let base: string;
  if (projectCheck.found && projectCheck.projectRoot) {
    base = projectCheck.projectRoot;
  } else if (ws.root) {
    base = ws.root;
    warnings.push(`No game.project found above ${outDir}; the atlas path assumes the Pixgen root is the project root.`);
  } else {
    base = outDir;
    warnings.push(`No game.project found above ${outDir}; the atlas path assumes the PNG sits at the project root. Fix it if not.`);
  }
  const atlasImageResourcePath = "/" + path.relative(base, pngPath).split(path.sep).join("/");

  let atlasWritten = true;
  try {
    const existing = await fs.readFile(atlasPath, "utf8");
    if (!existing.startsWith(ATLAS_MARKER)) {
      atlasWritten = false;
      warnings.push(`Kept the existing ${atlasPath}: Pixgen didn't write it, so it won't overwrite it.`);
    }
  } catch {
    // no atlas yet
  }
  if (atlasWritten) {
    await ws.writeFile(atlasPath, generateAtlasContent(atlasImageResourcePath));
  }
  return { pngPath, atlasPath, atlasImageResourcePath, atlasWritten, projectCheck, warnings };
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
    if (mapping.size > 0) {
      for (let y = 0; y < work.height; y++) {
        for (let x = 0; x < work.width; x++) {
          const next = mapping.get(work.pixels[y][x]);
          if (next !== undefined) work.pixels[y][x] = next;
        }
      }
    } else {
      // keep replaceColor imported/used cleanly for single swaps if needed
      replaceColor(work, 0, 0);
    }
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
