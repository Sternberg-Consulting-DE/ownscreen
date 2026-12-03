// Runs the user's own, already signed-in Codex CLI (ChatGPT plan) or Claude
// Code (Claude plan). (Gemini CLI stopped serving personal Google AI plans on
// June 18, 2026, so it has no route.) Each run gets an empty temporary folder,
// no tools and no MCP servers, so text from a recording can only ever produce
// an answer, never an action.
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export class HelperError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const RUN_TIMEOUT = 180_000;
const MODEL = /^[a-z0-9][a-z0-9._:/-]{0,159}$/i;
// A plan's model list, as the Codex CLI and OpenAI's /models list it: only models marked "list".
export const planModels = list => (Array.isArray(list) ? list : []).filter(model => model?.visibility === "list" && typeof model.slug === "string" && MODEL.test(model.slug))
  .slice(0, 40).map(model => ({ id: model.slug, name: String(model.display_name || model.slug).slice(0, 80),
    description: String(model.description || "").slice(0, 200), images: Array.isArray(model.input_modalities) && model.input_modalities.includes("image") }));
const lines = text => text.split("\n").map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);

export const CLI_ROUTES = {
  codex: {
    command: "codex",
    name: "Codex CLI",
    signedOut: /not logged in|codex login|unauthori[sz]ed|\b401\b|token (?:has )?expired|sign in again/i,
    images: true,
    // No shell, apps, plugins or web search, no user config (and with it no MCP
    // servers), no rules, a read-only sandbox and no saved session.
    async prepare({ system, text, image, model }, folder) {
      const args = ["exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules",
        "--sandbox", "read-only", "--disable", "shell_tool", "--disable", "apps", "--disable", "plugins",
        "-c", 'web_search="disabled"', "-c", `developer_instructions=${JSON.stringify(system)}`];
      if (model) args.push("-m", model);
      if (image) {
        const file = join(folder, `image.${image.mime.split("/")[1]}`);
        await writeFile(file, Buffer.from(image.data, "base64"));
        args.push("-i", file);
      }
      args.push("-");
      return { args, input: text };
    },
    answer(stdout) {
      const events = lines(stdout);
      const failed = events.findLast(event => event.type === "turn.failed" || event.type === "error");
      if (failed) throw failure(failed.error?.message || failed.message, this.signedOut);
      return events.findLast(event => event.type === "item.completed" && event.item?.type === "agent_message")?.item.text ?? null;
    },
    // The ChatGPT plan's models, as the Codex CLI lists them.
    async models(options) {
      const { code, stdout } = await runProcess("codex", ["debug", "models"], { ...options, timeout: 15_000 });
      if (code !== 0) return [];
      try { return planModels(JSON.parse(stdout).models); } catch { return []; }
    },
    signedIn: { args: ["login", "status"], check: ({ code }) => code === 0 },
  },
  claude: {
    command: "claude",
    name: "Claude Code",
    login: "claude",
    // Claude Code reports these in its error result when it has no valid sign-in.
    signedOut: /not logged in|please run \/login|invalid api key|oauth token has expired/i,
    images: true,
    signedIn: { args: ["auth", "status"], check: ({ code, stdout }) => { try { return code === 0 && JSON.parse(stdout).loggedIn === true; } catch { return false; } } },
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

// Whether the CLI is installed, its version, whether it is signed in and, where
// the CLI lists them, its models. Nothing else from the CLI's output (such as
// the account's e-mail address) leaves the helper.
export async function cliStatus(route, options = {}) {
  const definition = CLI_ROUTES[route];
  const run = (args, timeout = 15_000) => runProcess(definition.command, args, { ...options, timeout });
  try {
    const { code, stdout } = await run(["--version"]);
    if (code !== 0) return { found: false };
    const version = /\d+\.\d+\.\d+/.exec(stdout)?.[0] || "";
    const [signedIn, models] = await Promise.all([
      run(definition.signedIn.args).then(result => definition.signedIn.check(result), () => false),
      definition.models ? definition.models(options).catch(() => []) : null,
    ]);
    return { found: true, version, signedIn, ...(models ? { models } : {}) };
  } catch { return { found: false }; }
}
