#!/bin/sh
set -eu
# The companion server's SSH host comes from .env.deploy (see .env.deploy.example).
root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
if [ -r "$root/.env.deploy" ]; then . "$root/.env.deploy"; fi
ssh_host=${OWNSCREEN_SSH_HOST:?Set OWNSCREEN_SSH_HOST in .env.deploy to the SSH host of the companion server.}
git_bin=${SCREENREC_GIT:-/Library/Developer/CommandLineTools/usr/bin/git}
status=$("$git_bin" status --porcelain)
test -z "$status" || { echo "Commit or isolate pending application changes first." >&2; exit 1; }
commit=$("$git_bin" rev-parse HEAD)

umask 022
staging=$(mktemp -d "${TMPDIR:-/tmp}/screenrecorder-release.XXXXXX")
trap 'rm -rf "$staging"' EXIT
trap 'exit 1' HUP INT TERM
mkdir "$staging/source"
"$git_bin" archive "$commit" > "$staging/source.tar"
tar -xf "$staging/source.tar" -C "$staging/source"
npm --prefix "$root" run vendor:extension
cp -R "$root/chrome-extension/vendor" "$staging/source/chrome-extension/vendor"
node "$staging/source/tools/build/package-extension.mjs"
tar -cf "$staging/release.tar" -C "$staging/source" .

ssh "$ssh_host" "set -eu
umask 022
release=/opt/screenrecorder-releases/$commit
mkdir -m 755 \"\$release\"
tar -x --no-same-owner --no-same-permissions -C \"\$release\"
cd \"\$release\"
npm ci --omit=dev --no-audit
chmod -R go-w .
runuser -u screenrecorder -- node --test tests/backend.test.mjs tests/contacts.test.mjs tests/extension-engine.test.mjs
printf '%s\\n' '{\"commit\":\"$commit\",\"version\":2}' > release.json.tmp
mv release.json.tmp release.json" < "$staging/release.tar"
echo "Prepared /opt/screenrecorder-releases/$commit"
