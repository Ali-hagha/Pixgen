import * as fs from "node:fs/promises";
import * as path from "node:path";
import { z } from "zod";
import { unionBounds } from "../doc.js";
import { MAX_PIXELS_PER_STEP } from "../limits.js";
import {
  cropToContent,
  flipCanvas,
  LIGHTS,
  type ResizeAnchor,
  resizeCanvas,
  rotateCanvas,
  scaleCanvas,
} from "../ops.js";
import type { RecipeStep } from "../recipe.js";
import { findSprites, MAX_LISTED_SPRITES } from "../resources.js";
import { cloneCanvas, MAX_CANVAS_SIZE } from "../sprite.js";
import type { ToolContext } from "./context.js";
import { ANN, defaultName, safe, text } from "./context.js";
import {
  color,
  coord,
  editsArg,
  frameArg,
  framesArg,
  int,
  layerArg,
  offsetsArg,
  pathArg,
  stepsArg,
} from "./schemas.js";

/** Drawing and editing: set_pixels, fill_rect, draw, transform_sprite, resize_sprite, crop_sprite, clone_sprite, list_sprites, delete_sprite, undo, redo. */
export function registerDrawTools(ctx: ToolContext): void {
  const { server, ws, editAll, drawCall, assertWritable } = ctx;

  server.registerTool(
    "set_pixels",
    {
      description: "Set single pixels [[x, y, color], ...]; each must be on the canvas. For anything bigger, use draw.",
      annotations: ANN.writeIdempotent,
      inputSchema: {
        path: pathArg,
        pixels: z
          .array(z.tuple([coord(), coord(), color()]))
          .min(1)
          .max(MAX_PIXELS_PER_STEP),
        frame: frameArg,
        layer: layerArg,
      },
    },
    safe(async (a) =>
      drawCall(
        a.path,
        { frame: a.frame, layer: a.layer, call: { steps: [{ op: "pixels", pixels: a.pixels }] } },
        () => `Set ${a.pixels.length} pixel(s).`
      )
    )
  );

  server.registerTool(
    "fill_rect",
    {
      description:
        "Fill a single rectangle in place; pixels outside the canvas are trimmed. Reversible with undo; errors on out-of-palette colour index and returns filled pixel count. Use draw for multi-step shapes, masks, or outlines.",
      annotations: ANN.writeIdempotent,
      inputSchema: {
        path: pathArg,
        x: coord().describe("Left edge X coordinate"),
        y: coord().describe("Top edge Y coordinate"),
        width: coord().min(1).describe("Rectangle width in pixels"),
        height: coord().min(1).describe("Rectangle height in pixels"),
        colorIndex: color().describe("Palette index (0 = transparent) or colour name"),
        frame: frameArg,
        layer: layerArg,
      },
    },
    safe(async (a) => {
      const { x, y, width, height, colorIndex } = a;
      const steps = [{ op: "rect", x, y, width, height, color: colorIndex }];
      return drawCall(
        a.path,
        { frame: a.frame, layer: a.layer, call: { steps } },
        (done) => `Filled ${done[0]!.split(" ")[1]} pixel(s).`
      );
    })
  );

  server.registerTool(
    "draw",
    {
      description:
        "Apply drawing steps in order; if one fails, nothing changes. Colours are palette indices (0 = transparent) or names from the sprite's palette. Shapes may extend past the canvas and are trimmed.",
      annotations: ANN.write,
      inputSchema: {
        path: pathArg,
        steps: stepsArg.optional(),
        edits: editsArg,
        frame: frameArg,
        frames: framesArg,
        offsets: offsetsArg,
        layer: layerArg,
        light: z.enum(LIGHTS).optional().describe("Where shape steps are lit from (default top-left)"),
        tile: int()
          .min(0)
          .optional()
          .meta({ maximum: undefined })
          .describe("Tilesets: draw inside this tile, with (0, 0) at its top-left"),
        mask: z
          .strictObject({
            rect: z
              .tuple([coord(), coord(), coord().min(1), coord().min(1)])
              .optional()
              .describe("[x, y, width, height]"),
            colors: z.array(color()).min(1).optional(),
          })
          .optional()
          .describe("Only change pixels inside the rect and/or of these colours"),
      },
    },
    safe(async (a) => {
      const { steps, light, tile, mask } = a;
      if (!steps && !a.edits && !a.offsets) throw new Error("Give steps, edits or both.");
      if (!steps && (light || mask || tile !== undefined)) {
        throw new Error("light, mask and tile apply to new steps, not to edits. Saved steps keep the ones they had.");
      }
      const call = steps && { light, tile, mask, steps: steps as unknown as RecipeStep[] };
      return drawCall(
        a.path,
        { frame: a.frame, frames: a.frames, layer: a.layer, offsets: a.offsets, edits: a.edits, call },
        (done, kept) =>
          `Applied ${done.length} step(s): ${done.join(", ")} pixel(s)${kept ? `; mask kept ${kept} pixel(s) as they were` : ""}.`
      );
    })
  );

  server.registerTool(
    "transform_sprite",
    {
      description:
        "Flip (h or v), rotate clockwise (90, 180, 270) or scale up (2x, 3x...) the whole sprite: every frame and layer.",
      annotations: ANN.write,
      inputSchema: {
        path: pathArg,
        flip: z.enum(["h", "v"]).optional(),
        rotate: z.union([z.literal(90), z.literal(180), z.literal(270)]).optional(),
        scale: int().min(2).max(MAX_CANVAS_SIZE).optional(),
      },
    },
    safe(async (a) => {
      if (!a.flip && !a.rotate && !a.scale) throw new Error("Give flip, rotate or scale.");
      const sprite = await ws.loadSprite(a.path);
      if (sprite.tileset) {
        throw new Error(
          "This is a tileset: transforming the whole sheet would scramble its tiles. Redraw single tiles with draw's tile option."
        );
      }
      return editAll(a.path, (c) => {
        const from = `${c.width}x${c.height}`;
        const did: string[] = [];
        if (a.flip) {
          flipCanvas(c, a.flip);
          did.push(a.flip === "h" ? "flipped left-right" : "flipped top-bottom");
        }
        if (a.rotate) {
          rotateCanvas(c, a.rotate);
          did.push(`rotated ${a.rotate}°`);
        }
        if (a.scale) {
          scaleCanvas(c, a.scale);
          did.push(`scaled ${a.scale}x`);
        }
        const size = `${c.width}x${c.height}` === from ? "" : ` (${from} -> ${c.width}x${c.height})`;
        return `${did.join(", ").replace(/^./, (ch) => ch.toUpperCase())}${size}.`;
      });
    })
  );

  server.registerTool(
    "resize_sprite",
    {
      description:
        "Resize a sprite canvas (1..128 per side) in place without resampling, aligning existing pixels by anchor. Applies to all frames and layers (reversible with undo). Shrinking clips out-of-bounds pixels and reports the clipped count. Unlike crop_sprite, this sets an explicit target size.",
      annotations: ANN.writeIdempotent,
      inputSchema: {
        path: pathArg,
        width: int().min(1).max(MAX_CANVAS_SIZE).describe("New canvas width in pixels"),
        height: int().min(1).max(MAX_CANVAS_SIZE).describe("New canvas height in pixels"),
        anchor: z
          .enum(["top-left", "top", "top-right", "left", "center", "right", "bottom-left", "bottom", "bottom-right"])
          .optional()
          .default("top-left")
          .describe("Where existing pixels stay aligned when growing/shrinking"),
        clearSlice9IfInvalid: z
          .boolean()
          .optional()
          .default(false)
          .describe("Clear slice9 if shrinking invalidates insets instead of erroring"),
      },
    },
    safe(async (a) =>
      editAll(a.path, (c) => {
        const res = resizeCanvas(c, a.width, a.height, a.anchor as ResizeAnchor, {
          clearSlice9IfInvalid: a.clearSlice9IfInvalid,
        });
        const extras: string[] = [];
        if (res.clippedPixels > 0) extras.push(`${res.clippedPixels} non-transparent pixel(s) clipped`);
        if (res.clearedSlice9) extras.push("slice9 cleared");
        return `Resized '${c.name}' from ${res.oldWidth}x${res.oldHeight} to ${c.width}x${c.height} (anchor: ${a.anchor})${extras.length ? `; ${extras.join(", ")}` : ""}.`;
      })
    )
  );

  server.registerTool(
    "crop_sprite",
    {
      description:
        "Trim transparent borders in place around the combined content bounds of all frames and layers. Reversible with undo and adjusts slice9 insets; keeps optional padding. Errors if every pixel is transparent or if cropped size plus padding exceeds 128x128. Unlike resize_sprite, bounds are derived from artwork.",
      annotations: ANN.writeIdempotent,
      inputSchema: {
        path: pathArg,
        padding: int().min(0).optional().default(0).describe("Extra transparent border in pixels kept on every side"),
      },
    },
    safe(async (a) => {
      // Every frame and layer is cropped to the same box: the content of all of them together
      const bounds = unionBounds(await ws.loadSprite(a.path));
      return editAll(a.path, (c) => {
        const res = cropToContent(c, a.padding, bounds);
        return `Cropped '${c.name}' from ${res.oldWidth}x${res.oldHeight} to ${res.width}x${res.height} (origin was (${res.minX},${res.minY}), padding ${a.padding}).`;
      });
    })
  );

  server.registerTool(
    "clone_sprite",
    {
      description:
        "Copy a sprite file (all frames, layers, tags, and slice9) to a new path, e.g. for animation frames or variants. Refuses to overwrite dest unless overwrite is true. Returns source, destination, and name; use export_variants for colour-swapped copies.",
      annotations: ANN.write,
      inputSchema: {
        src: pathArg.describe("Source sprite file to copy"),
        dest: pathArg.describe("Destination sprite file path"),
        name: z.string().optional().describe("Optional new sprite name (default: destination filename)"),
        overwrite: z.boolean().optional().default(false).describe("Replace dest if it exists"),
      },
    },
    safe(async (a) => {
      await assertWritable(a.dest, a.overwrite);
      const srcCanvas = await ws.loadSprite(a.src);
      const copy = cloneCanvas(srcCanvas);
      copy.name = (a.name ?? defaultName(a.dest)).trim();
      if (!copy.name) throw new Error("Sprite name must be a non-empty string.");
      const savedAbs = await ws.saveSprite(a.dest, copy, { recipe: (await ws.loadRecipe(a.src)) ?? null });
      return text(
        `Cloned '${srcCanvas.name}' (${copy.width}x${copy.height}) from ${ws.display(ws.resolveRead(a.src))} to ${ws.display(savedAbs)} as '${copy.name}'.`
      );
    })
  );

  server.registerTool(
    "list_sprites",
    {
      description:
        "List .pxdef.json sprite files under the workspace root (or a subdirectory). Read-only; skips hidden folders, node_modules, dist, build, and coverage, and returns root-relative paths ready for other tools. Errors if dir does not exist or is not a directory.",
      annotations: ANN.readOnly,
      inputSchema: {
        dir: z.string().optional().describe("Subdirectory relative to root to search (default: workspace root)"),
        limit: int().min(1).max(MAX_LISTED_SPRITES).optional().default(100).describe("Maximum sprite paths to return"),
      },
    },
    safe(async (a) => {
      const targetDir = a.dir ? ws.resolveRead(a.dir) : (ws.root ?? process.cwd());
      let stat: import("node:fs").Stats;
      try {
        stat = await fs.stat(targetDir);
      } catch {
        throw new Error(`No directory at ${ws.display(targetDir)}.`);
      }
      if (!stat.isDirectory()) {
        throw new Error(`${ws.display(targetDir)} is not a directory.`);
      }
      const found = await findSprites(targetDir, a.limit);
      const displayDir = ws.display(targetDir);
      if (found.length === 0) return text(`No .pxdef.json sprites found in ${displayDir}.`);
      const shown = found.map((rel) => ws.display(path.join(targetDir, rel)));
      const note = found.length === a.limit ? ` (showing first ${a.limit}; raise limit to see more)` : "";
      return text(`Found ${shown.length} sprite(s) in ${displayDir}${note}:\n${shown.map((p) => `  ${p}`).join("\n")}`);
    })
  );

  server.registerTool(
    "delete_sprite",
    {
      description:
        "Delete a .pxdef.json sprite file inside the workspace root and clear its undo history. Cannot be undone; refuses non-.pxdef.json paths, directories, paths outside the root, and missing files.",
      annotations: ANN.write,
      inputSchema: {
        path: pathArg,
      },
    },
    safe(async (a) => {
      const abs = await ws.deleteSprite(a.path);
      return text(`Deleted sprite ${ws.display(abs)} and cleared its undo history.`);
    })
  );

  server.registerTool(
    "undo",
    {
      description:
        "Restore the previous version of a sprite (up to 20 steps; kept in .pixgen/history/ so it survives restarts).",
      annotations: ANN.history,
      inputSchema: { path: pathArg },
    },
    safe(async (a) => {
      const left = await ws.undo(a.path);
      return text(`Undone. ${left} more undo step(s) available for ${a.path}; redo puts it back.`);
    })
  );

  server.registerTool(
    "redo",
    {
      description: "Put back what undo took away (until the sprite is changed again).",
      annotations: ANN.history,
      inputSchema: { path: pathArg },
    },
    safe(async (a) => {
      const left = await ws.redo(a.path);
      return text(`Redone. ${left} more redo step(s) available for ${a.path}.`);
    })
  );
}
