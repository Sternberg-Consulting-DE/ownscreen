import capture from "./i18n-capture.js";
import editing from "./i18n-editing.js";

const languages = ["de", "en", "fr", "es"];
const labels = [
  ["Sprache der Oberfläche", "Interface language", "Langue de l’interface", "Idioma de la interfaz"],
  ["Sprache von Chrome", "Chrome language", "Langue de Chrome", "Idioma de Chrome"],
  ["KI mit Transkript", "AI with transcript", "IA avec transcription", "IA con transcripción"],
  ["OwnScreen · Aufnahme beenden", "OwnScreen · Stop recording", "OwnScreen · Arrêter l’enregistrement", "OwnScreen · Detener la grabación"],
  ["Stoppen und speichern", "Stop and save", "Arrêter et enregistrer", "Detener y guardar"],
  ["Chrome-Speicher", "Chrome storage", "Stockage Chrome", "Almacenamiento de Chrome"],
  ["Aufnahmen in diesem Profil", "Recordings in this profile", "Enregistrements dans ce profil", "Grabaciones en este perfil"],
  ["Belegter Chrome-Speicher", "Chrome storage used", "Stockage Chrome utilisé", "Almacenamiento de Chrome usado"],
  ["Ca. {0} von {1} belegt", "About {0} of {1} used", "Environ {0} sur {1} utilisés", "Aproximadamente {0} de {1} en uso"],
  ["Chrome hat keinen Speicherstand gemeldet.", "Chrome did not report storage usage.", "Chrome n’a pas indiqué l’espace utilisé.", "Chrome no indicó el espacio utilizado."],
  ["Alte Videos automatisch aus Chrome löschen", "Automatically delete old videos from Chrome", "Supprimer automatiquement les anciennes vidéos de Chrome", "Eliminar automáticamente los vídeos antiguos de Chrome"],
  ["Nach 7 Tagen", "After 7 days", "Après 7 jours", "Después de 7 días"],
  ["Nach 30 Tagen", "After 30 days", "Après 30 jours", "Después de 30 días"],
  ["Nach 90 Tagen", "After 90 days", "Après 90 jours", "Después de 90 días"],
  ["Löscht abgeschlossene Videos aus „Aufnahmen in Chrome“, auch Videos, die nur dort gespeichert sind. Unterbrochene Aufnahmen und noch nicht im gewählten Ordner oder Online-Speicher gesicherte Videos bleiben erhalten.", "Deletes completed videos from Recordings in Chrome, including videos stored only there. Interrupted recordings and videos still waiting to be saved to the selected folder or online storage are kept.", "Supprime les vidéos terminées des enregistrements Chrome, y compris celles stockées uniquement à cet endroit. Les enregistrements interrompus et les vidéos en attente d’enregistrement dans le dossier ou le stockage en ligne sélectionné sont conservés.", "Elimina los vídeos completos de las grabaciones de Chrome, incluidos los que solo se guardaron allí. Se conservan las grabaciones interrumpidas y los vídeos pendientes de guardar en la carpeta o el almacenamiento en línea seleccionado."],
  ["Der Chrome-Speicher ist fast voll. Lade wichtige Videos herunter und lösche alte Aufnahmen in Chrome.", "Chrome storage is nearly full. Download important videos and delete old recordings from Chrome.", "Le stockage Chrome est presque plein. Téléchargez les vidéos importantes et supprimez les anciens enregistrements de Chrome.", "El almacenamiento de Chrome está casi lleno. Descarga los vídeos importantes y elimina las grabaciones antiguas de Chrome."],
  ["Der Chrome-Speicher ist voll. Lade wichtige Videos herunter und lösche alte Aufnahmen in Chrome.", "Chrome storage is full. Download important videos and delete old recordings from Chrome.", "Le stockage Chrome est plein. Téléchargez les vidéos importantes et supprimez les anciens enregistrements de Chrome.", "El almacenamiento de Chrome está lleno. Descarga los vídeos importantes y elimina las grabaciones antiguas de Chrome."],
  ["Der Chrome-Speicher ist voll. Den gespeicherten Teil findest du unter „Aufnahmen in Chrome“.", "Chrome storage is full. Find the saved part under Recordings in Chrome.", "Le stockage Chrome est plein. Retrouvez la partie enregistrée dans les enregistrements Chrome.", "El almacenamiento de Chrome está lleno. Encuentra la parte guardada en las grabaciones de Chrome."],
  ["Dein eigener Anbieter und API-Schlüssel", "Your own provider and API key", "Votre propre fournisseur et clé API", "Tu propio proveedor y clave de API"],
  ["Anbieter", "Provider", "Fournisseur", "Proveedor"],
  ["Modell", "Model", "Modèle", "Modelo"],
  ["Leer lassen für das Standardmodell.", "Leave empty for the default model.", "Laissez vide pour le modèle par défaut.", "Déjalo vacío para usar el modelo predeterminado."],
  ["API-Schlüssel", "API key", "Clé API", "Clave de API"],
  ["Schlüssel beim Anbieter erstellen", "Create a key with the provider", "Créer une clé chez le fournisseur", "Crear una clave en el proveedor"],
  ["Ollama-Adresse", "Ollama address", "Adresse Ollama", "Dirección de Ollama"],
  ["Ollama läuft auf diesem Computer und braucht keinen Schlüssel.", "Ollama runs on this computer and needs no key.", "Ollama fonctionne sur cet ordinateur et n’a pas besoin de clé.", "Ollama se ejecuta en este equipo y no necesita clave."],
  ["Schlüssel entfernen", "Remove key", "Supprimer la clé", "Quitar la clave"],
  ["Ein ChatGPT-, Claude- oder Gemini-Abo lässt sich hier nicht verwenden. Du brauchst einen API-Schlüssel des Anbieters, der Anfragen getrennt abrechnet. Der Schlüssel bleibt in diesem Chrome-Profil gespeichert und geht nur an den gewählten Anbieter.", "A ChatGPT, Claude or Gemini subscription cannot be used here. You need an API key from the provider, which bills requests separately. The key stays saved in this Chrome profile and goes only to the selected provider.", "Un abonnement ChatGPT, Claude ou Gemini ne peut pas être utilisé ici. Il vous faut une clé API du fournisseur, qui facture les demandes séparément. La clé reste enregistrée dans ce profil Chrome et n’est envoyée qu’au fournisseur choisi.", "Aquí no se puede usar una suscripción de ChatGPT, Claude o Gemini. Necesitas una clave de API del proveedor, que cobra las solicitudes por separado. La clave queda guardada en este perfil de Chrome y solo se envía al proveedor elegido."],
  ["Schlüssel entfernt.", "Key removed.", "Clé supprimée.", "Clave eliminada."],
  ["Der Schlüssel konnte nicht entfernt werden.", "The key could not be removed.", "Impossible de supprimer la clé.", "No se pudo quitar la clave."],
];
const rows = [...capture, ...editing, ...labels];
const key = value => value.replace(/\s+/g, " ").trim();
const exact = new Map(rows.map(row => [key(row[0]), row]));
const patterns = rows.filter(row => /\{\d+\}/.test(row[0])).map(row => {
  const parts = key(row[0]).split(/(\{\d+\})/);
  const slots = parts.filter(part => /^\{\d+\}$/.test(part));
  const matcher = new RegExp("^" + parts.map(part => /^\{\d+\}$/.test(part) ? "(.+?)" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("") + "$");
  return { row, slots, matcher };
});
const translatedNodes = new WeakMap();
const translatedAttributes = new WeakMap();
const documents = new Map();
const attributes = ["aria-label", "title", "placeholder", "alt", "data-tip"];
const ignored = "script,style,code,pre,.cd-assistant,.recording-card strong,.recording-card small,[data-user-title]";
const initialLanguage = typeof document !== "undefined" ? document.documentElement.lang : "de";
let locale = "de";
const storageKey = "captureDeskLanguage";

function preferredLocale(preference) {
  const requested = preference && preference !== "auto" ? preference
    : globalThis.chrome?.i18n?.getUILanguage?.() || initialLanguage || navigator.language;
  const language = requested.toLowerCase().split(/[-_]/)[0];
  return languages.includes(language) ? language : "en";
}

// The texts name Chrome. In Firefox they name Firefox, except the store's name.
const browser = typeof navigator !== "undefined" && /Firefox\//.test(navigator.userAgent) ? "Firefox" : "Chrome";
export function nameBrowser(text, name = browser) {
  return name === "Chrome" || !text ? text : text.replace(/\bChrome\b(?! Web Store)/g, name);
}
export function translateText(original, language = locale) {
  return nameBrowser(translatedText(original, language));
}
function translatedText(original, language) {
  const index = languages.indexOf(language);
  if (index < 1 || !original?.trim()) return original;
  const value = key(original);
  const row = exact.get(value);
  let translated = row?.[index];
  if (!translated) {
    for (const template of patterns) {
      const match = template.matcher.exec(value);
      if (!match || !template.row[index]) continue;
      translated = template.row[index].replace(/\{\d+\}/g, slot => match[template.slots.indexOf(slot) + 1]);
      break;
    }
  }
  if (!translated) return original;
  return original.match(/^\s*/)[0] + translated + original.match(/\s*$/)[0];
}

function translateNode(node) {
  if (!node.parentElement || node.parentElement.closest(ignored + ",textarea,input")) return;
  const previous = translatedNodes.get(node);
  const original = previous?.result === node.data ? previous.original : node.data;
  const result = translateText(original);
  if (result !== original) translatedNodes.set(node, { original, result });
  else translatedNodes.delete(node);
  if (node.data !== result) node.data = result;
}

function translateAttributes(element) {
  if (element.closest(ignored)) return;
  let previous = translatedAttributes.get(element);
  for (const attribute of attributes) {
    const current = element.getAttribute(attribute);
    if (current === null) continue;
    const saved = previous?.get(attribute);
    const original = saved?.result === current ? saved.original : current;
    const result = translateText(original);
    if (result !== original) {
      if (!previous) { previous = new Map(); translatedAttributes.set(element, previous); }
      previous.set(attribute, { original, result });
    } else previous?.delete(attribute);
    if (current !== result) element.setAttribute(attribute, result);
  }
}

function translateTree(root) {
  if (root.nodeType === Node.TEXT_NODE) { translateNode(root); return; }
  if (root.nodeType === Node.ELEMENT_NODE) translateAttributes(root);
  if (!root.ownerDocument && root.nodeType !== Node.DOCUMENT_NODE) return;
  const doc = root.ownerDocument || root;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.ELEMENT_NODE) translateAttributes(node);
    else translateNode(node);
  }
}

