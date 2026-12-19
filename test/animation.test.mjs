// Frames, layers and tags (pxdef version 2): the file format, the editing tools, previews and exports.
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { PNG } from "pngjs";

import { shiftTags, tagSequence } from "../dist/doc.js";
import { createPixgenServer } from "../dist/server.js";
import { parseSprite, serializeSprite } from "../dist/sprite.js";
import { Workspace } from "../dist/workspace.js";

async function session(run) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-anim-")));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "anim-test", version: "1.0.0" });
  await Promise.all([createPixgenServer(new Workspace({ root })).connect(serverSide), client.connect(clientSide)]);
  const raw = (name, args) => client.callTool({ name, arguments: args });
  const call = async (name, args) => {
    const r = await raw(name, args);
    assert.ok(!r.isError, `${name}: ${r.content?.[0]?.text}`);
    return r;
  };
  const fail = async (name, args) => {
    const r = await raw(name, args);
    assert.ok(r.isError, `${name} should have failed: ${r.content?.[0]?.text}`);
    return r.content[0].text;
  };
  const read = async (rel) => JSON.parse(await fs.readFile(path.join(root, rel), "utf8"));
  try {
    await run({ root, call, fail, read });
  } finally {
    await client.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

const P = "art/hero.pxdef.json";
const make = (call, extra = {}) =>
  call("create_sprite", { path: P, width: 4, height: 4, palettePreset: "pico8", ...extra });
const dot = (x, y, color, extra = {}) => ({ path: P, pixels: [[x, y, color]], ...extra });

/** Graphic Control Extension delays (hundredths of a second), one per GIF frame. */
function gifDelays(buf) {
  const delays = [];
  for (let i = 0; i < buf.length - 5; i++) {
    if (buf[i] === 0x21 && buf[i + 1] === 0xf9 && buf[i + 2] === 4) delays.push(buf[i + 4] | (buf[i + 5] << 8));
  }
  return delays;
}

describe("Sprite format version 2", () => {
  it("stays version 1 until frames are used, and goes back when they're gone", () =>
    session(async ({ call, read }) => {
      await make(call);
      await call("set_pixels", dot(0, 0, 8));
      assert.equal((await read(P)).version, 1);

      await call("edit_frames", { path: P, action: "duplicate" });
      const v2 = await read(P);
      assert.equal(v2.version, 2);
      assert.equal(v2.rows, undefined);
      assert.equal(v2.frames.length, 2);
      assert.equal(v2.frames[1].rows[0], "8...");

      await call("edit_frames", { path: P, action: "delete", frame: 1 });
      const back = await read(P);
      assert.equal(back.version, 1);
      assert.equal(back.rows[0], "8...");
    }));

  it("round-trips frames, layers and tags byte for byte", () => {
    const file = {
      format: "pxdef",
      version: 2,
      name: "blink",
      width: 2,
      height: 1,
      palette: ["#00000000", "#000000FF", "#FFFFFFFF"],
      layers: [
        { name: "body", visible: true },
        { name: "eyes", visible: false },
      ],
      frames: [
        { durationMs: 100, cels: [["11"], [".2"]] },
        { durationMs: 250, cels: [["11"], [".."]] },
      ],
      tags: [{ name: "blink", from: 0, to: 1, direction: "pingpong" }],
    };
    const text = `${JSON.stringify(file, null, 2)}\n`;
    const c = parseSprite(text);
    assert.deepEqual(c.pixels, [[1, 1]], "pixels is frame 0 with hidden layers left out");
    assert.equal(serializeSprite(c), text);
  });

  it("rejects malformed version 2 files clearly, and asks for an update on newer versions", () => {
    const base = { format: "pxdef", version: 2, name: "x", width: 1, height: 1, palette: ["#00000000", "#000000"] };
    const bad = (extra) => () => parseSprite(JSON.stringify({ ...base, ...extra }), "x");
    assert.throws(bad({}), /needs a "frames" array/);
    assert.throws(bad({ frames: [{ rows: ["1"], durationMs: 5 }] }), /durationMs must be/);
    assert.throws(
      bad({ layers: [{ name: "a" }, { name: "a" }], frames: [{ cels: [["1"], ["1"]] }] }),
      /already a layer/
    );
    assert.throws(bad({ layers: [{ name: "a" }, { name: "b" }], frames: [{ rows: ["1"] }] }), /needs "cels"/);
    assert.throws(bad({ frames: [{ rows: ["1"] }], tags: [{ name: "t", from: 0, to: 3 }] }), /frames run 0..0/);
    assert.throws(() => parseSprite(JSON.stringify({ ...base, version: 3 }), "x"), /version 3 .* Update Pixgen/);
  });
});

describe("Frames", () => {
  it("draws on one frame, and keeps tags on the same frames when frames are added or removed", () =>
    session(async ({ call, read }) => {
      await make(call);
      await call("edit_frames", { path: P, action: "add", count: 3 });
      await call("set_pixels", dot(1, 1, 8, { frame: 2 }));
      await call("edit_frames", { path: P, action: "tag", tag: { name: "run", from: 1, to: 3 } });
      await call("edit_frames", { path: P, action: "add", frame: 0 });
      let f = await read(P);
      assert.equal(f.frames.length, 5);
      assert.equal(f.frames[3].rows[1], ".8..");
      assert.deepEqual(f.tags, [{ name: "run", from: 2, to: 4, direction: "forward" }]);

      await call("edit_frames", { path: P, action: "timing", durationMs: 80 });
      await call("edit_frames", { path: P, action: "timing", frame: 3, durationMs: 200 });
      await call("edit_frames", { path: P, action: "move", frame: 3, to: 0 });
      f = await read(P);
      assert.deepEqual(
        f.frames.map((x) => x.durationMs),
        [200, 80, 80, 80, 80]
      );
      assert.equal(f.frames[0].rows[1], ".8..");
      // Long holds (over the ±4096 coordinate bound) are allowed, up to a minute
      await call("edit_frames", { path: P, action: "timing", frame: 1, durationMs: 60000 });
      assert.equal((await read(P)).frames[1].durationMs, 60000);
      await call("edit_frames", { path: P, action: "timing", frame: 1, durationMs: 80 });

      await call("edit_frames", { path: P, action: "untag", tag: { name: "run" } });
      assert.equal((await read(P)).tags, undefined);
    }));

  it("explains bad frame requests", () =>
    session(async ({ call, fail }) => {
      await make(call);
      assert.match(
        await fail("set_pixels", dot(0, 0, 1, { frame: 1 })),
        /frame 1 doesn't exist: 'hero' has 1 frame\(s\), 0..0/
      );
      assert.match(await fail("edit_frames", { path: P, action: "delete", frame: 0 }), /only frame/);
      assert.match(await fail("edit_frames", { path: P, action: "timing" }), /needs durationMs/);
      assert.match(
        await fail("edit_frames", { path: P, action: "tag", tag: { name: "x", from: 0, to: 4 } }),
        /frames run 0..0/
      );
    }));

  it("applies whole-sprite changes to every frame", () =>
    session(async ({ call, read }) => {
      await make(call);
      await call("edit_frames", { path: P, action: "add" });
      await call("set_pixels", dot(3, 3, 8, { frame: 1 }));
      await call("set_pixels", dot(1, 1, 8));
      await call("crop_sprite", { path: P });
      let f = await read(P);
      assert.equal(f.width, 3, "cropped to the content of both frames together");
      assert.deepEqual(f.frames[0].rows, ["8..", "...", "..."]);
      assert.deepEqual(f.frames[1].rows, ["...", "...", "..8"]);

      await call("resize_sprite", { path: P, width: 4, height: 3 });
      await call("set_palette", { path: P, palettePreset: "gameboy" });
      f = await read(P);
      assert.equal(f.frames[1].rows[2], "....", "colour 8 doesn't exist in gameboy, so it's cleared in every frame");
    }));
});

/** The RGBA of one pixel of a PNG file. */
async function pixel(file, x, y) {
  const png = PNG.sync.read(await fs.readFile(file));
  const o = (y * png.width + x) * 4;
  return [...png.data.subarray(o, o + 4)];
}
const PICO = { 1: [0, 0, 0, 255], 7: [0xc2, 0xc3, 0xc7, 255], 8: [0xff, 0xf1, 0xe8, 255] };

describe("Layers", () => {
  it("needs a layer to draw on, exports visible layers flattened, and merges", () =>
    session(async ({ root, call, fail, read }) => {
      await make(call);
      await call("set_pixels", dot(0, 0, 1));
      await call("edit_layers", { path: P, action: "add", name: "ink" });
      assert.match(await fail("set_pixels", dot(0, 0, 8)), /has 2 layers; pass layer \(0 Layer 1, 1 ink\)/);
      await call("set_pixels", dot(0, 0, 8, { layer: 1 }));
      await call("set_pixels", dot(1, 0, 7, { layer: 0 }));

      await call("export_png", { path: P, outputDir: "out" });
      const out = path.join(root, "out", "hero.png");
      assert.deepEqual(await pixel(out, 0, 0), PICO[8], "the upper layer wins");
      assert.deepEqual(await pixel(out, 1, 0), PICO[7]);

      await call("edit_layers", { path: P, action: "hide", layer: 1 });
      await call("export_png", { path: P, outputDir: "out" });
      assert.deepEqual(await pixel(out, 0, 0), PICO[1], "hidden layers aren't exported");

      await call("edit_layers", { path: P, action: "show", layer: 1 });
      await call("edit_layers", { path: P, action: "rename", layer: 1, name: "lines" });
      await call("edit_layers", { path: P, action: "move", layer: 1, to: 0 });
      let f = await read(P);
      assert.deepEqual(
        f.layers.map((l) => l.name),
        ["lines", "Layer 1"]
      );
      assert.deepEqual(f.frames[0].cels[1][0], "17..");

      await call("edit_layers", { path: P, action: "merge", layer: 1 });
      f = await read(P);
      assert.deepEqual(f.layers, [{ name: "lines", visible: true }], "a renamed layer keeps the file at version 2");
      assert.deepEqual(f.frames[0].rows, ["17..", "....", "....", "...."], "the upper layer's pixels win");

      await call("edit_layers", { path: P, action: "add" });
      await call("set_pixels", dot(3, 3, 8, { layer: 1 }));
      await call("edit_layers", { path: P, action: "hide", layer: 1 });
      await call("edit_layers", { path: P, action: "merge" });
      f = await read(P);
      assert.equal(f.version, 2);
      assert.deepEqual(f.frames[0].rows[3], "....", "flattening drops hidden layers");
    }));
});

/** A 4x4 sprite with three frames (a dot moving right), 100/100/300 ms, tagged walk (0..2, pingpong). */
async function walker(call) {
  await make(call);
  await call("set_pixels", dot(0, 1, 8));
  await call("edit_frames", { path: P, action: "add", count: 2 });
  await call("set_pixels", dot(1, 1, 8, { frame: 1 }));
  await call("set_pixels", dot(2, 1, 8, { frame: 2 }));
  await call("edit_frames", { path: P, action: "timing", frame: 2, durationMs: 300 });
  await call("edit_frames", { path: P, action: "tag", tag: { name: "walk", direction: "pingpong" } });
}

describe("Animation previews and exports", () => {
  it("previews frames with onion skin, writes a GIF with each frame's delay, and lints every frame", () =>
    session(async ({ root, call }) => {
      await walker(call);
      const r = await call("preview_animation", { path: P, tag: "walk", scale: 2, gifPath: "out/walk.gif" });
      assert.equal(r.content[0].type, "image");
      const strip = PNG.sync.read(Buffer.from(r.content[0].data, "base64"));
      assert.equal(strip.width, 4 * 8 + 5 * 2, "pingpong 0,1,2,1 shows four frames");
      assert.match(r.content[1].text, /Showing frames 0, 1, 2, 1/);
      assert.deepEqual(gifDelays(await fs.readFile(path.join(root, "out/walk.gif"))), [10, 10, 30, 10]);

      const lint = await call("lint_sprite", { path: P });
      assert.match(lint.content[0].text, /3 frames:\n {2}frame 0: .*orphan/);
      const one = await call("preview", { path: P, frame: 2 });
      assert.match(one.content[1].text, /Frame 2 of 3/);
    }));

  it("exports every frame to an Aseprite sheet with durations and tags", () =>
    session(async ({ call, read }) => {
      await walker(call);
      await call("export_spritesheet", { paths: [P], outputDir: "out", sheetName: "hero", format: "aseprite-hash" });
      const sheet = await read("out/hero.json");
      assert.deepEqual(Object.keys(sheet.frames), ["hero_0", "hero_1", "hero_2"]);
      assert.deepEqual(
        Object.values(sheet.frames).map((f) => f.duration),
        [100, 100, 300]
      );
      assert.deepEqual(sheet.meta.frameTags, [{ name: "walk", from: 0, to: 2, direction: "pingpong" }]);

      await call("export_spritesheet", { paths: [P], outputDir: "out", sheetName: "px" });
      const px = await read("out/px.json");
      assert.deepEqual(px.animations.walk.durations, [100, 100, 300]);
      assert.equal(px.animations.walk.direction, "pingpong");
      assert.equal(px.animations.walk.fps, 6);
    }));

  it("turns an animated sprite into Defold flipbooks, one per tag", () =>
    session(async ({ root, call }) => {
      await walker(call);
      await call("edit_frames", { path: P, action: "tag", tag: { name: "idle", from: 0, to: 0 } });
      const r = await call("export_defold_atlas", { outputDir: "out", atlasName: "hero", images: [P] });
      assert.match(r.content[0].text, /frames of different lengths/);
      const atlas = await fs.readFile(path.join(root, "out/hero.atlas"), "utf8");
      assert.match(atlas, /id: "hero_walk"[\s\S]*hero_2\.png[\s\S]*playback: PLAYBACK_LOOP_PINGPONG\n {2}fps: 6/);
      assert.match(atlas, /id: "hero_idle"/);
      for (const n of [0, 1, 2]) await fs.access(path.join(root, `out/hero_${n}.png`));
    }));

  it("swaps colours in every frame of an animated variant", () =>
    session(async ({ call, read }) => {
      await walker(call);
      await call("export_variants", {
        path: P,
        outputDir: "out",
        variants: [{ name: "red", replaceMap: { 8: 9 }, sourceDir: "art" }],
      });
      const red = await read("art/red.pxdef.json");
      assert.deepEqual(
        red.frames.map((f) => f.rows[1]),
        ["9...", ".9..", "..9."]
      );
    }));
});

describe("Tag helpers", () => {
  it("plays tags in their direction", () => {
    assert.deepEqual(tagSequence(1, 3, "forward"), [1, 2, 3]);
    assert.deepEqual(tagSequence(1, 3, "reverse"), [3, 2, 1]);
    assert.deepEqual(tagSequence(0, 3, "pingpong"), [0, 1, 2, 3, 2, 1]);
    assert.deepEqual(tagSequence(2, 2, "pingpong"), [2]);
  });

  it("keeps tags on their frames when frames are removed", () => {
    const doc = {
      frames: [],
      layers: [],
      tags: [
        { name: "a", from: 0, to: 1 },
        { name: "b", from: 2, to: 2 },
        { name: "c", from: 3, to: 5 },
      ],
    };
    shiftTags(doc, 2, -1);
    assert.deepEqual(
      doc.tags.map((t) => [t.name, t.from, t.to]),
      [
        ["a", 0, 1],
        ["c", 2, 4],
      ]
    );
  });
});
