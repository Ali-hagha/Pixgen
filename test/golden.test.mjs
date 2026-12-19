// Golden-image tests: rebuild every example through the MCP tools in a scratch copy of the repo and check each PNG
// and GIF is byte-for-byte the committed one, so any change to drawing, rendering or encoding shows up here.
// After an intended change, rebuild the examples (npm run example:<name>) and commit the new images. Images in an
// example's input/ folder are sources the build reads, so they're left alone.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const repo = path.resolve(".");
const IMAGE = /\.(png|gif)$/i;

async function listImages(dir, base = dir) {
  const out = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listImages(p, base)));
    else if (IMAGE.test(entry.name)) out.push(path.relative(base, p));
  }
  return out.sort();
}

const sha = async (file) =>
  createHash("sha256")
    .update(await fs.readFile(file))
    .digest("hex");

const examples = [];
for (const entry of await fs.readdir(path.join(repo, "examples"), { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const hasBuild = await fs.stat(path.join(repo, "examples", entry.name, "build.mjs")).then(
    () => true,
    () => false
  );
  if (hasBuild) examples.push(entry.name);
}

describe("Golden images: examples rebuild byte-for-byte", () => {
  it("finds the examples", () => assert.ok(examples.length >= 2, `found ${examples.join(", ")}`));

  for (const name of examples.sort()) {
    it(name, async () => {
      const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-golden-"));
      try {
        // build.mjs finds the server at ../../dist and the SDK through node_modules, so link both in
        await fs.cp(path.join(repo, "examples"), path.join(scratch, "examples"), { recursive: true });
        const linkType = process.platform === "win32" ? "junction" : "dir";
        await fs.symlink(path.join(repo, "dist"), path.join(scratch, "dist"), linkType);
        await fs.symlink(path.join(repo, "node_modules"), path.join(scratch, "node_modules"), linkType);

        const dir = path.join(scratch, "examples", name);
        // Images under input/ are sources the build reads, not outputs
        const committed = (await listImages(path.join(repo, "examples", name))).filter(
          (rel) => !rel.split(path.sep).includes("input")
        );
        assert.ok(committed.length > 0, "the example has committed images");
        for (const rel of committed) await fs.rm(path.join(dir, rel));

        await run(process.execPath, [path.join(dir, "build.mjs")], { cwd: scratch, timeout: 120_000 });

        const changed = [];
        for (const rel of committed) {
          const fresh = path.join(dir, rel);
          const exists = await fs.stat(fresh).then(
            () => true,
            () => false
          );
          if (!exists) changed.push(`${rel} (not written)`);
          else if ((await sha(fresh)) !== (await sha(path.join(repo, "examples", name, rel)))) changed.push(rel);
        }
        assert.deepEqual(changed, [], `images differ; if intended, run: npm run example:${name}`);
      } finally {
        await fs.rm(scratch, { recursive: true, force: true });
      }
    });
  }
});
