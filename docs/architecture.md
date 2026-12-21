# Architecture

How a tool call travels through Pixgen, and why the pieces are shaped the way they are. For the file layout, see
[CONTRIBUTING.md](../CONTRIBUTING.md#project-layout).

## The path of one call

```
MCP client ──stdio──▶ index.ts ──▶ server.ts (McpServer, --tools profile)
                                        │
                                        ▼
                          tools/<group>.ts handler   ◀── arguments already checked by its Zod schema
                                        │
                     ┌──────────────────┼────────────────────┐
                     ▼                  ▼                    ▼
               tools/context.ts    render.ts, stack.ts   exporter.ts, godot.ts,
               edit / editAll      animation.ts          tileset-export.ts, aseprite.ts
                     │             (preview images)      (engine files)
                     ▼                  │                    │
             workspace.ts ◀─────────────┴────────────────────┘
             loadSprite / saveSprite / writeFile: every path checked against the root
                     │
                     ▼
             sprite.ts (parse, serialise) ── doc.ts (frames, layers, tags)
                     │
                     ▼
             ops/ (drawing operations on one plain canvas)
```

1. **Start-up.** `index.ts` parses the CLI (`cli.ts`). `pixgen export` goes to `cli-export.ts` and never starts a
   server. Otherwise `Workspace.discover` settles the root (flag, environment, `pixgen.config.json`, or the working
   directory) and `createPixgenServer` registers each group in `TOOL_GROUPS`, the prompts and the resources. With
   `--tools core`, a proxy around the server drops every `registerTool` call whose name isn't in `CORE_TOOLS`, so the
   tool modules don't need to know about profiles.
2. **Validation.** The MCP SDK checks arguments against each tool's Zod schema before the handler runs. Schemas carry
   the limits from `limits.ts` (coordinates, list lengths, step counts), so most bad input never reaches the handler.
   `create_stack` is the exception: its steps are validated inside the handler (`parseSteps`) so the full step schema
   isn't repeated in the tool list.
3. **The handler.** Each handler is wrapped in `safe()`, which turns any thrown `Error` into a tool result with
   `isError: true` and the message. Errors are written for the agent: they name the field, the valid range and the
   tool that helps (for example, "get_ascii_preview lists the colours").
4. **Editing.** Tools that change a sprite go through `drawCall` (drawing on one frame, layer or tile) or `editAll`
   (every frame and layer, for resizing and transforms) in `tools/context.ts`. Both load the file, work on a deep copy
   and save only if the operation finished, so a failing step leaves the file untouched. `drawCall` also looks up colour
   names and keeps the sprite's recipe: the steps it saves are replayed when `draw` gets `edits` (`recipe.ts`).
5. **Saving.** `Workspace.saveSprite` serialises the sprite and pushes the version it replaces onto the undo stack.
6. **The result.** Text for the agent, plus an image (base64 PNG) for previews.

## Sprites and documents

A sprite in memory is a `CanvasState` (`types.ts`): name, size, palette and `pixels`, a grid of palette indices. Every
drawing operation in `ops/` works on exactly that, one plain grid, and knows nothing about frames or layers.

Frames, layers and tags live in an optional `doc` (`doc.ts`): a list of layers, and per frame a duration and one grid
("cel") per layer. When `doc` is present, `pixels` always holds frame 0 with the visible layers combined, so code that
only reads `pixels` (previews, lint, single-image exports) keeps working on animated sprites. `celView` hands an
operation one cel as a plain canvas and `commitCel` writes it back and refreshes `pixels`. A sprite that becomes plain
again (one visible layer, one frame, no tags) drops its `doc` and is saved as format version 1, so files stay as
simple, and as readable by older Pixgen versions, as their content allows.

Tilesets are sprites with a `tileset` field. `extractTile` and `putTile` give an operation one tile as its own canvas,
which is how `draw` with `tile` reuses every drawing step unchanged.

## The sandbox

All file access goes through `Workspace`:

- `resolveWrite` resolves symlinks (`realPath`, including for files that don't exist yet) and refuses anything outside
  the root, unless `allowAnyPath` is set.
- `resolveRead` does the same check only with `strictRoot`; by default reads may leave the root so agents can import
  PNGs and palettes from elsewhere.
- JSON reads are size-checked before reading (`readLimited`); PNG and Aseprite sizes are checked before decoding.
- Exports that update files people may also edit by hand (Defold atlases, Godot resources, Tiled tilesets) only
  replace files carrying Pixgen's marker.

[SECURITY.md](../SECURITY.md) lists what this promises.

## Undo and redo

Each sprite has two stacks of earlier file contents (the serialised JSON, not diffs): `undo` and `redo`, up to 20
entries each. `saveSprite` pushes the replaced version onto `undo` and clears `redo`; `undo` swaps the current file
onto `redo` and restores the top of `undo`, and `redo` does the reverse.

The stacks are kept in memory and mirrored to `.pixgen/history/<hash of the path>.json` under the root, so they
survive restarts. A history file is trimmed oldest first if it grows past 8 MB. Sprites outside the root (with
`allowAnyPath`) keep their history in memory only, as does a `Workspace` created with `persistHistory: false`.

Each entry also holds the sprite's recipe file as it was, so the saved steps go back and forth with the pixels.

Whole files are simple and robust: undo can never produce a file that didn't exist before, and sprites are small
(1 MB at most).

## Rendering and export

- `render.ts`: scaled previews with a checkerboard, pixel grid, greyscale check and 9-slice guides; contact sheets.
- `review.ts`: `preview`'s review view (every size, greyscale, silhouette, light and dark) and before/after comparisons.
- `animation.ts`: onion-skinned frame strips and GIFs with per-frame delays, using the encoder in `gif.ts`.
- `stack.ts`: sprite stacks drawn at any angle, turntables and turning GIFs.
- `packer.ts`: grid and shelf packing with edge extrusion for spritesheets.
- `exporter.ts`: PNG, spritesheet JSON (Pixgen and Aseprite formats), colour variants, stack strips, Defold atlases.
- `godot.ts`, `tileset-export.ts`, `aseprite.ts`: Godot resources, Tiled/Godot/Defold tilesets, and the `.aseprite`
  reader and writer.

Exports check every frame and layer against the sprite's palette file first (`loadForExport`), so a sprite that has
drifted from its shared palette is caught before it reaches the game.

## Testing

`test/` uses `node --test` against the built `dist/`. Most tests drive a real server through an in-memory MCP
transport, the way an agent would. `golden.test.mjs` rebuilds every example and compares images byte for byte,
`fuzz.test.mjs` throws seeded random input at the parsers and tools, and `agent.test.mjs` keeps the tool list within
its size budget.
