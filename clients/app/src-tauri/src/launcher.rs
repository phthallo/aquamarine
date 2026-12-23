// The launcher: a small window with search and the write box that a key,
// the tray, `aquamarine --launcher` or `aquamarine --capture` (straight in the
// write box) opens over whatever is on screen. It runs the app's own files in
// a second webview, which shares the main window's storage (one web context
// per data folder), and opens what is picked in the main window.
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Listener, Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const LABEL: &str = "launcher";
// Window rules in a tiling compositor match this title.
const TITLE: &str = "Aquamarine launcher";
const WIDTH: f64 = 640.0;
const HEIGHT: f64 = 420.0;
// Longer text in the clipboard is not taken for a link.
const MAX_URL: usize = 2048;

// The ways to open the launcher that have an argument and a key of their own.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Entry {
    Launcher,
    Capture,
}

impl Entry {
    const ALL: [Entry; 2] = [Entry::Launcher, Entry::Capture];

    fn arg(self) -> &'static str {
        match self {
            Entry::Launcher => "--launcher",
            Entry::Capture => "--capture",
        }
    }

    // The file its key is saved in.
    fn key_file(self) -> &'static str {
        match self {
            Entry::Launcher => "launcher_key",
            Entry::Capture => "capture_key",
        }
    }

    // Empty is no key.
    fn default_key(self) -> &'static str {
        match self {
            Entry::Launcher => "Alt+Space",
            Entry::Capture => "",
        }
    }

    // As its row in Settings names it.
    fn name(self) -> &'static str {
        match self {
            Entry::Launcher => "Quick search",
            Entry::Capture => "Quick capture",
        }
    }

    fn other(self) -> Entry {
        match self {
            Entry::Launcher => Entry::Capture,
            Entry::Capture => Entry::Launcher,
        }
    }

    fn open<R: Runtime>(self, app: &AppHandle<R>) {
        match self {
            Entry::Launcher => toggle(app),
            Entry::Capture => capture(app),
        }
    }
}

// The entry a start of the app asks for, from its arguments (the first is
// the program). The first one named wins.
fn entry_asked(args: &[String]) -> Option<Entry> {
    args.iter().skip(1).find_map(|a| Entry::ALL.into_iter().find(|e| a == e.arg()))
}

// Opens the launcher when the arguments of a first or second start ask for
// it; false when they don't.
pub fn open_if_asked<R: Runtime>(app: &AppHandle<R>, args: &[String]) -> bool {
    let asked = entry_asked(args);
    if let Some(entry) = asked {
        entry.open(app);
    }
    asked.is_some()
}

// A Wayland compositor gives no app a key for the whole desktop, so the
// person binds one to the entry's command in its settings instead.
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

type Message = (&'static str, Option<&'static str>);

// An event sent before the launcher's page listens is lost, so the last one
// waits until the page says it does.
#[derive(Default)]
struct Page {
    ready: bool,
    waiting: Option<Message>,
}

impl Page {
    // The message to send now, if any.
    fn send(&mut self, message: Message) -> Option<Message> {
        if self.ready {
            return Some(message);
        }
        self.waiting = Some(message);
        None
    }

    fn ready(&mut self) -> Option<Message> {
        self.ready = true;
        self.waiting.take()
    }
}

fn tell<R: Runtime>(app: &AppHandle<R>, next: impl FnOnce(&mut Page) -> Option<Message>) {
    let message = app.state::<Mutex<Page>>().lock().ok().and_then(|mut page| next(&mut page));
    if let Some((event, tab)) = message {
        let _ = app.emit_to(LABEL, event, tab);
    }
}

pub fn init<R: Runtime>(app: &AppHandle<R>) {
    app.manage(Focus::default());
    app.manage(Mutex::new(Page::default()));
    let handle = app.clone();
    app.listen("launcher-ready", move |_| tell(&handle, Page::ready));
    app.manage(KeyState::default());
    if !wayland() {
        for entry in Entry::ALL {
            set_start_error(app, entry, register_key(app, entry, &chosen_key(app, entry)).err());
        }
    }
}

fn visible<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.get_webview_window(LABEL).is_some_and(|w| w.is_visible().unwrap_or(false))
}

fn toggle<R: Runtime>(app: &AppHandle<R>) {
    if visible(app) {
        hide(app);
    } else {
        show(app, None);
    }
}

// Only the open launcher's page knows its tab, so it goes to Write or, when
// it is there, hides itself (launcher.tsx).
fn capture<R: Runtime>(app: &AppHandle<R>) {
    if visible(app) {
        tell(app, |page| page.send(("launcher-capture", None)));
    } else {
        show(app, Some("write"));
    }
}

