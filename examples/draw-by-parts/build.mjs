// One worked example per kind of drawing, each built from parts with draw's shape step: an eggplant (organic), an axe
// (materials), a frog (creature), a wizard (character), a stone well (scenery), and the frog breathing and blinking
// (animation). Tiles and UI have their own examples.
// Run from the repository root with: npm run example:draw-by-parts
import * as fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = fileURLToPath(new URL(".", import.meta.url));
const server = fileURLToPath(new URL("../../dist/index.js", import.meta.url));

const client = new Client({ name: "draw-by-parts-example", version: "1.0.0" });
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

/** One lit part with its own outline. Colours and ramps are names from the sweetie16 palette. */
const part = (id, kind, points, ramp, more = {}) => ({
  op: "shape",
  id,
  kind,
  points,
  ramp,
  outline: "black",
  ...more,
});
const limb = (id, points, ramp, widths, more = {}) => part(id, "stroke", points, ramp, { widths, ...more });
const pixels = (id, ...list) => ({ op: "pixels", id, pixels: list });
/** Keeps a step inside the part drawn just before it. */
const onLast = { clip: { last: true } };

/** Points written short: at("4,4 8,6") is [[4, 4], [8, 6]]. */
const at = (points) => points.split(" ").map((p) => p.split(",").map(Number));
const flat = (id, x, y, width, height, color, more = {}) => ({ op: "rect", id, x, y, width, height, color, ...more });

const WOOD = ["purple", "red", "orange"];

/** Organic: one big form in a dark ramp, a shine that follows its curve, and a cap whose leaves overlap it. */
const EGGPLANT = [
  part("body", "blob", at("15,6 19,9 17.5,15 12.5,20.5 6,20.5 3,16 5.5,11.5 10.5,8.5"), [
    "dark_blue",
    "purple",
    "purple",
  ]),
  { op: "shape", id: "shine", kind: "stroke", points: at("10,11 7,13.5 6,16"), ramp: ["red"], widths: [1, 2, 1] },
  pixels("shine", [7, 13, "orange"], [8, 12, "orange"]),
  limb("stem", at("17,6 18,3 20.5,2"), "green", [3, 3, 3]),
  limb("leaf_back", at("17,6 20,8 20.5,12"), "green", [4, 4, 2]),
  limb("leaf_left", at("17,6 13,6 9.5,9"), "green", [4, 4, 2]),
  limb("leaf_front", at("16.5,6 15.5,9.5 14.5,13"), "green", [5, 4, 2]),
];

/** Materials: one light on wood, leather and steel, told apart by ramp and contrast. */
const AXE = [
  limb("handle", at("3,21 18,4"), ["purple", "red", "orange"], [4, 4], { form: "tube" }),
  limb("grip", at("3,21 7,16.5"), ["dark_blue", "blue"], [4, 4]),
  part("head", "polygon", at("11,8 15,4 18,7 22,7 22,13 16,19 15,13"), ["dark_gray", "gray", "light_gray"]),
  // Steel: strong contrast, with the hard white edge on the side that cuts
  {
    op: "shape",
    id: "edge",
    kind: "stroke",
    points: at("21,8 20.5,12.5 16.5,17"),
    ramp: ["white"],
    widths: [2, 2, 2],
    ...onLast,
  },
];

/** Creature: legs behind, then the body, then the eyes, which are oversized because they carry the face. */
const FROG = [
  part("leg_left", "ellipse", at("1,12 8,21"), "green"),
  part("leg_right", "ellipse", at("15,12 22,21"), "green"),
  part("body", "blob", at("11.5,6 18,9 19,15 16,21 7,21 4,15 5,9"), "green"),
  {
    op: "shape",
    id: "belly",
    kind: "ellipse",
    points: at("7,14 16,23"),
    ramp: ["light_green", "yellow", "yellow"],
    ...onLast,
  },
  part("eye_left", "ellipse", at("3,2 10,9"), "green"),
  part("eye_right", "ellipse", at("13,2 20,9"), "green"),
  { op: "pixmap", id: "eyes", x: 5, y: 4, rows: Array(4).fill("oo##......##oo"), key: { o: "white", "#": "black" } },
  { op: "pixmap", id: "mouth", x: 7, y: 11, rows: ["#........#", ".########."], key: { "#": "black" } },
  limb("foot_left", at("4,21 8,21"), "green", [3, 3]),
  limb("foot_right", at("15,21 19,21"), "green", [3, 3]),
];

/** Character: hat, beard and robe are big simple shapes that read as a silhouette; the face is a few pixels by hand. */
const WIZARD = [
  limb("staff", at("20,10 20,28"), ["orange"], [3, 3]),
  part("orb", "ellipse", at("17,5 23,11"), "gold"),
  part("robe", "polygon", at("8,15 14,15 17,29 4,29"), "blue", { form: "tube" }),
  {
    op: "shade",
    id: "folds",
    ramp: "blue",
    by: -1,
    kind: "stroke",
    points: at("9,21 7,29"),
    widths: [1, 2],
    ...onLast,
  },
  {
    op: "shade",
    id: "folds",
    ramp: "blue",
    by: -1,
    kind: "stroke",
    points: at("13,21 14,29"),
    widths: [1, 2],
    ...onLast,
  },
  limb("arm_right", at("14,17 18,20"), "blue", [3, 5]),
  part("hand", "ellipse", at("18,18 21,21"), ["orange", "yellow"]),
  limb("arm_left", at("8,17 5,22"), "blue", [3, 5]),
  part("face", "ellipse", at("6,8 16,17"), ["orange", "yellow"]),
  part("beard", "blob", at("6,13 11,14 16,13 15,19 11,25 7,19"), ["light_gray", "white", "white"]),
  pixels("eyes", [9, 12, "black"], [13, 12, "black"]),
  part("hat", "polygon", at("4,10 8,5 13,1 16,3 14,6 18,10"), "blue"),
  limb("brim", at("3,10 11,9 19,10"), "blue", [2, 3, 2]),
];

