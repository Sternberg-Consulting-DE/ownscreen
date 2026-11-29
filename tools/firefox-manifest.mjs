// Firefox runs the same extension with a background page instead of Chrome's
// worker. Chrome-only permissions, the Chrome key and Google's Chrome sign-in go.
export const FIREFOX_ID = "ownscreen@sternberg-consulting.com";
const CHROME_ONLY_PERMISSIONS = ["tabCapture", "desktopCapture", "offscreen"];

export function firefoxManifest(chromeManifest) {
  const { key, oauth2, minimum_chrome_version, background, ...manifest } = structuredClone(chromeManifest);
  manifest.background = { scripts: [background.service_worker], type: background.type };
  manifest.permissions = manifest.permissions.filter(permission => !CHROME_ONLY_PERMISSIONS.includes(permission));
  // Firefox has no shortcuts that work outside the browser.
  for (const command of Object.values(manifest.commands || {})) delete command.global;
  manifest.browser_specific_settings = { gecko: { id: FIREFOX_ID, strict_min_version: "140.0", data_collection_permissions: { required: ["none"] } } };
  return manifest;
}
