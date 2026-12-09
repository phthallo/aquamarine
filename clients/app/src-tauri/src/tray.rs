// The app keeps running in the tray when its window is closed, with its
// keys in memory, so device workflows run while no window is open. Quit in
// the tray menu ends the process, which drops the keys.
use std::time::Duration;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, Runtime};

// Autostart opens the app with this argument, in the tray only.
pub const HIDDEN_ARG: &str = "--hidden";

// How long Quit waits for the webview to save before it ends the app anyway.
const QUIT_WAIT: Duration = Duration::from_secs(5);

pub fn show_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

// The webview saves its last changes and destroys the window, which ends the app.
fn quit<R: Runtime>(app: &AppHandle<R>) {
    let _ = app.emit("quit-requested", ());
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(QUIT_WAIT);
        handle.exit(0);
    });
}

pub fn init<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open Aquamarine", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit_item])?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Aquamarine")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "quit" => quit(app),
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

// Turns autostart on the first time a release build runs, so it is on by
// default and stays off once the person turns it off. A debug build never
// registers itself.
#[cfg(not(debug_assertions))]
pub fn autostart_default<R: Runtime>(app: &AppHandle<R>) {
    use tauri_plugin_autostart::ManagerExt;
    let Ok(dir) = app.path().app_data_dir() else { return };
    let marker = dir.join("autostart_default_applied");
    if marker.exists() {
        return;
    }
    if app.autolaunch().enable().is_ok() {
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::write(marker, b"");
    }
}
