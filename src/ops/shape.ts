import { MAX_COORD, MAX_SHAPE_POINTS } from "../limits.js";
import type { CanvasState } from "../types.js";
import { assertColor, clipRange, inside } from "./core.js";
import { BAYER4 } from "./text.js";

/**
 * The shape step: builds one part (a ball, a leaf, a limb) and lights it. Points name pixel centres, so [4, 4] is the
 * middle of pixel (4, 4) and fractions fall between pixels. The work happens in three stages: which pixels the shape
 * covers, how brightly each one faces the light, and which ramp colour that brightness gets.
 */

export const LIGHTS = [
  "top-left",
  "top",
  "top-right",
  "left",
  "right",
  "bottom-left",
  "bottom",
  "bottom-right",
] as const;
export type Light = (typeof LIGHTS)[number];

export type ShapeKind = "ellipse" | "polygon" | "blob" | "stroke";
export type ShapeForm = "round" | "tube";
export type Point = [number, number];

export interface ShapeStyle {
  kind: ShapeKind;
  points: Point[];
  /** Dark to light. One colour gives a flat shape. */
  ramp: number[];
  /** Stroke only: widths spread evenly from the first point to the last. */
  widths?: number[];
  form?: ShapeForm;
  outline?: number;
  dither?: boolean;
}

/** Which pixels a shape covers, and the surface direction at a point: x and y across the canvas, z towards the viewer. */
interface Geometry {
  box: [number, number, number, number];
  covers(x: number, y: number): boolean;
  /** inset is how far the visible surface starts inside the edge: the outline's width, or 0. */
  surface(inset: number): (x: number, y: number) => [number, number, number];
  /** Pixels to add whatever covers() says, so thin strokes never break up. */
  spine?: Point[];
}

/** Extra pixels worked out around the canvas, so a trimmed shape matches the same shape drawn whole. */
const MARGIN = 5;
/** Straight pieces per curved segment, and the most a whole curve is cut into. */
const CURVE_STEPS = 8;
const CURVE_PIECES = 128;
/** Cells in the grid that works out a blob's volume, whatever the blob's size. */
const VOLUME_CELLS = 5000;

const dist = (ax: number, ay: number, bx: number, by: number) =>
  Math.sqrt((ax - bx) * (ax - bx) + (ay - by) * (ay - by));

/** A centripetal Catmull-Rom curve through the points: smooth, and free of loops when they are unevenly spaced. */
function smooth(points: Point[], closed: boolean): Point[] {
  const n = points.length;
  if (n < 3) return points;
  const at = (i: number): Point => {
    if (closed) return points[(i + n) % n]!;
    if (i >= 0 && i < n) return points[i]!;
    // Past an open end, continue in a straight line
    const [end, next] = i < 0 ? [points[0]!, points[1]!] : [points[n - 1]!, points[n - 2]!];
    return [2 * end[0] - next[0], 2 * end[1] - next[1]];
  };
  const pieces = Math.min(CURVE_STEPS, Math.floor(CURVE_PIECES / n));
  const out: Point[] = [];
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const p = [at(i - 1), at(i), at(i + 1), at(i + 2)] as const;
    const gap = (a: Point, b: Point) => Math.sqrt(dist(a[0], a[1], b[0], b[1]));
    const t1 = gap(p[0], p[1]);
    const t2 = t1 + gap(p[1], p[2]);
    const t3 = t2 + gap(p[2], p[3]);
    const mix = (a: Point, b: Point, ta: number, tb: number, t: number): Point => {
      const u = (t - ta) / (tb - ta);
      return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
    };
    for (let k = 0; k < pieces; k++) {
      const t = t1 + ((t2 - t1) * k) / pieces;
      const a1 = mix(p[0], p[1], 0, t1, t);
      const a2 = mix(p[1], p[2], t1, t2, t);
      const a3 = mix(p[2], p[3], t2, t3, t);
      out.push(mix(mix(a1, a2, 0, t2, t), mix(a2, a3, t1, t3, t), t1, t2, t));
    }
  }
  if (!closed) out.push(points[n - 1]!);
  return out;
}

