// The workspace folders the webview may read and write, with everything in
// them. They are kept in a file of their own and allowed again at start, in
// place of the persisted-scope plugin, because a scope has no way to take a
// path back out: a folder the workspace moved away from must not stay
// allowed after a restart.
use std::{
    fs, io,
    path::{Component, Path, PathBuf},
    sync::Mutex,
};
use tauri::{scope::fs::Scope, AppHandle, Manager, Runtime};
use tauri_plugin_fs::FsExt;

const FILE: &str = "workspace_folders.json";
const META: &str = ".aquamarine";

// A folder as kept: the path it was picked by, and that path with links
// resolved when it was kept. Earlier versions kept the picked path alone,
// which is allowed as it is until `keep_workspace_folder` adds the other.
#[derive(serde::Serialize, serde::Deserialize, Clone, PartialEq, Debug)]
#[serde(untagged)]
enum Kept {
    Both { path: PathBuf, canonical: PathBuf },
    Picked(PathBuf),
}

struct Folders(Mutex<Vec<Kept>>);

// The picked path is allowed again only while it still leads to the folder
// that was kept; a link changed since then could lead anywhere.
fn allow_kept(scope: &Scope, kept: &Kept) -> Result<(), String> {
    match kept {
        Kept::Both { path, canonical } if fs::canonicalize(path).ok().as_ref() == Some(canonical) => {
            allow_by_both_paths(scope, path)
        }
        Kept::Both { canonical: folder, .. } | Kept::Picked(folder) => allow_workspace_folder(scope, folder),
    }
}

fn list_file<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join(FILE))
}

// Allows a workspace folder with everything in it. On unix the scope
// requires a literal leading dot, so the folder's `**` grant leaves out its
// `.aquamarine` directory, where the workspace keeps its index; that one is
// allowed by name. Other dot paths such as `.git` stay closed, and a folder
// picked only to import from gets no `.aquamarine` grant. A `.aquamarine`
// that is a link could point anywhere, so such a folder gets no grant.
fn allow_workspace_folder(scope: &Scope, folder: &Path) -> Result<(), String> {
    if fs::symlink_metadata(folder.join(META)).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err(format!("{META} in that folder is a link. Choose another folder."));
    }
    scope
        .allow_directory(folder, true)
        .map_err(|e| e.to_string())?;
    scope
        .allow_directory(folder.join(META), true)
        .map_err(|e| e.to_string())
}

pub fn init<R: Runtime>(app: &AppHandle<R>) {
    let folders: Vec<Kept> = list_file(app)
        .ok()
        .and_then(|path| fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let scope = app.fs_scope();
    for folder in &folders {
        let _ = allow_kept(&scope, folder);
    }
    app.manage(Folders(Mutex::new(folders)));
}

fn save<R: Runtime>(app: &AppHandle<R>, folders: &[Kept]) -> Result<(), String> {
    let path = list_file(app)?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_vec(folders).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())
}

fn remember<R: Runtime>(app: &AppHandle<R>, folder: &Path, canonical: PathBuf) -> Result<(), String> {
    let state = app.state::<Folders>();
    let mut folders = state.0.lock().map_err(|e| e.to_string())?;
    let kept = Kept::Both { path: folder.to_path_buf(), canonical };
    if !folders.contains(&kept) {
        folders.retain(|f| !matches!(f, Kept::Both { path, .. } | Kept::Picked(path) if path == folder));
        folders.push(kept);
        save(app, &folders)?;
    }
    Ok(())
}

// Exactly one ordinary path component: not empty, "." or "..", and no
// separator.
fn single_name(name: &str) -> bool {
    let mut parts = Path::new(name).components();
    matches!(
        (parts.next(), parts.next()),
        (Some(Component::Normal(_)), None)
    )
}

