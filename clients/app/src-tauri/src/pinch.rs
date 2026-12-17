// WebKitGTK turns a touchpad pinch into page magnification in GTK itself:
// the page gets no ctrl+wheel or gesture event and cannot cancel it, and
// `<meta name="viewport">` is ignored. So the whole app scales instead of
// the canvas. This switches WebKit's zoom gesture off and passes touchpad
// pinches to the page as an `aquamarine-pinch` event (canvas/surface.tsx).

use gtk::glib::translate::from_glib_none;
use gtk::prelude::*;
use std::cell::Cell;
use std::rc::Rc;
use tauri::{plugin::TauriPlugin, Runtime, Webview};

pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("pinch")
        .on_webview_ready(|webview| {
            let page = webview.clone();
            let _ =
                webview.with_webview(move |platform| take_over(platform.inner().upcast(), page));
        })
        .build()
}

fn take_over<R: Runtime>(view: gtk::Widget, page: Webview<R>) {
    // Set in WebKitWebViewBase.cpp (GTK3), where WebKit keeps its zoom gesture.
    let ptr = unsafe {
        gtk::glib::gobject_ffi::g_object_get_data(
            view.as_ptr() as *mut gtk::glib::gobject_ffi::GObject,
            c"wk-view-zoom-gesture".as_ptr(),
        )
    };
    if ptr.is_null() {
        return;
    }
    let webkit: gtk::Gesture = unsafe { from_glib_none(ptr as *mut gtk::ffi::GtkGesture) };
    webkit.set_propagation_phase(gtk::PropagationPhase::None);

    let gesture = gtk::GestureZoom::new(&view);
    // `scale-changed` gives the scale since the pinch began; the page wants
    // the change since the last event.
    let last = Rc::new(Cell::new(0.0_f64));
    let begun = last.clone();
    gesture.connect_begin(move |g, _| {
        // Touchscreen fingers reach the page as pointer events already.
        let touchpad = g
            .last_event(None)
            .is_some_and(|e| e.event_type() == gtk::gdk::EventType::TouchpadPinch);
        begun.set(if touchpad { 1.0 } else { 0.0 });
    });
    gesture.connect_scale_changed(move |g, scale| {
        let before = last.get();
        if before <= 0.0 || !scale.is_finite() || scale <= 0.0 {
            return;
        }
        last.set(scale);
        let Some((x, y)) = g.bounding_box_center() else {
            return;
        };
        let _ = page.eval(format!(
            "dispatchEvent(new CustomEvent('aquamarine-pinch',{{detail:{{factor:{},x:{x},y:{y}}}}}))",
            scale / before
        ));
    });
    // Dropped with the webview.
    unsafe { view.set_data("aquamarine-pinch-gesture", gesture) };
}
