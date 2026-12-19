// Aseprite files: reading (from bytes built here, independently of the writer) and writing.
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { deflateSync } from "node:zlib";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { readAseprite, writeAseprite } from "../dist/aseprite.js";
import { createPixgenServer } from "../dist/server.js";
import { parseSprite, serializeSprite } from "../dist/sprite.js";
import { Workspace } from "../dist/workspace.js";

// A minimal little-endian writer for building test files by hand from the format spec
const u8 = (v) => Buffer.from([v]);
const u16 = (v) => Buffer.from([v & 0xff, v >> 8]);
const i16 = (v) => u16(v & 0xffff);
const u32 = (v) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v);
  return b;
};
const str = (s) => Buffer.concat([u16(Buffer.byteLength(s)), Buffer.from(s)]);
const chunk = (type, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([u32(body.length + 6), u16(type), body]);
};
const layer = (name, { visible = true, type = 0, level = 0, opacity = 255 } = {}) =>
  chunk(
    0x2004,
    u16(visible ? 3 : 2),
    u16(type),
    u16(level),
    u16(0),
    u16(0),
    u16(0),
    u8(opacity),
    Buffer.alloc(3),
    str(name)
  );
const rawCel = (layerIndex, x, y, w, h, pixels) =>
  chunk(
    0x2005,
    u16(layerIndex),
    i16(x),
    i16(y),
    u8(255),
    u16(0),
    i16(0),
    Buffer.alloc(5),
    u16(w),
    u16(h),
    Buffer.from(pixels)
  );
const zipCel = (layerIndex, x, y, w, h, pixels) =>
  chunk(
    0x2005,
    u16(layerIndex),
    i16(x),
    i16(y),
    u8(255),
    u16(2),
    i16(0),
    Buffer.alloc(5),
    u16(w),
    u16(h),
    deflateSync(Buffer.from(pixels))
  );
const linkCel = (layerIndex, frame) =>
  chunk(0x2005, u16(layerIndex), i16(0), i16(0), u8(255), u16(1), i16(0), Buffer.alloc(5), u16(frame));
const tags = (...list) =>
  chunk(
    0x2018,
    u16(list.length),
    Buffer.alloc(8),
    ...list.flatMap(([name, from, to, dir]) => [u16(from), u16(to), u8(dir), u16(0), Buffer.alloc(10), str(name)])
  );
const frame = (duration, ...chunks) => {
  const body = Buffer.concat(chunks);
  return Buffer.concat([
    u32(body.length + 16),
    u16(0xf1fa),
    u16(chunks.length),
    u16(duration),
    Buffer.alloc(2),
    u32(chunks.length),
    body,
  ]);
};
function file({ width, height, depth, transparent = 0 }, ...frames) {
  const body = Buffer.concat(frames);
  const head = Buffer.concat([
    u32(128 + body.length),
    u16(0xa5e0),
    u16(frames.length),
    u16(width),
    u16(height),
    u16(depth),
    u32(1),
    u16(100),
    u32(0),
    u32(0),
    u8(transparent),
    Buffer.alloc(3),
    u16(0),
    u8(1),
    u8(1),
    Buffer.alloc(8),
    Buffer.alloc(84),
  ]);
  assert.equal(head.length, 128);
  return Buffer.concat([head, body]);
}

const RED = [255, 0, 0, 255];
const BLUE = [0, 0, 255, 255];
const CLEAR = [0, 0, 0, 0];

