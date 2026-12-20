import { z } from "zod";
import { newCanvas } from "../sprite.js";
import {
  AUTOTILE_PIECES,
  autotileMap,
  buildAutotile,
  missingMasks,
  randomTerrain,
  renderRepeat,
  renderTileGrid,
  TERRAIN_TYPES,
  tileCount,
} from "../tileset.js";
import { exportTileset } from "../tileset-export.js";
import type { TerrainType } from "../types.js";
import type { ToolContext } from "./context.js";
import { ANN, defaultName, safe, text } from "./context.js";
import { int, pathArg } from "./schemas.js";

const PIECES = AUTOTILE_PIECES.map((p, i) => `${i} ${p}`).join(", ");

/** Tilesets: create_tileset, generate_autotile, preview_tiling, export_tileset. */
export function registerTilesetTools(ctx: ToolContext): void {
  const { server, ws, paletteFor, assertWritable, loadForExport } = ctx;

  server.registerTool(
    "create_tileset",
    {
      description: `Create a tileset sprite arranged as a columns x rows grid of tiles. Draw individual tiles with draw's tile option; for autotiles, draw pieces 0..4 (${PIECES}) and run generate_autotile. Won't overwrite an existing file unless overwrite is true.`,
      annotations: ANN.write,
      inputSchema: {
        path: pathArg,
        tileWidth: int().min(2).max(64).describe("Width of one tile in pixels"),
        tileHeight: int().min(2).max(64).describe("Height of one tile in pixels"),
        columns: int().min(1).max(64).describe("Tiles per row"),
        rows: int().min(1).max(64).describe("Number of tile rows"),
        palettePreset: z.string().optional().describe("Built-in preset key"),
        paletteProfile: z.string().optional().describe("Palette JSON file path"),
        palette: z.array(z.string()).optional().describe("Hex colour list (index 0 transparent)"),
        overwrite: z.boolean().optional().default(false).describe("Replace existing file"),
      },
    },
    safe(async (a) => {
      await assertWritable(a.path, a.overwrite);
      const pal = await paletteFor(a);
      const c = newCanvas(
        defaultName(a.path),
        a.tileWidth * a.columns,
        a.tileHeight * a.rows,
        pal.palette,
        pal.profile
      );
      c.tileset = { tileWidth: a.tileWidth, tileHeight: a.tileHeight };
      const abs = await ws.saveSprite(a.path, c);
      return text(
        `Created tileset ${ws.display(abs)}: ${a.columns}x${a.rows} tiles of ${a.tileWidth}x${a.tileHeight} (${c.width}x${c.height}), numbered row by row from 0.`
      );
    })
  );

  server.registerTool(
    "generate_autotile",
    {
      description: `Build a full autotile set from tiles 0..4 of a tileset (${PIECES}): blob47 (corners and sides), edge16 (sides) or corner16 (corners). Writes a new tileset whose tiles know their neighbours.`,
      annotations: ANN.write,
      inputSchema: {
        path: pathArg.describe("Tileset with the five pieces"),
        outPath: pathArg.describe("New tileset file to write"),
        type: z
          .enum(TERRAIN_TYPES as [TerrainType, ...TerrainType[]])
          .optional()
          .default("blob47"),
        name: z.string().min(1).optional().describe("Terrain name (default: the output file name)"),
        columns: int().min(1).max(64).optional(),
        overwrite: z.boolean().optional().default(false),
      },
    },
    safe(async (a) => {
      await assertWritable(a.outPath, a.overwrite);
      const src = await ws.loadSprite(a.path);
      const out = buildAutotile(src, a.type, a.name ?? defaultName(a.outPath), a.columns);
      const abs = await ws.saveSprite(a.outPath, out);
      return text(
        `Built ${out.tileset!.terrain!.masks.length} ${a.type} tiles into ${ws.display(abs)} (${out.width}x${out.height}). Check it with preview_tiling, then export_tileset.`
      );
    })
  );

  server.registerTool(
    "preview_tiling",
    {
      description:
        "Check tiles in use: a tile repeated 3x3 to show seams (any sprite works as one tile), or for an autotile set, a random map built from it.",
      annotations: ANN.writeIdempotent,
      inputSchema: {
        path: pathArg,
        tile: int().min(0).optional().describe("Tile to repeat; omit on an autotile set to see a random map"),
        mapWidth: int().min(2).max(48).optional().default(16).describe("Random map size in tiles"),
        mapHeight: int().min(2).max(48).optional().default(10),
        seed: int().min(0).optional().default(1),
        scale: int().min(1).max(16).optional().default(2),
        background: z.string().optional().describe('Hex colour or "checker" (default)'),
        outPath: z.string().optional().describe("Also save the image here (.png)"),
      },
    },
    safe(async (a) => {
      if (a.outPath && !/\.png$/i.test(a.outPath)) throw new Error("outPath must end in .png.");
      const c = await ws.loadSprite(a.path);
      const look = { scale: a.scale, background: a.background };
      let png: Buffer;
      let note: string;
      if (a.tile === undefined && c.tileset?.terrain) {
        const corner = c.tileset.terrain.type === "corner16";
        const cells = randomTerrain(a.mapWidth + (corner ? 1 : 0), a.mapHeight + (corner ? 1 : 0), a.seed);
        const grid = autotileMap(c, cells);
        png = renderTileGrid(c, grid, look);
        const missing = missingMasks(c);
        note = `Random ${a.mapWidth}x${a.mapHeight} map (seed ${a.seed}) from the ${c.tileset.terrain.type} set '${c.tileset.terrain.name}'.`;
        if (missing.length) note += ` WARNING: ${missing.length} tile(s) missing from the set.`;
      } else {
        png = renderRepeat(c, a.tile, 3, look);
        note = `${c.tileset ? `Tile ${a.tile ?? 0}` : `'${c.name}'`} repeated 3x3: look for seams where the copies meet.`;
      }
      if (a.outPath) note += ` Saved ${ws.display(await ws.writeFile(a.outPath, png))}.`;
      return {
        content: [
          { type: "image" as const, data: png.toString("base64"), mimeType: "image/png" },
          { type: "text" as const, text: note },
        ],
      };
    })
  );

  server.registerTool(
    "export_tileset",
    {
      description:
        "Export a tileset as <name>.png plus a Tiled .tsx, Godot 4 TileSet .tres or Defold .tilesource. Autotile sets carry their terrain (Tiled Wang set, Godot terrain).",
      annotations: ANN.writeIdempotent,
      inputSchema: {
        path: pathArg,
        outputDir: z.string().min(1),
        format: z.enum(["tiled", "godot", "defold"]),
        name: z.string().min(1).optional().describe("File name (default: the sprite name)"),
      },
    },
    safe(async (a) => {
      const c = await loadForExport(a.path);
      const r = await exportTileset(ws, c, { outputDir: a.outputDir, name: a.name ?? c.name, format: a.format });
      const lines = [
        `Exported tileset '${c.name}' (${tileCount(c)} tiles) for ${a.format}:`,
        `  PNG:  ${ws.display(r.pngPath)}`,
        `  File: ${ws.display(r.filePath)}${r.written ? "" : " (kept as it was)"}`,
        ...r.warnings.map((w) => `  WARNING: ${w}`),
      ];
      return text(lines.join("\n"));
    })
  );
}
