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
    #[serde(default)]
    pub motion: Vec<Offset>,
}

#[derive(Debug, Deserialize, PartialEq)]
pub struct Offset {
    pub time: f64,
    pub x: f64,
    pub y: f64,
}

// Use a balanced decision tree so only one interpolated interval is evaluated per frame.
fn curve(points: &[Offset], axis: fn(&Offset) -> f64) -> String {
    if let [a, b] = points {
        let slope = (axis(b) - axis(a)) / (b.time - a.time);
        return format!("({:.6}+(t-{:.6})*{:.6})", axis(a), a.time, slope);
    }
    let mid = points.len() / 2;
    format!(
        "if(lt(t,{:.6}),{},{})",
        points[mid].time,
        curve(&points[..=mid], axis),
        curve(&points[mid..], axis)
    )
}

fn movement(layer: &Layer) -> Result<String, String> {
    let p = &layer.motion;
    if p.is_empty() {
        return Ok(String::new());
    }
    if !(2..=161).contains(&p.len())
        || layer.end - layer.start > 20.
        || p[0].time != layer.start
        || p.last().unwrap().time != layer.end
        || p.iter()
            .any(|v| !(-100.0..=100.).contains(&v.x) || !(-100.0..=100.).contains(&v.y))
        || p.windows(2)
            .any(|v| !(0.001..=0.13).contains(&(v[1].time - v[0].time)))
    {
        return Err("Invalid motion path.".into());
    }
    Ok(format!(
        "x='round(main_w*{}/100)':y='round(main_h*{}/100)':",
        curve(p, |v| v.x),
        curve(p, |v| v.y)
    ))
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
            "[layer{i}][{input}:v:0]overlay={}enable='gte(t,{:.6})*lt(t,{:.6})'[layer{next}];",
            movement(layer)?,
            layer.start,
            layer.end
        ));
    }
    // Time ranges refer to the source timeline, before gap removal and speed changes.
    graph.push_str(&format!("[layer{}]{filters}[edited]", layers.len()));
    // Long motion paths can exceed the Windows command line limit.
    if graph.len() > 16000 {
        let mut script = tempfile::Builder::new()
            .suffix(".txt")
            .tempfile_in(dir)
            .map_err(|e| e.to_string())?;
        script
            .write_all(graph.as_bytes())
            .map_err(|e| e.to_string())?;
        cmd.arg("-filter_complex_script").arg(script.path());
        files.push(script);
    } else {
        cmd.args(["-filter_complex", &graph]);
    }
    cmd.args(["-map", "[edited]", "-fps_mode", "vfr"]);
    Ok(files)
}

#[test]
fn malformed_images_and_invalid_times_are_rejected() {
    for (start, end) in [(0., 1.), (1., 0.), (f64::NAN, 1.), (0., f64::INFINITY)] {
        assert!(image(&Layer {
            start,
            end,
            motion: vec![],
            png: STANDARD.encode(b"not a png")
        })
        .is_err());
    }
}
