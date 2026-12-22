// An 8-frame, 32x32 walk cycle drawn through Pixgen's MCP tools on three layers:
// shadow (ground contact), legs (striding boots and trousers), and body (tunic,
// satchel, scarf, swinging arms, and bobbing head).
// Tagged "walk", previewed as a GIF and exported as an Aseprite-format sheet.
// Run from the repository root with: npm run example:walk-cycle
import * as fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = fileURLToPath(new URL(".", import.meta.url));
const server = fileURLToPath(new URL("../../dist/index.js", import.meta.url));

const W = 32;
const H = 32;

// Cohesive 21-colour adventurer palette (index 0 is transparent)
const PALETTE = [
  "#00000000", // 0 transparent
  "#181425", // 1 deep ink outline
  "#5A3224", // 2 hair shadow (chestnut)
  "#8E5233", // 3 hair mid
  "#C67F4E", // 4 hair highlight
  "#C9825E", // 5 skin shadow
  "#F0B78D", // 6 skin mid
  "#FCDCC0", // 7 skin highlight
  "#8F2A3E", // 8 scarf shadow (crimson)
  "#D84152", // 9 scarf mid
  "#F47E73", // 10 scarf highlight
  "#24426D", // 11 tunic shadow (teal-blue)
  "#3B6EA5", // 12 tunic mid
  "#62A1D4", // 13 tunic highlight
  "#D49B3E", // 14 gold buckle / trim
  "#2C354D", // 15 far leg trousers
  "#465373", // 16 near leg trousers
  "#697A9E", // 17 near leg highlight
  "#3B2820", // 18 boot / belt dark leather
  "#634232", // 19 boot / belt mid leather
  "#667B8E", // 20 ground shadow (blends with #94B0C2 background)
  "#8C624A", // 21 leather highlight / satchel flap
  "#F4F4F4", // 22 eye specular
];

const KEY = {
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
  H: 17,
  I: 18,
  J: 19,
  K: 20,
  L: 21,
  W: 22,
};

function makeBuf(w = W, h = H) {
  return Array.from({ length: h }, () => Array(w).fill("."));
}

function px(buf, x, y, ch) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  if (rx >= 0 && rx < W && ry >= 0 && ry < H) buf[ry][rx] = ch;
}

function fillRect(buf, x, y, w, h, ch) {
  for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) px(buf, x + dx, y + dy, ch);
}

function line(buf, x0, y0, x1, y1, ch) {
  let ix0 = Math.round(x0);
  let iy0 = Math.round(y0);
  const ix1 = Math.round(x1);
  const iy1 = Math.round(y1);
  const dx = Math.abs(ix1 - ix0);
  const dy = Math.abs(iy1 - iy0);
  const sx = ix0 < ix1 ? 1 : -1;
  const sy = iy0 < iy1 ? 1 : -1;
  let err = dx - dy;
  for (;;) {
    px(buf, ix0, iy0, ch);
    if (ix0 === ix1 && iy0 === iy1) break;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      ix0 += sx;
    }
    if (e2 < dx) {
      err += dx;
      iy0 += sy;
    }
  }
}

function thickLine(buf, x0, y0, x1, y1, r, ch) {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1) * 2;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const cx = x0 + (x1 - x0) * t;
    const cy = y0 + (y1 - y0) * t;
    for (let dy = -Math.ceil(r); dy <= Math.ceil(r); dy++) {
      for (let dx = -Math.ceil(r); dx <= Math.ceil(r); dx++) {
        if (dx * dx + dy * dy <= r * r + 0.05) px(buf, cx + dx, cy + dy, ch);
      }
    }
  }
}

function blitRows(buf, ox, oy, rows) {
  for (let y = 0; y < rows.length; y++) {
    const row = rows[y];
    for (let x = 0; x < row.length; x++) {
      const ch = row[x];
      if (ch !== ".") px(buf, ox + x, oy + y, ch);
    }
  }
}

