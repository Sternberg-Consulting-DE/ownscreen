import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  writeFile,
  mkdir,
  readdir,
  rm,
  utimes,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { createServer, get as httpGet } from "node:http";
import { once } from "node:events";
let dir,
  base,
  child,
  video,
  image,
  webpImage,
  provider,
  providerCalls = 0,
  providerFail = false;
const secret = "regression-fixture-secret-not-production";
function cookie(email = "alice@sternberg-consulting.com") {
  const x = Buffer.from(
    JSON.stringify({ email, name: "Fixture", exp: Date.now() + 3600000 }),
  ).toString("base64url");
  return `screenrecorder_session=${x}.${createHmac("sha256", secret).update(x).digest("base64url")}`;
}
async function api(path, options = {}) {
  return fetch(base + path, {
    ...options,
    headers: {
      cookie: cookie(),
      ...(options.method ? { origin: base } : {}),
      ...options.headers,
    },
  });
}
async function upload(bytes = video, extension = "webm") {
  const r = await api("/api/recordings", {
    method: "POST",
    headers: {
      "content-type": "video/webm",
      "x-recording-name": "fixture",
      "x-recording-extension": extension,
    },
    body: bytes,
  });
  assert.equal(r.status, 201, await r.clone().text());
  return r.json();
}
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "screenrec-tests-"));
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=white:s=320x240:r=24",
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
    join(dir, "fixture.webm"),
  ]);
  video = await readFile(join(dir, "fixture.webm"));
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=white:s=320x240",
    "-frames:v",
    "1",
    join(dir, "fixture.png"),
  ]);
  image = await readFile(join(dir, "fixture.png"));
  // A real 16×16 Chrome canvas export; no optional FFmpeg WebP encoder needed.
  webpImage = Buffer.from("UklGRv4BAABXRUJQVlA4WAoAAAAgAAAADwAADwAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZWUDhMDwAAAC8PwAMABxD9j/4HIqL/AQA=", "base64");
  provider = createServer(async (req, res) => {
    for await (const c of req) {
    }
    providerCalls++;
    if (providerFail) {
      res.writeHead(503);
      res.end("Fixture failure");
      return;
    }
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        metadata: { duration: 2 },
        results: {
          channels: [
            {
              alternatives: [
                {
                  transcript: "Hello client demo.",
                  words: [
                    {
                      word: "Hello",
                      punctuated_word: "Hello",
                      start: 0,
                      end: 0.5,
                    },
                    { word: "client", start: 0.5, end: 1 },
                    {
                      word: "demo",
                      punctuated_word: "demo.",
                      start: 1,
                      end: 2,
                    },
                  ],
                },
              ],
            },
          ],
        },
      }),
    );
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((r) => socket.close(r));
  base = `http://127.0.0.1:${port}`;
  await mkdir(join(dir, "data", ".metadata"), { recursive: true });
  await writeFile(join(dir, "data", "unmanaged.txt"), "keep me");
  await utimes(join(dir, "data", "unmanaged.txt"), 0, 0);
  child = spawn(process.execPath, ["--import", "./tests/microsoft-oauth-fixture.mjs", "companion/server.mjs", "--port", String(port)], {
    cwd: resolve("."),
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      RECORDINGS_DIR: join(dir, "data"),
      PUBLIC_APP_URL: base,
      AUTH_ENABLED: "1",
      MICROSOFT_TENANT_ID: "00000000-0000-4000-8000-000000000001",
      MICROSOFT_CLIENT_ID: "00000000-0000-4000-8000-000000000002",
      MICROSOFT_CLIENT_SECRET: "fixture-only",
      AUTH_COOKIE_SECRET: secret,
      DISK_RESERVE_GB: "0",
      DEEPGRAM_API_KEY: "fixture-only",
      DEEPGRAM_API_BASE_URL: `http://127.0.0.1:${provider.address().port}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "",
    err = "";
  child.stderr.on("data", (x) => (err += x));
  await new Promise((ok, no) => {
    child.stdout.on("data", (x) => {
      out += x;
      if (out.includes("Screen Recorder running")) ok();
    });
    child.once("exit", (c) => no(new Error(`server ${c}: ${err}`)));
  });
});
after(async () => {
  if (child) {
    child.kill();
    await once(child, "exit");
  }
  await new Promise((r) => provider?.close(r));
  await rm(dir, { recursive: true, force: true });
});
test("public configuration fails closed, explicit local mode required", async () => {
  const p = spawn(process.execPath, ["companion/server.mjs", "--port", "0"], {
    env: {
      PATH: process.env.PATH,
      PUBLIC_APP_URL: "https://public.example.test",
      RECORDINGS_DIR: join(dir, "closed"),
    },
    stdio: "ignore",
  });
  const [code] = await once(p, "exit");
  assert.notEqual(code, 0);
});
test("Microsoft login binds the returned ID token to the original nonce", async () => {
  const login = await fetch(base + "/login?returnTo=/?view=recordings", { redirect: "manual" });
  assert.equal(login.status, 302);
  const authorize = new URL(login.headers.get("location"));
  const nonce = authorize.searchParams.get("nonce");
  const state = authorize.searchParams.get("state");
  assert.ok(nonce && state);
  assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
  const callback = new URL("/auth/callback", base);
  callback.search = new URLSearchParams({ code: nonce, state });
  const response = await fetch(callback, {
    redirect: "manual",
    headers: { cookie: login.headers.getSetCookie()[0].split(";")[0] },
  });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/?view=recordings");
  const sessionCookie = response.headers.getSetCookie().find(value => value.startsWith("screenrecorder_session="));
  assert.ok(sessionCookie);
  assert.match(sessionCookie, /HttpOnly/i);
  const session = await api("/api/auth/session", { headers: { cookie: sessionCookie.split(";")[0] } });
  assert.equal(session.status, 200);
  assert.equal((await session.json()).user.email, "microsoft-fixture@sternberg-consulting.com");
});
test("assets are allowlisted, headers set, host/origin and authentication checked", async () => {
  for (const path of [
    "/server.mjs",
    "/.git/config",
    "/package.json",
    "/recordings/.metadata/fixture.webm.json",
  ])
    assert.equal((await api(path)).status, 404, path);
  const r = await api("/");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-security-policy"), /script-src 'self'/);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.equal((await fetch(base + "/api/recordings")).status, 401);
  assert.equal(
    await new Promise((ok, no) => {
      httpGet(
        base + "/api/recordings",
        { headers: { host: "attacker.example", cookie: cookie() } },
        (r) => {
          r.resume();
          ok(r.statusCode);
        },
      ).on("error", no);
    }),
    403,
  );
  assert.equal(
    (
      await api("/api/recordings", {
        method: "POST",
        headers: { origin: "https://attacker.example" },
        body: "x",
      })
    ).status,
    403,
  );
  assert.equal(
    await readFile(join(dir, "data", "unmanaged.txt"), "utf8"),
    "keep me",
  );
});
test("invalid uploads rejected without partial recordings; new media private and owner isolated", async () => {
  const bad = await api("/api/recordings", {
    method: "POST",
    body: "not a video",
  });
  assert.equal(bad.status, 415);
  const saved = await upload();
  assert.equal(saved.shareUrl, null);
  assert.equal(saved.recording.visibility, "private");
  assert.equal((await fetch(base + "/" + saved.filename)).status, 404);
  assert.equal(
    (
      await api(`/api/recordings/${saved.filename}/media`, {
        headers: { cookie: cookie("bob@sternberg-consulting.com") },
      })
    ).status,
    404,
  );
  const range = await api(`/api/recordings/${saved.filename}/media`, {
    headers: { range: "bytes=0-15" },
  });
  assert.equal(range.status, 206);
  assert.equal((await range.arrayBuffer()).byteLength, 16);
  const list = await (await api("/api/recordings?limit=1")).json();
  assert.equal(list.recordings.length, 1);
  assert.ok("nextCursor" in list);
  assert.equal(
    (await readdir(join(dir, "data"))).filter((x) => x.endsWith(".part"))
      .length,
    0,
  );
});
test("uploaded playlists cannot make the media validator fetch another URL", async () => {
  let requests = 0;
  const target = createServer((req, res) => {
    requests++;
    res.writeHead(404);
    res.end();
  });
  target.listen(0, "127.0.0.1");
  await once(target, "listening");
  try {
    const playlist = `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nhttp://127.0.0.1:${target.address().port}/segment.ts\n#EXT-X-ENDLIST\n`;
    const response = await api("/api/recordings", {
      method: "POST",
      headers: { "x-recording-extension": "webm" },
      body: playlist,
    });
    assert.equal(response.status, 415);
    assert.equal(
      requests,
      0,
      "Media validation must never fetch a playlist URL",
    );
  } finally {
    await new Promise((resolve) => target.close(resolve));
  }
});
test("share passwords, expiry and revocation protect partial media access", async () => {
  const saved = await upload();
  let r = await api(`/api/recordings/${saved.filename}/share`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: "strong-fixture-password" }),
  });
  assert.equal(r.status, 201);
  const shared = await r.json();
  const path = new URL(shared.shareUrl).pathname;
  assert.equal((await fetch(base + path + "/media")).status, 401);
  r = await fetch(base + path + "/unlock", {
    method: "POST",
    headers: { origin: base, "content-type": "application/json" },
    body: JSON.stringify({ password: "strong-fixture-password" }),
  });
  assert.equal(r.status, 200);
  const grant = r.headers.get("set-cookie").split(";")[0];
  assert.equal(
    (
      await fetch(base + path + "/media", {
        headers: { cookie: grant, range: "bytes=0-15" },
      })
    ).status,
    206,
  );
  assert.equal(
    (await api(`/api/recordings/${saved.filename}/share`, { method: "DELETE" }))
      .status,
    200,
  );
  assert.equal(
    (await fetch(base + path + "/media", { headers: { cookie: grant } }))
      .status,
    404,
  );
  const exp = await (
    await api(`/api/recordings/${saved.filename}/share`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        expiresAt: new Date(Date.now() + 200).toISOString(),
      }),
    })
  ).json();
  await new Promise((r) => setTimeout(r, 250));
  assert.equal((await fetch(exp.shareUrl + "/media")).status, 404);
});
test("resumable uploads are ordered, idempotent, isolated and concurrency bounded", async () => {
  const make = () =>
    api("/api/uploads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "resume",
        extension: "webm",
        bytes: video.length,
      }),
    });
  const first = await make();
  assert.equal(first.status, 201);
  const a = await first.json();
  const second = await make();
  assert.equal(second.status, 201);
  const b = await second.json();
  assert.equal((await make()).status, 429);
  assert.equal(
    (
      await api(`/api/uploads/${a.id}/parts/0`, {
        method: "PUT",
        headers: { cookie: cookie("bob@sternberg-consulting.com") },
        body: video,
      })
    ).status,
    404,
  );
  for (let i = 0; i < 2; i++)
    assert.equal(
      (
        await api(`/api/uploads/${a.id}/parts/0`, {
          method: "PUT",
          body: video,
        })
      ).status,
      200,
    );
  assert.equal(
    (await api(`/api/uploads/${a.id}/complete`, { method: "POST" })).status,
    201,
  );
  assert.equal(
    (await api(`/api/uploads/${b.id}`, { method: "DELETE" })).status,
    200,
  );
});
test("WebP screenshots retain their original format in the private library and explicitly shared media", async () => {
  const response = await api("/api/screenshots", {
    method: "POST",
    headers: { "content-type": "image/webp", "x-recording-extension": "webp", "x-recording-name": "WebP screenshot" },
    body: webpImage,
  });
  assert.equal(response.status, 201, await response.clone().text());
  const saved = await response.json();
  assert.match(saved.filename, /\.webp$/);
  assert.equal(saved.recording.mediaType, "image");
  assert.equal(saved.recording.visibility, "private");
  assert.equal(saved.recording.width, 16);
  assert.equal(saved.recording.height, 16);
  assert.equal(saved.shareUrl, null);
  const media = await api(`/api/recordings/${saved.filename}/media`);
  assert.equal(media.status, 200);
  assert.equal(media.headers.get("content-type"), "image/webp");
  assert.deepEqual(Buffer.from(await media.arrayBuffer()), webpImage);
  assert.equal((await fetch(base + `/api/recordings/${saved.filename}/media`)).status, 401);
  assert.equal((await api(`/api/recordings/${saved.filename}/media`, { headers: { cookie: cookie("bob@sternberg-consulting.com") } })).status, 404);
  const library = await (await api("/api/recordings?q=WebP%20screenshot")).json();
  assert.equal(library.recordings.some(item => item.filename === saved.filename), true);
  const shared = await api(`/api/recordings/${saved.filename}/share`, {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}",
  });
  assert.equal(shared.status, 201);
  const sharedPath = new URL((await shared.json()).shareUrl).pathname;
  const publicMedia = await fetch(base + sharedPath + "/media");
  assert.equal(publicMedia.status, 200);
  assert.equal(publicMedia.headers.get("content-type"), "image/webp");
  assert.deepEqual(Buffer.from(await publicMedia.arrayBuffer()), webpImage);
  await api(`/api/recordings/${saved.filename}/share`, { method: "DELETE" });
  assert.equal((await fetch(base + sharedPath + "/media")).status, 404);
});

