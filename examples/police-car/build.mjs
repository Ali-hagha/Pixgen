// Builds the police car through Pixgen's MCP tools.
// Run from the repository root with: npm run example:police-car
import { fileURLToPath } from "node:url";
import { buildStack, loadColors } from "../build-stack.mjs";

const dir = fileURLToPath(new URL(".", import.meta.url));
const C = await loadColors(dir);

/** A filled rectangle from (x0, y0) to (x1, y1), both included. */
const box = (x0, x1, y0, y1, color) => ({
  op: "rect",
  x: x0,
  y: y0,
  width: x1 - x0 + 1,
  height: y1 - y0 + 1,
  color: C[color],
});
/** The same box on the left and right sides of the car. */
const both = (x0, x1, y0, y1, color) => [box(x0, x1, y0, y1, color), box(31 - x1, 31 - x0, y0, y1, color)];

// Edge details are 2px deep: turning and squashing a slice can skip over a single row of pixels.
const chassis = box(10, 21, 5, 26, "outline");
const tires = [...both(9, 10, 7, 10, "tire"), ...both(9, 10, 21, 24, "tire")];
const rims = [...both(9, 9, 8, 9, "rim"), ...both(9, 9, 22, 23, "rim")];
const bumpers = [box(10, 21, 4, 5, "chrome"), box(10, 21, 26, 27, "chrome")];
const body = [box(9, 22, 5, 26, "body_black"), box(10, 21, 4, 27, "body_black")];
const doors = (color) => box(9, 22, 11, 20, color);
const pillars = both(10, 11, 15, 16, "body_white");
const lightbar = (center) => [
  box(11, 14, 15, 16, "siren_red"),
  box(15, 16, 15, 16, center),
  box(17, 20, 15, 16, "siren_blue"),
];

// Bottom to top. The car's nose points up, towards y = 0.
const slices = [
  [chassis, ...tires],
  [chassis, ...bumpers, box(9, 22, 12, 19, "body_white_sh"), ...tires, ...rims],
  [...body, doors("body_white_sh"), ...bumpers, ...tires],
  [
    ...body,
    doors("body_white"),
    ...both(10, 11, 4, 5, "headlight"),
    box(13, 18, 4, 5, "outline"),
    ...both(10, 11, 26, 27, "taillight"),
    ...both(9, 10, 15, 15, "outline"),
  ],
  [
    // White only along the sides here, so it can't peek out between the hood and the glass
    ...body,
    ...both(9, 10, 11, 20, "body_white"),
    box(10, 21, 5, 5, "body_black_hi"),
    box(10, 21, 26, 26, "body_black_hi"),
    ...both(12, 12, 6, 10, "body_black_hi"),
  ],
  [box(10, 21, 10, 21, "glass"), ...pillars],
  [
    box(10, 21, 11, 20, "glass"),
    ...pillars,
    box(12, 14, 11, 11, "glass_light"),
    ...both(10, 10, 12, 13, "glass_light"),
  ],
  [box(10, 21, 12, 19, "body_white_sh"), box(11, 20, 12, 18, "body_white")],
  lightbar("chrome"),
  lightbar("body_white"),
];

await buildStack({ dir, name: "police_car", size: 32, slices, look: { layerSpacing: 1, yScale: 0.72 }, scale: 10 });
