import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { renderAnimationGif } from "./animation.js";
import { frameCanvas, frameCount } from "./doc.js";
import { MAX_JSON_FILE_BYTES } from "./limits.js";
import { renderPngBuffer } from "./render.js";
import { parseSprite } from "./sprite.js";
import type { CanvasState } from "./types.js";

/**
 * `pixgen export`: sprite files to PNG without an MCP client. Animated sprites become a strip of their frames plus a
 * GIF. With watch, files are exported again whenever they change.
 */

export interface CliExportOptions {
  inputs: string[];
  out?: string;
  scale: number;
  watch: boolean;
}

const SPRITE_SUFFIX = ".pxdef.json";
const SKIP_DIRS = new Set(["node_modules", ".git", ".pixgen", "dist"]);

/** The sprite files named by inputs: files as given, directories searched below. */
export async function findSprites(inputs: string[]): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string) => {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && !SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) await walk(p);
      else if (e.isFile() && e.name.endsWith(SPRITE_SUFFIX)) found.push(p);
    }
  };
  for (const input of inputs) {
    let stat: fsSync.Stats;
    try {
      stat = await fs.stat(input);
    } catch {
      throw new Error(`No such file or directory: ${input}`);
    }
    if (stat.isDirectory()) await walk(input);
    else found.push(input);
  }
  return [...new Set(found.map((f) => path.resolve(f)))].sort();
}

/** Pixel-doubled copy for --scale (nearest neighbour, no canvas size limit since nothing is edited). */
function upscale(c: CanvasState, s: number): CanvasState {
  if (s === 1) return c;
  const pixels = Array.from({ length: c.height * s }, (_, y) =>
    Array.from({ length: c.width * s }, (_, x) => c.pixels[Math.floor(y / s)]![Math.floor(x / s)]!)
  );
  return { ...c, width: c.width * s, height: c.height * s, pixels };
}

/** All frames side by side. */
function strip(c: CanvasState): CanvasState {
  const n = frameCount(c);
  const frames = Array.from({ length: n }, (_, i) => frameCanvas(c, i));
  const pixels = Array.from({ length: c.height }, (_, y) => frames.flatMap((f) => f.pixels[y]!));
  return { ...frameCanvas(c, 0), width: c.width * n, pixels };
}

/** Exports one sprite file; returns the files written. */
export async function exportSpriteFile(file: string, opts: { out?: string; scale: number }): Promise<string[]> {
  const stat = await fs.stat(file);
  if (stat.size > MAX_JSON_FILE_BYTES) throw new Error(`${file} is larger than ${MAX_JSON_FILE_BYTES / 1024} KB.`);
  const c = parseSprite(await fs.readFile(file, "utf8"), file);
  const dir = opts.out ?? path.dirname(file);
  const base = path.join(dir, path.basename(file).slice(0, -SPRITE_SUFFIX.length));
  await fs.mkdir(dir, { recursive: true });
  const n = frameCount(c);
  const written = [`${base}.png`];
  await fs.writeFile(`${base}.png`, renderPngBuffer(upscale(n > 1 ? strip(c) : frameCanvas(c, 0), opts.scale)));
  if (n > 1) {
    const frames = Array.from({ length: n }, (_, i) => i);
    await fs.writeFile(`${base}.gif`, renderAnimationGif(c, frames, { scale: opts.scale }));
    written.push(`${base}.gif`);
  }
  return written;
}

/** Runs `pixgen export`; resolves when done, or never with watch (until the process is stopped). */
export async function runExport(
  opts: CliExportOptions,
  log: (line: string) => void = console.log,
  logError: (line: string) => void = console.error
): Promise<number> {
  const files = await findSprites(opts.inputs);
  if (files.length === 0) {
    logError("No .pxdef.json files found.");
    return 1;
  }
  const rel = (p: string) => path.relative(process.cwd(), p) || p;
  let failures = 0;
  const one = async (file: string) => {
    try {
      const out = await exportSpriteFile(file, opts);
      log(`${rel(file)} -> ${out.map(rel).join(", ")}`);
      return true;
    } catch (err) {
      logError(`${rel(file)}: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  };
  for (const f of files) if (!(await one(f))) failures++;
  if (!opts.watch) return failures ? 1 : 0;

  log(`Watching ${files.length} sprite file(s) for changes. Press Ctrl+C to stop.`);
  const timers = new Map<string, NodeJS.Timeout>();
  const known = new Set(files);
  const schedule = (file: string) => {
    clearTimeout(timers.get(file));
    timers.set(
      file,
      setTimeout(() => {
        timers.delete(file);
        if (fsSync.existsSync(file)) void one(file);
      }, 100)
    );
  };
  for (const input of opts.inputs) {
    const abs = path.resolve(input);
    const isDir = fsSync.statSync(abs).isDirectory();
    fsSync.watch(abs, { recursive: isDir }, (_event, name) => {
      const file = isDir ? (name ? path.join(abs, name.toString()) : undefined) : abs;
      if (!file?.endsWith(SPRITE_SUFFIX)) return;
      if (!known.has(file) && isDir) known.add(file);
      schedule(file);
    });
  }
  return new Promise<number>(() => {});
}
