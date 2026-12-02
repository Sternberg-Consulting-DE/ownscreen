// The helper page holds each opened recording as one video in memory. These
// records say which pages and downloads still use it, so a video nobody shows
// is let go, and with none left the helper page itself can close.
export const LINK_HOLDERS_KEY = "recordingLinkHolders";
export const HELPER_IDLE_ALARM = "ownscreen-helper-idle";

export function linkHolder(sender) {
  if (sender?.documentId) return "document:" + sender.documentId;
  if (Number.isInteger(sender?.tab?.id)) return "tab:" + sender.tab.id;
  return sender?.url ? "page:" + sender.url : "";
}

export function holdLink(holders, id, holder) {
  const current = holders[id] || [];
  return { ...holders, [id]: current.includes(holder) ? current : [...current, holder] };
}

// Keeps the holders `keep` accepts; recordings left without one are `unused`.
function keepHolders(holders, keep, onlyId) {
  const next = {}, unused = [];
  for (const [id, list] of Object.entries(holders)) {
    const kept = onlyId === undefined || id === onlyId ? list.filter(keep) : list;
    if (kept.length) next[id] = kept;
    else unused.push(id);
  }
  return { holders: next, unused };
}

export function releaseLink(holders, id, holder) {
  return keepHolders(holders, entry => entry !== holder, id);
}

// `contexts` are the open extension pages (null when the browser cannot list
// them); `downloads` are the ids of downloads still running; `worker` names the
// running background worker.
export function pruneLinkHolders(holders, { contexts, downloads, worker }) {
  return keepHolders(holders, holder => {
    const [kind, value] = [holder.slice(0, holder.indexOf(":")), holder.slice(holder.indexOf(":") + 1)];
    if (kind === "download") return downloads.includes(Number(value));
    // A recording being opened, or a download being started, holds until its
    // page or download takes over. An opening left by a stopped worker never will.
    if (kind === "opening") return value.startsWith(worker + ":");
    if (!contexts) return true;
    if (kind === "document") return contexts.some(context => context.documentId === value);
    if (kind === "tab") return contexts.some(context => context.tabId === Number(value));
    return contexts.some(context => context.documentUrl === value);
  });
}
