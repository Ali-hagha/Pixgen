import type { CanvasState, PixelTuple } from "../types.js";
import { assertColor, assertInts } from "./core.js";
import { bevel, dither, dropShadow, outline, type PanelStyle, panel, selOutline } from "./effects.js";
import { type Area, type ShadeStyle, shade, shapeArea, type TextureStyle, texture } from "./material.js";
import { clear, ellipse, floodFill, line, pixmap, rect, replaceColor, roundedRect, setPixels } from "./primitives.js";
import { type Light, type ShapeStyle, shape } from "./shape.js";
import { drawText, type FontName, type GradientDirection, gradient } from "./text.js";
import { blitCanvas, mirrorX, mirrorY, shift } from "./transform.js";

/** The draw tool's step list, dispatched to the operations. */

/** Which pixels one step may change. Several fields together mean all of them must hold. */
export interface Clip {
  /** Only inside the part drawn before this step. */
  last?: boolean;
  /** [x, y, width, height] */
  rect?: [number, number, number, number];
  /** Only pixels that have these colours when the step runs. */
  colors?: number[];
}

/** One step of a `draw` call. */
export type DrawStep = Operation & { clip?: Clip };

type Operation =
  | { op: "pixels"; pixels: PixelTuple[] }
  | { op: "rect"; x: number; y: number; width: number; height: number; color: number; filled?: boolean }
  | {
      op: "rounded_rect";
      x: number;
      y: number;
      width: number;
      height: number;
      radius: number;
      color: number;
      filled?: boolean;
    }
  | { op: "line"; x1: number; y1: number; x2: number; y2: number; color: number }
  | { op: "ellipse"; x: number; y: number; width: number; height: number; color: number; filled?: boolean }
  | ({ op: "shape" } & ShapeStyle)
  | ({ op: "shade" } & ShadeStyle)
  | ({ op: "texture" } & TextureStyle)
  | { op: "fill"; x: number; y: number; color: number }
  | {
      op: "dither";
      x: number;
      y: number;
      width: number;
      height: number;
      colorA: number;
      colorB: number;
      pattern?: "checker" | "bayer25" | "bayer75";
      onlyNonZero?: boolean;
    }
  | { op: "shift"; dx: number; dy: number; wrap?: boolean }
  | {
      op: "blit";
      src: string;
      x?: number;
      y?: number;
      sx?: number;
      sy?: number;
      width?: number;
      height?: number;
      skipZero?: boolean;
      mapColors?: "index" | "nearest";
      flip?: "h" | "v";
      rotate?: 90 | 180 | 270;
    }
  | { op: "mirror_x"; from?: "left" | "right" }
  | { op: "mirror_y"; from?: "top" | "bottom" }
  | { op: "outline"; color: number; corners?: boolean }
  | { op: "sel_outline"; map: Record<string, number>; fallbackColor: number; corners?: boolean }
  | { op: "bevel"; highlight: number; shadow: number; onlyIndex?: number }
  | { op: "drop_shadow"; color: number; dx?: number; dy?: number }
  | ({ op: "panel"; x: number; y: number; width: number; height: number } & PanelStyle)
  | { op: "pixmap"; x?: number; y?: number; rows: string[]; key: Record<string, number> }
  | { op: "text"; x: number; y: number; text: string; color: number; font?: FontName }
  | {
      op: "gradient";
      x: number;
      y: number;
      width: number;
      height: number;
      colors: number[];
      direction?: GradientDirection;
      dither?: boolean;
      onlyNonZero?: boolean;
    }
  | { op: "replace"; from: number; to: number }
  | { op: "clear" };

/** What clip.last needs to know about the steps before it. Use one for all the steps of a call. */
export interface StepMemory {
  /** The last part drawn: works out its area only when a step asks for it. */
  part?: () => Area;
}

