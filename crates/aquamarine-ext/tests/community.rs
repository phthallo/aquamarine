//! The extensions in `community/`, loaded in the real runtime against an
//! in-memory host: what they draw, and what pressing their buttons and
//! submitting their forms stores.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, mpsc};
use std::time::Duration;

use aquamarine_ext::{Bundle, Call, Extension, Host, Outcome, Size, View, WidgetContext};
use aquamarine_kit::extension::{Event, Node};
use serde_json::{Map, Value, json};

/// The app's side, kept in memory: records per collection, calendar
/// events, tasks, notes and the extension's settings.
#[derive(Default)]
struct Store {
    records: HashMap<String, Vec<Value>>,
    events: Vec<Value>,
    tasks: Vec<Value>,
    notes: Vec<Value>,
    settings: Option<Value>,
    next: u64,
}

#[derive(Default)]
struct Memory(Mutex<Store>);

/// Whether `data` holds everything in `filter`: equal values, and for a
/// list every item of the filter's list.
fn contains(data: &Value, filter: &Value) -> bool {
    match (data, filter) {
        (Value::Object(d), Value::Object(f)) => f
            .iter()
            .all(|(k, v)| d.get(k).is_some_and(|x| contains(x, v))),
        (Value::Array(d), Value::Array(f)) => f.iter().all(|v| d.contains(v)),
        _ => data == filter,
    }
}

impl Host for Memory {
    fn call(&self, call: Call) -> Result<Value, String> {
        let mut s = self.0.lock().unwrap();
        let arg = |i: usize| call.args.get(i).cloned().unwrap_or(Value::Null);
        let text = |i: usize| arg(i).as_str().unwrap_or_default().to_string();
        s.next += 1;
        let fresh = format!("r{}", s.next);
        match call.method.as_str() {
            "records.list" => {
                let options = arg(1);
                let query = options["query"].as_str().unwrap_or("").to_lowercase();
                let all = s.records.get(&text(0)).cloned().unwrap_or_default();
                Ok(Value::Array(
                    all.into_iter()
                        .rev()
                        .filter(|r| {
                            options["filter"].is_null() || contains(&r["data"], &options["filter"])
                        })
                        .filter(|r| r["data"].to_string().to_lowercase().contains(&query))
                        .collect(),
                ))
            }
            "records.get" => s
                .records
                .get(&text(0))
                .and_then(|all| all.iter().find(|r| r["id"] == arg(1)).cloned())
                .ok_or_else(|| "not found".to_string()),
            "records.create" => {
                let record =
                    json!({ "id": fresh, "data": arg(1), "created_at": "2026-01-02T10:00:00Z" });
                s.records.entry(text(0)).or_default().push(record.clone());
                Ok(record)
            }
            "records.update" => {
                let all = s.records.entry(text(0)).or_default();
                let record = all
                    .iter_mut()
                    .find(|r| r["id"] == arg(1))
                    .ok_or("not found")?;
                let data = record["data"].as_object_mut().unwrap();
                for (k, v) in arg(2).as_object().cloned().unwrap_or_default() {
                    if v.is_null() {
                        data.remove(&k);
                    } else {
                        data.insert(k, v);
                    }
                }
                Ok(record.clone())
            }
            "records.delete" => {
                s.records
                    .entry(text(0))
                    .or_default()
                    .retain(|r| r["id"] != arg(1));
                Ok(Value::Null)
            }
            "calendar.list" => Ok(Value::Array(
                s.events
                    .iter()
                    .filter(|e| contains(e, &arg(0)))
                    .cloned()
                    .collect(),
            )),
            "calendar.create" => {
                let mut event = arg(0);
                event["id"] = json!(fresh);
                s.events.push(event.clone());
                Ok(event)
            }
            "calendar.update" => {
                let event = s
                    .events
                    .iter_mut()
                    .find(|e| e["id"] == arg(0))
                    .ok_or("not found")?;
                for (k, v) in arg(1).as_object().cloned().unwrap_or_default() {
                    event[k] = v;
                }
                Ok(event.clone())
            }
            "calendar.delete" => {
                s.events.retain(|e| e["id"] != arg(0));
                Ok(Value::Null)
            }
            "tasks.create" => {
                s.tasks.push(arg(0));
                Ok(arg(0))
            }
            "notes.list" => Ok(Value::Array(s.notes.clone())),
            "notes.get" => s
                .notes
                .iter()
                .find(|n| n["id"] == arg(0))
                .cloned()
                .ok_or_else(|| "not found".to_string()),
            "settings.get" => Ok(s.settings.clone().unwrap_or_else(|| json!({}))),
            "settings.set" => {
                s.settings = Some(arg(0));
                Ok(arg(0))
            }
            other => Err(format!("{other} is not answered here")),
        }
    }
}

