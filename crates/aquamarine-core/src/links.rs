//! Links between notes, worked out on this device from the text it holds,
//! so sealed notes link too and their links never go to the server
//! (docs/behaviour/notes/links-and-backlinks.md). A `[[name]]` goes to the
//! note titled `name`, else the note with that alias, without regard to
//! case. Records are linked as `aquamarine:<extension>/<id>` Markdown links.
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use serde_json::Value;

use crate::markdown::{self, RenameError};
use crate::store::{
    Clock, Collection, Event, Keys, NotePage, PageEdit, Storage, Store, Transport, Write,
};

/// The extension id of the app's own notes, tasks and events.
pub const CORE: &str = "aquamarine";

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum CoreKind {
    Note,
    Task,
    Event,
}

/// A note, task or event as a link target: "aquamarine/note-<id>".
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct CoreRef {
    pub kind: CoreKind,
    pub id: String,
}

impl CoreRef {
    pub fn parse(r: &str) -> Option<CoreRef> {
        let rest = r.strip_prefix(CORE)?.strip_prefix('/')?;
        let (kind, id) = rest.split_once('-')?;
        let kind = match kind {
            "note" => CoreKind::Note,
            "task" => CoreKind::Task,
            "event" => CoreKind::Event,
            _ => return None,
        };
        (word_or_dash(id) && id.len() <= 57).then(|| CoreRef {
            kind,
            id: id.to_string(),
        })
    }
}

impl fmt::Display for CoreRef {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let kind = match self.kind {
            CoreKind::Note => "note",
            CoreKind::Task => "task",
            CoreKind::Event => "event",
        };
        write!(f, "{CORE}/{kind}-{}", self.id)
    }
}

fn word_or_dash(s: &str) -> bool {
    !s.is_empty()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// A record ref, "<extension>/<id>", as extensions and the app write them.
fn is_ref(r: &str) -> bool {
    let Some((extension, id)) = r.split_once('/') else {
        return false;
    };
    let ext = extension.as_bytes();
    (2..=64).contains(&ext.len())
        && (ext[0].is_ascii_lowercase() || ext[0].is_ascii_digit())
        && ext
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
        && id.len() <= 64
        && word_or_dash(id)
}

/// The refs a note's reference links point at, once each, outside code.
pub fn references_in(body: &str) -> Vec<String> {
    references_of(&markdown::parse(body))
}

fn references_of(doc: &markdown::Document) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for link in doc.markdown_links() {
        if let Some(r) = link.url.strip_prefix("aquamarine:")
            && is_ref(r)
            && !out.iter().any(|o| o == r)
        {
            out.push(r.to_string());
        }
    }
    out
}

/// Every ref among an extension record's values, at most three levels
/// down, as an extension's `links` declare them.
pub fn refs_in(value: &Value) -> Vec<String> {
    fn walk(value: &Value, depth: usize, out: &mut Vec<String>) {
        match value {
            Value::String(s) if is_ref(s) => out.push(s.clone()),
            Value::Array(items) if depth < 3 => items.iter().for_each(|v| walk(v, depth + 1, out)),
            Value::Object(map) if depth < 3 => map.values().for_each(|v| walk(v, depth + 1, out)),
            _ => {}
        }
    }
    let mut out = Vec::new();
    walk(value, 0, &mut out);
    out
}

/// What a reference to a note or task shows: the record's current name,
/// never the label saved in the linking note. `None` when the record is
/// gone, archived or locked on this device. Events are not kept by the
/// store, so the client names them.
pub fn core_label<S: Storage, T: Transport, K: Keys, C: Clock>(
    store: &Store<S, T, K, C>,
    r: &CoreRef,
) -> Option<String> {
    match r.kind {
        CoreKind::Note => {
            let page = store.page(&r.id)?;
            if page.fields.archived_at.is_some() {
                return None;
            }
            let title = page.title()?;
            Some(if title.is_empty() { "Untitled" } else { title }.to_string())
        }
        CoreKind::Task => store.task(&r.id).map(|t| t.title).filter(|t| !t.is_empty()),
        CoreKind::Event => None,
    }
}

fn name_key(name: &str) -> String {
    name.trim().to_lowercase()
}

#[derive(Clone, Debug)]
struct Names {
    title: String,
    archived: bool,
    /// Lowercased names this note links to.
    links: Vec<String>,
    /// Lowercased.
    aliases: Vec<String>,
    refs: Vec<String>,
}

