//! The workspace folder: the desktop app's copy of the notes as Markdown
//! files in a folder on the user's disk, read back when they change
//! (docs/behaviour/workspace-folder/workspace-folder.md). Each workspace
//! has its own folder. The web app has none, and the store never needs
//! one.
//!
//! The client implements [`Folder`] over the disk and calls [`run`] when
//! the store or a file changes. A run reads the folder first (pull), then
//! writes the store to it (mirror), so an edit made on disk is not
//! overwritten. The index records a hash of what each file last held, so
//! the app's own writes read back as unchanged and are not sent again.
//!
//! Notes of an encrypted workspace are written decrypted, as plain
//! Markdown, and edits read from files are sealed by the store when sent.
//! A note locked on this device has no body here: its file is neither
//! written nor removed.
pub mod files;
pub mod import;
mod index;

use std::collections::{BTreeMap, BTreeSet};
use std::future::Future;

use crate::links::{self, LinkIndex};
use crate::store::{
    Clock, Keys, NotePage, PageAction, PageEdit, Storage, Store, Transport, Write, is_local,
};
use files::{dir_of, hash, is_note_path, page_markdown, page_path, title_from_path, tree_path};
use index::{Entry, Index};

pub use index::owner;

/// What the client's folder reported going wrong, as its text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FolderError(pub String);

impl std::fmt::Display for FolderError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for FolderError {}

/// The workspace folder on disk. Paths are from the folder's root, with
/// "/" between names.
pub trait Folder {
    /// Every file, at any depth.
    fn list(&self) -> impl Future<Output = Result<Vec<String>, FolderError>>;
    /// `None` when there is no such file.
    fn read(&self, path: &str) -> impl Future<Output = Result<Option<String>, FolderError>>;
    /// Replaces the file whole, so no reader sees half of it, and makes
    /// its directories.
    fn write(&self, path: &str, text: &str) -> impl Future<Output = Result<(), FolderError>>;
    /// Moves a file, making the directories `to` needs.
    fn rename(&self, from: &str, to: &str) -> impl Future<Output = Result<(), FolderError>>;
    /// Removes a file. One already gone is not an error.
    fn remove(&self, path: &str) -> impl Future<Output = Result<(), FolderError>>;
}

/// A file move the client's watcher saw. Without it, a moved file whose
/// text also changed reads as one note's file deleted and a new one made.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Moved {
    pub from: String,
    pub to: String,
}

/// A file and its note both changed since the last run. The note took the
/// file's text, and its earlier body was kept as the new note `copy_id`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConflictCopy {
    pub page_id: String,
    pub copy_id: String,
    pub title: String,
}

/// What a run did.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Report {
    /// Notes made from new files.
    pub created: usize,
    /// Folder pages made for the directories of new files.
    pub folders: usize,
    /// Notes whose body a changed file replaced.
    pub updated: usize,
    /// Notes renamed or moved because their file was.
    pub renamed: usize,
    /// Notes put in the trash because their file was deleted.
    pub archived: usize,
    /// Files written.
    pub written: usize,
    /// Files moved because their note's title or parent changed.
    pub moved: usize,
    /// Files removed because their note went to the trash or is gone.
    pub removed: usize,
    /// Announce each, as the store's conflict copies are.
    pub conflicts: Vec<ConflictCopy>,
}

/// One run: reads the folder into the store, then writes the store to the
/// folder. `moved` are the file moves seen since the last run.
pub async fn run<S: Storage, T: Transport, K: Keys, C: Clock>(
    folder: &impl Folder,
    store: &Store<S, T, K, C>,
    moved: &[Moved],
) -> Result<Report, FolderError> {
    let Some(account) = store.account() else {
        return Err(FolderError("No workspace is open.".into()));
    };
    let mut index = Index::read(folder, &account).await?;
    follow_ids(&mut index, store);
    let mut report = Report::default();
    pull(folder, store, &mut index, moved, &mut report).await?;
    mirror(folder, store, &mut index, &mut report).await?;
    index.write(folder).await?;
    Ok(report)
}

