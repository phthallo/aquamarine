//! Tags, categories and locations, offered from the values already used on
//! this device's tasks and notes (docs/behaviour/notes/page-properties.md).

use std::cell::RefCell;
use std::collections::BTreeSet;
use std::rc::Rc;

use aquamarine_core::store::{Clock, Keys, Storage, Store, Transport};
use aquamarine_kit::suggest::Suggestions;
use aquamarine_kit::{IconName, OptionItem};
use slint::{ModelRc, VecModel};

use super::{SUGGESTIONS, hit};
use crate::ChipItem;

/// The tags typed in `text`: split at commas, without a leading `#`, each
/// once.
pub fn split_tags(text: &str) -> Vec<String> {
    let mut tags: Vec<String> = Vec::new();
    for tag in text.split(',') {
        let tag = tag.trim().trim_start_matches('#').trim();
        if !tag.is_empty() && !tags.iter().any(|t| t == tag) {
            tags.push(tag.to_string());
        }
    }
    tags
}

pub fn known_tags<S: Storage, T: Transport, K: Keys, C: Clock>(
    store: &Store<S, T, K, C>,
) -> Vec<String> {
    let mut names = BTreeSet::new();
    names.extend(store.tasks().into_iter().flat_map(|t| t.tags));
    names.extend(store.pages().into_iter().flat_map(|p| p.fields.tags));
    names.into_iter().collect()
}

pub fn known_categories<S: Storage, T: Transport, K: Keys, C: Clock>(
    store: &Store<S, T, K, C>,
) -> Vec<String> {
    let mut names = BTreeSet::new();
    names.extend(store.tasks().into_iter().filter_map(|t| t.category));
    names.extend(store.pages().into_iter().filter_map(|p| p.fields.category));
    names.into_iter().filter(|n| !n.is_empty()).collect()
}

/// Places used on tasks, plus `seen` elsewhere (the calendar passes the
/// locations of the events it loaded).
pub fn known_locations<S: Storage, T: Transport, K: Keys, C: Clock>(
    store: &Store<S, T, K, C>,
    seen: &[String],
) -> Vec<String> {
    let mut names: BTreeSet<String> = seen.iter().cloned().collect();
    names.extend(store.tasks().into_iter().filter_map(|t| t.location));
    names.into_iter().filter(|n| !n.is_empty()).collect()
}

/// The suggestions of a `ValueInput`: the known values that contain what
/// is typed. The typed text is the value, so nothing else is offered.
pub struct ValuePicker {
    known: RefCell<Vec<String>>,
    suggestions: Suggestions,
}

impl ValuePicker {
    pub fn new(known: Vec<String>, set_searching: impl Fn(bool) + 'static) -> ValuePicker {
        ValuePicker {
            known: RefCell::new(known),
            suggestions: Suggestions::new(set_searching),
        }
    }

    pub fn set_known(&self, known: Vec<String>) {
        *self.known.borrow_mut() = known;
    }

    pub fn model(&self) -> ModelRc<OptionItem> {
        self.suggestions.model()
    }

    /// From the field's `query`.
    pub fn query(&self, text: &str) {
        let needle = text.trim().to_lowercase();
        let found: Vec<OptionItem> = self
            .known
            .borrow()
            .iter()
            .filter(|v| hit(v, &needle) && v.to_lowercase() != needle)
            .take(SUGGESTIONS)
            .map(|v| option(v, IconName::None))
            .collect();
        let query = self.suggestions.ask();
        self.suggestions.answer(query, found);
    }
}

/// The chips of a `TagsInput` and what it offers: the known tags not yet
/// chosen, then "Add “<typed>”" when the typed tag is new.
pub struct TagsInput {
    tags: RefCell<Vec<String>>,
    chips: Rc<VecModel<ChipItem>>,
    known: RefCell<Vec<String>>,
    /// The tag each suggestion row adds.
    offered: RefCell<Vec<String>>,
    suggestions: Suggestions,
}

impl TagsInput {
    pub fn new(known: Vec<String>, set_searching: impl Fn(bool) + 'static) -> TagsInput {
        TagsInput {
            tags: RefCell::default(),
            chips: Rc::new(VecModel::default()),
            known: RefCell::new(known),
            offered: RefCell::default(),
            suggestions: Suggestions::new(set_searching),
        }
    }

    pub fn chips(&self) -> ModelRc<ChipItem> {
        ModelRc::from(self.chips.clone())
    }

    pub fn suggestions(&self) -> ModelRc<OptionItem> {
        self.suggestions.model()
    }

    pub fn set_known(&self, known: Vec<String>) {
        *self.known.borrow_mut() = known;
    }

    /// Shows the tags of the record being edited.
    pub fn set(&self, tags: Vec<String>) {
        self.chips
            .set_vec(tags.iter().map(|t| chip(t)).collect::<Vec<_>>());
        *self.tags.borrow_mut() = tags;
    }

    pub fn tags(&self) -> Vec<String> {
        self.tags.borrow().clone()
    }

    /// From the field's `query`.
    pub fn query(&self, text: &str) {
        let typed = text.trim().trim_start_matches('#').trim().to_string();
        let needle = typed.to_lowercase();
        let tags = self.tags.borrow();
        let mut offered: Vec<String> = self
            .known
            .borrow()
            .iter()
            .filter(|k| !tags.contains(k) && hit(k, &needle))
            .take(SUGGESTIONS)
            .cloned()
            .collect();
        let mut rows: Vec<OptionItem> = offered.iter().map(|t| option(t, IconName::Hash)).collect();
        let fresh = !typed.is_empty()
            && !tags.contains(&typed)
            && !self
                .known
                .borrow()
                .iter()
                .any(|k| k.to_lowercase() == needle);
        if fresh {
            rows.push(option(&format!("Add “{typed}”"), IconName::Plus));
            offered.push(typed);
        }
        drop(tags);
        *self.offered.borrow_mut() = offered;
        let query = self.suggestions.ask();
        self.suggestions.answer(query, rows);
    }

    /// From the field's `picked`. True when the tags changed.
    pub fn picked(&self, index: usize) -> bool {
        let tag = self.offered.borrow().get(index).cloned();
        tag.is_some_and(|tag| self.add(vec![tag]))
    }

    /// From the field's `added`: the typed text, split at commas.
    pub fn added(&self, text: &str) -> bool {
        self.add(split_tags(text))
    }

    /// From the field's `removed`.
    pub fn removed(&self, index: usize) -> bool {
        if index >= self.tags.borrow().len() {
            return false;
        }
        self.tags.borrow_mut().remove(index);
        self.chips.remove(index);
        true
    }

    fn add(&self, new: Vec<String>) -> bool {
        let mut changed = false;
        for tag in new {
            if !self.tags.borrow().contains(&tag) {
                self.chips.push(chip(&tag));
                self.tags.borrow_mut().push(tag);
                changed = true;
            }
        }
        changed
    }
}

fn chip(tag: &str) -> ChipItem {
    ChipItem {
        label: tag.into(),
        icon: IconName::None,
    }
}

pub(super) fn option(label: &str, icon: IconName) -> OptionItem {
    OptionItem {
        label: label.into(),
        detail: Default::default(),
        icon,
        disabled: false,
    }
}
