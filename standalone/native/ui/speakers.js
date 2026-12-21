import { mergeSpeakerTracks, speakerLabel } from "./shared/transcript-core.js";

function clock(start) {
  const ms = Math.round(start * 1000);
  const pair = value => String(Math.floor(value)).padStart(2, "0");
  return (
    [pair(ms / 3600000), pair((ms / 60000) % 60), pair((ms / 1000) % 60)].join(":") +
    "." +
    String(ms % 1000).padStart(3, "0")
  );
}

export function speakerText(tracks, timestamps, language) {
  const rows = [];
  for (const segment of mergeSpeakerTracks(tracks)) {
    const label = speakerLabel(segment.speaker, language);
    const words = label + ": " + segment.text;
    const previous = rows.at(-1);
    // Keep simultaneous replies in the same cue for subtitle export.
    if (timestamps && previous && segment.start - previous.start < 0.5)
      previous.text += " · " + words;
    else rows.push({ start: segment.start, text: words });
  }
  if (!rows.length) throw Error("No speech recognized.");
  return rows.map(row => (timestamps ? "[" + clock(row.start) + "] " : "") + row.text).join("\n");
}
