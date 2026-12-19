// An autotiling grass-island tileset drawn through Pixgen's MCP tools: five 16x16 pieces become a 47-tile blob set,
// previewed as a random map and exported for Tiled, Godot 4 and Defold.
// Run from the repository root with: npm run example:tileset
import * as fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = fileURLToPath(new URL(".", import.meta.url));
const server = fileURLToPath(new URL("../../dist/index.js", import.meta.url));

// Sweetie 16: 1 outline, 6 light green, 7 green, 8 dark teal (cliff)
const OUTLINE = 1;
const LIGHT = 6;
const GRASS = 7;
const CLIFF = 8;

// The same grass texture in every piece, so tiles built from different pieces still line up
const TEXTURE = [
  [4, 4],
  [5, 4],
  [11, 3],
  [7, 8],
  [12, 9],
  [13, 9],
  [3, 10],
  [9, 5],
];
const grass = [
  { op: "rect", x: 0, y: 0, width: 16, height: 16, color: GRASS },
  { op: "pixels", pixels: TEXTURE.map(([x, y]) => [x, y, LIGHT]) },
];

// The five pieces generate_autotile needs, in order: single, horizontal, vertical, fill, inner
const PIECES = [
  // 0 single: an island on its own, rounded, with a cliff along the bottom
  {
    steps: [
      { op: "rounded_rect", x: 0, y: 0, width: 16, height: 16, radius: 4, color: GRASS },
      { op: "pixels", pixels: TEXTURE.map(([x, y]) => [x, y, LIGHT]) },
    ],
    masked: [
      { steps: [{ op: "rect", x: 0, y: 12, width: 16, height: 4, color: CLIFF }], mask: { colors: [GRASS, LIGHT] } },
    ],
    last: [{ op: "rounded_rect", x: 0, y: 0, width: 16, height: 16, radius: 4, color: OUTLINE, filled: false }],
  },
  // 1 horizontal: land continues left and right; edge on top, cliff below
  {
    steps: [
      ...grass,
      { op: "rect", x: 0, y: 12, width: 16, height: 3, color: CLIFF },
      { op: "line", x1: 0, y1: 0, x2: 15, y2: 0, color: OUTLINE },
      { op: "line", x1: 0, y1: 15, x2: 15, y2: 15, color: OUTLINE },
    ],
  },
  // 2 vertical: land continues up and down; edges left and right
  {
    steps: [
      ...grass,
      { op: "line", x1: 0, y1: 0, x2: 0, y2: 15, color: OUTLINE },
      { op: "line", x1: 15, y1: 0, x2: 15, y2: 15, color: OUTLINE },
    ],
  },
  // 3 fill: land all around
  { steps: grass },
  // 4 inner: land all around except the diagonals; the cliff turns the corner at the bottom
  {
    steps: [
      ...grass,
      {
        op: "pixels",
        pixels: [
          [0, 0, OUTLINE],
          [15, 0, OUTLINE],
          [0, 15, OUTLINE],
          [15, 15, OUTLINE],
        ],
      },
      { op: "rect", x: 0, y: 12, width: 1, height: 3, color: CLIFF },
      { op: "rect", x: 15, y: 12, width: 1, height: 3, color: CLIFF },
    ],
  },
];

const client = new Client({ name: "tileset-example", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({ command: process.execPath, args: [server, "--root", dir], stderr: "inherit" })
);

async function call(tool, args) {
  const result = await client.callTool({ name: tool, arguments: args });
  const message = result.content
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("\n");
  if (result.isError) throw new Error(`${tool}: ${message}`);
  return message;
}

try {
  await fs.mkdir(`${dir}/sprites`, { recursive: true });
  const SRC = "sprites/pieces.pxdef.json";
  const SET = "sprites/island.pxdef.json";
  await call("create_tileset", {
    path: SRC,
    tileWidth: 16,
    tileHeight: 16,
    columns: 5,
    rows: 1,
    palettePreset: "sweetie16",
    overwrite: true,
  });
  for (const [tile, piece] of PIECES.entries()) {
    await call("draw", { path: SRC, tile, steps: piece.steps });
    for (const extra of piece.masked ?? []) await call("draw", { path: SRC, tile, ...extra });
    if (piece.last) await call("draw", { path: SRC, tile, steps: piece.last });
  }
  await call("export_png", { path: SRC, outputDir: ".", spriteName: "pieces" });

  console.log(
    await call("generate_autotile", { path: SRC, outPath: SET, type: "blob47", name: "grass", overwrite: true })
  );
  console.log(
    await call("preview_tiling", {
      path: SET,
      mapWidth: 20,
      mapHeight: 12,
      seed: 7,
      scale: 2,
      background: "#41A6F6",
      outPath: "map.png",
    })
  );
  for (const format of ["tiled", "godot", "defold"]) {
    console.log(await call("export_tileset", { path: SET, outputDir: `out/${format}`, format, name: "island" }));
  }
} finally {
  await client.close();
}
