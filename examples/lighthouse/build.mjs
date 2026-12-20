// Builds a high-res coastal lighthouse sprite stack through Pixgen's MCP tools.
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

/** Filled rectangle at (x, y) with width and height. */
const box = (x, y, width, height, color) => ({
  op: "rect",
  x,
  y,
  width,
  height,
  color: C[color],
});

/** Centred tower disc on the 64x64 canvas. */
const tower = (r, color) => disc(32, 32, r, r, color);

/**
 * Staggered arched window on the front (y = +r, facing the camera at 0°) side of the tower.
 * Uses a solid 2px-deep glass opening with a dark arched frame on top so every pixel is
 * at least 2px deep and never flickers as the lighthouse rotates (zero thin-detail warnings).
 */
const frontWindow = (cx, r, isArch = false) => {
  const y = 32 + r - 2;
  if (isArch) {
    return [box(cx - 2, y, 4, 2, "win_frame")];
  }
  return [box(cx - 1, y, 2, 2, "win_glass")];
};

/** Arched burgundy door with brass knob on the front (y = +r) face of the base white band. */
const frontDoor = (r, variant = "body") => {
  const y = 32 + r - 2;
  if (variant === "arch") {
    return [box(30, y, 4, 2, "door")];
  }
  if (variant === "knob") {
    return [box(29, y, 6, 2, "door"), box(33, y + 1, 2, 1, "door_knob")];
  }
  return [box(29, y, 6, 2, "door")];
};

/** Short warm golden light beam radiating from the lantern room (+x side). */
const beaconBeam = (includeCore = false) => {
  const outer = [];
  for (let i = 0; i < 5; i++) {
    const x = 35 + i * 4;
    const half = 3 + i;
    outer.push(box(x, 32 - half, 4, half * 2, "lamp_glow"));
  }
  if (!includeCore) return outer;
  const core = [];
  for (let i = 0; i < 4; i++) {
    const x = 35 + i * 4;
    const half = 2 + Math.floor(i / 2);
    core.push(box(x, 32 - half, 4, half * 2, "lamp_core"));
  }
  return [...outer, ...core];
};

/** Gallery railing posts (2x2 so they stay crisp from every angle). */
const railPosts = () => {
  const r = 10;
  const pts = [
    [32, 32 - r],
    [32, 32 + r],
    [32 - r, 32],
    [32 + r, 32],
    [32 - 7, 32 - 7],
    [32 + 7, 32 - 7],
    [32 - 7, 32 + 7],
    [32 + 7, 32 + 7],
  ];
  return pts.map(([px, py]) => box(px - 1, py - 1, 2, 2, "rail"));
};

// Warm rocky coastal outcrop clusters (bottom 4 slices)
const rocksBase = [
  disc(32, 32, 18, 16, "rock_shadow"),
  disc(21, 27, 8, 7, "rock_dark"),
  disc(43, 28, 8, 7, "rock_dark"),
  disc(24, 41, 9, 6, "rock_dark"),
  disc(41, 40, 8, 7, "rock_shadow"),
  disc(32, 21, 8, 6, "rock_dark"),
];

const rocksMid = [
  disc(32, 32, 16, 15, "rock_dark"),
  disc(22, 26, 7, 6, "rock_mid"),
  disc(42, 28, 7, 6, "rock_mid"),
  disc(24, 40, 7, 6, "rock_mid"),
  disc(40, 39, 7, 6, "rock_dark"),
  disc(31, 22, 6, 5, "rock_mid"),
  // Subtle mossy olive patch on the back/right slope
  disc(42, 37, 5, 5, "moss_dark"),
];

const rocksTop = [
  disc(32, 32, 14, 14, "rock_mid"),
  disc(22, 27, 5, 5, "rock_hi"),
  disc(41, 29, 5, 4, "rock_hi"),
  disc(25, 39, 5, 4, "rock_hi"),
  disc(31, 23, 5, 4, "rock_hi"),
  disc(42, 36, 4, 4, "moss"),
];

const rocksCap = [
  disc(32, 32, 12, 12, "rock_mid"),
  disc(23, 28, 3, 3, "rock_hi"),
  disc(40, 29, 3, 3, "rock_hi"),
  disc(40, 36, 3, 3, "moss"),
];

