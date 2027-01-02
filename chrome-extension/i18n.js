import capture from "./i18n-capture.js";
import editing from "./i18n-editing.js";
import transcript from "./i18n-transcript.js";
import video from "./i18n-video.js";
import messages from "./i18n-messages.js";
import studio from "./i18n-studio.js";
import sync from "./i18n-sync.js";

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
  ["API-Schlüssel", "API key", "Clé API", "Clave de API"],
  ["Schlüssel beim Anbieter erstellen", "Create a key with the provider", "Créer une clé chez le fournisseur", "Crear una clave en el proveedor"],
  ["Ollama-Adresse", "Ollama address", "Adresse Ollama", "Dirección de Ollama"],
  ["Schlüssel entfernen", "Remove key", "Supprimer la clé", "Quitar la clave"],
  ["Schlüssel entfernt.", "Key removed.", "Clé supprimée.", "Clave eliminada."],
  ["Der Schlüssel konnte nicht entfernt werden.", "The key could not be removed.", "Impossible de supprimer la clé.", "No se pudo quitar la clave."],
  ["OwnScreen-Helfer", "OwnScreen helper", "Assistant OwnScreen", "Asistente de OwnScreen"],
  ["Fasse Aufnahmen zusammen, stelle Fragen dazu und übersetze sie. Mit einem Abo, das du schon bezahlst, einem API-Schlüssel oder Ollama auf diesem Computer.", "Summarize recordings, ask questions about them and translate them. With a plan you already pay for, an API key, or Ollama on this computer.", "Résumez vos enregistrements, posez-leur des questions et traduisez-les. Avec un abonnement que vous payez déjà, une clé API ou Ollama sur cet ordinateur.", "Resume grabaciones, haz preguntas sobre ellas y tradúcelas. Con una suscripción que ya pagas, una clave de API u Ollama en este equipo."],
  ["Fasse Aufnahmen zusammen, stelle Fragen dazu und übersetze sie. Mit einem API-Schlüssel oder Ollama auf diesem Computer.", "Summarize recordings, ask questions about them and translate them. With an API key or Ollama on this computer.", "Résumez vos enregistrements, posez-leur des questions et traduisez-les. Avec une clé API ou Ollama sur cet ordinateur.", "Resume grabaciones, haz preguntas sobre ellas y tradúcelas. Con una clave de API u Ollama en este equipo."],
  ["Abonnements", "Subscriptions", "Abonnements", "Suscripciones"],
  ["Wird bei Bedarf entwickelt", "Developed on demand", "Développé sur demande", "Desarrollado bajo demanda"],
  ["Die Abo-Anbindung ist vorerst nicht verfügbar. Die Integration bringt einige Herausforderungen mit sich und verursacht laufende Kosten für die Bereitstellung.", "Subscriptions are currently unavailable. The integration has several challenges and ongoing distribution costs.", "Les abonnements sont temporairement indisponibles. L’intégration présente plusieurs défis et entraîne des frais de distribution récurrents.", "Las suscripciones no están disponibles por ahora. La integración plantea varios retos y tiene costes de distribución recurrentes."],
  ["Ein Abo nutzen, das du schon bezahlst", "Use a plan you already pay for", "Utiliser un abonnement que vous payez déjà", "Usar una suscripción que ya pagas"],
  ["Mit API-Schlüssel, pro Anfrage bezahlt", "With an API key, paid per request", "Avec une clé API, payée à la demande", "Con una clave de API, pagada por solicitud"],
  ["Kostenlos auf diesem Computer", "Free, on this computer", "Gratuit, sur cet ordinateur", "Gratis, en este equipo"],
  ["Plus oder Pro", "Plus or Pro", "Plus ou Pro", "Plus o Pro"],
  ["Aus deinem ChatGPT-Abo.", "From your ChatGPT plan.", "Depuis votre abonnement ChatGPT.", "Desde tu suscripción de ChatGPT."],
  ["ChatGPT-Abo", "ChatGPT plan", "Abonnement ChatGPT", "Suscripción de ChatGPT"],
  ["Melde dich mit deinem ChatGPT-Konto an. Dein Abo zahlt die Anfragen.", "Sign in with your ChatGPT account. Your plan pays for the requests.", "Connectez-vous avec votre compte ChatGPT. Votre abonnement paie les demandes.", "Inicia sesión con tu cuenta de ChatGPT. Tu suscripción paga las solicitudes."],
  ["Bereit. Der Assistent nutzt dein ChatGPT-Abo. Unter „App-Limits“ in ChatGPT legst du fest, wie viel davon OwnScreen nutzen darf.", "Ready. The assistant uses your ChatGPT plan. Under “App limits” in ChatGPT you set how much of it OwnScreen may use.", "Prêt. L’assistant utilise votre abonnement ChatGPT. Sous « Limites des apps » dans ChatGPT, vous fixez la part qu’OwnScreen peut utiliser.", "Listo. El asistente usa tu suscripción de ChatGPT. En «Límites de apps» de ChatGPT decides cuánto puede usar OwnScreen."],
  ["Deine Anmeldung bleibt im OwnScreen-Helfer auf diesem Computer, nie im Browser.", "Your sign-in stays in the OwnScreen helper on this computer, never in the browser.", "Votre connexion reste dans l’assistant OwnScreen sur cet ordinateur, jamais dans le navigateur.", "Tu sesión se queda en el asistente de OwnScreen en este equipo, nunca en el navegador."],
  ["Ein kleines Open-Source-Programm, das dich für OwnScreen bei ChatGPT anmeldet. Herunterladen und ausführen – OwnScreen erkennt den Helfer automatisch.", "A small open-source program that signs you in to ChatGPT for OwnScreen. Download and run it – OwnScreen detects the helper automatically.", "Un petit programme open source qui vous connecte à ChatGPT pour OwnScreen. Téléchargez-le et exécutez-le : OwnScreen détecte l’assistant automatiquement.", "Un pequeño programa de código abierto que inicia tu sesión de ChatGPT para OwnScreen. Descárgalo y ejecútalo: OwnScreen detecta el asistente automáticamente."],
  ["Mit ChatGPT fortfahren", "Continue with ChatGPT", "Continuer avec ChatGPT", "Continuar con ChatGPT"],
  ["Öffnet ChatGPT in deinem Browser. Melde dich an und erlaube OwnScreen, dein Abo zu nutzen.", "Opens ChatGPT in your browser. Sign in and allow OwnScreen to use your plan.", "Ouvre ChatGPT dans votre navigateur. Connectez-vous et autorisez OwnScreen à utiliser votre abonnement.", "Abre ChatGPT en tu navegador. Inicia sesión y permite que OwnScreen use tu suscripción."],
  ["Von ChatGPT abmelden", "Sign out of ChatGPT", "Se déconnecter de ChatGPT", "Cerrar sesión de ChatGPT"],
  ["Stattdessen die Codex CLI nutzen", "Use the Codex CLI instead", "Utiliser plutôt la Codex CLI", "Usar la Codex CLI en su lugar"],
  ["Stattdessen mit ChatGPT anmelden", "Sign in with ChatGPT instead", "Se connecter plutôt avec ChatGPT", "Iniciar sesión con ChatGPT en su lugar"],
  ["Die Anmeldung wurde abgebrochen.", "The sign-in was cancelled.", "La connexion a été annulée.", "Se canceló el inicio de sesión."],
  ["Dieses ChatGPT-Konto kann sein Abo nicht mit Apps teilen. Du brauchst Plus oder Pro.", "This ChatGPT account cannot share its plan with apps. You need Plus or Pro.", "Ce compte ChatGPT ne peut pas partager son abonnement avec des apps. Il vous faut Plus ou Pro.", "Esta cuenta de ChatGPT no puede compartir su suscripción con apps. Necesitas Plus o Pro."],
  ["Die Anmeldung hat nicht geklappt. Versuche es erneut.", "The sign-in did not work. Try again.", "La connexion a échoué. Réessayez.", "No se pudo iniciar sesión. Inténtalo de nuevo."],
  ["Der OwnScreen-Helfer ist ein kleines Programm auf deinem Computer. Für ChatGPT meldet er dich bei ChatGPT an, für Claude startet er dein eigenes Claude Code. Deine Anmeldung bleibt auf diesem Computer, OwnScreen im Browser sieht sie nie. Mit einem API-Schlüssel brauchst du keinen Helfer.", "The OwnScreen helper is a small program on your computer. For ChatGPT it signs you in to ChatGPT; for Claude it starts your own Claude Code. Your sign-in stays on this computer; OwnScreen in the browser never sees it. With an API key you don’t need the helper.", "L’assistant OwnScreen est un petit programme sur votre ordinateur. Pour ChatGPT, il vous connecte à ChatGPT ; pour Claude, il lance votre propre Claude Code. Votre connexion reste sur cet ordinateur ; OwnScreen dans le navigateur ne la voit jamais. Avec une clé API, l’assistant n’est pas nécessaire.", "El asistente de OwnScreen es un pequeño programa en tu equipo. Para ChatGPT inicia tu sesión de ChatGPT; para Claude inicia tu propio Claude Code. Tu sesión se queda en este equipo; OwnScreen en el navegador nunca la ve. Con una clave de API no necesitas el asistente."],
  ["OwnScreen-Helfer aktualisieren", "Update the OwnScreen helper", "Mettre à jour l’assistant OwnScreen", "Actualizar el asistente de OwnScreen"],
  ["Dein OwnScreen-Helfer ist zu alt für die Anmeldung mit ChatGPT. Lade den aktuellen Installer herunter und führe ihn aus – OwnScreen erkennt ihn automatisch.", "Your OwnScreen helper is too old to sign in with ChatGPT. Download and run the latest installer – OwnScreen detects it automatically.", "Votre assistant OwnScreen est trop ancien pour la connexion avec ChatGPT. Téléchargez et exécutez le dernier installateur : OwnScreen le détecte automatiquement.", "Tu asistente de OwnScreen es demasiado antiguo para iniciar sesión con ChatGPT. Descarga y ejecuta el último instalador: OwnScreen lo detecta automáticamente."],
  ["Von ChatGPT abgemeldet.", "Signed out of ChatGPT.", "Déconnecté de ChatGPT.", "Sesión de ChatGPT cerrada."],
  ["Auf diesem Computer abgemeldet. OpenAI hat das nicht bestätigt. Entferne OwnScreen bei Bedarf in ChatGPT unter „App-Limits“.", "Signed out on this computer. OpenAI did not confirm it. If needed, remove OwnScreen in ChatGPT under “App limits”.", "Déconnecté sur cet ordinateur. OpenAI ne l’a pas confirmé. Si besoin, retirez OwnScreen dans ChatGPT sous « Limites des apps ».", "Sesión cerrada en este equipo. OpenAI no lo confirmó. Si hace falta, quita OwnScreen en ChatGPT en «Límites de apps»."],
  ["Die Abmeldung hat nicht geklappt. Versuche es erneut.", "Signing out did not work. Try again.", "La déconnexion a échoué. Réessayez.", "No se pudo cerrar la sesión. Inténtalo de nuevo."],
  ["Die Modelle deines ChatGPT-Kontos konnten gerade nicht geladen werden. OwnScreen versucht es weiter. Bis dahin ist das Modell nicht geprüft.", "The models of your ChatGPT account could not be loaded just now. OwnScreen keeps trying. Until then, the model is not verified.", "Les modèles de votre compte ChatGPT n’ont pas pu être chargés pour le moment. OwnScreen réessaie. D’ici là, le modèle n’est pas vérifié.", "No se pudieron cargar ahora los modelos de tu cuenta de ChatGPT. OwnScreen lo sigue intentando. Hasta entonces, el modelo no está comprobado."],
  ["Modelle deines ChatGPT-Kontos laden", "Load your ChatGPT account’s models", "Charger les modèles de votre compte ChatGPT", "Cargar los modelos de tu cuenta de ChatGPT"],
  ["Pro oder Max · Claude Code", "Pro or Max · Claude Code", "Pro ou Max · Claude Code", "Pro o Max · Claude Code"],
  ["API-Schlüssel · viele Modelle", "API key · many models", "Clé API · nombreux modèles", "Clave de API · muchos modelos"],
  ["Kostenlos · auf diesem Computer", "Free · on this computer", "Gratuit · sur cet ordinateur", "Gratis · en este equipo"],
  ["Empfohlen", "Recommended", "Recommandé", "Recomendado"],
  ["Einrichten", "Set up", "Configurer", "Configurar"],
  ["Liest Bilder", "Reads images", "Lit les images", "Lee imágenes"],
  ["Nur Text", "Text only", "Texte uniquement", "Solo texto"],
  ["Kostenlos", "Free", "Gratuit", "Gratis"],
  ["Nicht geladen", "Not downloaded", "Non téléchargé", "No descargado"],
  ["Keine passenden Modelle.", "No matching models.", "Aucun modèle correspondant.", "No hay modelos que coincidan."],
  ["Weitere Modelle", "More models", "Autres modèles", "Más modelos"],
  ["Zum Herunterladen empfohlen", "Recommended to download", "Recommandés à télécharger", "Recomendados para descargar"],
  ["Modell suchen oder Namen eingeben", "Search models or type a name", "Rechercher un modèle ou saisir un nom", "Busca un modelo o escribe un nombre"],
  ["Aus der Codex CLI auf diesem Computer.", "From the Codex CLI on this computer.", "Depuis la Codex CLI sur cet ordinateur.", "Desde la Codex CLI de este equipo."],
  ["Claude Code nutzt immer das neueste Modell jeder Familie.", "Claude Code always uses the latest model of each family.", "Claude Code utilise toujours le modèle le plus récent de chaque famille.", "Claude Code siempre usa el modelo más reciente de cada familia."],
  ["Mit deinem Schlüssel von {0} geladen.", "Loaded from {0} with your key.", "Chargés depuis {0} avec votre clé.", "Cargados desde {0} con tu clave."],
  ["Live von OpenRouter geladen, mit aktuellen Preisen pro 1 Mio. Tokens (Eingabe / Ausgabe). Empfehlungen von OwnScreen.", "Loaded live from OpenRouter, with current prices per 1M tokens (input / output). Recommendations by OwnScreen.", "Chargés en direct depuis OpenRouter, avec les prix actuels pour 1 M de tokens (entrée / sortie). Recommandations d’OwnScreen.", "Cargados en directo desde OpenRouter, con precios actuales por 1 M de tokens (entrada / salida). Recomendaciones de OwnScreen."],
  ["Die in Ollama auf diesem Computer geladenen Modelle.", "The models downloaded in Ollama on this computer.", "Les modèles téléchargés dans Ollama sur cet ordinateur.", "Los modelos descargados en Ollama en este equipo."],
  ["Noch keinen Schlüssel?", "No key yet?", "Pas encore de clé ?", "¿Aún no tienes clave?"],
  ["Schlüssel funktioniert. Modelle von {0} geladen.", "Key works. Models loaded from {0}.", "La clé fonctionne. Modèles chargés depuis {0}.", "La clave funciona. Modelos cargados desde {0}."],
  ["Schlüssel funktioniert.", "Key works.", "La clé fonctionne.", "La clave funciona."],
  ["Der Anbieter hat den Schlüssel abgelehnt. Prüfe ihn und versuche es erneut.", "The provider rejected the key. Check it and try again.", "Le fournisseur a refusé la clé. Vérifiez-la et réessayez.", "El proveedor rechazó la clave. Compruébala y vuelve a intentarlo."],
  ["Keine Verbindung zu {0}. Prüfe deine Internetverbindung.", "Could not reach {0}. Check your internet connection.", "Impossible de joindre {0}. Vérifiez votre connexion Internet.", "No se pudo conectar con {0}. Comprueba tu conexión a internet."],
  ["Schlüssel wird geprüft…", "Checking the key…", "Vérification de la clé…", "Comprobando la clave…"],
  ["Die Modelle von {0} konnten nicht geladen werden.", "The models from {0} could not be loaded.", "Impossible de charger les modèles de {0}.", "No se pudieron cargar los modelos de {0}."],
  ["Der Schlüssel bleibt in diesem Chrome-Profil und geht nur an {0}. {0} berechnet jede Anfrage.", "The key stays in this Chrome profile and goes only to {0}. {0} charges for each request.", "La clé reste dans ce profil Chrome et n’est envoyée qu’à {0}. {0} facture chaque demande.", "La clave se queda en este perfil de Chrome y solo se envía a {0}. {0} cobra cada solicitud."],
  ["Der Schlüssel bleibt in diesem Chrome-Profil. OpenRouter leitet deine Anfrage an den Anbieter des Modells weiter und berechnet jede Anfrage.", "The key stays in this Chrome profile. OpenRouter passes your request to the model’s provider and charges for each request.", "La clé reste dans ce profil Chrome. OpenRouter transmet votre demande au fournisseur du modèle et facture chaque demande.", "La clave se queda en este perfil de Chrome. OpenRouter envía tu solicitud al proveedor del modelo y cobra cada solicitud."],
  ["ChatGPT-Abo über die Codex CLI", "ChatGPT plan via the Codex CLI", "Abonnement ChatGPT via la Codex CLI", "Suscripción de ChatGPT con la Codex CLI"],
  ["Claude-Abo über Claude Code", "Claude plan via Claude Code", "Abonnement Claude via Claude Code", "Suscripción de Claude con Claude Code"],
  ["Ollama auf diesem Computer", "Ollama on this computer", "Ollama sur cet ordinateur", "Ollama en este equipo"],
  ["Nutzt die Codex CLI, bei der du schon angemeldet bist.", "Uses the Codex CLI you are already signed in to.", "Utilise la Codex CLI à laquelle vous êtes déjà connecté.", "Usa la Codex CLI en la que ya iniciaste sesión."],
  ["Nutzt das Claude Code, bei dem du schon angemeldet bist.", "Uses the Claude Code you are already signed in to.", "Utilise le Claude Code auquel vous êtes déjà connecté.", "Usa el Claude Code en el que ya iniciaste sesión."],
  ["Kostenlos und privat: Aufnahmen verlassen diesen Computer nicht.", "Free and private: recordings never leave this computer.", "Gratuit et privé : les enregistrements ne quittent jamais cet ordinateur.", "Gratis y privado: las grabaciones nunca salen de este equipo."],
  ["Wird geprüft…", "Checking…", "Vérification…", "Comprobando…"],
  ["Schritt {0} von {1}", "Step {0} of {1}", "Étape {0} sur {1}", "Paso {0} de {1}"],
  ["Bereit", "Ready", "Prêt", "Listo"],
  ["Kopieren", "Copy", "Copier", "Copiar"],
  ["Kopiert", "Copied", "Copié", "Copiado"],
  ["Warte auf {0}…", "Waiting for {0}…", "En attente de {0}…", "Esperando a {0}…"],
  ["Warte auf den Helfer…", "Waiting for the helper…", "En attente de l’assistant…", "Esperando al asistente…"],
  ["Warte auf deine Anmeldung…", "Waiting for your sign-in…", "En attente de votre connexion…", "Esperando tu inicio de sesión…"],
  ["Warte auf den Download…", "Waiting for the download…", "En attente du téléchargement…", "Esperando la descarga…"],
  ["OwnScreen-Helfer erlauben", "Allow the OwnScreen helper", "Autoriser l’assistant OwnScreen", "Permitir el asistente de OwnScreen"],
  ["Helfer erlaubt", "Helper allowed", "Assistant autorisé", "Asistente permitido"],
  ["Chrome fragt einmal, ob OwnScreen mit einem Programm auf diesem Computer sprechen darf.", "Chrome asks once whether OwnScreen may talk to a program on this computer.", "Chrome demande une fois si OwnScreen peut communiquer avec un programme sur cet ordinateur.", "Chrome pregunta una vez si OwnScreen puede comunicarse con un programa de este equipo."],
  ["Erlauben", "Allow", "Autoriser", "Permitir"],
  ["OwnScreen-Helfer installieren", "Install the OwnScreen helper", "Installer l’assistant OwnScreen", "Instalar el asistente de OwnScreen"],
  ["Ein kleines Open-Source-Programm, das {0} für OwnScreen startet. Herunterladen und ausführen – OwnScreen erkennt den Helfer automatisch.", "A small open-source program that starts {0} for OwnScreen. Download and run it – OwnScreen detects the helper automatically.", "Un petit programme open source qui lance {0} pour OwnScreen. Téléchargez-le et exécutez-le : OwnScreen détecte l’assistant automatiquement.", "Un pequeño programa de código abierto que inicia {0} para OwnScreen. Descárgalo y ejecútalo: OwnScreen detecta el asistente automáticamente."],
  ["OwnScreen-Helfer herunterladen", "Download the OwnScreen helper", "Télécharger l’assistant OwnScreen", "Descargar el asistente de OwnScreen"],
  ["Der OwnScreen-Helfer antwortet nicht", "The OwnScreen helper did not respond", "L’assistant OwnScreen n’a pas répondu", "El asistente de OwnScreen no respondió"],
  ["Lade den OwnScreen-Helfer herunter und führe ihn aus. Wenn die Installation fertig ist, warte hier. OwnScreen prüft automatisch weiter.", "Download and run the OwnScreen helper. Once the installation finishes, wait here. OwnScreen keeps checking automatically.", "Téléchargez et exécutez l’assistant OwnScreen. Une fois l’installation terminée, attendez ici. OwnScreen poursuit la vérification automatiquement.", "Descarga y ejecuta el asistente de OwnScreen. Cuando termine la instalación, espera aquí. OwnScreen seguirá comprobándolo automáticamente."],
  ["{0} installieren", "Install {0}", "Installer {0}", "Instalar {0}"],
  ["OwnScreen nutzt dein eigenes {0}, wie jede andere App auf deinem Computer. Füge das im Terminal ein:", "OwnScreen uses your own {0}, like any other app on your computer. Paste this into Terminal:", "OwnScreen utilise votre propre {0}, comme toute autre application de votre ordinateur. Collez ceci dans le terminal :", "OwnScreen usa tu propio {0}, como cualquier otra app de tu equipo. Pega esto en la terminal:"],
  ["Bei {0} anmelden", "Sign in to {0}", "Se connecter à {0}", "Iniciar sesión en {0}"],
  ["Bei {0} angemeldet", "Signed in to {0}", "Connecté à {0}", "Sesión iniciada en {0}"],
  ["Öffnet deinen Browser. Melde dich mit deinem Konto für {0} an.", "Opens your browser. Sign in with your {0} account.", "Ouvre votre navigateur. Connectez-vous avec votre compte {0}.", "Abre tu navegador. Inicia sesión con tu cuenta de {0}."],
  ["Ollama installieren und öffnen", "Install and open Ollama", "Installer et ouvrir Ollama", "Instalar y abrir Ollama"],
  ["Ollama läuft", "Ollama is running", "Ollama est lancé", "Ollama está en ejecución"],
  ["Lade Ollama von ollama.com und öffne es. OwnScreen findet es unter der Adresse unten.", "Download Ollama from ollama.com and open it. OwnScreen finds it at the address below.", "Téléchargez Ollama sur ollama.com et ouvrez-le. OwnScreen le trouve à l’adresse ci-dessous.", "Descarga Ollama desde ollama.com y ábrelo. OwnScreen lo encuentra en la dirección de abajo."],
  ["Ollama herunterladen", "Download Ollama", "Télécharger Ollama", "Descargar Ollama"],
  ["Ollama lässt OwnScreen nicht zu", "Ollama does not allow OwnScreen", "Ollama n’autorise pas OwnScreen", "Ollama no permite OwnScreen"],
  ["Starte Ollama neu. Hast du OLLAMA_ORIGINS selbst gesetzt, ergänze dort die Adresse dieser Erweiterung.", "Restart Ollama. If you set OLLAMA_ORIGINS yourself, add this extension’s address there.", "Redémarrez Ollama. Si vous avez défini OLLAMA_ORIGINS vous-même, ajoutez-y l’adresse de cette extension.", "Reinicia Ollama. Si configuraste OLLAMA_ORIGINS tú mismo, añade allí la dirección de esta extensión."],
  ["Ein Modell herunterladen", "Download a model", "Télécharger un modèle", "Descargar un modelo"],
  ["Modell geladen", "Model downloaded", "Modèle téléchargé", "Modelo descargado"],
  ["Füge das im Terminal ein. Das gewählte Modell wird einmal heruntergeladen:", "Paste this into Terminal. The chosen model is downloaded once:", "Collez ceci dans le terminal. Le modèle choisi est téléchargé une fois :", "Pega esto en la terminal. El modelo elegido se descarga una vez:"],
  ["Bereit. Der Assistent nutzt dein ChatGPT-Abo, das zählt zu dessen Kontingent.", "Ready. The assistant uses your ChatGPT plan, and usage counts toward it.", "Prêt. L’assistant utilise votre abonnement ChatGPT, l’utilisation compte dans son quota.", "Listo. El asistente usa tu suscripción de ChatGPT y el uso cuenta para ella."],
  ["Bereit. Der Assistent nutzt dein Claude-Abo, das zählt zu dessen Kontingent.", "Ready. The assistant uses your Claude plan, and usage counts toward it.", "Prêt. L’assistant utilise votre abonnement Claude, l’utilisation compte dans son quota.", "Listo. El asistente usa tu suscripción de Claude y el uso cuenta para ella."],
  ["Bereit. Der Assistent läuft mit Ollama auf diesem Computer.", "Ready. The assistant runs with Ollama on this computer.", "Prêt. L’assistant fonctionne avec Ollama sur cet ordinateur.", "Listo. El asistente funciona con Ollama en este equipo."],
  ["Nutzung", "Usage", "Utilisation", "Uso"],
  ["Deine Anmeldung bleibt in {0} auf diesem Computer. OwnScreen sieht sie nie.", "Your sign-in stays in {0} on this computer. OwnScreen never sees it.", "Votre connexion reste dans {0} sur cet ordinateur. OwnScreen ne la voit jamais.", "Tu sesión se queda en {0} en este equipo. OwnScreen nunca la ve."],
  ["Nichts wird ins Internet gesendet.", "Nothing is sent to the internet.", "Rien n’est envoyé sur Internet.", "No se envía nada a internet."],
  ["Prüft sich alle paar Sekunden selbst.", "Checks itself every few seconds.", "Se vérifie toutes les quelques secondes.", "Se comprueba solo cada pocos segundos."],
  ["Hängst du fest? Anleitung für ChatGPT, Claude oder Gemini kopieren", "Stuck? Copy instructions for ChatGPT, Claude or Gemini", "Bloqué ? Copier des instructions pour ChatGPT, Claude ou Gemini", "¿Atascado? Copiar instrucciones para ChatGPT, Claude o Gemini"],
  ["Was der Helfer macht und speichert", "What the helper does and stores", "Ce que fait et enregistre l’assistant", "Qué hace y guarda el asistente"],
  ["Anleitung kopiert. Füge sie in ChatGPT, Claude oder Gemini ein.", "Instructions copied. Paste them into ChatGPT, Claude or Gemini.", "Instructions copiées. Collez-les dans ChatGPT, Claude ou Gemini.", "Instrucciones copiadas. Pégalas en ChatGPT, Claude o Gemini."],
  ["Kopieren hat nicht geklappt. Markiere den Text und kopiere ihn selbst.", "Copying did not work. Select the text and copy it yourself.", "La copie a échoué. Sélectionnez le texte et copiez-le vous-même.", "No se pudo copiar. Selecciona el texto y cópialo tú mismo."],
  ["Nutze eine Ollama-Adresse auf diesem Computer, zum Beispiel http://127.0.0.1:11434.", "Use an Ollama address on this computer, for example http://127.0.0.1:11434.", "Utilisez une adresse Ollama sur cet ordinateur, par exemple http://127.0.0.1:11434.", "Usa una dirección de Ollama en este equipo, por ejemplo http://127.0.0.1:11434."],
  ["Schnell und gut für Zusammenfassungen und Fragen.", "Fast and good for summaries and questions.", "Rapide et efficace pour les résumés et les questions.", "Rápido y bueno para resúmenes y preguntas."],
  ["Ausgewogen. Gut für Zusammenfassungen, Fragen und Screenshots.", "Balanced. Good for summaries, questions and screenshots.", "Équilibré. Efficace pour les résumés, les questions et les captures d’écran.", "Equilibrado. Bueno para resúmenes, preguntas y capturas de pantalla."],
  ["Günstig und zuverlässig für Zusammenfassungen.", "Low cost and reliable for summaries.", "Peu coûteux et fiable pour les résumés.", "Económico y fiable para resúmenes."],
  ["Schnell und günstig. Gut für Zusammenfassungen.", "Fast and low cost. Good for summaries.", "Rapide et peu coûteux. Efficace pour les résumés.", "Rápido y económico. Bueno para resúmenes."],
  ["Schnell, günstig und gut bei Screenshots.", "Fast, low cost and good with screenshots.", "Rapide, peu coûteux et efficace avec les captures d’écran.", "Rápido, económico y bueno con capturas de pantalla."],
  ["Zuverlässige Antworten im Format, das OwnScreen braucht.", "Reliable answers in the format OwnScreen needs.", "Des réponses fiables au format dont OwnScreen a besoin.", "Respuestas fiables en el formato que necesita OwnScreen."],
  ["Bestes Preis-Leistungs-Verhältnis für Zusammenfassungen und Screenshots.", "Best value for summaries and screenshots.", "Meilleur rapport qualité-prix pour les résumés et les captures d’écran.", "La mejor relación calidad-precio para resúmenes y capturas de pantalla."],
  ["Sorgfältige, gut gegliederte Zusammenfassungen.", "Careful, well-structured summaries.", "Des résumés soignés et bien structurés.", "Resúmenes cuidadosos y bien estructurados."],
  ["Schreibt gut. Immer das neueste Kimi, ohne Denkmodus schnell und günstig.", "Writes well. Always the newest Kimi, fast and cheap without thinking.", "Écrit bien. Toujours le Kimi le plus récent, rapide et économique sans réflexion.", "Escribe bien. Siempre el Kimi más reciente, rápido y barato sin razonamiento."],
  ["Am günstigsten, auch für lange Transkripte.", "Cheapest, also for long transcripts.", "Le moins cher, même pour les longues transcriptions.", "El más barato, también para transcripciones largas."],
  ["Liest Screenshots und läuft auf den meisten Laptops.", "Reads screenshots and runs on most laptops.", "Lit les captures d’écran et fonctionne sur la plupart des ordinateurs portables.", "Lee capturas de pantalla y funciona en la mayoría de los portátiles."],
  ["Bessere Zusammenfassungen. Braucht etwa 16 GB Arbeitsspeicher.", "Better summaries. Needs about 16 GB of memory.", "De meilleurs résumés. Nécessite environ 16 Go de mémoire.", "Mejores resúmenes. Necesita unos 16 GB de memoria."],
  ["Am leistungsfähigsten. Langsamer, verbraucht mehr von deinem Abo.", "Most capable. Slower, uses more of your plan.", "Le plus performant. Plus lent, consomme davantage de votre abonnement.", "El más capaz. Más lento, usa más de tu suscripción."],
  ["Am schnellsten. Gut für kurze Texte.", "Fastest. Good for short texts.", "Le plus rapide. Efficace pour les textes courts.", "El más rápido. Bueno para textos cortos."],
  ["Beschreibe kurz, was passiert ist. Das Diagnose-Log wird automatisch bereinigt und enthält keine API-Schlüssel, Passwörter, Transkripte oder Aufnahmen.", "Briefly describe what happened. The diagnostic log is automatically sanitized and contains no API keys, passwords, transcripts, or recordings.", "Décrivez brièvement ce qui s’est passé. Le journal de diagnostic est nettoyé automatiquement et ne contient aucune clé API, aucun mot de passe, aucune transcription ni aucun enregistrement.", "Describe brevemente qué ocurrió. El registro de diagnóstico se limpia automáticamente y no contiene claves de API, contraseñas, transcripciones ni grabaciones."],
  ["Was ist passiert?", "What happened?", "Que s’est-il passé ?", "¿Qué ocurrió?"],
  ["Was hast du versucht und welche Fehlermeldung kam?", "What were you trying to do, and what error appeared?", "Qu’essayiez-vous de faire et quel message d’erreur s’est affiché ?", "¿Qué intentabas hacer y qué mensaje de error apareció?"],
  ["Schritte zum Nachstellen (optional)", "Steps to reproduce (optional)", "Étapes pour reproduire (facultatif)", "Pasos para reproducir (opcional)"],
  ["1. Aufnahme gestartet\n2. …", "1. Started a recording\n2. …", "1. Enregistrement démarré\n2. …", "1. Grabación iniciada\n2. …"],
  ["Diagnose-Log beifügen", "Include diagnostic log", "Joindre le journal de diagnostic", "Incluir registro de diagnóstico"],
  ["Keine API-Schlüssel, Tokens, Transkripte oder E-Mail-Adressen enthalten.", "Contains no API keys, tokens, transcripts, or email addresses.", "Ne contient aucune clé API, aucun jeton, aucune transcription ni adresse e-mail.", "No contiene claves de API, tokens, transcripciones ni correos electrónicos."],
  ["Diagnose-Log anzeigen", "Show diagnostic log", "Afficher le journal de diagnostic", "Mostrar registro de diagnóstico"],
  ["OwnScreen Diagnose-Log", "OwnScreen diagnostic log", "Journal de diagnostic OwnScreen", "Registro de diagnóstico de OwnScreen"],
  ["Browser / OS", "Browser / OS", "Navigateur / OS", "Navegador / SO"],
  ["Zeitpunkt", "Time", "Heure", "Hora"],
  ["Letzte Ereignisse", "Recent events", "Événements récents", "Eventos recientes"],
  ["Keine gespeicherten Fehler oder Warnungen.", "No saved errors or warnings.", "Aucune erreur ni aucun avertissement enregistré.", "No hay errores ni advertencias guardados."],
  ["ältere Einträge weggelassen", "older entries left out", "entrées plus anciennes omises", "entradas más antiguas omitidas"],
  ["Log leeren", "Clear log", "Vider le journal", "Vaciar registro"],
  ["Diagnose-Log geleert.", "Diagnostic log cleared.", "Journal de diagnostic vidé.", "Registro de diagnóstico vaciado."],
  ["E-Mail öffnen", "Open email", "Ouvrir l’e-mail", "Abrir correo"],
  ["Log-Datei herunterladen", "Download log file", "Télécharger le fichier journal", "Descargar archivo de registro"],
  ["Auf GitHub melden", "Report on GitHub", "Signaler sur GitHub", "Informar en GitHub"],
  ["Bericht kopieren", "Copy report", "Copier le rapport", "Copiar informe"],
  ["E-Mail-Programm geöffnet. Bei langen Logs kannst du die heruntergeladene Datei anhängen.", "Email app opened. For long logs, you can attach the downloaded file.", "Application de messagerie ouverte. Pour les journaux longs, vous pouvez joindre le fichier téléchargé.", "Aplicación de correo abierta. Para registros largos, puedes adjuntar el archivo descargado."],
  ["Log-Datei „ownscreen-diagnostics.txt“ heruntergeladen.", "Downloaded log file “ownscreen-diagnostics.txt”.", "Fichier journal « ownscreen-diagnostics.txt » téléchargé.", "Archivo de registro «ownscreen-diagnostics.txt» descargado."],
  ["Fehlerbericht und Diagnose-Log kopiert.", "Bug report and diagnostic log copied.", "Rapport d’erreur et journal de diagnostic copiés.", "Informe de error y registro de diagnóstico copiados."],
  ["Kopieren hat nicht geklappt. Lade stattdessen die Log-Datei herunter.", "Copying failed. Download the log file instead.", "La copie a échoué. Téléchargez plutôt le fichier journal.", "No se pudo copiar. Descarga el archivo de registro en su lugar."],
  ["Bitte beschreibe kurz, was passiert ist.", "Please briefly describe what happened.", "Veuillez décrire brièvement ce qui s’est passé.", "Describe brevemente qué ocurrió."],
];
const rows = [...capture, ...editing, ...transcript, ...labels, ...video, ...messages, ...studio, ...sync];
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
// User content is shown as written: mark it with translate="no" (see untranslated) or data-user-title.
const ignored = "script,style,code,pre,.cd-assistant,.recording-card strong,.recording-card small,[data-user-title],[translate=no]";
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
// A transcript, name, folder or AI answer: never translated, so it reads and searches as written.
export function untranslated(text, tag = "span", doc = document) {
  const node = doc.createElement(tag);
  node.textContent = text;
  node.setAttribute("translate", "no");
  return node;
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

if (typeof document !== "undefined") localizeDocument();
// Settles once the saved language is applied, for code that hands it on (e.g. to frames).
export const languageReady = (typeof document !== "undefined" && globalThis.chrome?.storage?.local?.get(storageKey)
  .then(values => applyLocale(values[storageKey])).catch(() => applyLocale("auto"))) || Promise.resolve();
if (typeof document !== "undefined") {
  globalThis.chrome?.storage?.onChanged?.addListener((changes, area) => {
    if (area === "local" && changes[storageKey]) applyLocale(changes[storageKey].newValue);
  });
}
