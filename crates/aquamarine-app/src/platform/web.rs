//! The web build (wasm32-unknown-unknown). The browser gives a wasm module
//! no threads, file system or processes, so most of this answers "not
//! available on the web" until the web implementations replace it
//! (docs/web-build-plan.md, units W5 to W7).

use std::cell::RefCell;
use std::collections::HashMap;
use std::path::PathBuf;
use std::rc::Rc;

use aquamarine_core::store::{Request, Response, StorageError, Unreachable};
use aquamarine_core::workspace_folder::{Folder, FolderError};
use aquamarine_kit::shortcuts::Os;
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::JsFuture;
pub use wasm_bindgen_futures::spawn_local;
use web_sys::IdbDatabase;
use zeroize::Zeroizing;

use super::indexed_db;
use super::write_queue::WriteQueue;
use crate::api::{Backend, HttpRequest, Reply, TIMEOUT};
use crate::browser::Browser;
use crate::picker::{Picked, Picker};

const NOT_ON_WEB: &str = "This is not available on the web.";

/// Runs `call` at once: there are no threads, so a long call holds up the
/// page until it returns.
pub(crate) async fn off_thread<R: Send + 'static>(
    call: impl FnOnce() -> R + Send + 'static,
) -> Option<R> {
    Some(call())
}

/// Milliseconds since the Unix epoch, from the browser's clock.
pub(crate) fn now_ms() -> i64 {
    js_sys::Date::now() as i64
}

/// The browser's IANA time zone, or "UTC".
pub(crate) fn device_timezone() -> String {
    let format = js_sys::Intl::DateTimeFormat::new(&js_sys::Array::new(), &js_sys::Object::new());
    js_sys::Reflect::get(&format.resolved_options(), &"timeZone".into())
        .ok()
        .and_then(|zone| zone.as_string())
        .filter(|zone| !zone.is_empty())
        .unwrap_or_else(|| "UTC".to_string())
}

/// The system the browser runs on, for shortcut keys and their labels.
pub fn device_os() -> Os {
    let Some(navigator) = web_sys::window().map(|w| w.navigator()) else {
        return Os::Linux;
    };
    // `userAgentData` exists only in Chromium; the others have `platform`.
    let platform = js_sys::Reflect::get(&navigator, &"userAgentData".into())
        .ok()
        .filter(|data| data.is_object())
        .and_then(|data| js_sys::Reflect::get(&data, &"platform".into()).ok())
        .and_then(|platform| platform.as_string())
        .filter(|platform| !platform.is_empty())
        .or_else(|| navigator.platform().ok())
        .unwrap_or_default();
    // iPads and iPhones use Command with a hardware keyboard, like a Mac.
    if ["Mac", "iPhone", "iPad", "iPod", "macOS", "iOS"]
        .iter()
        .any(|prefix| platform.starts_with(prefix))
    {
        Os::Mac
    } else if platform.starts_with("Win") {
        Os::Windows
    } else {
        Os::Linux
    }
}

/// HTTP with the browser's `fetch`. The page and the API share an origin,
/// so there is no CORS.
pub struct FetchBackend;

impl Backend for FetchBackend {
    fn send(&self, server: &str, request: Request) -> Reply {
        let http = HttpRequest::new(server, request);
        Box::pin(async move { fetch(http).await.map_err(|_| Unreachable) })
    }
}

async fn fetch(http: HttpRequest) -> Result<Response, JsValue> {
    let window = web_sys::window().ok_or(JsValue::NULL)?;
    let init = web_sys::RequestInit::new();
    init.set_method(http.method);
    let headers = web_sys::Headers::new()?;
    for (name, value) in &http.headers {
        headers.set(name, value)?;
    }
    init.set_headers_headers(&headers);
    init.set_body_opt_str(http.body.as_deref());
    let deadline = Deadline::start(&window)?;
    init.set_signal(Some(&deadline.controller.signal()));
    let response: web_sys::Response =
        JsFuture::from(window.fetch_with_str_and_init(&http.url, &init))
            .await?
            .dyn_into()?;
    let status = response.status();
    let body = JsFuture::from(response.text()?).await?;
    drop(deadline);
    Ok(Response {
        status,
        body: body.as_string().unwrap_or_default(),
    })
}

/// Aborts the request after `TIMEOUT`, or when the reply future is dropped
/// before the body is read. Dropping it also cancels the timer, which must
/// not fire into the freed closure.
struct Deadline {
    window: web_sys::Window,
    controller: web_sys::AbortController,
    timer: i32,
    _abort: Closure<dyn FnMut()>,
}

