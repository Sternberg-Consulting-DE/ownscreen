import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { spawn } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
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

test("a signed-out Claude Code asks the user to sign in, and a missing one is reported as not found", { skip: process.platform === "win32" }, async () => {
  const claude = await fakeCli("claude", `process.stdin.resume(); process.stdin.on("end", () => console.log(JSON.stringify({ type: "result", subtype: "success", is_error: true, result: "Not logged in · Please run /login" })));`);
  await assert.rejects(withPath(claude, () => runCli("claude", { system: "S", text: "T" })), { code: "signin_required" });
  await assert.rejects(runCli("gemini", { system: "S", text: "T" }), { code: "failed" }, "Gemini CLI no longer serves personal plans, so there is no route for it");
  const previous = process.env.PATH;
  process.env.PATH = await temp();
  try { await assert.rejects(runCli("claude", { system: "S", text: "T" }), { code: "not_found" }); }
  finally { process.env.PATH = previous; }
});

// OpenAI's signing key for ID tokens, as its JWKS publishes it.
const signingKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwt = (claims, key = signingKey.privateKey) => {
  const head = Buffer.from(JSON.stringify({ alg: "RS256", kid: "k1", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${head}.${body}.${sign("RSA-SHA256", Buffer.from(`${head}.${body}`), key).toString("base64url")}`;
};
// `sign-in` holds the nonce of the current sign-in; `idToken` may replace the ID token OpenAI returns.
function fakeOpenAI(calls, signIn = {}) {
  return async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith("/.well-known/openid-configuration")) return Response.json({ issuer: "https://auth.openai.com", jwks_uri: "https://auth.openai.com/.well-known/jwks.json", revocation_endpoint: "https://auth.openai.com/oauth/revoke" });
    if (String(url).endsWith("/jwks.json")) return Response.json({ keys: [{ ...signingKey.publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" }] });
    if (String(url).endsWith("/oauth/revoke")) return new Response(null, { status: signIn.revokeStatus || 200 });
    if (String(url).endsWith("/oauth/token")) {
      const form = new URLSearchParams(init.body);
      if (signIn.tokenStatus) return Response.json({ error: "invalid_grant" }, { status: signIn.tokenStatus });
      const claims = { iss: "https://auth.openai.com", aud: form.get("client_id"), sub: "user-1", nonce: signIn.nonce, exp: Math.floor(Date.now() / 1000) + 3600 };
      return Response.json({ access_token: "access-" + form.get("grant_type"), refresh_token: "refresh-" + calls.length, expires_in: 3600,
        id_token: signIn.idToken ? signIn.idToken(claims) : jwt(claims), scope: "openid offline_access resource.invoke chatgpt.tokens.use.direct" });
    }
    if (String(url).endsWith("/models")) return Response.json({ models: [{ slug: "gpt-6.2-sol", display_name: "GPT-6.2 Sol", visibility: "list" }, { slug: "hidden", display_name: "Hidden", visibility: "hide" }] });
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
  const signIn = {};
  let page;
  const chatgpt = createChatGPT({ folder, fetcher: fakeOpenAI(calls, signIn), now: () => now, openUrl: async url => {
    authorizeUrl = new URL(url);
    signIn.nonce = authorizeUrl.searchParams.get("nonce");
    const callback = new URL(authorizeUrl.searchParams.get("redirect_uri"));
    callback.search = new URLSearchParams({ code: "the-code", state: authorizeUrl.searchParams.get("state"), client_id: "oaiapp_123" });
    setTimeout(() => { page = fetch(callback).then(response => response.text()); }, 10);
  } });
  assert.deepEqual(await chatgpt.status(), { signedIn: false });
  assert.deepEqual(await chatgpt.signIn({ language: "de" }), { signedIn: true });
  assert.match(await page, /lang="de"[\s\S]*Angemeldet\./, "the browser tab says so in the settings' language, once the sign-in is complete");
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

  assert.deepEqual(await chatgpt.status(), { signedIn: true, models: [{ id: "gpt-6.2-sol", name: "GPT-6.2 Sol", description: "", images: false }] },
    "the same model shape as the Codex CLI's list");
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

  assert.deepEqual(await chatgpt.signOut(), { signedIn: false, revoked: true });
  const left = JSON.parse(await readFile(file, "utf8"));
  assert.equal(left.refreshToken, undefined);
  assert.equal(left.clientId, "oaiapp_123");

  // Signing in again reuses OwnScreen's registration for this account, so ChatGPT keeps one "OwnScreen" entry under App limits.
  const hostId = query.get("ext_agent_host_id");
  assert.deepEqual(await chatgpt.signIn(), { signedIn: true });
  assert.equal(authorizeUrl.searchParams.get("client_id"), "oaiapp_123");
  assert.equal(authorizeUrl.searchParams.get("agent_name_hint"), null, "the name is sent only on the first registration");
  assert.equal(authorizeUrl.searchParams.get("ext_agent_host_id"), hostId, "the host ID stays the same across sign-ins");
});

test("Sign in with ChatGPT saves nothing unless OpenAI's ID token proves the sign-in, and the browser tab says so", { skip: process.platform === "win32" }, async () => {
  const attempt = async (signIn, message, code = "failed") => {
    const folder = await temp();
    let page;
    const chatgpt = createChatGPT({ folder, fetcher: fakeOpenAI([], signIn), openUrl: async url => {
      const authorize = new URL(url);
      signIn.nonce = authorize.searchParams.get("nonce");
      const callback = new URL(authorize.searchParams.get("redirect_uri"));
      callback.search = new URLSearchParams({ code: "c", state: authorize.searchParams.get("state"), client_id: "oaiapp_9" });
      setTimeout(() => { page = fetch(callback).then(response => response.text()); }, 10);
    } });
    await assert.rejects(chatgpt.signIn({ language: "en" }), { code }, message);
    assert.match(await page, /not completed/, message);
    assert.deepEqual(await chatgpt.status(), { signedIn: false }, message);
  };
  await attempt({ idToken: () => undefined }, "no ID token");
  await attempt({ idToken: claims => jwt({ ...claims, nonce: "another" }) }, "the nonce of another sign-in");
  await attempt({ idToken: claims => jwt({ ...claims, aud: "oaiapp_other" }) }, "another app's token");
  await attempt({ idToken: claims => jwt({ ...claims, exp: 1 }) }, "an expired token");
  await attempt({ idToken: claims => jwt(claims, generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey) }, "a token not signed by OpenAI");
  await attempt({ tokenStatus: 400 }, "a failed code exchange", "signin_required");
});

test("a ChatGPT sign-out says whether OpenAI confirmed it, and a slow model list never holds up the helper's status", { skip: process.platform === "win32" }, async () => {
  const folder = await temp();
  await writeFile(join(folder, "chatgpt.json"), JSON.stringify({ hostId: "h", clientId: "oaiapp_1", accessToken: "a", refreshToken: "r", expiresAt: Date.now() + 3600_000 }), { mode: 0o600 });
  const stalled = async (url, init) => String(url).endsWith("/models") ? new Promise(() => {}) : fakeOpenAI([], { revokeStatus: 503 })(url, init);
  const chatgpt = createChatGPT({ folder, fetcher: stalled, statusTimeout: 50 });
  assert.deepEqual(await chatgpt.status(), { signedIn: true, models: [], modelsUnavailable: true });
  assert.deepEqual(await chatgpt.signOut(), { signedIn: false, revoked: false });
  assert.deepEqual(await chatgpt.status(), { signedIn: false }, "signed out on this computer either way");
});

test("helper processes started side by side refresh the ChatGPT token once, and a sign-out is never undone by a refresh", { skip: process.platform === "win32" }, async () => {
  const folder = await temp();
  const file = join(folder, "chatgpt.json");
  let refreshes = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  const fetcher = async (url, init = {}) => {
    if (String(url).endsWith("/oauth/token")) {
      refreshes += 1;
      await gate;
      return Response.json({ access_token: "fresh", refresh_token: "rotated-" + refreshes, expires_in: 3600 });
    }
    if (String(url).includes("openid-configuration")) return Response.json({ revocation_endpoint: "https://auth.openai.com/oauth/revoke" });
    if (String(url).endsWith("/models")) return Response.json({ models: [] });
    return Response.json({});
  };
  const expired = { hostId: "h", clientId: "oaiapp_1", accessToken: "old", refreshToken: "first", expiresAt: 0 };
  await writeFile(file, JSON.stringify(expired), { mode: 0o600 });
  // Chrome starts a new helper process for every message: two instances share only the file.
  const one = createChatGPT({ folder, fetcher }), two = createChatGPT({ folder, fetcher });
  const both = Promise.all([one.status(), two.status()]);
  await new Promise(resolve => setTimeout(resolve, 100));
  release();
  await both;
  assert.equal(refreshes, 1, "the second process waits and uses the rotated token");
  assert.equal(JSON.parse(await readFile(file, "utf8")).refreshToken, "rotated-1");

  await writeFile(file, JSON.stringify({ ...expired, refreshToken: "rotated-1" }), { mode: 0o600 });
  let releaseSecond;
  const second = new Promise(resolve => { releaseSecond = resolve; });
  const slow = async (url, init) => String(url).endsWith("/oauth/token") ? (await second, fetcher(url, init)) : fetcher(url, init);
  const refreshing = createChatGPT({ folder, fetcher: slow }).status();
  await new Promise(resolve => setTimeout(resolve, 100));
  const signingOut = createChatGPT({ folder, fetcher }).signOut();
  await new Promise(resolve => setTimeout(resolve, 100));
  releaseSecond();
  await Promise.all([refreshing, signingOut]);
  assert.equal(JSON.parse(await readFile(file, "utf8")).refreshToken, undefined, "signed out stays signed out");
});

test("a lock left by a crashed helper is taken over by exactly one waiting process", { skip: process.platform === "win32" }, async () => {
  const folder = await temp();
  const file = join(folder, "chatgpt.json");
  const dead = spawn(process.execPath, ["-e", ""]);
  await new Promise(resolve => dead.on("close", resolve));
  await writeFile(file + ".lock", `${dead.pid}:crashed`);
  await writeFile(file, JSON.stringify({ hostId: "h", clientId: "oaiapp_1", accessToken: "old", refreshToken: "first", expiresAt: 0 }), { mode: 0o600 });
  let refreshes = 0;
  const fetcher = async url => {
    if (String(url).endsWith("/oauth/token")) { refreshes += 1; await new Promise(resolve => setTimeout(resolve, 50)); return Response.json({ access_token: "fresh", refresh_token: "rotated", expires_in: 3600 }); }
    return Response.json({ models: [] });
  };
  for (let round = 0; round < 20; round += 1) {
    await writeFile(file + ".lock", `${dead.pid}:crashed`);
    await writeFile(file, JSON.stringify({ hostId: "h", clientId: "oaiapp_1", accessToken: "old", refreshToken: "first", expiresAt: 0 }), { mode: 0o600 });
    refreshes = 0;
    await Promise.all([1, 2, 3, 4, 5].map(() => createChatGPT({ folder, fetcher }).status()));
    assert.equal(refreshes, 1, `round ${round}`);
  }
  await assert.rejects(stat(file + ".lock"), { code: "ENOENT" }, "the lock is released afterwards");
  const { readdir } = await import("node:fs/promises");
  assert.deepEqual((await readdir(folder)).sort(), ["chatgpt.json"], "no owner records are left behind");
});

test("the Codex CLI runs read-only, without shell, apps, plugins or user config, in an empty folder, and returns its answer", { skip: process.platform === "win32" }, async () => {
  const bin = await fakeCli("codex", `
const fs = require("fs");
let input = ""; process.stdin.on("data", d => input += d).on("end", () => {
  const args = process.argv.slice(2);
  const image = args[args.indexOf("-i") + 1];
  const report = { args, input, files: fs.readdirSync(process.cwd()).filter(file => !file.startsWith("image.")), image: args.includes("-i") ? fs.readFileSync(image).toString("base64") : null };
  console.log(JSON.stringify({ type: "thread.started", thread_id: "t" }));
  console.log(JSON.stringify({ type: "item.completed", item: { id: "item_0", type: "agent_message", text: JSON.stringify(report) } }));
  console.log(JSON.stringify({ type: "turn.completed", usage: {} }));
});`);
  const answer = JSON.parse(await withPath(bin, () => runCli("codex", { system: "SYSTEM \"quoted\"\nline", text: "USER", model: "gpt-6.2-sol",
    image: { mime: "image/png", data: "iVBORw0KGgo=" } })));
  const flag = name => answer.args[answer.args.indexOf(name) + 1];
  assert.equal(answer.args[0], "exec");
  for (const name of ["--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules"]) assert.ok(answer.args.includes(name), name);
  assert.equal(flag("--sandbox"), "read-only");
  const disabled = answer.args.filter((arg, index) => answer.args[index - 1] === "--disable");
  for (const feature of ["shell_tool", "apps", "plugins"]) assert.ok(disabled.includes(feature), feature);
  assert.ok(answer.args.includes('web_search="disabled"'));
  assert.ok(answer.args.includes(`developer_instructions=${JSON.stringify("SYSTEM \"quoted\"\nline")}`), "the system prompt goes in as developer instructions, TOML-quoted");
  assert.equal(flag("-m"), "gpt-6.2-sol");
  assert.equal(answer.args.at(-1), "-", "the request is read from stdin, never from the command line");
  assert.equal(answer.input, "USER");
  assert.equal(answer.image, "iVBORw0KGgo=");
  assert.deepEqual(answer.files, []);
});

test("a signed-out Codex CLI asks the user to sign in, a failed turn is reported, and a missing one is not found", { skip: process.platform === "win32" }, async () => {
  const failing = message => fakeCli("codex", `process.stdin.resume(); process.stdin.on("end", () => {
  console.log(JSON.stringify({ type: "error", message: ${JSON.stringify(message)} }));
  console.log(JSON.stringify({ type: "turn.failed", error: { message: ${JSON.stringify(message)} } }));
});`);
  await assert.rejects(withPath(await failing("Not logged in. Run codex login."), () => runCli("codex", { system: "S", text: "T" })), { code: "signin_required" });
  await assert.rejects(withPath(await failing("You've hit your usage limit."), () => runCli("codex", { system: "S", text: "T" })), { code: "usage_limit" });
  await assert.rejects(withPath(await failing("The 'x' model is not supported."), () => runCli("codex", { system: "S", text: "T", model: "x" })), { code: "failed" });
  const previous = process.env.PATH;
  process.env.PATH = await temp();
  try { await assert.rejects(runCli("codex", { system: "S", text: "T" }), { code: "not_found" }); }
  finally { process.env.PATH = previous; }
});

test("the status of each plan says whether its CLI is installed, its version, whether it is signed in, and its models", { skip: process.platform === "win32" }, async () => {
  const codex = signedIn => `const args = process.argv.slice(2).join(" ");
if (args === "--version") console.log("codex-cli 0.172.0");
else if (args === "login status") { console.log(${signedIn ? '"Logged in using ChatGPT"' : '"Not logged in"'}); process.exit(${signedIn ? 0 : 1}); }
else if (args === "debug models") console.log(JSON.stringify({ models: [
  { slug: "gpt-6.2-sol", display_name: "GPT-6.2-Sol", description: "Fast", visibility: "list", input_modalities: ["text", "image"] },
  { slug: "gpt-6-luna", display_name: "GPT-6-Luna", description: "Light", visibility: "list", input_modalities: ["text"] },
  { slug: "codex-auto-review", display_name: "Hidden", visibility: "hide" }] }));`;
  const claude = signedIn => `const args = process.argv.slice(2).join(" ");
if (args === "--version") console.log("2.1.323 (Claude Code)");
else if (args === "auth status") { console.log(JSON.stringify({ loggedIn: ${signedIn}, email: "private@example.com" })); process.exit(${signedIn ? 0 : 1}); }`;
  const { cliStatus } = await import("../helper/cli-routes.mjs");
  const both = async signedIn => {
    const folder = await fakeCli("codex", codex(signedIn));
    await writeFile(join(folder, "claude"), `#!/usr/bin/env node\n${claude(signedIn)}`); await chmod(join(folder, "claude"), 0o755);
    return withPath(folder, () => Promise.all([cliStatus("codex"), cliStatus("claude")]));
  };
  const [codexIn, claudeIn] = await both(true);
  assert.deepEqual(codexIn, { found: true, version: "0.172.0", signedIn: true, models: [
    { id: "gpt-6.2-sol", name: "GPT-6.2-Sol", description: "Fast", images: true },
    { id: "gpt-6-luna", name: "GPT-6-Luna", description: "Light", images: false }] });
  assert.deepEqual(claudeIn, { found: true, version: "2.1.323", signedIn: true }, "the account's e-mail address never leaves the helper");
  const [codexOut, claudeOut] = await both(false);
  assert.equal(codexOut.signedIn, false);
  assert.equal(claudeOut.signedIn, false);
  const previous = process.env.PATH;
  process.env.PATH = await temp();
  try { assert.deepEqual(await cliStatus("codex"), { found: false }); }
  finally { process.env.PATH = previous; }
});

test("plan requests go to Sign in with ChatGPT or the matching CLI, and unknown requests come back as clear helper errors", async () => {
  const folder = await temp();
  const handle = createHandler({ folder,
    chatgpt: { run: async input => `chatgpt:${input.text}`, status: async () => ({ signedIn: false }), signIn: async () => ({ signedIn: true }), signOut: async () => ({ signedIn: false }) },
    cli: { runCli: async (route, input) => `${route}:${input.text}`, cliStatus: async route => ({ found: route === "claude", version: "1.0.0" }) } });
  assert.deepEqual(await handle({ type: "run", route: "claude", system: "S", text: "T" }), { ok: true, text: "claude:T" });
  assert.deepEqual(await handle({ type: "run", route: "codex", system: "S", text: "T" }), { ok: true, text: "codex:T" }, "the Codex CLI stays available");
  assert.deepEqual(await handle({ type: "run", route: "chatgpt", system: "S", text: "T" }), { ok: true, text: "chatgpt:T" });
  assert.deepEqual(await handle({ type: "chatgpt.signIn" }), { ok: true, signedIn: true });
  assert.deepEqual(await handle({ type: "chatgpt.signOut" }), { ok: true, signedIn: false });
  assert.equal((await handle({ type: "run", route: "evil", system: "S", text: "T" })).ok, false);
  assert.equal((await handle({ type: "unknown" })).code, "failed");
  const status = await handle({ type: "status" });
  assert.equal(status.claude.found, true);
  assert.equal(status.codex.found, false);
  assert.deepEqual(status.chatgpt, { signedIn: false });
});

test("the installer registers only the OwnScreen extension in Chrome-family browsers and Firefox", async () => {
  const { CHROME_EXTENSION_ID } = await import("../chrome-extension/ai-helper.js");
  assert.equal(CHROME_EXTENSION_ID, (await import("../helper/paths.mjs")).CHROME_EXTENSION_ID);
  const chrome = hostManifest("chrome", "/x/ownscreen-helper");
  assert.deepEqual(chrome.allowed_origins, ["chrome-extension://ndmbcajobcjkchmnjnncojfpiokcijfk/"]);
  assert.equal(chrome.name, "com.sternberg_consulting.ownscreen");
  assert.deepEqual(hostManifest("firefox", "/x").allowed_extensions, ["ownscreen@sternberg-consulting.com"]);
  assert.ok(manifestFolders("darwin", "/Users/a").some(entry => entry.folder === "/Users/a/Library/Application Support/Google/Chrome/NativeMessagingHosts"
    && entry.root === "/Users/a/Library/Application Support/Google/Chrome"), "Chrome counts as installed before any helper created NativeMessagingHosts");
  assert.ok(manifestFolders("linux", "/home/a").some(entry => entry.folder === "/home/a/.mozilla/native-messaging-hosts"));
});

test("the helper process answers a status request over stdio and exits when the browser closes it", { skip: process.platform === "win32" }, async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL("../helper/ownscreen-helper.mjs", import.meta.url))], { env: { ...process.env, PATH: "/usr/bin:/bin", OWNSCREEN_NO_DEFAULT_PATH: "1", XDG_DATA_HOME: await temp(), HOME: await temp() } });
  const replies = [];
  child.stdout.on("data", messageReader(message => replies.push(message)));
  child.stdin.end(encodeMessage({ type: "status" }));
  const code = await new Promise(resolve => child.on("close", resolve));
  assert.equal(code, 0);
  assert.equal(replies[0].ok, true);
  assert.deepEqual(replies[0].chatgpt, { signedIn: false });
  assert.deepEqual(replies[0].codex, { found: false });
  assert.deepEqual(replies[0].claude, { found: false });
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
  const helper = fileURLToPath(new URL("../helper/", import.meta.url)).replace(/\/$/, "");
  const result = await new Promise(resolve => {
    const child = spawn("sh", [join(helper, "get.sh")], { env: { ...process.env, OWNSCREEN_EXTENSION_ID: "ocbnmakpfpdmllidmedlfecdfcnpmpfn", HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, "data"), OWNSCREEN_HELPER_BASE: pathToFileURL(helper).href } });
    let output = "";
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { output += chunk; });
    child.on("close", code => resolve({ code, output }));
  });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /The OwnScreen helper is installed/);
  assert.doesNotMatch(result.output, /Check again/, "the settings check by themselves, there is no such button");
  const manifest = JSON.parse(await readFile(join(chromeRoot, "NativeMessagingHosts", "com.sternberg_consulting.ownscreen.json"), "utf8"));
  assert.ok((await stat(manifest.path)).isFile());
  assert.deepEqual(manifest.allowed_origins, ["chrome-extension://ndmbcajobcjkchmnjnncojfpiokcijfk/", "chrome-extension://ocbnmakpfpdmllidmedlfecdfcnpmpfn/"]);
});

