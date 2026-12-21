// Optional metered providers. Never look for credentials in a CLI or environment.
use super::{check, payload, program, run, SYSTEM};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::HashMap, sync::Mutex};
use tauri::{State, WebviewWindow};

#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Api {
    OpenAi,
    Anthropic,
    Gemini,
    OpenRouter,
}
const MISSING: &str = "Set a key for this provider first.";
const INVALID: &str = "The provider did not return a complete answer.";
const FAILED: &str =
    "API request failed. Check the connection, provider and model before retrying.";
#[derive(Default)]
pub struct Keys(Mutex<HashMap<Api, String>>);
impl Keys {
    pub(crate) fn clear(&self) -> Result<(), String> {
        self.0.lock().map_err(|_| MISSING)?.clear();
        Ok(())
    }
    fn update(&self, provider: Api, key: Option<String>) -> Result<bool, String> {
        let mut saved = self.0.lock().map_err(|_| MISSING)?;
        if let Some(key) = key {
            if key.is_empty() {
                saved.remove(&provider);
            } else if key.len() <= 1024
                && key
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-.=+/~".contains(&b))
            {
                saved.insert(provider, key);
            } else {
                return Err("Invalid API key format.".into());
            }
        }
        Ok(saved.contains_key(&provider))
    }
    pub(crate) fn get(&self, provider: Api) -> Result<String, String> {
        self.0
            .lock()
            .map_err(|_| MISSING)?
            .get(&provider)
            .cloned()
            .ok_or_else(|| MISSING.into())
    }
}

