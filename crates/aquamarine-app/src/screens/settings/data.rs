//! The Data tab (docs/behaviour/notes/import-and-export.md) over
//! `DataState` in ui/settings/data.slint.
//!
//! The JSON export comes from the server. The Markdown zip is built on
//! this device with the workspace folder's file names, since the transport
//! carries text only; it also works for an encrypted workspace, which the
//! server's zip refuses. Import always runs on this device through
//! `workspace_folder::import`: the plan is shown in a dialog, and nothing is
//! written until "Import" is pressed. Both save and pick through the system
//! dialogs of `crate::picker`.

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::io::{Cursor, Read, Write as _};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::Duration;

use aquamarine_core::store::Method;
use aquamarine_core::workspace_folder::files::{page_markdown, page_path};
use aquamarine_core::workspace_folder::import::{
    self, Action, ImportFile, Imported, MAX_FILES, MAX_NOTE_BYTES, Plan, Skip,
};
use serde_json::Value;
use slint::{ComponentHandle, ModelRc, SharedString, Timer, TimerMode, VecModel};

use super::{note, spawn};
use crate::screens::Context;
use crate::{AppStore, AppWindow, DataState, ToastKind};

pub(super) fn show(window: &AppWindow, cx: &Context, shown: bool) {
    let g = window.global::<DataState>();
    g.set_shown(shown);
    if !shown {
        return;
    }
    let data = Rc::new(Data {
        cx: cx.clone(),
        plan: RefCell::default(),
        progress: Timer::default(),
    });
    let d = data.clone();
    g.on_download(move |format| {
        let d = d.clone();
        spawn(async move { d.download(&format).await });
    });
    let d = data.clone();
    g.on_choose_files(move || {
        let d = d.clone();
        spawn(async move { d.choose().await });
    });
    let d = data.clone();
    g.on_apply(move || {
        let d = d.clone();
        spawn(async move { d.apply().await });
    });
    g.on_cancel(move || {
        data.plan.borrow_mut().take();
    });
}

struct Data {
    cx: Context,
    plan: RefCell<Option<Plan>>,
    progress: Timer,
}

impl Data {
    fn state(&self, f: impl FnOnce(&DataState)) {
        if let Some(window) = self.cx.window.upgrade() {
            f(&window.global::<DataState>());
        }
    }

    fn note(&self, text: &str, kind: ToastKind) {
        if let Some(window) = self.cx.window.upgrade() {
            note(&window, text, kind);
        }
    }

    async fn download(&self, format: &str) {
        let mut busy = false;
        self.state(|g| busy = g.get_preparing() != "");
        if busy {
            return;
        }
        self.state(|g| g.set_preparing(format.into()));
        let store = &self.cx.store;
        let workspace = slug(&store.me().map(|me| me.account.name).unwrap_or_default());
        let date = chrono::Local::now().date_naive();
        let file = match format {
            "zip" => markdown_zip(store)
                .await
                .map(|bytes| (format!("{workspace}-notes-{date}.zip"), bytes)),
            _ => store
                .request::<(), Value>(Method::Get, "/settings/export", &[], None)
                .await
                .map(|json| {
                    let text = serde_json::to_string_pretty(&json).expect("JSON serializes");
                    (format!("aquamarine-{workspace}-{date}.json"), text.into_bytes())
                })
                .map_err(|e| e.message),
        };
        match file {
            Ok((name, bytes)) => {
                if let Some(path) = self.cx.picker.save("Save export", &name).await {
                    let saved = file_name(&path);
                    let written = off_thread(move || {
                        std::fs::write(&path, bytes).map_err(|e| format!("Could not save: {e}"))
                    })
                    .await;
                    match written {
                        Ok(()) => self.note(&format!("Saved {saved}"), ToastKind::Info),
                        Err(message) => self.note(&message, ToastKind::Error),
                    }
                }
            }
            Err(message) => self.note(&message, ToastKind::Error),
        }
        self.state(|g| g.set_preparing(SharedString::new()));
    }

