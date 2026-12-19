// Tilesets: the grid, drawing into a tile, autotile generation, previews and the Tiled, Godot and Defold exports.
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { PNG } from "pngjs";

import { createPixgenServer } from "../dist/server.js";
import { parseSprite } from "../dist/sprite.js";
import { autotileMap, cellMask, normalizeMask, randomTerrain, terrainMasks } from "../dist/tileset.js";
import { Workspace } from "../dist/workspace.js";

async function session(run) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-tiles-")));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "tiles-test", version: "1.0.0" });
  await Promise.all([createPixgenServer(new Workspace({ root })).connect(serverSide), client.connect(clientSide)]);
  const raw = (name, args) => client.callTool({ name, arguments: args });
  const call = async (name, args) => {
    const r = await raw(name, args);
    assert.ok(!r.isError, `${name}: ${r.content?.[0]?.text}`);
    return r;
  };
  const fail = async (name, args) => {
    const r = await raw(name, args);
    assert.ok(r.isError, `${name} should fail`);
    return r.content[0].text;
  };
  const read = (rel) => fs.readFile(path.join(root, rel), "utf8");
  try {
    await run({ root, call, fail, read });
  } finally {
    await client.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

/** Five 4x4 pieces: each one a different solid colour, so a tile's quarters show which piece they came from. */
async function pieces(call, size = 4) {
  await call("create_tileset", {
    path: "t.pxdef.json",
    tileWidth: size,
    tileHeight: size,
    columns: 5,
    rows: 1,
    palettePreset: "pico8",
  });
  for (let tile = 0; tile < 5; tile++) {
    await call("draw", {
      path: "t.pxdef.json",
      tile,
      steps: [{ op: "rect", x: 0, y: 0, width: size, height: size, color: tile + 8 }],
    });
  }
}

describe("Tilesets", () => {
  it("draws into one tile with tile-relative coordinates, and saves as version 2", () =>
    session(async ({ call, read }) => {
      await pieces(call);
      const f = JSON.parse(await read("t.pxdef.json"));
      assert.equal(f.version, 2);
      assert.deepEqual(f.tileset, { tileWidth: 4, tileHeight: 4 });
      assert.equal(f.frames[0].rows[0], "88889999AAAABBBBCCCC");
      assert.deepEqual(parseSprite(await read("t.pxdef.json")).tileset, { tileWidth: 4, tileHeight: 4 });
    }));

  it("has the right number of tiles for each terrain type", () => {
    assert.equal(terrainMasks("blob47").length, 47);
    assert.equal(terrainMasks("edge16").length, 16);
    assert.equal(terrainMasks("corner16").length, 16);
    assert.equal(normalizeMask(0b11111111, "blob47"), 255);
    assert.equal(normalizeMask(0b00000010, "blob47"), 0, "a corner without both sides doesn't count");
  });

  it("builds every autotile from the right pieces", () =>
    session(async ({ call, read }) => {
      await pieces(call);
      await call("generate_autotile", { path: "t.pxdef.json", outPath: "blob.pxdef.json" });
      const c = parseSprite(await read("blob.pxdef.json"));
      const { masks } = c.tileset.terrain;
      const quarterColor = (tile, qx, qy) => {
        const cols = c.width / 4;
        return c.pixels[Math.floor(tile / cols) * 4 + qy * 2][(tile % cols) * 4 + qx * 2];
      };
      // piece colours: single 8, horizontal 9, vertical 10, fill 11, inner 12
      const isolated = masks.indexOf(0);
      assert.deepEqual([quarterColor(isolated, 0, 0), quarterColor(isolated, 1, 1)], [8, 8]);
      const full = masks.indexOf(255);
      assert.equal(quarterColor(full, 0, 0), 11);
      const sides = masks.indexOf(1 | 4 | 16 | 64); // all four sides, no corners
      assert.equal(quarterColor(sides, 1, 0), 12, "a missing corner is an inner corner");
      const strip = masks.indexOf(4 | 64); // left and right
      assert.equal(quarterColor(strip, 0, 0), 9);
    }));

  it("lays a random map out with the tiles that match each cell's neighbours", () => {
    const cells = randomTerrain(12, 8, 7);
    assert.ok(cells.flat().some(Boolean) && !cells.flat().every(Boolean));
    assert.deepEqual(randomTerrain(12, 8, 7), cells, "the same seed gives the same map");
    const masks = terrainMasks("blob47");
    const c = {
      name: "s",
      width: 4,
      height: 4,
      tileset: { tileWidth: 1, tileHeight: 1, terrain: { type: "blob47", name: "x", masks } },
    };
    const grid = autotileMap(c, cells);
    cells.forEach((row, y) => {
      row.forEach((on, x) => {
        if (!on) assert.equal(grid[y][x], -1);
        else assert.equal(masks[grid[y][x]], normalizeMask(cellMask(cells, x, y), "blob47"));
      });
    });
  });

  it("previews seams and maps, and explains limits", () =>
    session(async ({ call, fail }) => {
      await pieces(call);
      const rep = await call("preview_tiling", { path: "t.pxdef.json", tile: 3, scale: 1 });
      assert.equal(PNG.sync.read(Buffer.from(rep.content[0].data, "base64")).width, 12);
      await call("generate_autotile", { path: "t.pxdef.json", outPath: "c.pxdef.json", type: "corner16" });
      const map = await call("preview_tiling", { path: "c.pxdef.json", mapWidth: 6, mapHeight: 4, scale: 1 });
      assert.equal(PNG.sync.read(Buffer.from(map.content[0].data, "base64")).width, 24);
      assert.match(map.content[1].text, /corner16/);
      const saved = await call("preview_tiling", { path: "c.pxdef.json", scale: 1, outPath: "out/map.png" });
      assert.match(saved.content[1].text, /Saved out\/map\.png/);
      assert.match(await fail("preview_tiling", { path: "c.pxdef.json", outPath: "map.gif" }), /must end in \.png/);

      assert.match(
        await fail("draw", { path: "t.pxdef.json", tile: 5, steps: [{ op: "clear" }] }),
        /tile 5 doesn't exist/
      );
      await call("create_tileset", { path: "big.pxdef.json", tileWidth: 32, tileHeight: 32, columns: 4, rows: 2 });
      assert.match(
        await fail("generate_autotile", { path: "big.pxdef.json", outPath: "x.pxdef.json" }),
        /canvas limit/
      );
      await call("create_sprite", { path: "plain.pxdef.json", width: 4, height: 4 });
      assert.match(
        await fail("generate_autotile", { path: "plain.pxdef.json", outPath: "y.pxdef.json" }),
        /isn't a tileset/
      );
    }));

  it("exports Tiled, Godot and Defold tilesets with terrain", () =>
    session(async ({ root, call, read }) => {
      await pieces(call);
      await call("generate_autotile", { path: "t.pxdef.json", outPath: "grass.pxdef.json", name: "grass" });
      await fs.writeFile(
        path.join(root, "project.godot"),
        "[rendering]\ntextures/canvas_textures/default_texture_filter=0\n"
      );
      await fs.writeFile(
        path.join(root, "game.project"),
        "[graphics]\ndefault_texture_min_filter = nearest\ndefault_texture_mag_filter = nearest\n"
      );

      await call("export_tileset", { path: "grass.pxdef.json", outputDir: "out", format: "tiled" });
      const tsx = await read("out/grass.tsx");
      assert.match(tsx, /tilewidth="4" tileheight="4" tilecount="\d+" columns="\d+"/);
      assert.match(tsx, /<image source="grass.png"/);
      assert.match(tsx, /<wangset name="grass" type="mixed"/);
      assert.equal(tsx.match(/<wangtile /g).length, 47, "unused cells at the end get no terrain");
      assert.match(tsx, /wangid="1,1,1,1,1,1,1,1"/);

      await call("export_tileset", { path: "grass.pxdef.json", outputDir: "out", format: "godot" });
      const tres = await read("out/grass.tres");
      assert.match(tres, /path="res:\/\/out\/grass\.png"/);
      assert.match(tres, /terrain_set_0\/mode = 0/);
      assert.match(tres, /0:0\/0\/terrain = 0/);
      assert.match(tres, /terrains_peering_bit\/top_left_corner = 0/);

      const r = await call("export_tileset", { path: "grass.pxdef.json", outputDir: "out", format: "defold" });
      assert.doesNotMatch(r.content[0].text, /WARNING/);
      const ts = await read("out/grass.tilesource");
      assert.match(ts, /image: "\/out\/grass\.png"\ntile_width: 4\ntile_height: 4/);
    }));
});
