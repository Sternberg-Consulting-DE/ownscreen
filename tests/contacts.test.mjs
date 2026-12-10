import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac, createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";

const secret = "contacts-fixture-secret-not-production";
const alice = "alice@sternberg-consulting.com", bob = "bob@sternberg-consulting.com";
let directory, child, base, port;
function cookie(email) {
  const payload = Buffer.from(JSON.stringify({ email, name: "Microsoft profile name", exp: Date.now() + 3600000 })).toString("base64url");
  return `screenrecorder_session=${payload}.${createHmac("sha256", secret).update(payload).digest("base64url")}`;
}
const json = (value, method = "POST") => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) });
async function api(path, options = {}, email = alice) {
  return fetch(base + path, { ...options, headers: { ...(email ? { cookie: cookie(email) } : {}), ...(options.method ? { origin: base } : {}), ...options.headers } });
}
async function parsed(response, status) {
  assert.equal(response.status, status, await response.clone().text());
  return response.json();
}
async function start() {
  child = spawn(process.execPath, ["companion/server.mjs", "--port", String(port)], {
    cwd: resolve("."),
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME,
      PUBLIC_APP_URL: base, RECORDINGS_DIR: join(directory, "data"), AUTH_ENABLED: "1",
      MICROSOFT_TENANT_ID: "00000000-0000-4000-8000-000000000001",
      MICROSOFT_CLIENT_ID: "00000000-0000-4000-8000-000000000002",
      MICROSOFT_CLIENT_SECRET: "fixture-only", AUTH_COOKIE_SECRET: secret, DISK_RESERVE_GB: "0",
    }, stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise((resolve, reject) => {
    let output = "", errors = "";
    child.stdout.on("data", (chunk) => { output += chunk; if (output.includes("Screen Recorder running")) resolve(); });
    child.stderr.on("data", (chunk) => { errors += chunk; });
    child.once("exit", (code) => reject(new Error(`Server exited ${code}: ${errors}`)));
  });
}
async function stop() {
  if (!child) return;
  const exited = once(child, "exit"); child.kill(); await exited; child = null;
}
before(async () => {
  directory = await mkdtemp(join(tmpdir(), "screenrec-contacts-"));
  const socket = createServer(); socket.listen(0, "127.0.0.1"); await once(socket, "listening");
  port = socket.address().port; await new Promise((resolve) => socket.close(resolve));
  base = `http://127.0.0.1:${port}`; await start();
});
after(async () => { await stop(); await rm(directory, { recursive: true, force: true }); });

test("contacts require authentication and are isolated by their owner", async () => {
  assert.equal((await api("/api/contacts", {}, null)).status, 401);
  assert.equal((await api("/api/contacts", json({ name: "Unauthenticated", email: "no@example.com" }), null)).status, 401);
  const created = await parsed(await api("/api/contacts", json({ name: "  Dr. Müller  ", email: "  BOB@STERNBERG-CONSULTING.COM " })), 201);
  assert.equal(created.contact.name, "Dr. Müller"); assert.equal(created.contact.email, bob);
  const aliceList = await parsed(await api("/api/contacts"), 200);
  assert.deepEqual(aliceList.contacts, [created.contact]);
  assert.deepEqual((await parsed(await api("/api/contacts", {}, bob), 200)).contacts, []);
  assert.equal((await api(`/api/contacts/${created.contact.id}`, json({ name: "Stolen", email: "stolen@example.com" }, "PATCH"), bob)).status, 404);
  assert.equal((await api(`/api/contacts/${created.contact.id}`, { method: "DELETE" }, bob)).status, 404);
  assert.equal((await api("/api/contacts", {}, "outsider@example.com")).status, 401);
  const files = await readdir(join(directory, "data", ".metadata", "contacts"));
  assert.deepEqual(files, [createHash("sha256").update(alice).digest("hex") + ".json"]);
  assert.equal((await api("/.metadata/contacts/" + files[0])).status, 404);
});

test("saved custom names merge into the owner's sharing directory without granting access", async () => {
  await parsed(await api("/api/auth/session", {}, bob), 200);
  const external = await parsed(await api("/api/contacts", json({ name: "Walid", email: "walid@example.com" })), 201);
  const directory = await parsed(await api("/api/users"), 200);
  assert.equal(directory.users.find((person) => person.email === bob).name, "Dr. Müller");
  assert.equal(directory.users.find((person) => person.email === bob).canSelect, true);
  assert.equal(directory.users.find((person) => person.email === external.contact.email).canSelect, false);
  assert.equal(directory.users.find((person) => person.email === external.contact.email).external, true, "External people need email delivery before they can be selected");
  const bobsDirectory = await parsed(await api("/api/users", {}, bob), 200);
  assert.equal(bobsDirectory.users.find((person) => person.email === bob).name, "Microsoft profile name");
  assert.ok(!bobsDirectory.users.some((person) => person.email === external.contact.email));
  assert.deepEqual((await parsed(await api("/api/recordings"), 200)).recordings, []);
});

test("contact validation and concurrent duplicate writes preserve one canonical address", async () => {
  for (const value of [
    { name: "", email: "valid@example.com" },
    { name: "x".repeat(161), email: "valid@example.com" },
    { name: "A\nB", email: "valid@example.com" },
    { name: "Invalid", email: "not-an-email" },
    { name: "Invalid", email: "name@example.com\nHeader: value" },
  ]) assert.equal((await api("/api/contacts", json(value))).status, 400);
  const duplicates = await Promise.all([
    api("/api/contacts", json({ name: "First", email: "UNIQUE@EXAMPLE.COM" })),
    api("/api/contacts", json({ name: "Second", email: "unique@example.com" })),
  ]);
  assert.deepEqual(duplicates.map((response) => response.status).sort(), [201, 409]);
  const list = (await parsed(await api("/api/contacts"), 200)).contacts;
  assert.equal(list.filter((contact) => contact.email === "unique@example.com").length, 1);
  const target = list.find((contact) => contact.email === bob);
  assert.equal((await api(`/api/contacts/${target.id}`, json({ name: "Duplicate edit", email: "unique@example.com" }, "PATCH"))).status, 409);
  assert.equal((await parsed(await api("/api/contacts"), 200)).contacts.find((contact) => contact.id === target.id).name, "Dr. Müller");
});

test("editing and deletion persist across restart and retain independent address books", async () => {
  const list = (await parsed(await api("/api/contacts"), 200)).contacts;
  const target = list.find((contact) => contact.email === bob);
  const changed = await parsed(await api(`/api/contacts/${target.id}`, json({ name: "Dr. Walid Munief", email: "walid@sternberg-consulting.com" }, "PATCH")), 200);
  assert.equal(changed.contact.id, target.id);
  await stop(); await start();
  assert.ok((await parsed(await api("/api/contacts"), 200)).contacts.some((contact) => contact.id === target.id && contact.name === "Dr. Walid Munief"));
  await parsed(await api(`/api/contacts/${target.id}`, { method: "DELETE" }), 200);
  await stop(); await start();
  assert.ok(!(await parsed(await api("/api/contacts"), 200)).contacts.some((contact) => contact.id === target.id));
  assert.equal((await api(`/api/contacts/${target.id}`, { method: "DELETE" })).status, 404);
  assert.deepEqual((await parsed(await api("/api/contacts", {}, bob), 200)).contacts, []);
  const file = join(directory, "data", ".metadata", "contacts", createHash("sha256").update(alice).digest("hex") + ".json");
  const persisted = JSON.parse(await readFile(file, "utf8"));
  assert.equal(persisted.ownerEmail, alice);
});
