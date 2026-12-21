#!/bin/bash
# Run the smoke build as an unprivileged user in an isolated Linux test host.
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
unset WAYLAND_DISPLAY
# WebKit may process multiple inputs before the compositor paints a frame.
# Wait for each visible stroke on this private Xvfb display before moving on.
# The final MP4 must independently contain the same sequence.
mkdir "$fixture/recording"
export OWNSCREEN_INK_DIR="$fixture/recording"
cat >"$fixture/paint.py" <<'PY'
import ctypes as c
import os
import sys
import time

if os.environ["DISPLAY"] != os.environ["OWNSCREEN_XVFB_DISPLAY"]:
    sys.exit("Expected the isolated drawing display")
x11 = c.CDLL("libX11.so.6")
ptr, integer, word = c.c_void_p, c.c_int, c.c_ulong
def bind(name, result, *args):
    fn = getattr(x11, name)
    fn.restype, fn.argtypes = result, args
    return fn

display = bind("XOpenDisplay", ptr, c.c_char_p)(None)
if not display:
    sys.exit("Cannot read the drawing display")
root = bind("XDefaultRootWindow", word, ptr)(display)
grab = bind("XGetImage", ptr, ptr, word, integer, integer, c.c_uint, c.c_uint, word, integer)
pixel = bind("XGetPixel", word, ptr, integer, integer)
release = bind("XDestroyImage", integer, ptr)
expected = sys.argv[1]
deadline = time.monotonic() + 5
while True:
    # Xvfb is configured below with 24-bit TrueColor pixels.
    frame = grab(display, root, 960, 230, 160, 160, -1, 2)
    if not frame:
        sys.exit("Cannot read the drawing area")
    def red(value):
        return (value >> 16) > 185 and (value >> 8 & 255) < 95 and (value & 255) < 145
    state = "".join("1" if all(red(pixel(frame, x, y)) for x in (10, 80, 150)) else "0"
                    for y in (50, 150))
    release(frame)
    if state == expected:
        print("Painted strokes", state)
        break
    if time.monotonic() >= deadline:
        sys.exit(f"Expected painted strokes {expected}, saw {state}")
    time.sleep(0.05)
PY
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
    if [ "$y" = 280 ]; then expected=10; else expected=11; fi
    python3 "$OWNSCREEN_INK_DIR/../paint.py" "$expected"
    sleep 0.8
 done
 xdotool key ctrl+z
 python3 "$OWNSCREEN_INK_DIR/../paint.py" 10
 sleep 0.8
 xdotool key Delete
 python3 "$OWNSCREEN_INK_DIR/../paint.py" 00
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
set -- "$OWNSCREEN_INK_DIR"/*.mp4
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
