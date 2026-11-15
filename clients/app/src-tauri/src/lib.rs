// The app is the web frontend in a system webview. It talks to the
// Aquamarine server over HTTPS directly, so the Rust side only opens the
// window and the system browser, gives the local vault its folder, and
// holds the keys for encrypted collections (the device key and the session
// token in the OS keychain, the account and collection keys in this process).
mod device_key;
mod keys;
mod memory;
mod session_token;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    memory::harden();
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            device_key::init(app.handle());
            keys::init(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            device_key::device_key_public,
            device_key::device_key_create,
            device_key::device_key_import,
            keys::keys_load,
            keys::keys_trust_approval,
            keys::keys_create,
            keys::keys_commit,
            keys::keys_approve,
            keys::keys_rotate,
            keys::keys_verify_member,
            keys::keys_safety_number,
            keys::keys_recover,
            keys::keys_recovery_code,
            keys::keys_open,
            keys::keys_seal,
            keys::keys_rekey,
            keys::keys_share,
            keys::keys_key_token,
            keys::keys_forget,
            session_token::session_token_get,
            session_token::session_token_set
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
