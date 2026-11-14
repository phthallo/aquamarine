//! The web app's entry point (docs/web-build-plan.md): reads what the app
//! stored in IndexedDB and the boot JSON the server puts in the page, opens
//! the app in `<canvas id="canvas">` and sizes its window to the viewport.
//! The browser has no fonts Slint can use, so the fonts the page lists are
//! added to Slint's font collection.

#![cfg(target_arch = "wasm32")]

use aquamarine_app::{App, Boot, Config, platform};
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit::theme::fonts::{self, FontUse};
use slint::ComponentHandle;
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::JsFuture;

#[wasm_bindgen(start)]
pub fn start() {
    // Without a hook a panic shows only as "unreachable executed".
    std::panic::set_hook(Box::new(|info| {
        web_sys::console::error_1(&info.to_string().into())
    }));
    mark("aquamarine-start");
    Os::set_current(platform::device_os());
    platform::spawn_local(async {
        let (later, first): (Vec<_>, Vec<_>) = page_fonts()
            .into_iter()
            .partition(|f| f.use_ == FontUse::Emoji);
        let stored = platform::BrowserStorage::open().await;
        mark("aquamarine-storage-read");
        // The theme picks the monospace family when the window opens, and
        // the first screen can show italic and monospace text.
        for font in first {
            add_font(font).await;
        }
        mark("aquamarine-fonts-added");
        open(Config::web(boot(), stored), later);
    });
}

/// A font the page lists as `<link data-font="faces|monospace|emoji">`,
/// with its download already started.
struct PageFont {
    use_: FontUse,
    url: String,
    response: JsFuture,
}

fn page_fonts() -> Vec<PageFont> {
    let Some(window) = web_sys::window() else {
        return Vec::new();
    };
    let Some(links) = window
        .document()
        .and_then(|d| d.query_selector_all("link[data-font]").ok())
    else {
        return Vec::new();
    };
    (0..links.length())
        .filter_map(|i| links.item(i)?.dyn_into::<web_sys::Element>().ok())
        .filter_map(|link| {
            let use_ = match link.get_attribute("data-font")?.as_str() {
                "faces" => FontUse::Faces,
                "monospace" => FontUse::Monospace,
                "emoji" => FontUse::Emoji,
                _ => return None,
            };
            let url = link.get_attribute("href")?;
            // Same mode and credentials as the page's `crossorigin` preload,
            // so the browser answers from that download.
            let response = JsFuture::from(window.fetch_with_str(&url));
            Some(PageFont {
                use_,
                url,
                response,
            })
        })
        .collect()
}

async fn add_font(font: PageFont) {
    let added = font_bytes(font.response).await.map(|bytes| {
        fonts::add(
            &mut slint::fontique_012::shared_collection(),
            bytes,
            font.use_,
        )
    });
    let problem = match added {
        Ok(true) => return,
        Ok(false) => "holds no font".into(),
        Err(e) => format!("did not load: {e:?}"),
    };
    web_sys::console::warn_1(&format!("{} {problem}", font.url).into());
}

async fn font_bytes(response: JsFuture) -> Result<Vec<u8>, JsValue> {
    let response: web_sys::Response = response.await?.dyn_into()?;
    if !response.ok() {
        return Err(format!("HTTP {}", response.status()).into());
    }
    let buffer = JsFuture::from(response.array_buffer()?).await?;
    Ok(js_sys::Uint8Array::new(&buffer).to_vec())
}

fn open(config: Config, later_fonts: Vec<PageFont>) {
    let app = App::new(config).expect("the app window opens");
    mark("aquamarine-app-created");

    // The emoji font is megabytes, so the app opens without it. Text drawn
    // before it arrives shows emoji once that text is drawn again.
    let window = app.window.as_weak();
    platform::spawn_local(async move {
        for font in later_fonts {
            add_font(font).await;
        }
        if let Some(window) = window.upgrade() {
            window.window().request_redraw();
        }
    });

    // Slint's winit backend does not resize after the scale factor changes
    // at window creation, so with devicePixelRatio 2 the software renderer
    // gets a buffer half the window's size and panics. Setting the scale
    // first makes `fit` below record the right physical size.
    if let Some(w) = web_sys::window() {
        app.window
            .window()
            .dispatch_event(slint::platform::WindowEvent::ScaleFactorChanged {
                scale_factor: w.device_pixel_ratio() as f32,
            });
    }

    // Slint sizes the canvas to the window's preferred size and ignores its
    // CSS size, so the window follows the viewport here.
    fit(app.window.window());
    let window = app.window.as_weak();
    let on_resize = Closure::<dyn FnMut()>::new(move || {
        if let Some(window) = window.upgrade() {
            fit(window.window());
        }
    });
    if let Some(w) = web_sys::window() {
        let _ = w.add_event_listener_with_callback("resize", on_resize.as_ref().unchecked_ref());
    }
    on_resize.forget();

    // winit's event loop leaves this function by throwing, so the app must
    // outlive it. The throw ends the task that called `open` without
    // running drops; the futures executor keeps running other tasks.
    let app = Box::leak(Box::new(app));
    let _ = app.window.run();
}

/// The JSON in `<script type="application/json" id="boot">`; empty without
/// one, so the gate asks for a server.
fn boot() -> Boot {
    web_sys::window()
        .and_then(|w| w.document())
        .and_then(|d| d.get_element_by_id("boot"))
        .and_then(|e| e.text_content())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn fit(window: &slint::Window) {
    let Some(w) = web_sys::window() else { return };
    let size = |v: Result<JsValue, JsValue>| v.ok().and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
    let (width, height) = (size(w.inner_width()), size(w.inner_height()));
    if width > 0.0 && height > 0.0 {
        window.set_size(slint::LogicalSize::new(width, height));
    }
}

fn mark(name: &str) {
    if let Some(p) = web_sys::window().and_then(|w| w.performance()) {
        let _ = p.mark(name);
    }
}
