use crate::{capture, library};
use std::{fs, io::Write};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    WebviewWindow,
};
#[tauri::command]
pub async fn screenshot(
    window: WebviewWindow,
    id: String,
    cursor: bool,
    region: Option<crate::region::Region>,
    native_pixels: Option<bool>,
) -> Result<Response, String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
        let file = dir.path().join("shot.png");
        capture::screenshot(&id, cursor, &file, region, native_pixels.unwrap_or(false))
            .map_err(|e| e.to_string())?;
        fs::read(file).map(Response::new).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
pub(crate) fn kind(data: &[u8]) -> Result<&'static str, String> {
    if data.len() > 100_000_000 {
        return Err("Image exceeds 100 MB".into());
    }
    if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        Ok(".png")
    } else if data.starts_with(b"\xff\xd8\xff") {
        Ok(".jpg")
    } else if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP") {
        Ok(".webp")
    } else {
        Err("Choose a PNG or JPEG image".into())
    }
}
#[tauri::command]
pub fn save_image(window: WebviewWindow, request: Request<'_>) -> Result<String, String> {
    let dir = library::root(&window)?;
    let InvokeBody::Raw(data) = request.body() else {
        return Err("Missing image".into());
    };
    let mut file = tempfile::Builder::new()
        .prefix("Screenshot-")
        .suffix(kind(data)?)
        .tempfile_in(dir)
        .map_err(|e| e.to_string())?;
    file.write_all(data).map_err(|e| e.to_string())?;
    let (_, path) = file.keep().map_err(|e| e.to_string())?;
    Ok(path.display().to_string())
}
#[derive(Default)]
pub struct Ocr(std::sync::Mutex<Option<tokio::task::AbortHandle>>);

#[tauri::command]
pub fn cancel_ocr(window: WebviewWindow, state: tauri::State<Ocr>) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    if let Some(task) = state.0.lock().map_err(|e| e.to_string())?.as_ref() {
        task.abort();
    }
    Ok(())
}
async fn recognize(data: Vec<u8>, lang: String) -> Result<String, String> {
    if !matches!(lang.as_str(), "eng" | "deu" | "fra" | "spa") {
        return Err("Unsupported language".into());
    }
    kind(&data)?;
    let folder = tempfile::tempdir().map_err(|e| e.to_string())?;
    let file = folder.path().join("source.png");
    fs::write(&file, data).map_err(|e| e.to_string())?;
    let result = crate::assistant::program("tesseract")?
        .arg(file)
        .args(["stdout", "-l", &lang])
        .current_dir(folder.path())
        .stdin(std::process::Stdio::null())
        .output()
        .await
        .map_err(|_| "Cannot start Tesseract")?;
    if !result.status.success() {
        return Err("Check the installed Tesseract language packs.".into());
    }
    Ok(String::from_utf8_lossy(&result.stdout).trim().to_string())
}
#[tauri::command]
pub async fn ocr(
    window: WebviewWindow,
    state: tauri::State<'_, Ocr>,
    request: Request<'_>,
) -> Result<String, String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    let InvokeBody::Raw(data) = request.body() else {
        return Err("Missing image".into());
    };
    let lang = request
        .headers()
        .get("language")
        .and_then(|s| s.to_str().ok())
        .ok_or("Missing language")?;
    let task = {
        let mut active = state.0.lock().map_err(|e| e.to_string())?;
        if active.is_some() {
            return Err("OCR busy".into());
        }
        let task = tokio::spawn(recognize(data.clone(), lang.to_string()));
        *active = Some(task.abort_handle());
        task
    };
    let response = task.await;
    *state.0.lock().map_err(|e| e.to_string())? = None;
    response.map_err(|_| "OCR cancelled")?
}
#[tauri::command]
pub fn save_ocr(window: WebviewWindow, text: String) -> Result<String, String> {
    let dir = library::root(&window)?;
    if text.trim().is_empty() || text.len() > 4000000 {
        return Err("Check recognized text".into());
    }
    let mut file = tempfile::Builder::new()
        .prefix("Text-")
        .suffix(".txt")
        .tempfile_in(dir)
        .map_err(|e| e.to_string())?;
    file.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    let (_, path) = file.keep().map_err(|e| e.to_string())?;
    Ok(path.display().to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn file_types() {
        assert!(super::kind(b"<script>").is_err());
        assert_eq!(super::kind(b"\x89PNG\r\n\x1a\n").unwrap(), ".png");
        assert_eq!(super::kind(b"\xff\xd8\xff").unwrap(), ".jpg");
        assert_eq!(super::kind(b"RIFF\x04\0\0\0WEBP").unwrap(), ".webp");
        assert!(super::kind(b"RIFF\x04\0\0\0WAVE").is_err());
    }
}
