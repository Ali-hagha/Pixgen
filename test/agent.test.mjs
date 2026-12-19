// What an agent sees: the size of tools/list, the core tool profile, error messages for common mistakes, and the
// sprite and palette resources.
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { PNG } from "pngjs";

import { findSprites } from "../dist/resources.js";
import { CORE_TOOLS, createPixgenServer } from "../dist/server.js";
import { Workspace } from "../dist/workspace.js";

/**
 * Characters of tools/list. 27 tools were 42,991 before the Phase 4 audit and 27,173 after it; v2 added 13 more tools
 * (animation, layers, tilesets, palettes, Godot, Aseprite) for about 14,000. The core profile, which most agents
 * should use, has its own tighter budget.
 */
const TOOLS_LIST_BUDGET = 45_000;
const CORE_TOOLS_LIST_BUDGET = 21_000;

async function session(run, { tools, root } = {}) {
  const dir = root ?? (await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-agent-"))));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "agent-test", version: "1.0.0" });
  await Promise.all([
    createPixgenServer(new Workspace({ root: dir }), { tools }).connect(serverSide),
    client.connect(clientSide),
  ]);
  const call = async (name, args) => {
    try {
      return await client.callTool({ name, arguments: args });
    } catch (err) {
      return { isError: true, content: [{ type: "text", text: err.message }] };
    }
  };
  try {
    await run({ client, call, root: dir });
  } finally {
    await client.close();
    if (!root) await fs.rm(dir, { recursive: true, force: true });
  }
}

const errorText = (result) => {
  assert.ok(result.isError, `expected an error, got: ${result.content?.[0]?.text}`);
  return result.content[0].text;
};

describe("Tool list size", () => {
  it(`stays under ${TOOLS_LIST_BUDGET} characters`, () =>
    session(async ({ client }) => {
      const { tools } = await client.listTools();
      const size = JSON.stringify(tools).length;
      assert.ok(size < TOOLS_LIST_BUDGET, `tools/list is ${size} characters`);
      // The ±2^53 bounds Zod adds to bare integers are pure noise for agents
      assert.doesNotMatch(JSON.stringify(tools), /9007199254740991/);
    }));

  it("keeps create_stack small by validating its steps itself", () =>
    session(async ({ client, call }) => {
      const { tools } = await client.listTools();
      const stack = tools.find((t) => t.name === "create_stack");
      assert.ok(JSON.stringify(stack).length < 4000);
      const bad = await call("create_stack", {
        dir: "s",
        palettePreset: "pico8",
        slices: [{ steps: [{ op: "rect", x: 0, y: 0, w: 3, color: 1 }] }],
      });
      const text = errorText(bad);
      assert.match(text, /Slice 0: Step 1 \(rect\) width: required \(number\)/);
      assert.match(text, /Unrecognized key/);
    }));
});

describe("Tool profiles", () => {
  it("core lists only the core tools, and every tool the instructions mention", () =>
    session(
      async ({ client }) => {
        const names = (await client.listTools()).tools.map((t) => t.name).sort();
        assert.deepEqual(names, [...CORE_TOOLS].sort());
        const mentioned = new Set(client.getInstructions().match(/\b[a-z]+(?:_[a-z]+)+\b/g));
        for (const name of mentioned)
          assert.ok(CORE_TOOLS.has(name), `instructions mention ${name}, missing from core`);
      },
      { tools: "core" }
    ));

  it("core is much smaller than full, and the CLI flag selects it", async () => {
    const sizes = {};
    for (const tools of ["core", "full"]) {
      await session(
        async ({ client }) => {
          sizes[tools] = JSON.stringify((await client.listTools()).tools).length;
        },
        { tools }
      );
    }
    assert.ok(sizes.core < sizes.full * 0.6, JSON.stringify(sizes));
    assert.ok(sizes.core < CORE_TOOLS_LIST_BUDGET, JSON.stringify(sizes));

    const client = new Client({ name: "agent-test", version: "1.0.0" });
    await client.connect(
      new StdioClientTransport({ command: "node", args: [path.resolve("dist/index.js"), "--tools", "core"] })
    );
    try {
      assert.equal((await client.listTools()).tools.length, CORE_TOOLS.size);
    } finally {
      await client.close();
    }

    const fromEnv = new Client({ name: "agent-test", version: "1.0.0" });
    await fromEnv.connect(
      new StdioClientTransport({
        command: "node",
        args: [path.resolve("dist/index.js")],
        env: { ...process.env, PIXGEN_TOOLS: "core" },
      })
    );
    try {
      assert.equal((await fromEnv.listTools()).tools.length, CORE_TOOLS.size);
    } finally {
      await fromEnv.close();
    }
  });
});

describe("Error messages name the field, the value and the fix", () => {
  it("covers the most common mistakes", () =>
    session(async ({ call }) => {
      await call("create_sprite", { path: "a.pxdef.json", width: 32, height: 16, palettePreset: "pico8" });

      assert.match(
        errorText(await call("set_pixels", { path: "a.pxdef.json", pixels: [[40, 1, 2]] })),
        /x=40 is outside the 32x16 canvas \(x must be 0\.\.31\)/
      );
      assert.match(
        errorText(
          await call("draw", {
            path: "a.pxdef.json",
            steps: [{ op: "rect", x: 0, y: 0, width: 2, height: 2, color: 40 }],
          })
        ),
        /Step 1 \(rect\) failed, nothing was changed: color=40 isn't in this sprite's palette \(0\.\.16; 0 is transparent\)/
      );
      // Wrong field names are named, not silently dropped
      const wrongKeys = errorText(
        await call("draw", { path: "a.pxdef.json", steps: [{ op: "rect", x: 0, y: 0, w: 4, h: 4, color: 1 }] })
      );
      assert.match(wrongKeys, /required \(number\) at steps\[0\]\.width/);
      assert.match(wrongKeys, /Unrecognized keys: "w", "h"/);
      assert.match(
        errorText(await call("draw", { path: "a.pxdef.json", steps: [{ op: "circle", x: 0, y: 0, color: 1 }] })),
        /ellipse/
      );
      assert.match(
        errorText(
          await call("draw", {
            path: "a.pxdef.json",
            steps: [{ op: "panel", x: 0, y: 0, width: 8, height: 8, fill: 1, outline: 20, highlight: 2, shadow: 3 }],
          })
        ),
        /outline=20 isn't in this sprite's palette/
      );
      assert.match(
        errorText(await call("draw", { path: "a.pxdef.json", steps: [{ op: "fill", x: 40, y: 0, color: 1 }] })),
        /Fill start \(40, 0\) is outside the 32x16 canvas \(x 0\.\.31, y 0\.\.15\)/
      );
      assert.match(errorText(await call("export_png", { path: "a.pxdef.json" })), /required \(string\) at outputDir/);
      assert.match(
        errorText(await call("draw", { path: "nope.pxdef.json", steps: [{ op: "clear" }] })),
        /No sprite at nope\.pxdef\.json\. Create it with create_sprite first/
      );
      assert.match(
        errorText(await call("create_sprite", { path: "b.pxdef.json", palettePreset: "nes" })),
        /Unknown palette preset "nes"\. Available presets: default, pico8/
      );
      assert.match(
        errorText(await call("create_sprite", { path: "a.pxdef.json" })),
        /already exists\. Pass overwrite: true/
      );
    }));
});

describe("Resources", () => {
  it("lists built-in palettes and every sprite under the root, with a PNG preview", () =>
    session(async ({ client, call, root }) => {
      await call("create_sprite", { path: "art/hero one.pxdef.json", width: 8, height: 4, palettePreset: "pico8" });
      await call("create_sprite", { path: "coin.pxdef.json", width: 4, height: 4, palettePreset: "pico8" });
      await fs.mkdir(path.join(root, "node_modules/x"), { recursive: true });
      await fs.copyFile(path.join(root, "coin.pxdef.json"), path.join(root, "node_modules/x/skip.pxdef.json"));

      const uris = (await client.listResources()).resources.map((r) => r.uri);
      for (const key of ["default", "pico8", "sweetie16", "gameboy", "1bit"])
        assert.ok(uris.includes(`pixgen://palette/${key}`));
      const sprites = uris.filter((u) => u.startsWith("pixgen://sprite/"));
      assert.deepEqual(sprites, ["pixgen://sprite/art/hero%20one.pxdef.json", "pixgen://sprite/coin.pxdef.json"]);

      const read = await client.readResource({ uri: sprites[0] });
      assert.equal(JSON.parse(read.contents[0].text).name, "hero one");
      const png = PNG.sync.read(Buffer.from(read.contents[1].blob, "base64"));
      assert.equal(read.contents[1].mimeType, "image/png");
      assert.deepEqual([png.width, png.height], [8 * 8, 4 * 8]);

      const palette = JSON.parse((await client.readResource({ uri: "pixgen://palette/sweetie16" })).contents[0].text);
      assert.equal(palette.colors.length, 16);
    }));

  it("never reads outside the root", () =>
    session(async ({ client }) => {
      await assert.rejects(
        client.readResource({ uri: "pixgen://sprite/%2E%2E%2Fsecret.pxdef.json" }),
        /outside the Pixgen root/
      );
    }));

  it("caps how many sprites it lists", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-many-"));
    try {
      for (let i = 0; i < 12; i++)
        await fs.writeFile(path.join(dir, `s${String(i).padStart(2, "0")}.pxdef.json`), "{}");
      assert.equal((await findSprites(dir, 5)).length, 5);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
