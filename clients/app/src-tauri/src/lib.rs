// The app is the web frontend in a system webview. It talks to the
// Aquamarine server over HTTPS directly, so the Rust side only opens the
// window and the system browser, gives the local vault its folder, and
// keeps the device key for encrypted collections in the OS keychain.
mod device_key;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            device_key::init(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            device_key::device_key_public,
            device_key::device_key_create,
            device_key::device_key_import,
            device_key::device_key_derive
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
