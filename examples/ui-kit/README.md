# UI kit: 9-slice buttons, panel, checkbox and slider

![A mock options screen with checkboxes, a volume slider and two buttons](options_screen.png)

![The kit: button normal, hover and pressed, panel, checkbox off and on, slider track and knob](sheet.png)

Small 9-slice UI elements drawn through Pixgen's MCP tools with the `panel` step. The insets are stored in each sprite
file, and the engine stretches the middle while keeping the corners crisp. The mock screen uses the same styles at the
sizes a game would stretch them to.

## Rebuild it

From the repository root:

```bash
npm install
npm run example:ui-kit
```

[`build.mjs`](build.mjs) drives Pixgen over stdio MCP to:

1. Draw each element with `create_sprite` (with `slice9` insets) and `draw`'s `panel` step. One style object per look
   (button, pressed, window, slot, knob) keeps them consistent.
2. Make the hover button from the normal one with `export_variants`, swapping each colour for a lighter one.
3. Draw the pressed button 1px lower, with light and shade swapped so it looks sunk in.
4. Check everything with `lint_sprite`, save [`sheet.png`](sheet.png) with `render_sheet`, and pack the kit into
   [`out/ui_kit.png`](out/ui_kit.png) and [`out/ui_kit.json`](out/ui_kit.json) (with the 9-slice insets) with
   `export_spritesheet`.
5. Compose the options screen with `blit` (checkboxes, knob), `panel` at other sizes, and the `text` step for labels.

The insets are in `out/ui_kit.json`. In Defold, put them in a GUI box node's or sprite's Slice9 property; in Godot,
`export_to_godot` lists them as a NinePatchRect's patch margins.
