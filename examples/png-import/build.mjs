// Cleaning up a PNG from elsewhere through Pixgen's MCP tools: import input/mushroom.png onto the sweetie16 palette,
// find what's wrong with lint_sprite and get_ascii_preview, fix it with draw, and export.
// Run from the repository root with: npm run example:png-import
import * as fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = fileURLToPath(new URL(".", import.meta.url));
const server = fileURLToPath(new URL("../../dist/index.js", import.meta.url));

const client = new Client({ name: "png-import-example", version: "1.0.0" });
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

const IMPORTED = "sprites/imported.pxdef.json";
const CLEAN = "sprites/mushroom.pxdef.json";

/** Orphan pixels from lint_sprite's report, e.g. "(14,12), (1,13)". */
function orphans(lint) {
  const line = lint.split("\n").find((l) => l.includes("orphan")) ?? "";
  return [...line.matchAll(/\((\d+),(\d+)\)/g)].map((m) => [Number(m[1]), Number(m[2])]);
}

try {
  await fs.mkdir(`${dir}/sprites`, { recursive: true });

  // 1. Import: half-transparent pixels go one way or the other, colours snap to the palette
  console.log(await call("import_png", { png: "input/mushroom.png", path: IMPORTED, palettePreset: "sweetie16" }));
  await call("clone_sprite", { src: IMPORTED, dest: CLEAN, name: "mushroom", overwrite: true });

  // 2. Find the problems: lint names the stray pixels, the ASCII preview shows the halo
  const lint = await call("lint_sprite", { path: CLEAN });
  console.log(lint);
  console.log(await call("get_ascii_preview", { path: CLEAN }));

  // 3. Fix: clear the strays lint found, and the outline-coloured halo pixels that stick out of the silhouette
  //    (read off the ASCII preview: the solid parts of the anti-aliasing became opaque on import)
  const halo = [
    [6, 0],
    [3, 1],
    [0, 4],
    [2, 10],
    [13, 10],
    [3, 11],
    [3, 13],
    [12, 13],
    [5, 15],
    [7, 15],
    [9, 15],
  ];
  const clear = [...orphans(lint), ...halo].map(([x, y]) => [x, y, 0]);
  console.log(await call("draw", { path: CLEAN, steps: [{ op: "pixels", pixels: clear }] }));
  console.log(await call("lint_sprite", { path: CLEAN }));

  // 4. Before and after, and the export
  console.log(await call("render_sheet", { paths: [IMPORTED, CLEAN], outPath: "before_after.png", scale: 8 }));
  console.log(await call("export_png", { path: CLEAN, outputDir: "out" }));
} finally {
  await client.close();
}
