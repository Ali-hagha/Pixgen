# Police car: a sprite stack example

![A pixel-art police car turning in a full circle](police_car.gif)

This car is 10 flat 32x32 sprites. There is no 3D model: each sprite is a horizontal slice of the car, and drawing them bottom to top, each one pixel higher than the last, makes them look solid. Turn every slice by the same angle and the whole car turns.

![The 10 slices, from the chassis up to the lightbar](slices.png)

## Rebuild it

From the repository root:

```bash
npm install
npm run example:police-car
```

[`build.mjs`](build.mjs) describes the slices, and [`build-stack.mjs`](../build-stack.mjs) sends them to the Pixgen MCP server, using the same tools an AI agent would: `create_stack`, `render_sheet`, `preview_stack` and `export_stack`. Change a colour in [`palette.json`](palette.json) or a shape in the script, then run it again.

| File | What it is |
|---|---|
| `slices/*.pxdef.json` | The slices, bottom to top |
| `police_car.gif` | One full turn, 48 frames |
| `turntable.png` | The car at 8 angles |
| `police_car.png` + `police_car.stack.json` | The slices as one strip, with their positions, for a game engine |

## Make your own

With Pixgen connected to your AI agent, use the `create-sprite-stack` prompt or paste something like this:

> Use Pixgen to build a sprite stack of a red pickup truck: 32x32 slices, about 10 of them, front facing up, all sharing one palette. Check it with `preview_stack` in colour and in greyscale, fix anything that's hard to read, then save a turning GIF.

Two things that helped with this car:

- **Keep it low.** Height on screen is about the number of slices times `layerSpacing`.
- **Make edge details at least 2 pixels deep.** Turning a slice can skip over a single row of pixels, which makes thin details flicker.

For a larger, more detailed stack, see the [sports car](../sports-car).

## Use it in a game

Draw the strip's frames in order, using nearest-neighbour filtering. In a y-down engine:

```
for each frame in stack.frames:            # bottom to top
    screenY = y - round(frame.z * layerSpacing)
    draw frame centred at (x, screenY), rotated by angle, then squashed vertically by yScale
```

The rotation has to happen before the squash. If your engine can't do that, set `yScale` to 1 for a straight-down view. For Defold, pass the slices to `export_defold_atlas` instead of using the strip.
