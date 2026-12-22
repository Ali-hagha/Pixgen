# Art quality plan: help agents draw better art with Pixgen

**Status:** the tooling for phases 0 to 5 is built, and phase 6's prompt, examples and docs are done. A first blind run of
phase 6 against v2.1.0 (section 9, 2026-12-21) did not pass: maintainer picks were 6 / 5 / 7 (55%) on practice and
2 / 3 / 1 (40%) on held-out, below the 70% / 60% targets. Phase 6 stays open. Written against v2.1.0 (`057329e`).

**Goal:** an agent using Pixgen should make clearly better art than it does today, across items, characters, scenery,
tiles, UI and animation. We get there in a loop: build one thing, draw real art with it, compare, revise.

**Not the goal:** more tools for their own sake, an image generator, or a replacement for a skilled pixel artist.

## 1. Why

We drew the same 10-item set of 24x24 food icons twice, with the same model and palette: once with a throwaway Python
script, once with Pixgen's `draw`. The scripted set looked better, most clearly on round, organic items.

Part of that was process, not Pixgen: the scripted sprites got more revision, and one Pixgen sprite was made smaller on
purpose. The rest points at real gaps. The script could shade a form from a light direction, build lobed and tapered
shapes, outline each part as it went, and redraw everything after one number changed.

That's one small test on one kind of art. Phase 0 checks how far it holds before we build much.

## 2. What's missing

"Workaround" means it can be done today, but takes extra calls or care that agents rarely spend.

| # | Gap | Today in v2.1.0 | Hurts most |
|---|---|---|---|
| **See** | | | |
| S1 | Comparing versions | `preview` shows one sprite. Undo history exists but can't be viewed | Everything: a worse redraw goes unnoticed |
| S2 | Judging at game size | Possible, one `preview` call per scale, background and greyscale | Icons, characters |
| S3 | Useful lint | An "orphan" is only a pixel with no opaque neighbour, so noise inside a sprite passes. No check for jagged edges, outline gaps or clipped art | Everything |
| **Shape** | | | |
| F1 | Organic shapes | `rect`, `rounded_rect`, `ellipse`, 1px `line`. No curve, polygon, taper or thick stroke, so agents type `pixmap` rows by hand | Plants, creatures, hair, cloth |
| F2 | Rotated parts | `blit` can't flip, turn or scale. `transform_sprite` turns the whole sprite by 90° only | Limbs, tools, leaves |
| **Shade** | | | |
| L1 | Light on a form | Workaround: an off-centre radial `gradient` plus a colour mask. `bevel` only shades edges | Anything round |
| L2 | Outline per part | `outline` and `sel_outline` cover the whole layer. Workaround: one layer per part | Overlapping parts |
| L3 | Clipping one step | `mask` applies to a whole `draw` call, so shading inside a shape needs its own call | Folds, stripes, shadows |
| L4 | Textures | Only two-colour `dither` | Wood, stone, fur, foliage, ground |
| **Edit** | | | |
| E1 | Changing a shape later | The file stores pixels, not steps, so "2px wider" means redrawing | Every revision |
| E2 | Colours by name | Steps take palette numbers only, though palette files have names | Large palettes, wrong-colour mistakes |
| E3 | Ramps | `generate_ramp` makes colours, but nothing records which ones form a ramp | Consistent shading across a set |
| **Move** | | | |
| M1 | Moving parts between frames | `draw` edits one frame of one layer per call. No per-frame offsets, squash or rotation | Walk cycles, idles |
| **Prove** | | | |
| P1 | Measuring art quality | `npm run bench` checks sizes, palettes, orphans and files. An ugly sprite can score 100% | Knowing whether any of this works |

**The hard limit is the tool list.** Its size is capped by `test/agent.test.mjs`:

| Profile | Size now | Budget | Room left |
|---|---|---|---|
| full | 53,680 characters | 55,000 | 1,320 |
| core | 22,366 characters | 23,000 | 634 |

The `draw` schema alone is 8,471. New steps won't fit without making room, so phase 0 deals with that first.

## 3. The loop

Every phase from 1 onwards ends with this loop. A phase isn't done because its code works; it's done when the art is
better.

1. **Build** the smallest useful version, with tests.
2. **Draw** the practice set (below) with fresh agents that have only the tool list and server instructions. An agent
   that helped build the feature already knows the tricks.
3. **Check:** run the lint, then put old and new side by side, blind: shuffled, labelled A and B, at game size and large.
4. **Diagnose** every loss and tie. Was it the tool, the instructions, or the drawing? Read the transcript: did the agent
   use the new feature, misuse it, or never find it?