/** Applies one step; light is where shape steps are lit from (default top left). */
export function applyStep(
  c: CanvasState,
  s: DrawStep,
  resolvedSources?: Map<string, CanvasState>,
  light?: Light,
  memory: StepMemory = {}
): number {
  const area = s.clip ? clipArea(c, s.clip, memory) : undefined;
  const before = area ? c.pixels.map((row) => [...row]) : undefined;
  let n = runStep(c, s, resolvedSources, light, area);
  if (area && before) n = keepOutside(c, before, area);
  remember(c, s, resolvedSources, memory, area);
  return n;
}

function clipArea(c: CanvasState, clip: Clip, memory: StepMemory): Area {
  if (!clip.last && !clip.rect && !clip.colors) throw new Error("clip needs last, rect or colors.");
  const area: Area = new Uint8Array(c.width * c.height).fill(1);
  const keep = (test: (x: number, y: number) => boolean) => {
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) if (!test(x, y)) area[y * c.width + x] = 0;
  };
  if (clip.last) {
    if (!memory.part) {
      throw new Error(
        `clip.last needs a part drawn earlier in the same call, with one of: ${[...PART_STEPS].join(", ")}.`
      );
    }
    const part = memory.part();
    if (!part.includes(1)) throw new Error("clip.last: the last part has no pixels on the canvas inside its outline.");
    area.set(part);
  }
  if (clip.rect) {
    const [rx, ry, rw, rh] = clip.rect;
    assertInts({ "clip.rect x": rx, "clip.rect y": ry, "clip.rect width": rw, "clip.rect height": rh });
    keep((x, y) => x >= rx && y >= ry && x < rx + rw && y < ry + rh);
  }
  if (clip.colors) {
    for (const ci of clip.colors) assertColor(c, ci, "clip.colors");
    const allowed = new Set(clip.colors);
    keep((x, y) => allowed.has(c.pixels[y]![x]!));
  }
  return area;
}

/** Puts back every pixel outside the area; returns how many changed inside it. */
function keepOutside(c: CanvasState, before: number[][], area: Area): number {
  let n = 0;
  for (let y = 0; y < c.height; y++)
    for (let x = 0; x < c.width; x++) {
      if (!area[y * c.width + x]) c.pixels[y]![x] = before[y]![x]!;
      else if (c.pixels[y]![x] !== before[y]![x]) n++;
    }
  return n;
}

/** Steps that draw a part of their own. Lines, single pixels and text are details, so they don't replace the last part. */
const PART_STEPS: ReadonlySet<DrawStep["op"]> = new Set([
  "shape",
  "rect",
  "rounded_rect",
  "ellipse",
  "panel",
  "pixmap",
  "blit",
]);

function remember(
  c: CanvasState,
  s: DrawStep,
  sources: Map<string, CanvasState> | undefined,
  memory: StepMemory,
  area: Area | undefined
): void {
  const { part } = memory;
  let next: (() => Area) | undefined;
  if (s.op === "shift" || s.op === "mirror_x" || s.op === "mirror_y" || s.op === "clear") {
    // These move or remove the art, so the part goes with it
    if (part) next = () => movedArea(c, part(), s, area);
  } else if (PART_STEPS.has(s.op) && !s.clip?.last && !("color" in s && s.color === 0)) {
    next = () => {
      const covered = partArea(c, s, sources);
      return area ? covered.map((on, i) => on & area[i]!) : covered;
    };
  }
  if (!next) return;
  const work = next;
  let known: Area | undefined;
  memory.part = () => {
    known ??= work();
    return known;
  };
}

function movedArea(c: CanvasState, part: Area, s: DrawStep, area: Area | undefined): Area {
  const m = blankLike(c, ["#00000000", "#000000FF"]);
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) m.pixels[y]![x] = part[y * c.width + x]!;
  const before = m.pixels.map((row) => [...row]);
  runStep(m, s);
  if (area) keepOutside(m, before, area);
  return Uint8Array.from(m.pixels.flat());
}

