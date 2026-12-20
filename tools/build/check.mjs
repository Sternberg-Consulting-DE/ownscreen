// Syntax-check every tracked-style JavaScript file across the repository so new
// files are covered automatically without hand-maintained file lists.
import { execFileSync } from "node:child_process";
import { readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ignoredDirs = new Set([
  ".git",
  "node_modules",
  "branches",
  "artifacts",
  "test-results",
  "playwright-report",
  "recordings",
  ".test-recordings",
  ".qa-recordings",
  "verification",
  "vendor",
]);

async function collect(directory) {
  const results = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (
        entry.name === "target" &&
        (directory.startsWith(join(root, "standalone", "native")) ||
          directory.startsWith(join(root, "tools", "test", "desktop")))
      )
        continue;
      if (!ignoredDirs.has(entry.name))
        results.push(...(await collect(join(directory, entry.name))));
    } else if (entry.isFile() && /\.(?:m?js)$/.test(entry.name)) {
      results.push(join(directory, entry.name));
    }
  }
  return results;
}

const files = (await collect(root)).sort();
for (const file of files) {
  execFileSync(process.execPath, ["--check", file], { stdio: "inherit" });
}
console.log(`Syntax OK (${files.length} JS/MJS files checked)`);
