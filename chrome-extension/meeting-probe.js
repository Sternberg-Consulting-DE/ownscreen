// Runs in the meeting page itself. It only reports that the page opened a
// microphone, which is how a starting call is recognised. No audio is read.
(() => {
  const devices = navigator.mediaDevices;
  if (!devices?.getUserMedia || devices.__ownscreenProbe) return;
  const original = devices.getUserMedia.bind(devices);
  Object.defineProperty(devices, "__ownscreenProbe", { value: true });
  devices.getUserMedia = async constraints => {
    const stream = await original(constraints);
    if (constraints?.audio) window.postMessage({ ownscreenMeeting: "microphone" }, location.origin);
    return stream;
  };
})();
