import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { targets, signRelease } from "../build/native-sign.mjs";

test("Release signing needs the matching build key, all six assets and a fresh manifest", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ownscreen-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pin = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url").toString("base64");
  const release = () => signRelease(dir, "1.2.3", privateKey, pin);
  await assert.rejects(signRelease(dir, "1.2.3", privateKey, "wrong"), /match/);
  await assert.rejects(signRelease(dir, "../1.2.3", privateKey, pin), /version/);
  await assert.rejects(release(), /ENOENT/);
  for (const name of targets) await writeFile(join(dir, "OwnScreen-v1.2.3-" + name), name);
  await release();
  const envelope = JSON.parse(await readFile(join(dir, "OwnScreen-desktop.json")));
  const payload = Buffer.from(envelope.payload, "base64");
  const signature = Buffer.from(envelope.signature, "base64");
  assert.ok(verify(null, payload, publicKey, signature));
  assert.equal(Object.keys(JSON.parse(payload).packages).length, 6);
  payload[0] ^= 1;
  assert.ok(!verify(null, payload, publicKey, signature));
  await assert.rejects(release(), /EEXIST/);
});

test("Settings never checks automatically, requires a verified offer and saves only after confirmation", async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 520, height: 550 } });
  page.setDefaultTimeout(4500);
  await page.addInitScript(() => {
    window.events = [];
    window.__TAURI__ = {
      core: {
        invoke: async (cmd, args) => {
          if (cmd === "sources") return [];
          if (cmd === "desktop_info") return [true, false];
          if (["check_update", "download_update"].includes(cmd)) {
            window.events.push({ cmd, args });
            if (window.fail) throw Error("Verification failed");
            if (cmd === "download_update") return "Downloads/OwnScreen-v1.2.3-windows-arm64.exe";
            return window.offer;
          }
          return false;
        },
      },
    };
  });
  await page.goto(new URL("../../standalone/native/ui/index.html", import.meta.url).href);
  await page.click("#settingsButton");
  await page.click("#desktopUpdates summary");
  assert.deepEqual(await page.evaluate(() => window.events), []);
  await page.click("#checkUpdate");
  assert.match(await page.innerText("#updateResult"), /No newer/);
  assert.ok(await page.isHidden("#downloadUpdate"));
  await page.evaluate(
    () =>
      (window.offer = {
        version: "1.2.3",
        filename: "OwnScreen-v1.2.3-windows-arm64.exe",
        package: { sha256: "x", bytes: 1048576 },
      }),
  );
  await page.click("#checkUpdate");
  assert.match(await page.innerText("#updateResult"), /windows-arm64.exe · 1.0 MiB/);
  await page.evaluate(() => (window.fail = true));
  await page.click("#downloadUpdate");
  assert.match(await page.innerText("#updateResult"), /failed/);
  assert.ok(await page.isHidden("#downloadUpdate"));
  await page.click("#checkUpdate");
  assert.ok(await page.isHidden("#downloadUpdate"));
  await page.evaluate(() => (window.fail = false));
  await page.click("#checkUpdate");
  await page.click("#downloadUpdate");
  assert.deepEqual(await page.evaluate(() => window.events.at(-1)), {
    cmd: "download_update",
    args: { version: "1.2.3", sha256: "x" },
  });
  assert.match(await page.innerText("#updateResult"), /Verified installer saved/);
  assert.ok(await page.isHidden("#downloadUpdate"));
});
