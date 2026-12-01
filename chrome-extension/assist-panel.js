import { AI_PROVIDERS, aiHostPermission, availableProviders, runBrowserAI, usesHelper } from "./ai-providers.js";
import { hasAIDataConsent, requestAIAccess } from "./ai-access.js";
import { requestHelperPermission } from "./ai-helper.js";
import { aiSetupFor, loadAISettings } from "./ai-settings.js";
import { openRouterReasoning } from "./ai-models.js";
import { timestamp, transcriptAISource } from "./transcript-core.js";

const words = {
  de: {
    transcript: "Quelle: das Transkript dieses Videos · {count} Abschnitte", tooLong: "Das Transkript ist zu lang für eine Anfrage. Kürze das Video oder frage nach einem Teil.", chapters: "Kapitel",
    title: "KI-Assistent", close: "Schließen", tabs: "Was soll passieren?", analyze: "Zusammenfassen", explain: "Erklären", ask: "Frage stellen", translate: "Übersetzen", runAsk: "Fragen",
    question: "Deine Frage", questionHint: "Was wurde zum Termin entschieden?", language: "Sprache der Antwort", translateInto: "Übersetzen in", source: "Text oder Transkript", upload: "TXT, SRT oder VTT laden", textNote: "Nur dieser Text wird gesendet.",
    waiting: "Anfrage läuft…", stop: "Abbrechen", change: "Ändern", copy: "Kopieren", copied: "Ergebnis kopiert.", copyError: "Markiere das Ergebnis und kopiere es selbst.", again: "Erneut ausführen", useTitle: "Als Titel der Aufnahme verwenden", titleUsed: "Titel übernommen.",
    generated: "KI-erstellt · Prüfe wichtige Details am Original.", keyPoints: "Wichtige Punkte", actionItems: "Aufgaben",
    fileError: "Wähle eine TXT-, SRT- oder VTT-Datei mit höchstens 1 MB.", denied: "Der Zugriff auf den gewählten Anbieter wurde nicht erlaubt.", needsSource: "Füge zuerst Text oder ein Transkript ein.", needsQuestion: "Stelle zuerst eine Frage.",
    image: "Screenshot", imageNote: "Das Bild wird mit deinen Markierungen gesendet.", imageError: "Das Bild konnte nicht gelesen werden.",
    setupTitle: "Richte zuerst den KI-Assistenten ein", setupText: "Nutze dein ChatGPT- oder Claude-Abo, einen API-Schlüssel oder kostenlos Ollama auf diesem Computer. Das dauert etwa zwei Minuten.", openSettings: "Einstellungen öffnen",
    disclosure: "Die ausgewählten Inhalte und ein gegebenenfalls beigefügter Aufnahmename gehen an {provider}. Der Anbieter kann Gebühren berechnen.", ollama: "Die Anfrage geht an Ollama auf diesem Computer. Nichts wird ins Internet gesendet.", helper: "Nur die hier gewählten Inhalte gehen über den OwnScreen-Helfer auf diesem Computer an {provider}. Das zählt zu deinem Abo-Kontingent.",
  },
  en: {
    transcript: "Source: this video’s transcript · {count} passages", tooLong: "The transcript is too long for one request. Trim the video or ask about a part.", chapters: "Chapters",
    title: "AI assistant", close: "Close", tabs: "What to do", analyze: "Summarize", explain: "Explain", ask: "Ask a question", translate: "Translate", runAsk: "Ask",
    question: "Your question", questionHint: "What did we decide about the date?", language: "Response language", translateInto: "Translate into", source: "Text or transcript", upload: "Load TXT, SRT or VTT", textNote: "Only this text is sent.",
    waiting: "Sending request…", stop: "Cancel", change: "Change", copy: "Copy", copied: "Result copied.", copyError: "Select and copy the result directly.", again: "Run again", useTitle: "Use as recording title", titleUsed: "Title applied.",
    generated: "AI-generated · Check important details against the original.", keyPoints: "Key points", actionItems: "Action items",
    fileError: "Choose a TXT, SRT or VTT file up to 1 MB.", denied: "Access to the selected provider was declined.", needsSource: "Add text or a transcript first.", needsQuestion: "Enter a question first.",
    image: "Screenshot", imageNote: "The image is sent with your markings on it.", imageError: "The image could not be read.",
    setupTitle: "Set up the AI assistant first", setupText: "Use your ChatGPT or Claude plan, an API key, or Ollama for free on this computer. It takes about two minutes.", openSettings: "Open settings",
    disclosure: "The selected content and any attached capture name go to {provider}. Your provider may charge for requests.", ollama: "The request goes to Ollama on this computer. Nothing is sent to the internet.", helper: "Only the contents selected here go to {provider} through the OwnScreen helper on this computer. This counts toward your plan’s usage.",
  },
  fr: {
    transcript: "Source : la transcription de cette vidéo · {count} passages", tooLong: "La transcription est trop longue pour une seule demande. Raccourcissez la vidéo ou posez une question sur une partie.", chapters: "Chapitres",
    title: "Assistant IA", close: "Fermer", tabs: "Que faire ?", analyze: "Résumer", explain: "Expliquer", ask: "Poser une question", translate: "Traduire", runAsk: "Demander",
    question: "Votre question", questionHint: "Qu’a-t-on décidé pour la date ?", language: "Langue de la réponse", translateInto: "Traduire en", source: "Texte ou transcription", upload: "Charger un fichier TXT, SRT ou VTT", textNote: "Seul ce texte est envoyé.",
    waiting: "Envoi de la demande…", stop: "Annuler", change: "Modifier", copy: "Copier", copied: "Résultat copié.", copyError: "Sélectionnez et copiez directement le résultat.", again: "Relancer", useTitle: "Utiliser comme titre de l’enregistrement", titleUsed: "Titre appliqué.",
    generated: "Généré par IA · Vérifiez les détails importants dans l’original.", keyPoints: "Points clés", actionItems: "Tâches",
    fileError: "Choisissez un fichier TXT, SRT ou VTT de 1 Mo maximum.", denied: "L’accès au fournisseur choisi a été refusé.", needsSource: "Ajoutez d’abord du texte ou une transcription.", needsQuestion: "Posez d’abord une question.",
    image: "Capture d’écran", imageNote: "L’image est envoyée avec vos annotations.", imageError: "Impossible de lire l’image.",
    setupTitle: "Configurez d’abord l’assistant IA", setupText: "Utilisez votre abonnement ChatGPT ou Claude, une clé API, ou Ollama gratuitement sur cet ordinateur. Cela prend environ deux minutes.", openSettings: "Ouvrir les paramètres",
    disclosure: "Les contenus sélectionnés et le nom de la capture, le cas échéant, sont envoyés à {provider}. Ce fournisseur peut facturer les demandes.", ollama: "La demande est envoyée à Ollama sur cet ordinateur. Rien n’est envoyé sur Internet.", helper: "Seuls les contenus sélectionnés ici sont envoyés à {provider} via l’assistant OwnScreen sur cet ordinateur. Cela compte dans l’utilisation de votre abonnement.",
  },
  es: {
    transcript: "Fuente: la transcripción de este vídeo · {count} fragmentos", tooLong: "La transcripción es demasiado larga para una sola solicitud. Recorta el vídeo o pregunta por una parte.", chapters: "Capítulos",
    title: "Asistente de IA", close: "Cerrar", tabs: "Qué hacer", analyze: "Resumir", explain: "Explicar", ask: "Hacer una pregunta", translate: "Traducir", runAsk: "Preguntar",
    question: "Tu pregunta", questionHint: "¿Qué se decidió sobre la fecha?", language: "Idioma de la respuesta", translateInto: "Traducir a", source: "Texto o transcripción", upload: "Cargar TXT, SRT o VTT", textNote: "Solo se envía este texto.",
    waiting: "Enviando la solicitud…", stop: "Cancelar", change: "Cambiar", copy: "Copiar", copied: "Resultado copiado.", copyError: "Selecciona y copia directamente el resultado.", again: "Volver a ejecutar", useTitle: "Usar como título de la grabación", titleUsed: "Título aplicado.",
    generated: "Generado por IA · Comprueba los detalles importantes en el original.", keyPoints: "Puntos clave", actionItems: "Tareas",
    fileError: "Elige un archivo TXT, SRT o VTT de hasta 1 MB.", denied: "Se rechazó el acceso al proveedor seleccionado.", needsSource: "Primero añade texto o una transcripción.", needsQuestion: "Primero escribe una pregunta.",
    image: "Captura de pantalla", imageNote: "La imagen se envía con tus marcas.", imageError: "No se pudo leer la imagen.",
    setupTitle: "Primero configura el asistente de IA", setupText: "Usa tu suscripción de ChatGPT o Claude, una clave de API u Ollama gratis en este equipo. Tarda unos dos minutos.", openSettings: "Abrir la configuración",
    disclosure: "El contenido seleccionado y el nombre de la captura adjunta, si lo hay, se envían a {provider}. El proveedor puede cobrar por las solicitudes.", ollama: "La solicitud va a Ollama en este equipo. No se envía nada a internet.", helper: "Solo se envía a {provider} el contenido seleccionado aquí, a través del asistente de OwnScreen en este equipo. Cuenta para el uso de tu suscripción.",
  },
};

