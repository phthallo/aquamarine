//! `waits/<id>.json` beside `aq.json`: the key of each `aq wait`, readable only
//! by its user, and `waits/<id>.lock`, which the one that runs holds. The system
//! gives a lock back when its holder ends, however it ends, so the file stays.
use std::fs::{self, DirBuilder, File, OpenOptions, TryLockError};
use std::io;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::PathBuf;

use aquamarine_core::api::private_file;
use serde::{Deserialize, Serialize};
use zeroize::Zeroize;

use crate::store;
use crate::wake::Woken;

#[derive(Serialize, Deserialize)]
pub struct Saved {
    pub id: String,
    /// The server's origin, as `https://example.com`.
    pub server: String,
    pub key: String,
    /// The agent's own session, which `aq wait` without an id finds.
    #[serde(default)]
    pub agent_session: Option<String>,
    /// Whether that is a session of Codex, which `aq hook` has to wake.
    #[serde(default)]
    pub codex: bool,
}

impl Drop for Saved {
    fn drop(&mut self) {
        self.key.zeroize();
    }
}

/// Whether `id` can be a wait's, and so a file's name.
pub fn is_id(id: &str) -> bool {
    id.len() == 36 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
}

fn dir() -> PathBuf {
    store::path().with_file_name("waits")
}

fn file(id: &str) -> PathBuf {
    dir().join(format!("{id}.json"))
}

fn lock_file(name: &str) -> io::Result<File> {
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir())?;
    OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .mode(0o600)
        .open(dir().join(format!("{name}.lock")))
}

/// Has the changes of two `aq` to these files follow each other.
pub fn alone() -> io::Result<File> {
    let file = lock_file("files")?;
    file.lock()?;
    Ok(file)
}

/// The subagents of the agent that has the wait `id` (`subagents.rs`).
pub fn subagents(id: &str) -> PathBuf {
    dir().join(format!("{id}.subagents"))
}

fn forget_subagents(id: &str) -> io::Result<()> {
    match fs::remove_file(subagents(id)) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

fn woken_file(id: &str) -> PathBuf {
    dir().join(format!("{id}.wake"))
}

pub fn woken(id: &str) -> Woken {
    private_file::read(&woken_file(id))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

pub fn change_woken(id: &str, change: impl FnOnce(&mut Woken)) -> io::Result<()> {
    let _alone = alone()?;
    let mut now = woken(id);
    change(&mut now);
    let bytes = serde_json::to_vec(&now).map_err(io::Error::other)?;
    private_file::replace(&woken_file(id), bytes)
}

/// Without the subagents that were reported with an earlier key.
pub fn write(saved: &Saved) -> io::Result<()> {
    let _alone = alone()?;
    forget_subagents(&saved.id)?;
    let bytes = serde_json::to_vec_pretty(saved).map_err(io::Error::other)?;
    private_file::replace(&file(&saved.id), bytes)
}

pub fn read(id: &str) -> io::Result<Option<Saved>> {
    let mut bytes = match private_file::read(&file(id)) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let saved = serde_json::from_slice(&bytes).map_err(io::Error::other);
    bytes.zeroize();
    saved.map(Some)
}

/// Deletes the file, unless a newer `aq wait` has put another key there.
pub fn forget(saved: &Saved) -> io::Result<()> {
    let _alone = alone()?;
    if read(&saved.id)?.is_some_and(|now| now.key == saved.key) {
        forget_subagents(&saved.id)?;
        let _ = fs::remove_file(woken_file(&saved.id));
        fs::remove_file(file(&saved.id))?;
    }
    Ok(())
}

/// The ids of the waits that were made in the agent's session `session`.
pub fn of_session(session: &str) -> io::Result<Vec<String>> {
    let entries = match fs::read_dir(dir()) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    let mut ids = Vec::new();
    for entry in entries {
        let name = entry?.file_name();
        let id = name.to_str().and_then(|name| name.strip_suffix(".json"));
        // One that can't be read is no reason to hide the others.
        if let Some(id) = id.filter(|id| is_id(id))
            && let Ok(Some(saved)) = read(id)
            && saved.agent_session.as_deref() == Some(session)
        {
            ids.push(id.to_string());
        }
    }
    ids.sort();
    Ok(ids)
}

/// The lock of the wait `id`, or `None` while another `aq wait` has it.
pub fn hold(id: &str) -> io::Result<Option<File>> {
    try_lock(id)
}

/// The lock of the one `aq hook` that reports the subagents of the wait `id`.
pub fn hold_reports(id: &str) -> io::Result<Option<File>> {
    try_lock(&format!("{id}.subagents"))
}

/// The lock of the one that wakes the agent of the wait `id` (`wake.rs`).
pub fn hold_wake(id: &str) -> io::Result<Option<File>> {
    try_lock(&format!("{id}.wake"))
}

fn try_lock(name: &str) -> io::Result<Option<File>> {
    let file = lock_file(name)?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(TryLockError::Error(e)) => Err(e),
    }
}