macro_rules! community {
    ($id:literal) => {
        (
            include_str!(concat!("../../../community/", $id, "/manifest.json")),
            include_str!(concat!("../../../community/", $id, "/main.js")),
        )
    };
}

struct Running {
    extension: Extension,
    host: Arc<Memory>,
    view: &'static str,
}

fn start((manifest, code): (&str, &str), view: &'static str) -> Running {
    let host = Arc::new(Memory::default());
    let bundle = Bundle::new(manifest, code.to_string()).unwrap();
    let extension = Extension::start(bundle, host.clone()).unwrap();
    assert!(wait(|done| extension.loaded(done)).is_ok());
    Running {
        extension,
        host,
        view,
    }
}

fn wait<T: Send + 'static>(f: impl FnOnce(Box<dyn FnOnce(T) + Send>)) -> T {
    let (tx, rx) = mpsc::channel();
    f(Box::new(move |value| tx.send(value).unwrap()));
    rx.recv_timeout(Duration::from_secs(60)).unwrap()
}

impl Running {
    fn render(&self, path: &str, size: Size) -> Node {
        wait(|done| self.extension.render_view(self.view, path, size, done))
            .unwrap_or_else(|e| panic!("{path}: {e}"))
    }

    fn send(&self, path: &str, event: Event) -> Outcome {
        wait(|done| self.extension.view_event(self.view, path, &event, done))
            .unwrap_or_else(|e| panic!("{} at {path}: {e}", event.action))
    }

    /// Presses the button, link, back button or action-bar action labelled
    /// `label` on the page at `path`.
    fn press(&self, path: &str, label: &str) -> Outcome {
        let tree = self.render(path, Size::Full);
        let event = press(&tree, label);
        self.send(path, event)
    }

    /// Changes the input named or labelled `field` to `value`.
    fn change(&self, path: &str, field: &str, value: &str) -> Outcome {
        let tree = self.render(path, Size::Full);
        let (at, node) = nodes(&tree)
            .into_iter()
            .find(|(_, n)| {
                n.field()
                    .is_some_and(|f| f.name.as_deref() == Some(field) || f.label == field)
            })
            .unwrap_or_else(|| panic!("no field {field} at {path}"));
        let action = node.field().unwrap().action.clone().expect("an action");
        self.send(path, event(at, &action, value))
    }

    /// Submits the form whose action is `action` with `fields`.
    fn submit(&self, path: &str, action: &str, fields: Value) -> Outcome {
        let tree = self.render(path, Size::Full);
        let at = nodes(&tree)
            .into_iter()
            .find_map(|(at, n)| match n {
                Node::Form(f) if f.action == action => Some(at),
                _ => None,
            })
            .unwrap_or_else(|| panic!("no form {action} at {path}"));
        self.send(path, event(at, action, &fields.to_string()))
    }

    fn records(&self, collection: &str) -> Vec<Value> {
        let s = self.host.0.lock().unwrap();
        s.records.get(collection).cloned().unwrap_or_default()
    }
}

fn event(node: String, action: &str, value: &str) -> Event {
    Event {
        node,
        action: action.into(),
        value: value.into(),
    }
}

/// Every node with its JSON Pointer, as the kit's renderer reports them.
fn nodes(root: &Node) -> Vec<(String, &Node)> {
    fn walk<'a>(node: &'a Node, at: String, out: &mut Vec<(String, &'a Node)>) {
        let at = format!("{at}/{}", node.kind());
        for (i, child) in node.children().iter().enumerate() {
            walk(child, format!("{at}/children/{i}"), out);
        }
        out.push((at, node));
    }
    let mut out = Vec::new();
    walk(root, String::new(), &mut out);
    out
}

