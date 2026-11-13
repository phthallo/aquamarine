//! View models over the store's records, kept current from
//! [`Store::take_events`]. A screen makes one when it opens and adds it to
//! [`Models`] (`Context::models`); the shell hands every batch of events to
//! the models it holds. Rows change one at a time, so a list of thousands
//! keeps its scroll place and its row elements.
//!
//! - [`RecordList`]: tasks, projects or pages as rows of the screen's own
//!   type, filtered and sorted.
//! - [`PageTree`]: sections, folders and notes as a flattened tree.

mod page_tree;

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::{Rc, Weak};

use aquamarine_core::api::projects::Project;
use aquamarine_core::api::tasks::Task;
use aquamarine_core::store::{Clock, Collection, Event, Keys, NotePage, Storage, Store, Transport};
use slint::{Model, ModelRc, VecModel};

pub(crate) use page_tree::patch;
pub use page_tree::{Accepts, DropTarget, NodeKind, PageNode, PageTree};

/// A view model that follows the store.
pub trait StoreModel<St> {
    /// Takes the store's events since the last call, oldest first.
    fn apply(&self, store: &St, events: &[Event]);
}

/// The live models of the shown screen. Holds them weakly: a model goes
/// when the screen that made it drops it.
pub struct Models<St> {
    live: RefCell<Vec<Weak<dyn StoreModel<St>>>>,
}

impl<St> Default for Models<St> {
    fn default() -> Self {
        Models {
            live: RefCell::new(Vec::new()),
        }
    }
}

impl<St> Models<St> {
    pub fn add<M: StoreModel<St> + 'static>(&self, model: &Rc<M>) {
        let model: Rc<dyn StoreModel<St>> = model.clone();
        self.live.borrow_mut().push(Rc::downgrade(&model));
    }

    pub fn apply(&self, store: &St, events: &[Event]) {
        if events.is_empty() {
            return;
        }
        // A model may add another while it applies.
        let live: Vec<Rc<dyn StoreModel<St>>> = {
            let mut list = self.live.borrow_mut();
            list.retain(|m| m.strong_count() > 0);
            list.iter().filter_map(Weak::upgrade).collect()
        };
        for model in live {
            model.apply(store, events);
        }
    }
}

/// A record collection the store keeps.
pub trait Record: Clone + 'static {
    const COLLECTION: Collection;
    fn id(&self) -> &str;
    fn all<S: Storage, T: Transport, K: Keys, C: Clock>(store: &Store<S, T, K, C>) -> Vec<Self>;
    fn get<S: Storage, T: Transport, K: Keys, C: Clock>(
        store: &Store<S, T, K, C>,
        id: &str,
    ) -> Option<Self>;
}

impl Record for Task {
    const COLLECTION: Collection = Collection::Tasks;
    fn id(&self) -> &str {
        &self.id
    }
    fn all<S: Storage, T: Transport, K: Keys, C: Clock>(store: &Store<S, T, K, C>) -> Vec<Self> {
        store.tasks()
    }
    fn get<S: Storage, T: Transport, K: Keys, C: Clock>(
        store: &Store<S, T, K, C>,
        id: &str,
    ) -> Option<Self> {
        store.task(id)
    }
}

impl Record for Project {
    const COLLECTION: Collection = Collection::Projects;
    fn id(&self) -> &str {
        &self.id
    }
    fn all<S: Storage, T: Transport, K: Keys, C: Clock>(store: &Store<S, T, K, C>) -> Vec<Self> {
        store.projects()
    }
    fn get<S: Storage, T: Transport, K: Keys, C: Clock>(
        store: &Store<S, T, K, C>,
        id: &str,
    ) -> Option<Self> {
        let id = store.server_id(id);
        store.projects().into_iter().find(|p| p.id == id)
    }
}

impl Record for NotePage {
    const COLLECTION: Collection = Collection::Pages;
    fn id(&self) -> &str {
        NotePage::id(self)
    }
    fn all<S: Storage, T: Transport, K: Keys, C: Clock>(store: &Store<S, T, K, C>) -> Vec<Self> {
        store.pages()
    }
    fn get<S: Storage, T: Transport, K: Keys, C: Clock>(
        store: &Store<S, T, K, C>,
        id: &str,
    ) -> Option<Self> {
        store.page(id)
    }
}

type Keep<R> = Box<dyn Fn(&R) -> bool>;
type OrderBy<R, O> = Box<dyn Fn(&R) -> O>;
type ToRow<R, Row> = Box<dyn Fn(&R) -> Row>;

/// The records of one collection that `keep` takes, as rows made by `row`,
/// sorted by `order` and then by id. A changed record changes its own row,
/// or moves it when its order changed; nothing else is touched.
pub struct RecordList<R, Row, O> {
    rows: Rc<VecModel<Row>>,
    /// Each row's order and id, sorted, beside `rows`.
    sorted: RefCell<Vec<(O, String)>>,
    orders: RefCell<HashMap<String, O>>,
    keep: Keep<R>,
    order: OrderBy<R, O>,
    row: ToRow<R, Row>,
}

