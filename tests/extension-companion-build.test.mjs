import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("the private browser smoke test uses the shared app-config.js generator", async () => {
  const code = await readFile(new URL("../tools/test/test-extension-browser.mjs", import.meta.url), "utf8");
  assert.match(code, /import \{[^}]*\bappConfig\b[^}]*\} from "\.\.\/build\/companion-build\.mjs"/);
  assert.doesNotMatch(code, /export const APP_ORIGIN/);
});
