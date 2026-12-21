#!/bin/bash
# Compare two trusted local builds of the same architecture in a temporary home.
set -euo pipefail
cpu=${1:?arm64 or x86_64}
case "$cpu" in arm64|x86_64) ;; *) exit 2;; esac
# A translated shell can report x86_64 on Apple silicon.
host=$(uname -m)
if [[ $(sysctl -n hw.optional.arm64 2>/dev/null || true) == 1 ]]; then host=arm64; fi
if [[ "$cpu" != "$host" ]]; then
  echo "Upgrade test needs a native $cpu Mac. Use tools/build/verify-mac-app.sh for static checks." >&2
  exit 2
fi
old=${2:?previous DMG}
new=${3:?replacement DMG}
root=$(mktemp -d)
root=$(cd "$root" && pwd -P)
volume="$root/volume"
home="$root/home"
app="$home/Applications/OwnScreen.app"
config="$home/Library/Application Support/com.sternberg-consulting.ownscreen/library.json"
library="$home/Custom folder/OwnScreen"
cleanup() {
  if [[ -n ${pid:-} ]]; then kill "$pid" 2>/dev/null || true; fi
  if mount | grep -Fq " on $volume "; then
    hdiutil detach "$volume" || return 1
  fi
  rm -rf "$root"
}
trap cleanup EXIT
mkdir -p "$volume" "$home/Applications" "$home/Movies/OwnScreen" "$library" "$(dirname "$config")"
python3 -c 'import json,sys; print(json.dumps(sys.argv[1]))' "$library" >"$config"
ffmpeg -nostdin -n -v error -f lavfi -i testsrc2=size=320x180:duration=1 \
  -f lavfi -i sine=frequency=523:duration=1 -c:v libx264 -c:a aac "$library/Before.mp4"
cp "$library/Before.mp4" "$home/Movies/OwnScreen/Original.mp4"
printf 'Before update\n' >"$library/Notes.txt"
shasum -a256 "$config" "$library/Before.mp4" "$library/Notes.txt" "$home/Movies/OwnScreen/Original.mp4" >"$root/files"
for image in "$old" "$new"; do
  hdiutil attach -readonly -nobrowse -mountpoint "$volume" "$image"
  if [[ -d "$app" ]]; then mv "$app" "$root/previous.app"; fi
  ditto "$volume/OwnScreen.app" "$app"
  hdiutil detach "$volume"
  codesign --verify --strict --deep "$app"
  binary="$app/Contents/MacOS/ownscreen"
  test "$(lipo -archs "$binary")" = "$cpu"
  "$(dirname "$0")/../build/verify-mac-app.sh" "$cpu" "$app"
  if [[ -d "$root/previous.app" ]]; then
    if cmp -s "$root/previous.app/Contents/MacOS/ownscreen" "$binary"; then
      echo "Expected two different builds" >&2
      exit 1
    fi
  fi
  env -i HOME="$home" CFFIXED_USER_HOME="$home" TMPDIR="$root/" PATH="/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin" "$binary" &
  pid=$!
  sleep 6
  kill -0 "$pid"
  swift - "$pid" <<'SWIFT'
import CoreGraphics
import Foundation
guard let pid = Int(CommandLine.arguments[1]),
      let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]],
      windows.contains(where: { item in
          guard item[kCGWindowOwnerPID as String] as? Int == pid,
                item[kCGWindowLayer as String] as? Int == 0,
                let rect = item[kCGWindowBounds as String] as? [String: NSNumber] else { return false }
          return (rect["Width"]?.intValue ?? 0) >= 520 && (rect["Height"]?.intValue ?? 0) >= 550
      }) else { exit(1) }
print("Verified visible desktop window")
SWIFT
  kill "$pid"
  wait "$pid" || true
  pid=
  shasum -a256 -c "$root/files"
  ffmpeg -v error -nostdin -xerror -i "$library/Before.mp4" -map 0:v -map 0:a -f null -
done
echo "Verified $cpu bundle replacement and preserved files"
