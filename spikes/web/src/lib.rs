//! Web spike: kit-style components in a Slint wasm build, with per-screen URLs
//! driven through the browser history API from Rust.

#![cfg(target_arch = "wasm32")]

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use slint::{ComponentHandle, Model, SharedString, VecModel};
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;

slint::include_modules!();

/// The production app is served under `/:account/app`; the spike uses `/app`.
const BASE: &str = "/app";
const DIALOG_HASH: &str = "#delete";

#[derive(Clone, Copy, PartialEq, Debug)]
struct Route {
    screen: Screen,
    note: i32,
    dialog: bool,
}

impl Route {
    fn path(self) -> String {
        let mut p = match self.screen {
            Screen::List => format!("{BASE}/"),
            Screen::Note => format!("{BASE}/note/{}", self.note + 1),
            Screen::Settings => format!("{BASE}/settings"),
        };
        if self.dialog {
            p.push_str(DIALOG_HASH);
        }
        p
    }

    fn parse(path: &str, hash: &str) -> Route {
        let rest = path.strip_prefix(BASE).unwrap_or("").trim_matches('/');
        let (screen, note) = match rest.split_once('/') {
            Some(("note", n)) => match n.parse::<i32>() {
                Ok(n) if n >= 1 => (Screen::Note, n - 1),
                _ => (Screen::List, -1),
            },
            _ if rest == "settings" => (Screen::Settings, -1),
            _ => (Screen::List, -1),
        };
        Route { screen, note, dialog: screen == Screen::Note && hash == DIALOG_HASH }
    }
}

/// Wraps `window.history`. Each entry's state is its depth within this app
/// session, so "Back" never leaves the app after a deep link.
struct Router {
    depth: Cell<u32>,
}

impl Router {
    fn history() -> web_sys::History {
        web_sys::window().unwrap().history().unwrap()
    }

    fn current() -> Route {
        let loc = web_sys::window().unwrap().location();
        Route::parse(&loc.pathname().unwrap_or_default(), &loc.hash().unwrap_or_default())
    }

    fn push(&self, r: Route) {
        let d = self.depth.get() + 1;
        self.depth.set(d);
        Self::history().push_state_with_url(&JsValue::from(d), "", Some(&r.path())).unwrap();
    }

    fn replace(&self, r: Route) {
        Self::history()
            .replace_state_with_url(&JsValue::from(self.depth.get()), "", Some(&r.path()))
            .unwrap();
    }

    /// Returns false when there is no in-app entry to go back to.
    fn back(&self) -> bool {
        if self.depth.get() == 0 {
            return false;
        }
        Self::history().back().unwrap();
        true
    }
}

fn apply(ui: &AppWindow, router: &Router, mut r: Route) {
    let count = ui.get_notes().row_count() as i32;
    if r.screen == Screen::Note && !(0..count).contains(&r.note) {
        r = Route { screen: Screen::List, note: -1, dialog: false };
        router.replace(r);
    }
    ui.set_screen(r.screen);
    ui.set_note_index(r.note);
    ui.set_dialog_open(r.dialog);
    ui.set_last_action(format!("route {}", r.path()).into());
}

thread_local! {
    static UI: RefCell<Option<slint::Weak<AppWindow>>> = const { RefCell::new(None) };
}

fn mark(name: &str) {
    if let Some(p) = web_sys::window().and_then(|w| w.performance()) {
        let _ = p.mark(name);
    }
}

