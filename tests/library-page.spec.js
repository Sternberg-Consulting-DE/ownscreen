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
        getManifest: () => ({ version: '0.1.0' }),
        onMessage: { addListener() {} },
        sendMessage: async message => {
          window.__messages.push(message);
          if (message.type === 'GET_RECORDINGS') return { ok: true, recordings: stored };
          if (message.type === 'DELETE_RECORDING') { stored = stored.filter(item => item.id !== message.id); return { ok: true }; }
          if (message.type === 'CLOUD_STATUS') return { ok: true, providers: {} };
          return { ok: true };
        },
      },
      permissions: { contains: async () => false },
    };
  }, recordings);
  await page.goto('/extension-ui/library.html');
}

const now = Date.now();
const recordings = [
  { id: 'v1', name: 'Kundendemo', kind: 'video', mimeType: 'video/webm', durationMs: 65000, bytes: 4_000_000, createdAt: now - 60_000, folderSavedAt: now, status: 'complete', thumbnail: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' },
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
  await page.locator('.recording-item[data-id="v1"] .recording-open').click();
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
