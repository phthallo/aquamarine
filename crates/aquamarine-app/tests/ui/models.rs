//! The view models against a store whose server is a fake.

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;
use std::rc::Rc;
use std::task::{Context, Poll, Waker};

use aquamarine_app::models::{NodeKind, PageTree, RecordList, StoreModel};
use aquamarine_core::api::tasks::{Task, TaskInput};
use aquamarine_core::sealed::{CollectionKey, EventText, PageText};
use aquamarine_core::store::{
    Clock, Encryption, Keys, Method, PageAction, Request, Response, Storage, StorageError, Store,
    Transport, Unreachable, Write,
};
use i_slint_core::model::{ModelChangeListener, ModelChangeListenerContainer};
use serde_json::{Value, json};
use slint::Model;

const ACCOUNT: &str = "00000000-0000-4000-8000-000000000003";

/// Offline until `online`; then answers page creates and updates with the
/// page as sent. Every request is logged.
#[derive(Default)]
struct Server {
    online: Cell<bool>,
    made: Cell<usize>,
    log: RefCell<Vec<(Method, String, Value)>>,
}

fn page_json(id: &str, sent: &Value) -> Value {
    let field = |name: &str| sent.get(name).cloned().unwrap_or(Value::Null);
    json!({
        "id": id, "kind": sent.get("kind").cloned().unwrap_or(json!("page")),
        "title": field("title"), "body": field("body"), "parent_id": field("parent_id"),
        "icon": null, "position": 0, "template": false, "favorite": false,
        "archived_at": null, "updated_at": "2026-11-12T09:00:00Z",
        "tags": [], "links": [], "aliases": [], "category": null, "date": null,
        "publication": null,
    })
}

impl Transport for &Server {
    async fn send(&self, request: Request) -> Result<Response, Unreachable> {
        let sent: Value = serde_json::from_str(request.body.as_deref().unwrap_or("null")).unwrap();
        self.log
            .borrow_mut()
            .push((request.method, request.path.clone(), sent.clone()));
        if !self.online.get() {
            return Err(Unreachable);
        }
        let page = match (request.method, request.path.as_str()) {
            (Method::Post, "/pages") => {
                self.made.set(self.made.get() + 1);
                page_json(&format!("page-{}", self.made.get()), &sent)
            }
            (Method::Patch, path) if path.starts_with("/pages/") => {
                page_json(&path["/pages/".len()..], &sent)
            }
            _ => return Err(Unreachable),
        };
        Ok(Response {
            status: 200,
            body: page.to_string(),
        })
    }
}

#[derive(Default)]
struct Disk(RefCell<BTreeMap<String, String>>);

impl Storage for &Disk {
    fn get(&self, key: &str) -> Option<String> {
        self.0.borrow().get(key).cloned()
    }
    fn set(&mut self, key: &str, value: &str) -> Result<(), StorageError> {
        self.0.borrow_mut().insert(key.into(), value.into());
        Ok(())
    }
    fn remove(&mut self, key: &str) {
        self.0.borrow_mut().remove(key);
    }
}

struct PlainKeys;

impl Keys for &PlainKeys {
    fn pages(&self) -> Encryption<PageText> {
        Encryption::Plain
    }
    fn events(&self) -> Encryption<EventText> {
        Encryption::Plain
    }
    fn pages_at(&self, _version: u32) -> Option<Rc<CollectionKey<PageText>>> {
        None
    }
    fn events_at(&self, _version: u32) -> Option<Rc<CollectionKey<EventText>>> {
        None
    }
    async fn reload(&self) {}
}

struct FixedClock;

impl Clock for &FixedClock {
    fn now_ms(&self) -> i64 {
        1_794_474_716_463
    }
}

type TestStore<'a> = Store<&'a Disk, &'a Server, &'a PlainKeys, &'a FixedClock>;

fn store<'a>(disk: &'a Disk, server: &'a Server) -> TestStore<'a> {
    let store = Store::new(disk, server, &PlainKeys, &FixedClock);
    store.sign_in("token");
    store.choose_workspace(ACCOUNT, None).unwrap();
    store.take_events();
    store
}

fn block_on<F: Future>(future: F) -> F::Output {
    let mut future = std::pin::pin!(future);
    let mut cx = Context::from_waker(Waker::noop());
    for _ in 0..10_000 {
        if let Poll::Ready(value) = future.as_mut().poll(&mut cx) {
            return value;
        }
    }
    panic!("the future never finished");
}

fn page(store: &TestStore, kind: &str, parent: Option<&str>, title: &str, body: &str) -> String {
    store
        .write(Write::CreatePage {
            id: String::new(),
            page_kind: kind.into(),
            parent_id: parent.map(str::to_string),
            title: title.into(),
            body: body.into(),
        })
        .unwrap()
}

fn apply(model: &impl for<'a> StoreModel<TestStore<'a>>, store: &TestStore) {
    model.apply(store, &store.take_events());
}

/// What a model told its views.
#[derive(Default)]
struct Seen(RefCell<Vec<String>>);

impl ModelChangeListener for Seen {
    fn row_changed(self: Pin<&Self>, row: usize) {
        self.0.borrow_mut().push(format!("changed {row}"));
    }
    fn row_added(self: Pin<&Self>, index: usize, count: usize) {
        self.0.borrow_mut().push(format!("added {index}+{count}"));
    }
    fn row_removed(self: Pin<&Self>, index: usize, count: usize) {
        self.0.borrow_mut().push(format!("removed {index}+{count}"));
    }
    fn reset(self: Pin<&Self>) {
        self.0.borrow_mut().push("reset".into());
    }
}

