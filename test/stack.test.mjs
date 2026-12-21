import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { PNG } from "pngjs";

import { checkAgainstProfile, exportStack } from "../dist/exporter.js";
import { encodeAnimatedGif, gifDelayCs, MAX_GIF_FRAMES } from "../dist/gif.js";
import { newCanvas, serializeSprite } from "../dist/sprite.js";
import { evenAngles, findThinDetails, renderStackFrames, renderStackGif, renderStackTurntable } from "../dist/stack.js";
import { Workspace } from "../dist/workspace.js";

const PAL = ["#00000000", "#FF0000", "#00FF00", "#0000FF"];

/** A slice from rows of digits ('.' = transparent). */
function slice(rows, name = "s") {
  const c = newCanvas(name, rows[0].length, rows.length, PAL);
  c.pixels = rows.map((r) => [...r].map((ch) => (ch === "." ? 0 : Number(ch))));
  return c;
}

const LETTER = { "255,0,0": "1", "0,255,0": "2", "0,0,255": "3" };

/** A 1x frame as rows of digits, with the 2px margin removed. */
function frameRows({ width, height, frames }, i = 0) {
  const rows = [];
  for (let y = 2; y < height - 2; y++) {
    let row = "";
    for (let x = 2; x < width - 2; x++) {
      const o = (y * width + x) * 4;
      const px = frames[i].subarray(o, o + 4);
      row += px[3] === 0 ? "." : (LETTER[px.subarray(0, 3).join(",")] ?? "#");
    }
    rows.push(row);
  }
  return rows;
}

function solidFrame(width, height, colorAt) {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) rgba.set(colorAt(i), i * 4);
  return { width, height, rgba };
}

function decodeLzw(data, minCodeSize, pixelCount) {
  const clear = 1 << minCodeSize;
  let table, size, prev;
  let clears = 0;
  let pos = 0;
  const reset = () => {
    table = Array.from({ length: clear + 2 }, (_, i) => [i]);
    size = minCodeSize + 1;
    prev = undefined;
  };
  const read = () => {
    let v = 0;
    for (let i = 0; i < size; i++, pos++) v |= ((data[pos >> 3] >> (pos & 7)) & 1) << i;
    return v;
  };
  const out = [];
  reset();
  for (;;) {
    assert.ok(pos + size <= data.length * 8, "LZW data ends without an end code");
    const code = read();
    if (code === clear) {
      clears++;
      reset();
      continue;
    }
    if (code === clear + 1) break;
    assert.ok(code < table.length || (code === table.length && prev), `bad LZW code ${code}`);
    const entry = table[code] ?? [...prev, prev[0]];
    for (const p of entry) out.push(p);
    if (prev && table.length < 4096) {
      table.push([...prev, entry[0]]);
      if (table.length === 1 << size && size < 12) size++;
    }
    prev = entry;
  }
  assert.equal(out.length, pixelCount);
  return { out, clears };
}

/** A small independent GIF reader: frames come back as RGBA. */
function decodeGif(buf) {
  assert.equal(buf.toString("latin1", 0, 6), "GIF89a");
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  const tableSize = 2 << (buf[10] & 7);
  const colors = buf.subarray(13, 13 + tableSize * 3);
  let p = 13 + tableSize * 3;
  let loop, control;
  const frames = [];
  const blocks = () => {
    const parts = [];
    while (buf[p] !== 0) {
      parts.push(buf.subarray(p + 1, p + 1 + buf[p]));
      p += buf[p] + 1;
    }
    p++;
    return Buffer.concat(parts);
  };
  while (buf[p] !== 0x3b) {
    if (buf[p] === 0x21) {
      const label = buf[p + 1];
      p += 2;
      const data = blocks();
      if (label === 0xff) {
        assert.equal(data.toString("latin1", 0, 11), "NETSCAPE2.0");
        loop = data.readUInt16LE(12);
      } else if (label === 0xf9) {
        control = {
          transparent: data[0] & 1 ? data[3] : -1,
          disposal: (data[0] >> 2) & 7,
          delay: data.readUInt16LE(1),
        };
      }
    } else {
      assert.equal(buf[p], 0x2c);
      p += 10;
      const min = buf[p++];
      const { out, clears } = decodeLzw(blocks(), min, width * height);
      const rgba = new Uint8Array(width * height * 4);
      out.forEach((idx, i) => {
        if (idx !== control.transparent) rgba.set([...colors.subarray(idx * 3, idx * 3 + 3), 255], i * 4);
      });
      frames.push({ ...control, rgba, clears });
    }
  }
  assert.equal(p, buf.length - 1, "nothing after the trailer");
  return { width, height, loop, frames };
}

