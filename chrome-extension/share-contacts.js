// People the user shared with, kept only in chrome.storage of this browser.
export const CONTACTS_KEY = "shareContacts";
const MAX_SUGGESTIONS = 6;

export const normalizeEmail = value => String(value ?? "").trim().toLowerCase();
export const isEmail = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
// Without an organization (a personal account) nobody counts as external.
export const isExternal = (email, domain) => Boolean(domain) && normalizeEmail(email).split("@")[1] !== domain;

function cleanContacts(value) {
  const seen = new Set();
  return (Array.isArray(value) ? value : []).flatMap(entry => {
    const email = normalizeEmail(entry?.email);
    if (!isEmail(email) || seen.has(email)) return [];
    seen.add(email);
    return [{ name: String(entry.name ?? "").trim(), email }];
  });
}
async function readContacts(storage) { return cleanContacts((await storage.get(CONTACTS_KEY))[CONTACTS_KEY]); }
const writeContacts = (storage, contacts) => storage.set({ [CONTACTS_KEY]: contacts });

// Sorted by what the list shows: the name, or the address when there is none.
export async function loadContacts(storage) {
  return (await readContacts(storage)).sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email, "de", { sensitivity: "base" }));
}

// Adds new addresses; saved names stay as they are.
export async function rememberContacts(storage, emails) {
  const contacts = await readContacts(storage), known = new Set(contacts.map(contact => contact.email));
  for (const email of emails.map(normalizeEmail))
    if (isEmail(email) && !known.has(email)) { known.add(email); contacts.push({ name: "", email }); }
  await writeContacts(storage, contacts);
}
export async function renameContact(storage, email, name) {
  const target = normalizeEmail(email);
  await writeContacts(storage, (await readContacts(storage)).map(contact => contact.email === target ? { ...contact, name: String(name ?? "").trim() } : contact));
}
export async function deleteContact(storage, email) {
  const target = normalizeEmail(email);
  await writeContacts(storage, (await readContacts(storage)).filter(contact => contact.email !== target));
}

// The options Enter and the arrow keys move through. A typed new address comes
// first; a saved exact address outranks people whose name merely contains it.
export function contactOptions(query, contacts, selected = []) {
  const text = normalizeEmail(query);
  if (!text) return [];
  const chosen = new Set(selected.map(normalizeEmail));
  const matches = contacts.filter(contact => !chosen.has(contact.email) && `${contact.name} ${contact.email}`.toLowerCase().includes(text))
    .sort((a, b) => (b.email === text) - (a.email === text)).slice(0, MAX_SUGGESTIONS);
  const typed = isEmail(text) && !chosen.has(text) && !contacts.some(contact => contact.email === text);
  return [...(typed ? [{ email: text, typed: true }] : []), ...matches];
}
