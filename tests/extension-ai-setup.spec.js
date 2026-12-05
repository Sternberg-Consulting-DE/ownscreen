import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const extension = new URL("../chrome-extension/", import.meta.url);
async function serveOptions(page, subscriptionsEnabled) {
  await page.route("**/ai-setup-options/**", async route => {
    const name = new URL(route.request().url()).pathname.slice("/ai-setup-options/".length);
    const type = { js: "text/javascript", html: "text/html", css: "text/css", png: "image/png", svg: "image/svg+xml" }[name.split(".").pop()];
    if (!type || !/^[a-z\d./-]+$/i.test(name) || name.includes("..")) return route.abort();
    let body = await readFile(new URL(name, extension));
    // Keep exercising the subscription setup while the release flag is off.
    if (subscriptionsEnabled && name === "ai-providers.js") {
      body = body.toString().replace(/AI_SUBSCRIPTIONS_ENABLED = (?:true|false);/, "AI_SUBSCRIPTIONS_ENABLED = true;");
    }
    await route.fulfill({ contentType: type, body });
  });
}

async function openOptions(page, settings = {}, { subscriptionsEnabled = true } = {}) {
  await serveOptions(page, subscriptionsEnabled);
  await page.addInitScript(initial => {
    if (!localStorage.getItem("settings")) localStorage.setItem("settings", JSON.stringify(initial));
    // A fake OwnScreen helper: window.helperInstalled and window.helperReplies steer it.
    window.helperMessages = [];
    window.nativePermission = false;
    window.chrome = { runtime: { id: "test-extension", sendMessage: async () => ({ ok: false }),
      sendNativeMessage: async (host, message) => {
        window.helperMessages.push({ host, message });
        if (!window.helperInstalled) throw new Error("Specified native messaging host not found.");
        return window.helperReplies[message.type] || { ok: false, code: "failed" };
      } },
    permissions: {
      contains: async () => window.nativePermission,
      request: async ({ permissions = [] }) => { if (!navigator.userActivation.isActive) throw new Error("no gesture"); if (permissions.includes("nativeMessaging")) window.nativePermission = true; return true; },
    },
    storage: { local: {
      get: async key => {
        const all = JSON.parse(localStorage.getItem("settings"));
        return typeof key === "string" ? { [key]: all[key] } : all;
      },
      set: async update => localStorage.setItem("settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("settings")), ...update })),
    } } };
    window.helperReplies = {
      status: { ok: true, version: "3.0.0",
        chatgpt: { signedIn: false },
        codex: { found: false },
        claude: { found: true, version: "2.1.323", signedIn: true } },
    };
  }, { captureSettings: { saveDestination: "local" }, ...settings });
  await page.goto("/ai-setup-options/options.html");
  await expect(page.locator("#saveButton")).toBeEnabled();
}
const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem("settings")).aiSettings);
const pick = (page, provider) => page.locator(`#aiProvider [data-provider="${provider}"]`).click();
const step = (page, id) => page.locator(`#aiSteps li[data-step="${id}"]`);
const status = (page, update) => page.evaluate(update => { Object.assign(window.helperReplies.status, update); }, update);
// The checklist checks again by itself every few seconds.
const SELF_CHECK = { timeout: 8000 };

test("paused subscription cards retain their icons and never start the helper for a saved subscription", async ({ page }) => {
  await openOptions(page, { aiSettings: { provider: "claude-code" } }, { subscriptionsEnabled: false });
  const subscriptions = page.locator('#aiProvider [data-provider]:disabled');
  await expect(subscriptions).toHaveCount(2);
  for (const id of ["chatgpt", "claude-code"]) {
    const card = page.locator(`#aiProvider [data-provider="${id}"]`);
    await expect(card).toBeDisabled();
    await expect(card).toHaveAttribute("aria-checked", "false");
    await expect(card).toContainText("Wird bei Bedarf entwickelt");
    await expect(card.locator("[data-icon]")).toBeVisible();
  }
  await expect(page.locator("#aiSubscriptionNote")).toContainText("laufende Kosten");
  await expect(page.locator('#aiProvider [data-provider="openai"]')).toHaveAttribute("aria-checked", "true");
  await expect(page.locator('#aiProvider [data-provider="anthropic"]')).toBeEnabled();
  await expect(page.locator('#aiProvider [data-provider="ollama"]')).toBeEnabled();
  await expect(page.locator("#aiSetupDialog")).toBeHidden();
  await expect(await stored(page)).toMatchObject({ provider: "claude-code" });
  expect(await page.evaluate(async () => {
    const { loadAISettings } = await import("/ai-setup-options/ai-settings.js");
    return (await loadAISettings()).configured;
  })).toBe(false);
  expect(await page.evaluate(() => window.helperMessages)).toEqual([]);
});

