# RPG kit: flat 2D sprites, variants, and 9-slice UI

![A 6x2 grid of 16x16 pixel-art RPG icons: sword, shield, red/blue/green potions, heart, gem, coin, key, closed and open chests, and a green slime](sheet.png)

A small set of flat 16x16 icons and a 24x24 9-slice dialog panel built entirely through Pixgen's MCP tools using the built-in `sweetie16` palette preset.

![A 24x24 bevelled RPG dialog panel zoomed to 8x with cyan 9-slice guide lines](ui_panel.png)

## Rebuild it

From the repository root:

```bash
npm install
npm run example:rpg-kit
```

[`build.mjs`](build.mjs) drives Pixgen over stdio MCP to:

1. Create 10 base sprites with `create_sprite` and draw them via `draw` (`pixmap`), checking each one with `lint_sprite`.
2. Generate `potion_blue` and `potion_green` colour swaps from `potion_red` using `export_variants` (saving both PNGs and `.pxdef.json` sources).
3. Draw `ui_panel` with `panel`, `rounded_rect`, and `slice9: [5, 5, 5, 5]`, then save a zoomed preview with guide lines via `preview`.
4. Render the 6x2 review contact sheet (`sheet.png`) with `render_sheet`.
5. Pack all 13 sprites into a 1x tight spritesheet (`out/rpg_kit.png` + `out/rpg_kit.json` in `aseprite-array` format) with `export_spritesheet`.
