import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
const extension = new URL('../chrome-extension/', import.meta.url);

// The "Meine Aufnahmen" page with a fake extension API holding two recordings.
async function libraryPage(page, recordings, storage = {}) {
  await page.route('**/extension-ui/**', async route => {
    const name = new URL(route.request().url()).pathname.replace('/extension-ui/', '');
    if (name.includes('..') || !/^[a-z0-9/_.-]+$/i.test(name)) return route.abort();
    const contentType = name.endsWith('.js') ? 'application/javascript' : name.endsWith('.html') ? 'text/html' : name.endsWith('.css') ? 'text/css' : name.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream';
    await route.fulfill({ contentType, body: await readFile(new URL(name, extension)) });
  });
  await page.addInitScript(({ recordings, storage }) => {
    window.__messages = [];
    window.__storage = structuredClone(storage);
    window.__storageChanged = (changes, area) => (window.__storageListeners || []).forEach(listener => listener(changes, area));
    let stored = recordings;
    window.chrome = {
      storage: { local: {
        get: async key => (typeof key === 'string' ? { [key]: window.__storage[key] } : { ...window.__storage }),
        set: async values => { Object.assign(window.__storage, structuredClone(values)); },
      }, onChanged: { addListener(listener) { (window.__storageListeners ||= []).push(listener); }, removeListener() {} } },
      runtime: {
        id: 'a'.repeat(32), getURL: path => `${location.origin}/extension-ui/${path}`,
        getManifest: () => ({ version: '0.1.0', oauth2: { client_id: 'google-test' } }),
        onMessage: { addListener(listener) { window.__onMessage = listener; } },
        sendMessage: async message => {
          window.__messages.push(message);
          if (message.type === 'GET_RECORDINGS') return { ok: true, recordings: stored };
          if (message.type === 'SET_CLOUD_FAKE') { stored = stored.map(item => item.id === message.id ? { ...item, cloud: message.cloud } : item); return { ok: true }; }
          if (message.type === 'REMOVE_FAKE') { stored = stored.filter(item => item.id !== message.id); return { ok: true }; }
          // The real rename rules, with the fake recordings behind them.
          if (message.type === 'RENAME_RECORDING') {
            const { renameRecording } = await import('/extension-ui/names.js');
            try {
              return { ok: true, ...await renameRecording({ update: async (id, changes) => {
                const found = stored.find(item => item.id === id && id !== window.__goneOnRename);
                if (!found) return null;
                stored = stored.map(item => item.id === id ? { ...item, ...changes } : item);
                return { ...found, ...changes };
              } }, message.id, message.name) };
            } catch (error) { return { ok: false, error: error.message }; }
          }
          if (message.type === 'DELETE_RECORDING' && window.__holdDelete) await window.__holdDelete;
          if (message.type === 'DELETE_RECORDING' && message.id === window.__failDelete) return { ok: false, error: 'Beende zuerst die Aufnahme.' };
          if (message.type === 'DELETE_RECORDING') { stored = stored.filter(item => item.id !== message.id); return { ok: true }; }
          // The real collection store, with the fake storage and recordings behind it.
          if (['MOVE_RECORDINGS', 'EDIT_COLLECTIONS', 'SET_FAVORITE', 'SET_TAGS'].includes(message.type)) {
            const { createCollectionStore } = await import('/extension-ui/recording-collections.js');
            window.__collectionStore ||= createCollectionStore({ storage: window.chrome.storage.local, records: { updateMany: async (ids, changes) => {
              stored = stored.map(item => ids.includes(item.id) ? { ...item, ...(typeof changes === 'function' ? changes(item) : changes) } : item);
              return ids.length;
            } } });
            try {
              const store = window.__collectionStore;
              return { ok: true, ...(message.type === 'MOVE_RECORDINGS' ? await store.move(message) : message.type === 'SET_FAVORITE' ? await store.favorite(message) : message.type === 'SET_TAGS' ? await store.tags(message) : await store.edit(message.edit)) };
            } catch (error) { return { ok: false, error: error.message }; }
          }
          if (message.type === 'SET_TAGS' && window.__holdTags) await window.__holdTags;
          if (message.type === 'UPLOAD_TO_CLOUD' && window.__holdUpload) await window.__holdUpload;
          if (message.type === 'UPLOAD_TO_CLOUD') return { ok: true, item: { itemId: 'od1', webUrl: 'https://onedrive.example/od1' } };
          if (message.type === 'CREATE_CLOUD_LINK' && window.__holdLink) await window.__holdLink;
          if (message.type === 'CREATE_CLOUD_LINK' && message.id === window.__failLink) return { ok: false, error: 'Kein Speicherplatz mehr.' };
          if (message.type === 'CREATE_CLOUD_LINK') { stored = stored.map(item => item.id === message.id ? { ...item, cloud: { ...item.cloud, [message.provider]: { itemId: `${message.provider}-${item.id}`, shareUrl: `https://share.example/${item.id}`, scope: message.scope } } } : item); return { ok: true, url: `https://share.example/${message.id}`, item: { itemId: `${message.provider}-${message.id}` } }; }
          if (message.type === 'CLOUD_SHARING_FEATURES') return { ok: true, features: window.__features || null };
          if (message.type === 'GET_RECORDING') return { ok: true, objectUrl: 'data:video/webm;base64,' };
          if (message.type === 'CLOUD_STATUS') return { ok: true, providers: { onedrive: { name: 'OneDrive', configured: true, connected: true, folder: { id: 'f1', name: 'Videos' } } } };
          return { ok: true };
        },
      },
      permissions: { contains: async () => false, request: async () => true },
    };
  }, { recordings, storage });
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
  // The theme is chosen in Settings, not in the app bar.
  await expect(bar.getByRole('radiogroup', { name: 'Darstellung' })).toHaveCount(0);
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
  await page.locator('.library-filter').getByRole('button', { name: /^Alle/ }).click();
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

const three = [...recordings, { id: 'v2', name: 'Onboarding', kind: 'video', mimeType: 'video/webm', durationMs: 30000, bytes: 1_000_000, createdAt: now - 120_000, status: 'finished' }];
const moves = page => page.evaluate(() => window.__messages.filter(message => message.type === 'MOVE_RECORDINGS').map(({ ids, collectionId }) => ({ ids, collectionId })));
async function newCollection(page, name) {
  await page.getByRole('button', { name: 'Neue Sammlung' }).click();
  await page.getByRole('textbox', { name: 'Name der Sammlung' }).fill(name);
  await page.keyboard.press('Enter');
  await expect(page.locator('.collection-item', { hasText: name })).toBeVisible();
}
const collection = (page, name) => page.locator('.collection-item', { hasText: name });

test('a card dragged onto a new collection moves there and the collection lists only its recordings', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, three);
  await newCollection(page, 'Kunden');
  await page.locator('.recording-item[data-id="v1"]').dragTo(collection(page, 'Kunden'));
  await expect.poll(() => moves(page)).toEqual([{ ids: ['v1'], collectionId: (await page.evaluate(() => window.__storage.recordingCollections[0].id)) }]);
  await expect(collection(page, 'Kunden')).toContainText('1');
  await collection(page, 'Kunden').click();
  await expect(page.locator('.recording-item')).toHaveCount(1);
  await expect(page.locator('.recording-item[data-id="v1"]')).toBeVisible();
  // The type filter still works inside a collection.
  await page.locator('.library-filter').getByRole('button', { name: 'Screenshots' }).click();
  await expect(page.locator('.recording-item')).toHaveCount(0);
  await page.locator('.library-filter').getByRole('button', { name: /^Alle/ }).click();
  await page.locator('.collection-item', { hasText: 'Ohne Sammlung' }).click();
  await expect(page.locator('.recording-item')).toHaveCount(2);
  await page.locator('.collection-item', { hasText: 'Alle Aufnahmen' }).click();
  await expect(page.locator('.recording-item')).toHaveCount(3);
});

