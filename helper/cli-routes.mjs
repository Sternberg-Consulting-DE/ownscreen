// Runs the user's own, already signed-in Claude Code. (Gemini CLI stopped
// serving personal Google AI plans on June 18, 2026, so it has no route.)
// Each run gets an empty temporary folder, no tools and no MCP servers, so
// text from a recording can only ever produce an answer, never an action.
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export class HelperError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const RUN_TIMEOUT = 180_000;
const MODEL = /^[a-z0-9][a-z0-9._:/-]{0,159}$/i;
const lines = text => text.split("\n").map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);

export const CLI_ROUTES = {
  claude: {
    command: "claude",
    name: "Claude Code",
    login: "claude",
    // Claude Code reports these in its error result when it has no valid sign-in.
    signedOut: /not logged in|please run \/login|invalid api key|oauth token has expired/i,
    images: true,
    prepare({ system, text, image, model }) {
      const content = [{ type: "text", text }];
      if (image) content.push({ type: "image", source: { type: "base64", media_type: image.mime, data: image.data } });
      const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
        "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence", "--system-prompt", system];
      if (model) args.push("--model", model);
      return { args, input: JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n" };
    },
    answer(stdout) {
      const result = lines(stdout).findLast(event => event.type === "result");
      if (!result) return null;
      if (result.is_error || result.subtype !== "success") throw failure(result.result, this.signedOut);
      return result.result;
    },
  },
};

function failure(text = "", signedOut) {
  if (signedOut?.test(text)) return new HelperError("signin_required", "Sign in first.");
  if (/usage limit|rate limit|quota|429/i.test(text)) return new HelperError("usage_limit", "The plan's usage limit is reached. Try again later.");
  return new HelperError("failed", "The AI request could not be completed. Check the selected model and try again.");
}

export function runProcess(command, args, { input = "", env = {}, cwd, timeout = RUN_TIMEOUT, signInPrompt, spawnProcess = spawn } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnProcess(command, args, { cwd, env: { ...process.env, ...env, NO_COLOR: "1" }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    } catch (error) { reject(error); return; }
    let stdout = "", stderr = "", settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) child.kill("SIGKILL");
      error ? reject(error) : resolve(value);
    };
    const timer = setTimeout(() => finish(new HelperError("timeout", "The AI request took too long.")), timeout);
    const watch = (chunk, target) => {
      if (signInPrompt?.test(chunk) && !stdout.includes("{")) finish(new HelperError("signin_required", "Sign in first."));
      return target.length < 4 * 1024 ** 2 ? target + chunk : target;
    };
    child.stdout.setEncoding("utf8").on("data", chunk => { stdout = watch(chunk, stdout); });
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr = watch(chunk, stderr); });
    child.on("error", error => finish(error.code === "ENOENT" ? new HelperError("not_found", `${command} was not found.`) : error));
    child.on("close", code => finish(null, { code, stdout, stderr }));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

export async function runCli(route, request, options = {}) {
  const definition = CLI_ROUTES[route];
  if (!definition) throw new HelperError("failed", "Unknown route.");
  if (request.model && !MODEL.test(request.model)) throw new HelperError("failed", "Choose a valid model.");
  if (request.image && !definition.images) throw new HelperError("image_unsupported", `${definition.name} cannot analyze images here.`);
  const folder = await mkdtemp(join(tmpdir(), "ownscreen-ai-"));
  try {
    const { args, input, env } = await definition.prepare(request, folder);
    const { stdout, stderr } = await runProcess(definition.command, args, { ...options, input, env, cwd: folder, signInPrompt: definition.signInPrompt });
    let answer;
    try { answer = definition.answer(stdout); }
    catch (error) { if (error instanceof HelperError) throw error; }
    if (typeof answer === "string" && answer.trim()) return answer;
    throw failure(stderr, definition.signedOut);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

export async function cliStatus(route, options = {}) {
  const definition = CLI_ROUTES[route];
  try {
    const { code, stdout } = await runProcess(definition.command, ["--version"], { ...options, timeout: 15_000 });
    const version = /\d+\.\d+\.\d+/.exec(stdout)?.[0] || "";
    return code === 0 ? { found: true, version } : { found: false };
  } catch { return { found: false }; }
}
