//! The coding loop's file tools. Every path stays inside the checkout: a
//! symlink the repository or a command made can point anywhere on this
//! machine, the runner file included, so each path is resolved before use.
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};

const LIST_LIMIT: usize = 2_000;
const READ_BYTES: u64 = 100_000;
const WRITE_BYTES: usize = 1_000_000;

/// `rel` as a path under `root`, refusing absolute paths, `..` and `.git`.
fn joined(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel = rel.trim();
    if rel.is_empty() {
        return Err("Give a path.".into());
    }
    let path = Path::new(rel);
    let mut out = root.to_path_buf();
    for part in path.components() {
        match part {
            Component::Normal(name) if name == ".git" => {
                return Err(format!("{rel}: .git cannot be read or written."));
            }
            Component::Normal(name) => out.push(name),
            Component::CurDir => {}
            _ => return Err(format!("{rel}: give a path inside the repository.")),
        }
    }
    Ok(out)
}

/// Fails unless `path`, with every symlink followed, is under `root`.
fn inside(root: &Path, path: &Path, rel: &str) -> Result<PathBuf, String> {
    let root = fs::canonicalize(root).map_err(|_| "The checkout is gone.".to_string())?;
    let real = fs::canonicalize(path).map_err(|_| format!("{rel}: no such file."))?;
    if real.starts_with(&root) {
        Ok(real)
    } else {
        Err(format!("{rel}: points outside the repository."))
    }
}

pub fn list(root: &Path, rel: Option<&str>) -> Result<String, String> {
    let base = fs::canonicalize(root).map_err(|_| "The checkout is gone.".to_string())?;
    let start = match rel.filter(|r| !r.trim().is_empty() && r.trim() != ".") {
        Some(rel) => inside(root, &joined(root, rel)?, rel)?,
        None => base.clone(),
    };
    let mut found = Vec::new();
    let mut dirs = vec![start];
    let mut cut = false;
    while let Some(dir) = dirs.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            if entry.file_name() == ".git" {
                continue;
            }
            // Not followed: a symlinked directory is listed, not walked.
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            let path = entry.path();
            if kind.is_dir() {
                dirs.push(path);
            } else if let Ok(rel) = path.strip_prefix(&base) {
                if found.len() == LIST_LIMIT {
                    cut = true;
                    break;
                }
                found.push(rel.to_string_lossy().into_owned());
            }
        }
        if cut {
            break;
        }
    }
    found.sort();
    let mut text = found.join("\n");
    if cut {
        text.push_str(&format!(
            "\n(Only the first {LIST_LIMIT} files are listed.)"
        ));
    }
    if text.is_empty() {
        text = "No files.".into();
    }
    Ok(text)
}

pub fn read(root: &Path, rel: &str) -> Result<String, String> {
    let real = inside(root, &joined(root, rel)?, rel)?;
    let file = fs::File::open(&real).map_err(|_| format!("{rel}: could not be read."))?;
    let size = file.metadata().map(|m| m.len()).unwrap_or(0);
    let mut bytes = Vec::new();
    file.take(READ_BYTES)
        .read_to_end(&mut bytes)
        .map_err(|_| format!("{rel}: could not be read."))?;
    let mut text = String::from_utf8_lossy(&bytes).into_owned();
    if size > READ_BYTES {
        text.push_str(&format!(
            "\n(Cut at {READ_BYTES} of {size} bytes. Use run with sed or grep to read the rest.)"
        ));
    }
    Ok(text)
}

pub fn write(root: &Path, rel: &str, content: &str) -> Result<String, String> {
    if content.len() > WRITE_BYTES {
        return Err(format!(
            "{rel}: at most {WRITE_BYTES} bytes can be written at once."
        ));
    }
    let path = joined(root, rel)?;
    let parent = path
        .parent()
        .ok_or_else(|| format!("{rel}: give a path inside the repository."))?;
    // The nearest folder that exists, then the folders made under it.
    let mut existing = parent;
    while !existing.exists() {
        existing = existing
            .parent()
            .ok_or_else(|| format!("{rel}: give a path inside the repository."))?;
    }
    inside(root, existing, rel)?;
    fs::create_dir_all(parent).map_err(|_| format!("{rel}: its folder could not be made."))?;
    inside(root, parent, rel)?;
    if fs::symlink_metadata(&path).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err(format!("{rel}: is a symlink, so it is not written."));
    }
    let mut file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(&path)
        .map_err(|_| format!("{rel}: could not be written."))?;
    file.write_all(content.as_bytes())
        .map_err(|_| format!("{rel}: could not be written."))?;
    Ok(format!("Wrote {rel} ({} bytes).", content.len()))
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::symlink;

    use super::*;

    fn checkout() -> (PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "aquamarine-runner-files-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        let root = dir.join("work");
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(root.join("src/main.rs"), "fn main() {}\n").unwrap();
        fs::write(dir.join("runner.json"), "secret").unwrap();
        (dir, root)
    }

    #[test]
    fn paths_stay_inside_the_checkout() {
        let (dir, root) = checkout();
        symlink(dir.join("runner.json"), root.join("leak")).unwrap();
        symlink(&dir, root.join("up")).unwrap();

        assert_eq!(read(&root, "src/main.rs").unwrap(), "fn main() {}\n");
        for refused in [
            "leak",
            "up/runner.json",
            "../runner.json",
            "/etc/passwd",
            ".git/config",
            "",
        ] {
            assert!(read(&root, refused).is_err(), "{refused}");
        }
        for refused in ["leak", "up/new.txt", "../new.txt", ".git/hooks/pre-commit"] {
            assert!(write(&root, refused, "x").is_err(), "{refused}");
        }
        assert_eq!(
            fs::read_to_string(dir.join("runner.json")).unwrap(),
            "secret"
        );
        assert!(!dir.join("new.txt").exists());

        write(&root, "docs/new/readme.md", "hi").unwrap();
        assert_eq!(
            fs::read_to_string(root.join("docs/new/readme.md")).unwrap(),
            "hi"
        );

        let listed = list(&root, None).unwrap();
        assert!(listed.contains("src/main.rs") && listed.contains("docs/new/readme.md"));
        assert!(list(&root, Some("up")).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }
}
