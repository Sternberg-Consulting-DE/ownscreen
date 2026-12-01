// Records the microphone and the source sound (tab, window or screen) as two
// small extra audio files next to the video. The transcript uses them to tell
// "me" from the others. Both still reach the video's mixed sound unchanged.
const mimeTypes = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/webm"];

export function createSpeakerTracks(audioContext, mixedDestination) {
  const buses = { me: audioContext.createGain(), others: audioContext.createGain() };
  const recorders = {};
  for (const [name, bus] of Object.entries(buses)) {
    bus.connect(mixedDestination);
    const destination = audioContext.createMediaStreamDestination();
    bus.connect(destination);
    const mimeType = mimeTypes.find(type => globalThis.MediaRecorder?.isTypeSupported?.(type));
    if (mimeType) recorders[name] = { stream: destination.stream, mimeType, chunks: [], recorder: null };
  }
  const each = work => { for (const entry of Object.values(recorders)) if (entry.recorder) try { work(entry.recorder); } catch { /* A track is optional. */ } };
  return {
    // Connect the microphone (after echo removal) to `microphone`, the source sound to `source`.
    microphone: buses.me,
    source: buses.others,
    start() {
      if (Object.keys(recorders).length < 2) return;
      for (const entry of Object.values(recorders)) {
        try {
          entry.recorder = new MediaRecorder(entry.stream, { mimeType: entry.mimeType, audioBitsPerSecond: 32000 });
          entry.recorder.ondataavailable = event => { if (event.data.size) entry.chunks.push(event.data); };
          entry.recorder.start(10000);
        } catch { entry.recorder = null; }
      }
    },
    pause: () => each(recorder => recorder.state === "recording" && recorder.pause()),
    resume: () => each(recorder => recorder.state === "paused" && recorder.resume()),
    // Both tracks as Blobs, or null when one of them is missing.
    async stop() {
      const done = await Promise.all(Object.entries(recorders).map(([name, entry]) => new Promise(resolve => {
        const { recorder } = entry;
        if (!recorder) return resolve([name, null]);
        const finish = () => resolve([name, entry.chunks.length ? new Blob(entry.chunks, { type: recorder.mimeType || entry.mimeType }) : null]);
        if (recorder.state === "inactive") return finish();
        recorder.addEventListener("stop", finish, { once: true });
        try { recorder.stop(); } catch { finish(); }
      })));
      for (const bus of Object.values(buses)) bus.disconnect();
      const tracks = Object.fromEntries(done);
      return tracks.me && tracks.others ? tracks : null;
    },
  };
}
