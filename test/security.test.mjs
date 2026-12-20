import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { PNG } from "pngjs";

import { importPng, readPngSize } from "../dist/importer.js";
import { MAX_COORD, MAX_JSON_FILE_BYTES, MAX_PNG_FILE_BYTES, MAX_STEPS_PER_CALL } from "../dist/limits.js";
import * as ops from "../dist/ops.js";
import { packSprites } from "../dist/packer.js";
import { renderSheet } from "../dist/render.js";
import { newCanvas, serializeSprite } from "../dist/sprite.js";
import { isPathInside, Workspace } from "../dist/workspace.js";

const PAL = ["#00000000", "#FF0000", "#00FF00", "#0000FF"];
const isWindows = process.platform === "win32";

/** A fresh directory with its real path (macOS tmpdir is behind a symlink). */
async function tmp(prefix = "pixgen-sec-") {
  return fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
}

async function withDirs(run) {
  const outer = await tmp();
  const root = path.join(outer, "root");
  const outside = path.join(outer, "outside");
  await fs.mkdir(root);
  await fs.mkdir(outside);
  try {
    await run({ outer, root, outside });
  } finally {
    await fs.rm(outer, { recursive: true, force: true });
  }
}

/** Directory link: a junction on Windows (no admin rights needed), a symlink elsewhere. */
const linkDir = (target, at) => fs.symlink(target, at, isWindows ? "junction" : "dir");

describe("Sandbox: symlinks and path checks", () => {
  it("refuses writes through a symlinked directory that leaves the root", () =>
    withDirs(async ({ root, outside }) => {
      await linkDir(outside, path.join(root, "link"));
      const ws = new Workspace({ root });
      assert.throws(() => ws.resolveWrite("link/x.png"), /resolves to .*outside the Pixgen root/);
      assert.throws(() => ws.resolveWrite("link/deeper/new/x.png"), /outside the Pixgen root/);
      await assert.rejects(() => ws.writeFile("link/x.png", "x"), /outside the Pixgen root/);
      await assert.rejects(fs.stat(path.join(outside, "x.png")), { code: "ENOENT" });
    }));

  it("refuses reads through an escaping symlink when strictRoot is on", () =>
    withDirs(async ({ root, outside }) => {
      await fs.writeFile(path.join(outside, "secret.pxdef.json"), serializeSprite(newCanvas("secret", 2, 2, PAL)));
      await linkDir(outside, path.join(root, "link"));
      const strict = new Workspace({ root, strictRoot: true });
      await assert.rejects(() => strict.loadSprite("link/secret.pxdef.json"), /Refusing to read/);
      // Without strictRoot, reads stay unrestricted (as documented)
      const loose = new Workspace({ root });
      assert.equal((await loose.loadSprite("link/secret.pxdef.json")).name, "secret");
    }));

  it(
    "refuses a symlinked file that points outside the root",
    { skip: isWindows && "file symlinks need admin on Windows" },
    () =>
      withDirs(async ({ root, outside }) => {
        await fs.writeFile(path.join(outside, "target.png"), "keep");
        await fs.symlink(path.join(outside, "target.png"), path.join(root, "file.png"));
        const ws = new Workspace({ root });
        await assert.rejects(() => ws.writeFile("file.png", "overwritten"), /outside the Pixgen root/);
        assert.equal(await fs.readFile(path.join(outside, "target.png"), "utf8"), "keep");
      })
  );

  it(
    "refuses a dangling symlink, which would create a file wherever it points",
    { skip: isWindows && "file symlinks need admin on Windows" },
    () =>
      withDirs(async ({ root, outside }) => {
        await fs.symlink(path.join(outside, "missing.png"), path.join(root, "dangling.png"));
        const ws = new Workspace({ root });
        await assert.rejects(() => ws.writeFile("dangling.png", "x"), /symlink to a missing target/);
        await assert.rejects(fs.stat(path.join(outside, "missing.png")), { code: "ENOENT" });
      })
  );

  it("allows symlinks that stay inside the root, including new files under them", () =>
    withDirs(async ({ root }) => {
      await fs.mkdir(path.join(root, "real"));
      await linkDir(path.join(root, "real"), path.join(root, "alias"));
      const ws = new Workspace({ root });
      const written = await ws.writeFile("alias/new/dir/x.png", "ok");
      assert.equal(written, path.join(root, "real", "new", "dir", "x.png"));
      assert.equal(ws.display(written), "real/new/dir/x.png");
    }));

  it("allows names that only start with two dots", () =>
    withDirs(async ({ root }) => {
      const ws = new Workspace({ root });
      const abs = await ws.writeFile("..foo.pxdef.json", "{}");
      assert.equal(abs, path.join(root, "..foo.pxdef.json"));
      assert.equal(ws.display(abs), "..foo.pxdef.json");
      await ws.writeFile("sub/..bar/x.png", "ok");
      assert.throws(() => ws.resolveWrite("../escape.png"), /outside the Pixgen root/);
      assert.throws(() => ws.resolveWrite("sub/../../escape.png"), /outside the Pixgen root/);
    }));

  it("judges Windows paths correctly on any OS", () => {
    const w = path.win32;
    assert.equal(isPathInside("C:\\proj", "C:\\proj\\art\\a.png", w), true);
    assert.equal(isPathInside("C:\\proj", "C:\\proj", w), true);
    assert.equal(isPathInside("C:\\proj", "C:\\proj\\..foo.png", w), true);
    assert.equal(isPathInside("C:\\proj", "C:\\other\\a.png", w), false);
    assert.equal(isPathInside("C:\\proj", "D:\\proj\\a.png", w), false);
    assert.equal(isPathInside("C:\\proj", "C:\\project\\a.png", w), false);
    assert.equal(isPathInside("/proj", "/proj/..foo", path.posix), true);
    assert.equal(isPathInside("/proj", "/proj2/a", path.posix), false);
  });
});

