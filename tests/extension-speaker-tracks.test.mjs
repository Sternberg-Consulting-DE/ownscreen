import assert from "node:assert/strict";
import test from "node:test";
import { createSpeakerTracks } from "../chrome-extension/speaker-tracks.js";
import { messageRecording } from "../chrome-extension/capture-core.js";

function fakeAudio() {
  const connections = [];
  const node = name => ({ name, connect: target => connections.push([name, target.name]), disconnect() { connections.push([name, "-"]); } });
  let destinations = 0;
  return { connections, createGain: () => node("gain"), createMediaStreamDestination: () => ({ ...node("dest" + ++destinations), stream: { id: destinations } }) };
}
class FakeRecorder extends EventTarget {
  static isTypeSupported = type => type === "audio/webm;codecs=opus";
  static all = [];
  constructor(stream, options) { super(); this.stream = stream; this.options = options; this.state = "inactive"; this.mimeType = options.mimeType; FakeRecorder.all.push(this); }
  start(slice) { this.slice = slice; this.state = "recording"; }
  pause() { this.state = "paused"; }
  resume() { this.state = "recording"; }
  stop() { this.ondataavailable({ data: new Blob(["sound-" + this.stream.id]) }); this.state = "inactive"; this.dispatchEvent(new Event("stop")); }
}

test("the microphone and the source are recorded as separate small audio tracks and still reach the mixed sound", async () => {
  globalThis.MediaRecorder = FakeRecorder;
  FakeRecorder.all = [];
  const audio = fakeAudio(), mixed = { name: "mixed" };
  const tracks = createSpeakerTracks(audio, mixed);
  assert.ok(tracks.microphone && tracks.source && tracks.microphone !== tracks.source);
  assert.equal(audio.connections.filter(([, target]) => target === "mixed").length, 2);
  tracks.start();
  assert.equal(FakeRecorder.all.length, 2);
  assert.ok(FakeRecorder.all.every(recorder => recorder.options.audioBitsPerSecond === 32000 && recorder.state === "recording"));
  tracks.pause();
  assert.ok(FakeRecorder.all.every(recorder => recorder.state === "paused"));
  tracks.resume();
  const result = await tracks.stop();
  assert.equal(await result.me.text(), "sound-1");
  assert.equal(await result.others.text(), "sound-2");
  assert.equal(result.me.type, "audio/webm;codecs=opus");
});

test("without started tracks nothing extra is saved", async () => {
  globalThis.MediaRecorder = FakeRecorder;
  const tracks = createSpeakerTracks(fakeAudio(), { name: "mixed" });
  assert.equal(await tracks.stop(), null);
});

test("messages about a recording say that speaker tracks exist instead of carrying the audio", () => {
  const record = { id: "a", name: "Meeting", audioTracks: { me: new Blob(["x"]), others: new Blob(["y"]) } };
  assert.deepEqual(messageRecording(record), { id: "a", name: "Meeting", speakerTracks: true });
  assert.equal(messageRecording({ id: "b" }).speakerTracks, undefined);
});