test('several selected cards are dragged, moved by menu or deleted together', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, three);
  await newCollection(page, 'Intern');
  const id = await page.evaluate(() => window.__storage.recordingCollections[0].id);
  await page.locator('.recording-item[data-id="v1"]').getByRole('checkbox', { name: 'Auswählen' }).check();
  // Shift selects everything between the last choice and this card.
  await page.locator('.recording-item[data-id="i1"]').getByRole('checkbox', { name: 'Auswählen' }).click({ modifiers: ['Shift'] });
  await expect(page.locator('.selection-bar')).toContainText('3 ausgewählt');
  await page.locator('.recording-item[data-id="v2"]').getByRole('checkbox', { name: 'Auswählen' }).uncheck();
  await expect(page.locator('.selection-bar')).toContainText('2 ausgewählt');
  await page.locator('.recording-item[data-id="i1"]').dragTo(collection(page, 'Intern'));
  await expect.poll(() => moves(page)).toEqual([{ ids: ['v1', 'i1'], collectionId: id }]);
  await expect(page.locator('.selection-bar')).toBeHidden();
  // Without a mouse: the card's menu moves it back out of the collection.
  await page.locator('.recording-item[data-id="v1"]').getByRole('button', { name: 'Verschieben nach…' }).click();
  await page.getByRole('menuitem', { name: 'Ohne Sammlung' }).click();
  await expect.poll(async () => (await moves(page)).at(-1)).toEqual({ ids: ['v1'], collectionId: '' });
  // Bulk delete asks once more.
  for (const card of ['v1', 'v2']) await page.locator(`.recording-item[data-id="${card}"]`).getByRole('checkbox', { name: 'Auswählen' }).check();
  const remove = page.locator('.selection-bar').getByRole('button', { name: 'Aufnahmen löschen' });
  await remove.click();
  await expect(page.locator('.recording-item')).toHaveCount(3);
  await page.locator('.selection-bar').getByRole('button', { name: 'Wirklich löschen?' }).click();
  await expect(page.locator('.recording-item')).toHaveCount(1);
});

test('collections can be renamed, reordered by dragging and deleted without deleting their recordings', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, three);
  await newCollection(page, 'Eins');
  await newCollection(page, 'Zwei');
  await collection(page, 'Zwei').dragTo(collection(page, 'Eins'));
  await expect(page.locator('.collection-item[data-collection-id]:not([data-collection-id="all"]):not([data-collection-id="none"]):not([data-collection-id="favorites"])')).toHaveText([/Zwei/, /Eins/]);
  await collection(page, 'Eins').getByRole('button', { name: 'Umbenennen' }).click();
  await page.getByRole('textbox', { name: 'Name der Sammlung' }).fill('Projekte');
  await page.keyboard.press('Enter');
  await expect(collection(page, 'Projekte')).toBeVisible();
  await page.locator('.recording-item[data-id="v2"]').dragTo(collection(page, 'Projekte'));
  await expect.poll(async () => (await moves(page)).length).toBe(1);
  const remove = collection(page, 'Projekte').getByRole('button', { name: 'Sammlung löschen' });
  await remove.click();
  await collection(page, 'Projekte').getByRole('button', { name: 'Wirklich löschen?' }).click();
  await expect(collection(page, 'Projekte')).toHaveCount(0);
  // The recording is not rewritten; it simply counts as unsorted again.
  expect(await moves(page)).toHaveLength(1);
  await expect(page.locator('.collection-item', { hasText: 'Ohne Sammlung' })).toContainText('3');
  await expect(page.locator('.recording-item')).toHaveCount(3);
  await expect(page.evaluate(() => window.__messages.some(message => message.type === 'DELETE_RECORDING'))).resolves.toBe(false);
});

test('a bulk delete that fails part way shows what is left and keeps only the failed card selected', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, three);
  await page.evaluate(() => { window.__failDelete = 'v2'; });
  for (const card of ['v1', 'v2']) await page.locator(`.recording-item[data-id="${card}"]`).getByRole('checkbox', { name: 'Auswählen' }).check();
  await page.locator('.selection-bar').getByRole('button', { name: 'Aufnahmen löschen' }).click();
  await page.locator('.selection-bar').getByRole('button', { name: 'Wirklich löschen?' }).click();
  await expect(page.locator('.recording-item')).toHaveCount(2);
  await expect(page.locator('.recording-item[data-id="v1"]')).toHaveCount(0);
  await expect(page.locator('.selection-bar')).toContainText('1 ausgewählt');
  await expect(page.locator('.recording-item[data-id="v2"]').getByRole('checkbox', { name: 'Auswählen' })).toBeChecked();
  await expect(page.locator('#libraryMessage')).toContainText('1 von 2 Aufnahmen gelöscht');
  await expect(page.locator('#libraryMessage')).toContainText('Beende zuerst die Aufnahme.');
});

test('dragging that starts on a checkbox moves nothing', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, three);
  await newCollection(page, 'Kunden');
  const box = page.locator('.recording-item[data-id="v1"]').getByRole('checkbox', { name: 'Auswählen' });
  await page.locator('.recording-item[data-id="v1"]').hover();
  await box.dragTo(collection(page, 'Kunden'));
  await page.waitForTimeout(200);
  expect(await moves(page)).toEqual([]);
});

test('clearing the selection also forgets where a Shift range starts', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, three);
  await page.locator('.recording-item[data-id="v1"]').getByRole('checkbox', { name: 'Auswählen' }).check();
  await page.locator('.selection-bar').getByRole('button', { name: 'Auswahl aufheben' }).click();
  await page.locator('.recording-item[data-id="i1"]').getByRole('checkbox', { name: 'Auswählen' }).click({ modifiers: ['Shift'] });
  await expect(page.locator('.selection-bar')).toContainText('1 ausgewählt');
});

test('"Alle auswählen" and Ctrl+A select only the recordings shown, not those filtered out', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, filterRecordings);
  const selectAll = page.getByRole('button', { name: 'Alle auswählen' });
  const checked = () => page.locator('.recording-item.selected').evaluateAll(items => items.map(item => item.dataset.id));
  // Only the videos are shown: the screenshot stays unselected.
  await page.locator('[data-filter="video"]').click();
  await selectAll.click();
  await expect.poll(checked).toEqual(['v1', 'v2']);
  await expect(page.locator('.selection-bar')).toContainText('2 ausgewählt');
  await page.locator('[data-filter="all"]').click();
  await expect(page.locator('.selection-bar')).toContainText('2 ausgewählt');
  await expect(page.locator('.recording-item[data-id="i1"] .select-box input')).not.toBeChecked();
  await page.locator('.selection-bar').getByRole('button', { name: 'Auswahl aufheben' }).click();
  // Ctrl+A (Cmd+A on a Mac) selects all shown cards, but not while typing in the search.
  const search = page.getByRole('searchbox', { name: 'Aufnahmen durchsuchen' });
  await search.fill('Rechnung');
  await search.press('ControlOrMeta+a');
  await expect(page.locator('.selection-bar')).toBeHidden();
  await search.fill('');
  // Nor while a menu is open.
  await page.getByRole('button', { name: 'Sortieren' }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.locator('.selection-bar')).toBeHidden();
  await page.keyboard.press('Escape');
  // A focused card checkbox is no text field: Ctrl+A selects all there.
  await page.locator('.recording-item[data-id="v2"] .select-box input').focus();
  await page.keyboard.press('ControlOrMeta+a');
  await expect.poll(checked).toEqual(['v1', 'i1', 'v2']);
  // On a phone the button keeps only its icon and stays on the search row.
  await page.setViewportSize({ width: 400, height: 800 });
  await expect(page.locator('#selectAllButton .query-label')).toBeHidden();
  const [row, button] = await Promise.all([search.boundingBox(), selectAll.boundingBox()]);
  expect(Math.abs(button.y + button.height / 2 - (row.y + row.height / 2))).toBeLessThan(4);
  // With no cards shown there is nothing to select.
  await search.fill('nichts passt');
  await expect(selectAll).toBeHidden();
});

