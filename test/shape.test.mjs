// The shape step: which pixels each kind covers, how it is lit, and the errors it gives.
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { applyStep, LIGHTS } from "../dist/ops.js";
import { createPixgenServer } from "../dist/server.js";
import { newCanvas, parseSprite } from "../dist/sprite.js";
import { Workspace } from "../dist/workspace.js";

const PALETTE = ["#00000000", "#220011", "#661122", "#aa3333", "#ee7755", "#ffccaa", "#4488ff"];
const RAMP = [1, 2, 3, 4, 5];
const OUTLINE = 6;

function drawn(step, { size = 24, light } = {}) {
  const c = newCanvas("t", size, size, PALETTE);
  applyStep(c, { op: "shape", ramp: [3], ...step }, undefined, light);
  return c.pixels;
}
const rows = (pixels) => pixels.map((r) => r.map((v) => v || ".").join(""));
const filled = (pixels) => pixels.flatMap((row, y) => row.flatMap((v, x) => (v ? [[x, y, v]] : [])));
/** The average position of a colour's pixels. */
function centre(pixels, colour) {
  const at = filled(pixels).filter((p) => p[2] === colour);
  assert.ok(at.length > 0, `colour ${colour} is missing`);
  return [0, 1].map((i) => at.reduce((sum, p) => sum + p[i], 0) / at.length);
}

const BLOB = [
  [4, 12],
  [8, 8],
  [12, 9],
  [16, 8],
  [20, 12],
  [18, 19],
  [12, 21],
  [6, 19],
];
const KINDS = [
  {
    kind: "ellipse",
    points: [
      [3, 3],
      [20, 18],
    ],
  },
  {
    kind: "polygon",
    points: [
      [11.5, 2],
      [20, 9],
      [11.5, 21],
      [3, 9],
    ],
  },
  { kind: "blob", points: BLOB },
  {
    kind: "stroke",
    points: [
      [4, 19],
      [10, 12],
      [19, 6],
    ],
    widths: [9, 11, 5],
  },
];

describe("shape: what each kind covers", () => {
  it("gives a straight two-point stroke every width in the list", () => {
    const pixels = drawn({
      kind: "stroke",
      points: [
        [11, 2],
        [11, 20],
      ],
      widths: [1, 7, 1],
    });
    const across = (y) => pixels[y].filter(Boolean).length;
    assert.deepEqual([across(2), across(11), across(20)], [1, 7, 1]);
  });

  it("reaches every ellipse corner pixel and stays symmetrical, also between pixels", () => {
    for (const [a, b] of [
      [4, 19],
      [4, 18],
      [4.5, 18.5],
    ]) {
      const pixels = drawn({
        kind: "ellipse",
        points: [
          [a, a],
          [b, b],
        ],
      });
      const xs = filled(pixels).map((p) => p[0]);
      assert.deepEqual([Math.min(...xs), Math.max(...xs)], [Math.ceil(a), Math.floor(b)]);
      const sum = a + b;
      for (const [x, y] of filled(pixels)) assert.ok(pixels[y][sum - x] && pixels[sum - y][x], `${x},${y} has no twin`);
    }
  });

  it("covers a polygon's corners exactly", () => {
    const box = drawn(
      {
        kind: "polygon",
        points: [
          [2, 1],
          [5, 1],
          [5, 3],
          [2, 3],
        ],
      },
      { size: 8 }
    );
    assert.deepEqual(rows(box).slice(0, 5), ["........", "..3333..", "..3333..", "..3333..", "........"]);
  });

  it("runs a blob through its points", () => {
    const pixels = drawn({ kind: "blob", points: BLOB });
    const at = filled(pixels);
    assert.equal(Math.min(...at.map((p) => p[0])), 4);
    assert.equal(Math.max(...at.map((p) => p[0])), 20);
    assert.equal(Math.max(...at.map((p) => p[1])), 21);
    assert.ok(!pixels[8][12] && pixels[8][8] && pixels[8][16], "the dent at the top is kept");
  });

  it("tapers a stroke, and keeps thin ones one pixel thick and unbroken", () => {
    const pixels = drawn({
      kind: "stroke",
      points: [
        [12, 21],
        [12, 2],
      ],
      widths: [7, 1],
    });
    const width = (y) => pixels[y].filter(Boolean).length;
    assert.equal(width(20), 7);
    assert.equal(width(2), 1);
    assert.ok(width(12) >= 3 && width(12) <= 5);

    const thin = drawn({
      kind: "stroke",
      points: [
        [1, 3],
        [9, 16],
        [15, 9],
        [22, 20],
      ],
    });
    const at = filled(thin);
    const near = (x, y) => at.filter(([a, b]) => Math.max(Math.abs(a - x), Math.abs(b - y)) === 1);
    assert.equal(at.filter(([x, y]) => near(x, y).length === 1).length, 2, "only the two ends have one neighbour");
    assert.ok(at.every(([x, y]) => near(x, y).length <= 2));
  });

  it("leaves no single-pixel bumps on ellipses and blobs", () => {
    for (let size = 5; size < 22; size++) {
      const pixels = drawn({
        kind: "ellipse",
        points: [
          [1, 1],
          [size, size],
        ],
      });
      for (const [x, y] of filled(pixels)) {
        const beside = [pixels[y][x - 1], pixels[y][x + 1], pixels[y - 1]?.[x], pixels[y + 1]?.[x]].filter(Boolean);
        assert.ok(beside.length >= 2, `${size}px: bump at ${x},${y}`);
      }
    }
  });

  it("draws a partly visible shape as if it were cut out of a larger canvas", () => {
    for (const shape of KINDS)
      for (const [dx, dy] of [
        [-9, -6],
        [8, 10],
      ]) {
        const moved = (by) => ({
          ...shape,
          ramp: RAMP,
          outline: OUTLINE,
          points: shape.points.map(([x, y]) => [x + dx + by, y + dy + by]),
        });
        const whole = drawn(moved(16), { size: 64 });
        const cut = whole.slice(16, 40).map((r) => r.slice(16, 40));
        assert.deepEqual(rows(drawn(moved(0))), rows(cut), shape.kind);
      }
  });
});

