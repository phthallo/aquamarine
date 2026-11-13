//! Picking a note by its title, for `NoteLink` and the note pickers of
//! extensions.

use std::cell::RefCell;
use std::collections::HashMap;

use aquamarine_core::store::{Clock, Keys, NotePage, Storage, Store, Transport, Write};
use aquamarine_kit::suggest::Suggestions;
use aquamarine_kit::{IconName, OptionItem};
use slint::ModelRc;

use super::{SUGGESTIONS, hit};

/// A `NoteLink` value that makes a note when the record saves, so a
/// cancelled editor leaves no empty note behind.
pub const NEW_PAGE: &str = "new";

/// A note that can be picked.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NoteMatch {
    pub id: String,
    pub title: String,
    /// The folder or section it is in, or "".
    pub folder: String,
}

/// Notes on this device whose title contains `text`, ignoring case, sorted
/// by title. Archived notes, locked notes and `except` (the note being
/// edited) are left out.
pub fn find_notes<S: Storage, T: Transport, K: Keys, C: Clock>(
    store: &Store<S, T, K, C>,
    text: &str,
    except: Option<&str>,
) -> Vec<NoteMatch> {
    let pages = store.pages();
    let titles: HashMap<&str, &str> = pages
        .iter()
        .filter_map(|p| Some((p.id(), p.title()?)))
        .collect();
    let needle = text.trim().to_lowercase();
    let mut found: Vec<NoteMatch> = pages
        .iter()
        .filter(|p| {
            p.is_note() && !p.locked() && p.fields.archived_at.is_none() && Some(p.id()) != except
        })
        .filter_map(|p| {
            let title = p.title().filter(|t| hit(t, &needle))?;
            Some(NoteMatch {
                id: p.id().to_string(),
                title: untitled(title).to_string(),
                folder: folder(p, &titles),
            })
        })
        .collect();
    found.sort_by_cached_key(|m| (m.title.to_lowercase(), m.id.clone()));
    found.truncate(SUGGESTIONS);
    found
}

fn folder(page: &NotePage, titles: &HashMap<&str, &str>) -> String {
    page.fields
        .parent_id
        .as_deref()
        .and_then(|id| titles.get(id))
        .map(|t| untitled(t).to_string())
        .unwrap_or_default()
}

fn untitled(title: &str) -> &str {
    if title.is_empty() { "Untitled" } else { title }
}

/// The suggestions of a note picker and the note each row is.
pub struct NoteSearch {
    found: RefCell<Vec<NoteMatch>>,
    suggestions: Suggestions,
}

impl NoteSearch {
    pub fn new(set_searching: impl Fn(bool) + 'static) -> NoteSearch {
        NoteSearch {
            found: RefCell::default(),
            suggestions: Suggestions::new(set_searching),
        }
    }

    pub fn model(&self) -> ModelRc<OptionItem> {
        self.suggestions.model()
    }

    /// From the picker's `query`. `except` is the note being edited.
    pub fn query<S: Storage, T: Transport, K: Keys, C: Clock>(
        &self,
        store: &Store<S, T, K, C>,
        text: &str,
        except: Option<&str>,
    ) {
        let query = self.suggestions.ask();
        let found = find_notes(store, text, except);
        let rows: Vec<OptionItem> = found
            .iter()
            .map(|m| OptionItem {
                label: m.title.as_str().into(),
                detail: m.folder.as_str().into(),
                icon: IconName::File,
                disabled: false,
            })
            .collect();
        *self.found.borrow_mut() = found;
        self.suggestions.answer(query, rows);
    }

    /// The note of the row picked.
    pub fn picked(&self, index: usize) -> Option<NoteMatch> {
        self.found.borrow().get(index).cloned()
    }
}

/// The page id to save for a `NoteLink` value: `None` for no page, and for
/// [`NEW_PAGE`] a new note titled `title` (or "Untitled").
pub fn linked_page<S: Storage, T: Transport, K: Keys, C: Clock>(
    store: &Store<S, T, K, C>,
    value: &str,
    title: &str,
) -> Option<String> {
    if value != NEW_PAGE {
        return (!value.is_empty()).then(|| value.to_string());
    }
    let title = title.trim();
    store.write(Write::CreatePage {
        id: String::new(),
        page_kind: "page".into(),
        parent_id: None,
        title: untitled(title).to_string(),
        body: String::new(),
    })
}
