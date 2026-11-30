import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const extension = new URL("../chrome-extension/", import.meta.url);
async function openOptions(page, settings = {}) {
  await page.route("**/ai-setup-options/**", async route => {
    const name = new URL(route.request().url()).pathname.slice("/ai-setup-options/".length);
    const type = { js: "text/javascript", html: "text/html", css: "text/css", png: "image/png", svg: "image/svg+xml" }[name.split(".").pop()];
    if (!type || !/^[a-z\d./-]+$/i.test(name) || name.includes("..")) return route.abort();
    await route.fulfill({ contentType: type, body: await readFile(new URL(name, extension)) });
  });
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
      status: { ok: true, version: "1.0.0", chatgpt: { signedIn: false }, claude: { found: true, version: "2.1.323" }, gemini: { found: false } },
      "chatgpt.signIn": { ok: true, signedIn: true },
    };
  }, { captureSettings: { saveDestination: "local" }, ...settings });
  await page.goto("/ai-setup-options/options.html");
  await expect(page.locator("#saveButton")).toBeEnabled();
}
const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem("settings")).aiSettings);

test("the settings page sets up the AI provider, model and key, with an API key", async ({ page }) => {
  await openOptions(page);
  const section = page.locator("section[aria-labelledby='aiHeading']");
  await expect(section.getByRole("heading", { name: "KI-Assistent" })).toBeVisible();
  await expect(page.locator("#aiProvider option")).toHaveText(["ChatGPT plan", "Claude plan (Claude Code)", "OpenAI API", "Anthropic API", "Gemini API", "Ollama", "OpenRouter"]);

  await page.locator("#aiProvider").selectOption("gemini");
  await expect(page.locator("#aiModel")).toHaveAttribute("placeholder", "gemini-2.5-flash");
  await expect(page.locator("#aiKeyHint a")).toHaveAttribute("href", "https://aistudio.google.com/apikey");
  await page.locator("#aiKey").fill("gemini-test-key");
  await page.locator("#aiModel").fill("gemini-custom");
  await page.locator("#saveButton").click();
  await expect(page.locator("#saveStatus")).toHaveText("Gespeichert.");
  expect(await stored(page)).toMatchObject({ provider: "gemini", keys: { gemini: "gemini-test-key" }, models: { gemini: "gemini-custom" } });

  await page.reload();
  await expect(page.locator("#aiProvider")).toHaveValue("gemini");
  await expect(page.locator("#aiKey")).toHaveValue("gemini-test-key");
  await expect(page.locator("#aiModel")).toHaveValue("gemini-custom");

  await page.locator("#aiProvider").selectOption("ollama");
  await expect(page.locator("#aiKey")).toBeHidden();
  await page.locator("#aiBaseUrl").fill("remote ollama");
  await page.locator("#saveButton").click();
  await expect(page.locator("#saveStatus")).not.toHaveText("Gespeichert.");
  expect((await stored(page)).provider).toBe("gemini");

  await page.locator("#aiProvider").selectOption("gemini");
  await page.locator("#saveButton").click();
  await expect(page.locator("#saveStatus")).toHaveText("Gespeichert.", { timeout: 5000 });
  await page.locator("#aiRemoveKey").click();
  await expect(page.locator("#aiKey")).toHaveValue("");
  expect((await stored(page)).keys).toEqual({});
});

test("the assistant uses the provider and key saved in the settings", async ({ page }) => {
  const requests = [];
  await page.route("https://api.anthropic.com/**", async route => {
    requests.push(route.request().headers());
    await route.fulfill({ headers: { "Access-Control-Allow-Origin": "*" },
      json: { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ summary: "Saved setup works" }) }] } });
  });
  await openOptions(page, { aiSettings: { provider: "anthropic", keys: { anthropic: "saved-anthropic-key" }, models: {} } });
  await page.locator("#assistantButton").click();
  const dialog = page.locator("dialog.cd-assistant");
  await expect(dialog.locator("[name='provider']")).toHaveValue("anthropic");
  await expect(dialog.locator("[name='key']")).toHaveValue("saved-anthropic-key");
  await expect(dialog.locator("#cd-key-note")).toContainText("Einstellungen");
  await dialog.locator("[name='source']").fill("Kurzer Text.");
  await dialog.getByRole("button", { name: "Ausführen" }).click();
  await expect(dialog.locator("[data-result] textarea")).toHaveValue(/Saved setup works/);
  expect(requests[0]["x-api-key"]).toBe("saved-anthropic-key");
});

