import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { firefoxManifest, FIREFOX_ID } from "../tools/build/firefox-manifest.mjs";

const chromeManifest = JSON.parse(await readFile(new URL("../chrome-extension/manifest.json", import.meta.url), "utf8"));

test("the Firefox manifest runs the background as a page and drops Chrome-only parts", () => {
  const manifest = firefoxManifest(chromeManifest);
  assert.deepEqual(manifest.background, { scripts: ["background.js"], type: "module" });
  for (const permission of ["tabCapture", "desktopCapture", "offscreen"]) assert.equal(manifest.permissions.includes(permission), false, permission);
  assert.ok(manifest.permissions.includes("scripting"));
  assert.equal(manifest.key, undefined);
  assert.equal(manifest.oauth2, undefined);
  assert.equal(manifest.minimum_chrome_version, undefined);
  assert.equal(manifest.version_name, undefined);
  assert.equal(manifest.name, "OwnScreen");
  assert.equal(manifest.incognito, "not_allowed");
  assert.equal(Object.values(manifest.commands).some(command => "global" in command), false);
  assert.equal(manifest.browser_specific_settings.gecko.id, FIREFOX_ID);
  assert.deepEqual(manifest.browser_specific_settings.gecko.data_collection_permissions, {
    required: ["none"],
    optional: ["authenticationInfo", "personalCommunications", "personallyIdentifyingInfo", "websiteContent"],
  });
  assert.equal(manifest.version, "0.1.0");
});

test("building the Firefox manifest leaves the Chrome manifest untouched", () => {
  const copy = structuredClone(chromeManifest);
  firefoxManifest(copy);
  assert.deepEqual(copy, chromeManifest);
});
