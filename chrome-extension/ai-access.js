import { FIREFOX_AI_DATA_PERMISSIONS } from "./ai-providers.js";

// Access to an AI provider: Chrome asks for the host, Firefox also for consent to
// send personal data. Call directly from a click, before other slow work.
export const firefoxDataConsent = () => Boolean(globalThis.browser?.runtime?.getManifest?.()?.browser_specific_settings?.gecko?.data_collection_permissions);
const permissionsApi = () => firefoxDataConsent() ? globalThis.browser.permissions : globalThis.chrome?.runtime?.id ? globalThis.chrome.permissions : undefined;
const dataConsent = data => data && firefoxDataConsent() ? { data_collection: FIREFOX_AI_DATA_PERMISSIONS } : {};

// prompt: false only checks what is already allowed, for work that starts without a click.
export async function requestAIAccess(origin, { data = true, prompt = true } = {}) {
  const permissions = permissionsApi(), consent = dataConsent(data);
  if (!permissions?.request) return !consent.data_collection;
  if (!origin && !consent.data_collection) return true;
  const wanted = { ...(origin ? { origins: [origin] } : {}), ...consent };
  if (await permissions.contains?.(wanted).catch(() => false)) return true;
  return prompt && Boolean(await permissions.request(wanted));
}

// Firefox lets the user withdraw consent at any time, so check again right before sending.
export async function hasAIDataConsent(data = true) {
  const consent = dataConsent(data);
  return !consent.data_collection || Boolean(await permissionsApi()?.contains?.(consent));
}
