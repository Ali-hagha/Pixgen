# Sprite stacks

A sprite stack is a 3D-looking object made only of flat pixel art. Each sprite is one horizontal slice of the object,
like a layer in a 3D printer. Drawn from the bottom slice up, each one a little higher on screen than the last, the
slices look solid. Rotate every slice by the same angle and the whole object turns, with no 3D model involved.

![A pixel-art police car turning in a full circle](../examples/police-car/police_car.gif)

## The tools

| Step | Tool |
|---|---|
| Make a palette with named colours | `create_palette` |
| Draw every slice and see the result at 8 angles, in one call | `create_stack` |
| Fix one slice | `draw` (or any editing tool) on that slice's file |
| Check it again, or save a turning PNG and GIF | `preview_stack` |
| Export the slices for a game engine | `export_stack` (see [the JSON format](formats.md#sprite-stack-json-export_stack)) |

The `create-sprite-stack` prompt walks an agent through these steps.

`create_stack` writes `slice_00.pxdef.json` (the bottom) upwards into one folder and returns the paths in stacking
order. A slice can start from a copy of an earlier one (`from`) and be reused for several layers (`repeat`), so a car's
body can be one slice repeated three times. If any slice fails, nothing is written.

## Drawing good stacks

- **Height.** The object is about `slices × layerSpacing` pixels tall on screen. Real objects are lower than you might
  expect: a car about 28px wide needs roughly 13 slices.
- **Centre it, front up.** Put the object in the middle of the canvas with its front facing up (y = 0), so it turns in
  place.
- **Walls are slice edges.** Side details such as wheels, windows and lights go on the outermost pixels, at least 2px
  deep. Thinner details flicker or vanish as the object turns. `create_stack` and `preview_stack` warn about each one
  by colour, position and slice, and suggest the pixels that would fix it.
- **Upper slices hide lower ones.** Make upper slices smaller to show the tops of lower ones, such as a hood in front
  of a cabin.

## Look settings

| Setting | Default | What it does |
|---|---|---|
| `layerSpacing` | 1 | Screen pixels between slices at 1x (0.5 to 4) |
| `yScale` | 0.75 | Vertical squash from the camera angle; 1 looks straight down |
| `fillGaps` | true | Repeats slices so spacing above 1 leaves no gaps |
| `groundShadow` | true | Draws a soft shadow under the object |
| `background` | `#7F8B99` (blue-grey) | An opaque hex colour, `"checker"` or `"transparent"` |

Use the same `layerSpacing` and `yScale` in your game as in the previews; `export_stack` records them in the JSON.

## Examples

- [Police car](../examples/police-car): 10 slices at 32x32.
- [Sports car](../examples/sports-car): 13 slices at 64x64.
- [Lighthouse](../examples/lighthouse): 57 slices at 64x64.

Each has a `build.mjs` that makes it through the same MCP tools an agent uses.