test("the settings page offers the providers as cards in three groups and sets up an API key with a model from the provider's list", async ({ page }) => {
  await page.route("https://generativelanguage.googleapis.com/**", async route => {
    const key = route.request().headers().authorization;
    await route.fulfill(key === "Bearer gemini-test-key"
      ? { json: { data: [{ id: "models/gemini-2.5-pro" }, { id: "models/gemini-2.5-flash" }] } } : { status: 401, body: "" });
  });
  await openOptions(page);
  const section = page.locator("section[aria-labelledby='aiHeading']");
  await expect(section.getByRole("heading", { name: "KI-Assistent" })).toBeVisible();
  await expect(page.locator("#aiProvider .provider-group > span")).toHaveText(["Ein Abo nutzen, das du schon bezahlst", "Mit API-Schlüssel, pro Anfrage bezahlt", "Kostenlos auf diesem Computer"]);
  await expect(page.locator("#aiProvider [data-provider] strong")).toHaveText(["ChatGPT plan", "Claude plan", "OpenAI", "Anthropic", "Gemini", "OpenRouter", "Ollama"]);
  await expect(page.locator('#aiProvider [data-provider="chatgpt"]')).toHaveAttribute("aria-checked", "true");

  await pick(page, "gemini");
  await expect(page.locator('#aiProvider [data-provider="gemini"]')).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("#aiSetup")).toBeHidden();
  await expect(page.locator("#aiKeyHint a")).toHaveAttribute("href", "https://aistudio.google.com/apikey");
  await page.locator("#aiKey").fill("wrong-key");
  await expect(page.locator("#aiKeyState")).toHaveText("Der Anbieter hat den Schlüssel abgelehnt. Prüfe ihn und versuche es erneut.");
  await page.locator("#aiKey").fill("gemini-test-key");
  await expect(page.locator("#aiKeyState")).toHaveText("Schlüssel funktioniert. Modelle von Gemini geladen.");
  await expect(page.locator("#aiModelButton")).toContainText("gemini-2.5-flash");
  await expect(page.locator("#aiModelButton")).toContainText("Empfohlen");
  await page.locator("#aiModelButton").click();
  await expect(page.locator("#aiModelMenu [role=option]")).toHaveCount(2);
  await expect(page.locator("#aiModelMenu [role=option]").first()).toHaveAttribute("data-model", "gemini-2.5-flash");
  await page.locator('#aiModelMenu [data-model="gemini-2.5-pro"]').click();
  await expect(page.locator("#aiModelMenu")).toBeHidden();
  await expect(page.locator("#aiModelButton")).toContainText("gemini-2.5-pro");
  await page.locator("#saveButton").click();
  await expect(page.locator("#saveStatus")).toHaveText("Gespeichert.");
  expect(await stored(page)).toMatchObject({ provider: "gemini", keys: { gemini: "gemini-test-key" }, models: { gemini: "gemini-2.5-pro" } });

  await page.reload();
  await expect(page.locator('#aiProvider [data-provider="gemini"]')).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("#aiKey")).toHaveValue("gemini-test-key");
  await expect(page.locator("#aiModelButton")).toContainText("gemini-2.5-pro");

  // A model the list does not show can still be typed in.
  await page.locator("#aiModelButton").click();
  await page.locator("#aiModelSearch").fill("gemini-custom");
  await page.locator('#aiModelMenu [data-model="gemini-custom"]').click();
  await expect(page.locator("#aiModelButton")).toContainText("gemini-custom");

  await pick(page, "ollama");
  await expect(page.locator("#aiKey")).toBeHidden();
  await expect(page.locator("#aiSetupDialog")).toBeVisible();
  await page.locator("#aiBaseUrl").fill("remote ollama");
  await page.locator("#aiSetupClose").click();
  await page.locator("#saveButton").click();
  await expect(page.locator("#saveStatus")).not.toHaveText("Gespeichert.");
  expect((await stored(page)).provider).toBe("gemini");

  await pick(page, "gemini");
  await page.locator("#saveButton").click();
  await expect(page.locator("#saveStatus")).toHaveText("Gespeichert.", { timeout: 5000 });
  await page.locator("#aiRemoveKey").click();
  await expect(page.locator("#aiKey")).toHaveValue("");
  expect((await stored(page)).keys).toEqual({});
});

test("OpenRouter lists its live models with prices, OwnScreen's recommendations first, with search and filters", async ({ page }) => {
  await page.route("https://openrouter.ai/api/v1/models", route => route.fulfill({ json: { data: [
    { id: "meta-llama/llama-3.3-70b-instruct", name: "Meta: Llama 3.3 70B Instruct", pricing: { prompt: "0.0000001", completion: "0.0000003" }, architecture: { input_modalities: ["text"] } },
    { id: "google/gemini-2.5-flash", name: "Google: Gemini 2.5 Flash", pricing: { prompt: "0.0000003", completion: "0.0000025" }, architecture: { input_modalities: ["text", "image"] } },
    { id: "some/model:free", name: "Some: Model (free)", pricing: { prompt: "0", completion: "0" }, architecture: { input_modalities: ["text"] } },
  ] } }));
  await openOptions(page);
  await pick(page, "openrouter");
  await page.locator("#aiModelButton").click();
  const options = page.locator("#aiModelMenu [role=option]");
  await expect(options).toHaveCount(3);
  await expect(options.first()).toHaveAttribute("data-model", "google/gemini-2.5-flash");
  await expect(options.first()).toContainText("Empfohlen");
  await expect(options.first()).toContainText("$0.30 / $2.50");
  await expect(page.locator("#aiModelSource")).toContainText("OpenRouter");
  await page.locator('#aiModelFilters [data-filter="free"]').click();
  await expect(options).toHaveCount(1);
  await expect(options.first()).toContainText("Kostenlos");
  await page.locator('#aiModelFilters [data-filter="images"]').click();
  await expect(options).toHaveCount(1);
  await expect(options.first()).toHaveAttribute("data-model", "google/gemini-2.5-flash");
  await page.locator('#aiModelFilters [data-filter="all"]').click();
  await page.locator("#aiModelSearch").fill("llama");
  await expect(options).toHaveCount(1);
  await expect(options.first()).toHaveAttribute("data-model", "meta-llama/llama-3.3-70b-instruct");
  await page.locator("#aiModelSearch").fill("vendor/new-model");
  await expect(page.locator('#aiModelMenu [data-model="vendor/new-model"]')).toBeVisible();
});

