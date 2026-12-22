# Agent benchmark

Measures how well a model makes pixel art with Pixgen. Each task in [`tasks.json`](tasks.json) gives Claude a prompt
and an empty workspace, lets it call Pixgen's MCP tools until it stops, then checks what it left behind.

```bash
ant auth login            # or set ANTHROPIC_API_KEY
npm run bench             # every task with claude-opus-5-5
npm run bench -- --tasks icon-sword,stack-car --model claude-sonnet-5-5 --tools core
npm run bench -- --list   # task ids
npm run bench -- --help
```

Every run is billed to your Claude API account. A full run is about 14 tasks of 5–40 model turns each.

## What it checks

For each task, [`checks.mjs`](checks.mjs) looks at the workspace, not at what the model said:

- Each expected sprite exists, parses, has the right size, and uses the requested built-in palette.
- No orphan pixels (lone pixels with no opaque neighbour), and the sprite isn't empty. Some tasks also ask for a
  minimum number of colours, a full canvas (tiles), or 9-slice insets.
- Animation frames differ from each other.
- Sprite stacks have enough layers, and every slice has the same size.
- Every expected export exists, and each `.png` and `.json` parses.

A task's score is the share of its checks that pass. Lint warnings are listed in the report but don't count.

## Output

`bench/results/<timestamp>/` (ignored by git):

| File | Contents |
|---|---|
| `report.md` | Scores, turns, tool calls and errors, tokens and time per task; failed checks; tool usage |
| `contact-sheet.png` | One thumbnail per task, in report order |
| `results.json` | Everything in the report, for comparing runs |
| `<task>/workspace/` | The files the model made |
| `<task>/transcript.json` | The whole conversation (image data left out) |

## Judging art by eye

The checks above can't tell good art from ugly art. For that, [`practice.json`](practice.json) has fixed art subjects: a
`practice` set to work on, and a `held-out` set for checking that Pixgen improved in general (don't tune to it). Draw them
with two versions of Pixgen, then compare the drawings blind:

```bash
npm run bench -- --set practice --passes 3 --repeats 3 --out bench/results/new   # billed, like any run
npm run bench:compare -- sheet bench/results/old bench/results/new --out bench/results/sheet
# Open bench/results/sheet/index.html, pick a winner per pair, and save picks.json into that folder
npm run bench:compare -- score bench/results/sheet
```

- To draw with an older Pixgen, check that version out elsewhere, copy this `bench/` folder over its own, and run
  `npm install` and the first command there.
- `--passes` tells the model how often it may revise. Keep it, the model and the prompts the same on both sides;
  otherwise the sheet measures those too (it warns when the runs' settings differ).
- `--guide` adds the workflow prompt a user would pick for the subject (such as `create-pixel-sprite`), taken from the
  Pixgen being measured, so each version gets its own. Use it on both sides or neither.
- `--briefs` writes each task's brief to `<out>/<task>/brief.md` and stops, with no API calls, for drawing in ordinary
  agent sessions: `npm run bench -- --set practice --passes 3 --repeats 2 --guide --briefs --out bench/results/new`.
- `bench:compare` makes no API calls. It also takes drawings made in an ordinary agent session: a folder with
  `<subject>/art/...` or `<subject>.<n>/art/...`, or one workspace holding every subject at its own path.
- `key.json` says which side is which. Don't open it before picking.
- `score` takes several picks files (`score <dir> mine.json model.json`) and reports each reviewer separately.

## Adding a task

Add an entry to `tasks.json` with an `id`, a `prompt` that names every path the checks need, and an `expect` block
(`sprites`, `files`, `distinct`, `stack`). A task can start from existing files with `setup`. Keep prompts free of
tool names unless the task is about a specific tool, so the benchmark also measures whether the tools are easy to
find. `npm test` checks the task list and the checks themselves, without calling a model.
