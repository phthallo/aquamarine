//! The page tree in the sidebar: docs/behaviour/notes/page-tree.md, with
//! create-a-page.md, rename-a-page.md, move-a-page.md,
//! delete-and-restore-a-page.md and page-actions.md for its menu.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::rc::{Rc, Weak};

use aquamarine_core::store::{PageAction, PageEdit, Write};
use aquamarine_kit::{DragItem, IconName};
use slint::{ComponentHandle, Model, ModelRc, SharedString, VecModel};

use crate::drops::{Drops, OnDrop};
use crate::models::{Accepts, DropTarget, NodeKind, PageNode, PageTree, StoreModel, patch};
use crate::route::Route;
use crate::storage::Files;
use crate::{AppStore, AppWindow, MenuEntry, MenuKind, PageTreeState, ToastKind, TreeItem};

/// Where the open and closed choices are kept on this device.
const OPEN_FILE: &str = "page-tree";
/// The Tree's DropZone `name` in ui/sidebar/page_tree.slint.
const TREE_ZONE: &str = "page-tree";
/// The server keeps at most this many characters of an icon.
const ICON_MAX: usize = 8;

/// What a visible row stands for, beside the Tree's items.
#[derive(Clone, Debug, PartialEq)]
struct Slot {
    /// `None` for an empty section's "Drag pages or folders here" line.
    page: Option<String>,
    depth: usize,
    /// A folder or section.
    holds: bool,
    open: bool,
}

#[derive(Default)]
struct MenuFor {
    page: String,
    moves: Vec<DropTarget>,
}

/// The page a dialog or status note acts on when it is answered.
#[derive(Default)]
struct Waiting {
    icon: Option<String>,
    delete: Option<String>,
    restore: Option<String>,
}

pub(crate) struct Panel {
    store: Rc<AppStore>,
    window: slint::Weak<AppWindow>,
    files: Files,
    tree: PageTree,
    items: Rc<VecModel<TreeItem>>,
    slots: RefCell<Vec<Slot>>,
    /// The note the current route shows.
    current: RefCell<Option<String>>,
    menu: RefCell<MenuFor>,
    waiting: RefCell<Waiting>,
    navigate: Rc<dyn Fn(Route)>,
    /// Hands the store's events to the models, this one included.
    changed: Rc<dyn Fn()>,
    /// Takes every drop no screen routed; held so the route stays.
    on_drop: RefCell<Option<Rc<OnDrop>>>,
}

impl Panel {
    /// The tree for `store`, connected to the window's PageTreeState and
    /// to `drops`. The caller keeps it and adds it to the shell's models.
    pub(crate) fn open(
        window: &AppWindow,
        drops: &Drops,
        store: Rc<AppStore>,
        files: Files,
        scope: i32,
        navigate: Rc<dyn Fn(Route)>,
        changed: Rc<dyn Fn()>,
    ) -> Rc<Panel> {
        let open = files
            .get(OPEN_FILE)
            .and_then(|s| serde_json::from_str::<BTreeMap<String, bool>>(&s).ok())
            .unwrap_or_default();
        let panel = Rc::new(Panel {
            tree: PageTree::new(&store, open),
            store,
            window: window.as_weak(),
            files,
            items: Rc::new(VecModel::default()),
            slots: RefCell::new(Vec::new()),
            current: RefCell::new(None),
            menu: RefCell::new(MenuFor::default()),
            waiting: RefCell::new(Waiting::default()),
            navigate,
            changed,
            on_drop: RefCell::new(None),
        });
        let weak = Rc::downgrade(&panel);
        let on_drop: Rc<OnDrop> = Rc::new(move |item, target, index| {
            if let Some(panel) = weak.upgrade() {
                panel.dropped(item, target, index);
            }
        });
        drops.route("", &on_drop);
        *panel.on_drop.borrow_mut() = Some(on_drop);
        let state = window.global::<PageTreeState>();
        state.set_items(ModelRc::from(panel.items.clone()));
        state.set_scope(scope);
        state.set_renaming(-1);
        connect(&panel, window);
        panel.redraw();
        panel
    }

