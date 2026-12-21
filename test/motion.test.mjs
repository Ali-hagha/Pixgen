// Motion: drawing and editing several frames in one call, offsets for each frame, and the motion hints.
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { motionHints } from "../dist/motion.js";
import { createPixgenServer } from "../dist/server.js";
import { newCanvas, parseSprite } from "../dist/sprite.js";
import { Workspace } from "../dist/workspace.js";

const P = "a.pxdef.json";
const rect = (x, y, width, height, color, more = {}) => ({ op: "rect", x, y, width, height, color, ...more });
const text = (grid) => grid.map((r) => r.map((v) => (v ? v.toString(36) : ".")).join(""));

/** Runs with a 6x4 sprite of the given number of frames. */
async function session(frames, run) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-motion-")));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "motion-test", version: "1.0.0" });
  await Promise.all([createPixgenServer(new Workspace({ root })).connect(serverSide), client.connect(clientSide)]);
  const raw = async (name, args) => {
    try {
      const r = await client.callTool({ name, arguments: { path: P, ...args } });
      return [r.isError, r.content.find((c) => c.type === "text").text];
    } catch (err) {
      return [true, err.message];
    }
  };
  const t = {
    async ok(name, args) {
      const [bad, said] = await raw(name, args);
      assert.ok(!bad, said);
      return said;
    },
    async fail(name, args) {
      const [bad, said] = await raw(name, args);
      assert.ok(bad, `expected an error, got: ${said}`);
      return said;
    },
    draw: (args) => t.ok("draw", args),
    /** One row of every frame of a layer. */
    async row(y, layer = 0) {
      const { doc } = parseSprite(await fs.readFile(path.join(root, P), "utf8"));
      return doc.frames.map((f) => text(f.cels[layer])[y]);
    },
  };
  try {
    await t.ok("create_sprite", { width: 6, height: 4, palettePreset: "pico8" });
    if (frames > 1) await t.ok("edit_frames", { action: "add", count: frames - 1 });
    await run(t);
  } finally {
    await client.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

describe("Drawing on several frames", () => {
  it("draws the same steps on a list of frames or on all of them, as one undo step", () =>
    session(3, async (t) => {
      const said = await t.draw({ frames: "all", steps: [rect(0, 0, 2, 1, "red")] });
      assert.match(said, /^Frame 0, 1, 2: Applied 1 step\(s\): rect 2 pixel\(s\)\. Saved/);
      await t.draw({ frames: [2, 0], steps: [rect(5, 0, 1, 1, "blue")] });
      assert.deepEqual(await t.row(0), ["99...d", "99....", "99...d"]);
      await t.ok("undo", {});
      assert.deepEqual(await t.row(0), ["99....", "99....", "99...."]);
    }));

  it("moves the new steps by each frame's offset, with their clip and mask", () =>
    session(3, async (t) => {
      const offsets = [
        [0, 0],
        [1, 0],
        [2, 1],
      ];
      await t.draw({ frames: "all", offsets, steps: [rect(0, 0, 3, 1, 8)], mask: { rect: [0, 0, 2, 4] } });
      assert.deepEqual(await t.row(0), ["88....", ".88...", "......"]);
      assert.deepEqual(await t.row(1), ["......", "......", "..88.."]);
      await t.draw({ frames: "all", offsets, steps: [rect(0, 0, 6, 4, 9, { clip: { rect: [0, 0, 1, 1] } })] });
      assert.deepEqual(await t.row(0), ["98....", ".98...", "......"]);
    }));

  it("moves a whole layer when there are no steps, and its parts can still be edited", () =>
    session(4, async (t) => {
      await t.draw({ frames: "all", steps: [rect(1, 1, 2, 1, 9, { id: "body" }), rect(1, 2, 1, 1, 4, { id: "leg" })] });
      const said = await t.draw({
        frames: "all",
        offsets: [
          [0, 0],
          [0, -1],
          [0, 0],
          [0, -1],
        ],
      });
      assert.match(said, /^Frame 1, 3: Applied 1 step\(s\): shift 3/);
      assert.deepEqual(await t.row(0), ["......", ".99...", "......", ".99..."]);
      assert.deepEqual(await t.row(1), [".99...", ".4....", ".99...", ".4...."]);
      await t.draw({ frames: "all", edits: [{ id: "body", change: { width: 4 } }] });
      assert.deepEqual(await t.row(0), ["......", ".9999.", "......", ".9999."]);
    }));

  it("poses each frame with edits that name one, starting from duplicated frames", () =>
    session(1, async (t) => {
      const steps = [rect(1, 0, 3, 2, 9, { id: "body" }), rect(2, 2, 1, 2, 4, { id: "leg" })];
      await t.draw({ steps });
      await t.ok("edit_frames", { action: "duplicate", count: 3 });
      await t.draw({
        edits: [
          { id: "leg", frame: 1, move: [1, 0] },
          { id: "leg", frame: 3, move: [-1, 0] },
          { id: "body", frame: 1, change: { color: "blue" } },
        ],
      });
      assert.deepEqual(await t.row(3), ["..4...", "...4..", "..4...", ".4...."]);
      assert.deepEqual(await t.row(0), [".999..", ".ddd..", ".999..", ".999.."]);
      // An edit without a frame is for every frame drawn on
      await t.draw({
        frames: "all",
        edits: [
          { id: "leg", change: { color: 5 } },
          { id: "leg", frame: 0, move: [0, 1] },
        ],
      });
      assert.deepEqual(await t.row(3), ["..5...", "...5..", "..5...", ".5...."]);
      assert.deepEqual(await t.row(2), ["......", "...5..", "..5...", ".5...."]);
    }));

  it("changes nothing in any frame when one of them fails", () =>
    session(2, async (t) => {
      await t.draw({ frame: 0, steps: [rect(0, 0, 1, 1, 9, { id: "dot" })] });
      const said = await t.fail("draw", { frames: "all", edits: [{ id: "dot", move: [1, 0] }] });
      assert.match(said, /Frame 1, so nothing was changed in any frame/);
      assert.deepEqual(await t.row(0), ["9.....", "......"]);
    }));

  it("explains requests that don't fit together", () =>
    session(2, async (t) => {
      const steps = [rect(0, 0, 1, 1, 9)];
      const bad = (args) => t.fail("draw", args);
      assert.match(await bad({ frame: 0, frames: [1], steps }), /frame or frames, not both/);
      assert.match(await bad({ frames: [0, 0], steps }), /lists a frame twice/);
      assert.match(await bad({ frames: [0, 2], steps }), /frame 2 doesn't exist/);
      assert.match(await bad({ frames: "some", steps }), /list of frame numbers or "all"/);
      assert.match(await bad({ frames: "all", offsets: [[0, 1]], steps }), /2 frame\(s\), got 1/);
      assert.match(await bad({ frames: [0], edits: [{ id: "a", frame: 1, move: [1, 0] }] }), /Add it to frames/);
      assert.match(
        await bad({
          frames: "all",
          offsets: [
            [0, 0],
            [0, 0],
          ],
        }),
        /every offset is \[0, 0\]/
      );
      await t.ok("edit_frames", { action: "add", count: 60 });
      assert.match(
        await bad({ frames: "all", steps: Array.from({ length: 40 }, () => steps[0]) }),
        /2480 steps over 62 frames; the limit is 2000/
      );
    }));

  it("draws on one layer of every frame", () =>
    session(2, async (t) => {
      await t.ok("edit_layers", { action: "add", name: "top" });
      assert.match(await t.draw({ frames: "all", layer: 1, steps: [rect(0, 0, 1, 1, 9)] }), /\(in layer 1 \(top\)\)/);
      assert.deepEqual(await t.row(0, 1), ["9.....", "9....."]);
      assert.deepEqual(await t.row(0, 0), ["......", "......"]);
    }));
});

describe("Motion hints", () => {
  /** A sprite whose frames are functions painting a 16x16 grid. */
  function animation(paints, tags = []) {
    const c = newCanvas("m", 16, 16, ["#00000000", "#ff0000", "#00ff00", "#0000ff"]);
    const frames = paints.map((paint) => {
      const grid = Array.from({ length: 16 }, () => Array(16).fill(0));
      const box = (x, y, w, h, v) => {
        for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) grid[j][i] = v;
      };
      paint(box);
      return { durationMs: 100, cels: [grid] };
    });
    c.doc = { layers: [{ name: "Layer 1", visible: true }], frames, tags };
    c.pixels = frames[0].cels[0];
    return c;
  }
  const body =
    (leg, more = () => {}) =>
    (box) => {
      box(4, 4, 8, 6, 1);
      box(leg, 10, 3, 4, 2);
      more(box);
    };
  const walk = [body(5), body(6), body(7), body(6)];

  it("stay quiet on a steady loop, a jump and a still image", () => {
    assert.deepEqual(motionHints(animation(walk)), []);
    const hop = [0, 2, 4, 2].map((up) => (box) => box(4, 8 - up, 6, 6, 1));
    assert.deepEqual(motionHints(animation(hop)), []);
    assert.deepEqual(motionHints(newCanvas("one", 4, 4, ["#00000000", "#ff0000"])), []);
  });

  it("point out feet off the ground line", () => {
    const slip = (box) => {
      box(4, 3, 8, 6, 1);
      box(6, 9, 3, 4, 2);
    };
    const hints = motionHints(animation([walk[0], walk[1], walk[2], slip]));
    assert.equal(hints.length, 1);
    assert.match(hints[0], /y=13 in most frames, but not in frame 3 \(y=12\)/);
  });

  it("point out a loop that jumps back to its start, but not in a pingpong", () => {
    const slide = [0, 1, 2, 3, 4, 5].map((x) => (box) => box(x, 4, 8, 8, 1));
    assert.match(motionHints(animation(slide)).join(), /back to the first \(0\) changes 80 pixels, against 16/);
    const tag = { name: "sway", from: 0, to: 5, direction: "pingpong" };
    assert.deepEqual(motionHints(animation(slide, [tag])), []);
    const run = { ...tag, direction: "forward" };
    assert.match(motionHints(animation(slide, [run]))[0], /^sway: Going/);
    assert.deepEqual(motionHints(animation(slide, [run]), { tag: "other" }), []);
  });

  it("point out frames that are the same", () => {
    assert.match(motionHints(animation([walk[0], walk[1], walk[1], walk[2]])).join(), /Frames 1 and 2 are identical/);
    assert.match(
      motionHints(animation([walk[0], walk[1], walk[0]])).join(),
      /last frame \(2\) is the same as the first/
    );
  });

  it("point out a part that changes colour or goes missing in one frame", () => {
    const recoloured = (box) => {
      box(4, 4, 8, 6, 3);
      box(6, 10, 3, 4, 2);
    };
    const hints = motionHints(animation([walk[0], walk[1], recoloured, walk[3]]));
    assert.match(hints.join(), /Colour 1 \(#ff0000\) covers 0 pixels in frame 2, against about 48/i);
    const half = (box) => {
      box(8, 4, 4, 6, 1);
      box(6, 10, 3, 4, 2);
    };
    assert.match(motionHints(animation([walk[0], walk[1], half, walk[3]])).join(), /Frame 2 has 36 pixels drawn/);
  });

  it("show in preview_animation and lint_sprite", () =>
    session(3, async (t) => {
      await t.draw({ frames: [0, 1], steps: [rect(0, 0, 4, 4, 9)] });
      await t.draw({ frame: 2, steps: [rect(0, 0, 5, 3, 9)] });
      for (const tool of ["preview_animation", "lint_sprite"]) {
        const said = await t.ok(tool, {});
        assert.match(said, /Frames 0 and 1 are identical/, tool);
        assert.match(said, /not in frame 2 \(y=2\)/, tool);
      }
      assert.doesNotMatch(await t.ok("lint_sprite", { frame: 0 }), /identical/);
    }));
});
