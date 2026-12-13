//! Jarvis's native side on iOS: Apple's speech recognition and synthesis (ios/Sources/VoicePlugin.swift), and the
//! Anthropic API key in the Keychain. The page may save the key and ask whether one is saved; only Rust reads it
//! back (`Voice::secret`), to sign the requests it sends (the app's http.rs), so the key never returns to the page.
//!
//! One channel (`watch`) carries everything the phone reports:
//!   {t:'partial', text}  what it's hearing so far      {t:'final', text}  what was said (empty: nothing heard)
//!   {t:'spoken'}         it finished saying everything  {t:'error', message}
//!   {t:'barge'}          you talked over the reply (only while listening with `barge`)
//! and, for a live voice call (ios/Sources/LiveCall.swift: a socket to the voice provider, the microphone into it,
//! her voice out of the speaker; the page speaks the provider's protocol and never holds its key):
//!   {t:'live', e:'open'}                  {t:'live', e:'message', data}   a text frame from the provider
//!   {t:'live', e:'close', code, reason}   {t:'live', e:'played'}          everything queued has been heard
//!   {t:'live', e:'level', v}              how loud her voice is right now, 0 to 1 (for the page's equalizer)
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::ipc::Channel;
use tauri::plugin::{Builder, TauriPlugin};
use tauri::{command, AppHandle, Manager, Runtime};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_voice);

/// The names the Keychain may hold for the page: nothing else can be written or probed through this plugin.
pub const SECRETS: &[&str] = &["anthropic", "xai"];
/// Where a live voice call may connect, and whose key signs it. Nothing else: the page picks from this list.
pub const LIVE: &[(&str, &str)] = &[("wss://api.x.ai/v1/realtime", "xai")];
const ONLY_IOS: &str = "Voice only works on an iPhone or iPad";

pub fn secret_name_ok(name: &str) -> bool {
    SECRETS.contains(&name)
}

/// The secret that signs a live call to `url`, when the page may open it: one of LIVE's addresses exactly, with at
/// most a plain query (the model). Anything else (another host, port, path, a user, a fragment) is refused.
pub fn live_secret(url: &str) -> Option<&'static str> {
    LIVE.iter().find_map(|(base, secret)| {
        let rest = url.strip_prefix(base)?;
        let plain = |q: &str| !q.is_empty() && q.len() <= 200 && q.bytes().all(|b| b.is_ascii_alphanumeric() || b"=&-._%".contains(&b));
        (rest.is_empty() || rest.strip_prefix('?').is_some_and(plain)).then_some(*secret)
    })
}

pub struct Voice<R: Runtime> {
    #[cfg(target_os = "ios")]
    handle: tauri::plugin::PluginHandle<R>,
    #[cfg(not(target_os = "ios"))]
    _r: std::marker::PhantomData<fn() -> R>,
}

impl<R: Runtime> Voice<R> {
    #[cfg(target_os = "ios")]
    async fn run<T: DeserializeOwned>(&self, command: &str, payload: impl Serialize) -> Result<T, String> {
        self.handle.run_mobile_plugin_async(command, payload).await.map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "ios"))]
    async fn run<T: DeserializeOwned>(&self, _command: &str, _payload: impl Serialize) -> Result<T, String> {
        Err(ONLY_IOS.into())
    }

    /// A saved secret, for Rust only (no command reaches this).
    pub async fn secret(&self, name: &str) -> Result<Option<String>, String> {
        if !secret_name_ok(name) {
            return Err(format!("\"{name}\" isn't a secret Jarvis keeps"));
        }
        let v: Value = self.run("secretGet", json!({ "name": name })).await?;
        Ok(v.get("value").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_owned))
    }
}

pub trait VoiceExt<R: Runtime> {
    fn voice(&self) -> &Voice<R>;
}
impl<R: Runtime, T: Manager<R>> VoiceExt<R> for T {
    fn voice(&self) -> &Voice<R> {
        self.state::<Voice<R>>().inner()
    }
}

#[command]
async fn watch<R: Runtime>(app: AppHandle<R>, channel: Channel<Value>) -> Result<Value, String> {
    app.voice().run("watch", json!({ "channel": channel })).await
}
/// Asks for the microphone and speech recognition (iOS shows its own prompts once) → {mic, speech}.
#[command]
async fn authorize<R: Runtime>(app: AppHandle<R>) -> Result<Value, String> {
    app.voice().run("authorize", json!({})).await
}
#[command]
async fn listen<R: Runtime>(app: AppHandle<R>, locale: Option<String>, auto: Option<bool>, barge: Option<bool>) -> Result<Value, String> {
    app.voice().run("listen", json!({ "locale": locale, "auto": auto, "barge": barge })).await
}
#[command]
async fn stop_listening<R: Runtime>(app: AppHandle<R>, discard: Option<bool>) -> Result<Value, String> {
    app.voice().run("stopListening", json!({ "discard": discard })).await
}
#[command]
async fn speak<R: Runtime>(app: AppHandle<R>, text: String, locale: Option<String>) -> Result<Value, String> {
    app.voice().run("speak", json!({ "text": text, "locale": locale })).await
}
#[command]
async fn hush<R: Runtime>(app: AppHandle<R>) -> Result<Value, String> {
    app.voice().run("hush", json!({})).await
}
/// Saves a secret, or forgets it when the value is empty.
#[command]
async fn secret_set<R: Runtime>(app: AppHandle<R>, name: String, value: Option<String>) -> Result<Value, String> {
    if !secret_name_ok(&name) {
        return Err(format!("\"{name}\" isn't a secret Jarvis keeps"));
    }
    app.voice().run("secretSet", json!({ "name": name, "value": value.unwrap_or_default().trim() })).await
}
#[command]
async fn secret_has<R: Runtime>(app: AppHandle<R>, name: String) -> Result<bool, String> {
    Ok(app.voice().secret(&name).await?.is_some())
}
/// The camera, until it sees a QR code: { text } (empty when the user closed it). The page checks what it says.
#[command]
async fn scan<R: Runtime>(app: AppHandle<R>) -> Result<Value, String> {
    app.voice().run("scan", json!({})).await
}