// `tab` is "search" or "write"; none is the tab the person last picked.
pub fn show<R: Runtime>(app: &AppHandle<R>, tab: Option<&'static str>) {
    let window = match app.get_webview_window(LABEL) {
        Some(window) => {
            tell(app, |page| page.send(("launcher-show", tab)));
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

// The key an entry has, or the way to bind one where the app can't.
#[derive(serde::Serialize)]
pub struct LauncherKey {
    // "global": the app holds `keys`; "command": the desktop binds a key to
    // the entry's command, such as `aquamarine --launcher`.
    mode: &'static str,
    keys: Option<String>,
    // Why `keys` was not taken when the app started.
    error: Option<String>,
}

// The key held, and why the saved key could not be taken at start.
#[derive(Default)]
struct Held {
    key: Mutex<Option<Shortcut>>,
    error: Mutex<Option<String>>,
}

#[derive(Default)]
struct KeyState {
    launcher: Held,
    capture: Held,
}

impl KeyState {
    fn of(&self, entry: Entry) -> &Held {
        match entry {
            Entry::Launcher => &self.launcher,
            Entry::Capture => &self.capture,
        }
    }
}

fn set_start_error<R: Runtime>(app: &AppHandle<R>, entry: Entry, error: Option<String>) {
    if let Ok(mut held) = app.state::<KeyState>().of(entry).error.lock() {
        *held = error;
    }
}

fn key_file<R: Runtime>(app: &AppHandle<R>, entry: Entry) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join(entry.key_file()))
}

// The saved key, or the default when never set; empty when turned off.
fn chosen_key<R: Runtime>(app: &AppHandle<R>, entry: Entry) -> String {
    key_file(app, entry)
        .and_then(|file| std::fs::read_to_string(file).ok())
        .map_or_else(|| entry.default_key().to_string(), |s| s.trim().to_string())
}

// `keys` as a shortcut, none when empty. Refused when it is `taken`, the key
// chosen for the other entry, even while the app couldn't take that one.
fn read_key(keys: &str, other: Entry, taken: &str) -> Result<Option<Shortcut>, String> {
    if keys.is_empty() {
        return Ok(None);
    }
    let next = Shortcut::from_str(keys).map_err(|_| format!("“{keys}” isn't a key the app can use"))?;
    if Shortcut::from_str(taken).is_ok_and(|t| t == next) {
        return Err(format!("{keys} is taken by {}", other.name()));
    }
    Ok(Some(next))
}

fn register_key<R: Runtime>(app: &AppHandle<R>, entry: Entry, keys: &str) -> Result<(), String> {
    let next = read_key(keys, entry.other(), &chosen_key(app, entry.other()))?;
    let shortcuts = app.global_shortcut();
    let state = app.state::<KeyState>();
    let mut held = state.of(entry).key.lock().map_err(|e| e.to_string())?;
    swap_key(
        &mut held,
        next,
        |old| {
            let _ = shortcuts.unregister(*old);
        },
        |shortcut| {
            shortcuts
                .on_shortcut(*shortcut, move |app, _, event| {
                    if event.state == ShortcutState::Pressed {
                        entry.open(app);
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
pub fn launcher_key<R: Runtime>(app: AppHandle<R>, entry: Entry, keys: Option<String>) -> Result<LauncherKey, String> {
    if wayland() {
        return Ok(LauncherKey { mode: "command", keys: None, error: None });
    }
    if let Some(keys) = keys {
        let keys = keys.trim().to_string();
        register_key(&app, entry, &keys)?;
        set_start_error(&app, entry, None);
        let file = key_file(&app, entry).ok_or("the app's data folder is unknown")?;
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        std::fs::write(file, &keys).map_err(|e| e.to_string())?;
    }
    let keys = chosen_key(&app, entry);
    let error = app.state::<KeyState>().of(entry).error.lock().ok().and_then(|e| e.clone());
    Ok(LauncherKey { mode: "global", keys: (!keys.is_empty()).then_some(keys), error })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn a_start_opens_the_launcher_only_when_asked_to() {
        assert_eq!(entry_asked(&args(&["aquamarine", "--launcher"])), Some(Entry::Launcher));
        assert_eq!(entry_asked(&args(&["aquamarine", "--hidden", "--launcher"])), Some(Entry::Launcher));
        assert_eq!(entry_asked(&args(&["aquamarine", "--capture"])), Some(Entry::Capture));
        assert_eq!(entry_asked(&args(&["aquamarine", "--hidden", "--capture"])), Some(Entry::Capture));
        assert_eq!(entry_asked(&args(&["aquamarine", "--capture", "--launcher"])), Some(Entry::Capture));
        assert_eq!(entry_asked(&args(&["aquamarine"])), None);
        assert_eq!(entry_asked(&args(&["aquamarine", "--hidden"])), None);
        assert_eq!(entry_asked(&args(&["--launcher"])), None, "the program's own path is not an argument");
        assert_eq!(entry_asked(&[]), None);
    }

    #[test]
    fn what_is_asked_before_the_page_listens_waits_for_it() {
        let capture = ("launcher-capture", None);
        let mut page = Page::default();
        assert_eq!(page.send(("launcher-show", None)), None);
        assert_eq!(page.send(capture), None);
        assert_eq!(page.ready(), Some(capture), "only the last is sent");
        assert_eq!(page.send(capture), Some(capture));
        assert_eq!(page.ready(), None);
    }

    #[test]
    fn a_key_the_other_entry_has_is_refused_however_it_is_written() {
        let cases = [
            ("Alt+Space", Entry::Launcher, "Alt+Space", Some("Alt+Space is taken by Quick search")),
            ("Shift+Ctrl+K", Entry::Capture, "Ctrl+Shift+K", Some("Shift+Ctrl+K is taken by Quick capture")),
            ("nonsense", Entry::Launcher, "Alt+Space", Some("“nonsense” isn't a key the app can use")),
            ("Alt+C", Entry::Launcher, "Alt+Space", None),
            ("Alt+Space", Entry::Capture, "", None),
            ("", Entry::Launcher, "", None),
        ];
        for (keys, other, taken, refused) in cases {
            assert_eq!(read_key(keys, other, taken).err().as_deref(), refused, "{keys:?} beside {taken:?}");
        }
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
