#!/bin/bash
# Inspect the bundle without launching the application or any helper.
set -euo pipefail
cpu=${1:?arm64 or x86_64}
case "$cpu" in arm64|x86_64) ;; *) exit 2;; esac
app=${2:?OwnScreen.app}
main="$app/Contents/MacOS/ownscreen"
test -f "$main" && test -x "$main" || { echo "Missing executable: $main" >&2; exit 1; }
lipo -verify_arch "$cpu" "$main"
# Check by file type, including extensionless helpers and non-executable dylibs.
# With pipefail, a traversal failure also rejects the package.
find "$app" -type f -print0 | while IFS= read -r -d '' path; do
  kind=$(LC_ALL=C file -b -E "$path")
  case "$kind" in
    *Mach-O*)
      if ! lipo -verify_arch "$cpu" "$path"; then
        echo "Missing $cpu support: $path ($kind)" >&2
        exit 1
      fi
      ;;
  esac
done
