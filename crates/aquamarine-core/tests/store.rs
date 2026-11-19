// The store's sync behaviour, against a fake server that answers with the
// responses captured from the Rails API in tests/api/*.json.
use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, VecDeque};
use std::fs;
use std::future::Future;
use std::rc::Rc;
use std::task::{Context, Poll, Waker};

use aquamarine_core::api::ai::{Action, NewRun, RunContext};
use aquamarine_core::api::calendar::{CalendarDay, EventContent, EventInput};
use aquamarine_core::api::pages::{FoundTitle, PublicationInput};
use aquamarine_core::api::tasks::TaskInput;
use aquamarine_core::crypto;
use aquamarine_core::links::LinkIndex;
use aquamarine_core::notes::{Backlink, backlinks};
use aquamarine_core::sealed::{CollectionKey, EventText, PageText, SealedEvent, SealedPage};
use aquamarine_core::store::{
    Clock, Collection, Encryption, Event, EventDraft, EventTextDraft, Keys, Method, PageEdit,
    Request, Response, Storage, StorageError, Store, Transport, Unreachable, Unsent, Write,
};
use serde_json::{Value, json};

const ACCOUNT: &str = "00000000-0000-4000-8000-000000000003";
const OTHER: &str = "0f4e5c1a-9d0e-4a51-8f37-2a8f3c6b7d10";
const TOMATOES: &str = "00000000-0000-4000-8000-000000000017";
const IDEAS: &str = "00000000-0000-4000-8000-000000000026";

fn fixture(name: &str) -> Value {
    let path = format!("{}/tests/api/{name}.json", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap()
}

fn json_response(status: u16, body: &Value) -> Response {
    Response {
        status,
        body: body.to_string(),
    }
}

fn method(m: Method) -> &'static str {
    match m {
        Method::Get => "GET",
        Method::Post => "POST",
        Method::Patch => "PATCH",
        Method::Put => "PUT",
        Method::Delete => "DELETE",
    }
}

fn route(r: &Request) -> String {
    format!("{} {}", method(r.method), r.path)
}

fn body(r: &Request) -> Value {
    serde_json::from_str(r.body.as_deref().unwrap_or("null")).unwrap()
}

type Handler = Box<dyn Fn(&Request) -> Response>;

/// Answers by "METHOD /path?query", falling back to the path without its
/// query. Queued answers are used in turn; the last one repeats.
#[derive(Default)]
struct Server {
    routes: RefCell<BTreeMap<String, VecDeque<Handler>>>,
    log: RefCell<Vec<Request>>,
    offline: Cell<bool>,
    /// Requests wait unanswered while set.
    hold: Cell<bool>,
}

impl Server {
    fn on(&self, route: &str, handler: impl Fn(&Request) -> Response + 'static) {
        let mut routes = self.routes.borrow_mut();
        routes
            .entry(route.to_string())
            .or_default()
            .push_back(Box::new(handler));
    }

    fn answer(&self, route: &str, status: u16, body: Value) {
        self.on(route, move |_| json_response(status, &body));
    }

    /// The fixture's answer, at the fixture's own route.
    fn fixture(&self, name: &str) {
        let f = fixture(name);
        let route = format!(
            "{} {}",
            f["method"].as_str().unwrap(),
            f["path"].as_str().unwrap()
        );
        self.serve(&route, name);
    }

    /// The fixture's answer, at `route`.
    fn serve(&self, route: &str, name: &str) {
        let f = fixture(name);
        self.answer(
            route,
            f["status"].as_u64().unwrap() as u16,
            f["response"].clone(),
        );
    }

    fn handle(&self, request: &Request) -> Response {
        let mut routes = self.routes.borrow_mut();
        let full = route(request);
        let key = match full.split_once('?') {
            Some((bare, _)) if !routes.contains_key(&full) => bare.to_string(),
            _ => full,
        };
        match routes.get_mut(&key) {
            Some(queue) if queue.len() > 1 => queue.pop_front().unwrap()(request),
            Some(queue) => queue[0](request),
            None => json_response(404, &json!({ "error": "not found" })),
        }
    }

    fn sent(&self) -> Vec<String> {
        self.log.borrow().iter().map(route).collect()
    }

    fn sent_to(&self, wanted: &str) -> Vec<Request> {
        let log = self.log.borrow();
        log.iter().filter(|r| route(r) == wanted).cloned().collect()
    }

    fn forget_log(&self) {
        self.log.borrow_mut().clear();
    }
}

impl Transport for &Server {
    fn send(&self, request: Request) -> impl Future<Output = Result<Response, Unreachable>> {
        let server: &Server = self;
        async move {
            server.log.borrow_mut().push(request.clone());
            if server.offline.get() {
                return Err(Unreachable);
            }
            std::future::poll_fn(|_| {
                if server.hold.get() {
                    Poll::Pending
                } else {
                    Poll::Ready(())
                }
            })
            .await;
            Ok(server.handle(&request))
        }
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

impl Disk {
    fn workspace(&self, account: &str) -> Option<String> {
        self.0
            .borrow()
            .get(&format!("workspace:{account}"))
            .cloned()
    }
}

/// The pages keys this device holds. Events are not encrypted.
#[derive(Default)]
struct TestKeys {
    /// `None`: pages are not encrypted. `Some(None)`: they are, and this
    /// device holds no key.
    current: RefCell<Option<Option<u32>>>,
    held: RefCell<Vec<(u32, Rc<CollectionKey<PageText>>)>>,
    /// `None`: the calendar is not encrypted.
    events: RefCell<Option<Rc<CollectionKey<EventText>>>>,
}

impl TestKeys {
    fn without_key() -> Self {
        let keys = TestKeys::default();
        *keys.current.borrow_mut() = Some(None);
        keys
    }

    /// A new pages key of `version` arrives and becomes the current one.
    fn add(&self, version: u32) {
        let bytes = crypto::random::<{ crypto::KEY_BYTES }>();
        let key = CollectionKey::<PageText>::new(ACCOUNT, version, bytes.as_ref()).unwrap();
        self.held.borrow_mut().push((version, Rc::new(key)));
        *self.current.borrow_mut() = Some(Some(version));
    }
}

impl Keys for &TestKeys {
    fn pages(&self) -> Encryption<PageText> {
        match *self.current.borrow() {
            None => Encryption::Plain,
            Some(version) => Encryption::Sealed(version.and_then(|v| self.pages_at(v))),
        }
    }

    fn events(&self) -> Encryption<EventText> {
        match &*self.events.borrow() {
            None => Encryption::Plain,
            Some(key) => Encryption::Sealed(Some(key.clone())),
        }
    }

    fn pages_at(&self, version: u32) -> Option<Rc<CollectionKey<PageText>>> {
        let held = self.held.borrow();
        held.iter()
            .find(|(v, _)| *v == version)
            .map(|(_, k)| k.clone())
    }

    fn events_at(&self, version: u32) -> Option<Rc<CollectionKey<EventText>>> {
        self.events.borrow().clone().filter(|_| version == 1)
    }

    async fn reload(&self) {}
}

/// The `key_version` of every sealed value in a saved workspace.
fn key_versions(saved: &str) -> Vec<u64> {
    fn walk(value: &Value, found: &mut Vec<u64>) {
        match value {
            Value::Object(map) => {
                if let Some(v) = map.get("key_version").and_then(Value::as_u64) {
                    found.push(v);
                }
                map.values().for_each(|v| walk(v, found));
            }
            Value::Array(items) => items.iter().for_each(|v| walk(v, found)),
            _ => {}
        }
    }
    let mut found = Vec::new();
    walk(&serde_json::from_str(saved).unwrap(), &mut found);
    found
}

struct TestClock(Cell<i64>);

impl Clock for &TestClock {
    fn now_ms(&self) -> i64 {
        self.0.get()
    }
}

struct World {
    disk: Disk,
    server: Server,
    keys: TestKeys,
    clock: TestClock,
}

type TestStore<'a> = Store<&'a Disk, &'a Server, &'a TestKeys, &'a TestClock>;

impl World {
    fn new() -> Self {
        World {
            disk: Disk::default(),
            server: Server::default(),
            keys: TestKeys::default(),
            clock: TestClock(Cell::new(1_794_474_716_463)),
        }
    }

    /// The store as the app opens it, from what the device kept.
    fn open(&self) -> TestStore<'_> {
        Store::new(&self.disk, &self.server, &self.keys, &self.clock)
    }

    fn signed_in(&self) -> TestStore<'_> {
        let store = self.open();
        store.sign_in("token");
        store.choose_workspace(ACCOUNT, None).unwrap();
        store.take_events();
        store
    }

