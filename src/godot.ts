import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tagSequence } from "./doc.js";
import { extractIniValue } from "./exporter.js";
import { packSprites } from "./packer.js";
import type { AnimationTag, CanvasState } from "./types.js";
import type { Workspace } from "./workspace.js";

/**
 * Godot 4 export: every sprite's frames packed into one PNG, plus a `.tres` per sprite: an AtlasTexture for a still
 * sprite, a SpriteFrames (for AnimatedSprite2D) for an animated one.
 */

/** Marks resources Pixgen wrote, so it never overwrites one it didn't. */
export const GODOT_MARKER = 'metadata/generated_by = "pixgen"';
/** project.godot setting for sharp pixel art: 0 is Nearest. */
export const GODOT_FILTER_KEY = "textures/canvas_textures/default_texture_filter";

export interface GodotSprite {
  name: string;
  /** Flattened frames, in order. */
  frames: CanvasState[];
  durations: number[];
  tags: AnimationTag[];
  slice9?: [number, number, number, number];
}

export interface GodotProjectCheck {
  found: boolean;
  projectRoot?: string;
  projectFile?: string;
  isNearest: boolean;
}

export interface GodotExportResult {
  pngPath: string;
  resources: Array<{ name: string; path: string; type: "AtlasTexture" | "SpriteFrames"; written: boolean }>;
  project: GodotProjectCheck;
  warnings: string[];
}

/** Walks up from startDir to project.godot and checks the default canvas texture filter is Nearest. */
export async function checkGodotProject(startDir: string): Promise<GodotProjectCheck> {
  let dir = path.resolve(startDir);
  for (;;) {
    const file = path.join(dir, "project.godot");
    try {
      const content = await fs.readFile(file, "utf8");
      return {
        found: true,
        projectRoot: dir,
        projectFile: file,
        isNearest: extractIniValue(content, "rendering", GODOT_FILTER_KEY) === "0",
      };
    } catch {
      // keep walking up
    }
    const parent = path.dirname(dir);
    if (parent === dir) return { found: false, isNearest: false };
    dir = parent;
  }
}

const str = (s: string) => JSON.stringify(s);
const rect = (f: { x: number; y: number; w: number; h: number }) => `Rect2(${f.x}, ${f.y}, ${f.w}, ${f.h})`;

function header(type: string, loadSteps: number, texture: string): string[] {
  return [
    `[gd_resource type="${type}" load_steps=${loadSteps} format=3]`,
    "",
    `[ext_resource type="Texture2D" path=${str(texture)} id="1_sheet"]`,
    "",
  ];
}

export function atlasTextureTres(texture: string, region: { x: number; y: number; w: number; h: number }): string {
  return [
    ...header("AtlasTexture", 2, texture),
    "[resource]",
    'atlas = ExtResource("1_sheet")',
    `region = ${rect(region)}`,
    GODOT_MARKER,
    "",
  ].join("\n");
}

/**
 * A SpriteFrames resource: one animation per tag (or "default" for the whole sprite). Godot plays frames at `speed`
 * fps times each frame's `duration`, so speed is 10 and a 150 ms frame has duration 1.5. Godot has no pingpong or
 * reverse, so those tags list their frames in play order.
 */
export function spriteFramesTres(
  texture: string,
  regions: Array<{ x: number; y: number; w: number; h: number }>,
  durations: number[],
  tags: AnimationTag[]
): string {
  const lines = header("SpriteFrames", regions.length + 2, texture);
  regions.forEach((r, i) => {
    lines.push(
      `[sub_resource type="AtlasTexture" id="AtlasTexture_${i}"]`,
      'atlas = ExtResource("1_sheet")',
      `region = ${rect(r)}`,
      ""
    );
  });
  const anims = tags.length
    ? tags.map((t) => ({ name: t.name, order: tagSequence(t.from, t.to, t.direction) }))
    : [{ name: "default", order: regions.map((_, i) => i) }];
  const body = anims.map((a) => {
    const frames = a.order
      .map(
        (i) =>
          `{\n"duration": ${(durations[i]! / 100).toFixed(2).replace(/0$/, "")},\n"texture": SubResource("AtlasTexture_${i}")\n}`
      )
      .join(", ");
    return `{\n"frames": [${frames}],\n"loop": true,\n"name": &${str(a.name)},\n"speed": 10.0\n}`;
  });
  lines.push("[resource]", `animations = [${body.join(", ")}]`, GODOT_MARKER, "");
  return lines.join("\n");
}

