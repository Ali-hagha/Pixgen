// A 4-frame walk cycle drawn through Pixgen's MCP tools, on two layers: the body (which bobs up on the passing
// frames) and the legs. Tagged "walk", previewed as a GIF and exported as an Aseprite-format sheet.
// Run from the repository root with: npm run example:walk-cycle
import * as fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = fileURLToPath(new URL(".", import.meta.url));
const server = fileURLToPath(new URL("../../dist/index.js", import.meta.url));

// Sweetie 16: 1 outline, 2 purple (hair), 4 orange (skin shadow), 5 yellow (skin), 9 navy, A blue (shirt),
// F grey (far leg), G dark grey (near leg)
const KEY = { 1: 1, 2: 2, 4: 4, 5: 5, 9: 9, A: 10, F: 15, G: 16 };

const HEAD = [
  ".....11111......",
  "....1222221.....",
  "...122222221....",
  "...122255551....",
  "...122551551....",
  "...122555541....",
  "....11555511....",
];

// Torso with arms swinging (contact) or hanging (passing)
const TORSO_SWING = ["....1AAAAA1.....", "...19AAAAAA1....", "..151AAAAA151...", "....1AAAAA1....."];
const TORSO_HANG = ["....1AAAAA1.....", "....1AA9AA1.....", "....1AA9AA1.....", "....1AA5AA1....."];

// Legs, 4 rows: striding (contact) or crossing (passing). The near leg is dark, the far leg grey.
const LEGS_STRIDE_A = ["....1GGGFF1.....", "...1GG11FF1.....", "..1GG1...1FF1...", "..111.....111..."];
const LEGS_STRIDE_B = ["....1FFFGG1.....", "...1FF11GG1.....", "..1FF1...1GG1...", "..111.....111..."];
const LEGS_PASS_A = ["....1GGGFF1.....", ".....1GGF1......", "....1FF1G1......", "....11.111......"];
const LEGS_PASS_B = ["....1FFFGG1.....", ".....1FFG1......", "....1GG1F1......", "....11.111......"];

// Frame: body rows, body top, legs rows. Passing frames sit 1px higher.
const FRAMES = [
  { body: [...HEAD, ...TORSO_SWING], y: 1, legs: LEGS_STRIDE_A },
  { body: [...HEAD, ...TORSO_HANG], y: 0, legs: LEGS_PASS_A },
  { body: [...HEAD, ...TORSO_SWING], y: 1, legs: LEGS_STRIDE_B },
  { body: [...HEAD, ...TORSO_HANG], y: 0, legs: LEGS_PASS_B },
];

for (const f of FRAMES)
  for (const row of [...f.body, ...f.legs]) if (row.length !== 16) throw new Error(`Row "${row}" isn't 16 wide`);

const client = new Client({ name: "walk-cycle-example", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({ command: process.execPath, args: [server, "--root", dir], stderr: "inherit" })
);

async function call(tool, args) {
  const result = await client.callTool({ name: tool, arguments: args });
  const message = result.content.find((c) => c.type === "text")?.text ?? "";
  if (result.isError) throw new Error(`${tool}: ${message}`);
  return message;
}

const HERO = "sprites/hero.pxdef.json";

try {
  await fs.mkdir(`${dir}/sprites`, { recursive: true });
  await call("create_sprite", { path: HERO, width: 16, height: 16, palettePreset: "sweetie16", overwrite: true });
  await call("edit_layers", { path: HERO, action: "rename", layer: 0, name: "legs" });
  await call("edit_layers", { path: HERO, action: "add", name: "body" });
  await call("edit_frames", { path: HERO, action: "add", count: FRAMES.length - 1 });
  await call("edit_frames", { path: HERO, action: "timing", durationMs: 140 });

  for (const [frame, f] of FRAMES.entries()) {
    await call("draw", { path: HERO, frame, layer: 0, steps: [{ op: "pixmap", y: f.y + 11, rows: f.legs, key: KEY }] });
    await call("draw", { path: HERO, frame, layer: 1, steps: [{ op: "pixmap", y: f.y, rows: f.body, key: KEY }] });
  }
  await call("edit_frames", { path: HERO, action: "tag", tag: { name: "walk" } });
  console.log(await call("lint_sprite", { path: HERO }));

  console.log(
    await call("preview_animation", {
      path: HERO,
      scale: 8,
      onionSkin: false,
      background: "#94B0C2",
      gifPath: "walk.gif",
    })
  );
  console.log(
    await call("export_spritesheet", {
      paths: [HERO],
      outputDir: "out",
      sheetName: "hero",
      format: "aseprite-hash",
      padding: 1,
    })
  );
  console.log(await call("export_aseprite", { path: HERO, outPath: "out/hero.aseprite" }));
} finally {
  await client.close();
}
