# Lighthouse: a coastal sprite stack

![A high-res red-and-white pixel-art lighthouse on a rocky outcrop with a glowing rotating beacon](lighthouse.gif)

This lighthouse is 57 flat 64x64 sprites, stacked and turned into a rotating diorama. It works the same way as the [police car](../police-car) and [sports car](../sports-car), using a larger 64x64 canvas for a tall tapered tower, rocky outcrop, gallery railing, rotating light beam, conical orange-gold roof, and spire.

![The 57 slices, from the rocky outcrop up to the lantern beam, conical roof and spire](slices.png)

## Rebuild it

From the repository root:

```bash
npm install
npm run example:lighthouse
```

[`build.mjs`](build.mjs) describes each slice using `ellipse` and `rect` steps, and [`build-stack.mjs`](../build-stack.mjs) sends them to Pixgen's MCP tools (`create_stack`, `render_sheet`, `preview_stack`, and `export_stack`). Every detail is kept at least 2px deep so `preview_stack` reports zero thin-detail warnings.

## How the shape works

- **Rocky outcrop:** four overlapping slices of warm brown and ochre boulders with a mossy olive patch.
- **Tapered tower:** alternating white and red bands narrowing from radius 10 to radius 7, with an arched burgundy door and staggered arched windows.
- **Gallery and lantern:** a flared red collar and overhanging balcony with 2x2 railing posts around a glowing lantern room.
- **Rotating beacon:** a layered golden-yellow and cream light beam radiating out from the lantern slices, turning smoothly with the tower.
- **Conical roof and spire:** stepped red, orange, and gold discs rising to a tall finial spire.
