// One floating menu or panel at a time on "Meine Aufnahmen", under the button that
// opened it. Escape, a click elsewhere or focus moving away closes it. Arrow keys
// move between menu items. When the list is drawn again, the panel moves on to
// the new copy of its button (retargetPopover).
let cleanup = null;
let openAnchor = null;
let openPanel = null;

// Chromium fires focusout while the focused panel is removed, which calls this again.
export function closePopover() {
  const done = cleanup, anchor = openAnchor;
  cleanup = openAnchor = openPanel = null;
  done?.(anchor);
}

export const popoverOpen = () => Boolean(cleanup);
export const popoverOpenFor = anchor => Boolean(cleanup) && openAnchor === anchor;

export function retargetPopover(anchor) {
  if (!cleanup || !anchor || anchor === openAnchor) return;
  openAnchor?.setAttribute("aria-expanded", "false");
  openAnchor = anchor;
  anchor.setAttribute("aria-expanded", "true");
}

export function openPopover(anchor, panel) {
  closePopover();
  // Focusable itself, so a click on its padding keeps focus inside.
  if (!panel.hasAttribute("tabindex")) panel.tabIndex = -1;
  document.body.append(panel);
  const box = anchor.getBoundingClientRect();
  const top = box.bottom + 6 + panel.offsetHeight > innerHeight ? box.top - 6 - panel.offsetHeight : box.bottom + 6;
  panel.style.top = `${Math.max(8, top + scrollY)}px`;
  const left = panel.dataset.align === "start" ? box.left : box.right - panel.offsetWidth;
  panel.style.left = `${Math.max(8, Math.min(left, innerWidth - panel.offsetWidth - 8) + scrollX)}px`;
  anchor.setAttribute("aria-expanded", "true");
  const items = () => [...panel.querySelectorAll("[role^=menuitem]")];
  (items()[0] || panel.querySelector("input,select,button"))?.focus();
  panel.addEventListener("keydown", event => {
    const list = items(), index = list.indexOf(document.activeElement);
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && index >= 0) {
      event.preventDefault();
      list[(index + (event.key === "ArrowDown" ? 1 : -1) + list.length) % list.length]?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      const target = openAnchor;
      closePopover();
      target?.focus();
    }
  });
  const outside = event => { if (!panel.contains(event.target) && !openAnchor?.contains(event.target)) closePopover(); };
  // Tab past the last item, or focus moving anywhere else, closes it.
  // Checked a moment later on where focus landed: Firefox reports no target for a
  // click on the panel's own padding.
  panel.addEventListener("focusout", () => setTimeout(() => {
    const active = document.activeElement;
    if (cleanup && openPanel === panel && !panel.contains(active) && active !== openAnchor) closePopover();
  }));
  document.addEventListener("pointerdown", outside, true);
  openAnchor = anchor;
  openPanel = panel;
  cleanup = last => { document.removeEventListener("pointerdown", outside, true); last?.setAttribute("aria-expanded", "false"); panel.remove(); };
}
