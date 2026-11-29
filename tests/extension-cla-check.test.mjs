import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const claCheck = require("../.github/scripts/cla-check.cjs");
const { PHRASE, isSignature, parseSignature } = claCheck;

// A small stand-in for the GitHub REST API as github-script exposes it.
function fakeGitHub({ commits, comments = [], signatures = null, branch = true, opener = commits.find(item => item.author)?.author || { id: 150677945, login: "sternbj", type: "User" },
  heads = [], total = commits.length, conflicts = 0 }) {
  const calls = { statuses: [], created: [], updated: [], files: [], refs: [] };
  let file = signatures && { sha: "file-sha", content: Buffer.from(JSON.stringify({ signatures })).toString("base64") };
  const notFound = () => Object.assign(new Error("Not Found"), { status: 404 });
  const rest = {
    pulls: {
      get: async () => ({ data: { state: "open", user: opener, commits: total, base: { repo: { default_branch: "main" } },
        head: { sha: heads.shift() || (total > commits.length ? "commit-300" : commits.at(-1)?.sha) } } }),
      listCommits: "listCommits",
    },
    issues: {
      listComments: "listComments",
      createComment: async args => { calls.created.push(args.body); },
      updateComment: async args => { calls.updated.push(args.body); },
    },
    repos: {
      get: async () => ({ data: { default_branch: "main" } }),
      getContent: async () => { if (!file) throw notFound(); return { data: file }; },
      createOrUpdateFileContents: async args => {
        if (conflicts-- > 0) throw Object.assign(new Error("Conflict"), { status: 409 });
        calls.files.push({ sha: args.sha, signatures: JSON.parse(Buffer.from(args.content, "base64").toString()).signatures });
      },
      createCommitStatus: async args => { calls.statuses.push(args); },
      listCommitStatusesForRef: async () => ({ data: [...calls.statuses].reverse() }),
    },
    git: {
      getRef: async ({ ref }) => {
        if (ref === "heads/cla-signatures" && !branch) throw notFound();
        return { data: { object: { sha: "main-sha" } } };
      },
      createRef: async args => { calls.refs.push(args.ref); },
    },
  };
  const paginate = async method => method === "listCommits" ? commits : comments;
  return { github: { rest, paginate }, calls };
}
const context = { repo: { owner: "Sternberg-Consulting-DE", repo: "ownscreen" }, payload: { pull_request: { number: 7 } } };
const commit = (sha, author) => ({ sha, author });
const alice = { id: 1, login: "alice", type: "User" };

test("an unsigned author fails the CLA status and is asked once to sign", async () => {
  const { github, calls } = fakeGitHub({ commits: [commit("a1", alice)] });
  await claCheck({ github, context });
  assert.equal(calls.statuses[0].state, "failure");
  assert.equal(calls.statuses[0].sha, "a1");
  assert.equal(calls.statuses[0].context, "CLA");
  assert.match(calls.created[0], /@alice/);
  assert.ok(calls.created[0].includes(PHRASE));
});

test("the signing comment is recorded with the CLA version and passes the status", async () => {
  const { github, calls } = fakeGitHub({ branch: false, commits: [commit("a1", alice)], comments: [
    { id: 8, user: { id: 5, login: "other-app[bot]", type: "Bot" }, body: "<!-- ownscreen-cla -->\nNot ours" },
    { id: 9, user: { id: 41898282, login: "github-actions[bot]", type: "Bot" }, body: "<!-- ownscreen-cla -->\nPlease sign" },
    { user: { id: 1, login: "alice", type: "User" }, body: PHRASE, created_at: "2026-11-28T10:00:00Z", updated_at: "2026-11-28T10:00:00Z", html_url: "https://x/c/1" },
  ] });
  await claCheck({ github, context });
  assert.deepEqual(calls.refs, ["refs/heads/cla-signatures"]);
  assert.equal(calls.files[0].signatures[0].login, "alice");
  assert.equal(calls.files[0].signatures[0].cla, "1.0");
  assert.equal(calls.statuses[0].state, "success");
  assert.equal(calls.updated.length, 1);
  assert.match(calls.updated[0], /Everyone in this pull request has signed/);
  assert.equal(calls.created.length, 0);
});

test("a stored signature of the same version counts on later pull requests", async () => {
  const { github, calls } = fakeGitHub({ commits: [commit("a1", alice)], signatures: [{ id: 1, login: "alice", cla: "1.0" }] });
  await claCheck({ github, context });
  assert.equal(calls.statuses[0].state, "success");
  assert.equal(calls.files.length, 0);
  assert.equal(calls.created.length, 0);
});

test("only the exact phrase signs; quoting it inside other text does not", () => {
  assert.equal(isSignature(PHRASE), true);
  assert.equal(isSignature(`> ${PHRASE}.  `), true);
  assert.equal(isSignature(PHRASE.toUpperCase()), true);
  assert.equal(isSignature(`I do not agree with "${PHRASE}"`), false);
  assert.equal(isSignature(`${PHRASE} but only for this file`), false);
});