#[tauri::command]
pub fn api_key(
    window: WebviewWindow,
    keys: State<'_, Keys>,
    provider: Api,
    key: Option<String>,
) -> Result<bool, String> {
    check(&window)?;
    if key.as_deref() != Some("") {
        crate::local_ai::allow_online(&window)?
    }
    keys.update(provider, key)
}
impl Api {
    pub(crate) fn url(self) -> &'static str {
        match self {
            Self::OpenAi => "https://api.openai.com/v1/chat/completions",
            Self::Anthropic => "https://api.anthropic.com/v1/messages",
            Self::Gemini => {
                "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
            }
            Self::OpenRouter => "https://openrouter.ai/api/v1/chat/completions",
        }
    }
    fn body(self, model: &str, prompt: String) -> Result<Value, String> {
        if model.is_empty()
            || model.len() > 160
            || !model
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-~/:".contains(&b))
        {
            return Err("Enter the provider's model ID.".into());
        }
        let user = json!({"role":"user","content":prompt});
        let mut body = json!({"model":model,"stream":false});
        if self == Self::Anthropic {
            body["system"] = SYSTEM.into();
            body["messages"] = json!([user]);
        } else {
            body["messages"] = json!([{"role":"system","content":SYSTEM},user]);
        }
        body[if self == Self::OpenAi {
            "max_completion_tokens"
        } else {
            "max_tokens"
        }] = 4096.into();
        Ok(body)
    }
    // Feed both the credential and JSON through stdin. Never put either in argv.
    fn config(self, key: &str, body: &Value) -> String {
        let auth = if self == Self::Anthropic {
            format!("header = \"x-api-key: {key}\"\nheader = \"anthropic-version: 2023-06-01\"")
        } else {
            format!("header = \"Authorization: Bearer {key}\"")
        };
        let data = Value::String(body.to_string());
        format!("{auth}\nheader = \"Content-Type: application/json\"\ndata-raw = {data}\n")
    }
    pub(crate) fn response(bytes: &[u8]) -> Result<Value, String> {
        let (body, code) = bytes.split_last_chunk::<3>().ok_or(FAILED)?;
        match code {
            b"200" => {}
            b"401" | b"403" => return Err("The provider rejected the key or model access.".into()),
            b"429" => return Err("Provider usage limit reached. Check your quota.".into()),
            _ => return Err(FAILED.into()),
        }
        let data: Value = serde_json::from_slice(body).map_err(|_| INVALID)?;
        if !data["error"].is_null() {
            return Err(INVALID.into());
        }
        Ok(data)
    }
    pub(crate) fn answer(self, bytes: &[u8]) -> Result<String, String> {
        let data = Self::response(bytes)?;
        let content = if self == Self::Anthropic {
            if !matches!(
                data["stop_reason"].as_str(),
                Some("end_turn" | "stop_sequence")
            ) {
                return Err(INVALID.into());
            }
            &data["content"]
        } else {
            let choice = &data["choices"][0];
            if choice["finish_reason"] != "stop" || !choice["message"]["refusal"].is_null() {
                return Err(INVALID.into());
            }
            &choice["message"]["content"]
        };
        let answer = match content {
            Value::String(s) => s.clone(),
            Value::Array(parts) => parts
                .iter()
                .filter(|p| p["type"] == "text")
                .filter_map(|p| p["text"].as_str())
                .collect(),
            _ => return Err(INVALID.into()),
        };
        if answer.trim().is_empty() {
            return Err(INVALID.into());
        }
        Ok(answer)
    }
}
#[derive(Deserialize)]
pub struct PaidRequest {
    provider: Api,
    model: String,
    text: String,
    question: Option<String>,
    consent: bool,
}
impl PaidRequest {
    fn body(&self) -> Result<Value, String> {
        if !self.consent {
            return Err("Confirm API charges for this request.".into());
        }
        if self.text.trim().is_empty() || self.text.len() > 200000 {
            return Err("Enter a transcript up to 200 KB.".into());
        }
        self.provider
            .body(&self.model, payload(&self.text, self.question.as_deref())?)
    }
}
#[tauri::command]
pub async fn api_summary(
    window: WebviewWindow,
    keys: State<'_, Keys>,
    request: PaidRequest,
) -> Result<String, String> {
    check(&window)?;
    crate::local_ai::allow_online(&window)?;
    let provider = request.provider;
    let body = request.body()?;
    let key = keys.get(provider)?;
    let mut cmd = program("curl")?;
    cmd.args([
        "--disable",
        "--silent",
        "--proto",
        "=https",
        "--max-time",
        "175",
        "--max-filesize",
        "4000000",
        "--write-out",
        "%{http_code}",
        "--config",
        "-",
        provider.url(),
    ]);
    let output = run(cmd, &provider.config(&key, &body), 180)
        .await
        .map_err(|_| FAILED)?;
    if !output.status.success() || output.stdout.len() > 4_000_003 {
        return Err(FAILED.into());
    }
    provider.answer(&output.stdout)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn session_keys_are_isolated_and_removable() {
        let keys = Keys::default();
        for bad in ["a\r\nb", "test key", "abc\"", "a\\b"] {
            assert!(keys.update(Api::OpenAi, Some(bad.into())).is_err())
        }
        assert!(keys.update(Api::OpenAi, Some("test-abc".into())).unwrap());
        assert!(!keys.update(Api::Gemini, None).unwrap());
        assert!(keys.get(Api::Anthropic).is_err());
        assert!(!keys.update(Api::OpenAi, Some("".into())).unwrap());
        assert!(keys.get(Api::OpenAi).is_err());
        keys.update(Api::OpenRouter, Some("fake".into())).unwrap();
        keys.clear().unwrap();
        assert!(keys.get(Api::OpenRouter).is_err());
    }
    #[test]
    fn reject_missing_approval_invalid_model_and_incomplete_output() {
        let mut request = PaidRequest {
            provider: Api::Gemini,
            model: "demo".into(),
            text: "content".into(),
            question: None,
            consent: false,
        };
        assert!(request.body().is_err());
        request.consent = true;
        assert!(request.body().is_ok());
        request.model = "bad model".into();
        assert!(request.body().is_err());
        let api = Api::OpenAi;
        for code in ["302", "401", "403", "429", "500"] {
            let error = api
                .answer(format!("private {code}").as_bytes())
                .unwrap_err();
            assert!(!error.contains("private"));
        }
        assert!(api
            .answer(
                br#"{"choices":[{"finish_reason":"length","message":{"content":"partial"}}]}200"#
            )
            .is_err());
        assert!(Api::Anthropic
            .answer(
                br#"{"stop_reason":"max_tokens","content":[{"type":"text","text":"partial"}]}200"#
            )
            .is_err());
        assert_eq!(
            Api::Anthropic
                .answer(br#"{"stop_reason":"end_turn","content":[{"type":"text","text":"ok"}]}200"#)
                .unwrap(),
            "ok"
        );
        assert_eq!(
            api.answer(br#"{"choices":[{"finish_reason":"stop","message":{"content":"ok"}}]}200"#)
                .unwrap(),
            "ok"
        );
    }
    #[test]
    fn curl_sends_only_one_expected_request_on_loopback() {
        use std::io::{BufRead, BufReader, Read, Write};
        if program("curl").is_err() {
            return;
        }
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        for provider in [Api::OpenAi, Api::Gemini, Api::Anthropic, Api::OpenRouter] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}/fixture", listener.local_addr().unwrap());
            let body = provider
                .body(
                    "org/model:demo",
                    payload("line\n\"\nurl = \"bad\"\nÄ\\b", None).unwrap(),
                )
                .unwrap();
            let expected = body.clone();
            let server = std::thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                    .unwrap();
                let mut reader = BufReader::new(&socket);
                let mut headers = String::new();
                while reader.read_line(&mut headers).unwrap() > 0 && !headers.ends_with("\r\n\r\n")
                {
                }
                assert!(headers.starts_with("POST /fixture "));
                assert!(headers.contains(if provider == Api::Anthropic {
                    "x-api-key: fake"
                } else {
                    "Authorization: Bearer fake"
                }));
                let n = headers
                    .lines()
                    .find_map(|s| s.strip_prefix("Content-Length: "))
                    .unwrap()
                    .parse()
                    .unwrap();
                let mut bytes = vec![0; n];
                reader.read_exact(&mut bytes).unwrap();
                assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap(), expected);
                write!(socket,"HTTP/1.1 302 Found\r\nContent-Length: 0\r\nLocation: /other\r\nConnection: close\r\n\r\n").unwrap();
            });
            let mut cmd = program("curl").unwrap();
            cmd.args([
                "--disable",
                "--silent",
                "--noproxy",
                "*",
                "--write-out",
                "%{http_code}",
                "--config",
                "-",
                &url,
            ]);
            let out = runtime
                .block_on(run(cmd, &provider.config("fake", &body), 10))
                .unwrap();
            server.join().unwrap();
            assert_eq!(out.stdout, b"302");
        }
    }
}