test("a long OpenRouter list keeps every model row at the height of its text, so rows and tags never overlap, also in a narrow window", async ({ page }) => {
  const description = "A long description with Zusammenfassungen that wraps over several lines, so the row needs more height than the smallest row. ".repeat(3);
  await page.route("https://openrouter.ai/api/v1/models", route => route.fulfill({ json: { data: ["google/gemini-2.5-flash", ...Array.from({ length: 20 }, (_, index) => `vendor/model-${index}`)].map(id => (
    { id, name: `Model ${id}`, description, pricing: { prompt: "0.0000001", completion: "0.0000003" }, architecture: { input_modalities: ["text", "image"] } })) } }));
  await openOptions(page);
  await pick(page, "openrouter");
  await page.locator("#aiModelButton").click();
  await expect(page.locator("#aiModelMenu [role=option]")).toHaveCount(21);
  for (const width of [1280, 400]) {
    await page.setViewportSize({ width, height: 900 });
    const rows = await page.locator("#aiModelOptions > *").evaluateAll(nodes => nodes.map(node => {
      const block = node.querySelector("strong")?.parentElement;
      const box = node.getBoundingClientRect(), text = block?.getBoundingClientRect(), tags = node.querySelector(".ai-tags")?.getBoundingClientRect();
      const apart = !text || !tags || tags.left >= text.right - 1 || tags.top >= text.bottom - 1;
      return { textSpill: block ? block.scrollWidth - block.clientWidth : 0, top: box.top, bottom: box.bottom, overflow: node.scrollHeight - node.clientHeight, sideways: node.scrollWidth - node.clientWidth, apart };
    }));
    for (const [index, row] of rows.entries()) {
      expect(row.overflow, `row ${index} at ${width}px`).toBeLessThanOrEqual(1);
      expect(row.sideways, `row ${index} at ${width}px`).toBeLessThanOrEqual(1);
      expect(row.apart, `row ${index} at ${width}px`).toBe(true);
      expect(row.textSpill, `row ${index} at ${width}px`).toBeLessThanOrEqual(1);
      if (index) expect(row.top).toBeGreaterThanOrEqual(rows[index - 1].bottom - 1);
    }
  }
});

test("Ollama gets the same checklist: start Ollama, then download a model; it checks by itself", async ({ page }) => {
  let tags = null;
  await page.route("http://127.0.0.1:11434/api/tags", route => tags ? route.fulfill({ json: tags }) : route.abort("connectionrefused"));
  await openOptions(page);
  await pick(page, "ollama");
  await expect(page.locator("#aiSetupTitle")).toHaveText("Ollama auf diesem Computer");
  await expect(step(page, "running")).toHaveAttribute("data-state", "current");
  await expect(step(page, "running").locator("a.step-action")).toHaveAttribute("href", "https://ollama.com/download");
  tags = { models: [] };
  await expect(step(page, "running")).toHaveAttribute("data-state", "done", SELF_CHECK);
  await expect(step(page, "model")).toHaveAttribute("data-state", "current");
  await expect(step(page, "model").locator("code")).toHaveText("ollama pull gemma3:4b");
  tags = { models: [{ name: "gemma3:4b", size: 3338801804 }] };
  await expect(page.locator("#aiSetupReady")).toBeVisible(SELF_CHECK);
  await expect(page.locator("#aiSetupDialog")).toBeVisible();
  await page.locator("#aiSetupClose").click();
  await page.locator("#aiModelButton").click();
  await expect(page.locator("#aiModelMenu [role=option]").first()).toContainText("3.3 GB");
});

test("the assistant uses the provider and key saved in the settings and shows the result in sections", async ({ page }) => {
  const requests = [];
  await page.route("https://api.anthropic.com/**", async route => {
    requests.push(route.request().headers());
    await route.fulfill({ headers: { "Access-Control-Allow-Origin": "*" },
      json: { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ title: "Kurzer Titel", summary: "Saved setup works", keyPoints: ["Erster Punkt"], actionItems: ["Etwas tun"] }) }] } });
  });
  await openOptions(page, { aiSettings: { provider: "anthropic", keys: { anthropic: "saved-anthropic-key" }, models: {} } });
  await page.locator("#assistantButton").click();
  const dialog = page.locator("dialog.cd-assistant");
  await expect(dialog.locator("[name='provider'], [name='key'], [name='model']")).toHaveCount(0);
  await expect(dialog.locator("[data-connection]")).toContainText("Anthropic · claude-haiku-5-5");
  await expect(dialog.getByRole("tab", { name: "Zusammenfassen" })).toHaveAttribute("aria-selected", "true");
  await dialog.locator("[name='source']").fill("Kurzer Text.");
  await dialog.locator("[data-run]").click();
  await expect(dialog.locator("[data-result] h3")).toHaveText("Kurzer Titel");
  await expect(dialog.locator("[data-result]")).toContainText("Saved setup works");
  await expect(dialog.locator("[data-result] [data-section='keyPoints'] li")).toHaveText(["Erster Punkt"]);
  await expect(dialog.locator("[data-result] [data-section='actionItems'] li")).toHaveText(["Etwas tun"]);
  expect(requests[0]["x-api-key"]).toBe("saved-anthropic-key");
  await dialog.getByRole("button", { name: "Erneut ausführen" }).click();
  await expect(dialog.locator("[name='source']")).toHaveValue("Kurzer Text.");

  await dialog.getByRole("tab", { name: "Frage stellen" }).click();
  await expect(dialog.locator("[name='question']")).toBeVisible();
  await expect(dialog.locator("[data-run]")).toHaveText("Fragen");
});

