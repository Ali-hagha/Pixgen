// Editing without redrawing: colours and ramps by name, and recipes (saved steps that can be changed and redrawn).
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { getBuiltinPalette, listBuiltinPalettes, parsePaletteProfile } from "../dist/palette.js";
import { isRecipe, parseRecipe, recipePath, serializeRecipe } from "../dist/recipe.js";
import { createPixgenServer } from "../dist/server.js";
import { parseSprite } from "../dist/sprite.js";
import { Workspace } from "../dist/workspace.js";

const P = "a.pxdef.json";
const RECIPE = "a.recipe.json";
const rect = (x, y, width, height, color, more = {}) => ({ op: "rect", x, y, width, height, color, ...more });

async function session(run, options = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-recipe-")));
  const open = async () => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "recipe-test", version: "1.0.0" });
    await Promise.all([
      createPixgenServer(new Workspace({ root, ...options })).connect(serverSide),
      client.connect(clientSide),
    ]);
    return client;
  };
  let client = await open();
  const raw = async (name, args) => {
    try {
      return await client.callTool({ name, arguments: args });
    } catch (err) {
      return { isError: true, content: [{ type: "text", text: err.message }] };
    }
  };
  const textOf = (r) => r.content.find((c) => c.type === "text").text;
  const file = (name) => path.join(root, name);
  const t = {
    root,
    file,
    async ok(name, args) {
      const r = await raw(name, args);
      assert.ok(!r.isError, textOf(r));
      return textOf(r);
    },
    async fail(name, args) {
      const r = await raw(name, args);
      assert.ok(r.isError, `expected an error, got: ${textOf(r)}`);
      return textOf(r);
    },
    draw: (args) => t.ok("draw", { path: P, ...args }),
    sprite: async (name = P) => parseSprite(await fs.readFile(file(name), "utf8")),
    rows: async (name = P) =>
      (await t.sprite(name)).pixels.map((r) => r.map((v) => (v ? v.toString(36) : ".")).join("")),
    exists: (name) =>
      fs.stat(file(name)).then(
        () => true,
        () => false
      ),
    listed: async (args = {}) => (await t.ok("preview", { path: P, recipe: true, ...args })).split("\n").slice(1),
    async restart() {
      await client.close();
      client = await open();
    },
  };
  try {
    await run(t);
  } finally {
    await client.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}
const blank = (t, more = {}) =>
  t.ok("create_sprite", { path: P, width: 6, height: 4, palettePreset: "pico8", ...more });

