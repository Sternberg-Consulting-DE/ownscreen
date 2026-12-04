// The AI assistant section of the settings: provider cards, the model list and
// a setup checklist that checks itself, like a desktop app would. Texts are
// German; the page's translation layer translates them (see i18n.js).
import { AI_PROVIDERS, AI_SUBSCRIPTIONS_ENABLED, aiEndpoint, helperRoute, usesHelper } from "./ai-providers.js";
import { HELPER_GUIDE, PLAN_CLIS, helperApiReady, helperDownload, helperRequest, helperSetupPrompt, requestHelperPermission } from "./ai-helper.js";
import { MODEL_TEXTS, ModelListError, loadModels } from "./ai-models.js";
import { loadAISettings, normalizeAISettings, saveAISettings } from "./ai-settings.js";
import { translateText } from "./i18n.js";
import { recordDiagnostic } from "./error-log.js";

const GROUPS = [
  ["Ein Abo nutzen, das du schon bezahlst", ["chatgpt", "claude-code"]],
  ["Mit API-Schlüssel, pro Anfrage bezahlt", ["openai", "anthropic", "gemini", "openrouter"]],
  ["Kostenlos auf diesem Computer", ["ollama"]],
];
const CARDS = Object.fromEntries(Object.entries({
  chatgpt: "Plus oder Pro", "claude-code": "Pro oder Max · Claude Code", openai: "API-Schlüssel", anthropic: "API-Schlüssel",
  gemini: "API-Schlüssel", openrouter: "API-Schlüssel · viele Modelle", ollama: "Kostenlos · auf diesem Computer",
}).map(([id, sub]) => [id, [AI_PROVIDERS[id].label, sub]]));
const KEY_LINKS = { openai: "https://platform.openai.com/api-keys", anthropic: "https://console.anthropic.com/settings/keys", gemini: "https://aistudio.google.com/apikey", openrouter: "https://openrouter.ai/keys" };
const SOURCES = {
  chatgpt: "Aus deinem ChatGPT-Abo.", codex: "Aus der Codex CLI auf diesem Computer.",
  "claude-code": "Claude Code nutzt immer das neueste Modell jeder Familie.",
  openai: "Mit deinem Schlüssel von {0} geladen.", anthropic: "Mit deinem Schlüssel von {0} geladen.", gemini: "Mit deinem Schlüssel von {0} geladen.",
  openrouter: "Live von OpenRouter geladen, mit aktuellen Preisen pro 1 Mio. Tokens (Eingabe / Ausgabe). Empfehlungen von OwnScreen.",
  ollama: "Die in Ollama auf diesem Computer geladenen Modelle.",
};
const POLL = 3000, POLL_READY = 10000;
const RESUME_KEY = "ownscreen.aiSetup.resume";
// The helper gives its CLI version check and its sign-in/model checks up to 15 seconds each.
const HELPER_CHECK_TIMEOUT = 35_000;
const T = {
  checking: "Wird geprüft…", step: "Schritt {0} von {1}", ready: "Bereit", copy: "Kopieren", copied: "Kopiert", wait: "Warte auf {0}…",
  recommended: "Empfohlen", images: "Liest Bilder", textOnly: "Nur Text", free: "Kostenlos", notDownloaded: "Nicht geladen",
  use: "„{0}“ verwenden", noModels: "Keine passenden Modelle.", groupRecommended: "Empfohlen", groupMore: "Weitere Modelle", groupDownload: "Zum Herunterladen empfohlen",
  keyOk: "Schlüssel funktioniert. Modelle von {0} geladen.", keyOkOpenRouter: "Schlüssel funktioniert.", keyBad: "Der Anbieter hat den Schlüssel abgelehnt. Prüfe ihn und versuche es erneut.",
  keyOffline: "Keine Verbindung zu {0}. Prüfe deine Internetverbindung.", keyChecking: "Schlüssel wird geprüft…", keyFailed: "Die Modelle von {0} konnten nicht geladen werden.",
  keyNote: "Der Schlüssel bleibt in diesem Chrome-Profil und geht nur an {0}. {0} berechnet jede Anfrage.",
  keyNoteOpenRouter: "Der Schlüssel bleibt in diesem Chrome-Profil. OpenRouter leitet deine Anfrage an den Anbieter des Modells weiter und berechnet jede Anfrage.",
  planChatGPT: "ChatGPT-Abo", subChatGPT: "Melde dich mit deinem ChatGPT-Konto an. Dein Abo zahlt die Anfragen.",
  readyChatGPT: "Bereit. Der Assistent nutzt dein ChatGPT-Abo. Unter „App-Limits“ in ChatGPT legst du fest, wie viel davon OwnScreen nutzen darf.",
  privacyChatGPT: "Deine Anmeldung bleibt im OwnScreen-Helfer auf diesem Computer, nie im Browser.",
  helperTextChatGPT: "Ein kleines Open-Source-Programm, das dich für OwnScreen bei ChatGPT anmeldet. Herunterladen und ausführen – OwnScreen erkennt den Helfer automatisch.",
  chatgptSignIn: "Mit ChatGPT fortfahren", chatgptSignInText: "Öffnet ChatGPT in deinem Browser. Melde dich an und erlaube OwnScreen, dein Abo zu nutzen.",
  chatgptSignOut: "Von ChatGPT abmelden", useCodex: "Stattdessen die Codex CLI nutzen", useSignIn: "Stattdessen mit ChatGPT anmelden",
  signinCancelled: "Die Anmeldung wurde abgebrochen.", notEligible: "Dieses ChatGPT-Konto kann sein Abo nicht mit Apps teilen. Du brauchst Plus oder Pro.",
  signinFailed: "Die Anmeldung hat nicht geklappt. Versuche es erneut.",
  helperOutdated: "OwnScreen-Helfer aktualisieren", helperOutdatedText: "Dein OwnScreen-Helfer ist zu alt für die Anmeldung mit ChatGPT. Lade den aktuellen Installer herunter und führe ihn aus – OwnScreen erkennt ihn automatisch.",
  signedOut: "Von ChatGPT abgemeldet.", signedOutLocal: "Auf diesem Computer abgemeldet. OpenAI hat das nicht bestätigt. Entferne OwnScreen bei Bedarf in ChatGPT unter „App-Limits“.",
  signOutFailed: "Die Abmeldung hat nicht geklappt. Versuche es erneut.",
  modelsTitle: "Modelle deines ChatGPT-Kontos laden",
  modelsUnavailable: "Die Modelle deines ChatGPT-Kontos konnten gerade nicht geladen werden. OwnScreen versucht es weiter. Bis dahin ist das Modell nicht geprüft.",
  planCodex: "ChatGPT-Abo über die Codex CLI", planClaude: "Claude-Abo über Claude Code", planOllama: "Ollama auf diesem Computer",
  subCodex: "Nutzt die Codex CLI, bei der du schon angemeldet bist.", subClaude: "Nutzt das Claude Code, bei dem du schon angemeldet bist.", subOllama: "Kostenlos und privat: Aufnahmen verlassen diesen Computer nicht.",
  readyCodex: "Bereit. Der Assistent nutzt dein ChatGPT-Abo, das zählt zu dessen Kontingent.", readyClaude: "Bereit. Der Assistent nutzt dein Claude-Abo, das zählt zu dessen Kontingent.", readyOllama: "Bereit. Der Assistent läuft mit Ollama auf diesem Computer.",
  privacyPlan: "Deine Anmeldung bleibt in {0} auf diesem Computer. OwnScreen sieht sie nie.", privacyOllama: "Nichts wird ins Internet gesendet.",
  allowTitle: "OwnScreen-Helfer erlauben", allowDone: "Helfer erlaubt", allowText: "Chrome fragt einmal, ob OwnScreen mit einem Programm auf diesem Computer sprechen darf.", allow: "Erlauben",
  helperTitle: "OwnScreen-Helfer installieren", helperDone: "OwnScreen-Helfer", helperText: "Ein kleines Open-Source-Programm, das {0} für OwnScreen startet. Herunterladen und ausführen – OwnScreen erkennt den Helfer automatisch.",
  helperDownload: "OwnScreen-Helfer herunterladen",
  helperBroken: "Der OwnScreen-Helfer antwortet nicht", helperBrokenText: "Lade den OwnScreen-Helfer herunter und führe ihn aus. Wenn die Installation fertig ist, warte hier. OwnScreen prüft automatisch weiter.", helperWait: "Warte auf den Helfer…",
  cliTitle: "{0} installieren", cliText: "OwnScreen nutzt dein eigenes {0}, wie jede andere App auf deinem Computer. Füge das im Terminal ein:",
  signinTitle: "Bei {0} anmelden", signinDone: "Bei {0} angemeldet", signinText: "Öffnet deinen Browser. Melde dich mit deinem Konto für {0} an.", signinWait: "Warte auf deine Anmeldung…",
  ollamaTitle: "Ollama installieren und öffnen", ollamaDone: "Ollama läuft", ollamaText: "Lade Ollama von ollama.com und öffne es. OwnScreen findet es unter der Adresse unten.", ollamaDownload: "Ollama herunterladen",
  ollamaOrigin: "Ollama lässt OwnScreen nicht zu", ollamaOriginText: "Starte Ollama neu. Hast du OLLAMA_ORIGINS selbst gesetzt, ergänze dort die Adresse dieser Erweiterung.",
  modelTitle: "Ein Modell herunterladen", modelDone: "Modell geladen", modelText: "Füge das im Terminal ein. Das gewählte Modell wird einmal heruntergeladen:", modelWait: "Warte auf den Download…",
  close: "Schließen", finish: "Fertig",
  promptCopied: "Anleitung kopiert. Füge sie in ChatGPT, Claude oder Gemini ein.", copyFailed: "Kopieren hat nicht geklappt. Markiere den Text und kopiere ihn selbst.",
  keyRemoved: "Schlüssel entfernt.", keyRemoveFailed: "Der Schlüssel konnte nicht entfernt werden.",
};
// Every text this module may show, for the translation check in the tests.
export const AI_SETUP_TEXTS = [...Object.values(T), ...MODEL_TEXTS, ...Object.values(SOURCES), ...GROUPS.map(group => group[0]), ...Object.values(CARDS).map(card => card[1])];
const fill = (text, ...values) => text.replace(/\{(\d)\}/g, (_, index) => values[index]);
const element = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(child => child !== null && child !== undefined && child !== false));
  return node;
};
const icon = name => { const node = element("span", { className: "i" }); node.dataset.icon = name; node.setAttribute("aria-hidden", "true"); return node; };