test("before the AI setup is saved, the assistant asks to set it up in the settings", async ({ page }) => {
  await openOptions(page);
  await page.locator("#assistantButton").click();
  const dialog = page.locator("dialog.cd-assistant");
  await expect(dialog.locator("[data-setup]")).toContainText("Richte zuerst den KI-Assistenten ein");
  await expect(dialog.locator("[name='source']")).toBeHidden();
  await dialog.getByRole("button", { name: "Einstellungen öffnen" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("#aiHeading")).toBeInViewport();
});

test("every text of the AI setup is translated into all interface languages", async ({ page }) => {
  await openOptions(page);
  const untranslated = await page.evaluate(async () => {
    const { translateText } = await import("/ai-setup-options/i18n.js");
    const { AI_SETUP_TEXTS } = await import("/ai-setup-options/ai-setup.js");
    const section = document.querySelector("section[aria-labelledby='aiHeading']");
    const texts = [...section.querySelectorAll("h2, h3, p, span:not(.i), small, a, button, strong")]
      .filter(node => !node.closest("code, .ai-model-current")) // model names are not translated
      .filter(node => !node.children.length || node.matches("small")).map(node => node.firstChild?.textContent?.trim()).filter(Boolean);
    texts.push("Schlüssel entfernt.", "Der Schlüssel konnte nicht entfernt werden.", ...AI_SETUP_TEXTS);
    const brands = ["Node.js", "GitHub", "ChatGPT plan", "Claude plan", "OpenAI", "Anthropic", "Gemini", "OpenRouter", "Ollama"];
    return texts.filter(text => !brands.includes(text) && /[a-zäöüß]{3}/i.test(text)).filter(text => ["en", "fr", "es"].some(language => translateText(text, language) === text));
  });
  expect(untranslated).toEqual([]);
});

test("plans run through the OwnScreen helper: a full-screen checklist that turns green by itself, step by step", async ({ page }) => {
  await openOptions(page);
  await page.locator("#aiChatgptVia").click();
  await expect(page.locator("#aiSetupTitle")).toHaveText("ChatGPT-Abo über die Codex CLI");
  await expect(page.locator("#aiSetupProgress")).toHaveText("Schritt 1 von 4");
  // In the page, an unfinished setup shows only its progress and a button.
  await expect(page.locator("#aiSteps")).toBeHidden();
  await expect(page.locator("#aiSetupDialog")).toBeHidden();
  await page.locator("#aiSetupOpen").click();
  const dialog = page.locator("#aiSetupDialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("#aiSteps")).toBeVisible();
  const box = await dialog.boundingBox(), viewport = page.viewportSize();
  expect([box.x, box.y, box.width, box.height]).toEqual([0, 0, viewport.width, viewport.height]);
  await expect(step(page, "permission")).toHaveAttribute("data-state", "current");
  await expect(page.locator("#aiHelperCheck")).toHaveCount(0);

  await page.locator("#aiHelperConnect").click();
  await expect(step(page, "permission")).toHaveAttribute("data-state", "done");
  await expect(step(page, "helper")).toHaveAttribute("data-state", "current");
  await expect(step(page, "helper").locator("code")).toHaveCount(0);
  await expect(step(page, "helper").locator("a.step-action")).toHaveAttribute("href", /^https:\/\/github\.com\/Sternberg-Consulting-DE\/ownscreen\/releases\/latest\/download\/(OwnScreen-Helper-macOS\.pkg|OwnScreen-Helper-Windows-x64\.exe|ownscreen-helper_amd64\.deb)$/);

  await page.evaluate(() => { window.helperInstalled = true; });
  await expect(step(page, "helper")).toHaveAttribute("data-state", "done", SELF_CHECK);
  await expect(step(page, "helper")).toContainText("v3.0.0");
  await expect(step(page, "cli")).toHaveAttribute("data-state", "current");
  await expect(step(page, "cli").locator("code")).toHaveText("npm install -g @openai/codex");

  await status(page, { codex: { found: true, version: "0.172.0", signedIn: false, models: [
    { id: "gpt-6.2-astra", name: "GPT-6.2-Astra", description: "Most capable", images: true }, { id: "gpt-6.2-sol", name: "GPT-6.2-Sol", description: "Fast", images: true }] } });
  await expect(step(page, "cli")).toHaveAttribute("data-state", "done", SELF_CHECK);
  await expect(step(page, "cli")).toContainText("0.172.0");
  await expect(step(page, "signin").locator("code")).toHaveText("codex login");

  await status(page, { codex: { ...await page.evaluate(() => window.helperReplies.status.codex), signedIn: true } });
  await expect(page.locator("#aiSetupReady")).toBeVisible(SELF_CHECK);
  await expect(page.locator("#aiSetupProgress")).toHaveText("Bereit");
  await expect(page.locator("#aiSetupReady a")).toHaveAttribute("href", "https://chatgpt.com/settings/usage");
  await expect(page.locator("#aiSetupClose")).toHaveText("Fertig");
  await page.locator("#aiSetupClose").click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("#aiSetupReady")).toBeVisible();
  await page.locator("#aiModelButton").click();
  await expect(page.locator("#aiModelMenu [role=option]")).toHaveCount(2);
  await expect(page.locator("#aiModelMenu [role=option]").first()).toHaveAttribute("data-model", "gpt-6.2-astra");
  await expect(page.locator("#aiModelMenu")).not.toContainText("Empfohlen");
  await expect(page.locator("#aiModelBadge")).toBeHidden();
  expect(await page.evaluate(() => window.helperMessages[0].host)).toBe("com.sternberg_consulting.ownscreen");
  expect(await page.evaluate(() => window.helperMessages.map(item => item.message.type).filter(type => type !== "status"))).toEqual([]);

  await page.keyboard.press("Escape");
  await pick(page, "claude-code");
  await expect(page.locator("#aiSetupTitle")).toHaveText("Claude-Abo über Claude Code");
  await expect(page.locator("#aiSetupReady")).toBeVisible();
  await expect(dialog).toBeHidden();
  await status(page, { claude: { found: false } });
  // Once ready, it checks less often, and at once when the user comes back from the terminal.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(step(page, "cli")).toHaveAttribute("data-state", "current");
  await expect(step(page, "cli").locator("code")).toHaveText(/claude\.ai\/install\.(sh \| bash|ps1 \| iex)$/);

  await pick(page, "openai");
  await expect(page.locator("#aiSetup")).toBeHidden();
  await expect(page.locator("#aiKey")).toBeVisible();
});

test("the ChatGPT plan signs in with ChatGPT through the helper in three steps, and can use the Codex CLI instead", async ({ page }) => {
  await openOptions(page);
  await expect(page.locator("#aiSetupTitle")).toHaveText("ChatGPT-Abo");
  await expect(page.locator("#aiSetupProgress")).toHaveText("Schritt 1 von 3");
  await page.locator("#aiSetupOpen").click();
  await page.locator("#aiHelperConnect").click();
  await page.evaluate(() => { window.helperInstalled = true; });
  await expect(step(page, "helper")).toHaveAttribute("data-state", "done", SELF_CHECK);
  await expect(step(page, "cli")).toHaveCount(0, { message: "no CLI to install" });
  const signIn = step(page, "signin");
  await expect(signIn).toHaveAttribute("data-state", "current");
  await expect(signIn.locator("code")).toHaveCount(0, { message: "no terminal command" });

  await page.evaluate(() => { window.helperReplies["chatgpt.signIn"] = { ok: true, signedIn: true }; });
  await signIn.getByRole("button", { name: "Mit ChatGPT fortfahren" }).click();
  expect(await page.evaluate(() => window.helperMessages.some(item => item.message.type === "chatgpt.signIn"))).toBe(true);
  await status(page, { chatgpt: { signedIn: true, models: [
    { id: "gpt-6.2-astra", name: "GPT-6.2-Astra", description: "", images: true }, { id: "gpt-6.2-sol", name: "GPT-6.2-Sol", description: "", images: true }] } });
  await expect(page.locator("#aiSetupReady")).toBeVisible(SELF_CHECK);
  await expect(page.locator("#aiSetupProgress")).toHaveText("Bereit");
  await expect(page.locator("#aiSetupReady")).toContainText("OwnScreen");
  await expect(page.locator("#aiSetupReady a")).toHaveAttribute("href", "https://chatgpt.com/settings/usage");
  await page.locator("#aiSetupClose").click();
  await page.locator("#aiModelButton").click();
  await expect(page.locator("#aiModelMenu [role=option]")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await page.locator("#saveButton").click();
  expect((await stored(page)).chatgptVia).toBe("signin");

  await page.evaluate(() => { window.helperReplies["chatgpt.signOut"] = { ok: true, signedIn: false }; window.helperReplies.status.chatgpt = { signedIn: false }; });
  await page.locator("#aiChatgptSignOut").click();
  await expect(step(page, "signin")).toHaveAttribute("data-state", "current");
  expect(await page.evaluate(() => window.helperMessages.some(item => item.message.type === "chatgpt.signOut"))).toBe(true);
  await expect(page.locator("#aiChatgptSignOut")).toBeHidden();

  await page.locator("#aiChatgptVia").click();
  await expect(page.locator("#aiSetupTitle")).toHaveText("ChatGPT-Abo über die Codex CLI");
  await expect(page.locator("#aiSetupProgress")).toHaveText(/von 4$/);
  await page.locator("#saveButton").click();
  expect((await stored(page)).chatgptVia).toBe("codex");
  await page.locator("#aiChatgptVia").click();
  await expect(page.locator("#aiSetupTitle")).toHaveText("ChatGPT-Abo");
});

test("signing in with ChatGPT asks to update a helper that is too old, keeps keyboard focus, and explains sign-in and sign-out problems", async ({ page }) => {
  await openOptions(page);
  await page.evaluate(() => {
    window.helperInstalled = true; window.nativePermission = true;
    // Helper 2 answered without `chatgpt`.
    window.helperReplies.status = { ok: true, version: "2.0.0", codex: { found: true, version: "0.172.0", signedIn: true, models: [] }, claude: { found: false } };
  });
  await page.locator("#aiSetupOpen").click();
  await expect(step(page, "helper")).toHaveAttribute("data-state", "current", SELF_CHECK);
  await expect(step(page, "helper")).toContainText("OwnScreen-Helfer aktualisieren");
  await expect(step(page, "helper").locator("a.step-action")).toHaveAttribute("href", /releases\/latest\/download\/(OwnScreen-Helper-macOS\.pkg|OwnScreen-Helper-Windows-x64\.exe|ownscreen-helper_amd64\.deb)$/);
  await expect(step(page, "signin")).toHaveAttribute("data-state", "todo");

  await page.evaluate(() => {
    window.helperReplies.status = { ok: true, version: "3.0.0", chatgpt: { signedIn: false }, codex: { found: false }, claude: { found: false } };
    // The sign-in waits for the user in the browser until the test lets it finish.
    window.helperReplies["chatgpt.signIn"] = new Promise(resolve => { window.finishSignIn = resolve; });
  });
  await expect(step(page, "signin")).toHaveAttribute("data-state", "current", SELF_CHECK);
  await page.locator("#aiChatgptSignIn").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#aiChatgptSignIn")).toHaveAttribute("aria-disabled", "true");
  await expect(page.locator("#aiChatgptSignIn")).toBeFocused();
  await expect(page.locator("#aiSetupDialog #aiSetupStatus")).toHaveText("Warte auf deine Anmeldung…", { message: "announced inside the open dialog" });
  await page.evaluate(() => window.finishSignIn({ ok: false, code: "not_eligible", message: "x" }));
  await expect(step(page, "signin")).toContainText("Du brauchst Plus oder Pro.");
  await expect(page.locator("#aiSetupStatus")).toHaveText(/Du brauchst Plus oder Pro\./);
  await expect(page.locator("#aiChatgptSignIn")).toHaveAttribute("aria-disabled", "false");
  await expect(page.locator("#aiChatgptSignIn")).toBeFocused();

  // The account offers no default model: the first model it offers is used.
  await page.evaluate(() => { window.helperReplies.status.chatgpt = { signedIn: true, models: [{ id: "gpt-6.2-luna", name: "GPT-6.2-Luna", images: true }] }; });
  await expect(page.locator("#aiSetupReady")).toBeVisible(SELF_CHECK);
  await expect(page.locator("#aiModel")).toHaveValue("gpt-6.2-luna");
  // The Codex CLI offers other models: the automatic choice does not carry over.
  await page.evaluate(() => { window.helperReplies.status.codex = { found: true, version: "0.172.0", signedIn: true, models: [{ id: "gpt-6.2-astra", name: "GPT-6.2-Astra", images: true }] }; });
  await page.locator("#aiChatgptVia").click();
  await expect(page.locator("#aiModel")).toHaveValue("gpt-6.2-astra", SELF_CHECK);
  await page.locator("#aiChatgptVia").click();
  await expect(page.locator("#aiModel")).toHaveValue("gpt-6.2-luna", SELF_CHECK);
  // Models that cannot be loaded are not passed off as checked.
  await page.evaluate(() => { window.helperReplies.status.chatgpt = { signedIn: true, models: [{ id: "gpt-6.2-luna", name: "GPT-6.2-Luna", images: true }], modelsUnavailable: true }; window.dispatchEvent(new Event("focus")); });
  await expect(page.locator("#aiModelSource")).toContainText("nicht geladen werden", SELF_CHECK);
  await expect(page.locator("#aiSetupProgress")).not.toHaveText("Bereit");
  await expect(step(page, "models")).toHaveAttribute("data-state", "current");
  await page.evaluate(() => { window.helperReplies.status.chatgpt = { signedIn: true, models: [{ id: "gpt-6.2-luna", name: "GPT-6.2-Luna", images: true }] }; window.dispatchEvent(new Event("focus")); });
  await expect(page.locator("#aiModelSource")).toHaveText("Aus deinem ChatGPT-Abo.", SELF_CHECK);
  await page.locator("#aiSetupClose").click();
  await page.locator("#saveButton").click();
  await expect.poll(async () => (await stored(page))?.models?.chatgpt).toBe("gpt-6.2-luna");
  // A saved model of one way does not carry over to the other.
  await page.locator("#aiChatgptVia").click();
  await expect(page.locator("#aiModel")).toHaveValue("gpt-6.2-astra", SELF_CHECK);
  await page.locator("#aiChatgptVia").click();
  await expect(page.locator("#aiModel")).toHaveValue("gpt-6.2-luna", SELF_CHECK);

  await page.evaluate(() => { window.helperReplies["chatgpt.signOut"] = { ok: false, code: "failed", message: "x" }; });
  await page.locator("#aiChatgptSignOut").click();
  await expect(page.locator("#aiSetupStatus")).toHaveText("Die Abmeldung hat nicht geklappt. Versuche es erneut.");
  await page.evaluate(() => { window.helperReplies["chatgpt.signOut"] = { ok: true, signedIn: false, revoked: false }; window.helperReplies.status.chatgpt = { signedIn: false }; });
  await page.locator("#aiChatgptSignOut").click();
  await expect(page.locator("#aiSetupStatus")).toContainText("OpenAI hat das nicht bestätigt.");
  await expect(step(page, "signin")).toHaveAttribute("data-state", "current");
  await pick(page, "claude-code");
  await expect(page.locator("#aiSetupStatus")).toBeEmpty({ message: "a ChatGPT message does not carry over to Claude" });
});

test("the assistant sends a ChatGPT plan request to the helper's sign-in route, or to the Codex CLI when chosen", async ({ page }) => {
  await page.route("https://**", route => route.abort());
  await openOptions(page, { aiSettings: { provider: "chatgpt", keys: {}, models: {} } });
  const runOnce = async () => {
    await page.evaluate(() => {
      window.helperInstalled = true;
      window.nativePermission = true;
      window.helperReplies.run = { ok: true, text: JSON.stringify({ summary: "Answer from ChatGPT" }) };
    });
    await page.locator("#assistantButton").click();
    const dialog = page.locator("dialog.cd-assistant");
    await dialog.locator("[name='source']").fill("Kurzer Text.");
    await dialog.locator("[data-run]").click();
    await expect(dialog.locator("[data-result]")).toContainText("Answer from ChatGPT");
    await page.keyboard.press("Escape");
    return page.evaluate(() => window.helperMessages.findLast(item => item.message.type === "run").message.route);
  };
  expect(await runOnce()).toBe("chatgpt");
  await page.evaluate(() => {
    const all = JSON.parse(localStorage.getItem("settings"));
    all.aiSettings.chatgptVia = "codex";
    localStorage.setItem("settings", JSON.stringify(all));
  });
  await page.reload();
  expect(await runOnce()).toBe("codex");
});

test("when the helper does not respond, the setup keeps the download button visible and explains when to wait", async ({ page }) => {
  await openOptions(page);
  await page.addInitScript(() => { window.nativePermission = true; window.helperInstalled = true; window.helperReplies.status = { ok: false, code: "failed" }; });
  await page.reload();
  await expect(step(page, "helper")).toHaveAttribute("data-state", "error");
  await page.locator("#aiSetupOpen").click();
  await expect(step(page, "helper")).toContainText("Der OwnScreen-Helfer antwortet nicht");
  await expect(step(page, "helper")).toContainText("OwnScreen prüft automatisch weiter.");
  await expect(step(page, "helper").locator("a.step-action")).toBeVisible();
});

test("returning from the installer keeps a successful helper check when an earlier check fails late", async ({ page }) => {
  await openOptions(page);
  await page.locator("#aiSetupOpen").click();
  await page.locator("#aiHelperConnect").click();
  await expect(step(page, "helper")).toHaveAttribute("data-state", "current");
  await page.evaluate(() => {
    const send = window.chrome.runtime.sendNativeMessage;
    window.chrome.runtime.sendNativeMessage = (host, message) => {
      if (window.finishOldHelperCheck) return send(host, message);
      return new Promise((resolve, reject) => {
        window.finishOldHelperCheck = () => reject(new Error("Native host has exited."));
      });
    };
  });
  await step(page, "helper").locator("a.step-action").evaluate(link => { link.addEventListener("click", event => event.preventDefault()); link.click(); });
  await expect(step(page, "helper")).toContainText("Warte auf den Helfer");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => page.evaluate(() => Boolean(window.finishOldHelperCheck))).toBe(true);

  await page.evaluate(() => {
    window.helperInstalled = true;
    Object.assign(window.helperReplies.status, { chatgpt: { signedIn: true, models: [] } });
    window.dispatchEvent(new Event("focus"));
  });
  await expect(page.locator("#aiSetupReady")).toBeVisible();
  await page.evaluate(() => window.finishOldHelperCheck());
  await expect(page.locator("#aiSetupProgress")).toHaveText("Bereit", { timeout: 700 });
});

test("the setup keeps polling when Chrome does not answer a helper check", async ({ page }) => {
  await page.clock.install();
  await openOptions(page);
  await page.locator("#aiSetupOpen").click();
  await page.locator("#aiHelperConnect").click();
  await expect(step(page, "helper")).toHaveAttribute("data-state", "current");
  await page.evaluate(() => {
    const send = window.chrome.runtime.sendNativeMessage;
    window.chrome.runtime.sendNativeMessage = (host, message) => {
      window.chrome.runtime.sendNativeMessage = send;
      window.helperCheckWaiting = true;
      return new Promise(() => {});
    };
  });
  await page.clock.runFor(3100);
  await expect.poll(() => page.evaluate(() => window.helperCheckWaiting)).toBe(true);

  await page.evaluate(() => {
    window.helperInstalled = true;
    Object.assign(window.helperReplies.status, { chatgpt: { signedIn: true, models: [] } });
  });
  await page.clock.runFor(39000);
  await expect(page.locator("#aiSetupProgress")).toHaveText("Bereit", { timeout: 700 });
});

test("a helper that does not allow this copy of OwnScreen shows the installer download step", async ({ page }) => {
  await openOptions(page);
  await page.addInitScript(() => {
    window.nativePermission = true;
    window.chrome.runtime.id = "ocbnmakpfpdmllidmedlfecdfcnpmpfn";
    window.chrome.runtime.sendNativeMessage = async () => { throw new Error("Access to the specified native messaging host is forbidden."); };
  });
  await page.reload();
  await expect(step(page, "helper")).toHaveAttribute("data-state", "current");
  await expect(step(page, "helper").locator("a.step-action")).toHaveAttribute("href", /releases\/latest\/download\//);
  await expect(step(page, "helper").locator("code")).toHaveCount(0);
});

test("the assistant sends a plan request to the helper instead of a provider API", async ({ page }) => {
  await page.route("https://**", route => route.abort());
  await openOptions(page, { aiSettings: { provider: "claude-code", keys: {}, models: {} } });
  await page.evaluate(() => {
    window.helperInstalled = true;
    window.nativePermission = true;
    window.helperReplies.run = { ok: true, text: JSON.stringify({ summary: "Answer from Claude Code" }) };
  });
  await page.locator("#assistantButton").click();
  const dialog = page.locator("dialog.cd-assistant");
  await expect(dialog.locator("[data-connection]")).toContainText("Claude plan · sonnet");
  await expect(dialog.locator("[data-disclosure]")).toContainText("OwnScreen-Helfer");
  await dialog.locator("[name='source']").fill("Kurzer Text.");
  await dialog.locator("[data-run]").click();
  await expect(dialog.locator("[data-result]")).toContainText("Answer from Claude Code");
  const run = await page.evaluate(() => window.helperMessages.find(item => item.message.type === "run").message);
  expect(run.route).toBe("claude");
  expect(run.text).toContain("Kurzer Text.");

  await dialog.getByRole("button", { name: "Erneut ausführen" }).click();
  await page.evaluate(() => { window.helperReplies.run = { ok: false, code: "signin_required", message: "Sign in first." }; });
  await dialog.locator("[data-run]").click();
  await expect(dialog.locator("[data-status]")).toContainText("Melde dich zuerst an");
});

test("the helper panel explains why a plan needs it, links the native installer and copies a setup prompt for an AI assistant", async ({ page }) => {
  await openOptions(page, { captureDeskLanguage: "de" });
  await page.evaluate(() => {
    window.copied = [];
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.copied.push(text); } } });
  });
  await page.locator("#aiSetupOpen").click();
  const panel = page.locator("#aiSetup");
  await expect(panel).toContainText("Für ChatGPT meldet er dich bei ChatGPT an, für Claude startet er dein eigenes Claude Code.");
  await expect(panel).toContainText("Prüft sich alle paar Sekunden selbst.");
  const prompt = page.locator("#aiHelperCopyPrompt");
  await expect(prompt).toBeVisible();

  await page.locator("#aiHelperConnect").click();
  const downloadHref = await step(page, "helper").locator("a.step-action").getAttribute("href");
  expect(downloadHref).toMatch(/^https:\/\/github\.com\/Sternberg-Consulting-DE\/ownscreen\/releases\/latest\/download\//);
  await step(page, "helper").locator("a.step-action").evaluate(link => { link.addEventListener("click", event => event.preventDefault()); link.click(); });
  await expect(step(page, "helper")).toContainText("Warte auf den Helfer…");
  await prompt.click();
  await expect(page.locator("#aiSetupStatus")).toHaveText("Anleitung kopiert. Füge sie in ChatGPT, Claude oder Gemini ein.");
  const [chatgptPrompt] = await page.evaluate(() => window.copied);
  expect(chatgptPrompt).toContain(downloadHref);
  expect(chatgptPrompt).toContain("Reply in German");
  expect(chatgptPrompt).toContain("Mit ChatGPT fortfahren");
  expect(chatgptPrompt).not.toContain("codex login");
  expect(chatgptPrompt).not.toContain("get.sh");

  await page.evaluate(() => { window.helperInstalled = true; window.helperReplies.status.chatgpt = { signedIn: true, models: [] }; });
  await expect(page.locator("#aiSetupReady")).toBeVisible(SELF_CHECK);
  await expect(prompt).toBeHidden();
});

