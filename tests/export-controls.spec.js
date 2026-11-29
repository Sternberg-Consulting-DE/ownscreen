import { openRecordingSettings, closeRecordingSettings, openRecordingBackup, waitForRecordedMedia } from "./ui-helpers.js";
import { test, expect } from '@playwright/test';
import { fakeMediaScript } from './media-fixture.js';

test.beforeEach(async ({page}) => {
  await page.addInitScript(fakeMediaScript);
  await page.goto('/');
  await page.locator('#saveDestination').selectOption('local');
  await expect(page.locator('#statusText')).toHaveText('Ready');
  await openRecordingSettings(page);
  await page.locator('#countdownSelect').selectOption('0');
  await closeRecordingSettings(page);
});

for (const automatic of [true, false]) {
  test(`WebM without microphone finishes and remains playable (${automatic ? 'automatic' : 'manual'})`, async ({page}) => {
    await openRecordingSettings(page);
    await page.locator('#formatSelect').selectOption('webm');
    await closeRecordingSettings(page);
    await page.locator('#micToggle').uncheck();
    await page.locator('#autoStartToggle').setChecked(automatic);
    const dialogs=[];
    page.on('dialog',async dialog=>{ dialogs.push(dialog.message()); await dialog.dismiss(); });
    await page.locator('#sourceButton').click();
    if (!automatic) await page.locator('#recordButton').click();
    await expect(page.locator('#statusText')).toHaveText('Recording');
    await waitForRecordedMedia(page);
    await page.locator('#stopButton').click();
    await expect(page.locator('#statusText')).toHaveText('Export ready');
    await page.waitForFunction(()=>Number.isFinite(document.getElementById('recordedVideo').duration) && document.getElementById('recordedVideo').duration>1);
    await page.locator('#recordedVideo').evaluate(video=>{ video.currentTime=0.7; });
    await expect.poll(()=>page.locator('#recordedVideo').evaluate(video=>video.currentTime)).toBeGreaterThanOrEqual(0.69);
    expect(dialogs).toEqual([]);
    await expect(page.locator('#downloadLink')).toHaveAttribute('download',/\.webm$/);
  });
}

test('downloaded recording stays stored but is no longer offered for recovery', async ({page}) => {
  await page.locator('#sourceButton').click();
  await expect(page.locator('#statusText')).toHaveText('Recording');
  await page.waitForTimeout(1200);
  await page.locator('#stopButton').click();
  await expect(page.locator('#statusText')).toHaveText('Export ready');
  const id=await page.evaluate(()=>state.recoveryId);
  await page.reload();
  await expect(page.locator('#recoveryNotice')).toBeVisible();
  await expect(page.locator('#recoveryNotice')).toContainText('A recording from last time was not saved.');
  await openRecordingBackup(page);
  await page.locator('#recoverButton').click();
  await expect(page.locator('#statusText')).toHaveText('Recording recovered');
  await expect(page.locator('#recoveryNotice')).toBeHidden();
  const download=page.waitForEvent('download');
  await page.locator('#downloadLink').click();
  await download;
  await expect.poll(()=>page.evaluate(id=>RecordingStore.get(id).then(s=>s.status),id)).toBe('downloaded');
  await page.reload();
  await expect(page.locator('#statusText')).toHaveText('Ready');
  await expect(page.locator('#recoveryNotice')).toBeHidden();
  expect(await page.evaluate(id=>RecordingStore.get(id).then(s=>s.bytes),id)).toBeGreaterThan(1000);
});

test('recovery notice stays hidden during a new recording', async ({page}) => {
  await page.evaluate(async()=>{
    const s=await RecordingStore.begin({owner:'local@localhost',name:'Unsaved draft',mimeType:'video/webm'});
    await RecordingStore.append(s.id,new Blob(['unsaved-data']));
  });
  await page.reload();
  await expect(page.locator('#recoveryNotice')).toBeVisible();
  await openRecordingSettings(page);
  await page.locator('#countdownSelect').selectOption('0');
  await closeRecordingSettings(page);
  await page.locator('#sourceButton').click();
  await expect(page.locator('#statusText')).toHaveText('Recording');
  await expect(page.locator('#recoveryNotice')).toBeHidden();
});

test('desktop controls pause, resume, stop, and return to the page when closed', async ({page,context}) => {
  const supported=await page.evaluate(()=>Boolean(window.documentPictureInPicture?.requestWindow));
  await page.locator('#sourceButton').click();
  await expect(page.locator('#statusText')).toHaveText('Recording');
  if (!supported) {
    await expect(page.locator('#desktopControlsButton')).toBeDisabled();
    return;
  }
  await page.locator('#desktopControlsButton').click();
  await page.waitForFunction(()=>Boolean(state.desktopControlsWindow));
  await expect(page.locator('#floatingRecorder')).toBeHidden();
  const pip=context.pages().find(p=>p!==page);
  expect(pip).toBeTruthy();
  await pip.getByRole('button',{name:'Pause recording'}).click();
  await expect(page.locator('#statusText')).toHaveText('Paused');
  await pip.getByRole('button',{name:'Resume recording'}).click();
  await expect(page.locator('#statusText')).toHaveText('Recording');
  await pip.getByRole('button',{name:'Return controls to recorder'}).click().catch(error=>{ if(!pip.isClosed()) throw error; });
  await expect(page.locator('#floatingRecorder')).toBeVisible();
  await expect(page.locator('#statusText')).toHaveText('Recording');
  // Firefox may still list the closed first window; wait for the new one.
  const opening=context.waitForEvent('page');
  await page.locator('#desktopControlsButton').click();
  await page.waitForFunction(()=>Boolean(state.desktopControlsWindow));
  const reopened=await opening;
  await reopened.screenshot({path:'test-results/desktop-controls.png'});
  await page.waitForTimeout(1200);
  // Stop closes this window; Firefox may close it before the click returns.
  await reopened.getByRole('button',{name:'Stop recording'}).click().catch(error=>{ if(!reopened.isClosed()) throw error; });
  await expect(page.locator('#statusText')).toHaveText('Export ready');
  expect(await page.evaluate(()=>Boolean(state.desktopControlsWindow))).toBe(false);
});
