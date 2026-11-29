// Two-step confirmation without native dialogs, which can close the toolbar
// popup. The first click arms the button, a second click within the timeout runs it.
// An armed button also gets the prompt as its accessible name.
export function confirmingClick(button, run, { prompt = "Wirklich löschen?", label = prompt, timeout = 4000 } = {}) {
  // Icon buttons keep their icon: the original content comes back on disarm.
  const content = [...button.childNodes];
  let timer, name;
  const disarm = () => {
    clearTimeout(timer); delete button.dataset.armed; button.replaceChildren(...content);
    if (name === null) button.removeAttribute("aria-label"); else if (name !== undefined) button.setAttribute("aria-label", name);
  };
  return async () => {
    if (button.dataset.armed !== "true") {
      button.dataset.armed = "true";
      name = button.getAttribute("aria-label");
      button.textContent = prompt;
      button.setAttribute("aria-label", label);
      timer = setTimeout(disarm, timeout);
      return;
    }
    disarm();
    await run();
  };
}
