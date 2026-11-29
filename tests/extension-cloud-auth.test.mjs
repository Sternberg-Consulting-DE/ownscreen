import assert from "node:assert/strict";
import { test } from "node:test";
import { configuredCloudProviderIds, createCloudStorage, requestCloudPermissions } from "../chrome-extension/cloud-storage.js";

const clientId = "123-extension.apps.googleusercontent.com";
const scope = "https://www.googleapis.com/auth/drive.file";
const driveUrl = "https://drive.google.com/file/d/recording/view";
const managed = { clientId, managed: true, accountId: "original-account" };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

function setup({ saved, customId, issueToken = () => ({ token: "google-access", grantedScopes: [scope] }), authFlow, respond, permission = () => true } = {}) {
  const local = {
    cloudClientIds: customId ? { gdrive: customId } : {},
    cloudTokens: saved ? { gdrive: saved } : {},
  };
  const requests = { tokens: [], removed: [], web: [], http: [], permissions: [], clears: 0 };
  const chrome = {
    runtime: { getManifest: () => ({ oauth2: { client_id: clientId, scopes: [scope] } }) },
    storage: { local: { get: async key => ({ [key]: local[key] }), set: async values => Object.assign(local, values) } },
    identity: {
      getRedirectURL: path => `https://extension-id.chromiumapp.org/${path}`,
      getAuthToken: async options => { requests.tokens.push(options.interactive); return issueToken(options); },
      removeCachedAuthToken: async ({ token }) => { requests.removed.push(token); },
      clearAllCachedAuthTokens: async () => { requests.clears += 1; },
      launchWebAuthFlow: async options => { requests.web.push(options); return authFlow?.(options); },
    },
    permissions: {
      contains: async () => permission(),
      request: async options => { requests.permissions.push(options); return permission(); },
    },
  };
  const fetch = async (url, options) => {
    requests.http.push({ url, ...options });
    if (respond) return respond(url, options);
    return url.includes("/about?") ? json({ user: { permissionId: "original-account" } }) : json({ webViewLink: driveUrl });
  };
  return { chrome, cloud: createCloudStorage({ chrome, fetch }), local, requests };
}

test("the manifest configures Google Drive without connecting an account in the background", async () => {
  const { chrome, cloud, requests } = setup();
  assert.ok((await configuredCloudProviderIds(chrome)).includes("gdrive"));
  assert.deepEqual((await cloud.status()).gdrive, {
    name: "Google Drive", configured: true, connected: false, redirectUri: "https://extension-id.chromiumapp.org/gdrive", folder: null, folderPicker: true,
  });
  await assert.rejects(cloud.createLink("gdrive", "recording", "anyone"), /Verbinde Google Drive/);
  assert.deepEqual(requests.tokens, []);
  assert.deepEqual(requests.web, []);
  assert.deepEqual(requests.http, []);
});

test("Chrome renews the Google connection silently, with only the connected account saved", async () => {
  let token = "initial";
  const { cloud, local, requests } = setup({ issueToken: () => ({ token, grantedScopes: [scope] }) });
  await cloud.connect("gdrive");
  assert.deepEqual(local.cloudTokens.gdrive, managed);
  token = "renewed";
  assert.equal((await cloud.status()).gdrive.connected, true);
  assert.equal(await cloud.createLink("gdrive", "recording", "anyone"), driveUrl);
  assert.deepEqual(requests.tokens, [true, false, false, false]);
  assert.deepEqual(requests.http.filter(call => call.url.includes("/about?")).map(call => call.headers.Authorization), ["Bearer initial", "Bearer renewed"]);
  assert.equal(requests.http.at(-1).headers.Authorization, "Bearer renewed");
  assert.deepEqual(requests.web, []);
});

test("an expired Google connection requiring user interaction is reported and never prompts in the background", async () => {
  const { cloud, requests } = setup({ saved: managed, issueToken: () => { throw new Error("No OAuth approval"); } });
  const state = (await cloud.status()).gdrive;
  assert.equal(state.connected, false);
  assert.equal(state.reconnectRequired, true);
  await assert.rejects(cloud.createLink("gdrive", "recording", "anyone"), /Verbinde Google Drive/);
  assert.deepEqual(requests.tokens, [false, false]);
  assert.deepEqual(requests.web, []);
  assert.deepEqual(requests.http, []);
});

