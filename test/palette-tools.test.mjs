// Palette tools: ramps, palette file import, remapping to a new palette and the close-colours lint.
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { lintSprite } from "../dist/ops/lint.js";
import {
  colorDistance,
  generateRamp,
  parseAdobeAse,
  parseGpl,
  parseHexText,
  parseJascPal,
} from "../dist/palette-tools.js";
import { createPixgenServer } from "../dist/server.js";
import { newCanvas } from "../dist/sprite.js";
import { Workspace } from "../dist/workspace.js";

async function session(run) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-pal-")));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "pal-test", version: "1.0.0" });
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
  const write = (rel, data) => fs.writeFile(path.join(root, rel), data);
  try {
    await run({ root, call, fail, read, write });
  } finally {
    await client.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

/** A minimal Adobe Swatch Exchange file with the given [name, model, values] swatches inside one group. */
function adobeAse(swatches) {
  const blocks = [];
  const block = (type, body) => {
    const head = Buffer.alloc(6);
    head.writeUInt16BE(type, 0);
    head.writeUInt32BE(body.length, 2);
    blocks.push(Buffer.concat([head, body]));
  };
  const utf16 = (s) => {
    const b = Buffer.alloc(2 + (s.length + 1) * 2);
    b.writeUInt16BE(s.length + 1, 0);
    for (let i = 0; i < s.length; i++) b.writeUInt16BE(s.charCodeAt(i), 2 + i * 2);
    return b;
  };
  block(0xc001, utf16("group"));
  for (const [name, model, values] of swatches) {
    const v = Buffer.alloc(values.length * 4 + 2);
    values.forEach((x, i) => {
      v.writeFloatBE(x, i * 4);
    });
    block(0x0001, Buffer.concat([utf16(name), Buffer.from(model, "latin1"), v]));
  }
  block(0xc002, Buffer.alloc(0));
  const head = Buffer.alloc(12);
  head.write("ASEF", 0, "latin1");
  head.writeUInt16BE(1, 4);
  head.writeUInt32BE(blocks.length, 8);
  return Buffer.concat([head, ...blocks]);
}

describe("Palette helpers", () => {
  it("builds ramps dark to light that keep the base colour", () => {
    const ramp = generateRamp("#3A9D5D", 5, 20);
    assert.equal(ramp.length, 5);
    assert.equal(ramp[2], "#3A9D5D");
    const lum = (h) => {
      const n = Number.parseInt(h.slice(1), 16);
      return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
    };
    for (let i = 1; i < ramp.length; i++) assert.ok(lum(ramp[i]) > lum(ramp[i - 1]), ramp.join(" "));
    assert.equal(new Set(generateRamp("#808080", 8, 0)).size, 8);
    assert.throws(() => generateRamp("#808080", 1), /count must be 2..16/);
  });

  it("reads GIMP, JASC, hex lists and Adobe swatches", () => {
    assert.deepEqual(parseGpl("GIMP Palette\nName: x\n#\n255 0 0 Red\n  0 255 0\tUntitled\n"), [
      { name: "Red", hex: "#FF0000" },
      { name: "color_2", hex: "#00FF00" },
    ]);
    assert.throws(() => parseGpl("hello"), /Not a GIMP palette/);
    assert.deepEqual(
      parseJascPal("JASC-PAL\r\n0100\r\n2\r\n0 0 0\r\n255 255 255\r\n").map((c) => c.hex),
      ["#000000", "#FFFFFF"]
    );
    assert.throws(() => parseJascPal("RIFF"), /Not a JASC palette/);
    assert.deepEqual(
      parseHexText("1a1c2c\n#5D275D, b13e53").map((c) => c.hex),
      ["#1A1C2C", "#5D275D", "#B13E53"]
    );
    const ase = parseAdobeAse(
      adobeAse([
        ["Red", "RGB ", [1, 0, 0]],
        ["Ink", "CMYK", [0, 0, 0, 1]],
        ["Mid", "Gray", [0.5]],
        ["White", "LAB ", [1, 0, 0]],
      ])
    );
    assert.deepEqual(
      ase.map((c) => [c.name, c.hex]),
      [
        ["Red", "#FF0000"],
        ["Ink", "#000000"],
        ["Mid", "#808080"],
        ["White", "#FFFFFF"],
      ]
    );
    assert.throws(() => parseAdobeAse(Buffer.from("nope")), /Adobe Swatch/);
  });

  it("warns about used colours that look almost the same", () => {
    const c = newCanvas("x", 4, 1, ["#00000000", "#336699", "#346699", "#FFFFFF"]);
    c.pixels[0] = [1, 2, 3, 3];
    assert.ok(colorDistance("#336699", "#346699") < 2);
    assert.ok(lintSprite(c).warnings.some((w) => w.includes("[1] and [2]")));
    c.pixels[0] = [1, 1, 3, 3];
    assert.ok(!lintSprite(c).warnings.some((w) => w.includes("almost the same")));
  });
});

describe("Palette tools", () => {
  it("generate_ramp lists a ramp or appends it to a palette file", () =>
    session(async ({ call, fail, read }) => {
      assert.match(await call("generate_ramp", { base: "#C04040", count: 3 }), /ramp_1 #.{6}\n {2}ramp_2 #C04040/);
      await call("create_palette", { path: "pal.json", colors: [{ name: "outline", hex: "#101010" }] });
      const out = await call("generate_ramp", { base: "#C04040", count: 4, name: "red", addTo: "pal.json" });
      assert.match(out, /Added 4 colour/);
      const pal = await read("pal.json");
      assert.deepEqual(
        pal.colors.map((c) => c.name),
        ["outline", "red_1", "red_2", "red_3", "red_4"]
      );
      assert.match(
        await call("generate_ramp", { base: "#C04040", count: 4, name: "red", addTo: "pal.json" }),
        /skipped/
      );
      assert.match(await fail("generate_ramp", { base: "#C04040", addTo: "missing.json" }), /No palette file/);
    }));

  it("import_palette reads files and pasted text, dropping repeats", () =>
    session(async ({ call, fail, read, write }) => {
      await write("p.gpl", "GIMP Palette\n255 0 0 Red\n255 0 0 Red again\n0 0 255 Red\n");
      assert.match(await call("import_palette", { file: "p.gpl", path: "a.json" }), /Imported 2 colour.*1 repeat/);
      assert.deepEqual(
        (await read("a.json")).colors.map((c) => c.name),
        ["Red", "Red_2"]
      );
      await write("p.ase", adobeAse([["Sky", "RGB ", [0.2, 0.4, 0.8]]]));
      await call("import_palette", { file: "p.ase", path: "b.json", name: "sky" });
      assert.equal((await read("b.json")).name, "sky");
      const near = await call("import_palette", { text: "#336699 #346699", path: "c.json" });
      assert.match(near, /look almost the same/);
      await write("p.pal", "JASC-PAL\n0100\n1\n10 20 30\n");
      await call("import_palette", { file: "p.pal", path: "d.json" });
      assert.equal((await read("d.json")).colors[0].hex, "#0A141E");
      await write("junk.bin", "<xml>");
      assert.match(await fail("import_palette", { file: "junk.bin", path: "e.json" }), /not a palette format/);
      assert.match(await fail("import_palette", { path: "e.json" }), /either file or text/);
      assert.match(await fail("import_palette", { text: "nothing", path: "e.json" }), /No colours/);
      assert.match(await fail("import_palette", { text: "#112233", path: "a.json" }), /exists|overwrite/);
    }));

  it("set_palette can move pixels to the nearest new colour or by a map", () =>
    session(async ({ call, fail, read }) => {
      const P = "s.pxdef.json";
      await call("create_sprite", {
        path: P,
        width: 3,
        height: 1,
        palette: ["#00000000", "#FF0000", "#00FF00", "#0000FF"],
      });
      await call("set_pixels", {
        path: P,
        pixels: [
          [0, 0, 1],
          [1, 0, 2],
          [2, 0, 3],
        ],
      });
      await call("edit_frames", { path: P, action: "duplicate" });
      const out = await call("set_palette", { path: P, colors: ["#00000000", "#0000EE", "#EE0000"], match: "nearest" });
      assert.match(out, /moved/);
      const s = await read(P);
      const rows = s.frames.map((f) => f.rows[0]);
      assert.equal(rows[0], rows[1]);
      // red -> 2, blue -> 1; green's nearest of the two
      assert.equal(rows[0][0], "2");
      assert.equal(rows[0][2], "1");
      await call("set_palette", { path: P, colors: ["#00000000", "#0000EE", "#EE0000"], map: { 2: 0 } });
      assert.equal((await read(P)).frames[0].rows[0][1], ".");
      assert.match(
        await fail("set_palette", { path: P, colors: ["#00000000", "#0000EE"], map: { 1: 5 } }),
        /map sends 1 to 5/
      );
    }));
});