/**
 * Scenery: a wall made of many small stones reads as one round form when the stones stay flat and `shade` darkens and
 * lightens whole sides of the wall.
 */
const WELL = [
  part("wall", "polygon", at("4,25 35,25 34,36 29,38 10,38 5,36"), ["gray"]),
  {
    op: "pixmap",
    id: "mortar",
    x: 5,
    y: 30,
    rows: [
      "....#.......#........#.......#",
      "....#.......#........#.......#",
      "##############################",
      ".#.......#.......#.......#....",
      ".#.......#.......#.......#....",
      "##############################",
      "....#.......#........#.......#",
      "....#.......#........#.......#",
    ],
    key: { "#": "dark_gray" },
    ...onLast,
  },
  { op: "shade", id: "wall_light", ramp: "gray", by: 1, clip: { rect: [8, 28, 8, 11], colors: ["gray"] } },
  { op: "shade", id: "wall_shadow", ramp: "gray", by: -1, clip: { rect: [31, 28, 5, 11], colors: ["gray"] } },
  part("rim", "ellipse", at("2,17 37,30"), ["light_gray"]),
  {
    op: "shade",
    id: "rim_light",
    ramp: "gray",
    by: 1,
    clip: { rect: [2, 24, 14, 7], colors: ["light_gray"], last: true },
  },
  part("inside", "ellipse", at("8,19 31,26"), ["black"]),
  flat("rope", 19, 13, 1, 6, "yellow"),
  part("bucket", "polygon", at("15,18 24,18 23,24 16,24"), WOOD, { form: "tube" }),
  flat("hoop", 16, 21, 8, 1, "dark_gray"),
  part("post_left", "polygon", at("5,12 8,12 8,23 5,23"), WOOD, { form: "tube" }),
  part("post_right", "polygon", at("31,12 34,12 34,23 31,23"), WOOD, { form: "tube" }),
  part("roof", "polygon", at("8,2 31,2 38,13 1,13"), ["red"]),
  { op: "texture", id: "tiles", pattern: "wood", ramp: ["purple", "red", "orange"], size: 4, ...onLast },
  flat("ridge", 9, 3, 22, 1, "orange"),
];

const SPRITES = [
  ["eggplant", 24, 24, EGGPLANT],
  ["axe", 24, 24, AXE],
  ["frog", 24, 24, FROG],
  ["wizard", 24, 32, WIZARD],
  ["well", 40, 40, WELL],
];

const BREATH_OUT = at("11.5,7 18.5,10 19.5,15 16,21 7,21 3.5,15 4.5,10");

/** Breathing: everything above the feet sinks by a pixel and rises again, with a blink when it is lowest. */
const POSES = [
  ...[1, 2, 3].flatMap((frame) => [
    ...["eye_left", "eye_right", "eyes", "mouth"].map((id) => ({ id, frame, move: [0, 1] })),
    // The body gets lower and wider, but keeps its bottom edge on the ground
    { id: "body", frame, change: { points: BREATH_OUT } },
  ]),
  { id: "eyes", frame: 2, change: { rows: ["", "", "####......####"] } },
];

try {
  await fs.mkdir(`${dir}/sprites`, { recursive: true });
  const paths = [];
  for (const [name, width, height, steps] of SPRITES) {
    const path = `sprites/${name}.pxdef.json`;
    await call("create_sprite", { path, width, height, palettePreset: "sweetie16", overwrite: true });
    await call("draw", { path, steps });
    const lint = await call("lint_sprite", { path });
    if (!/Status: OK/.test(lint) || /Hints/.test(lint)) console.log(lint);
    paths.push(path);
  }
  // Animation: copies of the frog keep its saved steps, so one call poses every frame by naming parts
  const idle = "sprites/frog_idle.pxdef.json";
  await call("clone_sprite", { src: "sprites/frog.pxdef.json", dest: idle, name: "frog_idle", overwrite: true });
  await call("edit_frames", { path: idle, action: "duplicate", count: 3 });
  await call("draw", { path: idle, edits: POSES });
  await call("edit_frames", { path: idle, action: "timing", durationMs: 220 });
  await call("edit_frames", { path: idle, action: "timing", frame: 0, durationMs: 400 });
  await call("edit_frames", { path: idle, action: "tag", tag: { name: "idle" } });
  console.log(
    await call("preview_animation", { path: idle, scale: 8, gifPath: "frog_idle.gif", background: "#94B0C2" })
  );
  console.log(await call("render_sheet", { paths, outPath: "sheet.png", scale: 6, columns: 5 }));
} finally {
  await client.close();
}