5. **Revise** the tool, its defaults or its wording. Change one thing at a time. Go to 2.

**Move on** when the phase meets its target. **Stop and rethink** after 3 rounds without meeting it: simplify the
feature, or drop it. Dropping one is a good result if the art shows it doesn't help.

### Practice set

Fixed prompts, sizes and palettes, chosen so that no one kind of art dominates:

| Kind | Subjects |
|---|---|
| Organic | Tomato 24x24, leafy cabbage 24x24, mushroom cluster 24x24 |
| Tapered or angled | Carrot 24x24, sword 16x16 |
| Material | Glass potion 16x16, wooden crate 24x24, wicker basket with contents 24x24 |
| Tiny | Coin 12x12 |
| Creature | Slime 16x16, hen 24x24 |
| Character | Adventurer 24x32, front view |
| Scenery | Tree 32x48, small cottage 48x48 |
| Tile and UI | Grass tile 16x16, wooden 9-slice panel 24x24 |
| Motion | 4-frame side-view walk 16x24 |
| Stack | Barrel, 16x16 slices |

**Held-out set**, drawn only at the end of phases 2, 4 and 6: pear, fish, boot, treasure chest, owl, campfire (4-frame
loop). It shows whether we improved Pixgen or just tuned it to the practice set. Don't tune to its results.

### Scoring

- **Main measure: blind preference.** For each pair, the reviewer picks A, B or tie. The maintainer's picks decide. A
  model's picks are a cheap first filter and are reported separately.
- **Reasons:** each loss gets one tag: silhouette, form, material, readability at 1x, colour, consistency or motion.
- **Cost:** steps, calls, errors, tokens and revision passes per sprite. Better art at five times the cost isn't a clear win.
- Give both sides the same model, prompt, palette and number of passes. Otherwise we measure effort, not tools.
- Draw each subject 3 times per version. One drawing each is mostly luck. Even so, these are small samples: treat a
  narrow win as a tie.

## 4. Phases

Each phase can ship on its own. The order puts cheap things that help every sprite first.

### Phase 0: baseline and room to work

- [x] Add the practice and held-out prompts to `bench/`, separate from the current pass/fail tasks.
- [x] Add a script that builds blind A/B sheets from two result folders and records the picks and tags. It should also
      accept drawings made in an ordinary agent session, so a round doesn't require API spending.
- [ ] Draw the practice set with v2.1.0 twice: **one pass** and **up to three passes**. The difference shows how much is
      process and how much is tools.
- [x] Make room in the tool list. Try, in this order:
  1. Trim wording and repeated fields in the `draw` schema.
  2. Describe rarely used steps briefly, check them in the handler as `create_stack` already does, and keep the full
     reference in one place agents can ask for.
  3. Raise the budget, as a last resort and with a before-and-after benchmark.

**Done when** the baseline sheets exist, the picks are recorded, and `core` has at least 2,500 characters free without
more tool errors on the existing benchmark.

Built so far: 18 practice and 6 held-out subjects in `bench/practice.json`; `npm run bench:compare` for the sheets (see
[bench/README.md](../bench/README.md)); and `core` went from 634 to 2,630 characters free, phase 1 included, using
options 1 and 2. Still open: baseline repeats 2 and 3, and whether agents make more mistakes with the shortened
steps.

**Decision point:** if three passes close most of the gap, do phase 1 and then re-rank phases 2 to 5 before building.

### Phase 1: see problems (S1, S2, S3)

Cheapest phase, and every later round depends on it.

- [x] **Review view in `preview`:** one image with the sprite large, at 1x, 2x and 3x, in greyscale, as a silhouette, and
      on a light and a dark background.
- [x] **Compare in `preview`:** `against` takes another sprite or `"previous"` (the last undo entry), shown side by side
      with changed pixels marked. For animations, compare the same frame.
- [x] **Lint hints**, listed apart from warnings because each is sometimes intended:
  - single pixels unlike all their neighbours, inside the sprite (a highlight can be one);
  - jagged steps along curved edges;
  - gaps in an outline, and art cut off by the canvas edge;
  - two sprites in a set with nearly the same silhouette.
- [x] **Instructions:** ask for at least two look-and-fix passes, a comparison before replacing art, and a check at game
      size.

**Done when** agents compare before replacing art in most runs, and hints point at real problems at least 70% of the
time on the practice set. Remove any hint that doesn't earn its place.