// Why the OwnScreen helper could not answer, by its error code.
const helperErrors = {
  de: { missing: "Der OwnScreen-Helfer ist nicht installiert. Richte ihn in den Einstellungen unter „KI-Assistent“ ein.", permission: "Der Zugriff auf den OwnScreen-Helfer wurde nicht erlaubt.", signin_required: "Melde dich zuerst an: Die Einstellungen unter „KI-Assistent“ zeigen dir, wie.", not_found: "Das Programm wurde auf diesem Computer nicht gefunden. Die Einstellungen unter „KI-Assistent“ zeigen dir, wie du es installierst.", usage_limit: "Das Kontingent deines Abos ist erreicht. Versuche es später erneut.", timeout: "Die Anfrage hat zu lange gedauert." },
  en: { missing: "The OwnScreen helper is not installed. Set it up in the settings under AI assistant.", permission: "Access to the OwnScreen helper was declined.", signin_required: "Sign in first: the settings under AI assistant show you how.", not_found: "The program was not found on this computer. The settings under AI assistant show you how to install it.", usage_limit: "Your plan’s usage limit is reached. Try again later.", timeout: "The request took too long." },
  fr: { missing: "L’assistant OwnScreen n’est pas installé. Configurez-le dans les paramètres, section Assistant IA.", permission: "L’accès à l’assistant OwnScreen a été refusé.", signin_required: "Connectez-vous d’abord : les paramètres, section Assistant IA, vous montrent comment.", not_found: "Le programme est introuvable sur cet ordinateur. Les paramètres, section Assistant IA, vous montrent comment l’installer.", usage_limit: "La limite d’utilisation de votre abonnement est atteinte. Réessayez plus tard.", timeout: "La demande a pris trop de temps." },
  es: { missing: "El asistente de OwnScreen no está instalado. Configúralo en Asistente de IA, en la configuración.", permission: "Se rechazó el acceso al asistente de OwnScreen.", signin_required: "Primero inicia sesión: la configuración, en Asistente de IA, te muestra cómo.", not_found: "No se encontró el programa en este equipo. La configuración, en Asistente de IA, te muestra cómo instalarlo.", usage_limit: "Se alcanzó el límite de uso de tu suscripción. Inténtalo más tarde.", timeout: "La solicitud tardó demasiado." },
};
const languages = { de: "Deutsch", en: "English", fr: "Français", es: "Español" };
const requestErrors = {
  de: ["Nutze für Ollama eine lokale Adresse auf diesem Rechner, zum Beispiel http://127.0.0.1:11434.", "Prüfe Anbieter, Modell, Zugriff und Verbindung und versuche es erneut."],
  fr: ["Utilisez une adresse Ollama locale, par exemple http://127.0.0.1:11434.", "Vérifiez le fournisseur, le modèle, l’accès et la connexion, puis réessayez."],
  es: ["Usa una dirección local de Ollama, por ejemplo http://127.0.0.1:11434.", "Comprueba el proveedor, el modelo, el acceso y la conexión y vuelve a intentarlo."],
};
let existingDialog;

