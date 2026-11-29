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
  ["Der API-Schlüssel bleibt in diesem Chrome-Profil gespeichert und geht nur an den gewählten Anbieter.", "The API key stays saved in this Chrome profile and goes only to the selected provider.", "La clé API reste enregistrée dans ce profil Chrome et n’est envoyée qu’au fournisseur choisi.", "La clave de API queda guardada en este perfil de Chrome y solo se envía al proveedor elegido."],
  ["Schlüssel entfernt.", "Key removed.", "Clé supprimée.", "Clave eliminada."],
  ["Der Schlüssel konnte nicht entfernt werden.", "The key could not be removed.", "Impossible de supprimer la clé.", "No se pudo quitar la clave."],
  ["OwnScreen-Helfer", "OwnScreen helper", "Assistant OwnScreen", "Asistente de OwnScreen"],
  ["ChatGPT, Claude und Gemini lassen ihr Abo nicht direkt in fremden Apps nutzen. Der OwnScreen-Helfer ist ein kleines Programm auf deinem Computer. Er meldet dich über den offiziellen Weg bei ChatGPT an oder nutzt dein bereits angemeldetes Claude Code bzw. Gemini CLI. Deine Anmeldung bleibt auf deinem Computer, OwnScreen sieht sie nie.", "ChatGPT, Claude and Gemini don’t let other apps use their plans directly. The OwnScreen helper is a small program on your computer. It signs you in to ChatGPT the official way, or uses the Claude Code or Gemini CLI you already signed in to. Your sign-in stays on your computer; OwnScreen never sees it.", "ChatGPT, Claude et Gemini ne permettent pas aux autres applications d’utiliser directement leur abonnement. L’assistant OwnScreen est un petit programme sur votre ordinateur. Il vous connecte à ChatGPT par la voie officielle, ou utilise le Claude Code ou Gemini CLI auquel vous êtes déjà connecté. Votre connexion reste sur votre ordinateur ; OwnScreen ne la voit jamais.", "ChatGPT, Claude y Gemini no permiten que otras apps usen su suscripción directamente. El asistente de OwnScreen es un pequeño programa en tu equipo. Inicia sesión en ChatGPT por la vía oficial o usa el Claude Code o Gemini CLI en el que ya iniciaste sesión. Tu sesión se queda en tu equipo; OwnScreen nunca la ve."],
  ["Mit einem API-Schlüssel brauchst du keinen Helfer. Wähle dazu oben einen Anbieter mit „API“.", "With an API key you don’t need the helper. Choose a provider with “API” above.", "Avec une clé API, l’assistant n’est pas nécessaire. Choisissez ci-dessus un fournisseur avec « API ».", "Con una clave de API no necesitas el asistente. Elige arriba un proveedor con “API”."],
  ["Öffne das Terminal (Mac: „Terminal“, Windows: „PowerShell“), füge diesen Befehl ein und drücke die Eingabetaste:", "Open the terminal (Mac: “Terminal”, Windows: “PowerShell”), paste this command and press Enter:", "Ouvrez le terminal (Mac : « Terminal », Windows : « PowerShell »), collez cette commande et appuyez sur Entrée :", "Abre la terminal (Mac: “Terminal”, Windows: “PowerShell”), pega este comando y pulsa Intro:"],
  ["Befehl kopieren", "Copy command", "Copier la commande", "Copiar comando"],
  ["Befehl kopiert.", "Command copied.", "Commande copiée.", "Comando copiado."],
  ["Was der Helfer macht und speichert", "What the helper does and stores", "Ce que fait et enregistre l’assistant", "Qué hace y guarda el asistente"],
  ["Anleitung für deinen KI-Assistenten kopieren", "Copy instructions for your AI assistant", "Copier les instructions pour votre assistant IA", "Copiar instrucciones para tu asistente de IA"],
  ["Füge sie in ChatGPT, Claude oder Gemini ein. Der Assistent führt dich Schritt für Schritt durch die Einrichtung.", "Paste them into ChatGPT, Claude or Gemini. The assistant walks you through the setup step by step.", "Collez-les dans ChatGPT, Claude ou Gemini. L’assistant vous guide pas à pas dans la configuration.", "Pégalas en ChatGPT, Claude o Gemini. El asistente te guía paso a paso por la configuración."],
  ["Anleitung kopiert. Füge sie in ChatGPT, Claude oder Gemini ein.", "Instructions copied. Paste them into ChatGPT, Claude or Gemini.", "Instructions copiées. Collez-les dans ChatGPT, Claude ou Gemini.", "Instrucciones copiadas. Pégalas en ChatGPT, Claude o Gemini."],
  ["Kopieren hat nicht geklappt. Markiere den Text und kopiere ihn selbst.", "Copying did not work. Select the text and copy it yourself.", "La copie a échoué. Sélectionnez le texte et copiez-le vous-même.", "No se pudo copiar. Selecciona el texto y cópialo tú."],
  ["Helfer erlauben", "Allow helper", "Autoriser l’assistant", "Permitir el asistente"],
  ["Mit ChatGPT anmelden", "Sign in with ChatGPT", "Se connecter avec ChatGPT", "Iniciar sesión con ChatGPT"],
  ["Bei ChatGPT abmelden", "Sign out of ChatGPT", "Se déconnecter de ChatGPT", "Cerrar sesión en ChatGPT"],
  ["Erneut prüfen", "Check again", "Vérifier à nouveau", "Comprobar de nuevo"],
  ["ChatGPT-Abo wird verwendet ·", "Using ChatGPT plan ·", "Abonnement ChatGPT utilisé ·", "Usando la suscripción de ChatGPT ·"],
  ["Nutzung verwalten", "Manage usage", "Gérer l’utilisation", "Gestionar el uso"],
  ["OwnScreen-Helfer installieren", "Install the OwnScreen helper", "Installer l’assistant OwnScreen", "Instalar el asistente de OwnScreen"],
  ["Installiere", "Install", "Installez", "Instala"],
  ["22 oder neuer.", "22 or later.", "22 ou plus récent.", "22 o posterior."],
  ["Klicke danach auf „Erneut prüfen“.", "Then click “Check again”.", "Cliquez ensuite sur « Vérifier à nouveau ».", "Después haz clic en “Comprobar de nuevo”."],
  ["Helfer wird geprüft…", "Checking the helper…", "Vérification de l’assistant…", "Comprobando el asistente…"],
  ["Erlaube OwnScreen, den Helfer auf diesem Computer zu verwenden.", "Allow OwnScreen to use the helper on this computer.", "Autorisez OwnScreen à utiliser l’assistant sur cet ordinateur.", "Permite que OwnScreen use el asistente en este equipo."],
  ["Der OwnScreen-Helfer ist auf diesem Computer noch nicht installiert.", "The OwnScreen helper is not installed on this computer yet.", "L’assistant OwnScreen n’est pas encore installé sur cet ordinateur.", "El asistente de OwnScreen aún no está instalado en este equipo."],
  ["Der Helfer hat nicht geantwortet. Prüfe die Installation und versuche es erneut.", "The helper did not respond. Check the installation and try again.", "L’assistant n’a pas répondu. Vérifiez l’installation et réessayez.", "El asistente no respondió. Comprueba la instalación e inténtalo de nuevo."],
  ["Mit deinem ChatGPT-Abo angemeldet.", "Signed in with your ChatGPT plan.", "Connecté avec votre abonnement ChatGPT.", "Sesión iniciada con tu suscripción de ChatGPT."],
  ["Melde dich mit deinem ChatGPT-Konto an (Plus oder Pro).", "Sign in with your ChatGPT account (Plus or Pro).", "Connectez-vous avec votre compte ChatGPT (Plus ou Pro).", "Inicia sesión con tu cuenta de ChatGPT (Plus o Pro)."],
  ["{0} {1} gefunden. Falls nötig, melde dich einmal im Terminal mit „{2}“ an.", "{0} {1} found. If needed, sign in once in a terminal with “{2}”.", "{0} {1} trouvé. Si nécessaire, connectez-vous une fois dans un terminal avec « {2} ».", "Se encontró {0} {1}. Si hace falta, inicia sesión una vez en una terminal con “{2}”."],
  ["{0} wurde nicht gefunden. Installiere es und melde dich im Terminal mit „{1}“ an.", "{0} was not found. Install it and sign in in a terminal with “{1}”.", "{0} est introuvable. Installez-le et connectez-vous dans un terminal avec « {1} ».", "No se encontró {0}. Instálalo e inicia sesión en una terminal con “{1}”."],
  ["Melde dich im geöffneten Browser-Tab bei ChatGPT an.", "Sign in to ChatGPT in the browser tab that opened.", "Connectez-vous à ChatGPT dans l’onglet qui s’est ouvert.", "Inicia sesión en ChatGPT en la pestaña que se abrió."],
  ["Die Anmeldung wurde abgebrochen.", "Sign-in was cancelled.", "La connexion a été annulée.", "Se canceló el inicio de sesión."],
  ["Dieses ChatGPT-Konto kann sein Abo nicht mit Apps teilen.", "This ChatGPT account cannot share its plan with apps.", "Ce compte ChatGPT ne peut pas partager son abonnement avec des applications.", "Esta cuenta de ChatGPT no puede compartir su suscripción con aplicaciones."],
  ["Die Anmeldung bei ChatGPT hat nicht geklappt.", "Signing in to ChatGPT did not work.", "La connexion à ChatGPT a échoué.", "No se pudo iniciar sesión en ChatGPT."],
  ["Bei ChatGPT abgemeldet.", "Signed out of ChatGPT.", "Déconnecté de ChatGPT.", "Sesión de ChatGPT cerrada."],
  ["Die Abmeldung hat nicht geklappt.", "Signing out did not work.", "La déconnexion a échoué.", "No se pudo cerrar la sesión."],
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