/** One straight piece of a path, with what the distance checks need worked out once: they run for every pixel. */
interface Piece {
  x: number;
  y: number;
  dx: number;
  dy: number;
  len2: number;
}

const piece = (a: Point, b: Point): Piece => {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  return { x: a[0], y: a[1], dx, dy, len2: dx * dx + dy * dy };
};

/** How far along a piece (0..1) the closest point to (x, y) lies. */
function along(x: number, y: number, p: Piece): number {
  if (p.len2 === 0) return 0;
  const t = ((x - p.x) * p.dx + (y - p.y) * p.dy) / p.len2;
  return Math.max(0, Math.min(1, t));
}

function boxOf(points: Point[], grow: number): [number, number, number, number] {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [Math.min(...xs) - grow, Math.min(...ys) - grow, Math.max(...xs) + grow, Math.max(...ys) + grow];
}

/** An upright or lying cylinder that fills the shape: turned towards the sides, straight along its longer axis. */
function cylinder([x0, y0, x1, y1]: Geometry["box"], spanAt: (at: number, upright: boolean) => [number, number]) {
  const upright = y1 - y0 >= x1 - x0;
  return (x: number, y: number): [number, number, number] => {
    const [from, to] = spanAt(upright ? y : x, upright);
    const half = Math.max(0.5, (to - from) / 2);
    const u = Math.max(-1, Math.min(1, ((upright ? x : y) - (from + to) / 2) / half));
    const z = Math.sqrt(1 - u * u);
    return upright ? [u, 0, z] : [0, u, z];
  };
}

/** Signed distance to a closed outline: positive inside. */
function insideBy(edge: Piece[], x: number, y: number): number {
  let best = Number.POSITIVE_INFINITY;
  let within = false;
  for (const p of edge) {
    if (p.y > y !== p.y + p.dy > y && x < (p.dx * (y - p.y)) / p.dy + p.x) within = !within;
    const t = along(x, y, p);
    const dx = p.x + p.dx * t - x;
    const dy = p.y + p.dy * t - y;
    const d = dx * dx + dy * dy;
    if (d < best) best = d;
  }
  return within ? Math.sqrt(best) : -Math.sqrt(best);
}

/**
 * Inflates a closed outline like a balloon: solves for the height of a membrane fixed at the edge. An ellipse comes out
 * as an exact ellipsoid, and lobes and waists swell and dip smoothly, without the ridges a distance to the edge gives.
 */
function inflate(edge: Piece[], box: Geometry["box"], inset: number) {
  const w = box[2] - box[0];
  const h = box[3] - box[1];
  const cell = Math.max(0.5, Math.sqrt((w * h) / VOLUME_CELLS), Math.max(w, h) / 400);
  const cols = Math.ceil(w / cell) + 3;
  const rows = Math.ceil(h / cell) + 3;
  const ox = box[0] - cell;
  const oy = box[1] - cell;
  const solid = new Uint8Array(cols * rows);
  for (let r = 1; r < rows - 1; r++)
    for (let q = 1; q < cols - 1; q++)
      if (insideBy(edge, ox + q * cell, oy + r * cell) > inset) solid[r * cols + q] = 1;
  const height = new Float64Array(cols * rows);
  const n = Math.min(cols, rows);
  const relax = 2 / (1 + Math.PI / n);
  for (let round = 0; round < n * 2; round++)
    for (let i = cols; i < cols * (rows - 1); i++) {
      if (!solid[i]) continue;
      const settled = (height[i - 1]! + height[i + 1]! + height[i - cols]! + height[i + cols]! + 1) / 4;
      height[i] = Math.max(0, height[i]! + relax * (settled - height[i]!));
    }
  const read = (x: number, y: number): number => {
    const q = Math.max(0, Math.min(cols - 1.001, (x - ox) / cell));
    const r = Math.max(0, Math.min(rows - 1.001, (y - oy) / cell));
    const i = Math.floor(r) * cols + Math.floor(q);
    const fq = q % 1;
    const fr = r % 1;
    return (
      (height[i]! * (1 - fq) + height[i + 1]! * fq) * (1 - fr) +
      (height[i + cols]! * (1 - fq) + height[i + cols + 1]! * fq) * fr
    );
  };
  return (x: number, y: number): [number, number, number] => {
    const dx = (read(x + cell, y) - read(x - cell, y)) / 2;
    const dy = (read(x, y + cell) - read(x, y - cell)) / 2;
    return [-dx, -dy, Math.sqrt(read(x, y))];
  };
}