fn press(tree: &Node, label: &str) -> Event {
    for (at, node) in nodes(tree) {
        let on = match node {
            Node::Button(b) if b.label == label => Some(&b.on),
            Node::BackButton(b) if b.label == label => Some(&b.on),
            Node::Link(l) if l.label == label => Some(&l.on),
            Node::Empty(e) => e
                .button
                .as_ref()
                .filter(|(l, _)| l == label)
                .map(|(_, on)| on),
            Node::ActionBar(bar) => bar.actions.iter().find(|a| a.label == label).map(|a| &a.on),
            _ => None,
        };
        if let Some(on) = on {
            return event(at, &on.action, &on.value);
        }
    }
    panic!("nothing labelled {label} in {tree:?}");
}

/// Whether `text` is shown anywhere in the tree.
fn shows(tree: &Node, text: &str) -> bool {
    format!("{tree:?}").contains(&format!("{text:?}"))
}

fn rows(tree: &Node, label: &str) -> Vec<(String, String)> {
    nodes(tree)
        .into_iter()
        .find_map(|(_, n)| match n {
            Node::List(l) if l.label == label => Some(
                l.items
                    .iter()
                    .map(|i| (i.title.clone(), i.trailing.clone()))
                    .collect(),
            ),
            _ => None,
        })
        .unwrap_or_default()
}

fn data(record: &Value) -> Map<String, Value> {
    record["data"].as_object().cloned().unwrap()
}

// Word count

fn word_count() -> (Extension, Arc<Memory>) {
    let running = start(community!("word-count"), "");
    (running.extension, running.host)
}

fn widget(extension: &Extension, note: Option<Value>, size: Size) -> Node {
    let context = WidgetContext {
        view: View::default(),
        note,
        size,
    };
    wait(|done| extension.render_widget("count", &context, done)).unwrap()
}

fn stats(tree: &Node) -> Vec<(String, String)> {
    nodes(tree)
        .into_iter()
        .filter_map(|(_, n)| match n {
            Node::Stat(s) => Some((s.label.clone(), s.value.clone())),
            _ => None,
        })
        .collect()
}

#[test]
fn word_count_counts_the_open_note_and_every_note_on_request() {
    let (extension, host) = word_count();
    let empty = widget(&extension, None, Size::Medium);
    assert!(shows(&empty, "Open a note to count it."));

    let note = json!({ "id": "n1", "title": "Draft", "body": "one two  three\nfour" });
    let tree = widget(&extension, Some(note.clone()), Size::Medium);
    assert_eq!(
        stats(&tree),
        [
            ("Words".into(), "4".into()),
            ("Characters".into(), "19".into()),
            ("Reading time".into(), "1 min".into())
        ]
    );
    assert!(shows(&tree, "Draft"));

    host.0.lock().unwrap().notes = vec![
        note.clone(),
        json!({ "id": "n2", "title": "Long", "body": "word ".repeat(1500) }),
    ];
    let pressed = press(&tree, "Count every note");
    let outcome =
        wait(|done| extension.widget_event("count", &pressed, Size::Medium, done)).unwrap();
    assert_eq!(outcome.toast.as_deref(), Some("1,504 words in 2 notes"));
    assert_eq!(
        host.0.lock().unwrap().settings.as_ref().unwrap()["lastTotal"],
        1504
    );
    let after = widget(&extension, Some(note), Size::Medium);
    assert!(shows(&after, "Every note: 1,504 words"));
}

#[test]
fn word_count_keeps_to_the_word_count_in_a_compact_tile() {
    let (extension, _) = word_count();
    let note = json!({ "id": "n1", "title": "Draft", "body": "word ".repeat(450) });
    let tree = widget(&extension, Some(note), Size::Compact);
    assert_eq!(stats(&tree), [("Words".into(), "450".into())]);
    assert!(shows(&tree, "2 min read"));
}

// Recipes

fn recipes() -> Running {
    start(community!("recipes"), "recipes")
}

