// Generates .github/social-preview.png (1280x640) using Pixgen's own sprite parser, stack renderer, and bitmap fonts.
// Run from the repository root with: node scripts/make-social-preview.mjs
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { PNG } from "pngjs";
import { drawText, measureText } from "../dist/ops/text.js";
import { parseHexColor } from "../dist/palette.js";
import { newCanvas, parseSprite } from "../dist/sprite.js";
import { renderStackFrames } from "../dist/stack.js";

const W = 320;
const H = 160;
const SCALE = 4;

// Sweetie 16 RGBA lookup
const rgb = (hex) => {
  const { rgba } = parseHexColor(hex);
  return [rgba.r, rgba.g, rgba.b, 255];
};

const BG = rgb("#1a1c2c");
const BG_MID = rgb("#212640");
const PANEL = rgb("#252a45");
const BORDER = rgb("#333c57");
const ACCENT = rgb("#41a6f6");
const CYAN = rgb("#73eff7");
const WHITE = rgb("#f4f4f4");
const LIGHT = rgb("#94b0c2");
const YELLOW = rgb("#ffcd75");
const SHADOW = rgb("#11121d");
const SHADOW_LOGO = rgb("#5d275d");
const RED = rgb("#b13e53");
const GREEN = rgb("#a7f070");
const ORANGE = rgb("#ef7d57");
const BLUE = rgb("#3b5dc9");

const out = new Uint8Array(W * H * 4);

function setPx(x, y, c) {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 4;
  if (c[3] === 0) return;
  out[i] = c[0];
  out[i + 1] = c[1];
  out[i + 2] = c[2];
  out[i + 3] = 255;
}

function fillRect(x, y, w, h, c) {
  for (let py = y; py < y + h; py++) {
    for (let px = x; px < x + w; px++) setPx(px, py, c);
  }
}

function strokeRect(x, y, w, h, c) {
  fillRect(x, y, w, 1, c);
  fillRect(x, y + h - 1, w, 1, c);
  fillRect(x, y, 1, h, c);
  fillRect(x + w - 1, y, 1, h, c);
}

function blitRgba(buf, bw, bh, dx, dy) {
  for (let sy = 0; sy < bh; sy++) {
    for (let sx = 0; sx < bw; sx++) {
      const si = (sy * bw + sx) * 4;
      if (buf[si + 3] < 128) continue;
      setPx(dx + sx, dy + sy, [buf[si], buf[si + 1], buf[si + 2], 255]);
    }
  }
}

function drawTextScaled(text, x, y, color, font = "5x7", scale = 1) {
  const { width, height } = measureText(text, font);
  const c = newCanvas("text", width + 2, height + 2, ["#00000000", "#FFFFFF"]);
  drawText(c, 0, 0, text, 1, font);
  for (let py = 0; py < c.height; py++) {
    for (let px = 0; px < c.width; px++) {
      if (c.pixels[py][px] === 0) continue;
      fillRect(x + px * scale, y + py * scale, scale, scale, color);
    }
  }
}

function drawPill(text, x, y, fill, border, textColor) {
  const { width } = measureText(text, "3x5");
  const w = width + 6;
  const h = 9;
  fillRect(x + 1, y, w - 2, h, fill);
  fillRect(x, y + 1, w, h - 2, fill);
  fillRect(x + 1, y, w - 2, 1, border);
  fillRect(x + 1, y + h - 1, w - 2, 1, border);
  fillRect(x, y + 1, 1, h - 2, border);
  fillRect(x + w - 1, y + 1, 1, h - 2, border);
  drawTextScaled(text, x + 3, y + 2, textColor, "3x5", 1);
  return w;
}

function drawShadowEllipse(cx, cy, rx, ry) {
  for (let y = -ry; y <= ry; y++) {
    for (let x = -rx; x <= rx; x++) {
      const nx = x / rx;
      const ny = y / ry;
      if (nx * nx + ny * ny <= 1) setPx(cx + x, cy + y, SHADOW);
    }
  }
}

async function loadSliceStack(dir) {
  const names = (await fs.readdir(dir)).filter((n) => n.endsWith(".pxdef.json")).sort();
  return Promise.all(names.map(async (n) => parseSprite(await fs.readFile(path.join(dir, n), "utf8"))));
}

// 1. Background with subtle dithered gradient + faint pixel grid on the right
const BAYER = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const t = y / H;
    const useMid = t * 16 > BAYER[y % 4][x % 4] + 2;
    setPx(x, y, useMid ? BG_MID : BG);
    if (x >= 166 && y >= 10 && y < H - 10 && (x % 16 === 0 || y % 16 === 0)) {
      if ((x + y) % 2 === 0) setPx(x, y, rgb("#29304f"));
    }
  }
}

// Subtle angled accent bar & border frame
strokeRect(3, 3, W - 6, H - 6, BORDER);
strokeRect(5, 5, W - 10, H - 10, rgb("#29366f"));
fillRect(3, 3, 2, 2, ACCENT);
fillRect(W - 5, 3, 2, 2, ACCENT);
fillRect(3, H - 5, 2, 2, ACCENT);
fillRect(W - 5, H - 5, 2, 2, ACCENT);

// 2. Hero title (drawn with Pixgen's own 5x7 font at 4x inside the 320x160 canvas)
drawTextScaled("PIXGEN", 16, 17, SHADOW_LOGO, "5x7", 4);
drawTextScaled("PIXGEN", 14, 15, WHITE, "5x7", 4);
// Accent underline with colour swatch bar
fillRect(14, 46, 26, 2, RED);
fillRect(42, 46, 22, 2, ORANGE);
fillRect(66, 46, 20, 2, YELLOW);
fillRect(88, 46, 20, 2, GREEN);
fillRect(110, 46, 20, 2, ACCENT);
fillRect(132, 46, 20, 2, BLUE);