/// Opens the call's socket. The key comes from the Keychain here and goes to the native side only.
#[command]
async fn live_open<R: Runtime>(app: AppHandle<R>, url: String) -> Result<Value, String> {
    let secret = live_secret(&url).ok_or("Jarvis doesn't make voice calls to that address")?;
    let key = app.voice().secret(secret).await?.ok_or("No API key is saved for live voice (scan the setup code again)")?;
    app.voice().run("liveOpen", json!({ "url": url, "bearer": key })).await
}
#[command]
async fn live_send<R: Runtime>(app: AppHandle<R>, text: String) -> Result<Value, String> {
    app.voice().run("liveSend", json!({ "text": text })).await
}
/// The microphone into the socket: PCM16 mono at `rate`, each piece sent as `before` + base64 + `after`. `play` is
/// the rate her voice will come at, so the speaker is ready before her first word.
#[command]
async fn live_mic<R: Runtime>(app: AppHandle<R>, rate: f64, play: Option<f64>, before: String, after: String) -> Result<Value, String> {
    if !(8000.0..=48000.0).contains(&rate) || play.is_some_and(|p| !(8000.0..=48000.0).contains(&p)) {
        return Err("That isn't a sample rate the microphone can give".into());
    }
    app.voice().run("liveMic", json!({ "rate": rate, "play": play, "before": before, "after": after })).await
}
#[command]
async fn live_play<R: Runtime>(app: AppHandle<R>, pcm: String, rate: f64) -> Result<Value, String> {
    if !(8000.0..=48000.0).contains(&rate) {
        return Err("That isn't a sample rate the speaker can play".into());
    }
    app.voice().run("livePlay", json!({ "pcm": pcm, "rate": rate })).await
}
/// A ringing tone while the call connects; it stops by itself when the microphone starts or the call ends.
#[command]
async fn live_ring<R: Runtime>(app: AppHandle<R>) -> Result<Value, String> {
    app.voice().run("liveRing", json!({})).await
}
#[command]
async fn live_flush<R: Runtime>(app: AppHandle<R>) -> Result<Value, String> {
    app.voice().run("liveFlush", json!({})).await
}
#[command]
async fn live_close<R: Runtime>(app: AppHandle<R>) -> Result<Value, String> {
    app.voice().run("liveClose", json!({})).await
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("voice")
        .invoke_handler(tauri::generate_handler![watch, authorize, listen, stop_listening, speak, hush, secret_set, secret_has, scan, live_open, live_send, live_mic, live_play, live_ring, live_flush, live_close])
        .setup(|app, _api| {
            #[cfg(target_os = "ios")]
            let voice = Voice { handle: _api.register_ios_plugin(init_plugin_voice)? };
            #[cfg(not(target_os = "ios"))]
            let voice = Voice::<R> { _r: std::marker::PhantomData };
            app.manage(voice);
            Ok(())
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_calls_only_to_known_addresses() {
        assert_eq!(live_secret("wss://api.x.ai/v1/realtime"), Some("xai"));
        assert_eq!(live_secret("wss://api.x.ai/v1/realtime?model=grok-voice-3.0"), Some("xai"));
        for url in [
            "",
            "ws://api.x.ai/v1/realtime",
            "wss://api.x.ai/v1/realtime/",
            "wss://api.x.ai/v1/realtimes",
            "wss://api.x.ai/v1/realtime?",
            "wss://api.x.ai/v1/realtime#x",
            "wss://api.x.ai/v1/realtime?model=a b",
            "wss://api.x.ai/v1/realtime?next=https://evil.example/",
            "wss://api.x.ai.evil.example/v1/realtime",
            "wss://user@api.x.ai/v1/realtime",
            "wss://api.x.ai:444/v1/realtime",
            "wss://evil.example/?wss://api.x.ai/v1/realtime",
            "https://api.x.ai/v1/realtime",
        ] {
            assert_eq!(live_secret(url), None, "{url:?} must be refused");
        }
    }

    #[test]
    fn only_known_secrets() {
        assert!(secret_name_ok("anthropic"));
        assert!(secret_name_ok("xai"));
        for name in ["", "Anthropic", "anthropic ", "aws", "../anthropic"] {
            assert!(!secret_name_ok(name), "{name:?} must be refused");
        }
    }
}