function addOutline(buf, color = "1") {
  const out = buf.map((r) => [...r]);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (buf[y][x] !== ".") continue;
      if (
        (x > 0 && buf[y][x - 1] !== ".") ||
        (x < W - 1 && buf[y][x + 1] !== ".") ||
        (y > 0 && buf[y - 1][x] !== ".") ||
        (y < H - 1 && buf[y + 1][x] !== ".")
      ) {
        out[y][x] = color;
      }
    }
  }
  return out;
}

function toRows(buf) {
  return buf.map((r) => r.join(""));
}

// Expressive side-3/4 head facing right (no outline; outline is added around the whole layer)
const HEAD = [
  "....344433...",
  "...34443332..",
  "..3333333332.",
  ".33333333432.",
  ".23332233332.",
  ".2332667662..",
  ".2225666116..",
  ".2256666W16..",
  "..256666666..",
  "...56666665..",
  "...5566665...",
  "....55555....",
];

// Simple shaded satchel drawn on the character's back
const PACK = [".LLJ.", "JLLLJ", "JEEEJ", "IJJJI", "IJJJI", ".III."];

// Draw one leg with thigh, calf, boot cuff, boot body, and sole
function drawLeg(buf, hipX, hipY, kneeX, kneeY, ankleX, ankleY, toeOffX, toeOffY, near) {
  const pantDark = near ? "G" : "F";
  const pantLight = near ? "H" : "G";
  const bootDark = "I";
  const bootMid = near ? "J" : "I";
  const bootHi = near ? "L" : "J";

  // Thigh
  thickLine(buf, hipX, hipY, kneeX, kneeY, 1.35, pantDark);
  line(buf, hipX, hipY - 0.5, kneeX, kneeY - 0.5, pantLight);

  // Calf
  thickLine(buf, kneeX, kneeY, ankleX, ankleY, 1.15, pantDark);
  if (near) line(buf, kneeX + 0.5, kneeY, ankleX + 0.5, ankleY, pantLight);

  // Boot cuff
  thickLine(buf, ankleX - 1, ankleY - 1, ankleX + 1, ankleY - 1, 0.7, bootHi);

  // Boot foot extending toward toe
  thickLine(buf, ankleX - 0.5, ankleY + 0.5, ankleX + toeOffX, ankleY + toeOffY, 1.05, bootMid);
  // Dark sole along the bottom edge of the boot
  line(buf, ankleX - 1, ankleY + 1.5, ankleX + toeOffX + 0.5, ankleY + toeOffY + 1.2, bootDark);
  // Toe highlight
  px(buf, ankleX + toeOffX - 0.5, ankleY + toeOffY - 0.5, bootHi);
}

// Draw one arm with shoulder, sleeve, cuff, and hand
function drawArm(buf, shX, shY, elX, elY, haX, haY, near) {
  const sleeve = near ? "C" : "B";
  const sleeveHi = near ? "D" : "C";
  const hand = near ? "6" : "5";
  const handHi = near ? "7" : "6";

  // Upper arm (tunic sleeve)
  thickLine(buf, shX, shY, elX, elY, 1.1, sleeve);
  if (near) line(buf, shX + 0.5, shY, elX + 0.5, elY, sleeveHi);

  // Forearm (tunic cuff + compact 2x2 rounded hand)
  thickLine(buf, elX, elY, haX, haY, 0.9, sleeve);
  fillRect(buf, Math.round(haX), Math.round(haY), 2, 2, hand);
  px(buf, Math.round(haX), Math.round(haY), handHi);
}

// Flowing scarf tail with delayed wave motion (secondary action)
function drawScarfTail(buf, x, y, wave) {
  const pts = [
    [x, y],
    [x - 2, y + wave[0]],
    [x - 4, y + wave[1]],
    [x - 6, y + wave[2]],
    [x - 8, y + wave[3]],
  ];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i + 1];
    thickLine(buf, x0, y0, x1, y1, i < 2 ? 0.95 : 0.65, "8");
    line(buf, x0, y0 - 0.5, x1, y1 - 0.5, i < 2 ? "A" : "9");
  }
}

