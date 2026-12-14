import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { PNG } from "pngjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { PixelStudioState } from "../dist/canvas.js";
import { validatePalette, parseHexColor } from "../dist/palette.js";
import { exportToDefold } from "../dist/exporter.js";

describe("Palette validation", () => {
  it("normalizes #RGB, #RRGGBB, and #RRGGBBAA", () => {
    assert.deepEqual(parseHexColor("#f0a").rgba, {
      r: 255,
      g: 0,
      b: 170,
      a: 255,
    });
    assert.equal(parseHexColor("#1a1c2c").normalized, "#1A1C2CFF");
    assert.equal(parseHexColor("#00000000").normalized, "#00000000");
  });

  it("enforces index 0 transparent and rejects partial alpha", () => {
    assert.throws(() => validatePalette(["#000000FF", "#FFFFFF"]));
    assert.throws(() => validatePalette(["#00000000", "#FF000080"]));
    assert.throws(() => validatePalette(["#00000000", "#00000000"]));
    assert.deepEqual(
      validatePalette(["#00000000", "#1a1c2c", "#B13E53", "#FFFFFF"]),
      ["#00000000", "#1A1C2CFF", "#B13E53FF", "#FFFFFFFF"]
    );
  });
});

describe("Canvas drawing & ASCII preview", () => {
  it("initializes 16x16 grid with top-left (0,0) and supports batch pixels + fill_rect", () => {
    const state = new PixelStudioState();
    const canvas = state.createCanvas("potion", 16, 16, [
      "#00000000",
      "#1A1C2C",
      "#B13E53",
      "#FFFFFF",
    ]);
    assert.equal(canvas.width, 16);
    assert.equal(canvas.height, 16);
    assert.equal(canvas.pixels[0][0], 0);

    state.fillRect(5, 5, 4, 4, 2);
    state.setPixels([
      [0, 0, 1],
      [6, 6, 3],
    ]);

    assert.equal(canvas.pixels[0][0], 1);
    assert.equal(canvas.pixels[5][5], 2);
    assert.equal(canvas.pixels[6][6], 3);

    const preview = state.getAsciiPreview();
    assert.match(preview, /Canvas: potion \(16x16\)/);
    assert.match(preview, /00: 1\.\.\.\.\.\.\.\.\.\.\.\.\.\.\./);
    assert.match(preview, /05: \.\.\.\.\.2222\.\.\.\.\.\.\./);
    assert.match(preview, /06: \.\.\.\.\.2322\.\.\.\.\.\.\./);
  });

  it("rejects out-of-bounds coordinates and invalid color indices", () => {
    const state = new PixelStudioState();
    state.createCanvas("test", 8, 8);
    assert.throws(() => state.setPixels([[8, 0, 1]]));
    assert.throws(() => state.setPixels([[0, 0, 99]]));
    assert.throws(() => state.fillRect(6, 6, 4, 4, 1));
  });
});

describe("Defold PNG & Atlas exporter", () => {
  it("writes RGBA PNG, .atlas with extrude_borders: 2, and warns on non-nearest game.project", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-test-"));
    try {
      // Create a Defold game.project with linear filtering (should trigger warning)
      await fs.writeFile(
        path.join(tmpRoot, "game.project"),
        "[graphics]\ndefault_texture_min_filter = linear\ndefault_texture_mag_filter = linear\n",
        "utf8"
      );

      const state = new PixelStudioState();
      const canvas = state.createCanvas("health_potion", 16, 16, [
        "#00000000",
        "#1A1C2C",
        "#B13E53",
        "#FFFFFF",
      ]);
      state.setPixels([[1, 2, 2]]);

      const outDir = path.join(tmpRoot, "assets", "generated");
      const res = await exportToDefold(canvas, outDir, "health_potion");

      // Check PNG pixel values
      const pngBytes = await fs.readFile(res.pngPath);
      const parsed = PNG.sync.read(pngBytes);
      assert.equal(parsed.width, 16);
      assert.equal(parsed.height, 16);
      // (0,0) should be transparent
      assert.equal(parsed.data[3], 0);
      // (1,2) should be #B13E53FF
      const idx = (2 * 16 + 1) * 4;
      assert.equal(parsed.data[idx], 0xb1);
      assert.equal(parsed.data[idx + 1], 0x3e);
      assert.equal(parsed.data[idx + 2], 0x53);
      assert.equal(parsed.data[idx + 3], 0xff);

      // Check .atlas content
      const atlasText = await fs.readFile(res.atlasPath, "utf8");
      assert.match(atlasText, /image: "\/assets\/generated\/health_potion\.png"/);
      assert.match(atlasText, /extrude_borders: 2/);

      // Check game.project warning
      assert.equal(res.projectCheck.found, true);
      assert.equal(res.projectCheck.isNearest, false);
      assert.ok(res.projectCheck.warning);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("MCP stdio server end-to-end (Phase 1 Exit Criteria)", () => {
  it("creates a 16x16 health potion with a 4-color palette, previews it, and exports to Defold", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "pixgen-mcp-"));
    const transport = new StdioClientTransport({
      command: "node",
      args: ["dist/index.js"],
    });
    const client = new Client({
      name: "pixgen-test-client",
      version: "1.0.0",
    });

    try {
      await fs.writeFile(
        path.join(tmpRoot, "game.project"),
        "[graphics]\ndefault_texture_min_filter = nearest\ndefault_texture_mag_filter = nearest\n",
        "utf8"
      );

      await client.connect(transport);
      const tools = await client.listTools();
      const toolNames = tools.tools.map((t) => t.name).sort();
      assert.deepEqual(toolNames, [
        "create_canvas",
        "export_to_defold",
        "fill_rect",
        "get_ascii_preview",
        "set_palette",
        "set_pixels",
      ]);

      await client.callTool({
        name: "create_canvas",
        arguments: {
          name: "health_potion",
          width: 16,
          height: 16,
          palette: ["#00000000", "#1A1C2C", "#B13E53", "#FFFFFF"],
        },
      });

      await client.callTool({
        name: "fill_rect",
        arguments: { x: 5, y: 6, width: 6, height: 7, colorIndex: 2 },
      });

      await client.callTool({
        name: "set_pixels",
        arguments: {
          pixels: [
            [6, 7, 3],
            [6, 8, 3],
          ],
        },
      });

      const previewRes = await client.callTool({
        name: "get_ascii_preview",
        arguments: {},
      });
      assert.match(previewRes.content[0].text, /Canvas: health_potion \(16x16\)/);

      const exportRes = await client.callTool({
        name: "export_to_defold",
        arguments: {
          outputDir: path.join(tmpRoot, "assets", "sprites"),
          spriteName: "health_potion",
        },
      });
      assert.match(exportRes.content[0].text, /Defold check: OK/);

      const pngStat = await fs.stat(
        path.join(tmpRoot, "assets", "sprites", "health_potion.png")
      );
      const atlasStat = await fs.stat(
        path.join(tmpRoot, "assets", "sprites", "health_potion.atlas")
      );
      assert.ok(pngStat.isFile());
      assert.ok(atlasStat.isFile());
    } finally {
      await client.close();
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });
});
