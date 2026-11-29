import { homedir } from "node:os";
import { join } from "node:path";

export const HOST_NAME = "com.sternberg_consulting.ownscreen";
export const CHROME_EXTENSION_ID = "ndmbcajobcjkchmnjnncojfpiokcijfk";
export const FIREFOX_EXTENSION_ID = "ownscreen@sternberg-consulting.com";

export function dataFolder(platform = process.platform, env = process.env, home = homedir()) {
  if (platform === "darwin") return join(home, "Library", "Application Support", "OwnScreen");
  if (platform === "win32") return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "OwnScreen");
  return join(env.XDG_DATA_HOME || join(home, ".local", "share"), "ownscreen");
}

// Where each browser looks for native messaging hosts of the current user.
// Windows uses registry keys instead, see install.mjs.
export function manifestFolders(platform = process.platform, home = homedir()) {
  const mac = (...path) => join(home, "Library", "Application Support", ...path, "NativeMessagingHosts");
  const linux = (...path) => join(home, ".config", ...path, "NativeMessagingHosts");
  if (platform === "darwin") return [
    { browser: "chrome", root: mac("Google", "Chrome"), folder: mac("Google", "Chrome") },
    { browser: "chrome", root: mac("Chromium"), folder: mac("Chromium") },
    { browser: "chrome", root: mac("Microsoft Edge"), folder: mac("Microsoft Edge") },
    { browser: "chrome", root: mac("BraveSoftware", "Brave-Browser"), folder: mac("BraveSoftware", "Brave-Browser") },
    { browser: "firefox", root: join(home, "Library", "Application Support", "Mozilla"), folder: join(home, "Library", "Application Support", "Mozilla", "NativeMessagingHosts") },
  ];
  if (platform === "linux") return [
    { browser: "chrome", folder: linux("google-chrome") },
    { browser: "chrome", folder: linux("chromium") },
    { browser: "chrome", folder: linux("microsoft-edge") },
    { browser: "chrome", folder: linux("BraveSoftware", "Brave-Browser") },
    { browser: "firefox", folder: join(home, ".mozilla", "native-messaging-hosts") },
  ].map(entry => ({ ...entry, root: join(entry.folder, "..") }));
  return [];
}

export function hostManifest(browser, launcher, chromeIds = [CHROME_EXTENSION_ID]) {
  const base = { name: HOST_NAME, description: "OwnScreen helper for AI with your own plans", path: launcher, type: "stdio" };
  return browser === "firefox" ? { ...base, allowed_extensions: [FIREFOX_EXTENSION_ID] }
    : { ...base, allowed_origins: chromeIds.map(id => `chrome-extension://${id}/`) };
}
