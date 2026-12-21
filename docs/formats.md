# File formats

Pixgen reads and writes plain JSON next to its PNGs, so everything diffs cleanly in git.

## Sprite (`*.pxdef.json`)

Every sprite stores an indexed palette (index `0` is always `#00000000` transparent; `1..61` must be opaque `#RRGGBBAA`) and pixel rows encoded with single characters (`.` = transparent, then `1`–`9`, `A`–`Z`, `a`–`z`):

```json
{
  "format": "pxdef",
  "version": 1,
  "name": "coin",
  "width": 8,
  "height": 8,
  "paletteProfile": "preset:pico8",
  "palette": ["#00000000", "#000000FF", "#FFEC27FF", "#FFA300FF"],
  "rows": [
    "..1111..",
    ".122231.",
    "12232231",
    "12232231",
    "12232231",
    "12232231",
    ".133331.",
    "..1111.."
  ]
}
```

Optional fields: `slice9` (`[left, top, right, bottom]` insets for UI panels) and `paletteProfile` (the palette file or
`preset:<key>` the sprite was made from).

### Frames, layers and tags (version 2)

A sprite with more than one frame, more than one layer, tags or a tileset is written as `"version": 2`. Frames replace
`rows`; each has a duration in milliseconds (10 to 60,000):

```json
{
  "format": "pxdef",
  "version": 2,
  "name": "slime",
  "width": 4,
  "height": 2,
  "palette": ["#00000000", "#000000FF", "#00E436FF"],
  "frames": [
    { "durationMs": 150, "rows": [".22.", "1221"] },
    { "durationMs": 150, "rows": ["....", "1221"] }
  ],
  "tags": [{ "name": "idle", "from": 0, "to": 1, "direction": "pingpong" }]
}
```

With several layers, `layers` lists them bottom to top and each frame has `cels`, one set of rows per layer:

```json
{
  "layers": [{ "name": "body", "visible": true }, { "name": "eyes", "visible": true }],
  "frames": [{ "durationMs": 100, "cels": [[".22.", "1221"], ["....", ".1.."]] }]
}
```

- `direction` is `forward` (the default), `reverse` or `pingpong`. `from` and `to` are frame indices, inclusive.
- Up to 256 frames and 16 layers. Hidden layers stay in the file but are left out of previews and exports.
- A sprite that goes back to one plain frame (one visible layer named `Layer 1`, 100 ms, no tags) is saved as version 1
  again. Pixgen reads both versions; older Pixgen versions refuse version 2 with a message asking to update.

### Tilesets

A tileset is a sprite with a `tileset` field. Tiles are numbered left to right, top to bottom:

```json
{
  "tileset": {
    "tileWidth": 16,
    "tileHeight": 16,
    "terrain": { "type": "blob47", "name": "grass", "masks": [0, 4, 64, 68] }
  }
}
```

`terrain` is set by `generate_autotile`. `type` is `blob47` (47 tiles, edges and corners), `edge16` (16 tiles, edges
only) or `corner16` (16 tiles for a dual grid). `masks[i]` says which neighbours tile `i` connects to, in Tiled's bit
order: top 1, top-right 2, right 4, bottom-right 8, bottom 16, bottom-left 32, left 64, top-left 128.

## Palette profile (`*.json`)

Shared palette files define named opaque colours (index `0` transparent is implicit). Sprites created from a profile remember it and validate against it during export:

```json
{
  "name": "dungeon",
  "colors": [
    { "name": "outline", "hex": "#1A1C2C" },
    { "name": "stone", "hex": "#566C86" },
    { "name": "gold", "hex": "#FFCD75" },
    { "name": "highlight", "hex": "#F4F4F4" }
  ],
  "ramps": { "stone": ["outline", "stone", "highlight"] }
}
```

`ramps` is optional: named shading ramps that list colour names, dark to light. Drawing steps can use them by name.

Or use built-in starter presets via `palettePreset` (`default`, `pico8`, `sweetie16`, `gameboy`, `1bit`), stored automatically as `preset:<key>`.