describe("Colours by name", () => {
  it("work in every step field, in clip and in mask", () =>
    session(async (t) => {
      const steps = [
        rect(0, 0, 6, 4, "red"),
        { op: "pixels", pixels: [[0, 0, "white"]] },
        { op: "pixmap", x: 1, rows: ["ab"], key: { a: "blue", b: 0 } },
        { op: "replace", from: "white", to: "black" },
        {
          op: "shape",
          kind: "ellipse",
          points: [
            [3, 1],
            [4, 2],
          ],
          ramp: ["green"],
          clip: { colors: ["red"] },
        },
        { op: "dither", x: 0, y: 3, width: 2, height: 1, colorA: "pink", colorB: "peach" },
        { op: "sel_outline", map: { blue: "yellow", 1: "brown" }, fallbackColor: "orange" },
      ];
      await blank(t);
      await t.draw({ steps });
      const named = await t.rows();
      const at = (name) => getBuiltinPalette("pico8").names.indexOf(name);
      const plain = JSON.parse(JSON.stringify(steps), (_, v) => (typeof v === "string" && at(v) > 0 ? at(v) : v));
      plain[6].map = { [at("blue")]: at("yellow"), 1: at("brown") };
      await blank(t, { overwrite: true });
      await t.draw({ steps: plain });
      assert.deepEqual(await t.rows(), named);

      await t.draw({ steps: [rect(0, 0, 6, 4, "indigo")], mask: { colors: ["red"] } });
      assert.ok((await t.rows()).join("").includes("e"));
      await t.ok("set_pixels", { path: P, pixels: [[5, 3, "gray".length]] });
      await t.ok("fill_rect", { path: P, x: 0, y: 0, width: 1, height: 1, colorIndex: "transparent" });
      assert.equal((await t.rows())[0][0], ".");
    }));

  it("suggest the closest name, and explain palettes without names or with other colours", () =>
    session(async (t) => {
      await blank(t);
      assert.match(
        await t.fail("draw", { path: P, steps: [rect(0, 0, 1, 1, "Dark Blu")] }),
        /Step 1 \(rect\) failed, nothing was changed: color: no colour is named "Dark Blu"\. Did you mean "dark_blue"\?/
      );
      const shape = (ramp) => ({
        op: "shape",
        kind: "ellipse",
        points: [
          [0, 0],
          [3, 3],
        ],
        ramp,
      });
      assert.match(await t.fail("draw", { path: P, steps: [shape("gren")] }), /no ramp named "gren".*mean "green"/);
      assert.match(
        await t.fail("draw", { path: P, steps: [shape("indigo")] }),
        /For that one colour, use \["indigo"\]/
      );
      assert.match(
        await t.fail("draw", { path: P, steps: [rect(0, 0, 1, 1, -1)] }),
        /expected number to be >=0 at steps\[0\]\.color/
      );

      await t.ok("create_sprite", { path: "raw.pxdef.json", palette: ["#00000000", "#ff0000"] });
      assert.match(
        await t.fail("draw", { path: "raw.pxdef.json", steps: [rect(0, 0, 1, 1, "red")] }),
        /no colour names/
      );

      const colors = [{ name: "ink", hex: "#111111" }];
      await t.ok("create_palette", { path: "pal.json", colors });
      await t.ok("create_sprite", { path: "own.pxdef.json", paletteProfile: "pal.json" });
      await t.ok("create_palette", { path: "pal.json", colors: [{ name: "ink", hex: "#222222" }], overwrite: true });
      const own = { path: "own.pxdef.json", steps: [rect(0, 0, 1, 1, "ink")] };
      assert.match(await t.fail("draw", own), /made with other colours\. Run set_palette/);
      await t.ok("set_palette", { path: "own.pxdef.json", paletteProfile: "pal.json" });
      await t.ok("draw", own);
    }));

  it("work in create_stack", () =>
    session(async (t) => {
      await t.ok("create_stack", {
        dir: "s",
        width: 8,
        height: 8,
        palettePreset: "pico8",
        slices: [{ steps: [rect(1, 1, 6, 6, "brown"), { op: "shade", ramp: "brown", by: -1 }], repeat: 2 }],
      });
      assert.equal((await t.rows("s/slice_00.pxdef.json"))[2], ".333333.");
    }));
});

