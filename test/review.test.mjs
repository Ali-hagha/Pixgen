// Seeing problems: preview's review view and comparisons, lint hints, and the shortened draw-step listing.
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { PNG } from "pngjs";

import { clippedSides, jaggedEdges, lintHints, outlineGaps, silhouetteOverlap, strayPixels } from "../dist/ops.js";
import { diffSprites } from "../dist/review.js";
import { createPixgenServer } from "../dist/server.js";
import { BRIEF_STEPS, stepJsonSchemas } from "../dist/tools/schemas.js";
import { Workspace } from "../dist/workspace.js";

async function session(run) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-review-")));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "review-test", version: "1.0.0" });
  await Promise.all([createPixgenServer(new Workspace({ root })).connect(serverSide), client.connect(clientSide)]);
  const raw = (name, args) => client.callTool({ name, arguments: args });
  const call = async (name, args) => {
    const r = await raw(name, args);
    assert.ok(!r.isError, `${name}: ${r.content?.[0]?.text}`);
    return r;
  };
  const fail = async (name, args) => {
    const r = await raw(name, args);
    assert.ok(r.isError, `${name} should have failed`);
    return r.content[0].text;
  };
  try {
    await run({ client, call, fail, root });
  } finally {
    await client.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

const P = "a.pxdef.json";
const image = (r) => PNG.sync.read(Buffer.from(r.content[0].data, "base64"));
const rect = (x, y, width, height, color) => ({ op: "rect", x, y, width, height, color });
const PALETTE = ["#00000000", "#101018", "#802020", "#903030", "#c06060", "#ffffff"];

/** A sprite from rows of digits; "." is transparent. */
function sprite(...rows) {
  const pixels = rows.map((r) => [...r].map((ch) => (ch === "." ? 0 : Number(ch))));
  return { name: "t", width: rows[0].length, height: rows.length, pixels, palette: PALETTE };
}

describe("preview review", () => {
  it("adds the small, greyscale, silhouette, light and dark views to the large one", () =>
    session(async ({ call }) => {
      await call("create_sprite", { path: P, width: 8, height: 8, palettePreset: "pico8" });
      await call("draw", { path: P, steps: [rect(0, 0, 8, 8, 9)] });
      const plain = image(await call("preview", { path: P, scale: 8 }));
      assert.deepEqual([plain.width, plain.height], [64, 64]);

      const r = await call("preview", { path: P, scale: 8, review: true });
      assert.match(r.content[1].text, /1x, 2x, 3x; greyscale, silhouette; on light, on dark/);
      const png = image(r);
      // Large (64) + gap (8) + 1x, 2x, 3x with gaps (8 + 16 + 24 + 16); three rows of 24 with gaps
      assert.deepEqual([png.width, png.height], [64 + 8 + 64, 3 * 24 + 2 * 8]);
      const at = (x, y) => [...png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 3)];
      const grey = at(72 + 12, 32 + 12);
      assert.ok(grey[0] === grey[1] && grey[1] === grey[2] && grey[0] > 0, `greyscale is ${grey}`);
      assert.deepEqual(at(72 + 32 + 12, 32 + 12), [0, 0, 0], "silhouette");
      assert.deepEqual(at(72 + 12, 64 + 12), [0xff, 0x00, 0x4d], "on light");

      await call("draw", { path: P, steps: [rect(1, 1, 4, 4, 12)] });
      const both = await call("preview", { path: P, scale: 8, review: true, against: "previous" });
      assert.equal(both.content.filter((b) => b.type === "image").length, 2);
      assert.match(both.content[2].text, /First image:.*differ/);
      assert.match(both.content[2].text, /Second image: review view\./);
    }));
});

