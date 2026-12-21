"""Check the video produced by the compact smoke run with OWNSCREEN_FACE_FIXTURE=1."""
import subprocess
import sys


def verify(path):
    dimensions = subprocess.check_output([
        'ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries',
        'stream=width,height', '-of', 'csv=p=0', path
    ])
    width, height = map(int, dimensions.split(b','))
    size = int(min(width, height) * .4) & ~1
    for second, x, y in [(1, 0, 0), (3, width - size, height - size)]:
        frame = subprocess.check_output([
            'ffmpeg', '-v', 'error', '-ss', str(second), '-i', path,
            '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'
        ])

        def sample(left, top):
            index = ((y + int(size * top)) * width + x + int(size * left)) * 3
            return tuple(frame[index:index + 3])

        expected = [(255, 0, 255), (0, 255, 0)]
        if second == 3:
            expected.reverse()
        for left, color in zip([.25, .75], expected):
            pixel = sample(left, .35)
            if len(pixel) != 3 or max(abs(a-b) for a, b in zip(pixel, color)) > 60:
                raise ValueError((second, left, pixel, color))
        corner = sample(.04, .04)
        if any(max(abs(a-b) for a, b in zip(corner, color)) < 60 for color in expected):
            raise ValueError('Expected a rounded camera corner')
    print('Camera placement and mirror verified:', path)


if __name__ == '__main__':
    if len(sys.argv) < 2:
        raise SystemExit('Provide a compact camera smoke video')
    for video in sys.argv[1:]:
        verify(video)