Built, not yet measured. On the 35 finished sprites in `examples/` that aren't stack slices, the hints fire on 3; that
shows they stay quiet on good art, not that they catch problems in weak art.

### Phase 2: build and light a form (F1, L1, L2)

The biggest expected gain. One new `draw` step, `shape`, instead of many. A sketch, not a final API:

```json
{
  "op": "shape",
  "kind": "blob",
  "points": [[4, 12], [8, 8], [12, 9], [16, 8], [20, 12], [18, 19], [12, 21], [6, 19]],
  "ramp": [24, 25, 26],
  "form": "round",
  "outline": 23
}
```

- [x] **Kinds:** `ellipse`, `polygon`, `blob` (a smooth closed curve through the points) and `stroke` (a path with a start
      and end width, for leaves, limbs, tails, roots and horns).
- [x] **Forms:** `flat`, `round` (a ball or cushion) and `tube` (shaded across a stroke). Shading turns into flat bands of
      ramp colours, dark to light, with no dithering unless asked.
- [x] **Light:** one direction per `draw` call, top left by default, so parts can't disagree by accident.
- [x] **Outline:** drawn inside the part's own edge, so parts drawn later overlap cleanly.
- [x] Allow half-pixel coordinates in `shape`. Small sprites need them for symmetry.
- [x] Clean the edges: no doubled corners, no single-pixel bumps.
- [x] `create_stack` shares the `draw` steps, so check that `shape` works there too.

**Watch for:** everything looking like the same shiny ball; pillow shading (bands that just follow the outline); mushy
results below about 8px, where hand-placed pixels should still win.

**Done when**, against the phase 1 build, the new version is preferred in at least 70% of decided pairs for organic,
tapered and creature subjects, no kind of art gets clearly worse, and the held-out set also leans the same way.

Built, not yet judged: `src/ops/shape.ts`, plus `light` on `draw`. Where it differs from the sketch above:

- There is no `flat` form: a ramp of one colour is flat.
- An ellipse takes two opposite corners in `points`, and a stroke takes `widths` along its length (`[1, 5, 1]` for a leaf).
- Round blobs are inflated like a balloon, so bands follow the light and not the outline.
- `create_stack` accepts `shape` but has no `light`, because shading painted on a slice turns with the object. The stack
  prompt asks for one-colour shapes.

It uses about 1,300 characters of the tool list, which leaves `core` 1,317 for phases 3 to 5.

### Phase 3: control and materials (L3, L4, F2)

- [x] **`clip` on a step:** limit it to the last shape, a rectangle or chosen colours, all within one call.
- [x] **`shade` step:** move pixels in an area one or more places up or down a ramp. This gives folds, contact shadows
      and overlap shadows without choosing colours again.
- [x] **`texture` step:** a few patterns drawn in ramp colours inside a clip: wood grain, weave, brick, scales, speckle.
      Seeded, so the result repeats. Start with the two the practice set needs most.
- [x] **Turned parts:** let `blit` flip and turn by 90°. Then try free rotation; ship it only if the results need little
      clean-up at 16 to 32px.

**Done when** material and scenery subjects reach the 70% target and the crate, basket and cottage lose fewer pairs for
"material".

Built, not yet judged: `src/ops/material.ts`, `clip` in `src/ops/steps.ts`, and `flip` and `rotate` on `blit`.

- **Textures so far:** `wood` (crate, panel, cottage) and `weave` (basket). Brick, scales and speckle wait for the art
  to ask for them.
- `shade` and `texture` only move pixels that already have a ramp colour. A lit basket stays lit under its weave, and
  outlines are never touched. The part has to be drawn in ramp colours first.
- `clip: {last: true}` means the last part drawn in the same call, inside its outline. Lines, single pixels and text
  don't count as parts.
- **Free rotation was tried and not shipped.** At 15 to 60 degrees on 16x16 and 24x24 parts, both plain and 8x-upscaled
  turning broke or doubled outlines, scrambled wood grain, and left highlights facing the wrong way. A `stroke` or
  `polygon` drawn at the angle is cleaner.
- It leaves `core` about 980 characters and full about 1,670 for phases 4 and 5.

### Phase 4: edit without redrawing (E1, E2, E3)

- [x] **Colour names:** accept a palette name wherever a step takes a number. If the name is wrong, suggest the closest.
- [x] **Named ramps in palette files**, so a step can say `"ramp": "red"`. Older palette files stay valid.
- [x] **Saved recipes:** keep the steps next to the sprite, give steps an `id`, and let the agent change one and redraw:
      "make `body` 2px wider, keep the rest".
