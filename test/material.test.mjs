// Control and materials: clip on a step, the shade and texture steps, and flipped or turned blits.
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { applyStep } from "../dist/ops.js";
import { createPixgenServer } from "../dist/server.js";
import { newCanvas, parseSprite } from "../dist/sprite.js";
import { Workspace } from "../dist/workspace.js";

const PALETTE = ["#00000000", "#220011", "#661122", "#aa3333", "#ee7755", "#ffccaa", "#4488ff", "#000000"];
const RAMP = [1, 2, 3, 4, 5];
const last = { last: true };
const rect = (x, y, width, height, color, more = {}) => ({ op: "rect", x, y, width, height, color, ...more });

function drawn(steps, { size = 8, sources } = {}) {
  const c = newCanvas("t", size, size, PALETTE);
  const memory = {};
  for (const s of steps) applyStep(c, s, sources, undefined, memory);
  return c.pixels.map((r) => r.map((v) => v || ".").join(""));
}

describe("clip", () => {
  it("limits a step to a rectangle, to colours, or to both", () => {
    const base = rect(0, 0, 4, 2, 1);
    assert.deepEqual(drawn([base, rect(0, 0, 4, 4, 2, { clip: { rect: [1, 1, 2, 2] } })], { size: 4 }), [
      "1111",
      "1221",
      ".22.",
      "....",
    ]);
    assert.deepEqual(drawn([base, rect(0, 0, 4, 4, 2, { clip: { colors: [1] } })], { size: 4 }), [
      "2222",
      "2222",
      "....",
      "....",
    ]);
    // Colour 0: draws behind what is there
    assert.deepEqual(drawn([base, rect(1, 0, 2, 4, 2, { clip: { colors: [0], rect: [0, 0, 4, 3] } })], { size: 4 }), [
      "1111",
      "1111",
      ".22.",
      "....",
    ]);
  });

  it("last keeps to the part before it, within its outline, for several steps in a row", () => {
    const steps = [
      {
        op: "shape",
        kind: "polygon",
        points: [
          [1, 1],
          [6, 1],
          [6, 6],
          [1, 6],
        ],
        ramp: [3],
        outline: 7,
      },
      rect(0, 2, 8, 1, 4, { clip: last }),
      rect(0, 4, 8, 1, 5, { clip: last }),
    ];
    assert.deepEqual(drawn(steps), [
      "........",
      ".777777.",
      ".744447.",
      ".733337.",
      ".755557.",
      ".733337.",
      ".777777.",
      "........",
    ]);
  });

  it("last ignores details and erased areas, and leaves a panel's outline alone", () => {
    const panel = { op: "panel", x: 0, y: 0, width: 6, height: 6, fill: 3, outline: 7, highlight: 4, shadow: 2 };
    const art = drawn(
      [
        panel,
        { op: "line", x1: 0, y1: 7, x2: 7, y2: 7, color: 1 },
        rect(7, 0, 1, 1, 0),
        rect(0, 0, 8, 8, 5, { clip: last }),
      ],
      { size: 8 }
    );
    assert.deepEqual(art, [
      ".7777...",
      "755557..",
      "755557..",
      "755557..",
      "755557..",
      ".7777...",
      "........",
      "11111111",
    ]);
  });

  it("last follows a part that is shifted or mirrored, and covers a blit's own pixels", () => {
    const fill = rect(0, 0, 8, 8, 5, { clip: last });
    assert.deepEqual(drawn([rect(0, 0, 2, 1, 1), { op: "shift", dx: 1, dy: 1 }, fill], { size: 4 }), [
      "....",
      ".55.",
      "....",
      "....",
    ]);
    assert.deepEqual(drawn([rect(0, 0, 1, 1, 1), { op: "mirror_x" }, fill], { size: 4 })[0], "5..5");
    const src = newCanvas("s", 2, 2, PALETTE);
    src.pixels = [
      [1, 0],
      [0, 1],
    ];
    const art = drawn([rect(0, 0, 4, 4, 2), { op: "blit", src: "s", x: 1, y: 1 }, fill], {
      size: 4,
      sources: new Map([["s", src]]),
    });
    assert.deepEqual(art, ["2222", "2522", "2252", "2222"]);
  });

  it("explains what is missing", () => {
    assert.throws(() => drawn([rect(0, 0, 2, 2, 1, { clip: last })]), /needs a part drawn earlier in the same call/);
    assert.throws(() => drawn([rect(0, 0, 2, 2, 1, { clip: {} })]), /clip needs last, rect or colors/);
    assert.throws(
      () => drawn([rect(0, 0, 2, 2, 1), { op: "clear" }, rect(0, 0, 2, 2, 1, { clip: last })]),
      /no pixels/
    );
    assert.throws(() => drawn([rect(0, 0, 2, 2, 1, { clip: { colors: [40] } })]), /clip.colors=40/);
  });
});

