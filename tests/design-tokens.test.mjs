// docs/design-rules.md: one token file sets colors and fonts for the extension,
// the web recorder and the portable recorder.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const read = path => readFile(new URL(path, root), "utf8");
const coreTokens = ["--bg", "--surface", "--panel", "--line", "--text", "--muted", "--accent", "--accent-bg", "--rec", "--ok"];
const pageStyles = [
  ...(await readdir(new URL("chrome-extension/", root))).filter(name => name.endsWith(".css") && name !== "tokens.css").map(name => "chrome-extension/" + name),
  "companion/web/styles.css",
  "companion/web/ai-ui.css",
  "standalone/style.css",
];

test("tokens.css defines every core color in light and dark", async () => {
  const css = await read("chrome-extension/tokens.css");
  const [light, dark] = css.split(':where(:root[data-theme="dark"])');
  for (const token of [...coreTokens, "--font"]) assert.match(light, new RegExp(`${token}:`), `${token} light`);
  for (const token of coreTokens.filter(token => token !== "--rec-bg")) assert.match(dark, new RegExp(`${token}:`), `${token} dark`);
});

test("pages do not define their own core colors or fonts", async () => {
  for (const path of pageStyles) {
    const css = await read(path);
    for (const token of coreTokens) assert.doesNotMatch(css, new RegExp(`${token}\\s*:\\s*#`), `${path} sets ${token}`);
    assert.doesNotMatch(css, /font-family:\s*Inter|font:[^;]*Inter/, `${path} asks for Inter`);
  }
});

test("every extension page loads tokens.css before its own styles", async () => {
  const pages = (await readdir(new URL("chrome-extension/", root))).filter(name => name.endsWith(".html"));
  for (const name of pages) {
    const html = await read("chrome-extension/" + name);
    const sheets = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(match => match[1]);
    if (!sheets.length) continue;
    assert.equal(sheets[0], "tokens.css", `${name} loads ${sheets.join(", ")}`);
  }
});

test("web recorder and portable recorder load the same tokens", async () => {
  assert.match(await read("companion/web/index.html"), /<link rel="stylesheet" href="\/tokens\.css[^"]*" \/>\s*<link rel="stylesheet" href="\.\/styles\.css/);
  assert.match(await read("companion/server.mjs"), /assets\.set\("\/tokens\.css", join\(rootDir, "chrome-extension\/tokens\.css"\)\)/);
  assert.match(await read("standalone/index.html"), /href="\.\.\/chrome-extension\/tokens\.css">\s*<link rel="stylesheet" href="\.\/style\.css">/);
  assert.match(await read("standalone/sw.js"), /"\.\.\/chrome-extension\/tokens\.css"/);
});

test("primary buttons are blue, green only means success", async () => {
  const warning = await read("chrome-extension/audio-warning.css");
  assert.match(warning, /\.primary\{[^}]*background:var\(--accent-bg\)/);
  for (const path of pageStyles) assert.doesNotMatch(await read(path), /\.primary\s*\{[^}]*background:\s*var\(--ok/, path);
});

test("server-rendered share and login pages load the tokens, which are public", async () => {
  const server = await read("companion/server.mjs");
  assert.match(server, /\["\/tokens\.css", "\/app-header\.css", "\/styles\.css", "\/share\.js", "\/theme\.js"\]\.includes\(url\.pathname\)/);
  assert.match(server, /<link rel="stylesheet" href="\/tokens\.css">\s*<link rel="stylesheet" href="\/styles\.css">/);
  assert.match(await read("companion/lib/media-shares.mjs"), /<link rel="stylesheet" href="\/tokens\.css"><link rel="stylesheet" href="\/styles\.css">/);
});
