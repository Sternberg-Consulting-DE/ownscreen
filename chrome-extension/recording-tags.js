// Tags on "Meine Aufnahmen". Each recording keeps its own tags; there is no separate
// list, so a tag no recording uses any more is simply gone. "Kunde" and "kunde"
// are the same tag: the spelling a recording already has is kept.
import { cleanName } from "./names.js";
import { recordingIds } from "./recording-collections.js";

const TAG_LENGTH = 30;
export const TAG_LIMIT = 20;
export const tagKey = tag => tag.toLocaleLowerCase();

export function normalizeTags(input, limit = TAG_LIMIT) {
  if (!Array.isArray(input)) return [];
  const seen = new Set(), tags = [];
  for (const value of input) {
    if (typeof value !== "string") continue;
    let tag;
    try { tag = cleanName(value, TAG_LENGTH); } catch { continue; }
    if (seen.has(tagKey(tag))) continue;
    seen.add(tagKey(tag));
    tags.push(tag);
  }
  return tags.slice(0, limit);
}

// Tags taken off first, so a recording at the limit makes room for the one added.
export function applyTags(current, { add = [], remove = [] } = {}) {
  const gone = new Set(remove.map(tagKey));
  return normalizeTags([...normalizeTags(current).filter(tag => !gone.has(tagKey(tag))), ...add]);
}

// Whether a tag can go on all these recordings without passing the limit.
export const tagsFit = (recordings, tag) => recordings.every(recording => {
  const tags = normalizeTags(recording.tags);
  return tags.length < TAG_LIMIT || tags.some(entry => tagKey(entry) === tagKey(tag));
});

// One of eight colours, the same for a tag wherever it shows.
export function tagColor(tag) {
  let hash = 0;
  for (const char of tagKey(tag)) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  return hash % 8;
}

export function tagRequest({ ids, add, remove } = {}) {
  const list = recordingIds(ids);
  const valid = value => value === undefined || (Array.isArray(value) && value.every(tag => typeof tag === "string"));
  if (!list || !valid(add) || !valid(remove)) throw new Error("Invalid tag request");
  const request = { ids: list, add: normalizeTags(add), remove: normalizeTags(remove) };
  if (!request.add.length && !request.remove.length) throw new Error("Invalid tag request");
  return request;
}