describe("GIF encoder", () => {
  it("round-trips pixels, transparency, timing and looping", () => {
    const a = solidFrame(5, 3, (i) => (i % 2 ? [255, 0, 0, 255] : [0, 0, 0, 0]));
    const b = solidFrame(5, 3, (i) => [0, i * 10, 255, 255]);
    const gif = decodeGif(encodeAnimatedGif([a, b], { fps: 12.5 }));
    assert.deepEqual([gif.width, gif.height, gif.loop, gif.frames.length], [5, 3, 0, 2]);
    assert.deepEqual(gif.frames[0].rgba, a.rgba);
    assert.deepEqual(gif.frames[1].rgba, b.rgba);
    assert.equal(gif.frames[0].delay, 8);
    assert.equal(gif.frames[0].disposal, 2);

    const opaque = decodeGif(encodeAnimatedGif([b]));
    assert.equal(opaque.frames[0].disposal, 1);
    assert.equal(opaque.frames[0].transparent, -1);
  });

  it("handles every colour count and images that overflow the LZW code table", () => {
    for (const colors of [1, 2, 3, 4, 5, 16, 17, 256]) {
      let seed = 7;
      const noise = solidFrame(160, 120, (i) => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return [i < colors ? i : Math.floor(seed / 65536) % colors, 9, 9, 255];
      });
      const gif = decodeGif(encodeAnimatedGif([noise]));
      assert.deepEqual(gif.frames[0].rgba, noise.rgba, `${colors} colours`);
      if (colors === 256) assert.ok(gif.frames[0].clears > 1, "the table was reset part-way");
    }
  });

  it("ends correctly at every image length", () => {
    // The last code can land exactly where the code size grows
    for (let n = 1; n <= 600; n++) {
      const f = solidFrame(n, 1, (i) => [(i * i * 31 + (i >> 3)) % 4, 0, 0, 255]);
      assert.deepEqual(decodeGif(encodeAnimatedGif([f])).frames[0].rgba, f.rgba, `${n} pixels`);
    }
  });

  it("rejects bad input with clear errors", () => {
    const f = solidFrame(2, 2, () => [0, 0, 0, 255]);
    assert.throws(() => encodeAnimatedGif([]), /at least one frame/);
    assert.throws(() => encodeAnimatedGif(Array(MAX_GIF_FRAMES + 1).fill(f)), /at most 512 frames/);
    assert.throws(() => encodeAnimatedGif([f, solidFrame(3, 2, () => [0, 0, 0, 255])]), /frame 1 is 3x2/);
    assert.throws(() => encodeAnimatedGif([f], { fps: 0 }), /fps must be/);
    const many = solidFrame(257, 1, (i) => [i & 255, i >> 8, 0, 255]);
    assert.throws(() => encodeAnimatedGif([many]), /at most 256 colours.*shared palette/);
    assert.equal(gifDelayCs(60), 2);
  });
});

