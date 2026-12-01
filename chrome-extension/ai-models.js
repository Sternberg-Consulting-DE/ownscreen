import { AI_PROVIDERS, aiEndpoint } from "./ai-providers.js";

// The models each provider offers, for the model list in the settings.
// Recommended models are OwnScreen's picks for summaries, questions and
// screenshots; each provider's default model comes first. A recommendation
// shows only when the provider actually lists it, except for the plans and
// Ollama, which always show theirs.
const RECOMMENDED = {
  chatgpt: [["gpt-6.2-sol", "Schnell und gut für Zusammenfassungen und Fragen."]],
  "claude-code": [["sonnet", "Ausgewogen. Gut für Zusammenfassungen, Fragen und Screenshots."]],
  openai: [["gpt-4.1-mini", "Günstig und zuverlässig für Zusammenfassungen."]],
  anthropic: [["claude-haiku-5-5", "Schnell und günstig. Gut für Zusammenfassungen."]],
  gemini: [["gemini-2.5-flash", "Schnell, günstig und gut bei Screenshots."]],
  openrouter: [
    ["openai/gpt-4.1-mini", "Zuverlässige Antworten im Format, das OwnScreen braucht."],
    ["google/gemini-2.5-flash", "Bestes Preis-Leistungs-Verhältnis für Zusammenfassungen und Screenshots."],
    ["anthropic/claude-haiku-5.5", "Sorgfältige, gut gegliederte Zusammenfassungen."],
  ],
  ollama: [["gemma3:4b", "Liest Screenshots und läuft auf den meisten Laptops."], ["gemma3:12b", "Bessere Zusammenfassungen. Braucht etwa 16 GB Arbeitsspeicher."]],
};
// Claude Code always runs the latest model of each family.
const CLAUDE_FAMILIES = [
  { id: "sonnet", name: "Sonnet", description: "Ausgewogen. Gut für Zusammenfassungen, Fragen und Screenshots.", images: true },
  { id: "opus", name: "Opus", description: "Am leistungsfähigsten. Langsamer, verbraucht mehr von deinem Abo.", images: true },
  { id: "haiku", name: "Haiku", description: "Am schnellsten. Gut für kurze Texte.", images: true },
];
const VALID = /^[a-z0-9][a-z0-9._:/-]{0,159}$/i;
// The German texts above, for the translation check in the tests.
export const MODEL_TEXTS = [...Object.values(RECOMMENDED).flat().map(([, note]) => note), ...CLAUDE_FAMILIES.map(item => item.description)];

export class ModelListError extends Error {
  constructor(code) { super(code); this.code = code; }
}
export const recommendedModel = provider => AI_PROVIDERS[provider]?.model;

const perMillion = value => {
  const number = Number(value) * 1e6;
  return Number.isFinite(number) ? "$" + (number < 10 ? number.toFixed(2) : number.toFixed(0)) : "";
};
const gigabytes = bytes => Number.isFinite(bytes) ? (bytes / 1e9).toFixed(1) + " GB" : "";
const model = (id, fields = {}) => ({ id, name: fields.name || id, description: fields.description || "", images: fields.images ?? null,
  free: Boolean(fields.free), price: fields.price || "", size: fields.size || "", installed: fields.installed ?? true, recommended: false, note: "" });

async function getJSON(url, headers, fetcher) {
  let response;
  try { response = await fetcher(url, { headers, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" }); }
  catch { throw new ModelListError("offline"); }
  if ([401, 403].includes(response.status)) throw new ModelListError("key");
  if (!response.ok) throw new ModelListError("failed");
  try { return await response.json(); } catch { throw new ModelListError("failed"); }
}

const apiLists = {
  async openai({ key }, fetcher) {
    const { data = [] } = await getJSON("https://api.openai.com/v1/models", { Authorization: `Bearer ${key}` }, fetcher);
    return data.map(item => item?.id).filter(id => typeof id === "string" && /^(gpt-|o\d|chatgpt-)/.test(id) && !/audio|realtime|transcribe|tts|image|search/.test(id)).sort().map(id => model(id));
  },
  async anthropic({ key }, fetcher) {
    const { data = [] } = await getJSON("https://api.anthropic.com/v1/models?limit=100",
      { "x-api-key": key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" }, fetcher);
    return data.filter(item => typeof item?.id === "string").map(item => model(item.id, { name: String(item.display_name || item.id), images: true }));
  },
  async gemini({ key }, fetcher) {
    const { data = [] } = await getJSON("https://generativelanguage.googleapis.com/v1beta/openai/models", { Authorization: `Bearer ${key}` }, fetcher);
    return data.map(item => String(item?.id || "").replace(/^models\//, "")).filter(id => /^gemini-/.test(id) && !/embedding|tts|image|live/.test(id)).sort().map(id => model(id, { images: true }));
  },
  async openrouter(_, fetcher) {
    const { data = [] } = await getJSON("https://openrouter.ai/api/v1/models", {}, fetcher);
    return data.filter(item => typeof item?.id === "string" && item.id.includes("/")).map(item => {
      const free = Number(item.pricing?.prompt) === 0 && Number(item.pricing?.completion) === 0;
      return model(item.id, { name: String(item.name || item.id).replace(/^[^:]+:\s*/, "").slice(0, 80), description: String(item.description || "").slice(0, 200),
        images: Array.isArray(item.architecture?.input_modalities) ? item.architecture.input_modalities.includes("image") : null,
        free, price: free ? "" : `${perMillion(item.pricing?.prompt)} / ${perMillion(item.pricing?.completion)}` });
    });
  },
  async ollama({ baseUrl }, fetcher) {
    const url = aiEndpoint("ollama", baseUrl).replace(/\/api\/chat$/, "/api/tags");
    let models;
    try { ({ models = [] } = await getJSON(url, {}, fetcher)); }
    catch (error) { throw new ModelListError(error.code === "key" ? "origin" : error.code); }
    return models.filter(item => typeof item?.name === "string").map(item => model(item.name, { size: gigabytes(item.size) }));
  },
};

// Recommended models first, in OwnScreen's order, then the others.
function withRecommendations(provider, models, { always = false } = {}) {
  const byId = new Map(models.filter(item => VALID.test(item.id)).map(item => [item.id, item]));
  const picks = [];
  for (const [id, note] of RECOMMENDED[provider] || []) {
    const found = byId.get(id);
    if (!found && !always) continue;
    picks.push({ ...(found || model(id, { installed: provider !== "ollama" })), recommended: true, note });
    byId.delete(id);
  }
  // Downloaded Ollama models come before the ones still to download.
  return [...picks, ...byId.values()].sort((a, b) => Number(b.installed) - Number(a.installed));
}

export async function loadModels(setup, { fetcher = fetch, helperStatus } = {}) {
  const { provider } = setup;
  if (provider === "chatgpt") {
    const listed = (helperStatus?.codex?.models || []).map(item => model(item.id, item));
    return withRecommendations(provider, listed, { always: true });
  }
  if (provider === "claude-code") return withRecommendations(provider, CLAUDE_FAMILIES.map(item => model(item.id, item)), { always: true });
  if (!apiLists[provider]) return [];
  if (!["ollama", "openrouter"].includes(provider) && !setup.key) throw new ModelListError("key");
  const listed = await apiLists[provider](setup, fetcher);
  return withRecommendations(provider, listed, { always: provider === "ollama" });
}
