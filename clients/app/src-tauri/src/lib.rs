// The app is the web frontend in a system webview. It talks to the
// Aquamarine server over HTTPS directly, so the Rust side only opens the
// window and the system browser, and gives the local vault its folder.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
