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
use tauri::{
    scope::fs::{Event, Scope},
    AppHandle, Manager, Runtime,
};
use tauri_plugin_fs::FsExt;

const FILE: &str = "workspace_folders.json";
const META: &str = ".aquamarine";

struct Folders(Mutex<Vec<PathBuf>>);

fn list_file<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join(FILE))
}

// On unix the scope requires a literal leading dot, so a folder's `**` grant
// leaves out its `.aquamarine` directory, where the workspace keeps its
// index. Whenever a folder is allowed with everything in it (at start, when
// one is made, or when one is picked in the dialog, before the webview can
// read it), its `.aquamarine` is allowed by name as well. Other dot paths
// such as `.git` stay closed.
fn allow_meta_with_folders(scope: &Scope) {
    let inner = scope.clone();
    scope.listen(move |event| {
        let Event::PathAllowed(path) = event else {
            return;
        };
        if path.file_name() == Some(META.as_ref()) || !inner.is_allowed(path.join("a").join("b")) {
            return;
        }
        let _ = inner.allow_directory(path.join(META), true);
    });
}

pub fn init<R: Runtime>(app: &AppHandle<R>) {
    let folders: Vec<PathBuf> = list_file(app)
        .ok()
        .and_then(|path| fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let scope = app.fs_scope();
    allow_meta_with_folders(&scope);
    for folder in &folders {
        let _ = scope.allow_directory(folder, true);
    }
    app.manage(Folders(Mutex::new(folders)));
}

fn save<R: Runtime>(app: &AppHandle<R>, folders: &[PathBuf]) -> Result<(), String> {
    let path = list_file(app)?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_vec(folders).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())
}

fn remember<R: Runtime>(app: &AppHandle<R>, folder: &Path) -> Result<(), String> {
    let state = app.state::<Folders>();
    let mut folders = state.0.lock().map_err(|e| e.to_string())?;
    if !folders.iter().any(|f| f == folder) {
        folders.push(folder.to_path_buf());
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
    app.fs_scope()
        .allow_directory(&folder, true)
        .map_err(|e| e.to_string())?;
    remember(&app, &folder)?;
    Ok(folder)
}

// Keeps a folder allowed after a restart. Only one whose contents are
// allowed already, as a folder picked in the dialog with them is, can be
// kept; a folder the parent's pick only lists is refused.
#[tauri::command]
pub fn keep_workspace_folder<R: Runtime>(app: AppHandle<R>, path: PathBuf) -> Result<(), String> {
    let inside = path.join("a").join("b");
    if !path.is_absolute() || !path.is_dir() || !app.fs_scope().is_allowed(&inside) {
        return Err("Choose the folder again.".into());
    }
    remember(&app, &path)
}

// Stops allowing a folder the workspace moved away from, from the next
// start on.
#[tauri::command]
pub fn forget_workspace_folder<R: Runtime>(app: AppHandle<R>, path: PathBuf) -> Result<(), String> {
    let state = app.state::<Folders>();
    let mut folders = state.0.lock().map_err(|e| e.to_string())?;
    let before = folders.len();
    folders.retain(|f| f != &path);
    if folders.len() != before {
        save(&app, &folders)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{allow_meta_with_folders, single_name};
    use tauri::{scope::fs::Scope, utils::config::FsScope};

    // Built as the fs plugin builds its scope, with no config. The paths do
    // not exist, so the scope matches them as written.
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

    #[cfg(unix)]
    #[test]
    fn a_folder_grant_opens_its_index_directory_and_no_other_dot_path() {
        let folder = "/nonexistent/aquamarine-test/Notes";
        let index = format!("{folder}/.aquamarine/index.json");

        let bare = plugin_scope();
        bare.allow_directory(folder, true).unwrap();
        assert!(!bare.is_allowed(&index));

        let scope = plugin_scope();
        allow_meta_with_folders(&scope);
        scope.allow_directory(folder, true).unwrap();
        assert!(scope.is_allowed(&index));
        assert!(scope.is_allowed(format!("{index}.aquamarine-tmp")));
        assert!(scope.is_allowed(format!("{folder}/Trip plan.md")));
        assert!(!scope.is_allowed(format!("{folder}/.git/config")));
        assert!(!scope.is_allowed(format!("{folder}/.aquamarine/.hidden")));
    }

    #[cfg(unix)]
    #[test]
    fn a_grant_of_only_the_folder_itself_opens_no_index_directory() {
        let parent = "/nonexistent/aquamarine-test";
        let scope = plugin_scope();
        allow_meta_with_folders(&scope);
        scope.allow_directory(parent, false).unwrap();
        scope.allow_file(format!("{parent}/export.md")).unwrap();
        assert!(!scope.is_allowed(format!("{parent}/.aquamarine/index.json")));
        assert!(!scope.is_allowed(format!("{parent}/export.md/.aquamarine/x")));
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
