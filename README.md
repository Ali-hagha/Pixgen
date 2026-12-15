# Pixgen

An MCP server for drawing indexed pixel art and exporting it to Defold. AI agents (Claude Code and others) draw by
calling its tools; every sprite is a `.pxdef.json` file, so sprites can be reopened, fixed, reused and diffed.

## Setup

```bash
npm install
npm test          # builds, then runs the tests
claude mcp add pixgen -- node /path/to/Pixgen/dist/index.js
```

**Root:** put a `pixgen.config.json` (`{ "root": "." }`) in the game project, or set `PIXGEN_ROOT`. Relative paths
are then relative to the root, and Pixgen refuses to write anywhere outside it. Without a root, paths are relative to
the working directory and writes aren't limited.

## Files

- **Sprite** (`*.pxdef.json`): name, size, palette (index 0 is always transparent `#00000000`, the rest must be
  opaque), an optional `paletteProfile`, and `rows`, one character per pixel (`.` = transparent, then `1`–`9`,
  `A`–`Z`, `a`–`z` for palette indexes 1–61).
- **Palette file:** `{ "name": "farm", "colors": [ { "name": "outline", "hex": "#2b1d1a" }, ... ] }`. Index 0
  (transparent) is implicit; names and colours must be unique. A sprite made from it remembers it, and export
  refuses colours that aren't in it.

## Tools

| Tool | What it does |
|---|---|
| `create_sprite` | New sprite file (default 16x16, max 128x128, optional `slice9`) from a palette file or a hex list; won't replace a file unless `overwrite` |
| `set_slice9` | Set or clear 9-slice insets `[left, top, right, bottom]` for UI panels/buttons |
| `set_palette` | Swap a sprite's palette |
| `set_pixels` | `[[x, y, colorIndex], ...]`; every pixel must be on the canvas |
| `fill_rect` | Filled rectangle, trimmed at the edge |
| `draw` | Many steps in one call; if any step fails nothing changes. Steps: `pixels`, `rect`, `rounded_rect`, `line`, `ellipse`, `fill`, `dither`, `shift`, `blit`, `mirror_x`, `mirror_y`, `outline`, `sel_outline`, `bevel`, `drop_shadow`, `panel` (stepped-corner, bevelled 9-slice), `pixmap` (pixels as text rows), `replace`, `clear` |
| `undo` | Back to the version before the last change (20 steps, while the server runs) |
| `get_ascii_preview` | Text view with rulers |
| `preview` | The sprite as an image in the tool result, zoomed with a grid (checkerboard or a background colour, optional greyscale and 9-slice guides) |
| `render_sheet` | Many sprites side by side on the game's tile colour, as an image (and a PNG file if `outPath` is given) |
| `lint_sprite` | Check a sprite for 1px orphan pixels, fill ratio, bounding box, colour count, and luminance contrast |
| `load_palette_profile` | Show a palette file with each colour's index |
| `export_png` | Just `<name>.png` at 1x |
| `export_variants` | Export colour-swapped variants (e.g. button/panel states) from one template sprite |
| `export_to_defold` | `<name>.png` and a one-image `<name>.atlas` (`extrude_borders: 2`); checks `[graphics]` filtering is `nearest`; never overwrites an atlas Pixgen didn't write |
| `import_png` | PNG back to a sprite file, snapping each pixel to the nearest palette colour |

The plan this follows is in `plans/ai_pixel_art_for_defold_implementation_plan.md`; the upgrades beyond phase 1
come from the merge-2-game-core art plan (`docs/pixel_art_plan.md` there, phase A).