describe("Stack renderer", () => {
  const flat = { yScale: 1, groundShadow: false };

  it("turns clockwise, exactly at quarter turns", () => {
    const s = slice(["12", "3."]);
    const r = renderStackFrames([s], [0, 90, 180, 270, 360], flat);
    assert.deepEqual(frameRows(r, 0), ["12", "3."]);
    assert.deepEqual(frameRows(r, 1), ["31", ".2"]);
    assert.deepEqual(frameRows(r, 2), [".3", "21"]);
    assert.deepEqual(frameRows(r, 3), ["2.", "13"]);
    assert.deepEqual(r.frames[4], r.frames[0]);
  });

  it("draws later slices higher up and on top", () => {
    const r = renderStackFrames([slice(["111", "111", "111"]), slice(["...", ".2.", "..."])], [0], flat);
    assert.deepEqual(frameRows(r), ["121", "111", "111"]);
  });

  it("fills the rows between slices only when asked", () => {
    // A wall one pixel deep: without filling, the background shows between its slices
    const wall = [slice(["....", "1111", "....", "...."]), slice(["....", "2222", "....", "...."])];
    const rows = (fillGaps) => frameRows(renderStackFrames(wall, [0], { ...flat, layerSpacing: 3, fillGaps }));
    assert.deepEqual(rows(true), ["2222", "1111", "1111", "1111"]);
    assert.deepEqual(rows(false), ["2222", "....", "....", "1111"]);
  });

  it("squashes with yScale and adds a shadow row", () => {
    const s = slice(Array(8).fill("11111111"));
    assert.equal(frameRows(renderStackFrames([s], [0], flat)).length, 8);
    assert.equal(frameRows(renderStackFrames([s], [0], { ...flat, yScale: 0.5 })).length, 4);
    const shadowed = frameRows(renderStackFrames([s], [0], { yScale: 1 }));
    assert.equal(shadowed.length, 9);
    assert.equal(shadowed[8], "########");
  });

  it("never clips, even at the extremes", () => {
    const size = 15;
    const s = slice(Array(size).fill("1".repeat(size)));
    for (const layerSpacing of [0.5, 1.25, 4]) {
      const opts = { layerSpacing, yScale: 1, groundShadow: true };
      const r = renderStackFrames([s, s, s], evenAngles(72), opts);
      const rise = Math.round(2 * layerSpacing);
      // Square corners reach half the diagonal in every direction
      assert.ok(r.width - 4 >= Math.floor(size * Math.SQRT2) - 1, `width ${r.width}`);
      assert.ok(r.height - 4 >= Math.floor(size * Math.SQRT2) - 1 + rise + 1, `height ${r.height}`);
      for (const f of r.frames) assert.equal(f.length, r.width * r.height * 4);
    }
  });

  it("lays out turntables and applies background and greyscale", () => {
    const s = slice(["11", "11"]);
    const opts = { ...flat, scale: 2, columns: 2 };
    const one = renderStackFrames([s], [0, 90, 180], flat);
    const png = PNG.sync.read(renderStackTurntable([s], [0, 90, 180], { ...opts, background: "#102030" }));
    assert.deepEqual([png.width, png.height], [2 * one.width * 2 + 3 * 4, 2 * one.height * 2 + 3 * 4]);
    const at = (img, x, y) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];
    assert.deepEqual(at(png, 4, 4), [0x10, 0x20, 0x30, 255]);
    assert.deepEqual(at(png, 8, 8), [255, 0, 0, 255]);

    const gray = PNG.sync.read(renderStackTurntable([s], [0], { ...opts, grayscale: true }));
    assert.deepEqual(at(gray, 8, 8), [76, 76, 76, 255]);
    const clear = PNG.sync.read(renderStackTurntable([s], [0], { ...opts, background: "transparent" }));
    assert.deepEqual(at(clear, 4, 4), [0, 0, 0, 0]);
  });

  it("rejects mismatched, empty and oversized stacks", () => {
    const s = slice(["1"]);
    assert.throws(() => renderStackFrames([s, slice(["11"], "wide")], [0]), /'wide' is 2x1.*resize_sprite/);
    assert.throws(() => renderStackFrames([slice([".."])], [0]), /nothing to draw/);
    assert.throws(() => renderStackFrames([s], [0], { layerSpacing: 9 }), /layerSpacing/);
    assert.throws(() => renderStackFrames([s], [0], { background: "#11223344" }), /opaque hex colour/);
    const big = slice(Array(128).fill("1".repeat(128)));
    assert.throws(() => renderStackTurntable([big], evenAngles(8), { scale: 16 }), /too large.*smaller scale/);
    assert.throws(() => renderStackGif([big], { scale: 16 }), /too large.*smaller scale/);
  });
});

