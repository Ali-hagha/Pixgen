# Contributing to Pixgen

Thanks for your interest in contributing to Pixgen! Please follow the [code of conduct](CODE_OF_CONDUCT.md), and
report security problems privately as described in [SECURITY.md](SECURITY.md). For how a call flows through the code,
read [docs/architecture.md](docs/architecture.md).

## Development Setup

Requires Node.js 20 or newer.

```bash
git clone https://github.com/Ali-hagha/Pixgen.git
cd Pixgen
npm install
npm test
```

## Project Layout

- `src/index.ts` — CLI entrypoint & stdio MCP transport wiring
- `src/cli-export.ts` — `pixgen export` (PNG/GIF export without an MCP client, with `--watch`)
- `src/cli.ts` — CLI argument parser and `--help` output
- `src/server.ts` — Builds the MCP server from `TOOL_GROUPS`, the prompts and the resources, and applies the `--tools` profile (`CORE_TOOLS`)
- `src/tools/` — One file per tool group (`palette`, `draw`, `preview`, `animation`, `stack`, `tileset`, `export`), plus `schemas.ts` (shared Zod schemas) and `context.ts` (shared helpers and result formatting)
- `src/prompts.ts` — Agent instructions sent on connection, and the MCP prompts
- `src/resources.ts` — MCP resources: `pixgen://sprite/<path>` and `pixgen://palette/<key>`
- `src/workspace.ts` — Root discovery, symlink-safe root checks (`strictRoot`, `allowAnyPath`), and undo/redo history (persisted in `.pixgen/history/`)
- `src/limits.ts` — Per-call input limits (file sizes, coordinates, step counts, image sizes)
- `src/palette.ts` — Hex validation, built-in starter palette presets, and palette profiles
- `src/palette-tools.ts` — Shading ramps, palette file parsers (`.gpl`, `.pal`, `.hex`, Adobe `.ase`) and perceptual colour distance
- `src/sprite.ts` — `.pxdef.json` serialization (versions 1 and 2), parsing, 9-slice validation, and ASCII preview
- `src/recipe.ts` — Recipes: the saved drawing steps behind a sprite, their file, and edits to them
- `src/motion.ts` — Motion hints: loop jumps, repeated frames, the ground line, and parts that change between frames
- `src/doc.ts` — Frames, layers and tags: the document model behind version 2 sprites, flattening and per-cel editing
- `src/ops/` — Drawing operations: `primitives`, `shape` (lit forms), `material` (shading and textures along a ramp), `colors` (names in steps), `effects`, `transform`, `text` (fonts and gradients), `lint`, `steps` (the `draw` dispatcher) and `core` (shared checks); `src/ops.ts` re-exports them
- `src/render.ts` — Scaled PNG previews, checkerboards, greyscale checks, 9-slice guides, and batch contact sheets
- `src/stack.ts` — Sprite-stack projection, turntable PNGs, and turning GIFs
- `src/gif.ts` — Animated GIF encoder
- `src/animation.ts` — Onion-skinned animation strips and per-frame-timed GIFs
- `src/tileset.ts` — Tile grids, autotile generation (blob47, edge16, corner16) and tiling previews
- `src/tileset-export.ts` — Tiled `.tsx`, Godot `TileSet` and Defold `.tilesource` writers
- `src/godot.ts` — Godot 4 `AtlasTexture` and `SpriteFrames` resources
- `src/aseprite.ts` — `.aseprite` reader and writer
- `src/packer.ts` — Native 1x spritesheet grid/shelf packing with border extrusion
- `src/exporter.ts` — PNG, spritesheet JSON (`pixgen` & Aseprite), colour variants, sprite-stack strips, and Defold `.atlas` export
- `src/importer.ts` — PNG-to-`.pxdef.json` import with nearest-palette snapping
- `test/` — `node --test` suites: `pixgen` (unit + MCP stdio), `stack`, `security` (sandbox and limits), `release`, `shape` (the lit-form step), `material` (clip, shade, texture and turned blits), `recipe` (colour names, ramps, and editing saved steps), `motion` (drawing on several frames, motion hints), `review` (review view, comparisons, lint hints), `agent` (tool-list size budget, tool profiles, error messages and resources), `bench` (the benchmark's tasks and checks), `animation`, `tileset`, `godot`, `aseprite`, `palette-tools`, `extras` (transforms, text, gradients, masks, undo/redo, `pixgen export`), `fuzz` (seeded; rerun a failure with `PIXGEN_FUZZ_SEED`), and `golden` (rebuilds every example and compares image bytes)
- `examples/` — Demos built through the MCP tools (`npm run example:<name>`); rerun them after any intended rendering change, since the golden tests compare against their images (images in an example's `input/` folder are sources, not outputs)
- `docs/` — `tools.md` (generated), `formats.md`, `sprite-stacks.md`, `architecture.md`
- `server.json` — MCP Registry entry; its `name` must equal `mcpName` in `package.json`, and its versions the package version
- `tools/gen-docs.mjs` — Regenerates `docs/tools.md` and the README tool and prompt lists from the server
- `bench/` — Agent benchmark: fixed tasks, automatic checks and a report (`npm run bench`, needs Claude API credentials), plus art subjects and blind A/B sheets for judging drawings by eye (`npm run bench:compare`, no API calls); see `bench/README.md`
- `scripts/changelog-section.mjs` — Prints one version's changelog section (used by the release workflow)

## Checks

```bash
npm test               # build + all tests
npm run test:coverage  # with coverage floors (90% lines, 80% branches, 90% functions)
npm run typecheck
npm run check          # Biome lint + format check (npm run format fixes formatting)
npm run docs           # regenerate docs/tools.md and the README tool list after changing a tool
```

```bash
npm run format         # Biome: fix formatting and safe lint issues
npm run docs:check     # fails if docs/tools.md or the README lists are stale
npm run example:<name> # rebuild one example (after an intended rendering change)
```

CI runs all of these. Lint and formatting use [Biome](https://biomejs.dev) rather than ESLint, because
`typescript-eslint` doesn't support TypeScript 7 yet.

## Adding a tool

1. **Pick the group.** Tools live in `src/tools/<group>.ts` (`palette`, `draw`, `preview`, `animation`, `stack`,
   `tileset`, `export`). A whole new area gets a new file with a `register<Area>Tools(ctx)` function, added to
   `TOOL_GROUPS` in `src/server.ts` (the order there is the order clients and docs list tools).
2. **Put the logic in a module, not the handler.** Drawing operations go in `src/ops/` (and into `DrawStep` plus
   `stepSchema` if they should be a `draw` step); renderers and exporters get their own file in `src/`. Keep them free
   of MCP and file access so they're easy to test.
3. **Register it.** Call `server.registerTool(name, { description, inputSchema }, safe(async (a) => ...))`.
   - Reuse the schemas in `src/tools/schemas.ts` (`pathArg`, `coord`, `color`, `frameArg`, ...). Give every integer a
     bound (`int()` does), or Zod adds ±2^53 limits that waste the agent's context.
   - Keep the description to one or two sentences: what it does and anything surprising. Describe a parameter only
     when its name doesn't say enough.
   - To change a sprite, use `edit` (one frame, layer or tile) or `editAll` (every frame and layer). Both save with
     undo and leave the file alone if your function throws. Write files only through `ws` so the sandbox applies.
   - Throw `Error`s whose message tells the agent how to fix the call; `safe()` turns them into error results.
4. **Decide on the core profile.** Only tools most sessions need belong in `CORE_TOOLS` (`src/server.ts`). The server
   instructions (`src/prompts.ts`) may only name core tools; a test checks this.
5. **Test it** through the MCP client like the other tests do, in the `test/` file for its area, including the error
   messages for likely mistakes.
6. **Update the docs.** Run `npm run docs`, mention the tool in the README section for its area, and add a
   `CHANGELOG.md` entry under `## [Unreleased]`. If the tool list outgrows the budget in `test/agent.test.mjs`, trim
   descriptions before raising it.

## Pull Request Guidelines

1. Keep `.pxdef.json` backwards-compatible: every version Pixgen ever wrote must still load, and a sprite is saved in the oldest version that can hold it (version 1 unless it has frames, layers, tags or a tileset) so older Pixgen releases can read it. A new field that older releases can't ignore needs a new version number.
2. Add or update tests for any new behaviour or bug fix, in the `test/` file for that area.
3. Verify `npm test`, `npm run check`, `npm run docs:check` and `npm pack --dry-run` pass cleanly before opening a PR.
4. Keep stdout free of logs during normal MCP server startup so stdio JSON-RPC clients are never broken.
5. Keep tool descriptions short and schemas tight: `test/agent.test.mjs` fails if the tool list an agent loads grows past its budget. For changes to tools or instructions, a before-and-after `npm run bench` is the best evidence.

## Releasing (maintainers)

1. Move the `## [Unreleased]` notes in `CHANGELOG.md` under a new `## [x.y.z] - YYYY-MM-DD` heading, leave an empty
   `## [Unreleased]` above it, and update the compare links at the bottom.
2. Bump the version with `npm version x.y.z --no-git-tag-version`, and set both `version` fields in `server.json` to
   match. `src/version.ts` reads it from `package.json`, and `npm test` fails if the changelog has no section for it
   or `server.json` disagrees.
3. Commit (`chore: release vx.y.z`), then tag and push: `git tag vx.y.z && git push origin main vx.y.z`.
4. The Release workflow tests, publishes to npm with provenance, and creates the GitHub Release from the changelog
   section. Tags with a pre-release suffix (`v2.0.0-rc.1`) publish under the `next` dist-tag.
