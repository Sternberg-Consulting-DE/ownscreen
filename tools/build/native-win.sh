#!/bin/bash
# Cross-build a Windows preview on a Unix host with llvm-mingw on PATH.
# Supply the pinned webview2-com-sys crate from the Cargo registry for the loader.
set -euo pipefail
cd "$(dirname "$0")/../.."
loader="${1:?Pass the webview2-com-sys crate directory}"
out="$PWD/artifacts/windows"
target_dir="${CARGO_TARGET_DIR:-$PWD/standalone/native/target}"
for cpu in aarch64 x86_64; do
  case "$cpu" in
    aarch64) arch=arm64; pattern="Aarch64" ;;
    x86_64) arch=x64; pattern="x86-64" ;;
  esac
  target="$cpu-pc-windows-gnullvm"
  export CARGO_TARGET_AARCH64_PC_WINDOWS_GNULLVM_LINKER=aarch64-w64-mingw32-clang
  export CARGO_TARGET_X86_64_PC_WINDOWS_GNULLVM_LINKER=x86_64-w64-mingw32-clang
  cargo build --locked --release --target "$target" --manifest-path standalone/native/Cargo.toml
  stage="$out/$arch"
  mkdir -p "$stage"
  cp "$target_dir/$target/release/ownscreen.exe" "$stage/OwnScreen.exe"
  cp "$loader/$arch/WebView2Loader.dll" "$stage/"
  cp LICENSE THIRD_PARTY_NOTICES.md "$stage/"
  for binary in "$stage"/{OwnScreen.exe,WebView2Loader.dll}; do
    file "$binary" | grep -i "$pattern"
  done
done
