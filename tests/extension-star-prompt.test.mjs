import test from "node:test";
import assert from "node:assert/strict";
import { PROJECT_URL } from "../chrome-extension/feedback.js";
import { STAR_URL, CHROME_STORE_REVIEW_URL, GOOGLE_REVIEW_URL, CONSULTING_URL, countFinishedRecording, answerStarPrompt, starPromptDue, openReviewTargets } from "../chrome-extension/star-prompt.js";

const finishedTimes = (state, times) => { for (let count = 0; count < times; count++) state = countFinishedRecording(state); return state; };

test("the prompt links point to Chrome Web Store, Google, GitHub, and Sternberg Consulting", () => {
  assert.equal(STAR_URL, PROJECT_URL);
  assert.match(CHROME_STORE_REVIEW_URL, /^https:\/\/chromewebstore\.google\.com\/detail\/[a-p]{32}\/reviews$/);
  assert.match(GOOGLE_REVIEW_URL, /^https:\/\//);
  assert.equal(CONSULTING_URL, "https://sternberg-consulting.com/");
});

test("by default both Chrome Web Store and Google are offered", () => {
  assert.deepEqual(openReviewTargets(countFinishedRecording()).map(target => target.key), ["store", "reviewed"]);
});

test("without a store link (e.g. Firefox) only Google is offered", () => {
  assert.deepEqual(openReviewTargets(countFinishedRecording(), { storeUrl: "" }).map(target => target.key), ["reviewed"]);
});

test("the tenth finished recording asks for a review, not earlier", () => {
  let state;
  for (let count = 1; count < 10; count++) {
    state = countFinishedRecording(state);
    assert.equal(starPromptDue(state), false, `recording ${count}`);
  }
  state = countFinishedRecording(state);
  assert.equal(state.finished, 10);
  assert.equal(starPromptDue(state), true);
});

test("later asks again only after ten more finished recordings", () => {
  let state = answerStarPrompt(finishedTimes(undefined, 10), "later");
  for (let count = 0; count < 9; count++) {
    state = countFinishedRecording(state);
    assert.equal(starPromptDue(state), false);
  }
  state = countFinishedRecording(state);
  assert.equal(starPromptDue(state), true);
});

test("a store review asks ten recordings later only for the Google review", () => {
  let state = answerStarPrompt(countFinishedRecording(), "store");
  assert.equal(starPromptDue(finishedTimes(state, 9)), false);
  state = finishedTimes(state, 10);
  assert.equal(starPromptDue(state), true);
  assert.deepEqual(openReviewTargets(state).map(target => [target.key, target.url]), [["reviewed", GOOGLE_REVIEW_URL]]);
});

test("a Google review asks ten recordings later only for the Chrome Web Store review", () => {
  const state = finishedTimes(answerStarPrompt(countFinishedRecording(), "reviewed"), 10);
  assert.deepEqual(openReviewTargets(state).map(target => [target.key, target.url]), [["store", CHROME_STORE_REVIEW_URL]]);
});

test("after both a Chrome Web Store review and a Google review nothing is asked", () => {
  const state = finishedTimes(answerStarPrompt(answerStarPrompt(countFinishedRecording(), "store"), "reviewed"), 20);
  assert.equal(starPromptDue(state), false);
});

test("the don't-ask-again checkbox never asks again, with Later or after a review", () => {
  for (const choice of ["later", "store", "reviewed", "starred"]) {
    const state = finishedTimes(answerStarPrompt(countFinishedRecording(), choice, true), 30);
    assert.equal(state.done, true);
    assert.equal(starPromptDue(state), false, choice);
  }
});

test("damaged saved state starts over instead of failing", () => {
  for (const saved of [null, "x", [], { finished: -3, nextAt: "a", done: "yes", store: 1, starred: 1, reviewed: "no" }]) {
    const state = countFinishedRecording(saved);
    assert.deepEqual(state, { finished: 1, nextAt: 10, done: false, store: false, reviewed: false, starred: false });
  }
});

test("the prompt texts have English, French and Spanish translations", async () => {
  const { translateText } = await import("../chrome-extension/i18n.js");
  const { STAR_PROMPT_TEXTS } = await import("../chrome-extension/star-prompt.js");
  for (const text of STAR_PROMPT_TEXTS) for (const language of ["en", "fr", "es"]) assert.notEqual(translateText(text, language), text, `${language}: ${text}`);
});