const PANCAKES: &str = r#"{
  "recipe_name": "Pancakes", "description": "", "servings": "2", "servings_unit": "",
  "prep_minutes": "5", "cook_minutes": "10", "source_url": "", "keywords": "breakfast, quick",
  "step_0_instruction": "Whisk the batter", "step_0_minutes": "",
  "step_0_ingredients": "1 cup flour #baking\n2 eggs\n½ cup milk, warm"
}"#;

fn add_pancakes(app: &Running) -> String {
    let fields: Value = serde_json::from_str(PANCAKES).unwrap();
    let outcome = app.submit("new", "save", fields);
    outcome.go.expect("opens the new recipe")
}

#[test]
fn recipes_saves_a_new_recipe_with_its_ingredients_parsed() {
    let app = recipes();
    let list = app.render("", Size::Full);
    app.send("", press(&list, "Write a recipe"));

    let mut nameless: Value = serde_json::from_str(PANCAKES).unwrap();
    nameless["recipe_name"] = json!("");
    assert_eq!(app.submit("new", "save", nameless).go, None);
    match nodes(&app.render("new", Size::Full)).last().unwrap().1 {
        Node::Form(form) => assert_eq!(form.error, "Give the recipe a name."),
        other => panic!("{other:?}"),
    }
    assert!(app.records("recipes").is_empty());

    let id = add_pancakes(&app);
    let saved = &app.records("recipes")[0];
    assert_eq!(saved["id"], json!(id));
    assert_eq!(
        saved["data"],
        json!({
            "name": "Pancakes", "servings": 2, "prep_minutes": 5, "cook_minutes": 10,
            "keywords": ["breakfast", "quick"],
            "steps": [{ "instruction": "Whisk the batter", "ingredients": [
                { "amount": 1, "unit": "cup", "food": "flour", "category": "baking" },
                { "amount": 2, "food": "eggs" },
                { "amount": 0.5, "unit": "cup", "food": "milk", "note": "warm" }
            ] }]
        })
    );
    assert_eq!(
        rows(&app.render("", Size::Full), "Recipes"),
        [("Pancakes".into(), "15 min".into())]
    );
}

#[test]
fn recipes_adding_a_step_keeps_what_was_typed_and_combines_the_step_before() {
    let app = recipes();
    app.render("new", Size::Full);
    app.change("new", "step_0_instruction", "Melt the butter");
    app.change("new", "recipe_name", "Cookies");
    app.press("new", "Add a step");

    let tree = app.render("new", Size::Full);
    let values: HashMap<String, String> = nodes(&tree)
        .into_iter()
        .filter_map(|(_, n)| match n {
            Node::TextField(f) => Some((f.field.name.clone()?, f.value.clone())),
            Node::TextArea(f) => Some((f.field.name.clone()?, f.value.clone())),
            _ => None,
        })
        .collect();
    assert_eq!(values["recipe_name"], "Cookies");
    assert_eq!(values["step_0_instruction"], "Melt the butter");
    assert_eq!(values["step_1_instruction"], "");
    let uses = nodes(&tree)
        .into_iter()
        .find_map(|(_, n)| match n {
            Node::Checklist(c) if c.field.name.as_deref() == Some("step_1_uses") => Some(c.clone()),
            _ => None,
        })
        .expect("step 2 lists the steps before it");
    assert_eq!(uses.options[0].label, "1. Melt the butter");
    assert_eq!(uses.checked, [true]);
}

