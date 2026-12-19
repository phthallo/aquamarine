//! `aq.json`: the server, the token and the workspace aq signed in to,
//! and how to undo the last change it made. Readable only by its user;
//! the token is never printed.
use std::io;
use std::path::PathBuf;

use aquamarine_core::api::private_file;
use serde::{Deserialize, Serialize};
use zeroize::Zeroize;

#[derive(Serialize, Deserialize)]
pub struct State {
    /// The server's origin, as `https://example.com`.
    pub server: String,
    pub token: String,
    pub account: String,
    pub account_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last: Option<Undo>,
}

impl Drop for State {
    fn drop(&mut self) {
        self.token.zeroize();
    }
}

/// The inverse of aq's last change. It holds the words aq added, never a
/// note's text.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Undo {
    /// Tasks `aq add` made, deleted on undo.
    Tasks {
        ids: Vec<String>,
        titles: Vec<String>,
    },
    /// Text `aq log` or `aq note append` added to a note as whole lines,
    /// taken out on undo while it is still there as written.
    Text {
        page_id: String,
        title: String,
        text: String,
    },
}

/// `$AQ_STATE` when set (tests use it); else `$XDG_STATE_HOME/aquamarine-cli/aq.json`
/// or `~/.local/state/aquamarine-cli/aq.json`.
pub fn path() -> PathBuf {
    let var = |name: &str| std::env::var_os(name).filter(|v| !v.is_empty());
    if let Some(file) = var("AQ_STATE") {
        return PathBuf::from(file);
    }
    let dir = var("XDG_STATE_HOME").map_or_else(
        || PathBuf::from(var("HOME").unwrap_or_else(|| "/".into())).join(".local/state"),
        PathBuf::from,
    );
    dir.join("aquamarine-cli").join("aq.json")
}

pub fn write(state: &State) -> io::Result<()> {
    let bytes = serde_json::to_vec_pretty(state).map_err(io::Error::other)?;
    private_file::replace(&path(), bytes)
}

/// The saved sign-in, or `None` before `aq login`.
pub fn read() -> io::Result<Option<State>> {
    let mut bytes = match private_file::read(&path()) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let state = serde_json::from_slice(&bytes).map_err(io::Error::other);
    bytes.zeroize();
    state.map(Some)
}

pub fn remove() -> io::Result<()> {
    match std::fs::remove_file(path()) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}
