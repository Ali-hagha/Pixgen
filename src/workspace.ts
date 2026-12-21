import { createHash } from "node:crypto";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { MAX_JSON_FILE_BYTES } from "./limits.js";
import {
  getBuiltinPalette,
  isBuiltinPaletteRef,
  type PaletteProfile,
  PRESET_PREFIX,
  parsePaletteProfile,
} from "./palette.js";
import { isRecipe, recipePath } from "./recipe.js";
import { parseSprite, serializeSprite } from "./sprite.js";
import type { CanvasState } from "./types.js";

export const CONFIG_FILE = "pixgen.config.json";
export const UNDO_DEPTH = 20;
/** Undo history lives here, inside the root, so it survives restarts. */
export const HISTORY_DIR = ".pixgen/history";
/** A sprite's history file is trimmed (oldest first) to stay under this size. */
const MAX_HISTORY_BYTES = 8 * 1024 * 1024;

/** One earlier version: the sprite file's text, and its recipe's (null: it had none; undefined: not known). */
interface Version {
  sprite: string;
  recipe?: string | null;
}

interface History {
  undo: Version[];
  redo: Version[];
}

/**
 * Where Pixgen may write, and the sprite files it edits.
 *
 * The root comes from --root, PIXGEN_ROOT, or the nearest pixgen.config.json above the working directory
 * ({ "root": "." } is relative to the config file), and otherwise is the working directory itself. Relative paths are
 * relative to the root and nothing is written outside it. Symlinks are followed before the check, so a link inside the
 * root that points outside it is refused too. allowAnyPath turns the write limit off (the pre-2.0 behaviour).
 */
function parseEnvBoolean(value: string | undefined): boolean | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const norm = value.trim().toLowerCase();
  if (norm === "1" || norm === "true") return true;
  if (norm === "0" || norm === "false") return false;
  return undefined;
}

/**
 * True when target is root itself or somewhere below it. Both must be absolute and already resolved. Names that
 * merely start with ".." (such as "..foo.png") are inside; pathImpl lets tests check Windows paths on any OS.
 */
export function isPathInside(root: string, target: string, pathImpl: typeof path = path): boolean {
  const rel = pathImpl.relative(root, target);
  if (rel === "") return true;
  if (pathImpl.isAbsolute(rel)) return false;
  return rel !== ".." && !rel.startsWith(`..${pathImpl.sep}`);
}

/**
 * Resolves symlinks in abs, including for paths that don't exist yet: the deepest part that exists is resolved and the
 * rest is appended. A symlink whose target is missing is refused, since writing through it would create a file
 * wherever it points.
 */
