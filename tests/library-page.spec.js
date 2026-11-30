import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
const extension = new URL('../chrome-extension/', import.meta.url);

// The "Meine Aufnahmen" page with a fake extension API holding two recordings.
async function libraryPage(page, recordings) {
  await page.route('**/extension-ui/**', async route => {
    const name = new URL(route.request().url()).pathname.replace('/extension-ui/', '');
    if (name.includes('..') || !/^[a-z0-9/_.-]+$/i.test(name)) return route.abort();
    const contentType = name.endsWith('.js') ? 'application/javascript' : name.endsWith('.html') ? 'text/html' : name.endsWith('.css') ? 'text/css' : name.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream';
    await route.fulfill({ contentType, body: await readFile(new URL(name, extension)) });
  });
  await page.addInitScript(recordings => {
    window.__messages = [];
    let stored = recordings;
    window.chrome = {
      storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {}, removeListener() {} } },
      runtime: {
        id: 'a'.repeat(32), getURL: path => `${location.origin}/extension-ui/${path}`,
        getManifest: () => ({ version: '0.1.0', oauth2: { client_id: 'google-test' } }),
        onMessage: { addListener(listener) { window.__onMessage = listener; } },
        sendMessage: async message => {
          window.__messages.push(message);
          if (message.type === 'GET_RECORDINGS') return { ok: true, recordings: stored };
          if (message.type === 'SET_CLOUD_FAKE') { stored = stored.map(item => item.id === message.id ? { ...item, cloud: message.cloud } : item); return { ok: true }; }
          if (message.type === 'REMOVE_FAKE') { stored = stored.filter(item => item.id !== message.id); return { ok: true }; }
          if (message.type === 'DELETE_RECORDING') { stored = stored.filter(item => item.id !== message.id); return { ok: true }; }
          if (message.type === 'UPLOAD_TO_CLOUD' && window.__holdUpload) await window.__holdUpload;
          if (message.type === 'UPLOAD_TO_CLOUD') return { ok: true, item: { itemId: 'od1', webUrl: 'https://onedrive.example/od1' } };
          if (message.type === 'CLOUD_SHARING_FEATURES') return { ok: true, features: null };
          if (message.type === 'GET_RECORDING') return { ok: true, objectUrl: 'data:video/webm;base64,' };
          if (message.type === 'CLOUD_STATUS') return { ok: true, providers: { onedrive: { name: 'OneDrive', configured: true, connected: true, folder: { id: 'f1', name: 'Videos' } } } };
          return { ok: true };
        },
      },
      permissions: { contains: async () => false, request: async () => true },
    };
  }, recordings);
  await page.goto('/extension-ui/library.html');
}