/// Notes made here are indexed under their local id until the server
/// gives them one.
fn follow_ids<S: Storage, T: Transport, K: Keys, C: Clock>(
    index: &mut Index,
    store: &Store<S, T, K, C>,
) {
    let pages = std::mem::take(&mut index.pages);
    index.pages = pages
        .into_iter()
        .map(|(id, mut entry)| {
            entry.parent = entry.parent.map(|p| store.server_id(&p));
            (store.server_id(&id), entry)
        })
        .collect();
}

fn pages_by_id<S: Storage, T: Transport, K: Keys, C: Clock>(
    store: &Store<S, T, K, C>,
) -> BTreeMap<String, NotePage> {
    store
        .pages()
        .into_iter()
        .map(|p| (p.id().to_string(), p))
        .collect()
}

/// The note's body, fetched when the page list left it out. `None` while
/// it is locked or cannot be fetched.
async fn with_body<S: Storage, T: Transport, K: Keys, C: Clock>(
    store: &Store<S, T, K, C>,
    page: NotePage,
) -> Option<NotePage> {
    if page.body().is_some() {
        return Some(page);
    }
    if page.locked() {
        return None;
    }
    store.load_page(page.id()).await.ok()
}

/// Whether the note changed since its file was last in step with it.
fn note_changed(entry: &Entry, page: &NotePage) -> bool {
    let Some(body) = page.body() else {
        return false;
    };
    match &entry.body {
        Some(b) => *b != hash(body),
        // The earlier client's index holds only the file's hash.
        None => {
            hash(body) != entry.hash && page_markdown(page).is_none_or(|m| hash(&m) != entry.hash)
        }
    }
}

/// Folder pages and notes by their directory path, lowercased, to place
/// notes from files under. Folders come before notes of the same path.
struct Dirs {
    by_path: BTreeMap<String, String>,
}

impl Dirs {
    fn new(pages: &BTreeMap<String, NotePage>) -> Dirs {
        let mut by_path = BTreeMap::new();
        for want_folder in [true, false] {
            for page in pages.values() {
                let kind = page.fields.kind.as_str();
                if page.fields.archived_at.is_some()
                    || kind == "section"
                    || (kind == "folder") != want_folder
                    || page.title().is_none()
                {
                    continue;
                }
                by_path
                    .entry(tree_path(page, pages).to_lowercase())
                    .or_insert_with(|| page.id().to_string());
            }
        }
        Dirs { by_path }
    }

    /// The page directory `dir` stands for, made as a folder page (with
    /// its parents) when there is none.
    fn parent_for<S: Storage, T: Transport, K: Keys, C: Clock>(
        &mut self,
        store: &Store<S, T, K, C>,
        dir: &str,
        report: &mut Report,
    ) -> Option<String> {
        if dir.is_empty() {
            return None;
        }
        if let Some(id) = self.by_path.get(&dir.to_lowercase()) {
            return Some(store.server_id(id));
        }
        let parent = self.parent_for(store, dir_of(dir), report);
        let title = dir.rsplit('/').next().unwrap_or(dir).to_string();
        let id = store.write(Write::CreatePage {
            id: String::new(),
            page_kind: "folder".into(),
            parent_id: parent,
            title,
            body: String::new(),
        })?;
        report.folders += 1;
        self.by_path.insert(dir.to_lowercase(), id.clone());
        Some(id)
    }
}

