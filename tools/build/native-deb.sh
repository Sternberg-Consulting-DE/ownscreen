#!/bin/sh
# Tauri patches the executable and embeds its architecture-specific asset plugin.
set -eu
cd "$(dirname "$0")/../.."
binary="${1:?Pass a Linux OwnScreen executable}"
case "$(file -b "$binary")" in
  "ELF 64-bit"*"ARM aarch64"*) arch=arm64 ;;
  "ELF 64-bit"*"x86-64"*) arch=amd64 ;;
  *) echo "Expected an AArch64 or x86-64 Linux executable" >&2; exit 1 ;;
esac
mkdir -p artifacts/desktop
root=$(mktemp -d "$PWD/artifacts/desktop/deb-XXXXXXXX")
trap 'rm -rf "$root"' EXIT
mkdir -p "$root/release"
install -m 755 "$binary" "$root/release/ownscreen"
(
  cd standalone/native
  export CARGO_TARGET_DIR="$root"
  if command -v tauri >/dev/null && [ "$(tauri --version)" = "tauri-cli 2.13.1" ]; then
    tauri bundle --bundles deb --no-sign
  else
    npm exec --yes --package=@tauri-apps/cli@2.13.1 -- tauri bundle --bundles deb --no-sign
  fi
)
set -- "$root"/release/bundle/deb/*.deb
test "$#" -eq 1
test "$(dpkg-deb -f "$1" Architecture)" = "$arch"
dpkg-deb -c "$1" | grep 'usr/lib/OwnScreen/gstreamer-1.0/libgsttauriasset.so$'
mv "$1" "artifacts/desktop/OwnScreen-preview-$arch.deb"
