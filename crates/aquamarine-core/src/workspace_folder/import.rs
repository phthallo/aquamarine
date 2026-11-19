//! Importing Markdown files as notes, read on this device and written
//! through the store's queue (docs/behaviour/notes/import-and-export.md).
//! [`preview`] says what an import would make, overwrite and skip;
//! nothing is written until [`apply`] is called with that plan. Unpacking
//! a zip into files is the client's.
use std::collections::BTreeMap;

use super::files::js_trim;
use super::with_body;
use crate::store::{Clock, Keys, NotePage, PageEdit, Storage, Store, Transport, Write};

pub const MAX_FILES: usize = 5000;
pub const MAX_NOTE_BYTES: usize = 2 * 1024 * 1024;
const MAX_TITLE: usize = 200;

/// A file to import, by its path inside what the user picked.
#[derive(Clone, Debug)]
pub struct ImportFile {
    pub path: String,
    pub bytes: Vec<u8>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ImportError {
    TooManyFiles,
    /// The workspace's notes are encrypted and this device has no key.
    NoKey,
}

impl std::fmt::Display for ImportError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            ImportError::TooManyFiles => "An import takes at most 5000 files.",
            ImportError::NoKey => {
                "Notes are end-to-end encrypted and this device has no key for them."
            }
        })
    }
}

impl std::error::Error for ImportError {}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Item {
    pub path: String,
    pub action: Action,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Action {
    /// A new note, under the folders named (made when missing).
    Create {
        folders: Vec<String>,
        title: String,
        body: String,
    },
    /// Replaces the body of note `page_id`, which was `base` when
    /// previewed; a change made since is kept as a conflict copy.
    Overwrite {
        page_id: String,
        title: String,
        body: String,
        base: String,
    },
    Skip(Skip),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Skip {
    /// Not a `.md` file, or hidden (a name starting with ".").
    NotNote,
    TooLarge,
    /// Not UTF-8 text.
    NotText,
    /// The file name is blank.
    NoTitle,
    /// The note already holds this text.
    Unchanged,
    /// A later file with the same title in the same folder replaces it.
    Replaced,
}

/// What an import would do, file by file, in the order given.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Plan {
    pub items: Vec<Item>,
}

impl Plan {
    fn count(&self, f: impl Fn(&Action) -> bool) -> usize {
        self.items.iter().filter(|i| f(&i.action)).count()
    }

    pub fn creates(&self) -> usize {
        self.count(|a| matches!(a, Action::Create { .. }))
    }

    pub fn overwrites(&self) -> usize {
        self.count(|a| matches!(a, Action::Overwrite { .. }))
    }

    pub fn skips(&self) -> usize {
        self.count(|a| matches!(a, Action::Skip(_)))
    }
}

/// What [`apply`] wrote.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Imported {
    pub created: usize,
    pub updated: usize,
    pub folders: usize,
}

fn cut(s: &str) -> String {
    js_trim(s).chars().take(MAX_TITLE).collect()
}

/// The page titled `name` (any case) directly under `parent`, among pages
/// that are folders or notes, not in the trash and open on this device.
fn child<'p>(
    pages: &'p [NotePage],
    parent: Option<&str>,
    name: &str,
    notes_only: bool,
) -> Option<&'p NotePage> {
    let name = name.to_lowercase();
    pages.iter().find(|p| {
        (p.is_note() || (!notes_only && p.fields.kind == "folder"))
            && p.fields.archived_at.is_none()
            && !p.locked()
            && p.fields.parent_id.as_deref() == parent
            && p.title().is_some_and(|t| t.to_lowercase() == name)
    })
}

/// The page the folders lead to, while each exists.
fn existing_folder(pages: &[NotePage], folders: &[String]) -> Option<Option<String>> {
    let mut parent: Option<String> = None;
    for name in folders {
        parent = Some(
            child(pages, parent.as_deref(), name, false)?
                .id()
                .to_string(),
        );
    }
    Some(parent)
}

