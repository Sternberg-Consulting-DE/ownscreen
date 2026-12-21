#!/bin/bash
# Run only on a disposable Linux test host with the smoke build installed.
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
ffmpeg -nostdin -v error -f lavfi -i testsrc2=size=640x360:rate=30:duration=4 \
  -f lavfi -i sine=frequency=440:duration=4 -c:v libx264 -c:a aac "$fixture/fixture.mp4"
export OWNSCREEN_EDIT_FIXTURE="$fixture"
timeout 90 dbus-run-session -- xvfb-run -a /usr/bin/ownscreen
set -- "$fixture"/Edit-*.mp4
test "$#" -eq 1
ffprobe -v error -show_entries format=duration -of csv=p=0 "$1" |
  awk '{print "Edited duration", $1; ok=($1>=1.45 && $1<=1.55)} END {exit !ok}'
ffmpeg -nostdin -v error -xerror -i "$1" -map 0:v -map 0:a -f null -
# Exercise the real reminder window without opening a link or starting capture.
unset OWNSCREEN_EDIT_FIXTURE
# Start D-Bus inside Xvfb so activated desktop services inherit DISPLAY.
# Keep the reminder independent of any settings left by the editor.
mkdir -p "$fixture/home"
HOME="$fixture/home" XDG_CONFIG_HOME="$fixture/home/config" XDG_DATA_HOME="$fixture/home/data" \
  XDG_CACHE_HOME="$fixture/home/cache" OWNSCREEN_MEETING_FIXTURE=webex \
  timeout 45 xvfb-run -a -s "-screen 0 1280x1024x24 -noreset -nolisten tcp" \
  dbus-run-session -- /usr/bin/ownscreen | tee "$fixture/reminder.log"
grep -F 'Native meeting fixture snoozed' "$fixture/reminder.log"