export function createAISetup({ $, onStatus }) {
  const subscriptionPaused = id => !AI_SUBSCRIPTIONS_ENABLED && usesHelper(id);
  let draft = normalizeAISettings(AI_SUBSCRIPTIONS_ENABLED ? undefined : { provider: "openai" });
  let helper = null, ollama = null, copied = null, downloaded = false, keyState = null;
  let resumed = (() => {
    try {
      const raw = globalThis.sessionStorage?.getItem(RESUME_KEY);
      if (!raw) return null;
      globalThis.sessionStorage.removeItem(RESUME_KEY);
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch { return null; }
  })();
  const reloadedForHelper = Boolean(resumed?.reloaded);
  const models = {};
  const menu = { open: false, filter: "all", query: "" };
  let os = null;
  const ready = (globalThis.chrome?.runtime?.getPlatformInfo?.() || Promise.reject()).then(info => info.os, () => null)
    .then(value => { os = value || (/Win/.test(navigator.platform) ? "win" : /Mac/.test(navigator.platform) ? "mac" : "linux"); render(); });
  const provider = () => draft.provider;
  const route = () => helperRoute(provider(), draft);
  const kind = () => usesHelper(provider()) ? "plan" : provider() === "ollama" ? "ollama" : "api";
  // A plan's model when none was chosen: the first its account or CLI offers, per
  // route, so it never carries over to a route that does not offer it.
  const autoModels = {};
  const selectedModel = () => draft.models[provider()] || (kind() === "plan" && autoModels[route()]) || AI_PROVIDERS[provider()].model;

  // --- Provider cards --------------------------------------------------------
  $("aiProvider").replaceChildren(...GROUPS.map(([label, ids]) => element("div", { className: "provider-group" },
    element("span", { textContent: subscriptionPaused(ids[0]) ? "Abonnements" : label }),
    element("div", { className: "provider-cards" }, ...ids.map(id => {
      const paused = subscriptionPaused(id);
      const title = element("strong", {},
        usesHelper(id) ? icon(id === "chatgpt" ? "message-square" : "sparkles") : null,
        element("span", { textContent: CARDS[id][0] }));
      const button = element("button", { type: "button", disabled: paused }, title,
        paused ? element("span", { className: "ai-tag", textContent: "Wird bei Bedarf entwickelt" })
          : element("small", { textContent: CARDS[id][1] }));
      if (paused) {
        button.setAttribute("aria-disabled", "true");
        button.setAttribute("aria-describedby", "aiSubscriptionNote");
      }
      button.dataset.provider = id;
      button.setAttribute("role", "radio");
      button.addEventListener("click", () => choose(id));
      return button;
    })),
    subscriptionPaused(ids[0]) ? element("p", { id: "aiSubscriptionNote", className: "ai-subscription-note",
      textContent: "Die Abo-Anbindung ist vorerst nicht verfügbar. Die Integration bringt einige Herausforderungen mit sich und verursacht laufende Kosten für die Bereitstellung." }) : null)));
  function choose(id) {
    if (id === provider() || subscriptionPaused(id)) return;
    resumed = null;
    keep();
    draft = { ...draft, provider: id };
    announce("");
    openWhenChecked = kind() !== "api";
    keyState = null; copied = null; downloaded = false; closeMenu();
    show(draft, { keepDraft: true });
  }
  // The visible inputs hold the current provider's key and Ollama address.
  function keep() {
    if (provider() === "ollama") draft = { ...draft, baseUrl: $("aiBaseUrl").value.trim() || draft.baseUrl };
    if (kind() === "api") draft = { ...draft, keys: { ...draft.keys, [provider()]: $("aiKey").value.trim() } };
  }

  // --- Full-screen setup -----------------------------------------------------
  // An unfinished setup opens full screen, with nothing else on it: when the user
  // picks a plan or Ollama, or continues it. In the page it shows only its progress.
  const dialog = $("aiSetupDialog"), home = document.createComment("aiSetup");
  $("aiSetup").before(home);
  let openWhenChecked = false;
  function openSetup() {
    openWhenChecked = false;
    if (dialog.open) return;
    dialog.append($("aiSetup"));
    dialog.showModal();
    render();
  }
  dialog.addEventListener("close", () => { resumed = null; home.after($("aiSetup")); render(); });
  $("aiSetupOpen").addEventListener("click", openSetup);
  $("aiSetupClose").addEventListener("click", () => dialog.close());

  // --- Model list ------------------------------------------------------------
  function setModel(id) {
    draft = { ...draft, models: { ...draft.models, [provider()]: id } };
    onStatus("");
    $("aiModel").value = id;
    $("aiModel").dispatchEvent(new Event("input", { bubbles: true }));
    closeMenu();
    render();
  }
  function closeMenu() { menu.open = false; menu.query = ""; menu.filter = "all"; $("aiModelSearch").value = ""; }
  $("aiModelButton").addEventListener("click", () => {
    menu.open = !menu.open;
    renderModel();
    if (menu.open) $("aiModelSearch").focus();
  });
  $("aiModelSearch").addEventListener("input", () => { menu.query = $("aiModelSearch").value.trim(); renderModel(); });
  $("aiModelSearch").addEventListener("keydown", event => {
    if (event.key === "Enter") { event.preventDefault(); $("aiModelOptions").querySelector("[role=option]")?.click(); }
  });
  $("aiModelFilters").addEventListener("click", event => {
    const filter = event.target.closest("[data-filter]")?.dataset.filter;
    if (filter) { menu.filter = filter; renderModel(); }
  });
  document.addEventListener("keydown", event => { if (event.key === "Escape" && menu.open) { closeMenu(); renderModel(); $("aiModelButton").focus(); } });
  document.addEventListener("click", event => { if (menu.open && !event.target.closest(".ai-model-field")) { closeMenu(); renderModel(); } });

  async function refreshModels() {
    const id = provider(), setup = { provider: id, key: draft.keys[id] || $("aiKey").value.trim(), baseUrl: draft.baseUrl, chatgptVia: draft.chatgptVia };
    if (id === "ollama") { models[id] = ollama?.models || []; return; }
    if (kind() === "api" && id !== "openrouter" && !setup.key) { models[id] = []; keyState = null; return; }
    if (kind() === "api") keyState = { state: "", text: id === "openrouter" ? "" : T.keyChecking };
    renderKey();
    try {
      models[id] = await loadModels(setup, { helperStatus: helper?.error ? null : helper });
      // A plan offers only the account's models: without a chosen model, use the first it offers.
      const offered = models[id], fallback = AI_PROVIDERS[id].model;
      if (kind() === "plan") autoModels[route()] = offered.length && !offered.some(item => item.id === fallback) ? offered[0].id : undefined;
      if (kind() === "api" && id !== "openrouter") keyState = { state: "ok", text: fill(T.keyOk, CARDS[id][0]) };
      if (id === "openrouter") keyState = setup.key ? await openRouterKey(setup.key) : null;
    } catch (error) {
      models[id] = [];
      const name = CARDS[id][0];
      void recordDiagnostic({ source: "ai-setup", level: "warn", code: error?.code || "ModelListError", message: `${id}: ${error?.message || "model list failed"}` });
      keyState = { state: "error", text: error instanceof ModelListError && error.code === "key" ? T.keyBad : error.code === "offline" ? fill(T.keyOffline, name) : fill(T.keyFailed, name) };
    }
    if (id === provider()) render();
  }
  async function openRouterKey(key) {
    try {
      const response = await fetch("https://openrouter.ai/api/v1/key", { headers: { Authorization: `Bearer ${key}` }, credentials: "omit", referrerPolicy: "no-referrer" });
      return response.ok ? { state: "ok", text: T.keyOkOpenRouter } : [401, 403].includes(response.status) ? { state: "error", text: T.keyBad } : null;
    } catch { return null; }
  }
  let keyTimer;
  $("aiKey").addEventListener("input", () => {
    $("aiRemoveKey").hidden = !$("aiKey").value;
    clearTimeout(keyTimer);
    keyTimer = setTimeout(() => { keep(); void refreshModels(); }, 500);
  });
  // Removing a key saves at once, without saving other changes on the page.
  $("aiRemoveKey").addEventListener("click", async () => {
    const id = provider();
    try {
      const saved = await loadAISettings();
      delete saved.keys[id];
      await saveAISettings(saved);
      draft = { ...draft, keys: { ...draft.keys, [id]: "" } };
      $("aiKey").value = ""; keyState = null; models[id] = [];
      render();
      onStatus(T.keyRemoved);
    } catch (error) { onStatus(error.message || T.keyRemoveFailed, true); }
  });

  // --- Self-checking setup ---------------------------------------------------
  // Each check renders only when the answer changed.
  let helperSeen = "", ollamaSeen = "";
  let helperCheck = 0, latestHelperResult = 0;
  async function refreshHelper() {
    const checkId = ++helperCheck;
    let timeout, result;
    try {
      result = await Promise.race([
        helperRequest({ type: "status" }),
        new Promise(resolve => {
          timeout = setTimeout(() => resolve({ error: "timeout" }), HELPER_CHECK_TIMEOUT);
        }),
      ]);
    } catch (error) {
      result = { error: error.code || "failed" };
    } finally {
      clearTimeout(timeout);
    }
    // A focus or visibility check can finish before a check that was already running.
    if (checkId < latestHelperResult) return;
    latestHelperResult = checkId;
    if (result?.error === "reload" && !reloadedForHelper) { reloadForHelperApi(); return; }
    helper = result;
    const snapshot = JSON.stringify(helper);
    if (snapshot === helperSeen) return;
    helperSeen = snapshot;
    if (provider() === "chatgpt") await refreshModels();
    render();
  }
  async function refreshOllama() {
    try { ollama = { models: await loadModels({ provider: "ollama", baseUrl: draft.baseUrl }) }; }
    catch (error) { ollama = { error: error.code || "offline" }; }
    if (JSON.stringify(ollama) === ollamaSeen) return;
    ollamaSeen = JSON.stringify(ollama);
    models.ollama = ollama.models || [];
    render();
  }
  const check = () => kind() === "plan" ? refreshHelper() : kind() === "ollama" ? refreshOllama() : null;
  let timer;
  function schedule() {
    clearTimeout(timer);
    if (kind() === "api") return;
    timer = setTimeout(async () => {
      if (!document.hidden) await check();
      schedule();
    }, steps().every(item => item.state === "done") ? POLL_READY : POLL);
  }
  // Coming back from the terminal checks at once.
  window.addEventListener("focus", () => { void check(); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void check(); });

  function steps() {
    if (kind() === "ollama") {
      const offline = !ollama || ollama.error, model = selectedModel();
      const installed = ollama?.models?.some(item => item.id === model && item.installed);
      return [
        { id: "running", state: !ollama ? "todo" : ollama.error === "origin" ? "error" : offline ? "current" : "done",
          title: ollama?.error === "origin" ? T.ollamaOrigin : T.ollamaTitle, done: T.ollamaDone, detail: draft.baseUrl.replace(/^https?:\/\//, ""),
          text: ollama?.error === "origin" ? T.ollamaOriginText : T.ollamaText, link: [T.ollamaDownload, "https://ollama.com/download"] },
        { id: "model", state: offline ? "todo" : installed ? "done" : "current", title: T.modelTitle, done: T.modelDone, detail: model,
          text: T.modelText, command: `ollama pull ${model}`, wait: T.modelWait },
      ];
    }
    const cli = PLAN_CLIS[route()], status = helper && !helper.error ? helper[route()] : null;
    const error = helper?.error, pending = !helper;
    const permission = pending ? "todo" : error === "permission" ? "current" : "done";
    const installed = pending || error === "permission" ? "todo" : error === "missing" ? "current" : error ? "error" : "done";
    const found = installed !== "done" ? "todo" : status?.found ? "done" : "current";
    const signIn = route() === "chatgpt", account = route() === "claude" ? "Claude" : "ChatGPT";
    // A helper from before version 3 answers without `chatgpt`: it cannot sign in with ChatGPT.
    const outdated = signIn && installed === "done" && !status;
    const helperState = outdated ? "current" : installed;
    const helperStep = { id: "helper", state: helperState, title: outdated ? T.helperOutdated : installed === "error" ? T.helperBroken : T.helperTitle, done: T.helperDone, detail: helper?.version ? `v${helper.version}` : "",
      text: outdated ? T.helperOutdatedText : installed === "error" ? T.helperBrokenText : signIn ? T.helperTextChatGPT : fill(T.helperText, cli.name),
      link: os ? [T.helperDownload, helperDownload(os).url] : null, wait: T.helperWait };
    const allowStep = { id: "permission", state: permission, title: T.allowTitle, done: T.allowDone, text: T.allowText, button: [T.allow, allowHelper] };
    // Signing in with ChatGPT needs no CLI: the helper opens ChatGPT's sign-in page.
    if (signIn) {
      const signedIn = helperState !== "done" ? "todo" : status.signedIn ? "done" : "current";
      const list = [allowStep, helperStep,
        { id: "signin", state: signedIn, title: fill(T.signinTitle, account), done: fill(T.signinDone, account),
          text: signInError || T.chatgptSignInText, button: [T.chatgptSignIn, signInChatGPT], wait: T.signinWait }];
      // Signed in, but the account's models did not load: not ready until they do.
      if (signedIn === "done" && status.modelsUnavailable) list.push({ id: "models", state: "current", title: T.modelsTitle, text: T.modelsUnavailable });
      return list;
    }
    const signedIn = found !== "done" ? "todo" : status.signedIn ? "done" : "current";
    return [
      allowStep, helperStep,
      { id: "cli", state: found, title: fill(T.cliTitle, cli.name), done: cli.name, detail: status?.version || "", text: fill(T.cliText, cli.name), command: os ? cli.install(os) : "", wait: fill(T.wait, cli.name) },
      { id: "signin", state: signedIn, title: fill(T.signinTitle, account), done: fill(T.signinDone, account), text: fill(T.signinText, cli.plan), command: cli.login, wait: T.signinWait },
    ];
  }
  // Messages of the setup go to a live region inside it, which moves into the
  // full-screen dialog with it (outside, a modal dialog hides them).
  function announce(text, error = false) {
    $("aiSetupStatus").textContent = text;
    $("aiSetupStatus").dataset.error = String(error);
  }
  // The helper waits until the user finished signing in, in the browser tab it opened.
  let signingIn = false, signInError = "";
  const SIGN_IN_ERRORS = { signin_cancelled: T.signinCancelled, not_eligible: T.notEligible };
  async function signInChatGPT() {
    if (signingIn) return;
    signingIn = true; signInError = ""; render();
    announce(T.signinWait);
    try { await helperRequest({ type: "chatgpt.signIn", language: document.documentElement.lang.split("-")[0] }); announce(""); }
    catch (error) {
      if (error.code !== "signin_cancelled") {
        void recordDiagnostic({ source: "ai-setup", level: "error", code: error?.code || error?.name || "SignInError", message: error?.message || "ChatGPT sign-in failed" });
      }
      signInError = SIGN_IN_ERRORS[error.code] || T.signinFailed; announce(signInError, true);
    }
    signingIn = false;
    helperSeen = "";
    await refreshHelper();
    render();
  }
  $("aiChatgptSignOut").addEventListener("click", async () => {
    try {
      const { revoked } = await helperRequest({ type: "chatgpt.signOut" });
      announce(revoked === false ? T.signedOutLocal : T.signedOut, revoked === false);
    } catch { announce(T.signOutFailed, true); }
    helperSeen = "";
    await refreshHelper();
  });
  $("aiChatgptVia").addEventListener("click", () => {
    // Each way offers its own models, so a model chosen for one does not carry over.
    resumed = null;
    const { chatgpt: _, ...models } = draft.models;
    draft = { ...draft, models, chatgptVia: draft.chatgptVia === "codex" ? "signin" : "codex" };
    announce("");
    signInError = ""; copied = null; downloaded = false; closeMenu();
    show(draft, { keepDraft: true });
  });
  let reloadingForHelper = false;
  function reloadForHelperApi() {
    if (reloadingForHelper) return;
    reloadingForHelper = true;
    try {
      globalThis.sessionStorage?.setItem(RESUME_KEY, JSON.stringify({
        provider: provider(), chatgptVia: draft.chatgptVia, open: dialog.open, reloaded: true,
      }));
    } catch { /* ignore storage errors */ }
    globalThis.location?.reload?.();
  }
  async function allowHelper() {
    if (!await requestHelperPermission().catch(() => false)) return;
    // Chrome exposes chrome.runtime.sendNativeMessage only in fresh extension
    // contexts after an optional nativeMessaging grant, so reload once while
    // keeping the chosen plan and open setup dialog.
    if (!helperApiReady()) { reloadForHelperApi(); return; }
    await refreshHelper();
  }
  async function copyStep(item) {
    try { await navigator.clipboard.writeText(item.command); copied = item.id; render(); }
    catch { announce(T.copyFailed, true); }
  }
  $("aiHelperGuide").href = HELPER_GUIDE;
  const browserName = () => /Firefox\//.test(navigator.userAgent) ? "Firefox" : /Edg\//.test(navigator.userAgent) ? "Microsoft Edge" : navigator.brave ? "Brave" : "Chrome";
  $("aiHelperCopyPrompt").addEventListener("click", async () => {
    await ready;
    const prompt = helperSetupPrompt({ route: route(), os, browser: browserName(), language: document.documentElement.lang, labels: { section: translateText("KI-Assistent"), signIn: translateText(T.chatgptSignIn) }, extensionId: globalThis.chrome?.runtime?.id });
    try { await navigator.clipboard.writeText(prompt); announce(T.promptCopied); }
    catch { announce(T.copyFailed, true); }
  });
  $("aiBaseUrl").addEventListener("change", () => { keep(); ollama = null; ollamaSeen = ""; render(); void refreshOllama(); });

  // --- Rendering -------------------------------------------------------------
  function renderProviders() {
    for (const button of $("aiProvider").querySelectorAll("[data-provider]")) button.setAttribute("aria-checked", String(button.dataset.provider === provider()));
  }
  function modelInfo(id) {
    return (models[provider()] || []).find(item => item.id === id) || { id, name: id, recommended: kind() !== "plan" && id === AI_PROVIDERS[provider()].model };
  }
  function tags(item) {
    const list = [];
    if (item.recommended) list.push([T.recommended, "rec"]);
    if (item.free) list.push([T.free, "free"]);
    if (item.images === true) list.push([T.images, ""]);
    if (item.images === false) list.push([T.textOnly, ""]);
    if (item.price) list.push([item.price, ""]);
    if (item.size) list.push([item.size, ""]);
    if (item.installed === false) list.push([T.notDownloaded, ""]);
    return element("span", { className: "ai-tags" }, ...list.map(([label, tagKind]) => { const tag = element("span", { className: "ai-tag", textContent: label }); tag.dataset.kind = tagKind; return tag; }));
  }
  function renderModel() {
    const current = modelInfo(selectedModel());
    $("aiModel").value = selectedModel();
    $("aiModelName").textContent = current.name;
    $("aiModelId").textContent = current.name === current.id ? "" : current.id;
    $("aiModelBadge").hidden = !current.recommended;
    $("aiModelSource").textContent = route() === "chatgpt" && helper?.chatgpt?.modelsUnavailable ? T.modelsUnavailable
      : fill(SOURCES[route() === "codex" ? "codex" : provider()], CARDS[provider()][0]);
    $("aiModelButton").setAttribute("aria-expanded", String(menu.open));
    $("aiModelMenu").hidden = !menu.open;
    if (!menu.open) return;
    const filterable = ["openrouter"].includes(provider());
    $("aiModelFilters").hidden = !filterable;
    for (const button of $("aiModelFilters").querySelectorAll("[data-filter]")) button.setAttribute("aria-pressed", String(button.dataset.filter === menu.filter));
    const query = menu.query.toLowerCase();
    const list = (models[provider()] || []).filter(item => (menu.filter !== "free" || item.free) && (menu.filter !== "images" || item.images === true)
      && (!query || item.id.toLowerCase().includes(query) || item.name.toLowerCase().includes(query)));
    const option = item => {
      const button = element("button", { type: "button", className: "ai-model-option" }, icon("check"),
        element("span", {}, element("strong", { textContent: item.name }, item.name !== item.id ? element("code", { textContent: " " + item.id }) : null),
          item.note || item.description ? element("small", { textContent: item.note || item.description }) : null), tags(item));
      button.dataset.model = item.id;
      button.setAttribute("role", "option");
      button.setAttribute("aria-selected", String(item.id === selectedModel()));
      button.addEventListener("click", () => setModel(item.id));
      return button;
    };
    const groups = kind() === "plan" ? [["", list]] : provider() === "ollama"
      ? [[T.groupRecommended, list.filter(item => item.installed && item.recommended)], [T.groupMore, list.filter(item => item.installed && !item.recommended)], [T.groupDownload, list.filter(item => !item.installed)]]
      : [[T.groupRecommended, list.filter(item => item.recommended)], [T.groupMore, list.filter(item => !item.recommended)]];
    const children = [];
    for (const [label, items] of groups) if (items.length) children.push(...label ? [element("div", { className: "ai-model-heading", textContent: label })] : [], ...items.map(option));
    // A name that is not listed can still be used, if the provider accepts it.
    if (menu.query && !list.some(item => item.id === menu.query) && normalizeAISettings({ provider: provider(), models: { [provider()]: menu.query } }).models[provider()] === menu.query)
      children.push(option({ id: menu.query, name: fill(T.use, menu.query), installed: true }));
    if (!children.length) children.push(element("p", { className: "ai-model-heading", textContent: T.noModels }));
    $("aiModelOptions").replaceChildren(...children);
  }
  function renderKey() {
    const id = provider();
    $("aiBaseUrl").disabled = id !== "ollama"; // a hidden, invalid address must not block saving
    $("aiKeyPanel").hidden = kind() !== "api";
    if (kind() !== "api") return;
    $("aiKeyHint").querySelector("a").href = KEY_LINKS[id] || "";
    $("aiKeyNote").textContent = id === "openrouter" ? T.keyNoteOpenRouter : fill(T.keyNote, CARDS[id][0]);
    $("aiKeyState").textContent = keyState?.text || "";
    $("aiKeyState").dataset.state = keyState?.state || "";
    $("aiRemoveKey").hidden = !$("aiKey").value;
  }
  function renderSetup() {
    const setupKind = kind();
    $("aiSetup").hidden = setupKind === "api";
    if (setupKind === "api") return;
    const plan = setupKind === "plan";
    const list = steps(), done = list.every(item => item.state === "done");
    const checked = plan ? Boolean(helper) : Boolean(ollama);
    if (openWhenChecked && checked) { if (done) openWhenChecked = false; else return openSetup(); }
    $("aiSetup").dataset.compact = String(!done && !dialog.open);
    $("aiSetupOpen").hidden = done || dialog.open;
    $("aiSetupClose").hidden = !dialog.open;
    $("aiSetupClose").textContent = done ? T.finish : T.close;
    const currentIndex = list.findIndex(item => item.state !== "done");
    const texts = { chatgpt: [T.planChatGPT, T.subChatGPT, T.readyChatGPT], codex: [T.planCodex, T.subCodex, T.readyCodex], claude: [T.planClaude, T.subClaude, T.readyClaude] }[route()] || [T.planOllama, T.subOllama, T.readyOllama];
    $("aiSetupTitle").textContent = texts[0];
    $("aiSetupSub").textContent = texts[1];
    $("aiSetupProgress").textContent = (plan ? !helper : !ollama) ? T.checking : done ? T.ready : fill(T.step, currentIndex + 1, list.length);
    $("aiSetupProgress").dataset.ready = String(done);
    $("aiHelperWhy").hidden = !plan || done;
    $("aiBaseUrlField").hidden = plan;
    const focused = $("aiSteps").contains(document.activeElement) ? document.activeElement.id : "";
    $("aiSteps").replaceChildren(...list.map((item, index) => {
      const open = item.state === "current" || item.state === "error";
      const marker = element("span", { className: "step-marker" }, item.state === "done" ? icon("check") : item.state === "error" ? "!" : String(index + 1));
      const body = element("div", { className: "step-body" },
        element("div", { className: "step-title" }, element("strong", { textContent: item.state === "done" ? item.done : item.title }),
          item.state === "done" && item.detail ? element("span", { className: "step-detail", textContent: item.detail }) : null));
      if (open) {
        body.append(element("p", { textContent: item.text }));
        if (item.command) {
          const copy = element("button", { type: "button", className: "step-copy", textContent: copied === item.id ? T.copied : T.copy });
          copy.addEventListener("click", () => copyStep(item));
          body.append(element("div", { className: "step-command" }, element("code", { textContent: item.command }), copy));
        }
        if (item.button) {
          const button = element("button", { type: "button", className: "step-action", textContent: item.button[0] });
          if (item.id === "permission") button.id = "aiHelperConnect";
          if (item.button[1] === signInChatGPT) { button.id = "aiChatgptSignIn"; button.setAttribute("aria-disabled", String(signingIn)); }
          button.addEventListener("click", item.button[1]);
          body.append(button);
        }
        if (item.link) {
          const link = element("a", { className: "step-action", href: item.link[1], target: "_blank", rel: "noopener", textContent: item.link[0] });
          if (item.id === "helper") link.addEventListener("click", () => { downloaded = true; render(); });
          body.append(link);
        }
        if (copied === item.id || (item.id === "helper" && downloaded) || (item.button?.[1] === signInChatGPT && signingIn)) body.append(element("span", { className: "step-waiting", textContent: item.wait }));
      }
      const li = element("li", {}, marker, body);
      li.dataset.step = item.id;
      li.dataset.state = item.state;
      return li;
    }));
    // A re-rendered checklist keeps keyboard focus on the same button.
    if (focused && !$("aiSteps").contains(document.activeElement)) document.getElementById(focused)?.focus();
    $("aiSetupReady").hidden = !done;
    $("aiSetupReadyText").textContent = plan ? texts[2] : T.readyOllama;
    $("aiUsage").hidden = !plan;
    if (plan) $("aiUsage").href = PLAN_CLIS[route()].usage;
    $("aiSelfCheck").hidden = done;
    $("aiPrivacy").hidden = !done;
    $("aiPrivacy").textContent = route() === "chatgpt" ? T.privacyChatGPT : plan ? fill(T.privacyPlan, PLAN_CLIS[route()].name) : T.privacyOllama;
    $("aiChatgptVia").hidden = provider() !== "chatgpt";
    $("aiChatgptVia").textContent = route() === "codex" ? T.useSignIn : T.useCodex;
    $("aiChatgptSignOut").hidden = route() !== "chatgpt" || !helper?.chatgpt?.signedIn;
    $("aiHelperCopyPrompt").hidden = !plan || done;
    $("aiHelperGuide").hidden = !plan;
  }
  function render() {
    renderProviders();
    renderKey();
    renderSetup();
    renderModel();
  }

  // Shows saved (or draft) settings and checks the chosen setup at once.
  function show(settings, { keepDraft = false } = {}) {
    if (!keepDraft) {
      draft = normalizeAISettings(settings);
      if (subscriptionPaused(draft.provider)) draft = { ...draft, provider: "openai" };
      if (resumed && !subscriptionPaused(resumed.provider)) {
        if (Object.hasOwn(AI_PROVIDERS, resumed.provider)) draft = { ...draft, provider: resumed.provider };
        if (resumed.chatgptVia === "codex" || resumed.chatgptVia === "signin") draft = { ...draft, chatgptVia: resumed.chatgptVia };
        if (resumed.open && !dialog.open) openSetup();
      }
    }
    $("aiKey").value = draft.keys[provider()] || "";
    $("aiBaseUrl").value = draft.baseUrl;
    $("aiBaseUrl").setCustomValidity("");
    render();
    void check();
    if (kind() !== "ollama") void refreshModels();
    schedule();
  }
  return {
    show,
    draft() {
      keep();
      const auto = kind() === "plan" && !draft.models[provider()] && autoModels[route()];
      return auto ? { ...draft, models: { ...draft.models, [provider()]: auto } } : draft;
    },
    // Other settings sections keep their values in the same draft (transcription).
    update(changes) { keep(); draft = { ...draft, ...changes }; },
    validate() {
      let address = "";
      if (provider() === "ollama") {
        try { aiEndpoint("ollama", $("aiBaseUrl").value.trim()); }
        catch { address = "Nutze eine Ollama-Adresse auf diesem Computer, zum Beispiel http://127.0.0.1:11434."; }
      }
      $("aiBaseUrl").setCustomValidity(address);
    },
  };
}