    /// Marks the note `route` shows, when its row is visible.
    pub(crate) fn show_route(&self, route: &Route) {
        *self.current.borrow_mut() = match route {
            Route::Page(id) if id != "new" => Some(self.store.server_id(id)),
            _ => None,
        };
        self.mark_current();
    }

    fn state(&self, f: impl FnOnce(&PageTreeState)) {
        if let Some(window) = self.window.upgrade() {
            f(&window.global::<PageTreeState>());
        }
    }

    fn page_at(&self, index: i32) -> Option<String> {
        let slots = self.slots.borrow();
        slots.get(usize::try_from(index).ok()?)?.page.clone()
    }

    fn node(&self, id: &str) -> Option<PageNode> {
        self.tree.row(self.tree.index_of(id)?)
    }

    fn redraw(&self) {
        let mut slots = Vec::new();
        let mut items = Vec::new();
        let rows: Vec<PageNode> = self.tree.rows().iter().collect();
        for node in &rows {
            let holds = node.kind != NodeKind::Note;
            slots.push(Slot {
                page: Some(node.id.clone()),
                depth: node.depth,
                holds,
                open: node.expanded,
            });
            items.push(item(node));
            if node.kind == NodeKind::Section && node.expanded && node.children == 0 {
                slots.push(Slot {
                    page: None,
                    depth: node.depth + 1,
                    holds: false,
                    open: false,
                });
                items.push(TreeItem {
                    id: format!("empty:{}", node.id).into(),
                    label: "Drag pages or folders here".into(),
                    depth: (node.depth + 1) as i32,
                    disabled: true,
                    ..TreeItem::default()
                });
            }
        }
        let old: Vec<TreeItem> = self.items.iter().collect();
        patch(&self.items, &old, items, |a, b| a.id == b.id);
        *self.slots.borrow_mut() = slots;
        self.mark_current();
    }

    fn mark_current(&self) {
        let index = self.current.borrow().as_deref().and_then(|id| {
            let slots = self.slots.borrow();
            slots.iter().position(|s| s.page.as_deref() == Some(id))
        });
        self.state(|s| s.set_selected(index.map_or(-1, |i| i as i32)));
    }

    fn save_open(&self) {
        if let Ok(text) = serde_json::to_string(&self.tree.open_choices()) {
            let _ = self.files.set(OPEN_FILE, &text);
        }
    }

    fn set_open(&self, id: &str, open: bool) {
        self.tree.set_open(id, open);
        self.save_open();
        self.redraw();
    }

    fn toggle(&self, index: i32) {
        if let Some(id) = self.page_at(index) {
            self.set_open(&id, !self.tree.is_open(&id));
        }
    }

    fn activated(&self, index: i32) {
        let Some(id) = self.page_at(index) else {
            return;
        };
        match self.node(&id) {
            Some(node) if node.expandable => self.set_open(&id, !node.expanded),
            Some(_) => (self.navigate)(Route::Page(id)),
            None => {}
        }
        self.mark_current();
    }

    fn write(&self, write: Write) {
        self.store.write(write);
        (self.changed)();
    }

    fn renamed(self: &Rc<Self>, index: i32, text: &str) {
        let Some(node) = self.page_at(index).and_then(|id| self.node(&id)) else {
            return;
        };
        // The field starts from the row's label, which leads with the icon
        // and says "Untitled" for a page without a title.
        let icon = node.icon.clone().unwrap_or_default();
        let text = text
            .strip_prefix(icon.as_str())
            .filter(|_| !icon.is_empty())
            .map_or(text, str::trim_start)
            .to_string();
        if text == node.label() {
            return;
        }
        let id = node.id;
        let weak = Rc::downgrade(self);
        spawn(async move {
            let Some(panel) = weak.upgrade() else { return };
            panel.tree.rename(&panel.store, &id, &text).await;
            (panel.changed)();
        });
    }

