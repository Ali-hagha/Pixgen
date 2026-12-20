# Tileset: an autotiling coastal grass island

![A random map of grass islands in water](map.png)

A 16-tile "edge" autotile set at 32x32 per tile (fitting in a 4x4, 128x128 sheet) generated from five 32x32 pieces,
so a level editor or engine can pick the right tile for every shoreline and corner by itself.

| The five drawn pieces (3x2 grid) | The generated set (16 tiles, 4x4) |
|---|---|
| ![single, horizontal, vertical, fill and inner pieces](pieces.png) | ![16 tiles](out/tiled/island.png) |

## Rebuild it

From the repository root:

```bash
npm install
npm run example:tileset
```

[`build.mjs`](build.mjs) drives Pixgen over stdio MCP to:

1. Create a 3x2 tileset of 32x32 tiles with `create_tileset` using a custom 18-entry coastal palette (transparency
   plus 17 colours) and draw the five pieces with `draw` and `tile`: a lone rounded island, a horizontal strip, a
   vertical strip, plain meadow fill, and an inner-corner piece. Every piece shares the same velvety grass texture,
   tufts, wildflowers, and pebbles so assembled tiles blend seamlessly, topped with a sunlit rim and bordered by a
   scalloped overhanging lip, earthy rocky cliffs with fissures, and shallow turquoise water with sea foam.
2. Build the full 16-tile set with `generate_autotile` (`edge16`, `columns: 4`). Each tile is assembled from quarters
   of the pieces into a 128x128 sheet.
3. Check it with `preview_tiling`, which lays out a random 20x12 map on deep ocean blue (`#2F7FB8`) into
   [`map.png`](map.png).
4. Export it with `export_tileset` for [Tiled](out/tiled/island.tsx) (a Wang set), [Godot 4](out/godot/island.tres)
   (a TileSet with a terrain) and [Defold](out/defold/island.tilesource).

In Tiled, open the `.tsx`, then paint with the Terrain Brush. In Godot, assign the `.tres` to a TileMapLayer and paint
with the terrain.
