// The agent benchmark's task list and automatic checks (bench/), exercised without a model: scripted tool calls stand
// in for the agent.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { PNG } from "pngjs";

import { checkTask, contactSheet, writeSetup } from "../bench/checks.mjs";
import { createPixgenServer } from "../dist/server.js";
import { Workspace } from "../dist/workspace.js";

const { tasks } = JSON.parse(await fs.readFile(new URL("../bench/tasks.json", import.meta.url), "utf8"));
const task = (id) => tasks.find((t) => t.id === id);

async function workspace(run) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-bench-")));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "bench-test", version: "1.0.0" });
  await Promise.all([createPixgenServer(new Workspace({ root })).connect(serverSide), client.connect(clientSide)]);
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    assert.ok(!r.isError, `${name}: ${r.content?.[0]?.text}`);
    return r;
  };
  try {
    await run({ root, call });
  } finally {
    await client.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

const failed = (r) => r.checks.filter((c) => !c.ok).map((c) => c.name);

describe("Benchmark tasks", () => {
  it("has 10-20 tasks with unique ids, a prompt and something to check", () => {
    assert.ok(tasks.length >= 10 && tasks.length <= 20, `${tasks.length} tasks`);
    assert.equal(new Set(tasks.map((t) => t.id)).size, tasks.length);
    for (const t of tasks) {
      assert.match(t.id, /^[a-z0-9-]+$/);
      assert.ok(t.prompt.length > 20, t.id);
      const e = t.expect ?? {};
      assert.ok((e.sprites?.length ?? 0) + (e.files?.length ?? 0) + (e.stack ? 1 : 0) > 0, t.id);
    }
  });

  it("lists the tasks without credentials", async () => {
    const run = new URL("../bench/run.mjs", import.meta.url);
    const { stdout } = await promisify(execFile)(process.execPath, [fileURLToPath(run), "--list"], {
      env: { ...process.env, ANTHROPIC_API_KEY: "" },
    });
    for (const t of tasks) assert.match(stdout, new RegExp(`^${t.id} `, "m"));
  });
});

describe("Benchmark checks", () => {
  it("fail every check on an empty workspace", () =>
    workspace(async ({ root }) => {
      const r = await checkTask(task("walk-cycle"), root);
      assert.ok(r.checks.length > 0);
      assert.ok(r.checks.every((c) => !c.ok));
      assert.equal(r.thumbnail, null);
    }));

  it("pass a scripted icon solution", () =>
    workspace(async ({ root, call }) => {
      const p = "art/sword.pxdef.json";
      await call("create_sprite", { path: p, width: 16, height: 16, palettePreset: "pico8" });
      await call("draw", {
        path: p,
        steps: [
          { op: "rect", x: 7, y: 1, width: 2, height: 10, color: 7 },
          { op: "rect", x: 4, y: 11, width: 8, height: 2, color: 5 },
          { op: "rect", x: 7, y: 13, width: 2, height: 2, color: 4 },
        ],
      });
      await call("export_png", { path: p, outputDir: "out" });
      const r = await checkTask(task("icon-sword"), root);
      assert.deepEqual(failed(r), []);
      assert.ok(PNG.sync.read(r.thumbnail).width >= 64);
    }));

  it("catch orphan pixels, a wrong palette and a missing export", () =>
    workspace(async ({ root }) => {
      const t = task("fix-orphans");
      await writeSetup(t, root);
      const r = await checkTask(
        { ...t, expect: { ...t.expect, sprites: [{ ...t.expect.sprites[0], palette: "gameboy" }] } },
        root
      );
      const names = failed(r);
      assert.ok(names.includes("art/rock.pxdef.json: no orphan pixels"), names.join("\n"));
      assert.ok(names.includes("art/rock.pxdef.json: palette is gameboy"));
      assert.ok(names.includes("out/rock.png: exists and parses"));
      assert.ok(!names.includes("art/rock.pxdef.json: size"));
      assert.match(r.warnings.join("\n"), /orphan/);
    }));

  it("check stacks, distinct frames and globbed exports", () =>
    workspace(async ({ root, call }) => {
      await call("create_stack", {
        dir: "stacks/crate",
        palettePreset: "pico8",
        width: 16,
        height: 16,
        slices: [{ steps: [{ op: "rect", x: 3, y: 3, width: 10, height: 10, color: 5 }], repeat: 6 }],
      });
      const before = await checkTask(task("stack-crate"), root);
      assert.deepEqual(failed(before), [
        "stacks/crate: at least 6 layers",
        "out/crate.png: exists and parses",
        "out/crate.stack.json: exists and parses",
      ]);
      assert.ok(before.thumbnail);
      const slice = "stacks/crate/slice_00.pxdef.json";
      await call("export_stack", { paths: Array(6).fill(slice), outputDir: "out", name: "crate" });
      assert.deepEqual(failed(await checkTask(task("stack-crate"), root)), []);

      const frames = task("walk-cycle").expect.distinct;
      for (const p of frames)
        await call("create_sprite", { path: p, width: 16, height: 24, palettePreset: "sweetie16" });
      await call("draw", { path: frames[1], steps: [{ op: "rect", x: 1, y: 1, width: 3, height: 3, color: 2 }] });
      const walk = await checkTask(task("walk-cycle"), root);
      assert.ok(
        walk.checks.some((c) => c.name === "frames differ from each other" && !c.ok && c.detail === "2 of 4 distinct")
      );

      await fs.mkdir(path.join(root, "out"), { recursive: true });
      await fs.writeFile(path.join(root, "out", "broken.png"), "not a png");
      const btn = await checkTask(task("button-9slice"), root);
      const glob = btn.checks.find((c) => c.name.startsWith("out/*.png"));
      assert.equal(glob.ok, false);
      assert.match(glob.detail, /broken\.png doesn't parse/);
    }));

  it("lays thumbnails out on a contact sheet, leaving blanks for missing ones", () => {
    const tiny = new PNG({ width: 4, height: 4 });
    tiny.data.fill(255);
    const sheet = PNG.sync.read(contactSheet([PNG.sync.write(tiny), null, null], { columns: 2, cell: 10, gap: 2 }));
    assert.equal(sheet.width, 2 * 12 + 2);
    assert.equal(sheet.height, 2 * 12 + 2);
  });
});
