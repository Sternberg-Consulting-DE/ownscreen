import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { extname, join } from "node:path";

import { AI_PROVIDERS, aiEndpoint, aiModel, normalizeAIResult, requestAICompletion } from "../../chrome-extension/ai-providers.js";

const actions = new Set(["analyze", "ask", "translate"]);
const hash = value => createHash("sha256").update(value).digest("hex");
const clean = (value, limit = 20000) => typeof value === "string"
  ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, limit) : "";
const integerEnv = (name, fallback, minimum, maximum) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= minimum ? Math.min(maximum, Math.floor(value)) : fallback;
};

function configuration() {
  const name = (process.env.AI_PROVIDER || "openrouter").trim().toLowerCase();
  // Plans through the helper exist only in the extension, not on the server.
  const provider = Object.hasOwn(AI_PROVIDERS, name) && !AI_PROVIDERS[name].helper ? name : null;
  const envPrefix = provider?.toUpperCase();
  const model = aiModel(provider, process.env.AI_MODEL || process.env[envPrefix + "_MODEL"]);
  const key = provider && provider !== "ollama"
    ? (process.env[envPrefix + "_API_KEY"] || process.env.AI_API_KEY || "").trim() : "";
  let endpoint;
  if (provider) {
    try {
      endpoint = aiEndpoint(provider, process.env.AI_BASE_URL || (provider === "ollama" && process.env.OLLAMA_BASE_URL),
        { serverOverride: true });
    } catch { /* Invalid configuration is reported without exposing the URL. */ }
  }
  return {
    provider, model, key, endpoint,
    configured: Boolean(model && endpoint && (provider === "ollama" || key)),
    transcriptionConfigured: Boolean(process.env.DEEPGRAM_API_KEY || process.env.DEEPGRAMM_API_KEY),
    maxInput: integerEnv("AI_MAX_INPUT_CHARS", 80000, 1000, 300000),
    maxTokens: integerEnv("AI_MAX_OUTPUT_TOKENS", 5000, 256, 16000),
    timeout: integerEnv("AI_TIMEOUT_MS", 90000, 1000, 180000),
    concurrency: integerEnv("AI_MAX_CONCURRENT", 2, 1, 4),
  };
}

