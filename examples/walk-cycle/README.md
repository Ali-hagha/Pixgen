# Walk cycle: an 8-frame animation on three layers

![A character walking](walk.gif)

A 32x32 adventurer walking, drawn frame by frame through Pixgen's MCP tools in one sprite file
([`sprites/hero.pxdef.json`](sprites/hero.pxdef.json)) with a custom 23-entry palette (transparency plus 22 colours).

## Rebuild it

From the repository root:

```bash
npm install
npm run example:walk-cycle
```

[`build.mjs`](build.mjs) drives Pixgen over stdio MCP to:

1. Create the 32x32 sprite and set up three layers with `edit_layers`: `shadow` on the bottom (ground contact oval that
   widens on contact and narrows on high/passing frames), `legs` in the middle, and `body` on top (so the head,
   tunic, satchel, swinging arms, and flowing scarf can bob independently of the legs).
2. Add seven more frames with `edit_frames` and give all eight frames 90 ms.
3. Draw each frame of the full 8-pose walk cycle with `draw`, `frame` and `layer`: Contact A, Down A, Passing A,
   High A, Contact B, Down B, Passing B, and High B. The near leg and arm are lit brighter than the far side for
   depth, the body drops on Down frames and rises on High frames, and the scarf tail waves with delayed secondary
   motion.
4. Tag the frames `walk`, check them with `lint_sprite`, and write [`walk.gif`](walk.gif) with `preview_animation`.
5. Export [`out/hero.png`](out/hero.png) and [`out/hero.json`](out/hero.json) (Aseprite JSON with the `walk` tag, for
   Unity, Phaser, PixiJS and others) with `export_spritesheet`, and [`out/hero.aseprite`](out/hero.aseprite), layers
   and all, with `export_aseprite`.
