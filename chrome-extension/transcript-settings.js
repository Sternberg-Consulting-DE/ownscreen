import { TRANSCRIPTION_PROVIDERS, transcriptionModel } from "./ai-transcribe.js";
import { deleteWhisperModels, downloadWhisper, whisperInstalled, whisperPlan, whisperSupport } from "./transcriber.js";
import { recordDiagnostic } from "./error-log.js";

// The "Transkription" section of the settings page. Its values live in the AI
// draft of options.js (aiDraft.transcription) and are saved with "Speichern".
const requirements = {
  base: "Läuft auf fast jedem Computer ab 4 GB Arbeitsspeicher. Ohne WebGPU dauert das Transkript etwa halb so lange wie die Aufnahme, auf älteren Computern länger.",
  small: "Erkennt Namen und Fachbegriffe besser. Ab 8 GB Arbeitsspeicher, am besten mit WebGPU. Ohne WebGPU dauert das Transkript etwa so lange wie die Aufnahme oder länger.",
  turbo: "Beste Erkennung. Nur mit WebGPU, also einer aktuellen Grafikkarte oder einem Mac mit Apple-Chip, und ab 16 GB Arbeitsspeicher.",
};
const $ = id => document.getElementById(id);

export function initTranscriptSettings({ get, set }) {
  const support = whisperSupport();
  let busy = null;
  const status = text => { $("whisperStatus").textContent = text; };
  const plan = async () => whisperPlan($("whisperModel").value, await support);

  async function showLocal() {
    const value = $("whisperModel").value, here = await support, current = whisperPlan(value, here);
    const gpuSize = value === "turbo" ? 760 : whisperPlan(value, { webgpu: true, f16: true }).size, cpuSize = whisperPlan(value, { webgpu: false })?.size;
    $("whisperSize").textContent = cpuSize ? `Download ca. ${cpuSize} MB, mit WebGPU ca. ${gpuSize} MB.` : `Download ca. ${gpuSize} MB.`;
    $("whisperNeeds").textContent = requirements[value];
    // Chrome reports at most 8 GB.
    $("whisperMemory").textContent = !here.memory ? "" : here.memory >= 8 ? "Arbeitsspeicher: mindestens 8 GB." : `Arbeitsspeicher: ${here.memory} GB.`;
    $("whisperDevice").textContent = here.webgpu ? "Dieser Computer: WebGPU verfügbar, Whisper nutzt die Grafikkarte." : "Dieser Computer: kein WebGPU, Whisper nutzt den Prozessor.";
    $("whisperDownload").disabled = Boolean(busy) || !current;
    $("whisperDelete").disabled = Boolean(busy);
    if (busy) return;
    if (!current) status("Dieses Modell braucht WebGPU. Wähle ein kleineres Modell.");
    else status(await whisperInstalled(current) ? "Das Modell ist heruntergeladen und bereit." : "Das Modell wird beim ersten Transkript heruntergeladen. Du kannst es auch jetzt laden.");
  }
  function showCloud() {
    const settings = get(), provider = $("transcriptProvider").value;
    $("transcriptModel").placeholder = TRANSCRIPTION_PROVIDERS[provider].model;
    $("transcriptModel").value = settings.transcription.cloudModels[provider] || "";
    $("transcriptModel").setCustomValidity("");
    $("transcriptKeyState").textContent = settings.keys[provider] ? "Ein API-Schlüssel für diesen Anbieter ist gespeichert."
      : "Für diesen Anbieter ist noch kein API-Schlüssel gespeichert. Wähle ihn oben unter „KI-Assistent“ aus und trage den Schlüssel ein.";
  }
  function show() {
    const { transcription } = get();
    $("transcriptEngine").value = transcription.engine;
    $("transcriptLanguage").value = transcription.language;
    $("whisperModel").value = transcription.localModel;
    $("transcriptProvider").value = transcription.cloudProvider;
    $("transcriptAuto").value = transcription.auto;
    $("transcriptAutoScope").value = transcription.autoScope;
    $("transcriptAutoScope").disabled = transcription.auto === "off";
    $("transcriptLocal").hidden = transcription.engine !== "local";
    $("transcriptCloud").hidden = transcription.engine !== "cloud";
    showCloud();
    void showLocal();
  }
  function keep() {
    const settings = get(), provider = $("transcriptProvider").value, model = $("transcriptModel").value.trim();
    set({ ...settings.transcription, engine: $("transcriptEngine").value, language: $("transcriptLanguage").value, localModel: $("whisperModel").value,
      auto: $("transcriptAuto").value, autoScope: $("transcriptAutoScope").value,
      cloudProvider: provider, cloudModels: { ...settings.transcription.cloudModels, [provider]: model } });
  }
  for (const id of ["transcriptEngine", "transcriptLanguage", "whisperModel", "transcriptAuto", "transcriptAutoScope"]) $(id).addEventListener("change", () => { keep(); show(); });
  $("transcriptModel").addEventListener("input", keep);
  $("transcriptProvider").addEventListener("change", () => {
    const settings = get(), next = $("transcriptProvider").value;
    $("transcriptProvider").value = settings.transcription.cloudProvider;
    keep(); // Remember the model typed for the previous provider.
    set({ ...get().transcription, cloudProvider: next });
    show();
  });
  $("whisperDownload").addEventListener("click", async () => {
    const current = await plan();
    if (!current || busy) return;
    busy = new AbortController();
    $("whisperProgress").hidden = false;
    $("whisperProgress").value = 0;
    status("Modell wird heruntergeladen…");
    void showLocal();
    try {
      await downloadWhisper(current, { signal: busy.signal, onProgress: value => { $("whisperProgress").value = value; } });
      busy = null;
      status("Das Modell ist heruntergeladen und bereit.");
    } catch (error) {
      busy = null;
      void recordDiagnostic({ source: "whisper", level: "error", code: error?.name || "DownloadError", message: error?.message || "Whisper model download failed" });
      status("Das Modell konnte nicht heruntergeladen werden. Prüfe die Verbindung und den freien Speicherplatz.");
    }
    $("whisperProgress").hidden = true;
    void showLocal();
  });
  $("whisperDelete").addEventListener("click", async () => {
    await deleteWhisperModels();
    status("Heruntergeladene Modelle gelöscht.");
    setTimeout(showLocal, 1500);
  });
  return {
    show,
    validate() {
      const provider = $("transcriptProvider").value, model = $("transcriptModel").value.trim();
      $("transcriptModel").setCustomValidity(model && !transcriptionModel(provider, model) ? "Gib einen gültigen Modellnamen für diesen Anbieter an." : "");
    },
  };
}
