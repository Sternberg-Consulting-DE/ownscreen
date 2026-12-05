import test from "node:test";
import assert from "node:assert/strict";
import { createHandler } from "../feedback-worker/worker.mjs";

const EXTENSION = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const env = {
  TURNSTILE_SECRET: "turnstile-fixture",
  TURNSTILE_HOSTNAME: "ownscreen.sternberg-consulting.com",
  MS_TENANT_ID: "tenant-fixture",
  MS_CLIENT_ID: "client-fixture",
  MS_CLIENT_SECRET: "secret-fixture",
  MAIL_SENDER: "sender@example.test",
  FEEDBACK_TO: "inbox@example.test",
  RATE_LIMITER: { limit: async () => ({ success: true }) },
  GLOBAL_LIMITER: { limit: async () => ({ success: true }) },
};

// Records outgoing calls and answers Turnstile, the token endpoint and Graph.
function fakeFetch({ turnstile = { success: true, hostname: env.TURNSTILE_HOSTNAME, action: "feedback" }, graphStatus = 202 } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).includes("turnstile")) return Response.json(turnstile);
    if (String(url).includes("login.microsoftonline.com")) return Response.json({ access_token: "graph-token" });
    if (String(url).includes("graph.microsoft.com")) return new Response(null, { status: graphStatus });
    throw new Error(`unexpected ${url}`);
  };
  return { fetch, calls, mails: () => calls.filter(call => call.url.includes("sendMail")).map(call => JSON.parse(call.init.body).message) };
}

const valid = { kind: "bug", description: "Der Ton fehlt", steps: "1. Fenster\n2. Start", version: "0.1.0", browser: "Chrome 131 (macOS)", email: "user@example.test", token: "turnstile-token", website: "" };
const post = (body, { origin = EXTENSION, ip = "203.0.113.7", headers = {} } = {}) => new Request("https://feedback.example.test/", {
  method: "POST",
  headers: { "content-type": "application/json", origin, "cf-connecting-ip": ip, ...headers },
  body: typeof body === "string" ? body : JSON.stringify(body),
});

test("a valid message from the extension is checked by Turnstile and mailed as plain text", async () => {
  const fake = fakeFetch();
  const response = await createHandler({ fetch: fake.fetch }).fetch(post(valid), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(response.headers.get("access-control-allow-origin"), EXTENSION);
  const verify = fake.calls.find(call => call.url.includes("turnstile"));
  const form = new URLSearchParams(verify.init.body);
  assert.equal(form.get("secret"), env.TURNSTILE_SECRET);
  assert.equal(form.get("response"), "turnstile-token");
  assert.equal(form.get("remoteip"), "203.0.113.7");
  const [mail] = fake.mails();
  assert.equal(mail.toRecipients[0].emailAddress.address, env.FEEDBACK_TO);
  assert.equal(mail.replyTo[0].emailAddress.address, "user@example.test");
  assert.equal(mail.subject, "OwnScreen: Fehler");
  assert.equal(mail.body.contentType, "Text");
  // The text comes from strangers but is sent from an own mailbox, so it says so first.
  assert.match(mail.body.content, /^Eingabe aus dem öffentlichen OwnScreen-Feedbackformular, nicht geprüft\./);
  for (const part of ["Der Ton fehlt", "1. Fenster\n2. Start", "0.1.0", "Chrome 131 (macOS)", "user@example.test"]) assert.match(mail.body.content, new RegExp(part.replace(/[.()]/g, "\\$&")));
  assert.ok(fake.calls.find(call => call.url.includes(`/users/${encodeURIComponent(env.MAIL_SENDER)}/sendMail`)));
});

test("a bug report carries its diagnostic log at the end of the mail", async () => {
  const fake = fakeFetch();
  const log = "=== OwnScreen Diagnose-Log ===\n[2026-12-05T08:00:00.000Z] [ERROR] [recorder] Kamera fehlt";
  assert.equal((await createHandler({ fetch: fake.fetch }).fetch(post({ ...valid, log }), env)).status, 200);
  const { content } = fake.mails()[0].body;
  assert.ok(content.trimEnd().endsWith(log), content);
  assert.ok(content.indexOf("Der Ton fehlt") < content.indexOf(log));
});

test("a full log in non-Latin script fits within the request limit", async () => {
  const fake = fakeFetch();
  const log = "日志".repeat(10000); // 20,000 characters, 60,000 bytes in UTF-8
  const body = JSON.stringify({ ...valid, log });
  const request = post(body, { headers: { "content-length": String(Buffer.byteLength(body)) } });
  assert.equal((await createHandler({ fetch: fake.fetch }).fetch(request, env)).status, 200);
});

test("an idea without reply address has its own subject and no reply-to", async () => {
  const fake = fakeFetch();
  const response = await createHandler({ fetch: fake.fetch }).fetch(post({ ...valid, kind: "idea", email: "", steps: "" }), env);
  assert.equal(response.status, 200);
  const [mail] = fake.mails();
  assert.equal(mail.subject, "OwnScreen: Idee");
  assert.equal(mail.replyTo, undefined);
});

test("a failed or foreign Turnstile check sends nothing", async () => {
  for (const turnstile of [{ success: false }, { success: true, hostname: "evil.example", action: "feedback" }, { success: true, hostname: env.TURNSTILE_HOSTNAME, action: "login" }]) {
    const fake = fakeFetch({ turnstile });
    const response = await createHandler({ fetch: fake.fetch }).fetch(post(valid), env);
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "verification" });
    assert.equal(fake.mails().length, 0);
  }
  const fake = fakeFetch();
  assert.equal((await createHandler({ fetch: fake.fetch }).fetch(post({ ...valid, token: "" }), env)).status, 403);
  assert.equal(fake.calls.length, 0);
});