describe("Thin detail check", () => {
  /** A red block 14 wide, three slices tall, with a green strip down its left side (x = 1). */
  const block = (depth) => {
    const s = slice(Array(16).fill(`.${"1".repeat(14)}.`), "block");
    for (let y = 5; y < 10; y++) for (let x = 1; x <= depth; x++) s.pixels[y][x] = 2;
    return [s, s, s];
  };

  it("reports a 1px strip that disappears, where and when", () => {
    const found = findThinDetails(block(1));
    assert.equal(found.length, 1);
    const { angles, ...where } = found[0];
    assert.deepEqual(where, {
      firstSlice: 0,
      lastSlice: 2,
      colorIndex: 2,
      hex: "#00FF00FF",
      x0: 1,
      y0: 5,
      x1: 1,
      y1: 9,
    });
    assert.ok(angles.length > 0);

    // The renderer agrees: far less green there than with a 2px strip
    const green = (stack, deg) => {
      const px = renderStackFrames(stack, [deg]).frames[0];
      let n = 0;
      for (let o = 0; o < px.length; o += 4) if (px[o + 3] && px[o + 1] === 255) n++;
      return n;
    };
    const side = angles.find((d) => d > 180);
    assert.ok(side, `angles: ${angles}`);
    assert.ok(green(block(1), side) * 2 < green(block(2), side));
  });

  it("is satisfied by 2px, and ignores plain stacks", () => {
    assert.deepEqual(findThinDetails(block(2)), []);
    assert.deepEqual(findThinDetails(block(0)), []);
  });

  it("skips stacks that are too large to check quickly", () => {
    const big = newCanvas("big", 128, 128, PAL);
    for (const row of big.pixels) row.fill(1);
    big.pixels[60][0] = 2;
    assert.equal(findThinDetails(Array(200).fill(big), { layerSpacing: 4 }), undefined);
  });
});

describe("Stack export", () => {
  it("writes a strip and metadata, and lets a slice repeat", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-stack-"));
    const ws = new Workspace({ root });
    const a = slice(["11", "11"], "wall");
    const b = slice(["22", "2."], "roof");
    const r = await exportStack(ws, [a, a, b], { outputDir: "out", name: "hut", layerSpacing: 2, yScale: 0.6 });
    const png = PNG.sync.read(await fs.readFile(r.pngPath));
    assert.deepEqual([png.width, png.height], [6, 2]);
    assert.deepEqual([...png.data.subarray(16, 20)], [0, 255, 0, 255]);
    const meta = JSON.parse(await fs.readFile(r.jsonPath, "utf8"));
    assert.equal(path.basename(r.jsonPath), "hut.stack.json");
    assert.deepEqual(
      [meta.format, meta.sliceCount, meta.layerSpacing, meta.yScale, meta.image],
      ["pixgen-stack", 3, 2, 0.6, "hut.png"]
    );
    assert.deepEqual(
      meta.frames.map((f) => f.name),
      ["00_wall", "01_wall", "02_roof"]
    );
    assert.deepEqual(meta.frames[2], { z: 2, name: "02_roof", x: 4, y: 0, w: 2, h: 2 });

    const v = await exportStack(ws, [a, b], { outputDir: "out", name: "tall", direction: "vertical", extrude: 1 });
    assert.deepEqual([v.width, v.height], [4, 8]);
    const big = newCanvas("big", 128, 128, PAL);
    await assert.rejects(exportStack(ws, Array(40).fill(big), { outputDir: "out", name: "x" }), /5120px long/);
  });
});

