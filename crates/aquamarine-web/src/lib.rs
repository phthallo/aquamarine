//! The web app's entry point (docs/web-build-plan.md): reads the boot JSON
//! the server puts in the page, opens the app in `<canvas id="canvas">` and
//! sizes its window to the viewport.

#![cfg(target_arch = "wasm32")]

use std::rc::Rc;
use std::sync::Arc;

use aquamarine_app::keychain::MemoryKeychain;
use aquamarine_app::platform::Unavailable;
use aquamarine_app::{App, Config};
use aquamarine_kit::shortcuts::Os;
use slint::ComponentHandle;
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;

#[wasm_bindgen(start)]
pub fn start() {
    // Without a hook a panic shows only as "unreachable executed".
    std::panic::set_hook(Box::new(|info| {
        web_sys::console::error_1(&info.to_string().into())
    }));
    mark("aquamarine-start");
    // The session it carries is used from unit W3 on.
    let _boot = boot();
    let unavailable = Rc::new(Unavailable);
    let app = App::new(Config {
        data_dir: Default::default(),
        backend: unavailable.clone(),
        keychain: Arc::new(MemoryKeychain::default()),
        browser: unavailable.clone(),
        picker: unavailable,
        os: Os::current(),
    })
    .expect("the app window opens");
    mark("aquamarine-app-created");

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
    // outlive it.
    let app = Box::leak(Box::new(app));
    let _ = app.window.run();
}

/// The JSON in `<script type="application/json" id="boot">`.
fn boot() -> serde_json::Value {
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
