# Changelog

All notable changes to Pixgen are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and Pixgen uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.1.0] - 2026-12-20

### Added

- Standard MCP `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint: false`) on all 42
  tools.
- `list_sprites` and `delete_sprite` tools for discovering and safely removing `.pxdef.json` files inside the
  workspace root (with undo history cleanup on delete).
- Domain tool presets for `--tools` / `PIXGEN_TOOLS`: `animation` (15 tools), `tileset` (13), `godot` (20), and
  `defold` (21), alongside `core` (12) and `full` (42).
- `MAX_GIF_FRAMES = 512` limit in the animated GIF encoder to bound memory/work.
- Additional test coverage for tool annotations, parameter descriptions, domain presets, `list_sprites`/`delete_sprite`,
  GIF frame limits, and `pixgen.config.json` size limits.

### Changed

- Upgraded descriptions and complete parameter descriptions (including nested schema fields) on all 22 C-tier and
  B-tier tools for clearer side-effect, overwrite, error, return-shape, and sibling disambiguation guidance.
- Highlighted `--tools core` in README client setup snippets and documented all tool profiles in `README.md` and
  `server.json`.
- Updated the MCP Registry title in `server.json` to `Pixgen — Pixel Art & Sprites` and refreshed `lhm.plugin.json`.
- Hardened the release workflow (`release.yml`) to skip publishing already-present MCP Registry versions and pin
  `mcp-publisher` `v1.8.41`.

## [2.0.0] - 2026-12-19

### Breaking

- Writes are now confined to the directory the server starts in when no `--root`, `PIXGEN_ROOT` or
  `pixgen.config.json` is given. Before, writes could go anywhere. Pass `--allow-any-path` (or set
  `PIXGEN_ALLOW_ANY_PATH=1`, or `"allowAnyPath": true` in the config) to get the old behaviour back.
- Node.js 20 or newer is required (Node 18 is end-of-life).
- Drawing steps (`draw`, `create_stack`) reject unknown fields, such as `w` instead of `width`, instead of ignoring
  them. Before, a misspelt field silently fell back to its default.

### Security

- The root check now resolves symlinks first, so a link inside the root that points outside it is refused for writes
  (and for reads with `--strict-root`). Symlinks whose target is missing are refused too.
- Input limits keep one bad call from hanging the server or exhausting memory: coordinates within ±4096 (shapes are
  clipped to the canvas), at most 2,000 drawing steps per `create_stack` call, 16,384 pixels per `set_pixels`, 500 items
  per list, 1 MB JSON files, 16 MB PNG imports (sizes checked from the PNG header before decoding) and 16-megapixel
  output images.

### Fixed

- File names that start with two dots, such as `..foo.pxdef.json`, are no longer mistaken for paths outside the root.
- A malformed `pixgen.config.json` now gives a clear error instead of crashing at startup.
- A sprite or palette file with a non-string colour (or `paletteProfile`) now gives a clear error instead of a
  `TypeError`. Found by the new fuzz tests.

### Added

- `--allow-any-path` CLI flag, `PIXGEN_ALLOW_ANY_PATH` environment variable and `allowAnyPath` config key.
- Examples: an RPG kit (flat icons, colour variants, a 9-slice panel and an Aseprite-format sheet), a lighthouse
  sprite stack, a Godot 4 project, a walk cycle, an autotiling tileset, a 9-slice UI kit, a PNG import cleanup and the
  agent loop GIF. Each is rebuilt and compared image for image in CI.
- `preview_tiling` takes an `outPath` to save the image.
- CI on Node 20, 22 and 24, plus Windows and macOS; tag-triggered releases with npm provenance; Dependabot.
- Docs: a generated [tool reference](docs/tools.md) with every parameter, plus [file formats](docs/formats.md) and
  [sprite stacks](docs/sprite-stacks.md) guides.
- `--tools core` (or `PIXGEN_TOOLS=core`) offers only the 12 tools most sessions need, for a smaller agent context.
- MCP resources: `pixgen://sprite/<path>` (a sprite file plus a preview image) and `pixgen://palette/<key>` (built-in
  palettes), so clients can attach them to a conversation without a tool call.
- An [agent benchmark](bench/README.md): 14 fixed tasks run against Claude, with automatic checks, a markdown report
  and a contact sheet (`npm run bench`, needs Claude API credentials).
- Animation: frames with their own durations and tags (forward, reverse, pingpong) inside one sprite file.
  `edit_frames` adds, duplicates, deletes, moves, times and tags frames; `preview_animation` shows an onion-skinned strip
  and writes a GIF. `draw`, `set_pixels`, `fill_rect`, `preview`, `get_ascii_preview`, `lint_sprite` and `export_png`
  take a `frame`. Sprite sheets and Defold atlases get one animation per tag with real frame durations.