function applyLocale(preference) {
  locale = preferredLocale(preference);
  for (const doc of documents.keys()) {
    doc.documentElement.lang = locale;
    translateTree(doc);
  }
}

export function localizeDocument(doc = document) {
  if (documents.has(doc)) { translateTree(doc); return; }
  doc.documentElement.lang = locale;
  translateTree(doc);
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === "characterData") translateNode(record.target);
      else if (record.type === "attributes") translateAttributes(record.target);
      else record.addedNodes.forEach(translateTree);
    }
  });
  observer.observe(doc.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: attributes });
  documents.set(doc, observer);
  if (doc !== document) doc.defaultView.addEventListener("pagehide", () => { observer.disconnect(); documents.delete(doc); }, { once: true });
}

export async function enableLanguagePicker(select) {
  const stored = await chrome.storage.local.get(storageKey);
  select.value = stored[storageKey] || "auto";
  select.addEventListener("change", async () => {
    await chrome.storage.local.set({ [storageKey]: select.value });
    applyLocale(select.value);
  });
}

if (typeof document !== "undefined") {
  localizeDocument();
  globalThis.chrome?.storage?.local?.get(storageKey).then(values => applyLocale(values[storageKey])).catch(() => applyLocale("auto"));
  globalThis.chrome?.storage?.onChanged?.addListener((changes, area) => {
    if (area === "local" && changes[storageKey]) applyLocale(changes[storageKey].newValue);
  });
}