// 8-frame walk cycle keyframes:
// Contact A -> Down A -> Passing A -> High A -> Contact B -> Down B -> Passing B -> High B
const FRAMES = [
  // 0: Contact A (near leg forward heel-strike, far leg back toe-off)
  {
    bob: 1,
    hairDrop: 0,
    shadowW: 15,
    scarfWave: [0, 1, 2, 1],
    nearLeg: [16, 20, 19, 24, 21, 27, 2.5, 0],
    farLeg: [15, 20, 12, 23, 9, 26, 2, 1],
    nearArm: [16, 15, 13, 18, 11, 20],
    farArm: [17, 15, 20, 17, 22, 18],
  },
  // 1: Down A (body drops, near knee bends to absorb weight)
  {
    bob: 2,
    hairDrop: 1,
    shadowW: 16,
    scarfWave: [-1, 0, 1, 2],
    nearLeg: [16, 21, 19, 24, 18, 27, 3, 0],
    farLeg: [15, 21, 12, 24, 10, 25, 2, 2],
    nearArm: [16, 16, 14, 19, 12, 21],
    farArm: [17, 16, 19, 18, 21, 20],
  },
  // 2: Passing A (near leg planted straight, far leg crosses behind)
  {
    bob: 1,
    hairDrop: 1,
    shadowW: 11,
    scarfWave: [-1, -1, 0, 1],
    nearLeg: [16, 20, 16, 24, 15, 27, 3, 0],
    farLeg: [15, 20, 17, 23, 13, 26, 2.5, 1],
    nearArm: [16, 15, 15, 18, 15, 21],
    farArm: [17, 15, 18, 18, 18, 20],
  },
  // 3: High A (pushing off back toe, front knee driving high)
  {
    bob: 0,
    hairDrop: 0,
    shadowW: 10,
    scarfWave: [1, 0, -1, -1],
    nearLeg: [16, 19, 14, 23, 12, 26, 2.5, 1],
    farLeg: [15, 19, 19, 22, 19, 26, 2.5, 0.5],
    nearArm: [16, 14, 19, 16, 21, 17],
    farArm: [17, 14, 14, 17, 12, 19],
  },
  // 4: Contact B (far leg forward heel-strike, near leg back toe-off)
  {
    bob: 1,
    hairDrop: 0,
    shadowW: 15,
    scarfWave: [1, 2, 1, 0],
    nearLeg: [16, 20, 13, 23, 10, 26, 2, 1],
    farLeg: [15, 20, 18, 24, 20, 27, 2.5, 0],
    nearArm: [16, 15, 19, 17, 22, 18],
    farArm: [17, 15, 14, 18, 12, 20],
  },
  // 5: Down B (body drops, far knee bends to absorb weight)
  {
    bob: 2,
    hairDrop: 1,
    shadowW: 16,
    scarfWave: [0, 1, 2, 3],
    nearLeg: [16, 21, 13, 24, 11, 25, 2, 2],
    farLeg: [15, 21, 18, 24, 17, 27, 3, 0],
    nearArm: [16, 16, 19, 18, 21, 20],
    farArm: [17, 16, 14, 19, 13, 21],
  },
  // 6: Passing B (far leg planted straight, near leg crosses in front)
  {
    bob: 1,
    hairDrop: 1,
    shadowW: 11,
    scarfWave: [-1, 0, 1, 2],
    nearLeg: [16, 20, 18, 23, 14, 26, 2.5, 1],
    farLeg: [15, 20, 15, 24, 14, 27, 3, 0],
    nearArm: [16, 15, 17, 18, 17, 21],
    farArm: [17, 15, 16, 18, 16, 20],
  },
  // 7: High B (pushing off far toe, near knee driving high)
  {
    bob: 0,
    hairDrop: 0,
    shadowW: 10,
    scarfWave: [1, 1, 0, -1],
    nearLeg: [16, 19, 20, 22, 20, 26, 2.5, 0.5],
    farLeg: [15, 19, 13, 23, 11, 26, 2.5, 1],
    nearArm: [16, 14, 13, 17, 11, 19],
    farArm: [17, 14, 20, 16, 22, 17],
  },
];

