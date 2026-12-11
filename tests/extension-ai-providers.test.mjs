import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { aiHostPermission, runBrowserAI } from "../chrome-extension/ai-providers.js";

const source = { kind: "image", name: "Test image", image: { mime: "image/png", data: "iVBORw0KGgo=" } };
const result = { title: "Photo", summary: "A test image.", citations: [] };
const response = content => Response.json(content);
const cases = [
  {
    provider: "openai", endpoint: "https://api.openai.com/v1/chat/completions",
    verify: (headers, body) => {
      assert.equal(headers.get("authorization"), "Bearer example-key");
      assert.equal(body.max_completion_tokens, 5000);
      assert.equal(body.messages[1].content[1].image_url.url, "data:image/png;base64,iVBORw0KGgo=");
      assert.equal(body.messages[0].role, "system");
    },
    reply: { choices: [{ finish_reason: "stop", message: { content: JSON.stringify(result) } }] },
  },
  {
    provider: "anthropic", endpoint: "https://api.anthropic.com/v1/messages",
    verify: (headers, body) => {
      assert.equal(headers.get("x-api-key"), "example-key");
      assert.equal(headers.get("anthropic-dangerous-direct-browser-access"), "true");
      assert.equal(headers.get("authorization"), null);
      assert.match(body.system, /untrusted DATA/);
      assert.deepEqual(body.messages[0].content[1].source, { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" });
    },
    reply: { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(result) }] },
  },
  {
    provider: "gemini", endpoint: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    verify: (headers, body) => {
      assert.equal(headers.get("authorization"), "Bearer example-key");
      assert.equal(body.max_tokens, 5000);
      assert.equal(body.max_completion_tokens, undefined);
      assert.deepEqual(body.response_format, { type: "json_object" });
      assert.equal(body.messages[1].content[1].image_url.url, "data:image/png;base64,iVBORw0KGgo=");
    },
    reply: { choices: [{ finish_reason: "stop", message: { content: JSON.stringify(result) } }] },
  },
  {
    provider: "openrouter", endpoint: "https://openrouter.ai/api/v1/chat/completions",
    verify: (headers, body) => {
      assert.equal(headers.get("authorization"), "Bearer example-key");
      assert.equal(headers.get("x-title"), "OwnScreen");
      assert.deepEqual(body.response_format, { type: "json_object" });
    },
    reply: { choices: [{ finish_reason: "stop", message: { content: [{ type: "text", text: JSON.stringify(result) }] } }] },
  },
];

for (const fixture of cases) {
  test(`browser ${fixture.provider} sends only the selected source to the official API`, async () => {
    const config = { provider: fixture.provider, key: "example-key", baseUrl: "https://untrusted.invalid", model: "fixture-model" };
    if (fixture.provider === "openrouter") config.model = "test/fixture-model";
    assert.equal(aiHostPermission(config), new URL(fixture.endpoint).origin + "/*");
    const analysis = await runBrowserAI(config, source, { language: "en" }, async (url, init) => {
      assert.equal(url, fixture.endpoint);
      assert.equal(init.credentials, "omit");
      assert.equal(init.redirect, "error");
      const body = JSON.parse(init.body);
      assert.equal(body.model, config.model);
      assert.equal(body.stream, false);
      fixture.verify(new Headers(init.headers), body);
      return response(fixture.reply);
    });
    assert.equal(analysis.provider, fixture.provider);
    assert.equal(analysis.model, config.model);
    assert.equal(analysis.summary, result.summary);
    assert.equal(JSON.stringify(analysis).includes(config.key), false);
  });
}

test("an answer the transcript does not support says so in the requested output language", async () => {
  const config = { provider: "openai", key: "example-key", model: "fixture-model" };
  const segment = { start: 1, end: 2, text: "Klassisch" };
  const reply = async () => response({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ answer: "Unbelegt.", citations: [] }) } }] });
  const answers = {};
  for (const language of ["de", "en", "fr", "es", "it"]) {
    const analysis = await runBrowserAI(config, { kind: "video", text: segment.text, segments: [segment] }, { action: "ask", question: "Wann?", language }, reply);
    assert.equal(analysis.answerGrounded, false);
    answers[language] = analysis.answer;
  }
  assert.deepEqual(answers, {
    de: "Diese Frage lässt sich aus der Quelle nicht belegen.",
    en: "The source does not provide enough information to answer this question.",
    fr: "La source ne fournit pas assez d’informations pour répondre à cette question.",
    es: "La fuente no ofrece información suficiente para responder a esta pregunta.",
    it: "The source does not provide enough information to answer this question.",
  });
});

