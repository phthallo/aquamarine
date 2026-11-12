//! The keyboard shortcut registry. The app, its screens, kit components and
//! extensions bind chords to actions here, so every conflict is found in one
//! place.
//!
//! Scopes nest: the global scope, then screens, then focused components,
//! then text fields. A key press is looked up from the focused scope
//! outwards and the innermost binding wins. Bindings and scopes are owned by
//! handles that remove them when dropped.
//!
//! Slint side: `ui/shortcuts.slint` has `ShortcutScope`, a `FocusScope` that
//! forwards key presses its children do not take to the `KitShortcuts`
//! global. The app connects that global to `Registry::key_pressed`.

mod chord;
pub mod defaults;
mod reserved;

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::fmt;
use std::rc::{Rc, Weak};

pub use chord::{Chord, Key, KeyEvent, Modifiers, Os, ParseError, Shortcut, SlintModifiers};
pub use defaults::{DEFAULTS, DefaultBinding};
pub use reserved::Reserved;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum ScopeKind {
    Global,
    Screen,
    Component,
    TextInput,
}

/// Identifies a scope; `raw` is the value a `ShortcutScope` holds in Slint.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ScopeId(i32);

impl ScopeId {
    pub const GLOBAL: ScopeId = ScopeId(0);

    pub fn raw(self) -> i32 {
        self.0
    }

    pub fn from_raw(raw: i32) -> ScopeId {
        ScopeId(raw)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Owner {
    /// Part of the app, named by area (`shell`, `focus`, `kit`).
    App(String),
    /// An installed extension, named by id.
    Extension(String),
}

impl fmt::Display for Owner {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Owner::App(area) => write!(f, "app ({area})"),
            Owner::Extension(id) => write!(f, "extension {id:?}"),
        }
    }
}

/// An action and the chords that run it.
#[derive(Clone, Debug)]
pub struct Binding {
    pub owner: Owner,
    pub action: String,
    pub label: String,
    pub shortcuts: Vec<Shortcut>,
    /// While focus is inside this binding's scope, its chords win over the
    /// same chords in enclosing scopes. Only the app may shadow.
    pub shadows: bool,
}

impl Binding {
    pub fn new(owner: Owner, action: &str, label: &str, shortcut: Shortcut) -> Binding {
        Binding {
            owner,
            action: action.to_string(),
            label: label.to_string(),
            shortcuts: vec![shortcut],
            shadows: false,
        }
    }

    pub fn or(mut self, shortcut: Shortcut) -> Binding {
        self.shortcuts.push(shortcut);
        self
    }

    pub fn shadowing(mut self) -> Binding {
        self.shadows = true;
        self
    }
}

/// The chord is already bound in this scope, or in one that encloses or is
/// enclosed by it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Conflict {
    pub chord: String,
    pub action: String,
    pub owner: Owner,
    pub bound_action: String,
    pub bound_owner: Owner,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BindError {
    Conflict(Box<Conflict>),
    Reserved {
        chord: String,
        action: String,
        owner: Owner,
        reserved: Reserved,
    },
    UnknownScope(ScopeId),
    /// `bind_default` was given an action that is not in `DEFAULTS`, or a
    /// scope of another kind or name than the default's.
    NotADefault {
        action: String,
    },
}

impl fmt::Display for BindError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            BindError::Conflict(c) => write!(
                f,
                "{} for {:?} ({}) is already bound to {:?} ({})",
                c.chord, c.action, c.owner, c.bound_action, c.bound_owner
            ),
            BindError::Reserved {
                chord,
                action,
                owner,
                reserved,
            } => write!(
                f,
                "{chord} for {action:?} ({owner}) is reserved for {reserved}"
            ),
            BindError::UnknownScope(id) => write!(f, "scope {} does not exist", id.0),
            BindError::NotADefault { action } => {
                write!(f, "{action:?} is not a default binding for this scope")
            }
        }
    }
}

impl std::error::Error for BindError {}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ScopeError {
    UnknownParent(ScopeId),
    /// Scopes nest global, screen, component, text input; components may
    /// nest in components, and nothing nests in a text input.
    BadNesting {
        parent: ScopeKind,
        child: ScopeKind,
    },
}

