#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
verify=tools/build/verify-mac-app.sh
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
app="$root/OwnScreen.app"
main="$app/Contents/MacOS/ownscreen"
helper="$app/Contents/Helpers/Call helper.app/Contents/MacOS/Call helper"
mkdir -p "$(dirname "$main")" "$(dirname "$helper")"
echo 'int main(void) { return 0; }' > "$root/test.c"
for cpu in arm64 x86_64; do
  clang -arch "$cpu" "$root/test.c" -o "$root/$cpu"
done
lipo -create "$root/arm64" "$root/x86_64" -output "$root/universal"
cp "$root/universal" "$main"
echo fixture > "$app/Contents/data.txt"
for cpu in arm64 x86_64; do
  other=arm64
  if [[ "$cpu" == arm64 ]]; then other=x86_64; fi
  cp "$root/universal" "$helper"
  "$verify" "$cpu" "$app"
  cp "$root/$other" "$helper"
  chmod -x "$helper"
  if "$verify" "$cpu" "$app" 2>"$root/error"; then exit 1; fi
  grep -Fq "Missing $cpu support: $helper" "$root/error"
  cp "$root/$cpu" "$helper"
  "$verify" "$cpu" "$app"
  echo "Verified $cpu, universal and mismatched helper"
done
cp "$root/arm64" "$main"
if "$verify" x86_64 "$app"; then exit 1; fi
foreign=arm64
if [[ $(sysctl -n hw.optional.arm64 2>/dev/null || true) == 1 ]]; then foreign=x86_64; fi
if bash tools/test/native-upgrade-mac.sh "$foreign" missing missing 2>"$root/error"; then exit 1; fi
grep -Fq "needs a native $foreign Mac" "$root/error"
echo "Foreign upgrade stopped before mount or launch"
