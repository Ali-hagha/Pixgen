# Lighthouse: a coastal sprite stack

![A pixel-art red-and-white lighthouse on a rocky island with water and a glowing beacon turning in a full circle](lighthouse.gif)

This lighthouse is 20 flat 32x32 sprites, stacked and turned into a rotating diorama. It works the same way as the [police car](../police-car), which explains how sprite stacks work and how to load one in a game engine.

![The 20 slices, from the sea base up to the glowing lantern and red dome](slices.png)

## Rebuild it

From the repository root:

```bash
npm install
npm run example:lighthouse
```

[`build.mjs`](build.mjs) describes each slice using `ellipse` and `rect` steps, and [`build-stack.mjs`](../build-stack.mjs) sends them to Pixgen's MCP tools (`create_stack`, `render_sheet`, `preview_stack`, and `export_stack`). Every detail is kept at least 2px deep so `preview_stack` reports zero thin-detail warnings.
