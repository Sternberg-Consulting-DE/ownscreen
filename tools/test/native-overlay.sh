#!/bin/bash
# Exercise both canvas rendering and native export through the smoke-only webview.
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
ffmpeg -nostdin -v error -f lavfi -i color=c=black:size=640x360:rate=30:duration=4 \
  -f lavfi -i sine=frequency=440:duration=4 -c:v libx264 -c:a aac "$fixture/fixture.mp4"
export OWNSCREEN_EDIT_FIXTURE="$fixture" OWNSCREEN_LAYER_TEST=1
if [[ $(uname -s) == Linux ]]; then
  timeout 90 dbus-run-session -- xvfb-run -a "$1"
else
  "$1"
fi
set -- "$fixture"/Edit-*.mp4
test "$#" -eq 1
ffmpeg -nostdin -v error -xerror -i "$1" -map 0:a -f null -
ffmpeg -nostdin -v error -xerror -i "$1" -vf fps=10 -pix_fmt rgb24 -f rawvideo "$fixture/pixels"
python3 - "$fixture/pixels" <<'PY'
import pathlib,sys
frames = pathlib.Path(sys.argv[1]).read_bytes()
stride = 640*360*3
assert len(frames) == 15*stride, len(frames)
for index, text, highlight in [(0,False,False),(3,True,False),(7,True,True),(11,False,True),(14,False,False)]:
    frame=frames[index*stride:(index+1)*stride]
    red, green, blue = frame[(640*70+320)*3:(640*70+320)*3+3]
    white = sum(v>175 for v in frame[640*180*3+1::3])
    print(index, white, red, green, blue)
    assert (white>100 if text else white==0)
    assert (red>30 if highlight else red<10) and green<10 and blue<10
PY