test('an empty new collection field closes when focus leaves it, and the move menu closes on Tab', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, three);
  await page.getByRole('button', { name: 'Neue Sammlung' }).click();
  await expect(page.getByRole('textbox', { name: 'Name der Sammlung' })).toBeFocused();
  await page.getByRole('heading', { name: 'Meine Aufnahmen', level: 1 }).click();
  await expect(page.getByRole('textbox', { name: 'Name der Sammlung' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Neue Sammlung' })).toBeVisible();
  await page.locator('.recording-item[data-id="v1"]').getByRole('button', { name: 'Verschieben nach…' }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('menu')).toHaveCount(0);
});

// The Notion-style filter: search, rules as chips and a sort menu.
const filterRecordings = [...recordings, { id: 'v2', name: 'Besprechung Müller', kind: 'video', mimeType: 'video/webm', durationMs: 20000, bytes: 30_000_000, createdAt: now - 5 * 86400000, status: 'finished', thumbnail: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' }];
const cardIds = page => page.locator('.recording-item').evaluateAll(items => items.map(item => item.dataset.id));

test('a filter rule is added from the Filter menu, shown as a chip and removed again', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, filterRecordings);
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Größe' }).click();
  const editor = page.getByRole('dialog', { name: 'Größe' });
  await editor.getByRole('combobox', { name: 'Bedingung' }).selectOption('gt');
  await editor.getByRole('spinbutton', { name: 'MB' }).fill('10');
  await expect.poll(() => cardIds(page)).toEqual(['v2']);
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  const chip = page.locator('.query-chip');
  await expect(chip).toContainText('Größe');
  await expect(chip).toContainText('10 MB');
  // The chip opens the same rule again.
  await chip.locator('.query-chip-open').click();
  await page.getByRole('dialog', { name: 'Größe' }).getByRole('combobox', { name: 'Bedingung' }).selectOption('lt');
  await expect.poll(() => cardIds(page)).toEqual(['v1', 'i1']);
  await page.keyboard.press('Escape');
  await chip.getByRole('button', { name: 'Filter entfernen' }).click();
  await expect(page.locator('.query-chip')).toHaveCount(0);
  await expect(page.locator('.recording-item')).toHaveCount(3);
});

test('"+ Filter" next to the chips adds another rule', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, filterRecordings);
  const add = page.getByRole('button', { name: 'Filter hinzufügen' });
  await expect(add).toHaveCount(0);
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Favorit' }).click();
  await page.keyboard.press('Escape');
  await expect(add).toBeVisible();
  await add.click();
  await page.getByRole('menuitem', { name: 'Größe' }).click();
  await expect(page.getByRole('dialog', { name: 'Größe' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.query-chip')).toHaveCount(2);
  await page.getByRole('button', { name: 'Zurücksetzen' }).click();
  await expect(add).toHaveCount(0);
});

test('search, rules joined by and or or, and the type tabs work together', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, filterRecordings);
  const search = page.getByRole('searchbox', { name: 'Aufnahmen durchsuchen' });
  await search.fill('muller');
  await expect.poll(() => cardIds(page)).toEqual(['v2']);
  await search.fill('');
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Länge' }).click();
  await page.getByRole('dialog', { name: 'Länge' }).getByRole('spinbutton', { name: 'Minuten' }).fill('1');
  await page.keyboard.press('Escape');
  await expect.poll(() => cardIds(page)).toEqual(['v1']);
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Im Ordner' }).click();
  await page.getByRole('dialog', { name: 'Im Ordner' }).getByRole('combobox', { name: 'Wert' }).selectOption('false');
  await page.keyboard.press('Escape');
  await expect.poll(() => cardIds(page)).toEqual([]);
  await expect(page.locator('#recordingsList')).toContainText('Keine passenden Aufnahmen.');
  await page.getByRole('combobox', { name: 'Verknüpfung' }).selectOption('any');
  await expect.poll(() => cardIds(page)).toEqual(['v1', 'i1', 'v2']);
  await page.getByRole('button', { name: 'Screenshots' }).click();
  await expect.poll(() => cardIds(page)).toEqual(['i1']);
  // The rules are kept for the next visit.
  await expect.poll(() => page.evaluate(() => window.__storage.libraryQuery?.rules.length)).toBe(2);
});

test('the sort menu orders the cards by name or size and leaves the day headings out', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, filterRecordings);
  await expect.poll(() => cardIds(page)).toEqual(['v1', 'i1', 'v2']);
  await page.getByRole('button', { name: 'Sortieren' }).click();
  await page.getByRole('menuitemradio', { name: 'Name' }).click();
  await page.getByRole('menuitemradio', { name: 'Aufsteigend' }).click();
  await expect.poll(() => cardIds(page)).toEqual(['v2', 'v1', 'i1']);
  await expect(page.locator('.recording-day')).toHaveCount(0);
  await page.getByRole('menuitemradio', { name: 'Größe' }).click();
  await page.getByRole('menuitemradio', { name: 'Absteigend' }).click();
  await expect.poll(() => cardIds(page)).toEqual(['v2', 'v1', 'i1']);
  await page.getByRole('menuitemradio', { name: 'Aufsteigend' }).click();
  await expect.poll(() => cardIds(page)).toEqual(['i1', 'v1', 'v2']);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Sortieren' }).click();
  await page.getByRole('menuitemradio', { name: 'Datum' }).click();
  await page.getByRole('menuitemradio', { name: 'Absteigend' }).click();
  await expect.poll(() => cardIds(page)).toEqual(['v1', 'i1', 'v2']);
  await expect(page.locator('.recording-day').first()).toBeVisible();
});

test('Reset clears the search and every rule and shows all recordings again', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, filterRecordings);
  const reset = page.getByRole('button', { name: 'Zurücksetzen' });
  await expect(reset).toBeHidden();
  await page.getByRole('searchbox', { name: 'Aufnahmen durchsuchen' }).fill('rech');
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Online gespeichert' }).click();
  await page.keyboard.press('Escape');
  await expect.poll(() => cardIds(page)).toEqual([]);
  await reset.click();
  await expect(page.getByRole('searchbox', { name: 'Aufnahmen durchsuchen' })).toHaveValue('');
  await expect(page.locator('.query-chip')).toHaveCount(0);
  await expect(page.locator('.recording-item')).toHaveCount(3);
  await expect(reset).toBeHidden();
});

// Renaming on the card, without opening the editor.
const renames = page => page.evaluate(() => window.__messages.filter(message => message.type === 'RENAME_RECORDING').map(({ id, name }) => ({ id, name })));

// A focused text field shows one thin accent border: no outline ring or shadow on top.
async function expectOneFocusLine(page, field) {
  const accent = await page.evaluate(() => { const probe = document.body.appendChild(document.createElement('i')); probe.style.color = 'var(--accent)'; const color = getComputedStyle(probe).color; probe.remove(); return color; });
  await expect(field).toHaveCSS('outline-style', 'none');
  await expect(field).toHaveCSS('box-shadow', 'none');
  await expect(field).toHaveCSS('border-top-width', '1px');
  await expect(field).toHaveCSS('border-top-color', accent);
}

test('the pen button renames a recording in its card and the search finds the new name at once', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, filterRecordings);
  const card = page.locator('.recording-item[data-id="v1"]');
  await card.getByRole('button', { name: 'Umbenennen' }).click();
  const field = card.getByRole('textbox', { name: 'Name der Aufnahme' });
  await expect(field).toBeFocused();
  await expectOneFocusLine(page, field);
  await expect(field).toHaveValue('Kundendemo');
  // The whole name is selected, so typing replaces it.
  await page.keyboard.type('Onboarding Teil 1');
  await page.keyboard.press('Enter');
  await expect(card.locator('.recording-title')).toHaveText('Onboarding Teil 1');
  await expect(field).toHaveCount(0);
  expect(await renames(page)).toEqual([{ id: 'v1', name: 'Onboarding Teil 1' }]);
  expect(await page.evaluate(() => window.__messages.some(message => message.type === 'OPEN_EDITOR'))).toBe(false);
  await page.getByRole('searchbox', { name: 'Aufnahmen durchsuchen' }).fill('onboard');
  await expect.poll(() => cardIds(page)).toEqual(['v1']);
});

test('the card opens the editor from its Bearbeiten button and renames from the pen right after the title', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, filterRecordings);
  const card = page.locator('.recording-item[data-id="v1"]');
  const actions = card.locator('.recording-actions');
  // The action bar has no pen any more; its edit button opens the editor.
  await expect(actions.getByRole('button', { name: 'Umbenennen' })).toHaveCount(0);
  await actions.getByRole('button', { name: 'Bearbeiten' }).click();
  await expect.poll(() => page.evaluate(() => window.__messages.filter(message => message.type === 'OPEN_EDITOR').map(message => message.id))).toEqual(['v1']);
  // The pen sits directly after the title, on its line.
  const pen = card.locator('.recording-title-line').getByRole('button', { name: 'Umbenennen' });
  const [title, penBox] = await Promise.all([card.locator('.recording-title').boundingBox(), pen.boundingBox()]);
  expect(penBox.x - (title.x + title.width)).toBeGreaterThanOrEqual(0);
  expect(penBox.x - (title.x + title.width)).toBeLessThan(12);
  expect(Math.abs((penBox.y + penBox.height / 2) - (title.y + title.height / 2))).toBeLessThan(4);
  // The preview button is named by the title itself.
  await expect(card.getByRole('button', { name: 'Kundendemo', exact: true })).toHaveClass(/recording-open/);
  await pen.click();
  const field = card.getByRole('textbox', { name: 'Name der Aufnahme' });
  await expect(field).toBeFocused();
  // A short title still gets a field across the whole title line.
  const [fieldBox, lineBox] = await Promise.all([field.boundingBox(), card.locator('.recording-title-line').boundingBox()]);
  expect(fieldBox.width).toBeGreaterThan(lineBox.width);
  await page.keyboard.press('Escape');
  // Clicking the title text still opens the editor, as before.
  await card.locator('.recording-title').click();
  await expect.poll(() => page.evaluate(() => window.__messages.filter(message => message.type === 'OPEN_EDITOR').length)).toBe(2);
});

