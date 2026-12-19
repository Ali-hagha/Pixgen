import type { ContentBounds } from "./ops/transform.js";
import type { CanvasState, FrameData, LayerInfo, SpriteDoc, TagDirection } from "./types.js";

/**
 * Frames, layers and tags (pxdef version 2).
 *
 * A sprite without them is a plain CanvasState, exactly as in version 1. A sprite with them keeps every cel (one grid
 * per frame and layer) in `doc`, and its `pixels` always hold frame 0 with the visible layers flattened, so code that
 * only reads `pixels` (previews, single-image exports, lint) sees the first frame. Edits never touch `pixels`
 * directly: they go through a view of one cel (see `celView` and `commitCel`) and `syncPixels` rebuilds the flat copy.
 */

export const DEFAULT_FRAME_MS = 100;
export const DEFAULT_LAYER_NAME = "Layer 1";
export const MAX_FRAMES = 256;
export const MAX_LAYERS = 16;
export const MIN_FRAME_MS = 10;
export const MAX_FRAME_MS = 60_000;
export const TAG_DIRECTIONS: readonly TagDirection[] = ["forward", "reverse", "pingpong"];

const emptyGrid = (w: number, h: number) => Array.from({ length: h }, () => Array<number>(w).fill(0));
const cloneGrid = (g: number[][]) => g.map((row) => [...row]);

/** The sprite's frames, layers and tags; a sprite without them gets a one-frame, one-layer document. */
export function getDoc(c: CanvasState): SpriteDoc {
  return (
    c.doc ?? {
      layers: [{ name: DEFAULT_LAYER_NAME, visible: true }],
      frames: [{ durationMs: DEFAULT_FRAME_MS, cels: [c.pixels] }],
      tags: [],
    }
  );
}

export function frameCount(c: CanvasState): number {
  return c.doc?.frames.length ?? 1;
}

export function layerCount(c: CanvasState): number {
  return c.doc?.layers.length ?? 1;
}

/** True when the document says nothing a version 1 file can't: one visible default layer, one default frame. */
function isPlain(doc: SpriteDoc): boolean {
  const [layer] = doc.layers;
  const [frame] = doc.frames;
  return (
    doc.layers.length === 1 &&
    doc.frames.length === 1 &&
    doc.tags.length === 0 &&
    layer!.name === DEFAULT_LAYER_NAME &&
    layer!.visible &&
    frame!.durationMs === DEFAULT_FRAME_MS
  );
}

/** Visible layers of one frame, bottom first; a higher layer's non-transparent pixel wins. */
export function flattenFrame(c: CanvasState, frame: number): number[][] {
  const doc = getDoc(c);
  const f = doc.frames[frame];
  if (!f) throw new Error(`Frame ${frame} doesn't exist (frames: 0..${doc.frames.length - 1}).`);
  if (doc.layers.length === 1) return cloneGrid(f.cels[0]!);
  const out = emptyGrid(c.width, c.height);
  doc.layers.forEach((layer, li) => {
    if (!layer.visible) return;
    const cel = f.cels[li]!;
    for (let y = 0; y < c.height; y++)
      for (let x = 0; x < c.width; x++) {
        const v = cel[y]![x]!;
        if (v !== 0) out[y]![x] = v;
      }
  });
  return out;
}

/** Stores doc on the sprite (dropping it when it's plain) and rebuilds the flattened first frame in `pixels`. */
export function setDoc(c: CanvasState, doc: SpriteDoc): void {
  if (isPlain(doc)) {
    c.pixels = doc.frames[0]!.cels[0]!;
    delete c.doc;
    return;
  }
  c.doc = doc;
  c.pixels = flattenFrame(c, 0);
}

/** Rebuilds `pixels` after cels changed. */
export function syncPixels(c: CanvasState): void {
  if (c.doc) setDoc(c, c.doc);
}

/** A copy of one frame with its visible layers flattened, as a plain sprite (for previews and exports). */
export function frameCanvas(c: CanvasState, frame: number): CanvasState {
  const pixels = flattenFrame(c, frame);
  const { doc: _doc, ...rest } = c;
  return { ...rest, pixels, palette: [...c.palette] };
}

