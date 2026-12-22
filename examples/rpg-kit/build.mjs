// Builds a flat 2D RPG icon & UI kit through Pixgen's MCP tools using the built-in sweetie16 preset.
// Run from the repository root with: npm run example:rpg-kit
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = fileURLToPath(new URL(".", import.meta.url));
const server = fileURLToPath(new URL("../../dist/index.js", import.meta.url));

// Sweetie 16 legend:
//   . = 0 transparent
//   1 = #1A1C2C black (outline)   9 = #29366F dark_blue
//   2 = #5D275D purple            A = #3B5DC9 blue
//   3 = #B13E53 red               B = #41A6F6 light_blue
//   4 = #EF7D57 orange            C = #73EFF7 cyan
//   5 = #FFCD75 yellow            D = #F4F4F4 white
//   6 = #A7F070 light_green       E = #94B0C2 light_gray
//   7 = #38B764 green             F = #566C86 gray
//   8 = #257179 dark_teal         G = #333C57 dark_gray
const SPRITES = {
  sword: [
    "................",
    ".............11.",
    "............1DD1",
    "...........1DDE1",
    "..........1DDDF1",
    ".........1DDEF1.",
    "........1DDEF1..",
    ".......1DDEF1...",
    "..11..1DDEF1....",
    "..1511DDEF1.....",
    "...154DEF1......",
    "...145411.......",
    "..12314541......",
    ".1541..11.......",
    ".1421...........",
    "..11............",
  ],
  shield: [
    "................",
    "...1111111111...",
    "..1D5555555541..",
    "..15BBB55AAA41..",
    "..15BDB55ABA41..",
    "..15BBB55AAA41..",
    "..15555DD55541..",
    "..14AAA4499941..",
    "..14ABA4499A41..",
    "...14AA449941...",
    "...1499449941...",
    "....14944941....",
    ".....144441.....",
    "......1441......",
    ".......11.......",
    "................",
  ],
  potion_red: [
    "................",
    "......1111......",
    ".....154421.....",
    "......1421......",
    ".....1DEEF1.....",
    "......1EF1......",
    ".....1DEEF1.....",
    "....1D4433F1....",
    "...1DD43332F1...",
    "...1D43333221...",
    "...1D33333221...",
    "...1E33332221...",
    "...1233322221...",
    "....12222221....",
    ".....111111.....",
    "................",
  ],
  heart: [
    "................",
    "................",
    "...1111..1111...",
    "..134431133331..",
    ".13D44333333321.",
    ".14D43333333321.",
    ".13433333333321.",
    ".13333333333221.",
    "..133333333221..",
    "...1333333221...",
    "....13333221....",
    ".....133221.....",
    "......1221......",
    ".......11.......",
    "................",
    "................",
  ],
  gem: [
    "................",
    "................",
    ".....111111.....",
    "....1CDCCBB1....",
    "...1CCDCCBB91...",
    "..1CDDCCBBBB91..",
    "..1CCBCBBBB991..",
    "...1CBBBB9991...",
    "....1BBB9991....",
    ".....1B9991.....",
    "......1991......",
    ".......11.......",
    "................",
    "................",
    "................",
    "................",
  ],
  coin: [
    "................",
    ".....111111.....",
    "....155DD541....",
    "...15D5445431...",
    "..15D455554431..",
    "..15454DD54431..",
    "..15454DD54431..",
    "..15454DD54431..",
    "..15454DD54431..",
    "..154555544431..",
    "..154455444321..",
    "...1444444321...",
    "....13444321....",
    ".....111111.....",
    "................",
    "................",
  ],
  key: [
    "................",
    "................",
    "................",
    "...1111.........",
    "..1D5541........",
    ".15511541.......",
    ".151..141.......",
    ".15D11541111111.",
    "..1554445555D541",
    "...1111111141411",
    "..........14141.",
    "..........13131.",
    "...........1.1..",
    "................",
    "................",
    "................",
  ],
  chest_closed: [
    "................",
    "................",
    "...1111111111...",
    "..1D5444444441..",
    ".15442222224431.",
    ".14222222222231.",
    ".11111155111111.",
    ".1432215D122231.",
    ".14322144122231.",
    ".15422111122341.",
    ".15422222222341.",
    ".14333333333321.",
    "..111111111111..",
    "................",
    "................",
    "................",
  ],
  chest_open: [
    "................",
    "...1111111111...",
    "..1D5444444441..",
    ".15442222224431.",
    ".14221111112231.",
    ".111155DD551111.",
    ".1455DD55454431.",
    ".11111155111111.",
    ".1432215D122231.",
    ".14322144122231.",
    ".15422111122341.",
    ".15422222222341.",
    ".14333333333321.",
    "..111111111111..",
    "................",
    "................",
  ],
  slime: [
    "................",
    "................",
    "................",
    "................",
    "......1111......",
    "....11666611....",
    "...16D6666671...",
    "..16DD66666771..",
    "..166666666771..",
    ".16611666117781.",
    ".1661D6661D7781.",
    ".17666666677881.",
    ".17777777788881.",
    "..188888888881..",
    "...1111111111...",
    "................",
  ],
};

