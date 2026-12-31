// "Record sound" (src/record_sound.ts). WebKitGTK has getUserMedia switched
// off, and with nobody to ask refuses it. Only the app's own page can ask: the
// webview never leaves the app (lib.rs), and extensions run in frames that may
// not use the microphone.

use tauri::webview::{PermissionKind, PermissionResponse};
use tauri::{plugin::TauriPlugin, Runtime, Webview};
use webkit2gtk::{SettingsExt, WebViewExt};

pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("microphone")
        .on_webview_ready(|webview| {
            let _ = webview.with_webview(|platform| {
                // Not the view's "settings" property, which can't be read.
                if let Some(settings) = WebViewExt::settings(&platform.inner()) {
                    settings.set_enable_media_stream(true);
                }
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
