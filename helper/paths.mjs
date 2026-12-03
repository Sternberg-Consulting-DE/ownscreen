import { homedir } from "node:os";
import { join } from "node:path";

export const HOST_NAME = "com.sternberg_consulting.ownscreen";
export const CHROME_EXTENSION_ID = "ndmbcajobcjkchmnjnncojfpiokcijfk";
export const FIREFOX_EXTENSION_ID = "ownscreen@sternberg-consulting.com";
// The files install.mjs copies. get.sh and get.ps1 download these plus install.mjs.
export const HELPER_FILES = ["ownscreen-helper.mjs", "host.mjs", "chatgpt.mjs", "cli-routes.mjs", "paths.mjs"];

export function dataFolder(platform = process.platform, env = process.env, home = homedir()) {
  if (platform === "darwin") return join(home, "Library", "Application Support", "OwnScreen");
  if (platform === "win32") return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "OwnScreen");
  return join(env.XDG_DATA_HOME || join(home, ".local", "share"), "ownscreen");
}

// Where each browser looks for native messaging hosts of the current user.
// Windows uses registry keys instead, see install.mjs.
export function manifestFolders(platform = process.platform, home = homedir(), env = process.env) {
  const mac = (...path) => join(home, "Library", "Application Support", ...path, "NativeMessagingHosts");
  const linux = (...path) => join(env.XDG_CONFIG_HOME || join(home, ".config"), ...path, "NativeMessagingHosts");
  // `root` is the browser's own folder: it exists once the browser ran, while
  // NativeMessagingHosts inside it is often missing until a helper creates it.
  if (platform === "darwin") return [
    { browser: "chrome", folder: mac("Google", "Chrome") },
    { browser: "chrome", folder: mac("Chromium") },
    { browser: "chrome", folder: mac("Microsoft Edge") },
    { browser: "chrome", folder: mac("BraveSoftware", "Brave-Browser") },
    { browser: "firefox", folder: mac("Mozilla") },
  ].map(entry => ({ ...entry, root: join(entry.folder, "..") }));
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
