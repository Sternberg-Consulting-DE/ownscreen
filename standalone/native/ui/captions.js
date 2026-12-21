import { captionCues, subtitleFile } from "./shared/video-text.js";

function seconds(value) {
  const [h, m, s] = value.split(":").map(Number);
  return h * 3600 + m * 60 + s;
}
export function captions(input, format, timeline) {
  const segments = [];
  for (const line of input.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = line.match(
      /^\s*\[(\d{2}:[0-5]\d:[0-5]\d(?:\.\d{3})?)(?:\s*-\s*(\d{2}:[0-5]\d:[0-5]\d(?:\.\d{3})?))?\]\s*(.+)$/,
    );
    if (!match || !match[3].trim()) throw Error("Add a timestamp and text to each line.");
    const start = seconds(match[1]),
      end = match[2] ? seconds(match[2]) : null;
    const previous = segments.at(-1);
    if (previous && previous.end === null) previous.end = Math.min(previous.start + 5, start);
    if (
      previous &&
      (previous.start >= start || previous.end > start || previous.end - previous.start < 0.49999)
    )
      throw Error("Use ordered, non-overlapping captions at least half a second long.");
    if (end !== null && end - start < 0.49999)
      throw Error("Each caption needs at least half a second.");
    segments.push({ start, end, text: match[3].trim().replaceAll("-->", "→") });
  }
  if (!segments.length) throw Error("Enter a timestamped transcript.");
  const last = segments.at(-1);
  last.end ??= last.start + 5;
  const cues = timeline ? captionCues(segments, timeline) : segments;
  if (!cues.length) throw Error("No captions remain after these cuts.");
  return subtitleFile(cues, format);
}
