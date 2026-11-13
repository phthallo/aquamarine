//! The page tree (docs/behaviour/notes/page-tree.md, move-a-page.md,
//! rename-a-page.md) as a flat list of visible rows.

use std::cell::RefCell;
use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;

use aquamarine_core::links::{self, LinkIndex, Renamed};
use aquamarine_core::store::{
    Clock, Collection, Event, Keys, NotePage, PageEdit, Storage, Store, Transport, Write,
};
use slint::{Model, ModelRc, VecModel};

use super::StoreModel;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum NodeKind {
    Folder,
    Note,
    Section,
}

impl NodeKind {
    fn of(kind: &str) -> NodeKind {
        match kind {
            "folder" => NodeKind::Folder,
            "section" => NodeKind::Section,
            _ => NodeKind::Note,
        }
    }
}

/// One visible row. Rows under a closed folder or section are left out.
#[derive(Clone, Debug, PartialEq)]
pub struct PageNode {
    pub id: String,
    pub kind: NodeKind,
    /// Empty when the page has none, or is locked and was never read here.
    pub title: String,
    pub icon: Option<String>,
    /// 0 at the top level; a section's contents are one deeper.
    pub depth: usize,
    /// Folders and sections open and close; a note's notes always show.
    pub expandable: bool,
    pub expanded: bool,
    /// What the page directly holds, shown hidden or not.
    pub children: usize,
    pub locked: bool,
    pub favorite: bool,
    pub tags: Vec<String>,
    pub updated_at: String,
}

impl PageNode {
    /// The title as the row shows it.
    pub fn label(&self) -> &str {
        if self.title.is_empty() {
            "Untitled"
        } else {
            &self.title
        }
    }
}

/// Which pages a drop target takes. Sections are never moved.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Accepts {
    pub notes: bool,
    pub folders: bool,
}

/// A place a dragged note or folder can be dropped into.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DropTarget {
    /// The folder or section row; `None` for the empty top level.
    pub node: Option<String>,
    pub accepts: Accepts,
    /// The parent the dropped page gets.
    pub parent: Option<String>,
    /// The node's row; the row count for the top level.
    pub index: usize,
}

/// The part of a page the tree shows and orders by.
#[derive(Clone, Debug)]
struct Entry {
    kind: NodeKind,
    title: String,
    icon: Option<String>,
    parent: Option<String>,
    position: i64,
    locked: bool,
    favorite: bool,
    tags: Vec<String>,
    updated_at: String,
}

impl Entry {
    /// `None` for an archived page, which the tree leaves out.
    fn of(page: &NotePage) -> Option<Entry> {
        let f = &page.fields;
        if f.archived_at.is_some() {
            return None;
        }
        Some(Entry {
            kind: NodeKind::of(&f.kind),
            title: page.title().unwrap_or_default().to_string(),
            icon: f.icon.clone(),
            parent: f.parent_id.clone(),
            position: f.position,
            locked: page.locked(),
            favorite: f.favorite,
            tags: f.tags.clone(),
            updated_at: f.updated_at.clone(),
        })
    }
}

/// Sections, folders and notes, flattened for a kit list. Top level:
/// folders, notes, then sections; inside a container: folders, then notes;
/// each group by position, then title ignoring case. A page whose parent
/// is archived or missing is at the top level. Sections start open and
/// folders closed.
pub struct PageTree {
    rows: Rc<VecModel<PageNode>>,
    entries: RefCell<BTreeMap<String, Entry>>,
    open: RefCell<BTreeMap<String, bool>>,
    links: RefCell<LinkIndex>,
}

impl PageTree {
    /// `open`: the open and closed choices saved on this device.
    pub fn new<S: Storage, T: Transport, K: Keys, C: Clock>(
        store: &Store<S, T, K, C>,
        open: BTreeMap<String, bool>,
    ) -> PageTree {
        let tree = PageTree {
            rows: Rc::new(VecModel::default()),
            entries: RefCell::new(BTreeMap::new()),
            open: RefCell::new(open),
            links: RefCell::new(LinkIndex::default()),
        };
        tree.reload(store);
        tree
    }

    pub fn rows(&self) -> ModelRc<PageNode> {
        ModelRc::from(self.rows.clone())
    }

