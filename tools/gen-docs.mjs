#!/usr/bin/env node
// Regenerates the tool and prompt docs from the server itself, so they can't drift from the code:
//   - README.md, between <!-- tools:start --> / <!-- tools:end --> and <!-- prompts:start --> / <!-- prompts:end -->
//   - docs/tools.md, the full reference with every parameter
// Usage: npm run docs          (write the files)
//        npm run docs:check    (exit 1 if they are out of date; used in CI)
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const repo = fileURLToPath(new URL("..", import.meta.url));
const dist = (file) => new URL(`../dist/${file}`, import.meta.url).href;
const { TOOL_GROUPS, createPixgenServer } = await import(dist("server.js"));
const { createToolContext } = await import(dist("tools/context.js"));
const { CLIP_NOTE, stepJsonSchemas, stepSignature } = await import(dist("tools/schemas.js"));
const { Workspace } = await import(dist("workspace.js"));

const check = process.argv.includes("--check");
// Listing tools never touches files; the root only has to exist
const ws = new Workspace({ root: repo });

async function connect(server) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "pixgen-docs", version: "1.0.0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

/** Tools of each group, registered on a throwaway server per group. */
async function toolGroups() {
  const groups = [];
  for (const { title, register } of TOOL_GROUPS) {
    const server = new McpServer({ name: "pixgen-docs", version: "0" });
    register(createToolContext(server, ws));
    const client = await connect(server);
    groups.push({ title, tools: (await client.listTools()).tools });
    await client.close();
  }
  return groups;
}

async function prompts() {
  const client = await connect(createPixgenServer(ws));
  const list = (await client.listPrompts()).prompts;
  await client.close();
  return list;
}

const anchor = (name) => name.toLowerCase().replace(/[^a-z0-9_-]/g, "");
const cell = (s) =>
  String(s ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\s*\n\s*/g, " ");

/** First sentence, for the short README table. */
function summary(description) {
  const text = description.replace(/\s+/g, " ").trim();
  // A full stop ends the sentence unless it closes "e.g." or "i.e."
  const end = text.search(/(?<!\b(?:e\.g|i\.e))\.(\s|$)/);
  return end === -1 ? text : text.slice(0, end + 1);
}

/** A readable type for one JSON Schema property. */
function typeOf(schema) {
  if (!schema || typeof schema !== "object") return "any";
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.enum) return schema.enum.map((v) => JSON.stringify(v)).join(" \\| ");
  const union = schema.anyOf ?? schema.oneOf;
  if (union) return [...new Set(union.map(typeOf))].join(" \\| ");
  if (schema.type === "array") {
    if (Array.isArray(schema.prefixItems)) return `[${schema.prefixItems.map(typeOf).join(", ")}]`;
    if (Array.isArray(schema.items)) return `[${schema.items.map(typeOf).join(", ")}]`;
    return `${typeOf(schema.items)}[]`;
  }
  if (schema.type === "object")
    return schema.additionalProperties ? `{ [key]: ${typeOf(schema.additionalProperties)} }` : "object";
  if (schema.type === "integer") return "integer";
  return Array.isArray(schema.type) ? schema.type.join(" \\| ") : (schema.type ?? "any");
}

function limits(schema) {
  const parts = [];
  if (schema.minimum !== undefined && schema.maximum !== undefined) parts.push(`${schema.minimum}..${schema.maximum}`);
  else if (schema.minimum !== undefined) parts.push(`≥ ${schema.minimum}`);
  else if (schema.maximum !== undefined) parts.push(`≤ ${schema.maximum}`);
  const tuple = Array.isArray(schema.prefixItems) || Array.isArray(schema.items);
  if (!tuple && (schema.minItems !== undefined || schema.maxItems !== undefined)) {
    parts.push(`${schema.minItems ?? 0}..${schema.maxItems ?? "∞"} items`);
  }
  if (schema.default !== undefined) parts.push(`default ${JSON.stringify(schema.default)}`);
  return parts.join(", ");
}

function readmeTools(groups) {
  const total = groups.reduce((n, g) => n + g.tools.length, 0);
  const lines = [
    `Pixgen exposes **${total} MCP tools** across palettes, drawing, visual inspection, sprite stacks, and engine exports. ` +
      "Every parameter is listed in the [tool reference](docs/tools.md).",
    "",
    "<details>",
    `<summary><strong>All ${total} tools</strong></summary>`,
  ];
  for (const g of groups) {
    lines.push("", `#### ${g.title}`, "", "| Tool | What it does |", "|---|---|");
    for (const t of g.tools)
      lines.push(`| [\`${t.name}\`](docs/tools.md#${anchor(t.name)}) | ${cell(summary(t.description))} |`);
  }
  lines.push("", "</details>");
  return lines.join("\n");
}