test("every text of the AI setup is translated into all interface languages", async ({ page }) => {
  await openOptions(page);
  const untranslated = await page.evaluate(async () => {
    const { translateText } = await import("/ai-setup-options/i18n.js");
    const section = document.querySelector("section[aria-labelledby='aiHeading']");
    const texts = [...section.querySelectorAll("h2, p, span:not(.i), small, a, button")]
      .filter(node => !node.children.length || node.matches("small")).map(node => node.firstChild?.textContent?.trim()).filter(Boolean);
    texts.push("Schlüssel entfernt.", "Der Schlüssel konnte nicht entfernt werden.", "Helfer wird geprüft…",
      "Claude Code 2.1.0 gefunden. Falls nötig, melde dich einmal im Terminal mit „claude“ an.",
      "Claude Code wurde nicht gefunden. Installiere es und melde dich im Terminal mit „claude“ an.");
    const brands = ["Node.js", "GitHub"];
    return texts.filter(text => !brands.includes(text)).filter(text => ["en", "fr", "es"].some(language => translateText(text, language) === text));
  });
  expect(untranslated).toEqual([]);
});

test("plans run through the OwnScreen helper: allow it, install it, then sign in with ChatGPT or use Claude Code", async ({ page }) => {
  await openOptions(page);
  const state = page.locator("#aiHelperState");
  await expect(page.locator("#aiProvider")).toHaveValue("chatgpt");
  await expect(page.locator("#aiKey")).toBeHidden();
  await expect(state).toHaveText("Erlaube OwnScreen, den Helfer auf diesem Computer zu verwenden.");

  await page.locator("#aiHelperConnect").click();
  await expect(state).toHaveText("Der OwnScreen-Helfer ist auf diesem Computer noch nicht installiert.");
  await expect(page.locator("#aiHelperInstall")).toHaveAttribute("open", "");
  await expect(page.locator("#aiHelperCommand")).toHaveText(/^(curl -fsSL https:\/\/raw\.githubusercontent\.com\/Sternberg-Consulting-DE\/ownscreen\/main\/helper\/get\.sh \| sh|irm https:\/\/raw\.githubusercontent\.com\/Sternberg-Consulting-DE\/ownscreen\/main\/helper\/get\.ps1 \| iex)$/);

  await page.evaluate(() => { window.helperInstalled = true; });
  await page.locator("#aiHelperCheck").click();
  await expect(state).toHaveText("Melde dich mit deinem ChatGPT-Konto an (Plus oder Pro).");
  const signIn = page.locator("#aiChatGPTSignIn");
  await expect(signIn).toHaveAttribute("data-oai-siwc-button", "");
  await page.evaluate(() => { window.helperReplies.status.chatgpt = { signedIn: true, models: ["gpt-6.2-sol", "gpt-6.1-sol"] }; });
  await signIn.click();
  await expect(state).toHaveText("Mit deinem ChatGPT-Abo angemeldet.");
  await expect(page.locator("#aiPlanUsage a")).toHaveAttribute("href", "https://chatgpt.com/settings/usage");
  await expect(page.locator("#aiModelList option")).toHaveCount(2);
  expect(await page.evaluate(() => window.helperMessages.map(item => item.message.type))).toContain("chatgpt.signIn");
  expect(await page.evaluate(() => window.helperMessages[0].host)).toBe("com.sternberg_consulting.ownscreen");

  await page.locator("#aiProvider").selectOption("claude-code");
  await expect(state).toHaveText("Claude Code 2.1.323 gefunden. Falls nötig, melde dich einmal im Terminal mit „claude“ an.");
  await expect(page.locator("#aiChatGPTSignIn")).toBeHidden();
  await page.evaluate(() => { window.helperReplies.status.claude = { found: false }; });
  await page.locator("#aiProvider").selectOption("chatgpt");
  await page.locator("#aiHelperCheck").click();
  await page.locator("#aiProvider").selectOption("claude-code");
  await expect(state).toHaveText("Claude Code wurde nicht gefunden. Installiere es und melde dich im Terminal mit „claude“ an.");
  await page.locator("#aiProvider").selectOption("openai");
  await expect(page.locator("#aiHelperPanel")).toBeHidden();
  await expect(page.locator("#aiKey")).toBeVisible();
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
  await expect(dialog.locator("[name='provider']")).toHaveValue("claude-code");
  await expect(dialog.locator("[name='key']")).toBeHidden();
  await expect(dialog.locator("[data-disclosure]")).toContainText("OwnScreen-Helfer");
  await dialog.locator("[name='source']").fill("Kurzer Text.");
  await dialog.getByRole("button", { name: "Ausführen" }).click();
  await expect(dialog.locator("[data-result] textarea")).toHaveValue(/Answer from Claude Code/);
  const run = await page.evaluate(() => window.helperMessages.find(item => item.message.type === "run").message);
  expect(run.route).toBe("claude");
  expect(run.text).toContain("Kurzer Text.");

  await page.evaluate(() => { window.helperReplies.run = { ok: false, code: "signin_required", message: "Sign in first." }; });
  await dialog.getByRole("button", { name: "Ausführen" }).click();
  await expect(dialog.locator("[data-status]")).toContainText("Melde dich zuerst an");
});

