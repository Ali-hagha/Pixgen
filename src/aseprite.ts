import { deflateSync, inflateSync } from "node:zlib";
import { DEFAULT_FRAME_MS, getDoc, MAX_FRAME_MS, MAX_FRAMES, MAX_LAYERS, MIN_FRAME_MS, setDoc } from "./doc.js";
import { parseHexColor, TRANSPARENT_HEX } from "./palette.js";
import { MAX_CANVAS_SIZE, MAX_COLORS, newCanvas } from "./sprite.js";
import type { AnimationTag, CanvasState, LayerInfo, SpriteDoc, TagDirection } from "./types.js";

/**
 * Aseprite files (.aseprite / .ase), read and written directly from the published format
 * (https://github.com/aseprite/aseprite/blob/main/docs/ase-file-specs.md), with no native dependency.
 *
 * Reading keeps frames, durations, visible/hidden image layers and tags. Indexed, RGBA and grayscale files all work;
 * RGBA and grayscale colours become a palette, which can hold at most 61 colours. Layer opacity, blend modes, group
 * nesting and tilemap layers have no pxdef equivalent: they're flattened or skipped, with a warning.
 * Writing produces an indexed-mode file with the same frames, layers and tags.
 */

const HEADER_MAGIC = 0xa5e0;
const FRAME_MAGIC = 0xf1fa;
const CHUNK_OLD_PALETTE = 0x0004;
const CHUNK_LAYER = 0x2004;
const CHUNK_CEL = 0x2005;
const CHUNK_TAGS = 0x2018;
const CHUNK_PALETTE = 0x2019;
const DIRECTIONS: TagDirection[] = ["forward", "reverse", "pingpong", "pingpong"];

class Reader {
  constructor(
    private buf: Buffer,
    public pos = 0
  ) {}
  need(n: number) {
    if (this.pos + n > this.buf.length) throw new Error("The Aseprite file ends early; it may be damaged.");
  }
  byte() {
    this.need(1);
    return this.buf[this.pos++]!;
  }
  word() {
    this.need(2);
    const v = this.buf.readUInt16LE(this.pos);
    this.pos += 2;
    return v;
  }
  short() {
    this.need(2);
    const v = this.buf.readInt16LE(this.pos);
    this.pos += 2;
    return v;
  }
  dword() {
    this.need(4);
    const v = this.buf.readUInt32LE(this.pos);
    this.pos += 4;
    return v;
  }
  bytes(n: number) {
    this.need(n);
    const v = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return v;
  }
  string() {
    return this.bytes(this.word()).toString("utf8");
  }
  skip(n: number) {
    this.need(n);
    this.pos += n;
  }
}

interface RawLayer {
  name: string;
  visible: boolean;
  type: number;
  level: number;
  opacity: number;
  blend: number;
}

interface RawCel {
  layer: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Colour keys per pixel: indexed = palette index, else packed RGBA (0 = transparent). */
  data: number[];
}

export interface AsepriteImport {
  canvas: CanvasState;
  warnings: string[];
}

