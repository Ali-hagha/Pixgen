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

import { buildSheet, findDrawings, preference, scorePicks, scoreReport } from "../bench/blind.mjs";
import { checkTask, contactSheet, writeSetup } from "../bench/checks.mjs";
import { listBuiltinPalettes } from "../dist/palette.js";
import { createPixgenServer } from "../dist/server.js";
import { Workspace } from "../dist/workspace.js";

const { tasks } = JSON.parse(await fs.readFile(new URL("../bench/tasks.json", import.meta.url), "utf8"));
const { tasks: subjects } = JSON.parse(await fs.readFile(new URL("../bench/practice.json", import.meta.url), "utf8"));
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

describe("Art subjects", () => {
  it("have unique ids and art paths, and prompts that name the path, size and palette they are checked for", () => {
    const palettes = new Set(listBuiltinPalettes().map((p) => p.key));
    for (const key of [(t) => t.id, (t) => t.art.path]) assert.equal(new Set(subjects.map(key)).size, subjects.length);
    assert.equal(subjects.filter((t) => t.set === "practice").length, 18);
    assert.equal(subjects.filter((t) => t.set === "held-out").length, 6);
    for (const t of subjects) {
      assert.match(t.id, /^[a-z-]+$/);
      assert.ok(t.prompt.includes(t.art.path), t.id);
      const spec = t.expect.stack ?? t.expect.sprites[0];
      assert.ok(t.prompt.includes(`${spec.width}x${spec.height}`), t.id);
      assert.ok(palettes.has(t.prompt.match(/Use the (\w+) palette/)?.[1]), t.id);
      if (spec.palette) assert.ok(t.prompt.includes(`Use the ${spec.palette} palette`), t.id);
    }
  });
});

