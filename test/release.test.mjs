import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { PIXGEN_VERSION } from "../dist/version.js";
import { changelogSection } from "../scripts/changelog-section.mjs";

const pkg = JSON.parse(await fs.readFile("package.json", "utf8"));
const changelog = await fs.readFile("CHANGELOG.md", "utf8");

describe("Release metadata", () => {
  it("reports the package.json version everywhere", async () => {
    assert.equal(PIXGEN_VERSION, pkg.version);
    const client = new Client({ name: "release-test", version: "1.0.0" });
    await client.connect(new StdioClientTransport({ command: "node", args: ["dist/index.js"] }));
    try {
      assert.equal(client.getServerVersion()?.version, pkg.version);
    } finally {
      await client.close();
    }
  });

  it("keeps server.json (MCP Registry) in step with package.json", async () => {
    const entry = JSON.parse(await fs.readFile("server.json", "utf8"));
    assert.equal(entry.name, pkg.mcpName);
    assert.match(entry.name, /^io\.github\.Ali-hagha\/[a-z0-9._-]+$/);
    assert.equal(entry.version, pkg.version);
    assert.equal(entry.packages[0].identifier, pkg.name);
    assert.equal(entry.packages[0].version, pkg.version);
    assert.ok(entry.description.length <= 100, "the registry limits description to 100 characters");
    assert.equal(entry.repository.url, pkg.repository.url.replace(/^git\+/, "").replace(/\.git$/, ""));
  });

  it("has a changelog section for the package.json version", () => {
    assert.match(changelog, /^## \[Unreleased\]/m);
    // Bumping package.json means moving the Unreleased notes under the new version, or the release has no notes
    assert.ok(changelogSection(changelog, pkg.version).length > 0);
  });

  it("extracts exactly one version's section", () => {
    const text = [
      "# Changelog",
      "## [Unreleased]",
      "",
      "## [1.2.0] - 2027-01-01",
      "### Added",
      "- thing",
      "## [1.1.0] - 2026-12-16",
      "- older",
      "",
      "[1.2.0]: https://example.com",
    ].join("\n");
    assert.equal(changelogSection(text, "1.2.0"), "### Added\n- thing");
    assert.equal(changelogSection(text, "1.1.0"), "- older");
    assert.throws(() => changelogSection(text, "9.9.9"), /no "## \[9\.9\.9\]" section/);
    assert.throws(() => changelogSection(text, "Unreleased"), /is empty/);
  });
});
