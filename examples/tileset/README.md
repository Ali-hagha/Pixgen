# Tileset: an autotiling grass island

![A random map of grass islands in water](map.png)

A 47-tile "blob" autotile set generated from five hand-drawn 16x16 pieces, so a level editor or engine can pick the
right tile for every edge and corner by itself.

| The five drawn pieces | The generated set |
|---|---|
| ![single, horizontal, vertical, fill and inner pieces](pieces.png) | ![47 tiles](out/tiled/island.png) |

## Rebuild it

From the repository root:

```bash
npm install
npm run example:tileset
```

[`build.mjs`](build.mjs) drives Pixgen over stdio MCP to:

1. Create a 5x1 tileset with `create_tileset` and draw the pieces with `draw` and `tile`: a lone island (rounded
   corners), a horizontal strip (top edge, cliff below), a vertical strip (side edges), plain grass, and grass with inner
   corners. Every piece uses the same grass texture, so tiles assembled from different pieces still line up. The
   island's cliff uses `draw`'s `mask` to colour only grass pixels.
2. Build the full set with `generate_autotile` (`blob47`). Each tile is assembled from quarters of the pieces.
3. Check it with `preview_tiling`, which lays out a random map ([`map.png`](map.png)).
4. Export it with `export_tileset` for [Tiled](out/tiled/island.tsx) (a Wang set), [Godot 4](out/godot/island.tres)
   (a TileSet with a terrain) and [Defold](out/defold/island.tilesource).

In Tiled, open the `.tsx`, then paint with the Terrain Brush. In Godot, assign the `.tres` to a TileMapLayer and paint
with the terrain.