test("get.sh stops with a clear message when Node.js is missing", { skip: process.platform === "win32" }, async () => {
  const result = await new Promise(resolve => {
    const child = spawn("/bin/sh", [fileURLToPath(new URL("../helper/get.sh", import.meta.url))], { env: { PATH: "/bin:/usr/bin" } });
    let output = "";
    child.stderr.on("data", chunk => { output += chunk; });
    child.on("close", code => resolve({ code, output }));
  });
  assert.notEqual(result.code, 0);
  assert.match(result.output, /Node\.js 22/);
  assert.match(result.output, /nodejs\.org/);
});

test("the setup prompt guides a non-technical user through the native installer for their plan, computer and language", async () => {
  const { helperDownload, helperSetupPrompt } = await import("../chrome-extension/ai-helper.js");
  assert.deepEqual(helperDownload("mac"), {
    file: "OwnScreen-Helper-macOS.pkg",
    url: "https://github.com/Sternberg-Consulting-DE/ownscreen/releases/latest/download/OwnScreen-Helper-macOS.pkg",
  });
  assert.deepEqual(helperDownload("win"), {
    file: "OwnScreen-Helper-Windows-x64.exe",
    url: "https://github.com/Sternberg-Consulting-DE/ownscreen/releases/latest/download/OwnScreen-Helper-Windows-x64.exe",
  });
  assert.deepEqual(helperDownload("linux"), {
    file: "ownscreen-helper_amd64.deb",
    url: "https://github.com/Sternberg-Consulting-DE/ownscreen/releases/latest/download/ownscreen-helper_amd64.deb",
  });
  const labels = { section: "KI-Assistent" };
  const claude = helperSetupPrompt({ route: "claude", os: "mac", browser: "Chrome", language: "de", labels });
  assert.match(claude, /Reply in German/);
  assert.match(claude, /macOS/);
  assert.match(claude, /Chrome/);
  assert.match(claude, /Claude Code/);
  assert.ok(claude.includes(helperDownload("mac").url));
  assert.doesNotMatch(claude, /get\.sh|get\.ps1/);
  assert.ok(claude.includes("curl -fsSL https://claude.ai/install.sh | bash"));
  assert.ok(claude.includes("`claude auth login`"));
  assert.match(claude, /KI-Assistent/);
  assert.match(claude, /turns? green by itself/);
  assert.doesNotMatch(claude, /Gemini|Codex/);
  const chatgpt = helperSetupPrompt({ route: "codex", os: "win", browser: "Microsoft Edge", language: "fr", labels });
  assert.match(chatgpt, /Reply in French/);
  assert.match(chatgpt, /PowerShell/);
  assert.match(chatgpt, /ChatGPT \(Plus or Pro\)/);
  assert.ok(chatgpt.includes(helperDownload("win").url));
  assert.ok(chatgpt.includes("`npm install -g @openai/codex`"));
  assert.ok(chatgpt.includes("`codex login`"));
  assert.doesNotMatch(chatgpt, /Claude Code|Gemini CLI/);
  const signIn = helperSetupPrompt({ route: "chatgpt", os: "mac", browser: "Chrome", language: "de", labels: { ...labels, signIn: "Mit ChatGPT fortfahren" } });
  assert.match(signIn, /ChatGPT \(Plus or Pro\)/);
  assert.ok(signIn.includes(helperDownload("mac").url));
  assert.match(signIn, /Mit ChatGPT fortfahren/, "the user signs in with the button in OwnScreen");
  assert.doesNotMatch(signIn, /codex|npm install|curl|get\.sh/i, "no CLI or terminal curl command");
  const linux = helperSetupPrompt({ route: "claude", os: "linux", browser: "Firefox", language: "xx", labels });
  assert.match(linux, /Reply in English[\s\S]*Claude Code/);
  assert.ok(helperSetupPrompt({ route: "claude", os: "win", browser: "Chrome", language: "de", labels }).includes("irm https://claude.ai/install.ps1 | iex"), "npm's claude.cmd cannot be started by the helper, so Windows uses the native installer");
});

