import { AI_PROVIDERS, AI_SUBSCRIPTIONS_ENABLED, aiEndpoint, aiModel, usesHelper } from "./ai-providers.js";
import { TRANSCRIPTION_PROVIDERS, transcriptionModel } from "./ai-transcribe.js";

// The user's own AI setup from the settings page. It stays in this browser
// profile's local extension storage and is never synced.
export const AI_SETTINGS_KEY = "aiSettings";
const defaultProvider = Object.keys(AI_PROVIDERS)[0];
const keyLimit = 1024;

function ollamaAddress(value) {
  try {
    aiEndpoint("ollama", value);
    return new URL(value).href.replace(/\/+$/, "");
  } catch { return AI_PROVIDERS.ollama.url; }
}

export function normalizeAISettings(value) {
  const input = value && typeof value === "object" ? value : {};
  const provider = Object.hasOwn(AI_PROVIDERS, input.provider) ? input.provider : defaultProvider;
  const models = {}, keys = {};
  for (const id of Object.keys(AI_PROVIDERS)) {
    const requested = input.models?.[id];
    const model = typeof requested === "string" && requested.trim() ? aiModel(id, requested) : null;
    if (model && model !== AI_PROVIDERS[id].model) models[id] = model;
    const key = id !== "ollama" && !AI_PROVIDERS[id].helper && typeof input.keys?.[id] === "string" ? input.keys[id].trim().slice(0, keyLimit) : "";
    if (key) keys[id] = key;
  }
  return { provider, models, keys, chatgptVia: input.chatgptVia === "codex" ? "codex" : "signin", baseUrl: input.baseUrl ? ollamaAddress(input.baseUrl) : AI_PROVIDERS.ollama.url,
    transcription: normalizeTranscription(input.transcription) };
}

export const TRANSCRIPT_LANGUAGES = Object.freeze(["auto", "de", "en", "fr", "es", "it", "nl", "pl", "pt"]);
export const WHISPER_SIZES = Object.freeze(["base", "small", "turbo"]);
export const AUTO_AI = Object.freeze(["off", "transcript", "summary"]);
// How recordings are transcribed: Whisper on this computer, or a cloud model with the user's key.
function normalizeTranscription(value) {
  const input = value && typeof value === "object" ? value : {};
  const cloudProvider = Object.hasOwn(TRANSCRIPTION_PROVIDERS, input.cloudProvider) ? input.cloudProvider : "openrouter";
  const cloudModels = {};
  for (const id of Object.keys(TRANSCRIPTION_PROVIDERS)) {
    const requested = input.cloudModels?.[id];
    const model = typeof requested === "string" && requested.trim() ? transcriptionModel(id, requested) : null;
    if (model && model !== TRANSCRIPTION_PROVIDERS[id].model) cloudModels[id] = model;
  }
  return {
    engine: input.engine === "cloud" ? "cloud" : "local",
    localModel: WHISPER_SIZES.includes(input.localModel) ? input.localModel : "base",
    language: TRANSCRIPT_LANGUAGES.includes(input.language) ? input.language : "auto",
    cloudProvider, cloudModels,
    // What happens on its own after a video recording, and for which recordings.
    auto: AUTO_AI.includes(input.auto) ? input.auto : "off",
    autoScope: input.autoScope === "all" ? "all" : "meetings",
  };
}

// What transcriber.js needs; the cloud key is the one saved for that provider.
export function transcriptionSetup(settings) {
  const { engine, localModel, language, cloudProvider, cloudModels } = settings.transcription;
  return { engine, localModel, language, cloud: { provider: cloudProvider,
    model: cloudModels[cloudProvider] || TRANSCRIPTION_PROVIDERS[cloudProvider].model, key: settings.keys[cloudProvider] || "" } };
}

export function aiSetupFor(settings, provider) {
  return { provider, model: settings.models[provider] || AI_PROVIDERS[provider].model, key: settings.keys[provider] || "", baseUrl: settings.baseUrl, chatgptVia: settings.chatgptVia };
}

// `configured`: the settings were saved at least once. Until then the assistant
// asks the user to set it up.
export async function loadAISettings(storage = globalThis.chrome?.storage?.local) {
  try {
    const stored = storage ? (await storage.get(AI_SETTINGS_KEY))[AI_SETTINGS_KEY] : undefined;
    const settings = normalizeAISettings(stored);
    return { ...settings, configured: Boolean(stored) && (AI_SUBSCRIPTIONS_ENABLED || !usesHelper(settings.provider)) };
  } catch { return { ...normalizeAISettings(), configured: false }; }
}

export async function saveAISettings(settings, storage = globalThis.chrome.storage.local) {
  const normalized = normalizeAISettings(settings);
  await storage.set({ [AI_SETTINGS_KEY]: normalized });
  return normalized;
}