describe("preview against", () => {
  it("compares with the previous version and with another sprite", () =>
    session(async ({ call, fail }) => {
      await call("create_sprite", { path: P, width: 8, height: 8, palettePreset: "pico8" });
      assert.match(await fail("preview", { path: P, against: "previous" }), /no previous version/);
      await call("draw", { path: P, steps: [rect(1, 1, 4, 4, 9)] });
      await call("draw", { path: P, steps: [rect(2, 3, 2, 1, 12)] });

      const r = await call("preview", { path: P, scale: 4, against: "previous" });
      assert.match(r.content[1].text, /2 pixel\(s\) differ, within x 2\.\.3, y 3\.\.3\..*use undo/);
      const png = image(r);
      assert.deepEqual([png.width, png.height], [3 * 32 + 2 * 8, 32 + 8 + 16]);
      // Looking doesn't undo anything
      assert.match((await call("preview", { path: P, against: P })).content[1].text, /No pixels differ/);

      await call("create_sprite", { path: "b.pxdef.json", width: 10, height: 8, palettePreset: "pico8" });
      const other = (await call("preview", { path: P, against: "b.pxdef.json" })).content[1].text;
      assert.match(other, /16 pixel\(s\) differ/);
      assert.match(other, /Size: 10x8 -> 8x8/);
      assert.doesNotMatch(other, /use undo/);
      assert.match(await fail("preview", { path: P, against: "nope.pxdef.json" }), /No sprite at nope/);
    }));

  it("compares the same frame of an animation", () =>
    session(async ({ call, fail }) => {
      await call("create_sprite", { path: P, width: 8, height: 8, palettePreset: "pico8" });
      await call("edit_frames", { path: P, action: "add", count: 1 });
      await call("draw", { path: P, frame: 1, steps: [rect(0, 0, 3, 1, 9)] });
      const text = async (frame) => (await call("preview", { path: P, frame, against: "previous" })).content[1].text;
      assert.match(await text(0), /No pixels differ in this frame/);
      assert.match(await text(1), /3 pixel\(s\) differ/);
      await call("create_sprite", { path: "still.pxdef.json", width: 8, height: 8, palettePreset: "pico8" });
      assert.match(await fail("preview", { path: P, frame: 1, against: "still.pxdef.json" }), /has no frame 1/);
    }));

  it("counts a changed colour, but not a changed index with the same colour", () => {
    const a = sprite("12", "34");
    assert.equal(diffSprites(a, { ...a, palette: PALETTE.with(1, "#202028") }).changed, 1);
    const swapped = {
      ...a,
      pixels: [
        [2, 1],
        [3, 4],
      ],
      palette: PALETTE.with(1, PALETTE[2]).with(2, PALETTE[1]),
    };
    assert.equal(diffSprites(a, swapped).changed, 0);
  });
});

