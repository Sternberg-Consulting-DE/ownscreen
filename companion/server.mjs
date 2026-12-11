import { ConfidentialClientApplication } from "@azure/msal-node";
import { createGraphMailer } from "./lib/mailer.mjs";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve, join, extname } from "node:path";
import {
  createHmac,
  randomBytes,
  timingSafeEqual,
  createHash,
} from "node:crypto";
import {
  MediaService,
  HttpError,
  sendJson,
  serveFile,
} from "./lib/media-service.mjs";
const companionDir = fileURLToPath(new URL(".", import.meta.url));
const rootDir = resolve(companionDir, "..");
const webDir = join(companionDir, "web");
const port = Number(getArgValue("--port") || process.env.PORT || 5173);
const appBaseUrl = trimTrailingSlash(
  process.env.PUBLIC_APP_URL ||
    process.env.PUBLIC_RECORDINGS_BASE_URL ||
    `http://127.0.0.1:${port}`,
);
const localMode = parseBoolean(process.env.LOCAL_MODE);
const authEnabled = parseBoolean(process.env.AUTH_ENABLED) || !localMode;
const allowedEmailDomain = normalizeDomain(
  process.env.AUTH_ALLOWED_DOMAIN || "sternberg-consulting.com",
);
const microsoftTenantId = process.env.MICROSOFT_TENANT_ID || "";
const microsoftClientId = process.env.MICROSOFT_CLIENT_ID || "";
const microsoftClientSecret = process.env.MICROSOFT_CLIENT_SECRET || "";
const authCookieSecret =
  process.env.AUTH_COOKIE_SECRET ||
  (localMode ? randomBytes(32).toString("hex") : "");
const authConfigured = Boolean(
  microsoftTenantId &&
    microsoftClientId &&
    microsoftClientSecret &&
    authCookieSecret.length >= 32,
);
const authSessionMaxAgeSeconds = Math.min(
  86400,
  Math.max(300, Number(process.env.AUTH_SESSION_MAX_AGE_SECONDS || 28800)),
);
const authCookieSecure = appBaseUrl.startsWith("https:");
const sessionCookieName = "screenrecorder_session",
  oauthCookieName = "screenrecorder_oauth";
const authScopes = ["openid", "profile", "email"];
const deepgramApiKey =
  process.env.DEEPGRAM_API_KEY || process.env.DEEPGRAMM_API_KEY || "";
if (
  (!authEnabled &&
    (!localMode || !isLocalHostname(new URL(appBaseUrl).hostname))) ||
  (authEnabled && !authConfigured) ||
  (!isLocalHostname(new URL(appBaseUrl).hostname) && !authCookieSecure)
) {
  console.error(
    "Refusing unsafe deployment: configure Microsoft authentication and HTTPS; anonymous access requires LOCAL_MODE=1 with a loopback URL.",
  );
  process.exit(1);
}
const msalClient = authEnabled
  ? new ConfidentialClientApplication({
      auth: {
        clientId: microsoftClientId,
        authority: `https://login.microsoftonline.com/${microsoftTenantId}`,
        clientSecret: microsoftClientSecret,
      },
      system: { loggerOptions: { piiLoggingEnabled: false } },
    })
  : null;
const mailSender = String(process.env.MAIL_SENDER || "").trim();
const mailer =
  msalClient && mailSender
    ? createGraphMailer({ msal: msalClient, sender: mailSender })
    : null;