describe("Blind comparison", () => {
  const pick = (ids) => subjects.filter((t) => ids.includes(t.id));

  /** Draws the coin (twice), walk and barrel with a given colour, in the benchmark's folder layout. */
  async function drawings(root, call, folder, color) {
    const steps = [{ op: "rect", x: 2, y: 2, width: 8, height: 8, color }];
    for (const n of [1, 2]) {
      const p = `${folder}/coin.${n}/workspace/art/coin.pxdef.json`;
      await call("create_sprite", { path: p, width: 12, height: 12, palettePreset: "sweetie16" });
      await call("draw", { path: p, steps });
      const result = { turns: color, toolCalls: 3, toolErrors: 0, outputTokens: 100, tools: { draw: 1 } };
      await fs.writeFile(path.join(root, folder, `coin.${n}`, "result.json"), JSON.stringify(result));
    }
    const walk = `${folder}/walk/workspace/art/walk.pxdef.json`;
    await call("create_sprite", { path: walk, width: 16, height: 24, palettePreset: "pico8" });
    await call("draw", { path: walk, steps });
    await call("edit_frames", { path: walk, action: "duplicate", count: 3 });
    await call("create_stack", {
      dir: `${folder}/barrel/stacks/barrel`,
      palettePreset: "pico8",
      width: 16,
      height: 16,
      slices: [{ steps, repeat: 4 }],
    });
  }

  it("pairs drawings, hides which side is which, and scores the picks", () =>
    workspace(async ({ root, call }) => {
      await drawings(root, call, "old", 3);
      await drawings(root, call, "new", 5);
      await call("create_sprite", { path: "new/coin.3/art/coin.pxdef.json", width: 12, height: 12 });
      await fs.writeFile(path.join(root, "old/results.json"), JSON.stringify({ model: "m", passes: 1 }));
      await fs.writeFile(path.join(root, "new/results.json"), JSON.stringify({ model: "m", passes: 3 }));
      const [oldDir, newDir, outDir] = ["old", "new", "sheet"].map((d) => path.join(root, d));
      const args = { tasks: pick(["coin", "walk", "barrel", "hen"]), oldDir, newDir, seed: 7 };
      const key = await buildSheet({ ...args, outDir });
      assert.deepEqual(key.pairs.map((p) => p.task).sort(), ["barrel", "coin", "coin", "walk"]);
      assert.deepEqual(key.skipped, ["coin: 2 old and 3 new drawing(s), 2 paired"]);
      assert.deepEqual(key.notes, ["passes differs: old 1, new 3"]);
      await assert.rejects(buildSheet({ ...args, outDir }), /already holds a sheet/);
      const again = await buildSheet({ ...args, outDir: path.join(root, "again") });
      assert.deepEqual(again.pairs, key.pairs, "the same seed gives the same shuffle");

      const html = await fs.readFile(path.join(outDir, "index.html"), "utf8");
      assert.doesNotMatch(html, /newIs|workspace|\bold\b/, "the page doesn't give the sides away");
      for (const [src] of html.matchAll(/images\/[\w.-]+/g))
        assert.ok((await fs.stat(path.join(outDir, src))).size > 0);
      const walk = key.pairs.find((p) => p.task === "walk").pair;
      assert.ok(html.includes(`images/0${walk}-A.gif`) && html.includes(`images/0${walk}-A-1x.gif`));

      const other = { A: "B", B: "A" };
      const side = {
        barrel: (p) => p.newIs,
        walk: () => "tie",
        coin: (p) => (p.drawing === 1 ? p.newIs : other[p.newIs]),
      };
      const picks = {
        sheet: key.id,
        reviewer: "Tester",
        picks: key.pairs.map((p) => ({ pair: p.pair, pick: side[p.task](p), reason: "form" })),
      };
      const score = scorePicks(key, picks);
      assert.deepEqual([score.wins, score.losses, score.ties, score.unpicked], [2, 1, 1, 0]);
      assert.equal(preference(score), "67%");
      assert.deepEqual(score.lossReasons, { form: 1 });
      const report = scoreReport(key, [picks]);
      assert.match(report, /Picks by Tester/);
      assert.match(report, /\| \*\*All\*\* \| 2 \/ 1 \/ 1 \| 67% \|/);
      assert.match(report, /coin \(drawing 2\): form/);
      assert.match(report, /\| Turns \| 3 \| 5 \|/);

      assert.equal(scorePicks(key, { ...picks, picks: [] }).unpicked, 4);
      assert.throws(() => scorePicks(key, { ...picks, sheet: "x" }), /for sheet x/);
      const bad = [
        { pair: 9, pick: "A" },
        { pair: 1, pick: "C" },
        { pair: 1, pick: "A", reason: "vibes" },
      ];
      assert.throws(
        () => scorePicks(key, { ...picks, picks: bad }),
        /no pair 9; pair 1: pick must be A, B or tie; pair 1 is picked twice; pair 1: unknown reason "vibes"/
      );

      const compare = fileURLToPath(new URL("../bench/compare.mjs", import.meta.url));
      await fs.writeFile(path.join(outDir, "picks.json"), JSON.stringify(picks));
      const { stdout } = await promisify(execFile)(process.execPath, [compare, "score", outDir]);
      assert.match(stdout, /67%/);
    }));

  it("finds drawings made in one plain workspace", () =>
    workspace(async ({ root, call }) => {
      await call("create_sprite", { path: "art/coin.pxdef.json", width: 12, height: 12 });
      assert.equal((await findDrawings(root, pick(["coin"])[0])).length, 1);
      assert.equal((await findDrawings(root, pick(["hen"])[0])).length, 0);
      const outDir = path.join(root, "sheet");
      await assert.rejects(buildSheet({ tasks: pick(["hen"]), oldDir: root, newDir: root, outDir }), /No subject/);
    }));
});

describe("Briefs for drawing in agent sessions", () => {
  it("add this version's workflow prompt for each subject, and call no API", async () => {
    const out = await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-briefs-"));
    try {
      const run = promisify(execFile);
      const args = ["bench/run.mjs", "--set", "practice", "--tasks", "tomato,walk,barrel", "--passes", "3"];
      const env = { ...process.env, ANTHROPIC_API_KEY: "" };
      await run(process.execPath, [...args, "--repeats", "2", "--guide", "--briefs", "--out", out], { env });
      const brief = (id) => fs.readFile(path.join(out, id, "brief.md"), "utf8");
      const tomato = await brief("tomato.2");
      assert.match(tomato, /^Draw a 24x24 pixel-art icon of a ripe tomato.*at most 3 passes/);
      assert.match(tomato, /Create a 24x24 pixel-art sprite for: tomato\.[\s\S]*Use palette preset\/profile "pico8"/);
      assert.match(await brief("walk.1"), /Author a 4-frame animation for: walk/);
      assert.match(await brief("barrel.1"), /create_stack/);
      assert.equal((await fs.readdir(out)).length, 6);
    } finally {
      await fs.rm(out, { recursive: true, force: true });
    }
  });
});
