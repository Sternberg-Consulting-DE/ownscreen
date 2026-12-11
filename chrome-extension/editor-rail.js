// The tool rail shared by the screenshot and the video editor: a vertical column of
// icon + name buttons left of the work area. Narrow windows show only the icons;
// the name then stays the button's accessible name and the title its tooltip.
// attributes: the button's own attributes, such as data-tool and aria-pressed.
export const railButton = ({ className = '', attributes = '', icon, label, title = label }) =>
  `<button class="rail-tool ${className}" type="button" title="${title}" ${attributes}><span class="ico ico-${icon}" aria-hidden="true"></span><span class="rail-label">${label}</span></button>`;
