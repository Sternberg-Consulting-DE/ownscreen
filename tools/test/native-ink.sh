#!/bin/bash
# Run the smoke build as an unprivileged user in an isolated Linux test host.
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
export OWNSCREEN_INK_DIR="$fixture"
unset WAYLAND_DISPLAY
timeout 75 dbus-run-session -- xvfb-run -a -s "-screen 0 1280x720x24 -noreset -nolisten tcp" bash -ec '
 export OWNSCREEN_XVFB_DISPLAY="$DISPLAY" SDL_VIDEODRIVER=x11 SDL_AUDIODRIVER=dummy
 xcompmgr -n &
 ffplay -nostats -loglevel error -an -window_title "OwnScreen Synthetic Fixture" -f lavfi "color=blue:size=320x180:rate=10" &
 timeout 10 xdotool search --sync --onlyvisible --name "^OwnScreen Synthetic Fixture$"
 /usr/bin/ownscreen &
 app=$!
 layer=$(timeout 35 xdotool search --sync --onlyvisible --name "^OwnScreen Drawing$" |head -1)
 xdotool getwindowgeometry "$layer"
 xdotool windowfocus "$layer"
 sleep 1
 for y in 280 380; do
    xdotool mousemove 920 "$y" mousedown 1
    sleep 0.15
    xdotool mousemove 1180 "$y"
    sleep 0.15
    xdotool mouseup 1
    sleep 0.8
 done
 xdotool key ctrl+z
 sleep 0.8
 xdotool key Delete
 sleep 0.8
 xdotool key Escape
 sleep 0.6
 # The click must pass through the canvas to the underlying Studio fixture.
 studio=$(xdotool search --onlyvisible --name "^OwnScreen$" |head -1)
 xdotool mousemove --window "$studio" 120 100 click 1
 sleep 0.5
 xdotool mousemove 1040 500
 sleep 1.5
 touch "$OWNSCREEN_INK_DIR/finish"
 wait "$app"
'
set -- "$fixture"/*.mp4
test "$#" = 1
# Track both lines through the actual encoded video. Require the two lines,
# undo leaving only the upper line, then a clean display.
ffmpeg -v error -xerror -i "$1" -vf "fps=10,crop=160:320:960:230" -pix_fmt rgb24 -f rawvideo - |
python3 -c '
import sys
states=[]
ring=False
while True:
 frame=sys.stdin.buffer.read(160*320*3)
 if not frame: break
 def ink(y):
  return any(sum(1 for i in range(row*480,(row+1)*480,3) if frame[i]>185 and frame[i+1]<95 and frame[i+2]<145)>120 for row in range(y-4,y+5))
 if not ring:
  ring=sum(1 for y in range(248,292) for i in range(y*480+174,y*480+306,3) if frame[i]>180 and frame[i+1]>145 and frame[i+2]<115)>70
 state=(ink(50),ink(150))
 if not states or states[-1]!=state:states.append(state)
print("Encoded strokes",states,"Cursor ring",ring)
assert ring
expected=[(True,False),(True,True),(True,False),(False,False)]
assert any(states[i:i+4]==expected for i in range(len(states)))
'