test('F2 on a card starts renaming; Escape cancels, an empty or unchanged name sends nothing, clicking away saves', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, filterRecordings);
  const card = page.locator('.recording-item[data-id="i1"]');
  const field = card.getByRole('textbox', { name: 'Name der Aufnahme' });
  await card.locator('.recording-open').focus();
  await page.keyboard.press('F2');
  await expect(field).toBeFocused();
  await page.keyboard.type('Weg damit');
  await page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
  await expect(card.locator('.recording-title')).toHaveText('Rechnung');
  await expect(card.locator('.recording-open')).toBeFocused();
  await page.keyboard.press('F2');
  await field.fill('   ');
  await page.keyboard.press('Enter');
  await expect(card.locator('.recording-title')).toHaveText('Rechnung');
  await page.keyboard.press('F2');
  await page.keyboard.press('Enter');
  expect(await renames(page)).toEqual([]);
  await page.keyboard.press('F2');
  await field.fill('Rechnung März');
  await page.locator('h1').click();
  await expect(card.locator('.recording-title')).toHaveText('Rechnung März');
  expect(await renames(page)).toEqual([{ id: 'i1', name: 'Rechnung März' }]);
});

test('a rename that fails shows the reason and keeps the old name', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, filterRecordings);
  await page.evaluate(() => { window.__goneOnRename = 'v2'; });
  const card = page.locator('.recording-item[data-id="v2"]');
  await card.getByRole('button', { name: 'Umbenennen' }).click();
  await card.getByRole('textbox', { name: 'Name der Aufnahme' }).fill('Neu');
  await page.keyboard.press('Enter');
  await expect(page.locator('#libraryMessage')).toContainText('Die Aufnahme ist nicht mehr verfügbar.');
  await expect(card.locator('.recording-title')).toHaveText('Besprechung Müller');
  await expect(card.getByRole('textbox', { name: 'Name der Aufnahme' })).toHaveCount(0);
});

// Favorites: a star on every card, a "Favoriten" view and the selection bar.
const starred = page => page.locator('.recording-item').evaluateAll(items => items.filter(item => item.querySelector('.favorite-button[aria-pressed=true]')).map(item => item.dataset.id));

test('the star on a card marks a favorite and takes it back', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, filterRecordings);
  const card = page.locator('.recording-item[data-id="i1"]');
  await card.getByRole('button', { name: 'Zu Favoriten' }).click();
  await expect(card.getByRole('button', { name: 'Aus Favoriten' })).toHaveAttribute('aria-pressed', 'true');
  expect(await starred(page)).toEqual(['i1']);
  // The list was read again, so the star comes from the stored recording.
  await page.evaluate(() => window.__messages.length = 0);
  await card.getByRole('button', { name: 'Aus Favoriten' }).click();
  await expect(card.getByRole('button', { name: 'Zu Favoriten' })).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => window.__messages.filter(m => m.type === 'SET_FAVORITE').map(({ ids, favorite }) => ({ ids, favorite })))).toEqual([{ ids: ['i1'], favorite: false }]);
  expect(await page.evaluate(() => window.__messages.some(m => m.type === 'GET_RECORDINGS'))).toBe(true);
});

test('the Favoriten view lists only starred recordings and says how to add some when empty', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, filterRecordings);
  const favorites = page.locator('.collection-item[data-collection-id="favorites"]');
  await expect(favorites).toContainText('Favoriten');
  await expect(favorites.locator('.count')).toHaveText('0');
  await favorites.locator('.collection-open').click();
  await expect(page.locator('.recording-item')).toHaveCount(0);
  await expect(page.locator('#recordingsList')).toContainText('Noch keine Favoriten. Markiere Aufnahmen mit dem Stern.');
  await page.locator('.collection-item[data-collection-id="all"] .collection-open').click();
  await page.locator('.recording-item[data-id="v2"]').getByRole('button', { name: 'Zu Favoriten' }).click();
  await expect(favorites.locator('.count')).toHaveText('1');
  await favorites.locator('.collection-open').click();
  await expect.poll(() => cardIds(page)).toEqual(['v2']);
  // Taking the star back here removes the card from the view.
  await page.locator('.recording-item[data-id="v2"]').getByRole('button', { name: 'Aus Favoriten' }).click();
  await expect(page.locator('.recording-item')).toHaveCount(0);
});

test('the selection bar stars several recordings at once and takes the stars back', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, filterRecordings);
  await page.locator('.recording-item[data-id="v1"] .select-box input').check();
  await page.locator('.recording-item[data-id="v2"] .select-box input').check();
  const bar = page.locator('#selectionBar');
  await bar.getByRole('button', { name: 'Zu Favoriten' }).click();
  await expect.poll(() => starred(page)).toEqual(['v1', 'v2']);
  await expect(bar).toBeVisible();
  // All selected are starred now, so the same button takes the stars back.
  await bar.getByRole('button', { name: 'Aus Favoriten' }).click();
  await expect.poll(() => starred(page)).toEqual([]);
});

// Tags: a panel on every card and in the selection bar, chips on the card, a filter rule.
const chips = (page, id) => page.locator(`.recording-item[data-id="${id}"] .tag-chip`).allTextContents();

test('tags are added, picked from earlier ones and removed in a card panel', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, filterRecordings);
  await page.locator('.recording-item[data-id="v1"]').getByRole('button', { name: 'Tags' }).click();
  const panel = page.getByRole('dialog', { name: 'Tags' });
  const input = panel.getByRole('combobox', { name: 'Tag hinzufügen' });
  await expect(input).toBeFocused();
  await expectOneFocusLine(page, input);
  await input.fill('Kunde');
  await input.press('Enter');
  await expect.poll(() => chips(page, 'v1')).toEqual(['Kunde']);
  await input.fill('Demo');
  await input.press('Enter');
  await expect.poll(() => chips(page, 'v1')).toEqual(['Kunde', 'Demo']);
  await expect(input).toHaveValue('');
  await expect(panel.getByRole('checkbox', { name: 'Demo' })).toBeChecked();
  await panel.getByRole('checkbox', { name: 'Demo' }).uncheck();
  await expect.poll(() => chips(page, 'v1')).toEqual(['Kunde']);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  // Another card offers the tags used before; typing narrows the list.
  await page.locator('.recording-item[data-id="i1"]').getByRole('button', { name: 'Tags' }).click();
  await expect(panel.getByRole('checkbox')).toHaveCount(1);
  await panel.getByRole('combobox', { name: 'Tag hinzufügen' }).fill('ku');
  await expect(panel.getByRole('checkbox', { name: 'Kunde' })).not.toBeChecked();
  await panel.getByRole('checkbox', { name: 'Kunde' }).check();
  await expect.poll(() => chips(page, 'i1')).toEqual(['Kunde']);
  // The search finds a tag too.
  await page.keyboard.press('Escape');
  await page.getByRole('searchbox', { name: 'Aufnahmen durchsuchen' }).fill('kunde');
  await expect.poll(() => cardIds(page)).toEqual(['v1', 'i1']);
  expect(await page.evaluate(() => window.__messages.filter(m => m.type === 'SET_TAGS').map(({ ids, add = [], remove = [] }) => [ids, add, remove]))).toEqual([
    [['v1'], ['Kunde'], []], [['v1'], ['Demo'], []], [['v1'], [], ['Demo']], [['i1'], ['Kunde'], []],
  ]);
});

