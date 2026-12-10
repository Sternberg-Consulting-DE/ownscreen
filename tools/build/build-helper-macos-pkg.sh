#!/bin/sh
# Builds OwnScreen-Helper-macOS.pkg from one binary (--binary <path>) or
# merges arm64 + x64 binaries (--arm64 <path> --x64 <path>) into a universal binary.
set -eu

BINARY=""
ARM64=""
X64=""
VERSION="3.0.0"
OUT="artifacts/helper/OwnScreen-Helper-macOS.pkg"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --binary) BINARY="$2"; shift 2 ;;
    --arm64) ARM64="$2"; shift 2 ;;
    --x64) X64="$2"; shift 2 ;;
    --version) VERSION="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

ROOT="$WORK/root"
SCRIPTS="$WORK/scripts"
INSTALL_DIR="$ROOT/Library/Application Support/OwnScreen"
mkdir -p "$INSTALL_DIR" "$SCRIPTS" "$(dirname "$OUT")"

if [ -n "$ARM64" ] && [ -n "$X64" ]; then
  lipo -create "$ARM64" "$X64" -output "$INSTALL_DIR/ownscreen-helper"
elif [ -n "$BINARY" ]; then
  cp "$BINARY" "$INSTALL_DIR/ownscreen-helper"
else
  echo "Provide --binary <path> or both --arm64 <path> and --x64 <path>." >&2
  exit 1
fi
chmod 755 "$INSTALL_DIR/ownscreen-helper"

if [ -n "${APPLE_APP_IDENTITY:-}" ]; then
  codesign --force --options runtime --timestamp --sign "$APPLE_APP_IDENTITY" "$INSTALL_DIR/ownscreen-helper"
else
  codesign --force --sign - "$INSTALL_DIR/ownscreen-helper"
fi

cat > "$INSTALL_DIR/uninstall.sh" <<'EOF'
#!/bin/sh
set -eu
HELPER="/Library/Application Support/OwnScreen/ownscreen-helper"
if [ -x "$HELPER" ]; then
  "$HELPER" --uninstall --system
fi
rm -f "$HELPER" "/Library/Application Support/OwnScreen/uninstall.sh"
echo "OwnScreen helper removed."
EOF
chmod 755 "$INSTALL_DIR/uninstall.sh"

cat > "$SCRIPTS/postinstall" <<'EOF'
#!/bin/sh
set -eu
"/Library/Application Support/OwnScreen/ownscreen-helper" --register --system
EOF
chmod 755 "$SCRIPTS/postinstall"

COMPONENT="$WORK/ownscreen-helper-component.pkg"
pkgbuild \
  --root "$ROOT" \
  --scripts "$SCRIPTS" \
  --identifier "com.sternberg_consulting.ownscreen.helper" \
  --version "$VERSION" \
  --install-location "/" \
  "$COMPONENT"

UNSIGNED="$WORK/unsigned.pkg"
productbuild \
  --package "$COMPONENT" \
  "$UNSIGNED"

if [ -n "${APPLE_INSTALLER_IDENTITY:-}" ]; then
  productsign --sign "$APPLE_INSTALLER_IDENTITY" --timestamp "$UNSIGNED" "$OUT"
else
  cp "$UNSIGNED" "$OUT"
fi

echo "Built macOS installer -> $OUT"