impl fmt::Display for ScopeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ScopeError::UnknownParent(id) => write!(f, "parent scope {} does not exist", id.0),
            ScopeError::BadNesting { parent, child } => {
                write!(f, "a {child:?} scope cannot be inside a {parent:?} scope")
            }
        }
    }
}

impl std::error::Error for ScopeError {}

/// The binding a key press runs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Match {
    pub action: String,
    pub owner: Owner,
    pub scope: ScopeId,
}

/// A bound chord, for a help screen or the palette.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Listed {
    pub action: String,
    pub label: String,
    pub owner: Owner,
    pub scope_kind: ScopeKind,
    pub scope_name: String,
    pub chord: Chord,
    pub chord_label: String,
}

struct Scope {
    parent: Option<ScopeId>,
    kind: ScopeKind,
    name: String,
}

struct Entry {
    scope: ScopeId,
    chord: Chord,
    owner: Owner,
    action: String,
    label: String,
    shadows: bool,
    run: Rc<dyn Fn()>,
}

struct Inner {
    os: Os,
    scopes: BTreeMap<ScopeId, Scope>,
    entries: BTreeMap<u64, Entry>,
    next_scope: i32,
    next_entry: u64,
}

impl Inner {
    /// `scope` and its ancestors, innermost first.
    fn chain(&self, scope: ScopeId) -> Vec<ScopeId> {
        let mut chain = Vec::new();
        let mut at = Some(scope);
        while let Some(id) = at {
            let Some(s) = self.scopes.get(&id) else { break };
            chain.push(id);
            at = s.parent;
        }
        chain
    }

    fn encloses(&self, outer: ScopeId, inner: ScopeId) -> bool {
        self.chain(inner).contains(&outer)
    }

    fn check(&self, scope: ScopeId, binding: &Binding, chord: Chord) -> Result<(), BindError> {
        let os = self.os;
        let reserved = |reserved| BindError::Reserved {
            chord: chord.label(os),
            action: binding.action.clone(),
            owner: binding.owner.clone(),
            reserved,
        };
        if let Some(r) = reserved::for_everyone(chord, os) {
            return Err(reserved(r));
        }
        if let Owner::Extension(_) = binding.owner {
            if let Some(r) = reserved::for_extensions(chord, os) {
                return Err(reserved(r));
            }
            if let Some(action) = defaults::global_action(chord, os) {
                return Err(reserved(Reserved::App {
                    action: action.to_string(),
                }));
            }
        }
        let app_shadows = binding.shadows && matches!(binding.owner, Owner::App(_));
        for entry in self.entries.values().filter(|e| e.chord == chord) {
            let clash = if entry.scope == scope {
                true
            } else if self.encloses(entry.scope, scope) {
                !app_shadows
            } else if self.encloses(scope, entry.scope) {
                !(entry.shadows && matches!(entry.owner, Owner::App(_)))
            } else {
                false
            };
            if clash {
                return Err(BindError::Conflict(Box::new(Conflict {
                    chord: chord.label(os),
                    action: binding.action.clone(),
                    owner: binding.owner.clone(),
                    bound_action: entry.action.clone(),
                    bound_owner: entry.owner.clone(),
                })));
            }
        }
        Ok(())
    }

    fn find(&self, event: &KeyEvent, focus: ScopeId) -> Option<u64> {
        if event.composing {
            return None;
        }
        let chain = self.chain(focus);
        let in_text = chain
            .iter()
            .any(|id| self.scopes[id].kind == ScopeKind::TextInput);
        let leaves = reserved::leaves_text_field(event.chord, self.os);
        chain
            .iter()
            .filter(|id| !in_text || leaves || self.scopes[*id].kind == ScopeKind::TextInput)
            .find_map(|id| {
                self.entries
                    .iter()
                    .find(|(_, e)| e.scope == *id && e.chord == event.chord)
                    .map(|(key, _)| *key)
            })
    }

