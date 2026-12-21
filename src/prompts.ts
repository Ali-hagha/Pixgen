import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

/** Sent to clients on connection, so agents learn the workflow without a user picking a prompt. */
export const INSTRUCTIONS = [
  "Pixgen draws indexed pixel art. Sprites are small files; pixels are palette indices, (0, 0) is top-left, 0 is transparent.",
  "",
  "Usual order: choose a palette (list_palettes, or create_palette for your own), create_sprite, draw, then look at the result with preview and fix it before exporting. Always look: drawing without previewing gives poor art.",
  'One drawing is a draft. Make at least two passes of looking and fixing: preview with review: true shows game size, greyscale and silhouette, and lint_sprite points at likely slips. After redrawing part of a sprite, preview with against: "previous", and undo if the old version was better.',
  "Build rounded, tapered or organic things from draw's shape step: one per part (body, leaf, limb), back to front, each with its own ramp and outline. It shades every part from the same light. Use rect and pixmap for hard edges, and place pixels by hand for details and parts under about 6px.",
  "After a part, add its folds, markings and material with clip: {last: true}, which keeps a step inside that part: shade for shadows and folds, texture for wood or weave. Draw the part in a middle colour of its ramp first, so there is room to go darker and lighter.",
  "Give each part's steps an id (body, leaf), and use colour and ramp names from the palette. To fix a part, don't redraw it: call draw with edits to change, move or remove its steps, and everything drawn over it is redrawn. preview with recipe: true lists the saved steps.",
  "Every change to a sprite file can be reverted with undo. Paths are relative to the Pixgen root.",
  "Animations are frames inside one sprite file: draw takes a frame number, or several at once with frames, edits can pose a part in each frame, and the export tools turn its tags into animations.",
  "",
  "3D-looking objects that turn (sprite stacks): flat horizontal slices drawn bottom to top, each a little higher on screen. Use create_palette, then create_stack to draw every slice and see the result in one call; fix single slices with draw and check with preview_stack.",
  "- Height on screen is about slices x layerSpacing. Real objects are often lower than expected: a car about 28px wide needs roughly 13 slices.",
  "- Centre the object on the canvas with its front facing up (y = 0), so it turns in place.",
  "- Walls are the edges of slices. Put side details (wheels, windows, lights) on the outermost pixels, at least 2px deep, or they flicker when turned.",
  "- A slice hides whatever is under it. Make upper slices smaller to show the tops of lower ones, such as a hood in front of a cabin.",
].join("\n");

/** Shown in create-pixel-sprite. The same drawing as in examples/draw-by-parts. */
const EXAMPLE_STEPS = [
  {
    op: "shape",
    id: "body",
    kind: "blob",
    points: [
      [15, 6],
      [19, 9],
      [17.5, 15],
      [12.5, 20.5],
      [6, 20.5],
      [3, 16],
      [5.5, 11.5],
      [10.5, 8.5],
    ],
    ramp: ["dark_blue", "purple", "purple"],
    outline: "black",
  },
  {
    op: "shape",
    id: "shine",
    kind: "stroke",
    points: [
      [10, 11],
      [7, 13.5],
      [6, 16],
    ],
    ramp: ["red"],
    widths: [1, 2, 1],
  },
  {
    op: "pixels",
    id: "shine",
    pixels: [
      [7, 13, "orange"],
      [8, 12, "orange"],
    ],
  },
  ...[
    {
      id: "stem",
      points: [
        [17, 6],
        [18, 3],
        [20.5, 2],
      ],
      widths: [3, 3, 3],
    },
    {
      id: "leaf_back",
      points: [
        [17, 6],
        [20, 8],
        [20.5, 12],
      ],
      widths: [4, 4, 2],
    },
    {
      id: "leaf_left",
      points: [
        [17, 6],
        [13, 6],
        [9.5, 9],
      ],
      widths: [4, 4, 2],
    },
    {
      id: "leaf_front",
      points: [
        [16.5, 6],
        [15.5, 9.5],
        [14.5, 13],
      ],
      widths: [5, 4, 2],
    },
  ].map((leaf) => ({ op: "shape", kind: "stroke", ...leaf, ramp: "green", outline: "black" })),
];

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
                "Work in this order. Each stage is worth more than the ones after it, so don't add detail to a weak shape.",
                "",
                `1. Palette. ${palNote} Note its ramps (colours from dark to light): steps take them by name. Then call \`create_sprite\` at ${size}.`,
                "2. Silhouette. Before drawing, decide what makes the subject recognisable as a solid black shape, and exaggerate that. Fill most of the canvas, leaving 1px free on each side.",
                '3. Forms. Break the subject into 3 to 8 parts and draw them back to front in one `draw` call, one `shape` step per part, with its `kind`: `ellipse` or `blob` for rounded parts, `stroke` with `widths` for limbs, stems and leaves, `polygon` for hard edges (`form: "tube"` for a cylinder). Give each an `id`, a ramp of 3 or 4 colours and an `outline`. Everything is then lit from the same side, and overlapping parts stay apart.',
                "4. Materials. Tell them apart by contrast: metal and glass jump from dark to nearly white with hard edges, cloth and skin stay in close colours, wood gets `texture`. Use `shade` for folds and for the shadow one part casts on another, with `clip: {last: true}` to stay inside the part just drawn.",
                "5. Details. Place eyes, glints, buckles and other parts under about 6px by hand with `pixels` or `pixmap`. A few that matter beat many: leave out what can't be seen at 1x.",
                "6. Review. Call `preview` with `review: true`, and `lint_sprite`. Ask in this order: is it recognisable at game size and as a silhouette? Does each part look solid, not flat or like a pillow? Are neighbouring parts easy to tell apart in greyscale? Is any pixel there by accident?",
                '7. Fix the biggest problem first, with `edits` that change, move or remove a part by `id`. Then `preview` with `against: "previous"`, and `undo` if the old version was better. Make at least two passes before exporting (`export_png`, `export_to_defold` or `export_spritesheet`).',
                "",
                "Example: the `steps` for a 24x24 eggplant in the sweetie16 palette. One big form, a shine that follows its curve, then a stem and leaves on top:",
                JSON.stringify(EXAMPLE_STEPS),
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
                "1. Create the sprite and polish frame 0 first so proportions, palette and the anchor (feet, pivot) are locked. Draw each part that will move (legs, arms, head) as its own steps with an `id`.",
                `2. Add the other frames with \`edit_frames\` (action \`duplicate\`, count ${Number(frameCount) - 1 || 1}) so each starts as a copy, and set \`durationMs\` per frame with action \`timing\`.`,
                '3. Pose the frames in one `draw` call with `edits` that name a `frame`: `move` a part, or `change` its points for a bent or swung limb. Everything drawn over it is redrawn. `frames: "all"` draws the same steps on every frame, and `offsets` with it moves them, or the whole layer, by an amount per frame, for a bob. Keep the anchor still. Use `edit_layers` if a separate outline or effect layer helps.',
                "4. Check motion with `preview_animation` (onion skin shows the frame before; `gifPath` writes a GIF) and `lint_sprite`, and fix jumps or jitter. Both list motion hints: a loop that jumps back to its start, feet off the ground line, a part that changes size or colour.",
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
                "2. Palette: make one palette for every slice with `create_palette` (or pick one from `list_palettes`). Keep touching parts clearly different in brightness. Give `shape` steps a single colour: shading painted on a slice turns with the object.",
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