async function writeOwned(ws: Workspace, abs: string, content: string, warnings: string[]): Promise<boolean> {
  try {
    const existing = await fs.readFile(abs, "utf8");
    if (!existing.includes(GODOT_MARKER)) {
      warnings.push(`Kept the existing ${ws.display(abs)}: Pixgen didn't write it, so it won't overwrite it.`);
      return false;
    }
  } catch {
    // not there yet
  }
  await ws.writeFile(abs, content);
  return true;
}

export async function exportToGodot(
  ws: Workspace,
  sprites: GodotSprite[],
  opts: { outputDir: string; sheetName: string }
): Promise<GodotExportResult> {
  const sheetName = opts.sheetName.trim();
  if (!sheetName || /[\\/]/.test(sheetName) || sheetName.includes("..")) {
    throw new Error(`Invalid sheetName "${opts.sheetName}": use a plain file name.`);
  }
  const names = new Set<string>();
  for (const s of sprites) {
    if (names.has(s.name)) throw new Error(`Two sprites are called '${s.name}'; each needs its own .tres.`);
    names.add(s.name);
  }
  const items = sprites.flatMap((s) =>
    s.frames.map((canvas, i) => ({ name: s.frames.length > 1 ? `${s.name}_${i}` : s.name, canvas }))
  );
  const packed = packSprites(items, { layout: "tight", padding: 1 });
  const pngPath = await ws.writeFile(path.join(opts.outputDir, `${sheetName}.png`), packed.pngBuffer);

  const warnings: string[] = [];
  const project = await checkGodotProject(path.dirname(pngPath));
  let texture: string;
  if (project.found) {
    texture = `res://${path.relative(project.projectRoot!, pngPath).split(path.sep).join("/")}`;
    if (texture.startsWith("res://..")) {
      warnings.push(`${ws.display(pngPath)} is outside the Godot project at ${project.projectRoot}.`);
    }
  } else {
    texture = `res://${path
      .relative(ws.root ?? path.dirname(pngPath), pngPath)
      .split(path.sep)
      .join("/")}`;
    warnings.push(
      `No project.godot found above ${opts.outputDir}; the texture path ${texture} assumes the Pixgen root is the Godot project.`
    );
  }
  if (project.found && !project.isNearest) {
    warnings.push(
      `Set Project Settings > Rendering > Textures > Default Texture Filter to Nearest (in project.godot: [rendering] ${GODOT_FILTER_KEY}=0), or the sprites will look blurry.`
    );
  }

  const byName = new Map(packed.frames.map((f) => [f.name, f]));
  const resources: GodotExportResult["resources"] = [];
  let k = 0;
  for (const s of sprites) {
    const regions = s.frames.map(() => byName.get(items[k++]!.name)!);
    const animated = s.frames.length > 1;
    const content = animated
      ? spriteFramesTres(texture, regions, s.durations, s.tags)
      : atlasTextureTres(texture, regions[0]!);
    const abs = ws.resolveWrite(path.join(opts.outputDir, `${s.name}.tres`));
    const written = await writeOwned(ws, abs, content, warnings);
    resources.push({ name: s.name, path: abs, type: animated ? "SpriteFrames" : "AtlasTexture", written });
  }
  return { pngPath, resources, project, warnings };
}