export function createAIService(media, { HttpError, bodyJSON, sendJson, atomicJSON, readJSON }) {
  const inflight = new Map(), owners = new Map();
  let active = 0;
  const sidecar = filename => join(media.meta, filename + ".ai.json");
  const unavailable = () => new HttpError(503, "KI ist noch nicht eingerichtet. Prüfe die KI-Konfiguration auf dem Recorder-Server.");
  const providerError = () => new HttpError(502, "Die KI-Anfrage konnte nicht abgeschlossen werden. Bitte versuche es erneut.");

  function requestOptions(data = {}) {
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new HttpError(400, "Ungültige KI-Anfrage.");
    const action = data.action || "analyze", language = data.language || "de";
    if (!actions.has(action)) throw new HttpError(400, "Wähle Analyse, Frage oder Übersetzung.");
    if (typeof language !== "string" || !/^[a-z]{2,3}(?:-[a-zA-Z]{2,4})?$/.test(language))
      throw new HttpError(400, "Wähle eine gültige Ausgabesprache.");
    if (data.question !== undefined && (typeof data.question !== "string" || data.question.length > 2000))
      throw new HttpError(400, "Die Frage darf höchstens 2000 Zeichen enthalten.");
    const question = clean(data.question, 2000);
    if (action === "ask" && !question) throw new HttpError(400, "Gib eine Frage zur Aufnahme ein.");
    return { action, language, question, regenerate: data.regenerate === true };
  }

  async function limited(user, taskId, settings, work) {
    if (inflight.has(taskId)) return inflight.get(taskId);
    if (active >= settings.concurrency || (owners.get(user) || 0) >= 1)
      throw new HttpError(429, "Eine KI-Anfrage läuft bereits. Warte kurz und versuche es erneut.");
    active++; owners.set(user, (owners.get(user) || 0) + 1);
    const task = Promise.resolve().then(work).finally(() => {
      active--; owners.set(user, Math.max(0, (owners.get(user) || 1) - 1));
      if (!owners.get(user)) owners.delete(user);
      inflight.delete(taskId);
    });
    inflight.set(taskId, task);
    return task;
  }

  function sourceSegments(transcript, limit) {
    const text = typeof transcript?.text === "string" ? transcript.text : "";
    if (!text.trim()) throw new HttpError(422, "Für diese Aufnahme wurde kein gesprochener Text erkannt.");
    if (text.length > limit) throw new HttpError(413, "Die Aufnahme ist für eine KI-Anfrage zu lang. Verwende einen kürzeren Ausschnitt.");
    const segments = (Array.isArray(transcript.segments) ? transcript.segments : [])
      .filter(item => Number.isFinite(item?.start) && Number.isFinite(item?.end) && item.start >= 0 && item.end >= item.start && typeof item.text === "string" && item.text.trim())
      .map((item, index) => ({ id: index, start: item.start, end: item.end, text: clean(item.text, limit) }));
    if (segments.length > 2000 || segments.reduce((n, item) => n + item.text.length, 0) > limit)
      throw new HttpError(413, "Die Aufnahme ist für eine KI-Anfrage zu lang. Verwende einen kürzeren Ausschnitt.");
    return { text: clean(text, limit), segments };
  }

  const videoDigest = source => hash(JSON.stringify({ kind: "video", text: source.text, segments: source.segments }));

  async function currentVideoDigest(recording) {
    if (recording.transcript?.status !== "ready") return null;
    try {
      const transcript = await readJSON(join(media.meta, recording.filename + ".transcript.json"));
      return videoDigest(sourceSegments(transcript, 300000));
    } catch { return null; }
  }

  async function validSaved(recording, user) {
    const saved = await readJSON(sidecar(recording.filename));
    if (saved?.ownerEmail !== user) return null;
    if (recording.mediaType !== "image") {
      if (await currentVideoDigest(recording) !== saved.sourceHash) return null;
    }
    return saved;
  }

  async function sourceFor(recording, user, settings) {
    if (recording.mediaType === "image") {
      if (Number(recording.bytes) > 10 * 1024 ** 2) throw new HttpError(413, "Das Bild ist für die KI zu groß. Verwende einen Ausschnitt mit höchstens 10 MB.");
      const path = await media.localFile(recording);
      if ((await stat(path)).size > 10 * 1024 ** 2) throw new HttpError(413, "Das Bild ist für die KI zu groß. Verwende einen Ausschnitt mit höchstens 10 MB.");
      const bytes = await readFile(path);
      if (bytes.length > 10 * 1024 ** 2) throw new HttpError(413, "Das Bild ist für die KI zu groß.");
      const mime = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" }[extname(recording.filename)];
      if (!mime) throw new HttpError(415, "Dieses Bildformat wird von der KI nicht unterstützt.");
      return { kind: "image", name: clean(recording.displayName, 160), text: "", segments: [], image: { mime, data: bytes.toString("base64") }, digest: hash(bytes) };
    }
    let transcript = await readJSON(join(media.meta, recording.filename + ".transcript.json"));
    if (!transcript || recording.transcript?.status !== "ready") {
      if (settings.provider === "ollama")
        throw new HttpError(422, "Für die lokale KI wird ein vorhandenes Transkript benötigt. Erstelle es im Tab „Transkript“ oder verwende Text bzw. ein Bildschirmfoto.");
      await media.transcribe(recording, false);
      recording = await media.owned(recording.filename, user);
      transcript = await readJSON(join(media.meta, recording.filename + ".transcript.json"));
    }
    const source = { kind: "video", name: clean(recording.displayName, 160), ...sourceSegments(transcript, settings.maxInput) };
    source.digest = videoDigest(source);
    return source;
  }

  async function generate(source, options, settings) {
    try {
      const raw = await requestAICompletion(source, options, settings);
      return normalizeAIResult(raw, source, options, settings);
    } catch { throw providerError(); }
  }

  function merged(previous, result, source) {
    const analysis = { title: source.name || "Aufnahme", summary: "", keyPoints: [], actionItems: [], chapters: [], summaryCitations: [], answerCitations: [], citations: [], ...previous, ...result };
    if (result.action === "analyze") {
      analysis.summaryCitations = result.citations || [];
      analysis.answerCitations = [];
      delete analysis.question; delete analysis.answer; delete analysis.answerGrounded;
    } else if (result.action === "ask") analysis.answerCitations = result.citations || [];
    // Keep the legacy field aligned with the answer displayed next to it.
    analysis.citations = analysis.answer ? analysis.answerCitations : analysis.summaryCitations;
    return analysis;
  }

  async function recordingAnalysis(recording, user, options) {
    const settings = configuration();
    if (!settings.configured) throw unavailable();
    const taskId = hash(JSON.stringify([user, recording.filename, options]));
    return limited(user, taskId, settings, async () => {
      media.retain(recording.filename);
      try {
        const source = await sourceFor(recording, user, settings);
        const saved = await readJSON(sidecar(recording.filename));
        const stored = saved?.ownerEmail === user && saved.sourceHash === source.digest ? saved : null;
        const keyParts = [source.digest, options.action, options.language, options.question, settings.model];
        const cacheKey = hash(JSON.stringify([...keyParts, settings.provider]));
        const previousResults = stored?.version === 2 ? stored.results : null;
        // The first OpenRouter-only release keyed cached entries by model alone.
        const legacy = settings.provider === "openrouter" ? previousResults?.[hash(JSON.stringify(keyParts))] : null;
        const cached = !options.regenerate && (previousResults?.[cacheKey] || legacy);
        const result = cached ? { ...cached, model: settings.model } : await generate(source, options, settings);
        if (result.translation?.segments.length) {
          const base = `/api/recordings/${encodeURIComponent(recording.filename)}/ai/translation`;
          result.translation.downloadUrls = Object.fromEntries(["srt", "vtt", "json"].map(format => [format, `${base}.${format}?language=${encodeURIComponent(options.language)}`]));
        }
        const previous = stored?.latest;
        const sameModel = previous?.provider === settings.provider && (previous.model === result.model || (!previous.model && settings.provider === "openrouter"));
        const analysis = merged(sameModel ? previous : null, result, source);
        // Cache only this action's output; an older cached translation must
        // never restore a question/answer captured in a previous aggregate.
        const results = { ...previousResults, [cacheKey]: result };
        for (const key of Object.keys(results).slice(0, Math.max(0, Object.keys(results).length - 20))) delete results[key];
        // Recheck ownership immediately before persisting any derived content.
        await media.lock(recording.filename, async () => {
          const latestRecording = await media.owned(recording.filename, user);
          if (source.kind === "video" && await currentVideoDigest(latestRecording) !== source.digest)
            throw new HttpError(409, "Das Transkript wurde während der KI-Anfrage geändert. Bitte starte die Analyse erneut.");
          await atomicJSON(sidecar(recording.filename), { version: 2, ownerEmail: user, filename: recording.filename, sourceHash: source.digest,
            latest: analysis, results, updatedAt: analysis.createdAt });
        });
        return { analysis, cached: Boolean(cached) };
      } finally { media.release(recording.filename); }
    });
  }

  async function textAnalysis(user, data, options) {
    const settings = configuration();
    if (!settings.configured) throw unavailable();
    if (typeof data.text !== "string" || !data.text.trim()) throw new HttpError(400, "Gib einen Text für die KI ein.");
    if (data.text.length > settings.maxInput) throw new HttpError(413, "Der Text ist für eine KI-Anfrage zu lang.");
    const text = clean(data.text, settings.maxInput);
    const source = { kind: "text", name: "Text", text, segments: [{ id: 0, start: 0, end: 0, text }] };
    const taskId = hash(JSON.stringify([user, source, options]));
    return limited(user, taskId, settings, async () => ({ analysis: merged(null, await generate(source, options, settings), source) }));
  }

  async function translationFile(req, res, recording, user, format, language) {
    const saved = await validSaved(recording, user);
    if (!saved) throw new HttpError(404, "Übersetzung nicht gefunden oder das Transkript wurde geändert.");
    const candidates = [saved.latest, ...Object.values(saved.results || {}).reverse()];
    const translation = candidates.find(item => item?.translation && (!language || item.translation.language === language))?.translation;
    if (!translation || !translation.segments?.length) throw new HttpError(404, "Für diese Übersetzung sind keine Untertitel vorhanden.");
    const timestamp = (seconds, separator) => {
      const ms = Math.round(seconds * 1000);
      return `${String(Math.floor(ms / 3600000)).padStart(2, "0")}:${String(Math.floor(ms / 60000) % 60).padStart(2, "0")}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}${separator}${String(ms % 1000).padStart(3, "0")}`;
    };
    const body = format === "json" ? JSON.stringify(translation) : (format === "vtt" ? "WEBVTT\n\n" : "") + translation.segments.map((segment, index) =>
      `${format === "srt" ? index + 1 + "\n" : ""}${timestamp(segment.start, format === "srt" ? "," : ".")} --> ${timestamp(segment.end, format === "srt" ? "," : ".")}\n${segment.text.replace(/[\r\n]+/g, " ")}\n`).join("\n");
    res.writeHead(200, { "Content-Type": format === "json" ? "application/json; charset=utf-8" : "text/plain; charset=utf-8", "Content-Length": Buffer.byteLength(body),
      "Content-Disposition": `attachment; filename="${recording.filename}.${translation.language}.${format}"` });
    res.end(req.method === "HEAD" ? undefined : body);
  }

  return {
    async route(req, res, url, user) {
      const matched = /^\/api\/recordings\/([^/]+)\/ai(?:\/translation\.(srt|vtt|json))?$/.exec(url.pathname);
      if (!["/api/ai/config", "/api/ai/text"].includes(url.pathname) && !matched) return false;
      if (typeof user !== "string" || !user) throw new HttpError(401, "Anmeldung erforderlich.");
      if (url.pathname === "/api/ai/config") {
        if (req.method !== "GET") throw new HttpError(405, "Method not allowed");
        const { provider, model, configured, transcriptionConfigured } = configuration();
        sendJson(res, 200, { provider, model, configured, transcriptionConfigured }); return true;
      }
      if (url.pathname === "/api/ai/text") {
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed");
        const data = await bodyJSON(req);
        sendJson(res, 200, await textAnalysis(user, data, requestOptions(data))); return true;
      }
      let filename;
      try { filename = decodeURIComponent(matched[1]); } catch { throw new HttpError(400, "Ungültige Aufnahme."); }
      const recording = await media.owned(filename, user);
      if (matched[2]) {
        if (!["GET", "HEAD"].includes(req.method)) throw new HttpError(405, "Method not allowed");
        await translationFile(req, res, recording, user, matched[2], url.searchParams.get("language")); return true;
      }
      if (req.method === "GET") {
        const saved = await validSaved(recording, user);
        sendJson(res, 200, { analysis: saved?.latest || null }); return true;
      }
      if (req.method !== "POST") throw new HttpError(405, "Method not allowed");
      const data = await bodyJSON(req);
      sendJson(res, 200, await recordingAnalysis(recording, user, requestOptions(data))); return true;
    },
  };
}
