//! Where an extension's contributions appear in the app, keyed by extension
//! id so that unloading an extension removes all of them at once.

use std::fmt;
use std::rc::Rc;

use super::schema::Node;
use crate::shortcuts::{BindError, Binding, BindingHandle, Owner, Registry, ScopeId, Shortcut};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Slot {
    MenuItem,
    PaletteCommand,
    ToolbarAction,
    DialogBody,
    SettingsPanel,
    /// A view of the extension's own, opened from the sidebar.
    Widget,
    /// A tile on the dashboard.
    Tile,
}

impl Slot {
    /// Panels show a tree; commands run when chosen and may have a
    /// shortcut.
    pub fn shows_tree(self) -> bool {
        matches!(
            self,
            Slot::DialogBody | Slot::SettingsPanel | Slot::Widget | Slot::Tile
        )
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Contribution {
    pub slot: Slot,
    /// Unique within the extension, with the same characters as an action.
    pub id: String,
    pub label: String,
    /// Commands only.
    pub shortcut: Option<Shortcut>,
    /// Panels only.
    pub tree: Option<Node>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Entry {
    pub extension: String,
    pub contribution: Contribution,
}

impl Entry {
    /// The action name its shortcut is bound to: `extension.id`.
    pub fn action(&self) -> String {
        format!("{}.{}", self.extension, self.contribution.id)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum SlotError {
    /// The id is empty, too long or has characters an action cannot.
    BadId,
    EmptyLabel,
    /// The extension already has a contribution with this id.
    Duplicate,
    NeedsTree,
    /// A command was given a tree, or a panel a shortcut.
    WrongSlot,
    /// The shortcut registry refused the shortcut: it is reserved or bound
    /// to another action.
    Shortcut(BindError),
}

impl fmt::Display for SlotError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SlotError::BadId => write!(
                f,
                "an id is 1 to 64 lowercase letters, digits, '-', '_', '.' and ':'"
            ),
            SlotError::EmptyLabel => write!(f, "a contribution needs a label"),
            SlotError::Duplicate => write!(f, "the extension already has this id"),
            SlotError::NeedsTree => write!(f, "this slot shows a tree; none was given"),
            SlotError::WrongSlot => write!(
                f,
                "only commands take a shortcut, and only panels take a tree"
            ),
            SlotError::Shortcut(e) => write!(f, "{e}"),
        }
    }
}

impl std::error::Error for SlotError {}

/// The app's slots. Shortcuts are bound in the global scope of `registry`,
/// so conflicts with the app's own shortcuts are found there.
pub struct Slots {
    registry: Registry,
    entries: Vec<(Entry, Option<BindingHandle>)>,
    on_run: Rc<dyn Fn(&Entry)>,
}

impl Slots {
    /// `on_run` is called when a contribution's shortcut is pressed.
    pub fn new(registry: Registry, on_run: impl Fn(&Entry) + 'static) -> Slots {
        Slots {
            registry,
            entries: Vec::new(),
            on_run: Rc::new(on_run),
        }
    }

    pub fn register(
        &mut self,
        extension: &str,
        contribution: Contribution,
    ) -> Result<(), SlotError> {
        let id = &contribution.id;
        let valid_id = (1..=64).contains(&id.len())
            && id
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"-_.:".contains(&b));
        if !valid_id {
            return Err(SlotError::BadId);
        }
        if contribution.label.trim().is_empty() {
            return Err(SlotError::EmptyLabel);
        }
        if self
            .entries
            .iter()
            .any(|(e, _)| e.extension == extension && e.contribution.id == *id)
        {
            return Err(SlotError::Duplicate);
        }
        let panel = contribution.slot.shows_tree();
        if panel && contribution.tree.is_none() {
            return Err(SlotError::NeedsTree);
        }
        if (panel && contribution.shortcut.is_some()) || (!panel && contribution.tree.is_some()) {
            return Err(SlotError::WrongSlot);
        }
        let entry = Entry {
            extension: extension.to_string(),
            contribution,
        };
        let handle = match entry.contribution.shortcut {
            Some(shortcut) => {
                let binding = Binding::new(
                    Owner::Extension(extension.to_string()),
                    &entry.action(),
                    &entry.contribution.label,
                    shortcut,
                );
                let on_run = self.on_run.clone();
                let run = entry.clone();
                let handle = self
                    .registry
                    .bind(ScopeId::GLOBAL, binding, move || on_run(&run))
                    .map_err(SlotError::Shortcut)?;
                Some(handle)
            }
            None => None,
        };
        self.entries.push((entry, handle));
        Ok(())
    }

    /// Removes every contribution of `extension` and unbinds its shortcuts.
    pub fn unregister(&mut self, extension: &str) {
        self.entries.retain(|(e, _)| e.extension != extension);
    }

    /// The contributions in `slot`, in the order they were registered.
    pub fn entries(&self, slot: Slot) -> impl Iterator<Item = &Entry> {
        self.entries
            .iter()
            .map(|(e, _)| e)
            .filter(move |e| e.contribution.slot == slot)
    }
}
