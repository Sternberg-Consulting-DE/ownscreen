// The rules that keep the recordings of the Chrome extension and the desktop app the same.
// Both use one folder on this computer. Files are the recordings; tags, collections, favorites
// and titles travel in a hidden folder beside them. Each app writes only its own file there
// and reads the others', so two apps never overwrite each other. This module has no access to
// files or storage: both apps bring their own.
export const SYNC_FOLDER = ".OwnScreen-Sync";
export const TRASH_FOLDER = ".OwnScreen-Trash";
const VERSION = 1;
const EMPTY = { tags: [], group: "", favorite: false, title: "" };
const text = value => typeof value === "string" && value.length <= 300;
const VALID = {
  tags: value => Array.isArray(value) && value.length <= 200 && value.every(text),
  group: text, favorite: value => typeof value === "boolean", title: text,
};
const FIELDS = Object.keys(EMPTY);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// One file's entry is { size, created, tags: [value, time], group: [value, time], … }. Times say
// when a person changed the value; 0 means it came with the file.
function parseEntry(input) {
  if (!(input?.size > 0)) return null;
  const entry = { size: input.size };
  if (input.created > 0) entry.created = input.created;
  for (const field of FIELDS) {
    const [value, at] = Array.isArray(input[field]) ? input[field] : [];
    if (Number.isFinite(at) && at >= 0 && VALID[field](value)) entry[field] = [value, at];
  }
  return entry;
}

// The content of one app's file; null when it is damaged or from a newer version.
export function parseSync(content) {
  let data;
  try { data = JSON.parse(content); } catch { return null; }
  if (data?.version !== VERSION || !data.files || typeof data.files !== "object") return null;
  const entries = list => new Map(Object.entries(list || {}).map(([name, input]) => [name, parseEntry(input)]).filter(([, entry]) => entry));
  return { app: data.app === "desktop" ? "desktop" : "chrome", files: entries(data.files), trash: entries(data.trash) };
}

// trash holds the details of files in the trash, so they come back with a restored file.
const sorted = entries => Object.fromEntries([...entries].sort(([a], [b]) => a < b ? -1 : 1));
export const formatSync = (app, files, trash = new Map()) =>
  JSON.stringify({ version: VERSION, app, files: sorted(files), ...(trash.size && { trash: sorted(trash) }) });

// The newer value wins; both apps decide the same way when the times are equal.
const newer = (a, b) => a[1] > b[1] || (a[1] === b[1] && JSON.stringify(a[0]) > JSON.stringify(b[0]));

// Compares one file's details in this app (local) with what this app wrote last time (own) and
// with the other apps' entries for it. A value that differs from last time was changed here.
// show and read translate a value to and from this app's own form, e.g. tags as one text, so a
// value an app can only show shortened does not count as changed. Returns what this app writes
// next (entry) and what it still has to take over (changes).
export function mergeFile({ own = {}, others = [], local, now, show = (_, value) => value, read = (_, value) => value }) {
  const entry = {}, changes = {};
  for (const field of FIELDS) {
    const seen = own[field] || [field === "title" ? read(field, local.title) : EMPTY[field], 0];
    const latest = others.map(other => other[field]).filter(value => value?.[1] > 0)
      .reduce((best, value) => !best || newer(value, best) ? value : best, null);
    let value = seen;
    if (!same(show(field, seen[0]), local[field])) {
      value = [read(field, local[field]), Math.max(now, seen[1] + 1, (latest?.[1] || 0) + 1)];
      // Tags a file had in both apps before they were connected are put together.
      if (field === "tags" && !own.tags && latest) value[0] = [...new Set([...value[0], ...latest[0]])];
    } else if (latest && newer(latest, seen)) value = latest;
    if (!same(show(field, value[0]), local[field])) changes[field] = value[0];
    if (value[1] || field === "title") entry[field] = value;
  }
  return { entry, changes };
}

// The entries other apps have for this very file. A different size means another file that once
// had the same name.
export const entriesFor = (others, { name, size }) =>
  others.flatMap(({ files, trash }) => [files.get(name), trash.get(name)]).filter(entry => entry?.size === size);

export const fileStem = name => name.slice(0, name.lastIndexOf("."));
// A title as a file name that every system accepts.
export const fileTitle = title => title.replace(/[\\/:*?"<>|\x00-\x1f]/g, "-").slice(0, 120).replace(/^[\s.]+|[\s.]+$/g, "");
