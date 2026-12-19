// A 9-slice UI kit drawn through Pixgen's MCP tools: a button in normal, hover and pressed states, a panel, a
// checkbox (off and on) and a slider, plus a mock options screen that uses the same styles at other sizes.
// Run from the repository root with: npm run example:ui-kit
import * as fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = fileURLToPath(new URL(".", import.meta.url));
const server = fileURLToPath(new URL("../../dist/index.js", import.meta.url));

// Sweetie 16 indices
const C = { outline: 1, red: 3, orange: 4, yellow: 5, green: 7, navy: 9, blue: 10, sky: 11, cyan: 12 };
Object.assign(C, { white: 13, light: 14, grey: 15, dark: 16 });

// Panel styles, reused for the kit and the mock screen
const BUTTON = { fill: C.blue, outline: C.outline, highlight: C.sky, shadow: C.navy, bottom: 2 };
const PRESSED = { fill: C.blue, outline: C.outline, highlight: C.navy, shadow: C.blue, bottom: 0 };
const WINDOW = { fill: C.light, outline: C.outline, highlight: C.white, shadow: C.grey, bottom: 2 };
const SLOT = { fill: C.white, outline: C.outline, highlight: C.grey, shadow: C.white, bottom: 0 };
const KNOB = { fill: C.yellow, outline: C.outline, highlight: C.white, shadow: C.orange, bottom: 1 };
const CHECK = [
  [2, 4],
  [3, 5],
  [4, 4],
  [5, 3],
  [6, 2],
];

const client = new Client({ name: "ui-kit-example", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({ command: process.execPath, args: [server, "--root", dir], stderr: "inherit" })
);

async function call(tool, args) {
  const result = await client.callTool({ name: tool, arguments: args });
  const message = result.content
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("\n");
  if (result.isError) throw new Error(`${tool}: ${message}`);
  return message;
}

/** A sprite with 9-slice insets, drawn with the given steps. */
async function element(name, width, height, slice9, steps) {
  const path = `sprites/${name}.pxdef.json`;
  const insets = slice9 ? { slice9 } : {};
  await call("create_sprite", { path, width, height, palettePreset: "sweetie16", ...insets, overwrite: true });
  await call("draw", { path, steps });
  return path;
}

try {
  await fs.mkdir(`${dir}/sprites`, { recursive: true });

  const button = await element(
    "button",
    16,
    12,
    [3, 3, 3, 4],
    [{ op: "panel", x: 0, y: 0, width: 16, height: 12, ...BUTTON }]
  );
  // Hover: the same button, one step lighter
  console.log(
    await call("export_variants", {
      path: button,
      outputDir: "out",
      variants: [
        {
          name: "button_hover",
          replaceMap: { [C.blue]: C.sky, [C.sky]: C.cyan, [C.navy]: C.blue },
          sourceDir: "sprites",
        },
      ],
    })
  );
  // Pressed: sunk 1px, with the light and shade swapped
  const pressed = await element(
    "button_pressed",
    16,
    12,
    [3, 4, 3, 3],
    [{ op: "panel", x: 0, y: 1, width: 16, height: 11, ...PRESSED }]
  );
  const panel = await element(
    "panel",
    24,
    24,
    [4, 4, 4, 5],
    [{ op: "panel", x: 0, y: 0, width: 24, height: 24, ...WINDOW }]
  );
  const boxOff = await element(
    "checkbox_off",
    9,
    9,
    [3, 3, 3, 3],
    [{ op: "panel", x: 0, y: 0, width: 9, height: 9, ...SLOT }]
  );
  const boxOn = await element(
    "checkbox_on",
    9,
    9,
    [3, 3, 3, 3],
    [
      { op: "panel", x: 0, y: 0, width: 9, height: 9, ...SLOT },
      { op: "pixels", pixels: CHECK.map(([x, y]) => [x, y, C.green]) },
    ]
  );
  const track = await element(
    "slider_track",
    16,
    5,
    [2, 2, 2, 2],
    [
      { op: "rounded_rect", x: 0, y: 0, width: 16, height: 5, radius: 1, color: C.dark },
      { op: "rounded_rect", x: 0, y: 0, width: 16, height: 5, radius: 1, color: C.outline, filled: false },
      { op: "line", x1: 1, y1: 3, x2: 14, y2: 3, color: C.grey },
    ]
  );
  const knob = await element("slider_knob", 7, 10, null, [{ op: "panel", x: 0, y: 0, width: 7, height: 10, ...KNOB }]);

  const kit = [button, "sprites/button_hover.pxdef.json", pressed, panel, boxOff, boxOn, track, knob];
  for (const path of kit) {
    const lint = await call("lint_sprite", { path });
    if (!/Status: OK/.test(lint)) console.log(lint);
  }
  console.log(await call("render_sheet", { paths: kit, outPath: "sheet.png", scale: 6, columns: 4 }));
  console.log(
    await call("export_spritesheet", { paths: kit, outputDir: "out", sheetName: "ui_kit", layout: "tight", padding: 1 })
  );

  // A mock options screen: the same styles drawn at the sizes a game would stretch them to
  const screen = "sprites/options_screen.pxdef.json";
  await call("create_sprite", { path: screen, width: 96, height: 64, palettePreset: "sweetie16", overwrite: true });
  await call("draw", {
    path: screen,
    steps: [
      { op: "rect", x: 0, y: 0, width: 96, height: 64, color: C.navy },
      { op: "panel", x: 6, y: 4, width: 84, height: 56, ...WINDOW },
      { op: "text", x: 27, y: 8, text: "OPTIONS", color: C.outline, font: "5x7" },
      { op: "line", x1: 10, y1: 17, x2: 85, y2: 17, color: C.grey },
      { op: "blit", src: boxOn, x: 12, y: 21 },
      { op: "text", x: 25, y: 23, text: "SOUND", color: C.outline },
      { op: "blit", src: boxOff, x: 12, y: 32 },
      { op: "text", x: 25, y: 34, text: "SHAKE", color: C.outline },
      { op: "text", x: 50, y: 23, text: "VOLUME", color: C.outline },
      { op: "rounded_rect", x: 50, y: 32, width: 34, height: 5, radius: 1, color: C.dark },
      { op: "rounded_rect", x: 50, y: 32, width: 34, height: 5, radius: 1, color: C.outline, filled: false },
      { op: "line", x1: 51, y1: 35, x2: 82, y2: 35, color: C.grey },
      { op: "rect", x: 51, y: 33, width: 20, height: 3, color: C.green },
      { op: "blit", src: knob, x: 68, y: 29 },
      { op: "panel", x: 14, y: 44, width: 30, height: 12, ...BUTTON },
      { op: "text", x: 24, y: 47, text: "OK", color: C.white },
      { op: "panel", x: 52, y: 45, width: 30, height: 11, ...PRESSED },
      { op: "text", x: 60, y: 48, text: "BACK", color: C.white },
    ],
  });
  console.log(await call("render_sheet", { paths: [screen], outPath: "options_screen.png", scale: 4 }));
} finally {
  await client.close();
}
