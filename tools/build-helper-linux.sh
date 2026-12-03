#!/bin/sh
# Builds ownscreen-helper_amd64.deb and OwnScreen-Helper-Linux-x64.tar.gz
# from a standalone Linux helper binary.
set -eu

BINARY="artifacts/helper/ownscreen-helper"
VERSION="3.0.0"
ARCH="amd64"
OUT_DIR="artifacts/helper"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --binary) BINARY="$2"; shift 2 ;;
    --version) VERSION="$2"; shift 2 ;;
    --arch) ARCH="$2"; shift 2 ;;
    --out-dir) OUT_DIR="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$OUT_DIR"

# 1. Debian package (.deb)
DEB_ROOT="$WORK/deb"
mkdir -p "$DEB_ROOT/DEBIAN" "$DEB_ROOT/usr/lib/ownscreen"
cp "$BINARY" "$DEB_ROOT/usr/lib/ownscreen/ownscreen-helper"
chmod 755 "$DEB_ROOT/usr/lib/ownscreen/ownscreen-helper"

cat > "$DEB_ROOT/DEBIAN/control" <<EOF
Package: ownscreen-helper
Version: ${VERSION}
Section: utils
Priority: optional
Architecture: ${ARCH}
Maintainer: Sternberg Consulting <info@sternberg-consulting.com>
Homepage: https://ownscreen.sternberg-consulting.com
Description: OwnScreen native messaging helper
 Local open-source helper that lets the OwnScreen browser extension connect
 to your own ChatGPT or Claude subscription without an API key.
EOF

cat > "$DEB_ROOT/DEBIAN/postinst" <<'EOF'
#!/bin/sh
set -e
/usr/lib/ownscreen/ownscreen-helper --register --system
EOF
chmod 755 "$DEB_ROOT/DEBIAN/postinst"

cat > "$DEB_ROOT/DEBIAN/prerm" <<'EOF'
#!/bin/sh
set -e
if [ -x /usr/lib/ownscreen/ownscreen-helper ]; then
  /usr/lib/ownscreen/ownscreen-helper --uninstall --system || true
fi
EOF
chmod 755 "$DEB_ROOT/DEBIAN/prerm"

DEB_OUT="$OUT_DIR/ownscreen-helper_${ARCH}.deb"
dpkg-deb --build --root-owner-group "$DEB_ROOT" "$DEB_OUT"
echo "Built Debian package -> $DEB_OUT"

# 2. Portable tarball (.tar.gz) with local install/uninstall scripts
TAR_ROOT="$WORK/ownscreen-helper"
mkdir -p "$TAR_ROOT"
cp "$BINARY" "$TAR_ROOT/ownscreen-helper"
chmod 755 "$TAR_ROOT/ownscreen-helper"

cat > "$TAR_ROOT/install.sh" <<'EOF'
#!/bin/sh
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
TARGET="${XDG_DATA_HOME:-$HOME/.local/share}/ownscreen"
mkdir -p "$TARGET"
cp "$DIR/ownscreen-helper" "$TARGET/ownscreen-helper"
chmod 700 "$TARGET/ownscreen-helper"
"$TARGET/ownscreen-helper" --register "$@"
echo "OwnScreen helper installed. Return to OwnScreen settings."
EOF
chmod 755 "$TAR_ROOT/install.sh"

cat > "$TAR_ROOT/uninstall.sh" <<'EOF'
#!/bin/sh
set -eu
TARGET="${XDG_DATA_HOME:-$HOME/.local/share}/ownscreen"
if [ -x "$TARGET/ownscreen-helper" ]; then
  "$TARGET/ownscreen-helper" --uninstall
fi
rm -f "$TARGET/ownscreen-helper"
echo "OwnScreen helper removed."
EOF
chmod 755 "$TAR_ROOT/uninstall.sh"

TAR_OUT="$OUT_DIR/OwnScreen-Helper-Linux-x64.tar.gz"
tar -C "$WORK" -czf "$TAR_OUT" ownscreen-helper
echo "Built Linux tarball -> $TAR_OUT"
