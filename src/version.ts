import * as fs from "node:fs";

/** package.json is the single source of the version; it ships next to dist/ in the npm package. */
function readPackageVersion(): string {
  try {
    const raw = fs.readFileSync(new URL("../package.json", import.meta.url), "utf8");
    const pkg = JSON.parse(raw) as { version?: unknown };
    if (typeof pkg.version === "string" && pkg.version) return pkg.version;
  } catch {
    // Fall through: an unknown version is better than a wrong one
  }
  return "0.0.0-unknown";
}

export const PIXGEN_VERSION = readPackageVersion();
