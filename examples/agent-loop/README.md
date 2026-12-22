# Agent loop: create, draft, review, fix+diff, export

![Five steps of drawing a potion in v2.2: create an empty 24x24 canvas, draft flat shapes, review silhouette and value checks, redraw with lit parts and inspect the diff, and export](agent_loop.gif)

The v2.2 loop Pixgen is built around, recorded from real tool calls instead of mocked up: the agent creates a sprite,
drafts flat shapes, checks the sprite with `preview(review: true)` and `lint_sprite`, redraws it with lit `shape`
parts and inspects the diff with `against: "previous"`, then exports `out/potion.png`.

## Rebuild it

From the repository root:

```bash
npm install
npm run example:agent-loop
```

[`build.mjs`](build.mjs) drives Pixgen over stdio MCP to:

1. Create a 24x24 `sweetie16` sprite with `create_sprite`, then draw a flat unshaded draft with `rect` and `ellipse`.
2. Call `preview` with `review: true` and `lint_sprite`, plus build silhouette and greyscale views using `draw`'s
   `replace` steps.
3. Redraw the bottle with `draw`'s lit `shape` step (ellipse, polygon, tube neck, tapered highlight stroke, `clip`
   liquid glow, named colours and outline), call `preview` with `against: "previous"` and `lint_sprite`, and compute a
   changed-pixel diff mask.
4. Export the finished 1x sprite with `export_png` (`out/potion.png`).
5. Assemble the five distinct 96x64 frames with `edit_frames`, `draw`, `blit` and `text`, then write `agent_loop.gif`
   at 4x via `preview_animation`.