function readmePrompts(list) {
  return [
    "Pixgen registers built-in workflow prompts clients can invoke directly:",
    "",
    ...list.map((p) => `- \`${p.name}\` — ${cell(p.description)}`),
  ].join("\n");
}

function toolsDoc(groups, list) {
  const total = groups.reduce((n, g) => n + g.tools.length, 0);
  const out = [
    "# Tool reference",
    "",
    "<!-- Generated by tools/gen-docs.mjs from the server's own schemas. Do not edit; run `npm run docs`. -->",
    "",
    `Pixgen has ${total} tools. Paths are relative to the workspace root (see the README). Every tool returns text, ` +
      "and the preview tools also return an image.",
    "",
  ];
  for (const g of groups) out.push(`- [${g.title}](#${anchor(g.title.replace(/ & /g, "--").replace(/ /g, "-"))})`);
  for (const g of groups) {
    out.push("", `## ${g.title}`);
    for (const t of g.tools) {
      out.push("", `### ${t.name}`, "", t.description.trim(), "");
      const props = t.inputSchema?.properties ?? {};
      const required = new Set(t.inputSchema?.required ?? []);
      const names = Object.keys(props);
      if (names.length === 0) {
        out.push("No parameters.");
        continue;
      }
      out.push("| Parameter | Type | Required | Notes |", "|---|---|---|---|");
      for (const name of names) {
        const p = props[name];
        const notes = [p.description, limits(p)].filter(Boolean).join(". ");
        const isRequired = required.has(name) && p.default === undefined;
        out.push(`| \`${name}\` | ${cell(typeOf(p))} | ${isRequired ? "yes" : ""} | ${cell(notes)} |`);
      }
    }
  }
  out.push(
    "",
    "## Draw steps",
    "",
    "The `steps` of `draw` and `create_stack`. `?` marks optional fields; colours are palette indices. The " +
      "`pixgen://reference/draw-steps` resource has the full JSON Schema.",
    "",
    CLIP_NOTE,
    "",
    "| Step | Fields |",
    "|---|---|"
  );
  for (const [op, schema] of stepJsonSchemas()) out.push(`| \`${op}\` | ${cell(stepSignature(schema))} |`);
  out.push("", "## Prompts", "");
  for (const p of list) {
    out.push(`### ${p.name}`, "", p.description ?? "", "");
    if (p.arguments?.length) {
      out.push("| Argument | Notes |", "|---|---|");
      for (const a of p.arguments) out.push(`| \`${a.name}\` | ${cell(a.description)} |`);
      out.push("");
    }
  }
  return `${out.join("\n").trimEnd()}\n`;
}

function replaceBetween(text, marker, body, file) {
  const start = `<!-- ${marker}:start -->`;
  const end = `<!-- ${marker}:end -->`;
  const i = text.indexOf(start);
  const j = text.indexOf(end);
  if (i === -1 || j === -1 || j < i) throw new Error(`${file} needs ${start} and ${end} markers.`);
  return `${text.slice(0, i + start.length)}\n${body}\n${text.slice(j)}`;
}

const groups = await toolGroups();
const promptList = await prompts();

const readmePath = path.join(repo, "README.md");
const readme = await fs.readFile(readmePath, "utf8");
let nextReadme = replaceBetween(readme, "tools", readmeTools(groups), "README.md");
nextReadme = replaceBetween(nextReadme, "prompts", readmePrompts(promptList), "README.md");

const toolsPath = path.join(repo, "docs", "tools.md");
const nextTools = toolsDoc(groups, promptList);
const currentTools = await fs.readFile(toolsPath, "utf8").catch(() => "");

const stale = [];
if (nextReadme !== readme) stale.push("README.md");
if (nextTools !== currentTools) stale.push("docs/tools.md");

if (check) {
  if (stale.length) {
    console.error(`Out of date: ${stale.join(", ")}. Run: npm run docs`);
    process.exit(1);
  }
  console.log("Docs are up to date.");
} else {
  await fs.mkdir(path.dirname(toolsPath), { recursive: true });
  await fs.writeFile(readmePath, nextReadme);
  await fs.writeFile(toolsPath, nextTools);
  console.log(stale.length ? `Updated ${stale.join(", ")}.` : "Docs were already up to date.");
}
