// The filter bar on "Meine Aufnahmen": a search field, a "Filter" menu that adds
// rules as chips, and a "Sortieren" menu. Rules apply live while they are edited.
import { applyQuery, isQueryActive, loadQuery, normalizeQuery, saveQuery } from "./library-query.js";
import { closePopover, openPopover, popoverOpenFor } from "./library-popover.js";

const LABELS = { duration: "Länge", date: "Datum", size: "Größe", collection: "Sammlung", online: "Online gespeichert", folder: "Im Ordner", favorite: "Favorit", tag: "Tag" };
const ICONS = { duration: "clock", date: "calendar", size: "hard-drive", collection: "folder", online: "cloud", folder: "folder", favorite: "star", tag: "tag" };
const OPS = {
  duration: { gt: "länger als", lt: "kürzer als" },
  size: { gt: "größer als", lt: "kleiner als" },
  date: { today: "Heute", last7: "Letzte 7 Tage", last30: "Letzte 30 Tage", before: "Vor dem", after: "Nach dem" },
  collection: { is: "ist", isNot: "ist nicht" },
  tag: { has: "enthält", hasNot: "enthält nicht" },
};
const SORT_LABELS = { date: "Datum", name: "Name", duration: "Länge", size: "Größe" };
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const DEFAULTS = {
  duration: () => ({ op: "gt", value: 60 }),
  size: () => ({ op: "gt", value: 100 }),
  date: () => ({ op: "last7" }),
  collection: () => ({ op: "is", value: "" }),
  online: () => ({ op: "is", value: true }),
  folder: () => ({ op: "is", value: true }),
  favorite: () => ({ op: "is", value: true }),
};

