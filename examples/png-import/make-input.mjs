// Makes input/mushroom.png: a 16x16 mushroom with the problems a PNG from elsewhere tends to have, so build.mjs has
// something to clean up: colours slightly off the palette with per-pixel noise, a soft half-transparent halo around
// the outline, and two stray pixels. Seeded, so the file is the same every run. It's committed; you only need to
// rerun this to change the input. Run from the repository root with: node examples/png-import/make-input.mjs
import * as fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";

const dir = fileURLToPath(new URL("input/", import.meta.url));

const ART = [
  "................",
  ".....OOOOOO.....",
  "...OORRRWRROO...",
  "..ORRWWRRRRRRO..",
  ".ORRRWWRRRWWRRO.",
  ".ORRRRRRRRWWRRO.",
  "ORRWRRRRRRRRRRRO",
  "ODRRRRWWRRRRRRDO",
  "ODDRRRRRRRRRRDDO",
  ".OOOOSSSSSSOOOO.",
  "....OSSSSSSO....",
  "....OSSSSSTO....",
  "....OSSSSSTO....",
  "....OSSSSTTO....",
  ".....OOOOOO.....",
  "................",
];

// Close to sweetie16, but not exact
const COLORS = {
  O: [34, 30, 50],
  R: [186, 70, 86],
  D: [100, 40, 92],
  W: [238, 236, 226],
  S: [250, 210, 128],
  T: [232, 136, 96],
};

// mulberry32
let seed = 20261219;
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const jitter = (v) => Math.max(0, Math.min(255, Math.round(v + (rand() - 0.5) * 24)));

const size = 16;
const png = new PNG({ width: size, height: size });
const put = (x, y, [r, g, b], a) => {
  const i = (y * size + x) * 4;
  png.data[i] = r;
  png.data[i + 1] = g;
  png.data[i + 2] = b;
  png.data[i + 3] = a;
};
const at = (x, y) => ART[y]?.[x] ?? ".";

for (let y = 0; y < size; y++) {
  for (let x = 0; x < size; x++) {
    const ch = at(x, y);
    if (ch !== ".") {
      put(x, y, COLORS[ch].map(jitter), 255);
      continue;
    }
    // Anti-aliasing halo: empty pixels next to the outline get a faint (or not so faint) copy of it
    const nearOutline = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ].some(([dx, dy]) => at(x + dx, y + dy) === "O");
    put(x, y, COLORS.O, nearOutline ? (rand() < 0.25 ? 170 : 60) : 0);
  }
}
// Two stray pixels, as left by a careless eraser
put(1, 13, [90, 200, 120], 255);
put(14, 12, [60, 90, 200], 255);

await fs.mkdir(dir, { recursive: true });
await fs.writeFile(`${dir}mushroom.png`, PNG.sync.write(png));

// An 8x copy for the README, since GitHub shows a 16px image tiny and blurry
const big = new PNG({ width: size * 8, height: size * 8 });
for (let y = 0; y < size * 8; y++)
  for (let x = 0; x < size * 8; x++) {
    const s = (Math.floor(y / 8) * size + Math.floor(x / 8)) * 4;
    png.data.copy(big.data, (y * size * 8 + x) * 4, s, s + 4);
  }
await fs.writeFile(`${dir}mushroom_x8.png`, PNG.sync.write(big));
console.log("Wrote input/mushroom.png and input/mushroom_x8.png");