    /// Serves a full fetch of the workspace in the fixtures.
    fn serve_workspace(&self) {
        let s = &self.server;
        s.fixture("me_show");
        s.fixture("tasks_index");
        s.serve("GET /projects?archived=1", "projects_index");
        s.serve("GET /routines?archived=1", "routines_index");
        s.fixture("focus_sessions_index");
        s.fixture("notifications_index");
        s.serve("GET /pages?archived=1", "pages_index");
    }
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

fn task_input(value: Value) -> TaskInput {
    serde_json::from_value(value).unwrap()
}

fn listed_page(id: &str, kind: &str) -> Value {
    let mut row = fixture("pages_index")["response"][2].clone();
    row["id"] = json!(id);
    row["kind"] = json!(kind);
    row["title"] = json!(format!("Note {id}"));
    row
}

/// Serves `POST /pages` as the server does: the page it was sent, with the
/// server's id unless the device chose one.
fn echo_page_create(server: &Server) {
    let template = fixture("pages_create")["response"].clone();
    let made = Cell::new(0);
    server.on("POST /pages", move |r| {
        let sent = body(r);
        let mut page = template.clone();
        made.set(made.get() + 1);
        page["id"] = sent
            .get("id")
            .cloned()
            .unwrap_or_else(|| json!(format!("00000000-0000-4000-8000-00000000000{}", made.get())));
        for field in [
            "title",
            "body",
            "parent_id",
            "kind",
            "ciphertext",
            "key_version",
        ] {
            page[field] = sent.get(field).cloned().unwrap_or(Value::Null);
        }
        json_response(201, &page)
    });
}

#[test]
fn offline_writes_are_kept_and_sent_in_order_once_online() {
    let world = World::new();
    let store = world.signed_in();
    world.server.offline.set(true);

    let local = store
        .write(Write::CreateTask {
            id: String::new(),
            input: task_input(json!({ "title": "Plant tomatoes", "priority": 2 })),
        })
        .unwrap();
    store.write(Write::UpdateTask {
        id: local.clone(),
        input: task_input(json!({ "title": "Plant tomatoes today" })),
    });
    block_on(store.flush());

    assert_eq!(store.task(&local).unwrap().title, "Plant tomatoes today");
    assert_eq!(store.unsent(), Unsent { count: 2 });
    assert!(store.status().offline);

    // The app restarts before the network comes back.
    drop(store);
    let store = world.open();
    assert_eq!(store.unsent(), Unsent { count: 2 });
    assert_eq!(store.task(&local).unwrap().title, "Plant tomatoes today");

    world.server.offline.set(false);
    world.server.forget_log();
    world.server.fixture("tasks_create");
    let mut updated = fixture("tasks_create")["response"].clone();
    updated["title"] = json!("Plant tomatoes today");
    world
        .server
        .answer(&format!("PATCH /tasks/{TOMATOES}"), 200, updated);
    block_on(store.flush());

    assert_eq!(
        world.server.sent(),
        [
            "POST /tasks".to_string(),
            format!("PATCH /tasks/{TOMATOES}")
        ]
    );
    let sent = &world.server.sent_to(&format!("PATCH /tasks/{TOMATOES}"))[0];
    assert_eq!(body(sent)["title"], "Plant tomatoes today");
    assert_eq!(sent.account.as_deref(), Some(ACCOUNT));
    assert_eq!(store.unsent(), Unsent { count: 0 });
    assert_eq!(store.server_id(&local), TOMATOES);
    assert_eq!(store.task(&local).unwrap().title, "Plant tomatoes today");
    assert_eq!(store.tasks().len(), 1);
    assert!(store.take_events().contains(&Event::Adopted {
        collection: Collection::Tasks,
        local_id: local,
        id: TOMATOES.into(),
    }));
}

#[test]
fn a_refused_write_goes_back_to_the_servers_record() {
    let world = World::new();
    world.serve_workspace();
    let store = world.signed_in();
    block_on(store.refresh());

    world.server.answer(
        &format!("PATCH /tasks/{TOMATOES}"),
        422,
        json!({ "error": "Title can't be blank" }),
    );
    world.server.fixture("tasks_show");
    store.write(Write::UpdateTask {
        id: TOMATOES.into(),
        input: task_input(json!({ "title": "" })),
    });
    assert_eq!(store.task(TOMATOES).unwrap().title, "");
    store.take_events();
    block_on(store.flush());

    assert_eq!(store.task(TOMATOES).unwrap().title, "Plant tomatoes");
    assert_eq!(store.unsent(), Unsent { count: 0 });
    assert!(store.take_events().contains(&Event::Refused {
        message: "Title can't be blank".into()
    }));
    // A restart does not bring the refused write back.
    assert_eq!(world.open().unsent(), Unsent { count: 0 });
}

#[test]
fn a_refused_create_drops_the_writes_queued_behind_it() {
    let world = World::new();
    let store = world.signed_in();
    world
        .server
        .answer("POST /tasks", 422, json!({ "error": "Title is too long" }));
    let local = store
        .write(Write::CreateTask {
            id: String::new(),
            input: task_input(json!({ "title": "x" })),
        })
        .unwrap();
    store.write(Write::UpdateTask {
        id: local.clone(),
        input: task_input(json!({ "notes": "more" })),
    });
    block_on(store.flush());

    assert_eq!(world.server.sent(), ["POST /tasks"]);
    assert_eq!(store.task(&local), None);
    assert_eq!(store.unsent(), Unsent { count: 0 });
}

#[test]
fn the_change_feed_applies_remote_edits_and_moves_the_cursor() {
    let world = World::new();
    world.server.fixture("changes_index");
    world.server.fixture("me_show");
    let store = world.signed_in();
    block_on(store.sync());

    // The feed holds account and tag changes, so the profile is read again.
    assert_eq!(world.server.sent(), ["GET /changes?since=0", "GET /me"]);
    assert_eq!(store.me().unwrap().account.id, ACCOUNT);
    let titles: BTreeMap<String, String> =
        store.tasks().into_iter().map(|t| (t.id, t.title)).collect();
    assert_eq!(titles[TOMATOES], "Plant tomatoes");
    assert_eq!(titles["00000000-0000-4000-8000-000000000023"], "Email Sam");
    // Subtasks are left to their parent's editor; deleted tasks go.
    assert!(!titles.contains_key("00000000-0000-4000-8000-000000000021"));
    assert!(!titles.contains_key("00000000-0000-4000-8000-000000000020"));
    assert_eq!(store.projects().len(), 2);
    assert!(store.page(IDEAS).is_some());
    let events = store.take_events();
    assert!(events.contains(&Event::ExtensionRecordsChanged));
    assert!(events.contains(&Event::TodayStale));

    // The cursor is kept on the device: the next read starts after it.
    drop(store);
    let store = world.open();
    world.server.forget_log();
    block_on(store.sync());
    assert_eq!(world.server.sent()[0], "GET /changes?since=104");
}

#[test]
fn the_change_feed_leaves_a_record_with_a_waiting_write_alone() {
    let world = World::new();
    world.server.fixture("changes_index");
    let store = world.signed_in();
    block_on(store.sync());

    store.write(Write::UpdateTask {
        id: TOMATOES.into(),
        input: task_input(json!({ "title": "Mine" })),
    });
    // The PATCH cannot get through, but the feed can.
    world
        .server
        .answer(&format!("PATCH /tasks/{TOMATOES}"), 503, json!({}));
    block_on(store.sync());

    assert_eq!(store.task(TOMATOES).unwrap().title, "Mine");
    assert_eq!(store.unsent(), Unsent { count: 1 });
}

fn page_with_body(text: &str) -> Value {
    let mut page = fixture("pages_update")["response"].clone();
    page["body"] = json!(text);
    page
}

/// Page "Ideas" on the server: GET answers the body it holds now, and a
/// PATCH that gets through replaces it. `fail_first` PATCHes do not get
/// through.
fn serve_ideas(server: &Server, fail_first: usize) -> Rc<RefCell<String>> {
    let held = Rc::new(RefCell::new(String::from("Grow beans and peas")));
    let read = held.clone();
    server.on(&format!("GET /pages/{IDEAS}"), move |_| {
        json_response(200, &page_with_body(&read.borrow()))
    });
    for _ in 0..fail_first {
        server.answer(&format!("PATCH /pages/{IDEAS}"), 503, json!({}));
    }
    let written = held.clone();
    server.on(&format!("PATCH /pages/{IDEAS}"), move |r| {
        let sent = body(r)["body"].as_str().unwrap().to_string();
        *written.borrow_mut() = sent.clone();
        json_response(200, &page_with_body(&sent))
    });
    held
}

/// The workspace with page "Ideas" open in the editor, its body loaded.
fn editing_ideas(world: &World, fail_first: usize) -> (TestStore<'_>, Rc<RefCell<String>>, String) {
    world.server.fixture("changes_index");
    let held = serve_ideas(&world.server, fail_first);
    echo_page_create(&world.server);
    let store = world.signed_in();
    block_on(store.sync());
    block_on(store.load_page(IDEAS)).unwrap();
    let base = store.page_base(IDEAS).unwrap();
    assert_eq!(base, "Grow beans and peas");
    store.take_events();
    (store, held, base)
}

#[test]
fn an_edit_over_another_devices_edit_keeps_theirs_as_a_conflict_copy() {
    let world = World::new();
    // The first PATCH does not get through; sending again must not make a
    // second copy.
    let (store, held, base) = editing_ideas(&world, 1);
    // Another device changed the body after this one loaded it.
    *held.borrow_mut() = "Grow beans, peas and leeks".into();

    store.write(Write::UpdatePage {
        id: IDEAS.into(),
        edit: PageEdit {
            body: Some("Grow beans and carrots".into()),
            base: Some(base),
            ..PageEdit::default()
        },
    });
    block_on(store.flush());
    block_on(store.flush());

    let copies = world.server.sent_to("POST /pages");
    assert_eq!(copies.len(), 1);
    let copy = body(&copies[0]);
    assert_eq!(copy["title"], "Ideas (conflict copy)");
    assert_eq!(copy["body"], "Grow beans, peas and leeks");
    assert_eq!(copy["parent_id"], Value::Null);
    let patches = world.server.sent_to(&format!("PATCH /pages/{IDEAS}"));
    assert_eq!(
        body(patches.last().unwrap())["body"],
        "Grow beans and carrots"
    );
    assert_eq!(store.unsent(), Unsent { count: 0 });
    assert_eq!(
        store.page(IDEAS).unwrap().body(),
        Some("Grow beans and carrots")
    );

    let events = store.take_events();
    let note = events.iter().find_map(|e| match e {
        Event::ConflictCopy {
            page_id,
            copy_id,
            title,
        } => Some((page_id.clone(), copy_id.clone(), title.clone())),
        _ => None,
    });
    let (page_id, copy_id, title) = note.expect("a conflict copy is announced");
    assert_eq!(page_id, IDEAS);
    assert_eq!(title, "Ideas (conflict copy)");
    let kept = store.page(&copy_id).unwrap();
    assert_eq!(kept.body(), Some("Grow beans, peas and leeks"));
}

#[test]
fn an_edit_of_a_page_nobody_else_changed_makes_no_copy() {
    let world = World::new();
    let (store, _, base) = editing_ideas(&world, 0);

    store.write(Write::UpdatePage {
        id: IDEAS.into(),
        edit: PageEdit {
            body: Some("Grow beans and carrots".into()),
            base: Some(base),
            ..PageEdit::default()
        },
    });
    // Typing on before the first edit was answered.
    store.write(Write::UpdatePage {
        id: IDEAS.into(),
        edit: PageEdit {
            body: Some("Grow beans and carrots and kale".into()),
            base: Some("Grow beans and carrots".into()),
            ..PageEdit::default()
        },
    });
    block_on(store.flush());

    assert!(world.server.sent_to("POST /pages").is_empty());
    assert_eq!(
        world.server.sent_to(&format!("PATCH /pages/{IDEAS}")).len(),
        2
    );
    assert!(
        !store
            .take_events()
            .iter()
            .any(|e| matches!(e, Event::ConflictCopy { .. }))
    );
}

#[test]
fn leaving_a_workspace_with_unsent_writes_asks_first() {
    let world = World::new();
    let store = world.signed_in();
    world.server.offline.set(true);
    store.write(Write::CreateTask {
        id: String::new(),
        input: task_input(json!({ "title": "Plant tomatoes" })),
    });
    block_on(store.flush());

    assert_eq!(
        store.choose_workspace(OTHER, None),
        Err(Unsent { count: 1 })
    );
    assert_eq!(store.account().as_deref(), Some(ACCOUNT));
    assert_eq!(store.tasks().len(), 1);

    // The count the user agreed to is out of date once more is written.
    store.write(Write::Capture {
        id: String::new(),
        text: "Call the bank".into(),
    });
    assert_eq!(
        store.choose_workspace(OTHER, Some(Unsent { count: 1 })),
        Err(Unsent { count: 2 })
    );
    assert_eq!(
        store.choose_workspace(OTHER, Some(Unsent { count: 2 })),
        Ok(())
    );
    assert_eq!(store.account().as_deref(), Some(OTHER));
    assert_eq!(store.unsent(), Unsent { count: 0 });
    assert!(store.tasks().is_empty());
    assert_eq!(world.disk.workspace(ACCOUNT), None);
}

#[test]
fn signing_out_with_unsent_writes_asks_first() {
    let world = World::new();
    let store = world.signed_in();
    world.server.offline.set(true);
    store.write(Write::Capture {
        id: String::new(),
        text: "Call the bank".into(),
    });

    assert_eq!(block_on(store.sign_out(None)), Err(Unsent { count: 1 }));
    assert!(store.signed_in());
    assert_eq!(world.open().unsent(), Unsent { count: 1 });

    assert_eq!(block_on(store.sign_out(Some(Unsent { count: 1 }))), Ok(()));
    assert!(!store.signed_in());
    assert_eq!(world.server.sent().last().unwrap(), "DELETE /session");
    let reopened = world.open();
    assert!(!reopened.signed_in());
    assert_eq!(reopened.unsent(), Unsent { count: 0 });
    assert_eq!(world.disk.workspace(ACCOUNT), None);
}

#[test]
fn an_answer_for_the_workspace_left_behind_is_dropped() {
    let world = World::new();
    world.serve_workspace();
    let store = world.signed_in();

    world.server.hold.set(true);
    let mut refresh = Box::pin(store.refresh());
    let mut cx = Context::from_waker(Waker::noop());
    assert!(refresh.as_mut().poll(&mut cx).is_pending());
    assert!(world.server.sent().contains(&"GET /tasks".to_string()));

    store.choose_workspace(OTHER, None).unwrap();
    world.server.hold.set(false);
    block_on(refresh);

    assert!(store.tasks().is_empty());
    assert!(store.pages().is_empty());
    assert_eq!(store.me(), None);
    let saved = world.disk.workspace(OTHER).unwrap_or_default();
    assert!(!saved.contains(TOMATOES));

    world.server.forget_log();
    block_on(store.refresh());
    let log = world.server.log.borrow();
    assert!(!log.is_empty());
    assert!(log.iter().all(|r| r.account.as_deref() == Some(OTHER)));
}

#[test]
fn sealed_pages_are_kept_sealed_and_open_only_with_the_key() {
    let world = World::new();
    world.keys.add(1);
    let store = world.signed_in();
    let secret = "Met Lee at the allotment #friends";

    world.server.offline.set(true);
    let local = store
        .write(Write::CreatePage {
            id: String::new(),
            page_kind: "page".into(),
            parent_id: None,
            title: "Diary".into(),
            body: secret.into(),
        })
        .unwrap();
    let at_rest = world.disk.workspace(ACCOUNT).unwrap();
    assert!(!at_rest.contains("allotment"));
    assert!(!at_rest.contains("Diary"));

    world.server.offline.set(false);
    echo_page_create(&world.server);
    block_on(store.flush());

    let sent = body(&world.server.sent_to("POST /pages")[0]);
    assert!(sent["ciphertext"].is_string());
    assert_eq!(sent.get("body"), None);
    assert_eq!(sent.get("title"), None);
    assert_eq!(sent["tag_names"], "friends");
    let id = store.server_id(&local);
    assert_eq!(sent["id"], id.as_str());
    let at_rest = world.disk.workspace(ACCOUNT).unwrap();
    assert!(!at_rest.contains("allotment"));
    assert!(!at_rest.contains("Diary"));
    drop(store);

    let opened = world.open();
    assert_eq!(opened.page(&id).unwrap().body(), Some(secret));
    assert_eq!(opened.page(&id).unwrap().title(), Some("Diary"));
    drop(opened);

    let no_key = TestKeys::without_key();
    let locked = Store::new(&world.disk, &world.server, &no_key, &world.clock);
    let page = locked.page(&id).unwrap();
    assert!(page.locked());
    assert_eq!(page.body(), None);
}

fn diary() -> Write {
    Write::CreatePage {
        id: String::new(),
        page_kind: "page".into(),
        parent_id: None,
        title: "Diary".into(),
        body: "Met Lee at the allotment".into(),
    }
}

#[test]
fn a_page_written_without_the_key_waits_for_it_and_is_then_sealed_and_sent() {
    let world = World::new();
    *world.keys.current.borrow_mut() = Some(None);
    echo_page_create(&world.server);
    let store = world.signed_in();
    let local = store.write(diary()).unwrap();
    block_on(store.flush());

    assert!(world.server.sent_to("POST /pages").is_empty());
    assert_eq!(store.unsent(), Unsent { count: 1 });
    assert!(store.status().waiting_for_key);
    assert_eq!(
        store.page(&local).unwrap().body(),
        Some("Met Lee at the allotment")
    );
    // Nothing to seal it with yet, so it is kept as written.
    drop(store);
    let store = world.open();
    assert_eq!(store.unsent(), Unsent { count: 1 });
    block_on(store.flush());
    assert_eq!(store.unsent(), Unsent { count: 1 });

    world.keys.add(1);
    store.unlock();
    let at_rest = world.disk.workspace(ACCOUNT).unwrap();
    assert!(!at_rest.contains("allotment"));
    assert!(!at_rest.contains("Diary"));

    block_on(store.flush());
    let sent = world.server.sent_to("POST /pages");
    assert_eq!(sent.len(), 1);
    assert_eq!(body(&sent[0])["key_version"], 1);
    assert_eq!(store.unsent(), Unsent { count: 0 });
    assert!(!store.status().waiting_for_key);
    let id = store.server_id(&local);
    assert_eq!(
        store.page(&id).unwrap().body(),
        Some("Met Lee at the allotment")
    );
}

#[test]
fn text_kept_under_an_earlier_key_is_sealed_again_under_the_new_one() {
    let world = World::new();
    world.keys.add(1);
    let store = world.signed_in();
    world.server.offline.set(true);
    store.write(diary());
    block_on(store.flush());
    assert_eq!(
        key_versions(&world.disk.workspace(ACCOUNT).unwrap()),
        [1, 1]
    );
    drop(store);

    // The key rotated while the app was closed.
    world.keys.add(2);
    let store = world.open();
    let at_rest = world.disk.workspace(ACCOUNT).unwrap();
    assert_eq!(key_versions(&at_rest), [2, 2]);
    assert!(!at_rest.contains("allotment"));

    world.server.offline.set(false);
    world.server.forget_log();
    echo_page_create(&world.server);
    block_on(store.flush());
    let sent = world.server.sent_to("POST /pages");
    assert_eq!(sent.len(), 1);
    assert_eq!(body(&sent[0])["key_version"], 2);
    assert_eq!(store.unsent(), Unsent { count: 0 });
}

#[test]
fn a_full_fetch_pages_past_200_notes() {
    let world = World::new();
    world.serve_workspace();
    let first: Vec<Value> = std::iter::once(listed_page("folder-1", "folder"))
        .chain((0..200).map(|i| listed_page(&format!("a{i:03}"), "page")))
        .collect();
    let second: Vec<Value> = std::iter::once(listed_page("folder-1", "folder"))
        .chain((0..50).map(|i| listed_page(&format!("b{i:03}"), "page")))
        .collect();
    world
        .server
        .routes
        .borrow_mut()
        .remove("GET /pages?archived=1");
    world
        .server
        .answer("GET /pages?archived=1", 200, json!(first));
    world
        .server
        .answer("GET /pages?archived=1&offset=200", 200, json!(second));
    let store = world.signed_in();
    block_on(store.refresh());

    assert_eq!(store.pages().len(), 251);
    assert_eq!(store.page("b049").unwrap().title(), Some("Note b049"));
    let pages: Vec<String> = world
        .server
        .sent()
        .into_iter()
        .filter(|r| r.starts_with("GET /pages"))
        .collect();
    assert_eq!(
        pages,
        ["GET /pages?archived=1", "GET /pages?archived=1&offset=200"]
    );
}

#[test]
fn a_server_that_does_not_page_is_read_once_more_and_no_further() {
    let world = World::new();
    world.serve_workspace();
    let notes: Vec<Value> = (0..200)
        .map(|i| listed_page(&format!("a{i:03}"), "page"))
        .collect();
    world
        .server
        .routes
        .borrow_mut()
        .remove("GET /pages?archived=1");
    // The offset is ignored: every request answers the first 200.
    world.server.answer("GET /pages", 200, json!(notes));
    let store = world.signed_in();
    block_on(store.refresh());

    assert_eq!(store.pages().len(), 200);
    let reads = world
        .server
        .sent()
        .into_iter()
        .filter(|r| r.starts_with("GET /pages"))
        .count();
    assert_eq!(reads, 2);
}

#[test]
fn a_request_sends_its_query_encoded_with_the_session_and_reads_the_answer() {
    let world = World::new();
    let store = world.signed_in();
    world.server.fixture("search_show");

    let found = block_on(store.search("a&b c=d")).unwrap();

    assert_eq!(found.query, "garden");
    let sent = &world.server.sent_to("GET /search?q=a%26b%20c%3Dd")[0];
    assert_eq!(sent.token, "token");
    assert_eq!(sent.account.as_deref(), Some(ACCOUNT));
    assert_eq!(sent.body, None);
}

#[test]
fn search_in_an_encrypted_workspace_adds_the_notes_this_device_opened() {
    let world = World::new();
    world.keys.add(1);
    let store = world.signed_in();
    world.server.offline.set(true);
    store.write(diary()).unwrap();
    world.server.offline.set(false);
    world.server.fixture("search_show");

    let found = block_on(store.search("ALLOTMENT")).unwrap();

    let titles: Vec<String> = found
        .pages
        .iter()
        .map(|p| match &p.title {
            FoundTitle::Plain(title) => title.clone(),
            FoundTitle::Sealed { .. } => "sealed".into(),
        })
        .collect();
    assert_eq!(titles, ["Diary"]);
    assert_eq!(found.projects[0].name, "Garden");
}

#[test]
fn a_refused_request_answers_the_status_and_message_or_the_typed_refusal() {
    let world = World::new();
    let store = world.signed_in();
    world.server.fixture("calendar_events_index_missing");
    let conflict = fixture("pages_archive_conflict")["response"].clone();
    world
        .server
        .answer("DELETE /pages/p1/publication", 409, conflict);

    let error = block_on(store.tagged_events("")).unwrap_err();
    let refused = block_on(store.unpublish("p1", false)).unwrap();

    assert_eq!(error.status, 400);
    assert_eq!(error.message, "tag or extension_id is required");
    let needed = refused.unwrap_err();
    assert_eq!(needed.error, "This takes a published page offline.");
    assert_eq!(needed.publications[0].path, "/p/ideas-fake");
}

#[test]
fn an_encrypted_calendar_seals_what_it_sends_and_opens_what_it_reads() {
    let world = World::new();
    let bytes = crypto::random::<{ crypto::KEY_BYTES }>();
    let key = Rc::new(CollectionKey::<EventText>::new(ACCOUNT, 1, bytes.as_ref()).unwrap());
    *world.keys.events.borrow_mut() = Some(key.clone());
    let store = world.signed_in();
    let mut action: Action =
        serde_json::from_value(fixture("ai_actions_apply")["response"].clone()).unwrap();
    action.tool = "events_create".into();
    action.status = "proposed".into();
    action.arguments = serde_json::from_value(json!({
        "title": "Dentist",
        "location": "High Street",
        "starts_at": "2026-11-13T08:00:00Z",
        "ends_at": "2026-11-13T09:00:00Z",
        "record_refs": ["people/00000000-0000-4000-8000-000000000013"],
    }))
    .unwrap();
    let applied = fixture("ai_actions_apply")["response"].clone();
    world.server.answer(
        &format!("POST /ai/actions/{}/apply", action.id),
        200,
        applied,
    );

    block_on(store.apply_ai_action(&action)).unwrap().unwrap();

    let sent = &world
        .server
        .sent_to(&format!("POST /ai/actions/{}/apply", action.id))[0];
    assert!(!sent.body.as_deref().unwrap().contains("Dentist"));
    let row = &body(sent)["sealed"];
    let id = row["id"].as_str().unwrap().to_string();
    let sealed: SealedEvent = serde_json::from_value(row.clone()).unwrap();
    let text = sealed.open(&key, &id).unwrap();
    assert_eq!(text.title, "Dentist");
    assert_eq!(text.location, "High Street");
    assert_eq!(text.meeting_url, "");

    // The server answers the event it stored, still sealed.
    let mut event = fixture("calendar_events_show_sealed")["response"].clone();
    event["id"] = json!(id);
    event["ciphertext"] = row["ciphertext"].clone();
    world
        .server
        .answer(&format!("GET /calendar_events/{id}"), 200, event);
    let opened = block_on(store.event(&id)).unwrap();

    let EventContent::Plain {
        title,
        location,
        meeting_url,
        record_refs,
        ..
    } = opened.content
    else {
        panic!("the event stayed sealed");
    };
    assert_eq!(title, "Dentist");
    assert_eq!(location.as_deref(), Some("High Street"));
    assert_eq!(meeting_url, None);
    assert_eq!(record_refs, ["people/00000000-0000-4000-8000-000000000013"]);
}

#[test]
fn an_ai_run_sends_its_prompt_conversation_and_context_and_a_refusal_keeps_the_servers_message() {
    let world = World::new();
    let store = world.signed_in();
    let mut running = fixture("ai_runs_show")["response"].clone();
    running["status"] = json!("running");
    running["reply"] = Value::Null;
    world.server.answer("POST /ai/runs", 202, running);
    world.server.answer(
        "POST /ai/runs",
        422,
        json!({ "error": "Add an AI provider in Settings > AI first." }),
    );
    let run = NewRun {
        prompt: "Add watering".into(),
        conversation_id: Some("00000000-0000-4000-8000-000000000065".into()),
        context: Some(RunContext {
            selection: Some("Water the beds".into()),
            page_id: Some(IDEAS.into()),
            screen: Some("page".into()),
            ..RunContext::default()
        }),
    };

    let started = block_on(store.start_ai_run(&run)).unwrap();
    let refused = block_on(store.start_ai_run(&run)).unwrap_err();

    assert_eq!(started.status, "running");
    assert_eq!(
        body(&world.server.sent_to("POST /ai/runs")[0]),
        json!({
            "prompt": "Add watering",
            "conversation_id": "00000000-0000-4000-8000-000000000065",
            "context": { "selection": "Water the beds", "page_id": IDEAS, "screen": "page" },
        })
    );
    assert_eq!(refused.status, 422);
    assert_eq!(
        refused.message,
        "Add an AI provider in Settings > AI first."
    );
}

#[test]
fn skipping_an_action_already_decided_answers_the_action_as_it_is_now() {
    let world = World::new();
    let store = world.signed_in();
    let mut applied: Action =
        serde_json::from_value(fixture("ai_actions_apply")["response"].clone()).unwrap();
    applied.status = "applied".into();
    let path = format!("POST /ai/actions/{}/reject", applied.id);
    world.server.answer(
        &path,
        409,
        json!({ "error": "This change was already applied.", "action": applied }),
    );

    let conflict = block_on(store.reject_ai_action(&applied.id))
        .unwrap()
        .unwrap_err();

    assert_eq!(conflict.error, "This change was already applied.");
    assert_eq!(conflict.action.status, "applied");
}

fn new_event(title: &str, starts_at: &str, ends_at: &str) -> Write {
    Write::CreateEvent {
        id: String::new(),
        draft: EventDraft {
            input: EventInput {
                starts_at: Some(starts_at.into()),
                ends_at: Some(ends_at.into()),
                ..EventInput::default()
            },
            text: Some(EventTextDraft {
                title: title.into(),
                ..EventTextDraft::default()
            }),
        },
    }
}

fn titles(day: &CalendarDay) -> Vec<String> {
    day.events
        .iter()
        .map(|e| match &e.content {
            EventContent::Plain { title, .. } => title.clone(),
            EventContent::Sealed { .. } => format!("sealed {}", e.fields.id),
        })
        .collect()
}

#[test]
fn out_of_reach_the_calendar_is_built_from_the_ranges_kept_and_the_tasks_here() {
    let world = World::new();
    let store = world.signed_in();
    world.server.serve(
        "GET /calendar?from=2026-11-12&to=2026-11-13",
        "calendar_show",
    );
    block_on(store.calendar(Some("2026-11-12"), Some("2026-11-13"))).unwrap();
    world.server.offline.set(true);
    store.write(Write::CreateTask {
        id: String::new(),
        input: task_input(json!({
            "title": "Swim",
            "scheduled_at": "2026-11-13T07:00:00.000Z",
        })),
    });
    let made = store
        .write(new_event(
            "Lunch",
            "2026-11-13T12:00:00Z",
            "2026-11-13T13:00:00Z",
        ))
        .unwrap();
    store.write(Write::DeleteEvent {
        id: "00000000-0000-4000-8000-000000000031".into(),
    });

    // Kept on the device: a fresh start out of reach still has them.
    let again = world.open();
    let calendar = block_on(again.calendar(Some("2026-11-12"), Some("2026-11-14"))).unwrap();

    assert_eq!(calendar.today, "2026-11-12");
    let dates: Vec<_> = calendar.days.iter().map(|d| d.date.as_str()).collect();
    assert_eq!(dates, ["2026-11-12", "2026-11-13", "2026-11-14"]);
    assert_eq!(
        titles(&calendar.days[0]),
        ["sealed 00000000-0000-4000-8000-000000000068"]
    );
    assert_eq!(
        titles(&calendar.days[1]),
        ["sealed 00000000-0000-4000-8000-000000000033", "Lunch"]
    );
    assert_eq!(calendar.days[1].events[1].fields.id, made);
    let swim: Vec<_> = calendar.days[1]
        .scheduled
        .iter()
        .map(|t| &t.title)
        .collect();
    assert_eq!(swim, ["Swim"]);
    assert!(calendar.days[2].events.is_empty());
}

#[test]
fn an_event_made_in_an_encrypted_calendar_shows_at_once_and_is_sent_sealed() {
    let world = World::new();
    let bytes = crypto::random::<{ crypto::KEY_BYTES }>();
    let key = Rc::new(CollectionKey::<EventText>::new(ACCOUNT, 1, bytes.as_ref()).unwrap());
    *world.keys.events.borrow_mut() = Some(key.clone());
    let store = world.signed_in();
    world.server.offline.set(true);
    store.write(new_event(
        "Dentist",
        "2026-11-12T08:00:00Z",
        "2026-11-12T09:00:00Z",
    ));

    let shown = block_on(store.calendar(Some("2026-11-12"), Some("2026-11-12"))).unwrap();
    assert_eq!(titles(&shown.days[0]), ["Dentist"]);
    assert!(!world.disk.workspace(ACCOUNT).unwrap().contains("Dentist"));

    world.server.offline.set(false);
    world.server.fixture("calendar_events_create_sealed");
    block_on(store.flush());

    let sent = &world.server.sent_to("POST /calendar_events")[0];
    assert!(!sent.body.as_deref().unwrap().contains("Dentist"));
    let sent = body(sent);
    let sealed: SealedEvent = serde_json::from_value(sent.clone()).unwrap();
    let text = sealed.open(&key, sent["id"].as_str().unwrap()).unwrap();
    assert_eq!(text.title, "Dentist");
    assert_eq!(sent["starts_at"], "2026-11-12T08:00:00Z");
}

const TODAY: &str = "2026-11-12";

#[test]
fn the_daily_note_is_the_servers_until_one_titled_today_is_here() {
    let world = World::new();
    let store = world.signed_in();
    world.server.fixture("pages_daily");

    let first = block_on(store.open_daily_note(Some(TODAY))).unwrap();
    assert!(!first.unreachable);
    assert_eq!(first.page.title(), Some(TODAY));
    assert!(store.page(first.page.id()).is_some());

    world.server.forget_log();
    let again = block_on(store.open_daily_note(Some(TODAY))).unwrap();
    assert_eq!(again.page.id(), first.page.id());
    assert!(world.server.sent().is_empty());
}

#[test]
fn out_of_reach_the_daily_note_is_made_here_from_the_template() {
    let world = World::new();
    let store = world.signed_in();
    let template_id = "1d1a0f43-7a0c-4f4e-9d38-3c1f0e6b8a21";
    let mut template = fixture("pages_daily")["response"].clone();
    template["id"] = json!(template_id);
    template["title"] = json!("Daily note");
    template["body"] = json!("# {{date}}\nFor {{title}}, not {{ date }}");
    template["template"] = json!(true);
    template["parent_id"] = Value::Null;
    world
        .server
        .answer(&format!("GET /pages/{template_id}"), 200, template);
    block_on(store.load_page(template_id)).unwrap();
    world.server.offline.set(true);

    let made = block_on(store.open_daily_note(Some(TODAY))).unwrap();
    assert!(made.unreachable);
    assert_eq!(made.page.title(), Some(TODAY));
    assert_eq!(
        made.page.body(),
        Some("# 2026-11-12\nFor 2026-11-12, not {{ date }}")
    );
    let folder = store
        .page(made.page.fields.parent_id.as_deref().unwrap())
        .unwrap();
    assert_eq!(
        (folder.fields.kind.as_str(), folder.title()),
        ("folder", Some("Daily notes"))
    );

    let again = block_on(store.open_daily_note(Some(TODAY))).unwrap();
    assert_eq!(again.page.id(), made.page.id());
    assert!(!again.unreachable);
}

#[test]
fn an_encrypted_workspace_finds_or_makes_the_daily_note_without_the_server() {
    let world = World::new();
    world.keys.add(1);
    let store = world.signed_in();

    let made = block_on(store.open_daily_note(Some(TODAY))).unwrap();
    let again = block_on(store.open_daily_note(Some(TODAY))).unwrap();
    assert_eq!(again.page.id(), made.page.id());
    assert!(world.server.sent().is_empty());
    drop(store);

    let no_key = TestKeys::without_key();
    let locked = Store::new(&world.disk, &world.server, &no_key, &world.clock);
    let refused = block_on(locked.open_daily_note(Some(TODAY))).unwrap_err();
    assert_eq!(refused.status, 403);
    assert!(world.server.sent().is_empty());
}

#[test]
fn a_sealed_note_links_back_by_its_opened_title() {
    let world = World::new();
    world.keys.add(1);
    let store = world.signed_in();
    let packing = store
        .write(Write::CreatePage {
            id: String::new(),
            page_kind: "page".into(),
            parent_id: None,
            title: "Packing list".into(),
            body: String::new(),
        })
        .unwrap();

    let trip = "00000000-0000-4000-8000-000000000025";
    let key = (&world.keys).pages_at(1).unwrap();
    let text = PageText {
        title: Some("Trip".into()),
        body: "Bring the [[packing list]]".into(),
    };
    let sealed = serde_json::to_value(SealedPage::seal(&key, trip, &text).unwrap()).unwrap();
    let mut row = fixture("pages_show_sealed")["response"].clone();
    row["ciphertext"] = sealed["ciphertext"].clone();
    row["key_version"] = sealed["key_version"].clone();
    world.server.answer(&format!("GET /pages/{trip}"), 200, row);
    block_on(store.load_page(trip)).unwrap();

    let index = LinkIndex::new(&store.pages());
    assert_eq!(
        backlinks(&store, &index, &packing),
        [Backlink {
            id: trip.into(),
            title: "Trip".into()
        }]
    );
}

#[test]
fn publishing_sends_the_notes_queued_edits_first_and_nothing_while_they_wait() {
    let world = World::new();
    let (store, _, base) = editing_ideas(&world, 1);
    world.server.fixture("publication_publish");
    store.write(Write::UpdatePage {
        id: IDEAS.into(),
        edit: PageEdit {
            body: Some("Grow beans and carrots".into()),
            base: Some(base),
            ..PageEdit::default()
        },
    });
    let publish = format!("PUT /pages/{IDEAS}/publication");

    let refused = block_on(store.publish_note(IDEAS, PublicationInput::default())).unwrap_err();
    assert_eq!(
        refused.message,
        "Not published: this page has edits that haven't synced yet."
    );
    assert!(world.server.sent_to(&publish).is_empty());

    world.server.forget_log();
    let published = block_on(store.publish_note(IDEAS, PublicationInput::default()))
        .unwrap()
        .unwrap();
    let patch = format!("PATCH /pages/{IDEAS}");
    let writes: Vec<String> = world
        .server
        .sent()
        .into_iter()
        .filter(|call| !call.starts_with("GET "))
        .collect();
    assert_eq!(writes, [patch, publish]);
    let kept = store.page(IDEAS).unwrap().fields.publication.unwrap();
    assert_eq!(kept, published.summary);
    assert!(kept.live);
}

#[test]
fn a_sealed_note_is_published_with_its_opened_text_and_a_locked_one_is_refused() {
    let world = World::new();
    world.keys.add(1);
    let store = world.signed_in();
    echo_page_create(&world.server);
    let packing = store
        .write(Write::CreatePage {
            id: String::new(),
            page_kind: "page".into(),
            parent_id: None,
            title: "Packing list".into(),
            body: String::new(),
        })
        .unwrap();

    let trip = "00000000-0000-4000-8000-000000000025";
    let key = (&world.keys).pages_at(1).unwrap();
    let text = PageText {
        title: Some("Trip".into()),
        body: "Bring the [[packing list]] and [[Maps]]".into(),
    };
    let sealed = serde_json::to_value(SealedPage::seal(&key, trip, &text).unwrap()).unwrap();
    let mut row = fixture("pages_show_sealed")["response"].clone();
    row["ciphertext"] = sealed["ciphertext"].clone();
    row["key_version"] = sealed["key_version"].clone();
    world.server.answer(&format!("GET /pages/{trip}"), 200, row);
    let publish = format!("PUT /pages/{trip}/publication");
    world.server.answer(
        &publish,
        200,
        fixture("publication_publish")["response"].clone(),
    );

    block_on(store.publish_note(trip, PublicationInput::default()))
        .unwrap()
        .unwrap();
    let sent = body(&world.server.sent_to(&publish)[0]);
    assert_eq!(sent["title"], "Trip");
    assert_eq!(sent["body"], "Bring the [[packing list]] and [[Maps]]");
    assert_eq!(
        sent["link_targets"],
        json!({ "packing list": store.server_id(&packing) })
    );
    drop(store);

    world.server.forget_log();
    let no_key = TestKeys::without_key();
    let locked = Store::new(&world.disk, &world.server, &no_key, &world.clock);
    let refused = block_on(locked.publish_note(trip, PublicationInput::default())).unwrap_err();
    assert_eq!(refused.status, 403);
    assert!(world.server.sent_to(&publish).is_empty());
}

const MORNING: &str = "00000000-0000-4000-8000-000000000034";

#[test]
fn a_routine_saved_offline_lists_its_steps_in_the_order_sent() {
    let world = World::new();
    world.serve_workspace();
    let store = world.signed_in();
    block_on(store.refresh());
    world.server.offline.set(true);

    let local = store
        .write(Write::CreateRoutine {
            id: String::new(),
            input: serde_json::from_value(json!({
                "name": "Evening",
                "steps_attributes": [
                    { "name": "Dishes", "estimated_seconds": 600, "position": 0 },
                    { "name": "Read", "estimated_seconds": 900, "optional": true, "position": 1 },
                ],
            }))
            .unwrap(),
        })
        .unwrap();
    let evening = store
        .routines()
        .into_iter()
        .find(|r| r.id == local)
        .unwrap();
    let names: Vec<&str> = evening.steps.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, ["Dishes", "Read"]);
    assert_eq!(evening.predicted_seconds, 1500);
    assert!(evening.steps[1].optional);

