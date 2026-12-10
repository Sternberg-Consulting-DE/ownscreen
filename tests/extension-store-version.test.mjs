import assert from "node:assert/strict";
import { test } from "node:test";
import { storeVersion, uploadedRecord, versionName } from "../tools/build/store-version.mjs";

// The Chrome Web Store rejects an upload whose version is not higher than the
// last uploaded one. Rebuilds before an upload keep the version.

test("without an upload on record, the manifest version is kept", () => {
  assert.deepEqual(storeVersion("1.5.0", undefined), { version: "1.5.0", bumped: false });
});

test("rebuilds of a version that is not uploaded yet keep that version", () => {
  assert.deepEqual(storeVersion("1.5.0", "1.4.3"), { version: "1.5.0", bumped: false });
});

test("once a version is uploaded, the next store package raises the patch version", () => {
  assert.deepEqual(storeVersion("1.5.0", "1.5.0"), { version: "1.5.1", bumped: true });
  assert.deepEqual(storeVersion("1.5", "1.5"), { version: "1.5.1", bumped: true });
});

test("a manifest behind the uploaded version continues after the uploaded one", () => {
  assert.deepEqual(storeVersion("1.5.0", "1.5.2"), { version: "1.5.3", bumped: true });
});

test("versions compare by number, not by text", () => {
  assert.deepEqual(storeVersion("1.10.0", "1.9.0"), { version: "1.10.0", bumped: false });
  assert.deepEqual(storeVersion("1.9.0", "1.10.0"), { version: "1.10.1", bumped: true });
});

test("versions Chrome would reject stop the build", () => {
  for (const bad of ["", "1.5.0-beta", "1..0", "01.5.0", "1.5.0.0.1", "1.70000.0"])
    assert.throws(() => storeVersion(bad, undefined), /version/i, bad);
});

test("marking an upload records the version and checksum of the built package", () => {
  const report = { name: "__MSG_app_name__", version: "1.5.0", files: 151, bytes: 9101078, sha256: "810afe09" };
  assert.deepEqual(uploadedRecord(report), { version: "1.5.0", sha256: "810afe09" });
  assert.throws(() => uploadedRecord({ version: "1.5.0" }), /package/i);
});

test("the displayed version name follows the bumped version", () => {
  assert.equal(versionName("1.5.2 Alpha", "1.5.3"), "1.5.3 Alpha");
  assert.equal(versionName("1.5.2", "1.5.3"), "1.5.3");
  assert.equal(versionName(undefined, "1.5.3"), undefined);
  assert.equal(versionName("Beta", "1.5.3"), "1.5.3 Beta");
});
