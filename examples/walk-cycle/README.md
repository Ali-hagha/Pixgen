# Walk cycle: a 4-frame animation on two layers

![A character walking](walk.gif)

A 16x16 character walking, drawn frame by frame through Pixgen's MCP tools in one sprite file
([`sprites/hero.pxdef.json`](sprites/hero.pxdef.json)).

## Rebuild it

From the repository root:

```bash
npm install
npm run example:walk-cycle
```

[`build.mjs`](build.mjs) drives Pixgen over stdio MCP to:

1. Create the sprite and set up two layers with `edit_layers`: `legs` underneath and `body` on top, so the body can
   bob without redrawing the legs.
2. Add three more frames with `edit_frames` and give them all 140 ms.
3. Draw each frame with `draw`, `frame` and `layer`: two contact poses (legs apart, arms swinging) and two passing
   poses (legs crossing, arms down), the passing ones 1px higher. The near leg is darker than the far one so the two
   strides read differently.
4. Tag the frames `walk`, check them with `lint_sprite`, and write [`walk.gif`](walk.gif) with `preview_animation`.
5. Export [`out/hero.png`](out/hero.png) and [`out/hero.json`](out/hero.json) (Aseprite JSON with the `walk` tag, for
   Unity, Phaser, PixiJS and others) with `export_spritesheet`, and [`out/hero.aseprite`](out/hero.aseprite), layers
   and all, with `export_aseprite`.

The walk is the classic four-pose loop: contact, passing, contact with the other leg forward, passing.