const blankLike = (c: CanvasState, palette: string[]): CanvasState => ({
  ...c,
  palette,
  pixels: Array.from({ length: c.height }, () => Array<number>(c.width).fill(0)),
});

/** The pixels a part covers, without its outline: worked out by drawing it alone on an empty canvas. */
function partArea(c: CanvasState, s: DrawStep, sources?: Map<string, CanvasState>): Area {
  if (s.op === "shape") return shapeArea(c, s);
  const keepsColors = s.op === "blit" || s.op === "pixmap";
  const alone = blankLike(c, keepsColors ? c.palette : ["#00000000", "#000000FF", "#FFFFFFFF"]);
  if (s.op === "panel")
    panel(alone, s.x, s.y, s.width, s.height, { ...s, fill: 1, highlight: 1, shadow: 1, outline: 2 });
  else runStep(alone, keepsColors ? s : ({ ...s, color: 1 } as DrawStep), sources);
  return Uint8Array.from(alone.pixels.flat(), (v) => (v !== 0 && (s.op !== "panel" || v === 1) ? 1 : 0));
}

function runStep(
  c: CanvasState,
  s: DrawStep,
  resolvedSources?: Map<string, CanvasState>,
  light?: Light,
  area?: Area
): number {
  switch (s.op) {
    case "pixels":
      return setPixels(c, s.pixels);
    case "rect":
      return rect(c, s.x, s.y, s.width, s.height, s.color, s.filled ?? true);
    case "rounded_rect":
      return roundedRect(c, s.x, s.y, s.width, s.height, s.radius, s.color, s.filled ?? true);
    case "line":
      return line(c, s.x1, s.y1, s.x2, s.y2, s.color);
    case "ellipse":
      return ellipse(c, s.x, s.y, s.width, s.height, s.color, s.filled ?? true);
    case "shape":
      return shape(c, s, light);
    case "shade":
      return shade(c, s, area);
    case "texture":
      return texture(c, s, area);
    case "fill":
      return floodFill(c, s.x, s.y, s.color);
    case "dither":
      return dither(c, s.x, s.y, s.width, s.height, s.colorA, s.colorB, s.pattern ?? "checker", s.onlyNonZero ?? false);
    case "shift":
      return shift(c, s.dx, s.dy, s.wrap ?? false);
    case "blit": {
      const src = resolvedSources?.get(s.src);
      if (!src) throw new Error(`Blit source '${s.src}' was not preloaded.`);
      return blitCanvas(
        c,
        src,
        s.x ?? 0,
        s.y ?? 0,
        s.sx ?? 0,
        s.sy ?? 0,
        s.width,
        s.height,
        s.skipZero ?? true,
        s.mapColors ?? "index",
        s.flip,
        s.rotate
      );
    }
    case "mirror_x":
      return mirrorX(c, s.from ?? "left");
    case "mirror_y":
      return mirrorY(c, s.from ?? "top");
    case "outline":
      return outline(c, s.color, s.corners ?? false);
    case "sel_outline":
      return selOutline(c, s.map, s.fallbackColor, s.corners ?? false);
    case "bevel":
      return bevel(c, s.highlight, s.shadow, s.onlyIndex);
    case "drop_shadow":
      return dropShadow(c, s.color, s.dx ?? 0, s.dy ?? 1);
    case "panel":
      return panel(c, s.x, s.y, s.width, s.height, s);
    case "pixmap":
      return pixmap(c, s.x ?? 0, s.y ?? 0, s.rows, s.key);
    case "text":
      return drawText(c, s.x, s.y, s.text, s.color, s.font ?? "3x5");
    case "gradient":
      return gradient(
        c,
        s.x,
        s.y,
        s.width,
        s.height,
        s.colors,
        s.direction ?? "down",
        s.dither ?? true,
        s.onlyNonZero ?? false
      );
    case "replace":
      return replaceColor(c, s.from, s.to);
    case "clear":
      return clear(c);
  }
}
