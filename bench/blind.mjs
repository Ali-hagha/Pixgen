// Blind A/B sheets for judging art by eye: pairs the drawings in two results folders, shuffles which side is A, and
// turns the reviewer's picks back into wins and losses. bench/compare.mjs is the command line for it.
import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { PNG } from "pngjs";

import { renderAnimationGif } from "../dist/animation.js";
import { frameCount } from "../dist/doc.js";
import { scaledImage } from "../dist/render.js";
import { layout } from "../dist/review.js";
import { parseSprite } from "../dist/sprite.js";
import { renderStackTurntable } from "../dist/stack.js";

/** Why a drawing lost, one per loss. */
export const REASONS = ["silhouette", "form", "material", "readability at 1x", "colour", "consistency", "motion"];
const BACKGROUND = "#33383f";

/** Small seeded generator (mulberry32), so a sheet can be rebuilt exactly. */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(list, rand) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const exists = (p) =>
  fs.stat(p).then(
    () => true,
    () => false
  );

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * A task's drawings in one results folder, in order. Accepts what `npm run bench` writes (<id>/workspace/ or
 * <id>.<n>/workspace/), the same without workspace/, or one plain workspace with every subject in it, so drawings from
 * an ordinary agent session work too.
 */
export async function findDrawings(folder, task) {
  const names = await fs.readdir(folder);
  const number = (name) => Number(name.slice(task.id.length + 1) || 0);
  const dirs = names
    .filter((n) => n === task.id || (n.startsWith(`${task.id}.`) && /^\d+$/.test(n.slice(task.id.length + 1))))
    .sort((a, b) => number(a) - number(b));
  const out = [];
  for (const name of dirs) {
    const dir = path.join(folder, name);
    for (const root of [path.join(dir, "workspace"), dir]) {
      if (!(await exists(path.join(root, task.art.path)))) continue;
      out.push({ file: path.join(root, task.art.path), result: await readJson(path.join(dir, "result.json")) });
      break;
    }
  }
  if (out.length === 0 && (await exists(path.join(folder, task.art.path)))) {
    out.push({ file: path.join(folder, task.art.path) });
  }
  return out;
}

/** One drawing as the reviewer sees it, large and at 1x: { ext, images }, with GIFs for animations. */
async function render(task, file) {
  if (task.art.type === "stack") {
    const names = (await fs.readdir(file)).filter((n) => n.endsWith(".pxdef.json")).sort();
    const slices = await Promise.all(
      names.map(async (n) => parseSprite(await fs.readFile(path.join(file, n), "utf8"), n))
    );
    const at = (scale) => PNG.sync.read(renderStackTurntable(slices, [30, 120, 210, 300], { scale, columns: 2 }));
    return { ext: "png", images: [PNG.sync.write(layout([[at(3), at(1)]]))] };
  }
  const sprite = parseSprite(await fs.readFile(file, "utf8"), file);
  const scale = Math.max(2, Math.min(12, Math.floor(240 / Math.max(sprite.width, sprite.height))));
  if (task.art.type === "animation") {
    const frames = Array.from({ length: frameCount(sprite) }, (_, i) => i);
    const gif = (s) => renderAnimationGif(sprite, frames, { scale: s, background: BACKGROUND });
    return { ext: "gif", images: [gif(scale), gif(1)] };
  }
  const at = (s) => scaledImage(sprite, { scale: s, background: BACKGROUND });
  return { ext: "png", images: [PNG.sync.write(layout([[at(scale), at(1)]]))] };
}

const cost = (result) =>
  result && {
    turns: result.turns,
    toolCalls: result.toolCalls,
    toolErrors: result.toolErrors,
    outputTokens: result.outputTokens,
    drawCalls: result.tools?.draw ?? 0,
  };

/** Settings that should match between the two sides, or the sheet measures them instead of the tools. */
async function settingsNotes(oldDir, newDir) {
  const [a, b] = await Promise.all([oldDir, newDir].map((d) => readJson(path.join(d, "results.json"))));
  if (!a || !b) return [];
  return ["model", "effort", "tools", "passes"]
    .filter((k) => a[k] !== b[k])
    .map((k) => `${k} differs: old ${a[k]}, new ${b[k]}`);
}

/**
 * Writes a blind sheet to outDir: index.html, images/, and key.json, which says which side is which (reviewers must not
 * open it). Returns the key.
 */
