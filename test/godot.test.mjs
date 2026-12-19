// Godot 4 export: packed texture, AtlasTexture and SpriteFrames resources, res:// paths and the filter check.
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { PNG } from "pngjs";

import { spriteFramesTres } from "../dist/godot.js";
import { createPixgenServer } from "../dist/server.js";
import { Workspace } from "../dist/workspace.js";

async function session(run) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-godot-")));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "godot-test", version: "1.0.0" });
  await Promise.all([createPixgenServer(new Workspace({ root })).connect(serverSide), client.connect(clientSide)]);
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    assert.ok(!r.isError, `${name}: ${r.content?.[0]?.text}`);
    return r.content[0].text;
  };
  try {
    await run({ root, call, read: (rel) => fs.readFile(path.join(root, rel), "utf8") });
  } finally {
    await client.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function sprites(call) {
  await call("create_sprite", { path: "src/chest.pxdef.json", width: 6, height: 5, palettePreset: "pico8" });
  await call("fill_rect", { path: "src/chest.pxdef.json", x: 0, y: 0, width: 6, height: 5, colorIndex: 5 });
  await call("set_slice9", { path: "src/chest.pxdef.json", slice9: [2, 2, 2, 2] });
  await call("create_sprite", { path: "src/coin.pxdef.json", width: 4, height: 4, palettePreset: "pico8" });
  await call("edit_frames", { path: "src/coin.pxdef.json", action: "add", count: 2 });
  await call("edit_frames", { path: "src/coin.pxdef.json", action: "timing", frame: 1, durationMs: 150 });
  for (const frame of [0, 1, 2]) {
    await call("set_pixels", { path: "src/coin.pxdef.json", frame, pixels: [[frame, 0, 10]] });
  }
}

describe("export_to_godot", () => {
  it("writes one texture, an AtlasTexture and SpriteFrames with res:// paths inside the project", () =>
    session(async ({ root, call, read }) => {
      await fs.writeFile(
        path.join(root, "project.godot"),
        "config_version=5\n\n[rendering]\n\ntextures/canvas_textures/default_texture_filter=0\n"
      );
      await sprites(call);
      const out = await call("export_to_godot", {
        paths: ["src/chest.pxdef.json", "src/coin.pxdef.json"],
        outputDir: "game/art",
        sheetName: "items",
      });
      assert.match(out, /Godot check: OK/);
      assert.match(out, /patch_margin left 2, top 2, right 2, bottom 2/);

      const png = PNG.sync.read(await fs.readFile(path.join(root, "game/art/items.png")));
      assert.ok(png.width >= 6 + 3 * 4);

      const chest = await read("game/art/chest.tres");
      assert.match(chest, /^\[gd_resource type="AtlasTexture" load_steps=2 format=3\]/);
      assert.match(chest, /path="res:\/\/game\/art\/items\.png"/);
      assert.match(chest, /region = Rect2\(\d+, \d+, 6, 5\)/);

      const coin = await read("game/art/coin.tres");
      assert.match(coin, /type="SpriteFrames" load_steps=5/);
      assert.equal(coin.match(/\[sub_resource type="AtlasTexture"/g).length, 3);
      assert.match(coin, /"name": &"default"/);
      assert.deepEqual(
        [...coin.matchAll(/"duration": ([\d.]+)/g)].map((m) => m[1]),
        ["1.0", "1.5", "1.0"]
      );
    }));

  it("warns about blurry filtering, doesn't overwrite resources it didn't write, and works without a project", () =>
    session(async ({ root, call, read }) => {
      await sprites(call);
      let out = await call("export_to_godot", { paths: ["src/chest.pxdef.json"], outputDir: "art", sheetName: "s" });
      assert.match(out, /No project.godot found/);
      assert.match(await read("art/chest.tres"), /res:\/\/art\/s\.png/);

      await fs.writeFile(path.join(root, "project.godot"), "config_version=5\n");
      await fs.writeFile(path.join(root, "art/chest.tres"), '[gd_resource type="AtlasTexture" format=3]\n');
      out = await call("export_to_godot", { paths: ["src/chest.pxdef.json"], outputDir: "art", sheetName: "s" });
      assert.match(out, /Default Texture Filter to Nearest/);
      assert.match(out, /chest\.tres \(kept as it was\)/);
    }));

  it("plays tags in order, since SpriteFrames has no pingpong or reverse", () => {
    const r = { x: 0, y: 0, w: 1, h: 1 };
    const tres = spriteFramesTres(
      "res://a.png",
      [r, r, r],
      [100, 100, 100],
      [
        { name: "bounce", from: 0, to: 2, direction: "pingpong" },
        { name: "back", from: 0, to: 1, direction: "reverse" },
      ]
    );
    const anims = tres.split('"name": &');
    assert.deepEqual(
      [...anims[0].matchAll(/AtlasTexture_(\d)"\)\n\}/g)].map((m) => m[1]),
      ["0", "1", "2", "1"]
    );
    assert.deepEqual(
      [...anims[1].matchAll(/AtlasTexture_(\d)"\)\n\}/g)].map((m) => m[1]),
      ["1", "0"]
    );
  });
});
