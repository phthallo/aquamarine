// The app is the web frontend in a system webview. It talks to the
// Aquamarine server over HTTPS directly, so the Rust side only opens the
// window, the tray icon and the system browser, gives the workspace folder its access,
// keeps the opt-in activity log on a computer (activity.rs), turns speech into
// text on Linux (speech), and
// holds the keys for encrypted collections (the device key and the session
// token in the OS keychain, the account and collection keys in this process).
#[cfg(desktop)]
mod activity;
#[cfg(target_os = "android")]
mod android_folder;
mod crash;
mod device_key;
#[cfg(target_os = "linux")]
mod history_buttons;
mod keys;
#[cfg(desktop)]
mod launcher;
mod memory;
#[cfg(target_os = "linux")]
mod microphone;
#[cfg(target_os = "linux")]
mod pinch;
mod session_token;
#[cfg(target_os = "linux")]
mod speech;
#[cfg(desktop)]
mod tray;
mod workspace_folders;

use tauri::{plugin::TauriPlugin, Manager, Runtime, Url};
use tauri_plugin_fs::FsExt;
use tauri_plugin_opener::OpenerExt;

// The webview never leaves the app: a link to anywhere else is opened in
// the system browser by the frontend, and a navigation that slips past it
// is refused. `about:` covers extension frames, which load from srcdoc.
// A phone running `tauri android dev` loads the dev server from this
// computer's network address, so a mobile debug build allows any host on
// the dev server's port.
fn app_origin(url: &Url) -> bool {
    match url.scheme() {
        "tauri" | "about" => true,
        "http" | "https" => {
            url.host_str() == Some("tauri.localhost")
                || (cfg!(debug_assertions)
                    && (url.host_str() == Some("localhost") || cfg!(mobile))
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

#[cfg(desktop)]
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
    let builder = tauri::Builder::default();
    // In a release build only, so a debug build can run beside an installed
    // app (they share the identifier):
    // - a second launch, such as from the app menu while the app is in the
    //   tray, shows the running window; two processes would each hold keys;
    // - the app registers itself to start on login. In a debug build the
    //   webview's autostart calls fail and the setting is hidden.
    // A phone has neither: Android runs one copy and has no login items.
    #[cfg(all(desktop, not(debug_assertions)))]
    let builder = builder
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if !launcher::open_if_asked(app, &args) {
                tray::show_main(app);
            }
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![tray::HIDDEN_ARG]),
        ));
    #[cfg(desktop)]
    let builder = launcher::plugins(builder);
    #[cfg(target_os = "linux")]
    let builder = builder
        .on_permission_request(microphone::answer)
        .plugin(microphone::plugin())
        .plugin(speech::plugin())
        .plugin(pinch::plugin())
        .plugin(history_buttons::plugin());
    #[cfg(mobile)]
    let builder = builder.plugin(tauri_plugin_haptics::init());
    builder
        .plugin(navigation_guard())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_http::init())
        .setup(|app| {
            // Android runs one copy of an app, so a phone takes no lock.
            #[cfg(desktop)]
            let instance = match app.path().app_data_dir() {
                Ok(dir) => take_instance_lock(&dir),
                Err(_) => Instance { first: true, _lock: None },
            };
            #[cfg(mobile)]
            let instance = Instance { first: true, _lock: None };
            app.manage(instance);
            crash::init(app.handle());
            workspace_folders::init(app.handle());
            device_key::init(app.handle());
            keys::init(app.handle());
            #[cfg(desktop)]
            {
                // Without a tray icon, a second start shows the window.
                let _ = tray::init(app.handle());
                activity::init(app.handle());
                launcher::init(app.handle());
                #[cfg(not(debug_assertions))]
                tray::autostart_default(app.handle());
                // The window starts hidden (tauri.conf.json) so an autostart opens in the tray only,
                // and a first start from the launcher's key opens only the launcher.
                let args: Vec<String> = std::env::args().collect();
                if !launcher::open_if_asked(app.handle(), &args) && !args.iter().any(|a| a == tray::HIDDEN_ARG) {
                    tray::show_main(app.handle());
                }
            }
            Ok(())
        })
        .on_window_event(|_window, _event| {
            // Closing the main window hides it; the webview saves on the same request (save_on_close.ts).
            #[cfg(desktop)]
            if let tauri::WindowEvent::CloseRequested { api, .. } = _event {
                if _window.label() == "main" {
                    api.prevent_close();
                    let _ = _window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            open_workspace_folder,
            first_instance,
            crash::crash_pending,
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
            keys::keys_workflow_keys,
            keys::keys_open_held,
            keys::keys_forget,
            session_token::session_token_get,
            session_token::session_token_set,
            #[cfg(target_os = "android")]
            android_folder::workspace_folder_op,
            #[cfg(desktop)]
            tray::quit_hold,
            #[cfg(desktop)]
            tray::tray_status,
            #[cfg(desktop)]
            launcher::launcher_hide,
            #[cfg(desktop)]
            launcher::launcher_open,
            #[cfg(desktop)]
            launcher::launcher_clipboard_url,
            #[cfg(desktop)]
            launcher::launcher_key,
            #[cfg(desktop)]
            activity::activity_status,
            #[cfg(desktop)]
            activity::activity_set,
            #[cfg(desktop)]
            activity::activity_spans,
            #[cfg(desktop)]
            activity::activity_clear,
            #[cfg(target_os = "linux")]
            speech::speech_status,
            #[cfg(target_os = "linux")]
            speech::speech_start,
            #[cfg(target_os = "linux")]
            speech::speech_stop,
            #[cfg(target_os = "linux")]
            speech::speech_download,
            #[cfg(target_os = "linux")]
            speech::speech_cancel,
            #[cfg(target_os = "linux")]
            speech::speech_remove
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