`import_palette` writes this format from GIMP (`.gpl`), JASC (`.pal`), Lospec (`.hex`), Adobe swatch (`.ase`) and
Aseprite files, or from a pasted list of hex colours.

## Recipe (`*.recipe.json`)

The drawing steps behind a sprite, next to it: `hero.pxdef.json` has `hero.recipe.json`. `draw`, `set_pixels` and
`fill_rect` write it, and `draw`'s `edits` change steps in it and redraw. Commit it with the sprite to keep it editable;
deleting it loses only that.

```json
{
  "format": "pixgen-recipe",
  "version": 1,
  "cels": [
    { "frame": 0, "layer": 0, "hash": "9f2c51d07be3a846", "calls": [
      { "light": "top", "steps": [
        { "op": "rect", "id": "body", "x": 1, "y": 1, "width": 2, "height": 2, "color": "red" }
      ] }
    ] }
  ]
}
```

- Each entry in `cels` is one frame of one layer. `calls` are its draw calls in order, each with its `light`, `tile` and
  `mask` if it had them. `base` holds rows of pixels when the first call drew on art that was already there.
- The sprite file is the truth. `hash` identifies the pixels the steps gave, so after any other change to the art the
  recipe no longer applies. `edits` then refuses, and the next draw call starts a new recipe from the art as it is.
- A recipe keeps up to 2,000 steps per frame and layer. After that it starts over from the art so far.

## Spritesheet JSON (`export_spritesheet`)

With `format: "pixgen"` (the default), `<sheetName>.json` lists each sprite's rectangle in `<sheetName>.png`, its 9-slice
insets if it has any, and any animations:

```json
{
  "meta": { "app": "pixgen", "version": "2.0.0", "image": "walk.png", "format": "RGBA8888", "size": { "w": 64, "h": 24 }, "scale": 1 },
  "frames": {
    "walk_01": { "frame": { "x": 0, "y": 0, "w": 16, "h": 16 }, "sourceSize": { "w": 16, "h": 16 } },
    "panel": { "frame": { "x": 16, "y": 0, "w": 24, "h": 24 }, "sourceSize": { "w": 24, "h": 24 }, "slice9": [4, 4, 4, 5] }
  },
  "animations": { "walk": { "frames": ["walk_01", "walk_02"], "fps": 8, "loop": true } }
}
```

`format: "aseprite-hash"` and `"aseprite-array"` write the JSON that Aseprite exports instead: frames as an object or an
array, a `duration` in milliseconds on each frame, and `meta.frameTags` for animations. Godot, Unity, Phaser, PixiJS and
most other engines can import it. Aseprite tags only cover consecutive frames, so each animation's frames must be
consecutive in `paths`.

## Sprite-stack JSON (`export_stack`)

`<name>.png` holds every slice side by side (or top to bottom with `direction: "vertical"`), bottom slice first.
`<name>.stack.json` says where each one is and how they were meant to be stacked:

```json
{
  "format": "pixgen-stack",
  "version": 1,
  "name": "police_car",
  "image": "police_car.png",
  "direction": "horizontal",
  "sliceCount": 10,
  "sliceWidth": 32,
  "sliceHeight": 32,
  "layerSpacing": 1,
  "yScale": 0.72,
  "frames": [
    { "z": 0, "name": "00_slice_00", "x": 0, "y": 0, "w": 32, "h": 32 },
    { "z": 1, "name": "01_slice_01", "x": 32, "y": 0, "w": 32, "h": 32 }
  ]
}
```

To draw the stack in an engine, draw each frame from `z = 0` up, all rotated by the same angle around their centre,
squashed vertically by `yScale`, and each one `layerSpacing` screen pixels higher than the one below. See
[Sprite stacks](sprite-stacks.md).

## Defold atlas (`export_to_defold`, `export_defold_atlas`)

Pixgen writes standard Defold `.atlas` files that point at the exported PNGs, with `extrude_borders: 2` by default and
flipbook animations for `export_defold_atlas`. It never overwrites an atlas it didn't write, and warns if `game.project`
doesn't use nearest-neighbour texture filtering.