/** Reads an .aseprite file into a sprite (version 2 when it has several frames, layers or tags). */
export function readAseprite(bytes: Buffer, name: string): AsepriteImport {
  const r = new Reader(bytes);
  const warnings: string[] = [];
  r.dword();
  if (r.word() !== HEADER_MAGIC) throw new Error("Not an Aseprite file (bad header).");
  const frameCount = r.word();
  const width = r.word();
  const height = r.word();
  const depth = r.word();
  r.skip(4 + 2 + 8);
  const transparentIndex = r.byte();
  r.skip(3);
  r.word(); // number of colours
  r.skip(128 - r.pos);
  if (![8, 16, 32].includes(depth)) throw new Error(`Unsupported Aseprite colour depth ${depth}.`);
  if (width > MAX_CANVAS_SIZE || height > MAX_CANVAS_SIZE) {
    throw new Error(
      `The sprite is ${width}x${height}; Pixgen sprites can be at most ${MAX_CANVAS_SIZE}x${MAX_CANVAS_SIZE}.`
    );
  }
  if (frameCount < 1 || frameCount > MAX_FRAMES)
    throw new Error(`Pixgen sprites have 1..${MAX_FRAMES} frames, this has ${frameCount}.`);

  const layers: RawLayer[] = [];
  const palette: Array<[number, number, number, number]> = [];
  const frames: Array<{ duration: number; cels: RawCel[] }> = [];
  let tags: AnimationTag[] = [];
  const bpp = depth / 8;

  const readPixels = (data: Buffer, count: number): number[] => {
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
      if (depth === 8) out.push(data[i]!);
      else if (depth === 16) {
        const v = data[i * 2]!;
        const a = data[i * 2 + 1]!;
        out.push(a < 128 ? 0 : ((v << 24) | (v << 16) | (v << 8) | 0xff) >>> 0);
      } else {
        const [cr, cg, cb, ca] = [data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!, data[i * 4 + 3]!];
        out.push(ca < 128 ? 0 : ((cr << 24) | (cg << 16) | (cb << 8) | 0xff) >>> 0);
      }
    }
    return out;
  };

  for (let f = 0; f < frameCount; f++) {
    const start = r.pos;
    const size = r.dword();
    if (r.word() !== FRAME_MAGIC) throw new Error(`Frame ${f} is damaged (bad magic number).`);
    const oldChunks = r.word();
    const duration = r.word();
    r.skip(2);
    const newChunks = r.dword();
    const chunks = newChunks === 0 ? oldChunks : newChunks;
    const frame = { duration, cels: [] as RawCel[] };
    for (let c = 0; c < chunks; c++) {
      const cStart = r.pos;
      const cSize = r.dword();
      const type = r.word();
      const end = cStart + cSize;
      if (type === CHUNK_LAYER) {
        const flags = r.word();
        const layerType = r.word();
        const level = r.word();
        r.skip(4);
        const blend = r.word();
        const opacity = r.byte();
        r.skip(3);
        layers.push({ name: r.string(), visible: Boolean(flags & 1), type: layerType, level, opacity, blend });
      } else if (type === CHUNK_CEL) {
        const layer = r.word();
        const x = r.short();
        const y = r.short();
        r.byte(); // opacity
        const celType = r.word();
        r.short(); // z-index
        r.skip(5);
        if (celType === 1) {
          const link = r.word();
          const linked = frames[link]?.cels.find((cel) => cel.layer === layer);
          if (linked) frame.cels.push({ ...linked });
        } else if (celType === 0 || celType === 2) {
          const w = r.word();
          const h = r.word();
          const raw = celType === 0 ? r.bytes(w * h * bpp) : inflateSync(r.bytes(end - r.pos));
          if (raw.length < w * h * bpp) throw new Error(`A cel in frame ${f} is damaged.`);
          frame.cels.push({ layer, x, y, w, h, data: readPixels(raw, w * h) });
        } else if (celType === 3) {
          warnings.push("Tilemap cels were skipped: Pixgen has no tilemap layers.");
        }
      } else if (type === CHUNK_PALETTE) {
        r.dword();
        const first = r.dword();
        const last = r.dword();
        r.skip(8);
        for (let i = first; i <= last; i++) {
          const flags = r.word();
          palette[i] = [r.byte(), r.byte(), r.byte(), r.byte()];
          if (flags & 1) r.string();
        }
      } else if (type === CHUNK_OLD_PALETTE && palette.length === 0) {
        let index = 0;
        const packets = r.word();
        for (let p = 0; p < packets; p++) {
          index += r.byte();
          let n = r.byte();
          if (n === 0) n = 256;
          for (let i = 0; i < n; i++) palette[index++] = [r.byte(), r.byte(), r.byte(), 255];
        }
      } else if (type === CHUNK_TAGS) {
        const n = r.word();
        r.skip(8);
        tags = [];
        for (let t = 0; t < n; t++) {
          const from = r.word();
          const to = r.word();
          const dir = r.byte();
          r.skip(2 + 6 + 3 + 1);
          tags.push({ name: r.string(), from, to, direction: DIRECTIONS[dir] ?? "forward" });
        }
      }
      r.pos = end;
    }
    frames.push(frame);
    r.pos = start + size;
  }

  // Image layers only; a layer inside a hidden group is hidden
  const keep: number[] = [];
  const hiddenAt: boolean[] = []; // by nesting level, while walking the list
  const shown: boolean[] = []; // by layer
  layers.forEach((l, i) => {
    hiddenAt[l.level] = !l.visible || (l.level > 0 && hiddenAt[l.level - 1] === true);
    shown[i] = !hiddenAt[l.level];
    if (l.type === 1) return;
    if (l.type === 2) {
      warnings.push(`Layer '${l.name}' is a tilemap layer; it was skipped.`);
      return;
    }
    if (l.opacity < 255 || l.blend !== 0)
      warnings.push(`Layer '${l.name}' uses opacity or a blend mode; it's imported as a plain layer.`);
    keep.push(i);
  });
  if (keep.length === 0) throw new Error("The file has no image layers.");
  if (keep.length > MAX_LAYERS)
    throw new Error(`Pixgen sprites have at most ${MAX_LAYERS} layers; this has ${keep.length}.`);
  if (layers.some((l) => l.type === 1)) warnings.push("Layer groups were flattened into a plain list of layers.");

  // Colour keys -> pxdef palette indices
  const keyToIndex = new Map<number, number>();
  const pxPalette = [TRANSPARENT_HEX];
  const hex = (rr: number, gg: number, bb: number) =>
    `#${[rr, gg, bb].map((v) => v.toString(16).padStart(2, "0")).join("")}`.toUpperCase();
  const used = new Set<number>();
  for (const fr of frames) for (const cel of fr.cels) for (const k of cel.data) used.add(k);
  if (depth === 8) {
    // Keep the whole palette in order when it fits; otherwise only the colours in use
    const all = palette.map((_, i) => i).filter((i) => i !== transparentIndex && palette[i]);
    const chosen = all.length < MAX_COLORS ? all : all.filter((i) => used.has(i));
    for (const i of chosen) {
      const [cr, cg, cb] = palette[i]!;
      keyToIndex.set(i, pxPalette.length);
      pxPalette.push(hex(cr, cg, cb));
    }
    keyToIndex.set(transparentIndex, 0);
  } else {
    keyToIndex.set(0, 0);
    for (const k of [...used].filter((k) => k !== 0)) {
      keyToIndex.set(k, pxPalette.length);
      pxPalette.push(hex(k >>> 24, (k >>> 16) & 0xff, (k >>> 8) & 0xff));
    }
  }
  if (pxPalette.length > MAX_COLORS) {
    throw new Error(
      `The sprite uses ${pxPalette.length - 1} colours; Pixgen palettes hold at most ${MAX_COLORS - 1}. Reduce them in Aseprite first.`
    );
  }
  if (pxPalette.length < 2) pxPalette.push("#000000");

  const canvas = newCanvas(name, width, height, pxPalette);
  const doc: SpriteDoc = {
    layers: keep.map((i): LayerInfo => ({ name: layers[i]!.name.trim() || `Layer ${i + 1}`, visible: shown[i]! })),
    frames: frames.map((fr) => ({
      durationMs: Math.min(MAX_FRAME_MS, Math.max(MIN_FRAME_MS, fr.duration || DEFAULT_FRAME_MS)),
      cels: keep.map((li) => {
        const grid = Array.from({ length: height }, () => Array<number>(width).fill(0));
        const cel = fr.cels.find((c) => c.layer === li);
        if (cel) {
          for (let y = 0; y < cel.h; y++)
            for (let x = 0; x < cel.w; x++) {
              const gx = cel.x + x;
              const gy = cel.y + y;
              if (gx < 0 || gy < 0 || gx >= width || gy >= height) continue;
              grid[gy]![gx] = keyToIndex.get(cel.data[y * cel.w + x]!) ?? 0;
            }
        }
        return grid;
      }),
    })),
    tags: tags.filter((t) => t.from <= t.to && t.to < frames.length),
  };
  // Layer names must be unique in pxdef
  const seen = new Map<string, number>();
  for (const l of doc.layers) {
    const n = seen.get(l.name) ?? 0;
    seen.set(l.name, n + 1);
    if (n) l.name = `${l.name} ${n + 1}`;
  }
  const tagNames = new Set<string>();
  doc.tags = doc.tags.filter((t) => {
    if (tagNames.has(t.name)) return false;
    tagNames.add(t.name);
    return true;
  });
  setDoc(canvas, doc);
  return { canvas, warnings: [...new Set(warnings)] };
}