test("the helper panel explains why a plan needs it and copies the install command and a setup prompt for an AI assistant", async ({ page }) => {
  await openOptions(page, { captureDeskLanguage: "de" });
  await page.evaluate(() => {
    window.copied = [];
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.copied.push(text); } } });
  });
  const panel = page.locator("#aiHelperPanel");
  await expect(panel).toContainText("ChatGPT und Claude lassen ihr Abo nicht direkt in fremden Apps nutzen.");
  await expect(panel).toContainText("Mit einem API-Schlüssel brauchst du keinen Helfer.");
  const prompt = page.locator("#aiHelperCopyPrompt");
  await expect(prompt).toBeHidden();

  await page.locator("#aiHelperConnect").click();
  await expect(prompt).toBeVisible();
  await page.locator("#aiHelperCopyCommand").click();
  await expect(page.locator("#aiStatus")).toHaveText("Befehl kopiert.");
  await prompt.click();
  await expect(page.locator("#aiStatus")).toHaveText("Anleitung kopiert. Füge sie in ChatGPT, Claude oder Gemini ein.");
  const [command, chatgptPrompt] = await page.evaluate(() => window.copied);
  expect(command).toBe(await page.locator("#aiHelperCommand").textContent());
  expect(chatgptPrompt).toContain(command);
  expect(chatgptPrompt).toContain("Reply in German");
  expect(chatgptPrompt).toContain("Mit ChatGPT anmelden");

  await page.evaluate(() => { window.helperInstalled = true; });
  await page.locator("#aiHelperCheck").click();
  await expect(page.locator("#aiChatGPTSignIn")).toBeVisible();
  await expect(prompt).toBeHidden();
  await page.locator("#aiProvider").selectOption("claude-code");
  await expect(prompt).toBeHidden();
  await page.evaluate(() => { window.helperReplies.status.claude = { found: false }; });
  await page.locator("#aiProvider").selectOption("chatgpt");
  await page.locator("#aiHelperCheck").click();
  await page.locator("#aiProvider").selectOption("claude-code");
  await expect(prompt).toBeVisible();
  await prompt.click();
  expect(await page.evaluate(() => window.copied.at(-1))).toContain("Claude Code");
});