describe("Stack tools over MCP", () => {
  it("previews and exports, and keeps to the sandbox", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-stack-mcp-"));
    for (const [i, rows] of [
      ["11", "11"],
      ["22", "22"],
      ["3.", ".."],
    ].entries()) {
      await fs.writeFile(path.join(root, `s${i}.pxdef.json`), serializeSprite(slice(rows, `s${i}`)));
    }
    const client = new Client({ name: "stack-test", version: "1.0.0" });
    await client.connect(
      new StdioClientTransport({ command: "node", args: [path.resolve("dist/index.js"), "--root", root] })
    );
    const call = (name, args) => client.callTool({ name, arguments: args });
    try {
      const paths = ["s0.pxdef.json", "s1.pxdef.json", "s1.pxdef.json", "s2.pxdef.json"];
      const shown = await call("preview_stack", {
        paths,
        outPath: "out/turn.png",
        outGifPath: "out/turn.gif",
        gifFrames: 6,
        fps: 15,
      });
      assert.ok(!shown.isError, shown.content[0].text);
      const inline = Buffer.from(shown.content[0].data, "base64");
      assert.deepEqual(await fs.readFile(path.join(root, "out/turn.png")), inline);
      assert.match(shown.content[1].text, /6 frames at 14\.3 fps/);
      assert.equal(decodeGif(await fs.readFile(path.join(root, "out/turn.gif"))).frames.length, 6);

      const both = await call("preview_stack", { paths, frames: 4, angles: [0] });
      assert.ok(both.isError);
      assert.match(both.content[0].text, /not both/);
      const outside = await call("preview_stack", { paths, outPath: "../escape.png" });
      assert.ok(outside.isError);
      assert.match(outside.content[0].text, /outside the Pixgen root/);

      const exported = await call("export_stack", { paths, outputDir: "out", name: "thing" });
      assert.ok(!exported.isError, exported.content[0].text);
      const meta = JSON.parse(await fs.readFile(path.join(root, "out/thing.stack.json"), "utf8"));
      assert.equal(meta.sliceCount, 4);

      const prompt = await client.getPrompt({ name: "create-sprite-stack", arguments: { subject: "crate" } });
      assert.match(prompt.messages[0].content.text, /crate/);
    } finally {
      await client.close();
    }
  });
});