export function realPath(abs: string): string {
  const rest: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      const real = fsSync.realpathSync.native(cur);
      return rest.length ? path.join(real, ...rest.reverse()) : real;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw err;
      let isLink = false;
      try {
        isLink = fsSync.lstatSync(cur).isSymbolicLink();
      } catch {
        isLink = false;
      }
      if (isLink) throw new Error(`Refusing to use ${abs}: ${cur} is a symlink to a missing target.`);
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

export interface WorkspaceOptions {
  root?: string;
  configPath?: string;
  strictRoot?: boolean;
  /** Don't limit writes to the root. Without an explicit root, paths are then relative to the working directory. */
  allowAnyPath?: boolean;
  /** Keep undo history in .pixgen/history/ under the root (default true); otherwise only while the server runs. */
  persistHistory?: boolean;
}

export class Workspace {
  /** Real (symlink-free) absolute root; undefined only with allowAnyPath and no explicit root. */
  readonly root?: string;
  readonly configPath?: string;
  readonly strictRoot: boolean;
  readonly allowAnyPath: boolean;
  readonly persistHistory: boolean;
  private readonly history = new Map<string, History>();

  constructor(opts: WorkspaceOptions = {}) {
    this.strictRoot = opts.strictRoot ?? false;
    this.allowAnyPath = opts.allowAnyPath ?? false;
    const root = opts.root ?? (this.allowAnyPath && !this.strictRoot ? undefined : process.cwd());
    this.root = root === undefined ? undefined : realPath(path.resolve(root));
    this.configPath = opts.configPath;
    this.persistHistory = opts.persistHistory ?? true;
  }

  static discover(
    cwd = process.cwd(),
    env = process.env,
    overrides?: { root?: string; strictRoot?: boolean; allowAnyPath?: boolean }
  ): Workspace {
    const resolvedCwd = path.resolve(cwd);
    let configPath: string | undefined;
    let configRoot: string | undefined;
    let configStrictRoot: boolean | undefined;
    let configAllowAnyPath: boolean | undefined;

    let dir = resolvedCwd;
    for (;;) {
      const candidate = path.join(dir, CONFIG_FILE);
      if (fsSync.existsSync(candidate)) {
        const cfg = readConfig(candidate);
        configPath = candidate;
        configRoot = path.resolve(dir, cfg.root ?? ".");
        configStrictRoot = cfg.strictRoot;
        configAllowAnyPath = cfg.allowAnyPath;
        break;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }

    const strictRoot = overrides?.strictRoot ?? parseEnvBoolean(env.PIXGEN_STRICT_ROOT) ?? configStrictRoot ?? false;
    const allowAnyPath =
      overrides?.allowAnyPath ?? parseEnvBoolean(env.PIXGEN_ALLOW_ANY_PATH) ?? configAllowAnyPath ?? false;
    const rawRoot = overrides?.root ?? (env.PIXGEN_ROOT ? env.PIXGEN_ROOT : undefined);
    const root = rawRoot
      ? path.resolve(resolvedCwd, rawRoot)
      : (configRoot ?? (allowAnyPath && !strictRoot ? undefined : resolvedCwd));

    return new Workspace({ root, configPath, strictRoot, allowAnyPath });
  }

  /** Resolves symlinks and refuses anything that ends up outside the root. Returns the real path. */
  private assertInsideRoot(abs: string, action: "read" | "write"): string {
    const real = realPath(abs);
    if (this.root && !isPathInside(this.root, real)) {
      const via = real === abs ? "" : ` (it resolves to ${real})`;
      throw new Error(`Refusing to ${action} ${abs}${via}: it's outside the Pixgen root ${this.root}.`);
    }
    return real;
  }

  /** Absolute real path that must be inside the root (when there is one), whatever strictRoot says. */
  resolveInsideRoot(p: string): string {
    return this.assertInsideRoot(this.resolve(p), "read");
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

  /** Absolute, symlink-free path for writing: refuses anything outside the root unless allowAnyPath is set. */
  resolveWrite(p: string): string {
    const abs = this.resolve(p);
    return this.allowAnyPath ? realPath(abs) : this.assertInsideRoot(abs, "write");
  }

  /** Path as shown to the user: relative to the root when inside it. */
  display(abs: string): string {
    if (!this.root || !isPathInside(this.root, abs)) return abs;
    return path.relative(this.root, abs).split(path.sep).join("/") || ".";
  }

  private async readLimited(abs: string, missing: string): Promise<string> {
    let stat: fsSync.Stats;
    try {
      stat = await fs.stat(abs);
    } catch {
      throw new Error(missing);
    }
    if (stat.size > MAX_JSON_FILE_BYTES) {
      throw new Error(
        `${this.display(abs)} is ${Math.ceil(stat.size / 1024)} KB; Pixgen reads JSON files up to ${MAX_JSON_FILE_BYTES / 1024} KB.`
      );
    }
    try {
      return await fs.readFile(abs, "utf8");
    } catch {
      throw new Error(missing);
    }
  }

  async loadSprite(p: string): Promise<CanvasState> {
    const abs = this.resolveRead(p);
    const text = await this.readLimited(abs, `No sprite at ${this.display(abs)}. Create it with create_sprite first.`);
    return parseSprite(text, this.display(abs));
  }

  async loadPaletteProfile(p: string): Promise<PaletteProfile> {
    if (isBuiltinPaletteRef(p)) {
      return getBuiltinPalette(p.slice(PRESET_PREFIX.length));
    }
    const abs = this.resolveRead(p);
    const text = await this.readLimited(abs, `No palette file at ${this.display(abs)}.`);
    return parsePaletteProfile(text, this.display(abs));
  }

  /** Where abs's history is kept on disk, or undefined when it stays in memory. */
  private historyFile(abs: string): string | undefined {
    if (!this.persistHistory || !this.root || !isPathInside(this.root, abs)) return undefined;
    const rel = path.relative(this.root, abs).split(path.sep).join("/");
    return path.join(this.root, HISTORY_DIR, `${createHash("sha256").update(rel).digest("hex").slice(0, 20)}.json`);
  }

  private async loadHistory(abs: string): Promise<History> {
    const cached = this.history.get(abs);
    if (cached) return cached;
    const h: History = { undo: [], redo: [] };
    const file = this.historyFile(abs);
    if (file) {
      try {
        const raw = JSON.parse(await fs.readFile(file, "utf8")) as Record<string, unknown>;
        // Recipes are a list of their own, so versions of Pixgen without recipes can still read the file
        const versions = (sprites: unknown, recipes: unknown): Version[] => {
          if (!Array.isArray(sprites)) return [];
          const known = Array.isArray(recipes) && recipes.length === sprites.length ? recipes : [];
          return sprites
            .map((sprite: unknown, i): Version | undefined => {
              if (typeof sprite !== "string") return undefined;
              const recipe: unknown = known[i];
              return typeof recipe === "string" || recipe === null ? { sprite, recipe } : { sprite };
            })
            .filter((v) => v !== undefined)
            .slice(-UNDO_DEPTH);
        };
        h.undo = versions(raw.undo, raw.undoRecipes);
        h.redo = versions(raw.redo, raw.redoRecipes);
      } catch {
        // No history yet, or an unreadable file: start empty
      }
    }
    this.history.set(abs, h);
    return h;
  }

  private async storeHistory(abs: string, h: History): Promise<void> {
    const size = () => [...h.undo, ...h.redo].reduce((n, v) => n + v.sprite.length + (v.recipe?.length ?? 0), 0);
    while (size() > MAX_HISTORY_BYTES && (h.undo.length > 1 || h.redo.length > 1)) {
      if (h.undo.length >= h.redo.length) h.undo.shift();
      else h.redo.shift();
    }
    this.history.set(abs, h);
    const file = this.historyFile(abs);
    if (!file) return;
    if (h.undo.length === 0 && h.redo.length === 0) {
      await fs.rm(file, { force: true });
      return;
    }
    await fs.mkdir(path.dirname(file), { recursive: true });
    const rel = path.relative(this.root!, abs).split(path.sep).join("/");
    const sprites = (list: Version[]) => list.map((v) => v.sprite);
    // null stands for "none"; false for "not known"
    const recipes = (list: Version[]) => list.map((v) => (v.recipe === undefined ? false : v.recipe));
    await fs.writeFile(
      file,
      JSON.stringify({
        path: rel,
        undo: sprites(h.undo),
        redo: sprites(h.redo),
        undoRecipes: recipes(h.undo),
        redoRecipes: recipes(h.redo),
      })
    );
  }

  /** Where a sprite's recipe goes, or undefined when that path is outside the root or holds some other file. */
  private async recipeFile(sprite: string): Promise<{ abs: string; text: string | null } | undefined> {
    try {
      const abs = this.resolveWrite(recipePath(sprite));
      const text = await fs.readFile(abs, "utf8").catch((err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT") return null;
        throw err;
      });
      return text === null || isRecipe(text) ? { abs, text } : undefined;
    } catch {
      return undefined;
    }
  }

  /** A sprite's recipe file: its text (null when there is none), or undefined when the path can't be used. */
  async loadRecipe(p: string): Promise<string | null | undefined> {
    return (await this.recipeFile(this.resolveRead(p)))?.text;
  }

  /** Writes a sprite's recipe, or removes it when text is null. Files that aren't recipes are left alone. */
  private async storeRecipe(sprite: string, text: string | null): Promise<void> {
    const file = await this.recipeFile(sprite);
    if (!file || file.text === text) return;
    if (text === null) await fs.rm(file.abs, { force: true });
    else await fs.writeFile(file.abs, text, "utf8");
  }

  /**
   * Writes the sprite; the version it replaces goes on the undo stack (unless keepHistory is false). recipe replaces
   * its recipe file (null removes it); without it the file stays, and no longer matches if the pixels changed.
   */
  async saveSprite(
    p: string,
    canvas: CanvasState,
    opts: { keepHistory?: boolean; recipe?: string | null } = {}
  ): Promise<string> {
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
        const h = await this.loadHistory(abs);
        h.undo.push({ sprite: prev, recipe: (await this.recipeFile(abs))?.text });
        while (h.undo.length > UNDO_DEPTH) h.undo.shift();
        h.redo = [];
        await this.storeHistory(abs, h);
      }
    }
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, next, "utf8");
    if (opts.recipe !== undefined) await this.storeRecipe(abs, opts.recipe);
    return abs;
  }

  /** Restores the previous version; returns how many undo steps are left. */
  async undo(p: string): Promise<number> {
    return this.step(p, "undo");
  }

  /** Puts back what the last undo took away; returns how many redo steps are left. */
  async redo(p: string): Promise<number> {
    return this.step(p, "redo");
  }

  private async step(p: string, dir: "undo" | "redo"): Promise<number> {
    const abs = this.resolveWrite(p);
    const h = await this.loadHistory(abs);
    const from = dir === "undo" ? h.undo : h.redo;
    const to = dir === "undo" ? h.redo : h.undo;
    if (from.length === 0) {
      throw new Error(
        dir === "undo"
          ? `Nothing to undo for ${this.display(abs)}.`
          : `Nothing to redo for ${this.display(abs)} (redo works right after undo, before other changes).`
      );
    }
    let current: string | undefined;
    try {
      current = await fs.readFile(abs, "utf8");
    } catch {
      current = undefined;
    }
    const prev = from.pop()!;
    if (current !== undefined) {
      to.push({ sprite: current, recipe: (await this.recipeFile(abs))?.text });
      while (to.length > UNDO_DEPTH) to.shift();
    }
    await this.storeHistory(abs, h);
    await fs.writeFile(abs, prev.sprite, "utf8");
    if (prev.recipe !== undefined) await this.storeRecipe(abs, prev.recipe);
    return from.length;
  }

  /** The version undo would restore, without restoring it; undefined when there is none. */
  async previousSprite(p: string): Promise<CanvasState | undefined> {
    const abs = this.resolveWrite(p);
    const last = (await this.loadHistory(abs)).undo.at(-1);
    return last === undefined ? undefined : parseSprite(last.sprite, `${this.display(abs)} (previous version)`);
  }

  /** Undo steps known for p (history already loaded this session). */
  undoDepth(p: string): number {
    try {
      return this.history.get(this.resolveWrite(p))?.undo.length ?? 0;
    } catch {
      return 0;
    }
  }

  /** Deletes a .pxdef.json sprite file, its recipe and its undo/redo history. Cannot be undone. */
  async deleteSprite(p: string): Promise<string> {
    if (!/\.pxdef\.json$/i.test(p)) {
      throw new Error(`Refusing to delete ${p}: delete_sprite only deletes .pxdef.json sprite files.`);
    }
    const abs = this.resolveWrite(p);
    let stat: fsSync.Stats;
    try {
      stat = await fs.stat(abs);
    } catch {
      throw new Error(`No sprite at ${this.display(abs)}.`);
    }
    if (!stat.isFile()) {
      throw new Error(`Refusing to delete ${this.display(abs)}: not a regular file.`);
    }
    await fs.unlink(abs);
    await this.storeRecipe(abs, null);
    this.history.delete(abs);
    const file = this.historyFile(abs);
    if (file) await fs.rm(file, { force: true });
    return abs;
  }

  async writeFile(p: string, data: Buffer | string): Promise<string> {
    const abs = this.resolveWrite(p);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, data);
    return abs;
  }
}

function readConfig(file: string): { root?: string; strictRoot?: boolean; allowAnyPath?: boolean } {
  const stat = fsSync.statSync(file);
  if (stat.size > MAX_JSON_FILE_BYTES) {
    throw new Error(
      `${file} is ${Math.ceil(stat.size / 1024)} KB; Pixgen reads JSON files up to ${MAX_JSON_FILE_BYTES / 1024} KB.`
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fsSync.readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`${file} is not valid JSON: ${(err as Error).message}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${file} must be a JSON object such as { "root": "." }.`);
  }
  const cfg = raw as Record<string, unknown>;
  if (cfg.root !== undefined && typeof cfg.root !== "string") throw new Error(`${file}: "root" must be a string.`);
  for (const key of ["strictRoot", "allowAnyPath"]) {
    if (cfg[key] !== undefined && typeof cfg[key] !== "boolean")
      throw new Error(`${file}: "${key}" must be true or false.`);
  }
  return cfg as { root?: string; strictRoot?: boolean; allowAnyPath?: boolean };
}