const media = new MediaService({
  root: resolve(process.env.RECORDINGS_DIR || join(rootDir, "recordings")),
  base: appBaseUrl,
  secret: authCookieSecret,
  secure: authCookieSecure,
  allowedDomain: allowedEmailDomain,
  mailer,
});
await media.init();
const assets = new Map(
  [
    "index.html",
    "styles.css",
    "app.js",
    "app-recording.js",
    "app-library.js",
    "app-crop.js",
    "features.js",
    "theme.js",
    "ai-ui.js",
    "ai-ui.css",
    "capture.js",
    "extension-import.js",
    "compositor.js",
    "share.js",
    "vendor/lucide.js",
  ].map((p) => ["/" + p, join(webDir, p)]),
);
assets.set("/", join(webDir, "index.html"));
// The web recorder shares the extension's design tokens, app header, customizable-select styles and icons.
assets.set("/select.css", join(rootDir, "chrome-extension/select.css"));
assets.set("/tokens.css", join(rootDir, "chrome-extension/tokens.css"));
assets.set("/app-header.css", join(rootDir, "chrome-extension/app-header.css"));
for (const icon of ["chevron-down", "check"]) assets.set(`/icons/${icon}.svg`, join(rootDir, `chrome-extension/icons/${icon}.svg`));
assets.set("/downloads/screenrecorder-chrome.zip", join(rootDir, "artifacts/ScreenRecorder-Chrome.zip"));
const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".zip": "application/zip",
  ".svg": "image/svg+xml",
};
const trustedHosts = new Set([
  new URL(appBaseUrl).host,
  `127.0.0.1:${port}`,
  `localhost:${port}`,
  ...(process.env.TRUSTED_HOSTS || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean),
]);
const server = createServer(async (request, response) => {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader(
    "Permissions-Policy",
    "camera=(self), microphone=(self), display-capture=(self)",
  );
  response.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; worker-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  );
  response.setHeader("Cache-Control", "no-store");
  if (authCookieSecure)
    response.setHeader("Strict-Transport-Security", "max-age=31536000");
  try {
    if (!trustedHosts.has(request.headers.host))
      throw new HttpError(403, "Untrusted host");
    const url = new URL(request.url || "/", appBaseUrl);
    const expectedOrigin =
      isLocalHostname(url.hostname) &&
      isLocalHostname(String(request.headers.host).split(":")[0])
        ? `http://${request.headers.host}`
        : new URL(appBaseUrl).origin;
    if (
      !["GET", "HEAD"].includes(request.method) &&
      ((request.headers.origin && request.headers.origin !== expectedOrigin) ||
        request.headers["sec-fetch-site"] === "cross-site")
    )
      throw new HttpError(403, "Untrusted origin");
    if (url.pathname === "/api/version" && request.method === "GET")
      return sendJson(response, 200, {
        commit:
          process.env.RELEASE_COMMIT ||
          (
            await readFile(join(rootDir, "release.json"), "utf8")
              .then(JSON.parse)
              .catch(() => ({ commit: "development" }))
          ).commit,
        version: 2,
      });
    if (url.pathname === "/api/auth/session" && request.method === "GET")
      return await sendAuthSession(request, response);
    if (authEnabled && request.method === "GET" && url.pathname === "/login")
      return await handleLogin(url, response);
    if (
      authEnabled &&
      request.method === "GET" &&
      url.pathname === "/auth/callback"
    )
      return await handleAuthCallback(request, url, response);
    if (authEnabled && request.method === "GET" && url.pathname === "/logout")
      return handleLogout(response);
    const session = authEnabled
      ? getSessionFromRequest(request)
      : { email: "local@localhost", name: "Local user" };
    if (await media.publicRoute(request, response, url, session)) return;
    if (
      ["/tokens.css", "/app-header.css", "/styles.css", "/share.js", "/theme.js"].includes(url.pathname) &&
      ["GET", "HEAD"].includes(request.method)
    )
      return await serveFile(request, response, assets.get(url.pathname), contentTypes[extname(url.pathname)]);
    if (!session) return handleUnauthenticatedRequest(request, url, response);
    if (url.pathname === "/api/users") await media.rememberUser(session);
    if (await media.route(request, response, url, session.email.toLowerCase()))
      return;
    if (!["GET", "HEAD"].includes(request.method))
      throw new HttpError(405, "Method not allowed");
    const asset = assets.get(url.pathname);
    if (!asset) throw new HttpError(404, "Not found");
    await serveFile(
      request,
      response,
      asset,
      contentTypes[extname(asset)],
      asset.endsWith(".zip") ? "ScreenRecorder-Chrome.zip" : undefined,
    );
  } catch (error) {
    if (response.headersSent) {
      response.destroy();
      return;
    }
    if (!(error instanceof HttpError))
      console.error("Request failed:", error.message);
    sendJson(response, error.status || 500, {
      error: error.status ? error.message : "Server error",
    });
  }
});
server.listen(port, "127.0.0.1", () =>
  console.log(`Screen Recorder running at http://127.0.0.1:${port}/`),
);

async function sendAuthSession(request, response) {
  const session =
    authEnabled && authConfigured ? getSessionFromRequest(request) : null;
  const hasLoggedInUser = Boolean(authEnabled && authConfigured && session);
  if (session) await media.rememberUser(session);
  sendJson(response, 200, {
    authEnabled,
    configured: !authEnabled || authConfigured,
    authenticated: authEnabled ? Boolean(session) : true,
    allowedDomain: allowedEmailDomain,
    user: session ? { email: session.email, name: session.name } : null,
    transcriptionConfigured: Boolean(deepgramApiKey),
    canCreateTranscripts: Boolean(
      (hasLoggedInUser || localMode) && deepgramApiKey,
    ),
    canDownloadTranscripts: hasLoggedInUser || localMode,
  });
}

