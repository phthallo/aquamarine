//! The web build (wasm32-unknown-unknown). The browser gives a wasm module
//! no threads, file system or processes, so most of this answers "not
//! available on the web" until the web implementations replace it
//! (docs/web-build-plan.md, units W4 to W7).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use aquamarine_core::store::{Request, Response, StorageError, Unreachable};
use aquamarine_core::workspace_folder::{Folder, FolderError};
use aquamarine_kit::shortcuts::Os;
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::JsFuture;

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

/// Keeps values in memory for this page load. Clones share the values.
#[derive(Clone, Default)]
pub struct Files {
    values: Arc<Mutex<HashMap<String, String>>>,
}

impl Files {
    pub fn get(&self, key: &str) -> Option<String> {
        self.values.lock().unwrap().get(key).cloned()
    }

    pub fn set(&self, key: &str, value: &str) -> Result<(), StorageError> {
        self.values
            .lock()
            .unwrap()
            .insert(key.to_string(), value.to_string());
        Ok(())
    }

    pub fn remove(&self, key: &str) {
        self.values.lock().unwrap().remove(key);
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
