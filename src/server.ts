import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MAX_CANVAS_SIZE, PixelStudioState } from "./canvas.js";
import { exportToDefold } from "./exporter.js";
import type { PixelTuple } from "./types.js";

function errorResult(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    content: [{ type: "text" as const, text: `Error: ${message}` }],
    isError: true,
  };
}

export function createPixgenServer(
  state: PixelStudioState = new PixelStudioState()
): McpServer {
  const server = new McpServer({
    name: "pixgen",
    version: "1.0.0",
  });

  server.registerTool(
    "create_canvas",
    {
      description:
        "Initialize a new indexed pixel-art canvas with top-left (0, 0) coordinates. " +
        "Default size is 16x16 (max recommended 32x32 for MVP). " +
        "Palette index 0 is always reserved for pure transparency (#00000000).",
      inputSchema: {
        name: z.string().min(1).describe("Sprite or canvas name"),
        width: z
          .number()
          .int()
          .min(1)
          .max(MAX_CANVAS_SIZE)
          .optional()
          .default(16)
          .describe("Canvas width in pixels (default 16, max recommended 32)"),
        height: z
          .number()
          .int()
          .min(1)
          .max(MAX_CANVAS_SIZE)
          .optional()
          .default(16)
          .describe("Canvas height in pixels (default 16, max recommended 32)"),
        palette: z
          .array(z.string())
          .optional()
          .describe(
            "Optional hex palette array. Index 0 must be #00000000 (transparent); all other entries must be opaque (#RRGGBB or #RRGGBBAA with FF alpha)."
          ),
      },
    },
    async ({ name, width, height, palette }) => {
      try {
        const canvas = state.createCanvas(name, width, height, palette);
        return {
          content: [
            {
              type: "text",
              text:
                `Created canvas '${canvas.name}' (${canvas.width}x${canvas.height}) ` +
                `with ${canvas.palette.length} palette colors:\n` +
                canvas.palette
                  .map(
                    (c, i) => `  [${i}] ${c}${i === 0 ? " (transparent)" : ""}`
                  )
                  .join("\n"),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "set_palette",
    {
      description:
        "Replace the active canvas palette. Index 0 must remain #00000000 (pure transparency), " +
        "and all other colors must be fully opaque to prevent edge halos.",
      inputSchema: {
        colors: z
          .array(z.string())
          .min(2)
          .describe(
            "Hex color array where index 0 is #00000000 and indices >= 1 are opaque hex colors."
          ),
      },
    },
    async ({ colors }) => {
      try {
        const { palette, clearedPixels } = state.setPalette(colors);
        const clearedNote =
          clearedPixels > 0
            ? ` Cleared ${clearedPixels} pixel(s) whose index exceeded the new palette size.`
            : "";
        return {
          content: [
            {
              type: "text",
              text:
                `Updated palette (${palette.length} colors).${clearedNote}\n` +
                palette
                  .map(
                    (c, i) => `  [${i}] ${c}${i === 0 ? " (transparent)" : ""}`
                  )
                  .join("\n"),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "set_pixels",
    {
      description:
        "Batch-set individual pixels using [[x, y, colorIndex], ...] with top-left (0, 0) origin.",
      inputSchema: {
        pixels: z
          .array(
            z.tuple([
              z.number().int().min(0),
              z.number().int().min(0),
              z.number().int().min(0),
            ])
          )
          .min(1)
          .describe("Array of [x, y, colorIndex] tuples."),
      },
    },
    async ({ pixels }) => {
      try {
        const canvas = state.getCanvas();
        const { updatedCount } = state.setPixels(pixels as PixelTuple[]);
        return {
          content: [
            {
              type: "text",
              text: `Updated ${updatedCount} pixel(s) on canvas '${canvas.name}'.`,
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "fill_rect",
    {
      description:
        "Fill a solid rectangle at top-left (x, y) with width x height using colorIndex.",
      inputSchema: {
        x: z.number().int().min(0).describe("Top-left X coordinate"),
        y: z.number().int().min(0).describe("Top-left Y coordinate"),
        width: z.number().int().min(1).describe("Rectangle width in pixels"),
        height: z.number().int().min(1).describe("Rectangle height in pixels"),
        colorIndex: z
          .number()
          .int()
          .min(0)
          .describe("Palette color index to fill with"),
      },
    },
    async ({ x, y, width, height, colorIndex }) => {
      try {
        const canvas = state.getCanvas();
        const { updatedCount } = state.fillRect(
          x,
          y,
          width,
          height,
          colorIndex
        );
        return {
          content: [
            {
              type: "text",
              text: `Filled ${width}x${height} rectangle (${updatedCount} pixels) at (${x}, ${y}) with color [${colorIndex}] on canvas '${canvas.name}'.`,
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "get_ascii_preview",
    {
      description:
        "Return a compact ASCII preview of the active canvas with row/column rulers and palette legend so you can verify alignment before exporting.",
      inputSchema: {},
    },
    async () => {
      try {
        const preview = state.getAsciiPreview();
        return {
          content: [{ type: "text", text: preview }],
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "export_to_defold",
    {
      description:
        "Export the active canvas as <spriteName>.png and <spriteName>.atlas (with extrude_borders: 2) into outputDir. " +
        "Also checks nearby game.project for nearest texture filtering.",
      inputSchema: {
        outputDir: z
          .string()
          .min(1)
          .describe("Target directory path for the exported .png and .atlas"),
        spriteName: z
          .string()
          .min(1)
          .describe("Base filename (without extension) for the exported sprite"),
      },
    },
    async ({ outputDir, spriteName }) => {
      try {
        const canvas = state.getCanvas();
        const result = await exportToDefold(canvas, outputDir, spriteName);

        const lines = [
          `Exported '${canvas.name}' (${canvas.width}x${canvas.height}):`,
          `  PNG:   ${result.pngPath}`,
          `  Atlas: ${result.atlasPath} (image: "${result.atlasImageResourcePath}")`,
        ];

        if (result.projectCheck.found) {
          if (result.projectCheck.isNearest) {
            lines.push(
              `  Defold check: OK (nearest texture filtering enabled in ${result.projectCheck.gameProjectPath})`
            );
          } else if (result.projectCheck.warning) {
            lines.push(`  WARNING: ${result.projectCheck.warning}`);
          }
        } else {
          lines.push(
            `  Defold check: No game.project found in parent directories. Ensure default_texture_min_filter = nearest and default_texture_mag_filter = nearest in your Defold game.project.`
          );
        }

        return {
          content: [{ type: "text", text: lines.join("\n") }],
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  return server;
}
