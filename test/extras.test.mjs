// Smaller tools: transform_sprite, text and gradient steps, draw masks, persistent undo/redo and `pixgen export`.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { parseCliArgs } from "../dist/cli.js";
import { findSprites, runExport } from "../dist/cli-export.js";
import { drawText, gradient, measureText } from "../dist/ops.js";
import { createPixgenServer } from "../dist/server.js";
import { newCanvas } from "../dist/sprite.js";
import { Workspace } from "../dist/workspace.js";

const run = promisify(execFile);
const BIN = path.resolve("dist/index.js");

async function tmpRoot() {
  return fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-extra-")));
}

async function session(runIt, root) {
  const own = !root;
  root ??= await tmpRoot();
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "extra-test", version: "1.0.0" });
  await Promise.all([createPixgenServer(new Workspace({ root })).connect(serverSide), client.connect(clientSide)]);
  const raw = (name, args) => client.callTool({ name, arguments: args });
  const call = async (name, args) => {
    const r = await raw(name, args);
    assert.ok(!r.isError, `${name}: ${r.content?.[0]?.text}`);
    return r.content[0].text;
  };
  const fail = async (name, args) => {
    const r = await raw(name, args);
    assert.ok(r.isError, `${name} should have failed: ${r.content?.[0]?.text}`);
    return r.content[0].text;
  };
  const read = async (rel) => JSON.parse(await fs.readFile(path.join(root, rel), "utf8"));
  try {
    await runIt({ root, call, fail, read });
  } finally {
    await client.close();
    if (own) await fs.rm(root, { recursive: true, force: true });
  }
}

const P = "s.pxdef.json";
const rowsOf = async (read) => {
  const s = await read(P);
  return s.rows ?? s.frames[0].rows;
};

describe("transform_sprite", () => {
  it("flips, rotates and scales every frame, moving 9-slice insets along", () =>
    session(async ({ call, fail, read }) => {
      await call("create_sprite", { path: P, width: 3, height: 2, palettePreset: "pico8", slice9: [1, 0, 0, 1] });
      await call("set_pixels", {
        path: P,
        pixels: [
          [0, 0, 8],
          [2, 1, 12],
        ],
      });
      await call("edit_frames", { path: P, action: "duplicate" });
      await call("transform_sprite", { path: P, flip: "h" });
      let s = await read(P);
      assert.deepEqual(s.frames[1].rows, ["..8", "C.."]);
      assert.deepEqual(s.slice9, [0, 0, 1, 1]);
      assert.match(await call("transform_sprite", { path: P, rotate: 90 }), /3x2 -> 2x3/);
      s = await read(P);
      assert.equal(s.width, 2);
      assert.deepEqual(s.frames[0].rows, ["C.", "..", ".8"]);
      await call("transform_sprite", { path: P, rotate: 270 });
      await call("transform_sprite", { path: P, flip: "v", scale: 2 });
      s = await read(P);
      assert.deepEqual(s.frames[0].rows, ["CC....", "CC....", "....88", "....88"]);
      assert.match(await fail("transform_sprite", { path: P }), /Give flip, rotate or scale/);
      assert.match(await fail("transform_sprite", { path: P, scale: 64 }), /limit is 128/);
      await call("create_tileset", {
        path: "t.pxdef.json",
        tileWidth: 4,
        tileHeight: 4,
        columns: 2,
        rows: 1,
        palettePreset: "pico8",
      });
      assert.match(await fail("transform_sprite", { path: "t.pxdef.json", flip: "h" }), /tileset/);
    }));
});

describe("Text and gradient steps", () => {
  it("draws text in both fonts and measures it", () => {
    const c = newCanvas("t", 12, 6, ["#00000000", "#FFFFFF"]);
    assert.ok(drawText(c, 0, 0, "Hi!", 1) > 0);
    assert.deepEqual(
      c.pixels.slice(0, 5).map((r) => r.slice(0, 3).join("")),
      ["101", "101", "111", "101", "101"]
    );
    assert.deepEqual(measureText("AB\nC"), { width: 7, height: 11 });
    assert.deepEqual(measureText("A", "5x7"), { width: 5, height: 7 });
    assert.throws(() => drawText(c, 0, 0, "é", 1), /no "É"/);
    const big = newCanvas("b", 5, 7, ["#00000000", "#FFFFFF"]);
    drawText(big, 0, 0, "o", 1, "5x7");
    assert.equal(big.pixels[0].join(""), "01110");
  });

  it("dithers between neighbouring colours", () => {
    const c = newCanvas("g", 8, 8, ["#00000000", "#000000", "#808080", "#FFFFFF"]);
    gradient(c, 0, 0, 8, 8, [1, 2, 3], "down");
    assert.ok(c.pixels[0].every((v) => v === 1));
    assert.ok(c.pixels[7].every((v) => v === 3));
    const mid = new Set(c.pixels[2]);
    assert.ok(mid.size === 2, `row 2 mixes two colours: ${c.pixels[2]}`);
    const flat = newCanvas("f", 4, 1, ["#00000000", "#000000", "#FFFFFF"]);
    gradient(flat, 0, 0, 4, 1, [1, 2], "right", false);
    assert.deepEqual(flat.pixels[0], [1, 1, 2, 2]);
    gradient(flat, 0, 0, 4, 1, [1, 2], "left", false);
    assert.deepEqual(flat.pixels[0], [2, 2, 1, 1]);
    const r = newCanvas("r", 5, 5, ["#00000000", "#000000", "#FFFFFF"]);
    gradient(r, 0, 0, 5, 5, [1, 2], "radial", false);
    assert.equal(r.pixels[2][2], 1);
    assert.equal(r.pixels[0][0], 2);
    gradient(r, 0, 0, 5, 5, [2, 1], "up", true, true);
    assert.throws(() => gradient(r, 0, 0, 5, 5, [1]), /at least 2/);
    assert.throws(() => gradient(r, 0, 0, 0, 5, [1, 2]), /at least 1x1/);
  });

  it("are available as draw steps, with masks", () =>
    session(async ({ call, read }) => {
      await call("create_sprite", { path: P, width: 8, height: 6, palettePreset: "pico8" });
      await call("draw", {
        path: P,
        steps: [
          { op: "rect", x: 0, y: 0, width: 4, height: 6, color: 1 },
          { op: "text", x: 0, y: 0, text: "OK", color: 7 },
        ],
      });
      let rows = await rowsOf(read);
      assert.equal(rows[0], "17117.7.");
      const out = await call("draw", {
        path: P,
        steps: [{ op: "gradient", x: 0, y: 0, width: 8, height: 6, colors: [8, 9] }],
        mask: { rect: [0, 0, 8, 3], colors: [1] },
      });
      assert.match(out, /mask kept \d+ pixel/);
      rows = await rowsOf(read);
      assert.equal(rows[0].slice(0, 5).replace(/[89]/g, "x"), "x7xx7");
      assert.equal(rows[0][7], ".");
      assert.equal(rows[5], "1111....");
    }));
});