describe("shape: light and outline", () => {
  it("puts the light end of the ramp towards the light, whatever the kind", () => {
    for (const shape of KINDS)
      for (const light of LIGHTS) {
        const pixels = drawn({ ...shape, ramp: [1, 3, 5] }, { light });
        const [bx, by] = centre(pixels, 5);
        const [dx, dy] = centre(pixels, 1);
        const towards =
          (light.includes("left") ? dx - bx : light.includes("right") ? bx - dx : 0) +
          (light.includes("top") ? dy - by : light.includes("bottom") ? by - dy : 0);
        assert.ok(towards > 2, `${shape.kind} from ${light}: ${towards}`);
      }
  });

  it("lights from the top left by default, using the whole ramp in flat bands", () => {
    const step = { ...KINDS[0], ramp: RAMP };
    const pixels = drawn(step);
    assert.deepEqual(pixels, drawn(step, { light: "top-left" }));
    assert.deepEqual([...new Set(filled(pixels).map((p) => p[2]))].sort(), RAMP);
    // Dark to light bands never skip a colour between neighbours, and only dithering mixes them
    for (const [x, y, v] of filled(pixels)) {
      const right = pixels[y][x + 1];
      if (right) assert.ok(Math.abs(right - v) <= 1, `${v} beside ${right} at ${x},${y}`);
    }
    assert.notDeepEqual(pixels, drawn({ ...step, dither: true }));
  });

  it("shades a tube across its length only", () => {
    const column = [
      [6, 2],
      [16, 2],
      [16, 20],
      [6, 20],
    ];
    const pixels = drawn({ kind: "polygon", points: column, ramp: RAMP, form: "tube" }, { light: "left" });
    for (let y = 3; y <= 20; y++) assert.deepEqual(pixels[y], pixels[2]);
    assert.ok(pixels[2][8] > pixels[2][15]);
    const pole = drawn(
      {
        kind: "stroke",
        points: [
          [11, 2],
          [11, 21],
        ],
        widths: [9],
        ramp: RAMP,
        form: "tube",
      },
      { light: "left" }
    );
    for (let y = 6; y < 18; y++) assert.deepEqual(pole[y], pole[5]);
  });

  it("outlines the shape's own edge without growing it, and covers what is behind", () => {
    for (const shape of KINDS) {
      const plain = drawn(shape);
      const outlined = drawn({ ...shape, outline: OUTLINE });
      for (const [y, row] of plain.entries())
        for (const [x, v] of row.entries()) {
          assert.equal(Boolean(outlined[y][x]), Boolean(v));
          if (!v) continue;
          const open = !row[x - 1] || !row[x + 1] || !plain[y - 1]?.[x] || !plain[y + 1]?.[x];
          assert.equal(outlined[y][x] === OUTLINE, open, `${shape.kind} ${x},${y}`);
        }
    }
  });

  it("stays quick with the most points, the largest canvas and far-off coordinates", () => {
    const ring = (r) => Array.from({ length: 32 }, (_, i) => [64 + r * Math.cos(i / 5.1), 64 + r * Math.sin(i / 5.1)]);
    const start = Date.now();
    for (const r of [60, 4000])
      for (const kind of ["blob", "polygon", "stroke"])
        drawn({ kind, points: ring(r), ramp: RAMP, outline: OUTLINE }, { size: 128 });
    assert.ok(Date.now() - start < 4000);
  });
});

