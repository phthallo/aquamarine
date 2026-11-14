//! The Aquamarine desktop app: the window, the gate before a workspace is
//! open (`gate`), and the shell around the screens (`shell`, `screens`).

slint::include_modules!();

mod ai_bar;
pub mod api;
pub mod browser;
mod capture;
mod drops;
mod extensions;
pub mod fields;
mod gate;
pub mod keychain;
mod keys;
mod look;
pub mod models;
mod notifications;
mod onboarding;
mod palette;
pub mod picker;
mod publish;
pub mod route;
mod screens;
mod shell;
mod sidebar;
pub mod storage;
mod tag_menu;
mod task_editor;
mod task_line;
mod task_views;
mod workspace;
mod workspace_folder;

use std::cell::RefCell;
use std::future::Future;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::Arc;

use aquamarine_core::store::{Clock, Store};
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit::theme::{self, Accent, Density, Panels, Preferences, SchemePreference};
use serde_json::{Map, Value};
use slint::ComponentHandle;

use crate::api::{Api, Backend, Http};
use crate::browser::{Browser, SystemBrowser};
use crate::keychain::{Keychain, SystemKeychain};
use crate::keys::AppKeys;
use crate::picker::{Picker, SystemPicker};
use crate::storage::{AppStorage, Files};

pub type AppStore = Store<AppStorage, Api, AppKeys, SystemClock>;

/// Runs blocking `call` on a thread, so the window stays responsive while
/// it waits. `None` when the thread panicked.
pub(crate) async fn off_thread<R: Send + 'static>(
    call: impl FnOnce() -> R + Send + 'static,
) -> Option<R> {
    let (tx, rx) = futures_channel::oneshot::channel();
    std::thread::spawn(move || {
        let _ = tx.send(call());
    });
    rx.await.ok()
}

pub struct SystemClock;

impl Clock for SystemClock {
    fn now_ms(&self) -> i64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as i64)
    }
}

/// What the app runs against: where it keeps data, how it reaches the
/// server, the keychain, and the browser web addresses open in.
pub struct Config {
    pub data_dir: PathBuf,
    pub backend: Rc<dyn Backend>,
    pub keychain: Arc<dyn Keychain>,
    pub browser: Rc<dyn Browser>,
    /// The file and folder dialogs.
    pub picker: Rc<dyn Picker>,
    pub os: Os,
}

impl Config {
    /// This device: the system keychain, HTTP, and the data folder of the
    /// app identifier `app.aquamarine.desktop`.
    pub fn system() -> Config {
        Config {
            data_dir: data_dir().join("app.aquamarine.desktop").join("store"),
            backend: Rc::new(Http::new()),
            keychain: Arc::new(SystemKeychain),
            browser: Rc::new(SystemBrowser),
            picker: Rc::new(SystemPicker),
            os: Os::current(),
        }
    }
}

fn data_dir() -> PathBuf {
    let env = |name: &str| std::env::var_os(name).map(PathBuf::from);
    let home = env("HOME").unwrap_or_default();
    if cfg!(target_os = "macos") {
        home.join("Library/Application Support")
    } else if cfg!(windows) {
        env("APPDATA").unwrap_or(home)
    } else {
        env("XDG_DATA_HOME").unwrap_or_else(|| home.join(".local/share"))
    }
}

pub struct App {
    pub window: AppWindow,
    // Kept for the window's lifetime; the callbacks hold weak references.
    _state: Rc<AppState>,
}

impl App {
    /// Opens the window and starts reading the session from the keychain.
    pub fn new(config: Config) -> Result<App, slint::PlatformError> {
        // Must match the installed aquamarine.desktop so Wayland and X11 docks
        // show its name and icon. Takes effect only before the window is created.
        slint::set_xdg_app_id("aquamarine")?;
        let window = AppWindow::new()?;
        aquamarine_kit::text::install(&window);
        fields::install(&window);
        let state = Rc::new(AppState {
            window: window.as_weak(),
            files: Files::new(&config.data_dir),
            backend: config.backend,
            keychain: RefCell::new(config.keychain),
            browser: config.browser,
            picker: config.picker,
            folder: workspace_folder::WorkspaceFolder::new(
                Files::new(&config.data_dir),
                window.as_weak(),
            ),
            keys: AppKeys::default(),
            store: RefCell::new(None),
            preferences: RefCell::new(Preferences::default()),
            saved_look: RefCell::default(),
            gate: RefCell::new(gate::Gate::default()),
            shell: shell::Shell::new(config.os),
            onboarding: onboarding::Onboarding::default(),
            extensions: extensions::Extensions::new(config.data_dir.join("extensions")),
        });
        apply_theme(
            &window,
            &state.preferences.borrow(),
            &state.saved_look.borrow(),
        );
        let weak = Rc::downgrade(&state);
        window.on_system_dark_changed(move |_| {
            if let Some(state) = weak.upgrade() {
                state.reapply_theme();
            }
        });
        gate::connect(&state, &window);
        shell::connect(&state, &window);
        extensions::connect(&state, &window);
        workspace::connect(&state, &window);
        task_editor::connect(&state, &window);
        capture::connect(&state, &window);
        tag_menu::connect(&state, &window);
        ai_bar::connect(&state, &window);
        onboarding::connect(&state, &window);
        window.show()?;
        gate::start(&state);
        Ok(App {
            window,
            _state: state,
        })
    }
}

