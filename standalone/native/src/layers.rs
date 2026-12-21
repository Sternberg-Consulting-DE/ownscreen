// The renderer rasterizes using the same font and shape engine as the preview.
// No user strings, filenames or filter snippets enter the FFmpeg filter graph.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use std::{io::Write, path::Path, process::Command};
use tempfile::NamedTempFile;

#[derive(Debug, Deserialize, PartialEq)]
pub struct Layer {
    pub start: f64,
    pub end: f64,
    pub png: String,
}

fn image(layer: &Layer) -> Result<(Vec<u8>, u64), String> {
    if !(0.0..604800.).contains(&layer.start)
        || !(layer.start + 0.01..=604800.).contains(&layer.end)
        || layer.png.len() > 4_000_000
    {
        return Err("Invalid overlay size or timing.".into());
    }
    let bytes = STANDARD
        .decode(&layer.png)
        .map_err(|_| "Invalid overlay.")?;
    if bytes.len() < 33
        || !bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
        || bytes[24] != 8
        || !matches!(bytes[25], 2 | 6)
    {
        return Err("Expected a PNG overlay.".into());
    }
    let dimension = |i: usize| u32::from_be_bytes(bytes[i..i + 4].try_into().unwrap());
    let (width, height) = (dimension(16), dimension(20));
    if !(1..=8192).contains(&width) || !(1..=8192).contains(&height) {
        return Err("Invalid overlay dimensions.".into());
    }
    Ok((bytes, u64::from(width) * u64::from(height)))
}

pub fn attach(
    cmd: &mut Command,
    dir: &Path,
    layers: &[Layer],
    start: f64,
    filters: &str,
    first_layer: usize,
) -> Result<Vec<NamedTempFile>, String> {
    if layers.len() > 12 || layers.iter().map(|l| l.png.len()).sum::<usize>() > 8_000_000 {
        return Err("Reduce the number or size of overlays.".into());
    }
    let mut files = Vec::new();
    let mut pixels = 0;
    let mut graph = format!("[0:v:0]setpts=PTS+{start:.6}/TB[layer0];");
    for (i, layer) in layers.iter().enumerate() {
        let (bytes, count) = image(layer)?;
        pixels += count;
        if pixels > 36_000_000 {
            return Err("Reduce the number of high resolution overlays.".into());
        }
        let mut file = tempfile::Builder::new()
            .suffix(".png")
            .tempfile_in(dir)
            .map_err(|e| e.to_string())?;
        file.write_all(&bytes).map_err(|e| e.to_string())?;
        cmd.args(["-protocol_whitelist", "file", "-f", "png_pipe", "-i"])
            .arg(file.path());
        files.push(file);
        let next = i + 1;
        let input = i + first_layer;
        graph.push_str(&format!(
            "[layer{i}][{input}:v:0]overlay=enable='gte(t,{:.6})*lt(t,{:.6})'[layer{next}];",
            layer.start, layer.end
        ));
    }
    // Time ranges refer to the source timeline, before gap removal and speed changes.
    graph.push_str(&format!("[layer{}]{filters}[edited]", layers.len()));
    cmd.args([
        "-filter_complex",
        &graph,
        "-map",
        "[edited]",
        "-fps_mode",
        "vfr",
    ]);
    Ok(files)
}

#[test]
fn malformed_images_and_invalid_times_are_rejected() {
    for (start, end) in [(0., 1.), (1., 0.), (f64::NAN, 1.), (0., f64::INFINITY)] {
        assert!(image(&Layer {
            start,
            end,
            png: STANDARD.encode(b"not a png")
        })
        .is_err());
    }
}
