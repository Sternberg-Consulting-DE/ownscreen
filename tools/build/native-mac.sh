#!/bin/bash
# Local ad-hoc test images only. A distribution build requires Developer ID and notarization.
set -euo pipefail
cd "$(dirname "$0")/../.."
arch="${1:?Pass arm64 or x86_64}"
case "$arch" in
  arm64) target=aarch64-apple-darwin ;;
  x86_64) target=x86_64-apple-darwin ;;
  *) exit 2 ;;
esac
mkdir -p artifacts/desktop
out="$PWD/artifacts/desktop"
stage="$(mktemp -d "$out/stage-XXXXXXXX")"
trap 'rm -rf "$stage"' EXIT
cd standalone/native
export MACOSX_DEPLOYMENT_TARGET=15.0
if [ "$(uname -m)" = "$arch" ]; then
  npm exec --yes --package=@tauri-apps/cli@2.13.1 -- tauri build --bundles app --no-sign
  build="${CARGO_TARGET_DIR:-target}/release"
else
  npm exec --yes --package=@tauri-apps/cli@2.13.1 -- tauri build --target "$target" --bundles app --no-sign
  build="${CARGO_TARGET_DIR:-target}/$target/release"
fi
app="$stage/OwnScreen.app"
ditto "$build/bundle/macos/OwnScreen.app" "$app"
lipo -verify_arch "$arch" "$app/Contents/MacOS/ownscreen"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
ln -s /Applications "$stage/Applications"
image="$out/OwnScreen-preview-$arch.dmg"
hdiutil create -format UDZO -volname OwnScreen -srcfolder "$stage" "$image"
hdiutil verify "$image"