pub(crate) struct AppState {
    window: slint::Weak<AppWindow>,
    files: Files,
    backend: Rc<dyn Backend>,
    keychain: RefCell<Arc<dyn Keychain>>,
    browser: Rc<dyn Browser>,
    picker: Rc<dyn Picker>,
    folder: Rc<workspace_folder::WorkspaceFolder>,
    keys: AppKeys,
    store: RefCell<Option<Rc<AppStore>>>,
    preferences: RefCell<Preferences>,
    /// The saved preferences, for the theme overrides and style.
    saved_look: RefCell<Map<String, Value>>,
    gate: RefCell<gate::Gate>,
    shell: shell::Shell,
    onboarding: onboarding::Onboarding,
    extensions: extensions::Extensions,
}

impl AppState {
    fn api(&self, server: &str) -> Api {
        Api {
            backend: self.backend.clone(),
            server: server.to_string(),
        }
    }

    fn store(&self) -> Option<Rc<AppStore>> {
        self.store.borrow().clone()
    }

    /// A store for `server`, holding `session` as read from the keychain.
    fn open_store(self: &Rc<Self>, server: &str, session: Option<String>) -> Rc<AppStore> {
        let weak = self.window.clone();
        let storage = AppStorage::new(
            self.files.clone(),
            session,
            self.keychain.borrow().clone(),
            move |error| {
                let message = error.message().to_string();
                let _ = weak.upgrade_in_event_loop(move |window| {
                    window
                        .global::<ShellState>()
                        .set_keychain_error(message.into());
                });
            },
        );
        self.keys.use_keychain(self.keychain.borrow().clone());
        let store = Rc::new(Store::new(
            storage,
            self.api(server),
            self.keys.clone(),
            SystemClock,
        ));
        *self.store.borrow_mut() = Some(store.clone());
        store
    }

    /// Applies the workspace's look preferences, read from `GET /me`.
    fn apply_preferences(&self, saved: &Map<String, Value>) {
        *self.preferences.borrow_mut() = preferences(saved);
        *self.saved_look.borrow_mut() = saved.clone();
        self.reapply_theme();
    }

    /// Resolves the theme again, after the system switched light or dark.
    fn reapply_theme(&self) {
        if let Some(window) = self.window.upgrade() {
            apply_theme(
                &window,
                &self.preferences.borrow(),
                &self.saved_look.borrow(),
            );
        }
    }

    fn spawn(&self, future: impl Future<Output = ()> + 'static) {
        if let Err(e) = slint::spawn_local(future) {
            eprintln!("aquamarine: could not start a task: {e}");
        }
    }
}

fn apply_theme(window: &AppWindow, preferences: &Preferences, saved: &Map<String, Value>) {
    let dark = window.get_system_dark();
    let file = look::theme_file(saved, preferences.active_scheme(dark));
    theme::apply(window, &theme::resolve(&file, preferences, dark));
}

/// The kit's preferences from the server's (`theme`, `accent`, `font`,
/// `density`, `panels`); a value the kit does not know keeps the default.
pub(crate) fn preferences(saved: &Map<String, Value>) -> Preferences {
    fn read<T: serde::de::DeserializeOwned>(saved: &Map<String, Value>, key: &str) -> Option<T> {
        serde_json::from_value(saved.get(key)?.clone()).ok()
    }
    let defaults = Preferences::default();
    Preferences {
        scheme: read::<SchemePreference>(saved, "theme").unwrap_or(defaults.scheme),
        accent: read::<Accent>(saved, "accent").unwrap_or(defaults.accent),
        font: read(saved, "font").unwrap_or(defaults.font),
        density: read::<Density>(saved, "density").unwrap_or(defaults.density),
        panels: read::<Panels>(saved, "panels").unwrap_or(defaults.panels),
    }
}