describe("Named ramps", () => {
  it("load from palette files, and older files without them still work", () => {
    const colors = ["a", "b", "c"].map((name, i) => ({ name, hex: `#${String(i + 1).repeat(6)}` }));
    const parse = (ramps) => parsePaletteProfile(JSON.stringify({ name: "p", colors, ramps }));
    assert.deepEqual(parse(undefined).ramps, {});
    assert.deepEqual(parse({ red: ["c", "a"] }).ramps, { red: [3, 1] });
    assert.throws(() => parse({ red: ["a"] }), /2 to 16 colour names/);
    assert.throws(() => parse({ red: ["a", "z"] }), /ramp "red" uses "z"/);
    assert.throws(() => parse({ red: ["a", "a"] }), /lists a colour twice/);
    assert.throws(() => parse([]), /"ramps" must be an object/);
  });

  it("run from dark to light in every built-in palette", () => {
    const light = (hex) =>
      [0.299, 0.587, 0.114].reduce((n, w, i) => n + w * parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16), 0);
    for (const { key, profile } of listBuiltinPalettes())
      for (const [name, ramp] of Object.entries(profile.ramps)) {
        const values = ramp.map((i) => light(profile.palette[i]));
        assert.deepEqual(
          values,
          [...values].sort((a, b) => a - b),
          `${key} ${name}`
        );
      }
  });

  it("are listed, created, and recorded by generate_ramp", () =>
    session(async (t) => {
      assert.match(await t.ok("list_palettes", {}), /Ramps, dark to light: red \[3, 9, 15\]/);
      assert.match(await blank(t), /Ramps, dark to light: red/);
      const colors = [
        { name: "low", hex: "#550000" },
        { name: "high", hex: "#ff0000" },
      ];
      assert.match(
        await t.ok("create_palette", { path: "pal.json", colors, ramps: { red: ["low", "high"] } }),
        /red \[1, 2\]/
      );
      const ramp = { base: "#3A9D5D", count: 3, name: "leaf", addTo: "pal.json" };
      assert.match(await t.ok("generate_ramp", ramp), /leaf \[3, 4, 5\]/);
      assert.match(await t.ok("generate_ramp", ramp), /leaf \[3, 4, 5\]/);
      const saved = JSON.parse(await fs.readFile(t.file("pal.json"), "utf8"));
      assert.deepEqual(saved.ramps, { red: ["low", "high"], leaf: ["leaf_1", "leaf_2", "leaf_3"] });
      await t.ok("create_sprite", { path: P, paletteProfile: "pal.json", width: 9, height: 9, overwrite: true });
      await t.draw({
        steps: [
          {
            op: "shape",
            kind: "ellipse",
            points: [
              [0, 0],
              [8, 8],
            ],
            ramp: "leaf",
          },
        ],
      });
      assert.deepEqual([...new Set((await t.sprite()).pixels.flat())].sort(), [0, 3, 4, 5]);
    }));
});

