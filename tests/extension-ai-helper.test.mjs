import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { createHandler, encodeMessage, messageReader } from "../helper/host.mjs";
import { runCli } from "../helper/cli-routes.mjs";
import { createChatGPT } from "../helper/chatgpt.mjs";
import { hostManifest, manifestFolders } from "../helper/paths.mjs";

const temp = () => mkdtemp(join(tmpdir(), "ownscreen-helper-test-"));
async function fakeCli(name, script) {
  const folder = await temp();
  const file = join(folder, name);
  await writeFile(file, `#!/usr/bin/env node\n${script}`);
  await chmod(file, 0o755);
  return folder;
}
const withPath = async (folder, task) => {
  const previous = process.env.PATH;
  process.env.PATH = folder + ":" + previous;
  try { return await task(); } finally { process.env.PATH = previous; }
};

test("native messages round-trip with a little-endian length, even when split across chunks", () => {
  const received = [];
  const read = messageReader(message => received.push(message));
  const bytes = Buffer.concat([encodeMessage({ type: "status" }), encodeMessage({ text: "äöü" })]);
  for (const byte of bytes) read(Buffer.from([byte]));
  assert.deepEqual(received, [{ type: "status" }, { text: "äöü" }]);
  assert.equal(bytes.readUInt32LE(0), JSON.stringify({ type: "status" }).length);
});

test("Claude Code runs without tools, MCP servers or user settings in an empty folder, and returns its answer", { skip: process.platform === "win32" }, async () => {
  const bin = await fakeCli("claude", `
const fs = require("fs");
let input = ""; process.stdin.on("data", d => input += d).on("end", () => {
  const message = JSON.parse(input);
  const report = { args: process.argv.slice(2), files: fs.readdirSync(process.cwd()), content: message.message.content };
  console.log(JSON.stringify({ type: "system", subtype: "init" }));
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: JSON.stringify(report) }));
});`);
  const answer = JSON.parse(await withPath(bin, () => runCli("claude", { system: "SYSTEM", text: "USER", model: "haiku",
    image: { mime: "image/png", data: "iVBORw0KGgo=" } })));
  const flag = name => answer.args[answer.args.indexOf(name) + 1];
  assert.equal(flag("--tools"), "");
  assert.equal(flag("--setting-sources"), "");
  assert.ok(answer.args.includes("--strict-mcp-config"));
  assert.ok(answer.args.includes("--no-session-persistence"));
  assert.equal(flag("--system-prompt"), "SYSTEM");
  assert.equal(flag("--model"), "haiku");
  assert.deepEqual(answer.files, []);
  assert.deepEqual(answer.content[1].source, { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" });
});

test("a signed-out Claude Code or Gemini CLI asks the user to sign in instead of hanging", { skip: process.platform === "win32" }, async () => {
  const claude = await fakeCli("claude", `process.stdin.resume(); process.stdin.on("end", () => console.log(JSON.stringify({ type: "result", subtype: "success", is_error: true, result: "Not logged in · Please run /login" })));`);
  await assert.rejects(withPath(claude, () => runCli("claude", { system: "S", text: "T" })), { code: "signin_required" });
  const gemini = await fakeCli("gemini", `process.stdout.write("Opening authentication page in your browser. Do you want to continue? [Y/n]: "); setInterval(() => {}, 1000);`);
  const started = Date.now();
  await assert.rejects(withPath(gemini, () => runCli("gemini", { system: "S", text: "T" })), { code: "signin_required" });
  assert.ok(Date.now() - started < 5000);
  await assert.rejects(runCli("gemini", { system: "S", text: "T", image: { mime: "image/png", data: "AA==" } }), { code: "image_unsupported" });
  const previous = process.env.PATH;
  process.env.PATH = await temp();
  try { await assert.rejects(runCli("claude", { system: "S", text: "T" }), { code: "not_found" }); }
  finally { process.env.PATH = previous; }
});

test("Gemini CLI gets the system prompt as its system file and the request on stdin", { skip: process.platform === "win32" }, async () => {
  const bin = await fakeCli("gemini", `
const fs = require("fs");
let input = ""; process.stdin.on("data", d => input += d).on("end", () => {
  const system = fs.readFileSync(process.env.GEMINI_SYSTEM_MD, "utf8");
  console.log(JSON.stringify({ response: JSON.stringify({ system, input, args: process.argv.slice(2) }) }));
});`);
  const answer = JSON.parse(await withPath(bin, () => runCli("gemini", { system: "SYSTEM", text: "USER", model: "gemini-2.5-pro" })));
  assert.equal(answer.system, "SYSTEM");
  assert.equal(answer.input, "USER");
  assert.equal(answer.args[answer.args.indexOf("--approval-mode") + 1], "plan");
  assert.equal(answer.args[answer.args.indexOf("-e") + 1], "none");
  assert.equal(answer.args[answer.args.indexOf("-m") + 1], "gemini-2.5-pro");
});

function fakeOpenAI(calls) {
  return async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith("/oauth/token")) {
      const form = new URLSearchParams(init.body);
      return Response.json({ access_token: "access-" + form.get("grant_type"), refresh_token: "refresh-" + calls.length, expires_in: 3600,
        scope: "openid offline_access resource.invoke chatgpt.tokens.use.direct" });
    }
    if (String(url).endsWith("/models")) return Response.json({ data: [{ id: "gpt-6.2-sol", visibility: "list" }, { id: "hidden", visibility: "hide" }] });
    if (String(url).endsWith("/responses")) {
      const events = [{ type: "response.output_text.delta", delta: '{"summary":' }, { type: "response.output_text.delta", delta: '"Hi"}' }, { type: "response.completed" }];
      return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
    }
    return Response.json({});
  };
}

