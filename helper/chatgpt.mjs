// Sign in with ChatGPT for open-source apps that run on the user's computer,
// written against OpenAI's documented HTTP protocol:
// https://developers.openai.com/siwc/token-sharing-open-source
// Tokens stay in a file only this user can read, never in the browser.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { link, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { HelperError } from "./cli-routes.mjs";

const AUTH = "https://auth.openai.com";
const API = "https://api.openai.com/v1";
const SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const SIGN_IN_TIMEOUT = 5 * 60_000;
const RUN_TIMEOUT = 180_000;
const AUTH_TIMEOUT = 20_000;
const LOCK_WAIT = 60_000;
const MODEL = /^[a-z0-9][a-z0-9._:/-]{0,159}$/i;
const REFRESH_FAILURES = new Set(["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"]);
const base64url = buffer => buffer.toString("base64url");

const callbackPage = text => `<!doctype html><meta charset="utf-8"><title>OwnScreen</title><body style="font:16px system-ui;margin:3em;max-width:36em">${text}</body>`;

export function createChatGPT({ folder, fetcher = fetch, openUrl, now = Date.now }) {
  const file = join(folder, "chatgpt.json");
  const lock = file + ".lock";

  // The browser starts a new helper process for every message, so token changes
  // are serialized across processes with a lock file that names its owner, and
  // each change re-reads the token file inside the lock. OpenAI rotates the
  // refresh token on every use, and a sign-out must never be undone by a refresh.
  // A lock counts as abandoned only when its owner process is gone, never by age.
  // The owner record is written to a private file first and then hard-linked
  // into place: the link either fails because a lock exists, or the lock appears
  // already complete, so no process ever sees an empty lock.
  async function locked(task) {
    const id = `${process.pid}:${randomUUID()}`, deadline = Date.now() + LOCK_WAIT;
    const owner = () => readFile(lock, "utf8").catch(() => null);
    const record = `${lock}.${randomUUID()}`;
    await writeFile(record, id, { mode: 0o600 });
    try {
      for (;;) {
        try { await link(record, lock); break; }
        catch (error) {
          // A folder without hard links (some network drives): create the lock directly.
          if (["EPERM", "ENOTSUP", "ENOSYS", "EXDEV"].includes(error.code)) {
            try { await writeFile(lock, id, { flag: "wx", mode: 0o600 }); break; }
            catch (fallback) { if (fallback.code !== "EEXIST") throw fallback; }
          } else if (error.code !== "EEXIST") throw error;
          const seen = await owner();
          const abandoned = seen !== null && !processAlive(Number(seen.split(":")[0]));
          if (abandoned) await breakAbandoned(record, seen);
          else if (Date.now() > deadline) throw new HelperError("failed", "Another OwnScreen request is still using the ChatGPT sign-in. Try again.");
          else await new Promise(resolve => setTimeout(resolve, 50));
        }
      }
    } finally { await rm(record, { force: true }).catch(() => {}); } // best effort: a leftover record is ignored
    try { return await task(); } finally { if (await owner() === id) await rm(lock, { force: true }); }
  }
  // Only one waiter at a time may remove an abandoned lock, so a waiter that saw
  // the old lock can never remove the new one another waiter just took.
  async function breakAbandoned(record, seen) {
    const breaker = lock + ".break";
    try { await link(record, breaker); }
    catch (error) {
      if (error.code !== "EEXIST") return; // no hard links: wait for the owner's deadline instead
      const holder = await readFile(breaker, "utf8").catch(() => null);
      if (holder !== null && !processAlive(Number(holder.split(":")[0]))) await rm(breaker, { force: true });
      else await new Promise(resolve => setTimeout(resolve, 20));
      return;
    }
    try { if (await readFile(lock, "utf8").catch(() => null) === seen) await rm(lock, { force: true }); }
    finally { await rm(breaker, { force: true }).catch(() => {}); }
  }
  async function load() {
    try { return JSON.parse(await readFile(file, "utf8")); } catch { return {}; }
  }
  async function save(state) {
    const temporary = file + "." + randomUUID();
    await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
    await rename(temporary, file);
  }
  async function tokenRequest(fields) {
    const response = await fetcher(AUTH + "/api/accounts/oauth/token", {
      method: "POST", signal: AbortSignal.timeout(AUTH_TIMEOUT), headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new HelperError("signin_required", "Sign in with ChatGPT again."), { oauthError: body.error });
    return body;
  }
  function stored(state, tokens) {
    return { ...state, accessToken: tokens.access_token, refreshToken: tokens.refresh_token || state.refreshToken,
      expiresAt: now() + Number(tokens.expires_in || 3600) * 1000 };
  }

  async function signIn() {
    const state = await load();
    state.hostId ||= "urn:uuid:" + randomUUID();
    const verifier = base64url(randomBytes(32));
    const expected = base64url(randomBytes(24));
    const server = createServer();
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const redirectUri = `http://127.0.0.1:${server.address().port}/auth/callback`;
    const params = new URLSearchParams({
      client_id: state.clientId || "dynamic_agent_client", response_type: "code", redirect_uri: redirectUri, scope: SCOPES,
      resource: API, state: expected, nonce: base64url(randomBytes(24)),
      code_challenge: base64url(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256", ext_agent_host_id: state.hostId,
    });
    if (!state.clientId) params.set("agent_name_hint", "OwnScreen");
    try {
      const query = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new HelperError("timeout", "The sign-in was not completed in time.")), SIGN_IN_TIMEOUT);
        server.on("request", (request, response) => {
          const url = new URL(request.url, redirectUri);
          if (url.pathname !== "/auth/callback") { response.writeHead(404).end(); return; }
          const query = url.searchParams;
          const valid = query.get("state") === expected;
          response.writeHead(valid ? 200 : 400, { "Content-Type": "text/html; charset=utf-8" });
          response.end(callbackPage(valid && !query.get("error") ? "Signed in. You can close this tab and return to OwnScreen." : "Sign-in was not completed. Return to OwnScreen and try again."));
          if (!valid) return;
          clearTimeout(timer);
          resolve(query);
        });
        openUrl(AUTH + "/api/accounts/authorize?" + params).catch(reject);
      });
      if (query.get("error")) throw new HelperError("signin_cancelled", "Sign-in was cancelled.");
      const clientId = query.get("client_id") || state.clientId;
      if (!clientId || (state.clientId && clientId !== state.clientId)) throw new HelperError("failed", "OpenAI returned an unexpected app registration.");
      const tokens = await tokenRequest({ grant_type: "authorization_code", client_id: clientId, code: query.get("code"),
        code_verifier: verifier, redirect_uri: redirectUri, resource: API });
      if (!String(tokens.scope || "").split(" ").includes("chatgpt.tokens.use.direct"))
        throw new HelperError("not_eligible", "This ChatGPT account cannot share its plan with apps.");
      await locked(async () => save(stored({ ...await load(), hostId: state.hostId, clientId }, tokens)));
      return { signedIn: true };
    } finally { server.close(); }
  }

  const fresh = state => state.accessToken && state.expiresAt - 60_000 > now();

  async function accessToken() {
    const state = await load();
    if (!state.refreshToken) throw new HelperError("signin_required", "Sign in with ChatGPT first.");
    if (fresh(state)) return state.accessToken;
    return locked(async () => {
      const current = await load();
      if (!current.refreshToken) throw new HelperError("signin_required", "Sign in with ChatGPT first.");
      if (fresh(current)) return current.accessToken; // another helper process refreshed meanwhile
      try {
        const tokens = await tokenRequest({ grant_type: "refresh_token", client_id: current.clientId, refresh_token: current.refreshToken, resource: API });
        const next = stored(current, tokens);
        await save(next);
        return next.accessToken;
      } catch (error) {
        if (REFRESH_FAILURES.has(error.oauthError)) await save({ hostId: current.hostId, clientId: current.clientId });
        throw error;
      }
    });
  }

  // The local session is cleared under the lock first; revoking it at OpenAI
  // happens afterwards, so a slow network never holds the lock.
  async function signOut() {
    const state = await locked(async () => {
      const current = await load();
      await save({ hostId: current.hostId, clientId: current.clientId });
      return current;
    });
    if (state.refreshToken) {
      try {
        const discovery = await (await fetcher(AUTH + "/.well-known/openid-configuration", { signal: AbortSignal.timeout(AUTH_TIMEOUT) })).json();
        if (discovery.revocation_endpoint?.startsWith(AUTH + "/")) await fetcher(discovery.revocation_endpoint, {
          method: "POST", signal: AbortSignal.timeout(AUTH_TIMEOUT), headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: state.refreshToken, token_type_hint: "refresh_token", client_id: state.clientId }),
        });
      } catch { /* Signed out on this computer even if OpenAI cannot be reached. */ }
    }
    return { signedIn: false };
  }

  async function status() {
    const state = await load();
    if (!state.refreshToken) return { signedIn: false };
    try {
      const response = await fetcher(API + "/models", { headers: { Authorization: "Bearer " + await accessToken() } });
      const body = response.ok ? await response.json() : {};
      // Documented shape: { models: [{ slug, display_name, visibility }] }; "list" marks models to offer.
      const models = (body.models || []).filter(model => model.visibility === "list").map(model => model.slug).filter(slug => typeof slug === "string" && MODEL.test(slug));
      return { signedIn: true, models };
    } catch (error) {
      if (error.code === "signin_required") return { signedIn: false };
      return { signedIn: true, models: [] };
    }
  }

  async function run({ system, text, image, model }) {
    if (!model || !MODEL.test(model)) throw new HelperError("failed", "Choose a valid model.");
    const content = [{ type: "input_text", text }];
    if (image) content.push({ type: "input_image", image_url: `data:${image.mime};base64,${image.data}` });
    const response = await fetcher(API + "/responses", {
      method: "POST", signal: AbortSignal.timeout(RUN_TIMEOUT),
      headers: { Authorization: "Bearer " + await accessToken(), "Content-Type": "application/json" },
      body: JSON.stringify({ model, instructions: system, input: [{ role: "user", content }], store: false, stream: true }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw planError(body.error?.code, response.status);
    }
    let text_ = "", buffer = "", completed = false;
    const decoder = new TextDecoder();
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let end;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (!line.startsWith("data:")) continue;
        let event;
        try { event = JSON.parse(line.slice(5)); } catch { continue; }
        if (event.type === "response.output_text.delta") text_ += event.delta || "";
        else if (event.type === "response.completed") completed = true;
        else if (event.type === "response.failed" || event.type === "error") throw planError(event.response?.error?.code || event.code);
        else if (event.type === "response.incomplete") throw planError("incomplete");
      }
      if (text_.length > 1024 ** 2) throw planError();
    }
    if (!completed || !text_.trim()) throw planError();
    return text_;
  }

  return { signIn, signOut, status, run };
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false; // not an owner record OwnScreen wrote
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; }
}

function planError(code = "", status = 0) {
  if (code === "subscription_sharing_usage_limit_exceeded" || status === 429) return new HelperError("usage_limit", "The ChatGPT plan's usage limit is reached. Try again later.");
  if (code === "subscription_sharing_user_not_eligible") return new HelperError("not_eligible", "This ChatGPT account cannot share its plan with apps.");
  if (status === 401 || code === "subscription_sharing_invalid_user") return new HelperError("signin_required", "Sign in with ChatGPT again.");
  if (code === "subscription_sharing_unsupported_capability") return new HelperError("failed", "The selected model does not support this request.");
  return new HelperError("failed", "The AI request could not be completed. Check the selected model and try again.");
}
