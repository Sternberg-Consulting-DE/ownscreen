import assert from "node:assert/strict";
import { test } from "node:test";
import { CONTACTS_KEY, contactOptions, deleteContact, isExternal, loadContacts, rememberContacts, renameContact } from "../chrome-extension/share-contacts.js";

// chrome.storage.local as the extension pages see it.
function fakeStorage(initial = {}) {
  const store = structuredClone(initial);
  return { store, get: async key => ({ [key]: structuredClone(store[key]) }), set: async values => { Object.assign(store, structuredClone(values)); } };
}
const KLAUS = { name: "Klaus Berater", email: "klaus@gmail.com" };
const KLARA = { name: "Klara Neumann", email: "klara@firma.de" };
const PAT = { name: "Pat", email: "pat@firma.de" };

test("two letters already suggest a saved contact by name or address", () => {
  assert.deepEqual(contactOptions("kl", [PAT, KLAUS, KLARA]).map(option => option.email), ["klaus@gmail.com", "klara@firma.de"]);
  assert.deepEqual(contactOptions("FIRMA", [PAT, KLAUS, KLARA]).map(option => option.email), ["pat@firma.de", "klara@firma.de"]);
  assert.deepEqual(contactOptions("", [PAT, KLAUS]), []);
});

test("people already chosen are not suggested again", () => {
  assert.deepEqual(contactOptions("kl", [KLAUS, KLARA], ["klaus@gmail.com"]).map(option => option.email), ["klara@firma.de"]);
});

test("a typed full address that is not saved comes first as an invitation", () => {
  const options = contactOptions("  Neu@Example.org ", [KLAUS]);
  assert.deepEqual(options, [{ email: "neu@example.org", typed: true }]);
  assert.deepEqual(contactOptions("neu@example", [KLAUS]), [], "an incomplete address is not offered");
  assert.deepEqual(contactOptions("klaus@gmail.com", [KLAUS], ["klaus@gmail.com"]), [], "a chosen address is not offered again");
});

test("a saved exact address comes first, before contacts whose name merely contains it", () => {
  const deputy = { name: "Vertretung für klaus@gmail.com", email: "vertretung@firma.de" };
  const options = contactOptions("klaus@gmail.com", [deputy, KLAUS]);
  assert.deepEqual(options.map(option => option.email), ["klaus@gmail.com", "vertretung@firma.de"]);
  assert.ok(options.every(option => !option.typed), "a saved address is not offered as a new invitation");
});

test("at most six contacts are suggested", () => {
  const many = Array.from({ length: 9 }, (_, index) => ({ name: `Kunde ${index}`, email: `kunde${index}@example.org` }));
  assert.equal(contactOptions("kunde", many).length, 6);
});

test("people outside the account's organization count as external, without an organization nobody does", () => {
  assert.equal(isExternal("klaus@gmail.com", "firma.de"), true);
  assert.equal(isExternal("Pat@Firma.de", "firma.de"), false);
  assert.equal(isExternal("klaus@gmail.com", ""), false);
});

test("new addresses are saved when sharing, saved names are never overwritten", async () => {
  const storage = fakeStorage({ [CONTACTS_KEY]: [KLAUS] });
  await rememberContacts(storage, ["KLAUS@gmail.com", " neu@example.org ", "neu@example.org", "kein-email"]);
  assert.deepEqual(storage.store[CONTACTS_KEY], [KLAUS, { name: "", email: "neu@example.org" }]);
});

test("contacts load sorted by name or address and skip broken entries", async () => {
  const storage = fakeStorage({ [CONTACTS_KEY]: [PAT, { email: "anna@example.org" }, null, { name: "Ohne Adresse" }, KLAUS] });
  assert.deepEqual((await loadContacts(storage)).map(contact => contact.email), ["anna@example.org", "klaus@gmail.com", "pat@firma.de"]);
  assert.deepEqual(await loadContacts(fakeStorage()), []);
});

test("a contact can be renamed and deleted", async () => {
  const storage = fakeStorage({ [CONTACTS_KEY]: [KLAUS, PAT] });
  await renameContact(storage, "klaus@gmail.com", "  Klaus B. ");
  assert.deepEqual(storage.store[CONTACTS_KEY][0], { name: "Klaus B.", email: "klaus@gmail.com" });
  await deleteContact(storage, "pat@firma.de");
  assert.deepEqual(storage.store[CONTACTS_KEY], [{ name: "Klaus B.", email: "klaus@gmail.com" }]);
});
