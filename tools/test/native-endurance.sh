#!/bin/bash
# Requires Linux, Xvfb, xauth, xdotool, procps, FFmpeg with ffplay, and Rust.
# The output is a temporary video of a synthetic X11 display. Allow enough
# temporary disk space before choosing a long duration, up to 28800 seconds.
set -euo pipefail
cd "$(dirname "$0")/../../standalone/native"
export OWNSCREEN_SOAK_SECONDS="${1:-300}"
unset WAYLAND_DISPLAY
cargo test --release --locked --no-run
xvfb-run -a -s "-screen 0 1280x720x24 -noreset -nolisten tcp" bash -ec '
  export OWNSCREEN_XVFB_DISPLAY="$DISPLAY" SDL_VIDEODRIVER=x11 SDL_AUDIODRIVER=dummy
  ffplay -nostats -loglevel error -an -window_title "OwnScreen Synthetic Fixture" \
    -f lavfi "testsrc=size=640x360:rate=30" &
  player=$!
  trap "kill $player 2>/dev/null || true" EXIT
  timeout 15 xdotool search --sync --onlyvisible --name "OwnScreen Synthetic Fixture"
  cargo test --release --locked synthetic_recording_memory -- --ignored --nocapture
  kill -0 "$player"
'