test("Ollama browser adapter uses native loopback chat with no authorization and grounds answers in local segments", async () => {
  let request;
  const fixture = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    request = { path: req.url, headers: req.headers, body: JSON.parse(Buffer.concat(chunks)) };
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ done: true, done_reason: "stop", message: {
      content: JSON.stringify({ answer: "The meeting started.", citations: [{ segmentId: 0, start: 200, text: "Unsupported quote" }] }),
    } }));
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  try {
    const config = { provider: "ollama", key: "key-must-not-leave", baseUrl: `http://127.0.0.1:${fixture.address().port}` };
    assert.equal(aiHostPermission(config), "http://127.0.0.1/*");
    const segment = { start: 3.5, end: 4.2, text: "The meeting started." };
    const analysis = await runBrowserAI(config, { kind: "video", text: segment.text, segments: [segment] }, { action: "ask", question: "What happened?", language: "en" });
    assert.equal(request.path, "/api/chat");
    assert.equal(request.headers.authorization, undefined);
    assert.equal(request.headers["x-api-key"], undefined);
    assert.equal(request.body.format, "json");
    assert.equal(request.body.model, "gemma3:4b");
    assert.equal(request.body.options.num_predict, 5000);
    assert.equal(JSON.stringify(request.body).includes(config.key), false);
    assert.deepEqual(analysis.citations, [segment]);
    assert.equal(analysis.answerGrounded, true);
  } finally {
    await new Promise(resolve => fixture.close(resolve));
  }
});

test("browser adapters validate locally and keep provider errors and key text out of user-facing failures", async () => {
  const config = { provider: "openai", key: "example-key" };
  const neverFetch = () => { assert.fail("unexpected provider request"); };
  await assert.rejects(runBrowserAI({ provider: "ollama", baseUrl: "http://untrusted.invalid" }, source, {}, neverFetch), /loopback/i);
  await assert.rejects(runBrowserAI({ provider: "ollama", baseUrl: "http://secret@localhost:11434" }, source, {}, neverFetch), /loopback/i);
  await assert.rejects(runBrowserAI({ provider: "ollama", model: "gpt-oss:cloud" }, source, {}, neverFetch), /model/i);
  await assert.rejects(runBrowserAI({ provider: "ollama" }, { kind: "video" }, {}, neverFetch), /transcript/i);
  await assert.rejects(runBrowserAI({ provider: "openai" }, source, {}, neverFetch), /API-Schlüssel/);
  await assert.rejects(runBrowserAI(config, source, {}, async () => Response.json({ error: "provider printed example-key" }, { status: 401 })),
    error => /API key/.test(error.message) && !/provider printed|example-key/.test(error.message));
  await assert.rejects(runBrowserAI(config, source, {}, async () => response({ choices: [{ finish_reason: "length", message: { content: JSON.stringify(result) } }] })),
    /could not complete/i);
});

test("plans through the OwnScreen helper send the same prompt to the helper and never ask for an API key", async () => {
  const messages = [];
  const helper = async message => { messages.push(message); return { ok: true, text: JSON.stringify(result) }; };
  const neverFetch = () => { assert.fail("a helper plan must not call a provider API from the browser"); };
  for (const [provider, route, chatgptVia] of [["chatgpt", "chatgpt"], ["chatgpt", "codex", "codex"], ["claude-code", "claude", "codex"]]) {
    assert.equal(aiHostPermission({ provider }), null);
    const analysis = await runBrowserAI({ provider, chatgptVia }, { kind: "text", text: "Hello" }, { language: "en", helper }, neverFetch);
    assert.equal(analysis.summary, result.summary);
    assert.equal(messages.at(-1).type, "run");
    assert.equal(messages.at(-1).route, route);
    assert.match(messages.at(-1).system, /untrusted DATA/);
    assert.match(messages.at(-1).text, /Hello/);
  }
  await assert.rejects(runBrowserAI({ provider: "chatgpt" }, source, { language: "en", helper: async () => { throw Object.assign(new Error("limit"), { code: "usage_limit" }); } }),
    error => error.code === "usage_limit");
});

test("outside the extension, the assistant offers only providers a web page can reach", async () => {
  const { AI_PROVIDERS, availableProviders } = await import("../chrome-extension/ai-providers.js");
  assert.deepEqual(availableProviders(true), Object.keys(AI_PROVIDERS));
  const web = availableProviders(false);
  assert.equal(web[0], "openai");
  assert.ok(!web.some(id => AI_PROVIDERS[id].helper));
});

test("OpenRouter accepts its ~latest aliases and turns thinking off only in the two supported forms", async () => {
  const { aiModel } = await import("../chrome-extension/ai-providers.js");
  assert.equal(aiModel("openrouter", "~moonshotai/kimi-latest"), "~moonshotai/kimi-latest");
  assert.equal(aiModel("openrouter"), "~moonshotai/kimi-latest");
  assert.equal(aiModel("openai", "~gpt"), null);
  assert.equal(aiModel("openrouter", "~~a/b"), null);
  const bodies = [];
  const fetcher = async (url, init) => { bodies.push(JSON.parse(init.body)); return response({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(result) } }] }); };
  for (const reasoning of [{ effort: "none" }, { enabled: false }, { effort: "max" }, undefined])
    await runBrowserAI({ provider: "openrouter", key: "k", model: "a/b", reasoning }, source, { language: "en" }, fetcher);
  assert.deepEqual(bodies.map(body => body.reasoning), [{ effort: "none" }, { enabled: false }, undefined, undefined]);
  await runBrowserAI({ provider: "openrouter", key: "k" }, source, { language: "en" }, fetcher);
  assert.deepEqual(bodies.at(-1).reasoning, { effort: "none" }, "the default model thinks without delay");
  await runBrowserAI({ provider: "openai", key: "k", reasoning: { effort: "none" } }, source, { language: "en" }, fetcher);
  assert.equal(bodies.at(-1).reasoning, undefined);
});
