// A detailed 32x32 autotiling coastal grass-island tileset drawn through Pixgen's MCP tools:
// five 32x32 pieces (laid out 3x2) become a 16-tile edge set (4x4 = 128x128) with layered grass
// tufts, wildflowers, pebbles, scalloped overhanging turf, earthy cliff faces with cracks, and
// shallow-water foam edges. Previewed as a random map and exported for Tiled, Godot 4 and Defold.
// Run from the repository root with: npm run example:tileset
import * as fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = fileURLToPath(new URL(".", import.meta.url));
const server = fileURLToPath(new URL("../../dist/index.js", import.meta.url));

const T = 32; // tile size
const WATER_BG = "#2F7FB8";

const PALETTE = [
  "#00000000", // 0 transparent (ocean background #2F7FB8)
  "#18262E", // 1 deep outline
  "#3898C4", // 2 shallow water halo
  "#7CD6E8", // 3 coastal surf tint
  "#E3F7FA", // 4 sea foam crest
  "#266B47", // 5 deep grass shadow
  "#3A8E52", // 6 grass dark
  "#53B05B", // 7 grass mid
  "#7ED167", // 8 grass light
  "#B5E87E", // 9 grass highlight
  "#4A3528", // 10 cliff dark crevice
  "#6E4F3A", // 11 cliff earth shadow
  "#966B4C", // 12 cliff earth mid
  "#B98963", // 13 cliff earth light
  "#6E7B82", // 14 pebble dark
  "#9EAAB0", // 15 pebble light
  "#F5E9B8", // 16 pale wildflower
  "#F0A948", // 17 flower center
];

const OUTLINE = 1;
const SHALLOW = 2;
const SURF = 3;
const FOAM = 4;
const GRASS_SHADOW = 5;
const GRASS_DARK = 6;
const GRASS_MID = 7;
const GRASS_LIGHT = 8;
const GRASS_HI = 9;
const CLIFF_CREVICE = 10;
const CLIFF_DARK = 11;
const CLIFF_MID = 12;
const CLIFF_LIGHT = 13;
const PEBBLE_DARK = 14;
const PEBBLE_LIGHT = 15;
const FLOWER_WHITE = 16;
const FLOWER_GOLD = 17;

