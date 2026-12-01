#!/usr/bin/env node
// Installs the OwnScreen helper for the current user: copies it to the
// OwnScreen data folder and registers it with Chrome, Edge, Brave, Chromium
// and Firefox. Run again to update. `node install.mjs --uninstall` removes it.
import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HOST_NAME, CHROME_EXTENSION_ID, HELPER_FILES as FILES, dataFolder, hostManifest, manifestFolders } from "./paths.mjs";
const source = dirname(fileURLToPath(import.meta.url));
const folder = dataFolder();
const windows = process.platform === "win32";
const launcher = join(folder, windows ? "ownscreen-helper.cmd" : "ownscreen-helper");
const exists = path => stat(path).then(() => true, () => false);
const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
const registryKeys = ["Software\\Google\\Chrome", "Software\\Chromium", "Software\\Microsoft\\Edge", "Software\\BraveSoftware\\Brave-Browser", "Software\\Mozilla"]
  .map(key => `HKCU\\${key}\\NativeMessagingHosts\\${HOST_NAME}`);

const args = process.argv.slice(2);
// Another copy of the extension (for example unpacked, without the manifest key) has its own ID.
const extraIds = [...args.filter((value, index) => args[index - 1] === "--extension-id"), process.env.OWNSCREEN_EXTENSION_ID]
  .filter((value, index, all) => /^[a-p]{32}$/.test(value || "") && value !== CHROME_EXTENSION_ID && all.indexOf(value) === index);

if (args.includes("--uninstall")) {
  for (const { folder: target } of manifestFolders()) await rm(join(target, HOST_NAME + ".json"), { force: true });
  if (windows) for (const key of registryKeys) { try { execFileSync("reg", ["delete", key, "/f"], { stdio: "ignore" }); } catch { /* not registered */ } }
  for (const file of [...FILES, "ownscreen-helper", "ownscreen-helper.cmd", "chrome.json", "firefox.json"]) await rm(join(folder, file), { force: true });
  console.log("The OwnScreen helper was removed. Your ChatGPT sign-in file stays in " + folder + " until you delete it.");
  process.exit(0);
}

await mkdir(folder, { recursive: true, mode: 0o700 });
for (const file of FILES) await copyFile(join(source, file), join(folder, file));
const helper = join(folder, "ownscreen-helper.mjs");
// Browsers start helpers with a minimal PATH. Keep this terminal's PATH so the
// helper finds node, claude and gemini exactly as you do.
if (windows) {
  await writeFile(launcher, `@echo off\r\nset "PATH=${process.env.PATH}"\r\n"${process.execPath}" "${helper}" %*\r\n`);
} else {
  await writeFile(launcher, `#!/bin/sh\nexport PATH=${quote(process.env.PATH || "/usr/bin:/bin")}\nexec ${quote(process.execPath)} ${quote(helper)} "$@"\n`);
  await chmod(launcher, 0o700);
}

const chromeIds = [CHROME_EXTENSION_ID, ...extraIds];
const registered = [];
if (windows) {
  for (const browser of ["chrome", "firefox"]) await writeFile(join(folder, browser + ".json"), JSON.stringify(hostManifest(browser, launcher, chromeIds), null, 2));
  for (const key of registryKeys) {
    const manifest = join(folder, key.includes("Mozilla") ? "firefox.json" : "chrome.json");
    execFileSync("reg", ["add", key, "/ve", "/t", "REG_SZ", "/d", manifest, "/f"], { stdio: "ignore" });
  }
  registered.push("Chrome, Edge, Brave, Chromium, Firefox");
} else {
  for (const { browser, root, folder: target } of manifestFolders()) {
    if (!await exists(root)) continue;
    await mkdir(target, { recursive: true });
    await writeFile(join(target, HOST_NAME + ".json"), JSON.stringify(hostManifest(browser, launcher, chromeIds), null, 2));
    registered.push(target);
  }
}
console.log(registered.length
  ? "The OwnScreen helper is installed. Registered in:\n  " + registered.join("\n  ") + "\nReturn to the OwnScreen settings. They notice the helper by themselves within a few seconds."
  : "No supported browser was found for this user. Start Chrome or Firefox once, then run this again.");
