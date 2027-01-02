// The filter on "Meine Aufnahmen", built like a Notion view: a search, a list of
// rules joined by "all" (and) or "any" (or), one sort and a grid or list layout. Rules and sort are kept
// in extension storage; the search starts empty on every visit.
import { hasFolderCopy } from "./capture-core.js";
import { collectionOf } from "./recording-collections.js";
import { isImageRecording } from "./recording-thumbnail.js";
import { normalizeTags, tagKey } from "./recording-tags.js";

const STORAGE_KEY = "libraryQuery";
const DAY = 86400000;
const startOfDay = time => new Date(time).setHours(0, 0, 0, 0);
const dayStart = value => { const [y, m, d] = value.split("-").map(Number); return new Date(y, m - 1, d).getTime(); };
const isDay = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(dayStart(value));
const isNumber = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

// What each field can ask and which value it needs. `get` is what the rule and
// the sort read from a recording; undefined means the recording has no value.
const duration = recording => isImageRecording(recording) || !isNumber(recording.durationMs) ? undefined : recording.durationMs / 1000;
const megabytes = recording => isNumber(recording.bytes) ? recording.bytes / 1e6 : undefined;
const compareOps = { gt: (a, b) => a > b, lt: (a, b) => a < b };
const yesNo = { is: (a, b) => a === b };
export const FIELDS = {
  duration: { ops: compareOps, valid: isNumber, get: duration },
  size: { ops: compareOps, valid: isNumber, get: megabytes },
  date: {
    ops: {
      today: (time, _, now) => startOfDay(time) === startOfDay(now),
      last7: (time, _, now) => time >= now - 7 * DAY,
      last30: (time, _, now) => time >= now - 30 * DAY,
      before: (time, value) => time < dayStart(value),
      after: (time, value) => time >= dayStart(value) + DAY,
    },
    valid: (value, op) => ["before", "after"].includes(op) ? isDay(value) : value === undefined,
    get: recording => isNumber(recording.createdAt) ? recording.createdAt : undefined,
  },
  collection: {
    ops: { is: (a, b) => a === b, isNot: (a, b) => a !== b },
    valid: value => typeof value === "string",
    get: (recording, { collections }) => collectionOf(recording, collections),
  },
  online: { ops: yesNo, valid: value => typeof value === "boolean", get: recording => Object.values(recording.cloud || {}).some(copy => copy?.itemId) },
  folder: { ops: yesNo, valid: value => typeof value === "boolean", get: hasFolderCopy },
  tag: {
    ops: { has: (tags, value) => tags.includes(tagKey(value)), hasNot: (tags, value) => !tags.includes(tagKey(value)) },
    valid: value => typeof value === "string" && Boolean(value.trim()),
    get: recording => normalizeTags(recording.tags).map(tagKey),
  },
  favorite: { ops: yesNo, valid: value => typeof value === "boolean", get: recording => recording.favorite === true },
};
const recordingName = recording => recording.name || recording.displayName || "";
export const SORTS = {
  date: FIELDS.date.get,
  name: recording => recordingName(recording) || undefined,
  duration,
  size: megabytes,
};

export function normalizeQuery(input) {
  const query = input && typeof input === "object" ? input : {};
  const rules = (Array.isArray(query.rules) ? query.rules : []).filter(rule =>
    rule && FIELDS[rule.field] && Object.hasOwn(FIELDS[rule.field].ops, rule.op) && FIELDS[rule.field].valid(rule.value, rule.op),
  ).map(({ field, op, value }) => value === undefined ? { field, op } : { field, op, value });
  const sort = query.sort || {};
  return {
    search: typeof query.search === "string" ? query.search : "",
    match: query.match === "any" ? "any" : "all",
    sort: { by: Object.hasOwn(SORTS, sort.by) ? sort.by : "date", dir: sort.dir === "asc" ? "asc" : "desc" },
    layout: query.layout === "list" ? "list" : "grid",
    rules,
  };
}

// Lower case without accents, so "muller" finds "Müller".
const plain = text => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();

export function matchesQuery(recording, query, { collections = [], now = Date.now() } = {}) {
  const search = plain(query.search.trim());
  if (search && ![recordingName(recording), ...normalizeTags(recording.tags)].some(text => plain(text).includes(search))) return false;
  if (!query.rules.length) return true;
  const test = rule => {
    const field = FIELDS[rule.field], value = field.get(recording, { collections });
    return value !== undefined && field.ops[rule.op](value, rule.value, now);
  };
  return query.match === "any" ? query.rules.some(test) : query.rules.every(test);
}

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
export function sortRecordings(list, sort) {
  const get = SORTS[sort.by], sign = sort.dir === "asc" ? 1 : -1;
  const order = sort.by === "name" ? collator.compare : compare;
  return [...list].sort((a, b) => {
    const x = get(a), y = get(b);
    if (x === undefined || y === undefined) return (x === undefined) - (y === undefined);
    return sign * order(x, y);
  });
}

export const applyQuery = (list, query, context) => sortRecordings(list.filter(recording => matchesQuery(recording, query, context)), query.sort);

export const isQueryActive = query => Boolean(query.search.trim() || query.rules.length);

export async function loadQuery(storage = chrome.storage.local) {
  return normalizeQuery({ ...(await storage.get(STORAGE_KEY))?.[STORAGE_KEY], search: "" });
}
export async function saveQuery(query, storage = chrome.storage.local) {
  const { match, sort, layout, rules } = normalizeQuery(query);
  await storage.set({ [STORAGE_KEY]: { match, sort, layout, rules } });
}
