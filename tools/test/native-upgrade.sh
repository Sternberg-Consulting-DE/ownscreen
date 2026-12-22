#!/bin/bash
# Run as the same non-root user before and after installing the new package.
# Only a fresh test directory is accepted. Never use the user's actual library.
set -euo pipefail
mode=${1:?prepare or verify}
root=${2:?absolute path to empty test folder}
[[ $root == /* && -d $root && ! -L $root && $EUID != 0 ]]
root="$root/profile"
if [[ $mode == prepare ]]; then mkdir -m 700 "$root"; fi
[[ -d $root && ! -L $root ]]
export HOME="$root" XDG_CONFIG_HOME="$root/.config" XDG_DATA_HOME="$root/.local/share" XDG_CACHE_HOME="$root/.cache"
cd "$root"
config=.config/com.sternberg-consulting.ownscreen
library="My recordings/OwnScreen"
case "$mode" in
  prepare)
    mkdir -p "$config" "$library" Videos/OwnScreen
    python3 -c 'import json,os,sys;print(json.dumps(os.path.abspath(sys.argv[1])))' "$library" >"$config/library.json"
    ffmpeg -v error -nostdin -n -f lavfi -i testsrc2=size=320x180:duration=1 \
      -f lavfi -i sine=frequency=523:duration=1 -c:v libx264 -c:a aac "$library/Before.mp4"
    cp "$library/Before.mp4" Videos/OwnScreen/Original.mp4
    printf 'Before the upgrade\n' >"$library/Notes.txt"
    sha256sum "$config/library.json" "$library/Before.mp4" "$library/Notes.txt" Videos/OwnScreen/Original.mp4 >before.sha256
    sha256sum /usr/bin/ownscreen >binary.sha256
    ;;
  verify)
    sha256sum --check before.sha256
    if sha256sum --status --check binary.sha256; then
      echo "The app binary did not change" >&2
      exit 1
    fi
    ;;
  *) exit 2 ;;
esac
timeout 75 dbus-run-session -- xvfb-run -a bash -euc '
  /usr/bin/ownscreen &
  pid=$!
  trap "kill $pid 2>/dev/null || true" EXIT
  timeout 55 xdotool search --sync --onlyvisible --pid "$pid" --name OwnScreen getwindowgeometry
  sleep 3
  kill -0 "$pid"
'
sha256sum --check before.sha256
ffmpeg -v error -nostdin -xerror -i "$library/Before.mp4" -map 0:v -map 0:a -f null -
echo "Verified $mode with default and custom recording folders"

# The installed app must also initialise a fresh profile without user-dirs.dirs.
if [[ $mode == verify ]]; then
  export HOME="$root/no-xdg"
  mkdir -m 700 "$HOME"
  cd "$HOME"
  export XDG_CONFIG_HOME="$HOME/.config" XDG_DATA_HOME="$HOME/.local/share" XDG_CACHE_HOME="$HOME/.cache"
  timeout 75 dbus-run-session -- xvfb-run -a bash -euc '
    /usr/bin/ownscreen &
    pid=$!
    trap "kill $pid 2>/dev/null || true" EXIT
    for attempt in {1..240}; do
      kill -0 "$pid"
      if [[ -d "$HOME/Videos/OwnScreen" ]]; then
        test ! -e "$XDG_CONFIG_HOME/user-dirs.dirs"
        echo "Verified default recording folder without XDG user directories"
        exit 0
      fi
      sleep 0.25
    done
    echo "Default recording folder missing" >&2
    exit 1
  '
fi
