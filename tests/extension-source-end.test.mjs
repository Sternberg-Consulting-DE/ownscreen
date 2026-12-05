import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setImmediate as nextTurn } from "node:timers/promises";
import test from "node:test";
import vm from "node:vm";
import { STORAGE_FULL, browserStorageWarning, normalizeOptions, recordingUrlCache, fitRecordingFrame, captureTrackConstraints } from "../chrome-extension/capture-core.js";

const code = (await readFile(new URL("../chrome-extension/offscreen.js", import.meta.url), "utf8")).replace(/^import[^\n]+\n/gm, "");

function deferred() {
  let resolve;
  return { promise: new Promise(done => { resolve = done; }), resolve };
}

function captureEngine({ setupWait, nativeStop = true, failAfterBytes, quota = false, finalUpdateQuota = false, countdownUi } = {}) {
  class TestTrack extends EventTarget {
    readyState = "live";
    label = "Testbildschirm";
    applyConstraints = async () => {};
    getSettings = () => ({ displaySurface: "monitor" });
    stop() { this.readyState = "ended"; }
    endSharing() { this.stop(); this.dispatchEvent(new Event("ended")); }
  }
  const sourceTrack = new TestTrack();
  const saved = new Map(), notifications = [];
  let recorder, starts = 0, stops = 0, estimate, clock = Date.now();
  const makeVideo = () => ({
    style: {}, setAttribute() {}, remove() {}, play: async () => {},
    readyState: 2, videoWidth: 1280, videoHeight: 720,
    requestVideoFrameCallback: callback => setTimeout(callback, 0),
    cancelVideoFrameCallback: clearTimeout,
  });
  const context = vm.createContext({ createSpeakerTracks: () => null, messageRecording: record => record,
    AbortController,
    addEventListener() {},
    Date: { now: () => clock },
    location: { href: countdownUi ? "chrome-extension://test/controls.html" : "chrome-extension://test/offscreen.html" },
    crypto: webcrypto,
    chrome: { tabs: { getCurrent: async () => ({ id: 7 }) }, runtime: {
      id: "test", getURL: path => `chrome-extension://test/${path}`, onMessage: { addListener() {} },
      async sendMessage(message) { notifications.push(message); return countdownUi?.(message); },
    } },
    setTimeout: (callback, duration) => setTimeout(callback, duration === 8000 ? 15 : duration),
    clearTimeout, setInterval, clearInterval, Blob,
    document: { createElement: makeVideo, body: { append() {} } },
    AudioContext: class {
      createMediaStreamDestination() { return { stream: { getAudioTracks: () => [] } }; }
      createConstantSource() { return { connect() {}, disconnect() {}, start() {}, stop() {} }; }
      createGain() { return { gain: {}, connect() {}, disconnect() {} }; }
      async resume() {}
      async close() {}
    },
    MediaStream: class { constructor(tracks) { this.tracks = tracks; } },
    MediaRecorder: class extends EventTarget {
      state = "inactive";
      mimeType = "video/webm";
      constructor() { super(); recorder = this; }
      start() { starts++; this.state = "recording"; }
      pause() {
        this.state = "paused";
        queueMicrotask(() => this.dispatchEvent(new Event("pause")));
      }
      stop() {
        assert.notEqual(this.state, "inactive");
        stops++;
        this.state = "inactive";
        if (nativeStop) queueMicrotask(() => this.onstop?.());
      }
      data(bytes) { this.ondataavailable?.({ data: new Blob([bytes]) }); }
    },
    normalizeOptions, recordingUrlCache, STORAGE_FULL, fitRecordingFrame, captureTrackConstraints,
    browserStorageWarning,
    browserStorageEstimate: async () => estimate,
    recordingMimeType: () => "video/webm",
    ExtensionStore: {
      async begin(record) {
        const entry = { ...record, id: "capture", bytes: 0, status: "recording" };
        saved.set(entry.id, entry);
        await setupWait?.promise;
        return { ...entry };
      },
      async append(id, blob) {
        const record = saved.get(id);
        if (record.bytes >= failAfterBytes) throw quota ? new DOMException(STORAGE_FULL, "QuotaExceededError") : new Error("Storage exhausted");
        record.bytes += blob.size;
      },
      async update(id, patch) {
        if (finalUpdateQuota) throw new DOMException(STORAGE_FULL, "QuotaExceededError");
        return { ...Object.assign(saved.get(id), patch) };
      },
    },
  });
  const api = vm.runInContext(code + "\n({ prepare, begin, pause, finish, publicState })", context);
  return {
    ...api, saved, notifications, sourceTrack,
    prepare: (options = {}) => api.prepare({
      options: { source: "screen", microphone: false, systemAudio: false, countdown: 0, ...options },
      stream: { getVideoTracks: () => [sourceTrack], getTracks: () => [sourceTrack], getAudioTracks: () => [] },
    }),
    recorder: () => recorder, starts: () => starts, stops: () => stops,
    changeEstimate(usage, limit) { clock += 6000; estimate = { usage, quota: limit }; },
    completions: () => notifications.filter(message => message.type === "RECORDING_FINISHED"),
  };
}

