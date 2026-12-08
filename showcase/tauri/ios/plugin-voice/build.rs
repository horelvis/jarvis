const COMMANDS: &[&str] = &["watch", "authorize", "listen", "stop_listening", "speak", "hush", "secret_set", "secret_has", "scan", "live_open", "live_send", "live_mic", "live_play", "live_ring", "live_flush", "live_close"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).ios_path("ios").build();
}
