// The launcher: a small window with search and the write box that a key,
// the tray or `aquamarine --launcher` opens over whatever is on screen. It
// runs the app's own files in a second webview, which shares the main
// window's storage (one web context per data folder), and opens what is
// picked in the main window.
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

pub const LAUNCHER_ARG: &str = "--launcher";
const LABEL: &str = "launcher";
// Window rules in a tiling compositor match this title.
const TITLE: &str = "Aquamarine launcher";
const WIDTH: f64 = 640.0;
const HEIGHT: f64 = 420.0;
const DEFAULT_KEY: &str = "Alt+Space";
const KEY_FILE: &str = "launcher_key";
// Longer text in the clipboard is not taken for a link.
const MAX_URL: usize = 2048;

// A debug build has no single-instance plugin (lib.rs), so only a release
// build routes a second start.
#[cfg(any(test, not(debug_assertions)))]
#[derive(Debug, PartialEq, Eq)]
pub enum Launch {
    Launcher,
    ShowMain,
}

// What a second start of the app does, from its arguments (the first is
// the program).
#[cfg(any(test, not(debug_assertions)))]
pub fn second_launch(args: &[String]) -> Launch {
    if args.iter().skip(1).any(|a| a == LAUNCHER_ARG) {
        Launch::Launcher
    } else {
        Launch::ShowMain
    }
}

pub fn launched_with_launcher() -> bool {
    std::env::args().skip(1).any(|a| a == LAUNCHER_ARG)
}

// A Wayland compositor gives no app a key for the whole desktop, so the
// person binds one to `aquamarine --launcher` in its settings instead.
pub fn wayland() -> bool {
    cfg!(target_os = "linux") && std::env::var_os("WAYLAND_DISPLAY").is_some()
}

pub fn plugins<R: Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    let builder = builder.plugin(tauri_plugin_clipboard_manager::init());
    if wayland() {
        return builder;
    }
    builder.plugin(tauri_plugin_global_shortcut::Builder::new().build())
}

// Set while the shown launcher has had focus, so the focus it has not yet
// been given when it is shown does not count as losing it.
#[derive(Default)]
struct Focus(Arc<AtomicBool>);

pub fn init<R: Runtime>(app: &AppHandle<R>) {
    app.manage(Focus::default());
    app.manage(KeyState::default());
    if !wayland() {
        let keys = saved_key(app).unwrap_or_else(|| DEFAULT_KEY.to_string());
        set_start_error(app, register_key(app, &keys).err());
    }
}

pub fn toggle<R: Runtime>(app: &AppHandle<R>) {
    match app.get_webview_window(LABEL) {
        Some(window) if window.is_visible().unwrap_or(false) => hide(app),
        _ => show(app, None),
    }
}

// `tab` is "search" or "write"; none keeps the tab it was on.
pub fn show<R: Runtime>(app: &AppHandle<R>, tab: Option<&str>) {
    let window = match app.get_webview_window(LABEL) {
        Some(window) => {
            let _ = app.emit_to(LABEL, "launcher-show", tab);
            window
        }
        None => match create(app, tab) {
            Ok(window) => window,
            Err(_) => return,
        },
    };
    app.state::<Focus>().0.store(false, Ordering::SeqCst);
    centre(app, &window);
    let _ = window.show();
    let _ = window.set_focus();
}

pub fn hide<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.hide();
    }
}

// Made on first use, then kept hidden so the next press opens at once.
fn create<R: Runtime>(app: &AppHandle<R>, tab: Option<&str>) -> tauri::Result<tauri::WebviewWindow<R>> {
    let route = match tab {
        Some("write") => "index.html#/launcher/write",
        _ => "index.html#/launcher",
    };
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App(route.into()))
        .title(TITLE)
        .inner_size(WIDTH, HEIGHT)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible_on_all_workspaces(true)
        .visible(false)
        .focused(true)
        .build()?;
    let had_focus = app.state::<Focus>().0.clone();
    let handle = app.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Focused(true) => had_focus.store(true, Ordering::SeqCst),
        WindowEvent::Focused(false) if had_focus.swap(false, Ordering::SeqCst) => hide(&handle),
        // Closed by the window manager: kept for the next press.
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            hide(&handle);
        }
        _ => {}
    });
    Ok(window)
}