function ellipseGeometry([a, b]: Point[], form: ShapeForm): Geometry {
  const cx = (a![0] + b![0]) / 2;
  const cy = (a![1] + b![1]) / 2;
  // Both corner pixels belong to the box
  const rx = Math.abs(a![0] - b![0]) / 2 + 0.5;
  const ry = Math.abs(a![1] - b![1]) / 2 + 0.5;
  const box: Geometry["box"] = [cx - rx, cy - ry, cx + rx, cy + ry];
  return {
    box,
    covers: (x, y) => {
      const nx = (x - cx) / rx;
      const ny = (y - cy) / ry;
      return nx * nx + ny * ny <= 1.0001;
    },
    surface: (inset) => {
      const sx = Math.max(0.5, rx - inset);
      const sy = Math.max(0.5, ry - inset);
      if (form === "tube") {
        return cylinder(box, (at, upright) => {
          const [c1, c2, s1, s2] = upright ? [cx, cy, sx, sy] : [cy, cx, sy, sx];
          const v = (at - c2) / s2;
          const half = s1 * Math.sqrt(Math.max(0, 1 - v * v));
          return [c1 - half, c1 + half];
        });
      }
      return (x, y) => {
        const nx = (x - cx) / sx;
        const ny = (y - cy) / sy;
        // The ellipsoid's own direction, with the two radii evened out so long shapes still catch the light at the ends
        const len = Math.sqrt(nx * nx + ny * ny);
        const u = Math.min(1, len);
        return len === 0 ? [0, 0, 1] : [(nx / len) * u, (ny / len) * u, Math.sqrt(1 - u * u)];
      };
    },
  };
}

function closedGeometry(kind: "polygon" | "blob", points: Point[], form: ShapeForm): Geometry {
  const corners = kind === "blob" ? smooth(points, true) : points;
  const edge = corners.map((p, i) => piece(p, corners[(i + 1) % corners.length]!));
  // A blob covers its edge pixels whole, like an ellipse. A polygon takes a little less, so its points stay sharp
  const reach = kind === "blob" ? 0.5 : 0.35;
  const box = boxOf(corners, 0.5);
  return {
    box,
    covers: (x, y) => insideBy(edge, x, y) >= -reach,
    surface: (inset) => {
      if (form === "round") return inflate(edge, box, inset - 0.5);
      return cylinder(box, (at, upright) => {
        const [along1, across] = upright ? [1, 0] : [0, 1];
        let from = Number.POSITIVE_INFINITY;
        let to = Number.NEGATIVE_INFINITY;
        for (const [i, a] of corners.entries()) {
          const b = corners[(i + 1) % corners.length]!;
          const [lo, hi] = a[along1]! < b[along1]! ? [a, b] : [b, a];
          if (at < lo[along1]! || at > hi[along1]!) continue;
          const span = hi[along1]! - lo[along1]!;
          for (const t of span === 0 ? [0, 1] : [(at - lo[along1]!) / span]) {
            const p = lo[across]! + (hi[across]! - lo[across]!) * t;
            from = Math.min(from, p);
            to = Math.max(to, p);
          }
        }
        if (from > to) return [upright ? box[0] : box[1], upright ? box[2] : box[3]];
        return [from - 0.5 + inset, to + 0.5 - inset];
      });
    },
  };
}

