# Working on OwnScreen

These rules apply to every coding agent and every person working here.

## The repository

- The only repository is **[Sternberg-Consulting-DE/ownscreen](https://github.com/Sternberg-Consulting-DE/ownscreen)**. It is public: everything you commit is published.
- `sternbj/screenrecorder` is the retired development repository. It is archived and read-only. Never clone it, push to it, open pull requests or issues there, or copy branches from it. Its history ends at version 1.5.4. This repository starts fresh at `v0.1.0`.
- Before you start, check that `git remote get-url origin` is `https://github.com/Sternberg-Consulting-DE/ownscreen.git`. If it is anything else, stop and tell the user.

## One feature, one branch

- Every feature or fix gets its own short branch, started from the current `origin/main`. Never work directly on `main`.
- A branch holds only the change it is named for. Unrelated fixes, redesigns or clean-ups go on their own branch, even when they are small.
- Work in a separate git worktree in the project's `branches/` folder, named after the branch with `/` replaced by `-` (for example `git worktree add branches/fix-audio-fetch -b fix/audio-fetch origin/main`). Git ignores `branches/`. Never put worktrees next to the project, in `/tmp` or elsewhere. Other sessions move the main checkout and the local `main`.
- Link the GitHub issue when one exists. Keep bugs and planned features in Issues.

## Keep the history straight

- Set `git config --local pull.rebase true`, so `git pull` never creates a "Merge branch 'main' of …" commit.
- Before merging, rebase the branch onto the current `origin/main` (`git fetch && git rebase origin/main`). Never merge `main` into a branch, and never add an `integration/*` branch.
- Merge the branch locally into `main` and run the checks there before pushing. Never push a branch whose commits are not in the local `main`; `.githooks/pre-push` enforces this.
- Merge a branch once. Never cherry-pick commits from a branch and then merge that branch as well.
- After merging, push `main`, delete the branch locally and on GitHub, and fast-forward the local `main` of the main checkout.
- Temporary checkouts for builds or checks also go in `branches/`. When a branch is merged or dropped, delete its folder in `branches/` (`git worktree remove branches/<name>`) together with those checkouts. Before deleting, make sure it has no uncommitted changes and no commits missing from `origin/main`. Keep `../OwnScreen-screenshots`: it holds the screenshots shown to the user.
- Releases are `vX.Y.Z` tags on `main`. Never rewrite or force-push `main` or a tag.

## Do not change what the task does not cover

- Do not remove, hide, move or restyle existing features, settings sections or screens unless the task asks for it. If a change seems necessary, ask first.
- When a feature the user expects is missing, check `git log` across all branches before rebuilding it, and say whether it ever existed.
- Mention every user-visible change in the commit message, so nothing changes unnoticed.
- A change to a feature's code path keeps its tests passing and adds a test for each new path through it (for example a new start route must still show the countdown). Never delete or weaken an existing test to make a change pass; ask first.

## Repository layout and code hygiene

- Keep the repository root limited to project documentation, config files, and top-level directories (`chrome-extension/`, `companion/`, `standalone/`, `website/`, `helper/`, `feedback-worker/`, `docs/`, `tests/`, `tools/`). Put companion server code in `companion/` (`companion/server.mjs`, `companion/lib/`) and its web app assets in `companion/web/`. Do not add loose source files to the root. `store-assets/` (store texts and images) is local only and ignored by git.
- Keep `tools/` organized by purpose: build and packaging scripts in `tools/build/`, browser QA, smoke, and benchmark scripts in `tools/test/`, and server deployment scripts in `tools/deploy/`.
- Keep modules focused and readable (target ~600–800 lines per source file). Do not grow files past ~800 lines; split new features or subsystems into dedicated modules instead of appending to existing large files. ESLint warns via `max-lines` when a file exceeds 800 non-blank, non-comment lines.
- Never commit generated or rebuildable binaries (anything reproducible from `package-lock.json`, such as `chrome-extension/vendor/` for OCR, Whisper, AEC3, and Mediabunny) or files larger than 1 MB. `.githooks/pre-commit` blocks newly staged files over 1 MB (excluding `package-lock.json`). Extension vendor bundles are ignored in `.gitignore` and rebuilt automatically by `npm ci` (`postinstall`) or `npm run vendor:extension`.
- Never commit screenshots, test videos, or build ZIPs under `artifacts/`. Only store package manifests and upload state explicitly allowlisted in `.gitignore` belong in git.

## Checks

- Install with `npm ci`. Pin direct dependencies exactly and commit the matching `package-lock.json`. Review and merge or close grouped Dependabot PRs promptly so stale `dependabot/*` branches do not accumulate, and run `npm audit` and `npm audit --omit=dev` when updating dependencies.
- Run `npm run check` and `npm test` before merge, and make sure the GitHub **CI** jobs pass. `npm run check` automatically syntax-checks every `.js`/`.mjs` file in the repository (`tools/build/check.mjs`) and runs ESLint (`npm run lint`); `npm run test:backend` discovers all non-extension `tests/*.test.mjs` files automatically. Use `npm run format` / `npm run format:check` (Prettier) and `.editorconfig` for consistent formatting. For behavior changes, review the diff and test the affected flow in the relevant browser with synthetic data.
- Keep the Gitleaks hook active (`git config --local core.hooksPath .githooks`). Store secrets in environment variables or the relevant secret manager, never in the repository. Follow [SECURITY.md](SECURITY.md) for private reports.
- `website/` is served at ownscreen.sternberg-consulting.com by `.github/workflows/pages.yml`. The Chrome extension opens `website/drive-folder.html` there, so keep its address working.
- Record user-visible changes under **Unreleased** in [CHANGELOG.md](CHANGELOG.md). For a release, review the full diff and audit results, test the exact build, and follow the [release steps](README.md#release).
