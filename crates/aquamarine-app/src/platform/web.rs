//! The web build (wasm32-unknown-unknown). The browser gives a wasm module
//! no threads, file system or processes, so most of this answers "not
//! available on the web" until the web implementations replace it
//! (docs/web-build-plan.md, units W5 to W7).

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::PathBuf;
use std::rc::Rc;
use std::time::Duration;

use aquamarine_core::store::{Request, Response, StorageError, Unreachable};
use aquamarine_kit::shortcuts::Os;
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::JsFuture;
pub use wasm_bindgen_futures::spawn_local;
use web_sys::IdbDatabase;
use zeroize::Zeroizing;

use super::indexed_db;
use super::write_queue::{Write, WriteQueue};
use crate::api::{Backend, HttpRequest, Reply, TIMEOUT};
use crate::browser::Browser;
use crate::picker::{Picked, PickedFile, Picker, has_extension};
use crate::route::Route;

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

    fn get(&self, url: &str) -> Reply {
        let http = HttpRequest::get(url);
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

/// The page's own browser. Pages open after an `await`, which has lost the
/// click's user activation, so a new tab may be blocked as a popup; the
/// sign-in pages load in this tab instead.
pub struct WebBrowser;

impl Browser for WebBrowser {
    fn open(&self, url: &str) -> Result<(), String> {
        let window = web_sys::window().ok_or_else(|| NOT_ON_WEB.to_string())?;
        match window.open_with_url_and_target_and_features(url, "_blank", "noopener") {
            Ok(_) => Ok(()),
            Err(_) => Err("The browser did not open the page.".to_string()),
        }
    }

    fn sign_in(&self, url: &str) -> Result<(), String> {
        go_to(url)
    }
}

fn go_to(url: &str) -> Result<(), String> {
    web_sys::window()
        .ok_or_else(|| NOT_ON_WEB.to_string())?
        .location()
        .assign(url)
        .map_err(|_| "The browser did not open the page.".to_string())
}

/// The server's browser session, after its address: `DELETE` signs the
/// browser out, `/new` is the sign-in page.
const BROWSER_SESSION_PATH: &str = "/session";

/// Leaves the app for the sign-in page of `server`, after it ended this
/// page's session. The server sends the browser back to this page's
/// address after sign-in.
pub(crate) fn leave_for_sign_in(server: &str) {
    let back = pathname()
        .map(|path| format!("?return_to={}", js_sys::encode_uri_component(&path)))
        .unwrap_or_default();
    if let Err(e) = go_to(&format!("{server}{BROWSER_SESSION_PATH}/new{back}")) {
        web_sys::console::error_1(&e.into());
    }
}

/// Signs the browser out on `server`, which ends the cookie the page was
/// loaded with and shows the sign-in page. A form, because a navigation
/// cannot send `DELETE`; the server's CSRF token is read from the page's
/// `csrf-token` meta tag when it has one.
pub(crate) fn leave_for_sign_out(server: &str) {
    if let Err(e) = submit_sign_out(server) {
        web_sys::console::error_1(&e);
        leave_for_sign_in(server);
    }
}

fn submit_sign_out(server: &str) -> Result<(), JsValue> {
    let document = web_sys::window()
        .and_then(|w| w.document())
        .ok_or(JsValue::NULL)?;
    let form: web_sys::HtmlFormElement = document.create_element("form")?.dyn_into()?;
    form.set_method("post");
    form.set_action(&format!("{server}{BROWSER_SESSION_PATH}"));
    let field = |name: &str, value: &str| -> Result<(), JsValue> {
        let input: web_sys::HtmlInputElement = document.create_element("input")?.dyn_into()?;
        input.set_type("hidden");
        input.set_name(name);
        input.set_value(value);
        form.append_child(&input)?;
        Ok(())
    };
    field("_method", "delete")?;
    let csrf = document
        .query_selector("meta[name=csrf-token]")?
        .and_then(|meta| meta.get_attribute("content"));
    if let Some(token) = csrf {
        field("authenticity_token", &token)?;
    }
    document.body().ok_or(JsValue::NULL)?.append_child(&form)?;
    form.submit()
}

/// The address bar and the back and forward buttons follow the shown
/// route: the page is served at `/<account>/app/<route>`.
pub(crate) struct History {
    /// `/<account>/app`; `None` when the page is served elsewhere, which
    /// leaves the address alone.
    base: Option<String>,
    /// The next route shown replaces the address instead of adding an
    /// entry: the first one, and those the back and forward buttons chose.
    replace: Rc<Cell<bool>>,
}

impl History {
    pub(crate) fn new() -> History {
        let base = pathname()
            .as_deref()
            .and_then(crate::route::split_app_path)
            .map(|(base, _)| base.to_string());
        History {
            base,
            replace: Rc::new(Cell::new(true)),
        }
    }

    /// The route in the address the page was opened at, `None` when it
    /// names none.
    pub(crate) fn start(&self) -> Option<Route> {
        let pathname = pathname()?;
        let (_, path) = crate::route::split_app_path(&pathname)?;
        (!path.is_empty()).then(|| Route::parse(path))
    }

    /// `route` is shown: the address says so.
    pub(crate) fn shown(&self, route: &Route) {
        let Some(base) = &self.base else { return };
        let replace = self.replace.replace(false);
        let url = format!("{base}/{}", route.path());
        if pathname().as_deref() == Some(url.as_str()) {
            return;
        }
        let Some(history) = web_sys::window().and_then(|w| w.history().ok()) else {
            return;
        };
        let _ = if replace {
            history.replace_state_with_url(&JsValue::NULL, "", Some(&url))
        } else {
            history.push_state_with_url(&JsValue::NULL, "", Some(&url))
        };
    }

    /// Calls `show` with the route the back or forward button went to.
    pub(crate) fn listen(&self, show: impl Fn(Route) + 'static) {
        let (Some(window), Some(_)) = (web_sys::window(), &self.base) else {
            return;
        };
        let replace = self.replace.clone();
        let on_pop = Closure::<dyn FnMut()>::new(move || {
            let Some(pathname) = pathname() else { return };
            let Some((_, path)) = crate::route::split_app_path(&pathname) else {
                return;
            };
            replace.set(true);
            show(Route::parse(path));
            replace.set(false);
        });
        let _ =
            window.add_event_listener_with_callback("popstate", on_pop.as_ref().unchecked_ref());
        on_pop.forget();
    }
}

fn pathname() -> Option<String> {
    web_sys::window()?.location().pathname().ok()
}

/// The browser's file dialog, through a hidden `<input type=file>`, and
/// saving as a download. Browser dialogs take no title, and there is no
/// folder to choose.
pub struct WebPicker;

impl Picker for WebPicker {
    fn files(&self, _title: &str, extensions: &[&str]) -> Picked<Result<Vec<PickedFile>, String>> {
        // Opened before the first poll, while the click still counts as
        // user activation; the browser ignores the input's click otherwise.
        let chosen = FileInput::open(extensions);
        let extensions: Vec<String> = extensions.iter().map(|e| e.to_string()).collect();
        Box::pin(async move {
            let chosen =
                chosen.map_err(|_| "The browser did not open its file dialog.".to_string())?;
            let Ok(Some(list)) = chosen.await else {
                return Ok(Vec::new());
            };
            let files: Vec<web_sys::File> =
                (0..list.length()).filter_map(|i| list.get(i)).collect();
            let allowed = |file: &web_sys::File| {
                extensions.is_empty()
                    || extensions
                        .iter()
                        .any(|ext| has_extension(&file.name(), ext))
            };
            if !files.is_empty() && !files.iter().any(allowed) {
                let names: Vec<String> = extensions.iter().map(|e| format!(".{e}")).collect();
                return Err(format!("Choose {} files.", names.join(" or ")));
            }
            let mut picked = Vec::new();
            for file in files.into_iter().filter(allowed) {
                let name = file.name();
                let read = JsFuture::from(file.array_buffer()).await;
                let Ok(buffer) = read else {
                    return Err(format!("Could not read {name}."));
                };
                picked.push(PickedFile {
                    mime: file.type_(),
                    bytes: js_sys::Uint8Array::new(&buffer).to_vec(),
                    name,
                });
            }
            Ok(picked)
        })
    }

    fn folder(&self, _title: &str) -> Picked<Option<PathBuf>> {
        Box::pin(async { None })
    }

    fn save_bytes(
        &self,
        _title: &str,
        name: &str,
        bytes: Vec<u8>,
    ) -> Picked<Result<Option<String>, String>> {
        let saved = download(name, &bytes)
            .map(|()| Some(name.to_string()))
            .map_err(|_| "The browser did not save the file.".to_string());
        Box::pin(async move { saved })
    }
}

/// How long after the page gets focus back an unanswered dialog counts as
/// cancelled. Some browsers fire `change` a little after `focus`.
const DIALOG_SETTLE: i32 = 1000;

/// A hidden `<input type=file>` in the page while its dialog is open. It
/// answers the chosen files, or `None` when the dialog was cancelled.
/// Browsers without the `cancel` event are covered by the page getting
/// focus back with no `change`.
struct FileInput {
    input: web_sys::HtmlInputElement,
    window: web_sys::Window,
    answer: Option<futures_channel::oneshot::Sender<Option<web_sys::FileList>>>,
    listeners: Vec<(&'static str, Closure<dyn FnMut()>)>,
    on_focus: Option<Closure<dyn FnMut()>>,
    settle: Option<(i32, Closure<dyn FnMut()>)>,
}

impl FileInput {
    fn open(
        extensions: &[&str],
    ) -> Result<futures_channel::oneshot::Receiver<Option<web_sys::FileList>>, JsValue> {
        let window = web_sys::window().ok_or(JsValue::NULL)?;
        let document = window.document().ok_or(JsValue::NULL)?;
        let input: web_sys::HtmlInputElement = document.create_element("input")?.dyn_into()?;
        input.set_type("file");
        input.set_multiple(true);
        let accept: Vec<String> = extensions.iter().map(|e| format!(".{e}")).collect();
        input.set_accept(&accept.join(","));
        input.set_hidden(true);
        document.body().ok_or(JsValue::NULL)?.append_child(&input)?;

        let (tx, rx) = futures_channel::oneshot::channel();
        let state = Rc::new(RefCell::new(FileInput {
            input: input.clone(),
            window: window.clone(),
            answer: Some(tx),
            listeners: Vec::new(),
            on_focus: None,
            settle: None,
        }));
        let on_change = {
            let state = state.clone();
            Closure::<dyn FnMut()>::new(move || {
                let files = state
                    .borrow()
                    .input
                    .files()
                    .filter(|list| list.length() > 0);
                FileInput::finish(&state, files);
            })
        };
        let on_cancel = {
            let state = state.clone();
            Closure::<dyn FnMut()>::new(move || FileInput::finish(&state, None))
        };
        let on_focus = {
            let state = state.clone();
            Closure::<dyn FnMut()>::new(move || FileInput::settle_soon(&state))
        };
        for (event, listener) in [("change", on_change), ("cancel", on_cancel)] {
            input.add_event_listener_with_callback(event, listener.as_ref().unchecked_ref())?;
            state.borrow_mut().listeners.push((event, listener));
        }
        window.add_event_listener_with_callback("focus", on_focus.as_ref().unchecked_ref())?;
        state.borrow_mut().on_focus = Some(on_focus);
        input.click();
        Ok(rx)
    }

    /// The page has focus again: the dialog closed. Waits for a late
    /// `change` before calling it cancelled.
    fn settle_soon(state: &Rc<RefCell<FileInput>>) {
        if state.borrow().settle.is_some() {
            return;
        }
        let on_settle = {
            let state = state.clone();
            Closure::<dyn FnMut()>::new(move || FileInput::finish(&state, None))
        };
        let window = state.borrow().window.clone();
        let timer = window.set_timeout_with_callback_and_timeout_and_arguments_0(
            on_settle.as_ref().unchecked_ref(),
            DIALOG_SETTLE,
        );
        match timer {
            Ok(timer) => state.borrow_mut().settle = Some((timer, on_settle)),
            Err(_) => FileInput::finish(state, None),
        }
    }

    /// Answers once, then takes the input out of the page and drops the
    /// listeners, which also ends the `Rc` cycle through them.
    fn finish(state: &Rc<RefCell<FileInput>>, files: Option<web_sys::FileList>) {
        let mut s = state.borrow_mut();
        let Some(answer) = s.answer.take() else {
            return;
        };
        let _ = answer.send(files);
        for (event, listener) in &s.listeners {
            let _ = s
                .input
                .remove_event_listener_with_callback(event, listener.as_ref().unchecked_ref());
        }
        if let Some(on_focus) = &s.on_focus {
            let _ = s
                .window
                .remove_event_listener_with_callback("focus", on_focus.as_ref().unchecked_ref());
        }
        if let Some((timer, _)) = &s.settle {
            s.window.clear_timeout_with_handle(*timer);
        }
        s.input.remove();
        // One of these closures is running now; they are dropped after it
        // returns.
        let closures = (
            std::mem::take(&mut s.listeners),
            s.on_focus.take(),
            s.settle.take(),
        );
        spawn_local(async move { drop(closures) });
    }
}

/// How long a download's blob URL stays valid. Revoking it at once can
/// stop the download in some browsers before it starts reading.
const DOWNLOAD_URL_LIFETIME: Duration = Duration::from_secs(60);

/// Saves `bytes` as the file `name` through the browser's downloads: a
/// blob URL and a click on an `<a download>`.
fn download(name: &str, bytes: &[u8]) -> Result<(), JsValue> {
    let document = web_sys::window()
        .and_then(|w| w.document())
        .ok_or(JsValue::NULL)?;
    let parts = js_sys::Array::of1(&js_sys::Uint8Array::from(bytes));
    let blob = web_sys::Blob::new_with_u8_array_sequence(&parts)?;
    let url = web_sys::Url::create_object_url_with_blob(&blob)?;
    let anchor: web_sys::HtmlAnchorElement = document.create_element("a")?.dyn_into()?;
    anchor.set_href(&url);
    anchor.set_download(name);
    anchor.set_hidden(true);
    let appended = document
        .body()
        .ok_or(JsValue::NULL)
        .and_then(|body| body.append_child(&anchor));
    if appended.is_ok() {
        anchor.click();
        anchor.remove();
    }
    spawn_local(async move {
        sleep(DOWNLOAD_URL_LIFETIME).await;
        let _ = web_sys::Url::revoke_object_url(&url);
    });
    appended.map(|_| ())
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

type Reporter = Box<dyn Fn(String)>;

struct FilesInner {
    values: RefCell<HashMap<String, String>>,
    /// `None` when nothing is written back.
    db: Option<IdbDatabase>,
    queue: RefCell<WriteQueue>,
    report: RefCell<Option<Reporter>>,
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
        let files = Files::new(Some(db), values.into_iter().collect());
        files.write_when_hidden();
        files
    }

    /// Writes everything queued as soon as the page is hidden or closed:
    /// the browser may end the page before the queued flush gets a turn.
    fn write_when_hidden(&self) {
        let Some(window) = web_sys::window() else {
            return;
        };
        let write = {
            let weak = Rc::downgrade(&self.inner);
            move || {
                if let Some(inner) = weak.upgrade() {
                    Files { inner }.write_now();
                }
            }
        };
        let on_pagehide = Closure::<dyn FnMut()>::new(write.clone());
        let _ = window
            .add_event_listener_with_callback("pagehide", on_pagehide.as_ref().unchecked_ref());
        on_pagehide.forget();
        let Some(document) = window.document() else {
            return;
        };
        let on_visibility = {
            let document = document.clone();
            Closure::<dyn FnMut()>::new(move || {
                if document.hidden() {
                    write();
                }
            })
        };
        let _ = document.add_event_listener_with_callback(
            "visibilitychange",
            on_visibility.as_ref().unchecked_ref(),
        );
        on_visibility.forget();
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
            spawn_local(self.clone().flush(None));
        }
    }

    /// Writes the queued batches one after another, first waiting `wait`.
    async fn flush(self, mut wait: Option<Duration>) {
        let Some(db) = self.inner.db.clone() else {
            return;
        };
        loop {
            if let Some(wait) = wait.take() {
                sleep(wait).await;
            }
            let batch = self.inner.queue.borrow_mut().next_batch();
            let Some(batch) = batch else { break };
            let result = indexed_db::write_files(&db, &batch).await;
            wait = self.settled(batch, result);
        }
    }

    /// Starts a transaction with every queued write before returning.
    fn write_now(&self) {
        let Some(db) = &self.inner.db else { return };
        let batch = self.inner.queue.borrow_mut().take_all();
        if batch.is_empty() {
            return;
        }
        let written = indexed_db::write_files(db, &batch);
        let files = self.clone();
        spawn_local(async move {
            let retry = files.settled(batch, written.await);
            if let Some(wait) = retry
                && files.inner.queue.borrow_mut().claim()
            {
                files.flush(Some(wait)).await;
            }
        });
    }

    /// Records how `batch` ended; after a failure, how long to wait before
    /// writing it again.
    fn settled(&self, batch: Vec<Write>, result: Result<(), String>) -> Option<Duration> {
        let mut queue = self.inner.queue.borrow_mut();
        let Err(e) = result else {
            queue.written(&batch);
            return None;
        };
        let retry = queue.failed(batch);
        drop(queue);
        if retry.first {
            self.report(format!(
                "This browser did not save your latest changes ({e})."
            ));
        }
        Some(retry.after)
    }
}

/// Settles after `duration`, on the browser's timer.
async fn sleep(duration: Duration) {
    let promise = js_sys::Promise::new(&mut |resolve, _| {
        let set = web_sys::window().map(|w| {
            w.set_timeout_with_callback_and_timeout_and_arguments_0(
                &resolve,
                duration.as_millis() as i32,
            )
        });
        if !matches!(set, Some(Ok(_))) {
            let _ = resolve.call0(&JsValue::NULL);
        }
    });
    let _ = JsFuture::from(promise).await;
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
/// write to a local folder. Settings and onboarding do not offer one.
pub(crate) mod workspace_folder {
    use std::path::{Path, PathBuf};
    use std::rc::Rc;

    use super::NOT_ON_WEB;
    use crate::storage::Files;
    use crate::{AppStore, AppWindow};

    pub(crate) struct WorkspaceFolder;

    impl WorkspaceFolder {
        pub(crate) fn new(_files: Files, _window: slint::Weak<AppWindow>) -> Rc<WorkspaceFolder> {
            Rc::new(WorkspaceFolder)
        }

        pub(crate) fn set_after(&self, _after: Rc<dyn Fn()>) {}

        pub(crate) fn path(&self, _account: &str) -> Option<PathBuf> {
            None
        }

        pub(crate) fn new_folder(
            self: &Rc<Self>,
            _store: &Rc<AppStore>,
            _parent: &Path,
        ) -> Result<(), String> {
            Err(NOT_ON_WEB.to_string())
        }

        pub(crate) fn choose(
            self: &Rc<Self>,
            _store: &Rc<AppStore>,
            _path: &Path,
        ) -> Result<(), String> {
            Err(NOT_ON_WEB.to_string())
        }

        pub(crate) fn stop(&self, _store: &Rc<AppStore>) -> Result<(), String> {
            Ok(())
        }

        pub(crate) fn schedule(self: &Rc<Self>, _store: &Rc<AppStore>) {}

        pub(crate) fn start(self: Rc<Self>, _store: Rc<AppStore>) {}

        pub(crate) fn show(&self, _store: &AppStore) {}
    }
}

/// Extensions run in QuickJS, which does not build for wasm32. On the web
/// none run until they get a browser Worker runtime.
pub(crate) mod extensions {
    use std::path::PathBuf;
    use std::rc::Rc;

    use aquamarine_kit::IconName;

    use crate::route::Route;
    use crate::{AppState, AppWindow, TileSize};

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
        _tile: TileSize,
    ) -> Result<Option<i32>, &'static str> {
        Err("Extensions are not available on the web.")
    }

    pub(crate) fn keep(_state: &AppState, _panes: &[u64]) {}

    pub(crate) fn redraw(_state: &AppState) {}

    pub(crate) fn navigated(_state: &AppState, _route: &Route) {}

    pub(crate) fn views(_state: &AppState) -> Vec<(String, String, IconName)> {
        Vec::new()
    }

    pub(crate) fn commands(_state: &AppState) -> Vec<(String, String, String)> {
        Vec::new()
    }

    pub(crate) fn run_command(_state: &Rc<AppState>, _id: &str, _command: &str) {}

    /// `None`: the ext screen says extensions are not available.
    pub(crate) fn app() -> Option<Rc<AppState>> {
        None
    }

    pub(crate) fn open_view(_state: &AppState, _rest: &str) -> u64 {
        0
    }

    pub(crate) fn close_view(_state: &AppState, _serial: u64) {}

    pub(crate) fn view_sized(_state: &AppState, _tile: TileSize) {}

    pub(crate) fn sign_out(_state: &AppState) -> impl Future<Output = ()> + 'static {
        async {}
    }
}