impl Names {
    /// From the body once it is on this device, else from the server's
    /// fields, which a sealed note leaves empty.
    fn of(page: &NotePage) -> Option<Names> {
        if !page.is_note() {
            return None;
        }
        let title = page.title()?.to_string();
        let (links, aliases, refs) = match page.body() {
            Some(body) => {
                let doc = markdown::parse(body);
                let aliases = doc
                    .frontmatter()
                    .and_then(|f| f.get("aliases").or_else(|| f.get("alias")))
                    .map(|v| v.split(',').map(|a| unquote(a).to_string()).collect())
                    .unwrap_or_default();
                (doc.link_targets(), aliases, references_of(&doc))
            }
            None => (
                page.fields.links.clone(),
                page.fields.aliases.clone(),
                Vec::new(),
            ),
        };
        let mut seen = BTreeSet::new();
        let links = links
            .iter()
            .map(|l| name_key(l))
            .filter(|l| !l.is_empty() && seen.insert(l.clone()))
            .collect();
        let aliases = aliases
            .iter()
            .map(|a| name_key(a))
            .filter(|a| !a.is_empty())
            .collect();
        Some(Names {
            title,
            archived: page.fields.archived_at.is_some(),
            links,
            aliases,
            refs,
        })
    }
}

fn unquote(value: &str) -> &str {
    let value = value.trim();
    let value = value.strip_prefix(['"', '\'']).unwrap_or(value);
    value.strip_suffix(['"', '\'']).unwrap_or(value)
}

/// A link from a note, and the note it goes to now.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Outgoing {
    /// Lowercased, as matched.
    pub name: String,
    pub target: Option<String>,
}

/// Which note each name goes to and which notes link which. Built from the
/// store's pages and kept current from its events.
#[derive(Clone, Debug, Default)]
pub struct LinkIndex {
    notes: BTreeMap<String, Names>,
    /// Lowercased name to note id, ranked as [`LinkIndex::resolve`] says.
    targets: BTreeMap<String, String>,
}

impl LinkIndex {
    pub fn new(pages: &[NotePage]) -> LinkIndex {
        let mut index = LinkIndex::default();
        for page in pages {
            index.put(page);
        }
        index.rank();
        index
    }

    /// Reads a changed page again.
    pub fn update(&mut self, page: &NotePage) {
        self.put(page);
        self.rank();
    }

    pub fn remove(&mut self, id: &str) {
        self.notes.remove(id);
        self.rank();
    }

    /// Follows the store's events: changed and removed pages, ids the
    /// server gave, and full reloads.
    pub fn apply<S: Storage, T: Transport, K: Keys, C: Clock>(
        &mut self,
        store: &Store<S, T, K, C>,
        events: &[Event],
    ) {
        for event in events {
            match event {
                Event::Reloaded => {
                    *self = LinkIndex::new(&store.pages());
                    continue;
                }
                Event::Changed {
                    collection: Collection::Pages,
                    id,
                } => match store.page(id) {
                    Some(page) => self.put(&page),
                    None => {
                        self.notes.remove(id);
                    }
                },
                Event::Removed {
                    collection: Collection::Pages,
                    id,
                } => {
                    self.notes.remove(id);
                }
                Event::Adopted {
                    collection: Collection::Pages,
                    local_id,
                    id,
                } => {
                    if let Some(names) = self.notes.remove(local_id) {
                        self.notes.insert(id.clone(), names);
                    }
                }
                _ => {}
            }
        }
        self.rank();
    }

    fn put(&mut self, page: &NotePage) {
        match Names::of(page) {
            Some(names) => self.notes.insert(page.id().to_string(), names),
            None => self.notes.remove(page.id()),
        };
    }

    /// Titles of notes not in the trash, then their aliases, then the same
    /// for notes in the trash. The first note in id order wins a name.
    fn rank(&mut self) {
        let mut targets = BTreeMap::new();
        for archived in [false, true] {
            let group = || self.notes.iter().filter(|(_, n)| n.archived == archived);
            for (id, names) in group() {
                let title = name_key(&names.title);
                if !title.is_empty() {
                    targets.entry(title).or_insert_with(|| id.clone());
                }
            }
            for (id, names) in group() {
                for alias in &names.aliases {
                    targets.entry(alias.clone()).or_insert_with(|| id.clone());
                }
            }
        }
        self.targets = targets;
    }

    /// The note `[[name]]` goes to.
    pub fn resolve(&self, name: &str) -> Option<&str> {
        self.targets.get(&name_key(name)).map(String::as_str)
    }