/** Every frame flattened, in order, named `<name>_<frame>` when there's more than one. */
export function allFrames(c: CanvasState): CanvasState[] {
  const n = frameCount(c);
  return Array.from({ length: n }, (_, i) => {
    const f = frameCanvas(c, i);
    if (n > 1) f.name = `${c.name}_${i}`;
    return f;
  });
}

export function frameDurations(c: CanvasState): number[] {
  return getDoc(c).frames.map((f) => f.durationMs);
}

export function checkFrame(c: CanvasState, frame: number): void {
  const n = frameCount(c);
  if (!Number.isInteger(frame) || frame < 0 || frame >= n) {
    throw new Error(`frame ${frame} doesn't exist: '${c.name}' has ${n} frame(s), 0..${n - 1}.`);
  }
}

export function checkLayer(c: CanvasState, layer: number): void {
  const doc = getDoc(c);
  if (!Number.isInteger(layer) || layer < 0 || layer >= doc.layers.length) {
    throw new Error(`layer ${layer} doesn't exist: '${c.name}' has layers ${layerList(c)}.`);
  }
}

export function layerList(c: CanvasState): string {
  return getDoc(c)
    .layers.map((l, i) => `${i} ${l.name}${l.visible ? "" : " (hidden)"}`)
    .join(", ");
}

/**
 * Which cel an edit goes to. A sprite with several layers needs an explicit layer, so a drawing never lands on the
 * wrong one by accident; the frame defaults to 0.
 */
export function resolveTarget(c: CanvasState, target: { frame?: number; layer?: number }): [number, number] {
  const frame = target.frame ?? 0;
  checkFrame(c, frame);
  const layers = layerCount(c);
  if (target.layer === undefined && layers > 1) {
    throw new Error(`'${c.name}' has ${layers} layers; pass layer (${layerList(c)}).`);
  }
  const layer = target.layer ?? 0;
  checkLayer(c, layer);
  return [frame, layer];
}

/** A plain sprite holding a copy of one cel, for ops that work on a single image. */
export function celView(c: CanvasState, frame: number, layer: number): CanvasState {
  const { doc: _doc, ...rest } = c;
  return { ...rest, pixels: cloneGrid(getDoc(c).frames[frame]!.cels[layer]!), palette: [...c.palette] };
}

/** Writes an edited view back into its cel, taking its palette and metadata. Its size must not have changed. */
export function commitCel(c: CanvasState, frame: number, layer: number, view: CanvasState): void {
  if (view.width !== c.width || view.height !== c.height) {
    throw new Error("A single frame or layer can't change size; resize the whole sprite instead.");
  }
  copyMeta(c, view);
  if (!c.doc) {
    c.pixels = view.pixels;
    return;
  }
  c.doc.frames[frame]!.cels[layer] = view.pixels;
  syncPixels(c);
}

function copyMeta(c: CanvasState, view: CanvasState): void {
  c.name = view.name;
  c.palette = view.palette;
  c.width = view.width;
  c.height = view.height;
  if (view.paletteProfile) c.paletteProfile = view.paletteProfile;
  else delete c.paletteProfile;
  if (view.slice9) c.slice9 = view.slice9;
  else delete c.slice9;
}

/**
 * Runs fn on every cel (each as a plain sprite), for changes that apply to the whole sprite: resizing, palette
 * changes, rotation. Every call must leave the same size and metadata. Returns fn's result for the first cel.
 */
export function forEachCel<T>(c: CanvasState, fn: (view: CanvasState, frame: number, layer: number) => T): T {
  if (!c.doc) return fn(c, 0, 0);
  const doc = c.doc;
  let first: T | undefined;
  let last: CanvasState | undefined;
  doc.frames.forEach((f, fi) => {
    f.cels = f.cels.map((_, li) => {
      const view = celView(c, fi, li);
      const r = fn(view, fi, li);
      if (fi === 0 && li === 0) first = r;
      if (last && (view.width !== last.width || view.height !== last.height)) {
        throw new Error("Internal error: frames ended up with different sizes.");
      }
      last = view;
      return view.pixels;
    });
  });
  copyMeta(c, last!);
  syncPixels(c);
  return first as T;
}

