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
const C = { outline: 1, purple: 2, red: 3, orange: 4, yellow: 5, lime: 6, green: 7, teal: 8 };
Object.assign(C, { navy: 9, blue: 10, sky: 11, cyan: 12, white: 13, light: 14, grey: 15, dark: 16 });

// Panel styles, reused for the kit and the mock screen
const BUTTON = { fill: C.blue, outline: C.outline, highlight: C.sky, shadow: C.navy, bottom: 2 };
const SECONDARY = { fill: C.grey, outline: C.outline, highlight: C.light, shadow: C.dark, bottom: 2 };
const PRESSED = { fill: C.blue, outline: C.outline, highlight: C.navy, shadow: C.blue, bottom: 0 };
const WINDOW = { fill: C.light, outline: C.outline, highlight: C.white, shadow: C.grey, bottom: 3 };
const HEADER = { fill: C.dark, outline: C.outline, highlight: C.grey, shadow: C.outline, bottom: 0 };
const SLOT = { fill: C.white, outline: C.outline, highlight: C.light, shadow: C.grey, bottom: 0 };
const KNOB = { fill: C.yellow, outline: C.outline, highlight: C.white, shadow: C.orange, bottom: 2 };

// Bold 2px-thick checkmark for the 11x11 checked checkbox (bright lime highlight + crisp green + teal shadow)
const CHECK_PIXELS = [
  [2, 5, C.green],
  [2, 6, C.teal],
  [3, 6, C.green],
  [3, 7, C.teal],
  [4, 7, C.green],
  [4, 8, C.teal],
  [5, 6, C.lime],
  [5, 7, C.green],
  [6, 5, C.lime],
  [6, 6, C.green],
  [7, 4, C.lime],
  [7, 5, C.green],
  [8, 3, C.lime],
  [8, 4, C.green],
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
    11,
    11,
    [3, 3, 3, 3],
    [{ op: "panel", x: 0, y: 0, width: 11, height: 11, ...SLOT }]
  );
  const boxOn = await element(
    "checkbox_on",
    11,
    11,
    [3, 3, 3, 3],
    [
      { op: "panel", x: 0, y: 0, width: 11, height: 11, ...SLOT },
      { op: "pixels", pixels: CHECK_PIXELS },
    ]
  );
  const track = await element(
    "slider_track",
    20,
    6,
    [2, 2, 2, 2],
    [
      { op: "rounded_rect", x: 0, y: 0, width: 20, height: 6, radius: 1, color: C.dark },
      { op: "rounded_rect", x: 0, y: 0, width: 20, height: 6, radius: 1, color: C.outline, filled: false },
      { op: "line", x1: 1, y1: 1, x2: 18, y2: 1, color: C.outline },
      { op: "line", x1: 1, y1: 4, x2: 18, y2: 4, color: C.grey },
    ]
  );
  const knob = await element("slider_knob", 8, 12, null, [
    { op: "panel", x: 0, y: 0, width: 8, height: 12, ...KNOB },
    // Tactile grip grooves (1px apart)
    { op: "line", x1: 2, y1: 4, x2: 2, y2: 7, color: C.orange },
    { op: "line", x1: 4, y1: 4, x2: 4, y2: 7, color: C.orange },
  ]);

  const kit = [button, "sprites/button_hover.pxdef.json", pressed, panel, boxOff, boxOn, track, knob];
  for (const path of kit) {
    const lint = await call("lint_sprite", { path });
    if (!/Status: OK/.test(lint)) console.log(lint);
  }
  console.log(await call("render_sheet", { paths: kit, outPath: "sheet.png", scale: 6, columns: 4 }));
  console.log(
    await call("export_spritesheet", { paths: kit, outputDir: "out", sheetName: "ui_kit", layout: "tight", padding: 1 })
  );

  // A mock options screen using crisp 5x7 typography and the same 9-slice styles stretched to real sizes
  const screen = "sprites/options_screen.pxdef.json";
  await call("create_sprite", { path: screen, width: 128, height: 84, palettePreset: "sweetie16", overwrite: true });
  await call("draw", {
    path: screen,
    steps: [
      // Subtle dithered backdrop
      { op: "gradient", x: 0, y: 0, width: 128, height: 84, colors: [C.navy, C.outline], direction: "down" },
      // Drop shadow + window frame
      { op: "rounded_rect", x: 7, y: 6, width: 116, height: 73, radius: 2, color: C.outline },
      { op: "panel", x: 5, y: 4, width: 118, height: 73, ...WINDOW },
      // Dark inset title bar with golden accent underline
      { op: "panel", x: 9, y: 8, width: 110, height: 14, ...HEADER },
      { op: "text", x: 43, y: 11, text: "OPTIONS", color: C.white, font: "5x7" },
      { op: "line", x1: 10, y1: 21, x2: 117, y2: 21, color: C.yellow },
      // Subtle inner card well
      { op: "rounded_rect", x: 10, y: 25, width: 108, height: 29, radius: 1, color: C.white },
      { op: "rounded_rect", x: 10, y: 25, width: 108, height: 29, radius: 1, color: C.grey, filled: false },
      { op: "line", x1: 66, y1: 29, x2: 66, y2: 50, color: C.light },
      // Left column: crisp checkboxes + 5x7 labels
      { op: "blit", src: boxOn, x: 14, y: 28 },
      { op: "text", x: 29, y: 30, text: "SOUND", color: C.outline, font: "5x7" },
      { op: "blit", src: boxOff, x: 14, y: 41 },
      { op: "text", x: 29, y: 43, text: "SHAKE", color: C.outline, font: "5x7" },
      // Right column: volume label + percentage + slider with glossy fill
      { op: "text", x: 71, y: 29, text: "VOL", color: C.outline, font: "5x7" },
      { op: "text", x: 99, y: 31, text: "75%", color: C.blue, font: "3x5" },
      { op: "rounded_rect", x: 71, y: 43, width: 42, height: 6, radius: 1, color: C.dark },
      { op: "rounded_rect", x: 71, y: 43, width: 42, height: 6, radius: 1, color: C.outline, filled: false },
      { op: "rect", x: 72, y: 44, width: 29, height: 4, color: C.green },
      { op: "line", x1: 72, y1: 44, x2: 100, y2: 44, color: C.lime },
      { op: "line", x1: 72, y1: 47, x2: 100, y2: 47, color: C.teal },
      { op: "blit", src: knob, x: 98, y: 40 },
      // Bottom buttons: primary OK (normal) + secondary BACK
      { op: "panel", x: 18, y: 58, width: 40, height: 14, ...BUTTON },
      { op: "text", x: 33, y: 60, text: "OK", color: C.white, font: "5x7" },
      { op: "panel", x: 70, y: 58, width: 40, height: 14, ...SECONDARY },
      { op: "text", x: 79, y: 60, text: "BACK", color: C.white, font: "5x7" },
    ],
  });
  console.log(await call("render_sheet", { paths: [screen], outPath: "options_screen.png", scale: 3 }));
} finally {
  await client.close();
}
