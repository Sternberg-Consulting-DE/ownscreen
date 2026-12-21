// Included by the smoke binary only. Never open an actual input device.
(() => {
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 240;
  const ctx = canvas.getContext("2d");
  const devices = {
    enumerateDevices: async () => [],
    getUserMedia: async settings => {
      if (settings.audio || !settings.video) throw Error("Expected video only");
      const stream = canvas.captureStream(24);
      const paint = () => {
        if (!stream.active) return clearInterval(timer);
        ctx.fillStyle = "#ff00ff";
        ctx.fillRect(0, 0, 160, 240);
        ctx.fillStyle = "#00ff00";
        ctx.fillRect(160, 0, 160, 240);
        ctx.fillStyle = "black";
        ctx.fillRect(Math.round(performance.now() / 10) % 320, 120, 10, 15);
      };
      const timer = setInterval(paint, 40);
      paint();
      return stream;
    },
  };
  Object.defineProperty(navigator, "mediaDevices", { value: devices });
  if (navigator.mediaDevices !== devices) throw Error("Synthetic video unavailable");
  const field = id => document.getElementById(id);
  field("faceMirror").checked = false;
  field("faceX").value = field("faceY").value = 0;
  field("faceRadius").value = 50;
  field("faceSize").value = 40;
  field("faceEnabled").checked = true;
})();
