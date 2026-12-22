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
const WATER_BG = "#1D5E8C";

// Hue-shifted coastal palette: cool teal shadows, warm sunlit yellow-green highlights,
// terracotta-umber cliffs, and layered turquoise surf transitioning into deep ocean.
const PALETTE = [
  "#00000000", // 0 transparent (ocean background #1D5E8C)
  "#17242E", // 1 deep coastal outline
  "#2674A3", // 2 coastal drop-off blue
  "#339CC2", // 3 shallow turquoise water
  "#7ADBF0", // 4 surf ripple tint
  "#EAF9FC", // 5 sea foam crest
  "#215D43", // 6 deep grass shadow (cool teal-green)
  "#30824E", // 7 grass dark
  "#4AA855", // 8 grass mid
  "#77CE5E", // 9 grass light
  "#B6E875", // 10 grass highlight (warm lime)
  "#422B22", // 11 cliff deep crevice
  "#664331", // 12 cliff earth shadow
  "#8F6042", // 13 cliff earth mid
  "#B88358", // 14 cliff earth light
  "#D9AB77", // 15 cliff sunlit edge
  "#5D6E7A", // 16 pebble dark
  "#9BAAB5", // 17 pebble light
  "#FFF2CC", // 18 daisy petal
  "#F0A93E", // 19 flower gold center
  "#E05E5E", // 20 poppy red petal
  "#9C2E3E", // 21 poppy shadow
];

const OUTLINE = 1;
const WATER_MID = 2;
const SHALLOW = 3;
const SURF = 4;
const FOAM = 5;
const GRASS_SHADOW = 6;
const GRASS_DARK = 7;
const GRASS_MID = 8;
const GRASS_LIGHT = 9;
const GRASS_HI = 10;
const CLIFF_CREVICE = 11;
const CLIFF_DARK = 12;
const CLIFF_MID = 13;
const CLIFF_LIGHT = 14;
const CLIFF_HI = 15;
const PEBBLE_DARK = 16;
const PEBBLE_LIGHT = 17;
const FLOWER_WHITE = 18;
const FLOWER_GOLD = 19;
const FLOWER_RED = 20;
const FLOWER_RED_SH = 21;

// Deterministic hash for natural clustered grass variation
function hash(x, y) {
  let h = (x * 374761393 + y * 668265263) ^ 0x5bd1e995;
  h = ((h ^ (h >>> 13)) * 1274126177) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

// Soft velvety meadow grass that blends seamlessly across tiles without a visible grid
function baseGrassColor(x, y) {
  const h = hash(x, y) % 100;
  // Subtle micro-texture mostly in GRASS_MID so tile seams disappear completely
  if (h < 7) return GRASS_DARK;
  if (h > 93) return GRASS_LIGHT;
  return GRASS_MID;
}

function makeGrid() {
  return Array.from({ length: T }, () => Array(T).fill(0));
}

function set(g, x, y, c) {
  if (x >= 0 && x < T && y >= 0 && y < T) g[y][x] = c;
}

const isGrass = (c) => c >= GRASS_SHADOW && c <= GRASS_HI;

// Tiny grass tufts placed lightly so islands feel lush without loud repetition
const GRASS_TUFTS = [
  [8, 12],
  [23, 10],
];

// Gentle single wildflowers placed only on distinct pieces (never stamped onto every fill tile)
const SINGLE_FLOWERS = [
  { x: 11, y: 12, petal: FLOWER_WHITE, center: FLOWER_GOLD, shadow: GRASS_DARK },
  { x: 22, y: 14, petal: FLOWER_RED, center: FLOWER_GOLD, shadow: FLOWER_RED_SH },
];

const PEBBLES = [[18, 15]];

function stampInteriorDetails(g, withFlowers = false) {
  for (const [tx, ty] of GRASS_TUFTS) {
    if (isGrass(g[ty]?.[tx]) && isGrass(g[ty + 1]?.[tx])) {
      set(g, tx, ty, GRASS_LIGHT);
      set(g, tx - 1, ty + 1, GRASS_DARK);
      set(g, tx, ty + 1, GRASS_MID);
      set(g, tx + 1, ty + 1, GRASS_DARK);
    }
  }
  if (withFlowers) {
    for (const f of SINGLE_FLOWERS) {
      if (isGrass(g[f.y]?.[f.x]) && isGrass(g[f.y + 1]?.[f.x])) {
        set(g, f.x, f.y, f.center);
        set(g, f.x - 1, f.y, f.petal);
        set(g, f.x + 1, f.y, f.petal);
        set(g, f.x, f.y - 1, f.petal);
        set(g, f.x, f.y + 1, f.shadow ?? f.petal);
        set(g, f.x, f.y + 2, GRASS_SHADOW);
      }
    }
  }
  for (const [px, py] of PEBBLES) {
    if (withFlowers && isGrass(g[py]?.[px]) && isGrass(g[py + 1]?.[px + 1])) {
      set(g, px, py, PEBBLE_LIGHT);
      set(g, px + 1, py, PEBBLE_LIGHT);
      set(g, px + 2, py, PEBBLE_DARK);
      set(g, px, py + 1, PEBBLE_DARK);
      set(g, px + 1, py + 1, PEBBLE_DARK);
      set(g, px + 1, py + 2, GRASS_SHADOW);
    }
  }
}

// Scalloped hanging grass lip along x (repeats cleanly across tile width)
function overhangY(x) {
  const wave = [20, 21, 21, 22, 22, 21, 20, 20, 21, 22, 22, 21, 20, 20, 21, 21];
  return wave[x % wave.length];
}

// Stratified rocky/earthy cliff color at (x, y) below the overhanging turf
function cliffColor(x, y, lipY) {
  const dy = y - lipY;
  if (dy === 1) return CLIFF_CREVICE; // cast shadow right under the turf lip
  if (y === 28) return CLIFF_CREVICE; // wet waterline under-edge

  // Vertical rock fissures spaced regularly so adjacent tiles connect naturally
  const fissure = (x === 6 || x === 22) && dy >= 2 && dy <= 6;
  const fissure2 = x === 14 && dy >= 3 && dy <= 6;
  const fissure3 = x === 29 && dy >= 2 && dy <= 4;
  if (fissure || fissure2 || fissure3) return CLIFF_CREVICE;

  // Embedded rounded stone pebbles along the cliff strata
  if ((x === 9 && y === 24) || (x === 25 && y === 24)) return PEBBLE_LIGHT;
  if ((x === 10 && y === 24) || (x === 26 && y === 24)) return PEBBLE_DARK;

  // Horizontal sunlit top band, mid earth, and cool damp lower edge
  if (dy === 2) return hash(x, y) % 4 === 0 ? CLIFF_LIGHT : CLIFF_HI;
  if (dy === 3) return (x + y) % 5 === 0 ? CLIFF_MID : CLIFF_LIGHT;
  if (dy >= 6) return CLIFF_DARK;
  return hash(x, y) % 6 === 0 ? CLIFF_DARK : CLIFF_MID;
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

// Add crisp 1px dark coastal outline + layered turquoise surf & sea foam rings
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
        // Bright crisp sea foam strongest along the southern shoreline and broken along other rims
        const bottomWave = y >= 29 && x % 4 !== 0;
        const speckle = (x + y * 2) % 6 === 0;
        if (bottomWave || speckle) set(g, x, y, FOAM);
        else set(g, x, y, SURF);
      } else if (d <= 2.65) {
        set(g, x, y, SHALLOW);
      } else if (d <= 3.15) {
        set(g, x, y, WATER_MID);
      }
    }
  }
  return land;
}

