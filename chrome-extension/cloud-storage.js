// OneDrive and Google Drive uploads with share links. Runs in the service
// worker. Chrome manages the built-in Google OAuth connection. Microsoft and
// custom Google client IDs use chrome.identity.launchWebAuthFlow.
import { CLOUD_CLIENT_IDS, GOOGLE_FOLDER_PICKER_URL } from "./app-config.js";
import { isEmail, normalizeEmail } from "./share-contacts.js";

// OneDrive needs multiples of 320 KiB, Google Drive multiples of 256 KiB.
// 5 MiB satisfies both and keeps each request well below their limits.
export const CHUNK_BYTES = 5 * 1024 * 1024;
export const LINK_SCOPES = ["anyone", "organization"];
// Graph's limit for the invitation message; Google takes the same text.
export const INVITE_MESSAGE_MAX = 2000;
// Google refuses a permission that expires more than a year ahead.
const MAX_EXPIRY_MS = 365 * 86400000;
const GOOGLE_CONSUMER_DOMAINS = ["gmail.com", "googlemail.com"];

// The suggested folder name; the user chooses the actual folder.
export const CLOUD_FOLDER = "OwnScreen";
const TOKENS_KEY = "cloudTokens";
const CLIENT_IDS_KEY = "cloudClientIds";
const FOLDERS_KEY = "cloudFolders";
const DRIVE_FOLDER = "application/vnd.google-apps.folder";
const INVALID_FOLDER_NAME = /[\\/:*?"<>|]/;
const MICROSOFT = "https://login.microsoftonline.com/common/oauth2/v2.0";
const GRAPH = "https://graph.microsoft.com/v1.0";
// Graph documents the blocksDownload link type only here.
const GRAPH_BETA = "https://graph.microsoft.com/beta";
const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_REVOKE = "https://oauth2.googleapis.com/revoke";
const REVOKE_TIMEOUT_MS = 8000;
const DRIVE = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
// Folders and files in shared drives answer "not found" without this flag.
const ALL_DRIVES = "supportsAllDrives=true";
const gone = error => [404, 410].includes(error?.status);
const driveFiles = (path, query = "") => `${DRIVE}/files${path}?${query ? `${query}&` : ""}${ALL_DRIVES}`;

export const CLOUD_PROVIDERS = {
  onedrive: { name: "OneDrive", scopes: "offline_access Files.ReadWrite User.Read" },
  gdrive: { name: "Google Drive", scopes: "https://www.googleapis.com/auth/drive.file" },
};
const CLOUD_ORIGINS = {
  onedrive: ["https://login.microsoftonline.com/*", "https://graph.microsoft.com/*", "https://*.up.1drv.com/*", "https://*.sharepoint.com/*"],
  gdrive: ["https://www.googleapis.com/*"],
};

function base64Url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function pkce() {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64Url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return { verifier, challenge };
}
function requireProvider(provider) {
  if (!Object.hasOwn(CLOUD_PROVIDERS, provider)) throw new Error("Unbekannter Online-Speicher.");
  return CLOUD_PROVIDERS[provider];
}
export async function requestCloudPermissions(provider, chrome = globalThis.chrome) {
  const { name } = requireProvider(provider);
  if (!await chrome.permissions.request({ origins: CLOUD_ORIGINS[provider] })) {
    throw new Error(`Erlaube den Zugriff auf ${name}, um dein Konto zu verbinden.`);
  }
}
async function failure(response, fallback) {
  let detail = "";
  try { const body = await response.json(); detail = body.error?.message || body.error_description || (typeof body.error === "string" ? body.error : ""); } catch { /* not JSON */ }
  return Object.assign(new Error(`${fallback}${detail ? ` (${detail})` : ""}`), {
    status: response.status,
    retryAfter: response.headers.get("Retry-After"),
  });
}

function resolveClient(chrome, provider, override) {
  const customId = String(override || "").trim();
  const chromeClientId = provider === "gdrive" ? chrome.runtime?.getManifest?.()?.oauth2?.client_id : "";
  const id = customId || chromeClientId || String(CLOUD_CLIENT_IDS?.[provider] || "").trim();
  return { id, managed: Boolean(chromeClientId && id === chromeClientId) };
}
async function readClient(chrome, provider) {
  const stored = (await chrome.storage.local.get(CLIENT_IDS_KEY))[CLIENT_IDS_KEY] || {};
  return resolveClient(chrome, provider, stored[provider]);
}
// Providers that can sign in: a client ID is built in or stored by an older version.
export async function configuredCloudProviderIds(chrome = globalThis.chrome) {
  const ids = await Promise.all(Object.keys(CLOUD_PROVIDERS).map(async provider => (await readClient(chrome, provider)).id ? provider : null));
  return ids.filter(Boolean);
}
export function createCloudStorage({ chrome = globalThis.chrome, fetch = globalThis.fetch.bind(globalThis), keepAlive = () => chrome.runtime.getPlatformInfo?.(), waitForRetry = ms => new Promise(resolve => setTimeout(resolve, ms)), folderPickerUrl = GOOGLE_FOLDER_PICKER_URL, revokeTimeoutMs = REVOKE_TIMEOUT_MS } = {}) {
  const storage = chrome.storage.local;
  const authQueues = new Map();
  let storageWrite = Promise.resolve();
  let verifiedGoogleAccount;

  function withProvider(provider, task) {
    const job = (authQueues.get(provider) || Promise.resolve()).then(task);
    authQueues.set(provider, job.catch(() => {}));
    return job;
  }
  async function tokens() { return (await storage.get(TOKENS_KEY))[TOKENS_KEY] || {}; }
  function writeStorage(task) {
    const job = storageWrite.then(task);
    storageWrite = job.catch(() => {});
    return job;
  }
  function saveToken(provider, token) {
    return writeStorage(async () => {
      const all = { ...await tokens() };
      if (token) all[provider] = token; else delete all[provider];
      await storage.set({ [TOKENS_KEY]: all });
    });
  }
  async function folders() { return (await storage.get(FOLDERS_KEY))[FOLDERS_KEY] || {}; }
  function saveFolder(provider, folder) {
    return writeStorage(async () => {
      const all = { ...await folders() };
      if (folder) all[provider] = folder; else delete all[provider];
      await storage.set({ [FOLDERS_KEY]: all });
    });
  }
  function folderError(code, message) { return Object.assign(new Error(message), { code }); }
  async function chosenFolder(provider) {
    const folder = (await folders())[provider];
    if (!folder?.id) throw folderError("folderRequired",
      `Wähle unter Einstellungen → Online-Speicher einen Ordner in ${CLOUD_PROVIDERS[provider].name}.`);
    return folder;
  }
  // Never fall back to another folder: forget it so the user chooses again.
  async function missingFolder(provider, folder) {
    await saveFolder(provider, null);
    return folderError("folderMissing", `Der Ordner „${folder.name}“ wurde in ${CLOUD_PROVIDERS[provider].name} nicht gefunden. Wähle unter Einstellungen → Online-Speicher einen anderen Ordner.`);
  }
  function redirectUri(provider) { return chrome.identity.getRedirectURL(provider); }
  function needsConnection(provider) {
    return new Error(`Verbinde ${CLOUD_PROVIDERS[provider].name} unter Einstellungen → Online-Speicher.`);
  }
  function requireClient(provider, client) {
    if (!client.id) throw new Error(`${CLOUD_PROVIDERS[provider].name} ist in dieser Version noch nicht eingerichtet.`);
  }
  function matchesClient(token, client) {
    if (!token || Boolean(token.managed) !== client.managed) return false;
    // Older custom and Microsoft connections predate client IDs on token records.
    return token.clientId === client.id || (!client.managed && !token.clientId);
  }
  async function googleToken(interactive) {
    const result = await chrome.identity.getAuthToken({ interactive, enableGranularPermissions: true });
    if (!result?.token || (result.grantedScopes && !result.grantedScopes.includes(CLOUD_PROVIDERS.gdrive.scopes))) {
      if (result?.token) await chrome.identity.removeCachedAuthToken({ token: result.token });
      throw new Error("Google hat keinen Zugriff erteilt.");
    }
    return result.token;
  }
  async function googleDriveAccount(accessToken) {
    if (verifiedGoogleAccount?.accessToken === accessToken) return verifiedGoogleAccount;
    const response = await fetch(`${DRIVE}/about?fields=user(permissionId)`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) throw await failure(response, "Das Google-Drive-Konto konnte nicht geprüft werden.");
    const { user } = await response.json();
    if (!user?.permissionId) throw new Error("Das Google-Drive-Konto konnte nicht geprüft werden.");
    verifiedGoogleAccount = { accessToken, accountId: user.permissionId };
    return verifiedGoogleAccount;
  }
  // Best effort: the local disconnect never depends on Google being reachable.
  async function revokeGoogle(saved) {
    try {
      const signal = AbortSignal.timeout(revokeTimeoutMs);
      const expired = new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
      expired.catch(() => {});
      if (!matchesClient(saved, await readClient(chrome, "gdrive"))) return false;
      let token = saved.accessToken;
      if (saved.managed) {
        // Chrome can take long to renew a token; the deadline covers that wait too.
        token = (await Promise.race([chrome.identity.getAuthToken({ interactive: false }), expired]))?.token;
        if (!token) return false;
        // Chrome may hand out another signed-in account's token; never revoke that one.
        const response = await fetch(`${DRIVE}/about?fields=user(permissionId)`, { headers: { Authorization: `Bearer ${token}` }, signal });
        if (!response.ok || (await response.json()).user?.permissionId !== saved.accountId) return false;
      }
      if (!token) return false;
      return (await fetch(GOOGLE_REVOKE, { method: "POST", body: new URLSearchParams({ token }), signal })).ok;
    } catch { return false; }
  }
  async function managedGoogleAccount(interactive, rejectedToken) {
    if (rejectedToken) await chrome.identity.removeCachedAuthToken({ token: rejectedToken });
    const token = await googleToken(interactive);
    try { return await googleDriveAccount(token); }
    catch (error) {
      if (error.status !== 401 || rejectedToken) throw error;
      await chrome.identity.removeCachedAuthToken({ token });
      return googleDriveAccount(await googleToken(interactive));
    }
  }

  async function authorize(provider, client, interactive) {
    const redirect = new URL(redirectUri(provider));
    const state = base64Url(crypto.getRandomValues(new Uint8Array(16)));
    const url = new URL(provider === "onedrive" ? `${MICROSOFT}/authorize` : GOOGLE_AUTH);
    const params = { client_id: client.id, redirect_uri: redirect.href, scope: CLOUD_PROVIDERS[provider].scopes, state };
    let verifier;
    if (provider === "onedrive") {
      const codes = await pkce(); verifier = codes.verifier;
      Object.assign(params, { response_type: "code", code_challenge: codes.challenge, code_challenge_method: "S256", prompt: interactive ? "select_account" : "none" });
    } else Object.assign(params, { response_type: "token", include_granted_scopes: "true", prompt: interactive ? "select_account" : "none" });
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const returned = await chrome.identity.launchWebAuthFlow({ url: url.href, interactive });
    if (!returned) throw new Error("Die Anmeldung wurde abgebrochen.");
    const result = new URL(returned);
    const values = new URLSearchParams(provider === "onedrive" ? result.search : result.hash.slice(1));
    if (result.origin !== redirect.origin || result.pathname !== redirect.pathname || values.get("state") !== state) {
      throw new Error("Die Anmeldung konnte nicht bestätigt werden.");
    }
    if (values.get("error")) throw new Error(values.get("error_description") || values.get("error"));
    if (provider === "gdrive") {
      if (!values.get("access_token")) throw new Error("Google hat keinen Zugriff erteilt.");
      return { accessToken: values.get("access_token"), expiresAt: Date.now() + (Number(values.get("expires_in")) || 3600) * 1000 };
    }
    if (!values.get("code")) throw new Error("Die Anmeldung konnte nicht bestätigt werden.");
    return microsoftToken(client, { grant_type: "authorization_code", code: values.get("code"), code_verifier: verifier, redirect_uri: redirect.href });
  }
  async function microsoftToken(client, grant) {
    const body = new URLSearchParams({ client_id: client.id, scope: CLOUD_PROVIDERS.onedrive.scopes, ...grant });
    const response = await fetch(`${MICROSOFT}/token`, { method: "POST", body });
    if (!response.ok) throw await failure(response, "Die Microsoft-Anmeldung ist fehlgeschlagen.");
    const json = await response.json();
    if (!json.access_token) throw new Error("Die Microsoft-Anmeldung ist fehlgeschlagen.");
    return { accessToken: json.access_token, refreshToken: json.refresh_token || grant.refresh_token, expiresAt: Date.now() + (Number(json.expires_in) || 3600) * 1000 };
  }
  async function silentToken(provider, client, token, rejectedToken) {
    if (!matchesClient(token, client) || token.blocked) throw needsConnection(provider);
    if (chrome.permissions?.contains && !await chrome.permissions.contains({ origins: CLOUD_ORIGINS[provider] })) {
      throw needsConnection(provider);
    }
    if (client.managed) {
      try {
        const account = await managedGoogleAccount(false, rejectedToken);
        // Chrome can choose another signed-in account after the profile changes.
        if (account.accountId === token.accountId) return account.accessToken;
      } catch { /* An explicit reconnect is required. */ }
      throw needsConnection(provider);
    }
    if (token.accessToken && token.accessToken !== rejectedToken && token.expiresAt > Date.now() + 60000) return token.accessToken;
    if (rejectedToken && token.accessToken === rejectedToken) {
      token = { ...token, accessToken: null, expiresAt: 0 };
      await saveToken(provider, token);
    }
    let renewed;
    try {
      renewed = provider === "onedrive" && token.refreshToken
        ? await microsoftToken(client, { grant_type: "refresh_token", refresh_token: token.refreshToken })
        : await authorize(provider, client, false);
    } catch { throw needsConnection(provider); }
    await saveToken(provider, { ...renewed, clientId: client.id });
    return renewed.accessToken;
  }
  function accessToken(provider, rejectedToken) {
    return withProvider(provider, async () => {
      const client = await readClient(chrome, provider);
      requireClient(provider, client);
      return silentToken(provider, client, (await tokens())[provider], rejectedToken);
    });
  }
  function blockRejectedConnection(provider, accessToken) {
    return withProvider(provider, async () => {
      const client = await readClient(chrome, provider);
      const saved = (await tokens())[provider];
      if (!matchesClient(saved, client)) return;
      if (client.managed) await chrome.identity.removeCachedAuthToken({ token: accessToken });
      else if (saved.accessToken !== accessToken) return;
      await saveToken(provider, { clientId: client.id, managed: client.managed, blocked: true });
    });
  }
  async function call(provider, url, options = {}, message = "Der Online-Speicher hat die Anfrage abgelehnt.") {
    const request = token => fetch(url, { ...options,
      headers: { Authorization: `Bearer ${token}`, ...(options.json ? { "Content-Type": "application/json" } : {}), ...options.headers },
      body: options.json ? JSON.stringify(options.json) : options.body,
    });
    let token = await accessToken(provider);
    let response = await request(token);
    if (response.status === 401) {
      token = await accessToken(provider, token);
      response = await request(token);
      if (response.status === 401) {
        await blockRejectedConnection(provider, token);
        throw needsConnection(provider);
      }
    }
    if (!response.ok) throw await failure(response, message);
    return response;
  }
  const maxUploadRetries = 4;
  const uploadTimeout = () => AbortSignal.timeout(25000);
  const smallestChunk = { onedrive: 320 * 1024, gdrive: 256 * 1024 };
  const retryableStatus = status => [408, 429, 500, 502, 503, 504].includes(status);
  const retryableNetwork = error => error instanceof TypeError || error?.name === "TimeoutError";
  async function pauseUploadRetry(attempt, retryAfter, mayHaveCompleted = false) {
    const serverDelay = /^\d+$/.test(retryAfter)
      ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
    const delay = Math.max(1000 * 2 ** attempt, serverDelay || 0);
    if (delay > 60000) throw Object.assign(new Error("Der Upload wurde unterbrochen."), { mayHaveCompleted });
    // Touch an extension API between waits to retain the service worker.
    for (let remaining = delay; remaining > 0; remaining -= 20000) {
      await keepAlive();
      await waitForRetry(Math.min(remaining, 20000));
    }
  }
  async function retryUploadRequest(request) {
    for (let attempt = 0; ; attempt += 1) {
      try { return await request(); }
      catch (error) {
        if (attempt >= maxUploadRetries || (!retryableStatus(error.status) && !retryableNetwork(error))) throw error;
        await pauseUploadRetry(attempt, error.retryAfter);
      }
    }
  }
  async function readUploadProgress(provider, response, probing) {
    if (provider === "gdrive" && response.status === 308) {
      const range = response.headers.get("Range");
      const match = /^bytes=0-(\d+)$/.exec(range);
      return { start: range ? (match ? Number(match[1]) + 1 : NaN) : 0 };
    }
    const body = await response.json();
    if (body.id && [200, 201].includes(response.status)) return { item: body };
    if (provider === "onedrive" && (response.status === 202 || probing)) {
      // Sequential uploads normally need one range. Limit a fragment to the
      // first reported gap if OneDrive already has a later range.
      const ranges = body.nextExpectedRanges?.map(range => /^(\d+)-(\d*)$/.exec(range)).filter(Boolean) || [];
      ranges.sort((a, b) => Number(a[1]) - Number(b[1]));
      return { start: Number(ranges[0]?.[1]), end: ranges[0]?.[2] ? Number(ranges[0][2]) + 1 : undefined };
    }
    return { start: NaN };
  }
  async function sendChunks(provider, uploadUrl, blob) {
    let start = 0, gapEnd = blob.size, retries = 0, probing = false, finalChunkSent = false;
    let chunkBytes = CHUNK_BYTES;
    for (;;) {
      const end = Math.min(blob.size, gapEnd, start + chunkBytes);
      const probeOneDrive = probing && provider === "onedrive";
      const options = probeOneDrive ? { method: "GET" } : {
        method: "PUT",
        headers: { "Content-Range": probing ? `bytes */${blob.size}` : `bytes ${start}-${end - 1}/${blob.size}` },
        body: probing ? undefined : blob.slice(start, end),
      };
      // These URLs already authorize the transfer. Never send the account token.
      await keepAlive();
      if (!probing) finalChunkSent = end === blob.size;
      let response;
      const signal = uploadTimeout();
      try { response = await fetch(uploadUrl, { ...options, credentials: "omit", signal }); }
      catch (error) {
        if (!signal.aborted && !retryableNetwork(error)) throw error;
        if (!probing && (signal.aborted || error.name === "TimeoutError")) chunkBytes = smallestChunk[provider];
      }
      if (response?.status === 404 || response?.status === 410) {
        throw Object.assign(new Error("Der Upload wurde unterbrochen."), { sessionExpired: true, mayHaveCompleted: finalChunkSent });
      }
      const rateLimited = provider === "gdrive" && response?.status === 403 &&
        (await response.clone().json().catch(() => null))?.error?.errors?.some(entry =>
          ["rateLimitExceeded", "userRateLimitExceeded"].includes(entry.reason));
      if (response && (response.ok || response.status === 308)) {
        const progress = await readUploadProgress(provider, response, probing).catch(error => {
          if (!signal.aborted && !(error instanceof SyntaxError) && !retryableNetwork(error)) throw error;
          return {};
        });
        if (progress.item) return progress.item;
        if (Number.isSafeInteger(progress.start) && progress.start >= start && progress.start < blob.size &&
          (progress.end === undefined || (progress.end > progress.start && progress.end <= blob.size)) &&
          (probing || progress.start > start)) {
          if (progress.start > start) retries = 0;
          start = progress.start;
          gapEnd = progress.end ?? blob.size;
          probing = false;
          continue;
        }
      } else if (response && !signal.aborted && !retryableStatus(response.status) && !rateLimited && response.status !== 416) {
        throw await failure(response, "Der Upload ist fehlgeschlagen.");
      }
      if (retries >= maxUploadRetries) {
        throw Object.assign(new Error("Der Upload wurde unterbrochen."), { mayHaveCompleted: finalChunkSent });
      }
      await pauseUploadRetry(retries++, response?.headers.get("Retry-After"), finalChunkSent);
      probing = true;
    }
  }
  async function readCloudFile(provider, url) {
    try { return await retryUploadRequest(async () => (await call(provider, url, { signal: uploadTimeout() })).json()); }
    catch (error) { if (error.status === 404) return null; throw error; }
  }
  async function uploadWithSession(provider, blob, openSession, findFile) {
    let possibleCompletion = false;
    for (let attempt = 0; ; attempt += 1) {
      try {
        const url = await retryUploadRequest(openSession);
        return await sendChunks(provider, url, blob);
      } catch (error) {
        possibleCompletion ||= error.mayHaveCompleted === true;
        if (possibleCompletion && (error.mayHaveCompleted || error.status === 409)) {
          const item = await findFile();
          if (item?.id && Number(item.size) === blob.size) return item;
        }
        if (!error.sessionExpired || attempt > 0) throw error;
      }
    }
  }

  async function uploadOneDrive(blob, filename) {
    const folder = await chosenFolder("onedrive");
    // Recovery checks this exact path even when the last response was lost.
    // A unique name keeps concurrent uploads of equally sized recordings apart.
    const dot = filename.lastIndexOf(".");
    const suffix = ` (${crypto.randomUUID()})`;
    const target = dot < 0 ? filename + suffix : filename.slice(0, dot) + suffix + filename.slice(dot);
    const fileUrl = `${GRAPH}/me/drive/items/${encodeURIComponent(folder.id)}:/${encodeURIComponent(target)}`;
    const findFile = () => readCloudFile("onedrive", `${fileUrl}?$select=id,name,size,webUrl,cTag`);
    async function openSession() {
      let response;
      try {
        response = await call("onedrive", `${fileUrl}:/createUploadSession`, {
          method: "POST", signal: uploadTimeout(), json: { item: { "@microsoft.graph.conflictBehavior": "fail" } },
        }, "OneDrive konnte den Upload nicht starten.");
      } catch (error) {
        if (error.status !== 404) throw error;
        throw await missingFolder("onedrive", folder);
      }
      const { uploadUrl } = await response.json();
      if (!uploadUrl) throw new Error("OneDrive hat keine Upload-Adresse geliefert.");
      return uploadUrl;
    }
    const item = await uploadWithSession("onedrive", blob, openSession, findFile);
    return { itemId: item.id, webUrl: item.webUrl, name: item.name, folderId: folder.id, ...(item.cTag ? { revision: item.cTag } : {}) };
  }
  const graphItem = id => id ? `${GRAPH}/me/drive/items/${encodeURIComponent(id)}` : `${GRAPH}/me/drive/root`;
  function graphFolder(item) {
    if (item.root) return { id: item.id, name: "OneDrive", path: "/" };
    const parent = String(item.parentReference?.path || "").replace(/^.*?root:/, "");
    let decoded = parent;
    try { decoded = decodeURIComponent(parent); } catch { /* keep as sent */ }
    return { id: item.id, name: item.name, path: `${decoded}/${item.name}` };
  }
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
  async function listOneDriveFolders(parentId) {
    const base = graphItem(parentId);
    const open = await (await call("onedrive", `${base}?$select=id,name,root,folder,parentReference`, {}, "Der Ordner in OneDrive konnte nicht geöffnet werden.")).json();
    const children = [];
    for (let url = `${base}/children?$select=id,name,folder&$top=200`; url;) {
      const page = await (await call("onedrive", url, {}, "Die Ordner in OneDrive konnten nicht geladen werden.")).json();
      children.push(...(page.value || []).filter(item => item.folder).map(({ id, name }) => ({ id, name })));
      url = page["@odata.nextLink"];
    }
    return { folder: graphFolder(open), folders: children.sort(byName) };
  }
  function folderName(value) {
    const name = String(value || "").trim();
    if (!name) throw new Error("Gib einen Namen für den neuen Ordner ein.");
    if (INVALID_FOLDER_NAME.test(name) || /\.$/.test(name)) throw new Error('Der Ordnername darf diese Zeichen nicht enthalten: \\ / : * ? " < > | und nicht mit einem Punkt enden.');
    if (name.length > 200) throw new Error("Der Ordnername ist zu lang.");
    return name;
  }
  async function createOneDriveFolder(parentId, value) {
    const name = folderName(value);
    try {
      const response = await call("onedrive", `${graphItem(parentId)}/children?$select=id,name,parentReference`, {
        method: "POST", json: { name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" },
      }, "Der Ordner in OneDrive konnte nicht angelegt werden.");
      return graphFolder(await response.json());
    } catch (error) {
      if (error.status === 409) throw new Error(`Ein Ordner „${name}“ existiert bereits. Öffne ihn oder wähle einen anderen Namen.`);
      throw error;
    }
  }
  async function readOneDriveFolder(id) {
    const item = await (await call("onedrive", `${graphItem(id)}?$select=id,name,root,folder,parentReference`, {}, "Der Ordner in OneDrive wurde nicht gefunden.")).json();
    if (!item.folder && !item.root) throw new Error("Das ist kein Ordner. Wähle einen Ordner aus.");
    return graphFolder(item);
  }
  const driveFields = "id,name,mimeType,trashed,capabilities(canAddChildren)";
  const driveFolderEntry = item => ({ id: item.id, name: item.name, path: item.name });
  async function readDriveFolder(id) {
    const item = await (await call("gdrive", driveFiles(`/${encodeURIComponent(id)}`, `fields=${driveFields}`), {}, "Der Ordner in Google Drive wurde nicht gefunden.")).json();
    if (item.mimeType !== DRIVE_FOLDER) throw new Error("Das ist kein Ordner. Wähle einen Ordner aus.");
    if (item.trashed) throw new Error("Der Ordner liegt im Papierkorb. Wähle einen anderen Ordner.");
    // Shared folders may be read-only; refuse them now instead of at the first upload.
    if (item.capabilities?.canAddChildren === false) throw new Error("Du darfst in diesem Ordner nichts speichern. Wähle einen anderen Ordner.");
    return driveFolderEntry(item);
  }
  async function createDriveFolder(parentId = "root", value) {
    const name = folderName(value);
    // Drive allows equal names, so reuse a folder OwnScreen already made here.
    const quoted = text => `'${text.replace(/[\\']/g, "\\$&")}'`;
    const query = `name=${quoted(name)} and mimeType='${DRIVE_FOLDER}' and ${quoted(parentId)} in parents and trashed=false`;
    const found = await (await call("gdrive", driveFiles("", `q=${encodeURIComponent(query)}&fields=files(id,name)&spaces=drive&corpora=allDrives&includeItemsFromAllDrives=true`), {}, "Die Ordner in Google Drive konnten nicht geladen werden.")).json();
    if (found.files?.[0]?.id) return driveFolderEntry(found.files[0]);
    const created = await (await call("gdrive", driveFiles("", "fields=id,name"), { method: "POST",
      json: { name, mimeType: DRIVE_FOLDER, parents: [parentId] } }, "Der Ordner in Google Drive konnte nicht angelegt werden.")).json();
    return driveFolderEntry(created);
  }
  async function driveUploadFolder() {
    const folder = await chosenFolder("gdrive");
    let item;
    try {
      item = await retryUploadRequest(async () =>
        (await call("gdrive", driveFiles(`/${encodeURIComponent(folder.id)}`, `fields=${driveFields}`), { signal: uploadTimeout() })).json());
    } catch (error) { if (error.status !== 404) throw error; }
    if (!item || item.trashed || item.mimeType !== DRIVE_FOLDER) throw await missingFolder("gdrive", folder);
    return folder.id;
  }
  // Google's Picker runs on the OwnScreen website, because extensions may not
  // load Google's script. The page receives the token only in its fragment.
  async function pickDriveFolder() {
    if (!folderPickerUrl) throw new Error("Die Ordnerauswahl von Google Drive ist in dieser Version nicht eingerichtet.");
    const token = await accessToken("gdrive");
    const client = await readClient(chrome, "gdrive");
    const state = base64Url(crypto.getRandomValues(new Uint8Array(16)));
    const redirect = new URL(chrome.identity.getRedirectURL("gdrive-folder"));
    const page = new URL(folderPickerUrl);
    // drives=1: this build can save into shared drives, so the page may offer them.
    page.hash = new URLSearchParams({ access_token: token, state, redirect_uri: redirect.href, app_id: client.id.split("-")[0], drives: "1" }).toString();
    let reply;
    try { reply = new URL(await chrome.identity.launchWebAuthFlow({ url: page.href, interactive: true })); }
    catch (error) {
      if (/did not approve|cancel|closed/i.test(error?.message || "")) return null;
      throw error;
    }
    const values = new URLSearchParams(reply.hash.slice(1));
    if (reply.origin !== redirect.origin || reply.pathname !== redirect.pathname || values.get("state") !== state) {
      throw new Error("Die Auswahl konnte nicht bestätigt werden.");
    }
    return values.get("folder") || null;
  }
  async function uploadDrive(blob, filename) {
    const parent = await driveUploadFolder();
    // The same generated ID can be reused after a lost response or expired
    // session, even if Drive already committed the file.
    const generated = await retryUploadRequest(async () =>
      (await call("gdrive", `${DRIVE}/files/generateIds?count=1&space=drive`, { signal: uploadTimeout() })).json());
    const id = generated.ids?.[0];
    if (!id) throw new Error("Google Drive hat keine Datei-ID geliefert.");
    const mimeType = blob.type || "application/octet-stream";
    const fields = "id,name,size,webViewLink,headRevisionId";
    const findFile = () => readCloudFile("gdrive", driveFiles(`/${encodeURIComponent(id)}`, `fields=${fields}`));
    async function openSession() {
      let response;
      try {
        response = await call("gdrive", `${DRIVE_UPLOAD}?uploadType=resumable&fields=${fields}&${ALL_DRIVES}`, {
          method: "POST", signal: uploadTimeout(), json: { id, name: filename, parents: [parent], mimeType },
          headers: { "X-Upload-Content-Type": mimeType, "X-Upload-Content-Length": String(blob.size) },
        }, "Google Drive konnte den Upload nicht starten.");
      } catch (error) {
        if (error.status === 409) error.mayHaveCompleted = true;
        throw error;
      }
      const uploadUrl = response.headers.get("Location");
      if (!uploadUrl) throw new Error("Google Drive hat keine Upload-Adresse geliefert.");
      return uploadUrl;
    }
    const item = await uploadWithSession("gdrive", blob, openSession, findFile);
    return { itemId: item.id, webUrl: item.webViewLink, name: item.name, folderId: parent, ...(item.headRevisionId ? { revision: item.headRevisionId } : {}) };
  }

  // Settings checked before anything is shared. blockDownload stays undefined when not given.
  function shareSettings({ expiresAt, blockDownload } = {}) {
    let expiry = null;
    if (expiresAt) {
      const time = Date.parse(expiresAt);
      if (!(time > Date.now())) throw new Error("Wähle ein Ablaufdatum in der Zukunft.");
      if (time - Date.now() > MAX_EXPIRY_MS) throw new Error("Das Ablaufdatum darf höchstens ein Jahr in der Zukunft liegen.");
      expiry = new Date(time).toISOString();
    }
    return { expiresAt: expiry, blockDownload: blockDownload === undefined ? undefined : Boolean(blockDownload) };
  }
  async function oneDriveIsBusiness() {
    return (await (await call("onedrive", `${GRAPH}/me/drive?$select=driveType`)).json()).driveType !== "personal";
  }
  // The Workspace domain, or "" for a personal Google account.
  async function googleDomain() {
    const about = await (await call("gdrive", `${DRIVE}/about?fields=user(emailAddress)`)).json();
    const domain = normalizeEmail(about.user?.emailAddress).split("@")[1] || "";
    return GOOGLE_CONSUMER_DOMAINS.includes(domain) ? "" : domain;
  }
  async function sharingFeatures(provider) {
    if (provider === "onedrive") {
      const [business, me] = await Promise.all([oneDriveIsBusiness(),
        call("onedrive", `${GRAPH}/me?$select=mail,userPrincipalName`).then(response => response.json())]);
      const domain = business ? normalizeEmail(me.mail || me.userPrincipalName).split("@")[1] || "" : "";
      // Graph applies an invitation's expiry only to sharing links, and invitations cannot block downloads.
      return { account: business ? "business" : "personal", domain, organization: business,
        link: { expiry: business, blockDownload: business }, people: { expiry: false, blockDownload: false } };
    }
    const domain = await googleDomain();
    // Google sets an expiry only per person; the download block applies to the whole file.
    return { account: domain ? "workspace" : "personal", domain, organization: Boolean(domain),
      link: { expiry: false, blockDownload: true }, people: { expiry: true, blockDownload: true } };
  }
  function setGoogleDownloadBlock(id, block) {
    return call("gdrive", driveFiles(`/${id}`), { method: "PATCH", json: { copyRequiresWriterPermission: block } }, "Google Drive konnte die Download-Sperre nicht ändern.");
  }
  async function googleViewLink(id) {
    return (await (await call("gdrive", driveFiles(`/${id}`, "fields=webViewLink"))).json()).webViewLink;
  }

  async function createLink(provider, itemId, scope, options) {
    if (!LINK_SCOPES.includes(scope)) throw new Error("Wähle, wer den Link öffnen darf.");
    const { expiresAt, blockDownload } = shareSettings(options);
    if (provider === "onedrive") {
      if ((expiresAt || blockDownload) && !await oneDriveIsBusiness())
        throw new Error("Ablaufdatum und Download-Sperre gibt es bei OneDrive nur mit Microsoft 365 Business.");
      const response = await call("onedrive", `${blockDownload ? GRAPH_BETA : GRAPH}/me/drive/items/${encodeURIComponent(itemId)}/createLink`, {
        method: "POST", json: { type: blockDownload ? "blocksDownload" : "view", scope: scope === "anyone" ? "anonymous" : "organization",
          ...(expiresAt ? { expirationDateTime: expiresAt } : {}) },
      }, blockDownload ? "OneDrive hat die Download-Sperre für diesen Link abgelehnt. Versuche es ohne Sperre."
        : scope === "anyone"
        ? "OneDrive erlaubt für dieses Konto keine öffentlichen Links. Wähle „Nur meine Organisation“."
        : "OneDrive erlaubt Organisationslinks nur für Geschäfts- oder Schulkonten.");
      return (await response.json()).link.webUrl;
    }
    if (expiresAt) throw new Error("Google Drive kennt für Links kein Ablaufdatum, nur für eingeladene Personen.");
    const id = encodeURIComponent(itemId);
    let permission = { role: "reader", type: "anyone" };
    if (scope === "organization") {
      const domain = await googleDomain();
      if (!domain) throw new Error("Organisationslinks gibt es nur mit einem Google-Workspace-Konto. Wähle „Jeder mit dem Link“.");
      permission = { role: "reader", type: "domain", domain };
    }
    if (blockDownload !== undefined) await setGoogleDownloadBlock(id, blockDownload);
    await call("gdrive", driveFiles(`/${id}/permissions`), { method: "POST", json: permission }, "Google Drive konnte die Freigabe nicht setzen.");
    return googleViewLink(id);
  }

  // Microsoft and Google send the invitation emails and check the recipients.
  // Returns the file link, who was invited and who was not.
  async function invite(provider, itemId, { recipients, message, ...options } = {}) {
    const emails = [...new Set((Array.isArray(recipients) ? recipients : []).map(normalizeEmail))];
    if (!emails.length) throw new Error("Füge mindestens eine Person hinzu.");
    const invalid = emails.find(email => !isEmail(email));
    if (invalid) throw new Error(`„${invalid}“ ist keine gültige E-Mail-Adresse.`);
    const note = String(message ?? "").trim();
    if (note.length > INVITE_MESSAGE_MAX) throw new Error(`Die Nachricht darf höchstens ${INVITE_MESSAGE_MAX} Zeichen lang sein.`);
    const { expiresAt, blockDownload } = shareSettings(options);
    const id = encodeURIComponent(itemId);
    let failed = [], firstError = "", blockChanged = false;
    if (provider === "onedrive") {
      if (expiresAt) throw new Error("OneDrive setzt bei Einladungen kein Ablaufdatum. Wähle dafür einen Link.");
      if (blockDownload) throw new Error("OneDrive kann bei Einladungen Downloads nicht sperren. Wähle dafür einen Link.");
      const response = await call("onedrive", `${GRAPH}/me/drive/items/${id}/invite`, { method: "POST", json: {
        recipients: emails.map(email => ({ email })), roles: ["read"], requireSignIn: true, sendInvitation: true, ...(note ? { message: note } : {}),
      } }, "OneDrive konnte die Personen nicht einladen.");
      // With 207 Multi-Status each refused recipient has an error in its place.
      const { value = [] } = await response.json();
      failed = emails.filter((email, index) => value[index]?.error);
      firstError = value.find(entry => entry?.error)?.error.message || "";
    } else {
      if (blockDownload !== undefined) await setGoogleDownloadBlock(id, blockDownload);
      blockChanged = blockDownload !== undefined;
      const query = `sendNotificationEmail=true${note ? `&emailMessage=${encodeURIComponent(note)}` : ""}`;
      for (const email of emails) {
        try {
          await call("gdrive", driveFiles(`/${id}/permissions`, query), { method: "POST",
            json: { type: "user", role: "reader", emailAddress: email, ...(expiresAt ? { expirationTime: expiresAt } : {}) } }, "Google Drive konnte die Person nicht einladen.");
        } catch (error) {
          failed.push(email); firstError ||= error.message;
          // A lost connection or sign-in concerns everyone left: stop, but keep who was invited.
          if (!error.status || error.status === 401) { failed.push(...emails.slice(emails.indexOf(email) + 1)); break; }
        }
      }
    }
    const invited = emails.filter(email => !failed.includes(email));
    // The file's download block changed even if nobody could be invited.
    if (!invited.length) throw Object.assign(new Error(firstError || "Niemand konnte eingeladen werden."), blockChanged ? { blockDownload } : {});
    // The invitations are sent; a missing file link must not hide that.
    let url = null;
    try {
      url = provider === "onedrive"
        ? (await (await call("onedrive", `${GRAPH}/me/drive/items/${id}?$select=webUrl`)).json()).webUrl
        : await googleViewLink(id);
    } catch { /* The caller falls back to the uploaded item's link. */ }
    return { url, invited, failed };
  }

  return {
    async status() {
      const entries = await Promise.all(Object.keys(CLOUD_PROVIDERS).map(provider => withProvider(provider, async () => {
        const client = await readClient(chrome, provider);
        const saved = (await tokens())[provider];
        const status = { name: CLOUD_PROVIDERS[provider].name, configured: Boolean(client.id), connected: false, redirectUri: redirectUri(provider),
          folder: (await folders())[provider] || null };
        if (provider === "gdrive") status.folderPicker = Boolean(folderPickerUrl && client.id);
        if (client.id && saved) {
          try { status.connected = Boolean(await silentToken(provider, client, saved)); }
          catch { status.reconnectRequired = true; }
        }
        return [provider, status];
      })));
      return Object.fromEntries(entries);
    },
    async connect(provider) {
      requireProvider(provider);
      await withProvider(provider, async () => {
        const client = await readClient(chrome, provider);
        requireClient(provider, client);
        if (client.managed) {
          const { accountId } = await managedGoogleAccount(true);
          await saveToken(provider, { clientId: client.id, managed: true, accountId });
        } else {
          const token = await authorize(provider, client, true);
          await saveToken(provider, { ...token, clientId: client.id });
        }
      });
    },
    async disconnect(provider) {
      requireProvider(provider);
      return withProvider(provider, async () => {
        const saved = (await tokens())[provider];
        // Forget the connection first: a slow or stopped revocation must not keep it saved.
        await writeStorage(async () => {
          const { [provider]: token, ...remainingTokens } = await tokens();
          const { [provider]: folder, ...remainingFolders } = await folders();
          await storage.set({ [TOKENS_KEY]: remainingTokens, [FOLDERS_KEY]: remainingFolders });
        });
        const revoked = provider === "gdrive" && saved ? await revokeGoogle(saved) : false;
        if (saved?.managed) await chrome.identity.clearAllCachedAuthTokens();
        return { revoked };
      });
    },
    async setClientId(provider, value) {
      requireProvider(provider);
      await withProvider(provider, () => writeStorage(async () => {
        const configured = (await storage.get(CLIENT_IDS_KEY))[CLIENT_IDS_KEY] || {};
        const override = String(value || "").trim().slice(0, 200);
        const updates = { [CLIENT_IDS_KEY]: { ...configured, [provider]: override } };
        const previous = resolveClient(chrome, provider, configured[provider]);
        const next = resolveClient(chrome, provider, override);
        if (previous.id !== next.id) {
          const { [provider]: detached, ...remainingTokens } = await tokens();
          if (detached?.managed) await chrome.identity.clearAllCachedAuthTokens();
          updates[TOKENS_KEY] = remainingTokens;
          const { [provider]: forgotten, ...remainingFolders } = await folders();
          updates[FOLDERS_KEY] = remainingFolders;
        }
        await storage.set(updates);
      }));
    },
    async upload(provider, blob, filename) {
      requireProvider(provider);
      if (!blob?.size) throw new Error("Die Aufnahme ist leer.");
      await accessToken(provider); // A missing connection matters before a missing folder.
      return provider === "onedrive" ? uploadOneDrive(blob, filename) : uploadDrive(blob, filename);
    },
    // Google Drive's narrow access cannot list folders; Google's Picker does that.
    async listFolders(provider, parentId) {
      if (requireProvider(provider) !== CLOUD_PROVIDERS.onedrive) throw new Error("Wähle den Ordner in Google Drive über die Google-Auswahl.");
      return listOneDriveFolders(parentId);
    },
    async createFolder(provider, parentId, name) {
      requireProvider(provider);
      return provider === "onedrive" ? createOneDriveFolder(parentId, name) : createDriveFolder(parentId, name);
    },
    // Read-only and offline: the chosen folder, or a German error.
    async requireFolder(provider) { requireProvider(provider); return chosenFolder(provider); },
    async setFolder(provider, id) {
      requireProvider(provider);
      const folder = provider === "onedrive" ? await readOneDriveFolder(id) : await readDriveFolder(id);
      await saveFolder(provider, folder);
      return folder;
    },
    async pickFolder(provider) {
      if (requireProvider(provider) !== CLOUD_PROVIDERS.gdrive) throw new Error("Nur Google Drive nutzt die Google-Auswahl.");
      const id = await pickDriveFolder();
      return id ? this.setFolder(provider, id) : null;
    },
    async createLink(provider, itemId, scope, options) { requireProvider(provider); return createLink(provider, itemId, scope, options); },
    async invite(provider, itemId, options) { requireProvider(provider); return invite(provider, itemId, options); },
    async sharingFeatures(provider) { requireProvider(provider); return sharingFeatures(provider); },
    // False when an uploaded file was deleted or moved to the trash; other failures throw.
    async itemExists(provider, itemId) {
      requireProvider(provider);
      const id = encodeURIComponent(itemId);
      const url = provider === "onedrive" ? `${GRAPH}/me/drive/items/${id}?select=id` : driveFiles(`/${id}`, "fields=id,trashed");
      try { return !(await (await call(provider, url)).json()).trashed; }
      catch (error) { if (gone(error)) return false; throw error; }
    },
    // Moves an uploaded file to the trash (Google Drive) or recycle bin (OneDrive), so it can still be restored there.
    // A file that is already gone counts as deleted; other failures throw.
    async trash(provider, itemId) {
      requireProvider(provider);
      const id = encodeURIComponent(itemId);
      const [url, options] = provider === "onedrive" ? [`${GRAPH}/me/drive/items/${id}`, { method: "DELETE" }]
        : [driveFiles(`/${id}`, "fields=id"), { method: "PATCH", json: { trashed: true } }];
      try { await call(provider, url, options, "Die Online-Kopie konnte nicht gelöscht werden."); }
      catch (error) { if (!gone(error)) throw error; }
    },
  };
}