// Bottom to top: 57 slices forming rocky outcrop, stone plinth, tapered striped tower,
// gallery deck, glowing lantern with rotating beam, conical orange-gold roof, and spire.
const slices = [
  // 0-3: Warm rocky coastal outcrop with olive moss accents
  rocksBase,
  rocksMid,
  rocksTop,
  rocksCap,

  // 4-5: Light stone plinth under the tower
  [tower(12, "plinth_sh")],
  [tower(12, "white_sh")],

  // 6-11: Bottom WHITE band with arched burgundy door (front = y = 0 side)
  [tower(10, "white_sh"), ...frontDoor(10, "body")],
  [tower(10, "white"), ...frontDoor(10, "body")],
  [tower(10, "white"), ...frontDoor(10, "knob")],
  [tower(10, "white"), ...frontDoor(10, "body")],
  [tower(10, "white"), ...frontDoor(10, "arch")],
  [tower(10, "white")],

  // 12-17: First RED stripe with staggered window on front-left
  [tower(10, "red_sh")],
  [tower(10, "red"), ...frontWindow(29, 10)],
  [tower(10, "red"), ...frontWindow(29, 10)],
  [tower(10, "red"), ...frontWindow(29, 10)],
  [tower(9, "red"), ...frontWindow(29, 9, true)],
  [tower(9, "red")],

  // 18-23: Second WHITE band with staggered window on front-right
  [tower(9, "white_sh")],
  [tower(9, "white"), ...frontWindow(35, 9)],
  [tower(9, "white"), ...frontWindow(35, 9)],
  [tower(9, "white"), ...frontWindow(35, 9)],
  [tower(8, "white"), ...frontWindow(35, 8, true)],
  [tower(8, "white")],

  // 24-29: Second RED stripe with staggered window on front-left
  [tower(8, "red_sh")],
  [tower(8, "red"), ...frontWindow(30, 8)],
  [tower(8, "red"), ...frontWindow(30, 8)],
  [tower(8, "red"), ...frontWindow(30, 8)],
  [tower(8, "red"), ...frontWindow(30, 8, true)],
  [tower(8, "red")],

  // 30-35: Third WHITE band with staggered window on front-right
  [tower(8, "white_sh")],
  [tower(8, "white"), ...frontWindow(34, 8)],
  [tower(7, "white"), ...frontWindow(34, 7)],
  [tower(7, "white"), ...frontWindow(34, 7)],
  [tower(7, "white"), ...frontWindow(34, 7, true)],
  [tower(7, "white")],

  // 36-38: Red top collar flaring out beneath the gallery balcony
  [tower(8, "red_sh")],
  [tower(9, "red")],
  [tower(10, "red_hi")],

  // 39-40: Gallery balcony deck + railing
  [tower(11, "red_sh")],
  [tower(11, "red"), tower(9, "red_sh"), ...railPosts()],

  // 41-42: Lantern room red base collar inside the railing
  [tower(7, "red"), ...railPosts()],
  [tower(7, "red_sh"), ...railPosts()],

  // 43-47: Glowing yellow lantern room with pale glass rim + rotating beacon beam
  [tower(6, "lantern_glass"), tower(4, "lamp_glow"), tower(2, "lamp_core")],
  [...beaconBeam(false), tower(6, "lantern_glass"), tower(4, "lamp_glow"), tower(2, "lamp_core")],
  [...beaconBeam(true), tower(6, "lantern_glass"), tower(4, "lamp_glow"), tower(2, "lamp_core")],
  [...beaconBeam(true), tower(6, "lantern_glass"), tower(4, "lamp_glow"), tower(2, "lamp_core")],
  [tower(6, "lantern_glass"), tower(4, "lamp_glow")],

  // 48-52: Conical orange-red roof warming to sunlit gold at the tip
  [tower(8, "red_sh")],
  [tower(7, "red")],
  [tower(6, "roof_orange")],
  [tower(4, "roof_orange"), tower(2, "roof_gold")],
  [tower(3, "roof_gold")],

  // 53-56: Tall finial spire
  [tower(2, "roof_orange")],
  [tower(1, "roof_orange")],
  [tower(1, "roof_orange")],
  [tower(1, "roof_gold")],
];

await buildStack({
  dir,
  name: "lighthouse",
  size: 64,
  slices,
  look: { layerSpacing: 1, yScale: 0.72 },
  scale: 4,
});