    fn remove_scope(&mut self, id: ScopeId) {
        let doomed: Vec<ScopeId> = self
            .scopes
            .keys()
            .copied()
            .filter(|s| self.encloses(id, *s))
            .collect();
        self.entries.retain(|_, e| !doomed.contains(&e.scope));
        self.scopes.retain(|s, _| !doomed.contains(s));
    }
}

/// The registry for one window tree. It is not `Send`: like Slint
/// components, it lives on the UI thread.
#[derive(Clone)]
pub struct Registry {
    inner: Rc<RefCell<Inner>>,
}

impl Registry {
    /// A registry with only the global scope, named `app`.
    pub fn new(os: Os) -> Registry {
        let mut scopes = BTreeMap::new();
        scopes.insert(
            ScopeId::GLOBAL,
            Scope {
                parent: None,
                kind: ScopeKind::Global,
                name: "app".to_string(),
            },
        );
        Registry {
            inner: Rc::new(RefCell::new(Inner {
                os,
                scopes,
                entries: BTreeMap::new(),
                next_scope: 1,
                next_entry: 0,
            })),
        }
    }

    pub fn os(&self) -> Os {
        self.inner.borrow().os
    }

    /// Adds a scope inside `parent`. It and everything inside it, bindings
    /// included, are removed when the handle is dropped.
    pub fn scope(
        &self,
        parent: ScopeId,
        kind: ScopeKind,
        name: &str,
    ) -> Result<ScopeHandle, ScopeError> {
        let mut inner = self.inner.borrow_mut();
        let parent_kind = inner
            .scopes
            .get(&parent)
            .ok_or(ScopeError::UnknownParent(parent))?
            .kind;
        let nests = match kind {
            ScopeKind::Global => false,
            ScopeKind::Screen => parent_kind == ScopeKind::Global,
            ScopeKind::Component | ScopeKind::TextInput => parent_kind != ScopeKind::TextInput,
        };
        if !nests {
            return Err(ScopeError::BadNesting {
                parent: parent_kind,
                child: kind,
            });
        }
        let id = ScopeId(inner.next_scope);
        inner.next_scope += 1;
        inner.scopes.insert(
            id,
            Scope {
                parent: Some(parent),
                kind,
                name: name.to_string(),
            },
        );
        Ok(ScopeHandle {
            registry: Rc::downgrade(&self.inner),
            id,
        })
    }

    /// Binds every chord of `binding` in `scope`, or none of them if one
    /// conflicts or is reserved. `run` is called when a press dispatches to
    /// it through `key_pressed`.
    pub fn bind(
        &self,
        scope: ScopeId,
        binding: Binding,
        run: impl Fn() + 'static,
    ) -> Result<BindingHandle, BindError> {
        let mut inner = self.inner.borrow_mut();
        if !inner.scopes.contains_key(&scope) {
            return Err(BindError::UnknownScope(scope));
        }
        let os = inner.os;
        let mut chords: Vec<Chord> = Vec::new();
        for shortcut in &binding.shortcuts {
            let chord = shortcut.resolve(os);
            if chords.contains(&chord) {
                continue;
            }
            inner.check(scope, &binding, chord)?;
            chords.push(chord);
        }
        let run: Rc<dyn Fn()> = Rc::new(run);
        let mut ids = Vec::new();
        for chord in chords {
            let id = inner.next_entry;
            inner.next_entry += 1;
            inner.entries.insert(
                id,
                Entry {
                    scope,
                    chord,
                    owner: binding.owner.clone(),
                    action: binding.action.clone(),
                    label: binding.label.clone(),
                    shadows: binding.shadows,
                    run: run.clone(),
                },
            );
            ids.push(id);
        }
        Ok(BindingHandle {
            registry: Rc::downgrade(&self.inner),
            ids,
        })
    }

