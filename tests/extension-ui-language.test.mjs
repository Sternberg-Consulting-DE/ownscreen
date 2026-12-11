import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const { translateText } = await import("../chrome-extension/i18n.js");
const { editorMarkup, saveBarMarkup, tools } = await import("../chrome-extension/video-editor-ui.js");

// Words that read the same in a language, so an unchanged text is still correct there.
const same = {
  en: new Set(["Text", "Format", "Position", "Zoom", "Karaoke", "Minimal", "Normal", "System", "Arial", "Georgia", "Verdana", "Monospace"]),
  fr: new Set(["Format", "Position", "Zoom", "Karaoke", "Minimal", "Normal", "Arial", "Georgia", "Verdana", "Monospace"]),
  es: new Set(["Zoom", "Karaoke", "Normal", "Arial", "Georgia", "Verdana", "Monospace"]),
};

// Every text and accessible name the video editor renders, in the German source.
function editorTexts() {
  const html = editorMarkup() + saveBarMarkup();
  const texts = new Set();
  for (const [, text] of html.matchAll(/>([^<>]+)</g)) if (/\p{L}{2}/u.test(text)) texts.add(text.trim());
  for (const [, text] of html.matchAll(/(?:aria-label|placeholder|title)="([^"]+)"/g)) texts.add(text);
  return [...texts];
}

test("every video editor label follows the interface language", () => {
  const missing = [];
  for (const text of editorTexts()) for (const language of ["en", "fr", "es"])
    if (translateText(text, language) === text && !same[language].has(text)) missing.push(`${text} (${language})`);
  assert.deepEqual(missing, []);
});

test("the video editor tool rail reads English in English and German in German", () => {
  const labels = tools.map(([, label]) => label);
  assert.deepEqual(labels, ["Kürzen", "Zuschneiden", "Ton", "Text", "Untertitel", "Markieren", "Transkript", "KI", "Exportieren"]);
  assert.deepEqual(labels.map(label => translateText(label, "de")), labels);
  assert.deepEqual(labels.map(label => translateText(label, "en")),
    ["Trim", "Crop", "Audio", "Text", "Subtitles", "Highlight", "Transcript", "AI", "Export"]);
  assert.equal(translateText("Übergänge", "en"), "Transitions");
});

test("Trim and Crop have different names in every language", () => {
  for (const language of ["de", "en", "fr", "es"])
    assert.notEqual(translateText("Kürzen", language), translateText("Zuschneiden", language), language);
  assert.equal(translateText("Kürzen", "es"), "Acortar");
  assert.equal(translateText("Zuschneiden", "es"), "Recortar");
});

test("labels the video editor and sharing panel build in code follow the interface language", () => {
  for (const text of ["Originalaufnahme", "Markierungen", "Kapitel", "Untertitel", "Einladen", "1 Person einladen", "3 Personen einladen",
    "Sprechpause", "Diese Frage lässt sich aus der Quelle nicht belegen."])
    for (const language of ["en", "fr", "es"]) assert.notEqual(translateText(text, language), text, `${text} (${language})`);
  assert.equal(translateText("3 Personen einladen", "en"), "Invite 3 people");
});


test("video editor messages follow the interface language", () => {
  const messages = [
    "Warte, bis die Untertitel fertig sind.", "Ton wird transkribiert …", "Untertitel werden übersetzt …",
    "Vorlage „Kunde“ gespeichert.", "Kürzen · 0:04.1", "Speichern · 40 %", "Kopie wird in OneDrive gespeichert …",
    "Bereich bei 3.2 s verloren. Wähle einen kürzeren Abschnitt oder einen deutlicheren Bereich.",
    "Schnitt 0:01.0–0:02.0 zurücknehmen", "Wähle eine Audiodatei bis 40 MB.", "Keine KI-Änderungsvorschläge.",
  ];
  for (const text of messages) for (const language of ["en", "fr", "es"])
    assert.notEqual(translateText(text, language), text, `${text} (${language})`);
  assert.equal(translateText("Vorlage „Kunde“ gespeichert.", "en"), "Template “Kunde” saved.");
});

test("no extension style sheet writes visible words with CSS content", async () => {
  for (const file of ["editor.css", "library.css", "options.css", "controls.css", "floatingbar.css", "welcome.css", "feedback.css"]) {
    const css = await readFile(new URL(`../chrome-extension/${file}`, import.meta.url), "utf8");
    assert.ok(!/content:\s*["'][^"']*\p{L}{3}/u.test(css), `${file} writes words with CSS content`);
  }
  assert.notEqual(translateText("Bild zum Öffnen ablegen", "en"), "Bild zum Öffnen ablegen");
});

test("the web recorder and German texts call the product OwnScreen", async () => {
  const html = await readFile(new URL("../companion/web/index.html", import.meta.url), "utf8");
  assert.match(html, /<title>OwnScreen<\/title>/);
  assert.match(html, /<h1[^>]*>OwnScreen<\/h1>/);
  assert.doesNotMatch(html, /Screen Recorder/);
  const editing = await readFile(new URL("../chrome-extension/i18n-editing.js", import.meta.url), "utf8");
  assert.doesNotMatch(editing, /Screen Recorder/);
});
