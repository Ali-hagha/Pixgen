# Contributing to Pixgen

Thanks for your interest in contributing to Pixgen!

## Development Setup

```bash
git clone https://github.com/Ali-hagha/Pixgen.git
cd Pixgen
npm install
npm test
```

## Project Layout

- `src/index.ts` — CLI entrypoint & stdio MCP transport wiring
- `src/cli.ts` — CLI argument parser and `--help` output
- `src/server.ts` — MCP tool and prompt registrations (Zod schemas + handlers)
- `src/workspace.ts` — Root discovery, `strictRoot` read/write enforcement, and in-memory undo stack
- `src/palette.ts` — Hex validation, built-in starter palette presets, and palette profiles
- `src/sprite.ts` — `.pxdef.json` serialization, parsing, 9-slice validation, and ASCII preview
- `src/ops.ts` — Drawing operations, canvas resize/crop, colour-mapped blitting, and sprite linting
- `src/render.ts` — Scaled PNG previews, checkerboards, greyscale checks, 9-slice guides, and batch contact sheets
- `src/stack.ts` — Sprite-stack projection, turntable PNGs, and turning GIFs
- `src/gif.ts` — Animated GIF encoder
- `src/packer.ts` — Native 1x spritesheet grid/shelf packing with border extrusion
- `src/exporter.ts` — PNG, spritesheet JSON (`pixgen` & Aseprite), colour variants, sprite-stack strips, and Defold `.atlas` export
- `src/importer.ts` — PNG-to-`.pxdef.json` import with nearest-palette snapping
- `test/pixgen.test.mjs` — Automated unit and MCP stdio integration tests
- `test/stack.test.mjs` — Sprite-stack, GIF, and example tests
- `examples/` — Demos built through the MCP tools (`npm run example:police-car`, `npm run example:sports-car`; rerun both after changing stack rendering)

## Pull Request Guidelines

1. Keep `.pxdef.json` backwards-compatible (`format: "pxdef"`, `version: 1`) so existing sprite assets stay readable and diff-friendly.
2. Add or update tests in `test/pixgen.test.mjs` for any new behaviour or bug fix.
3. Verify `npm test` and `npm pack --dry-run` pass cleanly before opening a PR.
4. Keep stdout free of logs during normal MCP server startup so stdio JSON-RPC clients are never broken.