fn watch<T>(model: &slint::ModelRc<T>) -> Pin<Box<ModelChangeListenerContainer<Seen>>> {
    let seen = Box::pin(ModelChangeListenerContainer::new(Seen::default()));
    model
        .model_tracker()
        .attach_peer(seen.as_ref().model_peer());
    seen
}

fn rows(tree: &PageTree) -> Vec<String> {
    tree.rows()
        .iter()
        .map(|n| format!("{}{}", "  ".repeat(n.depth), n.label()))
        .collect()
}

#[test]
fn a_changed_task_changes_its_own_row_and_nothing_else() {
    let (disk, server) = (Disk::default(), Server::default());
    let store = store(&disk, &server);
    let ids: Vec<String> = ["Water plants", "Email Sam", "Plant tomatoes"]
        .iter()
        .map(|title| {
            let input = TaskInput {
                title: Some(title.to_string()),
                ..TaskInput::default()
            };
            store
                .write(Write::CreateTask {
                    id: String::new(),
                    input,
                })
                .unwrap()
        })
        .collect();
    store.take_events();
    let list = RecordList::new(
        &store,
        |_: &Task| true,
        |t: &Task| t.created_at.clone(),
        |t: &Task| t.title.clone(),
    );
    let rows = list.rows();
    let seen = watch(&rows);
    let at = list.index_of(&ids[1]).unwrap();

    store.write(Write::UpdateTask {
        id: ids[1].clone(),
        input: TaskInput {
            title: Some("Email Sam back".into()),
            ..TaskInput::default()
        },
    });
    apply(&list, &store);

    assert_eq!(*seen.as_ref().get().0.borrow(), [format!("changed {at}")]);
    assert_eq!(rows.row_data(at).unwrap(), "Email Sam back");
    assert_eq!(rows.row_count(), 3);
}

#[test]
fn the_tree_shows_folders_notes_then_sections_and_hides_what_closed_ones_hold() {
    let (disk, server) = (Disk::default(), Server::default());
    let store = store(&disk, &server);
    let work = page(&store, "section", None, "Work", "");
    let specs = page(&store, "folder", None, "Specs", "");
    page(&store, "page", Some(&specs), "API", "");
    page(&store, "page", None, "loose", "");
    page(&store, "page", Some(&work), "Plan", "");
    let old = page(&store, "page", Some(&work), "Old plan", "");
    store.write(Write::Page {
        id: old,
        action: PageAction::Archive {
            confirm_takedown: false,
        },
    });
    let tree = PageTree::new(&store, BTreeMap::new());

    assert_eq!(rows(&tree), ["Specs", "loose", "Work", "  Plan"]);
    let folder = tree.row(0).unwrap();
    assert_eq!(
        (folder.kind, folder.expanded, folder.children),
        (NodeKind::Folder, false, 1)
    );

    tree.toggle(&specs);
    tree.toggle(&work);
    assert_eq!(rows(&tree), ["Specs", "  API", "loose", "Work"]);
    assert!(!tree.open_choices()[&work]);
}

#[test]
fn dropping_a_note_on_a_folder_sends_the_move_and_opens_the_folder() {
    let (disk, server) = (Disk::default(), Server::default());
    let store = store(&disk, &server);
    let specs = page(&store, "folder", None, "Specs", "");
    page(&store, "page", None, "API", "");
    server.online.set(true);
    block_on(store.flush());
    let tree = PageTree::new(&store, BTreeMap::new());
    let note = tree.row(1).unwrap().id;
    let folder = store.server_id(&specs);
    // A folder never goes into itself.
    let into_itself = tree.drop_targets(&folder);
    assert!(
        into_itself
            .iter()
            .all(|t| t.parent.as_ref() != Some(&folder))
    );

    let target = tree
        .drop_targets(&note)
        .into_iter()
        .find(|t| t.node.as_deref() == Some(folder.as_str()))
        .unwrap();
    assert!(tree.move_into(&store, &note, &target));
    apply(&tree, &store);
    server.log.borrow_mut().clear();
    block_on(store.flush());

    let writes: Vec<_> = server
        .log
        .borrow()
        .iter()
        .filter(|(method, _, _)| *method != Method::Get)
        .cloned()
        .collect();
    assert_eq!(
        writes,
        [(
            Method::Patch,
            format!("/pages/{note}"),
            json!({ "parent_id": folder })
        )]
    );
    assert_eq!(rows(&tree), ["Specs", "  API"]);
}

#[test]
fn renaming_a_note_rewrites_the_links_to_it() {
    let (disk, server) = (Disk::default(), Server::default());
    let store = store(&disk, &server);
    let ideas = page(&store, "page", None, "Ideas", "");
    let diary = page(&store, "page", None, "Diary", "Met [[Ideas]] today");
    let tree = PageTree::new(&store, BTreeMap::new());

    let renamed = block_on(tree.rename(&store, &ideas, "Plans"));
    apply(&tree, &store);

    assert_eq!(renamed.changed, 1);
    assert_eq!(
        store.page(&diary).unwrap().body(),
        Some("Met [[Plans]] today")
    );
    assert_eq!(rows(&tree), ["Diary", "Plans"]);
    assert_eq!(tree.links().resolve("Plans"), Some(ideas.as_str()));
}