impl Deadline {
    fn start(window: &web_sys::Window) -> Result<Deadline, JsValue> {
        let controller = web_sys::AbortController::new()?;
        let abort = {
            let controller = controller.clone();
            Closure::<dyn FnMut()>::new(move || controller.abort())
        };
        let timer = window.set_timeout_with_callback_and_timeout_and_arguments_0(
            abort.as_ref().unchecked_ref(),
            TIMEOUT.as_millis() as i32,
        )?;
        Ok(Deadline {
            window: window.clone(),
            controller,
            timer,
            _abort: abort,
        })
    }
}

impl Drop for Deadline {
    fn drop(&mut self) {
        self.window.clear_timeout_with_handle(self.timer);
        self.controller.abort();
    }
}

/// The browser and the file dialogs, before the web build has its own:
/// every dialog is cancelled.
pub struct Unavailable;

impl Browser for Unavailable {
    fn open(&self, _url: &str) -> Result<(), String> {
        Err(NOT_ON_WEB.to_string())
    }
}

impl Picker for Unavailable {
    fn files(&self, _title: &str, _extensions: &[&str]) -> Picked<Vec<PathBuf>> {
        Box::pin(async { Vec::new() })
    }

    fn folder(&self, _title: &str) -> Picked<Option<PathBuf>> {
        Box::pin(async { None })
    }

    fn save(&self, _title: &str, _name: &str) -> Picked<Option<PathBuf>> {
        Box::pin(async { None })
    }
}

/// What the web app keeps in this browser, read before the app opens.
pub struct BrowserStorage {
    pub(crate) files: Files,
    pub(crate) secrets: WebSecrets,
}

impl BrowserStorage {
    /// Opens the IndexedDB database and reads every stored value. When it
    /// cannot be opened or read, the app runs on values held in memory and
    /// says so once it can show messages.
    pub async fn open() -> BrowserStorage {
        let db = match indexed_db::open().await {
            Ok(db) => db,
            Err(e) => {
                return BrowserStorage {
                    files: Files::unsaved(not_saved(&e)),
                    secrets: WebSecrets::unavailable(not_saved(&e)),
                };
            }
        };
        let files = match indexed_db::read_files(&db).await {
            Ok(values) => Files::stored(db.clone(), values),
            // Writing over values that could not be read could lose them.
            Err(e) => Files::unsaved(not_saved(&e)),
        };
        let secrets = match indexed_db::wrap_key(&db).await {
            Ok(key) => WebSecrets {
                store: Ok((db, key)),
            },
            Err(e) => WebSecrets::unavailable(format!(
                "This browser cannot keep this device's keys ({e})."
            )),
        };
        BrowserStorage { files, secrets }
    }
}

fn not_saved(reason: &str) -> String {
    format!(
        "This browser's storage could not be used, so nothing is saved after the page closes ({reason})."
    )
}

/// The store's values: all read from IndexedDB before the app opens,
/// served from memory, and written back in order (`WriteQueue`). Clones
/// share the values.
#[derive(Clone)]
pub struct Files {
    inner: Rc<FilesInner>,
}

struct FilesInner {
    values: RefCell<HashMap<String, String>>,
    /// `None` when nothing is written back.
    db: Option<IdbDatabase>,
    queue: RefCell<WriteQueue>,
    report: RefCell<Option<Box<dyn Fn(String)>>>,
    /// A failure from before `report_errors_to`.
    unreported: RefCell<Option<String>>,
}

impl Files {
    fn new(db: Option<IdbDatabase>, values: HashMap<String, String>) -> Files {
        Files {
            inner: Rc::new(FilesInner {
                values: RefCell::new(values),
                db,
                queue: RefCell::default(),
                report: RefCell::default(),
                unreported: RefCell::default(),
            }),
        }
    }

    fn stored(db: IdbDatabase, values: Vec<(String, String)>) -> Files {
        Files::new(Some(db), values.into_iter().collect())
    }

    fn unsaved(reason: String) -> Files {
        let files = Files::new(None, HashMap::new());
        files.report(reason);
        files
    }

    pub fn get(&self, key: &str) -> Option<String> {
        self.inner.values.borrow().get(key).cloned()
    }

    pub fn set(&self, key: &str, value: &str) -> Result<(), StorageError> {
        self.inner
            .values
            .borrow_mut()
            .insert(key.to_string(), value.to_string());
        self.write_back(key, Some(value.to_string()));
        Ok(())
    }