test("Sign in with ChatGPT uses PKCE on a 127.0.0.1 callback, keeps tokens in a private file and streams plan answers", { skip: process.platform === "win32" }, async () => {
  const folder = await temp();
  const calls = [];
  let authorizeUrl;
  let now = 1_000_000;
  const chatgpt = createChatGPT({ folder, fetcher: fakeOpenAI(calls), now: () => now, openUrl: async url => {
    authorizeUrl = new URL(url);
    const callback = new URL(authorizeUrl.searchParams.get("redirect_uri"));
    callback.search = new URLSearchParams({ code: "the-code", state: authorizeUrl.searchParams.get("state"), client_id: "oaiapp_123" });
    setTimeout(() => fetch(callback), 10);
  } });
  assert.deepEqual(await chatgpt.status(), { signedIn: false });
  assert.deepEqual(await chatgpt.signIn(), { signedIn: true });
  const query = authorizeUrl.searchParams;
  assert.equal(authorizeUrl.origin + authorizeUrl.pathname, "https://auth.openai.com/api/accounts/authorize");
  assert.equal(query.get("client_id"), "dynamic_agent_client");
  assert.equal(query.get("agent_name_hint"), "OwnScreen");
  assert.equal(query.get("code_challenge_method"), "S256");
  assert.match(query.get("redirect_uri"), /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  assert.match(query.get("ext_agent_host_id"), /^urn:uuid:/);
  assert.ok(query.get("scope").split(" ").includes("chatgpt.tokens.use.direct"));
  const exchange = new URLSearchParams(calls.find(call => call.url.endsWith("/oauth/token")).init.body);
  assert.equal(exchange.get("client_id"), "oaiapp_123");
  assert.equal(exchange.get("code"), "the-code");
  assert.ok(exchange.get("code_verifier"));
  const file = join(folder, "chatgpt.json");
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal(JSON.parse(await readFile(file, "utf8")).clientId, "oaiapp_123");

  assert.deepEqual(await chatgpt.status(), { signedIn: true, models: ["gpt-6.2-sol"] });
  const text = await chatgpt.run({ system: "SYSTEM", text: "USER", model: "gpt-6.2-sol", image: { mime: "image/png", data: "AA==" } });
  assert.equal(text, '{"summary":"Hi"}');
  const body = JSON.parse(calls.findLast(call => call.url.endsWith("/responses")).init.body);
  assert.equal(body.instructions, "SYSTEM");
  assert.equal(body.store, false);
  assert.equal(body.stream, true);
  assert.equal(body.max_output_tokens, undefined);
  assert.equal(body.input[0].content[1].image_url, "data:image/png;base64,AA==");

  now += 2 * 3600_000;
  await chatgpt.run({ system: "S", text: "T", model: "gpt-6.2-sol" });
  const refresh = new URLSearchParams(calls.filter(call => call.url.endsWith("/oauth/token")).at(-1).init.body);
  assert.equal(refresh.get("grant_type"), "refresh_token");
  assert.equal(refresh.get("client_id"), "oaiapp_123");

  assert.deepEqual(await chatgpt.signOut(), { signedIn: false });
  const left = JSON.parse(await readFile(file, "utf8"));
  assert.equal(left.refreshToken, undefined);
  assert.equal(left.clientId, "oaiapp_123");
});

test("plan usage limits and unknown requests come back as clear helper errors", async () => {
  const folder = await temp();
  const handle = createHandler({ folder,
    chatgpt: { run: async () => { throw Object.assign(new Error("x"), { code: "usage_limit" }); }, status: async () => ({ signedIn: false }) },
    cli: { runCli: async (route, input) => `${route}:${input.text}`, cliStatus: async route => ({ found: route === "claude", version: "1.0.0" }) } });
  assert.deepEqual(await handle({ type: "run", route: "claude", system: "S", text: "T" }), { ok: true, text: "claude:T" });
  assert.equal((await handle({ type: "run", route: "evil", system: "S", text: "T" })).ok, false);
  assert.equal((await handle({ type: "unknown" })).code, "failed");
  const status = await handle({ type: "status" });
  assert.equal(status.claude.found, true);
  assert.equal(status.gemini.found, false);
});

test("the installer registers only the OwnScreen extension in Chrome-family browsers and Firefox", () => {
  const chrome = hostManifest("chrome", "/x/ownscreen-helper");
  assert.deepEqual(chrome.allowed_origins, ["chrome-extension://ndmbcajobcjkchmnjnncojfpiokcijfk/"]);
  assert.equal(chrome.name, "com.sternberg_consulting.ownscreen");
  assert.deepEqual(hostManifest("firefox", "/x").allowed_extensions, ["ownscreen@sternberg-consulting.com"]);
  assert.ok(manifestFolders("darwin", "/Users/a").some(entry => entry.folder === "/Users/a/Library/Application Support/Google/Chrome/NativeMessagingHosts"
    && entry.root === "/Users/a/Library/Application Support/Google/Chrome"), "Chrome counts as installed before any helper created NativeMessagingHosts");
  assert.ok(manifestFolders("linux", "/home/a").some(entry => entry.folder === "/home/a/.mozilla/native-messaging-hosts"));
});

test("the helper process answers a status request over stdio and exits when the browser closes it", { skip: process.platform === "win32" }, async () => {
  const child = spawn(process.execPath, [new URL("../helper/ownscreen-helper.mjs", import.meta.url).pathname], { env: { ...process.env, PATH: "/usr/bin:/bin", XDG_DATA_HOME: await temp(), HOME: await temp() } });
  const replies = [];
  child.stdout.on("data", messageReader(message => replies.push(message)));
  child.stdin.end(encodeMessage({ type: "status" }));
  const code = await new Promise(resolve => child.on("close", resolve));
  assert.equal(code, 0);
  assert.equal(replies[0].ok, true);
  assert.equal(replies[0].chatgpt.signedIn, false);
});

test("the one-command installers fetch exactly the helper's files and install it like the folder does", async () => {
  const { HELPER_FILES } = await import("../helper/paths.mjs");
  const expected = ["install.mjs", ...HELPER_FILES].sort();
  for (const script of ["get.sh", "get.ps1"]) {
    const text = await readFile(new URL(`../helper/${script}`, import.meta.url), "utf8");
    const listed = text.match(/\b[\w-]+\.mjs\b/g).filter((file, index, all) => all.indexOf(file) === index);
    assert.deepEqual(listed.sort(), expected, script);
  }
  assert.match(await readFile(new URL("../helper/install.mjs", import.meta.url), "utf8"), /HELPER_FILES/);
});

test("get.sh installs the helper from the published folder with one command", { skip: process.platform === "win32" }, async () => {
  const home = await temp();
  const chromeRoot = process.platform === "darwin" ? join(home, "Library", "Application Support", "Google", "Chrome") : join(home, ".config", "google-chrome");
  await import("node:fs/promises").then(fs => fs.mkdir(chromeRoot, { recursive: true }));
  const helper = new URL("../helper/", import.meta.url).pathname.replace(/\/$/, "");
  const result = await new Promise(resolve => {
    const child = spawn("sh", [join(helper, "get.sh")], { env: { ...process.env, HOME: home, XDG_DATA_HOME: join(home, "data"), OWNSCREEN_HELPER_BASE: "file://" + helper } });
    let output = "";
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { output += chunk; });
    child.on("close", code => resolve({ code, output }));
  });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /The OwnScreen helper is installed/);
  const manifest = JSON.parse(await readFile(join(chromeRoot, "NativeMessagingHosts", "com.sternberg_consulting.ownscreen.json"), "utf8"));
  assert.ok((await stat(manifest.path)).isFile());
});

