# PNG import: snap to a palette and clean up

| Source PNG | Imported and cleaned |
|---|---|
| ![A mushroom with off-palette colours, a soft halo and two stray pixels](input/mushroom_x8.png) | ![The mushroom straight after import, and after cleanup](before_after.png) |

Art from elsewhere (an old asset, a quick sketch, another tool's export) rarely matches your palette exactly.
[`input/mushroom.png`](input/mushroom.png) has the usual problems: colours a little off the palette with per-pixel
noise, a half-transparent anti-aliasing halo, and two stray pixels.

## Rebuild it

From the repository root:

```bash
npm install
npm run example:png-import
```

[`build.mjs`](build.mjs) drives Pixgen over stdio MCP to:

1. Import the PNG onto the `sweetie16` palette with `import_png`. Each colour snaps to the nearest palette entry and
   pixels under half opacity become transparent; the more solid halo pixels become outline-coloured bumps.
2. Find the problems: `lint_sprite` names the stray pixels, and `get_ascii_preview` shows the bumps.
3. Clear them with one `draw` `pixels` step, check again with `lint_sprite`, and save the before-and-after
   [`before_after.png`](before_after.png) with `render_sheet`.
4. Export [`out/mushroom.png`](out/mushroom.png) with `export_png`.

[`make-input.mjs`](make-input.mjs) made the messy source PNG (seeded, so it's reproducible).
