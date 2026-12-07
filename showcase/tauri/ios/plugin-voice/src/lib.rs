//! Jarvis's native side on iOS: Apple's speech recognition and synthesis (ios/Sources/VoicePlugin.swift), and the
//! Anthropic API key in the Keychain. The page may save the key and ask whether one is saved; only Rust reads it
//! back (`Voice::secret`), to sign the requests it sends (the app's http.rs), so the key never returns to the page.
//!
//! One channel (`watch`) carries everything the phone reports:
//!   {t:'partial', text}  what it's hearing so far      {t:'final', text}  what was said (empty: nothing heard)
//!   {t:'spoken'}         it finished saying everything  {t:'error', message}
//!   {t:'barge'}          you talked over the reply (only while listening with `barge`)
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::ipc::Channel;
use tauri::plugin::{Builder, TauriPlugin};
use tauri::{command, AppHandle, Manager, Runtime};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_voice);

/// The names the Keychain may hold for the page: nothing else can be written or probed through this plugin.
pub const SECRETS: &[&str] = &["anthropic"];
const ONLY_IOS: &str = "Voice only works on the iPhone";

pub fn secret_name_ok(name: &str) -> bool {
    SECRETS.contains(&name)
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

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("voice")
        .invoke_handler(tauri::generate_handler![watch, authorize, listen, stop_listening, speak, hush, secret_set, secret_has, scan])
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
    fn only_known_secrets() {
        assert!(secret_name_ok("anthropic"));
        for name in ["", "Anthropic", "anthropic ", "aws", "../anthropic"] {
            assert!(!secret_name_ok(name), "{name:?} must be refused");
        }
    }
}
