import { createReadStream, createWriteStream } from "node:fs";
import {
  mkdir,
  open,
  readFile,
  readdir,
  rm,
  stat,
  statfs,
  writeFile,
  rename,
} from "node:fs/promises";
import { join, extname } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createAIService } from "./ai-service.mjs";
import {
  GB,
  HttpError,
  atomicJSON,
  bodyJSON,
  exists,
  id,
  normalizedEmail,
  numberEnv,
  owner,
  readJSON,
  run,
  safeFile,
  sendJson,
  serveFile,
  textName,
  type,
  validEmail,
} from "./media-http.mjs";
import { shareMethods } from "./media-shares.mjs";
import { editingMethods } from "./media-editing.mjs";

export { HttpError, sendJson, atomicJSON, bodyJSON, run, serveFile };

export class MediaService {
  constructor({ root, base, secret, secure, allowedDomain, mailer = null }) {
    Object.assign(this, { root, base, secret, secure, mailer });
    this.allowedDomain = String(
      allowedDomain || process.env.AUTH_ALLOWED_DOMAIN || "sternberg-consulting.com",
    ).toLowerCase();
    this.meta = join(root, ".metadata");
    this.uploadDir = join(root, ".uploads");
    this.jobDir = join(this.meta, "jobs");
    this.shareDir = join(this.meta, "shares");
    this.contactsDir = join(this.meta, "contacts");
    this.maxBytes = numberEnv("MAX_UPLOAD_MB", 2048) * 1024 ** 2;
    this.quota = numberEnv("USER_STORAGE_GB", 10) * GB;
    this.reserve = numberEnv("DISK_RESERVE_GB", 2) * GB;
    this.diskReserved = 0;
    this.maxUploads = numberEnv("MAX_CONCURRENT_UPLOADS", 2);
    this.retentionDays = numberEnv("RECORDINGS_RETENTION_DAYS", 183);
    this.sessions = new Map();
    this.busy = new Map();
    this.locks = new Map();
    this.transcriptions = new Map();
    this.ai = createAIService(this, { HttpError, bodyJSON, sendJson, atomicJSON, readJSON });
    this.processing = Promise.resolve();
    this.passwordAttempts = new Map();
    this.accessCodes = new Map();
    this.codeRequests = new Map();
    this.remoteHost = process.env.HETZNER_SSH_HOST || "";
    this.remoteDir =
      process.env.HETZNER_RECORDINGS_DIR || "/var/www/screenrecords";
    this.keepLocal = process.env.KEEP_LOCAL_COPY === "1" || !this.remoteHost;
    if (
      this.remoteHost &&
      (!/^[\w@.-]+$/.test(this.remoteHost) ||
        !/^(\/[\w.-]+)+$/.test(this.remoteDir) ||
        this.remoteDir.includes(".."))
    )
      throw new Error("Invalid remote storage configuration");
  }
  async init() {
    for (const d of [
      this.root,
      this.meta,
      this.uploadDir,
      this.jobDir,
      this.shareDir,
      this.contactsDir,
    ])
      await mkdir(d, { recursive: true, mode: 0o700 });
    const manifest = join(this.meta, "legacy-links.json");
    let legacy = await readJSON(manifest);
    if (!legacy) {
      legacy = { filenames: [] };
      for (const f of await readdir(this.root)) {
        if (!safeFile(f) || ![".mp4", ".webm"].includes(extname(f))) continue;
        const m = await this.readMeta(f);
        if (!m || m.version === 1) legacy.filenames.push(f);
      }
      await atomicJSON(manifest, legacy);
    }
    this.legacy = new Set(legacy.filenames.filter(safeFile));
    for (const item of await readdir(this.uploadDir)) {
      if (!/^[\w-]+$/.test(item)) continue;
      const s = await readJSON(join(this.uploadDir, item, "session.json"));
      // Only a valid session manifest authorizes cleanup of upload files.
      if (!s || s.id !== item || !s.ownerEmail || !Number.isFinite(s.createdAt))
        continue;
      const part = join(this.root, `upload-${s.id}.part`);
      if (
        Date.now() - s.createdAt >= 86400000 ||
        (await exists(part)) ||
        (await exists(part + ".normalized"))
      ) {
        await rm(part, { force: true });
        await rm(part + ".normalized", { force: true });
        await rm(join(this.uploadDir, item), { recursive: true, force: true });
      } else this.sessions.set(s.id, s);
    }
    for (const f of await readdir(this.meta))
      if (f.endsWith(".json") && safeFile(f.slice(0, -5))) {
        const m = await readJSON(join(this.meta, f));
        if (
          m?.transcript?.status === "processing" ||
          m?.transcript?.status === "queued"
        ) {
          m.transcript = {
            ...m.transcript,
            status: "failed",
            error: "Interrupted by a restart. Please retry.",
          };
          await this.saveMeta(m);
        }
      }
    for (const f of await readdir(this.jobDir)) {
      const j = await readJSON(join(this.jobDir, f));
      if (j && ["queued", "processing"].includes(j.status)) {
        j.status = "queued";
        await atomicJSON(join(this.jobDir, f), j);
        this.retain(j.filename);
        this.queue(() => this.processEdit(j));
      }
    }
    for (const m of await this.all()) {
      const transcriptPath = join(this.meta, m.filename + ".transcript.json");
      const legacyPath = join(this.meta, m.filename + ".transcript.md");
      if (
        m.version === 1 &&
        m.transcript?.status === "ready" &&
        !(await exists(transcriptPath)) &&
        (await exists(legacyPath))
      ) {
        const markdown = await readFile(legacyPath, "utf8");
        const text = (
          markdown.split(/## Transcript\s*\n/i)[1] || markdown
        ).trim();
        await atomicJSON(transcriptPath, {
          version: 2,
          text,
          segments: [],
          timingAvailable: false,
          createdAt: m.transcript.createdAt || m.createdAt,
        });
      }
    }
    await this.cleanup();
    const timer = setInterval(
      () => this.cleanup().catch((e) => console.error("Retention:", e.message)),
      3600000,
    );
    timer.unref();
  }
  path(f) {
    if (!safeFile(f)) throw new HttpError(404, "Recording not found");
    return join(this.root, f);
  }
  async readMeta(f) {
    if (!safeFile(f)) return null;
    const m = await readJSON(join(this.meta, f + ".json"));
    return m?.filename === f ? m : null;
  }
  async saveMeta(m) {
    await atomicJSON(join(this.meta, m.filename + ".json"), m);
    if (this.remoteHost)
      await run("scp", [
        join(this.meta, m.filename + ".json"),
        `${this.remoteHost}:${this.remoteDir}/.metadata/${m.filename}.json`,
      ]);
  }
  isAllowedRecipient(value) {
    const email = normalizedEmail(value);
    return validEmail(email) && email.split("@")[1] === this.allowedDomain;
  }
  isExternal(email) {
    return !this.isAllowedRecipient(email);
  }
  async rememberUser(user) {
    const email = normalizedEmail(user?.email);
    if (!this.isAllowedRecipient(email) && email !== "local@localhost") return;
    const name = textName(user.name || email);
    await this.lock("users", async () => {
      const path = join(this.meta, "users.json");
      const directory = (await readJSON(path)) || { users: [] };
      const users = Array.isArray(directory.users) ? directory.users : [];
      const existing = users.find((item) => item.email === email);
      if (existing?.name === name) return;
      if (existing) existing.name = name;
      else users.push({ email, name });
      await atomicJSON(path, { users });
    });
  }
  contactPath(user) {
    const email = normalizedEmail(user);
    if (!email) throw new HttpError(401, "Authentication required");
    return join(this.contactsDir, createHash("sha256").update(email).digest("hex") + ".json");
  }
  async contacts(user) {
    const directory = await readJSON(this.contactPath(user));
    if (!directory) return [];
    if (directory.ownerEmail !== normalizedEmail(user))
      throw new HttpError(500, "Contact storage owner does not match");
    return (Array.isArray(directory.contacts) ? directory.contacts : [])
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name) || a.email.localeCompare(b.email));
  }
  validateContact(data) {
    const name = typeof data?.name === "string" ? data.name.trim() : "";
    const email = normalizedEmail(data?.email);
    if (!name || name.length > 160 || /[\x00-\x1f\x7f]/.test(name))
      throw new HttpError(400, "Enter a name with 1 to 160 characters");
    if (!validEmail(email)) throw new HttpError(400, "Enter a valid email address");
    return { name, email };
  }
  // New share recipients join the owner's contacts so they autocomplete next time.
  async rememberContacts(user, emails) {
    const owner = normalizedEmail(user);
    const directory = await readJSON(join(this.meta, "users.json"));
    const known = new Set((directory?.users || []).map((person) => normalizedEmail(person.email)));
    const fresh = emails.filter((email) => email !== owner && !known.has(email));
    if (!fresh.length) return;
    await this.lock("contacts:" + owner, async () => {
      const contacts = await this.contacts(owner);
      const saved = new Set(contacts.map((contact) => contact.email));
      const added = fresh.filter((email) => !saved.has(email)).slice(0, Math.max(0, 1000 - contacts.length));
      if (!added.length) return;
      contacts.push(...added.map((email) => ({ id: id(), name: email, email })));
      await atomicJSON(this.contactPath(owner), { version: 1, ownerEmail: owner, contacts });
    });
  }
  async displayName(email) {
    const directory = await readJSON(join(this.meta, "users.json"));
    const person = (directory?.users || []).find((item) => normalizedEmail(item.email) === email);
    return person?.name && person.name !== email ? `${person.name} (${email})` : email;
  }
  async saveContact(user, data, contactId = null) {
    const value = this.validateContact(data);
    const path = this.contactPath(user);
    return this.lock("contacts:" + normalizedEmail(user), async () => {
      const contacts = await this.contacts(user);
      const index = contactId ? contacts.findIndex((contact) => contact.id === contactId) : -1;
      if (contactId && index === -1) throw new HttpError(404, "Contact not found");
      if (contacts.some((contact) => contact.email === value.email && contact.id !== contactId))
        throw new HttpError(409, "This email address is already saved. Edit the existing contact instead.");
      if (!contactId && contacts.length >= 1000) throw new HttpError(413, "The contact list is full");
      const contact = { id: contactId || id(), ...value };
      if (contactId) contacts[index] = contact;
      else contacts.push(contact);
      await atomicJSON(path, { version: 1, ownerEmail: normalizedEmail(user), contacts });
      return contact;
    });
  }
  async deleteContact(user, contactId) {
    return this.lock("contacts:" + normalizedEmail(user), async () => {
      const contacts = await this.contacts(user);
      const remaining = contacts.filter((contact) => contact.id !== contactId);
      if (remaining.length === contacts.length) throw new HttpError(404, "Contact not found");
      await atomicJSON(this.contactPath(user), { version: 1, ownerEmail: normalizedEmail(user), contacts: remaining });
    });
  }
  async users(user) {
    const directory = await readJSON(join(this.meta, "users.json"));
    const users = new Map();
    for (const user of Array.isArray(directory?.users) ? directory.users : []) {
      const email = normalizedEmail(user.email);
      if (this.isAllowedRecipient(email) || email === "local@localhost")
        users.set(email, { email, name: textName(user.name || email) });
    }
    for (const m of await this.all()) {
      const email = normalizedEmail(m.ownerEmail);
      if (this.isAllowedRecipient(email) && !users.has(email))
        users.set(email, { email, name: email });
    }
    for (const contact of await this.contacts(user))
      users.set(contact.email, { email: contact.email, name: contact.name, savedContact: true });
    return [...users.values()].map((person) => ({ ...person, canSelect: validEmail(person.email) && (!this.isExternal(person.email) || !!this.mailer), external: this.isExternal(person.email) })).sort((a, b) =>
      a.name.localeCompare(b.name) || a.email.localeCompare(b.email),
    );
  }
  async all() {
    const out = [];
    for (const f of await readdir(this.meta)) {
      if (f.endsWith(".json") && safeFile(f.slice(0, -5))) {
        const m = await this.readMeta(f.slice(0, -5));
        if (m) out.push(m);
      }
    }
    return out;
  }
  async owned(f, user) {
    const m = await this.readMeta(f);
    if (!owner(m, user)) throw new HttpError(404, "Recording not found");
    return m;
  }
  publicMeta(m) {
    const transcript = m.transcript
      ? {
          ...m.transcript,
          downloadUrl: `/api/recordings/${m.filename}/transcript.md`,
        }
      : null;
    return {
      ...m,
      shareTokens: undefined,
      transcript,
      mediaUrl: `/api/recordings/${m.filename}/media`,
      visibility: this.legacy.has(m.filename) ? "unlisted" : m.visibility || "private",
      shareUrl:
        m.version === 1 && this.legacy.has(m.filename)
          ? m.shareUrl || `${this.base}/${m.filename}`
          : m.shareUrl || null,
    };
  }
  async localFile(m) {
    const path = this.path(m.filename);
    if (!(await exists(path)) && m.storage === "remote" && this.remoteHost) {
      await this.lock("fetch:" + m.filename, async () => {
        if (!(await exists(path))) {
          const temp = path + ".part";
          try {
            await this.withDiskReservation(
              Number(m.bytes || 0) + 1048576,
              async () => {
                await run("scp", [
                  `${this.remoteHost}:${this.remoteDir}/${m.filename}`,
                  temp,
                ]);
                await rename(temp, path);
              },
            );
          } finally {
            await rm(temp, { force: true });
          }
        }
      });
    }
    if (!(await exists(path))) throw new HttpError(404, "Media unavailable");
    return path;
  }
  async inspectOriginal(m) {
    if (m.mediaType === "image") return m;
    if (Number.isFinite(m.duration) && m.duration > 0 && m.width && m.height)
      return m;
    this.retain(m.filename);
    try {
      return await this.lock("inspect:" + m.filename, () =>
        this.queue(async () => {
          const path = await this.localFile(m);
          const info = JSON.parse(
            await run(
              "ffprobe",
              [
                "-v",
                "error",
                "-show_streams",
                "-show_format",
                "-of",
                "json",
                path,
              ],
              30000,
            ),
          );
          const v = info.streams?.find((s) => s.codec_type === "video");
          if (!v || !v.width || !v.height || v.width * v.height > 33554432)
            throw new HttpError(415, "Unsupported video");
          let duration = Number(info.format.duration);
          if (!Number.isFinite(duration) || duration <= 0) {
            // Demux to a null sink. Do not remux or rewrite an existing original.
            const progress = await run(
              "ffmpeg",
              [
                "-v",
                "error",
                "-threads",
                "2",
                "-i",
                path,
                "-map",
                "0:v:0",
                "-map",
                "0:a?",
                "-c",
                "copy",
                "-progress",
                "pipe:1",
                "-f",
                "null",
                "-",
              ],
              120000,
            );
            duration =
              Number(
                [...progress.matchAll(/^out_time_us=(\d+)$/gm)].at(-1)?.[1],
              ) / 1e6;
          }
          if (!Number.isFinite(duration) || duration <= 0)
            throw new HttpError(415, "Video duration unavailable");
          return this.lock(m.filename, async () => {
            const latest = await this.readMeta(m.filename);
            if (!latest) throw new HttpError(404, "Recording not found");
            Object.assign(latest, {
              duration,
              width: v.width,
              height: v.height,
              codec: v.codec_name,
              mediaType: "video",
            });
            await this.saveMeta(latest);
            return latest;
          });
        }),
      );
    } finally {
      this.release(m.filename);
    }
  }
  async lock(key, fn) {
    const previous = this.locks.get(key) || Promise.resolve();
    let release;
    const wait = new Promise((r) => (release = r));
    this.locks.set(key, wait);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(key) === wait) this.locks.delete(key);
    }
  }
  queue(fn) {
    const task = this.processing.then(fn);
    this.processing = task.catch(() => {});
    return task;
  }
  retain(f) {
    this.busy.set(f, (this.busy.get(f) || 0) + 1);
  }
  release(f) {
    const remaining = (this.busy.get(f) || 1) - 1;
    if (remaining) this.busy.set(f, remaining);
    else this.busy.delete(f);
  }
  async ensureDisk(bytes = 0) {
    const disk = await statfs(this.root);
    if (
      Number(disk.bavail) * Number(disk.bsize) - bytes - this.diskReserved <
      this.reserve
    )
      throw new HttpError(507, "Disk reserve reached");
  }
  async withDiskReservation(bytes, fn) {
    if (!Number.isFinite(bytes) || bytes < 0)
      throw new HttpError(507, "Media storage size is unavailable");
    await this.lock("disk-space", async () => {
      await this.ensureDisk(bytes);
      this.diskReserved += bytes;
    });
    try {
      return await fn();
    } finally {
      this.diskReserved -= bytes;
    }
  }
  async ensureCapacity(user, bytes, exclude = "") {
    if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > this.maxBytes)
      throw new HttpError(413, "File exceeds the upload limit");
    const used = (await this.all())
      .filter((m) => owner(m, user))
      .reduce((n, m) => n + Number(m.bytes || 0), 0);
    const reserved = [...this.sessions.values()]
      .filter((s) => s.ownerEmail === user && !s.result && s.id !== exclude)
      .reduce((n, s) => n + s.bytes, 0);
    if (used + reserved + bytes > this.quota)
      throw new HttpError(413, "Storage quota exceeded");
    await this.ensureDisk(bytes);
  }
  async createSession(user, { name, extension = "webm", bytes }) {
    return this.lock("capacity", async () => {
      if (!["webm", "mp4", "png", "jpg", "jpeg", "webp"].includes(extension))
        throw new HttpError(415, "Unsupported format");
      if (
        [...this.sessions.values()].filter(
          (s) => s.ownerEmail === user && !s.result,
        ).length >= this.maxUploads
      )
        throw new HttpError(429, "Two uploads are already in progress");
      await this.ensureCapacity(user, bytes);
      const outstanding = [...this.sessions.values()]
        .filter((s) => !s.result)
        .reduce((n, s) => n + Math.max(0, s.bytes - s.received), 0);
      await this.ensureDisk(outstanding + bytes);
      const s = {
        id: id(),
        ownerEmail: user,
        name: textName(name),
        extension,
        bytes,
        parts: [],
        received: 0,
        createdAt: Date.now(),
      };
      await mkdir(join(this.uploadDir, s.id));
      await atomicJSON(join(this.uploadDir, s.id, "session.json"), s);
      this.sessions.set(s.id, s);
      return s;
    });
  }
  async receive(req, path, limit) {
    let written = 0;
    let checked = -8 * 1024 ** 2;
    const stream = createWriteStream(path, { flags: "wx", mode: 0o600 });
    stream.on("error", () => {});
    try {
      for await (const chunk of req) {
        written += chunk.length;
        if (written > limit) throw new HttpError(413, "Upload too large");
        if (written - checked >= 8 * 1024 ** 2) {
          await this.ensureDisk(chunk.length);
          checked = written;
        }
        if (!stream.write(chunk)) await once(stream, "drain");
      }
      stream.end();
      await once(stream, "finish");
      await this.ensureDisk();
      return written;
    } catch (e) {
      stream.destroy();
      await rm(path, { force: true });
      throw e;
    }
  }
  async validate(path, extension) {
    if (extension === "webp") {
      const file = await open(path, "r");
      try {
        const header = Buffer.alloc(12);
        const { bytesRead } = await file.read(header, 0, header.length, 0);
        if (bytesRead !== 12 || header.toString("latin1", 0, 4) !== "RIFF" ||
            header.toString("latin1", 8, 12) !== "WEBP" || header.readUInt32LE(4) + 8 !== (await file.stat()).size)
          throw new HttpError(415, "Media format does not match its extension");
      } finally { await file.close(); }
    }
    let info;
    try {
      info = JSON.parse(
        await run(
          process.env.FFPROBE_PATH || "ffprobe",
          ["-v", "error", "-show_streams", "-show_format", "-of", "json", path],
          30000,
        ),
      );
    } catch {
      throw new HttpError(415, "The file is not valid media");
    }
    const v = info.streams?.find((s) => s.codec_type === "video");
    if (!v || v.width < 1 || v.height < 1 || v.width * v.height > 33554432)
      throw new HttpError(415, "Unsupported media dimensions");
    const image = ["png", "jpg", "jpeg", "webp"].includes(extension);
    if (!image && !Number.isFinite(Number(info.format.duration))) {
      const normalized = path + ".normalized";
      const budget = Math.min(this.maxBytes, (await stat(path)).size + 1048576);
      await this.withDiskReservation(budget, async () => {
        try {
          await run(
            "ffmpeg",
            [
              "-v",
              "error",
              "-y",
              "-i",
              path,
              "-map",
              "0:v:0",
              "-map",
              "0:a?",
              "-c",
              "copy",
              "-fs",
              String(budget),
              ...(extension === "mp4" ? ["-movflags", "+faststart"] : []),
              "-f",
              extension,
              normalized,
            ],
            120000,
          );
          if ((await stat(normalized)).size >= budget)
            throw new HttpError(413, "Finalized media exceeds storage limits");
          await rename(normalized, path);
          info = JSON.parse(
            await run(
              "ffprobe",
              [
                "-v",
                "error",
                "-show_streams",
                "-show_format",
                "-of",
                "json",
                path,
              ],
              30000,
            ),
          );
        } catch (error) {
          if (error instanceof HttpError) throw error;
          throw new HttpError(415, "Media cannot be finalized");
        } finally {
          await rm(normalized, { force: true });
        }
      });
    }
    const valid = image
      ? v.codec_name === ({ png: "png", jpg: "mjpeg", jpeg: "mjpeg", webp: "webp" })[extension]
      : extension === "webm"
        ? info.format.format_name.includes("webm")
        : info.format.format_name.includes("mp4");
    if (
      !valid ||
      (!image &&
        (!Number.isFinite(Number(info.format.duration)) ||
          Number(info.format.duration) <= 0))
    )
      throw new HttpError(415, "Media format does not match its extension");
    // Decode a frame as well as inspecting the container. Never interpret scripts or SVG as images.
    try {
      await run(
        process.env.FFMPEG_PATH || "ffmpeg",
        [
          "-v",
          "error",
          "-threads",
          "2",
          "-i",
          path,
          "-frames:v",
          "1",
          "-f",
          "null",
          "-",
        ],
        30000,
      );
    } catch {
      throw new HttpError(415, "Media could not be decoded");
    }
    return {
      mediaType: image ? "image" : "video",
      width: v.width,
      height: v.height,
      duration: image ? 0 : Number(info.format.duration),
      codec: v.codec_name,
    };
  }
  async finalize(path, s, extra = {}) {
    const details = await this.validate(path, s.extension);
    const filename = `recording-${id()}.${s.extension}`;
    const target = this.path(filename);
    const bytes = (await stat(path)).size;
    await this.ensureCapacity(s.ownerEmail, bytes, s.id);
    const m = {
      version: 2,
      filename,
      displayName: s.name,
      extension: s.extension,
      bytes,
      createdAt: new Date().toISOString(),
      ownerEmail: s.ownerEmail,
      visibility: "private",
      shareUrl: null,
      processingState: "ready",
      storage: this.remoteHost ? "remote" : "local",
      ...details,
      ...extra,
    };
    await rename(path, target);
    try {
      if (this.remoteHost) {
        await run("ssh", [
          this.remoteHost,
          `mkdir -p '${this.remoteDir}/.metadata'`,
        ]);
        await run("scp", [
          target,
          `${this.remoteHost}:${this.remoteDir}/${filename}.part`,
        ]);
        await run("ssh", [
          this.remoteHost,
          `mv '${this.remoteDir}/${filename}.part' '${this.remoteDir}/${filename}'`,
        ]);
      }
      await this.saveMeta(m);
      if (!this.keepLocal) await rm(target, { force: true });
    } catch (e) {
      await rm(target, { force: true });
      await rm(join(this.meta, filename + ".json"), { force: true });
      throw e;
    }
    return m;
  }
  result(m) {
    return {
      ok: true,
      filename: m.filename,
      shareUrl: m.shareUrl || null,
      bytes: m.bytes,
      recording: this.publicMeta(m),
      remote: !!this.remoteHost,
      retentionDays: this.retentionDays,
    };
  }
  async cancel(s) {
    this.sessions.delete(s.id);
    await rm(join(this.uploadDir, s.id), { recursive: true, force: true });
  }
  async route(req, res, url, user) {
    if (await this.ai.route(req, res, url, user)) return true;
    const p = url.pathname,
      method = req.method;
    if (p === "/api/users" && method === "GET") {
      sendJson(res, 200, {
        users: await this.users(user),
        allowedDomain: this.allowedDomain,
      });
      return true;
    }
    if (p === "/api/contacts") {
      if (method === "GET") {
        sendJson(res, 200, { contacts: await this.contacts(user), allowedDomain: this.allowedDomain });
        return true;
      }
      if (method === "POST") {
        sendJson(res, 201, { contact: await this.saveContact(user, await bodyJSON(req)) });
        return true;
      }
      throw new HttpError(405, "Method not allowed");
    }
    const contact = /^\/api\/contacts\/([\w-]{1,80})$/.exec(p);
    if (contact) {
      if (method === "PATCH") {
        sendJson(res, 200, { contact: await this.saveContact(user, await bodyJSON(req), contact[1]) });
        return true;
      }
      if (method === "DELETE") {
        await this.deleteContact(user, contact[1]);
        sendJson(res, 200, { ok: true });
        return true;
      }
      throw new HttpError(405, "Method not allowed");
    }
    if (p === "/api/recordings/config" && method === "GET") {
      sendJson(res, 200, {
        remoteEnabled: !!this.remoteHost,
        retentionDays: this.retentionDays,
        transcriptionConfigured: !!(
          process.env.DEEPGRAM_API_KEY || process.env.DEEPGRAMM_API_KEY
        ),
        maxUploadBytes: this.maxBytes,
        storageQuotaBytes: this.quota,
        maxConcurrentUploads: this.maxUploads,
      });
      return true;
    }
    if (p === "/api/recordings" && method === "GET") {
      const limit = Math.min(
        100,
        Math.max(1, Number(url.searchParams.get("limit")) || 50),
      );
      const cursor = Math.max(0, Number(url.searchParams.get("cursor")) || 0);
      const q = (url.searchParams.get("q") || "").toLowerCase().slice(0, 200);
      let list = (await this.all())
        .filter((m) => owner(m, user))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      if (q) {
        const matches = [];
        for (const m of list) {
          const transcript = await readJSON(
            join(this.meta, m.filename + ".transcript.json"),
          );
          if (
            (m.displayName + " " + (transcript?.text || ""))
              .toLowerCase()
              .includes(q)
          )
            matches.push(m);
        }
        list = matches;
      }
      sendJson(res, 200, {
        recordings: list
          .slice(cursor, cursor + limit)
          .map((m) => this.publicMeta(m)),
        retentionDays: this.retentionDays,
        nextCursor:
          cursor + limit < list.length ? String(cursor + limit) : null,
      });
      return true;
    }
    if (
      (p === "/api/recordings" || p === "/api/screenshots") &&
      method === "POST"
    ) {
      const extension = String(
        req.headers["x-recording-extension"] ||
          (p.includes("screenshots") ? "png" : "webm"),
      ).toLowerCase();
      if (
        p === "/api/screenshots" &&
        !["png", "jpg", "jpeg", "webp"].includes(extension)
      )
        throw new HttpError(415, "Choose a PNG, JPEG or WebP image");
      const length = Number(req.headers["content-length"]);
      const reserved =
        Number.isSafeInteger(length) && length > 0 ? length : this.maxBytes;
      const s = await this.createSession(user, {
        name:
          req.headers["x-recording-display-name"] ||
          req.headers["x-recording-name"],
        extension,
        bytes: reserved,
      });
      const temp = join(this.root, `upload-${s.id}.part`);
      try {
        const written = await this.receive(
          req,
          temp,
          Math.min(s.bytes, this.maxBytes),
        );
        if (!written) throw new HttpError(415, "Empty media");
        s.bytes = written;
        const m = await this.finalize(temp, s);
        sendJson(res, 201, this.result(m));
      } finally {
        await rm(temp, { force: true });
        await this.cancel(s);
      }
      return true;
    }
    if (p === "/api/uploads" && method === "POST") {
      const s = await this.createSession(user, await bodyJSON(req));
      sendJson(res, 201, {
        id: s.id,
        received: s.received,
        nextPart: 0,
        partSize: 8 * 1024 ** 2,
        expiresAt: new Date(s.createdAt + 86400000).toISOString(),
      });
      return true;
    }
    const upload =
      /^\/api\/uploads\/([\w-]+)(?:\/(parts\/\d+|complete))?$/.exec(p);
    if (upload) {
      const s = this.sessions.get(upload[1]);
      if (!s || s.ownerEmail !== user || Date.now() - s.createdAt >= 86400000)
        throw new HttpError(404, "Upload not found");
      await this.lock("upload:" + s.id, async () => {
        const action = upload[2];
        if (method === "GET" && !action) {
          sendJson(res, 200, {
            id: s.id,
            received: s.received,
            nextPart: s.parts.length,
            partSize: 8 * 1024 ** 2,
            result: s.result,
          });
          return;
        }
        if (method === "DELETE" && !action) {
          await this.cancel(s);
          sendJson(res, 200, { ok: true });
          return;
        }
        if (method === "PUT" && action?.startsWith("parts/")) {
          const seq = Number(action.slice(6));
          if (seq > s.parts.length)
            throw new HttpError(409, "Upload parts must be ordered");
          const path = join(this.uploadDir, s.id, String(seq));
          const temp = path + ".part";
          await rm(temp, { force: true });
          const written = await this.receive(req, temp, 8 * 1024 ** 2);
          const hash = createHash("sha256")
            .update(await readFile(temp))
            .digest("hex");
          try {
            if (seq < s.parts.length) {
              if (s.parts[seq].hash !== hash)
                throw new HttpError(409, "Part does not match saved data");
            } else {
              if (!written || s.received + written > s.bytes)
                throw new HttpError(413, "Upload size mismatch");
              await rename(temp, path);
              s.parts.push({ bytes: written, hash });
              s.received += written;
              await atomicJSON(join(this.uploadDir, s.id, "session.json"), s);
            }
            sendJson(res, 200, {
              received: s.received,
              nextPart: s.parts.length,
            });
          } finally {
            await rm(temp, { force: true });
          }
          return;
        }
        if (method === "POST" && action === "complete") {
          if (s.result) {
            sendJson(res, 201, s.result);
            return;
          }
          if (s.received !== s.bytes)
            throw new HttpError(409, "Upload incomplete");
          await this.ensureCapacity(user, s.bytes, s.id);
          const path = join(this.uploadDir, s.id, "complete.part");
          await rm(path, { force: true });
          const output = createWriteStream(path, { flags: "wx", mode: 0o600 });
          output.on("error", () => {});
          try {
            for (let i = 0; i < s.parts.length; i++)
              for await (const chunk of createReadStream(
                join(this.uploadDir, s.id, String(i)),
              ))
                if (!output.write(chunk)) await once(output, "drain");
            output.end();
            await once(output, "finish");
            const m = await this.finalize(path, s);
            s.result = this.result(m);
            await atomicJSON(join(this.uploadDir, s.id, "session.json"), s);
            for (let i = 0; i < s.parts.length; i++)
              await rm(join(this.uploadDir, s.id, String(i)), { force: true });
            sendJson(res, 201, s.result);
          } catch (e) {
            output.destroy();
            await this.cancel(s);
            throw e;
          }
          return;
        }
        throw new HttpError(405, "Method not allowed");
      });
      return true;
    }
    const job = /^\/api\/jobs\/([\w-]+)$/.exec(p);
    if (job && method === "GET") {
      const j = await readJSON(join(this.jobDir, job[1] + ".json"));
      if (!j || j.ownerEmail !== user)
        throw new HttpError(404, "Job not found");
      sendJson(res, 200, { ...j, ownerEmail: undefined });
      return true;
    }
    const match =
      /^\/api\/recordings\/([^/]+)(?:\/(info|media|share|edits|transcript(?:\.(?:md|json|srt|vtt|docx))?))?$/.exec(
        p,
      );
    if (!match) return false;
    const f = decodeURIComponent(match[1]),
      action = match[2];
    let m = await this.owned(f, user);
    if (method === "GET" && action === "info") {
      sendJson(res, 200, this.publicMeta(await this.inspectOriginal(m)));
      return true;
    }
    if (
      (method === "GET" && action === "media") ||
      (method === "HEAD" && action === "media")
    ) {
      await serveFile(
        req,
        res,
        await this.localFile(m),
        type(f),
        url.searchParams.has("download") ? f : null,
      );
      return true;
    }
    if (method === "PATCH" && !action) {
      const data = await bodyJSON(req);
      if (!String(data.displayName || "").trim())
        throw new HttpError(400, "Name cannot be empty");
      m = await this.lock(f, async () => {
        const latest = await this.owned(f, user);
        latest.displayName = textName(data.displayName);
        await this.saveMeta(latest);
        return latest;
      });
      sendJson(res, 200, { ok: true, recording: this.publicMeta(m) });
      return true;
    }
    if (method === "DELETE" && !action) {
      await this.lock(f, async () => {
        if (this.busy.has(f))
          throw new HttpError(409, "Processing is in progress");
        await this.remove(await this.owned(f, user));
      });
      sendJson(res, 200, { ok: true, filename: f });
      return true;
    }
    if (action === "share") {
      if (method === "GET") {
        const shares = await this.shares(m);
        sendJson(res, 200, { shares, share: shares.at(-1) || null, mailConfigured: !!this.mailer });
        return true;
      }
      if (method === "POST") {
        sendJson(res, 201, await this.createShare(m, await bodyJSON(req), user));
        return true;
      }
      if (method === "DELETE") {
        await this.revoke(m);
        sendJson(res, 200, { ok: true });
        return true;
      }
    }
    if (action === "edits" && method === "POST") {
      const data = await bodyJSON(req);
      this.retain(f);
      try {
        const j = await this.lock("edits:" + user, () =>
          this.createEdit(m, data),
        );
        sendJson(res, 202, { id: j.id, status: j.status });
      } finally {
        this.release(f);
      }
      return true;
    }
    if (action === "transcript" && method === "POST") {
      if (m.mediaType === "image") throw new HttpError(400, "Choose a video");
      const regenerate = url.searchParams.get("regenerate") === "1";
      await this.transcribe(m, regenerate);
      m = await this.owned(f, user);
      sendJson(res, 200, {
        ok: true,
        recording: this.publicMeta(m),
        transcript: m.transcript,
      });
      return true;
    }
    if (action?.startsWith("transcript.") && ["GET", "HEAD"].includes(method)) {
      const format = action.split(".")[1];
      await this.transcriptFile(req, res, m, format);
      return true;
    }
    throw new HttpError(405, "Method not allowed");
  }
  async remove(m) {
    const f = m.filename;
    if (!safeFile(f) || !m.ownerEmail) return;
    const files = [
      f,
      ...["json", "md", "srt", "vtt", "docx"].map(
        (x) => `.metadata/${f}.transcript.${x}`,
      ),
      `.metadata/${f}.json`,
      `.metadata/${f}.ai.json`,
    ];
    if (this.remoteHost)
      await run("ssh", [
        this.remoteHost,
        "rm -f -- " + files.map((x) => `'${this.remoteDir}/${x}'`).join(" "),
      ]);
    for (const item of files) await rm(join(this.root, item), { force: true });
    for (const token of m.shareTokens || [])
      await rm(join(this.shareDir, token + ".json"), { force: true });
    // The legacy allowlist never grants ownership; deleting an owned legacy video revokes its URL.
    await this.revokeLegacy(f);
  }
  async cleanup() {
    const cutoff = Date.now() - this.retentionDays * 86400000;
    for (const m of await this.all())
      if (
        m.ownerEmail &&
        Date.parse(m.createdAt) < cutoff &&
        !this.busy.has(m.filename)
      )
        await this.remove(m);
    for (const s of this.sessions.values())
      if (Date.now() - s.createdAt > 86400000) await this.cancel(s);
  }
}

Object.assign(MediaService.prototype, shareMethods, editingMethods);
