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

import { parseCliArgs, parseToolProfile, TOOL_PROFILES } from "../dist/cli.js";
import { findSprites } from "../dist/resources.js";
import { CORE_TOOLS, createPixgenServer, TOOL_PRESETS } from "../dist/server.js";
import { HISTORY_DIR, Workspace } from "../dist/workspace.js";

/**
 * Characters of tools/list. 27 tools were 42,991 before the Phase 4 audit and 27,173 after it; v2 added 13 more tools
 * (animation, layers, tilesets, palettes, Godot, Aseprite) for about 14,000. Glama Phase 1 added MCP annotations on
 * all tools (~4,400 chars, ~1,255 in core) plus richer C-tier docs (~2,700 chars), Phase 2 upgraded the 16 B-tier
 * tools (~4,200 chars, ~1,300 in core), and Phase 3 added list_sprites and delete_sprite (~1,370 chars). Listing
 * draw's rarer steps in one line each then freed about 2,600, of which the review view, comparisons and lint hints use
 * 600, and draw's shape step and light about 1,300, and clip, shade, texture and
 * turned blits about 340 after dropping additionalProperties from the listed steps. Colour names, ids, edits and recipes added about 1,200, paid for by listing
 * six more steps in one line each, and drawing on several frames about 420. The core
 * profile, which most agents should use, has its own tighter budget.
 */
const TOOLS_LIST_BUDGET = 55_000;
const CORE_TOOLS_LIST_BUDGET = 23_000;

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

