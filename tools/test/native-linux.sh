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
OWNSCREEN_MEETING_FIXTURE=webex timeout 45 dbus-run-session -- xvfb-run -a /usr/bin/ownscreen |
  grep -F 'Native meeting fixture snoozed'
