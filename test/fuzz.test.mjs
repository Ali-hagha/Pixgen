// Fuzz-style tests with a seeded random generator, so any failure is reproducible: print the seed, rerun with
// PIXGEN_FUZZ_SEED=<seed>. Random draw steps must either work or fail with a plain Error, and never leave the canvas
// the wrong size or holding colours outside the palette. Random edits to sprite files must parse or be rejected
// cleanly, never crash with a TypeError.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { applyStep } from "../dist/ops.js";
import { cloneCanvas, newCanvas, parseSprite, serializeSprite } from "../dist/sprite.js";

const SEED = Number(process.env.PIXGEN_FUZZ_SEED ?? 20261219);
const ROUNDS = Number(process.env.PIXGEN_FUZZ_ROUNDS ?? 400);

/** mulberry32: small, fast, seedable. */
function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = (xs) => xs[int(0, xs.length - 1)];
  return { next, int, pick, bool: () => next() < 0.5 };
}

const PAL = ["#00000000", "#FF0000FF", "#00FF00FF", "#0000FFFF", "#FFFFFFFF", "#000000FF"];

function randomStep(r, c, colors) {
  // Mostly sensible values, sometimes far off the canvas or invalid, to reach the error paths too
  const coord = () => (r.next() < 0.85 ? r.int(-4, Math.max(c.width, c.height) + 4) : r.int(-5000, 5000));
  const size = () => (r.next() < 0.9 ? r.int(1, Math.max(c.width, c.height) + 4) : r.int(-2, 5000));
  const color = () => (r.next() < 0.95 ? r.int(0, colors - 1) : r.int(-1, colors + 2));
  const solid = () => (r.next() < 0.95 ? r.int(1, colors - 1) : r.int(-1, colors + 2));
  const op = r.pick([
    "pixels",
    "rect",
    "rounded_rect",
    "line",
    "ellipse",
    "shape",
    "shade",
    "texture",
    "fill",
    "dither",
    "shift",
    "mirror_x",
    "mirror_y",
    "outline",
    "sel_outline",
    "bevel",
    "drop_shadow",
    "panel",
    "pixmap",
    "replace",
    "clear",
  ]);
  switch (op) {
    case "pixels":
      return {
        op,
        pixels: Array.from({ length: r.int(1, 8) }, () => [r.int(-1, c.width), r.int(-1, c.height), color()]),
      };
    case "rect":
    case "ellipse":
      return { op, x: coord(), y: coord(), width: size(), height: size(), color: color(), filled: r.bool() };
    case "rounded_rect":
      return {
        op,
        x: coord(),
        y: coord(),
        width: size(),
        height: size(),
        radius: r.int(0, 8),
        color: color(),
        filled: r.bool(),
      };
    case "shape": {
      const kind = r.pick(["ellipse", "polygon", "blob", "stroke"]);
      const count = r.next() < 0.95 ? (kind === "ellipse" ? 2 : r.int(3, 9)) : r.int(0, 40);
      return {
        op,
        kind,
        points: Array.from({ length: count }, () => [coord() + (r.bool() ? 0.5 : 0), coord()]),
        ramp: Array.from({ length: r.int(1, 5) }, color),
        ...(kind === "stroke" || r.next() < 0.05
          ? { widths: Array.from({ length: r.int(1, 4) }, () => r.int(1, 12)) }
          : {}),
        ...(r.bool() ? { outline: color() } : {}),
        form: r.pick(["round", "tube"]),
        dither: r.bool(),
      };
    }
    case "shade":
      return {
        op,
        ramp:
          r.next() < 0.9
            ? r.pick([
                [1, 2, 3],
                [4, 5],
                [1, 2, 3, 4, 5],
              ])
            : [color(), color()],
        by: r.int(-3, 3),
        ...(r.bool()
          ? {
              kind: "ellipse",
              points: [
                [coord(), coord()],
                [coord(), coord()],
              ],
            }
          : {}),
      };
    case "texture":
      return {
        op,
        pattern: r.pick(["wood", "weave"]),
        ramp: r.pick([
          [1, 2, 3],
          [5, 4],
          [1, 2, 3, 4, 5],
        ]),
        ...(r.bool() ? { size: r.next() < 0.95 ? r.int(2, 9) : r.int(-1, 5000) } : {}),
        seed: r.int(-50, 50),
      };
    case "line":
      return { op, x1: coord(), y1: coord(), x2: coord(), y2: coord(), color: color() };
    case "fill":
      return { op, x: r.int(-1, c.width), y: r.int(-1, c.height), color: color() };
    case "dither":
      return {
        op,
        x: coord(),
        y: coord(),
        width: size(),
        height: size(),
        colorA: color(),
        colorB: color(),
        pattern: r.pick(["checker", "bayer25", "bayer75"]),
        onlyNonZero: r.bool(),
      };
    case "shift":
      return { op, dx: r.int(-20, 20), dy: r.int(-20, 20), wrap: r.bool() };
    case "mirror_x":
      return { op, from: r.pick(["left", "right"]) };
    case "mirror_y":
      return { op, from: r.pick(["top", "bottom"]) };
    case "outline":
      return { op, color: solid(), corners: r.bool() };
    case "sel_outline":
      return { op, map: { [String(r.int(1, colors - 1))]: solid() }, fallbackColor: color(), corners: r.bool() };
    case "bevel":
      return { op, highlight: color(), shadow: color(), ...(r.bool() ? { onlyIndex: solid() } : {}) };
    case "drop_shadow":
      return { op, color: solid(), dx: r.int(-3, 3), dy: r.int(-3, 3) };
    case "panel":
      return {
        op,
        x: coord(),
        y: coord(),
        width: r.int(3, 40),
        height: r.int(3, 40),
        fill: color(),
        outline: color(),
        highlight: color(),
        shadow: color(),
        bottom: r.int(0, 3),
        cut: r.int(0, 3),
      };
    case "pixmap": {
      const rows = Array.from({ length: r.int(1, 5) }, () =>
        Array.from({ length: r.int(1, 6) }, () => r.pick([".", " ", "a", "b", "z"])).join("")
      );
      return { op, x: r.int(-2, c.width), y: r.int(-2, c.height), rows, key: { a: color(), b: solid() } };
    }
    case "replace":
      return { op, from: color(), to: color() };
    default:
      return { op };
  }
}

