import assert from "node:assert/strict";
import test from "node:test";
import { holdLink, linkHolder, pruneLinkHolders, releaseLink } from "../chrome-extension/recording-links.js";

test("a page is known by its document, else by its tab, else by its address", () => {
  assert.equal(linkHolder({ documentId: "doc-1", tab: { id: 8 }, url: "chrome-extension://x/editor.html" }), "document:doc-1");
  assert.equal(linkHolder({ tab: { id: 8 }, url: "chrome-extension://x/editor.html" }), "tab:8");
  assert.equal(linkHolder({ url: "moz-extension://x/controls.html" }), "page:moz-extension://x/controls.html");
  assert.equal(linkHolder({}), "");
});

test("a link stays while another page still shows the recording", () => {
  let holders = holdLink({}, "a", "tab:1");
  holders = holdLink(holders, "a", "tab:1");
  holders = holdLink(holders, "a", "tab:2");
  assert.deepEqual(holders, { a: ["tab:1", "tab:2"] });
  const first = releaseLink(holders, "a", "tab:1");
  assert.deepEqual(first, { holders: { a: ["tab:2"] }, unused: [] });
  assert.deepEqual(releaseLink(first.holders, "a", "tab:2"), { holders: {}, unused: ["a"] });
});

test("releasing one recording leaves the page's other recordings alone", () => {
  const holders = { a: ["tab:1"], b: ["tab:1"] };
  assert.deepEqual(releaseLink(holders, "a", "tab:1"), { holders: { b: ["tab:1"] }, unused: ["a"] });
});

test("closed pages and finished downloads stop holding their links", () => {
  const holders = { a: ["document:open", "document:closed"], b: ["tab:5", "download:3"], c: ["page:popup.html"], d: ["download:4"] };
  const contexts = [{ documentId: "open", tabId: 9, documentUrl: "editor.html" }];
  assert.deepEqual(pruneLinkHolders(holders, { contexts, downloads: [4] }),
    { holders: { a: ["document:open"], d: ["download:4"] }, unused: ["b", "c"] });
});

test("a recording that is still being opened keeps its link until its worker stops", () => {
  const holders = { a: ["opening:w1:x"], b: ["opening:w0:y"] };
  assert.deepEqual(pruneLinkHolders(holders, { contexts: [], downloads: [], worker: "w1" }), { holders: { a: ["opening:w1:x"] }, unused: ["b"] });
});

test("without a list of open pages only downloads are checked", () => {
  const holders = { a: ["document:any", "tab:1", "page:popup.html", "download:2"] };
  assert.deepEqual(pruneLinkHolders(holders, { contexts: null, downloads: [] }),
    { holders: { a: ["document:any", "tab:1", "page:popup.html"] }, unused: [] });
});