    // Tea moves first and Journal goes; Stretch well gets a new estimate.
    let morning = store
        .routines()
        .into_iter()
        .find(|r| r.id == MORNING)
        .unwrap();
    let [stretch, journal, tea] = &morning.steps[..] else {
        panic!("Morning has three steps");
    };
    store.write(Write::UpdateRoutine {
        id: MORNING.into(),
        input: serde_json::from_value(json!({
            "steps_attributes": [
                { "id": tea.id, "position": 0 },
                { "id": stretch.id, "estimated_seconds": 240, "position": 1 },
                { "id": journal.id, "_destroy": true },
            ],
        }))
        .unwrap(),
    });
    let morning = store
        .routines()
        .into_iter()
        .find(|r| r.id == MORNING)
        .unwrap();
    let steps: Vec<(&str, i64, i64)> = morning
        .steps
        .iter()
        .map(|s| (s.name.as_str(), s.position, s.predicted_seconds))
        .collect();
    assert_eq!(steps, [("Tea", 0, 120), ("Stretch well", 1, 240)]);
    assert_eq!(morning.predicted_seconds, 360);
    assert_eq!(store.unsent(), Unsent { count: 2 });
}

#[test]
fn opening_a_run_resumes_the_one_in_progress_or_starts_one() {
    let world = World::new();
    world.serve_workspace();
    let store = world.signed_in();
    block_on(store.refresh());
    let server = &world.server;
    server.fixture("routines_show");
    let mut idle = fixture("routines_show")["response"].clone();
    idle["running_run_id"] = json!(null);
    server.answer(&format!("GET /routines/{MORNING}"), 200, idle);
    server.fixture("routine_runs_show");
    server.fixture("routine_runs_create");
    server.forget_log();

    let resumed = block_on(store.open_run(MORNING)).unwrap();
    let started = block_on(store.open_run(MORNING)).unwrap();

    let run = format!("/routines/{MORNING}/runs/{}", resumed.id);
    assert_eq!(
        server.sent(),
        [
            format!("GET /routines/{MORNING}"),
            format!("GET {run}"),
            format!("GET /routines/{MORNING}"),
            format!("POST /routines/{MORNING}/runs"),
        ]
    );
    assert_eq!(started.status, "running");

    server.offline.set(true);
    let offline = block_on(store.open_run(MORNING)).unwrap_err();
    assert_eq!(offline.status, 0);
    assert_eq!(store.unsent(), Unsent { count: 0 });

    // A routine the server has not taken yet is not asked about.
    let local = store
        .write(Write::CreateRoutine {
            id: String::new(),
            input: serde_json::from_value(json!({ "name": "Evening" })).unwrap(),
        })
        .unwrap();
    server.forget_log();
    assert!(block_on(store.open_run(&local)).is_err());
    assert!(server.sent().is_empty());
}