async fn pull<S: Storage, T: Transport, K: Keys, C: Clock>(
    folder: &impl Folder,
    store: &Store<S, T, K, C>,
    index: &mut Index,
    moved: &[Moved],
    report: &mut Report,
) -> Result<(), FolderError> {
    let note_files: BTreeSet<String> = folder
        .list()
        .await?
        .into_iter()
        .filter(|p| is_note_path(p))
        .collect();
    if note_files.is_empty() && !index.pages.is_empty() {
        // A folder whose disk is not mounted reads as empty; archiving
        // every note then would empty the workspace.
        return Err(FolderError(
            "The workspace folder has no notes in it. Nothing was changed.".into(),
        ));
    }
    let pages = pages_by_id(store);
    let mut dirs = Dirs::new(&pages);

    let mut relocated: BTreeSet<String> = BTreeSet::new();
    for m in moved {
        if note_files.contains(&m.to)
            && index.at(&m.to).is_none()
            && let Some(id) = index.at(&m.from)
        {
            index.pages.get_mut(&id).expect("found above").path = m.to.clone();
            relocated.insert(id);
        }
    }

    let known: BTreeSet<String> = index.pages.values().map(|e| e.path.clone()).collect();
    let mut missing: Vec<String> = index
        .pages
        .iter()
        .filter(|(_, e)| !note_files.contains(&e.path))
        .map(|(id, _)| id.clone())
        .collect();
    let mut new_files = Vec::new();
    for path in note_files.iter().filter(|p| !known.contains(*p)) {
        let Some(text) = folder.read(path).await? else {
            continue;
        };
        // A file moved without the watcher seeing it still holds what was
        // last written to the old path.
        let h = hash(&text);
        if let Some(at) = missing.iter().position(|id| index.pages[id].hash == h) {
            let id = missing.remove(at);
            index
                .pages
                .get_mut(&id)
                .expect("missing ids are indexed")
                .path = path.clone();
            relocated.insert(id);
        } else {
            new_files.push((path.clone(), text));
        }
    }

    for id in missing {
        index.pages.remove(&id);
        if pages
            .get(&id)
            .is_some_and(|p| p.fields.archived_at.is_none())
        {
            store.write(Write::Page {
                id,
                action: PageAction::Archive {
                    confirm_takedown: false,
                },
            });
            report.archived += 1;
        }
    }

    let link_index = LinkIndex::new(&store.pages());
    for id in relocated {
        let path = index.pages[&id].path.clone();
        let Some(page) = store.page(&id) else {
            continue;
        };
        let title = title_from_path(&path);
        let parent = dirs.parent_for(store, dir_of(&path), report);
        if page.title() != Some(title.as_str()) {
            links::rename_note(store, &link_index, &id, &title).await;
        }
        if page.fields.parent_id != parent {
            store.write(Write::UpdatePage {
                id: id.clone(),
                edit: PageEdit {
                    parent_id: Some(parent.clone()),
                    ..PageEdit::default()
                },
            });
        }
        let entry = index.pages.get_mut(&id).expect("relocated ids are indexed");
        entry.title = store.page(&id).and_then(|p| p.title().map(str::to_string));
        entry.parent = parent;
        report.renamed += 1;
    }

    for (path, text) in new_files {
        let parent = dirs.parent_for(store, dir_of(&path), report);
        let title = title_from_path(&path);
        let Some(id) = store.write(Write::CreatePage {
            id: String::new(),
            page_kind: "page".into(),
            parent_id: parent.clone(),
            title: title.clone(),
            body: text.clone(),
        }) else {
            continue;
        };
        index.pages.insert(
            id,
            Entry {
                path,
                hash: hash(&text),
                updated_at: None,
                title: Some(title),
                parent,
                body: Some(hash(&text)),
            },
        );
        report.created += 1;
    }

    let ids: Vec<String> = index.pages.keys().cloned().collect();
    for id in ids {
        let entry = &index.pages[&id];
        if !note_files.contains(&entry.path) {
            continue;
        }
        let Some(text) = folder.read(&entry.path).await? else {
            continue;
        };
        if hash(&text) == entry.hash {
            continue;
        }
        let Some(page) = store.page(&id) else {
            continue;
        };
        let Some(page) = with_body(store, page).await else {
            continue;
        };
        let body = page.body().expect("with_body has a body");
        let entry = index.pages.get_mut(&id).expect("listed above");
        if text != body {
            if note_changed(entry, &page) {
                let title = format!(
                    "{} (conflict copy)",
                    page.title().filter(|t| !t.is_empty()).unwrap_or("Untitled")
                );
                if let Some(copy_id) = store.write(Write::CreatePage {
                    id: String::new(),
                    page_kind: "page".into(),
                    parent_id: None,
                    title: title.clone(),
                    body: body.to_string(),
                }) {
                    report.conflicts.push(ConflictCopy {
                        page_id: id.clone(),
                        copy_id,
                        title,
                    });
                }
            }
            store.write(Write::UpdatePage {
                id: id.clone(),
                edit: PageEdit {
                    body: Some(text.clone()),
                    base: store.page_base(&id),
                    ..PageEdit::default()
                },
            });
            report.updated += 1;
        }
        entry.hash = hash(&text);
        entry.body = Some(hash(&text));
    }
    Ok(())
}

