// Builds the sports car through Pixgen's MCP tools.
// Run from the repository root with: npm run example:sports-car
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
const both = (x0, x1, y0, y1, color) => [box(x0, x1, y0, y1, color), box(63 - x1, 63 - x0, y0, y1, color)];
/** A centred shape from rows of [y0, y1, half width]. */
const hull = (rows, color) => rows.map(([y0, y1, half]) => box(32 - half, 31 + half, y0, y1, color));

// Seen from above: pointed nose, wide front wheels, narrow doors, wider rear wheels. The nose points up, towards y = 0.
const outline = [
  [6, 6, 7],
  [7, 7, 9],
  [8, 8, 11],
  [9, 10, 12],
  [11, 21, 14],
  [22, 23, 13],
  [24, 37, 12],
  [38, 39, 13],
  [40, 53, 14],
  [54, 55, 13],
  [56, 57, 12],
];
const shrink = (rows, by) => rows.map(([y0, y1, half]) => [y0, y1, half - by]);

// Edge details are at least 2px deep, so they don't flicker when a slice is turned.
const tires = [...both(18, 21, 12, 19, "tire"), ...both(18, 21, 43, 51, "tire")];
const rims = [...both(18, 19, 14, 17, "rim"), ...both(18, 19, 45, 49, "rim")];
const grille = box(26, 37, 6, 8, "carbon");
const rearLights = [box(20, 43, 55, 57, "carbon"), ...both(20, 25, 55, 57, "taillight")];
const sideVents = both(19, 21, 38, 41, "carbon");
const stripes = (y0, y1) => both(28, 30, y0, y1, "stripe");
const wingPosts = both(23, 24, 53, 55, "carbon");

// Bottom to top
const slices = [
  [...hull(shrink(outline, 1), "carbon"), ...tires],
  [...hull(outline, "carbon"), ...tires, ...rims, ...both(25, 27, 55, 57, "chrome")],
  [
    ...hull(outline, "red_sh"),
    grille,
    box(22, 41, 55, 57, "carbon"),
    ...both(25, 27, 55, 57, "chrome"),
    ...tires,
    ...rims,
  ],
  [...hull(outline, "red_sh"), grille, ...sideVents, ...tires, ...rims, ...rearLights],
  [...hull(outline, "red"), ...sideVents, ...tires, ...rearLights],
  [...hull(outline, "red"), ...both(21, 24, 8, 11, "headlight"), ...stripes(6, 57)],
  // Hood and rear deck, with raised fenders over the wheels
  [
    ...hull(
      [
        [10, 12, 10],
        [13, 20, 14],
        [21, 40, 12],
        [41, 52, 14],
        [53, 56, 12],
      ],
      "red"
    ),
    ...both(18, 19, 14, 19, "red_hi"),
    ...both(18, 19, 42, 51, "red_hi"),
    ...stripes(10, 56),
    ...both(24, 25, 15, 20, "carbon"),
  ],
  // Cabin, each slice smaller than the last so the windows slope smoothly with solid A/B/C pillars
  [
    ...hull([[42, 54, 12]], "red"),
    ...stripes(42, 54),
    ...both(22, 25, 48, 51, "carbon"),
    ...hull([[22, 45, 11]], "glass"),
    ...both(21, 23, 34, 39, "red"),
    ...both(21, 22, 41, 45, "red"),
  ],
  [
    ...hull([[24, 46, 10]], "glass"),
    ...both(22, 23, 33, 39, "red"),
    ...both(22, 23, 41, 45, "red"),
    ...both(22, 23, 27, 29, "glass_light"),
    ...wingPosts,
  ],
  [
    ...hull([[26, 44, 10]], "glass"),
    ...both(22, 23, 32, 38, "red"),
    ...both(22, 23, 40, 44, "red"),
    box(25, 28, 26, 27, "glass_light"),
    ...wingPosts,
  ],
  [
    ...hull([[28, 42, 9]], "glass"),
    ...both(23, 24, 31, 38, "red"),
    ...both(23, 24, 39, 42, "red"),
    box(26, 29, 28, 29, "glass_light"),
    ...wingPosts,
  ],
  [...hull([[30, 40, 9]], "red"), ...stripes(30, 40), ...hull([[52, 56, 13]], "carbon")],
  [
    ...hull([[31, 39, 8]], "red"),
    ...hull([[31, 32, 8]], "red_hi"),
    ...stripes(31, 39),
    ...hull([[52, 55, 13]], "red"),
    ...both(19, 20, 52, 56, "carbon"),
  ],
];

await buildStack({ dir, name: "sports_car", size: 64, slices, look: { layerSpacing: 1, yScale: 0.72 }, scale: 5 });