/// Reads `files` and plans the import. Notes are matched by title, without
/// regard to case, among notes under the same parent; one holding other
/// text is overwritten.
pub async fn preview<S: Storage, T: Transport, K: Keys, C: Clock>(
    store: &Store<S, T, K, C>,
    files: Vec<ImportFile>,
) -> Result<Plan, ImportError> {
    if files.len() > MAX_FILES {
        return Err(ImportError::TooManyFiles);
    }
    if !store.can_write_pages() {
        return Err(ImportError::NoKey);
    }
    let pages = store.pages();
    let mut plan = Plan::default();
    // Lowercased folders and title to the item planned for them.
    let mut planned: BTreeMap<(Vec<String>, String), usize> = BTreeMap::new();
    for file in files {
        let path = file.path.replace('\\', "/");
        let path = path.trim_start_matches('/').to_string();
        let mut parts: Vec<&str> = path.split('/').filter(|p| !p.is_empty()).collect();
        let name = parts.pop().unwrap_or_default();
        let skip = |plan: &mut Plan, why| {
            plan.items.push(Item {
                path: path.clone(),
                action: Action::Skip(why),
            })
        };
        if !name.to_lowercase().ends_with(".md") || path.split('/').any(|p| p.starts_with('.')) {
            skip(&mut plan, Skip::NotNote);
            continue;
        }
        if file.bytes.len() > MAX_NOTE_BYTES {
            skip(&mut plan, Skip::TooLarge);
            continue;
        }
        let Ok(body) = String::from_utf8(file.bytes) else {
            skip(&mut plan, Skip::NotText);
            continue;
        };
        let title = cut(&name[..name.len() - 3]);
        if title.is_empty() {
            skip(&mut plan, Skip::NoTitle);
            continue;
        }
        let folders: Vec<String> = parts
            .iter()
            .map(|p| cut(p))
            .filter(|p| !p.is_empty())
            .collect();
        let key = (
            folders.iter().map(|f| f.to_lowercase()).collect::<Vec<_>>(),
            title.to_lowercase(),
        );

        let earlier = planned
            .get(&key)
            .map(|&i| std::mem::replace(&mut plan.items[i].action, Action::Skip(Skip::Replaced)));
        // The note this file goes to: (id, body when previewed).
        let target: Option<(String, String)> = match earlier {
            Some(Action::Overwrite { page_id, base, .. }) => Some((page_id, base)),
            Some(Action::Create { .. }) => None,
            _ => {
                let found = existing_folder(&pages, &folders)
                    .and_then(|parent| child(&pages, parent.as_deref(), &title, true).cloned());
                match found {
                    Some(page) => with_body(store, page).await.map(|page| {
                        let base = page.body().unwrap_or_default().to_string();
                        (page.id().to_string(), base)
                    }),
                    None => None,
                }
            }
        };
        let action = match target {
            Some((_, base)) if base == body => Action::Skip(Skip::Unchanged),
            Some((page_id, base)) => Action::Overwrite {
                page_id,
                title: title.clone(),
                body,
                base,
            },
            None => Action::Create {
                folders,
                title,
                body,
            },
        };
        planned.insert(key, plan.items.len());
        plan.items.push(Item { path, action });
    }
    Ok(plan)
}

/// Writes the plan through the store's queue. Folders that are missing are
/// made once each.
pub fn apply<S: Storage, T: Transport, K: Keys, C: Clock>(
    store: &Store<S, T, K, C>,
    plan: Plan,
) -> Imported {
    let mut done = Imported::default();
    let mut made: BTreeMap<Vec<String>, String> = BTreeMap::new();
    for item in plan.items {
        match item.action {
            Action::Create {
                folders,
                title,
                body,
            } => {
                let mut parent: Option<String> = None;
                for depth in 1..=folders.len() {
                    let chain: Vec<String> =
                        folders[..depth].iter().map(|f| f.to_lowercase()).collect();
                    let name = &folders[depth - 1];
                    let pages = store.pages();
                    let id = match made.get(&chain) {
                        Some(id) => store.server_id(id),
                        None => match child(&pages, parent.as_deref(), name, false) {
                            Some(page) => page.id().to_string(),
                            None => {
                                let Some(id) = store.write(Write::CreatePage {
                                    id: String::new(),
                                    page_kind: "folder".into(),
                                    parent_id: parent.clone(),
                                    title: name.clone(),
                                    body: String::new(),
                                }) else {
                                    break;
                                };
                                done.folders += 1;
                                made.insert(chain, id.clone());
                                id
                            }
                        },
                    };
                    parent = Some(id);
                }
                if store
                    .write(Write::CreatePage {
                        id: String::new(),
                        page_kind: "page".into(),
                        parent_id: parent,
                        title,
                        body,
                    })
                    .is_some()
                {
                    done.created += 1;
                }
            }
            Action::Overwrite {
                page_id,
                body,
                base,
                ..
            } => {
                store.write(Write::UpdatePage {
                    id: store.server_id(&page_id),
                    edit: PageEdit {
                        body: Some(body),
                        base: Some(base),
                        ..PageEdit::default()
                    },
                });
                done.updated += 1;
            }
            Action::Skip(_) => {}
        }
    }
    done
}
