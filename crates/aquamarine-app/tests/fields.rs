//! The shared fields headless: a render of each against the PNGs in
//! tests/reference, the note picker against a store, the links the
//! reference picker writes, the confirm dialog and keyboard date entry.

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::path::Path;
use std::rc::Rc;

use aquamarine_app::FieldsGallery;
use aquamarine_app::fields::preference::PreferenceField;
use aquamarine_app::fields::record_links::RecordLinks;
use aquamarine_app::fields::reference::{
    Claim, Insert, Key, Match, Outcome, ReferencePicker, core_claims, core_matches,
};
use aquamarine_app::fields::values::TagsInput;
use aquamarine_app::fields::{self, Ask, colors, notes::NoteSearch};
use aquamarine_core::api::tasks::TaskInput;
use aquamarine_core::links::CoreKind;
use aquamarine_core::sealed::{CollectionKey, EventText, PageText};
use aquamarine_core::store::{
    Clock, Encryption, Keys, Request, Response, Storage, StorageError, Store, Transport,
    Unreachable, Write,
};
use aquamarine_kit::IconName;
use aquamarine_kit_render::compare::{self, Tolerance};
use aquamarine_kit_render::{DESKTOP, Live, State};
use i_slint_backend_testing::{AccessibleRole, ElementHandle, ElementQuery};
use serde_json::json;
use slint::platform::{Key as SlintKey, WindowEvent};
use slint::{ComponentHandle, Model};

const ACCOUNT: &str = "ade724a4-4b12-4f9e-84fe-51f130e55528";

/// Never answers, so every write stays on this device.
struct Offline;

