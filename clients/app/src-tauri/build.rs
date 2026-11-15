// The app's own commands need a permission like plugin commands do, so only
// windows a capability names (capabilities/default.json: the main window,
// loading the app's own files) can call them; a frame or another window
// cannot reach the keys.
const COMMANDS: &[&str] = &[
    "device_key_public",
    "device_key_create",
    "device_key_import",
    "keys_load",
    "keys_trust_approval",
    "keys_create",
    "keys_commit",
    "keys_approve",
    "keys_rotate",
    "keys_verify_member",
    "keys_safety_number",
    "keys_recover",
    "keys_recovery_code",
    "keys_open",
    "keys_seal",
    "keys_rekey",
    "keys_share",
    "keys_key_token",
    "keys_forget",
    "session_token_get",
    "session_token_set",
];

fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)))
        .expect("failed to run the Tauri build script");
}
