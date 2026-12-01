import { FIREFOX_AI_DATA_PERMISSIONS } from "./ai-providers.js";

// Access to an AI provider: Chrome asks for the host, Firefox also for consent to
// send personal data. Call directly from a click, before other slow work.
export const firefoxDataConsent = () => Boolean(globalThis.browser?.runtime?.getManifest?.()?.browser_specific_settings?.gecko?.data_collection_permissions);
const permissionsApi = () => firefoxDataConsent() ? globalThis.browser.permissions : globalThis.chrome?.runtime?.id ? globalThis.chrome.permissions : undefined;
const dataConsent = data => data && firefoxDataConsent() ? { data_collection: FIREFOX_AI_DATA_PERMISSIONS } : {};

export async function requestAIAccess(origin, { data = true } = {}) {
  const permissions = permissionsApi(), consent = dataConsent(data);
  if (!permissions?.request) return !consent.data_collection;
  if (!origin && !consent.data_collection) return true;
  return Boolean(await permissions.request({ ...(origin ? { origins: [origin] } : {}), ...consent }));
}

// Firefox lets the user withdraw consent at any time, so check again right before sending.
export async function hasAIDataConsent(data = true) {
  const consent = dataConsent(data);
  return !consent.data_collection || Boolean(await permissionsApi()?.contains?.(consent));
}
