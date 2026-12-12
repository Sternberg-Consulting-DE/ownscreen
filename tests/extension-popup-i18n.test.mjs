import test from "node:test";
import assert from "node:assert/strict";

const { translateText } = await import("../chrome-extension/i18n.js");

// Strings added for the browser recordings list and the pinned start blocker (package A: popup).
const popupStrings = [
  "Aufnahmen filtern", "Alle", "Heute", "Gestern", "Gerade eben", "vor 5 Min.", "Nur im Browser", "Im Ordner", "Geteilt", "Online gespeichert",
  "Herunterladen", "Keine passenden Aufnahmen.", "Quelle auswählen",
  "Melde dich an, damit die Aufnahme dort gespeichert wird.", "Stattdessen im Browser speichern",
  "Schreibzugriff auf „Kundenvideos“ fehlt",
  "Chrome muss das Schreiben in diesen Ordner erneut erlauben. Erlaube es einmal oder speichere stattdessen im Browser.",
  "Beenden", "Steuerleiste anzeigen", "Steuerleiste ausblenden", "Aufnahme verwerfen", "Aufnahme verwerfen?", "Aufnahme wirklich verwerfen?", "Aufnahme verworfen.", "Während der Aufnahme",
  "Kamera ist im Video zu sehen", "Kamera ist ausgeblendet", "Kamera vor dem Start einschalten", "Diese Aufnahme läuft ohne Kamera.", "Feedback geben",
];

test("new popup strings are translated into English, French and Spanish", () => {
  for (const text of popupStrings) for (const language of ["en", "fr", "es"])
    assert.notEqual(translateText(text, language), text, `${text} (${language})`);
  assert.equal(translateText("vor 5 Min.", "en"), "5 min ago");
  assert.equal(translateText("Schreibzugriff auf „Kundenvideos“ fehlt", "en"), "No write access to “Kundenvideos”");
});

test("Firefox users see their own browser named instead of Chrome", async () => {
  const { nameBrowser } = await import("../chrome-extension/i18n.js");
  assert.equal(nameBrowser("Chrome-Freigabe öffnen", "Firefox"), "Firefox-Freigabe öffnen");
  assert.equal(nameBrowser("Reopen Chrome sharing to try again.", "Firefox"), "Reopen Firefox sharing to try again.");
  assert.equal(nameBrowser("Im Chrome Web Store bewerten", "Firefox"), "Im Chrome Web Store bewerten");
  assert.equal(nameBrowser("Öffne chrome://extensions", "Firefox"), "Öffne chrome://extensions");
  assert.equal(nameBrowser("Chrome-Freigabe öffnen", "Chrome"), "Chrome-Freigabe öffnen");
});