describe("Sandbox: default root and the --allow-any-path opt-out", () => {
  it("defaults the root to the working directory", () =>
    withDirs(async ({ root }) => {
      const ws = Workspace.discover(root, {});
      assert.equal(ws.root, root);
      assert.equal(ws.allowAnyPath, false);
      assert.throws(() => ws.resolveWrite("../escape.png"), /outside the Pixgen root/);
      assert.equal(new Workspace().root, await fs.realpath(process.cwd()));
    }));

  it("lets the flag, PIXGEN_ALLOW_ANY_PATH or the config turn the write limit off", () =>
    withDirs(async ({ root, outside }) => {
      const target = path.join(outside, "x.png");
      const viaFlag = Workspace.discover(root, {}, { allowAnyPath: true });
      assert.equal(viaFlag.root, undefined);
      assert.equal(viaFlag.resolveWrite(target), target);

      const viaEnv = Workspace.discover(root, { PIXGEN_ALLOW_ANY_PATH: "1" });
      assert.equal(viaEnv.resolveWrite(target), target);

      await fs.writeFile(path.join(root, "pixgen.config.json"), JSON.stringify({ allowAnyPath: true }));
      const viaConfig = Workspace.discover(root, {});
      assert.equal(viaConfig.root, root, "the config still sets the root for relative paths");
      assert.equal(viaConfig.resolveWrite(target), target);
      // The flag beats the config
      const overridden = Workspace.discover(root, {}, { allowAnyPath: false });
      assert.throws(() => overridden.resolveWrite(target), /outside the Pixgen root/);
    }));

  it("gives a clear error for a broken pixgen.config.json", () =>
    withDirs(async ({ root }) => {
      await fs.writeFile(path.join(root, "pixgen.config.json"), "{ root: nope");
      assert.throws(() => Workspace.discover(root, {}), /pixgen\.config\.json is not valid JSON/);
      await fs.writeFile(path.join(root, "pixgen.config.json"), JSON.stringify({ strictRoot: "yes" }));
      assert.throws(() => Workspace.discover(root, {}), /"strictRoot" must be true or false/);
      await fs.writeFile(path.join(root, "pixgen.config.json"), "[]");
      assert.throws(() => Workspace.discover(root, {}), /must be a JSON object/);
    }));

  async function server(cwd, args) {
    const client = new Client({ name: "sec-test", version: "1.0.0" });
    await client.connect(
      new StdioClientTransport({ command: "node", args: [path.resolve("dist/index.js"), ...args], cwd })
    );
    return client;
  }

  it("keeps an MCP server started without --root inside its working directory", () =>
    withDirs(async ({ root, outside }) => {
      const sprite = { path: "../outside/a.pxdef.json", width: 4, height: 4, palette: PAL };
      const strict = await server(root, []);
      try {
        const refused = await strict.callTool({ name: "create_sprite", arguments: sprite });
        assert.ok(refused.isError);
        assert.match(refused.content[0].text, /outside the Pixgen root/);
        const inside = await strict.callTool({ name: "create_sprite", arguments: { ...sprite, path: "a.pxdef.json" } });
        assert.ok(!inside.isError, inside.content[0].text);
      } finally {
        await strict.close();
      }
      await assert.rejects(fs.stat(path.join(outside, "a.pxdef.json")), { code: "ENOENT" });

      const open = await server(root, ["--allow-any-path"]);
      try {
        const allowed = await open.callTool({ name: "create_sprite", arguments: sprite });
        assert.ok(!allowed.isError, allowed.content[0].text);
      } finally {
        await open.close();
      }
      assert.ok((await fs.stat(path.join(outside, "a.pxdef.json"))).isFile());
    }));
});