describe("Tool annotations and C-tier parameter docs", () => {
  it("sets all four MCP annotation hints on every tool with accurate semantics", () =>
    session(async ({ client }) => {
      const { tools } = await client.listTools();
      assert.equal(tools.length, 42);

      const expected = {
        readOnly: new Set([
          "list_palettes",
          "load_palette_profile",
          "list_sprites",
          "get_ascii_preview",
          "preview",
          "lint_sprite",
        ]),
        optionalWritePreviews: new Set(["render_sheet", "preview_animation", "preview_stack", "preview_tiling"]),
        appendIdempotent: new Set(["generate_ramp"]),
        history: new Set(["undo", "redo"]),
        writeNonIdempotent: new Set([
          "create_sprite",
          "create_palette",
          "import_palette",
          "clone_sprite",
          "delete_sprite",
          "create_tileset",
          "generate_autotile",
          "create_stack",
          "draw",
          "transform_sprite",
          "edit_frames",
          "edit_layers",
        ]),
      };

      for (const tool of tools) {
        const ann = tool.annotations;
        assert.ok(ann, `${tool.name} is missing annotations`);
        for (const key of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
          assert.equal(typeof ann[key], "boolean", `${tool.name}.annotations.${key} must be boolean`);
        }
        assert.equal(ann.openWorldHint, false, `${tool.name} must have openWorldHint: false`);

        if (expected.readOnly.has(tool.name)) {
          assert.deepEqual(
            ann,
            { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            tool.name
          );
        } else if (expected.appendIdempotent.has(tool.name)) {
          assert.deepEqual(
            ann,
            { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            tool.name
          );
        } else if (expected.history.has(tool.name)) {
          assert.deepEqual(
            ann,
            { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
            tool.name
          );
        } else if (expected.writeNonIdempotent.has(tool.name)) {
          assert.deepEqual(
            ann,
            { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
            tool.name
          );
        } else if (expected.optionalWritePreviews.has(tool.name)) {
          assert.deepEqual(
            ann,
            { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
            tool.name
          );
        } else {
          // Idempotent in-place edits, exporters, and unconditional importers
          assert.deepEqual(
            ann,
            { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
            tool.name
          );
        }
      }

      // Guard against stale tool names in the test sets above
      const toolNames = new Set(tools.map((t) => t.name));
      for (const group of Object.values(expected)) {
        for (const name of group) assert.ok(toolNames.has(name), `unknown tool ${name}`);
      }
    }));

  it("gives every parameter (including nested fields) a description on all C-tier, B-tier, and Phase 3 tools", () =>
    session(async ({ client }) => {
      const { tools } = await client.listTools();
      const targets = [
        // C-tier (Phase 1)
        "load_palette_profile",
        "crop_sprite",
        "resize_sprite",
        "render_sheet",
        "export_to_defold",
        "export_variants",
        // B-tier (Phase 2)
        "clone_sprite",
        "create_tileset",
        "edit_layers",
        "export_aseprite",
        "export_png",
        "export_spritesheet",
        "export_to_godot",
        "fill_rect",
        "generate_ramp",
        "get_ascii_preview",
        "import_palette",
        "import_png",
        "lint_sprite",
        "list_palettes",
        "preview_animation",
        "set_slice9",
        // Phase 3
        "list_sprites",
        "delete_sprite",
      ];

      for (const name of targets) {
        const tool = tools.find((t) => t.name === name);
        assert.ok(tool, `missing tool ${name}`);
        const props = tool.inputSchema?.properties ?? {};
        for (const [key, schema] of Object.entries(props)) {
          assert.ok(
            typeof schema.description === "string" && schema.description.trim().length > 0,
            `${name}.${key} is missing a description`
          );
          const itemProps = schema.items?.properties;
          if (itemProps) {
            for (const [subKey, subSchema] of Object.entries(itemProps)) {
              assert.ok(
                typeof subSchema.description === "string" && subSchema.description.trim().length > 0,
                `${name}.${key}[].${subKey} is missing a description`
              );
            }
          }
        }
      }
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

  it("registers the exact expected tool set for every domain preset and parses via CLI", async () => {
    let allNames;
    await session(async ({ client }) => {
      allNames = new Set((await client.listTools()).tools.map((t) => t.name));
    });

    for (const profile of TOOL_PROFILES) {
      assert.equal(parseToolProfile(profile, "--tools"), profile);
      assert.equal(parseCliArgs(["--tools", profile]).tools, profile);
      if (profile === "full") continue;
      const expected = TOOL_PRESETS[profile];
      for (const name of expected) assert.ok(allNames.has(name), `${profile} references unknown tool ${name}`);
      await session(
        async ({ client }) => {
          const names = (await client.listTools()).tools.map((t) => t.name).sort();
          assert.deepEqual(names, [...expected].sort(), `preset ${profile}`);
        },
        { tools: profile }
      );
    }
    assert.throws(() => parseToolProfile("unknown", "--tools"), /core, full, animation, tileset, godot, defold/);

    const animClient = new Client({ name: "agent-test", version: "1.0.0" });
    await animClient.connect(
      new StdioClientTransport({ command: "node", args: [path.resolve("dist/index.js"), "--tools", "animation"] })
    );
    try {
      assert.equal((await animClient.listTools()).tools.length, TOOL_PRESETS.animation.size);
    } finally {
      await animClient.close();
    }
  });
});

describe("list_sprites and delete_sprite", () => {
  it("lists sprites under root and subdirectories with filtering and limits", () =>
    session(async ({ call, root }) => {
      const empty = await call("list_sprites", {});
      assert.match(empty.content[0].text, /No \.pxdef\.json sprites found/);

      await call("create_sprite", { path: "coin.pxdef.json", width: 8, height: 8, palettePreset: "pico8" });
      await call("create_sprite", { path: "art/hero.pxdef.json", width: 8, height: 8, palettePreset: "pico8" });
      await call("create_sprite", { path: "art/slime.pxdef.json", width: 8, height: 8, palettePreset: "pico8" });
      await fs.mkdir(path.join(root, "node_modules/pkg"), { recursive: true });
      await fs.copyFile(path.join(root, "coin.pxdef.json"), path.join(root, "node_modules/pkg/ignore.pxdef.json"));

      const all = await call("list_sprites", {});
      assert.match(all.content[0].text, /Found 3 sprite\(s\)/);
      assert.match(all.content[0].text, /art\/hero\.pxdef\.json/);
      assert.match(all.content[0].text, /art\/slime\.pxdef\.json/);
      assert.match(all.content[0].text, /coin\.pxdef\.json/);
      assert.doesNotMatch(all.content[0].text, /ignore\.pxdef\.json/);

      const sub = await call("list_sprites", { dir: "art" });
      assert.match(sub.content[0].text, /Found 2 sprite\(s\) in art/);
      assert.doesNotMatch(sub.content[0].text, /coin\.pxdef\.json/);

      const limited = await call("list_sprites", { limit: 2 });
      assert.match(limited.content[0].text, /showing first 2/);

      assert.match(errorText(await call("list_sprites", { dir: "missing" })), /No directory/);
      assert.match(errorText(await call("list_sprites", { dir: "coin.pxdef.json" })), /not a directory/);
    }));

  it("deletes a sprite file and clears its history while enforcing safety checks", () =>
    session(async ({ call, root }) => {
      await call("create_sprite", { path: "art/temp.pxdef.json", width: 4, height: 4, palettePreset: "pico8" });
      await call("set_pixels", { path: "art/temp.pxdef.json", pixels: [[0, 0, 1]] });
      const historyDir = path.join(root, HISTORY_DIR);
      assert.equal((await fs.readdir(historyDir)).length, 1);

      const res = await call("delete_sprite", { path: "art/temp.pxdef.json" });
      assert.ok(!res.isError, res.content[0].text);
      assert.match(res.content[0].text, /Deleted sprite art\/temp\.pxdef\.json/);
      await assert.rejects(fs.stat(path.join(root, "art/temp.pxdef.json")), { code: "ENOENT" });
      assert.equal((await fs.readdir(historyDir)).length, 0);
      assert.match(errorText(await call("undo", { path: "art/temp.pxdef.json" })), /Nothing to undo/);

      // Second delete fails clearly
      assert.match(errorText(await call("delete_sprite", { path: "art/temp.pxdef.json" })), /No sprite/);
      // Refuses non-.pxdef.json files
      await call("create_palette", { path: "art/pal.json", colors: [{ name: "ink", hex: "#000000" }] });
      assert.match(errorText(await call("delete_sprite", { path: "art/pal.json" })), /only deletes \.pxdef\.json/);
      // Refuses directories named *.pxdef.json
      await fs.mkdir(path.join(root, "art/dir.pxdef.json"), { recursive: true });
      assert.match(errorText(await call("delete_sprite", { path: "art/dir.pxdef.json" })), /not a regular file/);
      // Refuses paths outside the root
      assert.match(
        errorText(await call("delete_sprite", { path: "../outside.pxdef.json" })),
        /outside the Pixgen root/
      );
    }));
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