async function handleLogin(requestUrl, response) {
  if (!authConfigured || !msalClient) {
    sendAuthSetupPage(response);
    return;
  }

  const returnTo = getSafeReturnTo(
    requestUrl.searchParams.get("returnTo") || "/",
  );
  const state = randomToken(18);
  const nonce = randomToken(18);
  const verifier = randomToken(32);
  const oauthCookie = signPayload({
    verifier,
    state,
    nonce,
    returnTo,
    exp: Date.now() + 10 * 60 * 1000,
  });
  const authUrl = await msalClient.getAuthCodeUrl({
    scopes: authScopes,
    redirectUri: getRedirectUri(),
    state,
    nonce,
    prompt: "select_account",
    codeChallenge: createHash("sha256").update(verifier).digest("base64url"),
    codeChallengeMethod: "S256",
  });

  redirect(response, authUrl, [
    serializeCookie(oauthCookieName, oauthCookie, {
      httpOnly: true,
      maxAge: 10 * 60,
      sameSite: "Lax",
    }),
  ]);
}

async function handleAuthCallback(request, requestUrl, response) {
  if (!authConfigured || !msalClient) {
    sendAuthSetupPage(response);
    return;
  }

  const callbackError = requestUrl.searchParams.get("error");
  if (callbackError) {
    sendSimpleHtml(
      response,
      403,
      "Login failed",
      requestUrl.searchParams.get("error_description") || callbackError,
    );
    return;
  }

  const oauthState = readSignedPayload(getCookie(request, oauthCookieName));
  const returnedState = requestUrl.searchParams.get("state") || "";
  const code = requestUrl.searchParams.get("code") || "";
  if (
    !oauthState ||
    !returnedState ||
    returnedState !== oauthState.state ||
    !code
  ) {
    sendSimpleHtml(
      response,
      403,
      "Login expired",
      "Please start the Microsoft login again.",
    );
    return;
  }

  const tokenResponse = await msalClient.acquireTokenByCode({
    code,
    codeVerifier: oauthState.verifier,
    nonce: oauthState.nonce,
    scopes: authScopes,
    redirectUri: getRedirectUri(),
  });
  const claims = tokenResponse.idTokenClaims || {};

  if (
    !claims.nonce ||
    claims.nonce !== oauthState.nonce ||
    claims.aud !== microsoftClientId ||
    !Number.isFinite(Number(claims.exp)) ||
    Number(claims.exp) * 1000 <= Date.now()
  ) {
    sendSimpleHtml(
      response,
      403,
      "Login rejected",
      "The Microsoft login response could not be verified.",
    );
    return;
  }

  if (isGuid(microsoftTenantId) && claims.tid !== microsoftTenantId) {
    sendSimpleHtml(
      response,
      403,
      "Login rejected",
      "This Microsoft tenant is not allowed.",
    );
    return;
  }

  const email = getUserEmail(claims, tokenResponse.account);
  if (!email || getEmailDomain(email) !== allowedEmailDomain) {
    sendSimpleHtml(
      response,
      403,
      "Access denied",
      `Only ${allowedEmailDomain} Microsoft accounts can use this recorder.`,
    );
    return;
  }

  const session = {
    email,
    name: claims.name || tokenResponse.account?.name || email,
    oid: claims.oid || tokenResponse.account?.localAccountId || "",
    tid: claims.tid || tokenResponse.account?.tenantId || "",
    exp: Date.now() + authSessionMaxAgeSeconds * 1000,
  };
  await media.rememberUser(session);
  const sessionCookie = signPayload(session);

  redirect(response, oauthState.returnTo || "/", [
    serializeCookie(sessionCookieName, sessionCookie, {
      httpOnly: true,
      maxAge: authSessionMaxAgeSeconds,
      sameSite: "Lax",
    }),
    clearCookie(oauthCookieName),
  ]);
}

function handleLogout(response) {
  const postLogoutRedirect = encodeURIComponent(`${appBaseUrl}/login`);
  const location = authConfigured
    ? `https://login.microsoftonline.com/${encodeURIComponent(
        microsoftTenantId,
      )}/oauth2/v2.0/logout?post_logout_redirect_uri=${postLogoutRedirect}`
    : "/";
  redirect(response, location, [
    clearCookie(sessionCookieName),
    clearCookie(oauthCookieName),
  ]);
}

function handleUnauthenticatedRequest(request, requestUrl, response) {
  if (requestUrl.pathname.startsWith("/api/")) {
    sendJson(response, 401, { error: "Authentication required" });
    return;
  }

  const returnTo = encodeURIComponent(
    getSafeReturnTo(`${requestUrl.pathname}${requestUrl.search}`),
  );
  redirect(response, `/login?returnTo=${returnTo}`);
}

function getRedirectUri() {
  return `${appBaseUrl}/auth/callback`;
}

function getSessionFromRequest(request) {
  const session = readSignedPayload(getCookie(request, sessionCookieName));
  if (!session?.email || !session?.exp) return null;
  if (getEmailDomain(session.email) !== allowedEmailDomain) return null;
  return session;
}

