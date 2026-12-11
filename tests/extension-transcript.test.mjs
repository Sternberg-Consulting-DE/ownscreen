import assert from "node:assert/strict";
import test from "node:test";
import { mergeSpeakerTracks, normalizeTranscript, plausibleSegments, speechRanges, splitAudio, transcriptProtocol, transcriptSrt, transcriptVtt, encodeWav } from "../chrome-extension/transcript-core.js";
import { transcribeCloud, transcriptionModel } from "../chrome-extension/ai-transcribe.js";
import { normalizeAISettings, transcriptionSetup } from "../chrome-extension/ai-settings.js";
import { whisperPlan } from "../chrome-extension/transcriber.js";

const rate = 16000;
const tone = seconds => Float32Array.from({ length: seconds * rate }, (_, index) => Math.sin(index / 5) * .3);
const silence = seconds => new Float32Array(seconds * rate);
const join = (...parts) => { const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0)); let at = 0; for (const part of parts) { out.set(part, at); at += part.length; } return out; };

test("the microphone becomes 'me', the recorded sound 'others', and microphone echo of the others is dropped", () => {
  const merged = mergeSpeakerTracks({
    me: [{ start: 1, end: 3, text: "Hallo zusammen" }, { start: 10, end: 12, text: "Das Budget steht fest." }],
    others: [{ start: 4, end: 6, text: "Guten Morgen" }, { start: 10.2, end: 12.1, text: "das Budget steht fest" }],
  });
  assert.deepEqual(merged.map(segment => [segment.speaker, segment.text]), [
    ["me", "Hallo zusammen"], ["others", "Guten Morgen"], ["others", "das Budget steht fest"],
  ]);
  const cloud = mergeSpeakerTracks({ me: [], others: [{ start: 0, end: 1, text: "Hi", speaker: "Speaker 2" }] });
  assert.equal(cloud[0].speaker, "Speaker 2");
});

test("a transcript reads as a protocol and downloads as SRT and VTT with speakers", () => {
  const transcript = normalizeTranscript({ segments: [
    { start: 0, end: 2, text: "Hallo", speaker: "me" }, { start: 2.5, end: 4, text: "zusammen.", speaker: "me" },
    { start: 65.25, end: 67, text: "Hi --> there", speaker: "Speaker 1" },
  ] });
  assert.equal(transcript.speakers, true);
  assert.equal(transcriptProtocol(transcript, "de"), "[00:00] Ich: Hallo zusammen.\n\n[01:05] Speaker 1: Hi --> there");
  assert.equal(transcriptSrt(transcript, "en").split("\n").slice(0, 3).join("\n"), "1\n00:00:00,000 --> 00:00:02,000\nMe: Hallo");
  assert.match(transcriptVtt(transcript, "en"), /^WEBVTT\n\n00:00:00\.000 --> 00:00:02\.000\nMe: Hallo\n/);
  assert.match(transcriptVtt(transcript, "en"), /00:01:05\.250 --> 00:01:07\.000\nSpeaker 1: Hi → there/);
  assert.equal(transcriptProtocol(normalizeTranscript({ segments: [{ start: 3, end: 4, text: "Ohne Sprecher" }] })), "[00:03] Ohne Sprecher");
});

test("transcripts drop invalid segments and keep an empty result when nobody spoke", () => {
  const transcript = normalizeTranscript({ engine: "evil", segments: [{ start: -1, end: 2, text: "x" }, { start: 5, end: 4, text: " a\u0000 b " }, { start: 1, end: 2, text: "" }] });
  assert.deepEqual(transcript.segments, [{ start: 5, end: 5, text: "a b" }]);
  assert.equal(transcript.engine, "whisper");
  assert.deepEqual(normalizeTranscript({ segments: [] }).segments, []);
  assert.equal(normalizeTranscript({ text: "no segments" }), null);
});