/** The path with a point added wherever a width applies, so no width falls unseen between two points. */
function splitAtWidths(path: Point[], count: number): Point[] {
  const lengths = path.slice(1).map((b, i) => dist(path[i]![0], path[i]![1], b[0], b[1]));
  const total = lengths.reduce((sum, len) => sum + len, 0);
  const out: Point[] = [path[0]!];
  let before = 0;
  let next = 1;
  lengths.forEach((len, i) => {
    const [a, b] = [path[i]!, path[i + 1]!];
    for (; next < count - 1 && (total * next) / (count - 1) < before + len - 1e-6; next++) {
      const t = ((total * next) / (count - 1) - before) / len;
      if (t > 1e-6) out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
    out.push(b);
    before += len;
  });
  return out;
}

function strokeGeometry(points: Point[], widths: number[], form: ShapeForm): Geometry {
  const curve = smooth(points, false);
  const path = splitAtWidths(curve, widths.length);
  const lengths = [0];
  for (let i = 1; i < path.length; i++)
    lengths.push(lengths[i - 1]! + dist(path[i]![0], path[i]![1], path[i - 1]![0], path[i - 1]![1]));
  const total = lengths.at(-1)! || 1;
  const radius = lengths.map((len) => {
    const at = (len / total) * (widths.length - 1);
    const i = Math.min(widths.length - 1, Math.floor(at));
    const next = widths[Math.min(widths.length - 1, i + 1)]!;
    return (widths[i]! + (next - widths[i]!) * (at - i)) / 2;
  });
  const pieces = path
    .slice(1)
    .map((b, i) => ({ ...piece(path[i]!, b), r: radius[i]!, dr: radius[i + 1]! - radius[i]! }));
  /** The offset from the path's nearest piece, in radii: 1 is the edge. Also that piece's direction. */
  const nearest = (x: number, y: number, inset: number) => {
    const best = { u: Number.POSITIVE_INFINITY, x: 0, y: 0, r: 0, on: pieces[0]! };
    for (const p of pieces) {
      const t = along(x, y, p);
      const full = p.r + p.dr * t;
      const r = Math.max(0.5, full - inset);
      const ox = (x - p.x - p.dx * t) / r;
      const oy = (y - p.y - p.dy * t) / r;
      const u = ox * ox + oy * oy;
      if (u >= best.u) continue;
      best.u = u;
      best.x = ox;
      best.y = oy;
      best.r = full;
      best.on = p;
    }
    return best;
  };
  const spine: Point[] = [];
  for (let i = 1; i < curve.length; i++) {
    const [a, b] = [curve[i - 1]!, curve[i]!];
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]))));
    for (let k = 0; k <= steps; k++) {
      const p: Point = [
        Math.floor(a[0] + ((b[0] - a[0]) * k) / steps + 0.5),
        Math.floor(a[1] + ((b[1] - a[1]) * k) / steps + 0.5),
      ];
      const last = spine.at(-1);
      if (last && last[0] === p[0] && last[1] === p[1]) continue;
      // Cut corners: a pixel between two that already touch diagonally would double the line
      const before = spine.at(-2);
      if (before && Math.abs(before[0] - p[0]) === 1 && Math.abs(before[1] - p[1]) === 1) spine.pop();
      spine.push(p);
    }
  }
  return {
    box: boxOf(path, Math.max(...widths) / 2 + 1),
    spine,
    covers: (x, y) => {
      // The nudge settles ties, so a width of 2 centred on a pixel is 2 pixels and not 1 or 3
      const near = nearest(x + 0.001, y + 0.001, 0);
      return near.r >= 0.8 && near.u <= 1;
    },
    surface: (inset) => (x, y) => {
      const near = nearest(x, y, inset);
      let [nx, ny] = [near.x, near.y];
      if (form === "tube") {
        // Keep only the part that points across the stroke, so its ends look cut instead of rounded
        const len = Math.sqrt(near.on.len2) || 1;
        const [px, py] = [-near.on.dy / len, near.on.dx / len];
        const across = nx * px + ny * py;
        [nx, ny] = [px * across, py * across];
      }
      const len = Math.sqrt(nx * nx + ny * ny);
      if (len > 1) [nx, ny] = [nx / len, ny / len];
      return [nx, ny, Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny))];
    },
  };
}