function readImage(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ mime: blob.type, data: reader.result.split(",")[1] });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export const resultWords = language => words[String(language || "").split("-")[0]] || words.en;
const escape = value => String(value ?? "").replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
const chapterLines = value => value.chapters?.map(chapter => `${timestamp(chapter.start)} ${chapter.title}`);
// The result as sections; also as plain text for copying.
export function resultText(value, l = words.en) {
  const list = (heading, items) => items?.length ? `${heading}\n${items.map(item => `- ${item}`).join("\n")}` : "";
  return [value.title, value.summary, value.answer, value.translation?.text,
    list(l.keyPoints, value.keyPoints), list(l.actionItems, value.actionItems), list(l.chapters, chapterLines(value))].filter(Boolean).join("\n\n");
}
function resultNodes(value, l) {
  const node = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
  const nodes = [node("small", l.generated)];
  if (value.title) nodes.push(node("h3", value.title));
  for (const text of [value.summary, value.answer, value.translation?.text]) if (text) nodes.push(node("p", text));
  for (const [key, items] of [["keyPoints", value.keyPoints], ["actionItems", value.actionItems], ["chapters", chapterLines(value)]]) {
    if (!items?.length) continue;
    const section = document.createElement("section");
    section.dataset.section = key;
    const list = document.createElement("ul");
    list.append(...items.map(item => node("li", item)));
    section.append(node("h4", l[key]), list);
    nodes.push(section);
  }
  return nodes;
}