    /// Binds the default `action` in `scope`, which must have the kind and
    /// name the default names.
    pub fn bind_default(
        &self,
        scope: ScopeId,
        action: &str,
        run: impl Fn() + 'static,
    ) -> Result<BindingHandle, BindError> {
        let not_a_default = || BindError::NotADefault {
            action: action.to_string(),
        };
        let default = defaults::find(action).ok_or_else(not_a_default)?;
        {
            let inner = self.inner.borrow();
            let s = inner
                .scopes
                .get(&scope)
                .ok_or(BindError::UnknownScope(scope))?;
            if s.kind != default.kind || s.name != default.context {
                return Err(not_a_default());
            }
        }
        let mut shortcuts = default.shortcuts();
        let first = shortcuts.next().expect("defaults have a chord");
        let mut binding = Binding::new(
            Owner::App(default.context.to_string()),
            default.action,
            default.label,
            first,
        );
        binding.shortcuts.extend(shortcuts);
        binding.shadows = default.shadows;
        self.bind(scope, binding, run)
    }

    /// The binding a press runs when focus is in `focus`: the innermost one
    /// in `focus` and its enclosing scopes. Presses during an input method
    /// composition run nothing. Inside a text field, enclosing scopes only
    /// see presses that leave the field (command chords, Escape, Tab and
    /// function keys); typing, caret keys and editing chords stay in it.
    pub fn dispatch(&self, event: &KeyEvent, focus: ScopeId) -> Option<Match> {
        let inner = self.inner.borrow();
        let id = inner.find(event, focus)?;
        let entry = &inner.entries[&id];
        Some(Match {
            action: entry.action.clone(),
            owner: entry.owner.clone(),
            scope: entry.scope,
        })
    }

    /// Runs the binding `dispatch` finds and returns whether the press is
    /// used up. A text field also uses up presses that must not reach
    /// enclosing scopes, so a `ShortcutScope` further out does not run them.
    pub fn key_pressed(&self, event: &KeyEvent, focus: ScopeId) -> bool {
        let (run, in_text) = {
            let inner = self.inner.borrow();
            let run = inner
                .find(event, focus)
                .map(|id| inner.entries[&id].run.clone());
            let in_text = inner
                .scopes
                .get(&focus)
                .is_some_and(|s| s.kind == ScopeKind::TextInput);
            (run, in_text)
        };
        if let Some(run) = run {
            run();
            return true;
        }
        in_text && (event.composing || !reserved::leaves_text_field(event.chord, self.os()))
    }

    /// Every bound chord, outermost scope first, then by label.
    pub fn bindings(&self) -> Vec<Listed> {
        let inner = self.inner.borrow();
        let mut list: Vec<Listed> = inner
            .entries
            .values()
            .map(|e| {
                let scope = &inner.scopes[&e.scope];
                Listed {
                    action: e.action.clone(),
                    label: e.label.clone(),
                    owner: e.owner.clone(),
                    scope_kind: scope.kind,
                    scope_name: scope.name.clone(),
                    chord: e.chord,
                    chord_label: e.chord.label(inner.os),
                }
            })
            .collect();
        list.sort_by(|a, b| {
            (a.scope_kind, &a.scope_name, &a.label).cmp(&(b.scope_kind, &b.scope_name, &b.label))
        });
        list
    }

    /// The label of the first chord bound to `action`, for a menu item or
    /// palette row.
    pub fn label(&self, action: &str) -> Option<String> {
        let inner = self.inner.borrow();
        inner
            .entries
            .values()
            .find(|e| e.action == action)
            .map(|e| e.chord.label(inner.os))
    }
}

/// Owns a scope; dropping it removes the scope, the scopes inside it and
/// their bindings.
pub struct ScopeHandle {
    registry: Weak<RefCell<Inner>>,
    id: ScopeId,
}

impl ScopeHandle {
    pub fn id(&self) -> ScopeId {
        self.id
    }
}

impl Drop for ScopeHandle {
    fn drop(&mut self) {
        if let Some(inner) = self.registry.upgrade() {
            inner.borrow_mut().remove_scope(self.id);
        }
    }
}

/// Owns a binding; dropping it removes its chords.
pub struct BindingHandle {
    registry: Weak<RefCell<Inner>>,
    ids: Vec<u64>,
}

impl Drop for BindingHandle {
    fn drop(&mut self) {
        if let Some(inner) = self.registry.upgrade() {
            let mut inner = inner.borrow_mut();
            for id in &self.ids {
                inner.entries.remove(id);
            }
        }
    }
}
