// The app is the web frontend in a system webview. It talks to the
// Aquamarine server over HTTPS directly, so the Rust side only opens the
// window and the system browser, gives the workspace folder its access, and
// holds the keys for encrypted collections (the device key and the session
// token in the OS keychain, the account and collection keys in this process).
mod device_key;
mod keys;
mod memory;
mod session_token;
mod workspace_folders;

use tauri::{plugin::TauriPlugin, Manager, Runtime, Url};
use tauri_plugin_fs::FsExt;
use tauri_plugin_opener::OpenerExt;

// The webview never leaves the app: a link to anywhere else is opened in
// the system browser by the frontend, and a navigation that slips past it
// is refused. `about:` covers extension frames, which load from srcdoc.
fn app_origin(url: &Url) -> bool {
    match url.scheme() {
        "tauri" | "about" => true,
        "http" | "https" => {
            url.host_str() == Some("tauri.localhost")
                || (cfg!(debug_assertions)
                    && url.host_str() == Some("localhost")
                    && url.port() == Some(1420))
        }
        _ => false,
    }
}

fn navigation_guard<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("navigation-guard")
        .on_navigation(|_, url| app_origin(url))
        .build()
}

// Shows the workspace folder in the file manager. Only a folder the person
// picked (and so is in the fs scope) opens, so the webview cannot have the
// system open an arbitrary file.
#[tauri::command]
fn open_workspace_folder<R: Runtime>(
    app: tauri::AppHandle<R>,
    path: std::path::PathBuf,
) -> Result<(), String> {
    if !path.is_dir() || !app.fs_scope().is_allowed(&path) {
        return Err("only the workspace folder can be opened".into());
    }
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

// The first copy of the app to start holds a lock on this file until it
// exits. A second copy shares the webview's storage with it, so it keeps
// its unsent writes under an id of its own.
struct Instance {
    first: bool,
    _lock: Option<std::fs::File>,
}

fn take_instance_lock(dir: &std::path::Path) -> Instance {
    let file = std::fs::create_dir_all(dir).and_then(|_| {
        std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(dir.join("instance.lock"))
    });
    match file {
        Ok(file) => match file.try_lock() {
            Ok(()) => Instance { first: true, _lock: Some(file) },
            Err(std::fs::TryLockError::WouldBlock) => Instance { first: false, _lock: None },
            Err(_) => Instance { first: true, _lock: None },
        },
        Err(_) => Instance { first: true, _lock: None },
    }
}

#[tauri::command]
fn first_instance(instance: tauri::State<Instance>) -> bool {
    instance.first
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    memory::harden();
    tauri::Builder::default()
        .plugin(navigation_guard())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let instance = match app.path().app_data_dir() {
                Ok(dir) => take_instance_lock(&dir),
                Err(_) => Instance { first: true, _lock: None },
            };
            app.manage(instance);
            workspace_folders::init(app.handle());
            device_key::init(app.handle());
            keys::init(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_workspace_folder,
            first_instance,
            workspace_folders::create_workspace_folder,
            workspace_folders::keep_workspace_folder,
            workspace_folders::forget_workspace_folder,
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
            keys::keys_workflow_key,
            keys::keys_forget,
            session_token::session_token_get,
            session_token::session_token_set
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::take_instance_lock;

    #[test]
    fn only_the_first_copy_running_is_first_and_the_next_start_is_first_again() {
        let dir = std::env::temp_dir().join(format!("aquamarine-instance-{}", std::process::id()));
        let first = take_instance_lock(&dir);
        assert!(first.first);
        assert!(!take_instance_lock(&dir).first);
        drop(first);
        assert!(take_instance_lock(&dir).first);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