test("exemptions follow verified accounts, never a claimed name", async () => {
  const owner = { id: 150677945, login: "sternbj", type: "User" };
  const bot = { id: 49699333, login: "dependabot[bot]", type: "Bot" };
  const impostor = { id: 3, login: "sternbj-fan", type: "User" };
  const { github, calls } = fakeGitHub({ opener: owner, commits: [commit("o1", owner), commit("b1", bot), commit("i1", impostor)] });
  await claCheck({ github, context });
  assert.equal(calls.statuses[0].state, "failure");
  assert.match(calls.created[0], /@sternbj-fan/);
  assert.doesNotMatch(calls.created[0], /@sternbj[ ,.]|dependabot/);
});

test("a commit that belongs to no GitHub account cannot pass", async () => {
  const { github, calls } = fakeGitHub({ opener: { id: 150677945, login: "sternbj", type: "User" }, commits: [commit("deadbeef1", null)] });
  await claCheck({ github, context });
  assert.equal(calls.statuses[0].state, "failure");
  assert.match(calls.created[0], /deadbee/);
});

test("a signature on behalf of a company records the company", () => {
  assert.deepEqual({ ...parseSignature(`${PHRASE} on behalf of Example GmbH.`) }, { entity: "Example GmbH" });
  assert.equal(parseSignature(`${PHRASE} on behalf of`), null);
  assert.equal(parseSignature(`${PHRASE} on behalf of A\nand more text`), null);
});

test("whoever opens the pull request signs, even if every commit claims the owner's email", async () => {
  const owner = { id: 150677945, login: "sternbj", type: "User" };
  const { github, calls } = fakeGitHub({ opener: { id: 4, login: "mallory", type: "User" }, commits: [commit("m1", owner)] });
  await claCheck({ github, context });
  assert.equal(calls.statuses[0].state, "failure");
  assert.match(calls.created[0], /@mallory/);
});

test("an edited comment never signs, because someone else may have changed it", async () => {
  const { github, calls } = fakeGitHub({ commits: [commit("a1", alice)], comments: [
    { user: { id: 1, login: "alice", type: "User" }, body: PHRASE, created_at: "2026-11-28T10:00:00Z", updated_at: "2026-11-28T11:00:00Z" },
  ] });
  await claCheck({ github, context });
  assert.equal(calls.files.length, 0);
  assert.equal(calls.statuses[0].state, "failure");
});

test("a push during the check leaves the status to the run of that push", async () => {
  const { github, calls } = fakeGitHub({ commits: [commit("a1", alice)], heads: ["a1", "newer"], signatures: [{ id: 1, login: "alice", cla: "1.0" }] });
  await claCheck({ github, context });
  assert.equal(calls.statuses.length, 0);
});

test("more commits than GitHub lists cannot pass", async () => {
  const { github, calls } = fakeGitHub({ commits: [commit("a1", alice)], total: 300, signatures: [{ id: 1, login: "alice", cla: "1.0" }] });
  await claCheck({ github, context });
  assert.equal(calls.statuses[0].state, "failure");
  assert.match(calls.created[0], /more than 250 commits/);
});

test("a signature written while another pull request saves is kept after a retry", async () => {
  const { github, calls } = fakeGitHub({ conflicts: 1, commits: [commit("a1", alice)], comments: [
    { user: { id: 1, login: "alice", type: "User" }, body: PHRASE, created_at: "2026-11-28T10:00:00Z", updated_at: "2026-11-28T10:00:00Z" },
  ] });
  await claCheck({ github, context });
  assert.equal(calls.files.length, 1);
  assert.equal(calls.statuses[0].state, "success");
});

test("signing again on behalf of another company is recorded too", async () => {
  const { github, calls } = fakeGitHub({ commits: [commit("a1", alice)], signatures: [{ id: 1, login: "alice", cla: "1.0" }], comments: [
    { user: { id: 1, login: "alice", type: "User" }, body: `${PHRASE} on behalf of Example GmbH`, created_at: "t", updated_at: "t" },
  ] });
  await claCheck({ github, context });
  assert.equal(calls.files[0].signatures.at(-1).onBehalfOf, "Example GmbH");
  assert.equal(calls.files[0].signatures.length, 2);
  assert.equal(calls.statuses[0].state, "success");
});

test("exactly 250 commits pass, and the bot links to the full CLA", async () => {
  const commits = Array.from({ length: 250 }, (_, index) => commit(`c${index}`, alice));
  const { github, calls } = fakeGitHub({ commits });
  await claCheck({ github, context });
  assert.equal(calls.statuses[0].state, "failure");
  assert.doesNotMatch(calls.created[0], /more than 250/);
  assert.match(calls.created[0], /https:\/\/github\.com\/Sternberg-Consulting-DE\/ownscreen\/blob\/main\/CLA\.md/);
});

test("a comment without text does not break the check", async () => {
  assert.equal(isSignature(null), false);
  const { github, calls } = fakeGitHub({ commits: [commit("a1", alice)], comments: [{ user: { id: 1, login: "alice", type: "User" }, body: null, created_at: "t", updated_at: "t" }] });
  await claCheck({ github, context });
  assert.equal(calls.statuses[0].state, "failure");
});

test("an unchanged result is not written again", async () => {
  const { github, calls } = fakeGitHub({ commits: [commit("a1", alice)] });
  await claCheck({ github, context });
  await claCheck({ github, context });
  assert.equal(calls.statuses.length, 1);
});
