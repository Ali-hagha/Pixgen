# Pixgen

An MCP server for authoring indexed pixel art and exporting production-ready sprites, animations, tilesets, spritesheets, sprite stacks, and Godot, Defold and Aseprite files.

<p align="center">
  <a href="https://www.npmjs.com/package/pixgen"><img src="https://img.shields.io/npm/v/pixgen" alt="npm version"></a>
  <a href="https://github.com/Ali-hagha/Pixgen/actions/workflows/ci.yml"><img src="https://github.com/Ali-hagha/Pixgen/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20-brightgreen" alt="Node >= 20">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/Ali-hagha/Pixgen/main/examples/police-car/police_car.gif" alt="A pixel-art police car turning in a full circle" width="230">
  <img src="https://raw.githubusercontent.com/Ali-hagha/Pixgen/main/examples/sports-car/sports_car.gif" alt="A red pixel-art sports car with white stripes turning in a full circle" width="230">
  <img src="https://raw.githubusercontent.com/Ali-hagha/Pixgen/main/examples/lighthouse/lighthouse.gif" alt="A red-and-white pixel-art lighthouse on a rocky outcrop with a glowing rotating beacon" width="230">
  <br>
  <em>Flat 2D slice layers stacked into turning sprites — see the <a href="examples/police-car">police car</a>, <a href="examples/sports-car">sports car</a>, and <a href="examples/lighthouse">lighthouse</a>.</em>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/Ali-hagha/Pixgen/main/examples/rpg-kit/sheet.png" alt="A 6x2 grid of 16x16 pixel-art RPG icons including sword, shield, potions, heart, gem, coin, key, chests, and slime" width="520">
  <img src="https://raw.githubusercontent.com/Ali-hagha/Pixgen/main/examples/rpg-kit/ui_panel.png" alt="A 24x24 bevelled RPG dialog panel zoomed to 8x with cyan 9-slice guide lines" width="166">
  <br>
  <em>Flat 2D sprites, colour-swapped potion variants, and a 9-slice UI panel from the <a href="examples/rpg-kit">RPG kit</a> using the built-in <code>sweetie16</code> palette.</em>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/Ali-hagha/Pixgen/main/examples/draw-by-parts/sheet.png" alt="A pixel-art eggplant, axe, frog, wizard and stone well" width="640">
  <img src="https://raw.githubusercontent.com/Ali-hagha/Pixgen/main/examples/draw-by-parts/frog_idle.gif" alt="A pixel-art frog breathing and blinking" width="120">
  <br>
  <em>Sprites <a href="examples/draw-by-parts">drawn by parts</a>: each part is one lit, outlined step that can be changed later.</em>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/Ali-hagha/Pixgen/main/examples/walk-cycle/walk.gif" alt="A 32x32 pixel-art adventurer walking across 8 frames" width="160">
  <img src="https://raw.githubusercontent.com/Ali-hagha/Pixgen/main/examples/tileset/map.png" alt="A random map of detailed 32x32 autotiled coastal grass islands in water" width="320">
  <img src="https://raw.githubusercontent.com/Ali-hagha/Pixgen/main/examples/ui-kit/options_screen.png" alt="A pixel-art options screen with checkboxes, a slider and buttons" width="288">
  <br>
  <em>An 8-frame <a href="examples/walk-cycle">walk cycle</a> on three layers, a 32x32 <a href="examples/tileset">autotiling tileset</a>, and a <a href="examples/ui-kit">9-slice UI kit</a>.</em>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/Ali-hagha/Pixgen/main/examples/agent-loop/agent_loop.gif" alt="Five steps of an agent drawing a potion: an empty canvas, a flat red potion, the preview flagged as flat, the fixed potion with outline and shading, and the export" width="384">
  <br>
  <em>The loop an agent runs: draw, look at the preview, fix, export. Every frame is real tool output (<a href="examples/agent-loop">agent-loop example</a>).</em>