// Makes the folder `name` in `parent` and allows only it, with everything
// in it. `parent` must be in the scope already, as a folder picked in the
// dialog without its contents is.
#[tauri::command]
pub fn create_workspace_folder<R: Runtime>(
    app: AppHandle<R>,
    parent: PathBuf,
    name: String,
) -> Result<PathBuf, String> {
    if !single_name(&name) {
        return Err("The workspace name can't be used as a folder name.".into());
    }
    if !parent.is_absolute() || !parent.is_dir() || !app.fs_scope().is_allowed(&parent) {
        return Err("Choose the folder again.".into());
    }
    // Only a folder this call made is allowed: taking an existing one would
    // open every folder beside it to the webview, one call at a time.
    let folder = parent.join(&name);
    match fs::create_dir(&folder) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
            return Err(format!(
                "A folder named \"{name}\" is already there. To use it, click Use existing folder."
            ))
        }
        Err(e) => return Err(e.to_string()),
    }
    allow_workspace_folder(&app.fs_scope(), &folder)?;
    let canonical = fs::canonicalize(&folder).map_err(|e| e.to_string())?;
    remember(&app, &folder, canonical)?;
    Ok(folder)
}

// The folder `path` names, with links resolved, when its contents are
// allowed already: a folder picked in the dialog with them, or one inside a
// workspace folder allowed before. The scope does not say which of those
// it is. A path with "." or ".." in it, a folder the parent's pick only
// lists, and a link out of an allowed folder are refused.
fn kept_path(scope: &Scope, path: &Path) -> Result<PathBuf, String> {
    let again = || "Choose the folder again.".to_string();
    let plain = path
        .components()
        .all(|c| matches!(c, Component::Prefix(_) | Component::RootDir | Component::Normal(_)));
    if !path.is_absolute() || !plain {
        return Err(again());
    }
    let folder = fs::canonicalize(path).map_err(|e| match e.kind() {
        io::ErrorKind::NotFound => {
            "The workspace folder isn't there. Reconnect the drive or choose the folder again.".to_string()
        }
        _ => again(),
    })?;
    if !folder.is_dir() || !scope.is_allowed(folder.join("a").join("b")) {
        return Err(again());
    }
    Ok(folder)
}

// The app reads and writes a folder by the path it was picked by, which may
// go through a link (a linked home, another mount); the scope may match
// either that path or the one with links resolved.
fn allow_by_both_paths(scope: &Scope, path: &Path) -> Result<(), String> {
    allow_workspace_folder(scope, path)?;
    match fs::canonicalize(path) {
        Ok(canonical) if canonical != path => allow_workspace_folder(scope, &canonical),
        _ => Ok(()),
    }
}

// Keeps a folder allowed after a restart, and allows its `.aquamarine` now.
#[tauri::command]
pub fn keep_workspace_folder<R: Runtime>(app: AppHandle<R>, path: PathBuf) -> Result<(), String> {
    let canonical = kept_path(&app.fs_scope(), &path)?;
    allow_by_both_paths(&app.fs_scope(), &path)?;
    remember(&app, &path, canonical)
}

