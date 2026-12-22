// Automatic checks for the agent benchmark: what a task's workspace must contain once the agent is done.
// Uses only the built package (dist/), so it runs without an API key and is covered by test/bench.test.mjs.
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { PNG } from "pngjs";

import { lintSprite } from "../dist/ops.js";
import { getBuiltinPalette, PRESET_PREFIX } from "../dist/palette.js";
import { renderScaled } from "../dist/render.js";
import { parseSprite } from "../dist/sprite.js";
import { renderStackTurntable } from "../dist/stack.js";

/** Writes a task's starting files. A sprite entry may name a built-in `preset` instead of listing its palette. */
export async function writeSetup(task, root) {
  for (const [rel, value] of Object.entries(task.setup ?? {})) {
    const abs = path.join(root, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    if (typeof value === "string") {
      await fs.writeFile(abs, value);
      continue;
    }
    let file = value;
    if (value.preset) {
      const { preset, ...rest } = value;
      file = {
        format: "pxdef",
        version: 1,
        width: rest.rows[0].length,
        height: rest.rows.length,
        paletteProfile: `${PRESET_PREFIX}${preset}`,
        palette: getBuiltinPalette(preset).palette,
        ...rest,
      };
    }
    await fs.writeFile(abs, `${JSON.stringify(file, null, 2)}\n`);
  }
}

/** The sentence that holds both sides of a comparison to the same amount of revision. */
/**
 * The arguments for the workflow prompt that fits a practice subject, as a user would pick it: its name, size and
 * palette, and the frame count for an animation. Undefined for benchmark tasks that aren't art subjects.
 */
export function guideFor(task) {
  const sprite = task.expect?.sprites?.[0];
  const stack = task.expect?.stack;
  const size = (o) => (o?.width ? `${o.width}x${o.height}` : undefined);
  const subject = task.id;
  const defined = (args) => Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
  switch (task.art?.type) {
    case "stack":
      return { name: "create-sprite-stack", arguments: defined({ subject, size: size(stack) }) };
    case "animation":
      return {
        name: "create-animation-frames",
        arguments: defined({ subject, frames: /(\d+)-frame/.exec(task.prompt)?.[1] }),
      };
    case "sprite":
      return {
        name: "create-pixel-sprite",
        arguments: defined({ subject, size: size(sprite), palettePreset: sprite?.palette }),
      };
    default:
      return undefined;
  }
}

export function passRule(passes) {
  return passes === 1
    ? "Draw it in one pass: finish the drawing once and don't revise it afterwards."
    : `Work in at most ${passes} passes: finish a full drawing, then look at it and fix what is weakest, up to ${passes - 1} time(s).`;
}

async function readSprite(root, rel) {
  return parseSprite(await fs.readFile(path.join(root, rel), "utf8"), rel);
}

/** Expands "dir/*.png" (one `*`, in the file name only); plain paths come back as they are. */
async function expand(root, pattern) {
  if (!pattern.includes("*")) return [pattern];
  const dir = path.posix.dirname(pattern);
  const [prefix, suffix] = path.posix.basename(pattern).split("*");
  let names = [];
  try {
    names = await fs.readdir(path.join(root, dir));
  } catch {}
  return names
    .filter((n) => n.startsWith(prefix) && n.endsWith(suffix))
    .sort()
    .map((n) => path.posix.join(dir, n));
}

/** Checks an output file exists and, for .png and .json, that it parses. Returns an error message or null. */
async function checkFile(root, rel) {
  let bytes;
  try {
    bytes = await fs.readFile(path.join(root, rel));
  } catch {
    return "missing";
  }
  try {
    if (rel.endsWith(".png")) {
      const png = PNG.sync.read(bytes);
      if (png.width < 1 || png.height < 1) return "empty PNG";
    } else if (rel.endsWith(".json")) JSON.parse(bytes.toString("utf8"));
  } catch (err) {
    return `doesn't parse: ${err.message}`;
  }
  return null;
}

function spriteChecks(c, spec) {
  const out = [];
  const add = (name, ok, detail) => out.push({ name: `${spec.path}: ${name}`, ok, detail });
  add(
    "size",
    (!spec.width || c.width === spec.width) && (!spec.height || c.height === spec.height),
    `${c.width}x${c.height}`
  );
  if (spec.palette) {
    const want = getBuiltinPalette(spec.palette).palette;
    const same = want.length === c.palette.length && want.every((hex, i) => hex === c.palette[i]);
    add(`palette is ${spec.palette}`, same, same ? undefined : `${c.palette.length - 1} colours, not the preset`);
  }
  const lint = lintSprite(c);
  add("not empty", lint.opaquePixels > 0, `${lint.opaquePixels} opaque pixels`);
  add(
    "no orphan pixels",
    lint.orphanPixels.length === 0,
    lint.orphanPixels.length ? `${lint.orphanPixels.length} orphan pixel(s)` : undefined
  );
  if (spec.maxColors) add(`at most ${spec.maxColors} palette entries`, c.palette.length <= spec.maxColors);
  if (spec.minColors) add(`uses at least ${spec.minColors} colours`, lint.colorsUsed >= spec.minColors);
  if (spec.minFill) add(`fill ratio >= ${spec.minFill}`, lint.fillRatio >= spec.minFill, lint.fillRatio.toFixed(2));
  if (spec.slice9) add("has 9-slice insets", Array.isArray(c.slice9), c.slice9 ? `[${c.slice9}]` : "none");
  return { checks: out, warnings: lint.warnings };
}

/**
 * Runs every check a task's `expect` asks for against its workspace.
 * Returns the checks, lint warnings, and a PNG thumbnail for the contact sheet (or null).
 */
export async function checkTask(task, root) {
  const expect = task.expect ?? {};
  const checks = [];
  const warnings = [];
  let thumbnail = null;

  for (const spec of expect.sprites ?? []) {
    let c;
    try {
      c = await readSprite(root, spec.path);
    } catch (err) {
      checks.push({ name: `${spec.path}: exists and parses`, ok: false, detail: err.message.split("\n")[0] });
      continue;
    }
    checks.push({ name: `${spec.path}: exists and parses`, ok: true });
    const r = spriteChecks(c, spec);
    checks.push(...r.checks);
    warnings.push(...r.warnings.map((w) => `${spec.path}: ${w}`));
    if (!thumbnail) thumbnail = spriteThumbnail(c);
  }

  if (expect.distinct) {
    const bodies = [];
    for (const rel of expect.distinct) {
      try {
        bodies.push(JSON.stringify((await readSprite(root, rel)).pixels));
      } catch {}
    }
    const unique = new Set(bodies).size;
    checks.push({
      name: "frames differ from each other",
      ok: unique === expect.distinct.length,
      detail: `${unique} of ${expect.distinct.length} distinct`,
    });
  }

  if (expect.stack) {
    const { dir, minLayers = 1, width, height } = expect.stack;
    const files = await expand(root, `${dir}/*.pxdef.json`);
    // One slice file can be used for several layers (create_stack's repeat), so count layers from the export when
    // there is one
    let layers = files.length;
    try {
      const exported = JSON.parse(await fs.readFile(path.join(root, expect.stack.export), "utf8"));
      if (Number.isInteger(exported.sliceCount)) layers = exported.sliceCount;
    } catch {}
    checks.push({
      name: `${dir}: at least ${minLayers} layers`,
      ok: files.length > 0 && layers >= minLayers,
      detail: `${layers} layers from ${files.length} file(s)`,
    });
    const slices = [];
    for (const rel of files) {
      try {
        slices.push(await readSprite(root, rel));
      } catch (err) {
        checks.push({ name: `${rel}: parses`, ok: false, detail: err.message.split("\n")[0] });
      }
    }
    if (slices.length) {
      const sizes = new Set(slices.map((s) => `${s.width}x${s.height}`));
      checks.push({ name: `${dir}: slices share one size`, ok: sizes.size === 1, detail: [...sizes].join(", ") });
      if (width || height) {
        const [w, h] = [...sizes][0].split("x").map(Number);
        checks.push({
          name: `${dir}: slice size`,
          ok: (!width || w === width) && (!height || h === height),
          detail: `${w}x${h}`,
        });
      }
      if (sizes.size === 1 && !thumbnail) {
        try {
          thumbnail = renderStackTurntable(slices, [30], { scale: 4, columns: 1 });
        } catch {}
      }
    }
  }

  for (const entry of expect.files ?? []) {
    const spec = typeof entry === "string" ? { glob: entry, min: 1 } : entry;
    const matches = await expand(root, spec.glob);
    const errors = [];
    let good = 0;
    for (const rel of matches) {
      const err = await checkFile(root, rel);
      if (err) errors.push(`${rel} ${err}`);
      else good++;
    }
    const label = spec.glob.includes("*")
      ? `${spec.glob}: at least ${spec.min} valid`
      : `${spec.glob}: exists and parses`;
    checks.push({ name: label, ok: good >= spec.min, detail: errors.length ? errors.join("; ") : `${good} found` });
  }

  return { checks, warnings, thumbnail };
}

function spriteThumbnail(c) {
  const scale = Math.max(1, Math.min(8, Math.floor(128 / Math.max(c.width, c.height))));
  return renderScaled(c, { scale, background: "checker" });
}

/** Lays PNG thumbnails out in a grid, in order (row by row), each centred in its cell. */
export function contactSheet(thumbnails, { columns = 5, cell = 160, gap = 8 } = {}) {
  const images = thumbnails.map((t) => (t ? PNG.sync.read(t) : null));
  const cols = Math.max(1, Math.min(columns, images.length));
  const rows = Math.max(1, Math.ceil(images.length / cols));
  const sheet = new PNG({ width: cols * (cell + gap) + gap, height: rows * (cell + gap) + gap, colorType: 6 });
  for (let i = 0; i < sheet.data.length; i += 4) sheet.data.set([0x15, 0x17, 0x1c, 255], i);
  images.forEach((img, i) => {
    const x0 = gap + (i % cols) * (cell + gap);
    const y0 = gap + Math.floor(i / cols) * (cell + gap);
    for (let y = 0; y < cell; y++)
      for (let x = 0; x < cell; x++) sheet.data.set([0x33, 0x38, 0x3f, 255], ((y0 + y) * sheet.width + x0 + x) * 4);
    if (!img) return;
    const w = Math.min(img.width, cell);
    const h = Math.min(img.height, cell);
    const ox = x0 + Math.floor((cell - w) / 2);
    const oy = y0 + Math.floor((cell - h) / 2);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const s = (y * img.width + x) * 4;
        if (img.data[s + 3] === 0) continue;
        sheet.data.set(img.data.subarray(s, s + 4), ((oy + y) * sheet.width + ox + x) * 4);
      }
    }
  });
  return PNG.sync.write(sheet);
}
