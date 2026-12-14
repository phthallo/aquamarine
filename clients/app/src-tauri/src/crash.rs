// Panics in this process, kept as small crash reports for the web side
// (crash_report.ts) to send at a later start if the person agreed to send
// them, and to delete if not. A report holds where the panic happened and
// its message only when the message is fixed text: a formatted panic, such
// as `unwrap()` on an `Err`, prints the value it failed on, which could be
// note text or key material. No memory dump is taken. This side does not
// know the person's answer, so a file is written either way; the next start
// reads and removes it, and drops it unless reports are on.
use std::fs;
use std::panic::{self, PanicHookInfo};
use std::path::PathBuf;
use std::sync::OnceLock;

use rand_core::{OsRng, RngCore};
use serde_json::json;
use tauri::{AppHandle, Manager, Runtime};

const FOLDER: &str = "crash-pending";
const KEEP: usize = 10;

static DIR: OnceLock<PathBuf> = OnceLock::new();

pub fn init<R: Runtime>(app: &AppHandle<R>) {
    let Ok(dir) = app.path().app_data_dir() else {
        return;
    };
    let _ = DIR.set(dir.join(FOLDER));
    let previous = panic::take_hook();
    panic::set_hook(Box::new(move |info| {
        keep(info);
        previous(info);
    }));
}

fn keep(info: &PanicHookInfo<'_>) {
    let Some(dir) = DIR.get() else { return };
    if fs::create_dir_all(dir).is_err() {
        return;
    }
    if fs::read_dir(dir).map_or(0, Iterator::count) >= KEEP {
        return;
    }
    let id = uuid_v4();
    let (file, line, column) = info.location().map_or(("?".to_string(), 0, 0), |l| {
        (source_path(l.file()), l.line(), l.column())
    });
    let report = json!({
        "id": id,
        "error_name": "panic",
        "message": fixed_message(info),
        "frames": [{ "function": "panic", "file": file, "line": line, "column": column }],
        "screen": "other",
        "breadcrumbs": [],
        "app_version": env!("CARGO_PKG_VERSION"),
        "app_commit": option_env!("AQUAMARINE_GIT_SHA").unwrap_or("dev"),
        "platform": if cfg!(target_os = "android") { "android" } else { "desktop" },
        "os": os(),
        "pages_sealed": false,
    });
    let _ = fs::write(dir.join(format!("{id}.json")), report.to_string());
}

/// The panic's message when it is a string literal (`&'static str`);
/// `None` for a formatted one (`String`), which may hold data.
fn fixed_message(info: &PanicHookInfo<'_>) -> Option<&'static str> {
    info.payload().downcast_ref::<&'static str>().copied()
}

/// A source path without the machine it was built on: this crate's own
/// files are already relative; a dependency keeps its crate folder; the
/// standard library keeps its path under `library/`.
fn source_path(file: &str) -> String {
    if !file.starts_with('/') && !file.contains(':') {
        return file.to_string();
    }
    let file = file.replace('\\', "/");
    if let Some(rest) = file.split("/registry/src/").nth(1) {
        if let Some((_, path)) = rest.split_once('/') {
            return path.to_string();
        }
    }
    if let Some(rest) = file.split("/library/").nth(1) {
        return rest.to_string();
    }
    "?".to_string()
}

fn os() -> &'static str {
    match std::env::consts::OS {
        "linux" => "Linux",
        "windows" => "Windows",
        "macos" => "macOS",
        "android" => "Android",
        _ => "other",
    }
}

fn uuid_v4() -> String {
    let mut b = [0u8; 16];
    OsRng.fill_bytes(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

/// The reports kept since the last start, each as JSON, removed from disk
/// as they are read.
#[tauri::command]
pub fn crash_pending() -> Vec<String> {
    let Some(dir) = DIR.get() else {
        return Vec::new();
    };
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten().take(KEEP) {
        let path = entry.path();
        if path.extension().is_some_and(|e| e == "json") {
            if let Ok(text) = fs::read_to_string(&path) {
                out.push(text);
            }
        }
        let _ = fs::remove_file(&path);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_paths_lose_the_build_machine() {
        assert_eq!(source_path("src/keys/mod.rs"), "src/keys/mod.rs");
        assert_eq!(
            source_path("/home/sam/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/tokio-1.48.0/src/runtime/mod.rs"),
            "tokio-1.48.0/src/runtime/mod.rs"
        );
        assert_eq!(
            source_path("/rustc/abc123/library/core/src/option.rs"),
            "core/src/option.rs"
        );
        assert_eq!(source_path("/home/sam/notes/Diary.md"), "?");
        assert_eq!(source_path("C:\\Users\\sam\\app\\src\\x.rs"), "?");
    }

    #[test]
    fn ids_are_version_4_uuids() {
        let id = uuid_v4();
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "4");
    }
}
