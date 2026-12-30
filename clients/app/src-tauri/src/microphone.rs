// "Record sound" (src/record_sound.ts). WebKitGTK has getUserMedia switched
// off, and with nobody to ask refuses it. Only the app's own page can ask: the
// webview never leaves the app (lib.rs), and extensions run in frames that may
// not use the microphone.

use gtk::glib;
use gtk::prelude::*;
use tauri::webview::{PermissionKind, PermissionResponse};
use tauri::{plugin::TauriPlugin, Runtime, Webview};

pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("microphone")
        .on_webview_ready(|webview| {
            let _ = webview.with_webview(|platform| {
                let view: gtk::Widget = platform.inner().upcast();
                view.property::<glib::Object>("settings")
                    .set_property("enable-media-stream", true);
            });
        })
        .build()
}

pub fn answer<R: Runtime>(_: Webview<R>, kind: PermissionKind) -> PermissionResponse {
    match kind {
        PermissionKind::Microphone => PermissionResponse::Allow,
        _ => PermissionResponse::Default,
    }
}
