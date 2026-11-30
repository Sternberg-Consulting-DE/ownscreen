import assert from "node:assert/strict";
import { test } from "node:test";
import { CHUNK_BYTES, createCloudStorage } from "../chrome-extension/cloud-storage.js";

const REDIRECT = "https://extension-id.chromiumapp.org/";

const CHOSEN = { id: "folder1", name: "OwnScreen", path: "/OwnScreen" };
function fakeChrome({ clientIds = { onedrive: "ms-client", gdrive: "google-client" }, tokens = {}, authReply, folders = { onedrive: CHOSEN, gdrive: CHOSEN } } = {}) {
  const store = { cloudClientIds: clientIds, cloudTokens: tokens, cloudFolders: folders };
  const authRequests = [];
  return {
    store, authRequests,
    chrome: {
      runtime: { getPlatformInfo: async () => ({}) },
      storage: { local: {
        get: async key => ({ [key]: store[key] }),
        set: async values => { Object.assign(store, values); },
      } },
      identity: {
        getRedirectURL: path => REDIRECT + path,
        launchWebAuthFlow: async ({ url, interactive }) => {
          const request = new URL(url); authRequests.push({ request, interactive });
          return authReply(request, interactive);
        },
      },
    },
  };
}
function recorder(handler) {
  const calls = [];
  const fetch = async (url, options = {}) => {
    calls.push({ url: String(url), ...options, headers: options.headers || {} });
    return handler(String(url), options, calls);
  };
  return { calls, fetch };
}
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
const valid = { accessToken: "token", expiresAt: Date.now() + 3600000 };

test("OneDrive sign-in uses PKCE and stores the refreshable token", async () => {
  const { chrome, store, authRequests } = fakeChrome({ authReply: request =>
    `${request.searchParams.get("redirect_uri")}?code=auth-code&state=${request.searchParams.get("state")}` });
  const { calls, fetch } = recorder(() => json({ access_token: "ms-access", refresh_token: "ms-refresh", expires_in: 3600 }));
  await createCloudStorage({ chrome, fetch }).connect("onedrive");
  const authorize = authRequests.find(entry => entry.interactive).request;
  assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
  assert.equal(authorize.searchParams.get("redirect_uri"), REDIRECT + "onedrive");
  const body = new URLSearchParams(calls[0].body);
  assert.equal(body.get("grant_type"), "authorization_code");
  assert.ok(body.get("code_verifier").length >= 43);
  assert.equal(store.cloudTokens.onedrive.refreshToken, "ms-refresh");
});

test("an expired OneDrive token is refreshed without opening a sign-in window", async () => {
  const { chrome, authRequests } = fakeChrome({ tokens: { onedrive: { accessToken: "old", refreshToken: "refresh", expiresAt: 0 } } });
  const { calls, fetch } = recorder(url => url.endsWith("/token")
    ? json({ access_token: "fresh", expires_in: 3600 }) : json({ link: { webUrl: "https://1drv.ms/v/abc" } }));
  const url = await createCloudStorage({ chrome, fetch }).createLink("onedrive", "item1", "anyone");
  assert.equal(url, "https://1drv.ms/v/abc");
  assert.equal(authRequests.length, 0);
  assert.equal(new URLSearchParams(calls[0].body).get("grant_type"), "refresh_token");
  assert.equal(calls[1].headers.Authorization, "Bearer fresh");
  assert.deepEqual(JSON.parse(calls[1].body), { type: "view", scope: "anonymous" });
});