test("silence is skipped and long speech is cut at a quiet moment", () => {
  const audio = join(silence(5), tone(4), silence(10), tone(3));
  const ranges = speechRanges(audio).map(([start, end]) => [start / rate, end / rate]);
  assert.equal(ranges.length, 2);
  assert.ok(ranges[0][0] >= 4 && ranges[0][0] <= 5 && ranges[0][1] >= 9 && ranges[0][1] <= 10);
  assert.ok(ranges[1][0] >= 18.5 && ranges[1][0] <= 19);
  assert.deepEqual(speechRanges(silence(30)), []);
  assert.deepEqual(speechRanges(tone(8)).map(([start, end]) => [start, end]), [[0, 8 * rate]], "continuous speech without pauses");
  const long = join(tone(295), silence(1), tone(20));
  const parts = splitAudio(long);
  assert.equal(parts.length, 2);
  assert.ok(Math.abs(parts[0][1] / rate - 295.5) < .6, `cut at ${parts[0][1] / rate}`);
  assert.equal(parts[1][1], long.length);
});

test("subtitle credits and lonely filler text that Whisper invents are dropped", () => {
  assert.deepEqual(plausibleSegments([{ text: "Untertitel im Auftrag des ZDF, 2021" }]), []);
  assert.deepEqual(plausibleSegments([{ text: "Vielen Dank." }]), []);
  assert.equal(plausibleSegments([{ text: "Vielen Dank." }, { text: "Dann starten wir." }]).length, 2);
});

test("WAV clips are 16-bit mono PCM", () => {
  const wav = encodeWav(Float32Array.of(0, 1, -1));
  assert.equal(new TextDecoder().decode(wav.subarray(0, 4)), "RIFF");
  assert.equal(wav.length, 44 + 6);
  assert.equal(new DataView(wav.buffer).getInt16(46, true), 32767);
});

test("transcription settings default to local Whisper and use the saved key of the cloud provider", () => {
  const settings = normalizeAISettings({ keys: { gemini: "g-key" }, transcription: { engine: "cloud", cloudProvider: "gemini", localModel: "huge", language: "xx", cloudModels: { openrouter: "no-slash", openai: "gpt-4o-transcribe-diarize" }, auto: "summary", autoScope: "everything" } });
  assert.deepEqual(settings.transcription, { engine: "cloud", localModel: "base", language: "auto", cloudProvider: "gemini", cloudModels: { openai: "gpt-4o-transcribe-diarize" }, auto: "summary", autoScope: "meetings" });
  assert.equal(normalizeAISettings({ transcription: { auto: "everything", autoScope: "all" } }).transcription.auto, "off");
  assert.equal(normalizeAISettings({ transcription: { autoScope: "all" } }).transcription.autoScope, "all");
  assert.deepEqual(transcriptionSetup(settings), { engine: "cloud", localModel: "base", language: "auto", cloud: { provider: "gemini", model: "gemini-2.5-flash", key: "g-key" } });
  assert.equal(transcriptionModel("openrouter", "google/gemini-3.8-flash"), "google/gemini-3.8-flash");
  assert.equal(transcriptionModel("anthropic", "x"), null);
});

test("local Whisper uses WebGPU when available and refuses the large model without it", () => {
  assert.deepEqual(whisperPlan("base", { webgpu: false }), { model: "onnx-community/whisper-base", device: "wasm", dtype: "q8", size: 77,
    files: ["onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx"] });
  assert.equal(whisperPlan("small", { webgpu: true, f16: true }).device, "webgpu");
  assert.deepEqual(whisperPlan("small", { webgpu: true, f16: true }).files, ["onnx/encoder_model_fp16.onnx", "onnx/decoder_model_merged_q4.onnx"]);
  assert.equal(whisperPlan("small", { webgpu: true, f16: false }).device, "wasm");
  assert.equal(whisperPlan("turbo", { webgpu: false }), null);
  assert.equal(whisperPlan("turbo", { webgpu: true, f16: false }).device, "webgpu");
});

