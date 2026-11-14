//! The workspace folder on this device
//! (docs/behaviour/workspace-folder/workspace-folder.md): the folder saved
//! for each workspace, the core's `Folder` over the disk, and mirror runs
//! 300 ms after the store changes. Every sync also starts a run, so edits
//! made to the files are read within one sync interval; there is no file
//! watcher. The state shows in `FolderState` (ui/settings/folder.slint).

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::Duration;

use aquamarine_core::store::Clock;
use aquamarine_core::workspace_folder::files::file_name;
use aquamarine_core::workspace_folder::{self as wf, Folder, FolderError};
use serde::{Deserialize, Serialize};
use slint::{ComponentHandle, Timer, TimerMode};

use crate::storage::Files;
use crate::{AppStore, AppWindow, FolderState, SystemClock};

/// The `Files` key of the saved folders, by workspace id.
const SAVED: &str = "workspace_folders";
const WAIT: Duration = Duration::from_millis(300);

#[derive(Serialize, Deserialize, Clone, Debug)]
struct Saved {
    path: PathBuf,
    /// The workspace's name when the folder was chosen, for the refusal
    /// of another workspace's folder.
    name: String,
}

#[derive(Clone, Debug, PartialEq)]
enum Status {
    NotYet,
    Writing,
    Mirrored(i64),
    Failed(String),
}

pub(crate) struct WorkspaceFolder {
    files: Files,
    window: slint::Weak<AppWindow>,
    timer: Timer,
    /// One run at a time across workspaces; `again` asks for one more.
    running: Cell<bool>,
    again: Cell<bool>,
    /// By workspace id; a workspace missing here is `NotYet`.
    status: RefCell<HashMap<String, Status>>,
    /// Hands a run's store writes to the screens; set by the shell.
    after: RefCell<Option<Rc<dyn Fn()>>>,
}

impl WorkspaceFolder {
    pub(crate) fn new(files: Files, window: slint::Weak<AppWindow>) -> Rc<WorkspaceFolder> {
        Rc::new(WorkspaceFolder {
            files,
            window,
            timer: Timer::default(),
            running: Cell::new(false),
            again: Cell::new(false),
            status: RefCell::default(),
            after: RefCell::default(),
        })
    }

    fn set_status(&self, account: &str, status: Status) {
        self.status.borrow_mut().insert(account.to_string(), status);
    }

    pub(crate) fn set_after(&self, after: Rc<dyn Fn()>) {
        *self.after.borrow_mut() = Some(after);
    }

    fn saved(&self) -> BTreeMap<String, Saved> {
        self.files
            .get(SAVED)
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default()
    }

    fn save(&self, saved: &BTreeMap<String, Saved>) -> Result<(), String> {
        let text = serde_json::to_string(saved).expect("saved folders serialize");
        self.files.set(SAVED, &text).map_err(|e| e.0)
    }

    /// The folder saved for workspace `account` on this device.
    pub(crate) fn path(&self, account: &str) -> Option<PathBuf> {
        self.saved().remove(account).map(|s| s.path)
    }

    /// Makes `<parent>/<workspace name>` the workspace's folder.
    pub(crate) fn new_folder(
        self: &Rc<Self>,
        store: &Rc<AppStore>,
        parent: &Path,
    ) -> Result<(), String> {
        let name = store.me().map(|me| me.account.name).unwrap_or_default();
        self.choose(store, &parent.join(file_name(&name)))
    }

    /// Makes `path` the workspace's folder, creating it when missing, and
    /// mirrors into it. The folder it had before keeps its files.
    pub(crate) fn choose(self: &Rc<Self>, store: &Rc<AppStore>, path: &Path) -> Result<(), String> {
        let Some(account) = store.account() else {
            return Ok(());
        };
        let path = trimmed(path);
        let mut saved = self.saved();
        if let Some((_, other)) = saved
            .iter()
            .find(|(id, s)| **id != account && trimmed(&s.path) == path)
        {
            return Err(format!(
                "That folder belongs to {}. Each workspace needs its own folder.",
                other.name
            ));
        }
        std::fs::create_dir_all(&path).map_err(|e| format!("Could not make the folder: {e}"))?;
        let name = store.me().map(|me| me.account.name).unwrap_or_default();
        self.set_status(&account, Status::NotYet);
        saved.insert(account, Saved { path, name });
        self.save(&saved)?;
        self.show(store);
        self.clone().start(store.clone());
        Ok(())
    }

    /// Stops mirroring this workspace; the folder keeps its files.
    pub(crate) fn stop(&self, store: &Rc<AppStore>) -> Result<(), String> {
        let Some(account) = store.account() else {
            return Ok(());
        };
        let mut saved = self.saved();
        if saved.remove(&account).is_some() {
            self.save(&saved)?;
        }
        self.timer.stop();
        self.set_status(&account, Status::NotYet);
        self.show(store);
        Ok(())
    }

    /// A run 300 ms from now, unless another change comes first.
    pub(crate) fn schedule(self: &Rc<Self>, store: &Rc<AppStore>) {
        if store.account().and_then(|a| self.path(&a)).is_none() {
            return;
        }
        let weak = Rc::downgrade(self);
        let store = store.clone();
        self.timer.start(TimerMode::SingleShot, WAIT, move || {
            if let Some(folder) = weak.upgrade() {
                folder.start(store.clone());
            }
        });
    }

    /// Runs now; "Retry".
    pub(crate) fn start(self: Rc<Self>, store: Rc<AppStore>) {
        if let Err(e) = slint::spawn_local(async move { self.run(store).await }) {
            eprintln!("aquamarine: could not start a task: {e}");
        }
    }