test("OneDrive uploads into the chosen folder in aligned chunks", async () => {
  const { chrome } = fakeChrome({ tokens: { onedrive: valid } });
  const size = CHUNK_BYTES + 1000;
  let targetName;
  const { calls, fetch } = recorder((url, options) => {
    if (url.includes("createUploadSession")) {
      targetName = decodeURIComponent(url.split("/").at(-2).slice(0, -1));
      return json({ uploadUrl: "https://upload.example/session" });
    }
    const end = Number(/-(\d+)\//.exec(options.headers["Content-Range"])[1]);
    return end + 1 === size ? json({ id: "item1", webUrl: "https://onedrive.example/item1", name: targetName, cTag: "content-1" }, 201)
      : json({ nextExpectedRanges: [`${end + 1}-`] }, 202);
  });
  const item = await createCloudStorage({ chrome, fetch }).upload("onedrive", new Blob([new Uint8Array(size)], { type: "video/webm" }), "Demo.webm");
  assert.deepEqual(item, { itemId: "item1", webUrl: "https://onedrive.example/item1", name: targetName, revision: "content-1", folderId: "folder1" });
  assert.match(decodeURIComponent(calls[0].url), /\/me\/drive\/items\/folder1:\/Demo \([0-9a-f-]{36}\)\.webm:\/createUploadSession$/);
  assert.ok(calls.every(call => !call.url.includes("?$select=")), "a fresh target does not need a pre-upload lookup");
  assert.ok(calls.every(call => !call.url.endsWith("/children")), "uploads never create a folder on their own");
  assert.equal(CHUNK_BYTES % (320 * 1024), 0);
  const chunks = calls.filter(call => call.method === "PUT");
  assert.deepEqual(chunks.map(call => call.headers["Content-Range"]), [`bytes 0-${CHUNK_BYTES - 1}/${size}`, `bytes ${CHUNK_BYTES}-${size - 1}/${size}`]);
  assert.equal(chunks[0].headers.Authorization, undefined, "upload URLs are pre-authorized and must not receive the token");
});

test("OneDrive refuses to upload before a folder is chosen", async () => {
  const { chrome } = fakeChrome({ tokens: { onedrive: valid }, folders: {} });
  const { calls, fetch } = recorder(() => assert.fail("nothing may be requested"));
  await assert.rejects(createCloudStorage({ chrome, fetch }).upload("onedrive", new Blob(["abc"]), "Demo.webm"),
    error => error.code === "folderRequired" && /Ordner/.test(error.message));
  assert.equal(calls.length, 0);
});

test("a deleted OneDrive folder is forgotten and the upload asks again instead of saving elsewhere", async () => {
  const { chrome, store } = fakeChrome({ tokens: { onedrive: valid } });
  const { calls, fetch } = recorder(url => {
    if (url.includes("createUploadSession")) return json({ error: { code: "itemNotFound" } }, 404);
    assert.fail(`Unexpected request ${url}`);
  });
  await assert.rejects(createCloudStorage({ chrome, fetch }).upload("onedrive", new Blob(["abc"]), "Demo.webm"),
    error => error.code === "folderMissing" && /OwnScreen/.test(error.message));
  assert.equal(store.cloudFolders.onedrive, undefined);
  assert.equal(calls.filter(call => call.method === "POST").length, 1, "no replacement folder is created");
});

test("the OneDrive folder browser lists only folders, follows pages and shows the path", async () => {
  const { chrome } = fakeChrome({ tokens: { onedrive: valid } });
  const { calls, fetch } = recorder(url => {
    if (url.includes("/items/videos?")) return json({ id: "videos", name: "Videos", parentReference: { path: "/drive/root:/Dokumente" } });
    if (url.includes("/items/videos/children?")) return json({
      value: [{ id: "a", name: "Kunden", folder: { childCount: 2 } }, { id: "f", name: "clip.webm", file: {} }],
      "@odata.nextLink": "https://graph.microsoft.com/v1.0/next-page",
    });
    if (url === "https://graph.microsoft.com/v1.0/next-page") return json({ value: [{ id: "b", name: "Archiv", folder: { childCount: 0 } }] });
    assert.fail(`Unexpected request ${url}`);
  });
  const result = await createCloudStorage({ chrome, fetch }).listFolders("onedrive", "videos");
  assert.deepEqual(result, {
    folder: { id: "videos", name: "Videos", path: "/Dokumente/Videos" },
    folders: [{ id: "b", name: "Archiv" }, { id: "a", name: "Kunden" }],
  });
  assert.ok(calls.every(call => call.headers.Authorization === "Bearer token"));
});

test("the OneDrive folder browser starts at the drive root", async () => {
  const { chrome } = fakeChrome({ tokens: { onedrive: valid }, folders: {} });
  const { fetch } = recorder(url => url.includes("/children?")
    ? json({ value: [{ id: "own", name: "OwnScreen", folder: {} }] })
    : json({ id: "root-id", name: "root", root: {} }));
  assert.deepEqual(await createCloudStorage({ chrome, fetch }).listFolders("onedrive"), {
    folder: { id: "root-id", name: "OneDrive", path: "/" }, folders: [{ id: "own", name: "OwnScreen" }],
  });
});

test("a new OneDrive folder is created inside the open folder and never overwrites an existing one", async () => {
  const { chrome } = fakeChrome({ tokens: { onedrive: valid } });
  let exists = false;
  const { calls, fetch } = recorder((url, options) => {
    if (exists) return json({ error: { code: "nameAlreadyExists" } }, 409);
    exists = true;
    assert.match(url, /\/me\/drive\/items\/videos\/children\?/);
    assert.deepEqual(JSON.parse(options.body), { name: "Kunden 2026", folder: {}, "@microsoft.graph.conflictBehavior": "fail" });
    return json({ id: "new", name: "Kunden 2026", parentReference: { path: "/drive/root:/Videos" } }, 201);
  });
  const cloud = createCloudStorage({ chrome, fetch });
  assert.deepEqual(await cloud.createFolder("onedrive", "videos", "  Kunden 2026 "), { id: "new", name: "Kunden 2026", path: "/Videos/Kunden 2026" });
  await assert.rejects(cloud.createFolder("onedrive", "videos", "Kunden 2026"), /existiert bereits/);
  await assert.rejects(cloud.createFolder("onedrive", "videos", "a/b"), /Zeichen/);
  await assert.rejects(cloud.createFolder("onedrive", "videos", "   "), /Namen/);
  assert.equal(calls.length, 2);
});

test("choosing a OneDrive folder checks it, stores it and shows it in the status", async () => {
  const { chrome, store } = fakeChrome({ tokens: { onedrive: valid }, folders: {} });
  const { fetch } = recorder(url => {
    if (url.includes("/items/file1?")) return json({ id: "file1", name: "clip.webm", file: {}, parentReference: { path: "/drive/root:" } });
    if (url.includes("/items/kunden?")) return json({ id: "kunden", name: "Kunden", folder: {}, parentReference: { path: "/drive/root:/Videos" } });
    return json({}); // silent token check during status()
  });
  const cloud = createCloudStorage({ chrome, fetch });
  await assert.rejects(cloud.setFolder("onedrive", "file1"), /kein Ordner/);
  assert.deepEqual(await cloud.setFolder("onedrive", "kunden"), { id: "kunden", name: "Kunden", path: "/Videos/Kunden" });
  assert.deepEqual(store.cloudFolders.onedrive, { id: "kunden", name: "Kunden", path: "/Videos/Kunden" });
  assert.deepEqual((await cloud.status()).onedrive.folder, { id: "kunden", name: "Kunden", path: "/Videos/Kunden" });
});

test("disconnecting or switching the app ID forgets the chosen folder", async () => {
  const { chrome, store } = fakeChrome({ tokens: { onedrive: valid } });
  const { calls, fetch } = recorder(() => json({}));
  const cloud = createCloudStorage({ chrome, fetch });
  // Microsoft offers no per-app revocation, so the options page links to the account page instead.
  assert.deepEqual(await cloud.disconnect("onedrive"), { revoked: false });
  assert.deepEqual(calls, []);
  assert.equal(store.cloudTokens.onedrive, undefined);
  assert.equal(store.cloudFolders.onedrive, undefined);
  store.cloudFolders = { onedrive: CHOSEN };
  store.cloudTokens = { onedrive: valid };
  await cloud.setClientId("onedrive", "other-client");
  assert.equal(store.cloudFolders.onedrive, undefined);
});

test("Google Drive uploads resumably into the chosen folder and creates an anyone link", async () => {
  const { chrome } = fakeChrome({ tokens: { gdrive: valid } });
  const { calls, fetch } = recorder((url, options) => {
    if (url.includes("/files/folder1?")) return json({ id: "folder1", name: "OwnScreen", mimeType: "application/vnd.google-apps.folder", trashed: false });
    if (url.includes("/files/generateIds?")) return json({ ids: ["file1"] });
    if (url.includes("uploadType=resumable")) return new Response(null, { status: 200, headers: { Location: "https://upload.google/session" } });
    if (url === "https://upload.google/session") return json({ id: "file1", webViewLink: "https://drive.google.com/file/d/file1/view", name: "Demo.webm", headRevisionId: "rev-1" });
    if (url.includes("/permissions?")) return json({ id: "perm" });
    return json({ webViewLink: "https://drive.google.com/file/d/file1/view" });
  });
  const cloud = createCloudStorage({ chrome, fetch });
  const item = await cloud.upload("gdrive", new Blob(["abc"], { type: "video/webm" }), "Demo.webm");
  assert.equal(item.itemId, "file1");
  assert.equal(item.revision, "rev-1");
  assert.equal(item.folderId, "folder1");
  const start = calls.find(call => call.url.includes("uploadType=resumable"));
  assert.match(start.url, /fields=[^&]*headRevisionId/);
  assert.deepEqual(JSON.parse(start.body), { id: "file1", name: "Demo.webm", parents: ["folder1"], mimeType: "video/webm" });
  assert.equal(start.headers["X-Upload-Content-Length"], "3");
  assert.ok(calls.every(call => !call.url.includes("/files?q=") && !(call.method === "POST" && call.url.startsWith("https://www.googleapis.com/drive/v3/files?"))),
    "uploads neither search for nor create a folder");
  assert.equal(await cloud.createLink("gdrive", "file1", "anyone"), "https://drive.google.com/file/d/file1/view");
  assert.deepEqual(JSON.parse(calls.find(call => call.url.includes("/permissions?")).body), { role: "reader", type: "anyone" });
});

test("Google Drive refuses to upload before a folder is chosen", async () => {
  const { chrome } = fakeChrome({ tokens: { gdrive: valid }, folders: {} });
  const { calls, fetch } = recorder(() => assert.fail("nothing may be requested"));
  await assert.rejects(createCloudStorage({ chrome, fetch }).upload("gdrive", new Blob(["abc"]), "Demo.webm"),
    error => error.code === "folderRequired" && /Google Drive/.test(error.message));
  assert.equal(calls.length, 0);
});

for (const [label, reply] of [["deleted", () => json({}, 404)], ["trashed", () => json({ id: "folder1", name: "OwnScreen", mimeType: "application/vnd.google-apps.folder", trashed: true })]]) {
  test(`a ${label} Google Drive folder is forgotten and the upload asks again instead of saving elsewhere`, async () => {
    const { chrome, store } = fakeChrome({ tokens: { gdrive: valid } });
    const { calls, fetch } = recorder(url => url.includes("/files/folder1?") ? reply() : assert.fail(`Unexpected request ${url}`));
    await assert.rejects(createCloudStorage({ chrome, fetch }).upload("gdrive", new Blob(["abc"]), "Demo.webm"),
      error => error.code === "folderMissing" && /OwnScreen/.test(error.message));
    assert.equal(store.cloudFolders.gdrive, undefined);
    assert.equal(calls.length, 1, "nothing is uploaded and no replacement folder is created");
  });
}

test("the suggested Google Drive folder is created once in My Drive and reused afterwards", async () => {
  const { chrome } = fakeChrome({ tokens: { gdrive: valid }, folders: {} });
  let created = false;
  const { calls, fetch } = recorder((url, options) => {
    if (url.includes("/files?q=")) {
      assert.match(decodeURIComponent(url), /name='OwnScreen' and mimeType='application\/vnd\.google-apps\.folder' and 'root' in parents and trashed=false/);
      return json({ files: created ? [{ id: "own", name: "OwnScreen" }] : [] });
    }
    created = true;
    assert.deepEqual(JSON.parse(options.body), { name: "OwnScreen", mimeType: "application/vnd.google-apps.folder", parents: ["root"] });
    return json({ id: "own", name: "OwnScreen" });
  });
  const cloud = createCloudStorage({ chrome, fetch });
  assert.deepEqual(await cloud.createFolder("gdrive", undefined, "OwnScreen"), { id: "own", name: "OwnScreen", path: "OwnScreen" });
  assert.deepEqual(await cloud.createFolder("gdrive", undefined, "OwnScreen"), { id: "own", name: "OwnScreen", path: "OwnScreen" });
  assert.equal(calls.filter(call => call.method === "POST").length, 1);
});

test("choosing a Google Drive folder accepts only folders that are not in the trash", async () => {
  const { chrome, store } = fakeChrome({ tokens: { gdrive: valid }, folders: {} });
  const folder = "application/vnd.google-apps.folder";
  const { fetch } = recorder(url => {
    if (url.includes("/files/file1?")) return json({ id: "file1", name: "clip.webm", mimeType: "video/webm", trashed: false });
    if (url.includes("/files/old?")) return json({ id: "old", name: "Alt", mimeType: folder, trashed: true });
    return json({ id: "kunden", name: "Kunden", mimeType: folder, trashed: false });
  });
  const cloud = createCloudStorage({ chrome, fetch });
  await assert.rejects(cloud.setFolder("gdrive", "file1"), /kein Ordner/);
  await assert.rejects(cloud.setFolder("gdrive", "old"), /Papierkorb/);
  assert.deepEqual(await cloud.setFolder("gdrive", "kunden"), { id: "kunden", name: "Kunden", path: "Kunden" });
  assert.deepEqual(store.cloudFolders.gdrive, { id: "kunden", name: "Kunden", path: "Kunden" });
});

test("Google Drive works in shared drives: every file request allows them", async () => {
  const { chrome } = fakeChrome({ tokens: { gdrive: valid } });
  const folder = "application/vnd.google-apps.folder";
  const { calls, fetch } = recorder(url => {
    if (url.includes("uploadType=resumable")) return new Response(null, { status: 200, headers: { Location: "https://upload.google/session" } });
    if (url.includes("/files?q=")) return json({ files: [] });
    if (url.includes("/files?")) return json({ id: "team-own", name: "OwnScreen" });
    if (url.includes("/files/folder1?") || url.includes("/files/team?")) return json({ id: "team", name: "Team", mimeType: folder, trashed: false });
    if (url.includes("/files/generateIds?")) return json({ ids: ["file1"] });
    if (url === "https://upload.google/session") return json({ id: "file1", webViewLink: "https://drive.google.com/file/d/file1/view", name: "Demo.webm" });
    if (url.includes("/permissions?")) return json({ id: "perm" });
    return json({ id: "file1", trashed: false, webViewLink: "https://drive.google.com/file/d/file1/view" });
  });
  const cloud = createCloudStorage({ chrome, fetch });
  await cloud.setFolder("gdrive", "team");
  await cloud.createFolder("gdrive", "team", "OwnScreen");
  await cloud.upload("gdrive", new Blob(["abc"], { type: "video/webm" }), "Demo.webm");
  await cloud.createLink("gdrive", "file1", "anyone");
  await cloud.itemExists("gdrive", "file1");
  // generateIds has no such option; the upload session URL comes from Google.
  const fileRequests = calls.filter(call => /googleapis\.com\/(?:upload\/)?drive\/v3\/files(?!\/generateIds)/.test(call.url));
  assert.ok(fileRequests.length >= 7);
  for (const call of fileRequests) assert.equal(new URL(call.url).searchParams.get("supportsAllDrives"), "true", call.url);
  const search = new URL(calls.find(call => call.url.includes("/files?q=")).url).searchParams;
  assert.equal(search.get("includeItemsFromAllDrives"), "true");
  assert.equal(search.get("corpora"), "allDrives");
});

test("a Google Drive folder the user may not add files to is refused and the old folder kept", async () => {
  const { chrome, store } = fakeChrome({ tokens: { gdrive: valid } });
  const { calls, fetch } = recorder(() => json({ id: "readonly", name: "Nur lesen", mimeType: "application/vnd.google-apps.folder", trashed: false, capabilities: { canAddChildren: false } }));
  await assert.rejects(createCloudStorage({ chrome, fetch }).setFolder("gdrive", "readonly"), /darfst/);
  assert.match(decodeURIComponent(calls[0].url), /capabilities\(canAddChildren\)/);
  assert.deepEqual(store.cloudFolders.gdrive, CHOSEN);
});

const PICKER = "https://pages.example/drive-folder.html";
test("Google's folder picker opens on the hosted page and the picked folder is stored", async () => {
  let opened;
  const { chrome, store } = fakeChrome({ tokens: { gdrive: valid }, folders: {}, authReply: request => {
    opened = request;
    const sent = new URLSearchParams(request.hash.slice(1));
    return `${sent.get("redirect_uri")}#folder=kunden&state=${sent.get("state")}`;
  } });
  const { fetch } = recorder(() => json({ id: "kunden", name: "Kunden", mimeType: "application/vnd.google-apps.folder", trashed: false }));
  const folder = await createCloudStorage({ chrome, fetch, folderPickerUrl: PICKER }).pickFolder("gdrive");
  assert.deepEqual(folder, { id: "kunden", name: "Kunden", path: "Kunden" });
  assert.equal(opened.origin + opened.pathname, PICKER);
  assert.equal(opened.search, "", "the token never goes to the server, only into the page fragment");
  const sent = new URLSearchParams(opened.hash.slice(1));
  assert.equal(sent.get("access_token"), "token");
  assert.equal(sent.get("redirect_uri"), REDIRECT + "gdrive-folder");
  // Older builds cannot save into shared drives, so only this build asks for that tab.
  assert.equal(sent.get("drives"), "1");
  assert.deepEqual(store.cloudFolders.gdrive, folder);
});

test("a cancelled or forged folder pick keeps the current Google Drive folder", async () => {
  for (const authReply of [
    () => { throw new Error("The user did not approve access."); },
    request => `${new URLSearchParams(request.hash.slice(1)).get("redirect_uri")}#folder=evil&state=wrong`,
  ]) {
    const { chrome, store } = fakeChrome({ tokens: { gdrive: valid }, authReply });
    const { calls, fetch } = recorder(() => assert.fail("nothing may be requested"));
    const result = createCloudStorage({ chrome, fetch, folderPickerUrl: PICKER }).pickFolder("gdrive");
    if (authReply.length) await assert.rejects(result, /bestätigt/); else assert.equal(await result, null);
    assert.deepEqual(store.cloudFolders.gdrive, CHOSEN);
    assert.equal(calls.length, 0);
  }
});

test("without a hosted picker page, Google Drive offers only the suggested folder", async () => {
  const { chrome } = fakeChrome({ tokens: { gdrive: valid } });
  const cloud = createCloudStorage({ chrome, fetch: recorder(() => json({})).fetch, folderPickerUrl: "" });
  await assert.rejects(cloud.pickFolder("gdrive"), /nicht eingerichtet/);
  assert.equal((await cloud.status()).gdrive.folderPicker, false);
  const withPage = createCloudStorage({ chrome, fetch: recorder(() => json({})).fetch, folderPickerUrl: PICKER });
  assert.equal((await withPage.status()).gdrive.folderPicker, true);
});

function uploadFixture(provider, handleSession, { storedFile } = {}) {
  const { chrome } = fakeChrome({ tokens: { [provider]: valid } });
  let sessionCount = 0;
  const { calls, fetch } = recorder((url, options) => {
    if (url.startsWith("https://upload.example/")) return handleSession(options, Number(url.split("/").at(-1)));
    if (url.includes("/files/folder1?")) return json({ id: "folder1", name: "OwnScreen", mimeType: "application/vnd.google-apps.folder", trashed: false });
    if (url.includes("/files/generateIds?")) return json({ ids: ["file1"] });
    if (url.includes("/createUploadSession")) return json({ uploadUrl: `https://upload.example/${++sessionCount}` });
    if (url.includes("uploadType=resumable")) {
      return new Response(null, { headers: { Location: `https://upload.example/${++sessionCount}` } });
    }
    if (url.includes("?$select=") || url.includes("/files/file1?")) {
      const item = storedFile?.(url);
      return item ? json(item) : json({}, 404);
    }
    assert.fail(`Unexpected request ${url}`);
  });
  const delays = [];
  const cloud = createCloudStorage({ chrome, fetch, waitForRetry: async delay => { delays.push(delay); } });
  return { cloud, calls, delays };
}
const resumeIncomplete = range => new Response(null, { status: 308, headers: range ? { Range: range } : {} });
const rangeOf = call => call.headers["Content-Range"];

test("OneDrive probes after a disconnect and skips the acknowledged fragment", async () => {
  const size = CHUNK_BYTES + 7;
  let sent = 0;
  const { cloud, calls, delays } = uploadFixture("onedrive", options => {
    if (options.method === "GET") return json({ nextExpectedRanges: [`${CHUNK_BYTES}-`] });
    if (++sent === 1) throw new TypeError("Network connection closed after sending");
    return json({ id: "file1" }, 201);
  });
  assert.equal((await cloud.upload("onedrive", new Blob([new Uint8Array(size)]), "Demo.webm")).itemId, "file1");
  const sessionCalls = calls.filter(call => call.url.startsWith("https://upload.example/"));
  assert.deepEqual(sessionCalls.map(call => [call.method, rangeOf(call)]), [
    ["PUT", `bytes 0-${CHUNK_BYTES - 1}/${size}`], ["GET", undefined], ["PUT", `bytes ${CHUNK_BYTES}-${size - 1}/${size}`],
  ]);
  assert.ok(sessionCalls.every(call => !call.headers.Authorization));
  assert.deepEqual(delays, [1000]);
});

for (const [provider, minChunk] of [["onedrive", 320 * 1024], ["gdrive", 256 * 1024]]) {
  test(`${provider} probes and uses smaller aligned fragments when a request times out`, async () => {
    const size = minChunk + 7;
    const { cloud, calls } = uploadFixture(provider, options => {
      assert.ok(options.signal instanceof AbortSignal);
      if (options.method === "GET") return json({ nextExpectedRanges: ["0-"] });
      switch (rangeOf(options)) {
        case `bytes 0-${size - 1}/${size}`: throw new DOMException("Upload timed out", "TimeoutError");
        case `bytes */${size}`: return resumeIncomplete();
        case `bytes 0-${minChunk - 1}/${size}`:
          return provider === "gdrive" ? resumeIncomplete(`bytes=0-${minChunk - 1}`) : json({ nextExpectedRanges: [`${minChunk}-`] }, 202);
        case `bytes ${minChunk}-${size - 1}/${size}`: return json({ id: "file1" }, 201);
        default: assert.fail("Unexpected upload fragment");
      }
    });
    assert.equal((await cloud.upload(provider, new Blob([new Uint8Array(size)]), "Demo.webm")).itemId, "file1");
    assert.deepEqual(calls.filter(call => call.body instanceof Blob).map(call => call.body.size), [size, minChunk, 7]);
  });
}

test("Google Drive resumes at the last byte Google confirms after a throttled chunk", async () => {
  const partial = 256 * 1024;
  const size = CHUNK_BYTES + partial + 7;
  const { cloud, calls, delays } = uploadFixture("gdrive", options => {
    switch (rangeOf(options)) {
      case `bytes 0-${CHUNK_BYTES - 1}/${size}`:
        return json({ error: { errors: [{ reason: "rateLimitExceeded" }] } }, 403, { "Retry-After": "2" });
      case `bytes */${size}`: return resumeIncomplete(`bytes=0-${partial - 1}`);
      case `bytes ${partial}-${CHUNK_BYTES + partial - 1}/${size}`: return resumeIncomplete(`bytes=0-${CHUNK_BYTES + partial - 1}`);
      case `bytes ${CHUNK_BYTES + partial}-${size - 1}/${size}`: return json({ id: "file1" }, 201);
      default: assert.fail("Unexpected upload fragment");
    }
  });
  assert.equal((await cloud.upload("gdrive", new Blob([new Uint8Array(size)]), "Demo.webm")).itemId, "file1");
  assert.equal(calls.filter(call => call.method === "PUT").length, 4);
  assert.deepEqual(delays, [2000]);
});

test("Google Drive retries a fragment when a status probe confirms that it never arrived", async () => {
  let requests = 0;
  const { cloud, calls } = uploadFixture("gdrive", () => {
    if (++requests === 1) return json({}, 503);
    if (requests === 2) return resumeIncomplete();
    return json({ id: "file1" });
  });
  assert.equal((await cloud.upload("gdrive", new Blob(["xyz"]), "Demo.webm")).itemId, "file1");
  assert.deepEqual(calls.filter(call => call.method === "PUT").map(rangeOf), ["bytes 0-2/3", "bytes */3", "bytes 0-2/3"]);
});

test("Google Drive restarts one genuinely expired session using the same file ID", async () => {
  const size = CHUNK_BYTES + 3;
  const { cloud, calls } = uploadFixture("gdrive", (options, session) => {
    if (session === 1) return json({}, 404);
    if (rangeOf(options).startsWith("bytes 0-")) return resumeIncomplete(`bytes=0-${CHUNK_BYTES - 1}`);
    return json({ id: "file1" }, 201);
  });
  assert.equal((await cloud.upload("gdrive", new Blob([new Uint8Array(size)]), "Demo.webm")).itemId, "file1");
  const sessions = calls.filter(call => call.url.includes("uploadType=resumable"));
  assert.deepEqual(sessions.map(call => JSON.parse(call.body).id), ["file1", "file1"]);
  assert.equal(calls.filter(call => call.url.includes("/files/generateIds?")).length, 1);
});

for (const provider of ["onedrive", "gdrive"]) {
  test(`${provider} finds a committed file when the final upload response was lost and the session is gone`, async () => {
    let committed = false;
    const { cloud, calls } = uploadFixture(provider, options => {
      if (options.method === "GET" || rangeOf(options) === "bytes */3") return json({}, 404);
      committed = true;
      throw new TypeError("Final response lost after server committed the file");
    }, { storedFile: () => committed ? { id: "file1", size: 3, ...(provider === "onedrive" ? { cTag: "c-7" } : { headRevisionId: "r-7" }) } : null });
    const item = await cloud.upload(provider, new Blob(["xyz"]), "Demo.webm");
    // The receipt is what auto-delete later checks: same item, same revision, chosen folder.
    assert.equal(item.itemId, "file1");
    assert.equal(item.revision, provider === "onedrive" ? "c-7" : "r-7");
    assert.equal(item.folderId, "folder1");
    const lookup = calls.find(call => call.url.includes("?$select=") || call.url.includes("/files/file1?"));
    assert.match(decodeURIComponent(lookup.url), provider === "onedrive" ? /\/me\/drive\/items\/folder1:\/Demo \(.+\)\.webm\?\$select=.*cTag/ : /fields=.*headRevisionId/);
    assert.equal(calls.filter(call => call.url.includes("createUploadSession") || call.url.includes("uploadType=resumable")).length, 1);
    assert.equal(calls.filter(call => call.body instanceof Blob).length, 1);
  });
}

test("OneDrive tracks recordings with the same display name and size independently", async () => {
  const { cloud, calls } = uploadFixture("onedrive", (options, session) => {
    if (session === 1) return json({ id: "other-file" }, 201);
    if (options.method === "GET") return json({}, 404);
    throw new TypeError("Final response lost");
  }, { storedFile: url => {
    const sessions = calls.filter(call => call.url.endsWith(":/createUploadSession"));
    assert.equal(sessions.length, 2);
    const currentTarget = sessions[1].url.split(":/createUploadSession")[0];
    assert.notEqual(sessions[1].url, sessions[0].url);
    return url.startsWith(`${currentTarget}?`) ? { id: "right-file", size: 3 } : { id: "other-file", size: 3 };
  } });
  assert.equal((await cloud.upload("onedrive", new Blob(["abc"]), "Demo.webm")).itemId, "other-file");
  assert.equal((await cloud.upload("onedrive", new Blob(["xyz"]), "Demo.webm")).itemId, "right-file");
});

test("an excessively long Retry-After on the probe preserves the ambiguous final result", async () => {
  const { cloud, delays } = uploadFixture("gdrive", options => {
    if (rangeOf(options) === "bytes */3") return json({}, 503, { "Retry-After": "120" });
    throw new TypeError("Final response lost");
  }, { storedFile: () => ({ id: "file1", size: 3 }) });
  assert.equal((await cloud.upload("gdrive", new Blob(["xyz"]), "Demo.webm")).itemId, "file1");
  assert.deepEqual(delays, [1000]);
});

test("Google Drive reads the completed item from a status probe after losing the final response", async () => {
  const { cloud, calls } = uploadFixture("gdrive", options => {
    if (rangeOf(options) === "bytes */3") return json({ id: "file1" }, 200);
    throw new TypeError("Final response lost");
  });
  assert.equal((await cloud.upload("gdrive", new Blob(["xyz"]), "Demo.webm")).itemId, "file1");
  assert.equal(calls.filter(call => call.body instanceof Blob).length, 1);
  assert.ok(calls.every(call => !call.url.includes("/files/file1?")));
});

test("an inaccessible upload fails without retries", async () => {
  const { cloud, calls, delays } = uploadFixture("gdrive", () => json({ error: { message: "Permission denied" } }, 403));
  await assert.rejects(cloud.upload("gdrive", new Blob(["xyz"]), "Demo.webm"), /Permission denied/);
  assert.equal(calls.filter(call => call.method === "PUT").length, 1);
  assert.deepEqual(delays, []);
});

test("repeated connection failures exhaust bounded retries without starting new sessions", async () => {
  const size = CHUNK_BYTES + 3;
  const { cloud, calls, delays } = uploadFixture("onedrive", () => { throw new TypeError("Offline"); });
  await assert.rejects(cloud.upload("onedrive", new Blob([new Uint8Array(size)]), "Demo.webm"), /Upload wurde unterbrochen/);
  assert.equal(calls.filter(call => call.url.includes("createUploadSession")).length, 1);
  assert.equal(calls.filter(call => call.method === "PUT").length, 1);
  assert.deepEqual(delays, [1000, 2000, 4000, 8000]);
});

test("Google organization links need a Workspace domain", async () => {
  const { chrome } = fakeChrome({ tokens: { gdrive: valid } });
  const personal = createCloudStorage({ chrome, fetch: recorder(() => json({ user: { emailAddress: "me@gmail.com" } })).fetch });
  await assert.rejects(personal.createLink("gdrive", "file1", "organization"), /Google-Workspace/);
  const { calls, fetch } = recorder(url => url.includes("/about") ? json({ user: { emailAddress: "me@firma.de" } }) : json({ webViewLink: "https://drive.google.com/x" }));
  await createCloudStorage({ chrome, fetch }).createLink("gdrive", "file1", "organization");
  assert.deepEqual(JSON.parse(calls.find(call => call.url.includes("/permissions?")).body), { role: "reader", type: "domain", domain: "firma.de" });
});

test("a provider without a client ID says this version is not set up and nothing is requested", async () => {
  const { chrome, authRequests } = fakeChrome({ clientIds: {}, folders: {} });
  const { calls, fetch } = recorder(() => json({}));
  await assert.rejects(createCloudStorage({ chrome, fetch }).connect("gdrive"), /in dieser Version noch nicht eingerichtet/);
  assert.equal(authRequests.length + calls.length, 0);
  const status = await createCloudStorage({ chrome, fetch }).status();
  assert.deepEqual(status.gdrive, { name: "Google Drive", configured: false, connected: false, redirectUri: REDIRECT + "gdrive", folder: null, folderPicker: false });
});

test("a forged sign-in response with the wrong state is rejected", async () => {
  const { chrome } = fakeChrome({ authReply: request => `${request.searchParams.get("redirect_uri")}#access_token=evil&state=wrong` });
  await assert.rejects(createCloudStorage({ chrome, fetch: recorder(() => json({})).fetch }).connect("gdrive"), /bestätigt/);
});

test("a saved OneDrive file is checked before reuse and a deleted one counts as gone", async () => {
  const { chrome } = fakeChrome({ tokens: { onedrive: valid } });
  const { calls, fetch } = recorder(url => url.includes("/items/gone") ? json({ error: { message: "Item not found" } }, 404) : json({ id: "kept" }));
  const cloud = createCloudStorage({ chrome, fetch });
  assert.equal(await cloud.itemExists("onedrive", "kept"), true);
  assert.equal(await cloud.itemExists("onedrive", "gone"), false);
  assert.match(calls[0].url, /^https:\/\/graph\.microsoft\.com\/v1\.0\/me\/drive\/items\/kept\b/);
  assert.equal(calls[0].headers.Authorization, "Bearer token");
  assert.ok(calls.every(call => !call.method || call.method === "GET"));
});

test("a Google Drive file in the trash counts as gone, and other failures are reported", async () => {
  const { chrome } = fakeChrome({ tokens: { gdrive: valid } });
  const { fetch } = recorder(url => url.includes("/files/trashed") ? json({ id: "trashed", trashed: true })
    : url.includes("/files/deleted") ? json({}, 404) : url.includes("/files/broken") ? json({ error: { message: "Backend Error" } }, 500) : json({ id: "kept", trashed: false }));
  const cloud = createCloudStorage({ chrome, fetch });
  assert.equal(await cloud.itemExists("gdrive", "kept"), true);
  assert.equal(await cloud.itemExists("gdrive", "trashed"), false);
  assert.equal(await cloud.itemExists("gdrive", "deleted"), false);
  await assert.rejects(cloud.itemExists("gdrive", "broken"), /Backend Error/);
});

test("deleting an online copy moves it to the trash or recycle bin, and a missing file counts as deleted", async () => {
  const { chrome } = fakeChrome({ tokens: { onedrive: valid, gdrive: valid } });
  const { calls, fetch } = recorder(url => /\/(items|files)\/gone/.test(url) ? json({}, 404)
    : url.includes("/files/broken") ? json({ error: { message: "Backend Error" } }, 500)
    : url.includes("graph.microsoft.com") ? new Response(null, { status: 204 }) : json({ id: "file1", trashed: true }));
  const cloud = createCloudStorage({ chrome, fetch });
  await cloud.trash("onedrive", "item1");
  assert.equal(calls[0].method, "DELETE");
  assert.match(calls[0].url, /^https:\/\/graph\.microsoft\.com\/v1\.0\/me\/drive\/items\/item1$/);
  await cloud.trash("gdrive", "file1");
  assert.equal(calls[1].method, "PATCH");
  assert.match(calls[1].url, /\/drive\/v3\/files\/file1\?/);
  assert.equal(new URL(calls[1].url).searchParams.get("supportsAllDrives"), "true");
  assert.deepEqual(JSON.parse(calls[1].body), { trashed: true });
  await cloud.trash("onedrive", "gone");
  await cloud.trash("gdrive", "gone");
  await assert.rejects(cloud.trash("gdrive", "broken"), /Backend Error/);
});

// Sharing with people, link settings and what each account can do.
const IN_A_WEEK = new Date(Date.now() + 7 * 86400000).toISOString();
const oneDriveAccount = (driveType, mail) => url => {
  if (url.includes("/me/drive?")) return json({ driveType });
  if (url.includes("/me?")) return json({ mail, userPrincipalName: mail });
  return null;
};
const googleAccount = email => url => url.includes("/about?") ? json({ user: { emailAddress: email } }) : null;

test("each account reports what it can share: organization, link expiry, download block and expiry per person", async () => {
  const { chrome } = fakeChrome({ tokens: { onedrive: valid, gdrive: valid } });
  const features = async (provider, answer) => createCloudStorage({ chrome, fetch: recorder(url => answer(url) || json({})).fetch }).sharingFeatures(provider);
  assert.deepEqual(await features("onedrive", oneDriveAccount("business", "Me@Firma.de")), {
    account: "business", domain: "firma.de", organization: true,
    link: { expiry: true, blockDownload: true }, people: { expiry: false, blockDownload: false },
  });
  assert.deepEqual(await features("onedrive", oneDriveAccount("personal", "me@outlook.com")), {
    account: "personal", domain: "", organization: false,
    link: { expiry: false, blockDownload: false }, people: { expiry: false, blockDownload: false },
  });
  assert.deepEqual(await features("gdrive", googleAccount("me@firma.de")), {
    account: "workspace", domain: "firma.de", organization: true,
    link: { expiry: false, blockDownload: true }, people: { expiry: true, blockDownload: true },
  });
  assert.deepEqual(await features("gdrive", googleAccount("me@gmail.com")), {
    account: "personal", domain: "", organization: false,
    link: { expiry: false, blockDownload: true }, people: { expiry: true, blockDownload: true },
  });
});

test("OneDrive invites people read-only with sign-in, Microsoft's invitation email and the personal message", async () => {
  const { chrome } = fakeChrome({ tokens: { onedrive: valid } });
  const { calls, fetch } = recorder(url => url.endsWith("/invite")
    ? json({ value: [{ id: "p1" }, { id: "p2" }] }) : json({ webUrl: "https://firma-my.sharepoint.com/item1" }));
  const result = await createCloudStorage({ chrome, fetch }).invite("onedrive", "item1", { recipients: ["klaus@gmail.com", " Pat@Firma.de "], message: "Bitte bis Freitag ansehen." });
  const invite = calls.find(call => call.url.endsWith("/invite"));
  assert.equal(invite.url, "https://graph.microsoft.com/v1.0/me/drive/items/item1/invite");
  assert.equal(invite.method, "POST");
  assert.deepEqual(JSON.parse(invite.body), {
    recipients: [{ email: "klaus@gmail.com" }, { email: "pat@firma.de" }],
    roles: ["read"], requireSignIn: true, sendInvitation: true, message: "Bitte bis Freitag ansehen.",
  });
  assert.deepEqual(result, { url: "https://firma-my.sharepoint.com/item1", invited: ["klaus@gmail.com", "pat@firma.de"], failed: [] });
});

test("OneDrive leaves out an empty message and reports the invitations Microsoft refused", async () => {
  const { chrome } = fakeChrome({ tokens: { onedrive: valid } });
  const { calls, fetch } = recorder(url => url.endsWith("/invite")
    ? json({ value: [{ id: "p1" }, { error: { code: "notAllowed", message: "accountVerificationRequired" } }] }, 207) : json({ webUrl: "https://onedrive.example/item1" }));
  const result = await createCloudStorage({ chrome, fetch }).invite("onedrive", "item1", { recipients: ["klaus@gmail.com", "petra@example.org"], message: "   " });
  assert.equal("message" in JSON.parse(calls.find(call => call.url.endsWith("/invite")).body), false);
  assert.deepEqual(result, { url: "https://onedrive.example/item1", invited: ["klaus@gmail.com"], failed: ["petra@example.org"] });
});

test("Google invites each person as a reader with Google's notification email and the message", async () => {
  const { chrome } = fakeChrome({ tokens: { gdrive: valid } });
  const { calls, fetch } = recorder(url => url.includes("/permissions?") ? json({ id: "perm" }) : json({ webViewLink: "https://drive.google.com/file/d/file1/view" }));
  const result = await createCloudStorage({ chrome, fetch }).invite("gdrive", "file1", { recipients: ["klaus@gmail.com", "pat@firma.de"], message: "Bitte ansehen & Feedback geben" });
  const invites = calls.filter(call => call.url.includes("/permissions?"));
  assert.equal(invites.length, 2);
  for (const call of invites) {
    const url = new URL(call.url);
    assert.equal(url.pathname, "/drive/v3/files/file1/permissions");
    assert.equal(url.searchParams.get("sendNotificationEmail"), "true");
    assert.equal(url.searchParams.get("emailMessage"), "Bitte ansehen & Feedback geben");
    assert.equal(url.searchParams.get("supportsAllDrives"), "true");
  }
  assert.deepEqual(invites.map(call => JSON.parse(call.body)), [
    { type: "user", role: "reader", emailAddress: "klaus@gmail.com" },
    { type: "user", role: "reader", emailAddress: "pat@firma.de" },
  ]);
  assert.deepEqual(result, { url: "https://drive.google.com/file/d/file1/view", invited: ["klaus@gmail.com", "pat@firma.de"], failed: [] });
});

test("Google gives invited people an expiry date and blocks downloads for the whole file", async () => {
  const { chrome } = fakeChrome({ tokens: { gdrive: valid } });
  const { calls, fetch } = recorder(url => url.includes("/permissions?") ? json({ id: "perm" }) : json({ webViewLink: "https://drive.google.com/x" }));
  await createCloudStorage({ chrome, fetch }).invite("gdrive", "file1", { recipients: ["klaus@gmail.com"], expiresAt: IN_A_WEEK, blockDownload: true });
  assert.deepEqual(JSON.parse(calls.find(call => call.url.includes("/permissions?")).body),
    { type: "user", role: "reader", emailAddress: "klaus@gmail.com", expirationTime: IN_A_WEEK });
  const update = calls.find(call => call.method === "PATCH");
  assert.equal(new URL(update.url).pathname, "/drive/v3/files/file1");
  assert.deepEqual(JSON.parse(update.body), { copyRequiresWriterPermission: true });
  assert.equal(new URL(calls.find(call => call.url.includes("/permissions?")).url).searchParams.has("emailMessage"), false, "no message, no message parameter");
});

test("Google reports the addresses it could not invite and keeps the others", async () => {
  const { chrome } = fakeChrome({ tokens: { gdrive: valid } });
  const { fetch } = recorder((url, options) => {
    if (url.includes("/permissions?")) return JSON.parse(options.body).emailAddress === "petra@example.org"
      ? json({ error: { message: "Invalid sharing request" } }, 400) : json({ id: "perm" });
    return json({ webViewLink: "https://drive.google.com/x" });
  });
  const result = await createCloudStorage({ chrome, fetch }).invite("gdrive", "file1", { recipients: ["klaus@gmail.com", "petra@example.org"] });
  assert.deepEqual(result, { url: "https://drive.google.com/x", invited: ["klaus@gmail.com"], failed: ["petra@example.org"] });
});

test("an invitation without valid people, with a too long message or an unsupported setting sends nothing", async () => {
  const { chrome } = fakeChrome({ tokens: { onedrive: valid, gdrive: valid } });
  const { calls, fetch } = recorder(url => oneDriveAccount("business", "me@firma.de")(url) || json({}));
  const cloud = createCloudStorage({ chrome, fetch });
  await assert.rejects(cloud.invite("onedrive", "item1", { recipients: [] }), /mindestens eine Person/);
  await assert.rejects(cloud.invite("onedrive", "item1", { recipients: ["klaus@gmail"] }), /„klaus@gmail“ ist keine gültige E-Mail-Adresse/);
  await assert.rejects(cloud.invite("onedrive", "item1", { recipients: ["klaus@gmail.com"], message: "x".repeat(2001) }), /2000 Zeichen/);
  await assert.rejects(cloud.invite("gdrive", "file1", { recipients: ["klaus@gmail.com"], expiresAt: new Date(Date.now() + 400 * 86400000).toISOString() }), /höchstens ein Jahr/);
  assert.equal(calls.filter(call => call.method === "POST" || call.method === "PATCH").length, 0);
  await assert.rejects(cloud.invite("onedrive", "item1", { recipients: ["klaus@gmail.com"], expiresAt: IN_A_WEEK }), /Einladungen.*kein Ablaufdatum/);
  await assert.rejects(cloud.invite("onedrive", "item1", { recipients: ["klaus@gmail.com"], blockDownload: true }), /Einladungen.*Downloads nicht sperren/);
  assert.equal(calls.some(call => call.url.endsWith("/invite")), false);
});

test("OneDrive work accounts create links that expire and block downloads", async () => {
  const { chrome } = fakeChrome({ tokens: { onedrive: valid } });
  const { calls, fetch } = recorder(url => oneDriveAccount("business", "me@firma.de")(url) || json({ link: { webUrl: "https://firma-my.sharepoint.com/:v:/x" } }));
  assert.equal(await createCloudStorage({ chrome, fetch }).createLink("onedrive", "item1", "organization", { expiresAt: IN_A_WEEK, blockDownload: true }), "https://firma-my.sharepoint.com/:v:/x");
  const request = calls.find(call => call.url.endsWith("/createLink"));
  // Graph documents the blocksDownload link type only for its beta endpoint.
  assert.equal(request.url, "https://graph.microsoft.com/beta/me/drive/items/item1/createLink");
  assert.deepEqual(JSON.parse(request.body), { type: "blocksDownload", scope: "organization", expirationDateTime: IN_A_WEEK });
  await createCloudStorage({ chrome, fetch }).createLink("onedrive", "item1", "organization", { expiresAt: IN_A_WEEK });
  assert.equal(calls.filter(call => call.url.endsWith("/createLink"))[1].url, "https://graph.microsoft.com/v1.0/me/drive/items/item1/createLink");
});

test("a refused OneDrive download block is reported as such", async () => {
  const { chrome } = fakeChrome({ tokens: { onedrive: valid } });
  const { fetch } = recorder(url => oneDriveAccount("business", "me@firma.de")(url) || json({ error: { message: "Invalid request" } }, 400));
  await assert.rejects(createCloudStorage({ chrome, fetch }).createLink("onedrive", "item1", "anyone", { blockDownload: true }), /OneDrive hat die Download-Sperre für diesen Link abgelehnt/);
});

test("invitations already sent are reported even when the connection drops or the file link cannot be read", async () => {
  const { chrome } = fakeChrome({ tokens: { gdrive: valid, onedrive: valid } });
  const google = recorder((url, options) => {
    if (url.includes("/permissions?")) {
      if (JSON.parse(options.body).emailAddress === "klaus@gmail.com") return json({ id: "perm" });
      throw new TypeError("Failed to fetch");
    }
    return json({ webViewLink: "https://drive.google.com/x" });
  });
  assert.deepEqual(await createCloudStorage({ chrome, fetch: google.fetch }).invite("gdrive", "file1", { recipients: ["klaus@gmail.com", "petra@example.org", "pat@firma.de"] }),
    { url: "https://drive.google.com/x", invited: ["klaus@gmail.com"], failed: ["petra@example.org", "pat@firma.de"] });
  assert.equal(google.calls.filter(call => call.url.includes("/permissions?")).length, 2, "stops after the connection dropped");
  const microsoft = recorder(url => url.endsWith("/invite") ? json({ value: [{ id: "p1" }] }) : json({ error: { message: "busy" } }, 503));
  assert.deepEqual(await createCloudStorage({ chrome, fetch: microsoft.fetch }).invite("onedrive", "item1", { recipients: ["klaus@gmail.com"] }),
    { url: null, invited: ["klaus@gmail.com"], failed: [] });
});


test("a personal OneDrive refuses link expiry and download block instead of ignoring them", async () => {
  const { chrome } = fakeChrome({ tokens: { onedrive: valid } });
  const { calls, fetch } = recorder(url => oneDriveAccount("personal", "me@outlook.com")(url) || json({ link: { webUrl: "https://1drv.ms/v/abc" } }));
  const cloud = createCloudStorage({ chrome, fetch });
  await assert.rejects(cloud.createLink("onedrive", "item1", "anyone", { expiresAt: IN_A_WEEK }), /Microsoft 365 Business/);
  await assert.rejects(cloud.createLink("onedrive", "item1", "anyone", { blockDownload: true }), /Microsoft 365 Business/);
  assert.equal(calls.some(call => call.url.endsWith("/createLink")), false);
  await cloud.createLink("onedrive", "item1", "anyone");
  assert.deepEqual(JSON.parse(calls.find(call => call.url.endsWith("/createLink")).body), { type: "view", scope: "anonymous" });
});

test("Google blocks downloads of a linked file and refuses a link expiry it cannot set", async () => {
  const { chrome } = fakeChrome({ tokens: { gdrive: valid } });
  const { calls, fetch } = recorder(url => url.includes("/permissions?") ? json({ id: "perm" }) : json({ webViewLink: "https://drive.google.com/x" }));
  const cloud = createCloudStorage({ chrome, fetch });
  await assert.rejects(cloud.createLink("gdrive", "file1", "anyone", { expiresAt: IN_A_WEEK }), /Google Drive kennt für Links kein Ablaufdatum/);
  assert.equal(calls.length, 0);
  await cloud.createLink("gdrive", "file1", "anyone", { blockDownload: true });
  assert.deepEqual(JSON.parse(calls.find(call => call.method === "PATCH").body), { copyRequiresWriterPermission: true });
  assert.deepEqual(JSON.parse(calls.find(call => call.url.includes("/permissions?")).body), { role: "reader", type: "anyone" });
});

test("without a download block a later link lifts Google's earlier block again", async () => {
  const { chrome } = fakeChrome({ tokens: { gdrive: valid } });
  const { calls, fetch } = recorder(url => url.includes("/permissions?") ? json({ id: "perm" }) : json({ webViewLink: "https://drive.google.com/x" }));
  await createCloudStorage({ chrome, fetch }).createLink("gdrive", "file1", "anyone", { blockDownload: false });
  assert.deepEqual(JSON.parse(calls.find(call => call.method === "PATCH").body), { copyRequiresWriterPermission: false });
});

test("a refused Google invitation still reports the download block it already changed", async () => {
  const { chrome } = fakeChrome({ tokens: { gdrive: valid } });
  const { fetch } = recorder(url => url.includes("/permissions?") ? json({ error: { message: "Invalid sharing request" } }, 400) : json({ id: "file1" }));
  const error = await createCloudStorage({ chrome, fetch }).invite("gdrive", "file1", { recipients: ["klaus@gmail.com"], blockDownload: false }).catch(error => error);
  assert.match(error.message, /Invalid sharing request/);
  assert.equal(error.blockDownload, false);
});
