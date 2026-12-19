// Shared by the sprite stack examples: builds a stack through Pixgen's MCP tools, the same way an AI agent would.
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const server = fileURLToPath(new URL("../dist/index.js", import.meta.url));

/** Colour names -> palette indices, from the example's palette.json (0 is always transparent). */
export async function loadColors(dir) {
  const palette = JSON.parse(await fs.readFile(path.join(dir, "palette.json"), "utf8"));
  return Object.fromEntries(palette.colors.map((c, i) => [c.name, i + 1]));
}

/**
 * Draws each slice (a list of `draw` steps, bottom slice first), then writes the slice sheet, turntable, GIF and
 * engine strip into dir.
 */
export async function buildStack({ dir, name, size, slices, look, scale }) {
  const client = new Client({ name: `${name}-example`, version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [server, "--root", dir], stderr: "inherit" })
  );

  async function call(tool, args) {
    const result = await client.callTool({ name: tool, arguments: args });
    const message = result.content.find((c) => c.type === "text")?.text ?? "";
    if (result.isError) throw new Error(`${tool}: ${message}`);
    return message;
  }

  try {
    await call("create_stack", {
      dir: "slices",
      width: size,
      height: size,
      paletteProfile: "palette.json",
      slices: slices.map((steps) => ({ steps })),
      ...look,
      overwrite: true,
    });
    const paths = slices.map((_, z) => `slices/slice_${String(z).padStart(2, "0")}.pxdef.json`);
    console.log(
      await call("render_sheet", {
        paths,
        columns: 5,
        scale: Math.max(1, Math.round(128 / size)),
        background: "#7F8B99",
        outPath: "slices.png",
      })
    );
    console.log(
      await call("preview_stack", {
        paths,
        ...look,
        scale,
        frames: 8,
        outPath: "turntable.png",
        outGifPath: `${name}.gif`,
        gifFrames: 48,
        fps: 12.5,
      })
    );
    console.log(await call("export_stack", { paths, ...look, outputDir: ".", name }));
  } finally {
    await client.close();
  }
}