describe("Reading Aseprite files", () => {
  it("reads an RGBA file: raw, compressed and linked cels, groups, hidden layers and tags", () => {
    const bytes = file(
      { width: 3, height: 2, depth: 32 },
      frame(
        120,
        layer("group", { type: 1, visible: false }),
        layer("inside", { level: 1 }),
        layer("top", { opacity: 128 }),
        layer("top"),
        rawCel(1, 0, 0, 1, 1, RED),
        zipCel(2, 1, 1, 2, 1, [...BLUE, ...CLEAR]),
        tags(["run", 0, 1, 3], ["bad", 1, 9, 0])
      ),
      frame(0, linkCel(1, 0), rawCel(3, -1, 0, 2, 1, [...RED, ...BLUE]))
    );
    const { canvas, warnings } = readAseprite(bytes, "imp");
    assert.deepEqual(canvas.palette, ["#00000000", "#FF0000FF", "#0000FFFF"]);
    assert.deepEqual(
      canvas.doc.layers,
      [
        { name: "inside", visible: false },
        { name: "top", visible: true },
        { name: "top 2", visible: true },
      ],
      "groups dropped, children of a hidden group hidden, names made unique"
    );
    const [f0, f1] = canvas.doc.frames;
    assert.equal(f0.durationMs, 120);
    assert.equal(f1.durationMs, 100, "a zero duration gets the default");
    assert.deepEqual(f0.cels[0], [
      [1, 0, 0],
      [0, 0, 0],
    ]);
    assert.deepEqual(f0.cels[1][1], [0, 2, 0], "a cel is placed at its x, y");
    assert.deepEqual(f1.cels[0], f0.cels[0], "a linked cel copies the earlier one");
    assert.deepEqual(f1.cels[2][0], [2, 0, 0], "pixels off the canvas are cut off");
    assert.deepEqual(canvas.doc.tags, [{ name: "run", from: 0, to: 1, direction: "pingpong" }]);
    assert.match(warnings.join("\n"), /groups were flattened/);
    assert.match(warnings.join("\n"), /'top' uses opacity/);
  });

  it("reads an indexed file with its palette and transparent index", () => {
    const pal = chunk(
      0x2019,
      u32(3),
      u32(0),
      u32(2),
      Buffer.alloc(8),
      ...[
        [1, 2, 3, 255],
        [10, 20, 30, 255],
        [9, 9, 9, 255],
      ].map((c) => Buffer.concat([u16(0), Buffer.from(c)]))
    );
    const bytes = file(
      { width: 2, height: 1, depth: 8, transparent: 2 },
      frame(100, pal, layer("Layer 1"), rawCel(0, 0, 0, 2, 1, [0, 2]))
    );
    const { canvas } = readAseprite(bytes, "idx");
    assert.deepEqual(canvas.palette, ["#00000000", "#010203FF", "#0A141EFF"]);
    assert.deepEqual(canvas.pixels, [[1, 0]]);
    assert.equal(canvas.doc, undefined, "one plain layer and frame stays a version 1 sprite");
  });

  it("explains files it can't read", () => {
    assert.throws(() => readAseprite(Buffer.alloc(128), "x"), /Not an Aseprite file/);
    assert.throws(() => readAseprite(file({ width: 200, height: 2, depth: 32 }, frame(100)), "x"), /at most 128x128/);
    assert.throws(() => readAseprite(file({ width: 2, height: 2, depth: 32 }, frame(100)), "x"), /no image layers/);
    assert.throws(
      () => readAseprite(file({ width: 2, height: 2, depth: 32 }, frame(100, layer("a"))).subarray(0, 140), "x"),
      /ends early/
    );
  });
});

describe("Writing Aseprite files", () => {
  it("round-trips frames, layers, durations and tags", () => {
    const text = JSON.stringify({
      format: "pxdef",
      version: 2,
      name: "rt",
      width: 2,
      height: 2,
      palette: ["#00000000", "#112233FF", "#445566FF"],
      layers: [
        { name: "base", visible: true },
        { name: "fx", visible: false },
      ],
      frames: [
        {
          durationMs: 80,
          cels: [
            ["11", "1."],
            ["..", ".2"],
          ],
        },
        {
          durationMs: 200,
          cels: [
            ["22", ".."],
            ["2.", ".."],
          ],
        },
      ],
      tags: [{ name: "loop", from: 0, to: 1, direction: "reverse" }],
    });
    const c = parseSprite(text);
    const bytes = writeAseprite(c);
    assert.equal(bytes.readUInt16LE(4), 0xa5e0);
    assert.equal(bytes.readUInt32LE(0), bytes.length);
    assert.equal(serializeSprite(readAseprite(bytes, "rt").canvas), serializeSprite(c));
  });

  it("imports and exports through the tools", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-ase-")));
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "ase", version: "1" });
    await Promise.all([createPixgenServer(new Workspace({ root })).connect(b), client.connect(a)]);
    try {
      await fs.writeFile(
        path.join(root, "in.aseprite"),
        file(
          { width: 2, height: 1, depth: 32 },
          frame(100, layer("a"), rawCel(0, 0, 0, 2, 1, [...RED, ...BLUE])),
          frame(100, layer("x", { type: 2 }))
        )
      );
      const imp = await client.callTool({
        name: "import_aseprite",
        arguments: { file: "in.aseprite", path: "s.pxdef.json" },
      });
      assert.ok(!imp.isError, imp.content[0].text);
      assert.match(imp.content[0].text, /2 colours.*2 frame\(s\)/);
      const exp = await client.callTool({
        name: "export_aseprite",
        arguments: { path: "s.pxdef.json", outPath: "out/s.aseprite" },
      });
      assert.ok(!exp.isError, exp.content[0].text);
      const back = readAseprite(await fs.readFile(path.join(root, "out/s.aseprite")), "s").canvas;
      assert.deepEqual(back.pixels, [[1, 2]]);
      const bad = await client.callTool({
        name: "export_aseprite",
        arguments: { path: "s.pxdef.json", outPath: "s.png" },
      });
      assert.match(bad.content[0].text, /must end in \.aseprite/);
    } finally {
      await client.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
