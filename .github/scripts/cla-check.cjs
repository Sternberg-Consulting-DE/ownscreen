// Contributor License Agreement check for pull requests.
//
// Every commit author must be a GitHub account that has signed CLA.md once,
// by commenting the signing phrase in a pull request. Signatures are kept in
// signatures/cla.json on the cla-signatures branch, with the CLA version.
// The result is a "CLA" commit status on the pull request's head commit, so
// branch protection can require it. Pull request code is never run.
const CLA_VERSION = "1.0";
const PHRASE = `I have read the OwnScreen CLA version ${CLA_VERSION} and I hereby sign it`;
const BRANCH = "cla-signatures";
const FILE = "signatures/cla.json";
const MARKER = "<!-- ownscreen-cla -->";
// The project owner (sternbj) holds the rights already. Matched by account
// id, never by a name that a commit could claim.
const EXEMPT_IDS = [150677945];
// github-actions[bot], the account this workflow comments as.
const WORKFLOW_BOT_ID = 41898282;
// GitHub lists at most this many commits of a pull request.
const COMMIT_LIMIT = 250;

// A comment signs only if it is exactly the phrase, optionally followed by
// "on behalf of <legal entity>". Quoting markers, case, surrounding space and
// a final full stop are tolerated; nothing else. Returns the signature or null.
function parseSignature(body) {
  const text = (body || "").trim().replace(/^>\s*/, "").replace(/\.$/, "").trim();
  if (text.toLowerCase().slice(0, PHRASE.length) !== PHRASE.toLowerCase()) return null;
  const rest = text.slice(PHRASE.length);
  if (!rest) return { entity: null };
  const entity = /^ on behalf of (\S.{0,199})$/i.exec(rest);
  return entity && !/\n/.test(entity[1]) ? { entity: entity[1].trim() } : null;
}
const isSignature = body => parseSignature(body) !== null;

const exempt = account => account.type === "Bot" || EXEMPT_IDS.includes(account.id);
// Who has to sign: the account that opened the pull request, which GitHub
// authenticates, and the account behind each commit author. Commit authors
// are only attributed by email, so the opener always signs as well: claiming
// someone else's email never lets a pull request through unsigned. A commit
// whose author email belongs to no account cannot be attributed and fails.
function requiredSigners(commits, opener) {
  const signers = new Map(), unlinked = [];
  if (opener && !exempt(opener)) signers.set(opener.id, opener.login);
  for (const commit of commits) {
    const author = commit.author;
    if (!author) { unlinked.push(commit.sha); continue; }
    if (!exempt(author)) signers.set(author.id, author.login);
  }
  return { signers, unlinked };
}

function report({ missing, unlinked, truncated, cla }) {
  if (truncated) return `${MARKER}\nThis pull request has more than ${COMMIT_LIMIT} commits, which the CLA check cannot read completely. Please squash them into fewer commits.`;
  if (!missing.length && !unlinked.length)
    return `${MARKER}\nEveryone in this pull request has signed the [Contributor License Agreement](${cla}). Thank you!`;
  const lines = [MARKER, `Thank you for your contribution! Before it can be merged, please sign the [Contributor License Agreement](${cla}) once.`];
  if (missing.length) lines.push("", `Still to sign: ${missing.map(login => `@${login}`).join(", ")}. Reply in this pull request with a new comment that says exactly the following (when signing for a company, add "on behalf of" and its name):`, "", `> ${PHRASE}`);
  if (unlinked.length) lines.push("", `These commits use an email address that belongs to no GitHub account, so their author cannot sign: ${unlinked.map(sha => sha.slice(0, 7)).join(", ")}. Add the email to your GitHub account, or rewrite the commits with your GitHub email.`);
  return lines.join("\n");
}

async function loadSignatures(github, repo) {
  try {
    const { data } = await github.rest.repos.getContent({ ...repo, path: FILE, ref: BRANCH });
    return { sha: data.sha, list: JSON.parse(Buffer.from(data.content, "base64").toString("utf8")).signatures || [] };
  } catch (error) {
    if (Number(error.status) !== 404) throw error;
    return { sha: undefined, list: [] };
  }
}

