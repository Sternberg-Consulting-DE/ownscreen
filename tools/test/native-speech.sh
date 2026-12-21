#!/bin/bash
# Pass a smoke binary and a folder containing whisper-cli, tiny.bin, and a
# synthetic English fixture.mp4 saying "Monday". No live recording or download.
set -euo pipefail
binary="${1:?Pass a smoke binary}"
data=$(cd "${2:?Pass the fixture folder}" && pwd)
test -x "$data/whisper-cli" && test -s "$data/tiny.bin" && test -s "$data/fixture.mp4" || exit 1
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
cp "$data/fixture.mp4" "$fixture/"
export OWNSCREEN_EDIT_FIXTURE="$fixture" OWNSCREEN_SPEECH_TEST=1
export PATH="$data:$PATH" OWNSCREEN_WHISPER_MODEL="$data/tiny.bin"
"$binary"
grep -iq monday "$fixture/fixture.mp4.transcript.txt"