test("allowing the optional nativeMessaging permission reloads the page when Chrome withholds sendNativeMessage in the current context", async ({ page }) => {
  await serveOptions(page, true);
  await page.addInitScript(() => {
    if (!localStorage.getItem("settings")) localStorage.setItem("settings", JSON.stringify({ captureSettings: { saveDestination: "local" } }));
    const granted = () => localStorage.getItem("nativeGranted") === "1";
    const runtime = { id: "test-extension", sendMessage: async () => ({ ok: false }) };
    if (granted()) {
      runtime.sendNativeMessage = async (_host, message) => {
        if (message.type === "status") {
          return { ok: true, version: "3.0.0", chatgpt: { signedIn: false }, codex: { found: false }, claude: { found: true, version: "2.1.330", signedIn: true } };
        }
        return { ok: false, code: "failed" };
      };
    }
    window.chrome = {
      runtime,
      permissions: {
        contains: async () => granted(),
        request: async ({ permissions = [] }) => {
          if (permissions.includes("nativeMessaging")) localStorage.setItem("nativeGranted", "1");
          return true;
        },
      },
      storage: { local: {
        get: async key => {
          const all = JSON.parse(localStorage.getItem("settings"));
          return typeof key === "string" ? { [key]: all[key] } : all;
        },
        set: async update => localStorage.setItem("settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("settings")), ...update })),
      } },
    };
  });
  await page.goto("/ai-setup-options/options.html");
  await expect(page.locator("#saveButton")).toBeEnabled();
  await pick(page, "claude-code");
  await expect(page.locator("#aiSetupDialog")).toBeVisible();
  await expect(step(page, "permission")).toHaveAttribute("data-state", "current");

  await Promise.all([page.waitForNavigation(), page.locator("#aiHelperConnect").click()]);
  await expect(page.locator("#aiSetupDialog")).toBeVisible();
  await expect(page.locator('#aiProvider [data-provider="claude-code"]')).toHaveAttribute("aria-checked", "true");
  await expect(step(page, "permission")).toHaveAttribute("data-state", "done");
  await expect(step(page, "helper")).toHaveAttribute("data-state", "done");
  await expect(page.locator("#aiSetupReady")).toBeVisible();
});

test("the transcription settings choose local Whisper with its requirements or a cloud provider with the saved key", async ({ page }) => {
  await openOptions(page, { aiSettings: { provider: "gemini", keys: { gemini: "g-key" }, models: {} } });
  const section = page.locator("section[aria-labelledby='transcriptHeading']");
  await expect(section.locator("#transcriptEngine")).toHaveValue("local");
  await expect(section.locator("#whisperSize")).toHaveText("Download ca. 77 MB, mit WebGPU ca. 165 MB.");
  await expect(section.locator("#whisperDevice")).toContainText("Dieser Computer:");
  await section.locator("#whisperModel").selectOption("turbo");
  await expect(section.locator("#whisperSize")).toHaveText("Download ca. 760 MB.");
  await expect(section.locator("#whisperNeeds")).toContainText("Nur mit WebGPU");

  await section.locator("#transcriptEngine").selectOption("cloud");
  await expect(section.locator("#transcriptLocal")).toBeHidden();
  await expect(section.locator("#transcriptKeyState")).toContainText("noch kein API-Schlüssel");
  await section.locator("#transcriptProvider").selectOption("gemini");
  await expect(section.locator("#transcriptKeyState")).toHaveText("Ein API-Schlüssel für diesen Anbieter ist gespeichert.");
  await expect(section.locator("#transcriptModel")).toHaveAttribute("placeholder", "gemini-2.5-flash");
  await section.locator("#transcriptLanguage").selectOption("de");
  await page.locator("#saveButton").click();
  await expect(page.locator("#saveStatus")).toHaveText("Gespeichert.");
  expect((await stored(page)).transcription).toEqual({ engine: "cloud", localModel: "turbo", language: "de", cloudProvider: "gemini", cloudModels: {}, auto: "off", autoScope: "meetings" });

  const untranslated = await page.evaluate(async () => {
    const { translateText } = await import("/ai-setup-options/i18n.js");
    const texts = [...document.querySelectorAll("section[aria-labelledby='transcriptHeading'] :is(h2, h3, p, span:not(.i), small, button, option)")]
      .filter(node => !node.children.length).map(node => node.textContent.trim()).filter(Boolean);
    return texts.filter(text => !/^Whisper (Base|Small|Large)|^(OpenRouter|Gemini|OpenAI)$/.test(text) || text.includes("·"))
      .filter(text => ["en", "fr", "es"].some(language => translateText(text, language) === text));
  });
  expect(untranslated).toEqual([]);
});
