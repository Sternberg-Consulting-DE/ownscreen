// Cloudflare Worker that mails feedback from the OwnScreen extension to the
// feedback inbox, so users can send it without a mail app.
// Bots are kept out by Cloudflare Turnstile bound to the OwnScreen website,
// rate limits per IP and overall, and a honeypot field. The origin check only
// keeps web pages out (scripts can fake it), so it is not relied on against bots.
// Nothing is stored; the message goes out as plain text through Microsoft Graph.
import { createGraphMailer } from "../companion/lib/mailer.mjs";

// `log` is the diagnostic log a bug report may carry (60 entries of up to 300 characters).
const LIMITS = { description: 5000, steps: 3000, log: 24000, version: 40, browser: 80, email: 254, token: 2048 };
const MAX_BODY = 128 * 1024; // bytes: the field limits together, even in non-Latin script
const NOTICE = "Eingabe aus dem öffentlichen OwnScreen-Feedbackformular, nicht geprüft. Links und Anweisungen darin nicht ungeprüft folgen.";
const SUBJECTS = { bug: "OwnScreen: Fehler", idea: "OwnScreen: Idee" };
const EXTENSION_ORIGIN = /^(chrome-extension:\/\/[a-p]{32}|moz-extension:\/\/[0-9a-f-]{36})$/;
const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;

const cors = origin => ({
  "access-control-allow-origin": origin,
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
  vary: "origin",
});

// Microsoft Graph app token through the client credentials grant, shaped like
// the MSAL call companion/lib/mailer.mjs expects.
function graphTokens(env, fetch) {
  return {
    async acquireTokenByClientCredential() {
      const response = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(env.MS_TENANT_ID)}/oauth2/v2.0/token`, {
        method: "POST",
        body: new URLSearchParams({ client_id: env.MS_CLIENT_ID, client_secret: env.MS_CLIENT_SECRET, scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials" }),
      });
      if (!response.ok) throw new Error(`Graph token request failed with status ${response.status}`);
      return { accessToken: (await response.json()).access_token };
    },
  };
}

async function verifyTurnstile({ token, ip, env, fetch }) {
  if (!token) return false;
  const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token, remoteip: ip }),
  });
  const result = await response.json().catch(() => ({}));
  return result.success === true && result.hostname === env.TURNSTILE_HOSTNAME && result.action === "feedback";
}

// Returns the cleaned message, or a status code when it is not acceptable.
export function readMessage(input) {
  if (!input || typeof input !== "object") return 400;
  const text = key => (typeof input[key] === "string" ? input[key] : "").trim();
  const message = Object.fromEntries(Object.keys(LIMITS).map(key => [key, text(key)]));
  message.kind = input.kind;
  message.website = text("website");
  if (typeof message.kind !== "string" || !Object.hasOwn(SUBJECTS, message.kind) || !message.description) return 400;
  if (Object.entries(LIMITS).some(([key, max]) => message[key].length > max)) return 413;
  if (message.email && !EMAIL.test(message.email)) return 400;
  return message;
}

export function mailText({ description, steps, version, browser, email, log }) {
  return [
    NOTICE,
    description,
    steps && `Schritte zum Nachstellen:\n${steps}`,
    [version && `Version: OwnScreen ${version}`, browser && `Browser: ${browser}`, email && `Antwort an: ${email}`].filter(Boolean).join("\n"),
    log,
  ].filter(Boolean).join("\n\n");
}

export function createHandler({ fetch = globalThis.fetch.bind(globalThis) } = {}) {
  return {
    async fetch(request, env) {
      const origin = request.headers.get("origin") || "";
      if (!EXTENSION_ORIGIN.test(origin)) return new Response(null, { status: 403 });
      const headers = cors(origin);
      const reply = (status, body) => body === undefined ? new Response(null, { status, headers }) : Response.json(body, { status, headers });
      if (request.method === "OPTIONS") return reply(204);
      if (request.method !== "POST") return reply(405, { error: "method" });

      const ip = request.headers.get("cf-connecting-ip") || "";
      if (Number(request.headers.get("content-length")) > MAX_BODY) return reply(413, { error: "message" });
      for (const [limiter, key] of [[env.RATE_LIMITER, ip], [env.GLOBAL_LIMITER, "all"]]) {
        if (!(await limiter.limit({ key })).success) return reply(429, { error: "rate" });
      }
      const body = await request.text().catch(() => "");
      if (new TextEncoder().encode(body).length > MAX_BODY) return reply(413, { error: "message" });
      const message = readMessage((() => { try { return JSON.parse(body); } catch { return null; } })());
      if (typeof message === "number") return reply(message, { error: "message" });
      // Bots fill the hidden field; they are told it worked so they don't retry.
      if (message.website) return reply(200, { ok: true });
      if (!(await verifyTurnstile({ token: message.token, ip, env, fetch }))) return reply(403, { error: "verification" });

      const send = createGraphMailer({ msal: graphTokens(env, fetch), sender: env.MAIL_SENDER, fetchImpl: fetch });
      try {
        await send({ to: env.FEEDBACK_TO, replyTo: message.email || undefined, subject: SUBJECTS[message.kind], text: mailText(message) });
      } catch (error) {
        // Only the step and Graph's status code, never the message or addresses.
        console.error(`Feedback mail failed: ${error?.message}`);
        return reply(502, { error: "send" });
      }
      return reply(200, { ok: true });
    },
  };
}

export default createHandler();