    /// The links note `id` makes, in the order they first appear.
    pub fn outgoing(&self, id: &str) -> Vec<Outgoing> {
        let Some(names) = self.notes.get(id) else {
            return Vec::new();
        };
        names
            .links
            .iter()
            .map(|name| Outgoing {
                name: name.clone(),
                target: self.targets.get(name).cloned(),
            })
            .collect()
    }

    /// The notes with a link that goes to note `id`, by title.
    pub fn backlinks(&self, id: &str) -> Vec<String> {
        let mut found: Vec<(&String, &Names)> = self
            .notes
            .iter()
            .filter(|(from, names)| {
                *from != id
                    && names
                        .links
                        .iter()
                        .any(|l| self.targets.get(l).is_some_and(|t| t == id))
            })
            .collect();
        found.sort_by(|a, b| a.1.title.cmp(&b.1.title).then(a.0.cmp(b.0)));
        found.into_iter().map(|(id, _)| id.clone()).collect()
    }

    /// Names linked that no note has, with the notes linking each.
    pub fn unresolved(&self) -> BTreeMap<String, Vec<String>> {
        let mut out: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for (id, names) in &self.notes {
            for name in names
                .links
                .iter()
                .filter(|l| !self.targets.contains_key(*l))
            {
                out.entry(name.clone()).or_default().push(id.clone());
            }
        }
        out
    }

    /// Notes not in the trash whose body links the record `r`
    /// ("<extension>/<id>"). Only bodies on this device are read.
    pub fn notes_referencing(&self, r: &str) -> Vec<String> {
        self.notes
            .iter()
            .filter(|(_, n)| !n.archived && n.refs.iter().any(|x| x == r))
            .map(|(id, _)| id.clone())
            .collect()
    }

    /// Notes with a link named `name`, whatever it goes to.
    fn linking_name(&self, name: &str) -> Vec<String> {
        let key = name_key(name);
        self.notes
            .iter()
            .filter(|(_, n)| n.links.contains(&key))
            .map(|(id, _)| id.clone())
            .collect()
    }
}

/// What a rename did to the notes linking the renamed one.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Renamed {
    /// Notes whose links were rewritten.
    pub changed: usize,
    /// Notes linking the old title that could not be rewritten: locked or
    /// not fetched on this device, or the new title cannot be a link.
    pub skipped: usize,
}

/// Renames note `id` and rewrites `[[Old title]]` in the notes whose links
/// went to it, as normal queued edits. Links in code are left alone, and so
/// are links by an alias, which still go to the note. The labels saved in
/// reference links are not rewritten; they show the current title anyway.
/// A blank title, or one equal to the old, changes nothing.
pub async fn rename_note<S: Storage, T: Transport, K: Keys, C: Clock>(
    store: &Store<S, T, K, C>,
    links: &LinkIndex,
    id: &str,
    title: &str,
) -> Renamed {
    let id = store.server_id(id);
    let new = title.trim();
    let Some(old) = store.page(&id).and_then(|p| p.title().map(str::to_string)) else {
        return Renamed::default();
    };
    if new.is_empty() || new == old {
        return Renamed::default();
    }
    let linking = if links.resolve(&old) == Some(id.as_str()) {
        links.linking_name(&old)
    } else {
        Vec::new()
    };
    store.write(Write::UpdatePage {
        id: id.clone(),
        edit: PageEdit {
            title: Some(new.to_string()),
            ..PageEdit::default()
        },
    });
    let mut renamed = Renamed::default();
    for (n, from) in linking.iter().enumerate() {
        let page = match store.page(from) {
            Some(p) if p.body().is_some() => p,
            Some(p) if !p.locked() => match store.load_page(from).await {
                Ok(p) => p,
                Err(_) => {
                    renamed.skipped += 1;
                    continue;
                }
            },
            _ => {
                renamed.skipped += 1;
                continue;
            }
        };
        let Some(body) = page.body() else {
            renamed.skipped += 1;
            continue;
        };
        match markdown::rename_links(body, &old, new) {
            Ok(Some(next)) => {
                store.write(Write::UpdatePage {
                    id: from.clone(),
                    edit: PageEdit {
                        body: Some(next),
                        base: store.page_base(from),
                        ..PageEdit::default()
                    },
                });
                renamed.changed += 1;
            }
            Ok(None) => {}
            Err(RenameError::NotLinkable) => {
                renamed.skipped += linking.len() - n;
                break;
            }
        }
    }
    renamed
}
