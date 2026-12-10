// What a private build with a companion server changes in the extension.
// Shared by the packager and the native browser check, so both build it alike.
import assert from "node:assert/strict";

export function companionOrigin(value) {
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1"].includes(url.hostname);
  assert.ok((url.protocol === "https:" || (loopback && url.protocol === "http:")) &&
    !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash,
  "CAPTURE_DESK_APP_ORIGIN must be an HTTPS origin or a local loopback HTTP origin");
  return url.origin;
}
// The bridge lets the companion page import recordings from the extension.
export function withCompanion(manifest, origin) {
  const url = new URL(origin);
  return { ...manifest, content_scripts: [{ matches: [`${url.protocol}//${url.hostname}/*`], js: ["bridge.js"], run_at: "document_start" }] };
}
// Every export of the source app-config.js, so a build never drops a setting
// the extension imports. Only the build-specific values are replaced.
const sourceConfig = await import("../../chrome-extension/app-config.js");
export function appConfig(origin, cloudClientIds) {
  const values = { ...sourceConfig, APP_ORIGIN: origin, CLOUD_CLIENT_IDS: cloudClientIds };
  return Object.entries(values).map(([name, value]) => `export const ${name} = ${JSON.stringify(value)};\n`).join("");
}