- [x] **Pixels stay the truth.** If a sprite was edited by hand or by another tool, its recipe is marked out of date and
      is never replayed over that work without saying so.

**Suggested storage:** a separate `<name>.recipe.json`. Current releases ignore unknown fields in a sprite file but drop
them on the next save, so a recipe inside it would vanish silently. A separate file also avoids a new format version.
The cost is a second file to move, clone, delete and undo together with the sprite.

**Done when** a set of ten change requests ("wider", "leaves lower", "darker shadow") takes at most half the calls of
the phase 3 build, with no unrelated pixels changed, and first-try colour mistakes drop.

Built, not yet measured: `src/recipe.ts`, `src/ops/colors.ts`, and `edits` on `draw`. The ten change requests still have
to be written and run.

- **Storage:** the separate `<name>.recipe.json` suggested above. Undo, clone and delete take it along. A file of that
  name that isn't a recipe is left alone.
- **Out of date** is worked out, not marked: a recipe holds a hash of the pixels it made. Before any edit it is also
  replayed as it is, and must give the current art exactly. Otherwise the edit is refused and nothing changes.
- An edit can `change` fields, `move` a part or `remove` it, by `id` or by step number. Steps can share an `id`, so a
  part moves with its shading. "2px wider" still means giving new points.
- After other tools change the art, the next `draw` starts a new recipe with that art as its base.
- The built-in palettes other than `default` and `1bit` got ramps, since the practice set uses them.
- `create_stack` takes names but keeps no recipes: a stack would double its files.
- Room for it came from listing six more steps in one line each, which may raise tool errors. `core` has about 790
  characters left and full about 1,460.

### Phase 5: motion (M1)

- [x] **Draw on several frames** in one call.
- [x] **Per-frame offsets for a layer**, such as `[0, -1, 0, 1]` for a bob, with squash and stretch if offsets prove useful.
- [x] **Motion checks:** the loop's last frame leads into its first, feet stay on the ground line, and parts don't change
      size or colour by accident.
- [x] Use recipes from phase 4 to move one part of a pose, if that phase shipped.

**Done when** the walk cycle and two extra loops (idle breathing, coin spin) reach the 70% target, judged as moving
GIFs, not strips.

Built, not yet judged: `frames` and `offsets` on `draw`, `frame` on its `edits`, and `src/motion.ts`.

- **Posing:** draw frame 0 with an `id` per part, duplicate it, then pose every frame in one call. A duplicated frame
  starts with its original's recipe.
- **Offsets** move the new steps, or the whole layer when there are none.
- **No squash or stretch:** the plan made them depend on offsets proving useful, which no round has tested.
- **Motion hints** stay quiet unless one frame stands out. On the six animations in `examples/` and the baseline they
  fire once, for `walk-cycle`, which lifts 1px off the ground in frames 3 and 7. They say nothing about either baseline
  walk, so they catch slips, not weak posing.
- `core` has about 370 characters left and full about 1,020. Phase 6 adds no tools, so that should be enough.

### Phase 6: teach it and release

- [x] Rewrite the `create-pixel-sprite` prompt around what won: silhouette, forms, parts, materials, details, review.
- [x] Add one worked example per kind of art under `examples/`, built through the MCP tools, with golden images.
- [x] Update `docs/tools.md` (generated), the README and `CHANGELOG.md`.
- [ ] Final run: practice and held-out sets, v2.1.0 against the new version, blind.

**Done when** the new version is preferred in at least 70% of decided practice pairs and 60% of held-out pairs, and the
existing benchmark scores no lower than v2.1.0.

Built, not yet judged:

- **The prompt** was meant to follow what won, but no round has compared phases 1 to 5 with v2.1.0. It follows the
  baseline's reasons instead (form, then material, then colour), so revise it after the final run.
- **Examples:** `examples/draw-by-parts` covers organic, materials, creature, character, scenery and motion. The older
  `tileset` and `ui-kit` examples stand for tiles and UI. No subject is in the practice or held-out set, so the examples
  don't give away an answer.
- **Release:** the changelog is under "Unreleased". The version number waits for the final run.

## 5. Later, if the art asks for it

Not planned, because nothing measured so far needs them. Losses tagged in the loop can move one up.

- Lowercase letters and more font sizes.
- Tile variations, and a check for visible seams and repeats.
- Canvases over 128x128 for scenes.
- Importing a rough image as a guide layer to draw over.
- Checking a whole set for matching light, outline weight and size.
- Perceptual colour spacing in `generate_ramp`.

