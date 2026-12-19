# Godot demo: animated sprites in Godot 4

![A green slime hopping](slime.gif) ![A spinning gold coin](coin.gif)

A tiny Godot 4 project whose sprites were drawn through Pixgen's MCP tools. Open this folder in Godot 4.3 or newer and
press Play: the slime hops, the coin spins and the chest sits still.

## Rebuild it

From the repository root:

```bash
npm install
npm run example:godot-demo
```

[`build.mjs`](build.mjs) drives Pixgen over stdio MCP to:

1. Draw a 4-frame slime and a 4-frame coin: `create_sprite`, then `edit_frames` to add frames and set their timing,
   then `draw` with `frame` for each one.
2. Tag the slime's frames as `idle` (0..1) and `hop` (2..3, pingpong), with a longer hang time on frame 2.
3. Save turning GIFs with `preview_animation`.
4. Export everything with `export_to_godot`: one packed texture, `art/sprites.png`, plus
   - `art/slime.tres` and `art/coin.tres`: `SpriteFrames` for `AnimatedSprite2D`, one animation per tag (`default`
     when there are none);
   - `art/chest.tres`: an `AtlasTexture` for `Sprite2D`.

`project.godot` sets **Default Texture Filter** to Nearest (`textures/canvas_textures/default_texture_filter=0`), which
keeps pixel art sharp; `export_to_godot` warns when a project doesn't.