</p>

## Why Pixgen?

- **Git-friendly indexed sprites** — Agents edit readable `.pxdef.json` files instead of opaque binary blobs, so every pixel change diffs cleanly and stays reusable across frames and variants.
- **Closed visual feedback loop** — Built-in zoomed previews (pixel grid, checkerboard, greyscale check, 9-slice guides), contact sheets, turning stack previews/GIFs, and orphan/contrast linting let agents inspect and fix their own art before exporting.
- **2D icons, animations, tilesets, 9-slice UI, and sprite stacks** — Draw flat sprites, frame-by-frame animations with layers and tags, autotiling tilesets (47-tile blob, 16-tile edge or corner sets), bevelled UI panels, colour-swapped variants, and multi-slice turning objects with automatic thin-detail warnings.
- **Engine-ready 1x exports** — Export crisp native PNGs, packed spritesheets with **Aseprite JSON** (`aseprite-hash` / `aseprite-array`, compatible with Unity, Phaser, PixiJS, etc.), **Godot 4** `SpriteFrames` / `AtlasTexture` / `TileSet` resources, **Tiled** `.tsx` tilesets, sprite-stack strips (`.stack.json`), deduplicated **Defold** `.atlas` and `.tilesource` files, and `.aseprite` files you can keep editing in Aseprite.

### Pixgen or an image-generation model?

Image models paint pictures; Pixgen builds game assets. Use an image model for concept art and mood boards, and Pixgen
when the result has to go into a game as it is:

| | Image-generation model | Pixgen |
|---|---|---|
| Pixels | Approximated: blurry edges, uneven pixel sizes, stray colours | Exact: every pixel is a palette index the agent placed |
| Palette | Whatever the model picks | Your palette, enforced at export |
| Editing | Regenerate and hope the rest stays the same | Change one pixel, frame or layer; undo and redo |
| Consistency across frames | Hard: each image is generated anew | Frames are copies the agent edits, so the character stays the same |
| Files | A PNG | Text files that diff in git, plus engine-ready PNGs, sheets, atlases and tilesets |
| Engines | Slice and import by hand | Godot, Defold, Tiled and Aseprite files written for you |

## Quick Start

Requires **Node.js >= 20**.

### Claude Code

```bash
# Recommended: smaller context with the 12 core tools
claude mcp add pixgen -- npx -y pixgen --root . --tools core
```

### Claude Desktop / Cursor / Windsurf / VS Code

Add Pixgen to your MCP configuration (`claude_desktop_config.json`, `.cursor/mcp.json`, or `.vscode/mcp.json`):

```json
{
  "mcpServers": {
    "pixgen": {
      "command": "npx",
      "args": ["-y", "pixgen", "--root", "/path/to/your/game-project", "--tools", "core"]
    }
  }
}
```

