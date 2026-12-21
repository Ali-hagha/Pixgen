# Draw by parts: one worked example per kind of drawing

![An eggplant, an axe, a frog, a wizard and a stone well](sheet.png)

![The frog breathing and blinking](frog_idle.gif)

Five sprites and an animation, each drawn through Pixgen's MCP tools from a few lit, outlined parts. They show the order
the `create-pixel-sprite` prompt teaches: silhouette, forms, materials, details, review.

| Sprite | Kind | What to look at |
|---|---|---|
| Eggplant | Organic | One big `blob`, a shine that follows its curve, and leaves drawn over it as tapered strokes |
| Axe | Materials | One light on wood, leather and steel, told apart by ramp and contrast |
| Frog | Creature | Overlapping parts, and oversized eyes placed by hand with `pixmap` |
| Wizard | Character | Big simple shapes for hat, beard and robe, with `shade` for the folds |
| Well | Scenery | Flat stones on a wall, lit as one form with `shade` and `clip`, and a `texture` roof |
| Frog, idle | Animation | Four frames posed in one `draw` call, by moving and reshaping parts by `id` |

For the other kinds, see the [tileset](../tileset), the [UI kit](../ui-kit) and the longer [walk cycle](../walk-cycle).

## Rebuild it

From the repository root:

```bash
npm install
npm run example:draw-by-parts
```

Each sprite's steps are saved next to it in `sprites/<name>.recipe.json`. To see how an edit works, ask an agent to
change one part, such as "make the wizard's robe red", and only that part's steps change.
