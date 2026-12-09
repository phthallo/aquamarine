// The app is the web frontend in a system webview. It talks to the
// Aquamarine server over HTTPS directly, so the Rust side only opens the
// window, the tray icon and the system browser, gives the workspace folder its access, and
// holds the keys for encrypted collections (the device key and the session
// token in the OS keychain, the account and collection keys in this process).
mod device_key;
mod keys;
mod memory;
mod session_token;
#[cfg(desktop)]
mod tray;
mod workspace_folders;

use tauri::{plugin::TauriPlugin, Runtime, Url};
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
        .plugin(tauri_plugin_single_instance::init(|app, _, _| tray::show_main(app)))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![tray::HIDDEN_ARG]),
        ));
    builder
        .plugin(navigation_guard())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .setup(|app| {
            workspace_folders::init(app.handle());
            device_key::init(app.handle());
            keys::init(app.handle());
            #[cfg(desktop)]
            {
                tray::init(app.handle())?;
                #[cfg(not(debug_assertions))]
                tray::autostart_default(app.handle());
                // The window starts hidden (tauri.conf.json) so an autostart opens in the tray only.
                if !std::env::args().any(|a| a == tray::HIDDEN_ARG) {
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
            keys::keys_forget,
            session_token::session_token_get,
            session_token::session_token_set
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