// Centred on the monitor under the pointer. A compositor that places
// windows itself (Hyprland) ignores this; its window rules centre it.
fn centre<R: Runtime>(app: &AppHandle<R>, window: &tauri::WebviewWindow<R>) {
    let Ok(cursor) = app.cursor_position() else { return };
    let Ok(Some(monitor)) = app.monitor_from_point(cursor.x, cursor.y) else { return };
    let scale = monitor.scale_factor();
    let size = PhysicalSize::new((WIDTH * scale) as u32, (HEIGHT * scale) as u32);
    let at = centred(*monitor.position(), *monitor.size(), size);
    let _ = window.set_position(at);
}

fn centred(at: PhysicalPosition<i32>, area: PhysicalSize<u32>, size: PhysicalSize<u32>) -> PhysicalPosition<i32> {
    let offset = |area: u32, size: u32| (area.saturating_sub(size) / 2) as i32;
    PhysicalPosition::new(at.x + offset(area.width, size.width), at.y + offset(area.height, size.height))
}

#[tauri::command]
pub fn launcher_hide<R: Runtime>(app: AppHandle<R>) {
    hide(&app);
}

// What the launcher picked, for the main window to open: its shape is the
// main window's to check (launcher.tsx), so it passes through as it is.
#[tauri::command]
pub fn launcher_open<R: Runtime>(app: AppHandle<R>, target: serde_json::Value) {
    hide(&app);
    crate::tray::show_main(&app);
    let _ = app.emit_to("main", "launcher-open", target);
}

// The clipboard's text only when it is one web link, so the webview never
// reads anything else that was copied.
#[tauri::command]
pub fn launcher_clipboard_url<R: Runtime>(app: AppHandle<R>) -> Option<String> {
    clipboard_url(&app.clipboard().read_text().ok()?)
}

fn clipboard_url(text: &str) -> Option<String> {
    let text = text.trim();
    if text.len() > MAX_URL || text.chars().any(char::is_whitespace) {
        return None;
    }
    let url = tauri::Url::parse(text).ok()?;
    (matches!(url.scheme(), "http" | "https") && url.host_str().is_some()).then(|| text.to_string())
}

// The key the launcher has, or the way to bind one where the app can't.
#[derive(serde::Serialize)]
pub struct LauncherKey {
    // "global": the app holds `keys`; "command": the desktop binds a key to
    // `aquamarine --launcher`.
    mode: &'static str,
    keys: Option<String>,
    // Why `keys` was not taken when the app started.
    error: Option<String>,
}

// The key held, and why the saved key could not be taken at start.
#[derive(Default)]
struct KeyState {
    held: Mutex<Option<Shortcut>>,
    error: Mutex<Option<String>>,
}

fn set_start_error<R: Runtime>(app: &AppHandle<R>, error: Option<String>) {
    if let Ok(mut held) = app.state::<KeyState>().error.lock() {
        *held = error;
    }
}

fn key_file<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join(KEY_FILE))
}

// None when never set; an empty string when turned off.
fn saved_key<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    std::fs::read_to_string(key_file(app)?).ok().map(|s| s.trim().to_string())
}

fn register_key<R: Runtime>(app: &AppHandle<R>, keys: &str) -> Result<(), String> {
    let next = if keys.is_empty() {
        None
    } else {
        Some(Shortcut::from_str(keys).map_err(|_| format!("“{keys}” isn't a key the app can use"))?)
    };
    let shortcuts = app.global_shortcut();
    let state = app.state::<KeyState>();
    let mut held = state.held.lock().map_err(|e| e.to_string())?;
    swap_key(
        &mut held,
        next,
        |old| {
            let _ = shortcuts.unregister(*old);
        },
        |shortcut| {
            shortcuts
                .on_shortcut(*shortcut, |app, _, event| {
                    if event.state == ShortcutState::Pressed {
                        toggle(app);
                    }
                })
                .map_err(|_| format!("{keys} is taken by another app"))
        },
    )
}

// Replaces the held key with `next`. When `next` can't be registered, the
// held key is registered again, so a refused key leaves the old one working.
fn swap_key<K, E>(
    held: &mut Option<K>,
    next: Option<K>,
    unregister: impl Fn(&K),
    register: impl Fn(&K) -> Result<(), E>,
) -> Result<(), E> {
    let old = held.take();
    if let Some(old) = &old {
        unregister(old);
    }
    let Some(next) = next else { return Ok(()) };
    match register(&next) {
        Ok(()) => {
            *held = Some(next);
            Ok(())
        }
        Err(e) => {
            *held = old.filter(|old| register(old).is_ok());
            Err(e)
        }
    }
}