describe("Lint hints", () => {
  const clean = sprite(
    "................",
    "....11111111....",
    "...1444444441...",
    "..144444444441..",
    "..143333333341..",
    "..133333333331..",
    "..133333333331..",
    "...1333333331...",
    "....11111111....",
    "................"
  );
  const edit = (...changes) => ({
    ...clean,
    pixels: clean.pixels.map((row, y) => row.map((v, x) => changes.find((c) => c[0] === x && c[1] === y)?.[2] ?? v)),
  });

  it("stay quiet on a clean sprite, a glint, a texture and a full tile", () => {
    assert.deepEqual(lintHints(clean), []);
    assert.deepEqual(strayPixels(edit([6, 6, 5])), [], "the lightest colour is an accent");
    assert.deepEqual(strayPixels(edit([5, 6, 2], [8, 6, 2])), [], "repeated nearby");
    assert.deepEqual(lintHints(sprite("1234", "4321", "1234", "4321")), []);
  });

  it("point at noise, bumps, outline gaps and cut-off art", () => {
    assert.deepEqual(strayPixels(edit([7, 6, 2])), [[7, 6]]);
    assert.deepEqual(jaggedEdges(edit([8, 0, 1])), [[8, 0]]);
    // A 1px step between two long runs, on a slope
    assert.deepEqual(jaggedEdges(sprite("....1111", "...11111", "11111111")), [[3, 1]]);
    assert.deepEqual(outlineGaps(edit([2, 5, 3])), [[2, 5]]);
    const cut = { ...clean, height: 7, pixels: clean.pixels.slice(0, 7) };
    assert.deepEqual(clippedSides(cut), ["bottom"]);
    assert.equal(lintHints(edit([7, 6, 2], [8, 0, 1], [2, 5, 3])).length, 3);
  });

  it("compare silhouettes wherever they sit on the canvas", () => {
    assert.equal(silhouetteOverlap(clean, clean), 1);
    assert.equal(silhouetteOverlap(sprite("11..", "11.."), sprite("..22", "..22")), 1);
    assert.equal(silhouetteOverlap(sprite("1111"), sprite("1", "1", "1", "1")) < 0.3, true);
    assert.equal(silhouetteOverlap(sprite("...."), clean), 0);
  });

  it("are listed apart from warnings, per frame, and across a set", () =>
    session(async ({ call }) => {
      await call("create_sprite", { path: P, width: 16, height: 16, palettePreset: "pico8" });
      const steps = [rect(3, 3, 10, 10, 9), rect(4, 4, 8, 4, 10), { op: "outline", color: 1 }];
      await call("draw", { path: P, steps });
      const lint = async (args) => (await call("lint_sprite", { path: P, ...args })).content[0].text;
      assert.doesNotMatch(await lint(), /Hints/);

      await call("draw", { path: P, steps: [rect(7, 1, 1, 1, 1)] });
      const one = await lint();
      assert.match(one, /Status: OK\nHints.*\n {2}- The edge stutters.*\(7,1\)/);
      await call("edit_frames", { path: P, action: "duplicate", count: 1 });
      assert.match(
        await lint(),
        /Status: OK\nHints.*\n {2}- Frames 0 and 1 are identical.*\n {2}- frame 0: .*\n {2}- frame 1: /
      );

      await call("clone_sprite", { src: P, dest: "b.pxdef.json" });
      await call("create_sprite", { path: "c.pxdef.json", width: 16, height: 16, palettePreset: "pico8" });
      await call("draw", { path: "c.pxdef.json", steps: [rect(2, 7, 12, 2, 5)] });
      const set = await lint({ frame: 0, others: [P, "b.pxdef.json", "c.pxdef.json"] });
      assert.match(set, /same silhouette as b\.pxdef\.json \(100% overlap\)/);
      assert.doesNotMatch(set, /silhouette as (a|c)\.pxdef/);
    }));
});

describe("Shortened draw steps", () => {
  it("list every step and every field, and still check calls in full", () =>
    session(async ({ client, call, fail }) => {
      const draw = (await client.listTools()).tools.find((t) => t.name === "draw");
      const variants = draw.inputSchema.properties.steps.items.oneOf;
      const listed = variants.flatMap((v) => v.properties.op.enum ?? [v.properties.op.const]);
      const all = stepJsonSchemas();
      assert.deepEqual([...listed].sort(), [...all.keys()].sort());
      const brief = variants.find((v) => v.properties.op.enum?.includes("panel")).description;
      for (const op of BRIEF_STEPS) {
        const line = brief.slice(brief.indexOf(`${op}: `));
        for (const field of Object.keys(all.get(op).properties)) {
          if (!["op", "clip", "id"].includes(field)) assert.match(line, new RegExp(`\\b${field}\\b`), `${op}.${field}`);
        }
      }
      // Every step takes clip and id, so they are explained once
      for (const schema of all.values()) assert.ok(schema.properties.clip && schema.properties.id);
      assert.match(
        draw.inputSchema.properties.steps.description,
        /Any step also takes clip \{last\?, rect\?, colors\?\}/
      );

      await call("create_sprite", { path: P, width: 8, height: 8, palettePreset: "pico8" });
      const bad = await fail("draw", { path: P, steps: [{ op: "bevel", highlight: 1, shade: 2 }] });
      assert.match(bad, /required \(palette index or colour name\) at steps\[0\]\.shadow/);
      assert.match(bad, /Unrecognized key: "shade"/);
      assert.match(await fail("draw", { path: P, steps: [rect(0, 0, 2, 2, -1)] }), /steps\[0\]\.color/);

      const uri = "pixgen://reference/draw-steps";
      const full = JSON.parse((await client.readResource({ uri })).contents[0].text);
      assert.deepEqual(full.panel.required, all.get("panel").required);
    }));
});
