#!/bin/sh
# Package a previously built Linux binary. The architecture is read from the ELF.
set -eu
cd "$(dirname "$0")/../.."
binary="${1:?Pass a Linux OwnScreen executable}"
case "$(file -b "$binary")" in
  "ELF 64-bit"*"ARM aarch64"*) arch=arm64 ;;
  "ELF 64-bit"*"x86-64"*) arch=amd64 ;;
  *) echo "Expected an AArch64 or x86-64 Linux executable" >&2; exit 1 ;;
esac
mkdir -p artifacts/desktop
root=$(mktemp -d artifacts/desktop/deb-XXXXXXXX)
trap 'rm -rf "$root"' EXIT
mkdir -p "$root/DEBIAN" "$root/usr/bin" "$root/usr/share/applications" "$root/usr/share/icons/hicolor/128x128/apps" "$root/usr/share/doc/ownscreen"
install -m 755 "$binary" "$root/usr/bin/ownscreen"
install -m 644 chrome-extension/icons/recorder-128.png "$root/usr/share/icons/hicolor/128x128/apps/ownscreen.png"
install -m 644 LICENSE "$root/usr/share/doc/ownscreen/copyright"
install -m 644 THIRD_PARTY_NOTICES.md "$root/usr/share/doc/ownscreen/"
cat > "$root/DEBIAN/control" <<CONTROL
Package: ownscreen
Version: 0.1.0~preview5
Architecture: $arch
Maintainer: OwnScreen developers <noreply@github.com>
Section: video
Priority: optional
Depends: ffmpeg, pulseaudio-utils, xdg-utils, libayatana-appindicator3-1, gstreamer1.0-libav, gstreamer1.0-plugins-good, libwebkit2gtk-4.1-0, libgtk-3-0, libpipewire-0.3-0, libasound2, libxdo3, libssl3, libxfixes3, libx11-6
Description: Local screen and window recording preview
 Records video to local MP4 files with optional microphone and system audio.
CONTROL
cat > "$root/usr/share/applications/ownscreen.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=OwnScreen
Exec=ownscreen
Icon=ownscreen
Terminal=false
Categories=AudioVideo;Recorder;
DESKTOP
chmod 755 "$root"
dpkg-deb --root-owner-group --build "$root" "artifacts/desktop/OwnScreen-preview-$arch.deb"