// `keys` None reads the key; Some sets it, and an empty string turns it off.
#[tauri::command]
pub fn launcher_key<R: Runtime>(app: AppHandle<R>, keys: Option<String>) -> Result<LauncherKey, String> {
    if wayland() {
        return Ok(LauncherKey { mode: "command", keys: None, error: None });
    }
    if let Some(keys) = keys {
        let keys = keys.trim().to_string();
        register_key(&app, &keys)?;
        set_start_error(&app, None);
        let file = key_file(&app).ok_or("the app's data folder is unknown")?;
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        std::fs::write(file, &keys).map_err(|e| e.to_string())?;
    }
    let keys = saved_key(&app).unwrap_or_else(|| DEFAULT_KEY.to_string());
    let error = app.state::<KeyState>().error.lock().ok().and_then(|e| e.clone());
    Ok(LauncherKey { mode: "global", keys: (!keys.is_empty()).then_some(keys), error })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn a_second_start_opens_the_launcher_only_when_asked_to() {
        assert_eq!(second_launch(&args(&["aquamarine", "--launcher"])), Launch::Launcher);
        assert_eq!(second_launch(&args(&["aquamarine", "--hidden", "--launcher"])), Launch::Launcher);
        assert_eq!(second_launch(&args(&["aquamarine"])), Launch::ShowMain);
        assert_eq!(second_launch(&args(&["aquamarine", "--hidden"])), Launch::ShowMain);
        assert_eq!(second_launch(&args(&["--launcher"])), Launch::ShowMain, "the program's own path is not an argument");
        assert_eq!(second_launch(&[]), Launch::ShowMain);
    }

    #[test]
    fn only_one_web_link_counts_as_a_link_in_the_clipboard() {
        let cases = [
            ("https://example.com/a?b=1", Some("https://example.com/a?b=1")),
            ("  http://example.com\n", Some("http://example.com")),
            ("example.com", None),
            ("ftp://example.com/file", None),
            ("file:///etc/passwd", None),
            ("javascript:alert(1)", None),
            ("https://example.com and more", None),
            ("https://a.com\nhttps://b.com", None),
            ("", None),
        ];
        for (text, want) in cases {
            assert_eq!(clipboard_url(text).as_deref(), want, "{text:?}");
        }
        assert_eq!(clipboard_url(&format!("https://example.com/{}", "a".repeat(MAX_URL))), None);
    }

    #[test]
    fn a_key_that_is_refused_leaves_the_old_key_working() {
        use std::cell::RefCell;
        let registered = RefCell::new(vec!["Alt+Space"]);
        let unregister = |k: &&'static str| registered.borrow_mut().retain(|r| r != k);
        let register = |k: &&'static str| -> Result<(), String> {
            if *k == "Ctrl+Q" {
                return Err(format!("{k} is taken by another app"));
            }
            registered.borrow_mut().push(*k);
            Ok(())
        };
        let mut held = Some("Alt+Space");

        assert!(swap_key(&mut held, Some("Ctrl+Q"), unregister, register).is_err());
        assert_eq!(held, Some("Alt+Space"));
        assert_eq!(*registered.borrow(), ["Alt+Space"]);

        assert!(swap_key(&mut held, Some("Super+K"), unregister, register).is_ok());
        assert_eq!(held, Some("Super+K"));
        assert_eq!(*registered.borrow(), ["Super+K"]);

        // Turned off, then refused: nothing was held, so nothing comes back.
        assert!(swap_key(&mut held, None, unregister, register).is_ok());
        assert!(swap_key(&mut held, Some("Ctrl+Q"), unregister, register).is_err());
        assert_eq!(held, None);
        assert!(registered.borrow().is_empty());
    }

    #[test]
    fn the_launcher_is_centred_on_its_monitor_and_kept_on_it_when_larger() {
        let size = PhysicalSize::new(640, 420);
        assert_eq!(centred(PhysicalPosition::new(0, 0), PhysicalSize::new(1920, 1080), size), PhysicalPosition::new(640, 330));
        assert_eq!(centred(PhysicalPosition::new(1920, -200), PhysicalSize::new(2560, 1440), size), PhysicalPosition::new(2880, 310));
        assert_eq!(centred(PhysicalPosition::new(100, 50), PhysicalSize::new(600, 400), size), PhysicalPosition::new(100, 50));
    }
}
