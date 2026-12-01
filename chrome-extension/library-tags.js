// Tags on "Meine Aufnahmen": coloured chips on every card and one panel, opened
// from a card or from the selection bar, to add new tags and tick earlier ones.
import { normalizeTags, TAG_LIMIT, tagColor, tagKey, tagsFit } from "./recording-tags.js";
import { closePopover, openPopover, popoverOpenFor, retargetPopover } from "./library-popover.js";

export function createTagEditor({ api, action, message, element, icon, showIcons, recordings, reload }) {
  // Every tag in use, in alphabetical order.
  const allTags = () => normalizeTags(recordings().flatMap(entry => entry.tags || []), Infinity)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));

  function chipList(recording) {
    const tags = normalizeTags(recording.tags);
    if (!tags.length) return null;
    const list = element("span", "tag-list");
    for (const tag of tags) {
      const chip = element("span", "tag-chip", tag);
      chip.dataset.color = String(tagColor(tag));
      chip.dataset.userTitle = "";
      list.append(chip);
    }
    return list;
  }

  async function change(ids, add, remove) {
    await api("SET_TAGS", { ids, ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}) });
    await reload();
  }
  // Changes from the panel run one after another, so a tag typed while the
  // one before is still saving is never dropped.
  let queue = Promise.resolve();
  const run = work => (queue = queue.then(() => action(work)).then(() => sync()));

  // The open panel: refreshed and moved to the new copy of its button whenever the
  // list is drawn again; closed when its card or the selection is gone.
  let open = null;
  function sync() {
    if (!open) return;
    if (!open.panel.isConnected) { open = null; return; }
    const anchor = open.locate();
    if (!anchor || !open.ids().length) { closePopover(); open = null; return; }
    retargetPopover(anchor);
    open.refresh();
  }

  // The tags shown stay while the panel is open, even one no recording uses any
  // more, so the row under the pointer never disappears.
  function openPanel(anchor, ids, locate) {
    const panel = element("div", "query-popover tag-panel");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Tags");
    panel.dataset.align = "start";
    const input = element("input", "tag-input");
    // No maxLength: it counts UTF-16 units, so an emoji would count twice.
    Object.assign(input, { type: "text", autocomplete: "off", placeholder: "Tag hinzufügen" });
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-label", "Tag hinzufügen");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "true");
    const list = element("div", "tag-options");
    list.id = `tag-options-${Date.now()}`;
    input.setAttribute("aria-controls", list.id);
    panel.append(input, list);
    const rows = new Map();
    const selected = () => recordings().filter(entry => ids().includes(entry.id));
    const fits = tag => {
      if (tagsFit(selected(), tag)) return true;
      message(`Eine Aufnahme kann höchstens ${TAG_LIMIT} Tags haben.`, true);
      return false;
    };

    function row(tag) {
      const label = element("label", "tag-option");
      const box = element("input");
      box.type = "checkbox";
      const chip = element("span", "tag-chip", tag);
      chip.dataset.color = String(tagColor(tag));
      chip.dataset.userTitle = "";
      label.append(box, chip);
      box.onchange = () => {
        const on = box.checked;
        if (on && !fits(tag)) { refresh(); return; }
        run(() => change(ids(), on ? [tag] : [], on ? [] : [tag]));
      };
      rows.set(tagKey(tag), { label, box, tag });
      return label;
    }
    function refresh() {
      const chosen = selected();
      for (const tag of allTags()) if (!rows.has(tagKey(tag))) list.append(row(tag));
      const filter = tagKey(input.value.trim());
      for (const [key, { label, box }] of rows) {
        const count = chosen.filter(entry => normalizeTags(entry.tags).some(tag => tagKey(tag) === key)).length;
        box.checked = Boolean(chosen.length) && count === chosen.length;
        box.indeterminate = count > 0 && count < chosen.length;
        label.hidden = Boolean(filter) && !key.includes(filter);
      }
      list.hidden = ![...rows.values()].some(entry => !entry.label.hidden);
    }
    for (const tag of allTags()) list.append(row(tag));
    input.oninput = refresh;
    input.onkeydown = event => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      const [tag] = normalizeTags([input.value]);
      if (!tag) return;
      // An existing tag keeps its spelling.
      const known = rows.get(tagKey(tag))?.tag || tag;
      if (!fits(known)) return;
      input.value = "";
      refresh();
      run(() => change(ids(), [known], []));
    };
    refresh();
    showIcons(panel);
    openPopover(anchor, panel);
    open = { panel, ids, locate, refresh };
    input.focus();
  }

  function button(ids, className, locate, withLabel = false) {
    const node = element("button", `${className} tag-button`);
    node.type = "button";
    node.setAttribute("aria-label", "Tags");
    node.setAttribute("aria-haspopup", "dialog");
    node.setAttribute("aria-expanded", "false");
    if (!withLabel) node.title = "Tags";
    node.append(icon("tag", withLabel ? "i16" : "i18"));
    if (withLabel) node.append(element("span", "", "Tags…"));
    node.onclick = () => popoverOpenFor(node) ? closePopover() : openPanel(node, ids, locate);
    return node;
  }

  return { allTags, chipList, button, sync };
}
