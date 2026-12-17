// WebKitGTK maps only mouse buttons 1 to 3 when it builds a page's mouse
// event (`buttonForEvent` in Shared/gtk/WebEventFactory.cpp), so the side
// buttons reach the page as no button at all and do nothing. This catches
// them on the webview and sends `aquamarine-history` with -1 for Back or 1
// for Forward (ui/history-buttons.tsx).

use gtk::prelude::*;
use tauri::{plugin::TauriPlugin, Runtime, Webview};

// X11 and GDK number the back and forward side buttons 8 and 9.
const BACK: u32 = 8;
const FORWARD: u32 = 9;

pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("history-buttons")
        .on_webview_ready(|webview| {
            let page = webview.clone();
            let _ = webview.with_webview(move |platform| watch(platform.inner().upcast(), page));
        })
        .build()
}

fn watch<R: Runtime>(view: gtk::Widget, page: Webview<R>) {
    view.connect_button_press_event(move |_, event| {
        let step = match event.button() {
            BACK => -1,
            FORWARD => 1,
            _ => return gtk::glib::Propagation::Proceed,
        };
        let _ = page.eval(format!(
            "dispatchEvent(new CustomEvent('aquamarine-history',{{detail:{step}}}))"
        ));
        gtk::glib::Propagation::Stop
    });
}
