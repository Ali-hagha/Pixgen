import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

/** Sent to clients on connection, so agents learn the workflow without a user picking a prompt. */
export const INSTRUCTIONS = [
  "Pixgen draws indexed pixel art. Sprites are small files; pixels are palette indices, (0, 0) is top-left, 0 is transparent.",
  "",
  "Usual order: choose a palette (list_palettes, or create_palette for your own), create_sprite, draw, then look at the result with preview and fix it before exporting. Always look: drawing without previewing gives poor art.",
  "Every change to a sprite file can be reverted with undo. Paths are relative to the Pixgen root.",
  "Animations are frames inside one sprite file: draw takes a frame number, and the export tools turn its tags into animations.",
  "",
  "3D-looking objects that turn (sprite stacks): flat horizontal slices drawn bottom to top, each a little higher on screen. Use create_palette, then create_stack to draw every slice and see the result in one call; fix single slices with draw and check with preview_stack.",
  "- Height on screen is about slices x layerSpacing. Real objects are often lower than expected: a car about 28px wide needs roughly 13 slices.",
  "- Centre the object on the canvas with its front facing up (y = 0), so it turns in place.",
  "- Walls are the edges of slices. Put side details (wheels, windows, lights) on the outermost pixels, at least 2px deep, or they flicker when turned.",
  "- A slice hides whatever is under it. Make upper slices smaller to show the tops of lower ones, such as a hood in front of a cabin.",
].join("\n");

