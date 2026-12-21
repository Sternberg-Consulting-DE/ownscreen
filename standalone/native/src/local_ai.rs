// Never accept a server URL from the renderer. Recheck the selected model before
// every request and reject cloud proxies before handing over any user content.
use reqwest::{Client, RequestBuilder};
use serde_json::{json, Value};
use std::{fs, path::PathBuf, time::Duration};
use tauri::{Manager, WebviewWindow};
const BASE: &str = "http://127.0.0.1:11434/api";
const UNAVAILABLE: &str = "Start Ollama on this computer and install a local model.";
fn preference(window: &WebviewWindow) -> Result<PathBuf, String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    Ok(window
        .app_handle()
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("local-ai-only"))
}
fn online(path: &std::path::Path) -> Result<(), String> {
    if path.try_exists().map_err(|e| e.to_string())? {
        return Err("Online analysis is disabled in local-only mode.".into());
    }
    Ok(())
}
pub fn allow_online(window: &WebviewWindow) -> Result<(), String> {
    online(&preference(window)?)
}
#[tauri::command]
pub fn local_only(window: WebviewWindow, enabled: Option<bool>) -> Result<bool, String> {
    let file = preference(&window)?;
    match enabled {
        Some(true) => {
            window.state::<crate::assistant::api::Keys>().clear()?;
            fs::create_dir_all(file.parent().unwrap()).map_err(|e| e.to_string())?;
            if !file.try_exists().map_err(|e| e.to_string())? {
                fs::File::create_new(&file).map_err(|e| e.to_string())?;
            }
        }
        Some(false) if file.try_exists().map_err(|e| e.to_string())? => {
            fs::remove_file(&file).map_err(|e| e.to_string())?;
        }
        _ => {}
    }
    file.try_exists().map_err(|e| e.to_string())
}
fn client() -> Result<Client, String> {
    Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|_| UNAVAILABLE.into())
}
async fn read(request: RequestBuilder) -> Result<Value, String> {
    let mut response = request.send().await.map_err(|_| UNAVAILABLE)?;
    if !response.status().is_success() {
        return Err(UNAVAILABLE.into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
        if bytes.len() + chunk.len() > 4_000_000 {
            return Err("Ollama response too large.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE.into())
}
fn local(model: &Value) -> bool {
    model.get("remote_host").is_none()
        && model.get("remote_model").is_none()
        && model["details"]["format"] == "gguf"
}
fn available(data: &Value) -> Vec<String> {
    data["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| local(m))
        .filter_map(|m| m["name"].as_str())
        .filter(|id| {
            !id.is_empty()
                && id.len() <= 160
                && !id.to_ascii_lowercase().contains("cloud")
                && id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_.-/:".contains(&c))
        })
        .map(str::to_owned)
        .collect()
}
async fn list(client: &Client) -> Result<Vec<String>, String> {
    let models = available(
        &read(
            client
                .get(format!("{BASE}/tags"))
                .timeout(Duration::from_secs(5)),
        )
        .await?,
    );
    if models.is_empty() {
        return Err(UNAVAILABLE.into());
    }
    Ok(models)
}
#[tauri::command]
pub async fn local_models(window: WebviewWindow) -> Result<Vec<String>, String> {
    preference(&window)?;
    list(&client()?).await
}
#[tauri::command]
pub async fn local_summary(
    window: WebviewWindow,
    model: String,
    text: String,
    question: Option<String>,
) -> Result<String, String> {
    preference(&window)?;
    if text.trim().is_empty() || text.len() > 200000 {
        return Err("Enter a transcript up to 200 KB.".into());
    }
    let prompt = crate::assistant::payload(&text, question.as_deref())?;
    generate(model, crate::assistant::SYSTEM, prompt, None).await
}
fn vision(info: &Value) -> bool {
    info["capabilities"]
        .as_array()
        .is_some_and(|caps| caps.iter().any(|v| v == "vision"))
}
pub(crate) async fn generate(
    model: String,
    system: &str,
    prompt: String,
    image: Option<String>,
) -> Result<String, String> {
    let client = client()?;
    if !list(&client).await?.contains(&model) {
        return Err(UNAVAILABLE.into());
    }
    let info = read(
        client
            .post(format!("{BASE}/show"))
            .json(&json!({"model":model})),
    )
    .await?;
    if !local(&info) {
        return Err(UNAVAILABLE.into());
    }
    let mut body = json!({"model":model,"system":system,"prompt":prompt,"stream":false});
    if let Some(image) = image {
        if !vision(&info) {
            return Err("Choose a local Ollama model with vision support.".into());
        }
        body["images"] = json!([image]);
    }
    let response = read(client.post(format!("{BASE}/generate")).json(&body)).await?;
    response["response"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| "Ollama returned no answer.".into())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn loopback_refuses_redirects_and_handles_local_json() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/test", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            for code in ["200 OK", "307 Temporary Redirect"] {
                let (mut conn, _) = listener.accept().unwrap();
                let mut buf = [0; 2048];
                let n = conn.read(&mut buf).unwrap();
                assert!(buf[..n].starts_with(b"GET /test "));
                write!(conn,"HTTP/1.1 {code}\r\nConnection: close\r\nLocation: /elsewhere\r\nContent-Length: 2\r\n\r\n{{}}").unwrap();
            }
        });
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let client = client().unwrap();
                assert_eq!(read(client.get(&url)).await.unwrap(), json!({}));
                let response = client.get(&url).send().await.unwrap();
                assert_eq!(response.status().as_u16(), 307);
            });
        server.join().unwrap();
    }
    #[test]
    fn only_explicit_vision_capability_accepts_images() {
        assert!(vision(&json!({"capabilities":["completion","vision"]})));
        assert!(!vision(&json!({"capabilities":["completion"]})));
        assert!(!vision(&json!({})));
    }
    #[test]
    fn reject_remote_models_and_block_online_analysis() {
        let gguf = json!({"format":"gguf"});
        let models = json!({"models":[{"name":"demo:latest","details":gguf},{"name":"remote","details":gguf,"remote_host":"example.org"},{"name":"demo:cloud","details":gguf},{"name":"remote","details":gguf,"remote_model":"demo"},{"name":"unknown"}]});
        assert_eq!(available(&models), vec!["demo:latest"]);
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("local-ai-only");
        assert!(online(&file).is_ok());
        fs::write(&file, []).unwrap();
        assert!(online(&file).is_err());
    }
}