Remove `--tools core` for all 42 tools, or pick a domain preset (`animation`, `tileset`, `godot`, `defold`). See [Tool profiles](#tool-profiles).

### Try It

Once connected, paste a prompt like:

- *"Create a 16x16 pixel-art health potion using the `sweetie16` palette, preview and lint it, then export red, blue, and green variants to `out/`."*
- *"Build a 64x64 coastal lighthouse sprite stack with a glowing rotating beacon, check it with `preview_stack`, and save a looping GIF."*

## Workspace Root, Sandboxing & CLI Flags

Pixgen only writes inside its **workspace root**. The root is, in order of precedence: **CLI flags > environment variables > `pixgen.config.json` > the directory the server was started in**. Relative paths in tool calls resolve against the root.

| Option | Env Var | Config Key | Description |
|---|---|---|---|
| `--root <dir>` | `PIXGEN_ROOT` | `"root"` | Set the workspace root. All writes are confined inside it. |
| `--strict-root` | `PIXGEN_STRICT_ROOT` | `"strictRoot"` | Also refuse reads outside the root (imports, templates, blits, palettes). |
| `--allow-any-path` | `PIXGEN_ALLOW_ANY_PATH` | `"allowAnyPath"` | Turn the write limit off, as before v2.0. Not recommended. |
| `--tools <profile>` | `PIXGEN_TOOLS` | — | Which tools to offer: `core` (12), `tileset` (13), `animation` (15), `godot` (20), `defold` (21), or `full` (default, all 42). See [Tool profiles](#tool-profiles). |
| `-v`, `--version` | — | — | Print `pixgen <version>` and exit. |
| `-h`, `--help` | — | — | Print CLI usage help and exit. |

Example `pixgen.config.json` placed in your project root:

```json
{
  "root": ".",
  "strictRoot": true
}
```

Symlinks are resolved before the check, so a link inside the root that points outside it is refused.

> **Desktop clients:** some MCP clients start servers in your home folder or in `/`, which would make that the root. Pass `--root` (or set `PIXGEN_ROOT`) in the client config to point Pixgen at your project.

### Limits

To keep one bad call from hanging the server, Pixgen refuses: sprite, palette and config files over 1 MB; PNG imports over 16 MB or larger than 128x128; coordinates beyond ±4096; more than 2,000 drawing steps in one `create_stack` call; more than 16,384 pixels in one `set_pixels` call; lists of more than 500 items; and generated images over 16 megapixels. A sprite holds up to 256 frames and 16 layers.

### Tool profiles

Every tool description and schema takes up room in the agent's context. Pass `--tools <profile>` (or set `PIXGEN_TOOLS`) to expose only what your workflow needs:

| Profile | Tools | What it includes |
|---|---|---|
| `core` | 12 | Essential draw, preview, lint, stack, and PNG/spritesheet export tools (recommended for general use). |
| `tileset` | 13 | Essential draw/preview tools (minus spritesheets) plus `create_tileset`, `generate_autotile`, `preview_tiling`, `export_tileset`. |
| `animation` | 15 | Essential draw/export tools plus `edit_frames`, `edit_layers`, `preview_animation`, `export_aseprite`, `import_aseprite`. |
| `godot` | 20 | Essential tools plus animation, `set_slice9`, tilesets, `export_variants`, and `export_to_godot`. |
| `defold` | 21 | Essential tools plus animation, `set_slice9`, tilesets, `export_variants`, `export_to_defold`, and `export_defold_atlas`. |
| `full` | 42 | Default — every tool (palette utilities, resize/crop, workspace helpers, all engines and imports). |

```json
{ "command": "npx", "args": ["-y", "pixgen", "--tools", "core"] }
```

### Resources

Clients that support MCP resources can attach Pixgen files to a conversation without a tool call:

- `pixgen://sprite/<path>`: a sprite file under the root, as JSON plus a zoomed preview image. Listing returns up to
  500 sprites; `node_modules`, `dist`, `build`, `coverage` and hidden folders are skipped.
- `pixgen://palette/<key>`: a built-in palette (`default`, `pico8`, `sweetie16`, `gameboy`, `1bit`) with each colour's
  index and name.
- `pixgen://reference/draw-steps`: the full JSON Schema of every step `draw` accepts.

### Undo history

`undo` and `redo` keep up to 20 steps per sprite in `.pixgen/history/` under the root, so they survive restarts. Add
`.pixgen/` to your `.gitignore`.

### Exporting without an agent

The same package works as a command-line exporter, handy in build scripts:

```bash
npx pixgen export art/                     # every .pxdef.json below art/, PNGs next to them
npx pixgen export hero.pxdef.json --out build --scale 4
npx pixgen export art/ --out build --watch # export again on every save
```

Animated sprites give a strip of their frames (`hero.png`) and a GIF (`hero.gif`).

## Animation, Tilesets & Engines

- **Lit shapes.** `draw`'s `shape` step builds a ball, blob, polygon or tapered stroke, shades it with a ramp of your
  colours and outlines its own edge, so an object can be built from overlapping parts lit from one direction.
- **Shading and materials.** `clip` keeps any step inside the part just drawn, a rectangle or chosen colours. `shade`
  darkens or lightens along a ramp for folds and shadows, and `texture` adds wood planks or a woven pattern without
  losing the light underneath.
- **Names and edits.** Steps can use the palette's colour and ramp names, such as `"ramp": "red"`. `draw` keeps the
  steps behind each sprite in `<name>.recipe.json`, so an agent can change, move or remove one part by its `id` and
  have the rest redrawn. If you edit the art by hand, Pixgen won't draw over your changes.
- **Animation.** Frames live inside one sprite file. `edit_frames` adds, duplicates, moves and times frames and names
  loops with tags (forward, reverse or pingpong); `draw`, `set_pixels` and `fill_rect` take a `frame`, and
  one `draw` call can pose parts across several frames;
  `preview_animation` shows a strip with onion skin, writes a GIF and points out slips such as
  feet leaving the ground line. Sprite sheets, Defold atlases and Godot
  `SpriteFrames` get one animation per tag, with each frame's own duration.
- **Layers.** `edit_layers` adds, hides, reorders and merges layers; previews and exports show the visible layers
  combined.
- **Tilesets.** `create_tileset` makes a grid of tiles that `draw` can target with `tile`. Draw five pieces and
  `generate_autotile` builds a full 47-tile blob set, or a 16-tile edge or corner set. `preview_tiling` shows seams or a
  random map, and `export_tileset` writes a Tiled `.tsx`, a Godot `TileSet` with terrains, or a Defold `.tilesource`.
- **Godot.** `export_to_godot` packs sprites into one PNG with an `AtlasTexture` per sprite and a `SpriteFrames` per
  animated sprite. See [examples/godot-demo](examples/godot-demo).
- **Aseprite.** `import_aseprite` and `export_aseprite` read and write `.aseprite` files with frames, layers and tags.
- **Palettes.** `generate_ramp` makes hue-shifted shading ramps, `import_palette` reads GIMP, JASC, Lospec and Adobe
  swatch files, and `set_palette` with `match: "nearest"` moves a sprite onto a new palette. `lint_sprite` warns about
  colours too close to tell apart.
- **Review.** `preview` with `review: true` shows a sprite at 1x to 3x, in greyscale, as a silhouette and on light and
  dark; `against: "previous"` puts it next to the version before the last change. `lint_sprite` also hints at noise,
  jagged edges, outline gaps, cut-off art and look-alike silhouettes.

## Documentation

- [Tool reference](docs/tools.md): every tool and parameter, generated from the server.
- [File formats](docs/formats.md): sprites (`.pxdef.json`, including frames, layers, tags and tilesets), palette profiles, spritesheet JSON and sprite-stack JSON.
- [Sprite stacks](docs/sprite-stacks.md): how stacked slices make 3D-looking objects, and how to draw good ones.
- [Agent benchmark](bench/README.md): fixed tasks that measure how well a model draws with Pixgen.
- [Architecture](docs/architecture.md): how a tool call flows through the code, the sandbox and undo history.

## Tools

<!-- tools:start -->
Pixgen exposes **42 MCP tools** across palettes, drawing, visual inspection, sprite stacks, and engine exports. Every parameter is listed in the [tool reference](docs/tools.md).

<details>
<summary><strong>All 42 tools</strong></summary>

#### Palettes & Setup

| Tool | What it does |
|---|---|
| [`create_sprite`](docs/tools.md#create_sprite) | Create a sprite file (default 16x16, max 128x128). |
| [`set_palette`](docs/tools.md#set_palette) | Replace a sprite's palette in every frame and layer. |
| [`generate_ramp`](docs/tools.md#generate_ramp) | Make a shading ramp from one colour, dark to light, with hue shifting (shadows lean blue, highlights lean yellow). |
| [`import_palette`](docs/tools.md#import_palette) | Create a palette JSON file from a GIMP .gpl, JASC .pal, Lospec .hex, Adobe .ase, Aseprite file, or pasted hex colours (text). |
| [`list_palettes`](docs/tools.md#list_palettes) | List the built-in palettes (default, pico8, sweetie16, gameboy, 1bit) with each colour's index and name. |
| [`create_palette`](docs/tools.md#create_palette) | Create a palette file of named colours for sprites to share via paletteProfile; returns each colour's index. |
| [`load_palette_profile`](docs/tools.md#load_palette_profile) | Read a palette file or built-in preset and return its numbered colour entries. |
| [`set_slice9`](docs/tools.md#set_slice9) | Set or clear 9-slice insets [left, top, right, bottom] in place across all frames and layers for UI panels and buttons. |

#### Draw & Edit

| Tool | What it does |
|---|---|
| [`set_pixels`](docs/tools.md#set_pixels) | Set single pixels [[x, y, color], ...]; each must be on the canvas. |
| [`fill_rect`](docs/tools.md#fill_rect) | Fill a single rectangle in place; pixels outside the canvas are trimmed. |
| [`draw`](docs/tools.md#draw) | Apply drawing steps in order; if one fails, nothing changes. |
| [`transform_sprite`](docs/tools.md#transform_sprite) | Flip (h or v), rotate clockwise (90, 180, 270) or scale up (2x, 3x...) the whole sprite: every frame and layer. |
| [`resize_sprite`](docs/tools.md#resize_sprite) | Resize a sprite canvas (1..128 per side) in place without resampling, aligning existing pixels by anchor. |
| [`crop_sprite`](docs/tools.md#crop_sprite) | Trim transparent borders in place around the combined content bounds of all frames and layers. |
| [`clone_sprite`](docs/tools.md#clone_sprite) | Copy a sprite file (all frames, layers, tags, and slice9) to a new path, e.g. for animation frames or variants. |
| [`list_sprites`](docs/tools.md#list_sprites) | List .pxdef.json sprite files under the workspace root (or a subdirectory). |
| [`delete_sprite`](docs/tools.md#delete_sprite) | Delete a .pxdef.json sprite file inside the workspace root and clear its undo history. |
| [`undo`](docs/tools.md#undo) | Restore the previous version of a sprite (up to 20 steps; kept in .pixgen/history/ so it survives restarts). |
| [`redo`](docs/tools.md#redo) | Put back what undo took away (until the sprite is changed again). |

#### Preview & Lint

| Tool | What it does |
|---|---|
| [`get_ascii_preview`](docs/tools.md#get_ascii_preview) | Return a read-only ASCII text view of one sprite frame with coordinate rulers and palette legend. |
| [`preview`](docs/tools.md#preview) | Look at a sprite: returns a zoomed image with a pixel grid. |
| [`render_sheet`](docs/tools.md#render_sheet) | Render multiple sprites side by side in one image for batch review, optionally saving the PNG to outPath. |
| [`lint_sprite`](docs/tools.md#lint_sprite) | Check a sprite for 1px orphan pixels, fill ratio, colour count, and luminance contrast. |

#### Animation & Layers

| Tool | What it does |
|---|---|
| [`edit_frames`](docs/tools.md#edit_frames) | Animation frames: add (blank), duplicate, delete, move, timing (durationMs; all frames if no frame), tag (name a range of frames), untag. |
| [`edit_layers`](docs/tools.md#edit_layers) | Manage sprite layers in place: add, delete, rename, show, hide, move, or merge (onto the layer below, or flatten all visible when layer is omitted). |
| [`preview_animation`](docs/tools.md#preview_animation) | Render an animation strip with every frame (or one tag's frames in play order) side by side and onion-skinning. |

#### Sprite Stacks

| Tool | What it does |
|---|---|
| [`create_stack`](docs/tools.md#create_stack) | Draw a sprite stack (a 3D-looking object made of flat slices, bottom to top) in one call and see it at 8 angles. |
| [`preview_stack`](docs/tools.md#preview_stack) | Show slices stacked and turned at several angles, with thin-detail warnings. |
| [`export_stack`](docs/tools.md#export_stack) | Export a stack for game engines: a 1x strip <name>.png (bottom first) and <name>.stack.json with slice positions. |

#### Tilesets

| Tool | What it does |
|---|---|
| [`create_tileset`](docs/tools.md#create_tileset) | Create a tileset sprite arranged as a columns x rows grid of tiles. |
| [`generate_autotile`](docs/tools.md#generate_autotile) | Build a full autotile set from tiles 0..4 of a tileset (0 single, 1 horizontal, 2 vertical, 3 fill, 4 inner): blob47 (corners and sides), edge16 (sides) or corner16 (corners). |
| [`preview_tiling`](docs/tools.md#preview_tiling) | Check tiles in use: a tile repeated 3x3 to show seams (any sprite works as one tile), or for an autotile set, a random map built from it. |
| [`export_tileset`](docs/tools.md#export_tileset) | Export a tileset as <name>.png plus a Tiled .tsx, Godot 4 TileSet .tres or Defold .tilesource. |

#### Export & Import

| Tool | What it does |
|---|---|
| [`export_png`](docs/tools.md#export_png) | Write one frame of a sprite as a 1x <spriteName>.png in outputDir, overwriting any existing file. |
| [`export_to_defold`](docs/tools.md#export_to_defold) | Export one sprite as a 1x <spriteName>.png and Defold <spriteName>.atlas, checking game.project for nearest filtering. |
| [`export_spritesheet`](docs/tools.md#export_spritesheet) | Pack sprites at 1x into <sheetName>.png and <sheetName>.json (pixgen or Aseprite format), overwriting existing files. |
| [`export_defold_atlas`](docs/tools.md#export_defold_atlas) | Export sprites and flipbook animations as PNGs plus one Defold <atlasName>.atlas, sharing duplicate frames. |
| [`export_to_godot`](docs/tools.md#export_to_godot) | Export sprites for Godot 4 as a packed 1x <sheetName>.png plus a .tres per sprite (AtlasTexture, or SpriteFrames for animated ones). |
| [`export_variants`](docs/tools.md#export_variants) | Export colour-swapped copies of one sprite across all frames and layers as 1x PNGs (and optional .pxdef.json files). |
| [`import_png`](docs/tools.md#import_png) | Convert a PNG into a sprite file, snapping pixels to the nearest palette colour (alpha < 128 becomes transparent). |
| [`import_aseprite`](docs/tools.md#import_aseprite) | Turn an .aseprite/.ase file into a sprite file, keeping frames, durations, layers (and their visibility) and tags. |
| [`export_aseprite`](docs/tools.md#export_aseprite) | Export a sprite as an indexed .aseprite/.ase file preserving frames, durations, layers, and tags. |

</details>
<!-- tools:end -->

## MCP Prompts

<!-- prompts:start -->
Pixgen registers built-in workflow prompts clients can invoke directly:

- `create-pixel-sprite` — Step-by-step workflow for crafting a clean, readable pixel-art sprite in Pixgen.
- `create-ui-panel` — Workflow for building a 9-slice UI button or panel plus interactive state variants.
- `create-animation-frames` — Workflow for a multi-frame sprite animation in one file: frames, timing, tags, preview and export to sheets, Defold or Godot.
- `create-sprite-stack` — Workflow for building a 3D-looking object from stacked flat slices, then previewing it turning.
<!-- prompts:end -->

## Examples

Every example is built entirely through Pixgen's MCP tools:

- **[Draw by parts](examples/draw-by-parts)** — start here: an eggplant, axe, frog, wizard and stone well built from lit, outlined parts, and the frog breathing and blinking (`npm run example:draw-by-parts`).
- **[RPG kit](examples/rpg-kit)** — 12 flat 16x16 icons (with colour-swapped potion variants), a 9-slice UI panel, contact sheet, and Aseprite-format spritesheet (`npm run example:rpg-kit`).
- **[Police car](examples/police-car)** — 10-slice sprite stack at 32x32 (`npm run example:police-car`).
- **[Sports car](examples/sports-car)** — 13-slice sprite stack at 64x64 with curved bodywork and rear wing (`npm run example:sports-car`).
- **[Lighthouse](examples/lighthouse)** — 57-slice coastal sprite stack at 64x64 with a rocky outcrop, staggered arched windows, rotating beacon beam, and zero thin-detail warnings (`npm run example:lighthouse`).
- **[Walk cycle](examples/walk-cycle)** — an 8-frame, 32x32 walking adventurer on three layers (`shadow`, `legs`, `body`), tagged and exported as an Aseprite-format sheet and an `.aseprite` file (`npm run example:walk-cycle`).
- **[Tileset](examples/tileset)** — five 32x32 pieces turned into a 16-tile coastal island `edge16` autotile set (128x128), with a random map preview and Tiled, Godot and Defold exports (`npm run example:tileset`).
- **[UI kit](examples/ui-kit)** — 9-slice buttons (normal, hover, pressed), panel, checkbox and slider, plus a mock options screen (`npm run example:ui-kit`).
- **[PNG import](examples/png-import)** — a messy PNG snapped to a palette and cleaned up (`npm run example:png-import`).
- **[Agent loop](examples/agent-loop)** — the draw, preview, fix, export loop as a GIF, built from real tool output (`npm run example:agent-loop`).
- **[Godot demo](examples/godot-demo)** — an animated slime and coin with tags, exported as Godot 4 `SpriteFrames` into a project you can open and run (`npm run example:godot-demo`).

## FAQ

**Does it work on Windows?** Yes, CI runs on Windows. Paths in tool calls may use `/` or `\`; in JSON config files
write backslashes twice (`"C:\\games\\art"`) or use forward slashes (`"C:/games/art"`). If your client can't start
`npx` directly, use `"command": "cmd", "args": ["/c", "npx", "-y", "pixgen", "--root", "C:/games/art"]`.

**My client doesn't show images. Can the agent still see its work?** Yes: `get_ascii_preview` returns the sprite as
text, one character per pixel, and `lint_sprite` reports problems in words. Both are in the default `full` profile
(not in `core`).

**Why does it refuse to write a file?** Writes are limited to the workspace root; the error names the root. Pass
`--root` (or set `PIXGEN_ROOT`) to your project folder. See [Workspace root](#workspace-root-sandboxing--cli-flags).

**How big can a sprite be?** Up to 128x128 pixels, 256 frames, 16 layers and 61 colours plus transparency. Bigger
scenes are built from several sprites, tiles or a sprite stack. The other limits are under [Limits](#limits).

**Which models work best?** Any model with tool use can drive Pixgen; models that can look at images make better art
because they can judge the previews. The [agent benchmark](bench/README.md) measures this on fixed tasks.

**Where do undo steps go?** Into `.pixgen/history/` under the root. Add it to `.gitignore`.

## Showcase

Made something with Pixgen? Open a pull request adding it here, or share it in
[Discussions](https://github.com/Ali-hagha/Pixgen/discussions).

<!-- - [Game or project name](link): one line about what Pixgen made for it. -->

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the project layout, how to add a tool and PR guidelines, and
[docs/architecture.md](docs/architecture.md) for how the code fits together. Report security problems as described in
[SECURITY.md](SECURITY.md). To run locally:

```bash
git clone https://github.com/Ali-hagha/Pixgen.git
cd Pixgen
npm install
npm test
node dist/index.js --help
```

## License

[MIT](LICENSE)