    async fn run(self: Rc<Self>, store: Rc<AppStore>) {
        let Some(account) = store.account() else {
            return;
        };
        let Some(root) = self.path(&account) else {
            return;
        };
        if self.running.get() {
            self.again.set(true);
            return;
        }
        if store.status().syncing {
            self.schedule(&store);
            return;
        }
        self.running.set(true);
        self.set_status(&account, Status::Writing);
        self.show(&store);
        let result = wf::run(&DiskFolder { root: root.clone() }, &store, &[]).await;
        self.running.set(false);
        if self.path(&account).as_ref() == Some(&root) {
            self.set_status(
                &account,
                match &result {
                    Ok(_) => Status::Mirrored(SystemClock.now_ms()),
                    Err(e) => Status::Failed(e.0.clone()),
                },
            );
            self.show(&store);
        }
        if let Ok(report) = result
            && report.created + report.folders + report.updated + report.renamed + report.archived
                > 0
        {
            self.changed();
            store.flush().await;
            self.changed();
        }
        if self.again.take() {
            self.schedule(&store);
        }
    }

    fn changed(&self) {
        let after = self.after.borrow().clone();
        if let Some(after) = after {
            after();
        }
    }

    /// Puts the workspace's folder and status in `FolderState`.
    pub(crate) fn show(&self, store: &AppStore) {
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let g = window.global::<FolderState>();
        let account = store.account();
        let path = account.as_ref().and_then(|a| self.path(a));
        let name = store.me().map(|me| me.account.name).unwrap_or_default();
        g.set_named(!name.is_empty());
        g.set_has_folder(path.is_some());
        g.set_path(path.as_deref().map(shown).unwrap_or_default().into());
        let status = account
            .and_then(|a| self.status.borrow().get(&a).cloned())
            .unwrap_or(Status::NotYet);
        g.set_failed(matches!(status, Status::Failed(_)));
        g.set_status(
            match status {
                Status::NotYet => "Not mirrored yet".to_string(),
                Status::Writing => "Writing".to_string(),
                Status::Mirrored(at) => format!(
                    "Mirrored {}",
                    crate::shell::relative(SystemClock.now_ms() - at)
                ),
                Status::Failed(text) => text,
            }
            .into(),
        );
    }
}

/// The path without a trailing separator, so "a/" and "a" are one folder.
fn trimmed(path: &Path) -> PathBuf {
    path.components().collect()
}

/// The path with the home folder as "~".
fn shown(path: &Path) -> String {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    match home.and_then(|h| path.strip_prefix(&h).ok().map(Path::to_path_buf)) {
        Some(rest) if rest.as_os_str().is_empty() => "~".into(),
        Some(rest) => format!("~/{}", rest.display()),
        None => path.display().to_string(),
    }
}

/// The core's `Folder` over a directory on disk. Each call runs on a
/// thread, so a large folder does not freeze the window; the core awaits
/// one call at a time, so they never overlap.
pub(crate) struct DiskFolder {
    pub root: PathBuf,
}

fn error(e: std::io::Error) -> FolderError {
    FolderError(e.to_string())
}

/// Runs `call` on a thread; only paths and text cross over.
async fn on_thread<R: Send + 'static>(
    call: impl FnOnce() -> std::io::Result<R> + Send + 'static,
) -> Result<R, FolderError> {
    crate::off_thread(call)
        .await
        .unwrap_or_else(|| Err(std::io::Error::other("The folder thread stopped.")))
        .map_err(error)
}

impl DiskFolder {
    fn at(&self, path: &str) -> PathBuf {
        path.split('/')
            .filter(|p| !p.is_empty())
            .fold(self.root.clone(), |at, p| at.join(p))
    }
}

fn list_into(dir: &Path, prefix: &str, out: &mut Vec<String>) -> std::io::Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        // Hidden entries are never notes; `.git` alone can be large.
        if name.starts_with('.') {
            continue;
        }
        let path = format!("{prefix}{name}");
        let kind = entry.file_type()?;
        if kind.is_dir() {
            list_into(&entry.path(), &format!("{path}/"), out)?;
        } else if kind.is_file() {
            out.push(path);
        }
    }
    Ok(())
}

impl Folder for DiskFolder {
    async fn list(&self) -> Result<Vec<String>, FolderError> {
        let root = self.root.clone();
        on_thread(move || {
            let mut out = Vec::new();
            if root.is_dir() {
                list_into(&root, "", &mut out)?;
            }
            Ok(out)
        })
        .await
    }

    async fn read(&self, path: &str) -> Result<Option<String>, FolderError> {
        let at = self.at(path);
        on_thread(move || match std::fs::read(at) {
            Ok(bytes) => Ok(String::from_utf8(bytes).ok()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e),
        })
        .await
    }

    async fn write(&self, path: &str, text: &str) -> Result<(), FolderError> {
        let (at, root, text) = (self.at(path), self.root.clone(), text.to_string());
        on_thread(move || {
            let dir = at.parent().unwrap_or(&root);
            std::fs::create_dir_all(dir)?;
            let name = at.file_name().unwrap_or_default().to_string_lossy();
            let partial = dir.join(format!(".{name}.partial"));
            std::fs::write(&partial, text)?;
            std::fs::rename(&partial, &at)
        })
        .await
    }

    async fn rename(&self, from: &str, to: &str) -> Result<(), FolderError> {
        let (from, to) = (self.at(from), self.at(to));
        on_thread(move || {
            if let Some(dir) = to.parent() {
                std::fs::create_dir_all(dir)?;
            }
            match std::fs::rename(from, to) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
                _ => Ok(()),
            }
        })
        .await
    }

    async fn remove(&self, path: &str) -> Result<(), FolderError> {
        let at = self.at(path);
        on_thread(move || match std::fs::remove_file(at) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        })
        .await
    }
}