test("ending display sharing during the countdown cancels promptly and creates no recording", async () => {
  const engine = captureEngine();
  await engine.prepare({ countdown: 10 });
  const starting = engine.begin();
  await new Promise(resolve => setTimeout(resolve, 20));
  engine.sourceTrack.endSharing();
  await assert.rejects(starting, /Bildschirmfreigabe.*beendet/);
  assert.equal(engine.publicState().status, "error");
  assert.equal(engine.publicState().sourceReady, false);
  assert.equal(engine.saved.size, 0);
  assert.equal(engine.starts(), 0);
  assert.equal(engine.completions().length, 0);
});

test("the recorder waits for the visible countdown to close before creating a recording", async () => {
  const hiding = deferred(), closeCountdown = deferred();
  const engine = captureEngine({ countdownUi(message) {
    if (message.type === "COUNTDOWN_SHOW") return { ok: true, until: 1 };
    if (message.type === "COUNTDOWN_HIDE") { hiding.resolve(message); return closeCountdown.promise; }
  } });
  await engine.prepare({ countdown: 3 });
  const starting = engine.begin();
  const hide = await hiding.promise;
  const show = engine.notifications.find(message => message.type === "COUNTDOWN_SHOW");
  assert.equal(show.seconds, 3);
  assert.equal(hide.token, show.token);
  assert.equal(show.controllerTabId, 7);
  assert.equal(engine.starts(), 0);
  assert.equal(engine.saved.size, 0);
  closeCountdown.resolve({ ok: true });
  await starting;
  assert.equal(engine.starts(), 1);
  await engine.finish();
});

test("ending sharing hides the visible countdown and keeps the capture stopped", async () => {
  const showing = deferred();
  const engine = captureEngine({ countdownUi(message) {
    if (message.type === "COUNTDOWN_SHOW") {
      showing.resolve(message);
      return { ok: true, until: Date.now() + 10000 };
    }
    if (message.type === "COUNTDOWN_HIDE") return { ok: true };
  } });
  await engine.prepare({ countdown: 10 });
  const starting = engine.begin();
  const show = await showing.promise;
  engine.sourceTrack.endSharing();
  await assert.rejects(starting, /Bildschirmfreigabe.*beendet/);
  assert.equal(engine.notifications.find(message => message.type === "COUNTDOWN_HIDE").token, show.token);
  assert.equal(engine.starts(), 0);
  assert.equal(engine.saved.size, 0);
});

test("an audio-only recording shows the countdown before it starts", async () => {
  const engine = captureEngine({ countdownUi(message) {
    if (message.type === "COUNTDOWN_SHOW") return { ok: true, until: Date.now() + 10 };
    if (message.type === "COUNTDOWN_HIDE") return { ok: true };
  } });
  await engine.prepare({ countdown: 3, audioOnly: true, systemAudio: true });
  // The fixture source has no sound, so the start stops after the countdown.
  await engine.begin().catch(() => {});
  const types = engine.notifications.map(message => message.type).filter(type => type.startsWith("COUNTDOWN_"));
  assert.deepEqual(types, ["COUNTDOWN_SHOW", "COUNTDOWN_HIDE"]);
});

test("a disabled countdown makes no countdown window requests", async () => {
  const engine = captureEngine({ countdownUi() {} });
  await engine.prepare({ countdown: 0 });
  await engine.begin();
  assert.equal(engine.notifications.some(message => message.type.startsWith("COUNTDOWN_")), false);
  await engine.finish();
});

test("a source that ends during the initial database write cannot start a recorder", async () => {
  const setupWait = deferred();
  const engine = captureEngine({ setupWait });
  await engine.prepare();
  const starting = engine.begin();
  while (!engine.saved.size) await nextTurn();
  engine.sourceTrack.endSharing();
  setupWait.resolve();
  await assert.rejects(starting, /Bildschirmfreigabe.*beendet/);
  assert.equal(engine.starts(), 0);
  assert.equal(engine.saved.get("capture").status, "interrupted");
  assert.equal(engine.completions().length, 0);
});

