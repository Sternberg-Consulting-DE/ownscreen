import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const extension = new URL("../chrome-extension/", import.meta.url);
async function assistant(page, locale = "en") {
  await page.route("**/assistant-fixture/**", async route => {
    const name = new URL(route.request().url()).pathname.split("/").pop();
    if (name === "index.html") return route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"></head><body><button id="open">Open</button><script type="module">import {openAssistant} from "./assist-panel.js"; document.querySelector("#open").onclick=()=>openAssistant();</script></body></html>` });
    if (!["assist-panel.js", "ai-providers.js", "ai-settings.js", "ai-helper.js", "assist-panel.css"].includes(name)) return route.abort();
    await route.fulfill({ contentType: name.endsWith(".css") ? "text/css" : "text/javascript", body: await readFile(new URL(name, extension)) });
  });
  await page.goto("/assistant-fixture/index.html");
  await page.locator("#open").click();
  await expect(page.locator("dialog")).toBeVisible();
}

test("the server-free AI assistant makes a request only on submit and forgets the key when closed", async ({ page }) => {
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
  await assistant(page, "fr");
  await expect(page.getByRole("heading", { name: "Assistant IA" })).toBeVisible();
  await page.locator("[name='provider']").selectOption("anthropic");
  await page.locator("[name='key']").fill("synthetic-test-key");
  await page.locator("[name='source']").fill("Un court texte de test.");
  expect(requests).toHaveLength(0);
  await page.getByRole("button", { name: "Exécuter" }).click();
  await expect(page.locator("[data-result] textarea")).toHaveValue("Enregistrement\n\nFixture summary");
  expect(requests).toHaveLength(1);
  expect(requests[0].headers["x-api-key"]).toBe("synthetic-test-key");
  expect(JSON.stringify(requests[0].body)).toContain("Un court texte de test.");
  await page.getByRole("button", { name: "Fermer" }).click();
  await page.locator("#open").click();
  await expect(page.locator("[name='key']")).toHaveValue("");
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain("synthetic-test-key");
});

test("Ollama hides the key and rejects addresses outside the local machine before a request", async ({ page }) => {
  await assistant(page, "es");
  await expect(page.getByRole("heading", { name: "Asistente de IA" })).toBeVisible();
  await page.locator("[name='provider']").selectOption("ollama");
  await expect(page.locator("[name='key']")).toBeHidden();
  await page.locator("[name='baseUrl']").fill("https://remote.example.test");
  await page.locator("[name='source']").fill("Texto de prueba.");
  await page.getByRole("button", { name: "Ejecutar" }).click();
  await expect(page.locator("[data-status]")).toContainText("dirección local de Ollama");
});

test("Firefox asks for AI data permission and checks it again before sending", async ({ page }) => {
  await page.addInitScript(() => {
    const grants = { requested: false, retained: false };
    const requests = [];
    globalThis.fixtureConsent = { grants, requests };
    globalThis.browser = {
      runtime: {
        getManifest: () => ({ browser_specific_settings: { gecko: { data_collection_permissions: { required: ["none"] } } } }),
      },
      permissions: {
        request: async permissions => {
          requests.push(permissions);
          return grants.requested;
        },
        contains: async () => grants.retained,
      },
    };
  });
  const sent = [];
  await page.route("https://openrouter.ai/**", async route => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ headers: {
      "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST",
      "Access-Control-Allow-Headers": "authorization,content-type,x-title",
    }, status: 204 });
    sent.push(route.request().postDataJSON());
    await route.fulfill({ headers: { "Access-Control-Allow-Origin": "*" },
      json: { choices: [{ message: { content: JSON.stringify({ summary: "Fixture summary" }) } }] } });
  });
  await assistant(page);
  await page.locator("[name='provider']").selectOption("openrouter");
  await page.locator("[name='key']").fill("synthetic-test-key");
  await page.locator("[name='source']").fill("Selected test content.");
  const run = page.getByRole("button", { name: "Run" });
  const status = page.getByRole("status");
  await expect(page.locator("[data-disclosure]")).toContainText("Your API key, selected content and any attached capture name go to OpenRouter.");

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
  await expect(page.locator("[data-result] textarea")).toHaveValue(/Fixture summary/);
  expect(sent).toHaveLength(1);
  expect(JSON.stringify(sent[0])).toContain("Selected test content.");

  await page.locator("[name='provider']").selectOption("ollama");
  await page.evaluate(() => { globalThis.fixtureConsent.grants.requested = false; });
  await run.click();
  await expect(status).toHaveText("Access to the selected provider was declined.");
  expect(await page.evaluate(() => globalThis.fixtureConsent.requests.at(-1))).toEqual({ origins: ["http://127.0.0.1/*"] });
});
