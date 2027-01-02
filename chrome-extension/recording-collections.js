// Collections ("Sammlungen") sort the recordings on "Meine Aufnahmen". The list
// of collections lives in extension storage; each recording names its collection
// in its own record (collectionId). A recording whose collection no longer exists
// counts as unsorted, so deleting a collection never loses a recording and never
// rewrites one. All changes run in the service worker, one after another, on the
// latest stored list, so several open tabs never overwrite each other.
import { cleanName } from "./names.js";
import { applyTags, tagRequest } from "./recording-tags.js";

const STORAGE_KEY = "recordingCollections";
export const COLLECTION_NAME_LENGTH = 60;
const MOVE_LIMIT = 10000;

const collectionName = value => cleanName(value, COLLECTION_NAME_LENGTH);

export function normalizeCollections(input) {
  if (!Array.isArray(input)) return [];
  const seen = new Set(), list = [];
  for (const item of input) {
    if (!item || typeof item.id !== "string" || !item.id || seen.has(item.id)) continue;
    let name;
    try { name = collectionName(item.name); } catch { continue; }
    seen.add(item.id);
    list.push({ id: item.id, name });
  }
  return list;
}

export const createCollection = (list, name) => [...list, { id: crypto.randomUUID(), name: collectionName(name) }];
export function renameCollection(list, id, name) {
  const clean = collectionName(name);
  return list.map(item => item.id === id ? { ...item, name: clean } : item);
}
export const deleteCollection = (list, id) => list.filter(item => item.id !== id);
export function moveCollection(list, id, index) {
  const from = list.findIndex(item => item.id === id);
  if (from < 0) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(index, next.length)), 0, item);
  return next;
}
export const collectionOf = (recording, list) => list.some(item => item.id === recording.collectionId) ? recording.collectionId : "";

export async function loadCollections(storage = chrome.storage.local) {
  return normalizeCollections((await storage.get(STORAGE_KEY))?.[STORAGE_KEY]);
}
export async function saveCollections(list, storage = chrome.storage.local) {
  await storage.set({ [STORAGE_KEY]: normalizeCollections(list) });
}

// The service worker checks what a page asks to change before it touches any record.
// Array.from turns holes into undefined, which fails the check like any other bad ID.
export function recordingIds(ids) {
  const list = Array.isArray(ids) ? Array.from(ids) : [];
  if (!list.length || list.length > MOVE_LIMIT || list.some(id => typeof id !== "string" || !id)) return null;
  return [...new Set(list)];
}
export function moveRequest({ ids, collectionId = "" } = {}) {
  const list = recordingIds(ids);
  if (!list || (collectionId !== null && typeof collectionId !== "string")) throw new Error("Invalid move request");
  return { ids: list, collectionId: collectionId || "" };
}
export function favoriteRequest({ ids, favorite } = {}) {
  const list = recordingIds(ids);
  if (!list || typeof favorite !== "boolean") throw new Error("Invalid favorite request");
  return { ids: list, favorite };
}

export function applyCollectionEdit(list, edit = {}) {
  switch (edit?.op) {
    case "create": return createCollection(list, edit.name);
    case "rename": return renameCollection(list, edit.id, edit.name);
    case "delete": return deleteCollection(list, edit.id);
    case "move": if (Number.isInteger(edit.index)) return moveCollection(list, edit.id, edit.index); break;
  }
  throw new Error("Invalid collection edit");
}

// Used by the service worker. Every edit and move waits for the one before it.
export function createCollectionStore({ storage = chrome.storage.local, records }) {
  let queue = Promise.resolve();
  const serial = work => {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  };
  return {
    edit: edit => serial(async () => {
      const collections = applyCollectionEdit(await loadCollections(storage), edit);
      await saveCollections(collections, storage);
      return { collections };
    }),
    // Each recording keeps its own other tags, so the change is worked out per record.
    tags: async message => {
      const { ids, add, remove } = tagRequest(message);
      return { changed: await records.updateMany(ids, record => ({ tags: applyTags(record.tags, { add, remove }) })) };
    },
    favorite: async message => {
      const { ids, favorite } = favoriteRequest(message);
      return { changed: await records.updateMany(ids, { favorite }) };
    },
    move: async message => {
      const { ids, collectionId } = moveRequest(message);
      return serial(async () => {
        if (collectionId && !(await loadCollections(storage)).some(item => item.id === collectionId))
          throw new Error("Die Sammlung gibt es nicht mehr.");
        return { moved: await records.updateMany(ids, { collectionId }) };
      });
    },
    // Takes over collections from the desktop app, which knows them only by name:
    // a map from recording ID to collection name ("" for none).
    assign: names => serial(async () => {
      let list = await loadCollections(storage);
      const all = await records.list();
      const members = new Map(all.map(recording => [recording.id, collectionOf(recording, list)]));
      for (const name of new Set(names.values())) {
        if (!name || list.some(item => item.name === name)) continue;
        // All recordings of one collection got the same new name, so it was renamed there.
        const from = new Set([...names].filter(([, value]) => value === name).map(([id]) => members.get(id)));
        const [old] = from;
        const renamed = old && from.size === 1 && all.every(({ id }) => members.get(id) !== old || names.get(id) === name);
        list = renamed ? renameCollection(list, old, name) : createCollection(list, name);
      }
      await saveCollections(list, storage);
      return records.updateMany([...names.keys()], ({ id }) => ({ collectionId: list.find(item => item.name === names.get(id))?.id || "" }));
    }),
  };
}