## 6. Rules for every phase

- **Old art doesn't change.** Existing steps keep their exact output, and the golden tests stay byte-identical.
- Follow [CONTRIBUTING.md](../CONTRIBUTING.md): logic in `src/ops/`, tests through the MCP client, every old sprite file
  still loads, and `npm test`, `npm run check` and `npm run docs:check` pass.
- Results are repeatable: the same steps give the same pixels, and anything random takes a seed.
- Bound the work, as `limits.ts` does now: number of points, path length and texture area.
- Prefer one flexible step over five narrow ones. Every addition costs every agent context, used or not.
- Keep the evidence: each round adds its sheet, picks and what we changed to the log below.

## 7. Risks

| Risk | What we do about it |
|---|---|
| Automatic shading makes everything look alike | Flat stays easy, several forms, and "consistency" isn't rewarded over character |
| We tune to a few subjects | Varied practice set, plus a held-out set we don't tune to |
| Better scores come from more passes, not better tools | Same number of passes on both sides |
| The tool list gets too big | Room made first; anything unused after a round is cut |
| Recipes and pixels drift apart | Pixels win; out-of-date recipes say so |
| Reviewing gets tiring | Small sheets, one pick per pair, model picks as a first filter |

## 8. Decisions needed before starting

1. **Budget:** may rounds use `npm run bench`, which is billed to a Claude API account? If not, we draw in ordinary
   sessions: slower and less uniform, but workable.
2. **Reviewer:** who makes the blind picks? Suggested: the maintainer, on one sheet per round.
3. **Recipes:** is a separate file next to each sprite acceptable (phase 4)?
4. **Release:** ship each phase as a minor version, or hold everything for one release? Suggested: each phase.

## 9. Round log

| Date | Phase and round | Practice wins / losses / ties | Main reason for losses | Change made |
|---|---|---|---|---|
| 2026-12-21 | 0, baseline: v2.1.0 with up to 3 passes against 1 pass | 7 / 7 / 4 | form 3, material 2, colour 2 | None: this measures process, not a change |
| 2026-12-21 | 6, round 1: new working tree against v2.1.0 (3 passes, 1 repeat) | 6 / 5 / 7 (held-out: 2 / 3 / 1) | form 6, colour 2 (across both sets) | Allowed `review` and `against` together in `preview` (18 of 25 errors on new) |
| 2026-12-22 | 6, round 2: fixed build with `--guide`, against v2.1.0 with its own guide (3 passes, 6 practice subjects) | 3 / 1 / 2 | form 1 (slime) | `pixmap` keys may map `.` to 0; corrected the round 1 error notes |

**Phase 6 round 2 notes.** A small check, not the final run: 6 practice subjects, one drawing per side, drawn by
Claude Code subagents (3 subjects each, `full` profile) and picked blind by the maintainer (`bench/results/round2-sheet`).
Each side's brief added its own version's workflow prompt (`npm run bench -- --guide --briefs`).

- **Picks:** 3 / 1 / 2, **75%** of decided pairs. With 4 decided pairs this is a direction, not proof. New won cabbage,
  carrot and adventurer, three of round 1's losses; it tied potion and cottage and lost slime.
- **The guide was followed:** every new drawing used `shape`, `review`, `against` and `edits`; 3 of 6 used `pixmap`. No
  v2.1.0 drawing used any of them, and four of its six stopped after 2 of their 3 passes.
- **Errors:** 2 a side. New: a `pixmap` letter missing from its key, and `edits` on an id shared by several steps.
  v2.1.0: one `.` key in `pixmap` (the error this round fixed), and one malformed call.
- **Cost:** new averaged 13.7 tool calls a drawing against 11.3.
- **The loss:** the new slime is shaded in blotches of two greens, its highlight runs into the eyes so the face is hard to
  read, and it touches the right edge. The v2.1.0 slime, shaded by hand, has a clean dark-to-light ramp and a clear face. The new one is a
  single `shape` blob with a 4- and then 5-colour ramp, so the blotches come from the step's own shading of a wide, low
  dome. Looked into: with a 3-colour ramp the part of a form facing the viewer lands on the line between the mid and light
  colours, so that line crosses the middle of every round form, here through the face. A curve that puts the middle
  inside a mid colour moved only a thin band and wasn't clearly better on ten sprites
  (`bench/results/shading-old-vs-new.png`), so shading stays as it is. Revisit if more losses point at it.
