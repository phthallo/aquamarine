//! Suggestions for a `Picker` or `ChipInput` from a source that answers
//! later, such as a record search. Answers can arrive in any order; only the
//! answer to the newest query is shown, so a slow answer to "a" cannot
//! replace the answer to "ada".

use std::cell::Cell;
use std::rc::Rc;

use slint::{ModelRc, VecModel};

use crate::OptionItem;

/// One query, answered with [`Suggestions::answer`]. It is `Send`, so a
/// worker can carry it back to the event loop with the results.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Query(u64);

/// The suggestions of one field. Bind [`Suggestions::model`] to its
/// `suggestions`; `set_searching` sets its `searching`.
pub struct Suggestions {
    items: Rc<VecModel<OptionItem>>,
    asked: Cell<u64>,
    set_searching: Box<dyn Fn(bool)>,
}

impl Suggestions {
    pub fn new(set_searching: impl Fn(bool) + 'static) -> Suggestions {
        Suggestions {
            items: Rc::new(VecModel::default()),
            asked: Cell::new(0),
            set_searching: Box::new(set_searching),
        }
    }

    pub fn model(&self) -> ModelRc<OptionItem> {
        ModelRc::from(self.items.clone())
    }

    /// Starts a query, from the field's `query` callback. The field shows
    /// that it is searching and keeps the last results until the answer.
    pub fn ask(&self) -> Query {
        let query = Query(self.asked.get() + 1);
        self.asked.set(query.0);
        (self.set_searching)(true);
        query
    }

    /// Shows `items` if `query` is the newest one asked and returns true.
    /// An answer to an older query changes nothing and returns false.
    pub fn answer(&self, query: Query, items: impl IntoIterator<Item = OptionItem>) -> bool {
        if query.0 != self.asked.get() {
            return false;
        }
        self.items.set_vec(items.into_iter().collect::<Vec<_>>());
        (self.set_searching)(false);
        true
    }
}
