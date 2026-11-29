// Synthetic deployment checks. Provider text is injected only into this run's own fixture.
// No transcription-provider requests or user-media uploads are made.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  readFile,
  writeFile,
  mkdtemp,
  rm,
  stat,
  chown,
} from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
const [base, mediaRoot, expectedCommit] = process.argv.slice(2);
assert.ok(base && mediaRoot && expectedCommit);
const env = Object.fromEntries(
  (await readFile("/etc/screenrecorder/screenrecorder.env", "utf8"))
    .split("\n")
    .filter((x) => /^[A-Z_]+=/.test(x))
    .map((x) => {
      const at = x.indexOf("=");
      return [x.slice(0, at), x.slice(at + 1).replace(/^(["'])(.*)\1$/, "$2")];
    }),
);
const user = `release-qa@${env.AUTH_ALLOWED_DOMAIN || "sternberg-consulting.com"}`;
const cookie = (email) => {
  const data = Buffer.from(
    JSON.stringify({
      email,
      name: "Synthetic deployment QA",
      exp: Date.now() + 600000,
    }),
  ).toString("base64url");
  return `screenrecorder_session=${data}.${createHmac("sha256", env.AUTH_COOKIE_SECRET).update(data).digest("base64url")}`;
};
const request = (path, options = {}, auth = true) =>
  fetch(new URL(path, base), {
    ...options,
    redirect: "manual",
    headers: {
      ...(auth ? { cookie: cookie(user) } : {}),
      ...(options.method ? { origin: env.PUBLIC_APP_URL } : {}),
      ...options.headers,
    },
  });
const json = (data) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(data),
});
const requireJson = async (r, status) => {
  assert.equal(r.status, status, await r.clone().text());
  return r.json();
};
const temporary = await mkdtemp(join(tmpdir(), "screenrec-smoke-"));
const fixtures = [];
const checks = [];
try {
  assert.equal(
    (await (await request("/api/version", {}, false)).json()).commit,
    expectedCommit,
  );
  assert.equal((await request("/", {}, false)).status, 302);
  assert.equal((await request("/api/recordings", {}, false)).status, 401);
  for (const path of [
    "/server.mjs",
    "/package.json",
    "/.metadata/legacy-links.json",
  ])
    assert.equal((await request(path)).status, 404);
  const login = await request("/login", {}, false);
  assert.equal(login.status, 302);
  assert.ok(
    login.headers
      .get("location")
      .startsWith("https://login.microsoftonline.com/"),
  );
  checks.push("commit, login redirect, authentication and asset allowlist");
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=s=320x240:r=24",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440",
    "-t",
    "2",
    "-c:v",
    "libvpx-vp9",
    "-threads",
    "2",
    "-c:a",
    "libopus",
    join(temporary, "fixture.webm"),
  ]);
  const video = await readFile(join(temporary, "fixture.webm"));
  assert.equal(
    (
      await request("/api/recordings", {
        method: "POST",
        body: "invalid media",
      })
    ).status,
    415,
  );
  const session = await requireJson(
    await request(
      "/api/uploads",
      json({
        name: "Synthetic release QA",
        extension: "webm",
        bytes: video.length,
      }),
    ),
    201,
  );
  await requireJson(
    await request(`/api/uploads/${session.id}/parts/0`, {
      method: "PUT",
      body: video,
    }),
    200,
  );
  await requireJson(
    await request(`/api/uploads/${session.id}/parts/0`, {
      method: "PUT",
      body: video,
    }),
    200,
  );
  const saved = await requireJson(
    await request(`/api/uploads/${session.id}/complete`, { method: "POST" }),
    201,
  );
  fixtures.push(saved.filename);
  assert.equal(saved.shareUrl, null);
  assert.equal((await request("/" + saved.filename, {}, false)).status, 404);
  const privatePath = `/api/recordings/${saved.filename}/media`;
  assert.equal((await request(privatePath, {}, false)).status, 401);
  assert.equal(
    (
      await request(privatePath, {
        headers: { cookie: cookie(`other@${env.AUTH_ALLOWED_DOMAIN}`) },
      })
    ).status,
    404,
  );
  const playback = await request(privatePath, {
    headers: { Range: "bytes=0-63" },
  });
  assert.equal(playback.status, 206);
  assert.equal((await playback.arrayBuffer()).byteLength, 64);
  checks.push(
    "validated upload, retry, private defaults, cross-user isolation and partial playback",
  );
  const share = await requireJson(
    await request(
      `/api/recordings/${saved.filename}/share`,
      json({ password: "synthetic-fixture-password", includeTranscript: true }),
    ),
    201,
  );
  const publicPath = new URL(share.shareUrl).pathname;
  assert.equal((await request(publicPath + "/media", {}, false)).status, 401);
  const unlock = await request(
    publicPath + "/unlock",
    json({ password: "synthetic-fixture-password" }),
    false,
  );
  assert.equal(unlock.status, 200);
  const grant = unlock.headers.get("set-cookie").split(";")[0];
  assert.equal(
    (
      await request(
        publicPath + "/media",
        { headers: { cookie: grant, Range: "bytes=1-63" } },
        false,
      )
    ).status,
    206,
  );
  const metadataPath = join(mediaRoot, ".metadata", saved.filename + ".json");
  const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
  metadata.transcript = {
    version: 2,
    status: "ready",
    createdAt: new Date().toISOString(),
    model: "mocked QA fixture",
  };
  await writeFile(
    join(mediaRoot, ".metadata", saved.filename + ".transcript.json"),
    JSON.stringify({
      version: 2,
      text: "Synthetic deployment verification.",
      segments: [
        { start: 0, end: 1, text: "Synthetic deployment verification." },
      ],
    }),
    { mode: 0o600 },
  );
  const identity = await stat(metadataPath);
  await chown(
    join(mediaRoot, ".metadata", saved.filename + ".transcript.json"),
    identity.uid,
    identity.gid,
  );
  await writeFile(metadataPath, JSON.stringify(metadata), { mode: 0o600 });
  for (const format of ["json", "md", "srt", "vtt", "docx"]) {
    const r = await request(
      `/api/recordings/${saved.filename}/transcript.${format}`,
    );
    assert.equal(r.status, 200);
    const bytes = Buffer.from(await r.arrayBuffer());
    if (format === "docx") assert.equal(bytes.subarray(0, 2).toString(), "PK");
    if (format === "vtt") assert.ok(bytes.toString().startsWith("WEBVTT"));
    assert.equal(
      (await request(`${publicPath}/transcript.${format}`, {}, false)).status,
      401,
    );
    assert.equal(
      (
        await request(
          `${publicPath}/transcript.${format}`,
          { headers: { cookie: grant } },
          false,
        )
      ).status,
      200,
    );
  }
  await requireJson(
    await request(`/api/recordings/${saved.filename}/share`, {
      method: "DELETE",
    }),
    200,
  );
  assert.equal(
    (
      await request(
        publicPath + "/media",
        { headers: { cookie: grant } },
        false,
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await request(
        publicPath + "/transcript.docx",
        { headers: { cookie: grant } },
        false,
      )
    ).status,
    404,
  );
  checks.push(
    "password shares, revocation, transcript permissions and Word/subtitle exports with mocked text",
  );
  let job = await requireJson(
    await request(
      `/api/recordings/${saved.filename}/edits`,
      json({
        start: 0,
        end: 1,
        cuts: [{ start: 0.2, end: 0.4 }],
        redactions: [{ x: 0, y: 0, width: 1, height: 1, start: 0, end: 1 }],
      }),
    ),
    202,
  );
  for (let i = 0; i < 120; i++) {
    job = await requireJson(await request("/api/jobs/" + job.id), 200);
    if (["ready", "failed"].includes(job.status)) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.equal(job.status, "ready", job.error);
  fixtures.push(job.recording.filename);
  assert.ok(job.recording.duration > 0.6 && job.recording.duration < 1);
  const edited = await request(
    `/api/recordings/${job.recording.filename}/media`,
  );
  await writeFile(
    join(temporary, "edited.webm"),
    Buffer.from(await edited.arrayBuffer()),
  );
  const pixels = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-i",
    join(temporary, "edited.webm"),
    "-map",
    "0:v:0",
    "-frames:v",
    "1",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-",
  ]);
  assert.ok(pixels.reduce((n, x) => n + x, 0) / pixels.length < 5);
  assert.deepEqual(
    Buffer.from(await (await request(privatePath)).arrayBuffer()),
    video,
  );
  checks.push(
    "queued trim/cut/redaction, pixel verification and preserved original",
  );
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=black:s=320x240",
    "-frames:v",
    "1",
    join(temporary, "shot.png"),
  ]);
  const shot = await requireJson(
    await request("/api/screenshots", {
      method: "POST",
      headers: {
        "X-Recording-Extension": "png",
        "X-Recording-Name": "Synthetic QA screenshot",
      },
      body: await readFile(join(temporary, "shot.png")),
    }),
    201,
  );
  fixtures.push(shot.filename);
  assert.equal(shot.recording.mediaType, "image");
  assert.equal(
    (await request(`/api/recordings/${shot.filename}/media`)).status,
    200,
  );
  assert.equal(
    (await request(`/api/recordings/${shot.filename}/media`, {}, false)).status,
    401,
  );
  const legacy = JSON.parse(
    await readFile(join(mediaRoot, ".metadata", "legacy-links.json"), "utf8"),
  );
  for (const f of legacy.filenames)
    assert.equal(
      (await request("/" + f, { headers: { Range: "bytes=0-63" } }, false))
        .status,
      206,
    );
  checks.push(
    `private screenshots and ${legacy.filenames.length} preserved legacy links`,
  );
  console.log(
    JSON.stringify(
      {
        ok: true,
        commit: expectedCommit,
        base,
        checks,
        transcriptionProviderCalls: 0,
      },
      null,
      2,
    ),
  );
} finally {
  for (const f of fixtures)
    await request(`/api/recordings/${f}`, { method: "DELETE" });
  await rm(temporary, { recursive: true, force: true });
}