function buildLegsLayer(f) {
  const buf = makeBuf();
  drawLeg(buf, ...f.farLeg, false);
  drawLeg(buf, ...f.nearLeg, true);
  return toRows(addOutline(buf));
}

function buildBodyLayer(f) {
  const buf = makeBuf();
  const by = f.bob;

  // Far arm behind torso
  drawArm(buf, ...f.farArm, false);

  // Backpack / satchel on the back
  blitRows(buf, 10, by + 13, PACK);

  // Scarf tail trailing behind the neck
  drawScarfTail(buf, 13, by + 14, f.scarfWave);

  // Torso tunic
  fillRect(buf, 13, by + 14, 6, 6, "C");
  fillRect(buf, 13, by + 14, 2, 6, "B"); // back shadow
  fillRect(buf, 17, by + 14, 2, 5, "D"); // front light
  // Tunic hem
  fillRect(buf, 13, by + 19, 6, 1, "B");
  px(buf, 18, by + 19, "C");

  // Leather belt & gold buckle
  fillRect(buf, 13, by + 18, 6, 1, "I");
  px(buf, 16, by + 18, "E");
  px(buf, 17, by + 18, "E");

  // Diagonal leather satchel strap
  line(buf, 14, by + 14, 17, by + 18, "J");
  px(buf, 15, by + 15, "L");

  // Scarf collar wrapped cleanly around neck
  fillRect(buf, 13, by + 13, 6, 2, "9");
  px(buf, 13, by + 14, "8");
  px(buf, 14, by + 14, "8");
  px(buf, 15, by + 13, "A");
  px(buf, 16, by + 13, "A");
  px(buf, 17, by + 13, "A");

  // Head
  blitRows(buf, 10, by + 2, HEAD);
  // Subtle hair bounce on down frames
  if (f.hairDrop) {
    px(buf, 10, by + 7, "2");
    px(buf, 11, by + 8, "2");
  }
  // Keep scarf knot crisp right below the chin
  px(buf, 14, by + 13, "9");
  px(buf, 15, by + 13, "A");
  px(buf, 16, by + 13, "A");
  px(buf, 17, by + 13, "9");

  // Near arm swinging in front of torso
  drawArm(buf, ...f.nearArm, true);

  return toRows(addOutline(buf));
}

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
  await call("create_sprite", { path: HERO, width: W, height: H, palette: PALETTE, overwrite: true });
  await call("edit_layers", { path: HERO, action: "rename", layer: 0, name: "shadow" });
  await call("edit_layers", { path: HERO, action: "add", name: "legs" });
  await call("edit_layers", { path: HERO, action: "add", name: "body" });
  await call("edit_frames", { path: HERO, action: "add", count: FRAMES.length - 1 });
  await call("edit_frames", { path: HERO, action: "timing", durationMs: 90 });

  for (const [frame, f] of FRAMES.entries()) {
    const sx = Math.round(16 - f.shadowW / 2);
    await call("draw", {
      path: HERO,
      frame,
      layer: 0,
      steps: [{ op: "ellipse", x: sx, y: 27, width: f.shadowW, height: 3, color: 20, filled: true }],
    });
    await call("draw", {
      path: HERO,
      frame,
      layer: 1,
      steps: [{ op: "pixmap", x: 0, y: 0, rows: buildLegsLayer(f), key: KEY }],
    });
    await call("draw", {
      path: HERO,
      frame,
      layer: 2,
      steps: [{ op: "pixmap", x: 0, y: 0, rows: buildBodyLayer(f), key: KEY }],
    });
  }

  await call("edit_frames", { path: HERO, action: "tag", tag: { name: "walk" } });
  console.log(await call("lint_sprite", { path: HERO }));

  console.log(
    await call("preview_animation", {
      path: HERO,
      scale: 5,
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