#[test]
fn recipes_scales_servings_switches_to_the_table_and_deletes() {
    let app = recipes();
    let id = add_pancakes(&app);

    let page = app.render(&id, Size::Full);
    assert!(shows(&page, "Makes 2 servings"));
    assert!(shows(&page, "1 cup flour"));
    app.press(&id, "More");
    let page = app.render(&id, Size::Full);
    assert!(shows(&page, "Makes 3 servings"));
    assert!(shows(&page, "1½ cup flour"));

    let (at, _) = nodes(&page)
        .into_iter()
        .find(|(_, n)| matches!(n, Node::Segmented(_)))
        .unwrap();
    app.send(&id, event(at, "view", "table"));
    assert_eq!(app.records("recipes")[0]["data"]["view"], "table");
    let table = nodes(&app.render(&id, Size::Full))
        .into_iter()
        .find_map(|(_, n)| match n {
            Node::Table(t) => Some(t.rows.clone()),
            _ => None,
        })
        .expect("the table view");
    assert_eq!(
        table,
        [[
            "1. Whisk the batter".to_string(),
            "1½ cup flour; 3 eggs; ¾ cup milk, warm".into(),
            String::new()
        ]]
    );
    // A narrow pane has no room for the table.
    let narrow = app.render(&id, Size::Compact);
    assert!(
        !nodes(&narrow)
            .iter()
            .any(|(_, n)| matches!(n, Node::Table(_)))
    );

    assert_eq!(
        app.press(&id, "Delete recipe").go,
        Some(format!("{id}/delete"))
    );
    assert_eq!(
        app.press(&format!("{id}/delete"), "Delete recipe")
            .go
            .as_deref(),
        Some("")
    );
    assert!(app.records("recipes").is_empty());
    assert!(shows(
        &app.render(&id, Size::Full),
        "This recipe was deleted"
    ));
}

#[test]
fn recipes_list_filters_by_search_and_clears() {
    let app = recipes();
    add_pancakes(&app);
    app.press("", "Filter");
    app.change("", "Search recipes", "lasagne");
    let list = app.render("", Size::Full);
    assert!(shows(&list, "No recipe matches these filters."));
    app.send("", press(&list, "Show all recipes"));
    assert_eq!(rows(&app.render("", Size::Full), "Recipes").len(), 1);
}

// People

fn people() -> Running {
    start(community!("people"), "people")
}

fn add_person(app: &Running, name: &str, birthday: Option<&str>) -> String {
    app.render("new", Size::Full);
    let mut fields = json!({ "full_name": name, "birthday_no_year": false });
    if let Some(day) = birthday {
        fields["birthday"] = json!(day);
    }
    app.submit("new", "save", fields)
        .go
        .expect("opens the person")
}

#[test]
fn people_saves_a_person_with_their_birthday_on_the_calendar_and_contacts() {
    let app = people();
    assert_eq!(
        app.submit("new", "save", json!({ "full_name": " " })).go,
        None
    );
    match nodes(&app.render("new", Size::Full)).last().unwrap().1 {
        Node::Form(form) => assert_eq!(form.error, "Give them a name."),
        other => panic!("{other:?}"),
    }

    let ada = add_person(&app, "Ada Lovelace", Some("1990-04-12"));
    let person = data(&app.records("people")[0]);
    assert_eq!(person["name"], "Ada Lovelace");
    assert_eq!(person["birthday"], "1990-04-12");
    let events = app.host.0.lock().unwrap().events.clone();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["title"], "Ada Lovelace's birthday");
    assert_eq!(events[0]["recurrence"], "yearly");
    assert_eq!(events[0]["record_id"], json!(ada));

    let edit = format!("{ada}/edit");
    app.render(&edit, Size::Full);
    app.press(&edit, "Add phone");
    app.change(&edit, "contact_0_value", "555 0100");
    app.press(&edit, "Add a pet");
    app.press(&edit, "Add a pet");
    app.change(&edit, "pet_1_name", "Biscuit");
    app.press(&edit, "Remove pet");
    assert_eq!(
        app.submit(&edit, "save", json!({ "full_name": "Ada Lovelace" }))
            .go,
        Some(ada.clone())
    );
    let person = data(&app.records("people")[0]);
    assert_eq!(
        person["contacts"],
        json!([{ "type": "phone", "value": "555 0100" }])
    );
    assert_eq!(person["pets"], json!([{ "name": "Biscuit" }]));

    let overview = app.render(&ada, Size::Full);
    let facts: Vec<(String, String)> = nodes(&overview)
        .into_iter()
        .filter_map(|(_, n)| match n {
            Node::Facts(f) => Some(f.items.clone()),
            _ => None,
        })
        .flatten()
        .collect();
    assert!(
        facts.contains(&("Phone".into(), "555 0100".into())),
        "{facts:?}"
    );
    assert!(
        facts.contains(&("Pets".into(), "Biscuit".into())),
        "{facts:?}"
    );
}

