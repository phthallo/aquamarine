// The app keeps running in the tray when its window is closed, with its
// keys in memory, so device workflows run while no window is open. Quit in
// the tray menu ends the process, which drops the keys.
use std::sync::Mutex;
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

// Whether Quit's fallback exit may still fire. The webview holds the quit
// while it asks about unsaved changes, so a "Keep open" answer is not
// overridden; a webview that never answers is ended by the fallback.
#[derive(Default)]
pub struct QuitGate(Mutex<GateState>);

#[derive(Default)]
struct GateState {
    held: bool,
    // The fallback that may still exit, by the number its Quit was given.
    pending: Option<u64>,
    count: u64,
}

impl QuitGate {
    // The number of a new fallback to start, or None while one is waiting or
    // the webview is asking.
    fn request(&self) -> Option<u64> {
        let mut s = self.0.lock().unwrap();
        if s.held || s.pending.is_some() {
            return None;
        }
        s.count += 1;
        s.pending = Some(s.count);
        s.pending
    }

    fn hold(&self, hold: bool) {
        let mut s = self.0.lock().unwrap();
        s.held = hold;
        if hold {
            s.pending = None;
        }
    }

    fn may_exit(&self, quit: u64) -> bool {
        let mut s = self.0.lock().unwrap();
        if s.pending != Some(quit) {
            return false;
        }
        s.pending = None;
        true
    }
}

#[tauri::command]
pub fn quit_hold(gate: tauri::State<'_, QuitGate>, hold: bool) {
    gate.hold(hold);
}

// The webview saves its last changes and destroys the window, which ends the app.
fn quit<R: Runtime>(app: &AppHandle<R>) {
    let _ = app.emit("quit-requested", ());
    let Some(quit) = app.state::<QuitGate>().request() else { return };
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(QUIT_WAIT);
        if handle.state::<QuitGate>().may_exit(quit) {
            handle.exit(0);
        }
    });
}

pub fn init<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    app.manage(QuitGate::default());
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

#[cfg(test)]
mod tests {
    use super::QuitGate;

    #[test]
    fn the_fallback_exit_fires_only_when_the_webview_never_holds_the_quit() {
        let gate = QuitGate::default();
        let first = gate.request().expect("first Quit starts a fallback");
        assert_eq!(gate.request(), None, "a second Quit starts no second fallback");
        assert!(gate.may_exit(first), "a webview that never answers is ended");

        let asked = gate.request().unwrap();
        gate.hold(true);
        assert_eq!(gate.request(), None, "Quit while the question is open starts no fallback");
        assert!(!gate.may_exit(asked), "Keep open is not overridden");

        gate.hold(false);
        let again = gate.request().expect("Quit after Keep open starts a fallback again");
        assert!(!gate.may_exit(asked));
        assert!(gate.may_exit(again));
    }
}