test("a Drive API 401 discards the cached Google token and silently retries once", async () => {
  const tokens = ["cached", "replacement", "replacement"];
  const { cloud, requests } = setup({ saved: managed, issueToken: () => ({ token: tokens.shift() }), respond: (url, options) => {
    if (url.includes("/about?")) return json({ user: { permissionId: managed.accountId } });
    if (options.headers.Authorization === "Bearer cached") return json({}, 401);
    return json({ webViewLink: driveUrl });
  } });
  assert.equal(await cloud.createLink("gdrive", "recording", "anyone"), driveUrl);
  assert.deepEqual(requests.removed, ["cached"]);
  assert.deepEqual(requests.tokens, [false, false, false]);
  assert.deepEqual(requests.http.filter(call => call.url.includes("/permissions?")).map(call => call.headers.Authorization), ["Bearer cached", "Bearer replacement"]);
});

test("a different account returned by Chrome cannot receive an automatic recording or sharing request", async () => {
  const { cloud, requests } = setup({ saved: managed, respond: () => json({ user: { permissionId: "different-account" } }) });
  const state = (await cloud.status()).gdrive;
  assert.equal(state.connected, false);
  assert.equal(state.reconnectRequired, true);
  await assert.rejects(cloud.upload("gdrive", new Blob(["recording"]), "recording.webm"), /Verbinde Google Drive/);
  assert.ok(requests.http.every(call => call.url.includes("/about?")));
  assert.deepEqual(requests.tokens, [false, false]);
});

test("refused Drive scope never leaves a connected flag or caches the denied token", async () => {
  const { cloud, local, requests } = setup({ issueToken: () => ({ token: "denied", grantedScopes: [] }) });
  await assert.rejects(cloud.connect("gdrive"), /Google hat keinen Zugriff erteilt/);
  assert.equal(local.cloudTokens.gdrive, undefined);
  assert.deepEqual(requests.removed, ["denied"]);
  assert.deepEqual(requests.http, []);
});

test("changing a custom client drops the prior Google consent state before a new connection", async () => {
  const { cloud, local, requests } = setup({ saved: managed });
  local.cloudTokens.onedrive = { refreshToken: "microsoft-refresh" };
  await cloud.setClientId("gdrive", "custom-client");
  assert.equal(local.cloudClientIds.gdrive, "custom-client");
  assert.equal(local.cloudTokens.gdrive, undefined);
  assert.equal(local.cloudTokens.onedrive.refreshToken, "microsoft-refresh");
  assert.equal(requests.clears, 1);
  assert.equal((await cloud.status()).gdrive.connected, false);
  assert.deepEqual(requests.tokens, []);
});

test("an expired custom Google web client can renew silently and verifies the registered redirect", async () => {
  const { cloud, local, requests } = setup({
    customId: "custom-client",
    saved: { accessToken: "expired", expiresAt: 0 },
    authFlow: ({ url }) => {
      const request = new URL(url);
      assert.equal(request.searchParams.get("prompt"), "none");
      return `${request.searchParams.get("redirect_uri")}#access_token=valid&state=${request.searchParams.get("state")}`;
    },
  });
  assert.equal((await cloud.status()).gdrive.connected, true);
  assert.equal(local.cloudTokens.gdrive.accessToken, "valid");
  assert.deepEqual(requests.tokens, []);
  assert.equal(requests.web[0].interactive, false);
});

test("declining the browser permission fails before any Google account sign-in", async () => {
  const { chrome, cloud, requests } = setup({ saved: managed, permission: () => false });
  await assert.rejects(requestCloudPermissions("gdrive", chrome), /Erlaube den Zugriff auf Google Drive/);
  assert.deepEqual(requests.permissions, [{ origins: ["https://www.googleapis.com/*"] }]);
  assert.equal((await cloud.status()).gdrive.reconnectRequired, true);
  assert.deepEqual(requests.tokens, []);
});

test("sign-in errors from Chrome and the providers are shown as plain German sentences", async () => {
  const { cloudErrorText } = await import("../chrome-extension/cloud-share.js");
  assert.equal(cloudErrorText(new Error("The user did not approve access."), "Google Drive"),
    "Die Anmeldung bei Google Drive wurde abgebrochen. Versuche es erneut, wenn du bereit bist.");
  assert.equal(cloudErrorText(new Error("Authorization page could not be loaded."), "OneDrive"),
    "OneDrive ist gerade nicht erreichbar. Prüfe die Internetverbindung und versuche es erneut.");
  assert.equal(cloudErrorText(new Error("Erlaube den Zugriff auf OneDrive, um dein Konto zu verbinden."), "OneDrive"),
    "Erlaube den Zugriff auf OneDrive, um dein Konto zu verbinden.");
  assert.equal(cloudErrorText(new Error("invalid_client"), "OneDrive"), "Die Anmeldung bei OneDrive hat nicht geklappt. Versuche es erneut.");
  const blocked = "Google hat die Anmeldung blockiert, weil die App noch nicht freigegeben ist. Wähle vorerst einen anderen Speicherort.";
  for (const message of ["OAuth2 request failed: Service responded with error: 'access_denied'", "Error 403: access_denied",
    "This app is blocked", "Access blocked: OwnScreen has not completed the Google verification process", "admin_policy_enforced"])
    assert.equal(cloudErrorText(new Error(message), "Google Drive"), blocked, message);
  assert.match(cloudErrorText(new Error("unauthorized_client"), "OneDrive"), /^Microsoft hat die Anmeldung blockiert/);
});

