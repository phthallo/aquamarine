//! The Aquamarine desktop app: the window, the gate before a workspace is
//! open (`gate`), and the shell around the screens (`shell`, `screens`).

slint::include_modules!();

mod ai_bar;
pub mod api;
pub mod browser;
mod capture;
mod drops;
#[cfg(not(target_arch = "wasm32"))]
mod extensions;
#[cfg(target_arch = "wasm32")]
use platform::extensions;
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
pub mod platform;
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
#[cfg(not(target_arch = "wasm32"))]
mod workspace_folder;
#[cfg(target_arch = "wasm32")]
use platform::workspace_folder;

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

use crate::api::{Api, Backend};
use crate::browser::Browser;
use crate::keychain::Keychain;
use crate::keys::AppKeys;
use crate::picker::Picker;
use crate::storage::{AppStorage, Files};

pub(crate) use crate::platform::off_thread;

pub type AppStore = Store<AppStorage, Api, AppKeys, SystemClock>;

pub struct SystemClock;

impl Clock for SystemClock {
    fn now_ms(&self) -> i64 {
        platform::now_ms()
    }
}

/// What the app runs against: where it keeps data, how it reaches the
/// server, the keychain, and the browser web addresses open in.
pub struct Config {
    pub data_dir: PathBuf,
    /// Where the store keeps everything but the session.
    pub files: Files,
    pub backend: Rc<dyn Backend>,
    pub keychain: Arc<dyn Keychain>,
    pub browser: Rc<dyn Browser>,
    /// The file and folder dialogs.
    pub picker: Rc<dyn Picker>,
    pub os: Os,
    /// The device key and pins. On desktop they are in `keychain`.
    #[cfg(target_arch = "wasm32")]
    pub secrets: platform::WebSecrets,
}

impl Config {
    /// This device: the system keychain, HTTP, and the data folder of the
    /// app identifier `app.aquamarine.desktop`.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn system() -> Config {
        let data_dir = platform::data_dir()
            .join("app.aquamarine.desktop")
            .join("store");
        Config {
            files: Files::new(&data_dir),
            data_dir,
            backend: Rc::new(platform::Http::new()),
            keychain: Arc::new(platform::SystemKeychain),
            browser: Rc::new(platform::SystemBrowser),
            picker: Rc::new(platform::SystemPicker),
            os: Os::current(),
        }
    }

    /// The web app, signed in with the session the page was served with,
    /// on what `stored` read from the browser. The session is never stored
    /// in the browser: the server issues the token again on every load.
    #[cfg(target_arch = "wasm32")]
    pub fn web(boot: Boot, stored: platform::BrowserStorage) -> Config {
        let keychain = keychain::MemoryKeychain::default();
        if !boot.token.is_empty() {
            let session = serde_json::json!({ "token": boot.token, "account": boot.account });
            let _ = keychain.set(storage::SESSION_SLOT, &session.to_string());
        }
        let files = stored.files;
        if !boot.server.is_empty() {
            let _ = files.set(gate::SERVER_FILE, &gate::saved_server(&boot.server));
        }
        Config {
            data_dir: PathBuf::new(),
            files,
            backend: Rc::new(platform::FetchBackend),
            keychain: Arc::new(keychain),
            browser: Rc::new(platform::WebBrowser),
            picker: Rc::new(platform::Unavailable),
            os: Os::current(),
            secrets: stored.secrets,
        }
    }
}

/// The JSON the server puts in the web app's page, in
/// `<script type="application/json" id="boot">`. No `Debug`: it holds the
/// session token.
#[cfg(target_arch = "wasm32")]
#[derive(Default, serde::Deserialize)]
#[serde(default)]
pub struct Boot {
    /// Scheme and host, no path.
    pub server: String,
    pub token: String,
    /// The workspace the page was opened for.
    pub account: Option<String>,
}

pub struct App {
    pub window: AppWindow,
    // Kept for the window's lifetime; the callbacks hold weak references.
    _state: Rc<AppState>,
}

impl App {
    /// Opens the window and starts reading the session from the keychain.
    pub fn new(config: Config) -> Result<App, slint::PlatformError> {
        let window = AppWindow::new()?;
        aquamarine_kit::text::install(&window);
        fields::install(&window);
        // On desktop a failed write returns its error to the store.
        #[cfg(target_arch = "wasm32")]
        config.files.report_errors_to({
            let weak = window.as_weak();
            move |message| show_keychain_error(&weak, DATA_NOT_SAVED, message)
        });
        let keys = AppKeys::default();
        #[cfg(target_arch = "wasm32")]
        keys.use_browser_secrets(config.secrets);
        let state = Rc::new(AppState {
            window: window.as_weak(),
            files: config.files.clone(),
            backend: config.backend,
            keychain: RefCell::new(config.keychain),
            browser: config.browser,
            picker: config.picker,
            folder: workspace_folder::WorkspaceFolder::new(config.files, window.as_weak()),
            keys,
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
    #[cfg_attr(target_arch = "wasm32", allow(dead_code))]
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
            move |error| show_keychain_error(&weak, SESSION_NOT_KEPT, error.message().to_string()),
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

const SESSION_NOT_KEPT: &str = "This device will ask you to sign in again";
#[cfg(target_arch = "wasm32")]
const DATA_NOT_SAVED: &str = "This browser is not saving your data";

/// The notice that this device did not keep the session or, on the web,
/// the data.
fn show_keychain_error(window: &slint::Weak<AppWindow>, heading: &'static str, message: String) {
    let _ = window.upgrade_in_event_loop(move |window| {
        let shell = window.global::<ShellState>();
        shell.set_keychain_error_heading(heading.into());
        shell.set_keychain_error(message.into());
    });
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
