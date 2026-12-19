import * as fs from "node:fs/promises";
import * as path from "node:path";
import { checkDefoldGameProject } from "./exporter.js";
import { checkGodotProject, GODOT_MARKER } from "./godot.js";
import { renderPngBuffer } from "./render.js";
import { B, BL, BR, L, R, T, TL, TR, tileColumns, tileCount, tilesetOf } from "./tileset.js";
import type { CanvasState } from "./types.js";
import type { Workspace } from "./workspace.js";

/** Tileset exports: Tiled .tsx (with a Wang set for autotiles), Godot 4 TileSet .tres (terrain), Defold .tilesource. */

export type TilesetFormat = "tiled" | "godot" | "defold";

const WANG_BITS = [T, TR, R, BR, B, BL, L, TL];
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export function tiledTsx(c: CanvasState, imageFile: string): string {
  const t = tilesetOf(c);
  const count = tileCount(c);
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<tileset version="1.10" tiledversion="1.11.0" name="${xml(c.name)}" tilewidth="${t.tileWidth}" tileheight="${t.tileHeight}" tilecount="${count}" columns="${tileColumns(c)}">`,
    ` <image source="${xml(imageFile)}" width="${c.width}" height="${c.height}"/>`,
  ];
  if (t.terrain) {
    const type = t.terrain.type === "blob47" ? "mixed" : t.terrain.type === "edge16" ? "edge" : "corner";
    lines.push(
      " <wangsets>",
      `  <wangset name="${xml(t.terrain.name)}" type="${type}" tile="-1">`,
      `   <wangcolor name="${xml(t.terrain.name)}" color="#ff0000" tile="-1" probability="1"/>`
    );
    t.terrain.masks.slice(0, count).forEach((m, i) => {
      if (m === 0 && t.terrain!.type === "corner16") return; // the empty tile
      lines.push(`   <wangtile tileid="${i}" wangid="${WANG_BITS.map((b) => (m & b ? 1 : 0)).join(",")}"/>`);
    });
    lines.push("  </wangset>", " </wangsets>");
  }
  lines.push("</tileset>", "");
  return lines.join("\n");
}

const PEERING: Array<[number, string]> = [
  [R, "right_side"],
  [BR, "bottom_right_corner"],
  [B, "bottom_side"],
  [BL, "bottom_left_corner"],
  [L, "left_side"],
  [TL, "top_left_corner"],
  [T, "top_side"],
  [TR, "top_right_corner"],
];

/** Godot 4 TileSet with one atlas source and, for autotiles, a terrain set (Match Corners and Sides, Sides or Corners). */
export function godotTileSet(c: CanvasState, texture: string): string {
  const t = tilesetOf(c);
  const cols = tileColumns(c);
  const lines = [
    '[gd_resource type="TileSet" load_steps=3 format=3]',
    "",
    `[ext_resource type="Texture2D" path=${JSON.stringify(texture)} id="1_tiles"]`,
    "",
    '[sub_resource type="TileSetAtlasSource" id="TileSetAtlasSource_1"]',
    'texture = ExtResource("1_tiles")',
    `texture_region_size = Vector2i(${t.tileWidth}, ${t.tileHeight})`,
  ];
  for (let i = 0; i < tileCount(c); i++) {
    const key = `${i % cols}:${Math.floor(i / cols)}/0`;
    lines.push(`${key} = 0`);
    const m = t.terrain?.masks[i];
    if (t.terrain && m !== undefined && !(m === 0 && t.terrain.type === "corner16")) {
      lines.push(`${key}/terrain_set = 0`, `${key}/terrain = 0`);
      for (const [bit, name] of PEERING) if (m & bit) lines.push(`${key}/terrains_peering_bit/${name} = 0`);
    }
  }
  lines.push("", "[resource]", `tile_size = Vector2i(${t.tileWidth}, ${t.tileHeight})`);
  if (t.terrain) {
    const mode = t.terrain.type === "blob47" ? 0 : t.terrain.type === "corner16" ? 1 : 2;
    lines.push(
      `terrain_set_0/mode = ${mode}`,
      `terrain_set_0/terrain_0/name = ${JSON.stringify(t.terrain.name)}`,
      "terrain_set_0/terrain_0/color = Color(0.5, 0.75, 0.35, 1)"
    );
  }
  lines.push('sources/0 = SubResource("TileSetAtlasSource_1")', GODOT_MARKER, "");
  return lines.join("\n");
}

export const TILESOURCE_MARKER = "# Written by pixgen export_tileset";

export function defoldTilesource(c: CanvasState, imageResource: string): string {
  const t = tilesetOf(c);
  return [
    TILESOURCE_MARKER,
    `image: "${imageResource}"`,
    `tile_width: ${t.tileWidth}`,
    `tile_height: ${t.tileHeight}`,
    "tile_margin: 0",
    "tile_spacing: 0",
    'collision: ""',
    'material_tag: "tile"',
    'collision_groups: "default"',
    "extrude_borders: 2",
    "inner_padding: 0",
    "sprite_trim_mode: SPRITE_TRIM_MODE_OFF",
    "",
  ].join("\n");
}

async function ownedOrMissing(abs: string, marker: string): Promise<boolean> {
  try {
    return (await fs.readFile(abs, "utf8")).includes(marker);
  } catch {
    return true;
  }
}

const projectPath = (root: string, file: string) => path.relative(root, file).split(path.sep).join("/");

/** Writes <name>.png and the tileset file for the format; returns the paths and any warnings. */
export async function exportTileset(
  ws: Workspace,
  c: CanvasState,
  opts: { outputDir: string; name: string; format: TilesetFormat }
): Promise<{ pngPath: string; filePath: string; written: boolean; warnings: string[] }> {
  tilesetOf(c);
  const name = opts.name.trim();
  if (!name || /[\\/]/.test(name) || name.includes("..")) throw new Error(`Invalid name "${opts.name}".`);
  const pngPath = await ws.writeFile(path.join(opts.outputDir, `${name}.png`), renderPngBuffer(c));
  const warnings: string[] = [];
  let filePath: string;
  let content: string;
  let marker: string;
  if (opts.format === "tiled") {
    filePath = ws.resolveWrite(path.join(opts.outputDir, `${name}.tsx`));
    content = tiledTsx(c, `${name}.png`);
    marker = "<!-- pixgen -->";
    content = content.replace("<tileset ", "<!-- pixgen -->\n<tileset ");
  } else if (opts.format === "godot") {
    filePath = ws.resolveWrite(path.join(opts.outputDir, `${name}.tres`));
    const project = await checkGodotProject(path.dirname(pngPath));
    const root = project.projectRoot ?? ws.root ?? path.dirname(pngPath);
    if (!project.found)
      warnings.push(
        `No project.godot found above ${opts.outputDir}; res:// paths assume the Pixgen root is the project.`
      );
    else if (!project.isNearest)
      warnings.push("Set the project's Default Texture Filter to Nearest, or the tiles will look blurry.");
    content = godotTileSet(c, `res://${projectPath(root, pngPath)}`);
    marker = GODOT_MARKER;
  } else {
    filePath = ws.resolveWrite(path.join(opts.outputDir, `${name}.tilesource`));
    const project = await checkDefoldGameProject(path.dirname(pngPath));
    const root = project.projectRoot ?? ws.root ?? path.dirname(pngPath);
    if (!project.found)
      warnings.push(
        `No game.project found above ${opts.outputDir}; the image path assumes the Pixgen root is the project.`
      );
    else if (project.warning) warnings.push(project.warning);
    content = defoldTilesource(c, `/${projectPath(root, pngPath)}`);
    marker = TILESOURCE_MARKER;
  }
  const written = await ownedOrMissing(filePath, marker);
  if (written) await ws.writeFile(filePath, content);
  else warnings.push(`Kept the existing ${ws.display(filePath)}: Pixgen didn't write it, so it won't overwrite it.`);
  return { pngPath, filePath, written, warnings };
}
