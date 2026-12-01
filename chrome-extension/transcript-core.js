// Transcripts of recordings: validation, speaker merging and file formats.
// A transcript is { version, engine, model, language, createdAt, speakers, segments: [{ start, end, text, speaker? }] }.
export const SAMPLE_RATE = 16000;
export const ME = "me";
export const OTHERS = "others";
const maxSegments = 20000;
const speakerNames = {
  de: { me: "Ich", others: "Andere" }, en: { me: "Me", others: "Others" },
  fr: { me: "Moi", others: "Autres" }, es: { me: "Yo", others: "Otros" },
};

const clean = (value, limit) => typeof value === "string"
  ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, limit) : "";

export function speakerLabel(speaker, locale = "en") {
  if (!speaker) return "";
  const names = speakerNames[String(locale).split("-")[0]] || speakerNames.en;
  return names[speaker] || speaker;
}

export function normalizeSegments(list, offset = 0) {
  return (Array.isArray(list) ? list : []).map(item => {
    const start = Number(item?.start) + offset, end = Number(item?.end) + offset, text = clean(item?.text, 4000);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || !text) return null;
    const speaker = clean(item?.speaker, 40);
    return { start: round(start), end: round(Math.max(start, end)), text, ...(speaker ? { speaker } : {}) };
  }).filter(Boolean).sort((a, b) => a.start - b.start).slice(0, maxSegments);
}
const round = value => Math.round(value * 100) / 100;

export function normalizeTranscript(value) {
  if (!value || typeof value !== "object") return null;
  if (!Array.isArray(value.segments)) return null;
  const segments = normalizeSegments(value.segments); // Empty when nobody spoke.
  return {
    version: 1,
    engine: ["whisper", "cloud"].includes(value.engine) ? value.engine : "whisper",
    model: clean(value.model, 160),
    language: clean(value.language, 12),
    createdAt: typeof value.createdAt === "string" ? value.createdAt.slice(0, 40) : new Date().toISOString(),
    speakers: segments.some(segment => segment.speaker),
    segments,
  };
}

const words = text => new Set(text.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}\s]/gu, "").split(/\s+/).filter(Boolean));
function similar(a, b) {
  const left = words(a), right = words(b);
  if (!left.size || !right.size) return false;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared++;
  return shared / Math.min(left.size, right.size) >= .6;
}

// The microphone track is "me", the recorded tab or screen sound is "others".
// Without headphones the microphone also hears the others, so a "me" segment that
// repeats an overlapping "others" segment is dropped.
export function mergeSpeakerTracks({ me = [], others = [] }) {
  const theirs = others.map(segment => ({ ...segment, speaker: segment.speaker || OTHERS }));
  const mine = me.filter(segment => !theirs.some(other =>
    other.start < segment.end + 1 && segment.start < other.end + 1 && similar(segment.text, other.text)))
    .map(segment => ({ ...segment, speaker: ME }));
  return [...mine, ...theirs].sort((a, b) => a.start - b.start || a.end - b.end);
}

export function transcriptPlainText(transcript) {
  return (transcript?.segments || []).map(segment => segment.text).join(" ");
}

function clock(seconds, separator = ".", hours = true) {
  const total = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(total / 3600000), m = Math.floor(total / 60000) % 60, s = Math.floor(total / 1000) % 60, ms = total % 1000;
  const two = value => String(value).padStart(2, "0");
  return (hours || h ? two(h) + ":" : "") + two(m) + ":" + two(s) + (separator ? separator + String(ms).padStart(3, "0") : "");
}
export const timestamp = seconds => clock(seconds, "", false);

// A readable protocol: consecutive segments of one speaker form one paragraph.
//   [00:12] Me: Hello everyone …
export function transcriptProtocol(transcript, locale = "en") {
  const paragraphs = [];
  for (const segment of transcript?.segments || []) {
    const last = paragraphs.at(-1);
    if (last && last.speaker === segment.speaker && segment.start - last.end < 30) {
      last.text += " " + segment.text;
      last.end = segment.end;
    } else paragraphs.push({ ...segment });
  }
  return paragraphs.map(item => `[${timestamp(item.start)}] ${item.speaker ? speakerLabel(item.speaker, locale) + ": " : ""}${item.text}`).join("\n\n");
}

function cues(transcript, locale) {
  return (transcript?.segments || []).map(segment => ({
    start: segment.start, end: Math.max(segment.end, segment.start + .5),
    text: (segment.speaker ? speakerLabel(segment.speaker, locale) + ": " : "") + segment.text,
  }));
}
export function transcriptSrt(transcript, locale = "en") {
  return cues(transcript, locale).map((cue, index) => `${index + 1}\n${clock(cue.start, ",")} --> ${clock(cue.end, ",")}\n${cue.text}\n`).join("\n");
}
export function transcriptVtt(transcript, locale = "en") {
  return "WEBVTT\n\n" + cues(transcript, locale).map(cue => `${clock(cue.start)} --> ${clock(cue.end)}\n${cue.text.replace(/-->/g, "→")}\n`).join("\n");
}