test("ending sharing while paused saves committed bytes once, including a concurrent STOP request", async () => {
  const engine = captureEngine();
  await engine.prepare();
  await engine.begin();
  engine.recorder().data("already captured");
  await engine.pause();
  engine.sourceTrack.endSharing();
  const [finished, repeated] = await Promise.all([engine.finish(), engine.finish()]);
  assert.equal(engine.stops(), 1);
  assert.equal(finished.recording.bytes, 16);
  assert.equal(finished.recording.status, "finished");
  assert.equal(repeated.recording.id, finished.recording.id);
  assert.equal(engine.publicState().status, "idle");
  assert.equal(engine.completions().length, 1);
  assert.equal(engine.completions()[0].state.status, "idle");
});

test("native stop racing the track-ended event waits for final data without stopping twice", async () => {
  const engine = captureEngine({ nativeStop: false });
  await engine.prepare();
  await engine.begin();
  engine.recorder().state = "inactive";
  engine.sourceTrack.endSharing();
  engine.recorder().data("final chunk");
  engine.recorder().onstop();
  const result = await engine.finish();
  assert.equal(engine.stops(), 0);
  assert.equal(result.recording.bytes, 11);
  assert.equal(result.recording.status, "finished");
  assert.equal(engine.completions().length, 1);
});

test("a delayed pause acknowledgement cannot revive a capture that stopped sharing", async () => {
  const engine = captureEngine();
  await engine.prepare();
  await engine.begin();
  const active = engine.recorder();
  active.data("test");
  active.pause = () => { active.state = "paused"; };
  const pausing = engine.pause();
  engine.sourceTrack.endSharing();
  await engine.finish();
  assert.equal((await pausing).state.status, "idle");
  active.dispatchEvent(new Event("pause"));
  assert.equal(engine.publicState().status, "idle");
  assert.equal(engine.completions().length, 1);
});

test("a database write failure retains earlier committed chunks", async () => {
  const engine = captureEngine({ failAfterBytes: 5 });
  await engine.prepare();
  await engine.begin();
  engine.recorder().data("first");
  engine.recorder().data("failed");
  engine.sourceTrack.endSharing();
  const result = await engine.finish();
  assert.equal(result.recording.bytes, 5);
  assert.equal(result.recording.status, "interrupted");
  assert.equal(result.state.status, "error");
  assert.match(result.state.error, /Aufnahmen in Chrome/);
  assert.equal(engine.completions().length, 1);
});

test("a running capture warns as storage fills and keeps committed chunks after a quota failure", async () => {
  const engine = captureEngine({ failAfterBytes: 5, quota: true });
  engine.changeEstimate(500_000_000, 1_000_000_000);
  await engine.prepare();
  await engine.begin();
  assert.equal(engine.publicState().storageWarning, "");
  engine.changeEstimate(950_000_000, 1_000_000_000);
  engine.recorder().data("first");
  await nextTurn();
  assert.match(engine.publicState().storageWarning, /fast voll/);
  engine.recorder().data("failed");
  const result = await engine.finish();
  assert.equal(result.recording.bytes, 5);
  assert.equal(result.recording.status, "interrupted");
  assert.match(result.state.error, /Chrome-Speicher ist voll.*Aufnahmen in Chrome/);
  assert.equal(result.state.storageWarning, "");
});

test("a full quota is still reported if writing final metadata fails", async () => {
  const engine = captureEngine({ finalUpdateQuota: true });
  await engine.prepare();
  await engine.begin();
  engine.recorder().data("committed chunk");
  const result = await engine.finish();
  assert.equal(engine.saved.get("capture").bytes, 15);
  assert.match(result.state.error, /Chrome-Speicher ist voll.*Aufnahmen in Chrome/);
});

test("empty captures and timeouts are reported as interrupted", async () => {
  const empty = captureEngine();
  await empty.prepare();
  await empty.begin();
  empty.sourceTrack.endSharing();
  const emptyResult = await empty.finish();
  assert.equal(emptyResult.recording.bytes, 0);
  assert.equal(emptyResult.recording.status, "interrupted");
  assert.match(emptyResult.state.error, /keine Videodaten/);

  const timeout = captureEngine({ nativeStop: false });
  await timeout.prepare();
  await timeout.begin();
  timeout.recorder().data("saved segment");
  timeout.sourceTrack.endSharing();
  const timedOut = await timeout.finish();
  assert.equal(timedOut.recording.bytes, 13);
  assert.equal(timedOut.recording.status, "interrupted");
  assert.match(timedOut.state.error, /Aufnahmen in Chrome/);
  timeout.recorder().onstop();
  assert.equal(timeout.completions().length, 1);
});