const REVOKE = "https://oauth2.googleapis.com/revoke";
test("disconnecting Google revokes the grant at Google before forgetting it locally", async () => {
  const { cloud, local, requests } = setup({ saved: managed, respond: url => url.includes("/about?") ? json({ user: { permissionId: "original-account" } }) : json({}) });
  local.cloudFolders = { gdrive: { id: "folder1", name: "OwnScreen" } };
  assert.deepEqual(await cloud.disconnect("gdrive"), { revoked: true });
  assert.deepEqual(requests.tokens, [false]);
  assert.deepEqual(requests.http.map(entry => entry.url), ["https://www.googleapis.com/drive/v3/about?fields=user(permissionId)", REVOKE]);
  assert.equal(requests.http[1].method, "POST");
  assert.equal(new URLSearchParams(requests.http[1].body).get("token"), "google-access");
  assert.equal(local.cloudTokens.gdrive, undefined);
  assert.equal(local.cloudFolders.gdrive, undefined);
  assert.equal(requests.clears, 1);
});

test("Google is disconnected locally even when the revocation fails", async () => {
  for (const respond of [() => json({ error: "invalid_token" }, 400), () => { throw new TypeError("Failed to fetch"); }]) {
    const { cloud, local, requests } = setup({ saved: managed, respond });
    assert.deepEqual(await cloud.disconnect("gdrive"), { revoked: false });
    assert.equal(local.cloudTokens.gdrive, undefined);
    assert.equal(requests.clears, 1);
  }
  const { cloud, local, requests } = setup({ saved: managed, issueToken: () => { throw new Error("No OAuth approval"); } });
  assert.deepEqual(await cloud.disconnect("gdrive"), { revoked: false });
  assert.equal(local.cloudTokens.gdrive, undefined);
  assert.deepEqual(requests.http, []);
});

test("a custom Google client revokes its saved access token", async () => {
  const { cloud, local, requests } = setup({ customId: "custom-client", saved: { clientId: "custom-client", accessToken: "custom-access", expiresAt: Date.now() + 3600000 }, respond: () => json({}) });
  assert.deepEqual(await cloud.disconnect("gdrive"), { revoked: true });
  assert.deepEqual(requests.tokens, []);
  assert.equal(new URLSearchParams(requests.http[0].body).get("token"), "custom-access");
  assert.equal(local.cloudTokens.gdrive, undefined);
});

test("Google is never revoked for another Chrome account than the connected one", async () => {
  const { cloud, local, requests } = setup({ saved: managed, respond: url => url.includes("/about?") ? json({ user: { permissionId: "other-account" } }) : json({}) });
  assert.deepEqual(await cloud.disconnect("gdrive"), { revoked: false });
  assert.equal(requests.http.some(entry => entry.url === REVOKE), false);
  assert.equal(local.cloudTokens.gdrive, undefined);
});

test("the local disconnect is saved before Google is contacted, and the request can time out", async () => {
  let local;
  const seen = [];
  const env = setup({ saved: managed, respond: (url, options) => {
    seen.push({ url, token: local.cloudTokens.gdrive, folder: local.cloudFolders?.gdrive, signal: options?.signal });
    return url.includes("/about?") ? json({ user: { permissionId: "original-account" } }) : json({});
  } });
  local = env.local;
  local.cloudFolders = { gdrive: { id: "folder1", name: "OwnScreen" } };
  assert.deepEqual(await env.cloud.disconnect("gdrive"), { revoked: true });
  assert.deepEqual(seen.map(entry => [entry.token, entry.folder]), [[undefined, undefined], [undefined, undefined]]);
  assert.ok(seen.every(entry => entry.signal instanceof AbortSignal));
});

test("a Chrome token request that never answers does not keep Google connected or block the provider", async () => {
  const { chrome, local, requests } = setup({ saved: managed, issueToken: () => new Promise(() => {}) });
  const cloud = createCloudStorage({ chrome, fetch: async () => json({}), revokeTimeoutMs: 20 });
  const keepAlive = setInterval(() => {}, 1000); // Node does not wait for AbortSignal.timeout on its own.
  try { assert.deepEqual(await cloud.disconnect("gdrive"), { revoked: false }); } finally { clearInterval(keepAlive); }
  assert.equal(local.cloudTokens.gdrive, undefined);
  assert.equal(requests.clears, 1);
});