- Layers: `edit_layers` adds, deletes, renames, shows, hides, moves and merges layers; edits take a `layer`.
- Tilesets: `create_tileset`, `generate_autotile` (47-tile blob, 16-tile edge or corner sets from five drawn pieces),
  `preview_tiling` (seams or a random autotiled map), and `export_tileset` to Tiled `.tsx`, Godot `TileSet` (with
  terrains) or Defold `.tilesource`. `draw` takes a `tile`.
- Godot 4: `export_to_godot` writes a packed PNG with an `AtlasTexture` per sprite and a `SpriteFrames` per animated
  sprite, plus a [demo project](examples/godot-demo).
- Aseprite: `import_aseprite` and `export_aseprite` read and write `.aseprite` / `.ase` files with frames, layers and
  tags.
- Palette tools: `generate_ramp` (hue-shifted shading ramps, optionally appended to a palette file), `import_palette`
  (GIMP, JASC, Lospec, Adobe swatches, Aseprite or pasted hex), `set_palette` `match: "nearest"` and `map` to move a
  sprite onto a new palette, and a `lint_sprite` warning for colours too close to tell apart.
- `transform_sprite` flips, rotates and scales every frame and layer; 9-slice insets follow.
- `text` (3x5 and 5x7 fonts) and `gradient` (ordered dithering; down, up, left, right or radial) drawing steps, and a
  `mask` on `draw` to change only a rectangle or only some colours.
- `redo`, and undo history that survives restarts (kept in `.pixgen/history/` under the root).
- Community files: `SECURITY.md` (private reporting and the sandbox model), `CODE_OF_CONDUCT.md`, issue and pull
  request templates, an [architecture guide](docs/architecture.md), and a step-by-step "adding a tool" section in
  `CONTRIBUTING.md`.
- MCP Registry metadata: `server.json` and `mcpName` in `package.json`.
- README: the agent loop as a GIF ([agent-loop example](examples/agent-loop)), a comparison with image-generation
  models, an FAQ and a showcase section.
- `pixgen export <files or folders>` exports sprites to PNG (and animations to a strip and GIF) without an MCP client,
  with `--out`, `--scale` and `--watch`.

### Changed

- Tool descriptions are 37% shorter (the 1.1 tools take about 6,800 tokens instead of 10,700), and integer fields
  lose their meaningless ±2^53 bounds. With the new tools the full list is about 10,300 tokens; `--tools core` is about
  5,000.
- Sprite files use format version 2 when they have frames, layers, tags or a tileset. Version 1 files still load, and
  sprites without those features are still saved as version 1.
- Clearer error messages for common mistakes: a colour that isn't in the palette names the valid range, an
  off-canvas pixel names the canvas size, and a bad drawing step names its position, op and field.
- Internals reorganised: tools live in `src/tools/` by group and drawing operations in `src/ops/`. Biome lint and
  formatting, stricter TypeScript checks, coverage floors, golden-image tests for every example and seeded fuzz tests
  run in CI.

## [1.1.0] - 2026-12-16

### Added

- Sprite stacks: `create_stack` draws every slice in one call, and `preview_stack` shows the stack at several angles
  and can save a PNG and a looping GIF.
- `export_stack` writes a 1x strip plus `.stack.json` for game engines.
- Warnings for 1px-thin details that disappear as a stack turns.
- `create_palette` makes shared palette files.
- Workflow guidance sent to agents on connection, and the `create-sprite-stack` prompt.
- Police car and sports car examples, built through the MCP tools.

### Fixed

- Wrong step names in the `create-pixel-sprite` prompt.

## [1.0.0] - 2026-12-16

First public release.

### Added

- MCP server over stdio with tools to create, draw on, preview, lint and export indexed `.pxdef.json` sprites.
- Drawing steps: pixels, rect, rounded rect, line, ellipse, fill, dither, shift, blit, mirror, outline, selective
  outline, bevel, drop shadow, panel, pixmap, replace and clear, applied all-or-nothing with 20 steps of undo.
- Built-in palette presets (`default`, `pico8`, `sweetie16`, `gameboy`, `1bit`), palette profiles, and PNG import that
  snaps to the nearest palette colour.
- Zoomed previews, contact sheets and sprite linting.
- Exports: 1x PNGs, colour variants, spritesheets (`pixgen`, `aseprite-hash`, `aseprite-array`), and Defold atlases
  with a nearest-filter check.
- 9-slice insets for UI sprites.
- CLI with `--root`, `--strict-root`, `--version` and `--help`, plus `PIXGEN_ROOT`, `PIXGEN_STRICT_ROOT` and
  `pixgen.config.json`.

[Unreleased]: https://github.com/Ali-hagha/Pixgen/compare/v2.1.0...HEAD
[2.1.0]: https://github.com/Ali-hagha/Pixgen/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/Ali-hagha/Pixgen/compare/v1.1.0...v2.0.0
[1.1.0]: https://github.com/Ali-hagha/Pixgen/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/Ali-hagha/Pixgen/releases/tag/v1.0.0
