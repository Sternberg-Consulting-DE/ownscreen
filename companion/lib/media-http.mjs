import { createReadStream } from "node:fs";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { extname } from "node:path";
import { randomBytes, scrypt } from "node:crypto";
import { spawn } from "node:child_process";
import { promisify } from "node:util";

export const passwordHash = async (password, salt) =>
  (await promisify(scrypt)(password, salt, 32)).toString("hex");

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

export const id = () => randomBytes(18).toString("base64url");
export const safeFile = (x) =>
  typeof x === "string" &&
  /^[a-zA-Z0-9][\w.-]{0,180}\.(webm|mp4|png|jpg|jpeg|webp)$/.test(x);
export const owner = (m, user) => m && m.ownerEmail === user;
export const normalizedEmail = (value) => String(value || "").trim().toLowerCase();
export const validEmail = (email) =>
  email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !/[\x00-\x1f\x7f]/.test(email);
export const SHARE_ACCESS = ["anyone", "organization", "selected"];
export const CODE_TTL = 10 * 60000, CODE_WINDOW = 15 * 60000, CODE_REQUESTS = 4, CODE_GUESSES = 5;
export const html = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const GB = 1024 ** 3;
export const numberEnv = (name, fallback) => {
  const n = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid ${name}`);
  return n;
};
export const type = (f) =>
  ({
    webm: "video/webm",
    mp4: "video/mp4",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
  })[extname(f).slice(1)] || "application/octet-stream";
export const textName = (v) =>
  String(v || "Recording")
    .replace(/[\x00-\x1f]/g, "")
    .trim()
    .slice(0, 160) || "Recording";
export const exists = (p) =>
  stat(p)
    .then(() => true)
    .catch(() => false);
export const readJSON = (path) =>
  readFile(path, "utf8")
    .then(JSON.parse)
    .catch(() => null);

export async function atomicJSON(path, data) {
  const temp = `${path}.${id()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(data), { mode: 0o600 });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}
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