/** Workflow prompts that clients can offer to users. */
export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "create-pixel-sprite",
    {
      title: "Create Pixel Sprite",
      description: "Step-by-step workflow for crafting a clean, readable pixel-art sprite in Pixgen.",
      argsSchema: {
        subject: z.string().optional().describe("What the sprite represents (e.g. 'iron sword', 'slime enemy')"),
        size: z.string().optional().describe("Target canvas size (e.g. '16x16', '24x24')"),
        palettePreset: z.string().optional().describe("Starter palette preset key or profile path"),
      },
    },
    async (args) => {
      const subject = args.subject || "pixel-art sprite";
      const size = args.size || "16x16";
      const palNote = args.palettePreset
        ? `Use palette preset/profile "${args.palettePreset}".`
        : "Call `list_palettes` (or `load_palette_profile` on a project palette file) to pick a restrained palette first.";
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Create a ${size} pixel-art sprite for: ${subject}.`,
                "",
                "Follow this workflow carefully:",
                `1. Palette: ${palNote}`,
                `2. Setup: Call \`create_sprite\` at ${size} (do not mix raw hexes outside the palette).`,
                "3. Silhouette & massing: Block out the primary silhouette cleanly using `draw` (`pixmap`, `ellipse`, `rect`, `rounded_rect`, or `line` + `fill`), keeping 1-2 px transparent margin if an outline will be added.",
                "4. Shading & highlights: Add form volume (top-left light source convention unless specified) using midtones, core shadows, and 1-2px specular accents; avoid noisy dithering or orphan 1px pixels.",
                "5. Outline: Apply `outline` or `sel_outline` (or intentional dark silhouette edges) so the sprite reads against varied backgrounds.",
                "6. Inspect & lint: Call BOTH `preview` (scale >= 8) and `lint_sprite` to verify readability, contrast, fill ratio, and orphan count.",
                "7. Refine & export: Fix any issues with `draw`/`crop_sprite`/`undo`, then export (`export_png`, `export_to_defold`, or `export_spritesheet`).",
              ].join("\n"),
            },
          },
        ],
      };
    }
  );

  server.registerPrompt(
    "create-ui-panel",
    {
      title: "Create 9-Slice UI Panel",
      description: "Workflow for building a 9-slice UI button or panel plus interactive state variants.",
      argsSchema: {
        subject: z.string().optional().describe("UI element name (e.g. 'primary button', 'dialog panel')"),
        size: z.string().optional().describe("Base canvas size before 9-slice stretching (e.g. '24x24')"),
      },
    },
    async (args) => {
      const subject = args.subject || "UI panel";
      const size = args.size || "24x24";
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Build a reusable 9-slice ${subject} (${size}).`,
                "",
                "Workflow:",
                "1. Inspect available palettes with `list_palettes` or `load_palette_profile`.",
                `2. Call \`create_sprite\` (${size}) with explicit \`slice9\` insets \`[left, top, right, bottom]\` matching border + corner bevel thickness.`,
                "3. Use `draw` with the `panel` step (`fill`, `outline`, `highlight`, `shadow`, `bottom`, `cut`) to construct crisp corners and borders.",
                "4. Visually verify guides by calling `preview` with `showSlice9: true` and `scale: 8`, plus `lint_sprite`.",
                "5. Use `export_variants` with `replaceMap` to generate consistent interactive states (e.g., hover, pressed, disabled) or colour themes cleanly, and verify slice9 metadata in `export_spritesheet` if needed.",
              ].join("\n"),
            },
          },
        ],
      };
    }
  );

  server.registerPrompt(
    "create-animation-frames",
    {
      title: "Create Animation Frames",
      description:
        "Workflow for a multi-frame sprite animation in one file: frames, timing, tags, preview and export to sheets, Defold or Godot.",
      argsSchema: {
        subject: z.string().optional().describe("Animation name/subject (e.g. 'player_walk', 'coin_spin')"),
        frames: z.string().optional().describe("Number of frames (e.g. '4')"),
      },
    },
    async (args) => {
      const subject = args.subject || "character animation";
      const frameCount = args.frames || "4";
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Author a ${frameCount}-frame animation for: ${subject}, as one sprite file with frames.`,
                "",
                "Workflow:",
                "1. Create the sprite and polish frame 0 first so proportions, palette and the anchor (feet, pivot) are locked.",
                `2. Add the other frames with \`edit_frames\` (action \`duplicate\`, count ${Number(frameCount) - 1 || 1}) so each starts as a copy, and set \`durationMs\` per frame with action \`timing\`.`,
                "3. Change the pose in each frame with `draw` and its `frame` argument (`shift`, `pixmap`, `sel_outline`), keeping the anchor still. Use `edit_layers` if a separate outline or effect layer helps.",
                "4. Check motion with `preview_animation` (onion skin shows the frame before; `gifPath` writes a GIF) and `lint_sprite`, and fix jumps or jitter.",
                "5. Name loops with `edit_frames` action `tag` (e.g. idle, walk; direction pingpong for back-and-forth), then export with `export_spritesheet`, `export_defold_atlas` or `export_to_godot`: tags become animations.",
              ].join("\n"),
            },
          },
        ],
      };
    }
  );

  server.registerPrompt(
    "create-sprite-stack",
    {
      title: "Create Sprite Stack",
      description: "Workflow for building a 3D-looking object from stacked flat slices, then previewing it turning.",
      argsSchema: {
        subject: z.string().optional().describe("The object to build (e.g. 'police car', 'wooden crate')"),
        size: z.string().optional().describe("Slice canvas size (e.g. '32x32')"),
        slices: z.string().optional().describe("Approximate number of slices (e.g. '10')"),
      },
    },
    async (args) => {
      const subject = args.subject || "small object";
      const size = args.size || "32x32";
      const slices = args.slices || "8-12";
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Build a sprite stack of: ${subject} (${size} slices, about ${slices} of them).`,
                "",
                "A sprite stack is a set of horizontal cross-sections, drawn bottom to top with a small upward offset.",
                "",
                "Workflow:",
                "1. Proportions: decide the width, length and height in pixels first. Height on screen is about slices x layerSpacing, so a low object needs few slices.",
                "2. Palette: make one palette for every slice with `create_palette` (or pick one from `list_palettes`). Keep touching parts clearly different in brightness.",
                `3. Draw: call \`create_stack\` with every slice from bottom to top at ${size}, the object centred and its front facing up. Use \`from\` to build on an earlier slice and \`repeat\` for straight walls.`,
                "4. Details: only the edges of a slice show as walls, so put side details (wheels, windows, lights) on the outermost pixels, at least 2px deep so they do not flicker when turned.",
                "5. Inspect: look at the image `create_stack` returns, then call `preview_stack` with `grayscale: true`. Check every angle for proportions, readable details and a clear front, and fix every thin detail the reply warns about.",
                "6. Refine: fix slices with `draw` and preview again until it reads well at every angle.",
                "7. Export: `export_stack` for engines that stack slices at runtime, `export_defold_atlas` for Defold, and `preview_stack` with `outGifPath` for a turning GIF.",
              ].join("\n"),
            },
          },
        ],
      };
    }
  );
}
