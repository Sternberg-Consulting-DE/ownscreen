// Talks to the OwnScreen helper on this computer (helper/ in the repository)
// through the browser's native messaging. The helper signs in with ChatGPT and
// runs the user's signed-in Claude Code and Gemini CLI.
export const HELPER_HOST = "com.sternberg_consulting.ownscreen";
export const HELPER_GUIDE = "https://github.com/Sternberg-Consulting-DE/ownscreen/tree/main/helper#readme";
const permission = { permissions: ["nativeMessaging"] };

export class HelperError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// Must run directly from a click, before any other await.
export function requestHelperPermission() {
  const permissions = globalThis.chrome?.permissions;
  return permissions?.request ? permissions.request(permission) : Promise.resolve(Boolean(globalThis.chrome?.runtime?.sendNativeMessage));
}

export async function helperRequest(message) {
  const chrome = globalThis.chrome;
  if (!chrome?.runtime?.id) throw new HelperError("unavailable", "The helper works only in the OwnScreen extension.");
  if (chrome.permissions?.contains && !await chrome.permissions.contains(permission))
    throw new HelperError("permission", "Allow OwnScreen to use the helper on this computer.");
  let reply;
  try { reply = await chrome.runtime.sendNativeMessage(HELPER_HOST, message); }
  catch { throw new HelperError("missing", "The OwnScreen helper is not installed on this computer."); }
  if (!reply?.ok) throw new HelperError(reply?.code || "failed", reply?.message || "The helper could not complete the request.");
  return reply;
}
