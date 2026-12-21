#!/bin/bash
# Run the Linux smoke binary only on an isolated, synthetic X11 display.
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
export HOME="$fixture" XDG_CONFIG_HOME="$fixture/config" XDG_DATA_HOME="$fixture/data"
export OWNSCREEN_KEYS_DIR="$fixture/videos" OWNSCREEN_BINARY="${1:-/usr/bin/ownscreen}"
mkdir "$OWNSCREEN_KEYS_DIR"
unset WAYLAND_DISPLAY
timeout 100 dbus-run-session -- xvfb-run -a -s "-screen 0 1280x720x24 -noreset -nolisten tcp" bash -ec '
  export OWNSCREEN_XVFB_DISPLAY="$DISPLAY" SDL_VIDEODRIVER=x11 SDL_AUDIODRIVER=dummy
  ffplay -nostats -loglevel error -an -window_title "Shortcut fixture" -f lavfi "testsrc=size=320x180:rate=10" &
  target=$(timeout 10 xdotool search --sync --onlyvisible --name "^Shortcut fixture$" | head -1)
  "$OWNSCREEN_BINARY" &
  app=$!
  for attempt in {1..180}; do
    test ! -f "$OWNSCREEN_KEYS_DIR/ready" || break
    kill -0 "$app"
    sleep 0.25
  done
  test -f "$OWNSCREEN_KEYS_DIR/ready"
  shortcut() {
    xdotool windowfocus --sync "$target"
    test "$(xdotool getwindowfocus)" = "$target"
    xdotool key --delay 80 "alt+shift+$1"
  }
  encoder() {
    for attempt in {1..60}; do
      kill -0 "$app"
      if pgrep -P "$app" -x ffmpeg >/dev/null; then state=recording; else state=paused; fi
      if test "$state" = "$1"; then echo "$state"; return; fi
      sleep 0.2
    done
    echo "Expected $1, got $state" >&2
    exit 1
  }
  shortcut t
  encoder recording
  sleep 2
  shortcut p
  encoder paused
  sleep 1
  shortcut p
  encoder recording
  sleep 2
  shortcut t
  for attempt in {1..60}; do
    compgen -G "$OWNSCREEN_KEYS_DIR/*.mp4" >/dev/null && break
    sleep 0.25
  done
  kill "$app"
  wait "$app" || true
'
set -- "$OWNSCREEN_KEYS_DIR"/*.mp4
test "$#" = 1
ffmpeg -v error -nostdin -xerror -i "$1" -map 0:v -f null -
ffprobe -v error -show_entries format=duration -of csv=p=0 "$1" |
  awk '{print "Shortcut recording duration", $1; ok=($1>=3)} END {exit !ok}'
