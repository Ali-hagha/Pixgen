#!/usr/bin/env node
// Prints the CHANGELOG.md section for one version (without its heading), for GitHub Release notes.
// Usage: node scripts/changelog-section.mjs 1.2.0 [CHANGELOG.md]
import * as fs from "node:fs";
import { pathToFileURL } from "node:url";

export function changelogSection(text, version) {
  const lines = text.split(/\r?\n/);
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const heading = new RegExp(`^## \\[${escaped}\\]`);
  const start = lines.findIndex((l) => heading.test(l));
  if (start === -1) throw new Error(`CHANGELOG.md has no "## [${version}]" section.`);
  let end = lines.findIndex((l, i) => i > start && (/^## /.test(l) || /^\[[^\]]+\]: /.test(l)));
  if (end === -1) end = lines.length;
  const body = lines
    .slice(start + 1, end)
    .join("\n")
    .trim();
  if (!body) throw new Error(`The CHANGELOG.md section for ${version} is empty.`);
  return body;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [version, file = "CHANGELOG.md"] = process.argv.slice(2);
  if (!version) {
    console.error("Usage: node scripts/changelog-section.mjs <version> [CHANGELOG.md]");
    process.exit(1);
  }
  try {
    console.log(changelogSection(fs.readFileSync(file, "utf8"), version.replace(/^v/, "")));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