    /// Makes a folder or section titled for renaming, and opens its field.
    fn create(&self, kind: &str, parent: Option<String>) {
        if kind == "page" {
            if let Some(parent) = &parent {
                self.set_open(parent, true);
            }
            (self.navigate)(Route::Page("new".into()));
            return;
        }
        let title = if kind == "folder" {
            "New folder"
        } else {
            "New section"
        };
        let parent = parent.filter(|_| kind == "folder");
        let id = self.store.write(Write::CreatePage {
            id: String::new(),
            page_kind: kind.into(),
            parent_id: parent.clone(),
            title: title.into(),
            body: String::new(),
        });
        if let Some(parent) = &parent {
            self.tree.set_open(parent, true);
            self.save_open();
        }
        (self.changed)();
        let index = id.and_then(|id| {
            let slots = self.slots.borrow();
            slots.iter().position(|s| s.page.as_deref() == Some(&id))
        });
        if let Some(index) = index {
            self.state(|s| s.set_renaming(index as i32));
        }
    }

    fn menu_requested(&self, index: i32) {
        let Some(node) = self.page_at(index).and_then(|id| self.node(&id)) else {
            self.state(|s| s.set_menu(ModelRc::default()));
            return;
        };
        let choices = self.tree.move_choices(&node.id);
        let mut entries = Vec::new();
        let note = node.kind == NodeKind::Note;
        if note {
            entries.push(entry("open", "Open", IconName::File));
        } else {
            entries.push(entry("new-page", "New page", IconName::Plus));
            entries.push(entry("new-folder", "New folder", IconName::Folder));
        }
        entries.push(separator());
        entries.push(MenuEntry {
            shortcut: "F2".into(),
            ..entry("rename", "Rename", IconName::None)
        });
        if node.kind != NodeKind::Section {
            let label = if node.icon.is_some() {
                "Change icon"
            } else {
                "Add icon"
            };
            entries.push(entry("icon", label, IconName::Image));
        }
        if note {
            let label = if node.favorite {
                "Remove from favorites"
            } else {
                "Add to favorites"
            };
            entries.push(entry("favorite", label, IconName::None));
            entries.push(entry("duplicate", "Duplicate", IconName::None));
        }
        if node.kind != NodeKind::Section && !choices.is_empty() {
            entries.push(MenuEntry {
                kind: MenuKind::Submenu,
                ..entry("move", "Move to", IconName::ArrowRight)
            });
            for (n, (_, label)) in choices.iter().enumerate() {
                entries.push(MenuEntry {
                    parent: "move".into(),
                    ..entry(&format!("move:{n}"), label, IconName::None)
                });
            }
        }
        entries.push(separator());
        entries.push(MenuEntry {
            danger: true,
            ..entry("delete", "Delete", IconName::Trash)
        });
        let label = format!("{} actions", node.label());
        *self.menu.borrow_mut() = MenuFor {
            page: node.id.clone(),
            moves: choices.into_iter().map(|(t, _)| t).collect(),
        };
        self.state(|s| {
            s.set_menu_label(label.into());
            s.set_menu(ModelRc::new(VecModel::from(entries)));
        });
    }

    fn menu_chosen(self: &Rc<Self>, choice: &str) {
        let id = self.menu.borrow().page.clone();
        let Some(node) = self.node(&id) else { return };
        match choice {
            "open" => (self.navigate)(Route::Page(id)),
            "new-page" => self.create("page", Some(id)),
            "new-folder" => self.create("folder", Some(id)),
            "rename" => {
                if let Some(index) = self.index_of(&id) {
                    self.state(|s| s.set_renaming(index as i32));
                }
            }
            "icon" => {
                let current = node.icon.clone().unwrap_or_default();
                self.waiting.borrow_mut().icon = Some(id);
                self.state(|s| {
                    s.set_icon_title(format!("Icon for {}", node.label()).into());
                    s.set_icon_current(current.into());
                    s.set_icon_requests(s.get_icon_requests() + 1);
                });
            }
            "favorite" => self.write(Write::Page {
                id,
                action: PageAction::Favorite,
            }),
            "duplicate" => self.duplicate(id),
            "delete" => self.delete(&id),
            other => {
                let target = other
                    .strip_prefix("move:")
                    .and_then(|n| n.parse::<usize>().ok())
                    .and_then(|n| self.menu.borrow().moves.get(n).cloned());
                if let Some(target) = target {
                    self.move_into(&id, &target);
                }
            }
        }
    }

    fn index_of(&self, id: &str) -> Option<usize> {
        let slots = self.slots.borrow();
        slots.iter().position(|s| s.page.as_deref() == Some(id))
    }

