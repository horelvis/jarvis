const COMMANDS: &[&str] = &["watch", "authorize", "listen", "stop_listening", "speak", "hush", "secret_set", "secret_has", "scan"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).ios_path("ios").build();
}