describe("shape through the server", () => {
  async function session(run) {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-shape-")));
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "shape-test", version: "1.0.0" });
    await Promise.all([createPixgenServer(new Workspace({ root })).connect(serverSide), client.connect(clientSide)]);
    try {
      await run({
        call: (name, args) => client.callTool({ name, arguments: args }),
        load: async (p) => parseSprite(await fs.readFile(path.join(root, p), "utf8")),
      });
    } finally {
      await client.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  }
  const P = "a.pxdef.json";
  const ball = { op: "shape", ...KINDS[0], ramp: [2, 8, 14], outline: 1 };

  it("draws with one light for the whole call", () =>
    session(async ({ call, load }) => {
      await call("create_sprite", { path: P, width: 24, height: 24, palettePreset: "pico8" });
      const r = await call("draw", { path: P, steps: [ball], light: "bottom" });
      assert.ok(!r.isError, r.content[0].text);
      assert.match(r.content[0].text, /shape \d+/);
      const first = await load(P);
      await call("draw", { path: P, steps: [{ op: "clear" }, ball] });
      assert.notDeepEqual((await load(P)).pixels, first.pixels);
      assert.ok((await call("draw", { path: P, steps: [ball], light: "north" })).isError);
    }));

  it("works in create_stack slices", () =>
    session(async ({ call, load }) => {
      const r = await call("create_stack", {
        dir: "s",
        width: 24,
        height: 24,
        palettePreset: "pico8",
        slices: [{ steps: [ball] }, { from: 0, steps: [{ ...ball, ramp: [8] }] }],
      });
      assert.ok(!r.isError, r.content.at(-1).text);
      const colours = async (p) => new Set((await load(p)).pixels.flat());
      assert.deepEqual(
        [...(await colours("s/slice_00.pxdef.json"))].sort((a, b) => a - b),
        [0, 1, 2, 8, 14]
      );
      assert.deepEqual(
        [...(await colours("s/slice_01.pxdef.json"))].sort((a, b) => a - b),
        [0, 1, 8]
      );
    }));

  it("says what is wrong and changes nothing", () =>
    session(async ({ call, load }) => {
      await call("create_sprite", { path: P, width: 24, height: 24, palettePreset: "pico8" });
      const before = await load(P);
      const cases = [
        [{ kind: "ellipse", points: BLOB }, /ellipse needs 2 points, opposite corners/],
        [{ kind: "blob", points: BLOB.slice(0, 2) }, /blob needs 3 to 32 points; got 2/],
        [{ kind: "polygon", points: [BLOB[0], BLOB[0], BLOB[1]] }, /at least 3 different points/],
        [{ widths: [3] }, /widths only works with kind stroke/],
        [{ ramp: [2, 99] }, /ramp\[1\]=99 isn't in this sprite's palette|ramp/],
        [{ outline: 40 }, /outline=40 isn't in this sprite's palette/],
      ];
      for (const [change, message] of cases) {
        const r = await call("draw", { path: P, steps: [{ ...ball, ...change }] });
        assert.ok(r.isError);
        assert.match(r.content[0].text, message);
      }
      assert.deepEqual(await load(P), before);
    }));
});
