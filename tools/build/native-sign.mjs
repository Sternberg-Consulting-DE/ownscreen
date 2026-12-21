// Offline release step. Run only after reviewing all six installers. Read a
// PKCS#8 Ed25519 PEM from stdin so it never appears in command arguments.
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { lstat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const targets = [
  "macos-arm64.dmg",
  "macos-x64.dmg",
  "windows-arm64.exe",
  "windows-x64.exe",
  "linux-arm64.deb",
  "linux-x64.deb",
];
export async function signRelease(directory, version, privateKey, pin) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))
    throw Error("Expected a stable version");
  if (privateKey.asymmetricKeyType !== "ed25519") throw Error("Expected Ed25519");
  const pub = createPublicKey(privateKey).export({ format: "jwk" });
  if (Buffer.from(pub.x, "base64url").toString("base64") !== pin)
    throw Error("Signing key does not match the trusted public key");
  const packages = {};
  for (const target of targets) {
    const file = join(directory, "OwnScreen-v" + version + "-" + target);
    const info = await lstat(file);
    if (!info.isFile() || !info.size || info.size > 512 * 1024 * 1024)
      throw Error("Invalid installer for " + target);
    const hash = createHash("sha256");
    let bytes = 0;
    for await (const data of createReadStream(file)) {
      bytes += data.length;
      hash.update(data);
    }
    if (bytes !== info.size) throw Error("Installer size changed during signing");
    packages[target] = { bytes, sha256: hash.digest("hex") };
  }
  const data = Buffer.from(
    JSON.stringify({ product: "com.sternberg-consulting.ownscreen", version, packages }),
  );
  const manifest = {
    payload: data.toString("base64"),
    signature: sign(null, data, privateKey).toString("base64"),
  };
  await writeFile(join(directory, "OwnScreen-desktop.json"), JSON.stringify(manifest), {
    flag: "wx",
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const version = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url))).version;
  if (!process.argv[2] || process.argv[3] !== "v" + version)
    throw Error("Supply the installer directory and matching release tag");
  for (const name of ["Cargo.toml", "Tauri.toml"]) {
    const text = readFileSync(new URL("../../standalone/native/" + name, import.meta.url), "utf8");
    if (text.match(/^version = "([^"]+)"/m)?.[1] !== version)
      throw Error("Version mismatch in " + name);
  }
  await signRelease(
    process.argv[2],
    version,
    createPrivateKey(readFileSync(0)),
    process.env.OWNSCREEN_UPDATE_PUBLIC_KEY,
  );
}
