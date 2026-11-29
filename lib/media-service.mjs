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
import {
  randomBytes,
  createHash,
  createHmac,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";
const passwordHash = async (password, salt) =>
  (await promisify(scrypt)(password, salt, 32)).toString("hex");
import { Document, Packer, Paragraph, TextRun } from "docx";
import { createAIService } from "./ai-service.mjs";
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}
const id = () => randomBytes(18).toString("base64url");
const safeFile = (x) =>
  typeof x === "string" &&
  /^[a-zA-Z0-9][\w.-]{0,180}\.(webm|mp4|png|jpg|jpeg|webp)$/.test(x);
const owner = (m, user) => m && m.ownerEmail === user;
const normalizedEmail = (value) => String(value || "").trim().toLowerCase();
const validEmail = (email) =>
  email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !/[\x00-\x1f\x7f]/.test(email);
const SHARE_ACCESS = ["anyone", "organization", "selected"];
const CODE_TTL = 10 * 60000, CODE_WINDOW = 15 * 60000, CODE_REQUESTS = 4, CODE_GUESSES = 5;
const html = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const GB = 1024 ** 3;
const numberEnv = (name, fallback) => {
  const n = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid ${name}`);
  return n;
};
const type = (f) =>
  ({
    webm: "video/webm",
    mp4: "video/mp4",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
  })[extname(f).slice(1)] || "application/octet-stream";
const textName = (v) =>
  String(v || "Recording")
    .replace(/[\x00-\x1f]/g, "")
    .trim()
    .slice(0, 160) || "Recording";
const exists = (p) =>
  stat(p)
    .then(() => true)
    .catch(() => false);
export async function atomicJSON(path, data) {
  const temp = `${path}.${id()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(data), { mode: 0o600 });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}
const readJSON = (path) =>
  readFile(path, "utf8")
    .then(JSON.parse)
    .catch(() => null);