test("cloud transcription sends WAV clips to OpenRouter and offsets the answer's times, keeping speaker labels consistent", async () => {
  const requests = [];
  const fetcher = async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url, body, headers: new Headers(init.headers) });
    const segments = requests.length === 1 ? [{ start: 1, end: 2, speaker: "Speaker 1", text: "Erster Teil" }] : [{ start: 0.5, end: 999, speaker: "Speaker 1", text: "Zweiter Teil" }];
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ segments }) } }] });
  };
  const samples = new Float32Array(20 * rate);
  const result = await transcribeCloud({ provider: "openrouter", key: "router-key", reasoning: { effort: "none" } }, samples, [[0, 10 * rate], [10 * rate, 20 * rate]],
    { language: "de", speakers: true, fetcher });
  assert.equal(requests[0].url, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(requests[0].headers.get("authorization"), "Bearer router-key");
  assert.equal(requests[0].body.model, "~google/gemini-flash-latest");
  assert.deepEqual(requests[0].body.reasoning, { effort: "none" });
  const audio = requests[0].body.messages[0].content[1];
  assert.equal(audio.type, "input_audio");
  assert.equal(audio.input_audio.format, "wav");
  assert.equal(Buffer.from(audio.input_audio.data, "base64").subarray(0, 4).toString(), "RIFF");
  assert.match(requests[0].body.messages[0].content[0].text, /German/);
  assert.match(requests[1].body.messages[0].content[0].text, /Speaker 1: “Erster Teil”/);
  assert.deepEqual(result.segments, [
    { start: 1, end: 2, speaker: "Speaker 1", text: "Erster Teil" },
    { start: 10.5, end: 20, speaker: "Speaker 1", text: "Zweiter Teil" },
  ]);
});

test("OpenAI transcription uses the transcription endpoint, with speakers for the diarize model", async () => {
  const forms = [];
  const fetcher = async (url, init) => {
    assert.equal(url, "https://api.openai.com/v1/audio/transcriptions");
    forms.push(init.body);
    return Response.json({ segments: [{ start: 0, end: 1, text: "Hello", speaker: "A" }] });
  };
  const samples = new Float32Array(rate);
  const plain = await transcribeCloud({ provider: "openai", key: "k" }, samples, [[0, rate]], { speakers: false, fetcher });
  assert.equal(forms[0].get("model"), "whisper-1");
  assert.equal(forms[0].get("response_format"), "verbose_json");
  assert.equal(plain.segments[0].speaker, undefined);
  const diarized = await transcribeCloud({ provider: "openai", key: "k", model: "gpt-4o-transcribe-diarize" }, samples, [[0, rate]], { speakers: true, fetcher });
  assert.equal(forms[1].get("response_format"), "diarized_json");
  assert.equal(diarized.segments[0].speaker, "Speaker A");
  await assert.rejects(transcribeCloud({ provider: "openai" }, samples, [[0, rate]], { fetcher }), /API-Schlüssel/);
});

test("the AI assistant gets the transcript as speaker-labelled passages that fit one request", async () => {
  const { transcriptAISource } = await import("../chrome-extension/transcript-core.js");
  const transcript = normalizeTranscript({ segments: [
    { start: 0, end: 2, text: "Hallo.", speaker: "me" }, { start: 2.5, end: 4, text: "Wie geht's?", speaker: "me" },
    { start: 4.5, end: 6, text: "Gut.", speaker: "others" },
  ] });
  assert.deepEqual(transcriptAISource(transcript, { name: "Meeting", locale: "de" }), {
    kind: "video", name: "Meeting", text: "Ich: Hallo. Wie geht's?\nAndere: Gut.",
    segments: [{ start: 0, end: 4, text: "Ich: Hallo. Wie geht's?" }, { start: 4.5, end: 6, text: "Andere: Gut." }],
  });
  const many = normalizeTranscript({ segments: Array.from({ length: 50 }, (_, index) => ({ start: index * 100, end: index * 100 + 1, text: "Satz " + index, speaker: index % 2 ? "me" : "others" })) });
  const joined = transcriptAISource(many, { maxSegments: 10 });
  assert.ok(joined.segments.length <= 10);
  assert.match(joined.segments[0].text, /^Others: Satz 0 Me: Satz 1/);
  assert.throws(() => transcriptAISource(many, { limit: 100 }), /transcript-too-long/);
});
