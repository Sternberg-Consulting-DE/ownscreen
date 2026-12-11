import { aiSetupFor, loadAISettings } from './ai-settings.js';
import { aiHostPermission, runBrowserAI, unsupportedAnswer, usesHelper } from './ai-providers.js';
import { hasAIDataConsent, requestAIAccess } from './ai-access.js';
import { requestHelperPermission } from './ai-helper.js';
import { mergeRanges } from './video-timeline.js';
import { clock } from './video-trimmer.js';
import { untranslated } from './i18n.js';

export async function askVideoAI(getSource, { signal, ...request }) {
  const settings = await loadAISettings();
  if (!settings.configured) throw new Error('Richte zuerst einen KI-Anbieter in den Einstellungen ein.');
  const config = aiSetupFor(settings, settings.provider);
  const data = config.provider !== 'ollama';
  const helper = usesHelper(config.provider);
  if ((helper && !await requestHelperPermission()) || !await requestAIAccess(helper ? null : aiHostPermission(config), { data }) ||
    !await hasAIDataConsent(data)) throw new Error('Der Zugriff auf den KI-Anbieter wurde nicht erlaubt.');
  signal.throwIfAborted();
  return runBrowserAI(config, getSource(), { language: 'de', ...request, signal });
}

const prompts = [
  ['videoAICuts', 'Finde kurze Füllwörter oder entbehrliche Wiederholungen. Schlage nur Schnitte vor, die höchstens einen kurzen Satz entfernen.', true],
  ['videoAIPrivate', 'Finde vertrauliche Inhalte in der Sprache. Schlage Zeitbereiche zur manuellen visuellen Prüfung vor.', true],
  ['videoAITitle', 'Schreibe einen Titel und eine kurze Beschreibung für dieses Video.', false]
];

// onMute: set for a recording without a picture; a proposed redaction then mutes the part instead.
export function initVideoAI({ $, recording, getTranscript, openTranscript, video, onCut, onRedact, onMute, onChapters }) {
  let controller;
  const status = message => { $('videoAIStatus').textContent = message; };
  const proposalList = $('videoAIProposalList');
  // own: a proposal made here, whose reason is a German interface text; the AI's reasons and quotes stay as written.
  function addProposal(item, own = false) {
    const row = document.createElement('div');
    const description = document.createElement('p');
    description.append(`${clock(item.start)}–${clock(item.end)} · `, own ? item.reason : untranslated(item.reason));
    if (item.text) description.append(' · „', untranslated(item.text), '“');
    const preview = Object.assign(document.createElement('button'), { type: 'button', className: 'button secondary', textContent: 'Ansehen' });
    preview.onclick = () => { video.pause(); video.currentTime = item.start; };
    const apply = Object.assign(document.createElement('button'), { type: 'button', className: 'button secondary',
      textContent: item.kind === 'cut' ? 'Abschnitt entfernen' : onMute ? 'Ton stummschalten' : 'Schwärzung vorbereiten' });
    apply.onclick = () => {
      try {
        if (item.kind === 'cut') { onCut(item); row.remove(); } else if (onMute) { onMute(item); row.remove(); } else onRedact(item);
        status('');
      } catch (error) { status(error.message); }
    };
    row.append(description, preview, apply); proposalList.append(row);
  }
  async function run(question, allowVideoEdits, mode = 'ask') {
    if (controller) return;
    if (mode === 'ask' && !question) { status('Gib einen Prompt ein.'); return; }
    const transcript = getTranscript();
    if (!transcript?.segments.length) { openTranscript(); return; }
    controller = new AbortController();
    $('videoAICancel').hidden = false;
    $('videoAIResult').replaceChildren(); proposalList.replaceChildren();
    const speech = question === prompts[0][1] ? mergeRanges(transcript.segments, 0, video.duration) : [];
    for (let index = 1, count = 0; index < speech.length && count < 15; index++) {
      const start = speech[index - 1].end + .2, end = speech[index].start - .2;
      if (end - start >= .7) { addProposal({ start, end, kind: 'cut', reason: 'Sprechpause' }, true); count++; }
    }
    status('KI arbeitet …');
    try {
      const result = await askVideoAI(() => ({ kind: 'video', name: recording.name, segments: transcript.segments }),
        { action: mode, question, allowVideoEdits, signal: controller.signal });
      controller.signal.throwIfAborted();
      const output = $('videoAIResult');
      if (result.action === 'analyze') {
        output.append(untranslated(result.title, 'strong'), untranslated(result.summary, 'p'));
        if (question === 'chapters') onChapters(result.chapters);
        for (const [heading, values] of [['Kernaussagen', result.keyPoints], ['Aufgaben', result.actionItems]]) {
          if (!values.length || question === 'chapters') continue;
          const list = document.createElement('ul');
          list.append(...values.map(value => untranslated(value, 'li')));
          output.append(Object.assign(document.createElement('strong'), { textContent: heading }), list);
        }
        for (const chapter of result.chapters) {
          const jump = Object.assign(document.createElement('button'), { className: 'button secondary', type: 'button' });
          jump.append(`${clock(chapter.start)} · `, untranslated(chapter.title));
          jump.onclick = () => { video.currentTime = chapter.start; };
          output.append(jump);
        }
      } else {
        // No passage supports an answer: OwnScreen says so as an interface text, in the interface language.
        output.replaceChildren(result.answerGrounded === false ? Object.assign(document.createElement('p'), { textContent: unsupportedAnswer.de }) : untranslated(result.answer));
      }
      for (const item of result.edits || []) addProposal(item);
      status(allowVideoEdits && !proposalList.childElementCount ? 'Keine KI-Änderungsvorschläge.' : '');
    } catch (error) {
      status(error.name === 'AbortError' ? 'Abgebrochen.' : error.message);
    } finally {
      controller = undefined; $('videoAICancel').hidden = true;
    }
  }
  $('videoAICancel').hidden = true;
  $('videoAICancel').onclick = () => controller?.abort();
  $('videoAIRun').onclick = () => run($('aiPrompt').value.trim(), $('videoAIProposals').checked);
  $('videoAIChapters').onclick = () => run('chapters', false, 'analyze');
  $('videoAISummary').onclick = () => run('', false, 'analyze');
  for (const [id, prompt, edits] of prompts) $(id).onclick = () => run(prompt, edits);
  return { dispose() { controller?.abort(); } };
}
