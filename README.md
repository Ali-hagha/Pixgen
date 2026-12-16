# Pixgen

An MCP server for authoring indexed pixel art and exporting production-ready sprites, animations, spritesheets, and Defold atlases.

<p align="center">
  <img src="https://raw.githubusercontent.com/Ali-hagha/Pixgen/main/examples/police-car/police_car.gif" alt="A pixel-art police car turning in a full circle" width="300">
  <img src="https://raw.githubusercontent.com/Ali-hagha/Pixgen/main/examples/sports-car/sports_car.gif" alt="A red pixel-art sports car with white stripes turning in a full circle" width="300">
  <br>
  <em>Flat sprites, drawn and stacked with Pixgen's tools. See how the <a href="https://github.com/Ali-hagha/Pixgen/tree/main/examples/police-car">police car</a> and <a href="https://github.com/Ali-hagha/Pixgen/tree/main/examples/sports-car">sports car</a> are made.</em>
</p>

AI agents draw by calling structured tools against readable `.pxdef.json` sprite files, so sprites can be inspected visually, diffed cleanly in git, reused across animations/variants, and exported at native 1x resolution to any game engine.

## Installation & MCP Client Setup

Requires **Node.js >= 18.18.0**.

### Claude Code

```bash
claude mcp add pixgen -- npx -y pixgen --root .
```

### Claude Desktop / Cursor / Windsurf / VS Code

Add Pixgen to your MCP configuration (`claude_desktop_config.json`, `.cursor/mcp.json`, or `.vscode/mcp.json`):

```json
{
  "mcpServers": {
    "pixgen": {
      "command": "npx",
      "args": ["-y", "pixgen", "--root", "/path/to/your/game-project"]
    }
  }
}
```

### Local Development

```bash
git clone https://github.com/Ali-hagha/Pixgen.git
cd Pixgen
npm install
npm test
node dist/index.js --help
```

## Workspace Root, Sandboxing & CLI Flags

Pixgen resolves workspace configuration with precedence: **CLI flags > environment variables > `pixgen.config.json`**.

| Option | Env Var | Config Key | Description |
|---|---|---|---|
| `--root <dir>` | `PIXGEN_ROOT` | `"root"` | Set workspace root directory; relative paths resolve here and all writes are confined inside it. |
| `--strict-root` | `PIXGEN_STRICT_ROOT` | `"strictRoot"` | Opt-in read sandbox (`"1"` / `true`): also refuses reads outside the workspace root (imports, templates, blits, palettes). |
| `-v`, `--version` | — | — | Print `pixgen <version>` and exit. |
| `-h`, `--help` | — | — | Print CLI usage help and exit. |

Example `pixgen.config.json` placed in your project root:

```json
{
  "root": ".",
  "strictRoot": true
}
```

If `--strict-root` or `PIXGEN_STRICT_ROOT=true` is enabled without an explicit `root`, Pixgen defaults `root` to the current working directory.

## File Formats

### Sprite (`*.pxdef.json`)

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

### Palette Profile (`*.json`)

Shared palette files define named opaque colours (index `0` transparent is implicit). Sprites created from a profile remember it and validate against it during export:

```json
{
  "name": "dungeon",
  "colors": [
    { "name": "outline", "hex": "#1A1C2C" },
    { "name": "stone", "hex": "#566C86" },
    { "name": "gold", "hex": "#FFCD75" },
    { "name": "highlight", "hex": "#F4F4F4" }
  ]
}
```

Or use built-in starter presets via `palettePreset` (`default`, `pico8`, `sweetie16`, `gameboy`, `1bit`), stored automatically as `preset:<key>`.

## Tools

