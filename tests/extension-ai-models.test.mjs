import assert from "node:assert/strict";
import test from "node:test";
import { loadModels, openRouterReasoning, recommendedModel } from "../chrome-extension/ai-models.js";

const calls = [];
const fetcher = replies => async (url, init = {}) => {
  calls.push({ url: String(url), headers: new Headers(init.headers), init });
  const reply = replies[String(url)];
  if (reply instanceof Response) return reply;
  return reply ? Response.json(reply) : new Response("", { status: 404 });
};

test("OpenRouter lists its live models with prices per million tokens, OwnScreen's recommendations first, and needs no key to list them", async () => {
  calls.length = 0;
  const models = await loadModels({ provider: "openrouter", key: "" }, { fetcher: fetcher({ "https://openrouter.ai/api/v1/models": { data: [
    { id: "meta-llama/llama-3.3-70b-instruct", name: "Meta: Llama 3.3 70B Instruct", description: "Open model", pricing: { prompt: "0.0000001", completion: "0.0000003" }, architecture: { input_modalities: ["text"] } },
    { id: "google/gemini-2.5-flash", name: "Google: Gemini 2.5 Flash", description: "Fast", pricing: { prompt: "0.0000003", completion: "0.0000025" }, architecture: { input_modalities: ["text", "image"] } },
    { id: "some/model:free", name: "Some: Model (free)", pricing: { prompt: "0", completion: "0" }, architecture: { input_modalities: ["text"] } },
    { id: "not a valid id", name: "Broken" },
  ] } }) });
  assert.deepEqual(models.map(model => model.id), ["google/gemini-2.5-flash", "meta-llama/llama-3.3-70b-instruct", "some/model:free"]);
  const [flash, llama, free] = models;
  assert.equal(flash.recommended, true);
  assert.equal(flash.images, true);
  assert.equal(flash.price, "$0.30 / $2.50");
  assert.equal(flash.name, "Gemini 2.5 Flash", "the provider prefix is left out of the name");
  assert.ok(flash.note, "a recommendation says why");
  assert.equal(llama.recommended, false);
  assert.equal(llama.images, false);
  assert.equal(free.free, true);
  assert.equal(free.price, "");
  assert.equal(calls[0].headers.get("authorization"), null);
  assert.equal(calls[0].init.credentials, "omit");
});