// Subtitle and tagline
drawTextScaled("PIXEL ART MCP SERVER", 14, 53, CYAN, "5x7", 1);
drawTextScaled("EXACT PIXELS. PALETTES. STACKS.", 14, 65, LIGHT, "3x5", 1);

// Engine export badges
let bx = 14;
bx += drawPill("GODOT", bx, 76, PANEL, ACCENT, WHITE) + 4;
bx += drawPill("DEFOLD", bx, 76, PANEL, ORANGE, WHITE) + 4;
bx += drawPill("ASEPRITE", bx, 76, PANEL, GREEN, WHITE) + 4;
drawPill("TILED", bx, 76, PANEL, YELLOW, WHITE);

// 3. RPG kit 6x2 icon strip on the lower left
const RPG_ORDER = [
  "sword",
  "shield",
  "potion_red",
  "potion_blue",
  "potion_green",
  "heart",
  "gem",
  "coin",
  "key",
  "chest_closed",
  "chest_open",
  "slime",
];
const rpgBoxX = 14;
const rpgBoxY = 93;
fillRect(rpgBoxX, rpgBoxY, 134, 50, rgb("#171928"));
strokeRect(rpgBoxX, rpgBoxY, 134, 50, BORDER);
for (let i = 0; i < RPG_ORDER.length; i++) {
  const sprite = parseSprite(await fs.readFile(`examples/rpg-kit/sprites/${RPG_ORDER[i]}.pxdef.json`, "utf8"));
  const col = i % 6;
  const row = Math.floor(i / 6);
  const dx = rpgBoxX + 5 + col * 21;
  const dy = rpgBoxY + 5 + row * 21;
  fillRect(dx, dy, 19, 19, PANEL);
  strokeRect(dx, dy, 19, 19, rgb("#2e3759"));
  for (let sy = 0; sy < sprite.height; sy++) {
    for (let sx = 0; sx < sprite.width; sx++) {
      const ci = sprite.pixels[sy][sx];
      if (ci === 0) continue;
      setPx(dx + 1 + sx, dy + 1 + sy, rgb(sprite.palette[ci]));
    }
  }
}

// 4. Sprite stack showcase on the right half (rendered with renderStackFrames)
const lighthouse = renderStackFrames(await loadSliceStack("examples/lighthouse/slices"), [32], {
  layerSpacing: 1,
  yScale: 0.72,
  background: "transparent",
  groundShadow: true,
});
const sportsCar = renderStackFrames(await loadSliceStack("examples/sports-car/slices"), [135], {
  layerSpacing: 1,
  yScale: 0.72,
  background: "transparent",
  groundShadow: true,
});
const policeCar = renderStackFrames(await loadSliceStack("examples/police-car/slices"), [220], {
  layerSpacing: 1.25,
  yScale: 0.72,
  background: "transparent",
  groundShadow: true,
});

// Soft pedestal stage on the right
fillRect(164, 14, 142, 132, rgb("#171928"));
strokeRect(164, 14, 142, 132, BORDER);
drawTextScaled("SPRITE STACKS", 172, 20, LIGHT, "3x5", 1);
fillRect(172, 27, 126, 1, BORDER);

// Lighthouse (right, cleanly framed inside the stage)
const lhX = 248;
const lhY = 36;
drawShadowEllipse(lhX + Math.floor(lighthouse.width / 2), lhY + lighthouse.height - 8, 17, 5);
blitRgba(lighthouse.frames[0], lighthouse.width, lighthouse.height, lhX, lhY);

// Sports car (upper-left of stack stage)
const scX = 176;
const scY = 35;
drawShadowEllipse(scX + Math.floor(sportsCar.width / 2), scY + sportsCar.height - 10, 26, 8);
blitRgba(sportsCar.frames[0], sportsCar.width, sportsCar.height, scX, scY);

// Police car (lower-left of stack stage)
const pcX = 192;
const pcY = 92;
drawShadowEllipse(pcX + Math.floor(policeCar.width / 2), pcY + policeCar.height - 5, 16, 5);
blitRgba(policeCar.frames[0], policeCar.width, policeCar.height, pcX, pcY);

// Bottom caption inside the frame, clear of the lighthouse base
drawTextScaled("GITHUB.COM/ALI-HAGHA/PIXGEN", 172, 136, rgb("#566c86"), "3x5", 1);

// 5. Upscale 4x to 1280x640 PNG
const png = new PNG({ width: W * SCALE, height: H * SCALE });
for (let y = 0; y < H * SCALE; y++) {
  const sy = Math.floor(y / SCALE);
  for (let x = 0; x < W * SCALE; x++) {
    const sx = Math.floor(x / SCALE);
    const si = (sy * W + sx) * 4;
    const di = (y * W * SCALE + x) * 4;
    png.data[di] = out[si];
    png.data[di + 1] = out[si + 1];
    png.data[di + 2] = out[si + 2];
    png.data[di + 3] = 255;
  }
}

await fs.writeFile(".github/social-preview.png", PNG.sync.write(png));
console.log(
  `Wrote .github/social-preview.png (${png.width}x${png.height}) — ` +
    `lighthouse ${lighthouse.width}x${lighthouse.height}, ` +
    `sportsCar ${sportsCar.width}x${sportsCar.height}, ` +
    `policeCar ${policeCar.width}x${policeCar.height}`
);