| Tool | What it does |
|---|---|
| `create_sprite` | Create a new sprite (default 16x16, max 128x128, optional `slice9`) using a `paletteProfile`, `palettePreset`, or hex `palette` list |
| `set_palette` | Replace a sprite's palette from a `paletteProfile`, `palettePreset`, or hex `colors` list |
| `list_palettes` | List built-in starter palette presets (`default`, `pico8`, `sweetie16`, `gameboy`, `1bit`) with indices, hex codes, and names |
| `create_palette` | Create a shared palette file from named colours and list each colour's index |
| `load_palette_profile` | Inspect a palette JSON file or built-in `palettePreset` with symbol/index mappings |
| `set_slice9` | Set or clear 9-slice insets `[left, top, right, bottom]` for UI panels/buttons |
| `set_pixels` | Set `[[x, y, colorIndex], ...]` strictly inside canvas bounds |
| `fill_rect` | Draw a filled rectangle, clipped to canvas edges |
| `draw` | Apply multiple steps atomically: `pixels`, `rect`, `rounded_rect`, `line`, `ellipse`, `fill`, `dither`, `shift`, `blit` (with optional `mapColors: "nearest"`), `mirror_x`, `mirror_y`, `outline`, `sel_outline`, `bevel`, `drop_shadow`, `panel`, `pixmap`, `replace`, `clear` |
| `resize_sprite` | Resize a canvas in place (`1..128` per axis) with 9 anchor positions (`top-left`, `center`, etc.) and overflow clipping (undoable) |
| `crop_sprite` | Trim transparent borders around artwork with optional uniform `padding`, adjusting `slice9` insets automatically (undoable) |
| `clone_sprite` | Duplicate an existing sprite cleanly to a new file path (ideal for animation frames and state variants) |
| `undo` | Restore the previous saved version of a sprite (up to 20 steps while the server runs) |
| `get_ascii_preview` | Render a coordinate-ruler ASCII view of the sprite |
| `preview` | Return a zoomed PNG image with optional pixel grid, checkerboard/solid background, greyscale check, and `slice9` guides |
| `render_sheet` | Render multiple sprites side-by-side on a shared background for visual review (optionally saving a PNG) |
| `create_stack` | Draw a whole sprite stack in one call (slices can build on earlier ones or repeat) and return an image of it at 8 angles, with a warning for details too thin to show at every angle |
| `preview_stack` | Preview same-size slices as one turning 3D-looking object (a sprite stack) at several angles, optionally saving a PNG and a looping GIF; gives the same thin-detail warnings |
| `lint_sprite` | Report 1px orphan noise, bounding box, fill ratio, colour count, and luminance contrast spread |
| `export_png` | Export `<spriteName>.png` at 1x native resolution |
| `export_variants` | Export colour-swapped PNG variants (and optional `.pxdef.json` sources) from one template sprite |
| `export_spritesheet` | Pack 1–200 sprites at 1x (`grid` or `tight` shelf packing, `padding`, `extrude`) into `<sheetName>.png` + `<sheetName>.json` (`pixgen`, `aseprite-hash`, or `aseprite-array` formats, with animations & slice9 metadata) |
| `export_stack` | Export a sprite stack as one 1x strip `<name>.png` + `<name>.stack.json` with slice positions and projection settings |
| `export_to_defold` | Export `<spriteName>.png` + single-image `<spriteName>.atlas` (`extrude_borders: 2`) with Defold `game.project` nearest-filter check |
| `export_defold_atlas` | Export multiple static images and flipbook `animations` into deduplicated native PNGs + one combined Defold `<atlasName>.atlas` |
| `import_png` | Convert an external PNG back into a `.pxdef.json` sprite using a palette file, preset, or hex list |

## MCP Prompts

Pixgen registers built-in workflow prompts clients can invoke directly:

- `create-pixel-sprite` — Guides palette selection, silhouette blocking, shading, outlines, visual preview + linting, and export.
- `create-ui-panel` — Guides 9-slice setup, stepped bevel panels, guide previews, and variant generation.
- `create-animation-frames` — Guides frame creation via `clone_sprite`, consistency checks via `render_sheet`, and spritesheet/Defold atlas export.
- `create-sprite-stack` — Guides proportions, palette setup, drawing every slice with `create_stack`, refining with `preview_stack`, and export.

## Examples

- [Police car](https://github.com/Ali-hagha/Pixgen/tree/main/examples/police-car) — a 10-slice sprite stack built entirely through Pixgen's MCP tools. Rebuild it with `npm run example:police-car`.
- [Sports car](https://github.com/Ali-hagha/Pixgen/tree/main/examples/sports-car) — a more detailed 13-slice stack at 64x64. Rebuild it with `npm run example:sports-car`.

## License

[MIT](LICENSE)