class Writer {
  private parts: Buffer[] = [];
  byte(v: number) {
    this.parts.push(Buffer.from([v & 0xff]));
  }
  word(v: number) {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(v);
    this.parts.push(b);
  }
  short(v: number) {
    const b = Buffer.alloc(2);
    b.writeInt16LE(v);
    this.parts.push(b);
  }
  dword(v: number) {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v >>> 0);
    this.parts.push(b);
  }
  zeros(n: number) {
    this.parts.push(Buffer.alloc(n));
  }
  string(s: string) {
    const b = Buffer.from(s, "utf8");
    this.word(b.length);
    this.parts.push(b);
  }
  raw(b: Buffer) {
    this.parts.push(b);
  }
  done() {
    return Buffer.concat(this.parts);
  }
}

function chunk(type: number, body: Buffer): Buffer {
  const head = Buffer.alloc(6);
  head.writeUInt32LE(body.length + 6);
  head.writeUInt16LE(type, 4);
  return Buffer.concat([head, body]);
}

/** Writes a sprite as an indexed-mode .aseprite file: palette index 0 is the transparent colour. */
export function writeAseprite(c: CanvasState): Buffer {
  const doc = getDoc(c);
  const frameBlobs: Buffer[] = doc.frames.map((frame, fi) => {
    const chunks: Buffer[] = [];
    if (fi === 0) {
      const old = new Writer();
      old.word(1);
      old.byte(0);
      old.byte(c.palette.length === 256 ? 0 : c.palette.length);
      for (const h of c.palette) {
        const { r, g, b } = parseHexColor(h).rgba;
        old.byte(r);
        old.byte(g);
        old.byte(b);
      }
      chunks.push(chunk(CHUNK_OLD_PALETTE, old.done()));
      const pal = new Writer();
      pal.dword(c.palette.length);
      pal.dword(0);
      pal.dword(c.palette.length - 1);
      pal.zeros(8);
      for (const h of c.palette) {
        const { r, g, b, a } = parseHexColor(h).rgba;
        pal.word(0);
        pal.byte(r);
        pal.byte(g);
        pal.byte(b);
        pal.byte(a);
      }
      chunks.push(chunk(CHUNK_PALETTE, pal.done()));
      for (const l of doc.layers) {
        const w = new Writer();
        w.word((l.visible ? 1 : 0) | 2); // visible, editable
        w.word(0);
        w.word(0);
        w.word(0);
        w.word(0);
        w.word(0);
        w.byte(255);
        w.zeros(3);
        w.string(l.name);
        chunks.push(chunk(CHUNK_LAYER, w.done()));
      }
      if (doc.tags.length) {
        const w = new Writer();
        w.word(doc.tags.length);
        w.zeros(8);
        for (const t of doc.tags) {
          w.word(t.from);
          w.word(t.to);
          w.byte(DIRECTIONS.indexOf(t.direction));
          w.word(0);
          w.zeros(6);
          w.zeros(3);
          w.byte(0);
          w.string(t.name);
        }
        chunks.push(chunk(CHUNK_TAGS, w.done()));
      }
    }
    frame.cels.forEach((grid, li) => {
      const w = new Writer();
      w.word(li);
      w.short(0);
      w.short(0);
      w.byte(255);
      w.word(2);
      w.short(0);
      w.zeros(5);
      w.word(c.width);
      w.word(c.height);
      w.raw(deflateSync(Buffer.from(grid.flat())));
      chunks.push(chunk(CHUNK_CEL, w.done()));
    });
    const body = Buffer.concat(chunks);
    const head = new Writer();
    head.dword(body.length + 16);
    head.word(FRAME_MAGIC);
    head.word(Math.min(chunks.length, 0xffff));
    head.word(frame.durationMs);
    head.zeros(2);
    head.dword(chunks.length);
    return Buffer.concat([head.done(), body]);
  });
  const frames = Buffer.concat(frameBlobs);
  const h = new Writer();
  h.dword(128 + frames.length);
  h.word(HEADER_MAGIC);
  h.word(doc.frames.length);
  h.word(c.width);
  h.word(c.height);
  h.word(8);
  h.dword(1); // layer opacity is valid
  h.word(doc.frames[0]!.durationMs);
  h.dword(0);
  h.dword(0);
  h.byte(0); // transparent index
  h.zeros(3);
  h.word(c.palette.length);
  h.byte(1);
  h.byte(1);
  h.short(0);
  h.short(0);
  h.word(16);
  h.word(16);
  h.zeros(84);
  return Buffer.concat([h.done(), frames]);
}