export function createLibraryFilter({ $, element, icon, showIcons, collections, tags = () => [], redraw }) {
  let query = normalizeQuery({});
  const search = $("librarySearch"), bar = $("queryBar");

  function change(next, { rebuild = true } = {}) {
    query = normalizeQuery(next);
    void saveQuery(query).catch(() => {});
    if (rebuild) renderBar();
    else refreshChips();
    redraw();
  }
  const setRule = (index, rule) => change({ ...query, rules: query.rules.map((item, at) => at === index ? rule : item) }, { rebuild: false });

  function control(tag, label, options) {
    const node = element(tag);
    node.setAttribute("aria-label", label);
    for (const [value, text] of options || []) {
      const option = element("option", "", text);
      option.value = value;
      node.append(option);
    }
    return node;
  }
  const collectionName = id => id ? collections().find(item => item.id === id)?.name || "Gelöschte Sammlung" : "Ohne Sammlung";

  // The chip text: the field, then the condition, then the value as it was entered.
  function summary(rule) {
    const parts = [element("strong", "", LABELS[rule.field])];
    const add = (text, user) => { const node = element("span", "", text); if (user) node.dataset.userTitle = ""; parts.push(node); };
    if (OPS[rule.field]) add(OPS[rule.field][rule.op]);
    if (rule.field === "duration") add(`${+(rule.value / 60).toFixed(2)} Min.`);
    else if (rule.field === "size") add(`${rule.value} MB`, true);
    else if (rule.field === "date" && rule.value) add(new Date(`${rule.value}T00:00`).toLocaleDateString(document.documentElement.lang || "de"), true);
    else if (rule.field === "tag") add(rule.value, true);
    else if (rule.field === "collection") add(collectionName(rule.value), Boolean(rule.value) && collections().some(item => item.id === rule.value));
    else if (["online", "folder", "favorite"].includes(rule.field)) add(rule.value ? "Ja" : "Nein");
    return parts;
  }

  function editor(index, anchor) {
    const rule = query.rules[index];
    const panel = element("div", "query-popover query-editor");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", LABELS[rule.field]);
    panel.dataset.align = "start";
    const current = () => query.rules[index];
    if (OPS[rule.field]) {
      const op = control("select", "Bedingung", Object.entries(OPS[rule.field]));
      op.value = rule.op;
      op.onchange = () => {
        const dated = ["before", "after"].includes(op.value);
        setRule(index, { ...current(), op: op.value, value: rule.field === "date" ? (dated ? current().value || today() : undefined) : current().value });
        fill();
      };
      panel.append(op);
    }
    const value = element("div", "query-value");
    panel.append(value);
    function fill() {
      const rule = current();
      value.replaceChildren();
      if (rule.field === "duration" || rule.field === "size") {
        const minutes = rule.field === "duration";
        const input = control("input", minutes ? "Minuten" : "MB");
        Object.assign(input, { type: "number", min: "0", step: "any", value: String(minutes ? +(rule.value / 60).toFixed(2) : rule.value) });
        input.oninput = () => {
          const number = input.valueAsNumber;
          if (Number.isFinite(number) && number >= 0) setRule(index, { ...current(), value: minutes ? number * 60 : number });
        };
        value.append(input, element("span", "query-unit", minutes ? "Min." : "MB"));
      } else if (rule.field === "date" && rule.value) {
        const input = control("input", "Datum");
        Object.assign(input, { type: "date", value: rule.value });
        input.onchange = () => { if (input.value) setRule(index, { ...current(), value: input.value }); };
        value.append(input);
      } else if (rule.field === "tag") {
        // One entry per tag: a saved spelling that differs only in case is the same tag.
        const known = tags(), same = known.find(tag => tag.toLocaleLowerCase() === rule.value.toLocaleLowerCase());
        const select = control("select", "Tag", (same ? known : [rule.value, ...known]).map(tag => [tag, tag]));
        for (const option of select.options) option.dataset.userTitle = "";
        select.value = same || rule.value;
        select.onchange = () => setRule(index, { ...current(), value: select.value });
        value.append(select);
      } else if (rule.field === "collection") {
        const select = control("select", "Sammlung", [["", "Ohne Sammlung"], ...collections().map(item => [item.id, item.name])]);
        for (const option of [...select.options].slice(1)) option.dataset.userTitle = "";
        if (rule.value && !collections().some(item => item.id === rule.value)) select.append(Object.assign(element("option", "", "Gelöschte Sammlung"), { value: rule.value }));
        select.value = rule.value;
        select.onchange = () => setRule(index, { ...current(), value: select.value });
        value.append(select);
      } else if (["online", "folder", "favorite"].includes(rule.field)) {
        const select = control("select", "Wert", [["true", "Ja"], ["false", "Nein"]]);
        select.value = String(rule.value);
        select.onchange = () => setRule(index, { ...current(), value: select.value === "true" });
        value.append(select);
      }
    }
    fill();
    const remove = element("button", "query-remove");
    remove.type = "button";
    remove.append(icon("trash-2", "i16"), element("span", "", "Filter entfernen"));
    remove.onclick = () => { closePopover(); removeRule(index); };
    panel.append(remove);
    showIcons(panel);
    openPopover(anchor, panel);
  }
  function removeRule(index) { change({ ...query, rules: query.rules.filter((_, at) => at !== index) }); }

  function menuItem(label, onclick, { role = "menuitem", checked, iconName } = {}) {
    const item = element("button", "move-menu-item");
    item.type = "button";
    item.setAttribute("role", role);
    if (checked !== undefined) item.setAttribute("aria-checked", String(checked));
    if (iconName) item.append(icon(iconName, "i16"));
    item.append(element("span", "", label));
    if (checked !== undefined) item.append(icon("check", "i16"));
    item.onclick = onclick;
    return item;
  }
  function menu(label, items) {
    const panel = element("div", "move-menu");
    panel.setAttribute("role", "menu");
    panel.setAttribute("aria-label", label);
    panel.dataset.align = "start";
    panel.append(...items);
    showIcons(panel);
    return panel;
  }

  function openFilterMenu(anchor) {
    // "Tag" is offered once a recording has a tag.
    const fields = Object.keys(LABELS).filter(field => field !== "tag" || tags().length);
    openPopover(anchor, menu("Filter", fields.map(field => menuItem(LABELS[field], () => {
      closePopover();
      change({ ...query, rules: [...query.rules, { field, ...(field === "tag" ? { op: "has", value: tags()[0] } : DEFAULTS[field]()) }] });
      editor(query.rules.length - 1, bar.querySelectorAll(".query-chip-open")[query.rules.length - 1]);
    }, { iconName: ICONS[field] }))));
  }

  // The sort menu stays open, so the field and the direction can both be chosen.
  function openSortMenu(anchor) {
    const items = [];
    const radio = (key, value, label) => {
      const item = menuItem(label, () => {
        change({ ...query, sort: { ...query.sort, [key]: value } });
        for (const entry of items) entry.node.setAttribute("aria-checked", String(query.sort[entry.key] === entry.value));
      }, { role: "menuitemradio", checked: query.sort[key] === value });
      items.push({ node: item, key, value });
      return item;
    };
    openPopover(anchor, menu("Sortieren", [
      ...Object.entries(SORT_LABELS).map(([by, label]) => radio("by", by, label)),
      element("hr", "menu-line"),
      radio("dir", "asc", "Aufsteigend"),
      radio("dir", "desc", "Absteigend"),
    ]));
  }

  function showLayout() {
    for (const button of document.querySelectorAll("#viewToggle [data-layout]")) button.setAttribute("aria-pressed", String(button.dataset.layout === query.layout));
  }
  function refreshChips() {
    bar.querySelectorAll(".query-chip-open").forEach((button, index) => button.replaceChildren(...summary(query.rules[index])));
    $("queryReset").hidden = !isQueryActive(query);
    bar.hidden = !isQueryActive(query);
  }
  function renderBar() {
    const chips = $("queryChips");
    chips.replaceChildren();
    if (query.rules.length > 1) {
      const match = control("select", "Verknüpfung", [["all", "Alle Regeln"], ["any", "Eine der Regeln"]]);
      match.className = "query-match";
      match.value = query.match;
      match.onchange = () => change({ ...query, match: match.value });
      chips.append(match);
    }
    query.rules.forEach((rule, index) => {
      const chip = element("span", "query-chip");
      const open = element("button", "query-chip-open");
      open.type = "button";
      open.setAttribute("aria-haspopup", "dialog");
      open.setAttribute("aria-expanded", "false");
      open.onclick = () => popoverOpenFor(open) ? closePopover() : editor(index, open);
      const remove = element("button", "ib query-chip-remove");
      remove.type = "button";
      remove.setAttribute("aria-label", "Filter entfernen");
      remove.title = "Filter entfernen";
      remove.append(icon("x", "i12"));
      remove.onclick = () => removeRule(index);
      chip.append(open, remove);
      chips.append(chip);
    });
    // Once a rule is set, "+ Filter" next to the chips shows that more can be added.
    if (query.rules.length) {
      const more = element("button", "query-add");
      more.type = "button";
      more.setAttribute("aria-label", "Filter hinzufügen");
      more.setAttribute("aria-haspopup", "menu");
      more.setAttribute("aria-expanded", "false");
      more.append(icon("plus", "i16"), element("span", "", "Filter"));
      more.onclick = () => popoverOpenFor(more) ? closePopover() : openFilterMenu(more);
      chips.append(more);
    }
    refreshChips();
    showIcons(bar);
  }

  return {
    async init() {
      query = await loadQuery().catch(() => normalizeQuery({}));
      search.oninput = () => change({ ...query, search: search.value }, { rebuild: false });
      $("filterButton").onclick = event => popoverOpenFor(event.currentTarget) ? closePopover() : openFilterMenu(event.currentTarget);
      $("sortButton").onclick = event => popoverOpenFor(event.currentTarget) ? closePopover() : openSortMenu(event.currentTarget);
      for (const button of document.querySelectorAll("#viewToggle [data-layout]")) button.onclick = () => { change({ ...query, layout: button.dataset.layout }, { rebuild: false }); showLayout(); };
      showLayout();
      $("queryReset").onclick = () => { search.value = ""; change({ ...query, search: "", rules: [] }); search.focus(); };
      renderBar();
    },
    apply: list => applyQuery(list, query, { collections: collections() }),
    byDate: () => query.sort.by === "date",
    layout: () => query.layout,
  };
}
