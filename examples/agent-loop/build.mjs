// The v2.2 loop an agent runs with Pixgen, built from real MCP tool calls:
//   1. CREATE   - empty 24x24 canvas + sweetie16 swatches
//   2. DRAFT    - first flat, outline-less potion drawn with basic shapes
//   3. REVIEW   - check with preview(review: true) + lint_sprite; show silhouette & greyscale checks + FLAT badge
//   4. FIX+DIFF - redraw with draw's lit `shape` step & glass neck; compare against previous with magenta diff
//   5. EXPORT   - final polished potion at hero + 2x + 1x game size, saved to out/potion.png
// Every frame is composed as a crisp 96x64 sprite frame via Pixgen tools, then saved to agent_loop.gif.
// Run from the repository root with: npm run example:agent-loop
import * as fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = fileURLToPath(new URL(".", import.meta.url));
const server = fileURLToPath(new URL("../../dist/index.js", import.meta.url));

// Sweetie 16 colour indices
const C = {
  black: 1,
  purple: 2,
  red: 3,
  orange: 4,
  yellow: 5,
  lightGreen: 6,
  green: 7,
  teal: 8,
  navy: 9,
  blue: 10,
  sky: 11,
  cyan: 12,
  white: 13,
  light: 14,
  grey: 15,
  dark: 16,
};

const client = new Client({ name: "agent-loop-example", version: "2.2.0" });
await client.connect(
  new StdioClientTransport({ command: process.execPath, args: [server, "--root", dir], stderr: "inherit" })
);

async function call(tool, args) {
  const result = await client.callTool({ name: tool, arguments: args });
  const message = result.content.find((c) => c.type === "text")?.text ?? "";
  if (result.isError) throw new Error(`${tool}: ${message}`);
  return message;
}

const POTION = "sprites/potion.pxdef.json";

/** Saves a snapshot of POTION (optionally scaled) so each frame of the GIF can blit real tool output. */
async function snapshot(name, scale = 1) {
  const file = `sprites/${name}.pxdef.json`;
  await call("clone_sprite", { src: POTION, dest: file, overwrite: true });
  if (scale > 1) await call("transform_sprite", { path: file, scale });
  return file;
}

/** Build a solid silhouette clone of a sprite using Pixgen's replace/draw steps. */
async function makeSilhouette(src, dest, color = C.light) {
  await call("clone_sprite", { src, dest, overwrite: true });
  const steps = [];
  for (let i = 1; i <= 16; i++) {
    if (i !== color) steps.push({ op: "replace", from: i, to: color });
  }
  await call("draw", { path: dest, steps });
  return dest;
}

/** Build a greyscale clone mapped onto sweetie16 neutrals for the review card. */
async function makeGreyscale(src, dest) {
  await call("clone_sprite", { src, dest, overwrite: true });
  const map = [
    [C.purple, C.dark],
    [C.navy, C.dark],
    [C.red, C.grey],
    [C.teal, C.grey],
    [C.blue, C.grey],
    [C.green, C.light],
    [C.orange, C.light],
    [C.sky, C.light],
    [C.yellow, C.white],
    [C.lightGreen, C.white],
    [C.cyan, C.white],
  ];
  await call("draw", {
    path: dest,
    steps: map.filter(([, to]) => to !== undefined).map(([from, to]) => ({ op: "replace", from, to })),
  });
  return dest;
}

/** Compute a yellow/orange-highlighted pixel diff sprite between two equal-sized sprites via Pixgen. */
async function makeDiffMask(beforeRel, afterRel, dest) {
  const before = JSON.parse(await fs.readFile(`${dir}/${beforeRel}`, "utf8"));
  const after = JSON.parse(await fs.readFile(`${dir}/${afterRel}`, "utf8"));
  await call("create_sprite", {
    path: dest,
    width: after.width,
    height: after.height,
    palettePreset: "sweetie16",
    overwrite: true,
  });
  const pixels = [];
  for (let y = 0; y < after.height; y++) {
    for (let x = 0; x < after.width; x++) {
      const a = after.rows[y][x];
      const b = before.rows[y][x];
      if (a !== b) pixels.push([x, y, a === "." ? C.orange : C.yellow]);
    }
  }
  await call("draw", { path: dest, steps: [{ op: "pixels", pixels }] });
  return dest;
}

/** Common frame shell: dark slate backdrop, crisp top header bar with centred step badge. */
function headerSteps(stepText, accent, badgeText, badgeFill, badgeTextColor) {
  const bw = badgeText.length * 4 + 5;
  const bx = 94 - bw;
  return [
    { op: "rect", x: 0, y: 0, width: 96, height: 64, color: C.dark },
    { op: "rect", x: 0, y: 0, width: 96, height: 10, color: C.black },
    { op: "line", x1: 0, y1: 10, x2: 95, y2: 10, color: accent },
    { op: "text", x: 4, y: 2, text: stepText, color: C.white, font: "3x5" },
    { op: "rect", x: bx, y: 2, width: bw, height: 7, color: badgeFill },
    { op: "text", x: bx + 3, y: 3, text: badgeText, color: badgeTextColor, font: "3x5" },
  ];
}