export async function buildSheet({ tasks, oldDir, newDir, outDir, seed = randomBytes(4).readUInt32LE() }) {
  if (await exists(path.join(outDir, "key.json"))) throw new Error(`${outDir} already holds a sheet.`);
  const rand = random(seed);
  const found = [];
  const skipped = [];
  for (const task of tasks) {
    const [before, after] = await Promise.all([findDrawings(oldDir, task), findDrawings(newDir, task)]);
    const n = Math.min(before.length, after.length);
    if (before.length !== after.length) {
      skipped.push(`${task.id}: ${before.length} old and ${after.length} new drawing(s), ${n} paired`);
    }
    for (let i = 0; i < n; i++) found.push({ task, drawing: i + 1, old: before[i], new: after[i] });
  }
  if (found.length === 0) throw new Error("No subject was drawn in both folders.");

  await fs.mkdir(path.join(outDir, "images"), { recursive: true });
  const key = {
    id: randomBytes(6).toString("hex"),
    seed,
    old: oldDir,
    new: newDir,
    notes: await settingsNotes(oldDir, newDir),
    skipped,
    pairs: [],
  };
  const shown = [];
  for (const [i, pair] of shuffle(found, rand).entries()) {
    const number = i + 1;
    const newIs = rand() < 0.5 ? "A" : "B";
    const images = {};
    for (const side of ["A", "B"]) {
      const { ext, images: files } = await render(pair.task, (side === newIs ? pair.new : pair.old).file);
      images[side] = [];
      for (const [j, data] of files.entries()) {
        const name = `images/${String(number).padStart(2, "0")}-${side}${j ? "-1x" : ""}.${ext}`;
        await fs.writeFile(path.join(outDir, name), data);
        images[side].push(name);
      }
    }
    key.pairs.push({
      pair: number,
      task: pair.task.id,
      kind: pair.task.kind,
      drawing: pair.drawing,
      newIs,
      cost: { old: cost(pair.old.result), new: cost(pair.new.result) },
    });
    shown.push({ pair: number, subject: pair.task.prompt.split(" Use the ")[0], images });
  }
  await fs.writeFile(path.join(outDir, "key.json"), `${JSON.stringify(key, null, 2)}\n`);
  await fs.writeFile(path.join(outDir, "index.html"), sheetPage(key.id, shown));
  return key;
}

/** Checks a picks file against its sheet; throws with every problem named. */
export function checkPicks(key, picks) {
  if (picks?.sheet !== key.id) throw new Error(`These picks are for sheet ${picks?.sheet}, not ${key.id}.`);
  if (!Array.isArray(picks.picks)) throw new Error('A picks file needs a "picks" list.');
  const problems = [];
  const seen = new Set();
  for (const p of picks.picks) {
    if (!key.pairs.some((k) => k.pair === p.pair)) problems.push(`no pair ${p.pair}`);
    if (seen.has(p.pair)) problems.push(`pair ${p.pair} is picked twice`);
    seen.add(p.pair);
    if (!["A", "B", "tie"].includes(p.pick)) problems.push(`pair ${p.pair}: pick must be A, B or tie`);
    if (p.reason && !REASONS.includes(p.reason)) problems.push(`pair ${p.pair}: unknown reason "${p.reason}"`);
  }
  if (problems.length) throw new Error(`Bad picks: ${problems.join("; ")}.`);
}

/** Wins, losses and ties of the new side, overall and per kind of art, with the reasons for its losses. */
export function scorePicks(key, picks) {
  checkPicks(key, picks);
  const blank = () => ({ wins: 0, losses: 0, ties: 0 });
  const out = { ...blank(), unpicked: 0, kinds: {}, lossReasons: {}, lost: [] };
  for (const pair of key.pairs) {
    const pick = picks.picks.find((p) => p.pair === pair.pair);
    if (!pick) {
      out.unpicked++;
      continue;
    }
    const outcome = pick.pick === "tie" ? "ties" : pick.pick === pair.newIs ? "wins" : "losses";
    out.kinds[pair.kind] ??= blank();
    out.kinds[pair.kind][outcome]++;
    out[outcome]++;
    if (outcome === "losses") {
      const reason = pick.reason || "no reason given";
      out.lossReasons[reason] = (out.lossReasons[reason] ?? 0) + 1;
      out.lost.push(`${pair.task} (drawing ${pair.drawing}): ${reason}`);
    }
  }
  return out;
}

/** "70%" of the pairs that weren't ties, or "-" when every pair was. */
export function preference({ wins, losses }) {
  return wins + losses ? `${Math.round((100 * wins) / (wins + losses))}%` : "-";
}

function costTable(key) {
  const rows = key.pairs.filter((p) => p.cost.old && p.cost.new);
  if (rows.length === 0) return [];
  const mean = (side, field) => Math.round((10 * rows.reduce((n, p) => n + p.cost[side][field], 0)) / rows.length) / 10;
  const fields = { turns: "Turns", drawCalls: "Draw calls", toolCalls: "Tool calls", toolErrors: "Tool errors" };
  return [
    "## Cost per drawing (mean)",
    "",
    "| | Old | New |",
    "|---|---|---|",
    // Drawings from an ordinary session have no turn or token counts
    ...Object.entries({ ...fields, outputTokens: "Output tokens" })
      .filter(([f]) => rows.every((p) => Number.isFinite(p.cost.old[f]) && Number.isFinite(p.cost.new[f])))
      .map(([f, label]) => `| ${label} | ${mean("old", f)} | ${mean("new", f)} |`),
    "",
  ];
}