// Deterministic hash for seamless micro-texture
function hash(x, y) {
  let h = (x * 374761393 + y * 668265263) ^ 0x5bd1e995;
  h = ((h ^ (h >>> 13)) * 1274126177) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

// Shared velvety grass texture so adjacent tiles blend seamlessly with no visible grid
function baseGrassColor(x, y) {
  const h = hash(x, y) % 100;
  // Subtle micro-blades and gentle tonal breakup without bold repeating blotches
  if (h < 10) return GRASS_DARK;
  if (h > 90) return GRASS_LIGHT;
  return GRASS_MID;
}

function makeGrid() {
  return Array.from({ length: T }, () => Array(T).fill(0));
}

function set(g, x, y, c) {
  if (x >= 0 && x < T && y >= 0 && y < T) g[y][x] = c;
}

// Small decorative details placed safely inside the interior so they never collide with edges
const GRASS_TUFTS = [
  [6, 11],
  [23, 9],
  [12, 18],
  [25, 16],
];

const FLOWERS = [{ x: 16, y: 12, petal: FLOWER_WHITE, center: FLOWER_GOLD }];

const PEBBLES = [[20, 16]];

function stampInteriorDetails(g) {
  for (const [tx, ty] of GRASS_TUFTS) {
    if (g[ty]?.[tx] >= GRASS_SHADOW && g[ty]?.[tx] <= GRASS_HI) {
      set(g, tx, ty, GRASS_HI);
      set(g, tx - 1, ty + 1, GRASS_LIGHT);
      set(g, tx + 1, ty + 1, GRASS_DARK);
      set(g, tx, ty + 1, GRASS_LIGHT);
    }
  }
  for (const f of FLOWERS) {
    if (g[f.y]?.[f.x] >= GRASS_SHADOW && g[f.y]?.[f.x] <= GRASS_HI) {
      set(g, f.x, f.y, f.center);
      set(g, f.x - 1, f.y, f.petal);
      set(g, f.x + 1, f.y, f.petal);
      set(g, f.x, f.y - 1, f.petal);
      set(g, f.x, f.y + 1, f.petal);
      set(g, f.x, f.y + 2, GRASS_DARK);
    }
  }
  for (const [px, py] of PEBBLES) {
    if (g[py]?.[px] >= GRASS_SHADOW && g[py]?.[px] <= GRASS_HI) {
      set(g, px, py, PEBBLE_LIGHT);
      set(g, px + 1, py, PEBBLE_LIGHT);
      set(g, px, py + 1, PEBBLE_DARK);
      set(g, px + 1, py + 1, PEBBLE_DARK);
    }
  }
}

// Scalloped overhang depth along x (repeats cleanly across tile width)
function overhangY(x) {
  const wave = [22, 22, 23, 23, 22, 21, 21, 22, 22, 23, 23, 22, 22, 21, 22, 22];
  return wave[x % wave.length];
}

// Layered rocky/earthy cliff color at (x, y) below the grass overhang
function cliffColor(x, y, lipY) {
  const dy = y - lipY;
  if (dy === 1) return CLIFF_CREVICE;
  if (y === 29) return CLIFF_CREVICE;
  // Vertical rock fissures spaced regularly so tiles tile horizontally
  const fissure = (x === 7 || x === 23) && dy >= 2 && dy <= 5;
  const fissure2 = x === 15 && dy >= 3 && dy <= 6;
  if (fissure || fissure2) return CLIFF_CREVICE;

  // Scattered cliff pebbles
  if ((x === 10 && y === 26) || (x === 26 && y === 25)) return PEBBLE_LIGHT;
  if ((x === 11 && y === 26) || (x === 27 && y === 25)) return PEBBLE_DARK;

  if (dy === 2) return (x + y) % 5 === 0 ? CLIFF_MID : CLIFF_LIGHT;
  if (dy >= 5) return CLIFF_DARK;
  return hash(x, y) % 7 === 0 ? CLIFF_DARK : CLIFF_MID;
}

// Signed distance to a rounded rectangle inside [pad..T-1-pad]
function isInsideRounded(x, y, padX, padY, r) {
  const minX = padX;
  const maxX = T - 1 - padX;
  const minY = padY;
  const maxY = T - 1 - padY;
  if (x < minX || x > maxX || y < minY || y > maxY) return false;
  const cx = x < minX + r ? minX + r : Math.min(x, maxX - r);
  const cy = y < minY + r ? minY + r : Math.min(y, maxY - r);
  return (x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r + 0.35;
}

// Add crisp 1px dark outline + subtle surf/foam halo around land pixels
function addShoreline(g, maskFn) {
  const land = Array.from({ length: T }, (_, y) => Array.from({ length: T }, (_, x) => maskFn(x, y)));
  const dist = (x, y) => {
    let best = 99;
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && nx < T && ny >= 0 && ny < T && land[ny][nx]) {
          const d = Math.hypot(dx, dy);
          if (d < best) best = d;
        }
      }
    }
    return best;
  };
  for (let y = 0; y < T; y++) {
    for (let x = 0; x < T; x++) {
      if (land[y][x]) continue;
      const d = dist(x, y);
      if (d <= 1.01) {
        set(g, x, y, OUTLINE);
      } else if (d <= 1.95) {
        // Crisp sea foam crest strongest along the bottom edge
        if (y >= 29 || (x + y) % 5 === 0) set(g, x, y, FOAM);
        else set(g, x, y, SURF);
      } else if (d <= 2.75) {
        set(g, x, y, SHALLOW);
      }
    }
  }
  return land;
}

// Piece 0: single (lone rounded island with overhang, cliff, and water foam)
function buildSingle() {
  const g = makeGrid();
  const mask = (x, y) => isInsideRounded(x, y, 3, 3, 7);
  const land = addShoreline(g, mask);
  for (let y = 0; y < T; y++) {
    for (let x = 0; x < T; x++) {
      if (!land[y][x]) continue;
      const lipY = Math.min(overhangY(x) - 1, 22);
      if (y > lipY) {
        set(g, x, y, cliffColor(x, y, lipY));
      } else if (y === lipY) {
        set(g, x, y, GRASS_SHADOW);
      } else if (y === lipY - 1) {
        set(g, x, y, GRASS_DARK);
      } else {
        let c = baseGrassColor(x, y);
        // Sunlit top rim
        if (y === 3 || !land[y - 1]?.[x]) c = GRASS_HI;
        else if (y === 4 || !land[y - 2]?.[x]) c = GRASS_LIGHT;
        else if (!land[y][x - 1] || !land[y][x + 1]) c = GRASS_DARK;
        set(g, x, y, c);
      }
    }
  }
  stampInteriorDetails(g);
  return g;
}