test("augmentedPath adds common CLI folders without duplicating existing entries, and systemManifestFolders covers macOS and Linux", async () => {
  const { augmentedPath, systemManifestFolders } = await import("../helper/paths.mjs");
  const macPath = augmentedPath("/usr/bin:/bin", "darwin", {}, "/Users/alice");
  assert.ok(macPath.includes("/Users/alice/.local/bin"));
  assert.ok(macPath.includes("/opt/homebrew/bin"));
  assert.equal(macPath.split(":").filter(item => item === "/usr/bin").length, 1);
  const winPath = augmentedPath("C:\\Windows\\System32", "win32", { LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local", APPDATA: "C:\\Users\\alice\\AppData\\Roaming" }, "C:\\Users\\alice");
  assert.ok(winPath.includes("C:\\Users\\alice\\AppData\\Local\\Programs\\claude"));
  assert.ok(systemManifestFolders("darwin").some(entry => entry.folder === "/Library/Google/Chrome/NativeMessagingHosts"));
  assert.ok(systemManifestFolders("linux").some(entry => entry.folder === "/etc/opt/chrome/native-messaging-hosts"));
});

test("on Linux the installer follows XDG_CONFIG_HOME, where Chrome keeps its profile", () => {
  const folders = manifestFolders("linux", "/home/a", { XDG_CONFIG_HOME: "/cfg" }).map(entry => entry.folder);
  assert.ok(folders.includes("/cfg/google-chrome/NativeMessagingHosts"));
  assert.ok(folders.includes("/home/a/.mozilla/native-messaging-hosts"));
});

test("only a helper that is not registered counts as missing; a helper that fails to start is reported as broken", async () => {
  const { helperRequest } = await import("../chrome-extension/ai-helper.js");
  const previous = globalThis.chrome;
  const answer = error => { globalThis.chrome = { runtime: { id: "x", sendNativeMessage: async () => { throw new Error(error); } }, permissions: { contains: async () => true } }; };
  try {
    answer("Specified native messaging host not found.");
    await assert.rejects(helperRequest({ type: "status" }), { code: "missing" });
    answer("No such native application com.sternberg_consulting.ownscreen");
    await assert.rejects(helperRequest({ type: "status" }), { code: "missing" }, "Firefox's wording for an unregistered helper");
    answer("Native host has exited.");
    await assert.rejects(helperRequest({ type: "status" }), { code: "failed" });
  } finally { globalThis.chrome = previous; }
});

test("the PowerShell installer reports a failed install instead of finishing quietly", async () => {
  const text = await readFile(new URL("../helper/get.ps1", import.meta.url), "utf8");
  assert.match(text, /\$LASTEXITCODE -ne 0/);
});
