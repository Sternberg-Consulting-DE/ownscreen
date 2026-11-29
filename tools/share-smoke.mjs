// Verify a deployed recorder with synthetic media and short-lived test identities.
// Creates and removes only this run's own upload, recording, share and temp files.
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

const [base, mediaRoot, expectedCommit, reportPath] = process.argv.slice(2);
assert.ok(base && mediaRoot && expectedCommit && reportPath);
const env = Object.fromEntries(
  (await readFile("/etc/screenrecorder/screenrecorder.env", "utf8"))
    .split("\n")
    .filter((line) => /^[A-Z_]+=/.test(line))
    .map((line) => {
      const index = line.indexOf("=");
      return [line.slice(0, index), line.slice(index + 1).replace(/^(["'])(.*)\1$/, "$2")];
    }),
);
const suffix = randomBytes(6).toString("hex");
const domain = env.AUTH_ALLOWED_DOMAIN || "sternberg-consulting.com";
const owner = `sharing-qa-${suffix}@${domain}`;
const recipient = `sharing-reader-${suffix}@${domain}`;
const other = `sharing-denied-${suffix}@${domain}`;
const cookie = (email) => {
  const data = Buffer.from(JSON.stringify({ email, name: "Sharing verification", exp: Date.now() + 600000 })).toString("base64url");
  return `screenrecorder_session=${data}.${createHmac("sha256", env.AUTH_COOKIE_SECRET).update(data).digest("base64url")}`;
};
const request = (path, options = {}, email = owner) => fetch(new URL(path, base), {
  ...options,
  redirect: "manual",
  signal: AbortSignal.timeout(30000),
  headers: {
    ...(email ? { cookie: cookie(email) } : {}),
    ...(options.method ? { origin: new URL(base).origin } : {}),
    ...options.headers,
  },
});
const json = (value) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) });
const checked = async (response, status) => {
  assert.equal(response.status, status, `Expected ${status}, received ${response.status}: ${(await response.clone().text()).slice(0, 300)}`);
  return response;
};
const asJSON = async (response, status) => (await checked(response, status)).json();
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const temp = await mkdtemp(join(mediaRoot, ".sharing-qa-"));
const report = { time: new Date().toISOString(), base, commit: expectedCommit, checks: [] };
let uploadId, recording;
try {
  assert.equal((await asJSON(await request("/api/version", {}, null), 200)).commit, expectedCommit);
  const html = await (await checked(await request("/"), 200)).text();
  assert.ok(html.indexOf('id="resultShareButton"') < html.indexOf('id="recordedVideo"'));
  report.checks.push("Expected release and visible Share toolbar served");
  const fixture = join(temp, "fixture.webm");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=24", "-f", "lavfi", "-i", "sine=frequency=440", "-t", "2", "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-threads", "2", "-c:a", "libopus", fixture], { timeout: 45000 });
  const video = await readFile(fixture);
  const session = await asJSON(await request("/api/uploads", json({ name: "Synthetic sharing verification", extension: "webm", bytes: video.length })), 201);
  uploadId = session.id;
  await asJSON(await request(`/api/uploads/${uploadId}/parts/0`, { method: "PUT", body: video }), 200);
  recording = await asJSON(await request(`/api/uploads/${uploadId}/complete`, { method: "POST" }), 201);
  assert.equal(recording.shareUrl, null);
  const publicShare = await asJSON(await request(`/api/recordings/${recording.filename}/share`, json({ access: "anyone", replace: true, includeTranscript: false })), 201);
  const publicPath = new URL(publicShare.shareUrl).pathname;
  await checked(await request(publicPath, {}, null), 200);
  const sharedVideo = Buffer.from(await (await checked(await request(publicPath + "/media", {}, null), 200)).arrayBuffer());
  assert.equal(digest(video), digest(sharedVideo));
  report.checks.push("Upload, save and public link return the complete original video");
  const restricted = await asJSON(await request(`/api/recordings/${recording.filename}/share`, json({ access: "selected", recipients: [recipient], replace: true, includeTranscript: false })), 201);
  const restrictedPath = new URL(restricted.shareUrl).pathname;
  await checked(await request(publicPath, {}, null), 404);
  const login = await checked(await request(restrictedPath, {}, null), 302);
  assert.ok(login.headers.get("location").startsWith("/login?returnTo="));
  await checked(await request(restrictedPath + "/media", {}, null), 401);
  await checked(await request(restrictedPath, {}, other), 403);
  await checked(await request(restrictedPath + "/media", {}, other), 403);
  await checked(await request(restrictedPath + "/transcript.docx", {}, other), 403);
  await checked(await request(restrictedPath + "/unlock", json({ password: "irrelevant" }), other), 403);
  await checked(await request(restrictedPath, {}, recipient), 200);
  const range = await checked(await request(restrictedPath + "/media", { headers: { Range: "bytes=0-63" } }, recipient), 206);
  assert.equal((await range.arrayBuffer()).byteLength, 64);
  await checked(await request(restrictedPath), 200);
  const settings = await asJSON(await request(`/api/recordings/${recording.filename}/share`), 200);
  assert.equal(settings.share.access, "selected");
  assert.deepEqual(settings.share.recipients, [recipient]);
  report.checks.push("Selected recipient and owner can watch; anonymous and other accounts are denied on every tested route");
  await asJSON(await request(`/api/recordings/${recording.filename}/share`, { method: "DELETE" }), 200);
  await checked(await request(restrictedPath, {}, recipient), 404);
  report.checks.push("Updated permissions invalidate the old public link; Stop sharing revokes the restricted link");
  report.status = "passed";
} finally {
  if (recording) await asJSON(await request(`/api/recordings/${recording.filename}`, { method: "DELETE" }), 200);
  if (uploadId) await asJSON(await request(`/api/uploads/${uploadId}`, { method: "DELETE" }), 200);
  await rm(temp, { recursive: true, force: true });
  report.syntheticFilesRemoved = true;
  await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
}
console.log(JSON.stringify(report, null, 2));