    async fn choose(&self) {
        let paths = self.cx.picker.files("Choose files to import", &["zip", "md"]).await;
        if paths.is_empty() {
            return;
        }
        self.state(|g| g.set_reading(true));
        let planned = match off_thread(move || read_files(&paths)).await {
            Ok(files) => import::preview(&*self.cx.store, files)
                .await
                .map_err(|e| e.to_string()),
            Err(message) => Err(message),
        };
        self.state(|g| g.set_reading(false));
        let plan = match planned {
            Ok(plan) => plan,
            Err(message) => return self.note(&message, ToastKind::Error),
        };
        let notes = plan
            .items
            .iter()
            .filter(|i| !matches!(i.action, Action::Skip(Skip::NotNote)))
            .count();
        if notes == 0 {
            return self.note("No Markdown notes found.", ToastKind::Info);
        }
        let rows: Vec<ModelRc<SharedString>> = plan
            .items
            .iter()
            .filter_map(|item| {
                let result = result(&item.action)?;
                let cells = vec![SharedString::from(item.path.as_str()), result.into()];
                Some(ModelRc::new(VecModel::from(cells)))
            })
            .collect();
        let summary = summary(&plan);
        let (overwrites, writes) = (plan.overwrites(), plan.creates() + plan.overwrites());
        *self.plan.borrow_mut() = Some(plan);
        self.state(|g| {
            g.set_summary(summary.into());
            g.set_plan(ModelRc::new(VecModel::from(rows)));
            g.set_overwrites(overwrites as i32);
            g.set_can_apply(writes > 0);
            g.set_sending(false);
            g.set_plans(g.get_plans().wrapping_add(1));
        });
    }

    /// Writes the plan through the queue and sends it, with the bar
    /// following the queue.
    async fn apply(self: Rc<Self>) {
        let Some(plan) = self.plan.borrow_mut().take() else {
            return;
        };
        let store = self.cx.store.clone();
        let too_large = plan
            .items
            .iter()
            .filter(|i| i.action == Action::Skip(Skip::TooLarge))
            .count();
        let before = store.status().unsent;
        let done = import::apply(&*store, plan);
        (self.cx.changed)();
        let total = store.status().unsent.saturating_sub(before);
        self.state(|g| {
            g.set_sending(true);
            g.set_sent(0.0);
            g.set_total(total as f32);
        });
        let weak = Rc::downgrade(&self);
        self.progress
            .start(TimerMode::Repeated, Duration::from_millis(100), move || {
                if let Some(data) = weak.upgrade() {
                    let left = data.cx.store.status().unsent.saturating_sub(before);
                    data.state(|g| g.set_sent(total.saturating_sub(left) as f32));
                }
            });
        store.flush().await;
        self.progress.stop();
        (self.cx.changed)();
        let waiting = store.status().unsent > before;
        self.state(|g| {
            g.set_sending(false);
            g.set_closes(g.get_closes().wrapping_add(1));
        });
        let mut text = counts(done, too_large);
        if waiting {
            text.push_str(" They are sent when the server can be reached.");
        }
        self.note(&text, ToastKind::Info);
    }
}

/// The workspace name as the server writes it in file names: lowercase
/// ASCII letters and digits joined by "-".
fn slug(name: &str) -> String {
    let words: Vec<String> = name
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_ascii_lowercase)
        .collect();
    if words.is_empty() {
        "workspace".into()
    } else {
        words.join("-")
    }
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// One `.md` file per active note at its workspace folder path; locked
/// notes are left out. Bodies not on this device are fetched.
async fn markdown_zip(store: &AppStore) -> Result<Vec<u8>, String> {
    let pages: BTreeMap<String, _> = store
        .pages()
        .into_iter()
        .map(|p| (p.id().to_string(), p))
        .collect();
    let mut taken = BTreeSet::new();
    let mut files = Vec::new();
    for page in pages.values() {
        if !page.is_note() || page.fields.archived_at.is_some() || page.locked() {
            continue;
        }
        let path = page_path(page, &pages, &mut taken);
        let page = match page.body() {
            Some(_) => page.clone(),
            None => store.load_page(page.id()).await.map_err(|e| e.message)?,
        };
        if let Some(text) = page_markdown(&page) {
            files.push((path, text));
        }
    }
    off_thread(move || {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (path, text) in files {
            zip.start_file(path, options).map_err(|e| e.to_string())?;
            zip.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        }
        zip.finish()
            .map(Cursor::into_inner)
            .map_err(|e| e.to_string())
    })
    .await
}

