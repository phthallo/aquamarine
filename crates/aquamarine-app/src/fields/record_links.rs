//! The "Linked" field of a task or event: the records it refers to, saved
//! as `record_refs` such as "aquamarine/note-<id>".

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use aquamarine_core::links::{CoreKind, CoreRef, core_label};
use aquamarine_core::store::{Clock, Keys, Storage, Store, Transport};
use aquamarine_kit::suggest::Suggestions;
use aquamarine_kit::{IconName, OptionItem};
use slint::{ModelRc, VecModel};

use super::SUGGESTIONS;
use super::reference::core_matches;
use crate::ChipItem;

/// The chip of a record that is gone, archived or locked on this device.
const UNAVAILABLE: &str = "Unavailable";

pub struct RecordLinks {
    /// The record being edited, which is not offered.
    own: Option<String>,
    refs: RefCell<Vec<String>>,
    chips: Rc<VecModel<ChipItem>>,
    /// Labels of records picked here that the store cannot name.
    labels: RefCell<HashMap<String, String>>,
    /// The ref and label of each suggestion row.
    offered: RefCell<Vec<(String, String)>>,
    suggestions: Suggestions,
}

impl RecordLinks {
    /// `own`: the ref of the record being edited, if it is saved.
    pub fn new(own: Option<String>, set_searching: impl Fn(bool) + 'static) -> RecordLinks {
        RecordLinks {
            own,
            refs: RefCell::default(),
            chips: Rc::new(VecModel::default()),
            labels: RefCell::default(),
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

    /// Shows the saved `record_refs` of the record being edited.
    pub fn set<S: Storage, T: Transport, K: Keys, C: Clock>(
        &self,
        store: &Store<S, T, K, C>,
        refs: Vec<String>,
    ) {
        let chips: Vec<ChipItem> = refs.iter().map(|r| self.chip(store, r)).collect();
        self.chips.set_vec(chips);
        *self.refs.borrow_mut() = refs;
    }

    pub fn refs(&self) -> Vec<String> {
        self.refs.borrow().clone()
    }

    /// The ref of chip `index`, to open it.
    pub fn ref_at(&self, index: usize) -> Option<String> {
        self.refs.borrow().get(index).cloned()
    }

    /// From the field's `query`: notes and tasks on this device whose title
    /// contains `text`, except this record and those already linked.
    pub fn query<S: Storage, T: Transport, K: Keys, C: Clock>(
        &self,
        store: &Store<S, T, K, C>,
        text: &str,
    ) {
        let query = self.suggestions.ask();
        let refs = self.refs.borrow();
        let mut offered = Vec::new();
        let mut rows = Vec::new();
        for (kind, icon) in [
            (CoreKind::Note, IconName::File),
            (CoreKind::Task, IconName::Check),
        ] {
            for found in core_matches(store, kind, text, None) {
                let Some(r) = found.id.split_once('-').map(|(_, id)| {
                    CoreRef {
                        kind,
                        id: id.to_string(),
                    }
                    .to_string()
                }) else {
                    continue;
                };
                if refs.contains(&r) || self.own.as_ref() == Some(&r) {
                    continue;
                }
                rows.push(OptionItem {
                    label: found.title.as_str().into(),
                    detail: found.subtitle.as_str().into(),
                    icon,
                    disabled: false,
                });
                offered.push((r, found.title));
            }
        }
        drop(refs);
        rows.truncate(SUGGESTIONS);
        offered.truncate(SUGGESTIONS);
        *self.offered.borrow_mut() = offered;
        self.suggestions.answer(query, rows);
    }

    /// From the field's `picked`. True when the links changed.
    pub fn picked(&self, index: usize) -> bool {
        let Some((r, label)) = self.offered.borrow().get(index).cloned() else {
            return false;
        };
        if self.refs.borrow().contains(&r) {
            return false;
        }
        self.chips.push(ChipItem {
            label: label.as_str().into(),
            icon: icon_of(&r),
        });
        self.labels.borrow_mut().insert(r.clone(), label);
        self.refs.borrow_mut().push(r);
        true
    }

    /// From the field's `removed`.
    pub fn removed(&self, index: usize) -> bool {
        if index >= self.refs.borrow().len() {
            return false;
        }
        self.refs.borrow_mut().remove(index);
        self.chips.remove(index);
        true
    }

    fn chip<S: Storage, T: Transport, K: Keys, C: Clock>(
        &self,
        store: &Store<S, T, K, C>,
        r: &str,
    ) -> ChipItem {
        let label = CoreRef::parse(r)
            .and_then(|c| core_label(store, &c))
            .or_else(|| self.labels.borrow().get(r).cloned())
            .unwrap_or_else(|| UNAVAILABLE.to_string());
        ChipItem {
            label: label.as_str().into(),
            icon: icon_of(r),
        }
    }
}

fn icon_of(r: &str) -> IconName {
    match CoreRef::parse(r).map(|c| c.kind) {
        Some(CoreKind::Note) => IconName::File,
        Some(CoreKind::Task) => IconName::Check,
        Some(CoreKind::Event) => IconName::Calendar,
        None => IconName::None,
    }
}
