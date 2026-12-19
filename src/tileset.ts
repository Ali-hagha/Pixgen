import { PNG } from "pngjs";
import { assertImageSize } from "./limits.js";
import { parseHexColor } from "./palette.js";
import { CHECK_A, CHECK_B } from "./render.js";
import { MAX_CANVAS_SIZE, newCanvas } from "./sprite.js";
import type { CanvasState, RGBA, TerrainType, TilesetInfo } from "./types.js";

/**
 * Tilesets: a sprite that is a grid of equal tiles, row by row, and autotile terrain generated from five drawn pieces.
 *
 * Each generated tile is put together from quarter tiles. A quarter only depends on its two outer sides and the
 * corner between them, so five pieces cover every case:
 *   0 single      an island with no neighbours: outer corners
 *   1 horizontal  a strip with neighbours left and right: top and bottom edges
 *   2 vertical    a strip with neighbours above and below: left and right edges
 *   3 fill        surrounded on all sides: the middle
 *   4 inner       surrounded on all sides but not the corners: inner corners
 */

export const AUTOTILE_PIECES = ["single", "horizontal", "vertical", "fill", "inner"] as const;
export const TERRAIN_TYPES: readonly TerrainType[] = ["blob47", "edge16", "corner16"];

// Wang order bits (as in Tiled): top, top-right, right, bottom-right, bottom, bottom-left, left, top-left
export const T = 1;
export const TR = 2;
export const R = 4;
export const BR = 8;
export const B = 16;
export const BL = 32;
export const L = 64;
export const TL = 128;

export function parseTilesetInfo(raw: unknown, width: number, height: number): TilesetInfo {
  const t = raw as Partial<TilesetInfo>;
  const tw = t?.tileWidth;
  const th = t?.tileHeight;
  if (!Number.isInteger(tw) || !Number.isInteger(th) || tw! < 1 || th! < 1 || tw! > width || th! > height) {
    throw new Error(`tileset needs tileWidth and tileHeight from 1 to the canvas size (${width}x${height}).`);
  }
  const info: TilesetInfo = { tileWidth: tw!, tileHeight: th! };
  if (t.terrain !== undefined) {
    const { type, name, masks } = t.terrain;
    if (!TERRAIN_TYPES.includes(type)) throw new Error(`tileset terrain type must be ${TERRAIN_TYPES.join(", ")}.`);
    if (
      typeof name !== "string" ||
      !Array.isArray(masks) ||
      !masks.every((m) => Number.isInteger(m) && m >= 0 && m < 256)
    ) {
      throw new Error("tileset terrain needs a name and a mask (0..255) per tile.");
    }
    info.terrain = { type, name, masks: [...masks] };
  }
  return info;
}

export function tileColumns(c: CanvasState): number {
  return Math.floor(c.width / tilesetOf(c).tileWidth);
}

export function tileCount(c: CanvasState): number {
  const t = tilesetOf(c);
  return Math.floor(c.width / t.tileWidth) * Math.floor(c.height / t.tileHeight);
}

export function tilesetOf(c: CanvasState): TilesetInfo {
  if (!c.tileset) throw new Error(`'${c.name}' isn't a tileset; make one with create_tileset.`);
  return c.tileset;
}

export function tileOrigin(c: CanvasState, tile: number): [number, number] {
  const n = tileCount(c);
  if (!Number.isInteger(tile) || tile < 0 || tile >= n) {
    throw new Error(`tile ${tile} doesn't exist: '${c.name}' has ${n} tiles, 0..${n - 1}.`);
  }
  const { tileWidth, tileHeight } = tilesetOf(c);
  const cols = tileColumns(c);
  return [(tile % cols) * tileWidth, Math.floor(tile / cols) * tileHeight];
}

/** One tile as a plain sprite (a copy). */
export function extractTile(c: CanvasState, tile: number): CanvasState {
  const [ox, oy] = tileOrigin(c, tile);
  const { tileWidth: w, tileHeight: h } = tilesetOf(c);
  const { doc: _d, tileset: _t, slice9: _s, ...rest } = c;
  return {
    ...rest,
    width: w,
    height: h,
    palette: [...c.palette],
    pixels: Array.from({ length: h }, (_, y) => c.pixels[oy + y]!.slice(ox, ox + w)),
  };
}

