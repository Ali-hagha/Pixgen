# Agent loop: draw, preview, fix, export

![Five steps of drawing a potion](agent_loop.gif)

The loop Pixgen is built around, recorded from real tool calls instead of mocked up: the agent creates a sprite, draws
a first attempt, looks at the preview, sees it's flat and outline-less, fixes it, and exports.

## Rebuild it

From the repository root:

```bash
npm install
npm run example:agent-loop
```

[`build.mjs`](build.mjs) drives Pixgen over stdio MCP to:

1. Draw the potion in stages with `create_sprite` and `draw`, calling `preview` and `lint_sprite` in between and
   `export_png` at the end (`out/potion.png`).
2. Save each stage with `clone_sprite` and enlarge it with `transform_sprite`.
3. Build the GIF as a 5-frame sprite: each frame gets a caption from the `text` step, a checkerboard from `dither`, and
   the stage stamped in with `blit`. `edit_frames` sets each frame's duration and `preview_animation` writes
   `agent_loop.gif`.