test('the selection bar adds a tag to several recordings and clears one that only some have', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, filterRecordings.map(item => item.id === 'v1' ? { ...item, tags: ['Kunde'] } : item));
  await page.locator('.recording-item[data-id="v1"] .select-box input').check();
  await page.locator('.recording-item[data-id="v2"] .select-box input').check();
  await page.locator('#selectionBar').getByRole('button', { name: 'Tags' }).click();
  const panel = page.getByRole('dialog', { name: 'Tags' });
  await panel.getByRole('combobox', { name: 'Tag hinzufügen' }).fill('Q4');
  await page.keyboard.press('Enter');
  await expect.poll(async () => [await chips(page, 'v1'), await chips(page, 'v2')]).toEqual([['Kunde', 'Q4'], ['Q4']]);
  // "Kunde" is on one of the two: half set. A click puts it on both, the next takes it off both.
  const kunde = panel.getByRole('checkbox', { name: 'Kunde' });
  await expect(kunde).toHaveJSProperty('indeterminate', true);
  await kunde.click();
  await expect.poll(async () => [await chips(page, 'v1'), await chips(page, 'v2')]).toEqual([['Kunde', 'Q4'], ['Q4', 'Kunde']]);
  await kunde.click();
  await expect.poll(async () => [await chips(page, 'v1'), await chips(page, 'v2')]).toEqual([['Q4'], ['Q4']]);
  await expect(page.locator('#selectionBar')).toBeVisible();
});

test('the Tag filter shows only recordings with or without a tag', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, filterRecordings.map(item => item.id === 'i1' ? { ...item, tags: ['Rechnung'] } : item.id === 'v2' ? { ...item, tags: ['Kunde'] } : item));
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Tag' }).click();
  const editor = page.getByRole('dialog', { name: 'Tag' });
  await editor.getByRole('combobox', { name: 'Tag', exact: true }).selectOption('Rechnung');
  await expect.poll(() => cardIds(page)).toEqual(['i1']);
  await editor.getByRole('combobox', { name: 'Bedingung' }).selectOption('hasNot');
  await expect.poll(() => cardIds(page)).toEqual(['v1', 'v2']);
  await page.keyboard.press('Escape');
  await expect(page.locator('.query-chip')).toContainText('Rechnung');
});

test('tags typed while an earlier one saves are all kept, and the limit of 20 is said', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const full = Array.from({ length: 20 }, (_, i) => `Tag ${i}`);
  await libraryPage(page, filterRecordings.map(item => item.id === 'i1' ? { ...item, tags: full } : item));
  await page.evaluate(() => { window.__holdTags = new Promise(resolve => { window.__releaseTags = resolve; }); });
  await page.locator('.recording-item[data-id="v1"]').getByRole('button', { name: 'Tags' }).click();
  const panel = page.getByRole('dialog', { name: 'Tags' });
  const input = panel.getByRole('combobox', { name: 'Tag hinzufügen' });
  await input.fill('Erster');
  await input.press('Enter');
  await input.fill('Zweiter');
  await input.press('Enter');
  await page.evaluate(() => { window.__holdTags = null; window.__releaseTags(); });
  await expect.poll(() => chips(page, 'v1')).toEqual(['Erster', 'Zweiter']);
  // Emoji count as one character each: 30 of them fit.
  await input.fill('🧪'.repeat(31));
  await input.press('Enter');
  await expect.poll(async () => (await chips(page, 'v1')).at(-1)).toBe('🧪'.repeat(30));
  await page.keyboard.press('Escape');
  await page.locator('.recording-item[data-id="i1"]').getByRole('button', { name: 'Tags' }).click();
  await input.fill('Neu');
  await input.press('Enter');
  await expect(page.locator('#libraryMessage')).toContainText('höchstens 20 Tags');
  await expect(input).toHaveValue('Neu');
  expect((await chips(page, 'i1')).length).toBe(20);
});

test('the tag panel follows its button and the list after a reload, and a click inside keeps it open', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, filterRecordings.map(item => item.id === 'v1' ? { ...item, tags: ['Kunde'] } : item));
  const button = () => page.locator('.recording-item[data-id="v1"]').getByRole('button', { name: 'Tags' });
  await button().click();
  const panel = page.getByRole('dialog', { name: 'Tags' });
  const input = panel.getByRole('combobox', { name: 'Tag hinzufügen' });
  await input.fill('Projekt');
  await input.press('Enter');
  await expect.poll(() => chips(page, 'v1')).toEqual(['Kunde', 'Projekt']);
  await expect(button()).toHaveAttribute('aria-expanded', 'true');
  // A click on the panel's own padding keeps it and the draft.
  await input.fill('Entwurf');
  const box = await panel.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + 3);
  await expect(input).toHaveValue('Entwurf');
  // Changed in another tab: the list reloads and the panel shows the new state.
  await page.evaluate(async () => {
    await window.chrome.runtime.sendMessage({ type: 'SET_TAGS', ids: ['v1'], remove: ['Kunde'], add: ['Extern'] });
  });
  await input.fill('');
  await page.evaluate(() => window.__onMessage({ type: 'RECORDINGS_REMOVED' }, { id: window.chrome.runtime.id }));
  await expect.poll(() => chips(page, 'v1')).toEqual(['Projekt', 'Extern']);
  await expect(panel.getByRole('checkbox', { name: 'Extern' })).toBeChecked();
  await expect(panel.getByRole('checkbox', { name: 'Kunde' })).not.toBeChecked();
  await panel.getByRole('combobox', { name: 'Tag hinzufügen' }).focus();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(button()).toBeFocused();
  // When its card goes away, the panel closes too.
  await button().click();
  await page.getByRole('searchbox', { name: 'Aufnahmen durchsuchen' }).fill('rechnung');
  await expect(panel).toHaveCount(0);
});

test('a saved Tag filter offers one entry per tag, whatever the spelling left', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, filterRecordings.map(item => item.id === 'v2' ? { ...item, tags: ['kunde'] } : item), { libraryQuery: { rules: [{ field: 'tag', op: 'has', value: 'Kunde' }] } });
  await expect.poll(() => cardIds(page)).toEqual(['v2']);
  await page.locator('.query-chip-open').click();
  const select = page.getByRole('dialog', { name: 'Tag' }).getByRole('combobox', { name: 'Tag', exact: true });
  await expect(select.locator('option')).toHaveText(['kunde']);
  await expect(select).toHaveValue('kunde');
});

// Grid or list, and a short muted preview when the pointer rests on a video card.
test('the view switches between a grid of cards and a list of rows and is kept', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, filterRecordings);
  const view = page.getByRole('group', { name: 'Ansicht' });
  await expect(view.getByRole('button', { name: 'Raster' })).toHaveAttribute('aria-pressed', 'true');
  const boxes = () => Promise.all(['v1', 'i1'].map(id => page.locator(`.recording-item[data-id="${id}"]`).boundingBox()));
  let [first, second] = await boxes();
  // Cards: several fit side by side.
  expect(first.width).toBeLessThan(400);
  await view.getByRole('button', { name: 'Liste' }).click();
  await expect(view.getByRole('button', { name: 'Liste' })).toHaveAttribute('aria-pressed', 'true');
  [first, second] = await boxes();
  // One row under the other, each as wide as the list, with a small preview.
  expect(second.y).toBeGreaterThan(first.y + first.height - 2);
  expect(first.width).toBeGreaterThan(700);
  expect((await page.locator('.recording-item[data-id="v1"] .thumb').boundingBox()).width).toBeLessThan(200);
  await expect(page.locator('.recording-item[data-id="v1"]').getByRole('button', { name: 'Herunterladen' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__storage.libraryQuery?.layout)).toBe('list');
});

