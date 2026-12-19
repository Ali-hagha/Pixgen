// Builds the sprites of a tiny Godot 4 project through Pixgen's MCP tools: an animated slime with two tagged
// animations, a spinning coin and a still chest, exported with export_to_godot.
// Run from the repository root with: npm run example:godot-demo
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = fileURLToPath(new URL(".", import.meta.url));
const server = fileURLToPath(new URL("../../dist/index.js", import.meta.url));

// Sweetie 16: 1 outline, 5 yellow, 4 orange, 6 light green, 7 green, 8 dark teal, D white, 3 red, F gray, G dark gray
const KEY = { 1: 1, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, D: 13, F: 15, G: 16 };

// Slime: two idle frames (squash and stretch) and two hop frames
const SLIME = [
  [
    "................",
    "................",
    "................",
    "................",
    "................",
    "................",
    ".....111111.....",
    "...1166666611...",
    "..176D66666671..",
    "..17DD666666671.",
    ".176D1666166671.",
    ".17661666166771.",
    ".17766666667771.",
    ".11777777777711.",
    "..111111111111..",
    "................",
  ],
  [
    "................",
    "................",
    "................",
    "................",
    "................",
    "................",
    "................",
    "....11111111....",
    "..11666666661...",
    ".176D6666666671.",
    ".17DD1666166671.",
    "1766616661667771",
    "1777666666677771",
    "1177777777777711",
    ".11111111111111.",
    "................",
  ],
  [
    "................",
    "................",
    "......1111......",
    "....11666611....",
    "...176D666671...",
    "...17DD666671...",
    "..176D1661667...",
    "..176616616671..",
    "..1776666667771.",
    "..1777777777771.",
    "...11777777711..",
    ".....1111111....",
    "................",
    "................",
    ".....GGGGGG.....",
    "................",
  ],
  [
    "................",
    "................",
    "................",
    "................",
    ".....111111.....",
    "...1166666611...",
    "..176D666666671.",
    "..17DD666666671.",
    ".176D1666166671.",
    ".17661666166771.",
    ".17766666667771.",
    "..177777777771..",
    "...1111111111...",
    "................",
    "....GGGGGGGG....",
    "................",
  ],
];

// Coin: four frames of a turn
const COIN = [
  ["..1111..", ".155551.", "15455451", "15455451", "15455451", "15455451", ".155551.", "..1111.."],
  ["...11...", "..1551..", ".154551.", ".154551.", ".154551.", ".154551.", "..1551..", "...11..."],
  ["...11...", "...11...", "...14...", "...14...", "...14...", "...14...", "...11...", "...11..."],
  ["...11...", "..1551..", ".155451.", ".155451.", ".155451.", ".155451.", "..1551..", "...11..."],
];

const CHEST = [
  "................",
  "................",
  "................",
  "..111111111111..",
  ".14444444444441.",
  ".14FFFFFFFFFF41.",
  ".14444444444441.",
  ".11111155111111.",
  ".14444155144441.",
  ".14444411444441.",
  ".14444444444441.",
  ".1FFFFFFFFFFFF1.",
  ".14444444444441.",
  ".11111111111111.",
  "................",
  "................",
];

const client = new Client({ name: "godot-demo-example", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({ command: process.execPath, args: [server, "--root", dir], stderr: "inherit" })
);

async function call(tool, args) {
  const result = await client.callTool({ name: tool, arguments: args });
  const message = result.content.find((c) => c.type === "text")?.text ?? "";
  if (result.isError) throw new Error(`${tool}: ${message}`);
  return result;
}

/** Creates an animated sprite: frame 0 from create_sprite, the rest added with edit_frames and drawn per frame. */
async function animated(file, size, frames, durationMs) {
  await call("create_sprite", { path: file, width: size, height: size, palettePreset: "sweetie16", overwrite: true });
  await call("edit_frames", { path: file, action: "add", count: frames.length - 1, durationMs });
  await call("edit_frames", { path: file, action: "timing", durationMs });
  for (const [frame, rows] of frames.entries()) {
    await call("draw", { path: file, frame, steps: [{ op: "pixmap", x: 0, y: 0, rows, key: KEY }] });
  }
}

try {
  await fs.mkdir(path.join(dir, "sprites"), { recursive: true });

  await animated("sprites/slime.pxdef.json", 16, SLIME, 160);
  await call("edit_frames", { path: "sprites/slime.pxdef.json", action: "tag", tag: { name: "idle", from: 0, to: 1 } });
  await call("edit_frames", {
    path: "sprites/slime.pxdef.json",
    action: "tag",
    tag: { name: "hop", from: 2, to: 3, direction: "pingpong" },
  });
  await call("edit_frames", { path: "sprites/slime.pxdef.json", action: "timing", frame: 2, durationMs: 240 });

  await animated("sprites/coin.pxdef.json", 8, COIN, 120);

  await call("create_sprite", {
    path: "sprites/chest.pxdef.json",
    width: 16,
    height: 16,
    palettePreset: "sweetie16",
    overwrite: true,
  });
  await call("draw", {
    path: "sprites/chest.pxdef.json",
    steps: [{ op: "pixmap", x: 0, y: 0, rows: CHEST, key: KEY }],
  });

  for (const file of ["sprites/slime.pxdef.json", "sprites/coin.pxdef.json"]) {
    const name = path.basename(file, ".pxdef.json");
    await call("preview_animation", {
      path: file,
      scale: 6,
      onionSkin: false,
      background: "#333C57",
      gifPath: `${name}.gif`,
    });
  }

  const exported = await call("export_to_godot", {
    paths: ["sprites/slime.pxdef.json", "sprites/coin.pxdef.json", "sprites/chest.pxdef.json"],
    outputDir: "art",
    sheetName: "sprites",
  });
  console.log(exported.content[0].text);
} finally {
  await client.close();
}