    pub fn row(&self, index: usize) -> Option<PageNode> {
        self.rows.row_data(index)
    }

    pub fn index_of(&self, id: &str) -> Option<usize> {
        self.rows.iter().position(|n| n.id == id)
    }

    /// The choices to save on this device after a toggle.
    pub fn open_choices(&self) -> BTreeMap<String, bool> {
        self.open.borrow().clone()
    }

    pub fn is_open(&self, id: &str) -> bool {
        let kind = self.entries.borrow().get(id).map(|e| e.kind);
        self.open
            .borrow()
            .get(id)
            .copied()
            .unwrap_or(kind == Some(NodeKind::Section))
    }

    pub fn toggle(&self, id: &str) {
        self.set_open(id, !self.is_open(id));
    }

    pub fn set_open(&self, id: &str, open: bool) {
        self.open.borrow_mut().insert(id.to_string(), open);
        self.redraw();
    }

    /// The link index kept with the tree, current with the same events.
    pub fn links(&self) -> LinkIndex {
        self.links.borrow().clone()
    }

    /// Every folder and section row, then the top level.
    pub fn targets(&self) -> Vec<DropTarget> {
        let both = Accepts {
            notes: true,
            folders: true,
        };
        let mut out: Vec<DropTarget> = self
            .rows
            .iter()
            .enumerate()
            .filter(|(_, n)| n.kind != NodeKind::Note)
            .map(|(index, n)| DropTarget {
                node: Some(n.id.clone()),
                accepts: both,
                parent: Some(n.id.clone()),
                index,
            })
            .collect();
        out.push(DropTarget {
            node: None,
            accepts: both,
            parent: None,
            index: self.rows.row_count(),
        });
        out
    }

    /// Whether `target` takes page `dragged`: never a section, never into
    /// its own parent, itself or what it holds, never a folder into a note.
    pub fn accepts(&self, target: &DropTarget, dragged: &str) -> bool {
        let entries = self.entries.borrow();
        let Some(page) = entries.get(dragged) else {
            return false;
        };
        let kind_ok = match page.kind {
            NodeKind::Note => target.accepts.notes,
            NodeKind::Folder => target.accepts.folders,
            NodeKind::Section => false,
        };
        if !kind_ok || page.parent == target.parent {
            return false;
        }
        let Some(parent) = &target.parent else {
            return true;
        };
        match entries.get(parent) {
            None => false,
            Some(p) if p.kind == NodeKind::Note && page.kind == NodeKind::Folder => false,
            Some(_) => !within(&entries, parent, dragged),
        }
    }

    /// The targets that take `dragged`.
    pub fn drop_targets(&self, dragged: &str) -> Vec<DropTarget> {
        self.targets()
            .into_iter()
            .filter(|t| self.accepts(t, dragged))
            .collect()
    }

    /// The store write that moves `dragged` into `target`, or `None` when
    /// the target does not take it.
    pub fn move_write(&self, dragged: &str, target: &DropTarget) -> Option<Write> {
        self.accepts(target, dragged).then(|| Write::UpdatePage {
            id: dragged.to_string(),
            edit: PageEdit {
                parent_id: Some(target.parent.clone()),
                ..PageEdit::default()
            },
        })
    }

    /// Moves `dragged` into `target` and opens the target. Answers false,
    /// writing nothing, when the target does not take it.
    pub fn move_into<S: Storage, T: Transport, K: Keys, C: Clock>(
        &self,
        store: &Store<S, T, K, C>,
        dragged: &str,
        target: &DropTarget,
    ) -> bool {
        let Some(write) = self.move_write(dragged, target) else {
            return false;
        };
        store.write(write);
        if let Some(parent) = &target.parent {
            self.open.borrow_mut().insert(parent.clone(), true);
        }
        true
    }

