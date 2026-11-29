// Chrome action popups are native POPUP contexts and are not surfaced by
// Playwright's context.pages(). Attach to that real target through test CDP.
export async function attachActionPopup(cdp, extensionId) {
  const url = `chrome-extension://${extensionId}/popup.html`;
  let target;
  const until = Date.now() + 10000;
  while (!target) {
    target = (await cdp.send("Target.getTargets")).targetInfos.find(item => item.url === url);
    if (!target && Date.now() >= until) throw new Error("Chrome did not open the action popup");
    if (!target) await new Promise(resolve => setTimeout(resolve, 25));
  }
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: false });
  let sequence = 0;
  const pending = new Map();
  cdp.on("Target.receivedMessageFromTarget", event => {
    if (event.sessionId !== sessionId) return;
    const result = JSON.parse(event.message), request = pending.get(result.id);
    if (!request) return;
    pending.delete(result.id); clearTimeout(request.timer);
    if (result.error) request.reject(new Error(result.error.message));
    else request.resolve(result.result);
  });
  async function command(method, params = {}) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Popup command timed out: ${method}`)); }, 12000);
      pending.set(id, { resolve, reject, timer });
      cdp.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id, method, params }) })
        .catch(error => { clearTimeout(timer); pending.delete(id); reject(error); });
    });
  }
  async function evaluate(fn, argument) {
    const expression = `(${fn.toString()})(${JSON.stringify(argument) ?? "undefined"})`;
    const result = await command("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result?.value;
  }
  async function waitForFunction(fn, argument, options = {}) {
    const until = Date.now() + (options.timeout || 15000);
    while (!(await evaluate(fn, argument))) {
      if (Date.now() >= until) throw new Error("Popup state did not become ready");
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
  const locator = selector => ({
    click: () => evaluate(selector => { const element = document.querySelector(selector); if (!element || element.disabled) throw new Error(`Popup control unavailable: ${selector}`); element.click(); }, selector),
    fill: value => evaluate(({ selector, value }) => { const element = document.querySelector(selector); element.value = value; element.dispatchEvent(new Event("input", { bubbles: true })); element.dispatchEvent(new Event("change", { bubbles: true })); }, { selector, value }),
    selectOption: value => evaluate(({ selector, value }) => { const element = document.querySelector(selector); element.value = value; element.dispatchEvent(new Event("change", { bubbles: true })); }, { selector, value }),
    check: () => evaluate(selector => { const element = document.querySelector(selector); if (!element.checked) element.click(); }, selector),
    uncheck: () => evaluate(selector => { const element = document.querySelector(selector); if (element.checked) element.click(); }, selector),
  });
  return { evaluate, waitForFunction, locator, targetId: target.targetId,
    waitForLoadState: () => waitForFunction(() => document.readyState === "complete" && document.getElementById("startButton")),
    screenshot: async (options = {}) => Buffer.from((await command("Page.captureScreenshot", { format: "png", ...options })).data, "base64"),
    close: () => cdp.send("Target.closeTarget", { targetId: target.targetId }),
  };
}

// Chrome shows the recording bar inside the page the user is on. Where it may
// not (Chrome's own pages, the recorded tab) it waits for the next page; a
// separate bar window opens only when the bar is asked for explicitly there.
export async function waitForControlBar(context, timeout = 10000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const window = context.pages().find(page => page.url().includes("/floatingbar.html"));
    if (window) return window;
    for (const page of context.pages()) {
      const frame = page.frames().find(frame => frame.url().includes("/floatingbar.html"));
      if (frame) return frame;
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error("No floating bar appeared");
}
export const isPageBar = bar => "frameElement" in bar;
// A frame has no screenshot of its own; its element in the page does.
export const screenshotControlBar = async (bar, options) => (isPageBar(bar) ? await bar.frameElement() : bar).screenshot(options);
