import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { parsePaletteProfile, type PaletteProfile } from "./palette.js";
import { parseSprite, serializeSprite } from "./sprite.js";
import type { CanvasState } from "./types.js";

export const CONFIG_FILE = "pixgen.config.json";
export const UNDO_DEPTH = 20;

/**
 * Where Pixgen may write, and the sprite files it edits.
 *
 * The root comes from PIXGEN_ROOT, or from the nearest pixgen.config.json above the working directory
 * ({ "root": "." } is relative to the config file). With a root, relative paths are relative to it and nothing is
 * written outside it. Without one, paths are relative to the working directory and writes aren't limited.
 */
export class Workspace {
  readonly root?: string;
  readonly configPath?: string;
  private readonly history = new Map<string, string[]>();

  constructor(opts: { root?: string; configPath?: string } = {}) {
    this.root = opts.root ? path.resolve(opts.root) : undefined;
    this.configPath = opts.configPath;
  }

  static discover(cwd = process.cwd(), env = process.env): Workspace {
    if (env.PIXGEN_ROOT) return new Workspace({ root: env.PIXGEN_ROOT });
    let dir = path.resolve(cwd);
    for (;;) {
      const candidate = path.join(dir, CONFIG_FILE);
      if (fsSync.existsSync(candidate)) {
        const cfg = JSON.parse(fsSync.readFileSync(candidate, "utf8")) as { root?: string };
        return new Workspace({ root: path.resolve(dir, cfg.root ?? "."), configPath: candidate });
      }
      const parent = path.dirname(dir);
      if (parent === dir) return new Workspace();
      dir = parent;
    }
  }

  /** Absolute path for reading (anywhere). */
  resolve(p: string): string {
    return path.resolve(this.root ?? process.cwd(), p);
  }

  /** Absolute path for writing: refuses anything outside the root, when there is one. */
  resolveWrite(p: string): string {
    const abs = this.resolve(p);
    if (this.root) {
      const rel = path.relative(this.root, abs);
      if (rel.startsWith("..") || path.isAbsolute(rel)) {
        throw new Error(`Refusing to write ${abs}: it's outside the Pixgen root ${this.root}.`);
      }
    }
    return abs;
  }

  /** Path as shown to the user: relative to the root when inside it. */
  display(abs: string): string {
    if (!this.root) return abs;
    const rel = path.relative(this.root, abs);
    return rel.startsWith("..") || path.isAbsolute(rel) ? abs : rel.split(path.sep).join("/");
  }

  async loadSprite(p: string): Promise<CanvasState> {
    const abs = this.resolve(p);
    let text: string;
    try {
      text = await fs.readFile(abs, "utf8");
    } catch {
      throw new Error(`No sprite at ${this.display(abs)}. Create it with create_sprite first.`);
    }
    return parseSprite(text, this.display(abs));
  }

  async loadPaletteProfile(p: string): Promise<PaletteProfile> {
    const abs = this.resolve(p);
    let text: string;
    try {
      text = await fs.readFile(abs, "utf8");
    } catch {
      throw new Error(`No palette file at ${this.display(abs)}.`);
    }
    return parsePaletteProfile(text, this.display(abs));
  }

  /** Writes the sprite; the version it replaces goes on the undo stack (unless keepHistory is false). */
  async saveSprite(p: string, canvas: CanvasState, opts: { keepHistory?: boolean } = {}): Promise<string> {
    const abs = this.resolveWrite(p);
    const next = serializeSprite(canvas);
    if (opts.keepHistory !== false) {
      let prev: string | undefined;
      try {
        prev = await fs.readFile(abs, "utf8");
      } catch {
        prev = undefined;
      }
      if (prev !== undefined && prev !== next) {
        const stack = this.history.get(abs) ?? [];
        stack.push(prev);
        while (stack.length > UNDO_DEPTH) stack.shift();
        this.history.set(abs, stack);
      }
    }
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, next, "utf8");
    return abs;
  }

  /** Restores the previous version; returns how many undo steps are left. */
  async undo(p: string): Promise<number> {
    const abs = this.resolveWrite(p);
    const stack = this.history.get(abs);
    if (!stack || stack.length === 0) {
      throw new Error(`Nothing to undo for ${this.display(abs)} (undo history lasts while the server runs).`);
    }
    const prev = stack.pop()!;
    await fs.writeFile(abs, prev, "utf8");
    return stack.length;
  }

  undoDepth(p: string): number {
    return this.history.get(this.resolve(p))?.length ?? 0;
  }

  async writeFile(p: string, data: Buffer | string): Promise<string> {
    const abs = this.resolveWrite(p);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, data);
    return abs;
  }
}