// Legend mapping characters in SPRITES to Sweetie 16 palette indices (0 = transparent).
const LEGEND = {
  1: 1,
  2: 2,
  3: 3,
  4: 4,
  5: 5,
  6: 6,
  7: 7,
  8: 8,
  9: 9,
  A: 10,
  B: 11,
  C: 12,
  D: 13,
  E: 14,
  F: 15,
  G: 16,
};

const client = new Client({ name: "rpg-kit-example", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({ command: process.execPath, args: [server, "--root", dir], stderr: "inherit" })
);

async function call(tool, args) {
  const result = await client.callTool({ name: tool, arguments: args });
  const message = result.content.find((c) => c.type === "text")?.text ?? "";
  if (result.isError) throw new Error(`${tool}: ${message}`);
  return result;
}

try {
  await fs.mkdir(path.join(dir, "sprites"), { recursive: true });

  for (const [name, rows] of Object.entries(SPRITES)) {
    const file = `sprites/${name}.pxdef.json`;
    await call("create_sprite", {
      path: file,
      width: 16,
      height: 16,
      palettePreset: "sweetie16",
      overwrite: true,
    });
    await call("draw", {
      path: file,
      steps: [{ op: "pixmap", x: 0, y: 0, rows, key: LEGEND }],
    });
    const lint = await call("lint_sprite", { path: file });
    console.log(lint.content.find((c) => c.type === "text")?.text);
  }

  // Generate mana (blue) and stamina (green) potion variants from potion_red
  const varResult = await call("export_variants", {
    path: "sprites/potion_red.pxdef.json",
    outputDir: "out",
    variants: [
      {
        name: "potion_blue",
        replaceMap: { 4: 12, 3: 11, 2: 10 },
        sourceDir: "sprites",
      },
      {
        name: "potion_green",
        replaceMap: { 4: 6, 3: 7, 2: 8 },
        sourceDir: "sprites",
      },
    ],
  });
  console.log(varResult.content.find((c) => c.type === "text")?.text);

  // Build a 9-slice RPG dialog panel (24x24, slice9: [5, 5, 5, 5])
  const panelFile = "sprites/ui_panel.pxdef.json";
  await call("create_sprite", {
    path: panelFile,
    width: 24,
    height: 24,
    palettePreset: "sweetie16",
    slice9: [5, 5, 5, 5],
    overwrite: true,
  });
  await call("draw", {
    path: panelFile,
    steps: [
      {
        op: "panel",
        x: 0,
        y: 0,
        width: 24,
        height: 24,
        fill: 9,
        outline: 1,
        highlight: 11,
        shadow: 16,
        bottom: 2,
        cut: 1,
      },
      {
        op: "rounded_rect",
        x: 2,
        y: 2,
        width: 20,
        height: 20,
        radius: 1,
        color: 5,
        filled: false,
      },
      {
        op: "pixels",
        pixels: [
          [2, 2, 13],
          [21, 2, 4],
          [2, 21, 4],
          [21, 21, 4],
          [3, 3, 1],
          [20, 3, 1],
          [3, 20, 1],
          [20, 20, 1],
        ],
      },
    ],
  });

  // Save zoomed 9-slice preview with guide lines
  const panelPreview = await call("preview", {
    path: panelFile,
    scale: 8,
    grid: true,
    background: "#222633",
    showSlice9: true,
  });
  const panelImg = panelPreview.content.find((c) => c.type === "image");
  await fs.writeFile(path.join(dir, "ui_panel.png"), Buffer.from(panelImg.data, "base64"));

  // Order the 12 icons neatly into a 6x2 contact sheet
  const sheetOrder = [
    "sprites/sword.pxdef.json",
    "sprites/shield.pxdef.json",
    "sprites/potion_red.pxdef.json",
    "sprites/potion_blue.pxdef.json",
    "sprites/potion_green.pxdef.json",
    "sprites/heart.pxdef.json",
    "sprites/gem.pxdef.json",
    "sprites/coin.pxdef.json",
    "sprites/key.pxdef.json",
    "sprites/chest_closed.pxdef.json",
    "sprites/chest_open.pxdef.json",
    "sprites/slime.pxdef.json",
  ];

  const sheetRes = await call("render_sheet", {
    paths: sheetOrder,
    columns: 6,
    scale: 6,
    background: "#2B3040",
    outPath: "sheet.png",
  });
  console.log(sheetRes.content.find((c) => c.type === "text")?.text);

  // Export a production-ready 1x spritesheet with Aseprite JSON metadata (works in Godot, Unity, Phaser, etc.)
  const expRes = await call("export_spritesheet", {
    paths: [...sheetOrder, panelFile],
    outputDir: "out",
    sheetName: "rpg_kit",
    layout: "tight",
    padding: 1,
    extrude: 1,
    format: "aseprite-array",
    animations: [{ name: "chest", frames: ["chest_closed", "chest_open"], fps: 2, loop: true }],
  });
  console.log(expRes.content.find((c) => c.type === "text")?.text);
} finally {
  await client.close();
}