/// Runs `f` on a thread, so a large zip or file does not hold up the
/// window.
async fn off_thread<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    crate::off_thread(f)
        .await
        .unwrap_or_else(|| Err("The import stopped unexpectedly.".into()))
}

fn is_ext(path: &str, ext: &str) -> bool {
    path.rsplit_once('.')
        .is_some_and(|(_, e)| e.eq_ignore_ascii_case(ext))
}

/// Reads at most one byte past the limit, which is enough for the plan to
/// call the file too large.
fn read_limited(reader: impl Read) -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader
        .take(MAX_NOTE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// The `.md` files to import: a zip's entries when a zip was chosen (the
/// other files are then left out), else the chosen files by name.
fn read_files(paths: &[PathBuf]) -> Result<Vec<ImportFile>, String> {
    let io = |e: std::io::Error| e.to_string();
    let Some(zip) = paths.iter().find(|p| is_ext(&p.to_string_lossy(), "zip")) else {
        return paths
            .iter()
            .map(|path| {
                Ok(ImportFile {
                    path: file_name(path),
                    bytes: read_limited(std::fs::File::open(path).map_err(io)?).map_err(io)?,
                })
            })
            .collect();
    };
    let file = std::fs::File::open(zip).map_err(io)?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|_| "That file is not a zip archive.".to_string())?;
    if archive.len() > MAX_FILES {
        return Err(format!("The archive has more than {MAX_FILES} files."));
    }
    let mut files = Vec::new();
    for i in 0..archive.len() {
        let entry = archive
            .by_index(i)
            .map_err(|_| "That file is not a zip archive.".to_string())?;
        let path = entry
            .name()
            .map_err(|_| "That file is not a zip archive.".to_string())?
            .to_string();
        if !entry.is_file() || !is_ext(&path, "md") {
            continue;
        }
        files.push(ImportFile {
            path,
            bytes: read_limited(entry).map_err(io)?,
        });
    }
    Ok(files)
}

/// The Result column; `None` for files that are not notes.
fn result(action: &Action) -> Option<&'static str> {
    Some(match action {
        Action::Create { .. } => "New note",
        Action::Overwrite { .. } => "Replaces the note's text",
        Action::Skip(Skip::Unchanged) => "Unchanged",
        Action::Skip(Skip::TooLarge) => "Skipped: over 2 MB",
        Action::Skip(Skip::NotText) => "Skipped: not UTF-8 text",
        Action::Skip(Skip::NoTitle) => "Skipped: no title",
        Action::Skip(Skip::Replaced) => "Skipped: a later file has this name",
        Action::Skip(Skip::NotNote) => return None,
    })
}

/// "3 new notes, 1 overwritten, 2 unchanged, 1 skipped."
fn summary(plan: &Plan) -> String {
    let unchanged = plan
        .items
        .iter()
        .filter(|i| i.action == Action::Skip(Skip::Unchanged))
        .count();
    let skipped = plan
        .items
        .iter()
        .filter(|i| matches!(i.action, Action::Skip(s) if s != Skip::Unchanged && s != Skip::NotNote))
        .count();
    let new = plan.creates();
    let mut parts = Vec::new();
    if new > 0 {
        parts.push(format!("{new} new {}", if new == 1 { "note" } else { "notes" }));
    }
    for (n, what) in [
        (plan.overwrites(), "overwritten"),
        (unchanged, "unchanged"),
        (skipped, "skipped"),
    ] {
        if n > 0 {
            parts.push(format!("{n} {what}"));
        }
    }
    format!("{}.", parts.join(", "))
}

/// The result note: "12 pages added, 3 updated, 1 skipped as too large."
fn counts(done: Imported, too_large: usize) -> String {
    let mut parts = Vec::new();
    if done.created > 0 {
        let pages = if done.created == 1 { "page" } else { "pages" };
        parts.push(format!("{} {pages} added", done.created));
    }
    if done.updated > 0 {
        parts.push(format!("{} updated", done.updated));
    }
    if too_large > 0 {
        parts.push(format!("{too_large} skipped as too large"));
    }
    if parts.is_empty() {
        return "No Markdown notes found.".into();
    }
    format!("{}.", parts.join(", "))
}
