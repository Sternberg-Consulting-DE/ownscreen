#!/bin/sh
# Installs the OwnScreen helper with one command (macOS and Linux):
#   curl -fsSL https://raw.githubusercontent.com/Sternberg-Consulting-DE/ownscreen/main/helper/get.sh | sh
# Remove it again with: ... | sh -s -- --uninstall
set -eu
base="${OWNSCREEN_HELPER_BASE:-https://raw.githubusercontent.com/Sternberg-Consulting-DE/ownscreen/main/helper}"

if ! command -v node >/dev/null 2>&1; then
  echo "The OwnScreen helper needs Node.js 22 or later. Install it from https://nodejs.org, open a new terminal and run this command again." >&2
  exit 1
fi
major=$(node -p 'process.versions.node.split(".")[0]')
if [ "$major" -lt 22 ]; then
  echo "The OwnScreen helper needs Node.js 22 or later, but this computer has Node.js $major. Install the current version from https://nodejs.org and run this command again." >&2
  exit 1
fi

folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT
for file in install.mjs ownscreen-helper.mjs host.mjs cli-routes.mjs chatgpt.mjs paths.mjs; do
  curl -fsSL "$base/$file" -o "$folder/$file"
done
node "$folder/install.mjs" "$@"
