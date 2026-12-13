//! The page's only way out to the internet: requests to the Anthropic API, and nowhere else. The page can't send
//! them itself (the API answers no browser preflight, and the CSP allows no outside host), and it never holds the
//! API key: each request is signed here with the key from the Keychain.
//!
//! `http_fetch` answers at once and the response follows on the channel, so a session's event stream arrives as it
//! is written: {t:'head', status, headers} → {t:'chunk', bytes}… → {t:'end'}, or {t:'error', message}.
//! A request's body is words (`body`) or, for a file on its way up, bytes as base64 (`bytes`).
//! `http_abort` drops a request the page gave up on (the page's fetch in showcase/ios/native-fetch.mjs).
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine;

use serde_json::{json, Value};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime, State};
use tauri_plugin_voice::VoiceExt;

pub const HOST: &str = "api.anthropic.com";
/// What the page may set on a request. The key (x-api-key) is never the page's to set.
const HEADERS: &[&str] = &["accept", "content-type", "anthropic-version", "anthropic-beta"];
const METHODS: &[&str] = &["GET", "POST", "DELETE"];

/// https://api.anthropic.com/… and nothing that only looks like it (another port, a user@, a longer host).
pub fn url_ok(url: &str) -> bool {
    match reqwest::Url::parse(url) {
        Ok(u) => u.scheme() == "https" && u.host_str() == Some(HOST) && u.port().is_none() && u.username().is_empty() && u.password().is_none(),
        Err(_) => false,
    }
}

pub fn header_ok(name: &str) -> bool {
    HEADERS.contains(&name.to_ascii_lowercase().as_str())
}

pub fn method_ok(method: &str) -> bool {
    METHODS.contains(&method)
}

/// What a request carries: the page's words as they are, or the bytes it sent as base64 (a form with a file in it).
pub fn body_of(body: Option<String>, bytes: Option<String>) -> Result<Option<Vec<u8>>, String> {
    match (body, bytes) {
        (Some(_), Some(_)) => Err("A request has one body".into()),
        (Some(body), None) => Ok(Some(body.into_bytes())),
        (None, Some(bytes)) => base64::engine::general_purpose::STANDARD.decode(bytes).map(Some).map_err(|_| "The file didn't arrive whole".into()),
        (None, None) => Ok(None),
    }
}

/// Requests in flight, by the id the page gave them.
#[derive(Default)]
pub struct Requests(Mutex<HashMap<String, tauri::async_runtime::JoinHandle<()>>>);

/// No redirects: a redirect would carry the key to wherever it points.
pub fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(20))
        .build()
        .expect("the HTTP client")
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn http_fetch<R: Runtime>(
    app: AppHandle<R>,
    requests: State<'_, Requests>,
    client: State<'_, reqwest::Client>,
    id: String,
    method: String,
    url: String,
    headers: HashMap<String, String>,
    body: Option<String>,
    bytes: Option<String>,
    channel: Channel<Value>,
) -> Result<(), String> {
    if !url_ok(&url) {
        return Err("Jarvis only talks to api.anthropic.com".into());
    }
    if !method_ok(&method) {
        return Err(format!("Jarvis doesn't send {method} requests"));
    }
    let body = body_of(body, bytes)?;
    let key = app.voice().secret("anthropic").await?.ok_or("No Anthropic API key is saved (add it in Settings)")?;
    let method = reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?;
    let mut request = client.request(method, &url).header("x-api-key", key);
    for (name, value) in headers.iter().filter(|(name, _)| header_ok(name)) {
        request = request.header(name, value);
    }
    if let Some(body) = body {
        request = request.body(body);
    }
    let (app2, id2) = (app.clone(), id.clone());
    let task = tauri::async_runtime::spawn(async move {
        let sent: Result<(), reqwest::Error> = async {
            let mut response = request.send().await?;
            let headers: HashMap<String, String> =
                response.headers().iter().filter_map(|(k, v)| Some((k.as_str().to_owned(), v.to_str().ok()?.to_owned()))).collect();
            let _ = channel.send(json!({ "t": "head", "status": response.status().as_u16(), "headers": headers }));
            while let Some(chunk) = response.chunk().await? {
                let _ = channel.send(json!({ "t": "chunk", "bytes": chunk.to_vec() }));
            }
            Ok(())
        }
        .await;
        // without_url: the error names no address or header, only what went wrong.
        let _ = channel.send(match sent {
            Ok(()) => json!({ "t": "end" }),
            Err(e) => json!({ "t": "error", "message": e.without_url().to_string() }),
        });
        app2.state::<Requests>().0.lock().unwrap().remove(&id2);
    });
    requests.0.lock().unwrap().insert(id, task);
    Ok(())
}

#[tauri::command]
pub fn http_abort(requests: State<'_, Requests>, id: String) {
    if let Some(task) = requests.0.lock().unwrap().remove(&id) {
        task.abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_anthropic_api() {
        for url in ["https://api.anthropic.com/v1/sessions", "https://api.anthropic.com/v1/sessions/sesn_1/events/stream?beta=true"] {
            assert!(url_ok(url), "{url}");
        }
        for url in [
            "http://api.anthropic.com/v1/sessions",
            "https://api.anthropic.com:8443/v1/sessions",
            "https://api.anthropic.com.evil.example/v1/sessions",
            "https://evil.example/api.anthropic.com",
            "https://user@api.anthropic.com/v1/sessions",
            "https://user:pw@api.anthropic.com/v1/sessions",
            "https://evil.example\\@api.anthropic.com/",
            "file:///etc/passwd",
            "api.anthropic.com/v1/sessions",
            "",
        ] {
            assert!(!url_ok(url), "{url:?} must be refused");
        }
    }

    #[test]
    fn the_page_never_sets_the_key() {
        for name in ["anthropic-version", "Anthropic-Beta", "content-type", "accept"] {
            assert!(header_ok(name), "{name}");
        }
        for name in ["x-api-key", "X-Api-Key", "authorization", "host", "cookie", "anthropic-dangerous-direct-browser-access"] {
            assert!(!header_ok(name), "{name} must be dropped");
        }
    }

    #[test]
    fn only_the_methods_sessions_use() {
        assert!(method_ok("GET") && method_ok("POST") && method_ok("DELETE"));
        for m in ["PUT", "PATCH", "CONNECT", "get", ""] {
            assert!(!method_ok(m), "{m:?}");
        }
    }

    #[test]
    fn words_or_bytes_never_both() {
        assert_eq!(body_of(None, None), Ok(None));
        assert_eq!(body_of(Some("{\"a\":1}".into()), None), Ok(Some(b"{\"a\":1}".to_vec())));
        // "AP8QgA==" is the bytes 00 ff 10 80: not text, and they arrive as they left.
        assert_eq!(body_of(None, Some("AP8QgA==".into())), Ok(Some(vec![0x00, 0xff, 0x10, 0x80])));
        assert!(body_of(None, Some("not base64!".into())).is_err());
        assert!(body_of(Some("a".into()), Some("AP8QgA==".into())).is_err());
    }
}
