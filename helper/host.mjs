// Native messaging between the OwnScreen extension and this helper: every
// message is a 32-bit length in native byte order (little-endian on all
// supported systems) followed by UTF-8 JSON.
import { mkdir } from "node:fs/promises";
import { CLI_ROUTES, HelperError, cliStatus, runCli } from "./cli-routes.mjs";

export const HELPER_VERSION = "2.0.0";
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

function request(message) {
  const image = message.image && typeof message.image.data === "string" && ["image/png", "image/jpeg", "image/webp"].includes(message.image.mime)
    ? { mime: message.image.mime, data: message.image.data } : undefined;
  return { system: clean(message.system, 20_000), text: clean(message.text, 400_000), model: clean(message.model, 160), image };
}

export function createHandler({ folder, cli = { runCli, cliStatus } }) {
  return async function handle(message) {
    try {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      switch (message?.type) {
        case "status": {
          const [codex, claude] = await Promise.all([cli.cliStatus("codex"), cli.cliStatus("claude")]);
          return { ok: true, version: HELPER_VERSION, codex, claude };
        }
        case "run": {
          const route = message.route;
          const input = request(message);
          if (!input.system || !input.text) throw new HelperError("failed", "Nothing to analyze.");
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
