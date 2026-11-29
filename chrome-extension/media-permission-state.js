// Decides what the microphone and camera permission page shows. Kept free of
// the page itself so the decisions can be tested without a browser.
const KINDS = ["microphone", "camera"];

export function requestedKinds(value = "") {
  const asked = String(value).split(",");
  const kinds = KINDS.filter(kind => asked.includes(kind));
  return kinds.length ? kinds : ["microphone"];
}

// states: Chrome's permission state per kind; error: the last getUserMedia failure.
export function mediaPermissionView(states, error) {
  const values = Object.values(states);
  if (values.includes("denied")) return "denied";
  if (values.includes("prompt")) return "ask";
  if (["NotFoundError", "OverconstrainedError"].includes(error?.name)) return "missing";
  // Chrome allows OwnScreen, yet the device does not open: macOS or Windows blocks Chrome.
  if (error) return "system";
  return "live";
}

// Virtual microphones (meeting apps, audio routers) often deliver silence.
export const isVirtualDevice = label => /virtual/i.test(label || "");

export const chromeSiteSettingsUrl = origin => `chrome://settings/content/siteDetails?site=${encodeURIComponent(origin)}`;
