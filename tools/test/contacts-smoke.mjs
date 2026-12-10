// Synthetic acceptance checks; no messages are sent and no real contacts are edited.
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { readFile, writeFile, rm, access } from "node:fs/promises";
import { join } from "node:path";

const [base, mediaRoot, expectedCommit, reportPath] = process.argv.slice(2);
assert.ok(base && mediaRoot && expectedCommit && reportPath);
const env = Object.fromEntries((await readFile("/etc/screenrecorder/screenrecorder.env", "utf8"))
  .split("\n").filter(line => /^[A-Z_]+=/.test(line)).map(line => {
    const at = line.indexOf("=");
    return [line.slice(0, at), line.slice(at + 1).replace(/^(["'])(.*)\1$/, "$2")];
  }));
const suffix = randomBytes(12).toString("hex");
const domain = env.AUTH_ALLOWED_DOMAIN || "sternberg-consulting.com";
const owner = `contacts-qa-${suffix}@${domain}`;
const other = `contacts-other-${suffix}@${domain}`;
const hash = value => createHash("sha256").update(value).digest("hex");
const bookPath = join(mediaRoot, ".metadata", "contacts", hash(owner) + ".json");
assert.equal(await access(bookPath).then(() => true, () => false), false);
const cookie = email => {
  const value = Buffer.from(JSON.stringify({ email, name: "Contact verification", exp: Date.now() + 600000 })).toString("base64url");
  return `screenrecorder_session=${value}.${createHmac("sha256", env.AUTH_COOKIE_SECRET).update(value).digest("base64url")}`;
};
const request = (path, options = {}, email = owner) => fetch(new URL(path, base), {
  ...options, redirect: "manual", signal: AbortSignal.timeout(30000),
  headers: { ...(email ? { cookie: cookie(email) } : {}), ...(options.method ? { origin: new URL(base).origin } : {}), ...options.headers },
});
const json = (value, method = "POST") => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) });
const checked = async (response, expected) => {
  assert.equal(response.status, expected, `Expected ${expected}; received ${response.status}: ${(await response.clone().text()).slice(0, 300)}`);
  return response;
};
const asJSON = async (response, expected) => (await checked(response, expected)).json();
const report = { time: new Date().toISOString(), base, commit: expectedCommit, checks: [] };
let contact;
try {
  assert.equal((await asJSON(await request("/api/version", {}, null), 200)).commit, expectedCommit);
  const html = await (await checked(await request("/"), 200)).text();
  assert.ok(html.includes('id="settingsButton"') && html.includes("extension-import.js"));
  const importer = await (await checked(await request("/extension-import.js"), 200)).text();
  assert.ok(importer.includes("sternberg-recorder-extension") && importer.includes("IMPORT_DONE"));
  report.checks.push("Expected release, Settings button and extension importer served");
  await checked(await request("/api/contacts", {}, null), 401);
  await checked(await request("/downloads/screenrecorder-chrome.zip", {}, null), 302);
  const download = await checked(await request("/downloads/screenrecorder-chrome.zip"), 200);
  assert.ok(download.headers.get("content-disposition").includes("ScreenRecorder-Chrome.zip"));
  const bytes = Buffer.from(await download.arrayBuffer());
  const expectedPackage = JSON.parse(await readFile(new URL("../../artifacts/extension-package.json", import.meta.url), "utf8"));
  assert.equal(hash(bytes), expectedPackage.sha256);
  assert.equal(bytes.subarray(0, 2).toString(), "PK");
  report.extensionPackage = { version: expectedPackage.version, bytes: bytes.length, sha256: hash(bytes) };
  report.checks.push("Extension ZIP requires sign-in and matches the verified release package byte for byte");
  ({ contact } = await asJSON(await request("/api/contacts", json({ name: "Kontaktprüfung " + suffix, email: `contact-${suffix}@${domain}` })), 201));
  const saved = await asJSON(await request("/api/contacts"), 200);
  assert.ok(saved.contacts.some(item => item.id === contact.id && item.name === contact.name));
  assert.deepEqual((await asJSON(await request("/api/contacts", {}, other), 200)).contacts, []);
  const changed = await asJSON(await request(`/api/contacts/${contact.id}`, json({ name: "Gespeicherter Name " + suffix, email: contact.email }, "PATCH")), 200);
  const diskBook = JSON.parse(await readFile(bookPath, "utf8"));
  assert.ok(diskBook.contacts.some(item => item.id === contact.id && item.name === changed.contact.name));
  report.checks.push("Contact creation, read-back and edited Unicode name persisted on disk; another account cannot read the address book");
  report.status = "passed";
} finally {
  if (contact) await asJSON(await request(`/api/contacts/${contact.id}`, { method: "DELETE" }), 200);
  const remaining = await asJSON(await request("/api/contacts"), 200);
  if (remaining.contacts.length === 0) await rm(bookPath, { force: true });
  report.syntheticContactRemoved = true;
  await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
}
console.log(JSON.stringify(report, null, 2));