/** A deep copy of a document. */
export function cloneDoc(doc: SpriteDoc): SpriteDoc {
  return {
    layers: doc.layers.map((l) => ({ ...l })),
    frames: doc.frames.map((f) => ({ durationMs: f.durationMs, cels: f.cels.map(cloneGrid) })),
    tags: doc.tags.map((t) => ({ ...t })),
  };
}

/** A copy of the sprite's document that's safe to change, attached to the sprite (created if it had none). */
export function editableDoc(c: CanvasState): SpriteDoc {
  const doc = c.doc ? c.doc : cloneDoc(getDoc(c));
  c.doc = doc;
  return doc;
}

export function blankFrame(c: CanvasState, durationMs = DEFAULT_FRAME_MS): FrameData {
  return { durationMs, cels: getDoc(c).layers.map(() => emptyGrid(c.width, c.height)) };
}

export function blankCel(c: CanvasState): number[][] {
  return emptyGrid(c.width, c.height);
}

export function checkDuration(ms: number): void {
  if (!Number.isInteger(ms) || ms < MIN_FRAME_MS || ms > MAX_FRAME_MS) {
    throw new Error(`durationMs must be a whole number from ${MIN_FRAME_MS} to ${MAX_FRAME_MS}, got ${ms}.`);
  }
}

export function checkLayerName(name: string, layers: LayerInfo[], except?: number): string {
  const n = name.trim();
  if (!n || n.length > 64) throw new Error("A layer name must be 1..64 characters.");
  if (layers.some((l, i) => i !== except && l.name === n)) throw new Error(`There's already a layer called '${n}'.`);
  return n;
}

/** Validates tags against the frame count: names unique, from <= to, both in range. */
export function checkTags(doc: SpriteDoc): void {
  const names = new Set<string>();
  for (const t of doc.tags) {
    if (!t.name.trim()) throw new Error("A tag needs a name.");
    if (names.has(t.name)) throw new Error(`Two tags are called '${t.name}'.`);
    names.add(t.name);
    if (!TAG_DIRECTIONS.includes(t.direction)) {
      throw new Error(`Tag '${t.name}': direction must be forward, reverse or pingpong.`);
    }
    const last = doc.frames.length - 1;
    if (!Number.isInteger(t.from) || !Number.isInteger(t.to) || t.from < 0 || t.to > last || t.from > t.to) {
      throw new Error(`Tag '${t.name}' covers frames ${t.from}..${t.to}, but frames run 0..${last}.`);
    }
  }
}

/** The frame order a tag plays in, once through (pingpong goes there and back without repeating the ends). */
export function tagSequence(from: number, to: number, direction: TagDirection): number[] {
  const up = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  if (direction === "reverse") return up.reverse();
  if (direction === "pingpong") return [...up, ...up.slice(1, -1).reverse()];
  return up;
}

/** After frames are inserted or removed, moves tags so they keep covering the same frames. */
export function shiftTags(doc: SpriteDoc, at: number, delta: number): void {
  doc.tags = doc.tags.flatMap((t) => {
    let { from, to } = t;
    if (delta > 0) {
      if (from >= at) from += delta;
      if (to >= at) to += delta;
    } else {
      const removedEnd = at - delta - 1; // frames at..removedEnd were removed
      const fix = (f: number) => (f > removedEnd ? f + delta : Math.min(f, at));
      from = fix(from);
      to = t.to > removedEnd ? t.to + delta : Math.min(t.to, at - 1);
      if (to < from) return [];
    }
    return [{ ...t, from, to }];
  });
}

/** The box around the non-transparent pixels of every frame and layer together, or null if all are empty. */
export function unionBounds(c: CanvasState): ContentBounds | null {
  let minX = c.width;
  let minY = c.height;
  let maxX = -1;
  let maxY = -1;
  for (const f of getDoc(c).frames)
    for (const cel of f.cels)
      for (let y = 0; y < c.height; y++)
        for (let x = 0; x < c.width; x++) {
          if (cel[y]![x]! === 0) continue;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
  return maxX >= minX ? { minX, minY, maxX, maxY, width: maxX - minX + 1, height: maxY - minY + 1 } : null;
}
