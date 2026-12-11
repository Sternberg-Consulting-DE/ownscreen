import { railButton } from './editor-rail.js';

// The screenshot tools in rail order, in groups with a line between them:
// id, name, icon, keyboard shortcut and the hint the options panel shows.
export const imageTools = [[
  ['move', 'Ansehen', 'pointer', 'v', 'Wähle ein Werkzeug oder ziehe ein anderes Bild in dieses Fenster. Ein kopiertes Bild kannst du mit ⌘ / Strg + V einfügen.'],
  ['crop', 'Zuschneiden', 'crop', 'c', 'Ziehe einen Rahmen um den gewünschten Ausschnitt. Rückgängig stellt den vorherigen Ausschnitt wieder her.'],
], [
  ['pen', 'Stift', 'pen', 'p', 'Zeichne direkt auf dem Screenshot.'],
  ['line', 'Linie', 'line', 'l', 'Ziehe eine Linie vom Start- zum Endpunkt.'],
  ['arrow', 'Pfeil', 'arrow', 'a', 'Ziehe vom Startpunkt bis zur Pfeilspitze.'],
  ['rectangle', 'Rechteck', 'square', 'r', 'Ziehe ein Rechteck um den gewünschten Bereich.'],
  ['ellipse', 'Ellipse', 'circle', 'e', 'Ziehe eine Ellipse um den gewünschten Bereich.'],
  ['highlight', 'Markieren', 'highlighter', 'h', 'Ziehe einen transparenten Farbmarker über den gewünschten Bereich.'],
  ['text', 'Text', 'type', 't', 'Gib deinen Text ein und klicke auf die gewünschte Position.'],
  ['step', 'Schritte', 'steps', 'n', 'Klicke, um fortlaufend nummerierte Schritte einzufügen.'],
], [
  ['blur', 'Weichzeichnen', 'droplet', 'b', 'Ziehe über den Bereich, den du weichzeichnen möchtest. Für vertrauliche Inhalte verwende Schwärzen.'],
  ['pixelate', 'Verpixeln', 'grid', '', 'Ziehe über den Bereich, den du verpixeln möchtest. Für vertrauliche Inhalte verwende Schwärzen.'],
  ['redact', 'Schwärzen', 'redact', 'x', 'Ziehe über vertrauliche Inhalte. Export und gespeicherte Kopie enthalten dort nur schwarze Bildpunkte.'],
]].map(group => group.map(([id, name, icon, key, hint]) => ({ id, name, icon, key, hint })));
const all = imageTools.flat();
export const toolById = Object.fromEntries(all.map(tool => [tool.id, tool]));
export const toolByKey = Object.fromEntries(all.filter(tool => tool.key).map(tool => [tool.key, tool.id]));

// Fills the screenshot editor's rail: one group per line, the shortcut in the tooltip.
export function renderImageRail(rail) {
  rail.innerHTML = imageTools.map(group => `<div class="rail-group">${group.map(({ id, name, icon, key }) =>
    railButton({ attributes: `data-tool="${id}" aria-pressed="${id === 'move'}"`, icon, label: name, title: key ? `${name} (${key.toUpperCase()})` : name })).join('')}</div>`)
    .join('<span class="rail-sep" aria-hidden="true"></span>');
}