// The preview reads the start of the video from the browser's own storage, so a
// test puts a few bytes there under the fixture's ID.
async function storeVideoBytes(page, id) {
  await page.evaluate(async id => {
    // The extension's own code creates the database and its stores first.
    const { ExtensionStore } = await import('/extension-ui/capture-core.js');
    await ExtensionStore.get(id);
    const db = await new Promise((resolve, reject) => { const r = indexedDB.open('sternberg-recorder-extension', 1); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['chunks'], 'readwrite');
      tx.objectStore('chunks').put({ id, seq: 0, offset: 0, data: new Uint8Array(2048).buffer });
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
  }, id);
}

test('resting the pointer on a video card plays a muted preview that stops when the pointer leaves', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, filterRecordings);
  await storeVideoBytes(page, 'v1');
  const card = page.locator('.recording-item[data-id="v1"]');
  await card.locator('.recording-title').hover();
  const preview = card.locator('video.hover-preview');
  await expect(preview).toHaveCount(1);
  await expect(preview).toHaveJSProperty('muted', true);
  // Read here, not through the service worker, and freed when it stops.
  const src = await preview.evaluate(video => video.src);
  expect(src).toMatch(/^blob:/);
  await page.mouse.move(5, 5);
  await expect(preview).toHaveCount(0);
  expect(await page.evaluate(src => fetch(src).then(() => 'open', () => 'freed'), src)).toBe('freed');
  // A quick pass shows nothing.
  await card.locator('.recording-title').hover();
  await page.mouse.move(5, 5);
  await page.waitForTimeout(900);
  await expect(page.locator('video.hover-preview')).toHaveCount(0);
  // Screenshots have nothing to preview; the player replaces the preview.
  await page.locator('.recording-item[data-id="i1"] .recording-title').hover();
  await page.waitForTimeout(900);
  await expect(page.locator('video.hover-preview')).toHaveCount(0);
  await card.locator('.recording-title').hover();
  await expect(preview).toHaveCount(1);
  await card.getByRole('button', { name: 'Video abspielen' }).click();
  await expect(card.locator('.recording-player video')).toHaveCount(1);
  await expect(preview).toHaveCount(0);
  expect(await page.evaluate(() => window.__messages.filter(m => m.type === 'GET_RECORDING').length)).toBe(1);
});

test('a preview is cancelled when its card is filtered away and stops when reduced motion is switched on', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, filterRecordings);
  await storeVideoBytes(page, 'v1');
  const card = page.locator('.recording-item[data-id="v1"]');
  await card.locator('.recording-title').hover();
  await page.getByRole('searchbox', { name: 'Aufnahmen durchsuchen' }).evaluate(input => { input.value = 'nichts'; input.dispatchEvent(new Event('input')); });
  await page.waitForTimeout(900);
  await expect(page.locator('video.hover-preview')).toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Aufnahmen durchsuchen' }).evaluate(input => { input.value = ''; input.dispatchEvent(new Event('input')); });
  await card.locator('.recording-title').hover();
  await expect(card.locator('video.hover-preview')).toHaveCount(1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('video.hover-preview')).toHaveCount(0);
});

test('in the list the player covers the preview, its buttons stay on it, and rows stay readable on narrower windows', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  const tags = Array.from({ length: 12 }, (_, i) => `Thema ${i}`);
  await libraryPage(page, filterRecordings.map(item => item.id === 'v1' ? { ...item, tags, cloud: { onedrive: { itemId: 'od1' } } } : item));
  await page.getByRole('group', { name: 'Ansicht' }).getByRole('button', { name: 'Liste' }).click();
  const card = page.locator('.recording-item[data-id="v1"]');
  const thumb = await card.locator('.thumb').boundingBox();
  // The middle of the preview is the play button, not the editor.
  await page.mouse.click(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2);
  const player = card.locator('.recording-player');
  await expect(player).toHaveCount(1);
  expect(await page.evaluate(() => window.__messages.some(m => m.type === 'OPEN_EDITOR'))).toBe(false);
  const box = await player.boundingBox();
  for (const key of ['x', 'y', 'width', 'height']) expect(Math.abs(box[key] - thumb[key])).toBeLessThan(2);
  const inside = (inner, outer) => inner.x >= outer.x - 1 && inner.y >= outer.y - 1 && inner.x + inner.width <= outer.x + outer.width + 1 && inner.y + inner.height <= outer.y + outer.height + 1;
  expect(inside(await card.getByRole('button', { name: 'Video schließen' }).boundingBox(), box)).toBe(true);
  for (const width of [801, 390]) {
    await page.setViewportSize({ width, height: 900 });
    expect((await card.locator('.recording-title').boundingBox()).width, `title at ${width}px`).toBeGreaterThan(80);
    const select = await card.locator('.select-box').boundingBox();
    for (const name of ['Video schließen', 'Vollbild']) {
      const button = await card.getByRole('button', { name }).boundingBox();
      expect(button.x >= select.x + select.width || button.y >= select.y + select.height, `${name} clear of the checkbox at ${width}px`).toBe(true);
      expect(inside(button, await player.boundingBox()), `${name} on the player at ${width}px`).toBe(true);
    }
  }
});

// "Aufräumen": suggestions to free browser storage, chosen and deleted in one dialog.
const cleanupRecordings = [
  { id: 'old', name: 'Alte Demo', kind: 'video', mimeType: 'video/webm', durationMs: 60000, bytes: 50 * 1024 * 1024, createdAt: now - 45 * 86400000, status: 'finished' },
  { id: 'older', name: 'Ganz alt', kind: 'video', mimeType: 'video/webm', durationMs: 60000, bytes: 20 * 1024 * 1024, createdAt: now - 60 * 86400000, status: 'finished', cloud: { onedrive: { itemId: 'od9' } } },
  { id: 'star', name: 'Lieblingsvideo', kind: 'video', mimeType: 'video/webm', durationMs: 60000, bytes: 900_000_000, createdAt: now - 90 * 86400000, status: 'finished', favorite: true },
  { id: 'new', name: 'Neu', kind: 'video', mimeType: 'video/webm', durationMs: 60000, bytes: 1_000_000, createdAt: now - 60_000, status: 'finished' },
];

test('Aufräumen suggests recordings to delete, never favorites, and deletes the chosen ones after one more click', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await libraryPage(page, cleanupRecordings);
  await page.getByRole('button', { name: 'Aufräumen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Speicher aufräumen' });
  await expect(dialog).toBeVisible();
  const old = dialog.getByRole('radio', { name: /Älter als 30 Tage/ });
  await expect(old).toContainText('2 Aufnahmen');
  await expect(dialog.getByRole('radio', { name: /Größer als 100 MB/ })).toHaveCount(0);
  await old.click();
  await expect(dialog.getByRole('checkbox')).toHaveCount(2);
  await expect(dialog.getByRole('checkbox', { name: /Lieblingsvideo/ })).toHaveCount(0);
  // One of them is online too: its online copy goes with it, so the dialog says so.
  const warning = dialog.getByText('Auch die Kopien in OneDrive oder Google Drive werden gelöscht.');
  await expect(warning).toBeVisible();
  await dialog.getByRole('checkbox', { name: /Ganz alt/ }).uncheck();
  await expect(warning).toBeHidden();
  const remove = dialog.getByRole('button', { name: /1 Aufnahme löschen/ });
  await expect(remove).toContainText('50.0 MB');
  await remove.click();
  expect(await page.evaluate(() => window.__messages.filter(m => m.type === 'DELETE_RECORDING').length)).toBe(0);
  await dialog.getByRole('button', { name: /Wirklich löschen/ }).click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => window.__messages.filter(m => m.type === 'DELETE_RECORDING').map(m => m.id))).toEqual(['old']);
  await expect(page.locator('.recording-item')).toHaveCount(3);
  await expect(page.locator('#libraryMessage')).toContainText('1 Aufnahme gelöscht. 50.0 MB frei.');
});

test('Aufräumen says when there is nothing to clean up', async ({ page }) => {
  await libraryPage(page, cleanupRecordings.filter(item => item.id === 'new' || item.id === 'star'));
  await page.getByRole('button', { name: 'Aufräumen' }).click();
  await expect(page.getByRole('dialog', { name: 'Speicher aufräumen' })).toContainText('Nichts aufzuräumen.');
});