// Stops allowing a folder the workspace moved away from, from the next
// start on. The scope has no way to take a grant back in this session; a
// forbid would also refuse the folder if it were picked again.
#[tauri::command]
pub fn forget_workspace_folder<R: Runtime>(app: AppHandle<R>, path: PathBuf) -> Result<(), String> {
    let kept = fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
    let state = app.state::<Folders>();
    let mut folders = state.0.lock().map_err(|e| e.to_string())?;
    let before = folders.len();
    folders.retain(|f| !matches!(f, Kept::Both { path: p, .. } | Kept::Picked(p) if p == &path || p == &kept));
    if folders.len() != before {
        save(&app, &folders)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{allow_by_both_paths, allow_kept, allow_workspace_folder, kept_path, single_name, Kept, META};
    use std::{
        fs,
        path::{Path, PathBuf},
    };
    use tauri::{scope::fs::Scope, utils::config::FsScope};
    use tauri_plugin_fs::FsExt;

    // Built as the fs plugin builds its scope, with no config.
    fn plugin_scope() -> Scope {
        let app = tauri::test::mock_app();
        Scope::new(
            &app,
            &FsScope::Scope {
                allow: Vec::new(),
                deny: Vec::new(),
                require_literal_leading_dot: None,
            },
        )
        .unwrap()
    }

    // A directory under the system's temporary directory, removed on drop.
    // The scope resolves paths that exist, so the tests need real ones.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir()
                .join(format!("aquamarine-scope-{}-{name}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    // The fs plugin allows a rename when both paths are in the scope.
    fn may_rename(scope: &Scope, to: &Path) -> bool {
        let mut from = to.as_os_str().to_owned();
        from.push(".aquamarine-tmp");
        scope.is_allowed(Path::new(&from)) && scope.is_allowed(to)
    }

    // The writes of a run: the index and a note, each a copy renamed over
    // the file, before the files exist and once they do.
    fn assert_run_allowed(scope: &Scope, folder: &Path) {
        let index = folder.join(META).join("index.json");
        let note = folder.join("Note.md");
        assert!(may_rename(scope, &index));
        assert!(may_rename(scope, &note));
        fs::create_dir_all(folder.join(META)).unwrap();
        for file in [&index, &note] {
            fs::write(file, "x").unwrap();
            let mut temp = file.as_os_str().to_owned();
            temp.push(".aquamarine-tmp");
            fs::write(Path::new(&temp), "y").unwrap();
            assert!(may_rename(scope, file), "{}", file.display());
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_workspace_folder_opens_its_index_directory_and_no_other_dot_path() {
        let root = TempDir::new("workspace");
        let folder = root.0.join("Notes");
        fs::create_dir(&folder).unwrap();
        let scope = plugin_scope();
        allow_workspace_folder(&scope, &folder).unwrap();
        assert_run_allowed(&scope, &folder);
        for hidden in [folder.join(".git"), folder.join(META).join(".hidden")] {
            fs::create_dir_all(&hidden).unwrap();
            fs::write(hidden.join("config"), "x").unwrap();
            assert!(
                !scope.is_allowed(hidden.join("config")),
                "{}",
                hidden.display()
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_workspace_folder_reached_through_a_link_opens_its_index_directory() {
        let root = TempDir::new("linked");
        fs::create_dir_all(root.0.join("real").join("Notes")).unwrap();
        std::os::unix::fs::symlink(root.0.join("real"), root.0.join("link")).unwrap();
        let folder = root.0.join("link").join("Notes");
        let scope = plugin_scope();
        allow_workspace_folder(&scope, &folder).unwrap();
        assert_run_allowed(&scope, &folder);
    }

    // A folder picked to import from, or a home directory picked by
    // mistake, is allowed with its contents, as the dialog allows a pick,
    // but is no workspace folder.
    #[cfg(unix)]
    #[test]
    fn a_picked_folder_that_is_no_workspace_folder_keeps_its_index_directory_closed() {
        let root = TempDir::new("import");
        let meta = root.0.join(META);
        fs::create_dir(&meta).unwrap();
        fs::write(meta.join("index.json"), "{}").unwrap();
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_fs::init())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        super::init(app.handle());
        let scope = app.fs_scope();
        scope.allow_directory(&root.0, true).unwrap();
        assert!(scope.is_allowed(root.0.join("Note.md")));
        assert!(!scope.is_allowed(meta.join("index.json")));
        assert!(!may_rename(&scope, &meta.join("index.json")));
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_whose_index_directory_is_a_link_gets_no_grant() {
        let root = TempDir::new("meta-link");
        let folder = root.0.join("Notes");
        let outside = root.0.join("outside");
        fs::create_dir_all(&folder).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("secret"), "x").unwrap();
        std::os::unix::fs::symlink(&outside, folder.join(META)).unwrap();
        let scope = plugin_scope();
        assert!(allow_workspace_folder(&scope, &folder).is_err());
        assert!(!scope.is_allowed(folder.join("Note.md")));
        assert!(!scope.is_allowed(folder.join(META).join("secret")));
        assert!(!scope.is_allowed(outside.join("secret")));
    }

    #[cfg(unix)]
    #[test]
    fn only_an_allowed_folder_itself_is_kept_never_a_link_out_of_it_or_a_dotted_path() {
        let root = TempDir::new("keep");
        let picked = root.0.join("picked");
        let outside = root.0.join("outside");
        fs::create_dir_all(picked.join("Notes")).unwrap();
        fs::create_dir_all(&outside).unwrap();
        std::os::unix::fs::symlink(&outside, picked.join("link")).unwrap();
        let scope = plugin_scope();
        scope.allow_directory(&picked, true).unwrap();
        let canonical = fs::canonicalize(&picked).unwrap();
        assert_eq!(kept_path(&scope, &picked), Ok(canonical.clone()));
        assert_eq!(kept_path(&scope, &picked.join("Notes")), Ok(canonical.join("Notes")));
        for refused in [
            picked.join("link"),
            outside.clone(),
            picked.join("Notes").join("..").join("..").join("outside"),
            picked.join("Notes").join(".."),
            PathBuf::from("picked"),
        ] {
            assert!(kept_path(&scope, &refused).is_err(), "{}", refused.display());
        }
    }

    #[test]
    fn a_folder_that_is_not_there_says_so() {
        let root = TempDir::new("gone");
        let folder = root.0.join("unmounted");
        let scope = plugin_scope();
        assert_eq!(
            kept_path(&scope, &folder),
            Err("The workspace folder isn't there. Reconnect the drive or choose the folder again.".to_string())
        );
    }

    // Allowed by the path with links resolved (as a workspace folder kept
    // before is), kept by the linked path as
    // `keep_workspace_folder` keeps it, then allowed again from what was
    // kept as `init` does.
    #[cfg(unix)]
    #[test]
    fn a_kept_folder_picked_through_a_link_takes_a_run_by_that_path_now_and_after_a_restart() {
        let root = TempDir::new("kept-link");
        fs::create_dir_all(root.0.join("real").join("Notes")).unwrap();
        std::os::unix::fs::symlink(root.0.join("real"), root.0.join("home")).unwrap();
        let folder = root.0.join("home").join("Notes");
        let canonical = fs::canonicalize(&folder).unwrap();
        let scope = plugin_scope();
        allow_workspace_folder(&scope, &canonical).unwrap();
        assert_eq!(kept_path(&scope, &folder), Ok(canonical.clone()));
        allow_by_both_paths(&scope, &folder).unwrap();
        assert_run_allowed(&scope, &folder);
        fs::remove_dir_all(folder.join(META)).unwrap();
        fs::remove_file(folder.join("Note.md")).unwrap();
        fs::remove_file(folder.join("Note.md.aquamarine-tmp")).unwrap();
        let restarted = plugin_scope();
        allow_kept(&restarted, &Kept::Both { path: folder.clone(), canonical }).unwrap();
        assert_run_allowed(&restarted, &folder);
    }

    #[cfg(unix)]
    #[test]
    fn a_kept_path_whose_link_was_changed_since_is_not_allowed_after_a_restart() {
        let root = TempDir::new("retargeted");
        fs::create_dir_all(root.0.join("real").join("Notes")).unwrap();
        fs::create_dir_all(root.0.join("other").join("Notes")).unwrap();
        fs::write(root.0.join("other").join("Notes").join("secret.md"), "x").unwrap();
        std::os::unix::fs::symlink(root.0.join("real"), root.0.join("home")).unwrap();
        let folder = root.0.join("home").join("Notes");
        let kept = Kept::Both { path: folder.clone(), canonical: fs::canonicalize(&folder).unwrap() };
        fs::remove_file(root.0.join("home")).unwrap();
        std::os::unix::fs::symlink(root.0.join("other"), root.0.join("home")).unwrap();
        let restarted = plugin_scope();
        allow_kept(&restarted, &kept).unwrap();
        assert!(!restarted.is_allowed(folder.join("secret.md")));
        assert!(!restarted.is_allowed(folder.join("New.md")));
        assert!(!restarted.is_allowed(root.0.join("other").join("Notes").join("secret.md")));
        assert!(restarted.is_allowed(root.0.join("real").join("Notes").join("Note.md")));
    }

    #[test]
    fn a_folder_name_is_one_ordinary_component() {
        for name in ["Notes", "My notes", "notes.v2"] {
            assert!(single_name(name), "{name}");
        }
        for name in ["", ".", "..", "a/b", "../x", "/abs"] {
            assert!(!single_name(name), "{name}");
        }
    }
}