describe("Input limits", () => {
  it("clips huge shapes to the canvas instead of looping over them", () => {
    const c = newCanvas("big", 16, 16, PAL);
    const start = Date.now();
    const [o, size] = [-MAX_COORD / 2, MAX_COORD];
    assert.equal(ops.rect(c, o, o, size, size, 1), 256);
    assert.equal(ops.dither(c, o, o, size, size, 1, 2), 256);
    ops.roundedRect(c, o, o, size, size, 4, 3);
    ops.ellipse(c, o, o, size, size, 2, false);
    ops.line(c, -MAX_COORD, -MAX_COORD, MAX_COORD, MAX_COORD, 1);
    assert.ok(Date.now() - start < 2000, "huge shapes should be fast once clipped");
  });

  it("refuses coordinates beyond the limit", () => {
    const c = newCanvas("c", 4, 4, PAL);
    assert.throws(() => ops.rect(c, 0, 0, MAX_COORD + 1, 1, 1), /between -4096 and 4096/);
    assert.throws(() => ops.line(c, 0, 0, 0, -MAX_COORD - 1, 1), /between/);
    assert.throws(() => ops.shift(c, 1e9, 0), /between/);
  });

  it("draws partly visible shapes exactly as before clipping", () => {
    // A shape hanging off a 16x16 canvas must match the same shape drawn on a large canvas and cut out
    const shapes = [
      (c, ox) => ops.ellipse(c, ox - 6, ox - 5, 14, 11, 1, false),
      (c, ox) => ops.ellipse(c, ox + 9, ox + 10, 12, 9, 2, true),
      (c, ox) => ops.roundedRect(c, ox - 3, ox + 8, 10, 12, 3, 3, false),
      (c, ox) => ops.rect(c, ox + 12, ox - 2, 9, 6, 1, false),
      (c, ox) => ops.panel(c, ox - 4, ox + 6, 12, 14, { fill: 1, outline: 2, highlight: 3, shadow: 2, cut: 2 }),
      (c, ox) => ops.dither(c, ox - 1, ox + 3, 7, 20, 1, 2, "bayer25"),
    ];
    for (const [i, draw] of shapes.entries()) {
      const small = newCanvas("s", 16, 16, PAL);
      const large = newCanvas("l", 64, 64, PAL);
      draw(small, 0);
      draw(large, 24);
      const cut = large.pixels.slice(24, 40).map((row) => row.slice(24, 40));
      assert.deepEqual(small.pixels, cut, `shape ${i}`);
    }
  });

  it("blits only the part of the source that exists", () => {
    const src = newCanvas("src", 4, 4, PAL);
    ops.rect(src, 0, 0, 4, 4, 1);
    const dest = newCanvas("dest", 8, 8, PAL);
    assert.equal(ops.blitCanvas(dest, src, 2, 2, -MAX_COORD, -MAX_COORD, MAX_COORD, MAX_COORD), 0);
    assert.equal(ops.blitCanvas(dest, src, 2, 2, 0, 0, MAX_COORD, MAX_COORD), 16);
  });

  it("refuses images over the size limit", () => {
    const big = newCanvas("b", 128, 128, PAL);
    assert.throws(() => renderSheet(Array(100).fill(big), { scale: 32 }), /sheet would be .*limit is/);
    assert.throws(
      () =>
        packSprites(
          Array.from({ length: 200 }, (_, i) => ({ name: `s${i}`, canvas: big })),
          { layout: "grid" }
        ),
      /spritesheet would be .*limit is/
    );
  });

  it("reads a PNG's size from its header and refuses huge ones before decoding", () => {
    const png = new PNG({ width: 3, height: 2 });
    assert.deepEqual(readPngSize(PNG.sync.write(png)), { width: 3, height: 2 });
    assert.throws(() => readPngSize(Buffer.from("not a png at all, just some text")), /not a PNG/);

    // A header that claims 100000x100000: refused without trying to allocate 40 GB
    const huge = Buffer.from(PNG.sync.write(png));
    huge.writeUInt32BE(100000, 16);
    huge.writeUInt32BE(100000, 20);
    assert.throws(() => importPng(huge, "huge", PAL), /100000x100000.*1\.\.128/);
    const corrupt = Buffer.concat([PNG.sync.write(png).subarray(0, 40), Buffer.alloc(10)]);
    assert.throws(() => importPng(corrupt, "bad", PAL), /Couldn't read the PNG/);
  });

  it("refuses oversized JSON and PNG files with a clear message", () =>
    withDirs(async ({ root }) => {
      const ws = new Workspace({ root });
      const bigJson = path.join(root, "big.pxdef.json");
      await fs.writeFile(bigJson, "");
      await fs.truncate(bigJson, MAX_JSON_FILE_BYTES + 1);
      await assert.rejects(() => ws.loadSprite("big.pxdef.json"), /up to 1024 KB/);
      await fs.writeFile(path.join(root, "pal.json"), "");
      await fs.truncate(path.join(root, "pal.json"), MAX_JSON_FILE_BYTES + 1);
      await assert.rejects(() => ws.loadPaletteProfile("pal.json"), /up to 1024 KB/);
      await fs.writeFile(path.join(root, "pixgen.config.json"), "");
      await fs.truncate(path.join(root, "pixgen.config.json"), MAX_JSON_FILE_BYTES + 1);
      assert.throws(() => Workspace.discover(root), /up to 1024 KB/);
      await fs.writeFile(path.join(root, "deep.pxdef.json"), "[".repeat(100000) + "]".repeat(100000));
      await assert.rejects(() => ws.loadSprite("deep.pxdef.json"), /not a pxdef sprite|not valid JSON/);

      const client = new Client({ name: "sec-test", version: "1.0.0" });
      await client.connect(
        new StdioClientTransport({ command: "node", args: [path.resolve("dist/index.js"), "--root", root] })
      );
      try {
        const bigPng = path.join(root, "big.png");
        await fs.writeFile(bigPng, "");
        await fs.truncate(bigPng, MAX_PNG_FILE_BYTES + 1);
        const r = await client.callTool({
          name: "import_png",
          arguments: { png: "big.png", path: "x.pxdef.json", palette: PAL },
        });
        assert.ok(r.isError);
        assert.match(r.content[0].text, /import_png reads PNGs up to 16 MB/);
      } finally {
        await client.close();
      }
    }));

  it("limits list sizes and the total drawing work of one call", () =>
    withDirs(async ({ root }) => {
      const client = new Client({ name: "sec-test", version: "1.0.0" });
      await client.connect(
        new StdioClientTransport({ command: "node", args: [path.resolve("dist/index.js"), "--root", root] })
      );
      const call = (name, args) => client.callTool({ name, arguments: args });
      const failsWith = async (result, pattern) => {
        const r = await result;
        assert.ok(r.isError, "expected an error");
        assert.match(r.content[0].text, pattern);
      };
      try {
        await call("create_sprite", { path: "a.pxdef.json", width: 4, height: 4, palette: PAL });
        const pixels = Array.from({ length: 128 * 128 + 1 }, () => [0, 0, 1]);
        await failsWith(call("set_pixels", { path: "a.pxdef.json", pixels }), /16384/);

        const step = { op: "rect", x: 0, y: 0, width: 4, height: 4, color: 1 };
        const slices = Array.from({ length: 11 }, () => ({ steps: Array(200).fill(step) }));
        await failsWith(
          call("create_stack", { dir: "s", width: 4, height: 4, palette: PAL, slices }),
          new RegExp(`2200 drawing steps in total; the limit is ${MAX_STEPS_PER_CALL}`)
        );
        await failsWith(
          call("draw", { path: "a.pxdef.json", steps: [{ op: "pixmap", rows: ["1".repeat(600)], key: { 1: 1 } }] }),
          /512/
        );
        const variants = Array.from({ length: 501 }, (_, i) => ({ name: `v${i}`, replaceMap: {} }));
        await failsWith(call("export_variants", { path: "a.pxdef.json", outputDir: "out", variants }), /500/);
      } finally {
        await client.close();
      }
    }));
});
