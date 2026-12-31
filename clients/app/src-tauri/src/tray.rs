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

const TRAY_ID: &str = "main";
const TOOLTIP: &str = "Aquamarine";
const STATUS_MAX: usize = 120;

// The next timed item, as the first line of the tray menu while there is
// one. Linux trays show no tooltip, so the menu carries it there too.
struct Status<R: Runtime> {
    menu: Menu<R>,
    item: MenuItem<R>,
    shown: Mutex<bool>,
}

// The main window sets the next timed item ("Standup in 25m") every
// minute; an empty text clears it.
#[tauri::command]
pub fn tray_status<R: Runtime>(app: AppHandle<R>, text: String) {
    let text: String = text.trim().chars().take(STATUS_MAX).collect();
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(if text.is_empty() { TOOLTIP.to_string() } else { format!("{TOOLTIP} · {text}") }));
    }
    let Some(status) = app.try_state::<Status<R>>() else { return };
    let Ok(mut shown) = status.shown.lock() else { return };
    if text.is_empty() {
        if *shown && status.menu.remove(&status.item).is_ok() {
            *shown = false;
        }
        return;
    }
    let _ = status.item.set_text(&text);
    if !*shown && status.menu.insert(&status.item, 0).is_ok() {
        *shown = true;
    }
}

pub fn show_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

// Whether Quit's fallback exit may still fire. Each Quit starts one, and
// the webview answers it with a hold while it asks about unsaved changes,
// so a "Keep open" answer is not overridden. A webview that crashed or hangs
// never answers, so the fallback ends the app, even after an earlier hold.
#[derive(Default)]
pub struct QuitGate(Mutex<GateState>);

#[derive(Default)]
struct GateState {
    // The fallback that may still exit, by the number its Quit was given.
    pending: Option<u64>,
    count: u64,
}

impl QuitGate {
    // The number of a new fallback to start, or None while one is waiting.
    fn request(&self) -> Option<u64> {
        let mut s = self.0.lock().unwrap();
        if s.pending.is_some() {
            return None;
        }
        s.count += 1;
        s.pending = Some(s.count);
        s.pending
    }

    // A hold cancels the waiting fallback; letting go changes nothing until
    // the next Quit.
    fn hold(&self, hold: bool) {
        if hold {
            self.0.lock().unwrap().pending = None;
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
    // Started before the webview hears of it, so its hold cancels this one.
    let quit = app.state::<QuitGate>().request();
    let _ = app.emit("quit-requested", ());
    let Some(quit) = quit else { return };
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(QUIT_WAIT);
        if handle.state::<QuitGate>().may_exit(quit) {
            handle.exit(0);
        }
    });
}

// The tray icon panics without one of the libraries it loads (libappindicator-sys).
#[cfg(target_os = "linux")]
fn library_installed() -> bool {
    [
        c"libayatana-appindicator3.so.1",
        c"libappindicator3.so.1",
        c"libayatana-appindicator3.so",
        c"libappindicator3.so",
    ]
    .iter()
    .any(|name| !unsafe { libc::dlopen(name.as_ptr(), libc::RTLD_LAZY) }.is_null())
}

pub fn init<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    app.manage(QuitGate::default());
    #[cfg(target_os = "linux")]
    if !library_installed() {
        return Ok(());
    }
    let open = MenuItem::with_id(app, "open", "Open Aquamarine", true, None::<&str>)?;
    let search = MenuItem::with_id(app, "search", "Quick search", true, None::<&str>)?;
    let write = MenuItem::with_id(app, "write", "Write", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &search, &write, &quit_item])?;
    let status = MenuItem::with_id(app, "status", "", false, None::<&str>)?;
    app.manage(Status { menu: menu.clone(), item: status, shown: Mutex::new(false) });
    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip(TOOLTIP)
        .menu(&menu)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "search" => crate::launcher::show(app, Some("search")),
            "write" => crate::launcher::show(app, Some("write")),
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
        assert!(!gate.may_exit(asked), "Keep open is not overridden");

        gate.hold(false);
        let again = gate.request().expect("Quit after Keep open starts a fallback again");
        assert!(!gate.may_exit(asked));
        assert!(gate.may_exit(again));
    }

    #[test]
    fn a_held_quit_still_ends_a_webview_that_stops_answering() {
        let gate = QuitGate::default();
        let asked = gate.request().unwrap();
        gate.hold(true);
        assert!(!gate.may_exit(asked));

        // Quit again while the question is open: a live webview answers with
        // another hold, so nothing exits.
        let live = gate.request().expect("a held Quit still starts a fallback");
        gate.hold(true);
        assert!(!gate.may_exit(live), "a webview that answers keeps the app open");

        // The webview has since crashed: nothing answers, so the fallback exits.
        let dead = gate.request().expect("a held Quit still starts a fallback");
        assert!(gate.may_exit(dead), "a webview that never answers is ended");
    }
}
