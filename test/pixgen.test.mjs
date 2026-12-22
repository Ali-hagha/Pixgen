import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { PNG } from "pngjs";

import { formatCliHelp, parseCliArgs } from "../dist/cli.js";
import {
  ATLAS_MARKER,
  checkAgainstProfile,
  exportDefoldAtlas,
  exportPng,
  exportSpritesheet,
  exportToDefold,
  extractIniValue,
  MULTI_ATLAS_MARKER,
} from "../dist/exporter.js";
import { importPng } from "../dist/importer.js";
import * as ops from "../dist/ops.js";
import { packSprites } from "../dist/packer.js";
import {
  getBuiltinPalette,
  listBuiltinPalettes,
  parseHexColor,
  parsePaletteProfile,
  validatePalette,
} from "../dist/palette.js";
import { renderScaled, renderSheet } from "../dist/render.js";
import { asciiPreview, newCanvas, parseSprite, serializeSprite } from "../dist/sprite.js";
import { PIXGEN_VERSION } from "../dist/version.js";
import { Workspace } from "../dist/workspace.js";

const execFileAsync = promisify(execFile);

const PAL = ["#00000000", "#1A1C2C", "#B13E53", "#FFFFFF"];

async function tmp(prefix = "pixgen-") {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

/** Rows of a canvas as strings ('.' transparent, digits = index). */
function rows(c) {
  return c.pixels.map((r) => r.map((i) => (i === 0 ? "." : String(i))).join(""));
}

describe("Palette validation", () => {
  it("normalizes #RGB, #RRGGBB, and #RRGGBBAA", () => {
    assert.deepEqual(parseHexColor("#f0a").rgba, { r: 255, g: 0, b: 170, a: 255 });
    assert.equal(parseHexColor("#1a1c2c").normalized, "#1A1C2CFF");
    assert.equal(parseHexColor("#00000000").normalized, "#00000000");
  });

  it("enforces index 0 transparent and rejects partial alpha", () => {
    assert.throws(() => validatePalette(["#000000FF", "#FFFFFF"]));
    assert.throws(() => validatePalette(["#00000000", "#FF000080"]));
    assert.throws(() => validatePalette(["#00000000", "#00000000"]));
    assert.deepEqual(validatePalette(["#00000000", "#1a1c2c", "#B13E53", "#FFFFFF"]), [
      "#00000000",
      "#1A1C2CFF",
      "#B13E53FF",
      "#FFFFFFFF",
    ]);
  });

  it("A7 parses palette files with named colours and rejects repeats", () => {
    const p = parsePaletteProfile(
      JSON.stringify({
        name: "farm",
        colors: [
          { name: "outline", hex: "#2b1d1a" },
          { name: "leaf", hex: "#3a7d44" },
        ],
      })
    );
    assert.equal(p.name, "farm");
    assert.deepEqual(p.palette, ["#00000000", "#2B1D1AFF", "#3A7D44FF"]);
    assert.deepEqual(p.names, ["transparent", "outline", "leaf"]);
    assert.throws(
      () =>
        parsePaletteProfile(
          JSON.stringify({
            name: "x",
            colors: [
              { name: "a", hex: "#111" },
              { name: "a", hex: "#222" },
            ],
          })
        ),
      /used twice/
    );
    assert.throws(
      () =>
        parsePaletteProfile(
          JSON.stringify({
            name: "x",
            colors: [
              { name: "a", hex: "#111" },
              { name: "b", hex: "#111111" },
            ],
          })
        ),
      /repeats colour/
    );
    assert.throws(() => parsePaletteProfile("{"), /not valid JSON/);
  });
});

describe("UI panels and pixmaps", () => {
  const style = { fill: 2, outline: 1, highlight: 3, shadow: 1 };
  it("panel draws a stepped outline, top-left highlight and a bottom shadow of the given depth", () => {
    const c = newCanvas("p", 7, 7, ["#00000000", "#111", "#222", "#333", "#444"]);
    ops.panel(c, 0, 0, 7, 7, { ...style, shadow: 4, bottom: 2 });
    assert.deepEqual(rows(c), [".11111.", "1333331", "1322241", "1322241", "1444441", "1444441", ".11111."]);
    ops.clear(c);
    ops.panel(c, 0, 0, 7, 7, { ...style, shadow: 4, bottom: 0 });
    assert.deepEqual(rows(c).slice(4), ["1322221", "1322221", ".11111."]);
  });
  it("panel refuses sizes its layers don't fit in", () => {
    assert.throws(() => ops.panel(newCanvas("p", 8, 8, PAL), 0, 0, 5, 5, { ...style, bottom: 2 }), /too small/);
  });
  it("pixmap stamps text rows and rejects unknown characters and pixels off the canvas", () => {
    const c = newCanvas("p", 3, 2, PAL);
    assert.equal(ops.pixmap(c, 0, 0, ["a.b", " a"], { a: 1, b: 2 }), 3);
    assert.deepEqual(rows(c), ["1.2", ".1."]);
    assert.throws(() => ops.pixmap(c, 0, 0, ["z"], { a: 1 }), /not in key/);
    // A key may say again that '.' is transparent, but not give it a colour
    const before = c.pixels[0][0];
    ops.pixmap(c, 0, 0, [". a"], { ".": 0, " ": 0, a: 1 });
    assert.deepEqual([c.pixels[0][0], c.pixels[0][2]], [before, 1]);
    assert.throws(() => ops.pixmap(c, 0, 0, ["."], { ".": 1 }), /can only be 0/);
    assert.throws(() => ops.pixmap(c, 2, 0, ["aa"], { a: 1 }), /x=\d+ is outside the \d+x\d+ canvas/);
  });
});

describe("A2 sprite files", () => {
  it("round-trip through a diff-friendly file and reject malformed ones", () => {
    const c = newCanvas("cup", 4, 3, PAL, "art/palette.json");
    ops.setPixels(c, [
      [0, 0, 1],
      [3, 2, 3],
    ]);
    const text = serializeSprite(c);
    const parsed = JSON.parse(text);
    assert.deepEqual(parsed.rows, ["1...", "....", "...3"]);
    assert.equal(parsed.paletteProfile, "art/palette.json");
    const back = parseSprite(text);
    assert.deepEqual(back.pixels, c.pixels);
    assert.equal(back.paletteProfile, "art/palette.json");

    assert.throws(() => parseSprite(JSON.stringify({ ...parsed, rows: ["1..", "....", "...3"] })), /row 0/);
    assert.throws(() => parseSprite(JSON.stringify({ ...parsed, rows: ["9...", "....", "...3"] })), /isn't a colour/);
    assert.throws(() => parseSprite(JSON.stringify({ ...parsed, format: "png" })), /not a pxdef/);
  });

  it("ASCII preview keeps rulers and legend", () => {
    const c = newCanvas("potion", 16, 16, PAL);
    ops.rect(c, 5, 5, 4, 4, 2);
    ops.setPixels(c, [
      [0, 0, 1],
      [6, 6, 3],
    ]);
    const preview = asciiPreview(c);
    assert.match(preview, /Canvas: potion \(16x16\)/);
    assert.match(preview, /00: 1\.\.\.\.\.\.\.\.\.\.\.\.\.\.\./);
    assert.match(preview, /06: \.\.\.\.\.2322\.\.\.\.\.\.\./);
  });
});

describe("A6 shapes and A1 trimming", () => {
  it("A1 fill_rect trims at the edge instead of failing; set_pixels stays strict", () => {
    const c = newCanvas("t", 4, 4, PAL);
    assert.equal(ops.rect(c, 2, 2, 5, 5, 1), 4);
    assert.deepEqual(rows(c), ["....", "....", "..11", "..11"]);
    assert.equal(ops.rect(c, -3, -3, 2, 2, 1), 0);
    assert.throws(() => ops.setPixels(c, [[4, 0, 1]]), /x=4 is outside the 4x\d+ canvas \(x must be 0\.\.3\)/);
    assert.throws(
      () => ops.setPixels(c, [[0, 0, 9]]),
      /color=9 isn.t in this sprite.s palette \(0\.\.3; 0 is transparent\)/
    );
  });

  it("rect outline, line, circle, flood fill", () => {
    const c = newCanvas("t", 7, 7, PAL);
    ops.rect(c, 0, 0, 7, 7, 1, false);
    assert.deepEqual(rows(c)[0], "1111111");
    assert.deepEqual(rows(c)[3], "1.....1");
    ops.floodFill(c, 3, 3, 2);
    assert.deepEqual(rows(c)[3], "1222221");

    const l = newCanvas("l", 5, 5, PAL);
    ops.line(l, 0, 0, 4, 4, 3);
    assert.deepEqual(rows(l), ["3....", ".3...", "..3..", "...3.", "....3"]);

    const e = newCanvas("e", 8, 8, PAL);
    ops.ellipse(e, 0, 0, 8, 8, 1);
    const r = rows(e);
    // A circle is symmetric both ways and doesn't fill the corners
    for (let y = 0; y < 8; y++) assert.equal(r[y], [...r[y]].reverse().join(""));
    assert.deepEqual(r, [...r].reverse());
    assert.equal(r[0][0], ".");
    assert.equal(r[3], "11111111");

    const o = newCanvas("o", 8, 8, PAL);
    ops.ellipse(o, 0, 0, 8, 8, 1, false);
    assert.equal(rows(o)[3], "1......1", "outline ellipse is hollow");
    const t = newCanvas("t", 10, 10, PAL);
    ops.ellipse(t, 0, 0, 10, 10, 1, false);
    assert.deepEqual(
      rows(t).slice(0, 3),
      ["...1111...", "..1....1..", ".1......1."],
      "outline is one pixel thick, no doubled corners"
    );
  });

  it("mirror, outline, replace", () => {
    const c = newCanvas("t", 5, 3, PAL);
    ops.setPixels(c, [
      [0, 1, 2],
      [1, 1, 2],
    ]);
    ops.mirrorX(c, "left");
    assert.deepEqual(rows(c), [".....", "22.22", "....."]);
    ops.outline(c, 1);
    assert.deepEqual(rows(c), ["11.11", "22122", "11.11"]);
    assert.equal(ops.replaceColor(c, 1, 3), 9);
    assert.throws(() => ops.outline(c, 0), /can't be transparent/);
  });

  it("rounded_rect, dither, shift, blit, sel_outline, bevel, drop_shadow, slice9, lint", () => {
    const c = newCanvas("panel", 8, 8, PAL, undefined, [2, 2, 2, 2]);
    assert.deepEqual(c.slice9, [2, 2, 2, 2]);
    ops.roundedRect(c, 0, 0, 8, 8, 2, 2);
    assert.equal(c.pixels[0][0], 0, "rounded corner cut");
    assert.equal(c.pixels[3][3], 2, "center filled");
    ops.bevel(c, 3, 1);
    assert.equal(c.pixels[0][3], 3, "top bevel highlight");
    assert.equal(c.pixels[7][3], 1, "bottom bevel shadow");

    const d = newCanvas("dither", 4, 4, PAL);
    ops.dither(d, 0, 0, 4, 4, 1, 2, "checker");
    assert.deepEqual(rows(d).slice(0, 2), ["1212", "2121"]);
    ops.shift(d, 1, 0);
    assert.deepEqual(rows(d)[0], ".121");

    const stamp = newCanvas("s", 6, 6, PAL);
    ops.rect(stamp, 1, 1, 3, 3, 2);
    ops.selOutline(stamp, { 2: 1 }, 3);
    assert.equal(stamp.pixels[0][2], 1, "selective outline uses mapped color");
    ops.dropShadow(stamp, 3, 0, 1);
    assert.equal(stamp.pixels[5][2], 3, "drop shadow below");

    const dest = newCanvas("dest", 6, 6, PAL);
    ops.blitCanvas(dest, stamp, 0, 0);
    assert.deepEqual(dest.pixels, stamp.pixels);

    const rep = ops.lintSprite(newCanvas("empty", 16, 16, PAL));
    assert.match(rep.warnings[0], /completely empty/);

    const orphan = newCanvas("orphan", 5, 5, PAL);
    ops.setPixels(orphan, [[2, 2, 1]]);
    assert.equal(ops.lintSprite(orphan).orphanPixels.length, 1);

    const prevPng = PNG.sync.read(renderScaled(c, { scale: 4, showSlice9: true }));
    assert.equal(prevPng.width, 32);
  });
});

describe("A4 rendering", () => {
  it("preview scales with a grid, and sheets centre sprites on the tile colour", () => {
    const c = newCanvas("t", 4, 3, PAL);
    ops.setPixels(c, [[0, 0, 2]]);
    const png = PNG.sync.read(renderScaled(c, { scale: 8, grid: true, background: "checker" }));
    assert.equal(png.width, 32);
    assert.equal(png.height, 24);
    const mid = (4 * 32 + 4) * 4; // inside pixel (0,0), away from the grid line
    assert.deepEqual([...png.data.slice(mid, mid + 4)], [0xb1, 0x3e, 0x53, 0xff]);

    const big = newCanvas("big", 8, 8, PAL);
    const sheet = PNG.sync.read(renderSheet([c, big], { scale: 2, gap: 2, background: "#33383f" }));
    assert.equal(sheet.width, 2 * 16 + 3 * 2);
    assert.equal(sheet.height, 16 + 2 * 2);
    const g = PNG.sync.read(renderSheet([c], { scale: 1, gap: 1, grayscale: true }));
    const px = (1 * g.width + 1) * 4; // the crimson pixel, now grey
    assert.equal(g.data[px], g.data[px + 1]);
    assert.equal(g.data[px + 1], g.data[px + 2]);
  });
});

describe("A2/A3 workspace: files, root limit, undo", () => {
  it("refuses writes outside the root, keeps 20 undo steps", async () => {
    const root = await tmp();
    try {
      const ws = new Workspace({ root });
      assert.throws(() => ws.resolveWrite("../escape.png"), /outside the Pixgen root/);
      assert.throws(() => ws.resolveWrite("/etc/x.png"), /outside the Pixgen root/);
      const c = newCanvas("a", 2, 2, PAL);
      await ws.saveSprite("s/a.pxdef.json", c);
      for (let i = 1; i <= 25; i++) {
        const next = newCanvas("a", 2, 2, PAL);
        next.pixels[0][0] = (i % 3) + 1;
        next.pixels[1][1] = i % 2;
        await ws.saveSprite("s/a.pxdef.json", next);
      }
      assert.equal(ws.undoDepth("s/a.pxdef.json"), 20);
      const before = await fs.readFile(path.join(root, "s/a.pxdef.json"), "utf8");
      await ws.undo("s/a.pxdef.json");
      const after = await fs.readFile(path.join(root, "s/a.pxdef.json"), "utf8");
      assert.notEqual(before, after);
      assert.equal(ws.undoDepth("s/a.pxdef.json"), 19);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("discovers the root from pixgen.config.json", async () => {
    const root = await tmp();
    try {
      await fs.writeFile(path.join(root, "pixgen.config.json"), JSON.stringify({ root: "." }));
      await fs.mkdir(path.join(root, "deep", "er"), { recursive: true });
      const ws = Workspace.discover(path.join(root, "deep", "er"), {});
      assert.equal(ws.root, await fs.realpath(root).catch(() => root));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe("Defold export (A1 fixes, A8)", () => {
  it("writes PNG + atlas and warns on non-nearest filtering", async () => {
    const root = await tmp();
    try {
      await fs.writeFile(
        path.join(root, "game.project"),
        "[graphics]\ndefault_texture_min_filter = linear\ndefault_texture_mag_filter = linear\n"
      );
      const ws = new Workspace({ root });
      const c = newCanvas("health_potion", 16, 16, PAL);
      ops.setPixels(c, [[1, 2, 2]]);
      const res = await exportToDefold(ws, c, "assets/generated", "health_potion");
      const parsed = PNG.sync.read(await fs.readFile(res.pngPath));
      assert.equal(parsed.width, 16);
      assert.equal(parsed.data[3], 0);
      const idx = (2 * 16 + 1) * 4;
      assert.deepEqual([...parsed.data.slice(idx, idx + 4)], [0xb1, 0x3e, 0x53, 0xff]);
      const atlas = await fs.readFile(res.atlasPath, "utf8");
      assert.match(atlas, /image: "\/assets\/generated\/health_potion\.png"/);
      assert.match(atlas, /extrude_borders: 2/);
      assert.equal(res.projectCheck.isNearest, false);
      assert.ok(res.projectCheck.warning);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("A1 reads filtering only under [graphics]", () => {
    const ini = "[other]\ndefault_texture_min_filter = nearest\n[graphics]\ndefault_texture_mag_filter = nearest\n";
    assert.equal(extractIniValue(ini, "graphics", "default_texture_min_filter"), undefined);
    assert.equal(extractIniValue(ini, "graphics", "default_texture_mag_filter"), "nearest");
  });

  it("A1 never overwrites an atlas it didn't write, and the path is right without game.project", async () => {
    const root = await tmp();
    try {
      const ws = new Workspace({ root });
      const c = newCanvas("coin", 4, 4, PAL);
      await fs.mkdir(path.join(root, "art"), { recursive: true });
      await fs.writeFile(
        path.join(root, "art", "coin.atlas"),
        'images { image: "/a.png" }\nimages { image: "/b.png" }\n'
      );
      const res = await exportToDefold(ws, c, "art", "coin");
      assert.equal(res.atlasWritten, false);
      assert.match(await fs.readFile(path.join(root, "art", "coin.atlas"), "utf8"), /b\.png/);
      assert.ok(res.warnings.some((w) => /Kept the existing/.test(w)));
      // No game.project: the path is relative to the Pixgen root, not a made-up folder
      assert.equal(res.atlasImageResourcePath, "/art/coin.png");

      await fs.rm(path.join(root, "art", "coin.atlas"));
      const again = await exportToDefold(ws, c, "art", "coin");
      assert.equal(again.atlasWritten, true);
      assert.ok((await fs.readFile(again.atlasPath, "utf8")).startsWith(ATLAS_MARKER));
      const third = await exportToDefold(ws, c, "art", "coin");
      assert.equal(third.atlasWritten, true, "Pixgen may update its own atlas");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("A8 export_png writes only the PNG; A7 export refuses colours outside the palette file", async () => {
    const root = await tmp();
    try {
      const ws = new Workspace({ root });
      const c = newCanvas("leaf", 2, 2, ["#00000000", "#2B1D1A", "#FF00FF"], "art/palette.json");
      ops.setPixels(c, [[0, 0, 1]]);
      const out = await exportPng(ws, c, "assets/art", "leaf");
      assert.deepEqual(await fs.readdir(path.dirname(out)), ["leaf.png"]);
      const profile = parsePaletteProfile(
        JSON.stringify({ name: "farm", colors: [{ name: "outline", hex: "#2b1d1a" }] })
      );
      checkAgainstProfile(c, profile); // only the outline colour is used
      ops.setPixels(c, [[1, 1, 2]]);
      assert.throws(() => checkAgainstProfile(c, profile), /#FF00FFFF/);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe("A9 import_png", () => {
  it("round-trips exactly and snaps off-palette pixels to the nearest colour", () => {
    const c = newCanvas("t", 3, 2, PAL);
    ops.setPixels(c, [
      [0, 0, 1],
      [1, 0, 2],
      [2, 1, 3],
    ]);
    const exact = importPng(renderScaled(c), "t", PAL);
    assert.deepEqual(exact.canvas.pixels, c.pixels);
    assert.equal(exact.snapped, 0);

    const png = new PNG({ width: 2, height: 1, colorType: 6 });
    png.data.set([0xb0, 0x40, 0x50, 0xff, 0xff, 0xff, 0xff, 0x40]); // near crimson; mostly transparent white
    const r = importPng(PNG.sync.write(png), "n", PAL);
    assert.deepEqual(r.canvas.pixels, [[2, 0]]);
    assert.equal(r.snapped, 1);
  });
});

describe("MCP stdio server end-to-end", () => {
  it("creates, draws (atomically), previews, undoes, sheets and exports a sprite", async () => {
    const root = await tmp("pixgen-mcp-");
    const transport = new StdioClientTransport({
      command: "node",
      args: [path.resolve("dist/index.js")],
      env: { ...process.env, PIXGEN_ROOT: root },
    });
    const client = new Client({ name: "pixgen-test-client", version: "1.0.0" });
    const call = async (name, args) => client.callTool({ name, arguments: args });
    try {
      await fs.writeFile(
        path.join(root, "game.project"),
        "[graphics]\ndefault_texture_min_filter = nearest\ndefault_texture_mag_filter = nearest\n"
      );
      await fs.writeFile(
        path.join(root, "palette.json"),
        JSON.stringify({
          name: "test",
          colors: [
            { name: "outline", hex: "#1A1C2C" },
            { name: "red", hex: "#B13E53" },
            { name: "white", hex: "#FFFFFF" },
          ],
        })
      );
      await client.connect(transport);
      const names = (await client.listTools()).tools.map((t) => t.name).sort();
      assert.deepEqual(names, [
        "clone_sprite",
        "create_palette",
        "create_sprite",
        "create_stack",
        "create_tileset",
        "crop_sprite",
        "delete_sprite",
        "draw",
        "edit_frames",
        "edit_layers",
        "export_aseprite",
        "export_defold_atlas",
        "export_png",
        "export_spritesheet",
        "export_stack",
        "export_tileset",
        "export_to_defold",
        "export_to_godot",
        "export_variants",
        "fill_rect",
        "generate_autotile",
        "generate_ramp",
        "get_ascii_preview",
        "import_aseprite",
        "import_palette",
        "import_png",
        "lint_sprite",
        "list_palettes",
        "list_sprites",
        "load_palette_profile",
        "preview",
        "preview_animation",
        "preview_stack",
        "preview_tiling",
        "redo",
        "render_sheet",
        "resize_sprite",
        "set_palette",
        "set_pixels",
        "set_slice9",
        "transform_sprite",
        "undo",
      ]);

      const promptNames = (await client.listPrompts()).prompts.map((p) => p.name).sort();
      assert.deepEqual(promptNames, [
        "create-animation-frames",
        "create-pixel-sprite",
        "create-sprite-stack",
        "create-ui-panel",
      ]);
      const promptRes = await client.getPrompt({
        name: "create-pixel-sprite",
        arguments: { subject: "coin", size: "16x16" },
      });
      assert.match(promptRes.messages[0].content.text, /coin/);

      // The example in the prompt draws the same eggplant as examples/draw-by-parts
      const example = JSON.parse(promptRes.messages[0].content.text.split("\n").at(-1));
      const eggplant = "src/eggplant.pxdef.json";
      await call("create_sprite", { path: eggplant, width: 24, height: 24, palettePreset: "sweetie16" });
      const shown = await call("draw", { path: eggplant, steps: example });
      assert.ok(!shown.isError, shown.content[0].text);
      const committed = path.resolve("examples/draw-by-parts/sprites/eggplant.pxdef.json");
      assert.deepEqual(
        parseSprite(await fs.readFile(path.join(root, eggplant), "utf8")).pixels,
        parseSprite(await fs.readFile(committed, "utf8")).pixels
      );

      const created = await call("create_sprite", { path: "src/potion.pxdef.json", paletteProfile: "palette.json" });
      assert.ok(!created.isError, created.content[0].text);
      const dup = await call("create_sprite", { path: "src/potion.pxdef.json", paletteProfile: "palette.json" });
      assert.ok(dup.isError, "won't replace an existing sprite by accident");

      const drawn = await call("draw", {
        path: "src/potion.pxdef.json",
        steps: [
          { op: "ellipse", x: 3, y: 5, width: 10, height: 10, color: 2 },
          { op: "rect", x: 6, y: 1, width: 4, height: 4, color: 3 },
          { op: "outline", color: 1 },
        ],
      });
      assert.ok(!drawn.isError, drawn.content[0].text);
      const saved = await fs.readFile(path.join(root, "src/potion.pxdef.json"), "utf8");

      const failed = await call("draw", {
        path: "src/potion.pxdef.json",
        steps: [{ op: "clear" }, { op: "fill", x: 99, y: 0, color: 1 }],
      });
      assert.ok(failed.isError);
      assert.match(failed.content[0].text, /Step 2 \(fill\) failed, nothing was changed/);
      assert.equal(await fs.readFile(path.join(root, "src/potion.pxdef.json"), "utf8"), saved);

      const prev = await call("preview", { path: "src/potion.pxdef.json", scale: 8 });
      assert.equal(prev.content[0].type, "image");
      assert.equal(prev.content[0].mimeType, "image/png");
      assert.equal(PNG.sync.read(Buffer.from(prev.content[0].data, "base64")).width, 128);

      await call("fill_rect", { path: "src/potion.pxdef.json", x: 0, y: 0, width: 2, height: 2, colorIndex: 3 });
      const undone = await call("undo", { path: "src/potion.pxdef.json" });
      assert.ok(!undone.isError, undone.content[0].text);
      assert.equal(await fs.readFile(path.join(root, "src/potion.pxdef.json"), "utf8"), saved);

      const sheet = await call("render_sheet", {
        paths: ["src/potion.pxdef.json", "src/potion.pxdef.json"],
        outPath: "review/sheet.png",
        scale: 2,
      });
      assert.equal(sheet.content[0].type, "image");
      assert.ok((await fs.stat(path.join(root, "review/sheet.png"))).isFile());

      const exp = await call("export_to_defold", { path: "src/potion.pxdef.json", outputDir: "assets/sprites" });
      assert.match(exp.content[0].text, /Defold check: OK/);
      assert.match(exp.content[0].text, /image: "\/assets\/sprites\/potion\.png"/);

      const outside = await call("export_png", { path: "src/potion.pxdef.json", outputDir: "../elsewhere" });
      assert.ok(outside.isError);
      assert.match(outside.content[0].text, /outside the Pixgen root/);

      const imported = await call("import_png", {
        png: "assets/sprites/potion.png",
        path: "src/copy.pxdef.json",
        paletteProfile: "palette.json",
      });
      assert.match(imported.content[0].text, /every pixel matched/);
      const copy = JSON.parse(await fs.readFile(path.join(root, "src/copy.pxdef.json"), "utf8"));
      assert.deepEqual(copy.rows, JSON.parse(saved).rows);

      // New Phase-1 tools: slice9, rounded_rect, bevel, sel_outline, lint_sprite, export_variants, blit
      const btn = await call("create_sprite", {
        path: "src/btn.pxdef.json",
        width: 12,
        height: 12,
        paletteProfile: "palette.json",
        slice9: [3, 3, 3, 3],
      });
      assert.ok(!btn.isError, btn.content[0].text);
      const btnDraw = await call("draw", {
        path: "src/btn.pxdef.json",
        steps: [
          { op: "rounded_rect", x: 0, y: 0, width: 12, height: 12, radius: 2, color: 2 },
          { op: "bevel", highlight: 3, shadow: 1 },
        ],
      });
      assert.ok(!btnDraw.isError, btnDraw.content[0].text);

      const lintRes = await call("lint_sprite", { path: "src/btn.pxdef.json" });
      assert.ok(!lintRes.isError);
      assert.match(lintRes.content[0].text, /Lint 'btn' \(12x12\)/);

      const varRes = await call("export_variants", {
        path: "src/btn.pxdef.json",
        outputDir: "assets/ui",
        variants: [{ name: "btn_alt", replaceMap: { 2: 3 } }],
      });
      assert.ok(!varRes.isError, varRes.content[0].text);
      assert.ok((await fs.stat(path.join(root, "assets/ui/btn_alt.png"))).isFile());

      // Open-source release additions: starter palettes, resize/crop/clone, blit mapColors, spritesheet & Defold atlas
      const palList = await call("list_palettes", {});
      assert.ok(!palList.isError);
      assert.match(palList.content[0].text, /pico8/);

      const presetRes = await call("load_palette_profile", { palettePreset: "gameboy" });
      assert.ok(!presetRes.isError);
      assert.match(presetRes.content[0].text, /#0F380FFF/);

      const frame1 = await call("create_sprite", {
        path: "src/walk_01.pxdef.json",
        width: 8,
        height: 8,
        palettePreset: "pico8",
      });
      assert.ok(!frame1.isError, frame1.content[0].text);
      await call("draw", {
        path: "src/walk_01.pxdef.json",
        steps: [{ op: "rect", x: 1, y: 1, width: 4, height: 4, color: 8 }],
      });

      const cloned = await call("clone_sprite", { src: "src/walk_01.pxdef.json", dest: "src/walk_02.pxdef.json" });
      assert.ok(!cloned.isError, cloned.content[0].text);
      await call("draw", {
        path: "src/walk_02.pxdef.json",
        steps: [{ op: "shift", dx: 1, dy: 0 }],
      });

      const sheetRes = await call("export_spritesheet", {
        paths: ["src/walk_01.pxdef.json", "src/walk_02.pxdef.json"],
        outputDir: "assets/sheets",
        sheetName: "walk",
        layout: "grid",
        extrude: 1,
        format: "aseprite-hash",
        animations: [{ name: "walk", frames: ["walk_01", "walk_02"], fps: 12 }],
      });
      assert.ok(!sheetRes.isError, sheetRes.content[0].text);
      const sheetJson = JSON.parse(await fs.readFile(path.join(root, "assets/sheets/walk.json"), "utf8"));
      assert.equal(sheetJson.meta.frameTags[0].name, "walk");

      const atlasRes = await call("export_defold_atlas", {
        outputDir: "assets/atlases",
        atlasName: "hero",
        imagesDir: "frames",
        animations: [{ id: "walk", frames: ["src/walk_01.pxdef.json", "src/walk_02.pxdef.json"], fps: 12 }],
      });
      assert.ok(!atlasRes.isError, atlasRes.content[0].text);
      const atlasText = await fs.readFile(path.join(root, "assets/atlases/hero.atlas"), "utf8");
      assert.match(atlasText, /id: "walk"/);
      assert.match(atlasText, /\/assets\/atlases\/frames\/walk_01\.png/);

      const cropped = await call("crop_sprite", { path: "src/walk_01.pxdef.json", padding: 1 });
      assert.ok(!cropped.isError, cropped.content[0].text);
      const croppedCanvas = JSON.parse(await fs.readFile(path.join(root, "src/walk_01.pxdef.json"), "utf8"));
      assert.equal(croppedCanvas.width, 6);
      assert.equal(croppedCanvas.height, 6);

      const resized = await call("resize_sprite", {
        path: "src/walk_01.pxdef.json",
        width: 10,
        height: 10,
        anchor: "center",
      });
      assert.ok(!resized.isError, resized.content[0].text);

      // Blit from potion (different palette) onto walk_02 using mapColors: "nearest"
      const blitted = await call("draw", {
        path: "src/walk_02.pxdef.json",
        steps: [{ op: "blit", src: "src/potion.pxdef.json", x: 0, y: 0, width: 4, height: 4, mapColors: "nearest" }],
      });
      assert.ok(!blitted.isError, blitted.content[0].text);
    } finally {
      await client.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe("CLI, strictRoot, presets, canvas ops, packer & multi-export", () => {
  it("parses CLI flags and runs --help / --version cleanly", async () => {
    assert.deepEqual(parseCliArgs([]), {
      action: "run",
      root: undefined,
      strictRoot: undefined,
      allowAnyPath: undefined,
      tools: undefined,
    });
    assert.deepEqual(parseCliArgs(["--help"]), { action: "help" });
    assert.deepEqual(parseCliArgs(["-v"]), { action: "version" });
    assert.deepEqual(parseCliArgs(["--root", "./proj", "--strict-root"]), {
      action: "run",
      root: "./proj",
      strictRoot: true,
      allowAnyPath: undefined,
      tools: undefined,
    });
    assert.deepEqual(parseCliArgs(["--root=./proj"]), {
      action: "run",
      root: "./proj",
      strictRoot: undefined,
      allowAnyPath: undefined,
      tools: undefined,
    });
    assert.deepEqual(parseCliArgs(["--allow-any-path"]), {
      action: "run",
      root: undefined,
      strictRoot: undefined,
      allowAnyPath: true,
      tools: undefined,
    });
    assert.equal(parseCliArgs(["--tools", "core"]).tools, "core");
    assert.equal(parseCliArgs(["--tools=full"]).tools, "full");
    assert.throws(
      () => parseCliArgs(["--tools", "tiny"]),
      /--tools must be one of core, full, animation, tileset, godot, defold, got "tiny"/
    );
    assert.throws(() => parseCliArgs(["--tools"]), /Missing profile after --tools/);
    assert.throws(() => parseCliArgs(["--unknown"]), /Unknown argument/);
    assert.throws(() => parseCliArgs(["--root"]), /Missing directory argument/);
    assert.match(formatCliHelp(), /--strict-root/);
    assert.match(formatCliHelp(), /--allow-any-path/);

    const verOut = await execFileAsync("node", [path.resolve("dist/index.js"), "--version"]);
    assert.equal(verOut.stdout.trim(), `pixgen ${PIXGEN_VERSION}`);
    const helpOut = await execFileAsync("node", [path.resolve("dist/index.js"), "--help"]);
    assert.match(helpOut.stdout, /PIXGEN_STRICT_ROOT/);
  });

  it("enforces strictRoot on reads with CLI > env > config precedence", async () => {
    const outer = await fs.realpath(await tmp("pixgen-outer-"));
    const root = path.join(outer, "workspace");
    await fs.mkdir(root, { recursive: true });
    try {
      await fs.writeFile(path.join(root, "pixgen.config.json"), JSON.stringify({ root: ".", strictRoot: true }));
      const outsideSprite = newCanvas("out", 2, 2, PAL);
      await fs.writeFile(path.join(outer, "secret.pxdef.json"), serializeSprite(outsideSprite));

      const wsStrict = Workspace.discover(root, {});
      assert.equal(wsStrict.strictRoot, true);
      assert.equal(wsStrict.root, root);
      await assert.rejects(() => wsStrict.loadSprite("../secret.pxdef.json"), /Refusing to read/);

      const wsPermissive = Workspace.discover(root, { PIXGEN_STRICT_ROOT: "false" });
      assert.equal(wsPermissive.strictRoot, false);
      const loaded = await wsPermissive.loadSprite("../secret.pxdef.json");
      assert.equal(loaded.name, "out");

      const cliOverride = Workspace.discover(
        root,
        { PIXGEN_STRICT_ROOT: "0", PIXGEN_ROOT: outer },
        { strictRoot: true }
      );
      assert.equal(cliOverride.strictRoot, true);
      assert.equal(cliOverride.root, outer);

      const fallbackRoot = Workspace.discover(root, {}, { strictRoot: true });
      assert.equal(fallbackRoot.strictRoot, true);
      assert.equal(fallbackRoot.root, root);
    } finally {
      await fs.rm(outer, { recursive: true, force: true });
    }
  });

  it("provides valid built-in starter palettes and supports preset: export check", async () => {
    const presets = listBuiltinPalettes();
    assert.deepEqual(
      presets.map((p) => p.key),
      ["default", "pico8", "sweetie16", "gameboy", "1bit"]
    );
    const pico8 = getBuiltinPalette("pico8");
    assert.equal(pico8.palette.length, 17);
    assert.throws(() => getBuiltinPalette("missing"), /Unknown palette preset/);

    const ws = new Workspace();
    const loaded = await ws.loadPaletteProfile("preset:sweetie16");
    const c = newCanvas("hero", 4, 4, loaded.palette, "preset:sweetie16");
    ops.setPixels(c, [[0, 0, 2]]);
    checkAgainstProfile(c, loaded);
  });

  it("resizes across anchors, crops with slice9 adjustment, and blits with mapColors nearest", () => {
    const c = newCanvas("box", 4, 4, PAL, undefined, [1, 1, 1, 1]);
    ops.setPixels(c, [
      [1, 1, 2],
      [2, 2, 3],
    ]);
    ops.resizeCanvas(c, 6, 6, "bottom-right");
    assert.equal(c.width, 6);
    assert.equal(c.pixels[3][3], 2);
    assert.equal(c.pixels[4][4], 3);

    // Shrinking invalidates slice9 unless clearSlice9IfInvalid is set
    assert.throws(() => ops.resizeCanvas(c, 2, 2, "top-left"), /clearSlice9IfInvalid/);
    const shrunk = ops.resizeCanvas(c, 2, 2, "center", { clearSlice9IfInvalid: true });
    assert.equal(shrunk.clearedSlice9, true);
    assert.equal(c.slice9, undefined);

    const empty = newCanvas("empty", 4, 4, PAL);
    assert.throws(() => ops.cropToContent(empty), /empty/);

    const trim = newCanvas("panel", 8, 8, PAL, undefined, [3, 3, 3, 3]);
    ops.rect(trim, 2, 2, 4, 4, 1, true);
    const cropInfo = ops.cropToContent(trim, 1);
    assert.equal(cropInfo.width, 6);
    assert.equal(cropInfo.height, 6);
    assert.deepEqual(trim.slice9, [2, 2, 2, 2]);

    const src = newCanvas("red", 2, 2, ["#00000000", "#B54055"]);
    ops.rect(src, 0, 0, 2, 2, 1, true);
    const dest = newCanvas("dst", 2, 2, PAL);
    ops.blitCanvas(dest, src, 0, 0, 0, 0, 2, 2, true, "nearest");
    assert.equal(dest.pixels[0][0], 2); // nearest to #B13E53 in PAL
  });

  it("packs tight/grid spritesheets with extrude and writes aseprite-array / pixgen JSON", async () => {
    const dir = await tmp("pixgen-sheet-");
    const ws = new Workspace({ root: dir });
    try {
      const a = newCanvas("big", 6, 6, PAL, undefined, [2, 2, 2, 2]);
      ops.rect(a, 0, 0, 6, 6, 2, true);
      const b = newCanvas("small", 2, 4, PAL);
      ops.rect(b, 0, 0, 2, 4, 3, true);

      const tight = packSprites(
        [
          { name: "small", canvas: b },
          { name: "big", canvas: a },
        ],
        { layout: "tight", maxWidth: 10, padding: 1, extrude: 1 }
      );
      const tightPng = PNG.sync.read(tight.pngBuffer);
      const bigFrame = tight.frames.find((f) => f.name === "big");
      // Extruded pixel just outside top-left of bigFrame matches index 2 (#B13E53)
      const o = ((bigFrame.y - 1) * tightPng.width + (bigFrame.x - 1)) * 4;
      assert.equal(tightPng.data[o], 0xb1);

      const res = await exportSpritesheet(
        ws,
        [
          {
            inputPath: "big.pxdef.json",
            absPath: path.join(dir, "big.pxdef.json"),
            displayPath: "big.pxdef.json",
            canvas: a,
          },
          {
            inputPath: "small.pxdef.json",
            absPath: path.join(dir, "small.pxdef.json"),
            displayPath: "small.pxdef.json",
            canvas: b,
          },
        ],
        {
          outputDir: "out",
          sheetName: "ui",
          layout: "tight",
          format: "aseprite-array",
          animations: [{ name: "seq", frames: ["big", "small"], fps: 5 }],
        }
      );
      const parsed = JSON.parse(await fs.readFile(res.jsonPath, "utf8"));
      assert.equal(Array.isArray(parsed.frames), true);
      assert.equal(parsed.frames[0].duration, 200);
      assert.equal(parsed.meta.slices[0].name, "big");
      assert.deepEqual(parsed.meta.slices[0].keys[0].center, { x: 2, y: 2, w: 2, h: 2 });

      assert.throws(
        () =>
          packSprites([
            { name: "dup", canvas: a },
            { name: "dup", canvas: b },
          ]),
        /Duplicate sprite name/
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("exports multi-sprite Defold atlas, deduplicates frames, and respects manual atlas files", async () => {
    const dir = await tmp("pixgen-atlas-");
    const ws = new Workspace({ root: dir });
    try {
      await fs.writeFile(path.join(dir, "game.project"), "[graphics]\ndefault_texture_min_filter = linear\n");
      const f1 = newCanvas("idle_1", 4, 4, PAL);
      const f2 = newCanvas("idle_2", 4, 4, PAL);
      const icon = newCanvas("gem", 4, 4, PAL);

      const res = await exportDefoldAtlas(ws, {
        outputDir: "atlases",
        atlasName: "chars",
        images: [
          {
            inputPath: "gem.pxdef.json",
            absPath: path.join(dir, "gem.pxdef.json"),
            displayPath: "gem.pxdef.json",
            canvas: icon,
          },
        ],
        animations: [
          {
            id: "idle",
            frames: [
              {
                inputPath: "i1.pxdef.json",
                absPath: path.join(dir, "i1.pxdef.json"),
                displayPath: "i1.pxdef.json",
                canvas: f1,
              },
              {
                inputPath: "i2.pxdef.json",
                absPath: path.join(dir, "i2.pxdef.json"),
                displayPath: "i2.pxdef.json",
                canvas: f2,
              },
              {
                inputPath: "i1.pxdef.json",
                absPath: path.join(dir, "i1.pxdef.json"),
                displayPath: "i1.pxdef.json",
                canvas: f1,
              },
            ],
            fps: 8,
            playback: "PLAYBACK_LOOP_PINGPONG",
          },
        ],
      });
      assert.equal(res.imageCount, 3);
      assert.equal(res.atlasWritten, true);
      assert.equal(res.projectCheck.isNearest, false);
      const text = await fs.readFile(res.atlasPath, "utf8");
      assert.ok(text.startsWith(MULTI_ATLAS_MARKER));
      assert.match(text, /playback: PLAYBACK_LOOP_PINGPONG/);

      // Manual atlas protection
      await fs.writeFile(res.atlasPath, "# hand-edited atlas\n");
      const kept = await exportDefoldAtlas(ws, {
        outputDir: "atlases",
        atlasName: "chars",
        images: [
          {
            inputPath: "gem.pxdef.json",
            absPath: path.join(dir, "gem.pxdef.json"),
            displayPath: "gem.pxdef.json",
            canvas: icon,
          },
        ],
      });
      assert.equal(kept.atlasWritten, false);
      assert.equal(await fs.readFile(res.atlasPath, "utf8"), "# hand-edited atlas\n");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
