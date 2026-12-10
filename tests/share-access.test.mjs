import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { MediaService, atomicJSON, HttpError, sendJson } from "../companion/lib/media-service.mjs";

const secret = "share-access-fixture-secret-not-production";
const alice = "alice@sternberg-consulting.com", bob = "bob@sternberg-consulting.com";
const klaus = "klaus@gmail.com", mallory = "mallory@example.com";
const media = Buffer.alloc(4096, 7);
let dir, server, base, service, outbox, count = 0;

// Test-only wrapper: the real server derives the viewer from the Microsoft session cookie.
function wrap(currentService) {
  return async (req, res) => {
    const url = new URL(req.url, base), viewer = req.headers["x-viewer"] || null;
    try {
      if (await currentService.publicRoute(req, res, url, viewer && { email: viewer, name: viewer })) return;
      if (viewer && (await currentService.route(req, res, url, viewer))) return;
      throw new HttpError(404, "Not found");
    } catch (error) {
      if (!res.headersSent) sendJson(res, error.status || 500, { error: error.message });
    }
  };
}
async function createService(root, mailer) {
  const created = new MediaService({ root, base, secret, secure: false, mailer });
  created.reserve = 0;
  await created.init();
  return created;
}
async function recording({ transcript = false } = {}) {
  const filename = `fixture-${++count}.webm`;
  await writeFile(join(dir, filename), media);
  const metadata = { version: 2, filename, ownerEmail: alice, createdAt: new Date().toISOString(), bytes: media.length, displayName: "Demo", mediaType: "video" };
  if (transcript) {
    metadata.transcript = { status: "ready" };
    await writeFile(join(dir, ".metadata", `${filename}.transcript.json`), JSON.stringify({ text: "Hello.", segments: [{ start: 0, end: 1, text: "Hello." }] }));
  }
  await atomicJSON(join(dir, ".metadata", `${filename}.json`), metadata);
  return service.readMeta(filename);
}
const share = async (m, data) => service.createShare(m, { replace: true, ...data }, alice);
const post = (path, value, headers = {}) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(value) });
const as = (email, extra = {}) => ({ headers: { "x-viewer": email, ...extra } });
const codeFrom = (message) => /\b(\d{6})\b/.exec(message.text)[1];
const cookieFrom = (response) => response.headers.get("set-cookie").split(";")[0];

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "screenrec-share-access-"));
  await mkdir(join(dir, ".metadata"), { recursive: true });
  server = createServer((req, res) => wrap(service)(req, res));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}`;
  outbox = [];
  service = await createService(dir, async (message) => { outbox.push(message); });
});
after(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

test("organization links open for any signed-in colleague and send everyone else to sign in", async () => {
  const shared = await share(await recording(), { access: "organization" });
  assert.equal(shared.access, "organization");
  assert.deepEqual(shared.recipients, []);
  const path = new URL(shared.shareUrl).pathname;
  const anonymous = await fetch(base + path, { redirect: "manual" });
  assert.equal(anonymous.status, 302);
  assert.equal(anonymous.headers.get("location"), `/login?returnTo=${encodeURIComponent(path)}`);
  assert.equal((await fetch(base + path + "/media")).status, 401);
  assert.equal((await fetch(base + path, as(bob))).status, 200);
  assert.equal((await fetch(base + path + "/media", as(bob, { range: "bytes=0-15" }))).status, 206);
});

test("external recipients open a selected share with a one-time email code bound to their address", async () => {
  outbox.length = 0;
  const m = await recording();
  const shared = await share(m, { access: "selected", recipients: [bob, " KLAUS@GMAIL.COM "] });
  assert.deepEqual([...shared.recipients].sort(), [bob, klaus]);
  const path = new URL(shared.shareUrl).pathname;

  const page = await fetch(base + path, { redirect: "manual" });
  assert.equal(page.status, 200, "Anonymous visitors see a sign-in choice instead of a hard redirect");
  const html = await page.text();
  assert.match(html, /\/login\?returnTo=/);
  assert.match(html, /id="codeRequestForm"/);
  assert.doesNotMatch(html, /\/media"/);

  // Identical answers for recipients and strangers, so the form does not reveal who has access.
  const stranger = await post(path + "/code", { email: mallory });
  const requested = await post(path + "/code", { email: klaus });
  assert.equal(stranger.status, 200);
  assert.equal(requested.status, 200);
  assert.deepEqual(await stranger.json(), await requested.json());
  assert.equal((await post(path + "/code", { email: bob })).status, 200);
  assert.deepEqual(outbox.map((message) => message.to), [klaus], "Only external recipients get codes; colleagues use Microsoft");
  const code = codeFrom(outbox[0]);
  assert.doesNotMatch(outbox[0].text, new RegExp(shared.shareUrl.split("/s/")[1]), "The code mail does not leak the share token");

  assert.equal((await post(path + "/verify", { email: mallory, code })).status, 401);
  assert.equal((await post(path + "/verify", { email: klaus, code: "000000" === code ? "111111" : "000000" })).status, 401);
  const verified = await post(path + "/verify", { email: klaus, code });
  assert.equal(verified.status, 200);
  const grant = cookieFrom(verified);
  assert.equal((await post(path + "/verify", { email: klaus, code })).status, 401, "Codes are single-use");

  assert.equal((await fetch(base + path, { headers: { cookie: grant } })).status, 200);
  assert.equal((await fetch(base + path + "/media", { headers: { cookie: grant, range: "bytes=0-15" } })).status, 206);

  const other = new URL((await share(await recording(), { access: "selected", recipients: [klaus] })).shareUrl).pathname;
  assert.equal((await fetch(base + other + "/media", { headers: { cookie: grant.replace(path.split("/")[2], other.split("/")[2]) } })).status, 401, "A grant only opens its own share");

  await service.revoke(m);
  assert.equal((await fetch(base + path + "/media", { headers: { cookie: grant } })).status, 404);
});

test("code requests and guesses are rate limited per share", async () => {
  outbox.length = 0;
  const path = new URL((await share(await recording(), { access: "selected", recipients: [klaus] })).shareUrl).pathname;
  await post(path + "/code", { email: klaus });
  const code = codeFrom(outbox.at(-1));
  for (let attempt = 0; attempt < 5; attempt++)
    assert.equal((await post(path + "/verify", { email: klaus, code: "99999" + attempt })).status, 401);
  assert.equal((await post(path + "/verify", { email: klaus, code })).status, 401, "Too many wrong guesses lock the code, with the same answer as any wrong code");
  for (let request = 0; request < 3; request++) await post(path + "/code", { email: klaus });
  assert.equal((await post(path + "/code", { email: klaus })).status, 429);
  assert.ok(outbox.length <= 4, "Repeated requests cannot flood the recipient's inbox");
});

test("removing an external recipient invalidates their earlier grant", async () => {
  outbox.length = 0;
  const m = await recording();
  const path = new URL((await share(m, { access: "selected", recipients: [klaus] })).shareUrl).pathname;
  await post(path + "/code", { email: klaus });
  const grant = cookieFrom(await post(path + "/verify", { email: klaus, code: codeFrom(outbox.at(-1)) }));
  const token = path.split("/")[2];
  const stored = JSON.parse(await readFile(join(dir, ".metadata", "shares", token + ".json"), "utf8"));
  stored.recipients = [bob];
  await atomicJSON(join(dir, ".metadata", "shares", token + ".json"), stored);
  assert.equal((await fetch(base + path + "/media", { headers: { cookie: grant } })).status, 401);
});

test("external recipients need configured email delivery", async () => {
  const root = join(dir, "no-mail");
  await mkdir(join(root, ".metadata"), { recursive: true });
  const withoutMail = await createService(root);
  await writeFile(join(root, "plain.webm"), media);
  await atomicJSON(join(root, ".metadata", "plain.webm.json"), { version: 2, filename: "plain.webm", ownerEmail: alice, createdAt: new Date().toISOString(), bytes: media.length });
  const m = await withoutMail.readMeta("plain.webm");
  await assert.rejects(
    () => withoutMail.createShare(m, { access: "selected", recipients: [klaus], replace: true }, alice),
    (error) => error.status === 400 && /email/i.test(error.message),
  );
  assert.equal((await withoutMail.createShare(m, { access: "selected", recipients: [bob], replace: true }, alice)).access, "selected");
  await assert.rejects(
    () => withoutMail.createShare(m, { access: "selected", recipients: [bob], notify: true, replace: true }, alice),
    (error) => error.status === 400 && /email/i.test(error.message),
  );
});

test("share settings tell the dialog whether email delivery is available", async () => {
  const m = await recording();
  const settings = await (await fetch(base + `/api/recordings/${m.filename}/share`, as(alice))).json();
  assert.equal(settings.mailConfigured, true);
});

test("invitations email each selected recipient the link only when asked", async () => {
  outbox.length = 0;
  const m = await recording();
  await share(m, { access: "selected", recipients: [bob, klaus] });
  assert.equal(outbox.length, 0, "No mail without notify");
  const shared = await share(m, { access: "selected", recipients: [bob, klaus], notify: true, message: "Bitte bis Freitag ansehen." });
  assert.equal(shared.notified, 2);
  assert.deepEqual(outbox.map((message) => message.to).sort(), [bob, klaus]);
  for (const message of outbox) {
    assert.ok(message.text.includes(shared.shareUrl));
    assert.ok(message.text.includes("Bitte bis Freitag ansehen."));
    assert.ok(message.subject.includes(alice));
    assert.equal(message.replyTo, alice);
  }
  assert.match(outbox.find((message) => message.to === klaus).text, /code/i, "External people learn they will get a code");
  await assert.rejects(() => share(m, { access: "anyone", notify: true }), (error) => error.status === 400);
  await assert.rejects(() => share(m, { access: "selected", recipients: [bob], notify: true, message: "x".repeat(1001) }), (error) => error.status === 400);
});

test("new recipients are saved as contacts for quick selection without overwriting names", async () => {
  await service.saveContact(alice, { name: "Klara Beraterin", email: "klara@gmail.com" });
  await share(await recording(), { access: "selected", recipients: ["klara@gmail.com", "petra@example.org", bob, alice] });
  const contacts = await service.contacts(alice);
  assert.equal(contacts.find((contact) => contact.email === "klara@gmail.com").name, "Klara Beraterin");
  assert.equal(contacts.find((contact) => contact.email === "petra@example.org").name, "petra@example.org");
  assert.ok(!contacts.some((contact) => contact.email === alice), "The owner is never saved as their own contact");
  const people = await service.users(alice);
  assert.equal(people.find((person) => person.email === "petra@example.org").canSelect, true);
  assert.equal(people.find((person) => person.email === "petra@example.org").external, true);
  assert.equal(people.find((person) => person.email === bob).external, false);
  assert.deepEqual(await service.contacts(bob), [], "Contacts stay with the person who shared");
});

test("blocked downloads keep playback but hide download links and transcript files", async () => {
  const open = await share(await recording({ transcript: true }), { access: "anyone" });
  const openPage = await (await fetch(open.shareUrl)).text();
  assert.match(openPage, /transcript\.docx/);
  assert.doesNotMatch(openPage, /nodownload/);

  const blocked = await share(await recording({ transcript: true }), { access: "anyone", blockDownload: true });
  assert.equal(blocked.blockDownload, true);
  const path = new URL(blocked.shareUrl).pathname;
  const page = await (await fetch(base + path)).text();
  assert.match(page, /controlsList="nodownload"/);
  assert.doesNotMatch(page, /transcript\.(docx|vtt)/);
  const playback = await fetch(base + path + "/media", { headers: { range: "bytes=0-15" } });
  assert.equal(playback.status, 206);
  assert.doesNotMatch(playback.headers.get("content-disposition") || "", /attachment/);
  for (const format of ["docx", "md", "json", "srt", "vtt"])
    assert.equal((await fetch(base + path + "/transcript." + format)).status, 404, format);
});

test("unknown access modes and invalid recipients still fail closed", async () => {
  const m = await recording();
  for (const data of [
    { access: "everyone" },
    { access: "selected", recipients: ["not-an-email"] },
    { access: "selected", recipients: Array.from({ length: 51 }, (_, index) => `p${index}@example.com`) },
    { access: "organization", blockDownload: "yes" },
  ])
    await assert.rejects(() => share(m, data), (error) => error.status === 400, JSON.stringify(data).slice(0, 60));
});

test("the Graph mailer sends plain text from the configured mailbox with a reply-to address", async () => {
  const { createGraphMailer } = await import("../companion/lib/mailer.mjs");
  const calls = [], scopes = [];
  const msal = { acquireTokenByClientCredential: async (request) => { scopes.push(request.scopes); return { accessToken: "fixture-token" }; } };
  const fetchImpl = async (url, options) => { calls.push({ url, options }); return { ok: true, status: 202 }; };
  const send = createGraphMailer({ msal, sender: "noreply@sternberg-consulting.com", fetchImpl });
  await send({ to: klaus, replyTo: alice, subject: "Hello", text: "Body" });
  assert.deepEqual(scopes, [["https://graph.microsoft.com/.default"]]);
  assert.equal(calls[0].url, "https://graph.microsoft.com/v1.0/users/noreply%40sternberg-consulting.com/sendMail");
  assert.equal(calls[0].options.headers.Authorization, "Bearer fixture-token");
  const { message, saveToSentItems } = JSON.parse(calls[0].options.body);
  assert.equal(saveToSentItems, false);
  assert.deepEqual(message.body, { contentType: "Text", content: "Body" });
  assert.deepEqual(message.toRecipients, [{ emailAddress: { address: klaus } }]);
  assert.deepEqual(message.replyTo, [{ emailAddress: { address: alice } }]);
  const failing = createGraphMailer({ msal, sender: "noreply@sternberg-consulting.com", fetchImpl: async () => ({ ok: false, status: 403 }) });
  await assert.rejects(() => failing({ to: klaus, subject: "x", text: "y" }), /403/);
});

test("an email grant cannot stand in for the share password", async () => {
  outbox.length = 0;
  const path = new URL((await share(await recording(), { access: "selected", recipients: [klaus], password: "selected-password" })).shareUrl).pathname;
  const token = path.split("/")[2];
  await post(path + "/code", { email: klaus });
  const guest = cookieFrom(await post(path + "/verify", { email: klaus, code: codeFrom(outbox.at(-1)) }));
  const value = guest.split("=").slice(1).join("=");
  const forged = `${guest}; share_${token}=${value}`;
  assert.equal((await fetch(base + path + "/media", { headers: { cookie: forged, range: "bytes=0-15" } })).status, 401, "A renamed email grant is not a password grant");
  assert.match(await (await fetch(base + path, { headers: { cookie: forged } })).text(), /id="unlockForm"/);
  const unlocked = await post(path + "/unlock", { password: "selected-password" }, { cookie: guest });
  assert.equal(unlocked.status, 200);
  assert.equal((await fetch(base + path + "/media", { headers: { cookie: `${guest}; ${cookieFrom(unlocked)}`, range: "bytes=0-15" } })).status, 206);
});

test("code requests answer before the email is sent, so timing does not reveal recipients", async () => {
  let release;
  const slow = new Promise((resolve) => { release = resolve; });
  const sent = [];
  const root = join(dir, "slow-mail");
  await mkdir(join(root, ".metadata"), { recursive: true });
  const previous = service;
  service = await createService(root, async (message) => { await slow; sent.push(message); });
  try {
    await writeFile(join(root, "slow.webm"), media);
    await atomicJSON(join(root, ".metadata", "slow.webm.json"), { version: 2, filename: "slow.webm", ownerEmail: alice, createdAt: new Date().toISOString(), bytes: media.length });
    const shared = await service.createShare(await service.readMeta("slow.webm"), { access: "selected", recipients: [klaus], replace: true }, alice);
    const path = new URL(shared.shareUrl).pathname;
    const answered = await Promise.race([post(path + "/code", { email: klaus }).then((r) => r.status), new Promise((resolve) => setTimeout(() => resolve("waited for mail"), 1000))]);
    assert.equal(answered, 200);
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(sent.map((message) => message.to), [klaus]);
  } finally {
    release();
    service = previous;
  }
});

test("someone signed in with a different work account still gets the email code option", async () => {
  outbox.length = 0;
  const path = new URL((await share(await recording(), { access: "selected", recipients: [klaus] })).shareUrl).pathname;
  const page = await fetch(base + path, as("carol@sternberg-consulting.com"));
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /id="codeRequestForm"/);
  assert.match(html, /carol@sternberg-consulting\.com/, "The page says which account has no access");
  assert.equal((await fetch(base + path + "/media", as("carol@sternberg-consulting.com"))).status, 403);
  await post(path + "/code", { email: klaus });
  const grant = cookieFrom(await post(path + "/verify", { email: klaus, code: codeFrom(outbox.at(-1)) }));
  assert.equal((await fetch(base + path + "/media", as("carol@sternberg-consulting.com", { cookie: grant, range: "bytes=0-15" }))).status, 206);
});