describe("Agent guidance and one-call stacks", () => {
  async function session(run) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-agent-"));
    const client = new Client({ name: "agent-test", version: "1.0.0" });
    await client.connect(
      new StdioClientTransport({ command: "node", args: [path.resolve("dist/index.js"), "--root", root] })
    );
    const call = (name, args) => client.callTool({ name, arguments: args });
    const exists = (p) =>
      fs.stat(path.join(root, p)).then(
        () => true,
        () => false
      );
    try {
      await run({ root, client, call, exists });
    } finally {
      await client.close();
    }
  }
  const fail = (result, pattern) => {
    assert.ok(result.isError, "expected an error");
    assert.match(result.content[0].text, pattern);
  };
  const rect = (color, size = 4) => ({ op: "rect", x: 0, y: 0, width: size, height: size, color });

  it("only names real tools and draw steps in its instructions and prompts", () =>
    session(async ({ client }) => {
      const { tools } = await client.listTools();
      const steps = tools.find((t) => t.name === "draw").inputSchema.properties.steps.items;
      const ops = (steps.oneOf ?? steps.anyOf).flatMap((s) => s.properties.op.enum ?? [s.properties.op.const]);
      assert.ok(ops.includes("ellipse"));
      // Every snake_case name, and polygon only as a kind of shape: there is no polygon step. Example steps are left
      // out, since they hold ids and colour names; pixgen.test.mjs draws them.
      const known = new Set([...tools.map((t) => t.name), ...ops]);
      const texts = [client.getInstructions()];
      for (const p of (await client.listPrompts()).prompts) {
        texts.push((await client.getPrompt({ name: p.name, arguments: {} })).messages[0].content.text);
      }
      assert.match(texts[0], /create_stack/);
      for (const full of texts) {
        const t = full.replace(/^\[\{.*\}\]$/gm, "");
        for (const [name] of t.matchAll(/\b[a-z]+_[a-z0-9_]+\b/g)) assert.ok(known.has(name), `unknown name: ${name}`);
        if (/polygon/.test(t)) assert.match(t, /`shape` step[^.]*`kind`[^.]*`polygon`/);
      }
    }));

  it("creates palette files safely", () =>
    session(async ({ root, call, exists }) => {
      const colors = [
        { name: "dark", hex: "#111111" },
        { name: "red", hex: "#FF0000" },
      ];
      const made = await call("create_palette", { path: "art/pal.json", colors });
      assert.ok(!made.isError, made.content[0].text);
      assert.match(made.content[0].text, /\[2\] #FF0000FF red/);
      assert.equal(JSON.parse(await fs.readFile(path.join(root, "art/pal.json"), "utf8")).name, "pal");
      const used = await call("create_sprite", { path: "a.pxdef.json", paletteProfile: "art/pal.json" });
      assert.ok(!used.isError, used.content[0].text);

      fail(await call("create_palette", { path: "art/pal.json", colors }), /already exists/);
      fail(await call("create_palette", { path: "a.pxdef.json", colors, overwrite: true }), /not \.pxdef\.json/);
      fail(await call("create_palette", { path: "../x.json", colors }), /outside the Pixgen root/);
      fail(
        await call("create_palette", { path: "b.json", colors: [colors[0], { name: "dup", hex: "#111" }] }),
        /repeats colour/
      );
      assert.equal(await exists("b.json"), false);
    }));

  it("draws a stack in one call, with from and repeat", () =>
    session(async ({ root, call }) => {
      const args = {
        dir: "hut",
        width: 4,
        height: 4,
        palette: PAL,
        slices: [
          { steps: [rect(1)] },
          { from: 0, steps: [{ op: "pixels", pixels: [[0, 0, 2]] }], repeat: 3 },
          { steps: [rect(3, 2)] },
        ],
      };
      const made = await call("create_stack", args);
      assert.ok(!made.isError, made.content[0].text);
      const paths = JSON.parse(made.content[1].text.split("\n")[2]);
      const file = (n) => `hut/slice_0${n}.pxdef.json`;
      assert.deepEqual(paths, [0, 1, 1, 1, 2].map(file));

      const ws = new Workspace({ root });
      const [first, second] = [await ws.loadSprite(file(0)), await ws.loadSprite(file(1))];
      assert.equal(first.pixels[0][0], 1, "from copies the slice, it doesn't change it");
      assert.deepEqual([second.name, second.pixels[0][0], second.pixels[3][3]], ["slice_01", 2, 1]);

      // The returned paths work as they are, and give the same image
      const again = await call("preview_stack", { paths });
      assert.equal(again.content[0].data, made.content[0].data);

      fail(await call("create_stack", args), /already exists/);
      const shorter = await call("create_stack", { ...args, slices: args.slices.slice(0, 2), overwrite: true });
      assert.match(shorter.content[1].text, /older slices.*slice_02/);
    }));

  it("warns about thin details by name, until they are fixed", () =>
    session(async ({ call }) => {
      await call("create_palette", {
        path: "pal.json",
        colors: [
          { name: "paint", hex: "#FF0000" },
          { name: "window", hex: "#00FF00" },
        ],
      });
      const strip = (width) => ({ op: "rect", x: 1, y: 5, width, height: 5, color: 2 });
      const made = await call("create_stack", {
        dir: "box",
        width: 16,
        height: 16,
        paletteProfile: "pal.json",
        slices: [{ steps: [{ op: "rect", x: 1, y: 0, width: 14, height: 16, color: 1 }, strip(1)], repeat: 3 }],
      });
      const warning = /WARNING: 1 detail.*\n {2}- window \[2\] at x=1, y=5\.\.9 in slice_00: mostly disappears at .*°/;
      assert.match(made.content[1].text, warning);
      const paths = Array(3).fill("box/slice_00.pxdef.json");
      assert.match((await call("preview_stack", { paths })).content[1].text, warning);

      // Widened, but with pixels left out: the box looks 2px deep, so the reply names the gaps
      const gaps = {
        op: "pixels",
        pixels: [
          [2, 5, 1],
          [2, 6, 1],
          [2, 8, 1],
          [2, 9, 1],
        ],
      };
      await call("draw", { path: paths[0], steps: [strip(2), gaps] });
      assert.match(
        (await call("preview_stack", { paths })).content[1].text,
        /x=1\.\.2, y=5\.\.9 \(that box has gaps: also fill \[2, 5\], \[2, 6\], \[2, 8\], \[2, 9\]\) in slice_00/
      );
      await call("draw", { path: paths[0], steps: [strip(2)] });
      assert.doesNotMatch((await call("preview_stack", { paths })).content[1].text, /WARNING/);
    }));

  it("writes nothing when a stack can't be drawn", () =>
    session(async ({ root, call, exists }) => {
      const make = (slices, more = {}) =>
        call("create_stack", { dir: "bad", width: 4, height: 4, palette: PAL, slices, ...more });
      fail(await make([{ steps: [rect(1)] }, { steps: [rect(1), rect(9)] }]), /Slice 1: Step 2 \(rect\)/);
      fail(await make([{ from: 0 }]), /earlier slice/);
      fail(await make([{ steps: [rect(1)] }, {}]), /Slice 1 needs steps/);
      fail(
        await make([
          { steps: [rect(1)], repeat: 150 },
          { from: 0, repeat: 100 },
        ]),
        /at most 200/
      );
      fail(await make([{ steps: [rect(1)] }], { dir: "../bad" }), /outside the Pixgen root/);
      assert.equal(await exists("bad"), false);

      // One slice already there: none of the others are written
      await fs.mkdir(path.join(root, "bad"));
      await fs.writeFile(path.join(root, "bad/slice_01.pxdef.json"), serializeSprite(slice(["1"])));
      fail(await make([{ steps: [rect(1)] }, { from: 0 }]), /slice_01.*already exists/);
      assert.equal(await exists("bad/slice_00.pxdef.json"), false);
    }));
});

describe("Sprite stack examples", () => {
  for (const [folder, name, count, scale] of [
    ["police-car", "police_car", 10, 10],
    ["sports-car", "sports_car", 13, 5],
  ]) {
    it(`${folder}: slices match the palette and the committed GIF`, async () => {
      const dir = path.resolve("examples", folder);
      const ws = new Workspace({ root: dir });
      const files = (await fs.readdir(path.join(dir, "slices"))).sort();
      assert.equal(files.length, count);
      const slices = await Promise.all(files.map((f) => ws.loadSprite(`slices/${f}`)));
      const profile = await ws.loadPaletteProfile("palette.json");
      for (const s of slices) checkAgainstProfile(s, profile);
      assert.deepEqual(findThinDetails(slices, { layerSpacing: 1, yScale: 0.72 }), []);
      const gif = renderStackGif(slices, { layerSpacing: 1, yScale: 0.72, scale, frames: 48, fps: 12.5 });
      assert.ok(gif.equals(await fs.readFile(path.join(dir, `${name}.gif`))), `run: npm run example:${folder}`);
    });
  }
});
