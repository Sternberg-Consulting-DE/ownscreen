import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const extension = new URL("../chrome-extension/", import.meta.url);
// A small OneDrive with Dokumente/Videos; the service worker is simulated.
async function openOptions(page, { connected = false, folder = null, folderPicker = true, hash = "", language = "de", picked = "Kunden" } = {}) {
  await page.route("**/cloud-folder/**", async route => {
    const name = new URL(route.request().url()).pathname.slice("/cloud-folder/".length);
    const type = { js: "text/javascript", html: "text/html", css: "text/css", png: "image/png", svg: "image/svg+xml" }[name.split(".").pop()];
    if (!type || !/^[a-z\d./-]+$/i.test(name) || name.includes("..")) return route.abort();
    await route.fulfill({ contentType: type, body: await readFile(new URL(name, extension)) });
  });
  await page.addInitScript(({ connected, folder, folderPicker, language, picked }) => {
    const drive = { root: { name: "OneDrive", path: "/", children: ["docs"] }, docs: { name: "Dokumente", path: "/Dokumente", children: ["videos"] }, videos: { name: "Videos", path: "/Dokumente/Videos", children: [] } };
    const providers = {
      onedrive: { name: "OneDrive", configured: true, connected, redirectUri: "https://x.chromiumapp.org/onedrive", folder },
      gdrive: { name: "Google Drive", configured: true, connected: false, redirectUri: "https://x.chromiumapp.org/gdrive", folder: null, folderPicker },
    };
    const describe = id => ({ id, name: drive[id].name, path: drive[id].path });
    // Google Drive folders OwnScreen may see: the ones it made or the user picked.
    const googleFolders = { kunden: picked };
    window.cancelGooglePicker = false;
    window.cloudMessages = [];
    window.cloudRequests = [];
    const handlers = {
      CLOUD_STATUS: () => ({ providers }),
      CLOUD_CONNECT: ({ provider }) => { providers[provider].connected = true; return { providers }; },
      CLOUD_DISCONNECT: ({ provider }) => { providers[provider].connected = false; providers[provider].folder = null; return { revoked: provider === "gdrive", providers }; },
      CLOUD_FOLDERS: ({ parentId = "root" }) => ({ folder: describe(parentId), folders: drive[parentId].children.map(id => ({ id, name: drive[id].name })) }),
      CLOUD_CREATE_FOLDER: async ({ provider, parentId = "root", name }) => {
        await window.createDelay;
        if (provider === "gdrive") {
          const id = `drive-${parentId}-${name.toLowerCase()}`;
          googleFolders[id] = name;
          return { folder: { id, name, path: name } };
        }
        const id = name.toLowerCase();
        drive[id] = { name, path: `${drive[parentId].path.replace(/\/$/, "")}/${name}`, children: [] };
        drive[parentId].children.push(id);
        return { folder: describe(id) };
      },
      CLOUD_SET_FOLDER: ({ provider, folderId }) => {
        providers[provider].folder = provider === "gdrive" ? { id: folderId, name: googleFolders[folderId], path: googleFolders[folderId] } : describe(folderId);
        return { providers };
      },
      CLOUD_PICK_FOLDER: ({ provider }) => {
        if (window.cancelGooglePicker) return { picked: null, providers };
        providers[provider].folder = { id: "kunden", name: picked, path: picked };
        return { picked: providers[provider].folder, providers };
      },
    };
    window.chrome = {
      runtime: { id: "test", sendMessage: async message => {
        window.cloudMessages.push(message.type);
        window.cloudRequests.push(message);
        const handler = handlers[message.type];
        return handler ? { ok: true, ...structuredClone(await handler(message)) } : { ok: false, error: "Nicht unterstützt" };
      } },
      permissions: { request: async () => true },
      storage: { local: {
        get: async () => ({ captureSettings: { saveDestination: "local", microphone: false }, captureDeskLanguage: language }),
        set: async () => {},
      } },
    };
  }, { connected, folder, folderPicker, language, picked });
  await page.goto("/cloud-folder/options.html" + hash);
  await expect(page.locator("#saveButton")).toBeEnabled();
}
const googleDrive = page => page.locator(".cloud-provider").filter({ has: page.locator("h3", { hasText: "Google Drive" }) });
const oneDrive = page => page.locator(".cloud-provider").filter({ has: page.locator("h3", { hasText: "OneDrive" }) });

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== "chromium", "The Chrome extension settings run in Chromium.");
});

test("connecting OneDrive asks for a folder and suggests creating OwnScreen", async ({ page }) => {
  await openOptions(page);
  await oneDrive(page).getByRole("button", { name: "Mit OneDrive verbinden" }).click();
  const dialog = page.getByRole("dialog", { name: "Ordner in OneDrive wählen" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".cloud-folder-current")).toHaveText("/");
  await dialog.getByRole("button", { name: "Ordner „OwnScreen“ anlegen und verwenden" }).click();
  await expect(dialog).toBeHidden();
  await expect(oneDrive(page).locator(".cloud-folder")).toContainText("Speichert in: /OwnScreen");
  await expect(oneDrive(page).getByRole("button", { name: "Ändern" })).toBeVisible();
});

