// The Chrome Web Store rejects an upload whose version is not higher than the
// last uploaded one. Feature versions stay manual; this only raises the patch.

// Chrome accepts one to four dot-separated integers from 0 to 65535, without leading zeros.
function parse(version) {
  const parts = String(version ?? "").split(".");
  if (parts.length > 4 || !parts.every(part => /^(?:0|[1-9]\d{0,4})$/.test(part) && Number(part) <= 65535))
    throw new Error(`Invalid extension version: "${version}"`);
  return parts.map(Number);
}

function compare(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

export function storeVersion(manifestVersion, uploadedVersion) {
  const current = parse(manifestVersion);
  if (uploadedVersion === undefined) return { version: manifestVersion, bumped: false };
  const uploaded = parse(uploadedVersion);
  if (compare(current, uploaded) > 0) return { version: manifestVersion, bumped: false };
  const [major, minor = 0, patch = 0] = uploaded;
  return { version: [major, minor, patch + 1].join("."), bumped: true };
}

export function uploadedRecord(report) {
  if (!report?.version || !report?.sha256) throw new Error("Build the store package before marking it as uploaded.");
  parse(report.version);
  return { version: report.version, sha256: report.sha256 };
}

// Chrome shows version_name instead of version, e.g. "1.5.2 Alpha".
export function versionName(name, version) {
  if (name === undefined) return undefined;
  const label = String(name).replace(/^\d+(?:\.\d+)*\s*/, "");
  return label ? `${version} ${label}` : version;
}