export async function bodyJSON(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 65536) throw new HttpError(413, "Request too large");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString() || "{}");
  } catch {
    throw new HttpError(400, "Invalid JSON");
  }
}
export function run(command, args, timeout = 120000) {
  return new Promise((resolve, reject) => {
    const p = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "",
      err = "";
    const timer = setTimeout(() => {
      p.kill("SIGKILL");
      reject(new Error("Processing timed out"));
    }, timeout);
    p.stdout.on("data", (x) => {
      if (out.length < 2e6) out += x;
    });
    p.stderr.on("data", (x) => {
      if (err.length < 20000) err += x;
    });
    p.once("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.once("close", (code) => {
      clearTimeout(timer);
      code === 0
        ? resolve(out)
        : reject(new Error(`${command} failed: ${err.slice(-2000)}`));
    });
  });
}
export async function serveFile(req, res, path, contentType, download) {
  const info = await stat(path).catch(() => {
    throw new HttpError(404, "Not found");
  });
  if (!info.isFile()) throw new HttpError(404, "Not found");
  const headers = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Content-Length": info.size,
  };
  if (download)
    headers["Content-Disposition"] =
      `attachment; filename="${download.replace(/[^\w.-]/g, "_")}"`;
  let start = 0,
    end = info.size - 1,
    status = 200;
  if (req.headers.range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if (!m || (!m[1] && !m[2])) {
      res.writeHead(416, { "Content-Range": `bytes */${info.size}` });
      res.end();
      return;
    }
    if (m[1]) {
      start = Number(m[1]);
      end = m[2] ? Math.min(Number(m[2]), end) : end;
    } else {
      start = Math.max(0, info.size - Number(m[2]));
    }
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start > end ||
      start >= info.size
    ) {
      res.writeHead(416, { "Content-Range": `bytes */${info.size}` });
      res.end();
      return;
    }
    status = 206;
    headers["Content-Range"] = `bytes ${start}-${end}/${info.size}`;
    headers["Content-Length"] = end - start + 1;
  }
  res.writeHead(status, headers);
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const stream = createReadStream(path, { start, end });
  stream.on("error", () => res.destroy());
  res.on("close", () => stream.destroy());
  stream.pipe(res);
}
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
  async createShare(m, data, user = null) {
    const access = data.access ?? "anyone";
    if (!SHARE_ACCESS.includes(access))
      throw new HttpError(400, "Choose who can view the recording");
    if (
      data.recipients !== undefined &&
      (!Array.isArray(data.recipients) || data.recipients.length > 50)
    )
      throw new HttpError(400, "Choose up to 50 recipients");
    const recipients = access === "selected"
      ? [...new Set((data.recipients || []).map(normalizedEmail))]
      : [];
    if (access === "selected" && !recipients.length)
      throw new HttpError(400, "Choose at least one person");
    if (recipients.some((email) => !validEmail(email)))
      throw new HttpError(400, "Enter valid email addresses");
    if (!this.mailer && recipients.some((email) => this.isExternal(email)))
      throw new HttpError(
        400,
        `Email delivery is not set up, so people outside ${this.allowedDomain} cannot get a sign-in code. Use an anyone-with-the-link share for them.`,
      );
    for (const flag of ["blockDownload", "notify"])
      if (data[flag] !== undefined && typeof data[flag] !== "boolean")
        throw new HttpError(400, "Invalid sharing option");
    const message = typeof data.message === "string" ? data.message.trim() : "";
    if (message.length > 1000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(message))
      throw new HttpError(400, "Keep the message under 1000 characters");
    if (data.notify && access !== "selected")
      throw new HttpError(400, "Invitations need selected people");
    if (data.notify && !this.mailer)
      throw new HttpError(400, "Email delivery is not set up, so invitations cannot be sent");
    const exp = data.expiresAt
      ? Date.parse(data.expiresAt)
      : Date.now() + 7 * 86400000;
    if (
      !Number.isFinite(exp) ||
      exp <= Date.now() ||
      exp > Date.now() + 90 * 86400000
    )
      throw new HttpError(400, "Choose an expiry within 90 days");
    const password = String(data.password || "");
    if (password && (password.length < 8 || password.length > 200))
      throw new HttpError(400, "Use a password with 8 to 200 characters");
    const settings = await this.lock(m.filename, async () => {
      m = await this.readMeta(m.filename);
      const token = id(),
        salt = id();
      const share = {
        token,
        filename: m.filename,
        ownerEmail: m.ownerEmail,
        access,
        recipients,
        expiresAt: exp,
        salt,
        passwordHash: password ? await passwordHash(password, salt) : null,
        includeTranscript: data.includeTranscript !== false,
        blockDownload: data.blockDownload === true,
      };
      await atomicJSON(join(this.shareDir, token + ".json"), share);
      const previousTokens = data.replace === true ? m.shareTokens || [] : [];
      m.shareTokens = [...(data.replace === true ? [] : m.shareTokens || []), token];
      m.shareUrl = `${this.base}/s/${token}`;
      m.visibility = "shared";
      await this.saveMeta(m);
      if (data.replace === true && access !== "anyone" && this.legacy.has(m.filename)) {
        await this.revokeLegacy(m.filename);
      }
      for (const previous of previousTokens)
        await rm(join(this.shareDir, previous + ".json"), { force: true });
      return this.shareSettings(share);
    });
    if (user) await this.rememberContacts(user, recipients);
    if (data.notify) settings.notified = await this.invite(m, settings, message);
    return settings;
  }
  async invite(m, settings, message) {
    const sender = await this.displayName(m.ownerEmail);
    const title = textName(m.displayName || m.filename);
    let sent = 0;
    for (const to of settings.recipients) {
      const text = [
        `${sender} shared the recording "${title}" with you.`,
        message && `\nMessage:\n${message}\n`,
        `Open it here: ${settings.shareUrl}`,
        this.isExternal(to)
          ? "Enter this email address on the page and we will send you a one-time code to open the recording."
          : `Sign in with your ${this.allowedDomain} Microsoft account to open it.`,
        `The link works until ${new Date(settings.expiresAt).toUTCString()}.`,
      ].filter(Boolean).join("\n");
      try {
        await this.mailer({ to, replyTo: m.ownerEmail, subject: `${sender} shared a recording with you`, text });
        sent++;
      } catch (error) {
        console.error("Invitation email failed:", error.message);
      }
    }
    return sent;
  }
  shareSettings(share) {
    return {
      shareUrl: `${this.base}/s/${share.token}`,
      expiresAt: new Date(share.expiresAt).toISOString(),
      passwordProtected: !!share.passwordHash,
      includeTranscript: share.includeTranscript,
      access: share.access || "anyone",
      recipients: share.access === "selected" ? share.recipients || [] : [],
      blockDownload: share.blockDownload === true,
    };
  }
  async shares(m) {
    const shares = [];
    for (const token of m.shareTokens || []) {
      const share = await readJSON(join(this.shareDir, token + ".json"));
      if (share?.filename === m.filename && share.expiresAt > Date.now())
        shares.push(this.shareSettings(share));
    }
    return shares;
  }
  async revoke(m) {
    return this.lock(m.filename, async () => {
      m = await this.readMeta(m.filename);
      for (const token of m.shareTokens || [])
        await rm(join(this.shareDir, token + ".json"), { force: true });
      await this.revokeLegacy(m.filename);
      m.shareTokens = [];
      m.shareUrl = null;
      m.visibility = "private";
      await this.saveMeta(m);
    });
  }
  async revokeLegacy(filename) {
    return this.lock("legacy-links", async () => {
      const legacy = new Set(this.legacy);
      if (!legacy.delete(filename)) return;
      await atomicJSON(join(this.meta, "legacy-links.json"), {
        filenames: [...legacy],
      });
      this.legacy = legacy;
    });
  }
  // kind keeps password and email grants apart, so one cannot be renamed into the other.
  grant(token, exp, kind, email = null) {
    const v = Buffer.from(JSON.stringify({ token, exp, kind, ...(email ? { email } : {}) })).toString("base64url");
    return (
      v + "." + createHmac("sha256", this.secret).update(v).digest("base64url")
    );
  }
  readGrant(req, name, s) {
    const pair = (req.headers.cookie || "")
      .split(";")
      .map((x) => x.trim())
      .find((x) => x.startsWith(`${name}_${s.token}=`));
    if (!pair) return null;
    try {
      const [v, signature] = decodeURIComponent(
        pair.split("=").slice(1).join("="),
      ).split(".");
      const expected = createHmac("sha256", this.secret)
        .update(v)
        .digest("base64url");
      const a = Buffer.from(signature || ""),
        b = Buffer.from(expected);
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
      const grant = JSON.parse(Buffer.from(v, "base64url"));
      return grant.token === s.token && grant.kind === name && grant.exp > Date.now() ? grant : null;
    } catch {
      return null;
    }
  }
  hasGrant(req, s) {
    return !!this.readGrant(req, "share", s);
  }
  grantCookie(name, s, value) {
    return `${name}_${s.token}=${value}; Path=/s/${s.token}; HttpOnly; SameSite=Lax; Max-Age=86400${this.secure ? "; Secure" : ""}`;
  }
  // Who may open a restricted share: the owner, or a recipient by Microsoft session or email code.
  shareViewer(req, s, viewer) {
    const email = normalizedEmail(viewer?.email);
    if (s.access === "organization")
      return email && (this.isAllowedRecipient(email) || email === s.ownerEmail) ? email : null;
    const recipients = s.recipients || [];
    if (email && (email === s.ownerEmail || recipients.includes(email))) return email;
    const guest = normalizedEmail(this.readGrant(req, "sharev", s)?.email);
    return guest && this.isExternal(guest) && recipients.includes(guest) ? guest : null;
  }
  limited(map, key, limit, windowMs) {
    const now = Date.now();
    const entry = map.get(key);
    const current = entry && entry.until > now ? entry : { count: 0, until: now + windowMs };
    current.count++;
    map.set(key, current);
    if (map.size > 5000)
      for (const [k, v] of map) if (v.until < now) map.delete(k);
    return current.count > limit;
  }
  codeHash(token, email, code) {
    return createHmac("sha256", this.secret).update(`${token}:${email}:${code}`).digest();
  }
  async requestCode(req, res, s) {
    const email = normalizedEmail((await bodyJSON(req)).email);
    const ip = req.headers["x-real-ip"] || req.socket.remoteAddress;
    if (!validEmail(email)) throw new HttpError(400, "Enter a valid email address");
    if (
      this.limited(this.codeRequests, `${s.token}:${email}`, CODE_REQUESTS, CODE_WINDOW) ||
      this.limited(this.codeRequests, `${s.token}@${ip}`, 20, CODE_WINDOW)
    )
      throw new HttpError(429, "Please wait a few minutes before asking for another code");
    if (s.access === "selected" && this.isExternal(email) && (s.recipients || []).includes(email) && this.mailer) {
      const code = String(randomBytes(4).readUInt32BE() % 1000000).padStart(6, "0");
      this.accessCodes.set(`${s.token}:${email}`, { hash: this.codeHash(s.token, email, code), until: Date.now() + CODE_TTL, guesses: 0 });
      // Not awaited: waiting for Graph only for real recipients would reveal them by timing.
      Promise.resolve()
        .then(() => this.mailer({
          to: email,
          subject: `Your code to open a shared recording: ${code}`,
          text: `Your one-time code is ${code}.\nIt works for 10 minutes on the page where you asked for it.\nIf you did not ask for this code, you can ignore this email.`,
        }))
        .catch((error) => console.error("Access code email failed:", error.message));
    }
    sendJson(res, 200, { ok: true, message: "If this address has access, a code is on its way." });
  }
  async verifyCode(req, res, s) {
    const data = await bodyJSON(req);
    const email = normalizedEmail(data.email), code = String(data.code || "").trim();
    const key = `${s.token}:${email}`, entry = this.accessCodes.get(key);
    // Every failure gets the same answer, so it does not reveal whether this address has a code.
    const wrong = () => new HttpError(401, "This code is wrong or has expired. Ask for a new one.");
    if (!entry || entry.until < Date.now() || !(s.recipients || []).includes(email)) throw wrong();
    if (entry.guesses >= CODE_GUESSES) throw wrong();
    if (!/^\d{6}$/.test(code) || !timingSafeEqual(this.codeHash(s.token, email, code), entry.hash)) {
      entry.guesses++;
      throw wrong();
    }
    this.accessCodes.delete(key);
    res.setHeader("Set-Cookie", this.grantCookie("sharev", s, this.grant(s.token, Math.min(s.expiresAt, Date.now() + 86400000), "sharev", email)));
    sendJson(res, 200, { ok: true });
  }
  sharePage(s, m, p, state, signedIn = "") {
    const head = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Shared recording</title><meta name="color-scheme" content="light dark"><script src="/theme.js"></script><link rel="stylesheet" href="/styles.css"></head><body><main class="shared-page"><h1>Shared recording</h1>`;
    let body;
    if (state === "identify")
      body = `<section class="shared-card" aria-labelledby="identifyTitle">
<p class="shared-kicker">Invited people only</p>
<h2 id="identifyTitle">Sign in to watch</h2>
${signedIn ? `<p class="shared-note">You are signed in as ${html(signedIn)}, which has no access. Sign in with another account or use the address you were invited with.</p>` : ""}
<a class="button button-secondary shared-wide" href="/login?returnTo=${encodeURIComponent(p)}">Sign in with Microsoft</a>
<p class="shared-divider"><span>or get a code by email</span></p>
<form id="codeRequestForm" class="shared-form"><label for="codeEmail">Email address you were invited with</label><input id="codeEmail" type="email" required autocomplete="email"><button class="button button-primary shared-wide">Send code</button></form>
<form id="codeVerifyForm" class="shared-form" hidden><p id="codeSent" class="shared-note" role="status"></p><label for="accessCode">Code from the email</label><input id="accessCode" class="shared-code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="one-time-code"><button class="button button-primary shared-wide">Open recording</button>
<div class="shared-links"><button type="button" id="codeRestart" class="button button-quiet">Use another address</button><button type="button" id="codeResend" class="button button-quiet">Send a new code</button></div></form>
<p id="shareError" role="alert"></p>
</section><p class="shared-fineprint">Codes only go to invited addresses. Trying addresses here does not reveal who has access.</p><script src="/share.js"></script>`;
    else if (state === "locked")
      body = '<form id="unlockForm"><label>Password <input id="sharePassword" type="password" required autocomplete="current-password"></label><button>Open recording</button><p id="shareError" role="alert"></p></form><script src="/share.js"></script>';
    else {
      const image = m.mediaType === "image";
      const guard = s.blockDownload ? ` ${image ? "" : 'controlsList="nodownload" disablePictureInPicture '}oncontextmenu="return false" draggable="false"` : "";
      body = `${image ? `<img${guard}` : `<video controls${guard}`} src="${html(p)}/media" class="shared-media">${image ? "" : "</video>"}`;
      if (s.includeTranscript && !s.blockDownload && m.transcript?.status === "ready")
        body += `<p><a href="${html(p)}/transcript.docx">Word transcript</a> · <a href="${html(p)}/transcript.vtt">Subtitles</a></p>`;
    }
    return `${head}${body}</main></body></html>`;
  }
  async publicRoute(req, res, url, viewer = null) {
    const p = url.pathname;
    if (/^\/[^/]+\.(webm|mp4)$/.test(p)) {
      const f = p.slice(1);
      if (!this.legacy.has(f)) throw new HttpError(404, "Not found");
      if (!["GET", "HEAD"].includes(req.method))
        throw new HttpError(405, "Method not allowed");
      const m = (await this.readMeta(f)) || { filename: f };
      await serveFile(req, res, await this.localFile(m), type(f));
      return true;
    }
    if (p === "/share.js" && req.method === "GET") return false;
    const match =
      /^\/s\/([\w-]+)(?:\/(media|unlock|code|verify|transcript\.(?:md|json|srt|vtt|docx)))?$/.exec(
        p,
      );
    if (!match) return false;
    const s = await readJSON(join(this.shareDir, match[1] + ".json"));
    if (!s || s.expiresAt <= Date.now())
      throw new HttpError(404, "Share link expired or revoked");
    const action = match[2];
    if (["code", "verify"].includes(action)) {
      if (req.method !== "POST") throw new HttpError(405, "Method not allowed");
      if (s.access !== "selected") throw new HttpError(404, "Not found");
      await (action === "code" ? this.requestCode(req, res, s) : this.verifyCode(req, res, s));
      return true;
    }
    const m = await this.readMeta(s.filename);
    if (!m) throw new HttpError(404, "Not found");
    if (s.access === "organization" || s.access === "selected") {
      const signedIn = normalizedEmail(viewer?.email);
      if (!this.shareViewer(req, s, viewer)) {
        const page = !action && ["GET", "HEAD"].includes(req.method);
        const guests = s.access === "selected" && (s.recipients || []).some((email) => this.isExternal(email));
        if (page && guests) {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(this.sharePage(s, m, p, "identify", signedIn));
          return true;
        }
        if (signedIn)
          throw new HttpError(403, "This recording has not been shared with your account");
        if (page) {
          res.writeHead(302, {
            Location: `/login?returnTo=${encodeURIComponent(p)}`,
          });
          res.end();
          return true;
        }
        throw new HttpError(401, "Sign in to view this recording");
      }
    }
    if (action === "unlock" && req.method === "POST") {
      const key =
        (req.headers["x-real-ip"] || req.socket.remoteAddress) + s.token;
      if (this.limited(this.passwordAttempts, key, 5, 60000))
        throw new HttpError(429, "Please wait a minute before trying again");
      const data = await bodyJSON(req);
      const password = String(data.password || "");
      if (password.length > 200) throw new HttpError(401, "Incorrect password");
      const hash = await passwordHash(password, s.salt);
      if (
        s.passwordHash &&
        !timingSafeEqual(Buffer.from(hash), Buffer.from(s.passwordHash))
      )
        throw new HttpError(401, "Incorrect password");
      res.setHeader(
        "Set-Cookie",
        this.grantCookie("share", s, this.grant(s.token, Math.min(s.expiresAt, Date.now() + 86400000), "share")),
      );
      sendJson(res, 200, { ok: true });
      return true;
    }
    if (!["GET", "HEAD"].includes(req.method))
      throw new HttpError(405, "Method not allowed");
    if (!action) {
      const locked = s.passwordHash && !this.hasGrant(req, s);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(this.sharePage(s, m, p, locked ? "locked" : "open"));
      return true;
    }
    if (s.passwordHash && !this.hasGrant(req, s))
      throw new HttpError(401, "Share password required");
    if (action === "media")
      await serveFile(req, res, await this.localFile(m), type(m.filename));
    else if (action.startsWith("transcript.") && s.includeTranscript && !s.blockDownload)
      await this.transcriptFile(req, res, m, action.split(".")[1]);
    else throw new HttpError(404, "Not found");
    return true;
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
  async createEdit(m, data) {
    const jobs = await Promise.all(
      (await readdir(this.jobDir)).map((f) => readJSON(join(this.jobDir, f))),
    );
    if (
      jobs.filter(
        (j) =>
          j?.ownerEmail === m.ownerEmail &&
          ["queued", "processing"].includes(j.status),
      ).length >= 2
    )
      throw new HttpError(429, "Two edits are already in progress");
    if (m.mediaType === "image") throw new HttpError(400, "Choose a video");
    const info = await this.inspectOriginal(m);
    const start = Number(data.start ?? 0),
      end = Number(data.end ?? info.duration);
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end > info.duration + 0.1 ||
      end <= start
    )
      throw new HttpError(400, "Invalid trim times");
    const cuts = (data.cuts || [])
      .map((c) => ({ start: Number(c.start), end: Number(c.end) }))
      .sort((a, b) => a.start - b.start);
    if (
      cuts.length > 30 ||
      cuts.some(
        (c) =>
          !Number.isFinite(c.start) ||
          !Number.isFinite(c.end) ||
          c.start < start ||
          c.end > end ||
          c.end <= c.start,
      )
    )
      throw new HttpError(400, "Invalid removed sections");
    const redactions = (data.redactions || []).map((r) =>
      Object.fromEntries(
        ["x", "y", "width", "height", "start", "end"].map((k) => [
          k,
          Number(r[k]),
        ]),
      ),
    );
    if (
      redactions.length > 30 ||
      redactions.some(
        (r) =>
          Object.values(r).some((x) => !Number.isFinite(x)) ||
          r.x < 0 ||
          r.y < 0 ||
          r.width <= 0 ||
          r.height <= 0 ||
          r.x + r.width > 1.001 ||
          r.y + r.height > 1.001 ||
          r.start < 0 ||
          r.end > info.duration + 0.1 ||
          r.end <= r.start,
      )
    )
      throw new HttpError(400, "Invalid redaction");
    let cursor = start;
    const intervals = [];
    for (const c of cuts) {
      if (c.start > cursor) intervals.push([cursor, c.start]);
      cursor = Math.max(cursor, c.end);
    }
    if (cursor < end) intervals.push([cursor, end]);
    if (!intervals.length)
      throw new HttpError(400, "Keep at least one section");
    await this.ensureCapacity(
      m.ownerEmail,
      Math.min(this.maxBytes, Math.max(m.bytes, 1048576)),
    );
    const j = {
      id: id(),
      type: "edit",
      ownerEmail: m.ownerEmail,
      filename: m.filename,
      status: "queued",
      intervals,
      redactions,
      createdAt: new Date().toISOString(),
    };
    this.retain(m.filename);
    await atomicJSON(join(this.jobDir, j.id + ".json"), j);
    this.queue(() => this.processEdit(j));
    return j;
  }
  async processEdit(j) {
    const output = join(this.root, `upload-${j.id}.part`);

    try {
      j.status = "processing";
      await atomicJSON(join(this.jobDir, j.id + ".json"), j);
      const m = await this.readMeta(j.filename);
      if (!m) throw new Error("Original recording unavailable");
      const path = await this.localFile(m);
      const info = JSON.parse(
        await run("ffprobe", [
          "-v",
          "error",
          "-show_streams",
          "-of",
          "json",
          path,
        ]),
      );
      const audio = info.streams.some((s) => s.codec_type === "audio");
      const filters = [];
      let video = "0:v";
      if (j.redactions.length) {
        filters.push(
          `[0:v]${j.redactions.map((r) => `drawbox=x=iw*${r.x}:y=ih*${r.y}:w=iw*${r.width}:h=ih*${r.height}:color=black:t=fill:enable='between(t,${r.start},${r.end})'`).join(",")}[masked]`,
        );
        video = "masked";
      }
      const sections = j.intervals.length;
      if (sections > 1) {
        filters.push(
          `[${video}]split=${sections}${j.intervals.map((_, i) => `[sourcev${i}]`).join("")}`,
        );
        if (audio)
          filters.push(
            `[0:a]asplit=${sections}${j.intervals.map((_, i) => `[sourcea${i}]`).join("")}`,
          );
      }
      j.intervals.forEach(([start, end], i) => {
        filters.push(
          `[${sections > 1 ? `sourcev${i}` : video}]trim=start=${start}:end=${end},setpts=PTS-STARTPTS[v${i}]`,
        );
        if (audio)
          filters.push(
            `[${sections > 1 ? `sourcea${i}` : "0:a"}]atrim=start=${start}:end=${end},asetpts=PTS-STARTPTS[a${i}]`,
          );
      });
      filters.push(
        j.intervals.map((_, i) => `[v${i}]${audio ? `[a${i}]` : ""}`).join("") +
          `concat=n=${j.intervals.length}:v=1:a=${audio ? 1 : 0}[outv]${audio ? "[outa]" : ""}`,
      );
      const disk = await statfs(this.root);
      const used = (await this.all())
        .filter((r) => r.ownerEmail === m.ownerEmail)
        .reduce((n, r) => n + Number(r.bytes || 0), 0);
      const maxOutput = Math.floor(
        Math.min(
          this.maxBytes,
          this.quota - used,
          Number(disk.bavail) * Number(disk.bsize) -
            this.reserve -
            this.diskReserved,
        ),
      );
      if (maxOutput < 1)
        throw new HttpError(507, "No space available for edited version");
      const args = [
        "-v",
        "error",
        "-y",
        "-threads",
        "2",
        "-i",
        path,
        "-filter_complex_threads",
        "1",
        "-filter_complex",
        filters.join(";"),
        "-map",
        "[outv]",
        ...(audio ? ["-map", "[outa]"] : []),
        "-c:v",
        m.extension === "mp4" ? "libx264" : "libvpx-vp9",
        "-threads",
        "2",
        ...(m.extension === "webm"
          ? ["-deadline", "realtime", "-cpu-used", "4"]
          : ["-preset", "fast"]),
        "-crf",
        m.extension === "mp4" ? "23" : "32",
        ...(audio ? ["-c:a", m.extension === "mp4" ? "aac" : "libopus"] : []),
        ...(m.extension === "mp4" ? ["-movflags", "+faststart"] : []),
        "-fs",
        String(maxOutput),
        "-f",
        m.extension === "mp4" ? "mp4" : "webm",
        output,
      ];
      await run("ffmpeg", args, 3600000);
      const details = await this.validate(output, m.extension);
      const expectedDuration = j.intervals.reduce(
        (n, [start, end]) => n + end - start,
        0,
      );
      if (
        details.duration < expectedDuration - 0.2 ||
        (await stat(output)).size >= maxOutput
      )
        throw new HttpError(413, "Edited version exceeds storage limits");
      const size = (await stat(output)).size;
      await this.ensureCapacity(m.ownerEmail, size);
      const edited = await this.finalize(
        output,
        {
          name: m.displayName + " (edited)",
          extension: m.extension,
          ownerEmail: m.ownerEmail,
        },
        { originalFilename: m.filename },
      );
      j.recording = this.publicMeta(edited);
      j.status = "ready";
    } catch (e) {
      j.status = "failed";
      j.error = e.status
        ? e.message
        : "Editing failed. The original is preserved.";
      console.error("Edit job:", e.message);
    } finally {
      await rm(output, { force: true });
      this.release(j.filename);
      await atomicJSON(join(this.jobDir, j.id + ".json"), j);
    }
  }
  async transcribe(m, regenerate) {
    if (this.transcriptions.has(m.filename))
      return this.transcriptions.get(m.filename);
    if (
      !regenerate &&
      m.transcript?.status === "ready" &&
      (await exists(join(this.meta, m.filename + ".transcript.json")))
    )
      return;
    const key = process.env.DEEPGRAM_API_KEY || process.env.DEEPGRAMM_API_KEY;
    if (!key) throw new HttpError(503, "Transcription is not configured");
    this.retain(m.filename);
    const task = (async () => {
      await this.lock(m.filename, async () => {
        m = await this.readMeta(m.filename);
        m.transcript = { ...m.transcript, status: "queued" };
        await this.saveMeta(m);
      });
      return this.queue(async () => {
        try {
          await this.lock(m.filename, async () => {
            m = await this.readMeta(m.filename);
            m.transcript = { ...m.transcript, status: "processing" };
            await this.saveMeta(m);
          });
          const path = await this.localFile(m);
          const url = new URL(
            (process.env.DEEPGRAM_API_BASE_URL || "https://api.deepgram.com") +
              "/v1/listen",
          );
          const model = process.env.DEEPGRAM_MODEL || "nova-3";
          const configuredLanguage = (process.env.DEEPGRAM_LANGUAGE || process.env.TRANSCRIPTION_LANGUAGE || "").trim();
          const language = configuredLanguage && configuredLanguage !== "auto" ? configuredLanguage : "";
          const multilingual = !language && ["nova-3", "nova-3-general"].includes(model);
          url.searchParams.set("model", model);
          url.searchParams.set("smart_format", "true");
          url.searchParams.set("punctuate", "true");
          if (language) url.searchParams.set("language", language);
          else if (multilingual) url.searchParams.set("language", "multi");
          else url.searchParams.set("detect_language", "true");
          const stream = createReadStream(path);
          let r;
          try {
            r = await fetch(url, {
              method: "POST",
              headers: {
                Authorization: `Token ${key}`,
                "Content-Type": type(m.filename),
              },
              body: stream,
              duplex: "half",
              signal: AbortSignal.timeout(
                numberEnv("DEEPGRAM_TIMEOUT_MS", 600000),
              ),
            });
          } finally {
            stream.destroy();
          }
          if (!r.ok) throw new Error("Transcription provider request failed");
          const data = await r.json();
          const alt = data.results?.channels?.[0]?.alternatives?.[0];
          if (!alt || typeof alt.transcript !== "string")
            throw new Error("Invalid provider response");
          const words = alt.words || [];
          const segments = [];
          for (let i = 0; i < words.length; i += 10) {
            const group = words.slice(i, i + 10);
            if (
              group.every(
                (w) => Number.isFinite(w.start) && Number.isFinite(w.end),
              )
            )
              segments.push({
                start: group[0].start,
                end: group.at(-1).end,
                text: group.map((w) => w.punctuated_word || w.word).join(" "),
              });
          }
          const detectedLanguages = (Array.isArray(alt.languages) ? alt.languages : [data.results?.channels?.[0]?.detected_language || alt.detected_language])
            .filter(value => typeof value === "string" && /^[a-z]{2,3}(?:-[a-zA-Z]{2,4})?$/.test(value)).slice(0, 60);
          const transcript = {
            version: 2,
            text: alt.transcript,
            segments,
            language: language || (detectedLanguages.length === 1 ? detectedLanguages[0] : multilingual ? "multi" : "auto"),
            languages: detectedLanguages,
            createdAt: new Date().toISOString(),
          };
          await atomicJSON(
            join(this.meta, m.filename + ".transcript.json"),
            transcript,
          );
          await this.lock(m.filename, async () => {
            m = await this.readMeta(m.filename);
            m.transcript = {
              version: 2,
              status: "ready",
              createdAt: transcript.createdAt,
              model,
              wordCount: words.length,
            };
            await this.saveMeta(m);
          });
        } catch (e) {
          await this.lock(m.filename, async () => {
            m = await this.readMeta(m.filename);
            if (m) {
              m.transcript = {
                ...m.transcript,
                status: "failed",
                error: "Transcription failed. Please retry.",
              };
              await this.saveMeta(m);
            }
          });
          throw new HttpError(502, "Transcription failed. Please retry.");
        }
      });
    })().finally(() => {
      this.release(m.filename);
      this.transcriptions.delete(m.filename);
    });
    this.transcriptions.set(m.filename, task);
    return task;
  }
  async transcriptFile(req, res, m, format) {
    let t = await readJSON(join(this.meta, m.filename + ".transcript.json"));
    if (!t && m.version === 1 && format === "md") {
      const legacy = join(this.meta, m.filename + ".transcript.md");
      if (await exists(legacy))
        return serveFile(
          req,
          res,
          legacy,
          "text/markdown; charset=utf-8",
          m.filename + ".md",
        );
    }
    if (!t) throw new HttpError(404, "Transcript not found");
    const timestamp = (n, separator = ".") => {
      const ms = Math.round(n * 1000);
      return `${String(Math.floor(ms / 3600000)).padStart(2, "0")}:${String(Math.floor(ms / 60000) % 60).padStart(2, "0")}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}${separator}${String(ms % 1000).padStart(3, "0")}`;
    };
    let body, contentType;
    if (format === "json") {
      body = JSON.stringify(t);
      contentType = "application/json";
    } else if (format === "md") {
      body = `# ${textName(m.displayName)}\n\n${t.text}\n`;
      contentType = "text/markdown; charset=utf-8";
    } else if (format === "vtt" || format === "srt") {
      body =
        (format === "vtt" ? "WEBVTT\n\n" : "") +
        t.segments
          .map(
            (s, i) =>
              `${format === "srt" ? i + 1 + "\n" : ""}${timestamp(s.start, format === "srt" ? "," : ".")} --> ${timestamp(s.end, format === "srt" ? "," : ".")}\n${s.text.replace(/[\r\n]+/g, " ")}\n`,
          )
          .join("\n");
      contentType = "text/plain; charset=utf-8";
    } else if (format === "docx") {
      body = await Packer.toBuffer(
        new Document({
          creator: "Screenrecorder",
          title: m.displayName,
          sections: [
            {
              children: [
                new Paragraph({ text: m.displayName, heading: "Heading1" }),
                ...(t.segments.length
                  ? t.segments
                  : [{ start: 0, text: t.text }]
                ).map(
                  (s) =>
                    new Paragraph({
                      children: [
                        new TextRun({
                          text: timestamp(s.start) + "  ",
                          bold: true,
                        }),
                        new TextRun(s.text),
                      ],
                    }),
                ),
              ],
            },
          ],
        }),
      );
      contentType =
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    } else throw new HttpError(404, "Not found");
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": Buffer.byteLength(body),
      "Content-Disposition": `attachment; filename="${m.filename}.${format}"`,
    });
    res.end(req.method === "HEAD" ? undefined : body);
  }
}