// Splits long audio near `target` seconds at the quietest half second within 10 seconds,
// so words are rarely cut. Returns [start, end] sample ranges.
export function splitAudio(samples, { sampleRate = SAMPLE_RATE, target = 300, search = 10, window = .5 } = {}) {
  const ranges = [], size = Math.round(window * sampleRate), length = samples.length;
  let start = 0;
  while (length - start > (target + search) * sampleRate) {
    const ideal = start + target * sampleRate;
    let best = ideal, quietest = Infinity;
    for (let at = ideal - search * sampleRate; at <= ideal + search * sampleRate - size; at += size / 2) {
      let energy = 0;
      for (let index = at; index < at + size; index += 4) energy += samples[index] * samples[index];
      if (energy < quietest) { quietest = energy; best = at + size / 2; }
    }
    best = Math.round(best);
    ranges.push([start, best]);
    start = best;
  }
  ranges.push([start, length]);
  return ranges;
}

// 16-bit PCM WAV for cloud transcription.
export function encodeWav(samples, sampleRate = SAMPLE_RATE) {
  const buffer = new ArrayBuffer(44 + samples.length * 2), view = new DataView(buffer);
  const text = (offset, value) => { for (let index = 0; index < value.length; index++) view.setUint8(offset + index, value.charCodeAt(index)); };
  text(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVE"); text(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, samples.length * 2, true);
  for (let index = 0; index < samples.length; index++) {
    const value = Math.max(-1, Math.min(1, samples[index]));
    view.setInt16(44 + index * 2, value < 0 ? value * 0x8000 : value * 0x7fff, true);
  }
  return new Uint8Array(buffer);
}

export function base64(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
}

// Where someone speaks: half-second frames louder than the background noise,
// joined across short pauses. Silence is skipped, which saves time and keeps
// Whisper from inventing text in quiet parts. Long stretches are split by splitAudio.
export function speechRanges(samples, { sampleRate = SAMPLE_RATE, gap = 1.5, pad = .3, maxLength = 300 } = {}) {
  const frame = Math.round(sampleRate / 2), levels = [];
  for (let at = 0; at < samples.length; at += frame) {
    let energy = 0, count = 0;
    for (let index = at; index < Math.min(at + frame, samples.length); index += 2) { energy += samples[index] * samples[index]; count++; }
    levels.push(Math.sqrt(energy / Math.max(1, count)));
  }
  const sorted = [...levels].sort((a, b) => a - b);
  // Louder than three times the background, but at most a third of the loud parts,
  // so continuous speech without pauses still counts as speech.
  const level = share => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] || 0;
  const threshold = Math.max(.003, Math.min(level(.2) * 3, level(.95) / 3));
  const ranges = [];
  levels.forEach((level, index) => {
    if (level < threshold) return;
    const start = Math.max(0, index * frame - pad * sampleRate), end = Math.min(samples.length, (index + 1) * frame + pad * sampleRate);
    const last = ranges.at(-1);
    if (last && start - last[1] <= gap * sampleRate) last[1] = end;
    else ranges.push([start, end]);
  });
  return ranges.flatMap(([start, end]) => splitAudio(samples.subarray(start, end), { sampleRate, target: maxLength })
    .map(([from, to]) => [Math.round(start + from), Math.round(start + to)]))
    .filter(([start, end]) => end - start >= sampleRate / 4);
}

// Text Whisper is known to invent in silence or music: subtitle credits always,
// short thanks or sound tags only when they are all it heard in a stretch of audio.
const credits = /untertitel(?:ung)? (?:im auftrag|der amara|von)|amara\.org|sous-titr(?:age|es) (?:réalisés|par)|subt[ií]tulos (?:realizados|por)/i;
const fillers = /^(?:thanks? (?:you|for watching)|vielen dank(?: f[üu]rs? (?:zuschauen|ihre aufmerksamkeit))?|danke(?: schön)?|merci|gracias|tsch[üu]ss|bye|\[?(?:music|musik|musique|m[úu]sica|applause|applaus|silence|stille)\]?|♪+)[.!]?$/i;
export function plausibleSegments(segments) {
  const kept = segments.filter(segment => !credits.test(segment.text));
  return kept.length === 1 && fillers.test(kept[0].text.trim()) ? [] : kept;
}

// The transcript as the AI assistant's source: speaker-labelled passages with their
// times, joined so that long meetings stay within one request.
export const AI_SOURCE_LIMIT = 80000;
export function transcriptAISource(transcript, { name = "", locale = "en", maxSegments = 2000, limit = AI_SOURCE_LIMIT } = {}) {
  const passages = [];
  for (const segment of transcript?.segments || []) {
    const last = passages.at(-1);
    if (last && last.speaker === segment.speaker && segment.start - last.end < 5 && segment.end - last.start < 60) {
      last.body += " " + segment.text; last.end = segment.end;
    } else passages.push({ start: segment.start, end: segment.end, speaker: segment.speaker, body: segment.text });
  }
  // Still too many passages: join neighbours regardless of speaker.
  while (passages.length > maxSegments) {
    for (let index = passages.length - 2; index >= 0 && passages.length > maxSegments; index -= 2) {
      const [left, right] = passages.slice(index, index + 2);
      const label = item => item.speaker ? speakerLabel(item.speaker, locale) + ": " : "";
      passages.splice(index, 2, { start: left.start, end: right.end, body: label(left) + left.body + " " + label(right) + right.body });
    }
  }
  const segments = passages.map(item => ({ start: item.start, end: item.end, text: (item.speaker ? speakerLabel(item.speaker, locale) + ": " : "") + item.body }));
  const text = segments.map(segment => segment.text).join("\n");
  if (text.length > limit) throw new Error("transcript-too-long");
  return { kind: "video", name, text, segments };
}
