// One floating menu or panel at a time on "Meine Aufnahmen", under the button that
// opened it. Escape, a click elsewhere or focus moving away closes it. Arrow keys
// move between menu items.
let cleanup = null;
let openAnchor = null;

// Chromium fires focusout while the focused panel is removed, which calls this again.
export function closePopover() {
  const done = cleanup;
  cleanup = openAnchor = null;
  done?.();
}

export const popoverOpenFor = anchor => Boolean(cleanup) && openAnchor === anchor;

export function openPopover(anchor, panel) {
  closePopover();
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
    } else if (event.key === "Escape") { event.preventDefault(); closePopover(); anchor.focus(); }
  });
  const outside = event => { if (!panel.contains(event.target) && !anchor.contains(event.target)) closePopover(); };
  // Tab past the last item, or focus moving anywhere else, closes it.
  panel.addEventListener("focusout", event => { if (!panel.contains(event.relatedTarget) && event.relatedTarget !== anchor) closePopover(); });
  document.addEventListener("pointerdown", outside, true);
  openAnchor = anchor;
  cleanup = () => { document.removeEventListener("pointerdown", outside, true); anchor.setAttribute("aria-expanded", "false"); panel.remove(); };
}
