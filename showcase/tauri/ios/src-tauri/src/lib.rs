//! Jarvis on iOS: one page (showcase/ios) that listens, sends what you said to your Claude Managed Agent and speaks
//! the reply. Speech and the Keychain are the voice plugin (../plugin-voice); the Anthropic API is reached only
//! through http.rs, which signs each request here so the page never holds the key.
mod http;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_voice::init())
        .manage(http::Requests::default())
        .manage(http::client())
        .invoke_handler(tauri::generate_handler![http::http_fetch, http::http_abort])
        .run(tauri::generate_context!())
        .expect("Jarvis couldn't start");
}
