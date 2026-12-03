import assert from "node:assert/strict";
import test from "node:test";
import { AI_PROVIDERS } from "../chrome-extension/ai-providers.js";
import { AI_SETTINGS_KEY, aiSetupFor, loadAISettings, normalizeAISettings, saveAISettings } from "../chrome-extension/ai-settings.js";

const memoryStorage = (initial = {}) => {
  const data = { ...initial };
  return { data, get: async key => ({ [key]: data[key] }), set: async update => Object.assign(data, update) };
};

test("the AI setup offers the ChatGPT, Claude and Gemini plans first, then API keys and Ollama", () => {
  assert.deepEqual(Object.keys(AI_PROVIDERS), ["chatgpt", "claude-code", "openai", "anthropic", "gemini", "ollama", "openrouter"]);
  assert.equal(normalizeAISettings().provider, "chatgpt");
});

test("saved AI settings keep one key per provider and drop anything unsafe", () => {
  const settings = normalizeAISettings({
    provider: "gemini",
    models: { gemini: " gemini-custom ", openai: "bad model name", anthropic: AI_PROVIDERS.anthropic.model },
    keys: { openai: " sk-openai ", gemini: "g-key", ollama: "never-stored", chatgpt: "never-stored", unknown: "x", anthropic: 42 },
    baseUrl: "http://127.0.0.1:11500/",
  });
  assert.deepEqual(settings, {
    provider: "gemini",
    models: { gemini: "gemini-custom" },
    keys: { openai: "sk-openai", gemini: "g-key" },
    chatgptVia: "signin",
    baseUrl: "http://127.0.0.1:11500",
    transcription: { engine: "local", localModel: "base", language: "auto", cloudProvider: "openrouter", cloudModels: {}, auto: "off", autoScope: "meetings" },
  });
  assert.equal(normalizeAISettings({ provider: "evil" }).provider, "chatgpt");
  assert.equal(normalizeAISettings({ chatgptVia: "codex" }).chatgptVia, "codex", "the Codex CLI stays a choice for the ChatGPT plan");
  assert.equal(normalizeAISettings({ chatgptVia: "evil" }).chatgptVia, "signin");
  assert.equal(normalizeAISettings({ baseUrl: "https://remote.example.test" }).baseUrl, AI_PROVIDERS.ollama.url);
});

test("the assistant setup for a provider uses its saved key and model or the defaults", () => {
  const settings = normalizeAISettings({ provider: "anthropic", models: { anthropic: "claude-custom" }, keys: { anthropic: "a-key" } });
  assert.deepEqual(aiSetupFor(settings, "anthropic"), { provider: "anthropic", model: "claude-custom", key: "a-key", baseUrl: AI_PROVIDERS.ollama.url, chatgptVia: "signin" });
  assert.deepEqual(aiSetupFor(settings, "openai"), { provider: "openai", model: AI_PROVIDERS.openai.model, key: "", baseUrl: AI_PROVIDERS.ollama.url, chatgptVia: "signin" });
});

test("AI settings are stored only in local extension storage and load safely without it", async () => {
  const storage = memoryStorage();
  await saveAISettings({ provider: "openai", keys: { openai: "sk-1" } }, storage);
  assert.deepEqual(storage.data[AI_SETTINGS_KEY].keys, { openai: "sk-1" });
  assert.deepEqual((await loadAISettings(storage)).keys, { openai: "sk-1" });
  assert.equal((await loadAISettings(storage)).configured, true, "a saved setup counts as configured");
  assert.equal((await loadAISettings(memoryStorage())).configured, false, "until the settings are saved once, the assistant asks to set it up");
  assert.equal((await loadAISettings(null)).provider, "chatgpt");
  assert.equal((await loadAISettings({ get: async () => { throw new Error("blocked"); } })).provider, "chatgpt");
});