    /// "Move to": the top level, then every section and folder in tree
    /// order with its path, that takes `page`. A hidden folder's `index` is
    /// the row count.
    pub fn move_choices(&self, page: &str) -> Vec<(DropTarget, String)> {
        let both = Accepts {
            notes: true,
            folders: true,
        };
        let mut places = vec![(None, "Top level".to_string())];
        {
            let entries = self.entries.borrow();
            containers(&entries, &children(&entries), None, "", page, &mut places);
        }
        let end = self.rows.row_count();
        places
            .into_iter()
            .map(|(id, label)| {
                let index = id.as_deref().and_then(|id| self.index_of(id));
                let target = DropTarget {
                    node: id.clone(),
                    accepts: both,
                    parent: id,
                    index: index.unwrap_or(end),
                };
                (target, label)
            })
            .filter(|(t, _)| self.accepts(t, page))
            .collect()
    }

    /// Renames page `id` and rewrites `[[Old title]]` in the notes linking
    /// it ([`links::rename_note`]).
    pub async fn rename<S: Storage, T: Transport, K: Keys, C: Clock>(
        &self,
        store: &Store<S, T, K, C>,
        id: &str,
        title: &str,
    ) -> Renamed {
        // Not borrowed across the await: events may arrive meanwhile.
        let index = self.links();
        links::rename_note(store, &index, id, title).await
    }

    fn reload<S: Storage, T: Transport, K: Keys, C: Clock>(&self, store: &Store<S, T, K, C>) {
        let pages = store.pages();
        *self.entries.borrow_mut() = pages
            .iter()
            .filter_map(|p| Some((p.id().to_string(), Entry::of(p)?)))
            .collect();
        *self.links.borrow_mut() = LinkIndex::new(&pages);
        self.redraw();
    }

    /// The visible rows again, changing the model only where they differ.
    fn redraw(&self) {
        let next = self.flatten();
        let old: Vec<PageNode> = self.rows.iter().collect();
        patch(&self.rows, &old, next, |a, b| a.id == b.id);
    }

    fn flatten(&self) -> Vec<PageNode> {
        let entries = self.entries.borrow();
        let children = children(&entries);
        let mut out = Vec::with_capacity(entries.len());
        let held_by = |parent: Option<String>, depth: usize| {
            children
                .get(&parent)
                .into_iter()
                .flatten()
                .rev()
                .map(move |id| (id.clone(), depth))
        };
        let mut walk: Vec<(String, usize)> = held_by(None, 0).collect();
        while let Some((id, depth)) = walk.pop() {
            let id = id.as_str();
            let e = &entries[id];
            let expandable = e.kind != NodeKind::Note;
            let expanded = expandable && self.is_open_in(id, e.kind);
            let held = children.get(&Some(id.to_string())).map_or(0, Vec::len);
            out.push(PageNode {
                id: id.to_string(),
                kind: e.kind,
                title: e.title.clone(),
                icon: e.icon.clone(),
                depth,
                expandable,
                expanded,
                children: held,
                locked: e.locked,
                favorite: e.favorite,
                tags: e.tags.clone(),
                updated_at: e.updated_at.clone(),
            });
            if !expandable || expanded {
                walk.extend(held_by(Some(id.to_string()), depth + 1));
            }
        }
        out
    }

    fn is_open_in(&self, id: &str, kind: NodeKind) -> bool {
        self.open
            .borrow()
            .get(id)
            .copied()
            .unwrap_or(kind == NodeKind::Section)
    }
}

impl<S: Storage, T: Transport, K: Keys, C: Clock> StoreModel<Store<S, T, K, C>> for PageTree {
    fn apply(&self, store: &Store<S, T, K, C>, events: &[Event]) {
        let pages = |c: &Collection| *c == Collection::Pages;
        if events.iter().any(|e| matches!(e, Event::Reloaded)) {
            return self.reload(store);
        }
        let mut touched = false;
        for event in events {
            match event {
                Event::Changed { collection, id } if pages(collection) => {
                    let id = store.server_id(id);
                    let entry = store.page(&id).as_ref().and_then(Entry::of);
                    let mut entries = self.entries.borrow_mut();
                    match entry {
                        Some(entry) => entries.insert(id, entry),
                        None => entries.remove(&id),
                    };
                    touched = true;
                }
                Event::Removed { collection, id } if pages(collection) => {
                    self.entries.borrow_mut().remove(&store.server_id(id));
                    touched = true;
                }
                Event::Adopted {
                    collection,
                    local_id,
                    id,
                } if pages(collection) => {
                    let mut entries = self.entries.borrow_mut();
                    if let Some(entry) = entries.remove(local_id) {
                        entries.insert(id.clone(), entry);
                    }
                    for entry in entries.values_mut() {
                        if entry.parent.as_deref() == Some(local_id.as_str()) {
                            entry.parent = Some(id.clone());
                        }
                    }
                    let mut open = self.open.borrow_mut();
                    if let Some(choice) = open.remove(local_id) {
                        open.insert(id.clone(), choice);
                    }
                    touched = true;
                }
                _ => {}
            }
        }
        if touched {
            self.links.borrow_mut().apply(store, events);
            self.redraw();
        }
    }
}