describe("shade", () => {
  const strip = { op: "pixmap", rows: ["123456"], key: { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6 } };

  it("moves ramp colours by places, stops at the ends and leaves other colours", () => {
    assert.equal(drawn([strip, { op: "shade", ramp: RAMP, by: -1 }])[0], "112346..");
    assert.equal(drawn([strip, { op: "shade", ramp: RAMP, by: 2 }])[0], "345556..");
  });

  it("keeps to a shape and to its clip together", () => {
    const art = drawn([
      rect(0, 0, 8, 8, 3),
      {
        op: "shade",
        ramp: RAMP,
        by: -1,
        kind: "polygon",
        points: [
          [2, 2],
          [5, 2],
          [5, 5],
          [2, 5],
        ],
        clip: { rect: [0, 0, 8, 4] },
      },
    ]);
    assert.deepEqual(art.slice(1, 5), ["33333333", "33222233", "33222233", "33333333"]);
  });

  it("explains what is wrong", () => {
    const shade = (more) => drawn([strip, { op: "shade", ramp: RAMP, by: -1, ...more }]);
    assert.throws(() => shade({ by: 0 }), /by can't be 0/);
    assert.throws(() => shade({ kind: "blob" }), /kind and points together/);
    assert.throws(() => shade({ widths: [3] }), /widths needs kind stroke/);
    assert.throws(() => shade({ ramp: [1, 1] }), /colour 1 twice/);
    assert.throws(() => shade({ ramp: [0, 1] }), /transparent/);
    assert.throws(() => shade({ clip: { rect: [0, 4, 2, 2] } }), /Draw the part in ramp colours first/);
  });
});

describe("texture", () => {
  const board = (more, steps = []) =>
    drawn(
      [rect(0, 0, 24, 24, 7), rect(2, 2, 20, 20, 3), { op: "texture", ramp: RAMP, clip: last, ...more }, ...steps],
      {
        size: 24,
      }
    );

  it("fits whole planks to the part, turned by direction", () => {
    const art = board({ pattern: "wood", size: 5 });
    const seams = art.flatMap((row, y) => (/^771{20}77$/.test(row) ? [y] : []));
    assert.deepEqual(seams, [6, 11, 16]);
    const turned = board({ pattern: "wood", size: 5, direction: "vertical" });
    assert.deepEqual(
      turned.map((_, y) => turned.map((row) => row[y]).join("")),
      art
    );
  });

  it("repeats with the same seed and only moves the grain with another", () => {
    const wood = { pattern: "wood", size: 5 };
    assert.deepEqual(board({ ...wood, seed: 1 }), board(wood));
    const other = board({ ...wood, seed: 2 });
    assert.notDeepEqual(other, board(wood));
    assert.match(other[6], /^771{20}77$/);
  });

  it("keeps the light of the shape under it, and its outline", () => {
    const ball = {
      op: "shape",
      kind: "ellipse",
      points: [
        [2, 2],
        [21, 21],
      ],
      ramp: RAMP,
      outline: 7,
    };
    const plain = drawn([ball], { size: 24 });
    const art = drawn([ball, { op: "texture", pattern: "weave", ramp: RAMP, clip: last }], { size: 24 });
    const outline = (rows) => rows.map((r) => r.replace(/[^7]/g, "."));
    assert.deepEqual(outline(art), outline(plain));
    const brightness = (from, to) => {
      const all = art.slice(from, to).flatMap((r) => [...r.slice(from, to)].filter((v) => v !== "." && v !== "7"));
      return all.reduce((sum, v) => sum + Number(v), 0) / all.length;
    };
    assert.ok(brightness(4, 12) > brightness(12, 20) + 0.8);
  });

  it("explains what is wrong", () => {
    assert.throws(() => board({ pattern: "wood", size: 1 }), /size must be at least 2/);
    assert.throws(() => board({ pattern: "weave", direction: "vertical" }), /direction only works with pattern wood/);
    assert.throws(() => drawn([{ op: "texture", pattern: "wood", ramp: RAMP }]), /Draw the part in ramp colours first/);
  });
});

describe("blit: flipped and turned", () => {
  const src = newCanvas("s", 3, 2, PALETTE);
  src.pixels = [
    [1, 2, 3],
    [4, 5, 6],
  ];
  const stamp = (more) =>
    drawn([{ op: "blit", src: "s", x: 1, y: 0, ...more }], { size: 4, sources: new Map([["s", src]]) });

  it("flips first, then turns clockwise, with x and y at the result's corner", () => {
    assert.deepEqual(stamp({ flip: "h" }).slice(0, 2), [".321", ".654"]);
    assert.deepEqual(stamp({ flip: "v" }).slice(0, 2), [".456", ".123"]);
    assert.deepEqual(stamp({ rotate: 90 }).slice(0, 3), [".41.", ".52.", ".63."]);
    assert.deepEqual(stamp({ rotate: 180 }).slice(0, 2), [".654", ".321"]);
    assert.deepEqual(stamp({ rotate: 270 }).slice(0, 3), [".36.", ".25.", ".14."]);
    assert.deepEqual(stamp({ flip: "h", rotate: 90 }).slice(0, 3), [".63.", ".52.", ".41."]);
  });

  it("turns only the region it copies", () => {
    assert.deepEqual(stamp({ sx: 1, width: 2, height: 1, rotate: 90 }).slice(0, 2), [".2..", ".3.."]);
  });
});

describe("Through the tools", () => {
  it("draw and create_stack take clip, shade, texture and turned blits, and refuse unknown clip fields", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-material-")));
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "material-test", version: "1.0.0" });
    await Promise.all([createPixgenServer(new Workspace({ root })).connect(serverSide), client.connect(clientSide)]);
    const call = async (name, args) => {
      try {
        return await client.callTool({ name, arguments: args });
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: err.message }] };
      }
    };
    try {
      await call("create_sprite", { path: "a.pxdef.json", width: 16, height: 16, palette: PALETTE });
      const steps = [
        rect(0, 0, 16, 16, 3),
        { op: "texture", pattern: "wood", ramp: RAMP, clip: last },
        { op: "shade", ramp: RAMP, by: -1, clip: { rect: [0, 12, 16, 4] } },
      ];
      const ok = await call("draw", { path: "a.pxdef.json", steps });
      assert.ok(!ok.isError, ok.content[0].text);
      assert.match(ok.content[0].text, /texture \d+, shade \d+/);
      const turned = await call("draw", {
        path: "a.pxdef.json",
        steps: [{ op: "blit", src: "a.pxdef.json", rotate: 90 }],
      });
      assert.ok(!turned.isError, turned.content[0].text);
      const saved = parseSprite(await fs.readFile(path.join(root, "a.pxdef.json"), "utf8"));
      assert.ok(saved.pixels.flat().includes(1));

      // The last part doesn't carry over to the next call
      const later = await call("draw", { path: "a.pxdef.json", steps: [steps[1]] });
      assert.match(later.content[0].text, /Step 1 \(texture\) failed, nothing was changed: clip\.last needs a part/);
      const typo = await call("draw", { path: "a.pxdef.json", steps: [rect(0, 0, 2, 2, 1, { clip: { box: [0] } })] });
      assert.match(typo.content[0].text, /Unrecognized key: "box"/);

      const stack = await call("create_stack", {
        dir: "s",
        width: 16,
        height: 16,
        palette: PALETTE,
        slices: [{ steps: steps.slice(0, 2), repeat: 3 }],
      });
      assert.ok(!stack.isError, stack.content[0].text);
    } finally {
      await client.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
