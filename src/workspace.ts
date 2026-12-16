import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { getBuiltinPalette, isBuiltinPaletteRef, parsePaletteProfile, PRESET_PREFIX, type PaletteProfile } from "./palette.js";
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
function parseEnvBoolean(value: string | undefined): boolean | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const norm = value.trim().toLowerCase();
  if (norm === "1" || norm === "true") return true;
  if (norm === "0" || norm === "false") return false;
  return undefined;
}

export class Workspace {
  readonly root?: string;
  readonly configPath?: string;
  readonly strictRoot: boolean;
  private readonly history = new Map<string, string[]>();

  constructor(opts: { root?: string; configPath?: string; strictRoot?: boolean } = {}) {
    this.strictRoot = opts.strictRoot ?? false;
    this.root = opts.root
      ? path.resolve(opts.root)
      : this.strictRoot
        ? path.resolve(process.cwd())
        : undefined;
    this.configPath = opts.configPath;
  }

  static discover(
    cwd = process.cwd(),
    env = process.env,
    overrides?: { root?: string; strictRoot?: boolean }
  ): Workspace {
    const resolvedCwd = path.resolve(cwd);
    let configPath: string | undefined;
    let configRoot: string | undefined;
    let configStrictRoot: boolean | undefined;

    let dir = resolvedCwd;
    for (;;) {
      const candidate = path.join(dir, CONFIG_FILE);
      if (fsSync.existsSync(candidate)) {
        const cfg = JSON.parse(fsSync.readFileSync(candidate, "utf8")) as {
          root?: string;
          strictRoot?: boolean;
        };
        configPath = candidate;
        configRoot = path.resolve(dir, cfg.root ?? ".");
        configStrictRoot = typeof cfg.strictRoot === "boolean" ? cfg.strictRoot : undefined;
        break;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }

    const strictRoot = overrides?.strictRoot ?? parseEnvBoolean(env.PIXGEN_STRICT_ROOT) ?? configStrictRoot ?? false;
    const rawRoot = overrides?.root ?? (env.PIXGEN_ROOT ? env.PIXGEN_ROOT : undefined);
    let root = rawRoot ? path.resolve(resolvedCwd, rawRoot) : configRoot;
    if (strictRoot && !root) {
      root = resolvedCwd;
    }

    return new Workspace({ root, configPath, strictRoot });
  }

  private assertInsideRoot(abs: string, action: "read" | "write"): string {
    if (this.root) {
      const rel = path.relative(this.root, abs);
      if (rel.startsWith("..") || path.isAbsolute(rel)) {
        throw new Error(`Refusing to ${action} ${abs}: it's outside the Pixgen root ${this.root}.`);
      }
    }
    return abs;
  }

  /** Absolute path for resolving inputs (relative to root or cwd). */
  resolve(p: string): string {
    return path.resolve(this.root ?? process.cwd(), p);
  }

  /** Absolute path for reading: enforces root containment when strictRoot is enabled. */
  resolveRead(p: string): string {
    const abs = this.resolve(p);
    return this.strictRoot ? this.assertInsideRoot(abs, "read") : abs;
  }

  /** Absolute path for writing: refuses anything outside the root, when there is one. */
  resolveWrite(p: string): string {
    return this.assertInsideRoot(this.resolve(p), "write");
  }

  /** Path as shown to the user: relative to the root when inside it. */
  display(abs: string): string {
    if (!this.root) return abs;
    const rel = path.relative(this.root, abs);
    return rel.startsWith("..") || path.isAbsolute(rel) ? abs : rel.split(path.sep).join("/");
  }

  async loadSprite(p: string): Promise<CanvasState> {
    const abs = this.resolveRead(p);
    let text: string;
    try {
      text = await fs.readFile(abs, "utf8");
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("Refusing to read ")) throw err;
      throw new Error(`No sprite at ${this.display(abs)}. Create it with create_sprite first.`);
    }
    return parseSprite(text, this.display(abs));
  }

  async loadPaletteProfile(p: string): Promise<PaletteProfile> {
    if (isBuiltinPaletteRef(p)) {
      return getBuiltinPalette(p.slice(PRESET_PREFIX.length));
    }
    const abs = this.resolveRead(p);
    let text: string;
    try {
      text = await fs.readFile(abs, "utf8");
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("Refusing to read ")) throw err;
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