#[test]
fn people_logs_a_hangout_splits_a_bill_and_deleting_keeps_what_others_share() {
    let app = people();
    let ada = add_person(&app, "Ada", Some("--04-12"));
    let bob = add_person(&app, "Bob", None);

    let timeline = format!("{ada}/timeline");
    let tree = app.render(&timeline, Size::Full);
    let today = nodes(&tree)
        .into_iter()
        .find_map(|(_, n)| match n {
            Node::DateField(d) if d.field.name.as_deref() == Some("date") => d.value,
            _ => None,
        })
        .map(|(y, m, d)| format!("{y}-{m:02}-{d:02}"))
        .expect("the log form starts at today");
    app.submit(
        &timeline,
        "log",
        json!({ "kind": "meal", "date": today, "time": "19:30", "summary": "Dumplings", "with": [bob], "calendar": true }),
    );
    let entry = data(&app.records("interactions")[0]);
    assert_eq!(entry["person_ids"], json!([ada, bob]));
    assert_eq!(entry["time"], "19:30");
    let hangout = app
        .host
        .0
        .lock()
        .unwrap()
        .events
        .iter()
        .find(|e| e["title"] == "Meal with Ada and Bob")
        .cloned()
        .expect("the hangout is on the calendar");
    assert_eq!(hangout["all_day"], false);
    assert!(format!("{:?}", app.render(&timeline, Size::Full)).contains("Dumplings"));

    let money = format!("{ada}/money");
    app.submit(
        &money,
        "debt",
        json!({ "debt_direction": "they_owe", "debt_amount": "30", "debt_reason": "Tickets", "debt_with": [bob], "debt_split": "with_me" }),
    );
    let debts: Vec<_> = app.records("debts").iter().map(data).collect();
    assert_eq!(debts.len(), 2);
    assert!(
        debts
            .iter()
            .all(|d| d["amount"] == 10.0 && d["total"] == 30.0)
    );
    assert!(shows(&app.render(&money, Size::Full), "They owe you 10"));

    let gifts = format!("{ada}/gifts");
    app.submit(
        &gifts,
        "gift",
        json!({ "gift_status": "idea", "gift_title": "Climbing shoes", "gift_occasion": "", "gift_with": [bob] }),
    );
    app.press(&gifts, "Mark given");
    let gift = data(&app.records("gifts")[0]);
    assert_eq!(gift["status"], "given");
    assert_eq!(gift["person_ids"], json!([ada, bob]));

    // Every tab and a form with one of each row draws a tree the kit takes.
    let edit = format!("{ada}/edit");
    app.render(&edit, Size::Full);
    for add in [
        "Add email",
        "Add a social account",
        "Add someone they know",
        "Add a date",
    ] {
        app.press(&edit, add);
    }
    for path in [
        edit.clone(),
        ada.clone(),
        timeline,
        gifts,
        money.clone(),
        format!("{ada}/notes"),
    ] {
        app.render(&path, Size::Compact);
        app.render(&path, Size::Full);
    }
    let list = app.render("", Size::Full);
    assert_eq!(
        rows(&list, "Everyone")
            .into_iter()
            .map(|(name, _)| name)
            .collect::<Vec<_>>(),
        ["Ada", "Bob"]
    );

    assert_eq!(
        app.press(&format!("{ada}/delete"), "Delete Ada")
            .go
            .as_deref(),
        Some("")
    );
    let people: Vec<_> = app
        .records("people")
        .iter()
        .map(|r| r["id"].clone())
        .collect();
    assert_eq!(people, [json!(bob)]);
    assert_eq!(
        data(&app.records("interactions")[0])["person_ids"],
        json!([bob])
    );
    let debts: Vec<_> = app.records("debts").iter().map(data).collect();
    assert_eq!(debts.len(), 1);
    assert_eq!(debts[0]["person_id"], json!(bob));
    let events = app.host.0.lock().unwrap().events.clone();
    assert_eq!(
        events.len(),
        1,
        "the birthday goes, the shared hangout stays"
    );
    assert_eq!(events[0]["record_id"], json!(bob));
}
