#!/usr/bin/env node
// Bundles helper/ownscreen-helper.mjs into a standalone Node.js Single
// Executable Application (SEA) so end users do not need Node.js installed.
import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const flag = name => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const windows = process.platform === "win32";
const macos = process.platform === "darwin";
const outFile = resolve(flag("--out") || join(project, "artifacts", "helper", windows ? "ownscreen-helper.exe" : "ownscreen-helper"));
const nodeBin = flag("--node") || process.execPath;
const work = await mkdtemp(join(tmpdir(), "ownscreen-sea-"));

try {
  const bundlePath = join(work, "ownscreen-helper.cjs");
  const blobPath = join(work, "sea-prep.blob");
  const configPath = join(work, "sea-config.json");

  const bundle = await rolldown({
    input: join(project, "helper", "ownscreen-helper.mjs"),
    platform: "node",
  });
  await bundle.write({ file: bundlePath, format: "cjs", codeSplitting: false });
  await bundle.close();

  await writeFile(configPath, JSON.stringify({
    main: bundlePath,
    output: blobPath,
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
  }, null, 2));

  execFileSync(nodeBin, ["--experimental-sea-config", configPath], { stdio: "inherit" });

  await mkdir(dirname(outFile), { recursive: true });
  if (macos) {
    // Official macOS Node installers ship universal binaries (arm64 + x86_64),
    // which contain two SEA sentinels. Thin to a single slice before postject.
    const archs = execFileSync("lipo", ["-archs", nodeBin], { encoding: "utf8" }).trim().split(/\s+/);
    const targetArch = flag("--arch") || (process.arch === "arm64" ? "arm64" : "x86_64");
    if (archs.length > 1) {
      execFileSync("lipo", [nodeBin, "-thin", targetArch, "-output", outFile], { stdio: "inherit" });
    } else {
      await copyFile(nodeBin, outFile);
    }
  } else {
    await copyFile(nodeBin, outFile);
  }
  if (!windows) await chmod(outFile, 0o755);

  if (macos) {
    execFileSync("codesign", ["--remove-signature", outFile], { stdio: "inherit" });
  }

  const npxCmd = windows ? "npx.cmd" : "npx";
  const postjectArgs = [
    "--yes", "postject@1.0.0-alpha.6",
    outFile, "NODE_SEA_BLOB", blobPath,
    "--sentinel-fuse", "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
    ...(macos ? ["--macho-segment-name", "NODE_SEA"] : []),
  ];
  execFileSync(npxCmd, postjectArgs, { stdio: "inherit", shell: windows });

  if (macos) {
    const identity = process.env.APPLE_APP_IDENTITY || "-";
    const signArgs = identity === "-"
      ? ["--sign", "-", outFile]
      : ["--force", "--options", "runtime", "--timestamp", "--sign", identity, outFile];
    execFileSync("codesign", signArgs, { stdio: "inherit" });
  }

  if (!flag("--skip-verify")) {
    const version = execFileSync(outFile, ["--version"], { encoding: "utf8" }).trim();
    console.log(`Built standalone OwnScreen helper v${version} -> ${outFile}`);
  } else {
    console.log(`Built standalone OwnScreen helper -> ${outFile}`);
  }
} finally {
  await rm(work, { recursive: true, force: true });
}