// Piece 1: horizontal strip (connects left & right; shoreline top, cliff & foam bottom)
function buildHorizontal() {
  const g = makeGrid();
  const mask = (_x, y) => y >= 3 && y <= 28;
  const land = addShoreline(g, mask);
  for (let y = 0; y < T; y++) {
    for (let x = 0; x < T; x++) {
      if (!land[y][x]) continue;
      const lipY = overhangY(x);
      if (y > lipY) {
        set(g, x, y, cliffColor(x, y, lipY));
      } else if (y === lipY) {
        set(g, x, y, GRASS_SHADOW);
      } else if (y === lipY - 1) {
        set(g, x, y, GRASS_DARK);
      } else {
        let c = baseGrassColor(x, y);
        if (y === 3) c = GRASS_HI;
        else if (y === 4) c = GRASS_LIGHT;
        else if (y === 5 && hash(x, y) % 3 === 0) c = GRASS_LIGHT;
        set(g, x, y, c);
      }
    }
  }
  stampInteriorDetails(g);
  return g;
}

// Piece 2: vertical strip (connects up & down; shoreline left & right)
function buildVertical() {
  const g = makeGrid();
  const mask = (x, _y) => x >= 3 && x <= 28;
  const land = addShoreline(g, mask);
  for (let y = 0; y < T; y++) {
    for (let x = 0; x < T; x++) {
      if (!land[y][x]) continue;
      let c = baseGrassColor(x, y);
      if (x === 3) c = GRASS_LIGHT;
      else if (x === 28) c = GRASS_DARK;
      else if (x === 27 && hash(x, y) % 3 === 0) c = GRASS_DARK;
      set(g, x, y, c);
    }
  }
  stampInteriorDetails(g);
  return g;
}

// Piece 3: fill (surrounded on all sides by land)
function buildFill() {
  const g = makeGrid();
  for (let y = 0; y < T; y++) {
    for (let x = 0; x < T; x++) {
      set(g, x, y, baseGrassColor(x, y));
    }
  }
  stampInteriorDetails(g);
  return g;
}

// Piece 4: inner (land on all sides except concave diagonal water corners)
function buildInner() {
  const g = makeGrid();
  const cut = (x, y) => {
    // Carve smooth concave water pockets at all 4 corners
    const corners = [
      [0, 0],
      [T - 1, 0],
      [0, T - 1],
      [T - 1, T - 1],
    ];
    for (const [cx, cy] of corners) {
      if (Math.hypot(x - cx, y - cy) < 3.4) return true;
    }
    return false;
  };
  const land = addShoreline(g, (x, y) => !cut(x, y));
  for (let y = 0; y < T; y++) {
    for (let x = 0; x < T; x++) {
      if (!land[y][x]) continue;
      let c = baseGrassColor(x, y);
      // Add subtle grass shadow & highlight around inner corners
      const dTL = Math.hypot(x, y);
      const dTR = Math.hypot(T - 1 - x, y);
      const dBL = Math.hypot(x, T - 1 - y);
      const dBR = Math.hypot(T - 1 - x, T - 1 - y);
      if (dTL < 5.0 || dTR < 5.0) c = GRASS_LIGHT;
      if (dBL < 5.0 || dBR < 5.0) {
        c = y >= 28 ? CLIFF_DARK : GRASS_SHADOW;
      }
      set(g, x, y, c);
    }
  }
  stampInteriorDetails(g);
  return g;
}

function gridToPixels(g) {
  const pixels = [];
  for (let y = 0; y < T; y++) {
    for (let x = 0; x < T; x++) {
      const c = g[y][x];
      if (c !== 0) pixels.push([x, y, c]);
    }
  }
  return pixels;
}

const PIECES = [buildSingle(), buildHorizontal(), buildVertical(), buildFill(), buildInner()];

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
    tileWidth: T,
    tileHeight: T,
    columns: 3,
    rows: 2,
    palette: PALETTE,
    overwrite: true,
  });
  for (const [tile, piece] of PIECES.entries()) {
    await call("draw", { path: SRC, tile, steps: [{ op: "pixels", pixels: gridToPixels(piece) }] });
  }
  await call("export_png", { path: SRC, outputDir: ".", spriteName: "pieces" });

  console.log(
    await call("generate_autotile", {
      path: SRC,
      outPath: SET,
      type: "edge16",
      name: "grass",
      columns: 4,
      overwrite: true,
    })
  );
  console.log(
    await call("preview_tiling", {
      path: SET,
      mapWidth: 20,
      mapHeight: 12,
      seed: 7,
      scale: 1,
      background: WATER_BG,
      outPath: "map.png",
    })
  );
  for (const format of ["tiled", "godot", "defold"]) {
    console.log(await call("export_tileset", { path: SET, outputDir: `out/${format}`, format, name: "island" }));
  }
} finally {
  await client.close();
}