/// Each active parent's pages in tree order; `None` is the top level.
fn children(entries: &BTreeMap<String, Entry>) -> HashMap<Option<String>, Vec<String>> {
    let mut out: HashMap<Option<String>, Vec<String>> = HashMap::new();
    for (id, e) in entries {
        let parent = e.parent.clone().filter(|p| entries.contains_key(p));
        out.entry(parent).or_default().push(id.clone());
    }
    for list in out.values_mut() {
        list.sort_by(|a, b| tree_order((a, &entries[a]), (b, &entries[b])));
    }
    out
}

fn tree_order(a: (&String, &Entry), b: (&String, &Entry)) -> Ordering {
    a.1.kind
        .cmp(&b.1.kind)
        .then(a.1.position.cmp(&b.1.position))
        .then_with(|| a.1.title.to_lowercase().cmp(&b.1.title.to_lowercase()))
        .then_with(|| a.0.cmp(b.0))
}

/// The folders and sections under `parent` in tree order, with their
/// paths, leaving out `skip` and what it holds.
fn containers(
    entries: &BTreeMap<String, Entry>,
    children: &HashMap<Option<String>, Vec<String>>,
    parent: Option<String>,
    path: &str,
    skip: &str,
    out: &mut Vec<(Option<String>, String)>,
) {
    for id in children.get(&parent).into_iter().flatten() {
        let e = &entries[id];
        if e.kind == NodeKind::Note || id == skip {
            continue;
        }
        let title = if e.title.is_empty() {
            "Untitled"
        } else {
            &e.title
        };
        let label = if path.is_empty() {
            title.to_string()
        } else {
            format!("{path} / {title}")
        };
        out.push((Some(id.clone()), label.clone()));
        containers(entries, children, Some(id.clone()), &label, skip, out);
    }
}

/// Whether page `node` is `id` or inside it.
fn within(entries: &BTreeMap<String, Entry>, node: &str, id: &str) -> bool {
    let mut at = Some(node.to_string());
    // A parent loop the server let through ends the walk.
    for _ in 0..=entries.len() {
        match at {
            Some(ref n) if n == id => return true,
            Some(n) => at = entries.get(&n).and_then(|e| e.parent.clone()),
            None => return false,
        }
    }
    false
}

/// Turns `old` (the model's rows) into `next`: rows that are `same` at both
/// ends stay, changed ones there are set, and only the middle is replaced.
pub(crate) fn patch<T: Clone + PartialEq + 'static>(
    model: &VecModel<T>,
    old: &[T],
    next: Vec<T>,
    same: impl Fn(&T, &T) -> bool,
) {
    let prefix = old
        .iter()
        .zip(&next)
        .take_while(|(a, b)| same(a, b))
        .count();
    let rest = old.len().min(next.len()) - prefix;
    let suffix = old
        .iter()
        .rev()
        .zip(next.iter().rev())
        .take(rest)
        .take_while(|(a, b)| same(a, b))
        .count();
    for i in (0..prefix).chain(next.len() - suffix..next.len()) {
        let at_old = if i < prefix {
            i
        } else {
            i + old.len() - next.len()
        };
        if old[at_old] != next[i] {
            model.set_row_data(at_old, next[i].clone());
        }
    }
    for i in (prefix..old.len() - suffix).rev() {
        model.remove(i);
    }
    for (offset, node) in next[prefix..next.len() - suffix].iter().enumerate() {
        model.insert(prefix + offset, node.clone());
    }
}