test("a filled honeypot looks successful to the bot but sends nothing", async () => {
  const fake = fakeFetch();
  const response = await createHandler({ fetch: fake.fetch }).fetch(post({ ...valid, website: "https://spam.example" }), env);
  assert.equal(response.status, 200);
  assert.equal(fake.calls.length, 0);
});

test("too many messages from one address are refused before anything else", async () => {
  const fake = fakeFetch();
  const keys = [];
  const limited = { ...env, RATE_LIMITER: { limit: async ({ key }) => { keys.push(key); return { success: false }; } } };
  const response = await createHandler({ fetch: fake.fetch }).fetch(post(valid), limited);
  assert.equal(response.status, 429);
  assert.deepEqual(keys, ["203.0.113.7"]);
  assert.equal(fake.calls.length, 0);
});

test("a global limit stops floods from many addresses, even when each address is below its own limit", async () => {
  const fake = fakeFetch();
  const keys = [];
  const flooded = { ...env, GLOBAL_LIMITER: { limit: async ({ key }) => { keys.push(key); return { success: false }; } } };
  const response = await createHandler({ fetch: fake.fetch }).fetch(post(valid), flooded);
  assert.equal(response.status, 429);
  assert.deepEqual(await response.json(), { error: "rate" });
  assert.deepEqual(keys, ["all"]);
  assert.equal(fake.calls.length, 0);
});

test("oversized requests are refused before their body is read", async () => {
  const fake = fakeFetch();
  const request = post(valid, { headers: { "content-length": String(128 * 1024 + 1) } });
  const response = await createHandler({ fetch: fake.fetch }).fetch(request, env);
  assert.equal(response.status, 413);
  assert.equal(request.bodyUsed, false);
  assert.equal(fake.calls.length, 0);
});

test("only extension pages may call it", async () => {
  const handler = createHandler({ fetch: fakeFetch().fetch });
  const preflight = origin => new Request("https://feedback.example.test/", { method: "OPTIONS", headers: { origin, "access-control-request-method": "POST" } });
  const allowed = await handler.fetch(preflight(EXTENSION), env);
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get("access-control-allow-origin"), EXTENSION);
  assert.match(allowed.headers.get("access-control-allow-methods"), /POST/);
  const firefox = await handler.fetch(preflight("moz-extension://0f1e2d3c-4b5a-6978-8a9b-acbdcedf0f1e"), env);
  assert.equal(firefox.status, 204);
  for (const origin of ["https://evil.example", "chrome-extension://short", "null"]) {
    assert.equal((await handler.fetch(preflight(origin), env)).status, 403, origin);
    assert.equal((await handler.fetch(post(valid, { origin }), env)).status, 403, origin);
  }
});

test("malformed, empty or oversized messages are refused", async () => {
  const fake = fakeFetch();
  const handler = createHandler({ fetch: fake.fetch });
  const cases = [
    ["not json", 400],
    [{ ...valid, description: "   " }, 400],
    [{ ...valid, kind: "spam" }, 400],
    [{ ...valid, kind: "constructor" }, 400],
    [{ ...valid, kind: "toString" }, 400],
    [{ ...valid, kind: "__proto__" }, 400],
    [{ ...valid, kind: ["bug"] }, 400],
    [{ ...valid, email: "no-address" }, 400],
    [{ ...valid, email: "a@b.test\r\nBcc: x@y.test" }, 400],
    [{ ...valid, description: "x".repeat(5001) }, 413],
    [{ ...valid, steps: "x".repeat(3001) }, 413],
    [{ ...valid, log: "x".repeat(24001) }, 413],
  ];
  for (const [body, status] of cases) assert.equal((await handler.fetch(post(body), env)).status, status, JSON.stringify(body).slice(0, 60));
  assert.equal((await handler.fetch(new Request("https://feedback.example.test/", { headers: { origin: EXTENSION } }), env)).status, 405);
  assert.equal(fake.calls.length, 0);
});

test("a Graph failure is reported without details", async () => {
  const fake = fakeFetch({ graphStatus: 500 });
  const response = await createHandler({ fetch: fake.fetch }).fetch(post(valid), env);
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "send" });
});

test("a Graph failure logs only its status for the operator", async () => {
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args.join(" "));
  try {
    await createHandler({ fetch: fakeFetch({ graphStatus: 500 }).fetch }).fetch(post(valid), env);
  } finally { console.error = original; }
  assert.equal(logged.length, 1);
  assert.match(logged[0], /status 500/);
  assert.doesNotMatch(logged[0], new RegExp([env.MAIL_SENDER, env.FEEDBACK_TO, valid.description].join("|")));
});