function assertCanvasValid(c, width, height, colors, context) {
  assert.equal(c.width, width, context);
  assert.equal(c.height, height, context);
  assert.equal(c.pixels.length, height, context);
  for (const row of c.pixels) {
    assert.equal(row.length, width, context);
    for (const v of row) assert.ok(Number.isInteger(v) && v >= 0 && v < colors, `${context}: pixel ${v}`);
  }
}

describe(`Fuzz (seed ${SEED}, ${ROUNDS} rounds)`, () => {
  it("random draw steps keep the canvas valid and only throw plain Errors", () => {
    const r = rng(SEED);
    let applied = 0;
    let refused = 0;
    for (let round = 0; round < ROUNDS; round++) {
      const width = r.int(1, 40);
      const height = r.int(1, 40);
      const c = newCanvas("fuzz", width, height, PAL);
      const memory = {};
      for (let i = 0; i < 12; i++) {
        const step = randomStep(r, c, PAL.length);
        if (r.next() < 0.3) {
          step.clip = {
            ...(r.bool() ? { last: true } : {}),
            ...(r.bool() ? { rect: [r.int(-5, 40), r.int(-5, 40), r.int(1, 40), r.int(1, 40)] } : {}),
            ...(r.bool() ? { colors: [r.int(0, 5), r.int(0, 5)] } : {}),
          };
        }
        const before = cloneCanvas(c);
        const context = `round ${round}, step ${JSON.stringify(step)}`;
        try {
          applyStep(c, step, undefined, undefined, memory);
          applied++;
        } catch (err) {
          assert.equal(err.constructor, Error, `${context}: ${err}`);
          assert.ok(err.message.length > 0, context);
          refused++;
          // A refused step may have drawn part-way (draw works on a copy); keep fuzzing from the last good state
          c.pixels = before.pixels;
        }
        assertCanvasValid(c, width, height, PAL.length, context);
      }
    }
    assert.ok(applied > ROUNDS * 6, `most steps should work (applied ${applied}, refused ${refused})`);
    assert.ok(refused > 0, "some steps should be refused");
  });

  it("serialized sprites round-trip exactly", () => {
    const r = rng(SEED + 1);
    for (let round = 0; round < ROUNDS / 4; round++) {
      const c = newCanvas(`s${round}`, r.int(1, 64), r.int(1, 64), PAL);
      for (const row of c.pixels) for (let x = 0; x < row.length; x++) row[x] = r.int(0, PAL.length - 1);
      const back = parseSprite(serializeSprite(c));
      assert.deepEqual(back.pixels, c.pixels);
      assert.deepEqual([back.width, back.height, back.palette], [c.width, c.height, c.palette]);
    }
  });

  it("mutated sprite files parse to a valid sprite or fail with a clear Error", () => {
    const r = rng(SEED + 2);
    const base = newCanvas("base", 8, 6, PAL);
    base.pixels[2][3] = 1;
    const good = JSON.parse(serializeSprite(base));
    const junk = () => r.pick([null, true, -1, 0, 1e9, 2.5, "", "x", "#GGGGGG", [], {}, ["#00000000"], "........"]);
    const mutations = [
      (f) => {
        f.width = junk();
      },
      (f) => {
        f.height = junk();
      },
      (f) => {
        f.rows = junk();
      },
      (f) => {
        f.palette = junk();
      },
      (f) => {
        f.format = junk();
      },
      (f) => {
        f.version = junk();
      },
      (f) => {
        f.slice9 = junk();
      },
      (f) => {
        f.name = junk();
      },
      (f) => {
        f.rows[r.int(0, f.rows.length - 1)] = junk();
      },
      (f) => {
        f.palette[r.int(0, f.palette.length - 1)] = junk();
      },
      (f) => {
        f.rows.push("Z".repeat(8));
      },
      (f) => {
        f.rows[0] = "9".repeat(8);
      },
      (f) => {
        delete f[r.pick(Object.keys(f))];
      },
    ];
    let accepted = 0;
    for (let round = 0; round < ROUNDS; round++) {
      const f = structuredClone(good);
      for (let i = r.int(1, 3); i > 0; i--) {
        try {
          r.pick(mutations)(f);
        } catch {
          // An earlier mutation replaced the field this one edits; skip it
        }
      }
      let text = JSON.stringify(f);
      if (r.next() < 0.1) text = text.slice(0, r.int(0, text.length));
      try {
        const c = parseSprite(text, "fuzz.pxdef.json");
        assertCanvasValid(c, c.width, c.height, c.palette.length, `round ${round}: ${text}`);
        accepted++;
      } catch (err) {
        assert.equal(err.constructor, Error, `round ${round}: ${text}\n${err.stack}`);
      }
    }
    assert.ok(accepted > 0, "harmless mutations (such as a new name) should still parse");
  });
});
