import { ExtensionStore } from "./capture-core.js";
import { requestAIAccess, hasAIDataConsent } from "./ai-access.js";
import { cloudTranscriptionLabel, transcriptionEndpoint } from "./ai-transcribe.js";
import { aiSetupFor, loadAISettings, transcriptionSetup } from "./ai-settings.js";
import { aiHostPermission, runBrowserAI, usesHelper } from "./ai-providers.js";
import { openRouterReasoning } from "./ai-models.js";
import { normalizeTranscript, speakerLabel, timestamp, transcriptAISource, transcriptProtocol, transcriptSrt, transcriptVtt } from "./transcript-core.js";
import { transcribe } from "./transcriber.js";
import { resultText, resultWords } from "./assist-panel.js";
import { recordDiagnostic } from "./error-log.js";
import { translateText, untranslated } from "./i18n.js";

// The transcript of a video below the editor: create it (Whisper on this computer
// or the cloud provider from the settings), read it with speakers, jump to a
// moment, search, copy the protocol and download TXT, SRT or VTT.
const locale = () => document.documentElement.lang || "de";

export function initTranscriptPanel({ host, recording, video, onChange = () => {} }) {
  const panel = document.createElement("section");
  panel.className = "video-transcript";
  panel.id = "videoTranscript";
  panel.tabIndex = -1;
  panel.setAttribute("aria-labelledby", "videoTranscriptTitle");
  panel.innerHTML = `
    <div class="video-edit-heading"><h2 id="videoTranscriptTitle">Transkript</h2><span data-engine></span></div>
    <p data-empty class="muted">Noch kein Transkript. Es zeigt, wer wann was gesagt hat, und ist die Grundlage für Zusammenfassung, Fragen und Übersetzung im KI-Assistenten.</p>
    <div class="video-transcript-actions">
      <button data-create class="button primary" type="button">Transkript erstellen</button>
      <button data-cancel class="button secondary" type="button" hidden>Abbrechen</button>
      <progress max="1" value="0" hidden></progress>
      <button data-settings class="button secondary" type="button">Transkription einstellen</button>
    </div>
    <p data-status class="status" role="status" aria-live="polite"></p>
    <section data-summary class="video-transcript-summary" aria-labelledby="videoSummaryTitle" hidden>
      <div class="video-edit-heading"><h3 id="videoSummaryTitle">Zusammenfassung</h3><button data-copy-summary class="button secondary" type="button">Zusammenfassung kopieren</button></div>
      <div data-summary-text class="video-transcript-summary-text"></div>
    </section>
    <div data-result hidden>
      <div class="video-transcript-tools">
        <input data-search type="search" placeholder="Im Transkript suchen" aria-label="Im Transkript suchen">
        <button data-copy class="button secondary" type="button">Protokoll kopieren</button>
        <button data-format="txt" class="button secondary" type="button">TXT</button>
        <button data-format="srt" class="button secondary" type="button">SRT</button>
        <button data-format="vtt" class="button secondary" type="button">VTT</button>
        <button data-redo class="button secondary" type="button">Neu erstellen</button>
        <button data-delete class="button secondary" type="button">Löschen</button>
      </div>
      <ol data-segments class="video-transcript-list"></ol>
    </div>`;
  host.append(panel);
  const element = name => panel.querySelector(`[data-${name}]`);
  const progress = panel.querySelector("progress");
  let transcript = normalizeTranscript(recording.transcript), controller = null, setup = null, pending;
  const summaryText = () => recording.aiSummary ? resultText(recording.aiSummary, resultWords(recording.aiSummary.language)) : "";
  function showSummary() {
    element("summary").hidden = !recording.aiSummary;
    element("summary-text").textContent = summaryText();
  }

  const status = (text, search = false) => { element("status").textContent = text; element("status").dataset.searchMessage = String(search); };
  async function showEngine() {
    setup = transcriptionSetup(await loadAISettings());
    element("engine").textContent = setup.engine === "cloud"
      ? `Über ${cloudTranscriptionLabel(setup.cloud.provider)} mit deinem API-Schlüssel`
      : "Whisper auf diesem Computer · kostenlos, der Ton bleibt hier";
    return setup;
  }
  function render() {
    const query = element("search").value.trim().toLowerCase();
    element("empty").hidden = Boolean(transcript);
    element("result").hidden = !transcript;
    element("create").hidden = Boolean(transcript) || Boolean(controller);
    if (!transcript) return;
    const paragraphs = [];
    for (const segment of transcript.segments) {
      const last = paragraphs.at(-1);
      if (last && last.speaker === segment.speaker && segment.start - last.end < 30) { last.text += " " + segment.text; last.end = segment.end; }
      else paragraphs.push({ ...segment });
    }
    const items = paragraphs.filter(item => !query || item.text.toLowerCase().includes(query)).map(item => {
      const row = document.createElement("li");
      const time = Object.assign(document.createElement("button"), { type: "button", className: "video-transcript-time", textContent: timestamp(item.start) });
      time.setAttribute("aria-label", `Ab ${timestamp(item.start)} abspielen`);
      time.onclick = () => { video.currentTime = item.start; void video.play().catch(() => {}); };
      row.append(time);
      if (item.speaker) row.append(Object.assign(document.createElement("strong"), { textContent: speakerLabel(item.speaker, locale()) + ": " }));
      row.append(untranslated(item.text));
      return row;
    });
    element("segments").replaceChildren(...items);
    if (!transcript.segments.length) status("In dieser Aufnahme wurde keine Sprache erkannt.");
    else if (!items.length) status("Keine Stelle gefunden.", true);
    else if (element("status").dataset.searchMessage === "true") status("");
  }
  async function save(value) {
    transcript = value;
    await ExtensionStore.update(recording.id, { transcript: value });
    recording.transcript = value;
    onChange(value);
    render();
  }
  const leaveWarning = event => { event.preventDefault(); event.returnValue = ""; };
  // automatic: started without a click, so no permission prompts.
  function create(options) {
    if (pending) return pending;
    pending = transcribeRecording(options).finally(() => { pending = null; });
    return pending;
  }
  async function transcribeRecording({ automatic = false, language, onStatus = () => {}, signal, saveResult = true } = {}) {
    const tell = message => { status(message); onStatus(message); };
    // Ask for access first, while the click still counts as the user's action (Firefox).
    const current = { ...(setup || await showEngine()), ...(language ? { language } : {}) };
    if (current.engine === "cloud") {
      if (!current.cloud.key) { tell(`Speichere zuerst in den Einstellungen einen API-Schlüssel für ${cloudTranscriptionLabel(current.cloud.provider)}.`); return; }
      const origin = new URL(transcriptionEndpoint(current.cloud.provider)).origin + "/*";
      if (!await requestAIAccess(origin, { prompt: !automatic }) || !await hasAIDataConsent())
        return tell(automatic ? "Für das automatische Transkript fehlt der Zugriff auf den Anbieter. Klicke einmal auf „Transkript erstellen“."
          : "Der Zugriff auf den gewählten Anbieter wurde nicht erlaubt.");
    }
    if (signal?.aborted) return;
    const job = controller = new AbortController();
    const abort = () => job.abort();
    signal?.addEventListener('abort', abort, { once: true });
    window.addEventListener("beforeunload", leaveWarning);
    element("cancel").hidden = false;
    progress.hidden = false;
    progress.value = 0;
    render();
    let stage = "decode";
    const show = value => {
      progress.value = value;
      const percent = Math.round(value * 100);
      tell(stage === "download" ? `Whisper-Modell wird einmalig heruntergeladen · ${percent} %`
        : stage === "decode" ? "Ton wird gelesen…" : `Wird transkribiert · ${percent} %`);
    };
    show(0);
    try {
      // The separate microphone and source tracks are read here: extension messages cannot carry Blobs.
      const stored = await ExtensionStore.get(recording.id).catch(() => null);
      const tracks = stored?.audioTracks?.me instanceof Blob && stored.audioTracks.others instanceof Blob ? stored.audioTracks : {};
      const source = stored || recording;
      if (!tracks.me && !(source.bytes > 0)) throw new Error("Die Aufnahme konnte nicht aus dem Browser-Backup gelesen werden.");
      const result = await transcribe({ video: source, tracks }, current, {
        signal: job.signal, onProgress: show, onStage: next => { stage = next; show(0); },
      });
      job.signal.throwIfAborted();
      if (saveResult) await save(result);
      tell(result.segments.length
        ? saveResult ? "Transkript erstellt und bei der Aufnahme gespeichert." : "Transkript für die Untertitel erstellt."
        : "In dieser Aufnahme wurde keine Sprache erkannt.");
      return result;
    } catch (error) {
      if (error.name !== "AbortError") {
        void recordDiagnostic({ source: "transcript", level: "error", code: error?.name || "TranscriptError", message: error?.message || error });
      }
      tell(error.name === "AbortError" ? "Transkript abgebrochen." : `Transkript fehlgeschlagen: ${error.message}`);
    } finally {
      signal?.removeEventListener('abort', abort);
      controller = null;
      window.removeEventListener("beforeunload", leaveWarning);
      element("cancel").hidden = true;
      progress.hidden = true;
      render();
    }
  }
  async function download(format) {
    const text = format === "srt" ? transcriptSrt(transcript, locale()) : format === "vtt" ? transcriptVtt(transcript, locale()) : transcriptProtocol(transcript, locale());
    const url = URL.createObjectURL(new Blob([text], { type: format === "vtt" ? "text/vtt" : "text/plain" }));
    const base = (recording.name || "Aufnahme").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").trim().slice(0, 100) || "Aufnahme";
    try { await chrome.downloads.download({ url, filename: `${base}.${format}`, saveAs: true }); }
    catch (error) { status(error.message); }
    finally { setTimeout(() => URL.revokeObjectURL(url), 60000); }
  }

  element("create").onclick = () => create();
  element("redo").onclick = () => { if (window.confirm(translateText("Das Transkript neu erstellen? Das bisherige wird ersetzt."))) create(); };
  // The summary after an automatic transcript, by the assistant's provider from the settings.
  async function summarize(settings) {
    if (!settings.configured && usesHelper(settings.provider))
      return status("Wähle für automatische Zusammenfassungen einen verfügbaren KI-Anbieter in den Einstellungen.");
    const config = aiSetupFor(settings, settings.provider);
    if (config.provider !== "ollama" && !usesHelper(config.provider) && !config.key)
      return status("Für die automatische Zusammenfassung fehlt in den Einstellungen ein API-Schlüssel beim KI-Assistenten.");
    if (!usesHelper(config.provider) && !await requestAIAccess(aiHostPermission(config), { prompt: false, data: config.provider !== "ollama" }))
      return status("Für die automatische Zusammenfassung fehlt der Zugriff auf den Anbieter. Öffne einmal den KI-Assistenten.");
    status("Zusammenfassung wird erstellt…");
    try {
      if (config.provider === "openrouter") config.reasoning = await openRouterReasoning(config.model);
      const result = await runBrowserAI(config, transcriptAISource(transcript, { name: recording.name, locale: locale() }),
        { action: "analyze", language: locale().split("-")[0] });
      await keepResult(result);
      status("Transkript und Zusammenfassung erstellt.");
    } catch (error) {
      status(error.message === "transcript-too-long" ? "Das Transkript ist zu lang für eine automatische Zusammenfassung."
        : `Automatische Zusammenfassung fehlgeschlagen: ${error.message}`);
    }
  }
  async function keepResult(result) {
    if (result?.action !== "analyze" || result.sourceType !== "video") return;
    recording.aiSummary = result;
    await ExtensionStore.update(recording.id, { aiSummary: result });
    showSummary();
  }
  element("cancel").onclick = () => controller?.abort();
  element("settings").onclick = () => chrome.runtime.openOptionsPage?.();
  element("search").oninput = render;
  element("copy").onclick = async () => {
    try { await navigator.clipboard.writeText(transcriptProtocol(transcript, locale())); status("Protokoll kopiert."); }
    catch { status("Kopieren hat nicht geklappt."); }
  };
  for (const button of panel.querySelectorAll("[data-format]")) button.onclick = () => download(button.dataset.format);
  element("delete").onclick = async () => {
    if (!window.confirm(translateText("Das Transkript dieser Aufnahme löschen?"))) return;
    transcript = null;
    await ExtensionStore.update(recording.id, { transcript: null });
    recording.transcript = null;
    onChange(null);
    status("Transkript gelöscht.");
    render();
  };
  element("copy-summary").onclick = async () => {
    try { await navigator.clipboard.writeText(summaryText()); status("Zusammenfassung kopiert."); }
    catch { status("Kopieren hat nicht geklappt."); }
  };
  showSummary();
  void showEngine();
  // Settings may change in another tab.
  const refresh = () => { if (!document.hidden && !controller) void showEngine(); };
  document.addEventListener("visibilitychange", refresh);
  render();
  return {
    get transcript() { return transcript; },
    create,
    status: () => element("status").textContent,
    // Keeps the assistant's summary of this video with the recording.
    keepResult,
    // After a recording, does what the settings ask for on their own.
    async automatic() {
      const settings = await loadAISettings(), { auto, autoScope } = settings.transcription;
      if (auto === "off" || transcript || controller) return;
      if (autoScope === "meetings" ? !(recording.hasMicrophone && recording.hasDisplayAudio) : recording.hasMicrophone === false && recording.hasDisplayAudio === false) return;
      await create({ automatic: true });
      if (auto === "summary" && transcript?.segments.length && !recording.aiSummary) await summarize(settings);
    },
    focus() { panel.scrollIntoView({ behavior: "smooth", block: "start" }); panel.focus({ preventScroll: true }); },
    dispose() { controller?.abort(); document.removeEventListener("visibilitychange", refresh); panel.remove(); },
  };
}