describe("Undo history", () => {
  it("survives a restart and supports redo", async () => {
    const root = await tmpRoot();
    try {
      await session(async ({ call }) => {
        await call("create_sprite", { path: P, width: 2, height: 1, palettePreset: "pico8" });
        await call("set_pixels", { path: P, pixels: [[0, 0, 8]] });
        await call("set_pixels", { path: P, pixels: [[1, 0, 8]] });
      }, root);
      const files = await fs.readdir(path.join(root, ".pixgen/history"));
      assert.equal(files.length, 1);
      await session(async ({ call, fail, read }) => {
        assert.match(await call("undo", { path: P }), /1 more undo/);
        assert.deepEqual(await rowsOf(read), ["8."]);
        assert.match(await call("redo", { path: P }), /Redone. 0 more/);
        assert.deepEqual(await rowsOf(read), ["88"]);
        await call("undo", { path: P });
        await call("set_pixels", { path: P, pixels: [[1, 0, 9]] });
        assert.match(await fail("redo", { path: P }), /Nothing to redo/);
        await call("undo", { path: P });
        await call("undo", { path: P });
        assert.match(await fail("undo", { path: P }), /Nothing to undo/);
      }, root);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("stays in memory when persistence is off", async () => {
    const root = await tmpRoot();
    try {
      const ws = new Workspace({ root, persistHistory: false });
      const c = newCanvas("a", 1, 1, ["#00000000", "#FFFFFF"]);
      await ws.saveSprite(P, c);
      c.pixels[0][0] = 1;
      await ws.saveSprite(P, c);
      assert.equal(ws.undoDepth(P), 1);
      await ws.undo(P);
      await assert.rejects(fs.stat(path.join(root, ".pixgen")));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe("pixgen export", () => {
  it("parses its arguments", () => {
    assert.deepEqual(parseCliArgs(["export", "a.pxdef.json", "--scale=3", "--out", "o", "--watch"]), {
      action: "export",
      inputs: ["a.pxdef.json"],
      out: "o",
      scale: 3,
      watch: true,
    });
    assert.deepEqual(parseCliArgs(["export", "--help"]), { action: "help" });
    assert.throws(() => parseCliArgs(["export"]), /at least one/);
    assert.throws(() => parseCliArgs(["export", "a", "--scale", "99"]), /1..16/);
    assert.throws(() => parseCliArgs(["export", "a", "--out"]), /Missing value/);
    assert.throws(() => parseCliArgs(["export", "a", "--nope"]), /Unknown export option/);
  });

  it("exports files and directories to PNG, and animations to a strip and GIF", async () => {
    const root = await tmpRoot();
    try {
      await session(async ({ call }) => {
        await call("create_sprite", { path: "art/a.pxdef.json", width: 2, height: 2, palettePreset: "pico8" });
        await call("create_sprite", { path: "art/sub/b.pxdef.json", width: 2, height: 2, palettePreset: "pico8" });
        await call("edit_frames", { path: "art/sub/b.pxdef.json", action: "add", count: 2 });
      }, root);
      await fs.writeFile(path.join(root, "art/bad.pxdef.json"), "{");
      assert.equal((await findSprites([path.join(root, "art")])).length, 3);
      const lines = [];
      const errors = [];
      const code = await runExport(
        { inputs: [path.join(root, "art")], out: path.join(root, "out"), scale: 2, watch: false },
        (l) => lines.push(l),
        (l) => errors.push(l)
      );
      assert.equal(code, 1);
      assert.equal(errors.length, 1);
      assert.match(errors[0], /bad\.pxdef\.json/);
      const out = (await fs.readdir(path.join(root, "out"))).sort();
      assert.deepEqual(out, ["a.png", "b.gif", "b.png"]);
      const png = await fs.readFile(path.join(root, "out/b.png"));
      assert.equal(png.readUInt32BE(16), 12); // 3 frames x 2px x scale 2
      assert.equal(await runExport({ inputs: [`${root}/nothing-here`], scale: 1, watch: false }).catch(() => -1), -1);
      await fs.mkdir(path.join(root, "empty"));
      assert.equal(
        await runExport(
          { inputs: [path.join(root, "empty")], scale: 1, watch: false },
          () => {},
          () => {}
        ),
        1
      );
      const { stdout } = await run(process.execPath, [BIN, "export", path.join(root, "art/a.pxdef.json")]);
      assert.match(stdout, /a\.png/);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