    pub fn remove(&self, key: &str) {
        self.inner.values.borrow_mut().remove(key);
        self.write_back(key, None);
    }

    /// Where failed writes are reported from now on, starting with any
    /// failure from before.
    pub(crate) fn report_errors_to(&self, report: impl Fn(String) + 'static) {
        if let Some(message) = self.inner.unreported.borrow_mut().take() {
            report(message);
        }
        *self.inner.report.borrow_mut() = Some(Box::new(report));
    }

    fn report(&self, message: String) {
        match &*self.inner.report.borrow() {
            Some(report) => report(message),
            None => *self.inner.unreported.borrow_mut() = Some(message),
        }
    }

    fn write_back(&self, key: &str, value: Option<String>) {
        if self.inner.db.is_none() {
            return;
        }
        if self.inner.queue.borrow_mut().push(key, value) {
            spawn_local(self.clone().flush());
        }
    }

    async fn flush(self) {
        let Some(db) = self.inner.db.clone() else {
            return;
        };
        loop {
            let batch = self.inner.queue.borrow_mut().next_batch();
            let Some(batch) = batch else { break };
            if let Err(e) = indexed_db::write_files(&db, &batch).await {
                self.report(format!(
                    "This browser did not save your latest changes ({e})."
                ));
            }
        }
    }
}

/// The device key and identity pins, sealed in IndexedDB with a key the
/// browser never lets the page read.
#[derive(Clone)]
pub struct WebSecrets {
    store: Result<(IdbDatabase, web_sys::CryptoKey), String>,
}

impl Default for WebSecrets {
    fn default() -> Self {
        WebSecrets::unavailable("This browser's storage is not open yet.".to_string())
    }
}

impl WebSecrets {
    fn unavailable(reason: String) -> WebSecrets {
        WebSecrets { store: Err(reason) }
    }

    pub(crate) async fn read(&self, name: &str) -> Result<Option<Zeroizing<Vec<u8>>>, String> {
        let (db, key) = self.store.as_ref().map_err(Clone::clone)?;
        indexed_db::read_secret(db, key, name).await
    }

    pub(crate) async fn write(&self, name: &str, bytes: &[u8]) -> Result<(), String> {
        let (db, key) = self.store.as_ref().map_err(Clone::clone)?;
        indexed_db::write_secret(db, key, name, bytes).await
    }
}

/// No workspace folder on the web: browsers other than Chromium cannot
/// write to a local folder.
pub(crate) struct DiskFolder {
    #[allow(dead_code)]
    pub root: PathBuf,
}

fn not_on_web<T>() -> Result<T, FolderError> {
    Err(FolderError(NOT_ON_WEB.to_string()))
}

impl Folder for DiskFolder {
    async fn list(&self) -> Result<Vec<String>, FolderError> {
        not_on_web()
    }

    async fn read(&self, _path: &str) -> Result<Option<String>, FolderError> {
        not_on_web()
    }

    async fn write(&self, _path: &str, _text: &str) -> Result<(), FolderError> {
        not_on_web()
    }

    async fn rename(&self, _from: &str, _to: &str) -> Result<(), FolderError> {
        not_on_web()
    }

    async fn remove(&self, _path: &str) -> Result<(), FolderError> {
        not_on_web()
    }
}

/// Extensions run in QuickJS, which does not build for wasm32. On the web
/// none run until they get a browser Worker runtime.
pub(crate) mod extensions {
    use std::path::PathBuf;
    use std::rc::Rc;

    use crate::{AppState, AppWindow};

    pub(crate) const PREFIX: &str = "ext:";

    pub(crate) struct Extensions;

    impl Extensions {
        pub(crate) fn new(_dir: PathBuf) -> Extensions {
            Extensions
        }
    }

    pub(crate) fn connect(_state: &Rc<AppState>, _window: &AppWindow) {}

    pub(crate) fn start(_state: &AppState) {}

    pub(crate) fn stop(_state: &AppState) {}

    pub(crate) fn tray(_state: &AppState) -> Vec<(String, String)> {
        Vec::new()
    }

    pub(crate) fn widget_name(_state: &AppState, _kind: &str) -> Option<String> {
        None
    }

    pub(crate) fn widget_view(
        _state: &AppState,
        _pane: u64,
        _kind: &str,
        _open: Option<&str>,
    ) -> Result<Option<i32>, &'static str> {
        Err("Extensions are not available on the web.")
    }

    pub(crate) fn keep(_state: &AppState, _panes: &[u64]) {}

    pub(crate) fn redraw(_state: &AppState) {}
}
