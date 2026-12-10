// Generates app-config.js for a packaged extension, preserving every export of
// the source file and replacing only the build-specific cloud client IDs.
const sourceConfig = await import("../../chrome-extension/app-config.js");

export function appConfig(cloudClientIds) {
  const values = { ...sourceConfig, CLOUD_CLIENT_IDS: cloudClientIds };
  return Object.entries(values)
    .map(([name, value]) => `export const ${name} = ${JSON.stringify(value)};\n`)
    .join("");
}