function getUserEmail(claims, account) {
  return String(
    claims.email ||
      claims.preferred_username ||
      claims.upn ||
      claims.unique_name ||
      account?.username ||
      "",
  ).toLowerCase();
}

function getEmailDomain(email) {
  const parts = String(email || "")
    .toLowerCase()
    .split("@");
  return parts.length === 2 ? normalizeDomain(parts[1]) : "";
}

function normalizeDomain(value) {
  return String(value || "")
    .trim()
    .replace(/^@+/, "")
    .toLowerCase();
}

function isGuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value || "",
  );
}

function isPublicRecordingPath(pathname) {
  return /^\/[^/]+\.(webm|mp4)$/i.test(pathname || "");
}

function getSafeReturnTo(value) {
  const text = String(value || "/");
  if (
    !text.startsWith("/") ||
    text.startsWith("//") ||
    text.includes("\\") ||
    /[\x00-\x1f]/.test(text)
  )
    return "/";
  if (
    text.startsWith("/auth/") ||
    text.startsWith("/login") ||
    text.startsWith("/logout")
  )
    return "/";
  return text;
}

function parseBoolean(value) {
  return ["1", "true", "yes", "on"].includes(String(value || "").toLowerCase());
}

function getPositiveNumberEnv(name, fallback) {
  const value = Number(process.env[name] || fallback);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function isLocalHostname(hostname) {
  return ["localhost", "127.0.0.1", "::1"].includes(
    String(hostname || "").toLowerCase(),
  );
}

function getCookie(request, name) {
  const cookieHeader = request.headers.cookie || "";
  const cookies = cookieHeader.split(";").map((part) => part.trim());
  const prefix = `${name}=`;
  const match = cookies.find((part) => part.startsWith(prefix));
  try {
    return match ? decodeURIComponent(match.slice(prefix.length)) : "";
  } catch {
    return "";
  }
}

function signPayload(payload) {
  if (!authCookieSecret) return "";
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${encoded}.${hmac(encoded)}`;
}

function readSignedPayload(value) {
  if (!value || !authCookieSecret) return null;
  const [encoded, signature] = String(value).split(".");
  if (!encoded || !signature || !safeEqual(signature, hmac(encoded)))
    return null;

  try {
    const payload = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    );
    if (!Number.isFinite(payload.exp) || Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

function hmac(value) {
  return createHmac("sha256", authCookieSecret)
    .update(value)
    .digest("base64url");
}

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(left || "");
  const rightBuffer = Buffer.from(right || "");
  return (
    leftBuffer.length === rightBuffer.length &&
    timingSafeEqual(leftBuffer, rightBuffer)
  );
}

function serializeCookie(name, value, options = {}) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    `SameSite=${options.sameSite || "Lax"}`,
  ];
  if (options.httpOnly !== false) parts.push("HttpOnly");
  if (authCookieSecure) parts.push("Secure");
  if (Number.isFinite(options.maxAge))
    parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`);
  return parts.join("; ");
}

function clearCookie(name) {
  return serializeCookie(name, "", {
    maxAge: 0,
    httpOnly: true,
    sameSite: "Lax",
  });
}

function redirect(response, location, cookies = []) {
  const headers = { Location: location };
  if (cookies.length) headers["Set-Cookie"] = cookies;
  response.writeHead(302, headers);
  response.end();
}

function sendAuthSetupPage(response) {
  sendSimpleHtml(
    response,
    503,
    "Microsoft login is not configured",
    "Set MICROSOFT_TENANT_ID, MICROSOFT_CLIENT_ID, MICROSOFT_CLIENT_SECRET, and AUTH_COOKIE_SECRET on the server.",
  );
}

function sendSimpleHtml(response, statusCode, title, message) {
  const body = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <meta name="color-scheme" content="light dark">
  <script src="/theme.js"></script>
  <link rel="stylesheet" href="/tokens.css">
  <link rel="stylesheet" href="/styles.css">
  <style>
    :root { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: var(--bg); color: var(--text); }
    body { min-height: 100vh; margin: 0; display: grid; place-items: center; padding: 24px; }
    main { width: min(560px, 100%); border: 1px solid var(--line); border-radius: 8px; background: var(--panel); padding: 28px; box-shadow: var(--shadow); }
    h1 { margin: 0 0 10px; font-size: 24px; line-height: 1.2; }
    p { margin: 0; color: var(--muted); line-height: 1.55; }
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
  </main>
</body>
</html>`;
  response.writeHead(statusCode, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  response.end(body);
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function trimTrailingSlash(value) {
  return value.replace(/\/+$/, "");
}

function randomToken(n) {
  return randomBytes(n).toString("base64url");
}
function getArgValue(name) {
  const i = process.argv.indexOf(name);
  return i < 0 ? "" : process.argv[i + 1] || "";
}
