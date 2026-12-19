# Security policy

## Supported versions

Security fixes go into the latest release line. Update to it to get them.

| Version | Supported |
|---|---|
| 2.x | Yes |
| 1.x | No: 1.x can write anywhere on disk, see [the sandbox](#the-sandbox) |

## Reporting a vulnerability

Please don't open a public issue for a security problem. Report it privately through
[GitHub's private vulnerability reporting](https://github.com/Ali-hagha/Pixgen/security/advisories/new) instead.

Include what you can of: the Pixgen version, your OS and Node.js version, the tool calls or files that trigger the
problem, and what an attacker gains. A proof of concept helps most.

You should get a reply within a week. Once a fix is ready it ships in a patch release, and the advisory is published
with credit to you unless you'd rather stay anonymous.

## The sandbox

Pixgen is driven by an AI agent, and an agent can be steered by whatever it reads (a web page, an issue, a file), so
Pixgen treats every tool call as untrusted input. What it promises:

- **Writes stay inside the workspace root.** The root is `--root`, `PIXGEN_ROOT`, the folder of the nearest
  `pixgen.config.json`, or the directory the server starts in. Every output path (sprites, PNGs, GIFs, atlases, Godot,
  Tiled and Aseprite files, palettes, undo history in `.pixgen/history/`) is checked against it.
- **Symlinks are resolved before the check**, so a link inside the root that points outside it is refused. Links whose
  target is missing are refused too, since writing through them would create a file wherever they point.
- **Reads can be limited too.** By default Pixgen may read files outside the root (PNG imports, palettes, blit sources,
  Aseprite files). `--strict-root` (or `PIXGEN_STRICT_ROOT=1`, or `"strictRoot": true`) refuses them.
- **Input limits** keep one call from hanging the server or exhausting memory: 1 MB JSON files, 16 MB PNG and
  Aseprite files (PNG size is checked from the header before decoding), canvases up to 128x128 with 256 frames and 16
  layers, coordinates within ±4096, 2,000 drawing steps per call, 16,384 pixels per `set_pixels`, 500 items per list
  and 16-megapixel output images.
- **Files Pixgen didn't write are kept.** Exports that update shared files (Defold atlases, Godot resources, Tiled
  tilesets, Defold tilesources) only replace files that carry Pixgen's marker. `create_sprite`, `clone_sprite`,
  `create_palette` and `import_palette` don't replace an existing file unless the call says `overwrite`.
- **No network access and no code execution.** Pixgen never fetches URLs, runs commands or evaluates input.

`--allow-any-path` (or `PIXGEN_ALLOW_ANY_PATH=1`, or `"allowAnyPath": true`) turns the write limit off, as before
2.0. Use it only when you trust everything the agent reads.

What counts as a vulnerability: anything that gets around the points above, such as writing or (with
`--strict-root`) reading outside the root, crashing or hanging the server with a crafted call or file, or making
Pixgen replace a file it shouldn't. Parsing bugs in the PNG, Aseprite and palette readers are in scope.