test("API providers list the models the key can use; a rejected key is reported as such", async () => {
  calls.length = 0;
  const anthropic = await loadModels({ provider: "anthropic", key: "sk-ant" }, { fetcher: fetcher({ "https://api.anthropic.com/v1/models?limit=100": { data: [
    { id: "claude-opus-5-5", display_name: "Claude Opus 5.5" }, { id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5" }] } }) });
  assert.deepEqual(anthropic.map(model => [model.id, model.recommended]), [["claude-haiku-5-5", true], ["claude-opus-5-5", false]]);
  assert.equal(calls[0].headers.get("x-api-key"), "sk-ant");
  assert.equal(calls[0].headers.get("anthropic-dangerous-direct-browser-access"), "true");

  const openai = await loadModels({ provider: "openai", key: "sk" }, { fetcher: fetcher({ "https://api.openai.com/v1/models": { data: [
    { id: "gpt-4.1" }, { id: "text-embedding-3-small" }, { id: "gpt-4.1-mini" }, { id: "dall-e-3" }, { id: "whisper-1" }] } }) });
  assert.deepEqual(openai.map(model => model.id), ["gpt-4.1-mini", "gpt-4.1"], "only chat models, the recommended one first");
  assert.equal(calls.at(-1).headers.get("authorization"), "Bearer sk");

  const gemini = await loadModels({ provider: "gemini", key: "g" }, { fetcher: fetcher({ "https://generativelanguage.googleapis.com/v1beta/openai/models": { data: [
    { id: "models/gemini-2.5-pro" }, { id: "models/gemini-2.5-flash" }, { id: "models/text-embedding-004" }] } }) });
  assert.deepEqual(gemini.map(model => model.id), ["gemini-2.5-flash", "gemini-2.5-pro"]);

  await assert.rejects(loadModels({ provider: "openai", key: "bad" }, { fetcher: fetcher({ "https://api.openai.com/v1/models": new Response("", { status: 401 }) }) }), { code: "key" });
  await assert.rejects(loadModels({ provider: "openai", key: "" }, { fetcher: fetcher({}) }), { code: "key" }, "no request without a key");
  await assert.rejects(loadModels({ provider: "openai", key: "k" }, { fetcher: async () => { throw new TypeError("offline"); } }), { code: "offline" });
});

test("Ollama lists the downloaded models and suggests recommended ones to download", async () => {
  const models = await loadModels({ provider: "ollama", baseUrl: "http://127.0.0.1:11434" }, { fetcher: fetcher({ "http://127.0.0.1:11434/api/tags": { models: [
    { name: "llama3.2:3b", size: 2019393189 }, { name: "gemma3:4b", size: 3338801804 }] } }) });
  assert.deepEqual(models.map(model => [model.id, model.installed, model.recommended]), [["gemma3:4b", true, true], ["llama3.2:3b", true, false], ["gemma3:12b", false, true]]);
  assert.equal(models[0].size, "3.3 GB");
  await assert.rejects(loadModels({ provider: "ollama", baseUrl: "http://127.0.0.1:11434" }, { fetcher: async () => { throw new TypeError("refused"); } }), { code: "offline" });
  await assert.rejects(loadModels({ provider: "ollama", baseUrl: "http://127.0.0.1:11434" }, { fetcher: fetcher({ "http://127.0.0.1:11434/api/tags": new Response("", { status: 403 }) }) }), { code: "origin" });
});

test("plans list the models of their route: ChatGPT's or the Codex CLI's catalog from the helper, Claude Code's model families", async () => {
  const signedIn = await loadModels({ provider: "chatgpt" }, { helperStatus: { chatgpt: { signedIn: true, models: [{ id: "gpt-6.2-luna", name: "GPT-6.2-Luna", images: true }] },
    codex: { found: true, models: [{ id: "codex-only", name: "Codex only" }] } } });
  assert.deepEqual(signedIn.map(model => model.id), ["gpt-6.2-luna"], "Sign in with ChatGPT lists the models of the signed-in account");
  const codex = await loadModels({ provider: "chatgpt", chatgptVia: "codex" }, { helperStatus: { codex: { found: true, models: [
    { id: "gpt-6.2-astra", name: "GPT-6.2-Astra", description: "Most capable", images: true }, { id: "gpt-6.2-sol", name: "GPT-6.2-Sol", description: "Fast", images: true }] } } });
  // Plan models change too often for a recommendation: the CLI's own order, none marked.
  assert.deepEqual(codex.map(model => [model.id, model.recommended]), [["gpt-6.2-astra", false], ["gpt-6.2-sol", false]]);
  assert.deepEqual((await loadModels({ provider: "chatgpt" }, { helperStatus: null })).map(model => [model.id, model.recommended]), [["gpt-6.2-sol", false]], "without the helper, the default model still shows");
  assert.deepEqual((await loadModels({ provider: "claude-code" }, {})).map(model => [model.id, model.recommended]), [["sonnet", false], ["opus", false], ["haiku", false]]);
  assert.equal(recommendedModel("claude-code"), "sonnet");
  assert.equal(recommendedModel("ollama"), "gemma3:4b");
});

test("OpenRouter recommends the newest Kimi first, then the newest model of each family, and knows how to turn thinking off", async () => {
  const entry = (id, created, reasoning) => ({ id, name: id, created, reasoning, pricing: { prompt: "0.0000001", completion: "0.0000005" }, architecture: { input_modalities: ["text"] } });
  const replies = { "https://openrouter.ai/api/v1/models": { data: [
    entry("google/gemini-3.6-flash", 30), entry("google/gemini-3.8-flash", 50), entry("google/gemini-3.8-flash:batch", 50),
    entry("~moonshotai/kimi-latest", 60, { mandatory: false, supported_efforts: ["max", "none"] }),
    entry("anthropic/claude-haiku-5.5", 40, { mandatory: false, supported_efforts: ["high"] }),
    entry("vendor/thinker", 70, { mandatory: true, supported_efforts: ["high"] }),
  ] } };
  const listFetcher = fetcher(replies);
  const models = await loadModels({ provider: "openrouter" }, { fetcher: listFetcher });
  assert.deepEqual(models.map(model => [model.id, model.recommended]), [
    ["~moonshotai/kimi-latest", true], ["google/gemini-3.8-flash", true], ["anthropic/claude-haiku-5.5", true],
    ["vendor/thinker", false], ["google/gemini-3.6-flash", false]], "newest first; batch variants are left out");
  assert.deepEqual(await openRouterReasoning("~moonshotai/kimi-latest", { fetcher: listFetcher }), { effort: "none" });
  assert.deepEqual(await openRouterReasoning("anthropic/claude-haiku-5.5", { fetcher: listFetcher }), { enabled: false });
  assert.equal(await openRouterReasoning("vendor/thinker", { fetcher: listFetcher }), undefined, "mandatory thinking stays on");
  assert.equal(await openRouterReasoning("unknown/model", { fetcher: listFetcher }), undefined);
  assert.equal(await openRouterReasoning("a/b", { fetcher: async () => { throw new TypeError("offline"); } }), undefined, "offline, the request goes without the field");
});