// `openSettings` opens the AI section of the settings; `onTitle` (optional)
// renames the recording to a suggested title. `transcript`: the video's
// transcript, used as the source instead of pasted text. `onResult(result)`:
// called with every answer, so the caller can keep it.
export async function openAssistant({ name = "", image, openSettings, onTitle, transcript, onResult } = {}) {
  existingDialog?.close();
  if (!document.querySelector("link[data-assistant-styles]")) {
    const styles = document.createElement("link");
    styles.rel = "stylesheet";
    styles.href = new URL("assist-panel.css", import.meta.url).href;
    styles.dataset.assistantStyles = "";
    document.head.append(styles);
  }
  const locale = document.documentElement.lang.split("-")[0];
  const l = words[locale] || words.en;
  const saved = await loadAISettings();
  const providers = availableProviders(Boolean(globalThis.chrome?.runtime?.id));
  const configured = saved.configured && providers.includes(saved.provider) && (saved.provider === "ollama" || usesHelper(saved.provider) || Boolean(saved.keys[saved.provider]));
  const setup = aiSetupFor(saved, saved.provider), selected = AI_PROVIDERS[setup.provider];
  const dialog = document.createElement("dialog");
  dialog.className = "cd-assistant";
  dialog.setAttribute("aria-labelledby", "cd-assist-title");
  const tab = (id, label) => `<button type="button" role="tab" data-tab="${id}" aria-selected="${id === "analyze"}">${escape(label)}</button>`;
  dialog.innerHTML = `
<form autocomplete="off">
  <header><div><h2 id="cd-assist-title">${escape(l.title)}</h2><p>${escape(image ? [l.image, name].filter(Boolean).join(" · ") : name)}</p></div><button type="button" data-close aria-label="${escape(l.close)}">×</button></header>
  <section class="cd-setup" data-setup hidden><h3>${escape(l.setupTitle)}</h3><p>${escape(l.setupText)}</p><button type="button" class="cd-primary" data-open-settings>${escape(l.openSettings)}</button></section>
  <div data-work>
    <div class="cd-assist-bar">
      <div role="tablist" aria-label="${escape(l.tabs)}">${tab("analyze", image ? l.explain : l.analyze)}${tab("ask", l.ask)}${tab("translate", l.translate)}</div>
      <span data-connection>${escape(selected.label)} · ${escape(setup.model)} <button type="button" data-open-settings>${escape(l.change)}</button></span>
    </div>
  </div>
  <div data-compose>
    <label data-question hidden>${escape(l.question)}<textarea name="question" rows="2" maxlength="2000" placeholder="${escape(l.questionHint)}"></textarea></label>
    <section data-text>
      <label>${escape(l.source)}<textarea name="source" rows="6" maxlength="80000"></textarea></label>
      <div class="cd-file-row"><label>${escape(l.upload)}<input name="file" type="file" accept=".txt,.srt,.vtt"></label><span>${escape(l.textNote)}</span></div>
    </section>
    <p class="cd-transcript-source" data-transcript hidden></p>
    <figure class="cd-image" data-image hidden><img alt=""><span><strong>${escape(l.image)}</strong>${escape(l.imageNote)}</span></figure>
    <label class="cd-assist-language"><span data-language-label>${escape(l.language)}</span><select name="language"></select></label>
    <div class="cd-assist-run"><p data-disclosure></p><button type="button" data-stop hidden>${escape(l.stop)}</button><button type="submit" class="cd-primary" data-run>${escape(image ? l.explain : l.analyze)}</button></div>
  </div>
  <p data-status role="status" aria-live="polite"></p>
  <section data-result hidden><div class="cd-result" data-output></div><div class="cd-result-actions"><button type="button" class="cd-primary" data-copy>${escape(l.copy)}</button><button type="button" data-title hidden>${escape(l.useTitle)}</button><button type="button" data-again>${escape(l.again)}</button></div></section>
</form>`;
  const form = dialog.querySelector("form"), fields = form.elements;
  const element = attribute => dialog.querySelector(`[data-${attribute}]`);
  const status = element("status"), submit = element("run"), result = element("result"), output = element("output");
  let controller, action = "analyze", latest = null;
  const say = (text, error = false) => { status.textContent = text; status.dataset.error = String(error); };
  const setRunning = running => {
    for (const control of fields) control.disabled = running && !control.matches("[data-close], [data-stop]");
    for (const button of dialog.querySelectorAll("[role=tab]")) button.disabled = running;
    element("stop").hidden = !running;
    submit.disabled = running;
  };
  element("setup").hidden = configured;
  element("work").hidden = !configured;
  element("compose").hidden = !configured;
  for (const [id, label] of Object.entries(languages)) fields.language.append(new Option(label, id));
  fields.language.value = languages[locale] ? locale : "en";
  element("disclosure").textContent = setup.provider === "ollama" ? l.ollama : (usesHelper(setup.provider) ? l.helper : l.disclosure).replace("{provider}", selected.label);
  const selectTab = id => {
    action = id;
    for (const button of dialog.querySelectorAll("[role=tab]")) button.setAttribute("aria-selected", String(button.dataset.tab === id));
    element("question").hidden = id !== "ask";
    fields.question.required = id === "ask";
    element("language-label").textContent = id === "translate" ? l.translateInto : l.language;
    submit.textContent = id === "ask" ? l.runAsk : id === "translate" ? l.translate : image ? l.explain : l.analyze;
    result.hidden = true; element("compose").hidden = false; say("");
  };
  for (const button of dialog.querySelectorAll("[role=tab]")) button.addEventListener("click", () => selectTab(button.dataset.tab));
  let transcriptSource = null;
  if (transcript?.segments?.length && !image) {
    element("text").hidden = true;
    element("transcript").hidden = false;
    try {
      transcriptSource = transcriptAISource(transcript, { name, locale });
      element("transcript").textContent = l.transcript.replace("{count}", transcriptSource.segments.length);
    } catch { element("transcript").textContent = l.tooLong; submit.disabled = true; }
  }
  if (image) {
    element("text").hidden = true;
    element("image").hidden = false;
    const preview = URL.createObjectURL(image);
    element("image").querySelector("img").src = preview;
    dialog.addEventListener("close", () => URL.revokeObjectURL(preview), { once: true });
  }
  for (const button of dialog.querySelectorAll("[data-open-settings]")) button.addEventListener("click", () => { dialog.close(); openSettings?.(); });
  fields.file.onchange = async () => {
    const file = fields.file.files[0];
    try {
      if (file?.size > 1024 * 1024 || (file && !/\.(?:txt|srt|vtt)$/i.test(file.name))) throw new Error(l.fileError);
      if (file) {
        const text = await file.text();
        if (text.length > fields.source.maxLength) throw new Error(l.fileError + " · Max. 80 000");
        fields.source.value = text;
      }
      say("");
    } catch (error) { fields.file.value = ""; say(error.message, true); }
  };
  element("close").onclick = () => dialog.close();
  element("stop").onclick = () => controller?.abort();
  element("again").onclick = () => { result.hidden = true; element("compose").hidden = false; say(""); };
  element("copy").onclick = async () => {
    try { await navigator.clipboard.writeText(resultText(latest, l)); say(l.copied); }
    catch { say(l.copyError, true); }
  };
  element("title").onclick = async () => {
    try { await onTitle(latest.title); say(l.titleUsed); }
    catch (error) { say(error.message, true); }
  };
  dialog.addEventListener("close", () => {
    controller?.abort();
    dialog.remove();
    if (existingDialog === dialog) existingDialog = undefined;
  }, { once: true });
  form.onsubmit = async event => {
    event.preventDefault();
    if (controller || !configured) return;
    const text = fields.source.value.trim();
    if (!image && !transcriptSource && !text) { say(l.needsSource, true); fields.source.focus(); return; }
    if (action === "ask" && !fields.question.value.trim()) { say(l.needsQuestion, true); fields.question.focus(); return; }
    const request = { action, question: fields.question.value.trim(), language: fields.language.value };
    controller = new AbortController();
    setRunning(true);
    result.hidden = true;
    say(l.waiting);
    try {
      const data = setup.provider !== "ollama";
      if (usesHelper(setup.provider)) {
        if (!await requestHelperPermission()) throw Object.assign(new Error(l.denied), { code: "permission" });
        if (!await requestAIAccess(null, { data })) throw new Error(l.denied);
      } else if (!await requestAIAccess(aiHostPermission(setup), { data })) throw new Error(l.denied);
      const source = image ? { kind: "image", name, image: await readImage(image) } : transcriptSource || { kind: "text", name, text };
      if (!await hasAIDataConsent(data)) throw new Error(l.denied);
      const reasoning = setup.provider === "openrouter" ? await openRouterReasoning(setup.model) : undefined;
      latest = await runBrowserAI({ ...setup, reasoning }, source, { ...request, signal: controller.signal });
      output.replaceChildren(...resultNodes(latest, l));
      try { await onResult?.(latest); } catch { /* Keeping the result is optional. */ }
      element("title").hidden = !onTitle || !latest.title || action !== "analyze";
      element("compose").hidden = true;
      result.hidden = false;
      say("");
    } catch (error) {
      const localized = (helperErrors[locale] || helperErrors.en)[error.code] || requestErrors[locale]?.[/loopback/i.test(error.message) ? 0 : 1];
      say(error.name === "AbortError" ? "" : error.message === l.denied && !error.code ? l.denied : localized || error.message || l.imageError, error.name !== "AbortError");
    }
    finally {
      controller = undefined;
      setRunning(false);
    }
  };
  document.body.append(dialog);
  existingDialog = dialog;
  dialog.showModal();
}
