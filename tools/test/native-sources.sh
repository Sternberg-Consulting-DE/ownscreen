#!/bin/bash
# Run as a non-root user in a disposable Debian 12 container without host
# devices. Pass the compiled Rust test executable (cargo test --no-run).
# Requires Xvfb, xauth, dbus-run-session, PipeWire, pipewire-pulse,
# WirePlumber 0.4, pactl, libasound2-plugins and FFmpeg.
set -euo pipefail
[[ $EUID != 0 && ! -e /dev/snd && -x "${1:?Pass a test executable}" ]]
test_bin=$(realpath "$1")
sandbox=$(mktemp -d)
trap 'rm -rf -- "$sandbox"' EXIT
env -i HOME="$sandbox" XDG_RUNTIME_DIR="$sandbox" PATH=/usr/bin:/bin \
  dbus-run-session -- bash -euo pipefail -s -- "$test_bin" <<'FIXTURE'
cd "$HOME"
printf '%s\n' 'pcm.!default { type pulse }' 'ctl.!default { type pulse }' > .asoundrc
export PULSE_SERVER="unix:$HOME/pulse/native" PULSE_SOURCE=voice.monitor
jobs_to_stop=()
cleanup() {
  kill "${jobs_to_stop[@]}" 2>/dev/null || true
  wait || true
}
trap cleanup EXIT
pipewire >pw.log 2>&1 &
jobs_to_stop+=($!)
for _ in {1..100}; do [[ -S pipewire-0 ]] && break; sleep 0.1; done
[[ -S pipewire-0 ]]
# No Bluetooth devices or system login service are needed in the test container.
sed '/name = bluetooth.lua/d' /usr/share/wireplumber/wireplumber.conf > virtual.conf
wireplumber -c "$HOME/virtual.conf" >wire.log 2>&1 &
jobs_to_stop+=($!)
pipewire-pulse >pulse.log 2>&1 &
jobs_to_stop+=($!)
for _ in {1..100}; do [[ -S pulse/native ]] && break; sleep 0.1; done
pactl load-module module-null-sink sink_name=system
pactl load-module module-null-sink sink_name=voice
for _ in {1..100}; do
  if pactl set-default-sink system 2>/dev/null && [[ $(pactl get-default-sink) == system ]]; then break; fi
  sleep 0.1
done
[[ $(pactl get-default-sink) == system ]]
tone() {
  ffmpeg -nostdin -loglevel error -re -f lavfi -i "sine=frequency=$1:sample_rate=48000:duration=30" \
    -f pulse -device "$2" "$2" &
  jobs_to_stop+=($!)
}
tone 440 system
tone 880 voice
sleep 1
timeout 40 xvfb-run -a -s "-screen 0 1280x1024x24 -noreset -nolisten tcp" bash -ec '
  export OWNSCREEN_XVFB_DISPLAY="$DISPLAY" OWNSCREEN_AUDIO_FIXTURE=isolated
  exec "$1" virtual_audio_sources --ignored --nocapture
' _ "$1"
FIXTURE