// Piece 0: single (lone rounded island with lush overhang, cliff, and layered surf)
function buildSingle() {
  const g = makeGrid();
  const mask = (x, y) => isInsideRounded(x, y, 3, 3, 8);
  const land = addShoreline(g, mask);
  for (let y = 0; y < T; y++) {
    for (let x = 0; x < T; x++) {
      if (!land[y][x]) continue;
      const lipY = Math.min(overhangY(x) - 1, 20);
      if (y > lipY) {
        set(g, x, y, cliffColor(x, y, lipY));
      } else if (y === lipY) {
        set(g, x, y, GRASS_SHADOW);
      } else if (y === lipY - 1) {
        set(g, x, y, hash(x, y) % 3 === 0 ? GRASS_MID : GRASS_DARK);
      } else {
        let c = baseGrassColor(x, y);
        // Sunlit top-left rim, cool shadow right edge
        if (y === 3 || !land[y - 1]?.[x]) c = GRASS_HI;
        else if (y === 4 || !land[y - 2]?.[x]) c = GRASS_LIGHT;
        else if (!land[y][x - 1]) c = GRASS_LIGHT;
        else if (!land[y][x + 1]) c = GRASS_DARK;
        set(g, x, y, c);
      }
    }
  }
  stampInteriorDetails(g, true);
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
        set(g, x, y, hash(x, y) % 3 === 0 ? GRASS_MID : GRASS_DARK);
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
      if (x === 3) c = GRASS_HI;
      else if (x === 4) c = GRASS_LIGHT;
      else if (x === 28) c = GRASS_SHADOW;
      else if (x === 27) c = GRASS_DARK;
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
    const corners = [
      [0, 0],
      [T - 1, 0],
      [0, T - 1],
      [T - 1, T - 1],
    ];
    for (const [cx, cy] of corners) {
      if (Math.hypot(x - cx, y - cy) < 3.6) return true;
    }
    return false;
  };
  const land = addShoreline(g, (x, y) => !cut(x, y));
  for (let y = 0; y < T; y++) {
    for (let x = 0; x < T; x++) {
      if (!land[y][x]) continue;
      let c = baseGrassColor(x, y);
      const dTL = Math.hypot(x, y);
      const dTR = Math.hypot(T - 1 - x, y);
      const dBL = Math.hypot(x, T - 1 - y);
      const dBR = Math.hypot(T - 1 - x, T - 1 - y);
      if (dTL < 5.2 || dTR < 5.2) c = GRASS_LIGHT;
      if (dBL < 5.4 || dBR < 5.4) {
        c = y >= 27 ? CLIFF_DARK : GRASS_SHADOW;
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
      mapWidth: 14,
      mapHeight: 9,
      seed: 4,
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