/** Writes a tile-sized sprite back into its tile. */
export function putTile(c: CanvasState, tile: number, t: CanvasState): void {
  const [ox, oy] = tileOrigin(c, tile);
  if (t.width !== c.tileset!.tileWidth || t.height !== c.tileset!.tileHeight) {
    throw new Error("A tile can't change size.");
  }
  c.palette = t.palette;
  for (let y = 0; y < t.height; y++) for (let x = 0; x < t.width; x++) c.pixels[oy + y]![ox + x] = t.pixels[y]![x]!;
}

/** The masks of a terrain type's tiles, in the order generate_autotile lays them out. */
export function terrainMasks(type: TerrainType): number[] {
  const out = new Set<number>();
  for (let m = 0; m < 256; m++) out.add(normalizeMask(m, type));
  return [...out].sort((a, b) => a - b);
}

/** Drops what a terrain type ignores: corners without both sides (blob47), corners (edge16), sides (corner16). */
export function normalizeMask(m: number, type: TerrainType): number {
  if (type === "edge16") return m & (T | R | B | L);
  if (type === "corner16") return m & (TR | BR | BL | TL);
  let out = m & (T | R | B | L);
  if (m & TR && m & T && m & R) out |= TR;
  if (m & BR && m & B && m & R) out |= BR;
  if (m & BL && m & B && m & L) out |= BL;
  if (m & TL && m & T && m & L) out |= TL;
  return out;
}

type Quarter = "tl" | "tr" | "br" | "bl";
const QUARTERS: Quarter[] = ["tl", "tr", "br", "bl"];
// For each quarter: the side above/below it, the side next to it, and the corner between
const SIDES: Record<Quarter, [vertical: number, horizontal: number, corner: number]> = {
  tl: [T, L, TL],
  tr: [T, R, TR],
  br: [B, R, BR],
  bl: [B, L, BL],
};
const OPPOSITE: Record<Quarter, Quarter> = { tl: "br", tr: "bl", br: "tl", bl: "tr" };

/** Which piece a quarter comes from, given whether its vertical side, horizontal side and corner have terrain. */
function pieceFor(v: boolean, h: boolean, corner: boolean): number {
  if (v && h) return corner ? 3 : 4;
  if (v) return 2;
  if (h) return 1;
  return 0;
}

function copyQuarter(pieces: CanvasState[], piece: number, from: Quarter, into: number[][], to: Quarter): void {
  const src = pieces[piece]!;
  const hw = src.width / 2;
  const hh = src.height / 2;
  const sx = from === "tr" || from === "br" ? hw : 0;
  const sy = from === "bl" || from === "br" ? hh : 0;
  const dx = to === "tr" || to === "br" ? hw : 0;
  const dy = to === "bl" || to === "br" ? hh : 0;
  for (let y = 0; y < hh; y++) for (let x = 0; x < hw; x++) into[dy + y]![dx + x] = src.pixels[sy + y]![sx + x]!;
}

/** One autotile's pixels for a mask, from the five pieces. */
export function composeTile(pieces: CanvasState[], mask: number, type: TerrainType): number[][] {
  const { width, height } = pieces[0]!;
  const out = Array.from({ length: height }, () => Array<number>(width).fill(0));
  for (const q of QUARTERS) {
    const [vBit, hBit, cBit] = SIDES[q];
    if (type === "corner16") {
      // Corner tiles sit between four cells (a dual grid): this quarter shows the inner quarter of the cell at
      // corner q, whose neighbours are the tile's other corners
      if (!(mask & cBit)) continue;
      const o = OPPOSITE[q];
      const [ov, oh, oc] = SIDES[o].map((bit) => cornerFor(q, bit));
      copyQuarter(pieces, pieceFor(Boolean(mask & ov!), Boolean(mask & oh!), Boolean(mask & oc!)), o, out, q);
      continue;
    }
    const v = Boolean(mask & vBit);
    const h = Boolean(mask & hBit);
    const corner = type === "edge16" ? true : Boolean(mask & cBit);
    copyQuarter(pieces, pieceFor(v, h, corner), q, out, q);
  }
  return out;
}