impl Transport for &Offline {
    async fn send(&self, _request: Request) -> Result<Response, Unreachable> {
        Err(Unreachable)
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

type TestStore<'a> = Store<&'a Disk, &'a Offline, &'a PlainKeys, &'a FixedClock>;

fn store(disk: &Disk) -> TestStore<'_> {
    let store = Store::new(disk, &Offline, &PlainKeys, &FixedClock);
    store.sign_in("token");
    store.choose_workspace(ACCOUNT, None).unwrap();
    store.take_events();
    store
}

fn page(store: &TestStore, kind: &str, parent: Option<&str>, title: &str) -> String {
    store
        .write(Write::CreatePage {
            id: String::new(),
            page_kind: kind.into(),
            parent_id: parent.map(str::to_string),
            title: title.into(),
            body: String::new(),
        })
        .unwrap()
}

fn task(store: &TestStore, title: &str) -> String {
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
}

fn gallery() -> Live<FieldsGallery> {
    aquamarine_kit_render::live(|| {
        let window = FieldsGallery::new()?;
        aquamarine_kit::text::install(&window);
        aquamarine_kit::theme::apply(&window, &aquamarine_kit_render::default_look());
        fields::install(&window);
        window.show()?;
        Ok(window)
    })
    .unwrap()
}

fn element(window: &FieldsGallery, label: &str) -> ElementHandle {
    ElementHandle::find_by_accessible_label(window, label)
        .next()
        .unwrap_or_else(|| panic!("no element labelled {label:?}"))
}

fn press(window: &FieldsGallery, label: &str) {
    element(window, label).invoke_accessible_default_action();
}

fn key(window: &FieldsGallery, key: SlintKey) {
    let text = slint::SharedString::from(key);
    window
        .window()
        .dispatch_event(WindowEvent::KeyPressed { text: text.clone() });
    window
        .window()
        .dispatch_event(WindowEvent::KeyReleased { text });
}

fn people() -> Claim {
    Claim {
        extension_id: "people".into(),
        extension_name: "People".into(),
        prefix: "@".into(),
        keyword: Some("people".into()),
        icon: IconName::None,
        view: "person".into(),
    }
}

fn person(id: &str, title: &str) -> Match {
    Match {
        id: id.into(),
        title: title.into(),
        subtitle: String::new(),
        saved: None,
    }
}

/// Every field filled as an editor would fill it. The render is also
/// written to the target folder.
#[test]
fn the_fields_match_their_references() {
    let disk = Disk::default();
    let store = store(&disk);
    let travel = page(&store, "folder", None, "Travel");
    let trip = page(&store, "page", Some(&travel), "Trip plan");
    let passport = task(&store, "Renew passport");

    let live = gallery();
    let window = &live.component;
    window.set_due("2026-11-12".into());

    let tags = TagsInput::new(Vec::new(), |_| {});
    tags.set(vec!["garden".into(), "weekly".into()]);
    window.set_tag_chips(tags.chips());

    window.set_category("Home".into());
    window.set_swatches(colors::swatches());
    window.set_tag_color(colors::index_of("teal"));
    window.set_note_text("Trip plan".into());
    window.set_note_linked(true);

    let links = RecordLinks::new(None, |_| {});
    links.set(
        &store,
        vec![
            format!("aquamarine/note-{trip}"),
            format!("aquamarine/task-{passport}"),
            "aquamarine/note-gone".into(),
        ],
    );
    window.set_link_chips(links.chips());

    let week = PreferenceField {
        key: "week_start".into(),
        label: "Week starts on".into(),
        kind: "segment".into(),
        options: vec![
            ("monday".into(), "Monday".into()),
            ("sunday".into(), "Sunday".into()),
            ("saturday".into(), "Saturday".into()),
        ],
        ..PreferenceField::default()
    };
    window.set_week_starts(week.segments());
    window.set_week_start(week.selected(&json!("sunday")));

    let picker = ReferencePicker::new(vec![people()]);
    let search = picker.update(Some("Lunch with @An"), 14).unwrap();
    picker.answer(
        search.ticket,
        vec![person("p1", "Anna Lindqvist"), person("p2", "Andrew Ng")],
    );
    let view = picker.view();
    window.set_menu_label(view.label.into());
    window.set_menu_heading(view.heading.into());
    window.set_menu_empty(view.empty_text.into());
    window.set_menu_active(view.active);
    window.set_menu_rows(picker.rows());

    let shots = [(
        "fields-desktop",
        live.render(State::Default, DESKTOP, 1.0).unwrap(),
    )];
    let out = Path::new(env!("CARGO_TARGET_TMPDIR")).join("fields-references");
    let mut failed = Vec::new();
    for (name, image) in &shots {
        let file = format!("{name}.png");
        compare::save_png(image, &out.join(&file)).unwrap();
        let reference = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/reference")
            .join(&file);
        let diff = out.join(format!("{name}-diff.png"));
        match compare::check(image, &reference, &diff, Tolerance::default()) {
            Ok(result) if result.passed() => {}
            Ok(result) => failed.push(format!("{file}: {} pixels differ", result.differing_pixels)),
            Err(e) => failed.push(format!("{file}: {e}")),
        }
    }
    assert!(
        failed.is_empty(),
        "{failed:#?}; renders are in {}",
        out.display()
    );
}

#[test]
fn the_note_picker_offers_matching_notes_by_title_with_their_folder() {
    // The window's callbacks outlive this function's borrows.
    let disk: &'static Disk = Box::leak(Box::default());
    let store = store(disk);
    let travel = page(&store, "folder", None, "Travel");
    let packing = page(&store, "page", Some(&travel), "Trip packing list");
    page(&store, "page", None, "trip plan");
    page(&store, "page", None, "Groceries");
    page(&store, "section", None, "Trips");

    let live = gallery();
    let window = &live.component;
    let search = Rc::new({
        let weak = window.as_weak();
        NoteSearch::new(move |on| {
            if let Some(w) = weak.upgrade() {
                w.set_note_searching(on);
            }
        })
    });
    window.set_note_suggestions(search.model());
    let store = Rc::new(store);
    let picked = Rc::new(RefCell::new(None));
    window.on_note_query({
        let (search, store) = (search.clone(), store.clone());
        move |text| search.query(&store, &text, None)
    });
    window.on_note_picked({
        let (search, picked) = (search.clone(), picked.clone());
        move |i| *picked.borrow_mut() = search.picked(i as usize)
    });

    element(window, "Page").set_accessible_value("TRIP");
    // Drawing runs the field's typing delay.
    live.render(State::Default, DESKTOP, 1.0).unwrap();

    let rows: Vec<(String, String)> = window
        .get_note_suggestions()
        .iter()
        .map(|o| (o.label.to_string(), o.detail.to_string()))
        .collect();
    assert_eq!(
        rows,
        [
            ("Trip packing list".to_string(), "Travel".to_string()),
            ("trip plan".to_string(), String::new()),
        ],
        "notes only, by title, ignoring case"
    );
    window.invoke_note_picked(0);
    assert_eq!(
        picked.borrow().as_ref().map(|m| m.id.clone()),
        Some(packing)
    );
}

#[test]
fn picking_a_reference_inserts_its_markdown_link() {
    let disk = Disk::default();
    let store = store(&disk);
    let trip = page(&store, "page", None, "Trip plan");
    let mut claims = core_claims();
    claims.push(people());
    let picker = ReferencePicker::new(claims);

    let text = "Ask @Ann";
    let search = picker.update(Some(text), text.len()).unwrap();
    assert_eq!(
        (search.claim.extension_id.as_str(), search.query.as_str()),
        ("people", "Ann")
    );
    picker.answer(search.ticket, vec![person("p1", "Anna [K]\nLindqvist")]);
    assert_eq!(
        picker.key(Key::Enter),
        Outcome::Insert(Insert {
            from: 4,
            to: 8,
            text: r"[@Anna \[K\] Lindqvist](aquamarine:people/p1)".into(),
        })
    );
    assert!(
        !picker.view().open,
        "the list closes once a reference is in"
    );

    let text = "See Note:";
    picker.update(Some(text), text.len()).unwrap();
    assert_eq!(
        picker.key(Key::Enter),
        Outcome::Ignored,
        "a bare keyword leaves Enter to the editor, as \"Note:\" starts sentences"
    );
    let text = "See Note:tri";
    let search = picker.update(Some(text), text.len()).unwrap();
    picker.answer(
        search.ticket,
        core_matches(&store, CoreKind::Note, &search.query, None),
    );
    assert_eq!(
        picker.key(Key::Enter),
        Outcome::Insert(Insert {
            from: 4,
            to: 12,
            text: format!("[Trip plan](aquamarine:aquamarine/note-{trip})"),
        })
    );
}

#[test]
fn the_confirm_dialog_answers_cancel_and_confirm() {
    let live = gallery();
    let window = &live.component;
    let answer = Rc::new(Cell::new(None));
    window.on_delete_asked({
        let (weak, answer) = (window.as_weak(), answer.clone());
        move || {
            let asked = fields::confirm(
                &weak.unwrap(),
                Ask {
                    title: "Delete this note?".into(),
                    body: "It moves to the trash.".into(),
                    action: "Delete".into(),
                    danger: true,
                },
            );
            let answer = answer.clone();
            slint::spawn_local(async move { answer.set(Some(asked.await)) }).unwrap();
        }
    });

    press(window, "Delete note");
    live.render(State::Default, DESKTOP, 1.0).unwrap();
    press(window, "Cancel");
    aquamarine_kit_render::run_pending().unwrap();
    assert_eq!(answer.take(), Some(false));

    press(window, "Delete note");
    live.render(State::Default, DESKTOP, 1.0).unwrap();
    press(window, "Delete");
    aquamarine_kit_render::run_pending().unwrap();
    assert_eq!(answer.take(), Some(true));
}

#[test]
fn a_date_is_entered_and_cleared_from_the_keyboard() {
    let live = gallery();
    let window = &live.component;
    let saved = Rc::new(RefCell::new(Vec::new()));
    window.on_due_changed({
        let saved = saved.clone();
        move |v| saved.borrow_mut().push(v.to_string())
    });
    window.set_due("2026-11-12".into());
    live.render(State::Default, DESKTOP, 1.0).unwrap();
    let due = element(window, "Due");
    assert_eq!(due.accessible_value().as_deref(), Some("2026-11-12"));

    key(window, SlintKey::Tab);
    key(window, SlintKey::Return);
    live.render(State::Default, DESKTOP, 1.0).unwrap();
    assert_eq!(
        due.accessible_expanded(),
        Some(true),
        "Enter opens the calendar"
    );

    press(window, "Toggle selection mode");
    live.render(State::Default, DESKTOP, 1.0).unwrap();
    let typed = ElementQuery::from_root(window)
        .match_descendants()
        .match_accessible_role(AccessibleRole::TextInput)
        .match_predicate(|e| e.accessible_placeholder_text().as_deref() == Some("mm/dd/yyyy"))
        .find_first()
        .expect("the typed date box");
    typed.set_accessible_value("11/14/2026");
    press(window, "OK");
    live.render(State::Default, DESKTOP, 1.0).unwrap();
    assert_eq!(window.get_due(), "2026-11-14");

    key(window, SlintKey::Delete);
    assert_eq!(window.get_due(), "");
    assert_eq!(*saved.borrow(), ["2026-11-14", ""]);
}
