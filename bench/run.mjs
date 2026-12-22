#!/usr/bin/env node
// Agent benchmark: gives Claude each task in bench/tasks.json, lets it drive Pixgen's MCP tools in an empty workspace,
// then checks the files it made and writes a markdown report with a contact sheet.
//
//   npm run bench                                  # every task, default model
//   npm run bench -- --tasks icon-sword,stack-car --model claude-sonnet-5-5 --tools core
//   npm run bench -- --list
//   npm run bench -- --set practice --passes 3 --repeats 3    # art to judge by eye with bench/compare.mjs
//
// Needs Claude API credentials: `ant auth login`, or ANTHROPIC_API_KEY. Every run is billed.
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createPixgenServer } from "../dist/server.js";
import { PIXGEN_VERSION } from "../dist/version.js";
import { Workspace } from "../dist/workspace.js";
import { checkTask, contactSheet, guideFor, passRule, writeSetup } from "./checks.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Models that accept the server-side refusal fallback (`fallbacks: "default"`). */
const FALLBACK_MODELS = new Set([
  "claude-fable-5-2",
  "claude-fable-5-1",
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-sonnet-5-5",
]);

const { values: opts } = parseArgs({
  options: {
    model: { type: "string", default: process.env.PIXGEN_BENCH_MODEL ?? "claude-opus-5-5" },
    effort: { type: "string", default: "high" },
    tasks: { type: "string" },
    set: { type: "string", default: "tasks" },
    passes: { type: "string" },
    repeats: { type: "string", default: "1" },
    tools: { type: "string", default: "full" },
    guide: { type: "boolean", default: false },
    briefs: { type: "boolean", default: false },
    "max-turns": { type: "string", default: "40" },
    concurrency: { type: "string", default: "2" },
    out: { type: "string" },
    list: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (opts.help) {
  console.log(`Usage: npm run bench -- [options]

  --model <id>        Claude model (default claude-opus-5-5, or PIXGEN_BENCH_MODEL)
  --effort <level>    low | medium | high | xhigh | max (default high)
  --tasks <a,b,...>   Only these task ids (default: all)
  --set <name>        tasks (default) | practice | held-out: the last two are art subjects from practice.json
  --passes <1..9>     Tell the model how many drawing passes it may make (default: say nothing)
  --repeats <n>       Draw each task n times, in <task>.1, <task>.2, ... (default 1)
  --tools <profile>   Pixgen tool profile: core | full (default full)
  --guide             Add this Pixgen's workflow prompt for the subject (create-pixel-sprite and the like) to each task
  --briefs            Write each task's brief to <out>/<task>/brief.md and stop: for drawing in ordinary agent
                      sessions, with no API calls
  --max-turns <n>     Model turns per task before giving up (default 40)
  --concurrency <n>   Tasks run at once (default 2)
  --out <dir>         Results folder (default bench/results/<timestamp>)
  --list              Print the task ids and exit`);
  process.exit(0);
}

if (!["tasks", "practice", "held-out"].includes(opts.set)) {
  console.error(`--set must be tasks, practice or held-out, got ${opts.set}.`);
  process.exit(1);
}
const taskFile = opts.set === "tasks" ? "tasks.json" : "practice.json";
const allTasks = JSON.parse(await fs.readFile(path.join(here, taskFile), "utf8")).tasks.filter(
  (t) => opts.set === "tasks" || t.set === opts.set
);
if (opts.list) {
  for (const t of allTasks) console.log(`${t.id.padEnd(16)} ${t.prompt.slice(0, 100)}…`);
  process.exit(0);
}

const wanted = opts.tasks?.split(",").map((s) => s.trim());
const unknown = wanted?.filter((id) => !allTasks.some((t) => t.id === id)) ?? [];
if (unknown.length) {
  console.error(`Unknown task id(s): ${unknown.join(", ")}. Use --list.`);
  process.exit(1);
}
const passes = opts.passes === undefined ? undefined : Number(opts.passes);
const repeats = Number(opts.repeats);
if (passes !== undefined && !(Number.isInteger(passes) && passes >= 1 && passes <= 9)) {
  console.error(`--passes must be a whole number from 1 to 9, got ${opts.passes}.`);
  process.exit(1);
}
if (!(Number.isInteger(repeats) && repeats >= 1 && repeats <= 20)) {
  console.error(`--repeats must be a whole number from 1 to 20, got ${opts.repeats}.`);
  process.exit(1);
}
const tasks = (wanted ? allTasks.filter((t) => wanted.includes(t.id)) : allTasks).flatMap((t) => {
  const prompt = passes === undefined ? t.prompt : `${t.prompt} ${passRule(passes)}`;
  return Array.from({ length: repeats }, (_, i) => ({ ...t, prompt, id: repeats > 1 ? `${t.id}.${i + 1}` : t.id }));
});
if (opts.guide) {
  // The prompt comes from the Pixgen being measured, so each version is given its own guidance
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const mcp = new Client({ name: "pixgen-bench", version: PIXGEN_VERSION });
  await Promise.all([createPixgenServer(new Workspace({ root: here })).connect(serverSide), mcp.connect(clientSide)]);
  for (const t of tasks) {
    const guide = guideFor(t);
    if (!guide) continue;
    const got = await mcp.getPrompt(guide);
    t.prompt = `${t.prompt}\n\n${got.messages.map((m) => m.content.text).join("\n\n")}`;
  }
  await mcp.close();
}
if (!["core", "full"].includes(opts.tools)) {
  console.error(`--tools must be core or full, got ${opts.tools}.`);
  process.exit(1);
}
const maxTurns = Number.parseInt(opts["max-turns"], 10);
const concurrency = Math.max(1, Number.parseInt(opts.concurrency, 10) || 1);
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const outDir = path.resolve(opts.out ?? path.join(here, "results", stamp));
await fs.mkdir(outDir, { recursive: true });

if (opts.briefs) {
  for (const t of tasks) {
    await fs.mkdir(path.join(outDir, t.id), { recursive: true });
    await fs.writeFile(path.join(outDir, t.id, "brief.md"), `${t.prompt}\n`);
  }
  console.log(`Wrote ${tasks.length} brief(s) to ${outDir}. Nothing was sent to the API.`);
  process.exit(0);
}

const anthropic = new Anthropic();

/** MCP tool result content → Claude tool_result content (text and images; anything else as JSON text). */
function toClaudeContent(content = []) {
  return content.map((block) => {
    if (block.type === "text") return { type: "text", text: block.text };
    if (block.type === "image") {
      return { type: "image", source: { type: "base64", media_type: block.mimeType, data: block.data } };
    }
    return { type: "text", text: JSON.stringify(block) };
  });
}

/** The transcript without image data, so it stays readable. */
function stripImages(messages) {
  return JSON.parse(
    JSON.stringify(messages, (key, value) =>
      key === "source" && value?.type === "base64" ? { type: "base64", media_type: value.media_type, data: "…" } : value
    )
  );
}

async function runTask(task) {
  const taskDir = path.join(outDir, task.id);
  const root = path.join(taskDir, "workspace");
  await fs.mkdir(root, { recursive: true });
  await writeSetup(task, root);

  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const mcp = new Client({ name: "pixgen-bench", version: PIXGEN_VERSION });
  await Promise.all([
    createPixgenServer(new Workspace({ root: await fs.realpath(root) }), { tools: opts.tools }).connect(serverSide),
    mcp.connect(clientSide),
  ]);

  // Pixgen validates every argument itself (Zod) and answers bad input with an error result, so tool inputs can
  // stream as they are generated: a truncated or malformed input comes back to the model as a normal tool error.
  const tools = (await mcp.listTools()).tools.map((t) => ({
    name: t.name,
    description: t.description ?? "",
    input_schema: t.inputSchema,
    eager_input_streaming: true,
  }));
  const system = mcp.getInstructions() ?? "";
  const messages = [{ role: "user", content: task.prompt }];
  const stats = { turns: 0, toolCalls: 0, toolErrors: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
  const tally = {};
  let stop = "turn limit";
  const started = Date.now();

  try {
    let retries = 0;
    while (stats.turns < maxTurns) {
      const request = {
        model: opts.model,
        max_tokens: 64000,
        thinking: { type: "adaptive" },
        output_config: { effort: opts.effort },
        cache_control: { type: "ephemeral" },
        system,
        tools,
        messages,
      };
      if (FALLBACK_MODELS.has(opts.model)) {
        request.betas = ["server-side-fallback-2026-07-01"];
        request.fallbacks = "default";
      }

      let message;
      try {
        message = await anthropic.beta.messages.stream(request).finalMessage();
        retries = 0;
      } catch (err) {
        // A tool input that couldn't be parsed at all, or a dropped connection: re-issue the turn a couple of times.
        // API errors (auth, rate limits after the SDK's own retries, bad requests) end the task.
        if (err instanceof Anthropic.APIError || retries++ >= 2) throw err;
        continue;
      }
      stats.turns++;
      stats.inputTokens += (message.usage.input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0);
      stats.cacheReadTokens += message.usage.cache_read_input_tokens ?? 0;
      stats.outputTokens += message.usage.output_tokens ?? 0;

      if (message.stop_reason === "refusal") {
        stop = `refusal (${message.stop_details?.category ?? "no category"})`;
        break;
      }
      if (message.stop_reason === "max_tokens") {
        stop = "max_tokens";
        break;
      }
      messages.push({ role: "assistant", content: message.content });
      if (message.stop_reason === "pause_turn") continue;

      const calls = message.content.filter((b) => b.type === "tool_use");
      if (calls.length === 0) {
        stop = message.stop_reason ?? "end_turn";
        break;
      }

      const results = [];
      for (const call of calls) {
        stats.toolCalls++;
        tally[call.name] = (tally[call.name] ?? 0) + 1;
        let result;
        try {
          result = await mcp.callTool({ name: call.name, arguments: call.input });
        } catch (err) {
          result = { isError: true, content: [{ type: "text", text: err.message }] };
        }
        if (result.isError) stats.toolErrors++;
        results.push({
          type: "tool_result",
          tool_use_id: call.id,
          is_error: Boolean(result.isError),
          content: toClaudeContent(result.content),
        });
      }
      messages.push({ role: "user", content: results });
    }
  } catch (err) {
    stop = `error: ${err instanceof Anthropic.APIError ? `${err.status} ${err.message}` : err.message}`;
  } finally {
    await mcp.close();
  }

  stats.seconds = Math.round((Date.now() - started) / 1000);
  const { checks, warnings, thumbnail } = await checkTask(task, root);
  const passed = checks.filter((c) => c.ok).length;
  const result = {
    id: task.id,
    stop,
    score: checks.length ? passed / checks.length : 0,
    passed,
    total: checks.length,
    checks,
    warnings,
    tools: tally,
    ...stats,
  };
  await fs.writeFile(path.join(taskDir, "transcript.json"), `${JSON.stringify(stripImages(messages), null, 2)}\n`);
  await fs.writeFile(path.join(taskDir, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
  if (thumbnail) await fs.writeFile(path.join(taskDir, "thumbnail.png"), thumbnail);
  console.log(`${task.id.padEnd(16)} ${passed}/${checks.length} checks, ${stats.turns} turns, ${stop}`);
  return { ...result, thumbnail };
}

/** Runs tasks a few at a time, keeping results in task order. */
async function runAll(list) {
  const results = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      results[i] = await runTask(list[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, worker));
  return results;
}

function report(results) {
  const pct = (n) => `${Math.round(n * 100)}%`;
  const sum = (key) => results.reduce((n, r) => n + r[key], 0);
  const mean = results.reduce((n, r) => n + r.score, 0) / results.length;
  const lines = [
    "# Pixgen agent benchmark",
    "",
    `- Date: ${new Date().toISOString()}`,
    `- Pixgen: ${PIXGEN_VERSION}, tool profile \`${opts.tools}\``,
    `- Model: \`${opts.model}\`, effort \`${opts.effort}\`, at most ${maxTurns} turns per task`,
    `- Set: ${opts.set}, ${repeats} drawing(s) per task, ${passes === undefined ? "passes not limited" : `at most ${passes} pass(es)`}`,
    `- Score: **${pct(mean)}** mean of per-task check scores; ${results.filter((r) => r.score === 1).length} of ${results.length} tasks pass every check`,
    `- Tokens: ${sum("inputTokens")} input (+${sum("cacheReadTokens")} cache reads), ${sum("outputTokens")} output`,
    "",
    "![Contact sheet: one thumbnail per task, in table order, row by row](contact-sheet.png)",
    "",
    "| # | Task | Score | Checks | Turns | Tool calls | Tool errors | Output tokens | Time | Stop |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...results.map(
      (r, i) =>
        `| ${i + 1} | [${r.id}](${r.id}/transcript.json) | ${pct(r.score)} | ${r.passed}/${r.total} | ${r.turns} | ${r.toolCalls} | ${r.toolErrors} | ${r.outputTokens} | ${r.seconds}s | ${r.stop} |`
    ),
    "",
  ];
  for (const r of results) {
    const failed = r.checks.filter((c) => !c.ok);
    if (!failed.length && !r.warnings.length) continue;
    lines.push(`## ${r.id}`, "");
    for (const c of failed) lines.push(`- ✗ ${c.name}${c.detail ? ` (${c.detail})` : ""}`);
    for (const w of r.warnings) lines.push(`- lint: ${w}`);
    lines.push("");
  }
  const used = {};
  for (const r of results) for (const [name, n] of Object.entries(r.tools)) used[name] = (used[name] ?? 0) + n;
  lines.push(
    "## Tool use",
    "",
    "| Tool | Calls |",
    "|---|---|",
    ...Object.entries(used)
      .sort((a, b) => b[1] - a[1])
      .map(([name, n]) => `| ${name} | ${n} |`),
    ""
  );
  return lines.join("\n");
}

console.log(`Running ${tasks.length} task(s) with ${opts.model} → ${outDir}`);
const results = await runAll(tasks);
await fs.writeFile(path.join(outDir, "contact-sheet.png"), contactSheet(results.map((r) => r.thumbnail)));
await fs.writeFile(
  path.join(outDir, "results.json"),
  `${JSON.stringify(
    {
      model: opts.model,
      effort: opts.effort,
      tools: opts.tools,
      set: opts.set,
      passes: passes ?? null,
      repeats,
      pixgen: PIXGEN_VERSION,
      results: results.map(({ thumbnail, ...r }) => r),
    },
    null,
    2
  )}\n`
);
await fs.writeFile(path.join(outDir, "report.md"), report(results));
console.log(`Report: ${path.join(outDir, "report.md")}`);
