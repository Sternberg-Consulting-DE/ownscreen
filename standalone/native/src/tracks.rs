use std::process::Command;

// Input zero is the original video. Align each source before splitting so
// that all three soundtracks share the video clock, including delayed starts.
pub fn map(cmd: &mut Command) {
    cmd.args([
        "-filter_complex",
        concat!(
            "[1:a:0]aresample=48000:first_pts=0,asplit=2[s][sys];",
            "[2:a:0]aresample=48000:first_pts=0,asplit=2[m][mic];",
            "[s][m]amix=inputs=2:duration=longest[mix]"
        ),
        "-map",
        "[mix]",
        "-map",
        "[sys]",
        "-map",
        "[mic]",
        "-c:a",
        "aac",
        "-b:a:1",
        "128k",
        "-b:a:2",
        "64k",
        "-metadata:s:a:0",
        "handler_name=OwnScreen Mix",
        "-metadata:s:a:1",
        "handler_name=OwnScreen System",
        "-metadata:s:a:2",
        "handler_name=OwnScreen Microphone",
        "-disposition:a:0",
        "default",
        "-disposition:a:1",
        "0",
        "-disposition:a:2",
        "0",
    ]);
}