async function saveSignatures(github, repo, added) {
  try { await github.rest.git.getRef({ ...repo, ref: `heads/${BRANCH}` }); }
  catch (error) {
    if (Number(error.status) !== 404) throw error;
    const { data: info } = await github.rest.repos.get(repo);
    const { data: base } = await github.rest.git.getRef({ ...repo, ref: `heads/${info.default_branch}` });
    // Another pull request may have created it a moment ago.
    try { await github.rest.git.createRef({ ...repo, ref: `refs/heads/${BRANCH}`, sha: base.object.sha }); }
    catch (raceError) { if (Number(raceError.status) !== 422) throw raceError; }
  }
  // Another pull request may write at the same time: on a conflict, read the
  // file again and add these signatures to what is there now.
  for (let attempt = 1; ; attempt++) {
    const stored = await loadSignatures(github, repo);
    const fresh = added.filter(entry => !stored.list.some(other => other.id === entry.id && other.cla === entry.cla && (other.onBehalfOf || null) === (entry.onBehalfOf || null)));
    if (!fresh.length) return;
    try {
      await github.rest.repos.createOrUpdateFileContents({ ...repo, path: FILE, branch: BRANCH, sha: stored.sha,
        message: `Record CLA ${CLA_VERSION} signature of ${fresh.map(entry => entry.login).join(", ")}`,
        content: Buffer.from(JSON.stringify({ signatures: [...stored.list, ...fresh] }, null, 2) + "\n").toString("base64") });
      return;
    } catch (error) {
      if (![409, 422].includes(Number(error.status)) || attempt === 3) throw error;
    }
  }
}

module.exports = async function claCheck({ github, context }) {
  const repo = { owner: context.repo.owner, repo: context.repo.repo };
  const number = context.payload.pull_request?.number ?? context.payload.issue?.number;
  const { data: pull } = await github.rest.pulls.get({ ...repo, pull_number: number });
  if (pull.state !== "open") return;
  const commits = await github.paginate(github.rest.pulls.listCommits, { ...repo, pull_number: number, per_page: 100 });
  // A push while reading would mix two revisions; the push's own run checks it.
  const { data: current } = await github.rest.pulls.get({ ...repo, pull_number: number });
  if (current.head.sha !== pull.head.sha) return;
  const truncated = pull.commits > COMMIT_LIMIT || commits.length !== pull.commits;
  if (!truncated && commits.at(-1)?.sha !== pull.head.sha) return;
  const { signers, unlinked } = requiredSigners(commits, pull.user);

  const stored = await loadSignatures(github, repo);
  const signed = id => stored.list.some(entry => entry.id === id && entry.cla === CLA_VERSION);
  const comments = await github.paginate(github.rest.issues.listComments, { ...repo, issue_number: number, per_page: 100 });
  const added = [];
  for (const comment of comments) {
    const id = comment.user?.id;
    // An edited comment may have been changed by someone else (collaborators
    // can edit comments), so only a comment as it was written signs.
    if (comment.updated_at !== comment.created_at) continue;
    const signature = parseSignature(comment.body);
    if (!signers.has(id) || !signature) continue;
    // Signing again "on behalf of" another entity is recorded as well.
    const same = entry => entry.id === id && entry.cla === CLA_VERSION && (entry.onBehalfOf || null) === signature.entity;
    if (stored.list.some(same) || added.some(same)) continue;
    added.push({ id, login: comment.user.login, cla: CLA_VERSION, ...(signature.entity ? { onBehalfOf: signature.entity } : {}),
      signedAt: comment.created_at, pullRequest: number, comment: comment.html_url });
  }
  if (added.length) await saveSignatures(github, repo, added);

  const missing = [...signers].filter(([id]) => !signed(id) && !added.some(entry => entry.id === id)).map(([, login]) => login);
  const passed = !truncated && !missing.length && !unlinked.length;
  const status = { state: passed ? "success" : "failure", description: passed ? "All contributors signed the CLA" : truncated ? `More than ${COMMIT_LIMIT} commits` : missing.length ? `Waiting for: ${missing.join(", ")}`.slice(0, 140) : "Commits without a GitHub account" };
  // Every comment runs this check; only a changed result is written again.
  const { data: earlier } = await github.rest.repos.listCommitStatusesForRef({ ...repo, ref: pull.head.sha, per_page: 100 });
  const latest = earlier.find(entry => entry.context === "CLA");
  if (latest?.state !== status.state || latest?.description !== status.description)
    await github.rest.repos.createCommitStatus({ ...repo, sha: pull.head.sha, context: "CLA", ...status });

  // One comment per pull request, updated instead of repeated. Nothing is
  // posted while everyone had signed already.
  const cla = `https://github.com/${repo.owner}/${repo.repo}/blob/${pull.base.repo?.default_branch || "main"}/CLA.md`;
  const body = report({ missing, unlinked, truncated, cla });
  const previous = comments.find(comment => comment.user?.id === WORKFLOW_BOT_ID && comment.body?.startsWith(MARKER));
  if (previous) { if (previous.body !== body) await github.rest.issues.updateComment({ ...repo, comment_id: previous.id, body }); }
  else if (!passed) await github.rest.issues.createComment({ ...repo, issue_number: number, body });
};
module.exports.isSignature = isSignature;
module.exports.parseSignature = parseSignature;
module.exports.requiredSigners = requiredSigners;
module.exports.PHRASE = PHRASE;
