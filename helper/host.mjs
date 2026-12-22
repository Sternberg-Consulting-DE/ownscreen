// Native messaging between the OwnScreen extension and this helper: every
// message is a 32-bit length in native byte order (little-endian on all
// supported systems) followed by UTF-8 JSON.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { open, mkdir, readdir, lstat, unlink, rmdir } from "node:fs/promises";
import { createChatGPT } from "./chatgpt.mjs";
import { CLI_ROUTES, HelperError, cliStatus, runCli } from "./cli-routes.mjs";

export const HELPER_VERSION = "3.0.0";
const MAX_INPUT = 64 * 1024 ** 2;
const clean = (value, limit) => typeof value === "string" ? value.slice(0, limit) : "";

export function encodeMessage(value) {
  const body = Buffer.from(JSON.stringify(value));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  return Buffer.concat([head, body]);
}

export function messageReader(onMessage) {
  let buffer = Buffer.alloc(0);
  return chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE(0);
      if (length > MAX_INPUT) throw new Error("Message too large.");
      if (buffer.length < 4 + length) return;
      const body = buffer.subarray(4, 4 + length);
      buffer = buffer.subarray(4 + length);
      onMessage(JSON.parse(body.toString("utf8")));
    }
  };
}

// Opens OpenAI's sign-in page in the user's default browser.
export function openInBrowser(url) {
  if (!/^https:\/\//.test(url)) return Promise.reject(new Error("Only https links are opened."));
  const [command, args] = process.platform === "darwin" ? ["open", [url]]
    : process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : ["xdg-open", [url]];
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "ignore", detached: true, windowsHide: true });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
}

function request(message) {
  const image = message.image && typeof message.image.data === "string" && ["image/png", "image/jpeg", "image/webp"].includes(message.image.mime)
    ? { mime: message.image.mime, data: message.image.data } : undefined;
  return { system: clean(message.system, 20_000), text: clean(message.text, 400_000), model: clean(message.model, 160), image };
}

export function createHandler({ folder, chatgpt = createChatGPT({ folder, openUrl: openInBrowser }), cli = { runCli, cliStatus } }) {
  return async function handle(message) {
    try {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      switch (message?.type) {
        case "capture.claim": {
          // Only an explicit popup click may claim the newest unexpired request.
          const candidates = [];
          for (const name of await readdir(folder)) {
            const match = /^capture-(tab|visible|fullpage)-[A-Za-z0-9_-]{6,32}$/.exec(name);
            if (!match) continue;
            const path = join(folder, name);
            const info = await lstat(path).catch(() => null);
            if (!info?.isFile() || info.size !== 0) continue;
            const age = Date.now() - Math.floor(info.mtimeMs);
            if (age >= 0 && age < 120_000) candidates.push({ path, age, mode: match[1] });
          }
          const request = candidates.sort((a, b) => a.age - b.age)[0];
          if (!request) return { ok: true, mode: null };
          const lock = request.path + ".claim";
          try { await mkdir(lock, { mode: 0o700 }); }
          catch { return { ok: true, mode: null }; }
          try {
            await unlink(request.path);
            return { ok: true, mode: request.mode };
          } catch { return { ok: true, mode: null }; }
          finally { await rmdir(lock).catch(() => {}); }
        }
        case "meeting.confirm":
        case "meeting.joined": {
          const digest = message.digest;
          const no = { ok: true, joined: false };
          if (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) return no;
          const prefix = "joined-" + digest + "-";
          let joined = false, record = false;
          const waits = [];
          for (const name of await readdir(folder)) {
            if (!name.startsWith(prefix)) continue;
            const path = join(folder, name);
            const info = await lstat(path).catch(() => null);
            if (!info?.isFile() || info.size !== 0) continue;
            const age = Date.now() - Math.floor(info.mtimeMs);
            if (age < 0 || age >= 120_000) continue;
            const tail = name.slice(prefix.length);
            if (tail.startsWith("wait-")) {
              if (age < 90000 && /^wait-[a-zA-Z0-9_-]{6,32}$/.test(tail)) waits.push({ path, info });
              continue;
            }
            joined = true;
            if (tail.startsWith("record-")) record = true;
          }
          if (message.type === "meeting.joined") return record ? { ok: true, joined, record } : { ok: true, joined };
          if (!record || waits.length !== 1) return no;
          const { path, info } = waits[0];
          const file = await open(path, "r+");
          try {
            const current = await file.stat();
            if (!current.isFile() || current.nlink !== 1 || current.size || current.ino !== info.ino || current.dev !== info.dev) return no;
            await file.write("1");
            return { ok: true, joined: true };
          } finally { await file.close(); }
        }
        case "status": {
          const [chatgptStatus, codex, claude] = await Promise.all([chatgpt.status(), cli.cliStatus("codex"), cli.cliStatus("claude")]);
          return { ok: true, version: HELPER_VERSION, chatgpt: chatgptStatus, codex, claude };
        }
        case "chatgpt.signIn": return { ok: true, ...await chatgpt.signIn({ language: clean(message.language, 5) }) };
        case "chatgpt.signOut": return { ok: true, ...await chatgpt.signOut() };
        case "run": {
          const route = message.route;
          const input = request(message);
          if (!input.system || !input.text) throw new HelperError("failed", "Nothing to analyze.");
          if (route === "chatgpt") return { ok: true, text: await chatgpt.run(input) };
          if (Object.hasOwn(CLI_ROUTES, route)) return { ok: true, text: await cli.runCli(route, input) };
          throw new HelperError("failed", "Unknown route.");
        }
        default: throw new HelperError("failed", "Unknown request.");
      }
    } catch (error) {
      return { ok: false, code: error instanceof HelperError ? error.code : "failed",
        message: error instanceof HelperError ? error.message : "The helper could not complete the request." };
    }
  };
}
