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

## Adding a task

Add an entry to `tasks.json` with an `id`, a `prompt` that names every path the checks need, and an `expect` block
(`sprites`, `files`, `distinct`, `stack`). A task can start from existing files with `setup`. Keep prompts free of
tool names unless the task is about a specific tool, so the benchmark also measures whether the tools are easy to
find. `npm test` checks the task list and the checks themselves, without calling a model.
