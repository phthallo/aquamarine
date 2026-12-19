//! The runner's one file, `runner.json`: the server, the runner token, the
//! device key and the pinned account key. Readable only by the runner's
//! user. With systemd credentials it is read from `$CREDENTIALS_DIRECTORY`
//! and never written.
use std::fs::{self, DirBuilder, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use aquamarine_core::trust::Pin;
use serde::{Deserialize, Serialize};
use zeroize::Zeroize;

pub const FILE: &str = "runner.json";

#[derive(Serialize, Deserialize)]
pub struct State {
    /// The server's origin, as `https://example.com`.
    pub server: String,
    pub token: String,
    /// The device key's PKCS#8, base64url.
    pub device_key: String,
    /// The account key whose pairing code the member compared; `None`
    /// until a desktop approved this runner.
    pub pin: Option<Pin>,
    /// Code changes, when turned on with `aquamarine-runner coding`. Kept
    /// here only: the server never sees the token or the allowlist, so it
    /// cannot point the token at another repository.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub coding: Option<Coding>,
}

impl Drop for State {
    fn drop(&mut self) {
        self.token.zeroize();
        self.device_key.zeroize();
    }
}

#[derive(Serialize, Deserialize)]
pub struct Coding {
    /// `owner/name` of each repository it may change, in lower case.
    pub repos: Vec<String>,
    /// A GitHub token that can push to those repositories and open pull
    /// requests in them.
    pub github_token: String,
    /// The container image commands run in.
    pub image: String,
    /// `podman` or `docker`; the first found on `PATH` when `None`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime: Option<String>,
}

impl Drop for Coding {
    fn drop(&mut self) {
        self.github_token.zeroize();
    }
}

/// Where the file lives, and whether it may be written.
pub struct Place {
    pub path: PathBuf,
    pub writable: bool,
}

/// `$CREDENTIALS_DIRECTORY/runner.json` when systemd passed one; else the
/// state directory: systemd's `$STATE_DIRECTORY`, `$XDG_STATE_HOME`,
/// `~/.local/state`, or `/var/lib` for a user without a home.
pub fn place() -> Place {
    let var = |name: &str| std::env::var_os(name).filter(|v| !v.is_empty());
    if let Some(dir) = var("CREDENTIALS_DIRECTORY") {
        let path = Path::new(&dir).join(FILE);
        if path.exists() {
            return Place {
                path,
                writable: false,
            };
        }
    }
    let dir = if let Some(dir) = var("STATE_DIRECTORY") {
        PathBuf::from(dir)
    } else if let Some(dir) = var("XDG_STATE_HOME") {
        PathBuf::from(dir).join("aquamarine-runner")
    } else if let Some(home) = var("HOME").filter(|h| h != "/") {
        PathBuf::from(home).join(".local/state/aquamarine-runner")
    } else {
        PathBuf::from("/var/lib/aquamarine-runner")
    };
    Place {
        path: dir.join(FILE),
        writable: true,
    }
}

fn encode(state: &State) -> io::Result<Vec<u8>> {
    serde_json::to_vec_pretty(state).map_err(io::Error::other)
}

fn write_new(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

/// Writes a new file, in a directory only its user can open. Refuses with
/// `AlreadyExists` when one is there: it would lose the device key.
pub fn create(path: &Path, state: &State) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
    }
    let mut bytes = encode(state)?;
    let written = write_new(path, &bytes);
    bytes.zeroize();
    written?;
    keep_private(path)
}

/// Sets the file's directory to 0700 when the file's user owns it too. A
/// directory that was there before, such as one systemd made for
/// `StateDirectory=`, may let others list it; one owned by someone else is
/// left alone.
pub fn keep_private(path: &Path) -> io::Result<()> {
    let Some(dir) = path.parent() else {
        return Ok(());
    };
    let (dir_meta, file_meta) = (fs::metadata(dir)?, fs::metadata(path)?);
    if dir_meta.uid() == file_meta.uid() && dir_meta.permissions().mode() & 0o777 != 0o700 {
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// Replaces the file that is there, through a new file renamed over it.
pub fn replace(path: &Path, state: &State) -> io::Result<()> {
    let next = path.with_extension("json.new");
    match fs::remove_file(&next) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    let mut bytes = encode(state)?;
    let written = write_new(&next, &bytes);
    bytes.zeroize();
    written?;
    fs::rename(&next, path)?;
    keep_private(path)
}

pub fn read(path: &Path) -> io::Result<State> {
    let mut bytes = fs::read(path)?;
    let state = serde_json::from_slice(&bytes).map_err(io::Error::other);
    bytes.zeroize();
    state
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    fn state() -> State {
        State {
            server: "https://example.com".into(),
            token: "token".into(),
            device_key: "key".into(),
            pin: None,
            coding: None,
        }
    }

    #[test]
    fn the_file_is_readable_only_by_its_user_and_never_overwritten() {
        let dir = std::env::temp_dir().join(format!(
            "aquamarine-runner-test-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        let path = dir.join("state").join(FILE);
        // A state directory that was there before, open to others.
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::set_permissions(path.parent().unwrap(), fs::Permissions::from_mode(0o755)).unwrap();
        create(&path, &state()).unwrap();
        let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&path), 0o600);
        assert_eq!(mode(path.parent().unwrap()), 0o700);

        let mut other = state();
        other.device_key = "another".into();
        let refused = create(&path, &other).unwrap_err();
        assert_eq!(refused.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(read(&path).unwrap().device_key, "key");

        replace(&path, &other).unwrap();
        assert_eq!(mode(&path), 0o600);
        assert_eq!(read(&path).unwrap().device_key, "another");
        fs::remove_dir_all(&dir).unwrap();
    }
}