impl<R, Row, O> RecordList<R, Row, O>
where
    R: Record,
    Row: Clone + PartialEq + 'static,
    O: Ord + Clone + 'static,
{
    pub fn new<S: Storage, T: Transport, K: Keys, C: Clock>(
        store: &Store<S, T, K, C>,
        keep: impl Fn(&R) -> bool + 'static,
        order: impl Fn(&R) -> O + 'static,
        row: impl Fn(&R) -> Row + 'static,
    ) -> Self {
        let mut kept: Vec<(O, String, Row)> = R::all(store)
            .iter()
            .filter(|r| keep(r))
            .map(|r| (order(r), r.id().to_string(), row(r)))
            .collect();
        kept.sort_by(|a, b| (&a.0, &a.1).cmp(&(&b.0, &b.1)));
        let orders = kept
            .iter()
            .map(|(o, id, _)| (id.clone(), o.clone()))
            .collect();
        let (sorted, rows): (Vec<_>, Vec<_>) =
            kept.into_iter().map(|(o, id, row)| ((o, id), row)).unzip();
        RecordList {
            rows: Rc::new(VecModel::from(rows)),
            sorted: RefCell::new(sorted),
            orders: RefCell::new(orders),
            keep: Box::new(keep),
            order: Box::new(order),
            row: Box::new(row),
        }
    }

    /// For a kit list's `items`.
    pub fn rows(&self) -> ModelRc<Row> {
        ModelRc::from(self.rows.clone())
    }

    pub fn len(&self) -> usize {
        self.rows.row_count()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// The record id of row `index`.
    pub fn id_at(&self, index: usize) -> Option<String> {
        self.sorted.borrow().get(index).map(|(_, id)| id.clone())
    }

    pub fn index_of(&self, id: &str) -> Option<usize> {
        let order = self.orders.borrow().get(id)?.clone();
        self.sorted
            .borrow()
            .binary_search_by(|(o, i)| (o, i.as_str()).cmp(&(&order, id)))
            .ok()
    }

    fn put(&self, id: &str, record: Option<R>) {
        let next = record
            .filter(|r| (self.keep)(r))
            .map(|r| ((self.order)(&r), (self.row)(&r)));
        let at = self.index_of(id);
        match (at, next) {
            (Some(i), Some((order, row))) => {
                if self.sorted.borrow()[i].0 == order {
                    if self.rows.row_data(i).as_ref() != Some(&row) {
                        self.rows.set_row_data(i, row);
                    }
                } else {
                    self.take(i);
                    self.insert(order, id, row);
                }
            }
            (Some(i), None) => self.take(i),
            (None, Some((order, row))) => self.insert(order, id, row),
            (None, None) => {}
        }
    }

    fn take(&self, index: usize) {
        let (_, id) = self.sorted.borrow_mut().remove(index);
        self.orders.borrow_mut().remove(&id);
        self.rows.remove(index);
    }

    fn insert(&self, order: O, id: &str, row: Row) {
        let at = self
            .sorted
            .borrow()
            .binary_search_by(|(o, i)| (o, i.as_str()).cmp(&(&order, id)))
            .unwrap_or_else(|i| i);
        self.sorted
            .borrow_mut()
            .insert(at, (order.clone(), id.to_string()));
        self.orders.borrow_mut().insert(id.to_string(), order);
        self.rows.insert(at, row);
    }

    /// Every record read again, changing only the rows that differ.
    fn reconcile<S: Storage, T: Transport, K: Keys, C: Clock>(&self, store: &Store<S, T, K, C>) {
        let all = R::all(store);
        let present: HashSet<&str> = all.iter().map(Record::id).collect();
        let gone: Vec<String> = self
            .orders
            .borrow()
            .keys()
            .filter(|id| !present.contains(id.as_str()))
            .cloned()
            .collect();
        for id in gone {
            self.put(&id, None);
        }
        for record in all {
            let id = record.id().to_string();
            self.put(&id, Some(record));
        }
    }
}

impl<R, Row, O, S, T, K, C> StoreModel<Store<S, T, K, C>> for RecordList<R, Row, O>
where
    R: Record,
    Row: Clone + PartialEq + 'static,
    O: Ord + Clone + 'static,
    S: Storage,
    T: Transport,
    K: Keys,
    C: Clock,
{
    fn apply(&self, store: &Store<S, T, K, C>, events: &[Event]) {
        // The store already holds the outcome of every event in the batch.
        if events.iter().any(|e| matches!(e, Event::Reloaded)) {
            return self.reconcile(store);
        }
        for event in events {
            match event {
                Event::Changed { collection, id } if *collection == R::COLLECTION => {
                    let id = store.server_id(id);
                    self.put(&id, R::get(store, &id));
                }
                Event::Removed { collection, id } if *collection == R::COLLECTION => {
                    self.put(id, None);
                    self.put(&store.server_id(id), None);
                }
                Event::Adopted {
                    collection,
                    local_id,
                    id,
                } if *collection == R::COLLECTION => {
                    self.put(local_id, None);
                    self.put(id, R::get(store, id));
                }
                _ => {}
            }
        }
    }
}