test("get.sh stops with a clear message when Node.js is missing", { skip: process.platform === "win32" }, async () => {
  const result = await new Promise(resolve => {
    const child = spawn("/bin/sh", [new URL("../helper/get.sh", import.meta.url).pathname], { env: { PATH: "/bin:/usr/bin" } });
    let output = "";
    child.stderr.on("data", chunk => { output += chunk; });
    child.on("close", code => resolve({ code, output }));
  });
  assert.notEqual(result.code, 0);
  assert.match(result.output, /Node\.js 22/);
  assert.match(result.output, /nodejs\.org/);
});

test("the setup prompt guides a non-technical user through the steps for their plan, computer and language", async () => {
  const { helperInstallCommand, helperSetupPrompt } = await import("../chrome-extension/ai-helper.js");
  assert.equal(helperInstallCommand("mac"), "curl -fsSL https://raw.githubusercontent.com/Sternberg-Consulting-DE/ownscreen/main/helper/get.sh | sh");
  assert.equal(helperInstallCommand("win"), "irm https://raw.githubusercontent.com/Sternberg-Consulting-DE/ownscreen/main/helper/get.ps1 | iex");
  const labels = { section: "KI-Assistent", check: "Erneut prüfen", signIn: "Mit ChatGPT anmelden" };
  const claude = helperSetupPrompt({ route: "claude", os: "mac", browser: "Chrome", language: "de", labels });
  assert.match(claude, /Reply in German/);
  assert.match(claude, /macOS/);
  assert.match(claude, /Chrome/);
  assert.match(claude, /Claude Code/);
  assert.ok(claude.includes(helperInstallCommand("mac")));
  assert.ok(claude.indexOf("`claude`") < claude.indexOf(helperInstallCommand("mac")), "the CLI is set up before the helper, so the helper finds it");
  assert.match(claude, /Erneut prüfen/);
  assert.doesNotMatch(claude, /Gemini|Mit ChatGPT anmelden/);
  const chatgpt = helperSetupPrompt({ route: "chatgpt", os: "win", browser: "Microsoft Edge", language: "fr", labels });
  assert.match(chatgpt, /Reply in French/);
  assert.match(chatgpt, /PowerShell/);
  assert.ok(chatgpt.includes(helperInstallCommand("win")));
  assert.match(chatgpt, /Mit ChatGPT anmelden/);
  assert.doesNotMatch(chatgpt, /Claude Code|Gemini CLI/);
  assert.match(helperSetupPrompt({ route: "gemini", os: "linux", browser: "Firefox", language: "xx", labels }), /Reply in English[\s\S]*Gemini CLI/);
});
