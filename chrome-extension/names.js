// Names the user types for recordings and collections: spaces tidied, cut at whole
// characters (an emoji at the end is never split in half), never empty.
export function cleanName(value, max) {
  const name = Array.from(String(value ?? "").replace(/\s+/g, " ").trim()).slice(0, max).join("").trim();
  if (!name) throw new Error("Gib einen Namen ein.");
  return name;
}

export const RECORDING_NAME_LENGTH = 120;

// Used by the service worker for "RENAME_RECORDING".
export async function renameRecording(records, id, value) {
  const name = cleanName(value, RECORDING_NAME_LENGTH);
  const recording = await records.update(id, { name });
  if (!recording) throw new Error("Die Aufnahme ist nicht mehr verfügbar.");
  return { recording };
}