/** A set of pixels in a window around the canvas. */
class Mask {
  readonly bits: Uint8Array;
  constructor(
    readonly x0: number,
    readonly y0: number,
    readonly w: number,
    readonly h: number
  ) {
    this.bits = new Uint8Array(w * h);
  }
  has(x: number, y: number): boolean {
    return (
      x >= this.x0 && y >= this.y0 && x < this.x0 + this.w && y < this.y0 + this.h && this.bits[this.at(x, y)] === 1
    );
  }
  at(x: number, y: number): number {
    return (y - this.y0) * this.w + x - this.x0;
  }
  each(run: (x: number, y: number) => void): void {
    for (let y = this.y0; y < this.y0 + this.h; y++) for (let x = this.x0; x < this.x0 + this.w; x++) run(x, y);
  }
  /** How many of the four pixels beside (x, y) are set. */
  beside(x: number, y: number): number {
    return SIDES.filter(([dx, dy]) => this.has(x + dx, y + dy)).length;
  }
}

const SIDES: ReadonlyArray<Point> = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];

/** Smooths a curved edge: fills single-pixel notches, takes off doubled corners and single-pixel bumps except along a stroke's spine. */
function cleanEdge(m: Mask, spine: Point[]): void {
  const change = (value: 0 | 1, test: (x: number, y: number) => boolean) => {
    const hits: number[] = [];
    m.each((x, y) => {
      if (test(x, y)) hits.push(m.at(x, y));
    });
    for (const i of hits) m.bits[i] = value;
  };
  change(1, (x, y) => !m.has(x, y) && m.beside(x, y) >= 3);
  change(
    0,
    (x, y) =>
      m.has(x, y) &&
      m.beside(x, y) === 1 &&
      !spine.some((t) => t[0] === x && t[1] === y) &&
      SIDES.some(([dx, dy]) => m.has(x + dx, y + dy) && m.beside(x + dx, y + dy) >= 3)
  );
  const edge = (x: number, y: number) => m.has(x, y) && m.beside(x, y) < 4;
  change(0, (x, y) => {
    if (!edge(x, y)) return false;
    const touching: Point[] = [];
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && edge(x + dx, y + dy)) touching.push([dx, dy]);
    return touching.length === 2 && touching.some(([, dy]) => dy === 0) && touching.some(([dx]) => dx === 0);
  });
}

/** Towards the light. It sits in front of the art as well as to the side, so most of a form is lit. */
function lightVector(light: Light): [number, number, number] {
  const x = light.includes("left") ? -1 : light.includes("right") ? 1 : 0;
  const y = light.includes("top") ? -1 : light.includes("bottom") ? 1 : 0;
  const side = 0.72 / Math.sqrt(x * x + y * y);
  return [x * side, y * side, Math.sqrt(1 - 0.72 * 0.72)];
}

/** Brightness at which the ramp starts and ends: anything darker or lighter gets the first or last colour. */
const DARKEST = -0.2;
const LIGHTEST = 1.1;

function assertShape(c: CanvasState, s: ShapeStyle): Point[] {
  const { kind, points, ramp, widths } = s;
  const [min, max] = kind === "ellipse" ? [2, 2] : [kind === "stroke" ? 2 : 3, MAX_SHAPE_POINTS];
  if (points.length < min || points.length > max) {
    const need = kind === "ellipse" ? "2 points, opposite corners of its box" : `${min} to ${max} points`;
    throw new Error(`kind ${kind} needs ${need}; got ${points.length}.`);
  }
  points.forEach((p, i) => {
    for (const n of p)
      if (!Number.isFinite(n) || Math.abs(n) > MAX_COORD)
        throw new Error(`points[${i}] must be between -${MAX_COORD} and ${MAX_COORD}, got ${n}.`);
  });
  if (widths && kind !== "stroke") throw new Error(`widths only works with kind stroke, not ${kind}.`);
  if (widths && (widths.length < 1 || widths.length > MAX_SHAPE_POINTS))
    throw new Error(`widths needs 1 to ${MAX_SHAPE_POINTS} numbers.`);
  for (const w of widths ?? [])
    if (!(w >= 1 && w <= MAX_COORD)) throw new Error(`widths must be between 1 and ${MAX_COORD}, got ${w}.`);
  if (ramp.length < 1) throw new Error("ramp needs at least one colour.");
  ramp.forEach((ci, i) => {
    assertColor(c, ci, `ramp[${i}]`);
  });
  if (s.outline !== undefined) assertColor(c, s.outline, "outline");
  // Repeated points have no direction between them
  const kept = points.filter((p, i) => i === 0 || p[0] !== points[i - 1]![0] || p[1] !== points[i - 1]![1]);
  if (kind !== "ellipse" && kind !== "stroke") {
    while (kept.length > 1 && kept[0]![0] === kept.at(-1)![0] && kept[0]![1] === kept.at(-1)![1]) kept.pop();
    if (kept.length < 3) throw new Error(`kind ${kind} needs at least 3 different points.`);
  }
  if (kept.length === 1) kept.push(kept[0]!);
  return kept;
}