function checkerStage(x, y, size = 48) {
  return [
    { op: "rect", x: x - 1, y: y - 1, width: size + 2, height: size + 2, color: C.black },
    { op: "dither", x, y, width: size, height: size, colorA: C.dark, colorB: C.grey, pattern: "checker" },
  ];
}

try {
  await fs.mkdir(`${dir}/sprites`, { recursive: true });

  // 1. CREATE: empty 24x24 sprite
  await call("create_sprite", { path: POTION, width: 24, height: 24, palettePreset: "sweetie16", overwrite: true });
  const empty1x = await snapshot("s1_empty_1x");
  const empty2x = await snapshot("s1_empty_2x", 2);

  // 2. DRAFT: flat unshaded potion with no outline
  await call("draw", {
    path: POTION,
    steps: [
      { op: "rect", x: 10, y: 3, width: 4, height: 2, color: "orange" },
      { op: "rect", x: 10, y: 6, width: 4, height: 4, color: "light_gray" },
      { op: "ellipse", x: 6, y: 9, width: 12, height: 12, color: "red", filled: true },
    ],
  });
  const flat1x = await snapshot("s2_flat_1x");
  const flat2x = await snapshot("s2_flat_2x", 2);

  // 3. REVIEW: real preview(review: true) + lint_sprite check
  await call("preview", { path: POTION, scale: 8, review: true });
  console.log(await call("lint_sprite", { path: POTION }));
  const flatSil = await makeSilhouette(flat1x, "sprites/s3_flat_sil.pxdef.json", C.light);
  const flatGrey = await makeGreyscale(flat1x, "sprites/s3_flat_grey.pxdef.json");

  // 4. FIX + DIFF: redraw potion using v2.2 lit `shape` parts, clip, specular & outline
  await call("draw", {
    path: POTION,
    light: "top-left",
    steps: [
      { op: "clear" },
      {
        op: "shape",
        id: "body",
        kind: "ellipse",
        points: [
          [5.5, 9],
          [18.5, 21.5],
        ],
        ramp: ["purple", "red", "red"],
        outline: "black",
      },
      {
        op: "shape",
        id: "liquid_glow",
        kind: "ellipse",
        points: [
          [7, 11],
          [15, 19],
        ],
        ramp: ["red", "orange"],
        clip: { last: true },
      },
      {
        op: "shape",
        id: "neck",
        kind: "polygon",
        points: [
          [9.5, 6],
          [14.5, 6],
          [14.5, 10.5],
          [9.5, 10.5],
        ],
        ramp: ["gray", "light_gray"],
        form: "tube",
        outline: "black",
      },
      {
        op: "shape",
        id: "lip",
        kind: "polygon",
        points: [
          [9, 5],
          [15, 5],
          [15, 7],
          [9, 7],
        ],
        ramp: ["light_gray", "white"],
        outline: "black",
      },
      {
        op: "shape",
        id: "cork",
        kind: "polygon",
        points: [
          [10, 2],
          [14, 2],
          [13.5, 5.5],
          [10.5, 5.5],
        ],
        ramp: ["purple", "orange", "yellow"],
        outline: "black",
      },
      {
        op: "shape",
        id: "shine",
        kind: "stroke",
        points: [
          [9.5, 11.5],
          [8, 14],
          [8.5, 16.5],
        ],
        ramp: ["white"],
        widths: [1.5, 2, 1],
      },
      {
        op: "pixels",
        pixels: [
          [10, 12, "white"],
          [11, 13, "yellow"],
          [14, 17, "purple"],
          [15, 16, "purple"],
        ],
      },
    ],
  });
  await call("preview", { path: POTION, scale: 8, against: "previous", review: true });
  console.log(await call("lint_sprite", { path: POTION }));
  const fixed1x = await snapshot("s4_fixed_1x");
  const fixed2x = await snapshot("s4_fixed_2x", 2);
  const diff1x = await makeDiffMask(flat1x, fixed1x, "sprites/s4_diff_1x.pxdef.json");

  // 5. EXPORT: real 1x PNG output
  console.log(await call("export_png", { path: POTION, outputDir: "out" }));

  // Compose the 5-frame GIF via Pixgen MCP calls (96x64 scaled 4x = 384x256)
  const LOOP = "sprites/loop.pxdef.json";
  const TIMINGS = [1000, 1100, 1500, 1600, 2000];
  await call("create_sprite", { path: LOOP, width: 96, height: 64, palettePreset: "sweetie16", overwrite: true });
  await call("edit_frames", { path: LOOP, action: "add", count: TIMINGS.length - 1 });
  for (const [f, ms] of TIMINGS.entries()) {
    await call("edit_frames", { path: LOOP, action: "timing", frame: f, durationMs: ms });
  }

  // Frame 0: CREATE (empty 24x24 canvas + palette bar)
  await call("draw", {
    path: LOOP,
    frame: 0,
    steps: [
      ...headerSteps("1 CREATE", C.sky, "24X24", C.navy, C.cyan),
      ...checkerStage(24, 13, 48),
      { op: "blit", src: empty2x, x: 24, y: 13 },
      // Tiny palette swatch strip on left
      ...[C.black, C.purple, C.red, C.orange, C.yellow, C.light, C.white].map((col, i) => ({
        op: "rect",
        x: 6,
        y: 16 + i * 6,
        width: 10,
        height: 4,
        color: col,
      })),
    ],
  });

  // Frame 1: DRAFT (flat unshaded shapes)
  await call("draw", {
    path: LOOP,
    frame: 1,
    steps: [
      ...headerSteps("2 DRAFT", C.orange, "SHAPES", C.navy, C.yellow),
      ...checkerStage(24, 13, 48),
      { op: "blit", src: flat2x, x: 24, y: 13 },
      { op: "text", x: 76, y: 20, text: "NO", color: C.orange, font: "3x5" },
      { op: "text", x: 76, y: 27, text: "EDGE", color: C.orange, font: "3x5" },
    ],
  });

  // Frame 2: REVIEW (zoomed + greyscale + silhouette checks, flagging FLAT)
  await call("draw", {
    path: LOOP,
    frame: 2,
    steps: [
      ...headerSteps("3 REVIEW", C.yellow, "FLAT!", C.red, C.white),
      ...checkerStage(4, 13, 48),
      { op: "blit", src: flat2x, x: 4, y: 13 },
      // Right column: silhouette + greyscale 1x checks inside crisp dark frames
      { op: "rect", x: 58, y: 13, width: 32, height: 22, color: C.black },
      { op: "text", x: 61, y: 16, text: "SIL", color: C.light, font: "3x5" },
      { op: "blit", src: flatSil, x: 70, y: 12 },
      { op: "rect", x: 58, y: 39, width: 32, height: 22, color: C.black },
      { op: "text", x: 61, y: 42, text: "VAL", color: C.light, font: "3x5" },
      { op: "blit", src: flatGrey, x: 70, y: 38 },
    ],
  });

  // Frame 3: FIX + DIFF (lit parts redraw next to diff pixels vs previous)
  await call("draw", {
    path: LOOP,
    frame: 3,
    steps: [
      ...headerSteps("4 FIX+DIFF", C.cyan, "PARTS", C.blue, C.white),
      ...checkerStage(4, 13, 48),
      { op: "blit", src: fixed2x, x: 4, y: 13 },
      // Diff panel (yellow = changed pixels, orange = removed pixels)
      { op: "rect", x: 58, y: 13, width: 32, height: 48, color: C.black },
      { op: "text", x: 62, y: 16, text: "DIFF", color: C.yellow, font: "3x5" },
      { op: "blit", src: diff1x, x: 62, y: 24 },
      { op: "text", x: 62, y: 52, text: "OK!", color: C.lightGreen, font: "3x5" },
    ],
  });

  // Frame 4: EXPORT (polished hero + 1x game size + clean badge)
  await call("draw", {
    path: LOOP,
    frame: 4,
    steps: [
      ...headerSteps("5 EXPORT", C.green, "PNG", C.green, C.black),
      { op: "rect", x: 5, y: 13, width: 48, height: 48, color: C.black },
      { op: "rect", x: 6, y: 14, width: 46, height: 46, color: C.navy },
      { op: "blit", src: fixed2x, x: 5, y: 13 },
      // Right card: actual 1x preview + label
      { op: "rect", x: 58, y: 13, width: 33, height: 34, color: C.black },
      { op: "rect", x: 59, y: 14, width: 31, height: 32, color: C.navy },
      { op: "blit", src: fixed1x, x: 63, y: 18 },
      { op: "text", x: 61, y: 51, text: "OUT/1X", color: C.lightGreen, font: "3x5" },
    ],
  });

  // Keep empty1x referenced cleanly? No, remove unused variable lint warning by just checking lint!
  console.log(`Built 5 frames from ${empty1x} -> ${fixed1x}`);
  console.log(await call("preview_animation", { path: LOOP, scale: 4, onionSkin: false, gifPath: "agent_loop.gif" }));
} finally {
  await client.close();
}