test('Aufräumen checks the latest list before deleting and keeps choices while switching groups', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const big = { id: 'huge', name: 'Riesig', kind: 'video', mimeType: 'video/webm', durationMs: 60000, bytes: 200 * 1024 * 1024, createdAt: now - 50 * 86400000, status: 'finished' };
  await libraryPage(page, [...cleanupRecordings, big]);
  await page.getByRole('button', { name: 'Aufräumen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Speicher aufräumen' });
  // An unticked recording stays unticked after looking at another group.
  await dialog.getByRole('checkbox', { name: /Riesig/ }).uncheck();
  await dialog.getByRole('checkbox', { name: /Ganz alt/ }).uncheck();
  await dialog.getByRole('radio', { name: /Größer als 100 MB/ }).click();
  await dialog.getByRole('radio', { name: /Älter als 30 Tage/ }).click();
  await expect(dialog.getByRole('checkbox', { name: /Riesig/ })).not.toBeChecked();
  // Arrow keys move between the suggestions; only the chosen one is in the Tab order.
  await dialog.getByRole('radio', { name: /Älter als 30 Tage/ }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(dialog.getByRole('radio', { name: /Größer als 100 MB/ })).toBeFocused();
  await expect(dialog.getByRole('radio', { name: /Größer als 100 MB/ })).toHaveAttribute('aria-checked', 'true');
  await expect(dialog.getByRole('radio', { name: /Älter als 30 Tage/ })).toHaveAttribute('tabindex', '-1');
  await page.keyboard.press('ArrowLeft');
  // Starred in another tab meanwhile: nothing is deleted, and the dialog shows the new state.
  await page.evaluate(() => window.chrome.runtime.sendMessage({ type: 'SET_FAVORITE', ids: ['old'], favorite: true }));
  await dialog.getByRole('button', { name: /1 Aufnahme löschen/ }).click();
  await dialog.getByRole('button', { name: /Wirklich löschen/ }).click();
  await expect(dialog).toContainText('Die Liste hat sich geändert. Prüfe die Auswahl.');
  expect(await page.evaluate(() => window.__messages.filter(m => m.type === 'DELETE_RECORDING').length)).toBe(0);
  await expect(dialog.getByRole('checkbox', { name: /Alte Demo/ })).toHaveCount(0);
  // While deleting, the choices are locked.
  await page.evaluate(() => { window.__holdDelete = new Promise(resolve => { window.__releaseDelete = resolve; }); });
  await dialog.getByRole('checkbox', { name: /Riesig/ }).check();
  await dialog.getByRole('button', { name: /löschen/ }).click();
  await dialog.getByRole('button', { name: /Wirklich löschen/ }).click();
  await expect(dialog.getByRole('checkbox', { name: /Riesig/ })).toBeDisabled();
  await page.evaluate(() => { window.__holdDelete = null; window.__releaseDelete(); });
  await expect(dialog).toHaveCount(0);
});

test('the cleanup warning stays readable on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await libraryPage(page, cleanupRecordings);
  await page.getByRole('button', { name: 'Aufräumen' }).click();
  const warning = page.getByText('Auch die Kopien in OneDrive oder Google Drive werden gelöscht.');
  const box = await warning.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
});

// Sharing a collection: one link per recording, collected in a text to copy.
test('a collection is shared as a list of links, one per recording, ready to copy', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const inKunden = filterRecordings.map(item => item.id === 'v2' ? item : { ...item, collectionId: 'kunden' });
  await libraryPage(page, inKunden, { recordingCollections: [{ id: 'kunden', name: 'Kunden' }] });
  await page.evaluate(() => { window.__clipboard = ''; navigator.clipboard.writeText = async text => { window.__clipboard = text; }; window.__failLink = 'i1'; });
  await page.locator('.collection-item[data-collection-id="kunden"]').getByRole('button', { name: 'Sammlung teilen…' }).click();
  const dialog = page.getByRole('dialog', { name: '„Kunden“ teilen' });
  await expect(dialog).toContainText('2 Aufnahmen');
  await dialog.getByRole('radio', { name: 'OneDrive' }).check();
  await dialog.getByRole('radio', { name: 'Jeder mit dem Link' }).check();
  await dialog.getByRole('button', { name: /Links erstellen/ }).click();
  const links = dialog.getByRole('textbox', { name: 'Links' });
  await expect(links).toHaveValue('Kunden\n\nKundendemo: https://share.example/v1');
  // One could not be shared: it is named with the reason; the others are still listed.
  await expect(dialog).toContainText('Rechnung');
  await expect(dialog).toContainText('Kein Speicherplatz mehr.');
  expect(await page.evaluate(() => window.__messages.filter(m => m.type === 'CREATE_CLOUD_LINK').map(({ id, provider, scope }) => [id, provider, scope]))).toEqual([
    ['v1', 'onedrive', 'anyone'], ['i1', 'onedrive', 'anyone'],
  ]);
  await dialog.getByRole('button', { name: 'Kopieren' }).click();
  expect(await page.evaluate(() => window.__clipboard)).toBe('Kunden\n\nKundendemo: https://share.example/v1');
  // The card now shows that it is shared.
  await page.keyboard.press('Escape');
  await expect(page.locator('.recording-item[data-id="v1"] .location-pill')).toHaveAttribute('data-location', 'shared');
});

test('a whole collection downloads into a folder named after it, and an empty one says so', async ({ page }) => {
  const inKunden = filterRecordings.map(item => item.id === 'i1' ? item : { ...item, collectionId: 'kunden' });
  await libraryPage(page, inKunden, { recordingCollections: [{ id: 'kunden', name: 'Kunden' }, { id: 'leer', name: 'Leer' }] });
  const download = page.locator('.collection-item[data-collection-id="kunden"]').getByRole('button', { name: 'Sammlung herunterladen' });
  await download.click();
  const expected = inKunden.filter(item => item.collectionId === 'kunden');
  await expect.poll(() => page.evaluate(() => window.__messages.filter(m => m.type === 'DOWNLOAD_RECORDING').map(m => [m.id, m.folder])))
    .toEqual(expected.map(item => [item.id, 'Kunden']));
  await expect(page.locator('#libraryMessage')).toContainText(`${expected.length} Aufnahmen werden in den Ordner „Kunden“ heruntergeladen.`);
  // The message names the folder as it is saved.
  await page.evaluate(() => window.__storageChanged({ recordingCollections: { newValue: [{ id: 'kunden', name: 'Kunden: A/B' }, { id: 'leer', name: 'Leer' }] } }, 'local'));
  await download.click();
  await expect(page.locator('#libraryMessage')).toContainText('in den Ordner „Kunden- A-B“ heruntergeladen.');
  await page.locator('.collection-item[data-collection-id="leer"]').getByRole('button', { name: 'Sammlung herunterladen' }).click();
  await expect(page.locator('#libraryMessage')).toContainText('Diese Sammlung ist leer.');
  expect(await page.evaluate(() => window.__messages.filter(m => m.type === 'DOWNLOAD_RECORDING').length)).toBe(2 * expected.length);
});

test('on a phone a collection chip keeps its name clickable beside its action buttons', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await libraryPage(page, filterRecordings.map(item => ({ ...item, collectionId: 'a' })), { recordingCollections: [{ id: 'a', name: 'A' }] });
  const item = page.locator('.collection-item[data-collection-id="a"]');
  await item.hover();
  const name = await item.locator('.collection-name').boundingBox();
  for (const button of await item.locator('.collection-action').all()) {
    const box = await button.boundingBox();
    expect(box.x >= name.x + name.width || box.x + box.width <= name.x).toBe(true);
  }
  await item.locator('.collection-name').click();
  await expect(item.locator('.collection-open')).toHaveAttribute('aria-pressed', 'true');
});

test('sharing an empty collection says so', async ({ page }) => {
  await libraryPage(page, filterRecordings, { recordingCollections: [{ id: 'leer', name: 'Leer' }] });
  await page.locator('.collection-item[data-collection-id="leer"]').getByRole('button', { name: 'Sammlung teilen…' }).click();
  const dialog = page.getByRole('dialog', { name: '„Leer“ teilen' });
  await expect(dialog).toContainText('Diese Sammlung ist leer.');
  await expect(dialog.getByRole('button', { name: /Links erstellen/ })).toHaveCount(0);
});

test('collection sharing runs once, follows changes elsewhere and keeps its feedback in the dialog', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const inKunden = filterRecordings.map(item => ({ ...item, collectionId: 'kunden' }));
  await libraryPage(page, inKunden, { recordingCollections: [{ id: 'kunden', name: 'Kunden' }] });
  await page.evaluate(() => { window.__clipboard = ''; navigator.clipboard.writeText = async text => { window.__clipboard = text; }; });
  const shareButton = page.locator('.collection-item[data-collection-id="kunden"] .collection-share-button');
  await shareButton.click();
  const dialog = page.getByRole('dialog', { name: '„Kunden“ teilen' });
  await page.evaluate(() => { window.__holdLink = new Promise(resolve => { window.__releaseLink = resolve; }); });
  await dialog.getByRole('button', { name: /Links erstellen/ }).click();
  // Closed and opened again while it runs: the same run is shown, no second one starts.
  await page.keyboard.press('Escape');
  await shareButton.click();
  await expect(dialog.getByRole('button', { name: /Links erstellen/ })).toBeDisabled();
  // Moved out of the collection in another tab before its turn: left out.
  await page.evaluate(() => window.chrome.runtime.sendMessage({ type: 'MOVE_RECORDINGS', ids: ['v2'], collectionId: '' }));
  await page.evaluate(() => { window.__holdLink = null; window.__releaseLink(); });
  const links = dialog.getByRole('textbox', { name: 'Links' });
  await expect(links).toHaveValue('Kunden\n\nKundendemo: https://share.example/v1\nRechnung: https://share.example/i1');
  expect(await page.evaluate(() => window.__messages.filter(m => m.type === 'CREATE_CLOUD_LINK').map(m => m.id))).toEqual(['v1', 'i1']);
  await dialog.getByRole('button', { name: 'Kopieren' }).click();
  await expect(dialog.getByRole('status')).toContainText('Links kopiert.');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(shareButton).toBeFocused();
});

