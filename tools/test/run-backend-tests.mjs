// Discover and run all non-extension Node unit tests in tests/.
import { execFileSync } from "node:child_process";
import { readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const testsDir = join(root, "tests");
const files = (await readdir(testsDir))
  .filter(name => name.endsWith(".test.mjs") && !name.startsWith("extension"))
  .sort()
  .map(name => join("tests", name));

if (!files.length) {
  console.error("No backend test files found in tests/");
  process.exit(1);
}

execFileSync(process.execPath, ["--test", ...files, ...process.argv.slice(2)], {
  cwd: root,
  stdio: "inherit",
});
