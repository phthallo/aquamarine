//! Measuring only, never to be merged: a line `<epoch µs> <step>` for each
//! step of a chat run, to the file that `AQUAMARINE_MEASURE` names. One run at a
//! time is measured, so a line needs no run id.
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

static OUT: OnceLock<Option<File>> = OnceLock::new();

pub fn mark(step: &str) {
    let out = OUT.get_or_init(|| {
        let path = std::env::var("AQUAMARINE_MEASURE").ok()?;
        OpenOptions::new().create(true).append(true).open(path).ok()
    });
    if let Some(mut out) = out.as_ref() {
        let at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_micros());
        let _ = out.write_all(format!("{at} {step}\n").as_bytes());
    }
}

/// Whether the trial fix `name` is on (`AQUAMARINE_TRY=wake,...`).
pub fn tries(name: &str) -> bool {
    static ON: OnceLock<String> = OnceLock::new();
    ON.get_or_init(|| std::env::var("AQUAMARINE_TRY").unwrap_or_default())
        .split(',')
        .any(|on| on == name)
}