test('collection sharing checks organization access before saving anything online and closes when the collection is deleted', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const name = 'W'.repeat(60);
  await libraryPage(page, filterRecordings.map(item => ({ ...item, collectionId: 'lang' })), { recordingCollections: [{ id: 'lang', name }] });
  await page.evaluate(() => { window.__features = { account: 'personal', organization: false, link: {}, people: {} }; });
  await page.locator('.collection-item[data-collection-id="lang"] .collection-share-button').click();
  const dialog = page.getByRole('dialog');
  // A long name wraps; the close button stays on screen.
  const close = await dialog.getByRole('button', { name: 'Schließen' }).boundingBox();
  expect(close.x + close.width).toBeLessThanOrEqual(390);
  await dialog.getByRole('radio', { name: 'Nur meine Organisation' }).check();
  await dialog.getByRole('button', { name: /Links erstellen/ }).click();
  await expect(dialog.getByRole('status')).toContainText('Jeder mit dem Link');
  expect(await page.evaluate(() => window.__messages.filter(m => m.type === 'CREATE_CLOUD_LINK').length)).toBe(0);
  await expect(dialog.getByRole('radio', { name: 'Jeder mit dem Link' })).toBeEnabled();
  await expect(dialog.getByRole('button', { name: /Links erstellen/ })).toBeEnabled();
  // Deleted in another tab: the dialog closes.
  await page.evaluate(async () => {
    await window.chrome.runtime.sendMessage({ type: 'EDIT_COLLECTIONS', edit: { op: 'delete', id: 'lang' } });
    window.__storageChanged?.({ recordingCollections: { newValue: window.__storage.recordingCollections } }, 'local');
  });
  await expect(dialog).toHaveCount(0);
});

// The sync with the desktop app, with a real folder handle and a fake service worker.
async function syncedLibrary(page, { recordings: list = recordings, answers = [], permission = 'granted' } = {}) {
  await page.addInitScript(({ answers, permission }) => {
    window.__answers = answers;
    window.__permission = permission;
    FileSystemHandle.prototype.queryPermission = async () => window.__permission;
    FileSystemHandle.prototype.requestPermission = async () => navigator.userActivation.isActive ? (window.__permission = 'granted') : 'denied';
  }, { answers, permission });
  await libraryPage(page, list);
  await page.evaluate(async () => {
    const { setSyncFolder } = await import('/extension-ui/folder-handle.js');
    await setSyncFolder(await (await navigator.storage.getDirectory()).getDirectoryHandle('OwnScreen', { create: true }));
    const send = window.chrome.runtime.sendMessage;
    window.chrome.runtime.sendMessage = async message => {
      if (message.type !== 'SYNC_LIBRARY') return send(message);
      window.__messages.push(message);
      const answer = window.__answers.shift() || { on: true, count: 2, remaining: 0, desktop: true };
      if (answer.wait) await new Promise(resolve => { window.__continue = resolve; });
      return { ok: true, ...answer };
    };
    window.dispatchEvent(new Event('focus'));
  });
}
const syncCalls = page => page.evaluate(() => window.__messages.filter(message => message.type === 'SYNC_LIBRARY').length);

test.describe('sync with the desktop app', () => {
  test.beforeEach(({ browserName }) => { test.skip(browserName !== 'chromium', 'Firefox has no folder access.'); });

  test('the page shows copying, stays quiet when all is done and looks again when the user comes back', async ({ page }) => {
    await syncedLibrary(page, { answers: [{ on: true, count: 1, remaining: 12 }, { on: true, count: 13, remaining: 0, desktop: true, wait: true }] });
    await expect(page.locator('#syncText')).toHaveText('12 Aufnahmen werden noch für die Desktop-App kopiert…');
    await expect(page.locator('#syncAction')).toBeHidden();
    await page.evaluate(() => window.__continue());
    await expect(page.locator('#syncBar')).toBeHidden();
    const before = await syncCalls(page);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => syncCalls(page)).toBe(before + 1);
    await expect(page.locator('#syncBar')).toBeHidden();
  });

  test('missing access is asked for with one click, and a problem leads to the settings', async ({ page }) => {
    await syncedLibrary(page, { permission: 'prompt', answers: [{ on: true, paused: true, remaining: 0 }, { on: true, count: 0, remaining: 1, error: 'Auf dem Laufwerk der Desktop-App ist zu wenig Platz.' }] });
    await expect(page.locator('#syncText')).toContainText('pausiert');
    await expect(page.locator('#syncAction')).toHaveText('Zugriff erlauben');
    await page.locator('#syncAction').click();
    await expect(page.locator('#syncText')).toHaveText('Auf dem Laufwerk der Desktop-App ist zu wenig Platz.');
    expect(await page.evaluate(() => window.__permission)).toBe('granted');
    await expect(page.locator('#syncAction')).toHaveText('Einstellungen öffnen');
    await page.locator('#syncAction').click();
    await expect.poll(() => page.evaluate(() => window.__messages.find(message => message.type === 'OPEN_OPTIONS')?.section)).toBe('desktopSync');
  });

  test('a page without a shared folder asks for nothing', async ({ page }) => {
    await libraryPage(page, recordings);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.locator('.recording-item')).toHaveCount(recordings.length);
    expect(await syncCalls(page)).toBe(0);
    await expect(page.locator('#syncBar')).toBeHidden();
  });

  test('synced recordings are marked as in the folder, and clean-up frees only their browser copy', async ({ page }) => {
    const syncFile = { name: 'Demo.mp4', size: 4_000_000, modified: 1 };
    const list = [
      { id: 'both', name: 'Beides', kind: 'video', status: 'finished', bytes: 200 * 1024 * 1024, createdAt: now, syncFile, thumbnail: recordings[0].thumbnail },
      { id: 'there', name: 'Nur Desktop', kind: 'video', status: 'finished', external: true, bytes: 300 * 1024 * 1024, createdAt: now, syncFile, thumbnail: recordings[0].thumbnail },
      { id: 'here', name: 'Nur hier', kind: 'video', status: 'finished', bytes: 1000, createdAt: now, syncFile: { ...syncFile, missing: true }, thumbnail: recordings[0].thumbnail },
    ];
    await syncedLibrary(page, { recordings: list });
    const place = id => page.locator(`.recording-item[data-id=${id}] .location-pill`);
    await expect(place('both')).toHaveText('Im Ordner');
    await expect(place('there')).toHaveText('Im Ordner');
    await expect(place('here')).toHaveText('Nur im Browser');
    await page.locator('#cleanupButton').click();
    await page.locator('.cleanup-group[data-group=large]').click();
    await expect(page.locator('.cleanup-row')).toHaveCount(1);
    await expect(page.locator('.cleanup-body')).toContainText('Sie liegen danach im OwnScreen-Papierkorb.');
    await page.locator('.cleanup-group[data-group=folder]').click();
    await expect(page.locator('.cleanup-row')).toHaveText(/Beides/);
    await expect(page.locator('.cleanup-body')).toContainText('Nur ihre Kopie im Browser wird gelöscht.');
    await page.locator('.cleanup-delete').click();
    await page.locator('.cleanup-delete').click();
    await expect(page.locator('dialog.cleanup-dialog')).toHaveCount(0);
    expect(await page.evaluate(() => window.__messages.filter(message => ['FREE_RECORDING', 'DELETE_RECORDING'].includes(message.type)).map(({ type, id }) => [type, id]))).toEqual([['FREE_RECORDING', 'both']]);
    await page.locator('.recording-item[data-id=both] .row-delete').click();
    await page.locator('.recording-item[data-id=both] .row-delete').click();
    await expect(page.locator('#libraryMessage')).toHaveText('Aufnahme gelöscht. Die Datei liegt im OwnScreen-Papierkorb.');
  });
});