/**
 * For a corner tile, the cell at corner q sees the tile's other corners as its neighbours. Given a side or corner
 * bit as seen from that cell, returns the tile corner bit that holds it.
 */
function cornerFor(q: Quarter, bit: number): number {
  // Cell at the tile's top-left corner: its right neighbour is the top-right corner, below it bottom-left, and
  // diagonally the bottom-right
  const table: Record<Quarter, Record<number, number>> = {
    tl: { [R]: TR, [B]: BL, [BR]: BR },
    tr: { [L]: TL, [B]: BR, [BL]: BL },
    br: { [L]: BL, [T]: TR, [TL]: TL },
    bl: { [R]: BR, [T]: TL, [TR]: TR },
  };
  return table[q][bit] ?? 0;
}

/** Builds a full autotile set from the first five tiles of a tileset (see AUTOTILE_PIECES). */
export function buildAutotile(src: CanvasState, type: TerrainType, name: string, columns?: number): CanvasState {
  const info = tilesetOf(src);
  if (info.tileWidth % 2 || info.tileHeight % 2)
    throw new Error("Autotiles need even tile sizes (they're built from quarters).");
  if (tileCount(src) < AUTOTILE_PIECES.length) {
    throw new Error(
      `The source needs ${AUTOTILE_PIECES.length} tiles: ${AUTOTILE_PIECES.map((p, i) => `${i} ${p}`).join(", ")}.`
    );
  }
  const pieces = AUTOTILE_PIECES.map((_, i) => extractTile(src, i));
  const masks = terrainMasks(type);
  const cols = columns ?? Math.min(masks.length, Math.max(1, Math.floor(MAX_CANVAS_SIZE / info.tileWidth)));
  const rows = Math.ceil(masks.length / cols);
  const width = cols * info.tileWidth;
  const height = rows * info.tileHeight;
  if (width > MAX_CANVAS_SIZE || height > MAX_CANVAS_SIZE) {
    throw new Error(
      `${masks.length} tiles of ${info.tileWidth}x${info.tileHeight} need ${width}x${height}, over the ${MAX_CANVAS_SIZE}px canvas limit. Use smaller tiles (16px or less for blob47) or other columns.`
    );
  }
  const out = newCanvas(name, width, height, src.palette, src.paletteProfile);
  out.tileset = { tileWidth: info.tileWidth, tileHeight: info.tileHeight, terrain: { type, name, masks } };
  // Cells after the last mask stay empty and have no mask, so they're never picked
  masks.forEach((m, i) => {
    const pixels = composeTile(pieces, m, type);
    putTile(out, i, { ...pieces[0]!, pixels });
  });
  return out;
}

/** A small seeded random generator (mulberry32), so maps are the same every time for a seed. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A blobby random terrain map (true = terrain): noise smoothed a few times so it forms islands. */
export function randomTerrain(cols: number, rows: number, seed: number): boolean[][] {
  const r = rng(seed);
  let cells = Array.from({ length: rows }, () => Array.from({ length: cols }, () => r() < 0.5));
  for (let pass = 0; pass < 3; pass++) {
    cells = cells.map((row, y) =>
      row.map((on, x) => {
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (cells[y + dy]?.[x + dx] ?? false) n++;
        return n >= 5 || (on && n >= 4);
      })
    );
  }
  return cells;
}

/** The mask of a cell in a terrain map: which of its eight neighbours are terrain. */
export function cellMask(cells: boolean[][], x: number, y: number): number {
  const on = (dx: number, dy: number) => cells[y + dy]?.[x + dx] ?? false;
  return (
    (on(0, -1) ? T : 0) |
    (on(1, -1) ? TR : 0) |
    (on(1, 0) ? R : 0) |
    (on(1, 1) ? BR : 0) |
    (on(0, 1) ? B : 0) |
    (on(-1, 1) ? BL : 0) |
    (on(-1, 0) ? L : 0) |
    (on(-1, -1) ? TL : 0)
  );
}

