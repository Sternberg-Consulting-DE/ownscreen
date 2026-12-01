import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const extension = new URL("../chrome-extension/", import.meta.url);
// The dialog uses the AI setup saved in the settings; this fake storage holds it.
async function assistant(page, locale = "en", aiSettings) {
  await page.addInitScript(aiSettings => {
    globalThis.savedAISettings = aiSettings;
    globalThis.chrome = { storage: { local: { get: async key => ({ [key]: globalThis.savedAISettings }) } } };
  }, aiSettings);
  await page.route("**/assistant-fixture/**", async route => {
    const name = new URL(route.request().url()).pathname.split("/").pop();
    if (name === "index.html") return route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"></head><body><button id="open">Open</button><script type="module">import {openAssistant} from "./assist-panel.js"; document.querySelector("#open").onclick=()=>openAssistant();</script></body></html>` });
    if (!["assist-panel.js", "ai-providers.js", "ai-settings.js", "ai-helper.js", "ai-models.js", "ai-access.js", "ai-transcribe.js", "transcript-core.js", "assist-panel.css"].includes(name)) return route.abort();
    await route.fulfill({ contentType: name.endsWith(".css") ? "text/css" : "text/javascript", body: await readFile(new URL(name, extension)) });
  });
  await page.goto("/assistant-fixture/index.html");
  await page.locator("#open").click();
  await expect(page.locator("dialog")).toBeVisible();
}

test("the server-free AI assistant uses the saved key, makes a request only on submit and keeps nothing in page storage", async ({ page }) => {
  const requests = [];
  await page.route("https://api.anthropic.com/**", async route => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ headers: {
      "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST",
      "Access-Control-Allow-Headers": "content-type,anthropic-version,x-api-key,anthropic-dangerous-direct-browser-access",
    }, status: 204 });
    requests.push({ headers: route.request().headers(), body: route.request().postDataJSON() });
    await route.fulfill({ headers: { "Access-Control-Allow-Origin": "*" },
      json: { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ summary: "Fixture summary" }) }] } });
  });
  await assistant(page, "fr", { provider: "anthropic", keys: { anthropic: "synthetic-test-key" }, models: {} });
  await expect(page.getByRole("heading", { name: "Assistant IA", exact: true })).toBeVisible();
  await expect(page.locator("[name='provider'], [name='key']")).toHaveCount(0);
  await page.locator("[name='source']").fill("Un court texte de test.");
  expect(requests).toHaveLength(0);
  await page.getByRole("button", { name: "Résumer" }).last().click();
  await expect(page.locator("[data-result] h3")).toHaveText("Enregistrement");
  await expect(page.locator("[data-result]")).toContainText("Fixture summary");
  expect(requests).toHaveLength(1);
  expect(requests[0].headers["x-api-key"]).toBe("synthetic-test-key");
  expect(JSON.stringify(requests[0].body)).toContain("Un court texte de test.");
  await page.getByRole("button", { name: "Fermer" }).click();
  await expect(page.locator("dialog")).toHaveCount(0);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain("synthetic-test-key");
});

test("Ollama needs no key, and a saved address outside this computer is never used", async ({ page }) => {
  const remote = [], local = [];
  await page.route("https://remote.example.test/**", route => { remote.push(route.request().url()); return route.abort(); });
  await page.route("http://127.0.0.1:11434/**", route => { local.push(route.request().url()); return route.abort(); });
  await assistant(page, "es", { provider: "ollama", keys: {}, models: {}, baseUrl: "https://remote.example.test" });
  await expect(page.getByRole("heading", { name: "Asistente de IA", exact: true })).toBeVisible();
  await expect(page.locator("[data-disclosure]")).toContainText("Ollama en este equipo");
  await page.locator("[name='source']").fill("Texto de prueba.");
  await page.locator("[data-run]").click();
  await expect(page.locator("[data-status]")).not.toHaveText(/Enviando/);
  expect(remote).toEqual([]);
  expect(local[0]).toBe("http://127.0.0.1:11434/api/chat");
});

test("Firefox asks for AI data permission and checks it again before sending", async ({ page }) => {
  await page.addInitScript(() => {
    const grants = { requested: false, retained: false, origins: new Set() };
    const requests = [];
    globalThis.fixtureConsent = { grants, requests };
    globalThis.browser = {
      runtime: {
        getManifest: () => ({ browser_specific_settings: { gecko: { data_collection_permissions: { required: ["none"] } } } }),
      },
      permissions: {
        // Like the browser: granted origins stay granted, data consent can be withdrawn.
        request: async permissions => {
          requests.push(permissions);
          if (grants.requested) for (const origin of permissions.origins || []) grants.origins.add(origin);
          return grants.requested;
        },
        contains: async permissions => (permissions.origins || []).every(origin => grants.origins.has(origin)) &&
          (!permissions.data_collection || grants.retained),
      },
    };
  });
  const sent = [];
  await page.route("https://openrouter.ai/**", async route => {
    // The public model list carries no user data.
    if (route.request().url().endsWith("/api/v1/models")) return route.fulfill({ headers: { "Access-Control-Allow-Origin": "*" }, json: { data: [] } });
    if (route.request().method() === "OPTIONS") return route.fulfill({ headers: {
      "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST",
      "Access-Control-Allow-Headers": "authorization,content-type,x-title",
    }, status: 204 });
    sent.push(route.request().postDataJSON());
    await route.fulfill({ headers: { "Access-Control-Allow-Origin": "*" },
      json: { choices: [{ message: { content: JSON.stringify({ summary: "Fixture summary" }) } }] } });
  });
  await assistant(page, "en", { provider: "openrouter", keys: { openrouter: "synthetic-test-key" }, models: {} });
  await page.locator("[name='source']").fill("Selected test content.");
  const run = page.locator("[data-run]");
  const status = page.locator("[data-status]");
  await expect(page.locator("[data-disclosure]")).toContainText("The selected content and any attached capture name go to OpenRouter.");

  await run.click();
  await expect(status).toHaveText("Access to the selected provider was declined.");
  expect(sent).toHaveLength(0);
  expect(await page.evaluate(() => globalThis.fixtureConsent.requests)).toEqual([{
    origins: ["https://openrouter.ai/*"],
    data_collection: ["authenticationInfo", "personalCommunications", "personallyIdentifyingInfo", "websiteContent"],
  }]);

  await page.evaluate(() => { globalThis.fixtureConsent.grants.requested = true; });
  await run.click();
  await expect(status).toHaveText("Access to the selected provider was declined.");
  expect(sent).toHaveLength(0);

  await page.evaluate(() => { globalThis.fixtureConsent.grants.retained = true; });
  await run.click();
  await expect(page.locator("[data-result]")).toContainText("Fixture summary");
  expect(sent).toHaveLength(1);
  expect(JSON.stringify(sent[0])).toContain("Selected test content.");

  // Ollama asks only for the local address, without data permissions.
  await page.getByRole("button", { name: "Close" }).click();
  await page.evaluate(() => { globalThis.savedAISettings = { provider: "ollama", keys: {}, models: {} }; globalThis.fixtureConsent.grants.requested = false; });
  await page.locator("#open").click();
  await page.locator("[name='source']").fill("Selected test content.");
  await page.locator("[data-run]").click();
  await expect(page.locator("[data-status]")).toHaveText("Access to the selected provider was declined.");
  expect(await page.evaluate(() => globalThis.fixtureConsent.requests.at(-1))).toEqual({ origins: ["http://127.0.0.1/*"] });
});