test("changing the folder browses into subfolders, goes back up and keeps the old folder on cancel", async ({ page }) => {
  await openOptions(page, { connected: true, folder: { id: "root", name: "OneDrive", path: "/" } });
  await expect(oneDrive(page).locator(".cloud-folder")).toContainText("Speichert in: /");
  await oneDrive(page).getByRole("button", { name: "Ändern" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Dokumente" }).click();
  await dialog.getByRole("button", { name: "Videos" }).click();
  await expect(dialog.locator(".cloud-folder-current")).toHaveText("/Dokumente/Videos");
  await expect(dialog.getByText("Keine Unterordner")).toBeVisible();
  await dialog.getByRole("button", { name: "Übergeordneter Ordner" }).click();
  await expect(dialog.locator(".cloud-folder-current")).toHaveText("/Dokumente");
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await expect(dialog).toBeHidden();
  await expect(oneDrive(page).locator(".cloud-folder")).toContainText("Speichert in: /");
  expect(await page.evaluate(() => window.cloudMessages)).not.toContain("CLOUD_SET_FOLDER");

  await oneDrive(page).getByRole("button", { name: "Ändern" }).click();
  await dialog.getByRole("button", { name: "Dokumente" }).click();
  await dialog.getByLabel("Neuer Ordner hier").fill("Kunden");
  await dialog.getByLabel("Neuer Ordner hier").press("Enter");
  await expect(dialog.locator(".cloud-folder-current")).toHaveText("/Dokumente/Kunden");
  await dialog.getByRole("button", { name: "Diesen Ordner verwenden" }).click();
  await expect(oneDrive(page).locator(".cloud-folder")).toContainText("Speichert in: /Dokumente/Kunden");
});

test("a connected OneDrive without a folder says so and offers to choose one", async ({ page }) => {
  await openOptions(page, { connected: true });
  await expect(oneDrive(page).locator(".cloud-folder")).toContainText("Noch kein Ordner gewählt.");
  await expect(oneDrive(page).getByRole("button", { name: "Ordner wählen" })).toBeVisible();
});

const SUGGEST_GOOGLE = "Ordner „OwnScreen“ in „Meine Ablage“ anlegen und verwenden";
const PICK_GOOGLE = "Anderen Ordner in Google Drive wählen…";
const GOOGLE_HOW = "Google lässt in seinem Fenster nur einen vorhandenen Ordner auswählen, keinen neuen anlegen. Wähle dort den Ordner, in dem der neue liegen soll. Im nächsten Schritt legst du ihn hier an.";

test("connecting Google Drive offers the OwnScreen folder in My Drive or any folder through Google's picker", async ({ page }) => {
  await openOptions(page);
  await googleDrive(page).getByRole("button", { name: "Mit Google Drive verbinden" }).click();
  const dialog = page.getByRole("dialog", { name: "Ordner in Google Drive wählen" });
  await expect(dialog.getByRole("button", { name: SUGGEST_GOOGLE })).toBeVisible();
  await expect(dialog.locator(".cloud-folder-list")).toBeHidden();
  await expect(dialog.getByLabel("Neuer Ordner hier")).toBeHidden();
  // Google's picker cannot create folders; the dialog explains the two steps.
  await expect(dialog.getByText(GOOGLE_HOW)).toBeVisible();
  await page.evaluate(() => { window.cancelGooglePicker = true; });
  await dialog.getByRole("button", { name: PICK_GOOGLE }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Diesen Ordner verwenden" })).toBeHidden();
  await page.evaluate(() => { window.cancelGooglePicker = false; });
  await dialog.getByRole("button", { name: PICK_GOOGLE }).click();
  // After Google's picker the user may still make a subfolder there.
  await expect(dialog.locator(".cloud-folder-current")).toHaveText("Kunden");
  await expect(dialog.getByRole("button", { name: SUGGEST_GOOGLE })).toBeHidden();
  await dialog.getByRole("button", { name: "Diesen Ordner verwenden" }).click();
  await expect(dialog).toBeHidden();
  await expect(googleDrive(page).locator(".cloud-folder")).toContainText("Speichert in: Kunden");

  await googleDrive(page).getByRole("button", { name: "Ändern" }).click();
  await page.getByRole("dialog").getByRole("button", { name: SUGGEST_GOOGLE }).click();
  await expect(googleDrive(page).locator(".cloud-folder")).toContainText("Speichert in: OwnScreen");
});

test("a new Google Drive folder is created inside the folder picked in Google's picker", async ({ page }) => {
  await openOptions(page);
  await googleDrive(page).getByRole("button", { name: "Mit Google Drive verbinden" }).click();
  const dialog = page.getByRole("dialog", { name: "Ordner in Google Drive wählen" });
  await dialog.getByRole("button", { name: PICK_GOOGLE }).click();
  await expect(dialog.getByLabel("Neuer Ordner hier")).toHaveValue("OwnScreen");
  await dialog.getByLabel("Neuer Ordner hier").fill("Videos 2026");
  await dialog.getByLabel("Neuer Ordner hier").press("Enter");
  await expect(dialog).toBeHidden();
  await expect(googleDrive(page).locator(".cloud-folder")).toContainText("Speichert in: Videos 2026");
  const requests = await page.evaluate(() => window.cloudRequests);
  expect(requests.find(request => request.type === "CLOUD_CREATE_FOLDER")).toMatchObject({ provider: "gdrive", parentId: "kunden", name: "Videos 2026" });
  expect(requests.at(-1)).toMatchObject({ type: "CLOUD_SET_FOLDER", provider: "gdrive", folderId: "drive-kunden-videos 2026" });
});

test("a folder picked in Google's picker keeps its name in another interface language", async ({ page }) => {
  await openOptions(page, { language: "en", picked: "Klassisch" });
  await googleDrive(page).getByRole("button", { name: "Connect Google Drive" }).click();
  const dialog = page.getByRole("dialog", { name: "Choose a folder in Google Drive" });
  await dialog.getByRole("button", { name: "Choose another folder in Google Drive…" }).click();
  await expect(dialog.locator(".cloud-folder-current")).toHaveText("Klassisch");
});

test("closing the dialog after a Google pick keeps the picked folder", async ({ page }) => {
  await openOptions(page);
  await googleDrive(page).getByRole("button", { name: "Mit Google Drive verbinden" }).click();
  const dialog = page.getByRole("dialog", { name: "Ordner in Google Drive wählen" });
  await dialog.getByRole("button", { name: PICK_GOOGLE }).click();
  await expect(dialog.locator(".cloud-folder-current")).toHaveText("Kunden");
  // The pick is already saved, so the dialog no longer offers to cancel.
  await expect(dialog.getByRole("button", { name: "Abbrechen" })).toBeHidden();
  await dialog.getByRole("button", { name: "Schließen" }).click();
  await expect(googleDrive(page).locator(".cloud-folder")).toContainText("Speichert in: Kunden");
});

test("the folder dialog cannot be closed while a new folder is still being created", async ({ page }) => {
  await openOptions(page);
  await googleDrive(page).getByRole("button", { name: "Mit Google Drive verbinden" }).click();
  const dialog = page.getByRole("dialog", { name: "Ordner in Google Drive wählen" });
  await dialog.getByRole("button", { name: PICK_GOOGLE }).click();
  await page.evaluate(() => { window.createDelay = new Promise(resolve => { window.finishCreate = resolve; }); });
  await dialog.getByRole("button", { name: "Anlegen" }).click();
  await expect(dialog.getByRole("button", { name: "Schließen" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await page.evaluate(() => window.finishCreate());
  await expect(dialog).toBeHidden();
  await expect(googleDrive(page).locator(".cloud-folder")).toContainText("Speichert in: OwnScreen");
});

test("without the hosted picker page, Google Drive offers only the OwnScreen folder", async ({ page }) => {
  await openOptions(page, { folderPicker: false });
  await googleDrive(page).getByRole("button", { name: "Mit Google Drive verbinden" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: SUGGEST_GOOGLE })).toBeVisible();
  await expect(dialog.getByRole("button", { name: PICK_GOOGLE })).toBeHidden();
  await expect(dialog.getByText(GOOGLE_HOW)).toBeHidden();
});

test("the menu's Choose folder action opens the settings straight into the chooser", async ({ page }) => {
  await openOptions(page, { connected: true, hash: "#cloudFolder-onedrive" });
  const dialog = page.getByRole("dialog", { name: "Ordner in OneDrive wählen" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Ordner „OwnScreen“ anlegen und verwenden" }).click();
  await expect(oneDrive(page).locator(".cloud-folder")).toContainText("Speichert in: /OwnScreen");
});

test("disconnecting says whether access was also removed from the account and links there otherwise", async ({ page }) => {
  await openOptions(page, { connected: true, folder: { id: "docs", name: "Dokumente", path: "/Dokumente" } });
  await oneDrive(page).getByRole("button", { name: "Trennen" }).click();
  await expect(oneDrive(page).locator(".cloud-state")).toHaveText("Nicht verbunden.");
  await expect(oneDrive(page).locator(".cloud-message")).toContainText("Den Zugriff kannst du zusätzlich in deinem Microsoft-Konto entfernen.");
  await expect(oneDrive(page).getByRole("link", { name: "Privates Konto" })).toHaveAttribute("href", "https://account.live.com/consent/Manage");
  await expect(oneDrive(page).getByRole("link", { name: "Arbeits- oder Schulkonto" })).toHaveAttribute("href", "https://myapps.microsoft.com");
  await googleDrive(page).getByRole("button", { name: "Mit Google Drive verbinden" }).click();
  await page.keyboard.press("Escape");
  await googleDrive(page).getByRole("button", { name: "Trennen" }).click();
  await expect(googleDrive(page).locator(".cloud-message")).toHaveText("Getrennt. Der Zugriff wurde auch in deinem Google-Konto entfernt.");
});
