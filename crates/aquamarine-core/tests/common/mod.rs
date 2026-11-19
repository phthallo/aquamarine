// A store with no server, and a workspace folder held in memory.
#![allow(dead_code)]

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::future::Future;
use std::rc::Rc;
use std::task::{Context, Poll, Waker};

use aquamarine_core::sealed::{CollectionKey, EventText, PageText};
use aquamarine_core::store::{
    Clock, Encryption, Keys, NotePage, PageEdit, Request, Response, Storage, StorageError, Store,
    Transport, Unreachable, Write,
};
use aquamarine_core::workspace_folder::{Folder, FolderError};

pub const ACCOUNT: &str = "00000000-0000-4000-8000-000000000003";

/// The server cannot be reached: every write waits in the outbox.
pub struct Offline;

impl Transport for &Offline {
    async fn send(&self, _request: Request) -> Result<Response, Unreachable> {
        Err(Unreachable)
    }
}

#[derive(Default)]
pub struct Disk(RefCell<BTreeMap<String, String>>);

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

/// Pages are plain, or encrypted with no key on this device.
#[derive(Default)]
pub struct TestKeys {
    pub sealed_without_key: Cell<bool>,
}

impl Keys for &TestKeys {
    fn pages(&self) -> Encryption<PageText> {
        if self.sealed_without_key.get() {
            Encryption::Sealed(None)
        } else {
            Encryption::Plain
        }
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

pub struct TestClock(pub Cell<i64>);

impl Clock for &TestClock {
    fn now_ms(&self) -> i64 {
        self.0.get()
    }
}

pub type TestStore<'a> = Store<&'a Disk, &'a Offline, &'a TestKeys, &'a TestClock>;

pub struct World {
    pub disk: Disk,
    pub keys: TestKeys,
    pub clock: TestClock,
}

impl World {
    pub fn new() -> Self {
        World {
            disk: Disk::default(),
            keys: TestKeys::default(),
            clock: TestClock(Cell::new(1_794_474_716_463)),
        }
    }

    pub fn store(&self) -> TestStore<'_> {
        let store = Store::new(&self.disk, &Offline, &self.keys, &self.clock);
        store.sign_in("token");
        store.choose_workspace(ACCOUNT, None).unwrap();
        store.take_events();
        store
    }
}

pub fn block_on<F: Future>(future: F) -> F::Output {
    let mut future = std::pin::pin!(future);
    let mut cx = Context::from_waker(Waker::noop());
    for _ in 0..10_000 {
        if let Poll::Ready(value) = future.as_mut().poll(&mut cx) {
            return value;
        }
    }
    panic!("the future never finished");
}

pub fn create(
    store: &TestStore,
    kind: &str,
    parent: Option<&str>,
    title: &str,
    body: &str,
) -> String {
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

pub fn note(store: &TestStore, title: &str, body: &str) -> String {
    create(store, "page", None, title, body)
}

pub fn edit_body(store: &TestStore, id: &str, body: &str) {
    store.write(Write::UpdatePage {
        id: id.into(),
        edit: PageEdit {
            body: Some(body.into()),
            base: store.page_base(id),
            ..PageEdit::default()
        },
    });
}

pub fn page(store: &TestStore, id: &str) -> NotePage {
    store.page(&store.server_id(id)).unwrap()
}

pub fn body(store: &TestStore, id: &str) -> String {
    page(store, id).body().unwrap().to_string()
}

pub fn titled(store: &TestStore, title: &str) -> Vec<NotePage> {
    store
        .pages()
        .into_iter()
        .filter(|p| p.title() == Some(title))
        .collect()
}

/// A folder on a disk that is only memory.
#[derive(Default)]
pub struct MemoryFolder {
    pub files: RefCell<BTreeMap<String, String>>,
    pub writes: Cell<usize>,
}

impl MemoryFolder {
    pub fn get(&self, path: &str) -> Option<String> {
        self.files.borrow().get(path).cloned()
    }

    pub fn put(&self, path: &str, text: &str) {
        self.files.borrow_mut().insert(path.into(), text.into());
    }

    pub fn delete(&self, path: &str) {
        self.files.borrow_mut().remove(path);
    }

    /// Note files, without the app's hidden ones.
    pub fn paths(&self) -> Vec<String> {
        self.files
            .borrow()
            .keys()
            .filter(|p| !p.starts_with('.'))
            .cloned()
            .collect()
    }
}

impl Folder for MemoryFolder {
    async fn list(&self) -> Result<Vec<String>, FolderError> {
        Ok(self.files.borrow().keys().cloned().collect())
    }

    async fn read(&self, path: &str) -> Result<Option<String>, FolderError> {
        Ok(self.get(path))
    }

    async fn write(&self, path: &str, text: &str) -> Result<(), FolderError> {
        self.writes.set(self.writes.get() + 1);
        self.put(path, text);
        Ok(())
    }

    async fn rename(&self, from: &str, to: &str) -> Result<(), FolderError> {
        let text = self.files.borrow_mut().remove(from);
        match text {
            Some(text) => {
                self.put(to, &text);
                Ok(())
            }
            None => Err(FolderError(format!("{from}: no such file"))),
        }
    }

    async fn remove(&self, path: &str) -> Result<(), FolderError> {
        self.delete(path);
        Ok(())
    }
}
