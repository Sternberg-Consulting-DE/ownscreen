// The Chrome Web Store rejects Manifest V3 packages whose code names a script
// CDN, even when the URL is only an unused library default ("Blue Argon").
export const REMOTE_CODE_HOSTS = ["cdn.jsdelivr.net", "unpkg.com", "cdnjs.cloudflare.com", "esm.sh", "cdn.skypack.dev"];
const remoteCodeUrl = new RegExp(`(?:https?:)?//(?:${REMOTE_CODE_HOSTS.map(host => host.replaceAll(".", "\\.")).join("|")})[^"'\`\\s)]*`, "gi");

export function remoteCodeReferences(source) {
  return source.match(remoteCodeUrl) || [];
}

// Replaces every quoted CDN default with an empty string, so a missing local
// path can only ever resolve inside the extension package.
export function stripRemoteCodeDefaults(source) {
  return source.replace(new RegExp(`(["'\`])${remoteCodeUrl.source}\\1`, "gi"), '""');
}