async fn mirror<S: Storage, T: Transport, K: Keys, C: Clock>(
    folder: &impl Folder,
    store: &Store<S, T, K, C>,
    index: &mut Index,
    report: &mut Report,
) -> Result<(), FolderError> {
    let pages = pages_by_id(store);
    let synced = store.status().synced_at.is_some();

    for (id, entry) in index.pages.clone() {
        let gone = match pages.get(&id) {
            Some(p) => p.fields.archived_at.is_some() || !p.is_note(),
            // A page the device has not heard of yet may still arrive; a
            // local id may only have lost track of the server's.
            None => synced && !is_local(&id) && !orphan_has_note(&entry, &pages, index),
        };
        if gone {
            folder.remove(&entry.path).await?;
            index.pages.remove(&id);
            report.removed += 1;
        }
    }

    let notes: Vec<&NotePage> = pages
        .values()
        .filter(|p| p.is_note() && p.fields.archived_at.is_none() && !p.locked())
        .collect();

    // A note whose id the index lost (made here, then given an id by the
    // server after the device forgot the pairing) takes its old entry back
    // by title and parent.
    for page in &notes {
        if index.pages.contains_key(page.id()) {
            continue;
        }
        let orphan = index
            .pages
            .iter()
            .find(|(id, e)| !pages.contains_key(*id) && same_place(e, page))
            .map(|(id, _)| id.clone());
        if let Some(orphan) = orphan {
            let entry = index.pages.remove(&orphan).expect("found above");
            index.pages.insert(page.id().to_string(), entry);
        }
    }

    // Files of locked notes keep their paths too.
    let note_ids: BTreeSet<&str> = notes.iter().map(|p| p.id()).collect();
    let mut taken: BTreeSet<String> = index
        .pages
        .iter()
        .filter(|(id, e)| {
            !note_ids.contains(id.as_str()) || pages.get(*id).is_some_and(|p| same_place(e, p))
        })
        .map(|(_, e)| e.path.to_lowercase())
        .collect();
    // A note "Inbox" under "Tasks" must not overwrite a task list's file.
    taken.extend(files::TASK_LISTS.iter().map(|p| p.to_lowercase()));
    let mut paths: BTreeMap<String, String> = BTreeMap::new();
    for page in &notes {
        let path = match index.pages.get(page.id()) {
            Some(e) if same_place(e, page) => e.path.clone(),
            _ => page_path(page, &pages, &mut taken),
        };
        paths.insert(page.id().to_string(), path);
    }

    for page in notes {
        let id = page.id().to_string();
        let path = paths.remove(&id).expect("every note has a path");
        let Some(page) = with_body(store, page.clone()).await else {
            continue;
        };
        let text = page_markdown(&page).expect("with_body has a body");
        let body_hash = hash(page.body().expect("with_body has a body"));
        let place = |entry: &mut Entry| {
            entry.title = page.title().map(str::to_string);
            entry.parent = page.fields.parent_id.clone();
            entry.updated_at = Some(page.fields.updated_at.clone());
        };
        match index.pages.get_mut(&id) {
            Some(entry) => {
                if entry.path != path {
                    folder.rename(&entry.path, &path).await?;
                    entry.path = path.clone();
                    report.moved += 1;
                }
                if note_changed(entry, &page) {
                    folder.write(&path, &text).await?;
                    entry.hash = hash(&text);
                    report.written += 1;
                }
                entry.body = Some(body_hash);
                place(entry);
            }
            None => {
                folder.write(&path, &text).await?;
                report.written += 1;
                let mut entry = Entry {
                    path,
                    hash: hash(&text),
                    updated_at: None,
                    title: None,
                    parent: None,
                    body: Some(body_hash),
                };
                place(&mut entry);
                index.pages.insert(id, entry);
            }
        }
    }
    Ok(())
}

/// The file stays where it is while its note keeps its title and parent.
fn same_place(entry: &Entry, page: &NotePage) -> bool {
    entry.title.as_deref() == page.title() && entry.parent == page.fields.parent_id
}

/// An entry under an id the store does not have, whose note is in the
/// store under another id: kept so that note takes it back.
fn orphan_has_note(entry: &Entry, pages: &BTreeMap<String, NotePage>, index: &Index) -> bool {
    pages.values().any(|p| {
        p.is_note()
            && p.fields.archived_at.is_none()
            && !index.pages.contains_key(p.id())
            && same_place(entry, p)
    })
}
