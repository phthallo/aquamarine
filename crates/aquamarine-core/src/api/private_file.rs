//! A file holding a session token, readable only by its user (0600, in a
//! 0700 directory), for the runner and the `aq` command line.
use std::fs::{self, DirBuilder, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::Path;

use zeroize::Zeroize;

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
/// `AlreadyExists` when one is there. `bytes` is wiped after.
pub fn create(path: &Path, mut bytes: Vec<u8>) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
    }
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

/// Replaces the file, or writes it when missing, through a new file
/// renamed over it. `bytes` is wiped after.
pub fn replace(path: &Path, mut bytes: Vec<u8>) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
    }
    let mut next = path.as_os_str().to_owned();
    next.push(".new");
    let next = Path::new(&next);
    match fs::remove_file(next) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => {
            bytes.zeroize();
            return Err(e);
        }
        _ => {}
    }
    let written = write_new(next, &bytes);
    bytes.zeroize();
    written?;
    fs::rename(next, path)?;
    keep_private(path)
}

/// The file's bytes; the caller wipes them.
pub fn read(path: &Path) -> io::Result<Vec<u8>> {
    fs::read(path)
}
