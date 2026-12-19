// Builds a coastal lighthouse sprite stack through Pixgen's MCP tools.
// Run from the repository root with: npm run example:lighthouse
import { fileURLToPath } from "node:url";
import { buildStack, loadColors } from "../build-stack.mjs";

const dir = fileURLToPath(new URL(".", import.meta.url));
const C = await loadColors(dir);

/** Filled ellipse centred on (cx, cy) with radii rx, ry. */
const disc = (cx, cy, rx, ry, color) => ({
  op: "ellipse",
  x: cx - rx,
  y: cy - ry,
  width: rx * 2,
  height: ry * 2,
  color: C[color],
  filled: true,
});

const box = (x, y, width, height, color) => ({
  op: "rect",
  x,
  y,
  width,
  height,
  color: C[color],
});

// Centre of the 32x32 canvas is (16, 16).
// Details are kept 2px deep so every slice stays solid as it turns (zero thin-detail warnings).
const waterBase = [
  disc(16, 16, 14, 14, "water_deep"),
  disc(16, 16, 12, 12, "water_mid"),
  disc(16, 16, 10, 10, "foam"),
  // A tiny floating red buoy in the water to accent rotation
  disc(25, 22, 2, 2, "tower_red"),
];

const islandLow = [disc(16, 16, 9, 9, "rock_dark"), disc(16, 16, 7, 7, "rock")];

const islandTop = [
  disc(16, 16, 8, 8, "rock"),
  disc(16, 16, 6, 6, "grass_dark"),
  disc(16, 16, 4, 4, "grass"),
  // Stone stepping path leading forward (toward y = 0)
  box(14, 8, 4, 3, "rock"),
];

// Soft green shrub tufts on the island so the base looks lived-in
const grassAndShrub = [...islandTop, disc(21, 14, 2, 2, "grass"), disc(11, 19, 2, 2, "grass")];

// Bottom to top: 19 slices forming water, rocky cliff, striped tower, gallery deck, glowing lantern & red dome
const slices = [
  // 0: Sea base + foam ring + buoy
  waterBase,
  // 1-2: Rocky cliff island + stone path + shrubs
  islandLow,
  grassAndShrub,
  // 3-4: Tower plinth with dark wooden door facing front (y = 0)
  [disc(16, 16, 6, 6, "tower_white_sh"), box(14, 10, 4, 2, "door")],
  [disc(16, 16, 6, 6, "tower_white"), box(14, 10, 4, 2, "door")],
  // 5-6: First red stripe
  [disc(16, 16, 5, 5, "tower_red_sh")],
  [disc(16, 16, 5, 5, "tower_red")],
  // 7-8: White mid band with a recessed dark window (2px deep)
  [disc(16, 16, 5, 5, "tower_white_sh"), box(15, 11, 2, 2, "glass_dark")],
  [disc(16, 16, 5, 5, "tower_white"), box(15, 11, 2, 2, "glass_dark")],
  // 9-10: Upper red stripe
  [disc(16, 16, 4, 4, "tower_red_sh")],
  [disc(16, 16, 4, 4, "tower_red")],
  // 11: Upper white collar
  [disc(16, 16, 4, 4, "tower_white")],
  // 12: Gallery balcony deck overhanging the tower
  [disc(16, 16, 6, 6, "outline")],
  [disc(16, 16, 5, 5, "rock")],
  // 13-15: Bright glowing lantern room framed with dark corner posts
  [
    disc(16, 16, 4, 4, "lamp"),
    disc(16, 16, 2, 2, "lamp_core"),
    box(12, 12, 2, 2, "glass_dark"),
    box(18, 12, 2, 2, "glass_dark"),
    box(12, 18, 2, 2, "glass_dark"),
    box(18, 18, 2, 2, "glass_dark"),
  ],
  [disc(16, 16, 4, 4, "lamp"), disc(16, 16, 2, 2, "lamp_core")],
  [disc(16, 16, 4, 4, "lamp"), disc(16, 16, 2, 2, "lamp_core")],
  // 16: Domed red roof (compact so the golden lantern stays clearly visible!)
  [disc(16, 16, 4, 4, "tower_red_sh")],
  [disc(16, 16, 3, 3, "tower_red")],
  // 18: Roof finial cap
  [disc(16, 16, 2, 2, "roof_hi")],
];

await buildStack({
  dir,
  name: "lighthouse",
  size: 32,
  slices,
  look: { layerSpacing: 1, yScale: 0.72 },
  scale: 10,
});