const now = Date.now();
const recordings = [
  { id: 'v1', name: 'Kundendemo', kind: 'video', mimeType: 'video/webm', durationMs: 65000, bytes: 4_000_000, createdAt: now - 60_000, folderSavedAt: now, status: 'finished', thumbnail: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' },
  { id: 'i1', name: 'Rechnung', kind: 'image', mimeType: 'image/png', bytes: 200_000, createdAt: now - 2 * 86400000, thumbnail: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' },
];

test('My recordings lists every recording under the app bar and opens one in the editor', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, recordings);
  const bar = page.locator('.app-bar');
  for (const name of ['Meine Aufnahmen', 'Einstellungen', 'Neue Aufnahme']) await expect(bar.getByRole('button', { name, exact: true })).toBeVisible();
  await expect(bar.getByRole('link', { name: 'Feedback' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Meine Aufnahmen', level: 1 })).toBeVisible();
  await expect(page.locator('.recording-item')).toHaveCount(2);
  await expect(page.locator('.recording-item').first()).toContainText('Kundendemo');
  await expect(page.locator('.recording-item').first()).toContainText('1:05');
  // Cards sit side by side in a grid.
  const [first, second] = await Promise.all(['v1', 'i1'].map(id => page.locator(`.recording-item[data-id="${id}"]`).boundingBox()));
  expect(first.width).toBeGreaterThan(200);
  expect(second).toBeTruthy();
  await page.getByRole('button', { name: 'Videos' }).click();
  await expect(page.locator('.recording-item')).toHaveCount(1);
  await page.getByRole('button', { name: /^Alle/ }).click();
  await page.locator('.recording-item[data-id="v1"] .recording-title').click();
  await expect.poll(() => page.evaluate(() => window.__messages.find(message => message.type === 'OPEN_EDITOR')?.id)).toBe('v1');
  await bar.getByRole('button', { name: 'Einstellungen' }).click();
  await expect.poll(() => page.evaluate(() => window.__messages.some(message => message.type === 'OPEN_OPTIONS'))).toBe(true);
});

test('deleting a recording on My recordings asks once more and removes its card', async ({ page }) => {
  await libraryPage(page, recordings);
  const remove = page.locator('.recording-item[data-id="i1"] .row-delete');
  await remove.click();
  await expect(page.locator('.recording-item')).toHaveCount(2);
  await remove.click();
  await expect(page.locator('.recording-item')).toHaveCount(1);
});

test('without recordings My recordings says so', async ({ page }) => {
  await libraryPage(page, []);
  await expect(page.locator('#libraryEmpty')).toBeVisible();
});

test('a video plays inside its card preview and opens full screen from there', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, recordings);
  await page.evaluate(() => { HTMLVideoElement.prototype.requestFullscreen = async function () { window.__fullscreen = this.tagName; }; });
  const card = page.locator('.recording-item[data-id="v1"]');
  const thumbBox = await card.locator('.thumb').boundingBox();
  await card.getByRole('button', { name: 'Video abspielen' }).click();
  const video = card.locator('video');
  await expect(video).toBeVisible();
  // The video takes the place of the preview instead of opening below the card.
  const videoBox = await video.boundingBox();
  for (const key of ['x', 'y', 'width', 'height']) expect(Math.abs(videoBox[key] - thumbBox[key])).toBeLessThan(2);
  await card.getByRole('button', { name: 'Vollbild' }).click();
  await expect.poll(() => page.evaluate(() => window.__fullscreen)).toBe('VIDEO');
  await card.getByRole('button', { name: 'Video schließen' }).click();
  await expect(video).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Vollbild' })).toHaveCount(0);
});

test('sharing opens a dialog that asks to save online first and shows connected storage at once', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, recordings);
  const card = page.locator('.recording-item[data-id="v1"]');
  const height = (await card.boundingBox()).height;
  await card.getByRole('button', { name: 'Online teilen…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Online teilen' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Speichere die Aufnahme zuerst online');
  const onedrive = dialog.getByRole('button', { name: /In OneDrive speichern/ });
  await expect(onedrive).toBeVisible();
  await expect(onedrive.getByRole('img', { name: 'Verbunden' })).toBeVisible();
  // Google Drive is offered too, without a check mark while not signed in.
  const gdrive = dialog.getByRole('button', { name: /In Google Drive speichern/ });
  await expect(gdrive).toBeVisible();
  await expect(gdrive.getByRole('img', { name: 'Verbunden' })).toBeHidden();
  // The card stays as it is; nothing opens inside it.
  expect((await card.boundingBox()).height).toBe(height);
  await expect(card.locator('.cloud-share')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('saving online from the share dialog keeps the video playing and updates the card in place', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, recordings);
  const card = page.locator('.recording-item[data-id="v1"]');
  await card.getByRole('button', { name: 'Video abspielen' }).click();
  const video = await card.locator('video').elementHandle();
  await card.getByRole('button', { name: 'Online teilen…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Online teilen' });
  await dialog.getByRole('button', { name: /In OneDrive speichern/ }).click();
  await expect(card.locator('.location-pill')).toHaveAttribute('data-location', 'online');
  await expect(dialog.getByText('Speichere die Aufnahme zuerst online')).toBeHidden();
  expect(await video.evaluate(node => node.isConnected)).toBe(true);
  await dialog.getByRole('button', { name: 'Schließen' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Online teilen…' })).toBeFocused();
  // A copy is online now, so the dialog no longer asks to save it first.
  await card.getByRole('button', { name: 'Online teilen…' }).click();
  await expect(dialog.getByText('Speichere die Aufnahme zuerst online')).toBeHidden();
});

test('closing the share dialog during an upload keeps it running and blocks a second upload', async ({ page }) => {
  await libraryPage(page, recordings);
  await page.evaluate(() => { window.__holdUpload = new Promise(resolve => { window.__releaseUpload = resolve; }); });
  const card = page.locator('.recording-item[data-id="v1"]');
  const dialog = page.getByRole('dialog', { name: 'Online teilen' });
  await card.getByRole('button', { name: 'Online teilen…' }).click();
  await dialog.getByRole('button', { name: /In OneDrive speichern/ }).click();
  await expect(dialog.getByRole('status')).toContainText('Wird in OneDrive gespeichert');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await card.getByRole('button', { name: 'Online teilen…' }).click();
  await expect(dialog.getByRole('button', { name: /In OneDrive speichern/ })).toBeDisabled();
  await page.evaluate(() => window.__releaseUpload());
  await expect(card.locator('.location-pill')).toHaveAttribute('data-location', 'online');
  expect(await page.evaluate(() => window.__messages.filter(message => message.type === 'UPLOAD_TO_CLOUD').length)).toBe(1);
});

test('the share dialog starts fresh after a finished request and closes when its recording is removed elsewhere', async ({ page }) => {
  await libraryPage(page, recordings);
  const statusChecks = () => page.evaluate(() => window.__messages.filter(message => message.type === 'CLOUD_STATUS').length);
  const card = page.locator('.recording-item[data-id="v1"]');
  const dialog = page.getByRole('dialog', { name: 'Online teilen' });
  await card.getByRole('button', { name: 'Online teilen…' }).click();
  await expect(dialog).toBeVisible();
  const before = await statusChecks();
  await page.keyboard.press('Escape');
  // Reopening asks again who is signed in.
  await card.getByRole('button', { name: 'Online teilen…' }).click();
  await expect.poll(statusChecks).toBeGreaterThan(before);
  // Automatic clean-up removes the recording while its dialog is open.
  await page.evaluate(async () => {
    await window.chrome.runtime.sendMessage({ type: 'REMOVE_FAKE', id: 'v1' });
    window.__onMessage({ type: 'RECORDINGS_REMOVED' }, { id: window.chrome.runtime.id });
  });
  await expect(card).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
});

test('Escape and Enter right after starting an upload reopen the running request instead of a second one', async ({ page }) => {
  await libraryPage(page, recordings);
  await page.evaluate(() => { window.__holdUpload = new Promise(resolve => { window.__releaseUpload = resolve; }); });
  const card = page.locator('.recording-item[data-id="v1"]');
  const dialog = page.getByRole('dialog', { name: 'Online teilen' });
  await card.getByRole('button', { name: 'Online teilen…' }).click();
  await dialog.getByRole('button', { name: /In OneDrive speichern/ }).click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('button', { name: /In OneDrive speichern/ })).toBeDisabled();
  await dialog.getByRole('button', { name: /In OneDrive speichern/ }).click({ force: true }).catch(() => {});
  await page.evaluate(() => window.__releaseUpload());
  await expect(card.locator('.location-pill')).toHaveAttribute('data-location', 'online');
  expect(await page.evaluate(() => window.__messages.filter(message => message.type === 'UPLOAD_TO_CLOUD').length)).toBe(1);
});

test('an open share dialog follows sharing changed in another tab when the list reloads', async ({ page }) => {
  await libraryPage(page, recordings);
  const card = page.locator('.recording-item[data-id="v1"]');
  const dialog = page.getByRole('dialog', { name: 'Online teilen' });
  await card.getByRole('button', { name: 'Online teilen…' }).click();
  await expect(dialog.getByText('Speichere die Aufnahme zuerst online')).toBeVisible();
  await page.evaluate(async () => {
    await window.chrome.runtime.sendMessage({ type: 'SET_CLOUD_FAKE', id: 'v1', cloud: { onedrive: { itemId: 'od1', shareUrl: 'https://onedrive.example/s', scope: 'anyone' } } });
    window.__onMessage({ type: 'RECORDINGS_REMOVED' }, { id: window.chrome.runtime.id });
  });
  // What the dialog shows stays until the user refreshes it.
  await expect(dialog.getByText(/Die Freigabe wurde inzwischen an anderer Stelle geändert/)).toBeVisible();
  // The outdated panel cannot copy a link or describe access until it is refreshed.
  expect(await dialog.locator('.cloud-share').evaluate(panel => panel.inert)).toBe(true);
  await dialog.getByRole('button', { name: 'Aktualisieren' }).click();
  await expect(dialog.getByText('Speichere die Aufnahme zuerst online')).toBeHidden();
  await expect(dialog.getByRole('textbox', { name: 'Freigabelink' })).toHaveValue('https://onedrive.example/s');
  await expect(dialog.getByText(/Die Freigabe wurde inzwischen an anderer Stelle geändert/)).toBeHidden();
});

test('a dialog closed during a request learns about sharing changed elsewhere and keeps its own result', async ({ page }) => {
  await libraryPage(page, recordings);
  await page.evaluate(() => { window.__holdUpload = new Promise(resolve => { window.__releaseUpload = resolve; }); });
  const card = page.locator('.recording-item[data-id="v1"]');
  const dialog = page.getByRole('dialog', { name: 'Online teilen' });
  const notice = dialog.getByText(/Die Freigabe wurde inzwischen an anderer Stelle geändert/);
  await card.getByRole('button', { name: 'Online teilen…' }).click();
  await dialog.getByRole('button', { name: /In OneDrive speichern/ }).click();
  await page.keyboard.press('Escape');
  await page.evaluate(async () => {
    await window.chrome.runtime.sendMessage({ type: 'SET_CLOUD_FAKE', id: 'v1', cloud: { gdrive: { itemId: 'g1', shareUrl: 'https://drive.example/g', scope: 'anyone' } } });
    window.__onMessage({ type: 'RECORDINGS_REMOVED' }, { id: window.chrome.runtime.id });
  });
  await card.getByRole('button', { name: 'Online teilen…' }).click();
  await expect(notice).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Aktualisieren' })).toBeDisabled();
  await page.evaluate(() => window.__releaseUpload());
  // The upload's own result stays visible next to the notice.
  await expect(dialog.getByRole('status')).toContainText('In OneDrive gespeichert');
  await expect(dialog.getByRole('button', { name: 'Aktualisieren' })).toBeEnabled();
});

test('a share dialog whose recording is removed while it opens does not open', async ({ page }) => {
  await libraryPage(page, recordings);
  // The list must have loaded before the recording disappears behind it.
  await expect(page.locator('.recording-item[data-id="v1"]')).toBeVisible();
  await page.evaluate(async () => { await window.chrome.runtime.sendMessage({ type: 'REMOVE_FAKE', id: 'v1' }); });
  await page.locator('.recording-item[data-id="v1"]').getByRole('button', { name: 'Online teilen…' }).click();
  await expect.poll(() => page.evaluate(() => window.__messages.filter(message => message.type === 'GET_RECORDINGS').length)).toBeGreaterThan(1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a changed download block alone also shows the refresh notice', async ({ page }) => {
  const shared = { onedrive: { itemId: 'od1', shareUrl: 'https://onedrive.example/s', scope: 'anyone', blockDownload: true } };
  await libraryPage(page, recordings.map(item => item.id === 'v1' ? { ...item, cloud: shared } : item));
  const dialog = page.getByRole('dialog', { name: 'Online teilen' });
  await page.locator('.recording-item[data-id="v1"]').getByRole('button', { name: 'Online teilen…' }).click();
  await expect(dialog).toBeVisible();
  await page.evaluate(async cloud => {
    await window.chrome.runtime.sendMessage({ type: 'SET_CLOUD_FAKE', id: 'v1', cloud: { onedrive: { ...cloud.onedrive, blockDownload: false } } });
    window.__onMessage({ type: 'RECORDINGS_REMOVED' }, { id: window.chrome.runtime.id });
  }, shared);
  await expect(dialog.getByText(/Die Freigabe wurde inzwischen an anderer Stelle geändert/)).toBeVisible();
});