/** Draws one lit part; returns how many pixels it set. The outline sits on the part's own edge pixels. */
export function shape(c: CanvasState, s: ShapeStyle, light: Light = "top-left"): number {
  const points = assertShape(c, s);
  const form = s.form ?? "round";
  const geo =
    s.kind === "ellipse"
      ? ellipseGeometry(points, form)
      : s.kind === "stroke"
        ? strokeGeometry(points, s.widths ?? [1], form)
        : closedGeometry(s.kind, points, form);

  const [x0, x1] = clipRange(Math.floor(geo.box[0]) - 1, Math.ceil(geo.box[2]) + 2, c.width, MARGIN);
  const [y0, y1] = clipRange(Math.floor(geo.box[1]) - 1, Math.ceil(geo.box[3]) + 2, c.height, MARGIN);
  if (x1 <= x0 || y1 <= y0) return 0;
  const mask = new Mask(x0, y0, x1 - x0, y1 - y0);
  mask.each((x, y) => {
    if (geo.covers(x, y)) mask.bits[mask.at(x, y)] = 1;
  });
  for (const [x, y] of geo.spine ?? []) if (x >= x0 && y >= y0 && x < x1 && y < y1) mask.bits[mask.at(x, y)] = 1;
  if (s.kind !== "polygon") cleanEdge(mask, geo.spine ?? []);

  const outlined = (x: number, y: number) => s.outline !== undefined && mask.beside(x, y) < 4;
  // The band of the ramp each inside pixel gets; -1 elsewhere
  const bands = new Int16Array(mask.bits.length).fill(-1);
  const top = s.ramp.length - 1;
  const surface = top > 0 ? geo.surface(s.outline === undefined ? 0 : 0.7) : undefined;
  const [lx, ly, lz] = lightVector(light);
  mask.each((x, y) => {
    if (!mask.has(x, y) || outlined(x, y)) return;
    let band = 0;
    if (surface) {
      const [nx, ny, nz] = surface(x, y);
      const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
      const bright = len === 0 ? lz : (nx * lx + ny * ly + nz * lz) / len;
      let at = ((bright - DARKEST) / (LIGHTEST - DARKEST)) * s.ramp.length;
      if (s.dither) at += (BAYER4[((y % 4) + 4) % 4]![((x % 4) + 4) % 4]! + 0.5) / 16 - 0.5;
      band = Math.max(0, Math.min(top, Math.floor(at)));
    }
    bands[mask.at(x, y)] = band;
  });
  if (surface && !s.dither) settleLonePixels(mask, bands);

  let n = 0;
  mask.each((x, y) => {
    if (!mask.has(x, y) || !inside(c, x, y)) return;
    const band = bands[mask.at(x, y)]!;
    c.pixels[y]![x] = band < 0 ? s.outline! : s.ramp[band]!;
    n++;
  });
  return n;
}

/** A pixel whose neighbours all share another band joins them. */
function settleLonePixels(mask: Mask, bands: Int16Array): void {
  const before = Int16Array.from(bands);
  mask.each((x, y) => {
    const i = mask.at(x, y);
    if (before[i]! < 0) return;
    const near = SIDES.filter(([dx, dy]) => mask.has(x + dx, y + dy))
      .map(([dx, dy]) => before[mask.at(x + dx, y + dy)]!)
      .filter((b) => b >= 0);
    if (near.length >= 3 && near.every((b) => b === near[0]) && near[0] !== before[i]) bands[i] = near[0]!;
  });
}