    fn move_into(&self, id: &str, target: &DropTarget) {
        if self.tree.move_into(&self.store, id, target) {
            self.save_open();
            (self.changed)();
        }
    }

    /// A page dropped on a folder or section row (`target` is its id) or in
    /// a gap between rows of the tree.
    fn dropped(&self, item: &DragItem, target: &str, index: i32) {
        if item.kind != "page" && item.kind != "folder" {
            return;
        }
        let parent = if target == TREE_ZONE {
            self.gap_parent(usize::try_from(index).unwrap_or(0))
        } else if self.index_of(target).is_some() {
            Some(target.to_string())
        } else {
            return;
        };
        let both = Accepts {
            notes: true,
            folders: true,
        };
        let target = DropTarget {
            index: parent
                .as_deref()
                .and_then(|p| self.tree.index_of(p))
                .unwrap_or(0),
            node: parent.clone(),
            accepts: both,
            parent,
        };
        self.move_into(&item.id, &target);
    }

    /// The folder or section a drop in gap `gap` goes into: right under an
    /// open one's row, or the one holding the row above; else the top level.
    fn gap_parent(&self, gap: usize) -> Option<String> {
        let slots = self.slots.borrow();
        let above = slots.get(gap.checked_sub(1)?)?;
        if above.holds && above.open {
            return above.page.clone();
        }
        let mut depth = above.depth;
        for slot in slots[..gap - 1].iter().rev() {
            if slot.depth < depth {
                if slot.holds {
                    return slot.page.clone();
                }
                depth = slot.depth;
            }
        }
        None
    }

    fn icon_chosen(&self, icon: &str) {
        let Some(id) = self.waiting.borrow_mut().icon.take() else {
            return;
        };
        let icon: String = icon.trim().chars().take(ICON_MAX).collect();
        let current = self.node(&id).and_then(|n| n.icon).unwrap_or_default();
        if icon == current {
            return;
        }
        self.write(Write::UpdatePage {
            id,
            edit: PageEdit {
                icon: Some((!icon.is_empty()).then_some(icon)),
                ..PageEdit::default()
            },
        });
    }

    /// Asks first when the note is published, since deleting takes its
    /// public page down.
    fn delete(&self, id: &str) {
        let published = self
            .store
            .page(id)
            .and_then(|p| p.fields.publication.clone())
            .is_some_and(|p| p.live);
        if !published {
            return self.archive(id, false);
        }
        let label = self.node(id).map(|n| n.label().to_string());
        let label = label.as_deref().unwrap_or("Untitled");
        self.waiting.borrow_mut().delete = Some(id.to_string());
        self.state(|s| {
            s.set_confirm_title(format!("Delete “{label}” and unpublish it?").into());
            s.set_confirm_body(
                "Its public page stops working. Restoring it puts it back online.".into(),
            );
            s.set_confirm_requests(s.get_confirm_requests() + 1);
        });
    }

    fn delete_confirmed(&self) {
        let id = self.waiting.borrow_mut().delete.take();
        if let Some(id) = id {
            self.archive(&id, true);
        }
    }

    fn archive(&self, id: &str, confirm_takedown: bool) {
        let Some(node) = self.node(id) else { return };
        self.write(Write::Page {
            id: id.to_string(),
            action: PageAction::Archive { confirm_takedown },
        });
        let message = if node.kind == NodeKind::Note {
            format!("Deleted {}.", node.label())
        } else {
            format!("Deleted {}. What it held moved up a level.", node.label())
        };
        self.waiting.borrow_mut().restore = Some(id.to_string());
        self.note(&message, ToastKind::Info, "Restore");
    }

    fn restore(&self) {
        let id = self.waiting.borrow_mut().restore.take();
        if let Some(id) = id {
            self.write(Write::Page {
                id,
                action: PageAction::Restore,
            });
        }
    }