#[wasm_bindgen(start)]
pub fn start() {
    mark("wasm-start");
    let ui = AppWindow::new().unwrap();
    mark("ui-created");
    let notes = Rc::new(VecModel::from(
        ["Groceries", "Reading list", "Trip to Lisbon", "Meeting notes", "Ideas"]
            .iter()
            .map(|t| NoteItem { title: (*t).into() })
            .collect::<Vec<_>>(),
    ));
    ui.set_notes(notes.clone().into());

    let router = Rc::new(Router { depth: Cell::new(0) });
    let initial = Router::current();
    let history_depth = Router::history().state().ok().and_then(|s| s.as_f64()).unwrap_or(0.0);
    router.depth.set(history_depth as u32);
    // A deep link to an open dialog opens on the screen underneath it instead.
    let initial = Route { dialog: false, ..initial };
    router.replace(initial);
    apply(&ui, &router, initial);

    {
        let (w, router) = (ui.as_weak(), router.clone());
        let on_pop = Closure::<dyn FnMut(web_sys::PopStateEvent)>::new(move |e: web_sys::PopStateEvent| {
            router.depth.set(e.state().as_f64().unwrap_or(0.0) as u32);
            if let Some(ui) = w.upgrade() {
                apply(&ui, &router, Router::current());
            }
        });
        web_sys::window()
            .unwrap()
            .add_event_listener_with_callback("popstate", on_pop.as_ref().unchecked_ref())
            .unwrap();
        on_pop.forget();
    }

    ui.on_navigate({
        let (w, router) = (ui.as_weak(), router.clone());
        move |screen, note| {
            let ui = w.unwrap();
            let r = Route { screen, note, dialog: false };
            router.push(r);
            apply(&ui, &router, r);
        }
    });

    ui.on_go_back({
        let (w, router) = (ui.as_weak(), router.clone());
        move || {
            if !router.back() {
                let ui = w.unwrap();
                let r = Route { screen: Screen::List, note: -1, dialog: false };
                router.replace(r);
                apply(&ui, &router, r);
            }
        }
    });

    ui.on_add_note({
        let (w, notes) = (ui.as_weak(), notes.clone());
        move |title| {
            let ui = w.unwrap();
            let t = title.trim();
            if t.is_empty() {
                return;
            }
            notes.push(NoteItem { title: t.into() });
            ui.set_draft(SharedString::new());
            ui.set_last_action(format!("added {t}").into());
        }
    });

    ui.on_rename_note({
        let notes = notes.clone();
        move |i, title| {
            if (0..notes.row_count() as i32).contains(&i) {
                notes.set_row_data(i as usize, NoteItem { title });
            }
        }
    });

    ui.on_request_delete({
        let (w, router) = (ui.as_weak(), router.clone());
        move || {
            let ui = w.unwrap();
            let r = Route { screen: Screen::Note, note: ui.get_note_index(), dialog: true };
            router.push(r);
            apply(&ui, &router, r);
        }
    });

    ui.on_dialog_cancelled({
        let router = router.clone();
        move || {
            router.back();
        }
    });

    ui.on_delete_confirmed({
        let (w, router, notes) = (ui.as_weak(), router.clone(), notes.clone());
        move || {
            let ui = w.unwrap();
            let i = ui.get_note_index();
            let title = notes.row_data(i as usize).map(|n| n.title).unwrap_or_default();
            notes.remove(i as usize);
            let r = Route { screen: Screen::List, note: -1, dialog: false };
            router.replace(r);
            apply(&ui, &router, r);
            ui.set_last_action(format!("deleted {title}").into());
        }
    });

    let first = Cell::new(false);
    let _ = ui.window().set_rendering_notifier(move |state, _| {
        if matches!(state, slint::RenderingState::AfterRendering) && !first.replace(true) {
            mark("slint-first-frame");
        }
    });

    // Slint 1.18 sizes the canvas to the window's preferred size and ignores
    // CSS sizing, so the app sizes the window to the viewport itself.
    fit_to_viewport(&ui);
    {
        let w = ui.as_weak();
        let on_resize = Closure::<dyn FnMut()>::new(move || {
            if let Some(ui) = w.upgrade() {
                fit_to_viewport(&ui);
            }
        });
        web_sys::window()
            .unwrap()
            .add_event_listener_with_callback("resize", on_resize.as_ref().unchecked_ref())
            .unwrap();
        on_resize.forget();
    }

    UI.with(|u| *u.borrow_mut() = Some(ui.as_weak()));
    mark("run");
    ui.run().unwrap();
}

fn fit_to_viewport(ui: &AppWindow) {
    let w = web_sys::window().unwrap();
    let width = w.inner_width().ok().and_then(|v| v.as_f64()).unwrap_or(480.0);
    let height = w.inner_height().ok().and_then(|v| v.as_f64()).unwrap_or(640.0);
    ui.window().set_size(slint::LogicalSize::new(width as f32, height as f32));
}

fn json_str(s: &str) -> String {
    let mut o = String::with_capacity(s.len() + 2);
    o.push('"');
    for c in s.chars() {
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            c if (c as u32) < 0x20 => o.push_str(&format!("\\u{:04x}", c as u32)),
            c => o.push(c),
        }
    }
    o.push('"');
    o
}

/// Test hook for the browser driver: the app state as JSON, since canvas text
/// is not in the DOM.
#[wasm_bindgen]
pub fn spike_state() -> String {
    UI.with(|u| {
        let Some(ui) = u.borrow().as_ref().and_then(|w| w.upgrade()) else {
            return "null".into();
        };
        let notes: Vec<String> = ui.get_notes().iter().map(|n| json_str(&n.title)).collect();
        format!(
            "{{\"scale\":{},\"screen\":{},\"note\":{},\"dialog\":{},\"draft\":{},\"last\":{},\"notes\":[{}]}}",
            ui.window().scale_factor(),
            json_str(&format!("{:?}", ui.get_screen())),
            ui.get_note_index(),
            ui.get_dialog_open(),
            json_str(&ui.get_draft()),
            json_str(&ui.get_last_action()),
            notes.join(",")
        )
    })
}

/// Fetches a font and adds it as the fallback for CJK scripts, so the
/// default bundle only carries the Latin font Slint embeds.
#[wasm_bindgen]
pub async fn spike_load_font(url: String) -> Result<u32, JsValue> {
    use slint::fontique_011::fontique;
    let window = web_sys::window().unwrap();
    let resp: web_sys::Response =
        wasm_bindgen_futures::JsFuture::from(window.fetch_with_str(&url)).await?.dyn_into()?;
    let buf = wasm_bindgen_futures::JsFuture::from(resp.array_buffer()?).await?;
    let bytes = js_sys::Uint8Array::new(&buf).to_vec();
    let len = bytes.len() as u32;
    let mut collection = slint::fontique_011::shared_collection();
    let fonts = collection.register_fonts(fontique::Blob::new(std::sync::Arc::new(bytes)), None);
    for script in [*b"Hani", *b"Hira", *b"Kana", *b"Hang"] {
        collection.append_fallbacks(
            fontique::FallbackKey::new(fontique::Script::from_bytes(script), None),
            fonts.iter().map(|f| f.0),
        );
    }
    UI.with(|u| {
        if let Some(ui) = u.borrow().as_ref().and_then(|w| w.upgrade()) {
            ui.window().request_redraw();
        }
    });
    Ok(len)
}
