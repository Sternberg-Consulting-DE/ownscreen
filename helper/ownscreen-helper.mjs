// Started by Chrome or Firefox when OwnScreen talks to the helper, or invoked
// with --version / --register / --uninstall by the native installers.
// In native-messaging mode, stdout must carry nothing besides framed JSON replies.
import { execFileSync } from "node:child_process";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CHROME_EXTENSION_ID, HOST_NAME, WINDOWS_REGISTRY_KEYS, augmentedPath, dataFolder, hostManifest, manifestFolders, systemManifestFolders } from "./paths.mjs";
import { HELPER_VERSION, createHandler, encodeMessage, messageReader } from "./host.mjs";

if (process.env.OWNSCREEN_NO_DEFAULT_PATH !== "1") {
  process.env.PATH = augmentedPath(process.env.PATH);
}

const args = process.argv.slice(2);
const flagValue = name => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const exists = path => stat(path).then(() => true, () => false);

async function runCliCommand() {
  if (args.includes("--version")) {
    console.log(HELPER_VERSION);
    return true;
  }
  const system = args.includes("--system");
  const windows = process.platform === "win32";
  const folder = dataFolder();

  if (args.includes("--register")) {
    const launcher = flagValue("--launcher") || process.execPath;
    const extraIds = [...args.filter((_, index) => args[index - 1] === "--extension-id"), process.env.OWNSCREEN_EXTENSION_ID]
      .filter((value, index, all) => /^[a-p]{32}$/.test(value || "") && value !== CHROME_EXTENSION_ID && all.indexOf(value) === index);
    const chromeIds = [CHROME_EXTENSION_ID, ...extraIds];
    if (windows) {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      for (const browser of ["chrome", "firefox"]) {
        await writeFile(join(folder, browser + ".json"), JSON.stringify(hostManifest(browser, launcher, chromeIds), null, 2));
      }
      for (const key of WINDOWS_REGISTRY_KEYS) {
        const manifest = join(folder, key.includes("Mozilla") ? "firefox.json" : "chrome.json");
        execFileSync("reg", ["add", key, "/ve", "/t", "REG_SZ", "/d", manifest, "/f"], { stdio: "ignore" });
      }
      console.log("Registered OwnScreen helper for Chrome, Edge, Brave, Chromium and Firefox.");
      return true;
    }
    const targets = system ? systemManifestFolders() : manifestFolders();
    const registered = [];
    for (const entry of targets) {
      if (!system && entry.root && !await exists(entry.root)) continue;
      await mkdir(entry.folder, { recursive: true });
      await writeFile(join(entry.folder, HOST_NAME + ".json"), JSON.stringify(hostManifest(entry.browser, launcher, chromeIds), null, 2));
      registered.push(entry.folder);
    }
    console.log(registered.length
      ? "Registered OwnScreen helper in:\n  " + registered.join("\n  ")
      : "No supported browser folder found for this user.");
    return true;
  }

  if (args.includes("--uninstall")) {
    const targets = system ? systemManifestFolders() : manifestFolders();
    for (const { folder: target } of targets) await rm(join(target, HOST_NAME + ".json"), { force: true });
    if (windows) {
      for (const key of WINDOWS_REGISTRY_KEYS) {
        try { execFileSync("reg", ["delete", key, "/f"], { stdio: "ignore" }); } catch { /* not registered */ }
      }
      for (const file of ["chrome.json", "firefox.json"]) await rm(join(folder, file), { force: true });
    }
    console.log("Removed OwnScreen helper browser registrations.");
    return true;
  }

  return false;
}

(async () => {
  if (await runCliCommand()) return;
  const handle = createHandler({ folder: dataFolder() });
  let pending = Promise.resolve();
  process.stdin.on("data", messageReader(message => {
    pending = pending.then(async () => {
      const reply = encodeMessage(await handle(message));
      await new Promise(resolve => process.stdout.write(reply, resolve));
    });
  }));
  process.stdin.on("end", () => { pending.finally(() => process.exit(0)); });
})().catch(error => {
  console.error(error?.message || error);
  process.exit(1);
});