    /// The server makes the copy at the top level; it goes beside the
    /// original, and opens.
    fn duplicate(self: &Rc<Self>, id: String) {
        let parent = self
            .store
            .page(&id)
            .and_then(|p| p.fields.parent_id.clone());
        let weak: Weak<Panel> = Rc::downgrade(self);
        spawn(async move {
            let Some(panel) = weak.upgrade() else { return };
            match panel.store.duplicate_page(&id).await {
                Ok(copy) => {
                    let copy = copy.id().to_string();
                    if parent.is_some() {
                        panel.store.write(Write::UpdatePage {
                            id: copy.clone(),
                            edit: PageEdit {
                                parent_id: Some(parent),
                                ..PageEdit::default()
                            },
                        });
                    }
                    (panel.changed)();
                    (panel.navigate)(Route::Page(copy));
                }
                Err(e) => panel.note(&e.message, ToastKind::Error, ""),
            }
        });
    }

    fn note(&self, message: &str, kind: ToastKind, action: &str) {
        self.state(|s| {
            s.set_note(message.into());
            s.set_note_kind(kind);
            s.set_note_action(action.into());
            s.set_note_requests(s.get_note_requests() + 1);
        });
    }
}

impl StoreModel<AppStore> for Panel {
    fn apply(&self, store: &AppStore, events: &[aquamarine_core::store::Event]) {
        self.tree.apply(store, events);
        self.redraw();
    }
}

fn item(node: &PageNode) -> TreeItem {
    let emoji = node.icon.as_deref().filter(|i| !i.is_empty());
    let icon = match (node.kind, emoji) {
        (_, Some(_)) | (NodeKind::Section, None) => IconName::None,
        (NodeKind::Folder, None) => IconName::Folder,
        (NodeKind::Note, None) => IconName::File,
    };
    let label = match emoji {
        Some(emoji) => format!("{emoji} {}", node.label()),
        None => node.label().to_string(),
    };
    let count = if node.kind == NodeKind::Folder && !node.expanded && node.children > 0 {
        node.children.to_string()
    } else {
        String::new()
    };
    TreeItem {
        id: node.id.as_str().into(),
        label: label.into(),
        icon,
        depth: node.depth as i32,
        expandable: node.expandable,
        expanded: node.expanded,
        count: count.into(),
        kind: match node.kind {
            NodeKind::Note => "page",
            NodeKind::Folder => "folder",
            NodeKind::Section => "",
        }
        .into(),
        ..TreeItem::default()
    }
}

fn entry(id: &str, label: &str, icon: IconName) -> MenuEntry {
    MenuEntry {
        id: id.into(),
        label: label.into(),
        icon,
        kind: MenuKind::Action,
        ..MenuEntry::default()
    }
}

fn separator() -> MenuEntry {
    MenuEntry {
        kind: MenuKind::Separator,
        ..MenuEntry::default()
    }
}

fn spawn(future: impl std::future::Future<Output = ()> + 'static) {
    if let Err(e) = slint::spawn_local(future) {
        eprintln!("aquamarine: could not start a task: {e}");
    }
}

fn connect(panel: &Rc<Panel>, window: &AppWindow) {
    let state = window.global::<PageTreeState>();
    let on = |f: fn(&Rc<Panel>, i32)| {
        let weak = Rc::downgrade(panel);
        move |index: i32| {
            if let Some(panel) = weak.upgrade() {
                f(&panel, index);
            }
        }
    };
    state.on_activated(on(|p, i| p.activated(i)));
    state.on_toggled(on(|p, i| p.toggle(i)));
    state.on_menu_requested(on(|p, i| p.menu_requested(i)));
    let text = |f: fn(&Rc<Panel>, &str)| {
        let weak = Rc::downgrade(panel);
        move |text: SharedString| {
            if let Some(panel) = weak.upgrade() {
                f(&panel, &text);
            }
        }
    };
    state.on_menu_chosen(text(|p, id| p.menu_chosen(id)));
    state.on_create(text(|p, kind| p.create(kind, None)));
    state.on_icon_chosen(text(|p, icon| p.icon_chosen(icon)));
    let weak = Rc::downgrade(panel);
    state.on_renamed(move |index, text| {
        if let Some(panel) = weak.upgrade() {
            panel.renamed(index, &text);
        }
    });
    let weak = Rc::downgrade(panel);
    state.on_delete_confirmed(move || {
        if let Some(panel) = weak.upgrade() {
            panel.delete_confirmed();
        }
    });
    let weak = Rc::downgrade(panel);
    state.on_note_action_pressed(move || {
        if let Some(panel) = weak.upgrade() {
            panel.restore();
        }
    });
}