/** Tile indices for a map, picking each cell's tile by its neighbours (or, for corner sets, by four cells). */
export function autotileMap(c: CanvasState, cells: boolean[][]): number[][] {
  const terrain = tilesetOf(c).terrain;
  if (!terrain) throw new Error(`'${c.name}' has no autotile terrain; make one with generate_autotile.`);
  const lookup = new Map<number, number>();
  terrain.masks.forEach((m, i) => {
    if (!lookup.has(m)) lookup.set(m, i);
  });
  const find = (m: number) => lookup.get(m) ?? -1;
  if (terrain.type === "corner16") {
    // One tile per point between cells: its corners are the four cells around it
    return Array.from({ length: cells.length - 1 }, (_, y) =>
      Array.from({ length: cells[0]!.length - 1 }, (_, x) =>
        find(
          (cells[y]![x] ? TL : 0) |
            (cells[y]![x + 1] ? TR : 0) |
            (cells[y + 1]![x + 1] ? BR : 0) |
            (cells[y + 1]![x] ? BL : 0)
        )
      )
    );
  }
  return cells.map((row, y) =>
    row.map((on, x) => (on ? find(normalizeMask(cellMask(cells, x, y), terrain.type)) : -1))
  );
}

function blitTile(png: PNG, colors: RGBA[], c: CanvasState, tile: number, px: number, py: number, scale: number) {
  const [ox, oy] = tileOrigin(c, tile);
  const { tileWidth: w, tileHeight: h } = tilesetOf(c);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const ci = c.pixels[oy + y]![ox + x]!;
      if (ci === 0) continue;
      const col = colors[ci]!;
      for (let sy = 0; sy < scale; sy++)
        for (let sx = 0; sx < scale; sx++) {
          png.data.set([col.r, col.g, col.b, 255], ((py + y * scale + sy) * png.width + px + x * scale + sx) * 4);
        }
    }
}

function backdrop(width: number, height: number, background: string | undefined, scale: number): PNG {
  const png = new PNG({ width, height, colorType: 6 });
  const bg = background && background !== "checker" ? parseHexColor(background).rgba : undefined;
  const cell = Math.max(2, scale * 2);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const col = bg ?? ((Math.floor(x / cell) + Math.floor(y / cell)) % 2 ? CHECK_A : CHECK_B);
      png.data.set([col.r, col.g, col.b, 255], (y * width + x) * 4);
    }
  return png;
}

/** Tile indices laid out on a grid (-1 = empty), as an image. */
export function renderTileGrid(
  c: CanvasState,
  grid: number[][],
  o: { scale?: number; background?: string } = {}
): Buffer {
  const scale = o.scale ?? 2;
  if (!Number.isInteger(scale) || scale < 1 || scale > 16) throw new Error(`scale must be 1..16, got ${scale}.`);
  const { tileWidth: w, tileHeight: h } = tilesetOf(c);
  const width = grid[0]!.length * w * scale;
  const height = grid.length * h * scale;
  assertImageSize(width, height, "tiling preview", "Use a smaller scale or map.");
  const png = backdrop(width, height, o.background, scale);
  const colors = c.palette.map((hex) => parseHexColor(hex).rgba);
  grid.forEach((row, y) => {
    row.forEach((tile, x) => {
      if (tile >= 0) blitTile(png, colors, c, tile, x * w * scale, y * h * scale, scale);
    });
  });
  return PNG.sync.write(png);
}

/** A tile repeated n x n, to check its seams. Works on any sprite: one that isn't a tileset is one big tile. */
export function renderRepeat(
  c: CanvasState,
  tile: number | undefined,
  n = 3,
  o: { scale?: number; background?: string } = {}
) {
  const sheet: CanvasState = c.tileset ? c : { ...c, tileset: { tileWidth: c.width, tileHeight: c.height } };
  const t = tile ?? 0;
  tileOrigin(sheet, t);
  return renderTileGrid(
    sheet,
    Array.from({ length: n }, () => Array<number>(n).fill(t)),
    o
  );
}

/** Missing masks for a map (tiles the set doesn't have), as a list; empty when the set is complete. */
export function missingMasks(c: CanvasState): number[] {
  const terrain = tilesetOf(c).terrain;
  if (!terrain) return [];
  const have = new Set(terrain.masks);
  return terrainMasks(terrain.type).filter((m) => !have.has(m));
}
