// The loop an agent runs with Pixgen, as a GIF made from the real tool calls: create a sprite, draw it, look at the
// preview, fix what looks wrong, export. Each stage is saved, scaled 2x and stamped into one frame of an animated
// sprite with a caption drawn by the text step; preview_animation then writes the GIF.
// Run from the repository root with: npm run example:agent-loop
import * as fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = fileURLToPath(new URL(".", import.meta.url));
const server = fileURLToPath(new URL("../../dist/index.js", import.meta.url));

// Sweetie 16: 1 outline, 2 purple, 3 red, 4 orange, 5 yellow, 13 white, 14 light grey, 15 grey, 16 dark grey
const KEY = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, D: 13, E: 14 };

// First attempt: the right shape, but flat and without an outline
const FLAT = [
  "................",
  "................",
  ".......44.......",
  "................",
  ".......EE.......",
  ".......EE.......",
  "......E33E......",
  ".....E3333E.....",
  "....33333333....",
  "....33333333....",
  "....33333333....",
  "....33333333....",
  "....33333333....",
  ".....333333.....",
  "................",
  "................",
];

// After the preview: outline, cork, glass rim, a highlight and a shadow side
const FIXED = [
  "................",
  "......1111......",
  "......1441......",
  "......1111......",
  "......1EE1......",
  "......1EE1......",
  ".....1E33E1.....",
  "....1E3333E1....",
  "...1D33333321...",
  "...1D35333321...",
  "...1D33333321...",
  "...1333333221...",
  "...1233332221...",
  "....12222221....",
  ".....111111.....",
  "................",
];

const STAGES = [
  { caption: "1 CREATE_SPRITE", ms: 900 },
  { caption: "2 DRAW", ms: 900 },
  { caption: "3 PREVIEW: FLAT", ms: 1300 },
  { caption: "4 DRAW: FIX IT", ms: 900 },
  { caption: "5 EXPORT_PNG", ms: 1800 },
];

const client = new Client({ name: "agent-loop-example", version: "1.0.0" });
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

/** Saves the potion as it is now, scaled 2x, for one frame of the GIF. */
async function snapshot(stage) {
  const file = `sprites/stage_${stage}.pxdef.json`;
  await call("clone_sprite", { src: POTION, dest: file, overwrite: true });
  await call("transform_sprite", { path: file, scale: 2 });
  return file;
}

try {
  await fs.mkdir(`${dir}/sprites`, { recursive: true });
  const snaps = [];

  // 1. create_sprite
  await call("create_sprite", { path: POTION, width: 16, height: 16, palettePreset: "sweetie16", overwrite: true });
  snaps.push(await snapshot(1));

  // 2. draw
  await call("draw", { path: POTION, steps: [{ op: "pixmap", rows: FLAT, key: KEY }] });
  snaps.push(await snapshot(2));

  // 3. preview: the agent looks, and lint backs up what it sees
  await call("preview", { path: POTION, scale: 8 });
  console.log(await call("lint_sprite", { path: POTION }));
  snaps.push(snaps[1]);

  // 4. draw again to fix it
  await call("draw", {
    path: POTION,
    steps: [{ op: "clear" }, { op: "pixmap", rows: FIXED, key: KEY }],
  });
  snaps.push(await snapshot(4));

  // 5. export
  console.log(await call("export_png", { path: POTION, outputDir: "out" }));
  snaps.push(snaps[3]);

  // The GIF: one frame per stage, caption on top, the sprite on a checkerboard
  const LOOP = "sprites/loop.pxdef.json";
  await call("create_sprite", { path: LOOP, width: 64, height: 44, palettePreset: "sweetie16", overwrite: true });
  await call("edit_frames", { path: LOOP, action: "add", count: STAGES.length - 1 });
  for (const [frame, stage] of STAGES.entries()) {
    await call("edit_frames", { path: LOOP, action: "timing", frame, durationMs: stage.ms });
    await call("draw", {
      path: LOOP,
      frame,
      steps: [
        { op: "rect", x: 0, y: 0, width: 64, height: 44, color: 16 },
        { op: "rect", x: 0, y: 0, width: 64, height: 7, color: 1 },
        { op: "text", x: 2, y: 1, text: stage.caption, color: frame === 2 ? 5 : 13 },
        { op: "dither", x: 16, y: 10, width: 32, height: 32, colorA: 16, colorB: 15, pattern: "checker" },
        { op: "blit", src: snaps[frame], x: 16, y: 10 },
      ],
    });
  }
  console.log(await call("preview_animation", { path: LOOP, scale: 4, onionSkin: false, gifPath: "agent_loop.gif" }));
} finally {
  await client.close();
}