describe("Recipes: editing saved steps", () => {
  const body = rect(1, 1, 2, 2, "red", { id: "body" });
  const eye = { op: "pixels", pixels: [[1, 1, "white"]], id: "eye" };

  it("change one step and redraw the rest over it, also across calls", () =>
    session(async (t) => {
      await blank(t);
      await t.draw({ steps: [body] });
      await t.draw({ steps: [eye] });
      assert.deepEqual(await t.rows(), ["......", ".89...", ".99...", "......"]);
      const said = await t.draw({ edits: [{ id: "body", change: { width: 4, color: "blue" } }] });
      assert.match(said, /Redrew 2 saved step\(s\) with 1 edit\(s\): 7 pixel\(s\) changed/);
      assert.deepEqual(await t.rows(), ["......", ".8ddd.", ".dddd.", "......"]);
      await t.ok("undo", { path: P });
      assert.deepEqual(await t.rows(), ["......", ".89...", ".99...", "......"]);
      await t.ok("redo", { path: P });
      await t.draw({ edits: [{ id: "body", change: { color: "red" } }] });
      assert.deepEqual(await t.rows(), ["......", ".8999.", ".9999.", "......"]);
    }));

  it("move and remove every step that shares an id, address steps by number, and add new ones", () =>
    session(async (t) => {
      await blank(t);
      const shade = { op: "shade", ramp: "red", by: -1, clip: { rect: [1, 2, 2, 1] }, id: "body" };
      await t.draw({ steps: [body, shade, eye] });
      await t.draw({ edits: [{ id: "body", move: [2, 1] }], steps: [rect(0, 0, 1, 1, "green")] });
      assert.deepEqual(await t.rows(), ["c.....", ".8....", "...99.", "...33."]);
      await t.draw({
        edits: [
          { id: "#3", remove: true },
          { id: "#4", move: [5, 0] },
        ],
      });
      assert.deepEqual(await t.rows(), [".....c", "......", "...99.", "...33."]);
      assert.deepEqual(await t.listed(), [
        "Saved steps:",
        '#1 {"op":"rect","id":"body","x":3,"y":2,"width":2,"height":2,"color":"red"}',
        '#2 {"op":"shade","id":"body","ramp":"red","by":-1,"clip":{"rect":[3,3,2,1]}}',
        '#3 {"op":"rect","x":5,"y":0,"width":1,"height":1,"color":"green"}',
      ]);
      await t.draw({ edits: [{ id: "body", remove: true }] });
      assert.deepEqual(await t.rows(), [".....c", "......", "......", "......"]);
    }));

  it("keep light, masks and set_pixels with the steps", () =>
    session(async (t) => {
      await blank(t, { width: 12, height: 12 });
      const ball = {
        op: "shape",
        kind: "ellipse",
        points: [
          [1, 1],
          [10, 10],
        ],
        ramp: "red",
        id: "ball",
      };
      await t.draw({ steps: [ball], light: "bottom", mask: { rect: [0, 0, 12, 8] } });
      await t.ok("set_pixels", { path: P, pixels: [[0, 11, "blue"]] });
      const before = await t.rows();
      await t.draw({ edits: [{ id: "ball", change: { ramp: "blue" } }] });
      const after = await t.rows();
      const swap = { 3: "2", 9: "e", f: "d" };
      assert.deepEqual(
        after,
        before.map((r) => r.replace(/[39f]/g, (v) => swap[v]))
      );
      assert.match((await t.listed()).join("\n"), /with \{"light":"bottom","mask":\{"rect":\[0,0,12,8\]\}\}/);
    }));

  it("explain wrong edits and change nothing", () =>
    session(async (t) => {
      await blank(t);
      assert.match(
        await t.fail("draw", { path: P, edits: [{ id: "body", remove: true }] }),
        /has no saved steps to edit/
      );
      await t.draw({ steps: [body, { ...body, id: "twin" }, { ...eye, id: "twin" }, { op: "outline", color: 1 }] });
      const before = await t.rows();
      const edit = (e) => t.fail("draw", { path: P, edits: [e] });
      assert.match(await edit({ id: "leg", remove: true }), /No saved step has id "leg".*ids: body, twin/);
      assert.match(await edit({ id: "twin", change: { x: 0 } }), /2 steps share id "twin" \(#2, #3\)/);
      assert.match(await edit({ id: "body" }), /give change, move or remove/);
      assert.match(await edit({ id: "body", remove: true, move: [1, 0] }), /remove goes alone/);
      assert.match(await edit({ id: "#4", move: [1, 0] }), /no position to move/);
      assert.match(await edit({ id: "body", change: { w: 3 } }), /Saved step #1 \(rect\).*Unrecognized key: "w"/);
      assert.match(await edit({ id: "body", change: { width: null } }), /width: required/);
      assert.match(await edit({ id: "body", change: { color: "rad" } }), /Saved step #1 \(rect\) failed.*mean "red"/);
      assert.match(await t.fail("draw", { path: P }), /Give steps, edits or both/);
      assert.match(
        await t.fail("draw", { path: P, light: "top", edits: [{ id: "body", move: [1, 0] }] }),
        /apply to new steps/
      );
      assert.match(await t.fail("draw", { path: P, steps: [{ ...body, id: "#1" }] }), /can't start with #/);
      assert.deepEqual(await t.rows(), before);
    }));

  it("mirror an edited part along with it when a blit copies the image itself", () =>
    session(async (t) => {
      await blank(t);
      await t.draw({ steps: [rect(0, 1, 1, 1, "red", { id: "arm" })] });
      await t.draw({ steps: [{ op: "blit", src: P, width: 3, height: 4, x: 3, flip: "h" }] });
      assert.equal((await t.rows())[1], "9....9");
      await t.draw({ edits: [{ id: "arm", change: { width: 2 } }] });
      assert.equal((await t.rows())[1], "99..99");
      assert.match((await t.listed()).at(-1), /"src":"\."/);
    }));
});

describe("Recipes: the pixels stay the truth", () => {
  const steps = [rect(0, 0, 2, 2, 9, { id: "box" })];
  const edits = [{ id: "box", move: [1, 0] }];

  it("never replay over art that was changed another way", () =>
    session(async (t) => {
      await blank(t);
      await t.draw({ steps });
      const text = await fs.readFile(t.file(P), "utf8");
      await fs.writeFile(t.file(P), text.replace('"99...."', '"99...1"'));
      assert.match(await t.fail("draw", { path: P, edits }), /no longer match its pixels/);
      assert.match((await t.listed()).join(), /out of date/);
      assert.equal((await t.rows())[0], "99...1");

      // New steps start over from the art as it is, and can then be edited
      const said = await t.draw({ steps: [rect(2, 2, 1, 1, 12, { id: "dot" })] });
      assert.match(said, /start over from here/);
      await t.draw({ edits: [{ id: "dot", move: [1, 1] }] });
      assert.deepEqual(await t.rows(), ["99...1", "99....", "......", "...c.."]);
      assert.match(await t.fail("draw", { path: P, edits }), /No saved step has id "box"/);
    }));

  it("go out of date when other tools change the art, and come back with undo, also after a restart", () =>
    session(async (t) => {
      await blank(t);
      await t.draw({ steps });
      await t.ok("transform_sprite", { path: P, flip: "h" });
      assert.match(await t.fail("draw", { path: P, edits }), /no longer match/);
      await t.draw({ steps: [rect(0, 3, 1, 1, 1)] });
      await t.restart();
      await t.ok("undo", { path: P });
      await t.ok("undo", { path: P });
      await t.draw({ edits });
      assert.equal((await t.rows())[0], ".99...");
      await t.ok("undo", { path: P });
      await t.ok("undo", { path: P });
      assert.equal(await t.exists(RECIPE), false);
    }));

  it("refuse when a sprite they copied from has changed", () =>
    session(async (t) => {
      await t.ok("create_sprite", { path: "hat.pxdef.json", width: 2, height: 1, palettePreset: "pico8" });
      await t.ok("fill_rect", { path: "hat.pxdef.json", x: 0, y: 0, width: 2, height: 1, colorIndex: 4 });
      await blank(t);
      await t.draw({ steps: [...steps, { op: "blit", src: "hat.pxdef.json", x: 3 }] });
      await t.draw({ edits });
      await t.ok("fill_rect", { path: "hat.pxdef.json", x: 0, y: 0, width: 1, height: 1, colorIndex: 5 });
      assert.match(await t.fail("draw", { path: P, edits }), /no longer gives the same art: a sprite they copy from/);
      await t.ok("delete_sprite", { path: "hat.pxdef.json" });
      assert.match(await t.fail("draw", { path: P, edits }), /no longer gives the same art \(No sprite at hat/);
    }));

  it("follow a sprite when it is cloned, deleted or created again", () =>
    session(async (t) => {
      await blank(t);
      await t.draw({ steps });
      await t.ok("clone_sprite", { src: P, dest: "b.pxdef.json" });
      await t.ok("draw", { path: "b.pxdef.json", edits });
      assert.equal((await t.rows("b.pxdef.json"))[0], ".99...");
      assert.equal((await t.rows())[0], "99....");
      await t.ok("delete_sprite", { path: "b.pxdef.json" });
      assert.equal(await t.exists("b.recipe.json"), false);
      await blank(t, { overwrite: true });
      assert.equal(await t.exists(RECIPE), false);
    }));

  it("leave a file alone that only looks like a recipe by name", () =>
    session(async (t) => {
      await blank(t);
      await fs.writeFile(t.file(RECIPE), '{"soup": ["water"]}');
      assert.match(await t.draw({ steps }), /Steps weren't saved: a\.recipe\.json isn't a Pixgen recipe/);
      await t.ok("undo", { path: P });
      await blank(t, { overwrite: true });
      await t.ok("delete_sprite", { path: P });
      assert.equal(await fs.readFile(t.file(RECIPE), "utf8"), '{"soup": ["water"]}');
    }));

  it("don't write through a link that leaves the root", { skip: process.platform === "win32" }, () =>
    session(async (t) => {
      const outside = await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-outside-"));
      try {
        const target = path.join(outside, "x.json");
        await fs.writeFile(target, '{"format":"pixgen-recipe"}');
        await blank(t);
        await fs.symlink(target, t.file(RECIPE));
        assert.match(await t.draw({ steps }), /Steps weren't saved/);
        assert.equal(await fs.readFile(target, "utf8"), '{"format":"pixgen-recipe"}');
      } finally {
        await fs.rm(outside, { recursive: true, force: true });
      }
    })
  );

  it("check steps in a recipe file edited by hand", () =>
    session(async (t) => {
      await blank(t);
      await t.draw({ steps });
      const text = await fs.readFile(t.file(RECIPE), "utf8");
      await fs.writeFile(t.file(RECIPE), text.replace('"op":"rect"', '"op":"boom"'));
      assert.match(await t.fail("draw", { path: P, edits }), /no longer gives the same art \(Saved step #1 \(boom\)/);
    }));
});

describe("Recipes: frames, layers, tiles and limits", () => {
  it("keep one per frame and layer, and a duplicated frame starts with its original's", () =>
    session(async (t) => {
      await blank(t);
      await t.draw({ steps: [rect(0, 0, 1, 1, 9, { id: "leg" }), rect(3, 0, 1, 1, 12)] });
      await t.ok("edit_frames", { path: P, action: "duplicate", frame: 0, count: 1 });
      await t.draw({ frame: 1, edits: [{ id: "leg", move: [1, 0] }] });
      const cels = (await t.sprite()).doc.frames.map((f) => f.cels[0][0].slice(0, 4));
      assert.deepEqual(cels, [
        [9, 0, 0, 12],
        [0, 9, 0, 12],
      ]);
      await t.draw({ frame: 0, edits: [{ id: "leg", remove: true }] });
      assert.match((await t.listed({ frame: 1 })).join(), /#1 .*"x":1/);
      await t.ok("edit_layers", { path: P, action: "add", name: "fx" });
      assert.match(
        await t.draw({ layer: 1, steps: [rect(0, 3, 6, 1, 1, { id: "ground" })] }),
        /\(in frame 0 layer 1 \(fx\)\)/
      );
      assert.match((await t.listed()).join("\n"), /layer 0 .*\n#1 .*"x":3.*\n.*layer 1 \(fx\):\n#1 .*ground/);
    }));

  it("replay steps inside tiles", () =>
    session(async (t) => {
      await t.ok("create_tileset", {
        path: P,
        tileWidth: 4,
        tileHeight: 4,
        columns: 2,
        rows: 1,
        palettePreset: "pico8",
      });
      await t.draw({ tile: 1, steps: [rect(0, 0, 9, 1, 9, { id: "top" })] });
      await t.draw({ edits: [{ id: "top", move: [0, 1] }] });
      assert.deepEqual((await t.rows()).slice(0, 2), ["........", "....9999"]);
    }));

  it("start over when there are too many steps", () =>
    session(async (t) => {
      await blank(t);
      const many = Array.from({ length: 200 }, (_, i) => rect(i % 6, 0, 1, 1, 1 + (i % 9)));
      let last = "";
      for (let i = 0; i < 11; i++) last = await t.draw({ steps: many });
      assert.match(last, /too many steps to keep/);
      await t.draw({ steps: [rect(0, 3, 1, 1, 9, { id: "new" })] });
      await t.draw({ edits: [{ id: "new", move: [1, 0] }] });
      assert.equal((await t.rows())[3], ".9....");
    }));

  it("read back what they write, one step per line", () => {
    const recipe = {
      format: "pixgen-recipe",
      version: 1,
      cels: [
        { frame: 0, layer: 0, hash: "x", calls: [{ steps: [{ op: "clear" }, { op: "outline", color: "red" }] }] },
        { frame: 1, layer: 0, base: ["..", ".1"], hash: "y", calls: [] },
        { frame: 2, layer: 0, hash: "z", calls: [{ light: "top", tile: 2, steps: [{ op: "clear" }] }] },
      ],
    };
    const text = serializeRecipe(recipe);
    assert.deepEqual(parseRecipe(text), recipe);
    assert.ok(text.includes('\n        {"op":"clear"},\n'));
    assert.equal(parseRecipe('{"format":"pixgen-recipe","version":9}'), undefined);
    assert.ok(isRecipe('{"format":"pixgen-recipe","version":9}') && !isRecipe("null") && !isRecipe("{"));
    assert.equal(recipePath("art/a.pxdef.json"), "art/a.recipe.json");
    assert.equal(recipePath("art/a.json"), "art/a.recipe.json");
  });
});
