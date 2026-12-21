#!/usr/bin/env node
// Blind A/B comparison of two sets of drawings of the subjects in practice.json. Makes no API calls.
//
//   npm run bench:compare -- sheet <old results> <new results> --out <dir>
//   npm run bench:compare -- score <dir> [picks.json ...]
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { buildSheet, scoreReport } from "./blind.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const USAGE = `Usage: npm run bench:compare -- <command>

  sheet <old> <new>    Build a blind sheet from two results folders, then open its index.html
    --out <dir>          Where to write it (default bench/results/sheet-<timestamp>)
    --set <name>         practice | held-out | all (default all: whatever was drawn in both)
    --seed <n>           Rebuild the same shuffle
  score <dir> [picks]  Report wins, losses and ties (default picks: <dir>/picks.json) and write <dir>/report.md`;

const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" },
    set: { type: "string", default: "all" },
    seed: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
});
const [command, ...args] = positionals;

async function sheet([oldDir, newDir]) {
  if (!["practice", "held-out", "all"].includes(opts.set)) throw new Error(`Unknown --set ${opts.set}.`);
  const seed = opts.seed === undefined ? undefined : Number(opts.seed);
  if (seed !== undefined && !Number.isInteger(seed)) throw new Error("--seed must be a whole number.");
  const { tasks } = JSON.parse(await fs.readFile(path.join(here, "practice.json"), "utf8"));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outDir = path.resolve(opts.out ?? path.join(here, "results", `sheet-${stamp}`));
  const key = await buildSheet({
    tasks: tasks.filter((t) => opts.set === "all" || t.set === opts.set),
    oldDir: path.resolve(oldDir),
    newDir: path.resolve(newDir),
    outDir,
    seed,
  });
  for (const note of [...key.notes, ...key.skipped]) console.log(`Note: ${note}`);
  console.log(`${key.pairs.length} pair(s). Open ${path.join(outDir, "index.html")}, pick, and save picks.json there.`);
  console.log("Don't open key.json before picking: it says which side is which.");
}

async function score([dir, ...files]) {
  const read = async (f) => JSON.parse(await fs.readFile(f, "utf8"));
  const key = await read(path.join(dir, "key.json"));
  const report = scoreReport(key, await Promise.all((files.length ? files : [path.join(dir, "picks.json")]).map(read)));
  await fs.writeFile(path.join(dir, "report.md"), report);
  console.log(report);
}

try {
  if (opts.help) console.log(USAGE);
  else if (command === "sheet" && args.length === 2) await sheet(args);
  else if (command === "score" && args.length >= 1) await score(args);
  else {
    console.error(USAGE);
    process.exitCode = 1;
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