- **Next:** the final run on practice and held-out sets with 2 repeats, before changing anything else.

**Phase 6 round 1 notes.** One drawing per subject and side, drawn by isolated Antigravity subagents (Gemini Helium
High, 1 subject per agent, `full` profile) and judged blind by the maintainer (`bench/results/phase6-sheet-practice`,
`bench/results/phase6-sheet-held-out`). A separate blind model pass (`model-picks.json`) is recorded alongside the
maintainer's picks.

- **Maintainer picks (deciding):** practice 6 / 5 / 7 (**55%** of decided, target ≥ 70%), held-out 2 / 3 / 1 (**40%**,
  target ≥ 60%), combined 8 / 8 / 8 (50%). Automatic checks tied at 119 / 120 on both sides (only `campfire`'s floating
  ember pixels failed `no orphan pixels`).
- **Model first-filter picks (non-deciding):** practice 12 / 6 / 0 (67%), held-out 4 / 2 / 0 (67%). Agreed with the
  maintainer on 11 / 24 overall (11 agree, 5 opposite on the maintainer's 16 decided pairs).
- **Cost & errors (mean per task, all 24):** `v2.1.0` took 10.5 tool calls, 3.8 draw calls, 0.21 errors (5 total). New
  took 15.3 tool calls, 4.3 draw calls, **1.04 errors (25 total)**. **18 of the 25** errors on new came from calling
  `preview` with both `review: true` and `against: "previous"` — fixed to return both images in one call.
- **Feature adoption (out of 24 new runs):** `review` 23, `against` 21, `edits` 17, colour names 12, `recipe` 11,
  `shape` 11, `clip` 9, `shade` 3, `texture` 2, `frames` 1, ramp names 1, `offsets` 0. 23 of 24 still used `pixmap`
  (including both animations, `walk` and `campfire`).
- **Visual diagnosis of losses:**
  - `cabbage` (unanimous loss, `form`): used 8 `shape` steps and collapsed into a round ball with stripes; v2.1.0 had a
    layered leaf silhouette and clearer V-veins.
  - `carrot` (unanimous loss, `form`): thinner body, sparse spiky top, and a stray 1px bottom-left tip vs v2.1.0's
    fuller curved silhouette.
  - `owl` (unanimous loss, `form` / `readability at 1x`): did not use `shape`; harsh pure-black outline and muddier face
    vs v2.1.0's tinted `dark_purple`/`dark_blue` outline.
  - `adventurer` (`colour`): only new run with 0 `pixmap`, but used pure-black outline and colliding shadow hues; v2.1.0
    used tinted outlines.
  - `cottage` (`colour`): flatter brown/purple roof shingles and blander wall vs v2.1.0's warmer orange roof highlights.
  - By contrast, `tree` (unanimous win) combined `shape`, `shade`, `texture`, `clip`, `edits`, and a tinted `dark_blue`
    outline.
- **Open follow-ups for round 2:** steer agents away from single round-ball `shape` silhouettes on leafy subjects and
  from pure `black` outlines where tinted dark outlines fit better; make the 7 `draw` errors less likely.
- **The 7 `draw` errors**, found by replaying the logs against the fixed build: 3 `pixmap` keys that mapped `.` to 0 (now
  accepted), a `pixmap` letter missing from its key, an empty `pixels` list, two steps sharing an id given to `edits`,
  and a call without `path`. `#1` in `edits` was not one of them: it is the right way to name step 1.
- **What this round did not test:** the briefs held only the subject, so no agent saw the rewritten `create-pixel-sprite`
  prompt; and the preview error hit 18 of 24 new runs, so most of them lost a review or a comparison. Round 2 uses
  `--guide` (each side gets its own version's prompt) and 2 repeats, with the fixed build.

**Baseline notes.** One drawing per subject and side, drawn by Claude Code subagents (2 or 3 subjects each) and picked by
the maintainer. Six drawings that went over their pass limit were cut back to it from their call logs, and two were redrawn.

- Three passes took 3.2 times the draw calls and were preferred in 50% of decided pairs. With 14 decided pairs that rules
  out a large benefit from revision alone, not a small one.
- Reasons over all 14 decided pairs, whichever side lost: form 7, material 4, colour 3.
- Each side was drawn by a different agent, so pairs also differ in design (a green or a blue tunic, a facing direction).
  That adds noise a tool change will have to beat.
- Decision point: extra passes did not close the gap, so phases 2 to 5 keep their order, form first.