test("WebP validation rejects mislabeled, malformed and undecodable image bodies without saving them", async () => {
  const baseline = await (await api("/api/recordings?limit=200")).json();
  const wrongSignature = Buffer.from(webpImage); wrongSignature.write("WAVE", 8, "ascii");
  const wrongSize = Buffer.from(webpImage); wrongSize.writeUInt32LE(webpImage.length, 4);
  const noImageData = Buffer.alloc(12); noImageData.write("RIFF", 0, "ascii"); noImageData.writeUInt32LE(4, 4); noImageData.write("WEBP", 8, "ascii");
  for (const [body, extension] of [[image, "webp"], [webpImage, "png"], [wrongSignature, "webp"], [wrongSize, "webp"], [noImageData, "webp"]]) {
    const rejected = await api("/api/screenshots", {
      method: "POST", headers: { "x-recording-extension": extension }, body,
    });
    assert.equal(rejected.status, 415, await rejected.clone().text());
  }
  const after = await (await api("/api/recordings?limit=200")).json();
  assert.deepEqual(after.recordings.map(item => item.filename), baseline.recordings.map(item => item.filename));
});

test("screenshots validated and editing jobs preserve originals and redact output pixels", async () => {
  const r = await api("/api/screenshots", {
    method: "POST",
    headers: {
      "x-recording-extension": "png",
      "x-recording-name": "screenshot",
    },
    body: image,
  });
  assert.equal(r.status, 201);
  const shot = await r.json();
  assert.equal(shot.recording.mediaType, "image");
  const saved = await upload();
  let job = await (
    await api(`/api/recordings/${saved.filename}/edits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        start: 0,
        end: 1,
        cuts: [{ start: 0.2, end: 0.4 }],
        redactions: [{ x: 0, y: 0, width: 1, height: 1, start: 0, end: 1 }],
      }),
    })
  ).json();
  assert.ok(job.id);
  for (let i = 0; i < 100 && !["ready", "failed"].includes(job.status); i++) {
    await new Promise((r) => setTimeout(r, 100));
    job = await (await api("/api/jobs/" + job.id)).json();
  }
  assert.equal(job.status, "ready", job.error);
  assert.ok(job.recording.filename !== saved.filename);
  const edited = await api(`/api/recordings/${job.recording.filename}/media`);
  await writeFile(
    join(dir, "edited.webm"),
    Buffer.from(await edited.arrayBuffer()),
  );
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-xerror",
    "-i",
    join(dir, "edited.webm"),
    "-map",
    "0:a:0",
    "-f",
    "null",
    "-",
  ]);
  const pixels = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-i",
    join(dir, "edited.webm"),
    "-frames:v",
    "1",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-",
  ]);
  assert.ok(pixels.reduce((n, x) => n + x, 0) / pixels.length < 5);
  assert.equal(
    (await api(`/api/recordings/${saved.filename}/media`)).status,
    200,
  );
});
test("editing an older WebM without container duration preserves every original byte", async () => {
  const legacy = join(dir, "data", "legacy-live.webm");
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-i",
    join(dir, "fixture.webm"),
    "-c",
    "copy",
    "-live",
    "1",
    legacy,
  ]);
  const original = await readFile(legacy);
  await writeFile(
    join(dir, "data", ".metadata", "legacy-live.webm.json"),
    JSON.stringify({
      version: 1,
      filename: "legacy-live.webm",
      extension: "webm",
      ownerEmail: "alice@sternberg-consulting.com",
      displayName: "Legacy live header",
      bytes: original.length,
      createdAt: new Date().toISOString(),
    }),
  );
  assert.equal(
    (
      await api("/api/recordings/legacy-live.webm/info", {
        headers: { cookie: cookie("bob@sternberg-consulting.com") },
      })
    ).status,
    404,
  );
  const inspected = await api("/api/recordings/legacy-live.webm/info");
  assert.equal(inspected.status, 200);
  assert.ok((await inspected.json()).duration > 1.8);
  assert.ok(
    (await readFile(legacy)).equals(original),
    "Duration inspection must preserve every original byte",
  );
  const response = await api(
    "/api/recordings/legacy-live.webm/edits",
    json({
      start: 0,
      end: 1,
      cuts: [{ start: 0.2, end: 0.4 }],
      redactions: [],
    }),
  );
  assert.equal(response.status, 202);
  let job = await response.json();
  for (let i = 0; i < 100 && !["ready", "failed"].includes(job.status); i++) {
    await new Promise((r) => setTimeout(r, 100));
    job = await (await api("/api/jobs/" + job.id)).json();
  }
  assert.equal(job.status, "ready", job.error);
  assert.ok(
    (await readFile(legacy)).equals(original),
    "Editing must preserve every original byte",
  );
});
test("transcription deduplicates provider calls and exports timed captions and valid Word files", async () => {
  const saved = await upload();
  for (let i = 0; i < 2; i++) {
    const r = await api(`/api/recordings/${saved.filename}/transcript`, {
      method: "POST",
    });
    assert.equal(r.status, 200, await r.clone().text());
  }
  assert.equal(providerCalls, 1);
  for (const fmt of ["json", "srt", "vtt", "docx", "md"]) {
    const r = await api(`/api/recordings/${saved.filename}/transcript.${fmt}`);
    assert.equal(r.status, 200);
    const body = Buffer.from(await r.arrayBuffer());
    if (fmt === "docx") assert.equal(body.subarray(0, 2).toString(), "PK");
    if (fmt === "vtt") assert.match(body.toString(), /^WEBVTT/);
    if (fmt === "json") assert.ok(JSON.parse(body).segments[0].start === 0);
  }
});
test("legacy links remain unlisted, unknown owners remain unknown, and remote History uses metadata", async () => {
  const { MediaService, atomicJSON } = await import("../companion/lib/media-service.mjs");
  const root = join(dir, "legacy");
  await mkdir(join(root, ".metadata"), { recursive: true });
  await writeFile(join(root, "old.webm"), video);
  await writeFile(join(root, "unowned.webm"), video);
  const metadata = {
    version: 1,
    filename: "old.webm",
    ownerEmail: "alice@sternberg-consulting.com",
    createdAt: new Date().toISOString(),
    bytes: video.length,
    displayName: "Old recording",
    shareUrl: "https://legacy.example.test/old.webm",
  };
  await atomicJSON(join(root, ".metadata", "old.webm.json"), metadata);
  await atomicJSON(join(root, ".metadata", "remote.webm.json"), {
    ...metadata,
    filename: "remote.webm",
    storage: "remote",
    shareUrl: "https://legacy.example.test/remote.webm",
  });
  const service = new MediaService({ root, base, secret, secure: false });
  service.reserve = 0;
  await service.init();
  assert.ok(service.legacy.has("old.webm"));
  assert.ok(service.legacy.has("unowned.webm"));
  assert.equal(await service.readMeta("unowned.webm"), null);
  assert.equal((await service.all()).length, 2);
  assert.equal(
    service.publicMeta(await service.readMeta("remote.webm")).displayName,
    "Old recording",
  );
  const oldest = {
    ...metadata,
    filename: "old.webm",
    createdAt: "2000-01-01T00:00:00Z",
  };
  await service.saveMeta(oldest);
  await writeFile(join(root, "unmanaged.txt"), "preserve");
  await service.cleanup();
  assert.equal(await readFile(join(root, "unmanaged.txt"), "utf8"), "preserve");
  assert.ok(await readFile(join(root, "unowned.webm")));
  assert.equal(await service.readMeta("old.webm"), null);
  assert.ok(await service.readMeta("remote.webm"));
});
test("History paginates indexed remote recordings even without a local video copy", async () => {
  const filename = "remote-only.webm";
  await writeFile(
    join(dir, "data", ".metadata", filename + ".json"),
    JSON.stringify({
      version: 2,
      filename,
      displayName: "Remote-only History fixture",
      ownerEmail: "alice@sternberg-consulting.com",
      bytes: video.length,
      storage: "remote",
      visibility: "private",
      createdAt: new Date().toISOString(),
    }),
  );
  const remote = await api("/api/recordings?q=Remote-only&limit=1").then(
    (response) => response.json(),
  );
  assert.equal(remote.recordings.length, 1);
  assert.equal(remote.recordings[0].filename, filename);
  assert.equal(remote.recordings[0].storage, "remote");
  assert.equal(remote.nextCursor, null);
  await assert.rejects(readFile(join(dir, "data", filename)), {
    code: "ENOENT",
  });
  const other = await api("/api/recordings?q=Remote-only", {
    headers: { cookie: cookie("bob@sternberg-consulting.com") },
  }).then((response) => response.json());
  assert.equal(other.recordings.length, 0);
  const first = await api("/api/recordings?limit=1").then((response) =>
    response.json(),
  );
  assert.ok(first.nextCursor);
  const next = await api(
    `/api/recordings?limit=1&cursor=${first.nextCursor}`,
  ).then((response) => response.json());
  assert.equal(next.recordings.length, 1);
  assert.notEqual(next.recordings[0].filename, first.recordings[0].filename);
});
test("restart cleanup removes indexed temporary uploads and preserves unrelated files", async () => {
  const { MediaService } = await import("../companion/lib/media-service.mjs");
  const root = join(dir, "startup-cleanup");
  const service = new MediaService({ root, base, secret, secure: false });
  service.reserve = 0;
  await service.init();
  const pending = await service.createSession(
    "alice@sternberg-consulting.com",
    {
      name: "Interrupted one-shot upload",
      bytes: video.length,
      extension: "webm",
    },
  );
  const part = join(root, `upload-${pending.id}.part`);
  await writeFile(part, video);
  await writeFile(part + ".normalized", video);
  const unrelated = join(root, "upload-manual-backup.part");
  await writeFile(unrelated, "preserve unrelated backup");
  await mkdir(join(root, ".uploads", "manual-backup"));
  await writeFile(
    join(root, ".uploads", "manual-backup", "notes.txt"),
    "preserve",
  );
  const restarted = new MediaService({ root, base, secret, secure: false });
  restarted.reserve = 0;
  await restarted.init();
  assert.equal(await readFile(unrelated, "utf8"), "preserve unrelated backup");
  assert.equal(
    await readFile(
      join(root, ".uploads", "manual-backup", "notes.txt"),
      "utf8",
    ),
    "preserve",
  );
  await assert.rejects(readFile(part), { code: "ENOENT" });
  await assert.rejects(readFile(part + ".normalized"), { code: "ENOENT" });
  assert.equal(restarted.sessions.has(pending.id), false);
});
test("quota, disk reserve and file limits reject before accepting data; abandoned uploads recover safely", async () => {
  const { MediaService } = await import("../companion/lib/media-service.mjs");
  const root = join(dir, "limits");
  const service = new MediaService({ root, base, secret, secure: false });
  service.reserve = 0;
  service.quota = video.length * 1.5;
  await service.init();
  const s = await service.createSession("alice@sternberg-consulting.com", {
    name: "pending",
    bytes: video.length,
    extension: "webm",
  });
  await assert.rejects(
    service.createSession("alice@sternberg-consulting.com", {
      bytes: video.length,
      extension: "webm",
    }),
    (e) => e.status === 413,
  );
  const restarted = new MediaService({ root, base, secret, secure: false });
  restarted.reserve = 0;
  await restarted.init();
  assert.equal(restarted.sessions.get(s.id).bytes, video.length);
  restarted.sessions.get(s.id).createdAt = 0;
  await restarted.cleanup();
  assert.equal(restarted.sessions.size, 0);
  service.sessions.clear();
  service.reserve = 10 ** 15;
  await assert.rejects(
    service.ensureCapacity("bob@sternberg-consulting.com", video.length),
    (e) => e.status === 507,
  );
  service.reserve = 0;
  await assert.rejects(
    service.ensureCapacity(
      "bob@sternberg-consulting.com",
      service.maxBytes + 1,
    ),
    (e) => e.status === 413,
  );
});
test("finalizing a live-header upload checks disk reserve before creating a second media copy", async () => {
  const { MediaService } = await import("../companion/lib/media-service.mjs");
  const root = join(dir, "normalize-reserve");
  const service = new MediaService({ root, base, secret, secure: false });
  await service.init();
  const path = join(root, "pending.part");
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-i",
    join(dir, "fixture.webm"),
    "-c",
    "copy",
    "-live",
    "1",
    "-f",
    "webm",
    path,
  ]);
  const original = await readFile(path);
  service.reserve = 10 ** 15;
  await assert.rejects(
    service.validate(path, "webm"),
    (error) => error.status === 507,
  );
  assert.ok((await readFile(path)).equals(original));
  await assert.rejects(readFile(path + ".normalized"), { code: "ENOENT" });
  service.reserve = 0;
  const normalized = await service.validate(path, "webm");
  assert.ok(normalized.duration > 1.8);
  assert.equal(service.diskReserved, 0);
  await assert.rejects(readFile(path + ".normalized"), { code: "ENOENT" });
});
test("incomplete and out-of-order uploads stay resumable; completion is idempotent and cross-user exports fail", async () => {
  const r = await api("/api/uploads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "ordered",
      bytes: video.length,
      extension: "webm",
    }),
  });
  const s = await r.json();
  assert.equal(r.status, 201);
  assert.equal(
    (await api(`/api/uploads/${s.id}/complete`, { method: "POST" })).status,
    409,
  );
  assert.equal(
    (await api(`/api/uploads/${s.id}/parts/1`, { method: "PUT", body: video }))
      .status,
    409,
  );
  assert.equal(
    (await api(`/api/uploads/${s.id}/parts/0`, { method: "PUT", body: video }))
      .status,
    200,
  );
  const a = await (
    await api(`/api/uploads/${s.id}/complete`, { method: "POST" })
  ).json();
  const b = await (
    await api(`/api/uploads/${s.id}/complete`, { method: "POST" })
  ).json();
  assert.equal(a.filename, b.filename);
  for (const suffix of [
    "/media",
    "/transcript.json",
    "/transcript.md",
    "/transcript.srt",
  ])
    assert.equal(
      (
        await api(`/api/recordings/${a.filename}${suffix}`, {
          headers: { cookie: cookie("bob@sternberg-consulting.com") },
        })
      ).status,
      404,
    );
  for (const range of ["bytes=999999999-", "bytes=5-3", "bytes=0-1,5-6"])
    assert.equal(
      (await api(`/api/recordings/${a.filename}/media`, { headers: { range } }))
        .status,
      416,
    );
});
test("transcripts follow shared password and revocation permissions, with explicit regeneration only", async () => {
  const saved = await upload();
  await api(`/api/recordings/${saved.filename}/transcript`, { method: "POST" });
  const shared = await (
    await api(
      `/api/recordings/${saved.filename}/share`,
      json({ password: "fixture-password" }),
    )
  ).json();
  const path = new URL(shared.shareUrl).pathname;
  assert.equal((await fetch(base + path + "/transcript.docx")).status, 401);
  const unlocked = await fetch(
    base + path + "/unlock",
    json({ password: "fixture-password" }),
  );
  const grant = unlocked.headers.get("set-cookie").split(";")[0];
  assert.equal(
    (
      await fetch(base + path + "/transcript.vtt", {
        headers: { cookie: grant },
      })
    ).status,
    200,
  );
  await api(`/api/recordings/${saved.filename}/share`, { method: "DELETE" });
  assert.equal(
    (
      await fetch(base + path + "/transcript.json", {
        headers: { cookie: grant },
      })
    ).status,
    404,
  );
  const calls = providerCalls;
  await api(`/api/recordings/${saved.filename}/transcript`, { method: "POST" });
  assert.equal(providerCalls, calls);
  await api(`/api/recordings/${saved.filename}/transcript?regenerate=1`, {
    method: "POST",
  });
  assert.equal(providerCalls, calls + 1);
});
function json(data) {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
  };
}

test("concurrent transcript requests charge once, failures persist, and retry is explicit", async () => {
  const saved = await upload();
  const before = providerCalls;
  const responses = await Promise.all(
    [1, 2, 3].map(() =>
      api(`/api/recordings/${saved.filename}/transcript`, { method: "POST" }),
    ),
  );
  assert.ok(responses.every((r) => r.status === 200));
  assert.equal(providerCalls, before + 1);
  providerFail = true;
  assert.equal(
    (
      await api(`/api/recordings/${saved.filename}/transcript?regenerate=1`, {
        method: "POST",
      })
    ).status,
    502,
  );
  let list = await (await api("/api/recordings")).json();
  assert.equal(
    list.recordings.find((r) => r.filename === saved.filename).transcript
      .status,
    "failed",
  );
  providerFail = false;
  assert.equal(
    (
      await api(`/api/recordings/${saved.filename}/transcript`, {
        method: "POST",
      })
    ).status,
    200,
  );
});
test("restart marks interrupted transcription retryable and keeps completed legacy transcripts without provider calls", async () => {
  const { MediaService, atomicJSON } = await import("../companion/lib/media-service.mjs");
  const root = join(dir, "transcript-restart");
  await mkdir(join(root, ".metadata"), { recursive: true });
  const m = {
    version: 1,
    filename: "ready.webm",
    ownerEmail: "alice@sternberg-consulting.com",
    displayName: "Legacy",
    bytes: 10,
    createdAt: new Date().toISOString(),
    transcript: { status: "ready" },
  };
  await atomicJSON(join(root, ".metadata", "ready.webm.json"), m);
  await writeFile(
    join(root, ".metadata", "ready.webm.transcript.md"),
    "# Legacy\n\n## Transcript\n\nExisting transcript.",
  );
  await atomicJSON(join(root, ".metadata", "pending.webm.json"), {
    ...m,
    filename: "pending.webm",
    transcript: { status: "processing" },
  });
  const service = new MediaService({ root, base, secret, secure: false });
  service.reserve = 0;
  await service.init();
  assert.equal(
    (await service.readMeta("pending.webm")).transcript.status,
    "failed",
  );
  const calls = providerCalls;
  await service.transcribe(await service.readMeta("ready.webm"), false);
  assert.equal(providerCalls, calls);
  const text = JSON.parse(
    await readFile(
      join(root, ".metadata", "ready.webm.transcript.json"),
      "utf8",
    ),
  );
  assert.equal(text.text, "Existing transcript.");
  assert.equal(text.segments.length, 0);
});

test("recorder user directory contains verified accounts and is not public", async () => {
  assert.equal((await fetch(base + "/api/users")).status, 401);
  await Promise.all([
    api("/api/auth/session", { headers: { cookie: cookie("bob@sternberg-consulting.com") } }),
    api("/api/auth/session", { headers: { cookie: cookie("carol@sternberg-consulting.com") } }),
  ]);
  const response = await api("/api/users");
  assert.equal(response.status, 200);
  const directory = await response.json();
  assert.equal(directory.allowedDomain, "sternberg-consulting.com");
  for (const email of ["alice", "bob", "carol"].map((x) => `${x}@sternberg-consulting.com`))
    assert.ok(directory.users.some((user) => user.email === email && user.name));
  assert.equal(new Set(directory.users.map((user) => user.email)).size, directory.users.length);
  const persisted = JSON.parse(await readFile(join(dir, "data", ".metadata", "users.json"), "utf8"));
  assert.ok(persisted.users.some((user) => user.email === "bob@sternberg-consulting.com"));
  assert.equal((await api("/api/users", { headers: { cookie: cookie("outsider@example.com") } })).status, 401);
});

test("selected sharing requires verified recipient identity for page, media, captions and password unlock", async () => {
  const saved = await upload();
  const metadataPath = join(dir, "data", ".metadata", `${saved.filename}.json`);
  const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
  metadata.transcript = { status: "ready" };
  await writeFile(metadataPath, JSON.stringify(metadata));
  await writeFile(join(dir, "data", ".metadata", `${saved.filename}.transcript.json`), JSON.stringify({ text: "Private caption.", segments: [{ start: 0, end: 1, text: "Private caption." }] }));
  const response = await api(`/api/recordings/${saved.filename}/share`, json({
    access: "selected", recipients: [" BOB@STERNBERG-CONSULTING.COM ", "bob@sternberg-consulting.com"],
    password: "selected-password", includeTranscript: true, replace: true,
  }));
  assert.equal(response.status, 201, await response.clone().text());
  const shared = await response.json();
  assert.equal(shared.access, "selected");
  assert.deepEqual(shared.recipients, ["bob@sternberg-consulting.com"]);
  const path = new URL(shared.shareUrl).pathname;
  const page = await fetch(base + path, { redirect: "manual" });
  assert.equal(page.status, 302);
  assert.equal(page.headers.get("location"), `/login?returnTo=${encodeURIComponent(path)}`);
  for (const suffix of ["/media", "/transcript.json", "/transcript.md", "/transcript.srt", "/transcript.vtt", "/transcript.docx"])
    assert.equal((await fetch(base + path + suffix, { headers: { range: "bytes=0-15" } })).status, 401, suffix);
  assert.equal((await fetch(base + path + "/unlock", json({ password: "selected-password" }))).status, 401);
  for (const suffix of ["", "/media", "/transcript.json"])
    assert.equal((await api(path + suffix, { headers: { cookie: cookie("carol@sternberg-consulting.com") } })).status, 403, suffix);
  const unlocked = await api(path + "/unlock", { ...json({ password: "selected-password" }), headers: { "content-type": "application/json", cookie: cookie("bob@sternberg-consulting.com") } });
  assert.equal(unlocked.status, 200);
  const grant = unlocked.headers.get("set-cookie").split(";")[0];
  assert.equal((await fetch(base + path + "/media", { headers: { cookie: grant, range: "bytes=0-15" } })).status, 401, "Password grant cannot replace recipient authentication");
  assert.equal((await api(path + "/media", { headers: { cookie: `${cookie("carol@sternberg-consulting.com")}; ${grant}`, range: "bytes=0-15" } })).status, 403);
  const recipientCookie = `${cookie("bob@sternberg-consulting.com")}; ${grant}`;
  assert.equal((await api(path, { headers: { cookie: recipientCookie } })).status, 200);
  assert.equal((await api(path + "/media", { headers: { cookie: recipientCookie, range: "bytes=0-15" } })).status, 206);
  assert.equal((await api(path + "/transcript.json", { headers: { cookie: recipientCookie } })).status, 200);
  assert.equal((await api(path)).status, 200, "Owner can view the selected share page");
  const settings = await (await api(`/api/recordings/${saved.filename}/share`)).json();
  assert.equal(settings.share.shareUrl, shared.shareUrl);
  assert.deepEqual(settings.share.recipients, ["bob@sternberg-consulting.com"]);
  assert.equal((await api(`/api/recordings/${saved.filename}/share`, { headers: { cookie: cookie("bob@sternberg-consulting.com") } })).status, 404);
  await api(`/api/recordings/${saved.filename}/share`, { method: "DELETE" });
  assert.equal((await api(path + "/media", { headers: { cookie: recipientCookie } })).status, 404);
});

test("selected recipient validation and replacing public links fail closed", async () => {
  const saved = await upload();
  for (const data of [
    { access: "selected", recipients: [] },
    { access: "selected", recipients: ["bob@example.com"] },
    { access: "selected", recipients: "bob@sternberg-consulting.com" },
    { access: "selected", recipients: Array(51).fill("bob@sternberg-consulting.com") },
    { access: "unknown" },
  ])
    assert.equal((await api(`/api/recordings/${saved.filename}/share`, json(data))).status, 400);
  const original = await (await api(`/api/recordings/${saved.filename}/share`, json({}))).json();
  assert.equal(original.access, "anyone");
  assert.equal((await fetch(original.shareUrl + "/media")).status, 200);
  const selected = await (await api(`/api/recordings/${saved.filename}/share`, json({ access: "selected", recipients: ["bob@sternberg-consulting.com"], replace: true }))).json();
  assert.equal((await fetch(original.shareUrl + "/media")).status, 404);
  assert.equal((await fetch(selected.shareUrl + "/media")).status, 401);
  assert.equal((await api(new URL(selected.shareUrl).pathname + "/media", { headers: { cookie: cookie("bob@sternberg-consulting.com"), range: "bytes=0-15" } })).status, 206);
});

test("restricting a legacy recording revokes its direct URL persistently without altering the video", async () => {
  const { MediaService, atomicJSON } = await import("../companion/lib/media-service.mjs");
  const root = join(dir, "legacy-restricted");
  await mkdir(join(root, ".metadata"), { recursive: true });
  await writeFile(join(root, "old.webm"), video);
  const metadata = { version: 1, filename: "old.webm", ownerEmail: "alice@sternberg-consulting.com", createdAt: new Date().toISOString(), bytes: video.length, displayName: "Legacy original" };
  await atomicJSON(join(root, ".metadata", "old.webm.json"), metadata);
  const service = new MediaService({ root, base, secret, secure: false });
  service.reserve = 0;
  await service.init();
  assert.ok(service.legacy.has("old.webm"));
  const shared = await service.createShare(metadata, { access: "selected", recipients: ["bob@sternberg-consulting.com"], replace: true });
  assert.equal(shared.access, "selected");
  assert.ok(!service.legacy.has("old.webm"));
  assert.deepEqual(await readFile(join(root, "old.webm")), video);
  const restarted = new MediaService({ root, base, secret, secure: false });
  restarted.reserve = 0;
  await restarted.init();
  assert.ok(!restarted.legacy.has("old.webm"));
  await assert.rejects(() => restarted.publicRoute({ method: "GET" }, {}, new URL("/old.webm", base)), (error) => error.status === 404);
  await restarted.revoke(await restarted.readMeta("old.webm"));
  assert.equal(restarted.publicMeta(await restarted.readMeta("old.webm")).shareUrl, null);
  assert.deepEqual(await readFile(join(root, "old.webm")), video);
});

test("stopping legacy sharing revokes the direct URL across restart and preserves its original", async () => {
  const { MediaService, atomicJSON } = await import("../companion/lib/media-service.mjs");
  const root = join(dir, "legacy-stop-sharing");
  await mkdir(join(root, ".metadata"), { recursive: true });
  await writeFile(join(root, "old.webm"), video);
  const metadata = { version: 1, filename: "old.webm", ownerEmail: "alice@sternberg-consulting.com", createdAt: new Date().toISOString(), bytes: video.length, displayName: "Legacy original" };
  await atomicJSON(join(root, ".metadata", "old.webm.json"), metadata);
  const other = { ...metadata, filename: "other.webm" };
  await writeFile(join(root, "other.webm"), video);
  await atomicJSON(join(root, ".metadata", "other.webm.json"), other);
  const service = new MediaService({ root, base, secret, secure: false });
  service.reserve = 0;
  await service.init();
  assert.ok(service.legacy.has("old.webm"));
  await Promise.all([service.revoke(metadata), service.revoke(other)]);
  assert.ok(!service.legacy.has("old.webm"));
  assert.ok(!service.legacy.has("other.webm"));
  assert.equal(service.publicMeta(await service.readMeta("old.webm")).shareUrl, null);
  assert.equal(service.publicMeta(await service.readMeta("old.webm")).visibility, "private");
  const restarted = new MediaService({ root, base, secret, secure: false });
  restarted.reserve = 0;
  await restarted.init();
  assert.ok(!restarted.legacy.has("old.webm"));
  assert.ok(!restarted.legacy.has("other.webm"));
  await assert.rejects(() => restarted.publicRoute({ method: "GET" }, {}, new URL("/old.webm", base)), (error) => error.status === 404);
  assert.deepEqual(await readFile(join(root, "old.webm")), video);
  assert.deepEqual(await readFile(join(root, "other.webm")), video);
});
