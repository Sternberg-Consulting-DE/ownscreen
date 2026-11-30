// Private-library assistant. Opening this UI only reads status and saved results.
(() => {
  let dialog, recording, config = null, analysis = {}, transcript = null;
  let openVersion = 0, controller, busy = false, retryAction = null, activeTab = "analyze";
  const languages = { en: "English", de: "German", es: "Spanish", fr: "French", it: "Italian", pt: "Portuguese", nl: "Dutch", pl: "Polish", ja: "Japanese", ko: "Korean", zh: "Chinese", ar: "Arabic", tl: "Filipino" };
  const providers = {
    openrouter: { name: "OpenRouter", key: "OPENROUTER_API_KEY" },
    openai: { name: "OpenAI", key: "OPENAI_API_KEY" },
    anthropic: { name: "Anthropic", key: "ANTHROPIC_API_KEY" },
    gemini: { name: "Google Gemini", key: "GEMINI_API_KEY" },
    ollama: { name: "Ollama" },
  };
  const provider = () => providers[config?.provider];
  const needsLocalTranscript = () => config?.provider === "ollama" && recording && !isImage() && !transcript?.text?.trim() && !transcript?.segments?.length;
  const el = id => document.getElementById(id);
  const isImage = () => recording?.mediaType === "image" || /\.(png|jpe?g|webp)$/i.test(recording?.filename || "");
  const base = () => `/api/recordings/${encodeURIComponent(recording.filename)}`;
  const textNode = (tag, value, className) => {
    const node = document.createElement(tag); node.textContent = String(value ?? "");
    if (className) node.className = className;
    return node;
  };
  const seconds = value => Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : 0;
  const timeLabel = value => {
    const n = Math.floor(seconds(value)), h = Math.floor(n / 3600);
    return `${h ? `${h}:` : ""}${String(Math.floor(n / 60) % 60).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
  };
  function subtitleTime(value, separator) {
    const n = Math.round(seconds(value) * 1000);
    return `${String(Math.floor(n / 3600000)).padStart(2, "0")}:${String(Math.floor(n / 60000) % 60).padStart(2, "0")}:${String(Math.floor(n / 1000) % 60).padStart(2, "0")}${separator}${String(n % 1000).padStart(3, "0")}`;
  }
  function subtitleText(segments, format) {
    const valid = (Array.isArray(segments) ? segments : []).filter(s => Number.isFinite(s.start) && Number.isFinite(s.end) && s.start >= 0 && s.end > s.start && typeof s.text === "string");
    return (format === "vtt" ? "WEBVTT\n\n" : "") + valid.map((s, i) => `${format === "srt" ? `${i + 1}\n` : ""}${subtitleTime(s.start, format === "srt" ? "," : ".")} --> ${subtitleTime(s.end, format === "srt" ? "," : ".")}\n${s.text.replace(/[\r\n]+/g, " ")}\n`).join("\n");
  }
  async function request(path, options = {}) {
    const response = await fetch(path, { ...options, signal: controller?.signal });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
    return data;
  }
  function status(message, error = false) {
    el("aiStatus").textContent = message; el("aiStatus").setAttribute("role", error ? "alert" : "status");
    el("aiStatus").classList.toggle("is-error", error);
  }
  function stopRequest() {
    controller?.abort(); controller = null; busy = false; ++openVersion;
    if (dialog) updateControls();
  }
  function updateControls() {
    if (!dialog) return;
    dialog.setAttribute("aria-busy", String(busy));
    for (const node of dialog.querySelectorAll("[data-ai-paid]")) node.disabled = busy || !config?.configured || !provider() || !recording || Boolean(needsLocalTranscript());
    el("aiCreateTranscript").disabled = busy || !config?.transcriptionConfigured;
    el("aiRefreshConnection").disabled = busy;
    el("aiApplyTitle").disabled = busy;
    el("aiQuestion").disabled = busy;
    el("aiLanguage").disabled = busy;
    el("aiCancel").hidden = !busy;
    el("aiRetry").hidden = busy || !retryAction;
    el("aiQuestionSubmit").disabled ||= !el("aiQuestion").value.trim();
    if (recording) renderDisclosure();
  }
  function renderConnection() {
    const host = el("aiConnection"); host.replaceChildren();
    const selected = provider(), name = selected?.name || "AI provider";
    host.append(textNode("strong", config?.configured ? `${name} configured` : `${name} connection not ready`));
    if (config?.model) host.append(textNode("span", `Model: ${config.model}`));
    host.append(textNode("span", config?.transcriptionConfigured ? "Deepgram transcription is ready." : "Deepgram transcription is not configured."));
    if (config && !config.configured) {
      const hint = config.provider === "ollama" ? "Set OLLAMA_BASE_URL and OLLAMA_MODEL on the server."
        : selected?.key ? `Set ${selected.key} on the server, then refresh this status. Keys stay on the server.`
        : "Choose OpenAI, Anthropic, Gemini, OpenRouter or Ollama using AI_PROVIDER on the server.";
      host.append(textNode("p", hint));
    }
  }
  function renderDisclosure() {
    const selected = provider();
    const name = selected?.name;
    const actionLabel = (verb) => name ? `${verb} with ${name}` : verb;
    el("aiAnalyze").textContent = actionLabel(isImage() ? "Explain image" : "Analyze");
    el("aiQuestionSubmit").textContent = actionLabel("Ask");
    el("aiTranslate").textContent = actionLabel("Translate");
    const media = isImage() ? "this image" : "the saved transcript";
    if (!name) el("aiDisclosure").textContent = "Choose a provider on the recorder server to use AI analysis.";
    else if (config.provider === "ollama") el("aiDisclosure").textContent = needsLocalTranscript()
      ? "Local Ollama analysis needs a transcript. The Transcript tab offers Deepgram as a separate, optional service."
      : `When you choose an AI action, ${media} goes to Ollama on the recorder server.`;
    else {
      const recipients = config.provider === "openrouter" ? "OpenRouter and its model provider" : name;
      const transcription = !isImage() && !transcript ? " Videos without a saved transcript are transcribed with Deepgram first." : "";
      el("aiDisclosure").textContent = `When you choose an AI action, ${media} is sent to ${recipients}.${transcription} The services may charge for processing.`;
    }
  }
  function seek(start) {
    const video = el("aiVideo"); if (!video || video.hidden) return;
    video.currentTime = seconds(start); video.play().catch(() => {});
    video.focus();
  }
  function timestampButton(start, label) {
    const button = textNode("button", `${timeLabel(start)}  ${label}`, "ai-time-link"); button.type = "button";
    button.dataset.start = seconds(start); button.onclick = () => seek(start); return button;
  }
  function listSection(host, title, values) {
    if (!Array.isArray(values) || !values.length) return;
    const section = document.createElement("section"), list = document.createElement("ul");
    section.append(textNode("h4", title));
    for (const value of values) list.append(textNode("li", typeof value === "string" ? value : value?.text || value?.task || JSON.stringify(value)));
    section.append(list); host.append(section);
  }
  function renderAnalysis() {
    const host = el("aiAnalysis"); host.replaceChildren();
    if (!analysis.title && !analysis.summary && !analysis.keyPoints?.length && !analysis.chapters?.length) {
      host.append(textNode("p", isImage() ? "Explain this image, identify key details, or ask a question about it." : "Create a summary, key points, action items, and chapters from this recording.", "ai-empty"));
    } else {
      host.append(textNode("p", "AI-generated · Check important details against the original.", "ai-generated"));
      if (analysis.title) host.append(textNode("h3", analysis.title));
      if (analysis.summary) host.append(textNode("p", analysis.summary, "ai-prose"));
      listSection(host, "Key points", analysis.keyPoints);
      listSection(host, "Action items", analysis.actionItems);
      if (!isImage() && Array.isArray(analysis.chapters) && analysis.chapters.length) {
        const section = document.createElement("section"); section.append(textNode("h4", "Chapters"));
        for (const chapter of analysis.chapters) section.append(timestampButton(chapter.start, chapter.title));
        host.append(section);
      }
    }
    el("aiApplyTitle").hidden = !analysis.title;
    el("aiCopyAnalysis").hidden = !analysis.title && !analysis.summary;
    const answer = el("aiAnswer"); answer.replaceChildren();
    if (analysis.answer) {
      answer.append(textNode("p", "AI-generated answer", "ai-generated"), textNode("p", analysis.answer, "ai-prose"));
      const citations = analysis.answerCitations || (analysis.action === "ask" ? analysis.citations : []);
      if (!isImage() && Array.isArray(citations) && citations.length) {
        answer.append(textNode("h4", "Sources in this recording"));
        for (const citation of citations) answer.append(timestampButton(citation.start, citation.text || "View source"));
      }
    }
    renderTranslation();
  }
  function downloadLink(host, label, href, filename) {
    const a = textNode("a", label, "button button-secondary"); a.href = href; a.download = filename; host.append(a);
  }
  function localDownload(format) {
    const translation = analysis.translation || {};
    const body = format === "srt" || format === "vtt" ? subtitleText(translation.segments, format) : translation.text || "";
    const url = URL.createObjectURL(new Blob([body], { type: format === "vtt" ? "text/vtt;charset=utf-8" : "text/plain;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url;
    a.download = `${recording.filename}.translation-${translation.language || el("aiLanguage").value}.${format}`;
    a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  function renderTranslation() {
    const host = el("aiTranslation"); host.replaceChildren();
    const translation = analysis.translation;
    if (!translation?.text && !translation?.segments?.length) return;
    host.append(textNode("p", "AI-generated translation", "ai-generated"));
    if (translation.language) host.append(textNode("h4", languages[translation.language] || translation.language));
    if (translation.text) host.append(textNode("p", translation.text, "ai-prose"));
    if (!isImage() && Array.isArray(translation.segments)) {
      for (const segment of translation.segments) host.append(timestampButton(segment.start, segment.text));
    }
    const actions = document.createElement("div"); actions.className = "ai-actions";
    const copy = textNode("button", "Copy translation", "button button-secondary"); copy.type = "button";
    copy.onclick = () => copyText(translation.text || (translation.segments || []).map(s => s.text).join("\n")); actions.append(copy);
    for (const format of isImage() || !translation.segments?.length ? ["txt"] : ["txt", "srt", "vtt"]) {
      const nativeUrl = translation.downloadUrls?.[format];
      if (nativeUrl && format !== "txt") {
        const url = new URL(nativeUrl, location.origin);
        if (url.origin === location.origin && url.pathname === `${base()}/ai/translation.${format}`) {
          downloadLink(actions, `Download ${format.toUpperCase()}`, url.href, `${recording.filename}.translation.${format}`); continue;
        }
      }
      const button = textNode("button", `Download ${format.toUpperCase()}`, "button button-secondary"); button.type = "button";
      button.onclick = () => localDownload(format); actions.append(button);
    }
    host.append(actions);
  }
  function renderTranscript() {
    const host = el("aiTranscript"); host.replaceChildren();
    el("aiTranscriptFormats").replaceChildren();
    el("aiCreateTranscript").textContent = transcript ? "Regenerate with Deepgram" : "Create transcript with Deepgram";
    if (!transcript) {
      host.append(textNode("p", "Create a transcript with timestamps, then download an editable document or subtitles.", "ai-empty")); return;
    }
    const search = el("aiTranscriptSearch").value.trim().toLowerCase();
    const segments = (transcript.segments || []).filter(s => !search || String(s.text).toLowerCase().includes(search));
    if (segments.length) for (const segment of segments) host.append(timestampButton(segment.start, segment.text));
    else host.append(textNode("p", search ? "No matching transcript segments." : transcript.text || "No speech was detected.", "ai-prose"));
    for (const format of ["docx", "srt", "vtt", "md"])
      downloadLink(el("aiTranscriptFormats"), `Download ${format.toUpperCase()}`, `${base()}/transcript.${format}`, `${recording.filename}.${format}`);
  }
  function selectTab(tab, focus = false) {
    activeTab = isImage() && tab === "transcript" ? "analyze" : tab;
    for (const button of dialog.querySelectorAll('[role="tab"]')) {
      const selected = button.dataset.tab === activeTab;
      button.setAttribute("aria-selected", String(selected)); button.tabIndex = selected ? 0 : -1;
      el(button.getAttribute("aria-controls")).hidden = !selected;
      if (selected && focus) button.focus();
    }
  }
  async function run(task, progress, success) {
    if (busy || !recording) return;
    const version = openVersion;
    controller?.abort(); controller = new AbortController(); busy = true; retryAction = null;
    status(progress); updateControls();
    try {
      await task(() => version === openVersion && dialog.open);
      if (version === openVersion && dialog.open) status(success);
    } catch (error) {
      if (version !== openVersion || !dialog.open) return;
      if (error.name !== "AbortError") { status(error.message || "The request failed. Try again.", true); retryAction = () => run(task, progress, success); }
    } finally {
      if (version === openVersion) { busy = false; controller = null; updateControls(); }
    }
  }
  async function providerAction(action) {
    const selected = provider();
    if (!selected || !config?.configured || busy || needsLocalTranscript()) return;
    const payload = { action, language: el("aiLanguage").value };
    if (action === "ask") { payload.question = el("aiQuestion").value.trim(); if (!payload.question) return; }
    await run(async current => {
      const result = await request(`${base()}/ai`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      if (!current()) return;
      analysis = { ...analysis, ...result.analysis };
      if (action === "ask") analysis.answerCitations = result.analysis?.answerCitations || result.analysis?.citations || [];
      if (action === "analyze") {
        delete analysis.answer; delete analysis.question; delete analysis.answerGrounded;
        analysis.answerCitations = [];
      }
      renderAnalysis();
      if (!isImage() && !transcript) {
        try {
          const response = await fetch(`${base()}/transcript.json`, { signal: controller?.signal });
          if (response.ok) {
            const savedTranscript = await response.json();
            if (current()) { transcript = savedTranscript; renderTranscript(); }
          }
        } catch (error) { if (error.name === "AbortError") throw error; }
      }
    }, `${action === "translate" ? "Translating with" : action === "ask" ? "Asking" : "Analyzing with"} ${selected.name}…`, "AI result saved privately.");
  }
  async function copyText(value) {
    try { await navigator.clipboard.writeText(value); status("Copied to clipboard."); }
    catch { status("Clipboard access was unavailable. Select and copy the text instead.", true); }
  }
  function buildDialog() {
    dialog = document.createElement("dialog"); dialog.id = "aiDialog"; dialog.className = "feature-dialog ai-dialog";
    dialog.setAttribute("aria-labelledby", "aiDialogTitle");
    dialog.innerHTML = `<div class="dialog-heading"><div><h2 id="aiDialogTitle">AI Assistant</h2><p id="aiRecordingName"></p></div><button type="button" id="aiClose" class="icon-button" aria-label="Close AI Assistant">×</button></div>
      <div class="ai-dialog-scroll"><details id="aiConnectionDetails" class="ai-connection"><summary>Connection status</summary><div id="aiConnection"></div><button type="button" id="aiRefreshConnection" class="button button-secondary">Refresh status</button></details>
      <p id="aiDisclosure" class="ai-disclosure"></p>
      <div id="aiWorkspace" class="ai-workspace"><div class="ai-preview"><video id="aiVideo" controls playsinline preload="metadata"></video><img id="aiImage" alt="Image being analyzed" hidden></div>
      <div class="ai-content"><div class="ai-tabs" role="tablist" aria-label="AI tools">
        <button type="button" role="tab" id="aiTabAnalyze" data-tab="analyze" aria-controls="aiPanelAnalyze" aria-selected="true">Analyze</button>
        <button type="button" role="tab" id="aiTabAsk" data-tab="ask" aria-controls="aiPanelAsk" aria-selected="false" tabindex="-1">Ask</button>
        <button type="button" role="tab" id="aiTabTranslate" data-tab="translate" aria-controls="aiPanelTranslate" aria-selected="false" tabindex="-1">Translate</button>
        <button type="button" role="tab" id="aiTabTranscript" data-tab="transcript" aria-controls="aiPanelTranscript" aria-selected="false" tabindex="-1">Transcript</button>
      </div>
      <section id="aiPanelAnalyze" role="tabpanel" aria-labelledby="aiTabAnalyze"><div class="ai-actions"><button type="button" id="aiAnalyze" data-ai-paid class="button button-primary">Analyze</button><button type="button" id="aiCopyAnalysis" class="button button-secondary" hidden>Copy analysis</button><button type="button" id="aiApplyTitle" class="button button-secondary" hidden>Use suggested title</button></div><div id="aiAnalysis" class="ai-output"></div></section>
      <section id="aiPanelAsk" role="tabpanel" aria-labelledby="aiTabAsk" hidden><form id="aiQuestionForm"><label class="field"><span>Question about this recording</span><textarea id="aiQuestion" maxlength="2000" rows="3" placeholder="What decisions were made?" required></textarea></label><p class="ai-hint" id="aiGroundingHint">Answers use this recording. Follow timestamp sources to check them.</p><button type="submit" id="aiQuestionSubmit" data-ai-paid class="button button-primary">Ask</button></form><div id="aiAnswer" class="ai-output"></div></section>
      <section id="aiPanelTranslate" role="tabpanel" aria-labelledby="aiTabTranslate" hidden><label class="field"><span>Translate into</span><select id="aiLanguage"></select></label><p class="ai-hint" id="aiTranslationHint">Transcript timestamps are preserved in translated subtitle downloads.</p><button type="button" id="aiTranslate" data-ai-paid class="button button-primary">Translate</button><div id="aiTranslation" class="ai-output"></div></section>
      <section id="aiPanelTranscript" role="tabpanel" aria-labelledby="aiTabTranscript" hidden><p class="ai-hint">Creating or regenerating a transcript sends this recording to Deepgram for paid transcription.</p><button type="button" id="aiCreateTranscript" class="button button-primary">Create transcript with Deepgram</button><label class="field ai-transcript-search"><span>Find words</span><input type="search" id="aiTranscriptSearch" placeholder="Search transcript"></label><div id="aiTranscriptFormats" class="ai-actions"></div><div id="aiTranscript" class="ai-output"></div></section></div></div>
      </div><div class="ai-request-status"><p id="aiStatus" role="status" aria-live="polite"></p><button type="button" id="aiCancel" class="button button-secondary" hidden>Cancel waiting</button><button type="button" id="aiRetry" class="button button-secondary" hidden>Retry</button></div>`;
    document.body.append(dialog);
    for (const [value, label] of Object.entries(languages)) { const option = textNode("option", label); option.value = value; el("aiLanguage").append(option); }
    el("aiClose").onclick = () => dialog.close();
    dialog.addEventListener("close", () => { stopRequest(); el("aiVideo").pause(); });
    el("aiCancel").onclick = () => { stopRequest(); retryAction = null; status("Stopped waiting. A request already sent to the provider may continue processing."); updateControls(); };
    el("aiRetry").onclick = () => retryAction?.();
    el("aiRefreshConnection").onclick = loadConnection;
    el("aiAnalyze").onclick = () => providerAction("analyze");
    el("aiQuestionForm").onsubmit = event => { event.preventDefault(); providerAction("ask"); };
    el("aiQuestion").oninput = updateControls;
    el("aiTranslate").onclick = () => providerAction("translate");
    el("aiTranscriptSearch").oninput = renderTranscript;
    el("aiCreateTranscript").onclick = () => {
      if (transcript && !window.confirm("Regenerate this transcript? This sends the recording to Deepgram again.")) return;
      run(async current => {
        await request(`${base()}/transcript${transcript ? "?regenerate=1" : ""}`, { method: "POST" });
        if (!current()) return;
        analysis = {}; renderAnalysis();
        const result = await request(`${base()}/transcript.json`);
        if (!current()) return;
        transcript = result; renderTranscript();
        window.loadRecordings?.();
      }, "Transcribing with Deepgram…", "Transcript and captions are ready.");
    };
    el("aiCopyAnalysis").onclick = () => copyText([analysis.title, analysis.summary, ...(analysis.keyPoints || []), ...(analysis.actionItems || [])].filter(Boolean).join("\n\n"));
    el("aiApplyTitle").onclick = () => run(async current => {
      await request(base(), { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ displayName: analysis.title }) });
      if (!current()) return;
      recording.displayName = analysis.title; el("aiRecordingName").textContent = analysis.title;
      if (typeof state !== "undefined" && state.lastRecording?.filename === recording.filename) state.lastDisplayName = analysis.title;
      window.loadRecordings?.(); window.setControls?.();
    }, "Updating the title…", "Recording title updated.");
    for (const button of dialog.querySelectorAll('[role="tab"]')) {
      button.onclick = () => selectTab(button.dataset.tab);
      button.onkeydown = event => {
        if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const tabs = [...dialog.querySelectorAll('[role="tab"]')].filter(tab => !tab.hidden), index = tabs.indexOf(button);
        const target = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
        selectTab(tabs[target].dataset.tab, true);
      };
    }
  }
  async function loadConnection({ opening = false } = {}) {
    const version = openVersion;
    if (!opening) { controller?.abort(); controller = new AbortController(); busy = true; retryAction = null; status("Checking connection…"); updateControls(); }
    try {
      const result = await request("/api/ai/config");
      if (version !== openVersion || !dialog.open) return;
      config = result; renderConnection(); status("");
    } catch (error) {
      if (version !== openVersion || !dialog.open) return;
      config = null; renderConnection(); status(error.message || "Could not check the connection.", true); retryAction = loadConnection;
    } finally { if (!opening && version === openVersion) { controller = null; busy = false; updateControls(); } }
  }
  async function open(item, options = {}) {
    if (!dialog) buildDialog();
    stopRequest(); const version = openVersion;
    recording = typeof item === "string" ? { filename: item } : item;
    config = null; analysis = {}; transcript = null; retryAction = null;
    el("aiRecordingName").textContent = recording?.displayName || recording?.filename || "Connection settings";
    el("aiWorkspace").hidden = !recording; el("aiDisclosure").hidden = !recording;
    el("aiConnectionDetails").open = !recording || options.setup === true;
    el("aiQuestion").value = ""; el("aiTranscriptSearch").value = ""; el("aiLanguage").value = "en";
    el("aiTabTranscript").hidden = isImage();
    el("aiVideo").hidden = !recording || isImage(); el("aiImage").hidden = !recording || !isImage();
    el("aiVideo").removeAttribute("src"); el("aiImage").removeAttribute("src");
    if (recording) el(isImage() ? "aiImage" : "aiVideo").src = `${base()}/media`;
    el("aiQuestion").placeholder = isImage() ? "What does this image show?" : "What decisions were made?";
    el("aiQuestionForm").querySelector(".field span").textContent = isImage() ? "Question about this image" : "Question about this recording";
    el("aiGroundingHint").textContent = isImage() ? "Answers use this image. Check details against the preview." : "Answers use this recording. Follow timestamp sources to check them.";
    el("aiTranslationHint").textContent = isImage() ? "Translate text visible in this image." : "Transcript timestamps are preserved in translated subtitle downloads.";
    renderConnection(); renderAnalysis(); renderTranscript(); selectTab(options.tab || "analyze");
    for (const other of document.querySelectorAll("dialog[open]")) if (other !== dialog) other.close();
    if (!dialog.open) dialog.showModal();
    controller = new AbortController(); busy = true; status("Loading assistant…"); updateControls();
    const tasks = [loadConnection({ opening: true })];
    if (recording) tasks.push((async () => {
      try {
        const result = await request(`${base()}/ai`);
        if (version !== openVersion || !dialog.open) return;
        analysis = result.analysis || {}; renderAnalysis();
      } catch (error) { if (version === openVersion && dialog.open && error.name !== "AbortError") status(error.message || "Could not load saved AI results.", true); }
    })());
    if (recording && !isImage()) tasks.push((async () => {
      try {
        const response = await fetch(`${base()}/transcript.json`, { signal: controller?.signal });
        if (!response.ok) { if (response.status !== 404) throw new Error("Could not load the saved transcript."); return; }
        const result = await response.json();
        if (version !== openVersion || !dialog.open) return;
        transcript = result; renderTranscript();
      } catch (error) { if (version === openVersion && dialog.open && error.name !== "AbortError") status(error.message, true); }
    })());
    await Promise.all(tasks);
    if (version === openVersion) {
      controller = null; busy = false; updateControls();
      if (!config?.configured) el("aiConnectionDetails").open = true;
    }
  }
  window.RecorderAI = { open };
  function integrateLibrary() {
    for (const row of document.querySelectorAll("#recordingsList .recording-item[data-filename]")) {
      if (row.querySelector(".recording-ai-button")) continue;
      const button = textNode("button", "AI assistant", "icon-button small recording-ai-button"); button.type = "button";
      button.dataset.filename = row.dataset.filename; button.dataset.action = "aiAssistant";
      button.setAttribute("aria-label", "Open AI Assistant"); button.title = "AI Assistant";
      button.onclick = event => {
        event.stopPropagation();
        const saved = typeof state !== "undefined" && state.recordings.find(item => item.filename === row.dataset.filename);
        open(saved || { filename: row.dataset.filename, displayName: row.querySelector("strong")?.textContent });
      };
      row.querySelector(".recording-actions")?.prepend(button);
    }
  }
  function init() {
    el("resultAIButton")?.addEventListener("click", () => {
      if (typeof state !== "undefined" && state.lastRecording) open(state.lastRecording);
    });
    integrateLibrary();
    const library = el("recordingsList");
    if (library) new MutationObserver(integrateLibrary).observe(library, { childList: true, subtree: true });
    const params = new URL(location.href).searchParams, intent = params.get("ai"), importing = params.has("extensionImport");
    if (!["1", "transcript"].includes(intent)) return;
    let done = false;
    const check = () => {
      if (done || typeof state === "undefined" || state.isImporting || !state.lastRecording?.filename) return;
      if (importing && el("extensionImportStatus")?.dataset.state !== "success") return;
      done = true; observer.disconnect(); clearInterval(timer); clearTimeout(timeout);
      const url = new URL(location.href); url.searchParams.delete("ai"); history.replaceState(null, "", url.pathname + url.search + url.hash);
      open(state.lastRecording, { tab: intent === "transcript" ? "transcript" : "analyze" });
    };
    const observer = new MutationObserver(check); observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-state", "hidden"] });
    const timer = setInterval(check, 250), timeout = setTimeout(() => { done = true; observer.disconnect(); clearInterval(timer); }, 90000);
    check();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true }); else init();
})();