/** The report for one sheet. Each picks file is reported on its own: people and models are never added together. */
export function scoreReport(key, picksList) {
  const lines = ["# Blind comparison", "", `- Old: ${key.old}`, `- New: ${key.new}`];
  for (const n of key.notes) lines.push(`- Warning: ${n}. This compares that too, not only the tools.`);
  for (const s of key.skipped) lines.push(`- Not fully paired: ${s}`);
  lines.push("");
  for (const picks of picksList) {
    const s = scorePicks(key, picks);
    const cells = (r) => `${r.wins} / ${r.losses} / ${r.ties} | ${preference(r)}`;
    lines.push(
      `## Picks by ${picks.reviewer || "unnamed reviewer"}`,
      "",
      "| Kind | New wins / losses / ties | New preferred (ties left out) |",
      "|---|---|---|",
      ...Object.entries(s.kinds)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([kind, r]) => `| ${kind} | ${cells(r)} |`),
      `| **All** | ${cells(s)} |`,
      ""
    );
    if (s.unpicked) lines.push(`${s.unpicked} pair(s) not picked yet.`, "");
    if (s.lost.length) lines.push("New lost on:", "", ...s.lost.map((l) => `- ${l}`), "");
  }
  lines.push(...costTable(key));
  return lines.join("\n");
}

function sheetPage(id, pairs) {
  const html = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const side = (p, s) =>
    `<figure><figcaption>${s}</figcaption>${p.images[s].map((src) => `<img src="${src}" alt="Drawing ${s}">`).join("")}</figure>`;
  const choice = (p, value, label) =>
    `<label><input type="radio" name="pick-${p.pair}" value="${value}"> ${label}</label>`;
  const body = pairs
    .map(
      (p) => `<section data-pair="${p.pair}">
<h2>${p.pair}. ${html(p.subject)}</h2>
<div class="pair">${side(p, "A")}${side(p, "B")}</div>
<div class="picks">${choice(p, "A", "A is better")}${choice(p, "B", "B is better")}${choice(p, "tie", "Tie")}
<label>The other one loses on <select name="reason-${p.pair}"><option value="">(pick one)</option>${REASONS.map((r) => `<option>${r}</option>`).join("")}</select></label></div>
</section>`
    )
    .join("\n");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Blind comparison</title>
<style>
body { margin: 0 auto; max-width: 860px; padding: 16px 16px 96px; background: #15171c; color: #e6e8ec; font: 16px/1.5 system-ui, sans-serif; }
h2 { font-size: 16px; font-weight: 600; margin: 40px 0 8px; }
.pair { display: flex; flex-wrap: wrap; gap: 24px; }
figure { margin: 0; }
img { image-rendering: pixelated; vertical-align: middle; margin-right: 8px; }
.picks { display: flex; flex-wrap: wrap; gap: 8px 20px; margin-top: 12px; }
select, input, button { font: inherit; }
footer { position: fixed; inset: auto 0 0; padding: 12px 16px; background: #262a33; display: flex; flex-wrap: wrap; gap: 8px 16px; justify-content: center; align-items: center; }
</style>
</head>
<body>
<h1>Which drawing is better?</h1>
<p>Each drawing is shown large and at game size. Pick one, or a tie, and say what the other one loses on. Your picks are kept in this browser until you save them.</p>
${body}
<footer><label>Reviewer <input id="reviewer" size="14"></label><span id="count"></span><button id="save">Save picks.json</button></footer>
<script>
const sheet = ${JSON.stringify(id)};
const store = "pixgen-picks-" + sheet;
const sections = [...document.querySelectorAll("section")];
const reviewer = document.getElementById("reviewer");
const read = () => ({
  sheet,
  reviewer: reviewer.value.trim(),
  picks: sections.flatMap((s) => {
    const pick = s.querySelector("input:checked")?.value;
    if (!pick) return [];
    const reason = pick === "tie" ? "" : s.querySelector("select").value;
    return [{ pair: Number(s.dataset.pair), pick, ...(reason && { reason }) }];
  }),
});
const update = () => {
  const data = read();
  document.getElementById("count").textContent = data.picks.length + " of " + sections.length + " picked";
  try { localStorage.setItem(store, JSON.stringify(data)); } catch {}
};
try {
  const saved = JSON.parse(localStorage.getItem(store));
  reviewer.value = saved?.reviewer ?? "";
  for (const p of saved?.picks ?? []) {
    const s = document.querySelector('section[data-pair="' + p.pair + '"]');
    s.querySelector('input[value="' + p.pick + '"]').checked = true;
    s.querySelector("select").value = p.reason ?? "";
  }
} catch {}
document.addEventListener("input", update);
document.getElementById("save").onclick = () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(read(), null, 2) + "\\n"], { type: "application/json" }));
  a.download = "picks.json";
  a.click();
};
update();
</script>
</body>
</html>
`;
}
