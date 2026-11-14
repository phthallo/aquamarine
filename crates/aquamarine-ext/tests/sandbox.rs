//! The sandbox boundary: memory and time limits, scope checks, and kit
//! trees going out and events coming back.

use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

use aquamarine_ext::{
    Bundle, Call, Error, Extension, Host, Size, View, WIDGET_TIME, WidgetContext,
};
use aquamarine_kit::extension::{Event, Node};
use serde_json::{Value, json};

/// Answers every call with `{ "method": ... }` and records it.
#[derive(Default)]
struct Recorder {
    calls: Mutex<Vec<String>>,
}

impl Host for Recorder {
    fn call(&self, call: Call) -> Result<Value, String> {
        self.calls.lock().unwrap().push(call.method.clone());
        Ok(json!({ "method": call.method }))
    }
}

fn start(scopes: &[&str], code: &str) -> (Extension, Arc<Recorder>) {
    let manifest = json!({
        "id": "fixture",
        "name": "Fixture",
        "version": "1.0.0",
        "minAppVersion": "0.1.0",
        "scopes": scopes,
    })
    .to_string();
    let host = Arc::new(Recorder::default());
    let bundle = Bundle::new(&manifest, code.to_string()).unwrap();
    let extension = Extension::start(bundle, host.clone()).unwrap();
    (extension, host)
}

fn wait<T: Send + 'static>(f: impl FnOnce(Box<dyn FnOnce(T) + Send>)) -> T {
    let (tx, rx) = mpsc::channel();
    f(Box::new(move |value| tx.send(value).unwrap()));
    rx.recv_timeout(Duration::from_secs(60)).unwrap()
}

fn context() -> WidgetContext {
    WidgetContext {
        view: View::default(),
        note: None,
        size: Size::Medium,
    }
}

fn render(extension: &Extension, widget: &str) -> Result<Node, Error> {
    wait(|done| extension.render_widget(widget, &context(), done))
}

#[test]
fn an_extension_that_allocates_without_end_fails_at_the_memory_limit_and_keeps_running() {
    let (extension, _) = start(
        &[],
        r#"
        aquamarine.widgets.register({ kind: "hog", name: "Hog", render() {
          const kept = [];
          for (;;) kept.push("x".repeat(1 << 20) + kept.length);
        } });
        aquamarine.widgets.register({ kind: "fine", name: "Fine", render() {
          return aquamarine.ui.text("still here");
        } });
        "#,
    );
    match render(&extension, "hog") {
        Err(Error::Failed(message)) => assert!(message.contains("out of memory"), "{message}"),
        other => panic!("expected out of memory, got {other:?}"),
    }
    assert_eq!(
        render(&extension, "fine").unwrap(),
        Node::from_json(r#"{ "text": { "text": "still here" } }"#).unwrap()
    );
}

#[test]
fn an_infinite_loop_is_interrupted_at_the_deadline() {
    let (extension, _) = start(
        &[],
        r#"
        aquamarine.widgets.register({ kind: "spin", name: "Spin", render() {
          for (;;) {}
        } });
        aquamarine.widgets.register({ kind: "fine", name: "Fine", render() {
          return aquamarine.ui.text("still here");
        } });
        "#,
    );
    let started = Instant::now();
    assert_eq!(render(&extension, "spin"), Err(Error::TimedOut));
    let took = started.elapsed();
    assert!(
        took >= WIDGET_TIME && took < WIDGET_TIME + Duration::from_secs(2),
        "{took:?}"
    );
    assert!(render(&extension, "fine").is_ok());
}

#[test]
fn a_call_outside_the_manifests_scopes_is_refused_before_it_reaches_the_app() {
    let code = r#"
        aquamarine.widgets.register({ kind: "notes", name: "Notes", async render() {
          try {
            const answer = await aquamarine.notes.list();
            return aquamarine.ui.text(answer.method);
          } catch (e) {
            return aquamarine.ui.text(`${e.message} (${e.scope})`);
          }
        } });
    "#;
    let text = |node: Node| match node {
        Node::Text(text) => text.text,
        other => panic!("{other:?}"),
    };

    let (refused, host) = start(&["read:tasks"], code);
    assert_eq!(
        text(render(&refused, "notes").unwrap()),
        "Fixture does not have the read:notes scope (read:notes)"
    );
    assert!(host.calls.lock().unwrap().is_empty());

    let (granted, host) = start(&["read:notes"], code);
    assert_eq!(text(render(&granted, "notes").unwrap()), "notes.list");
    assert_eq!(*host.calls.lock().unwrap(), ["notes.list"]);
}

#[test]
fn a_views_tree_reaches_the_kit_and_its_form_submit_comes_back_to_the_view() {
    let (extension, _) = start(
        &[],
        r#"
        const ui = aquamarine.ui;
        let saved = "nothing";
        aquamarine.views.register({
          id: "books", name: "Books", icon: "book",
          render({ path }) {
            return ui.stack([
              ui.heading(`Saved ${saved} at ${path}`),
              ui.form([ui.textField({ name: "title", label: "Title", required: true })],
                { label: "New book", action: "save", submit: "Save" }),
            ]);
          },
          action(name, data, { path }) {
            saved = `${name}:${data.title}`;
            return { go: `${path}/done`, toast: "Saved" };
          },
        });
        "#,
    );
    assert!(wait(|done| extension.loaded(done)).is_ok());
    assert_eq!(extension.registrations().views[0].icon, "book");

    let render = |path: &str| wait(|done| extension.render_view("books", path, Size::Full, done));
    let first = render("list").unwrap();
    let expected = r#"{ "stack": { "children": [
        { "heading": { "text": "Saved nothing at list" } },
        { "form": { "label": "New book", "action": "save", "submit": "Save", "children": [
          { "text-field": { "name": "title", "label": "Title", "required": true } }
        ] } }
    ] } }"#;
    assert_eq!(first, Node::from_json(expected).unwrap());

    // As the kit's renderer reports a submit of that form.
    let submit = Event {
        node: "/stack/children/1/form".into(),
        action: "save".into(),
        value: r#"{"title":"Dune"}"#.into(),
    };
    let outcome = wait(|done| extension.view_event("books", "list", &submit, done)).unwrap();
    assert_eq!(outcome.go.as_deref(), Some("list/done"));
    assert_eq!(outcome.toast.as_deref(), Some("Saved"));
    match render("list/done").unwrap() {
        Node::Stack(stack) => match &stack.children[0] {
            Node::Heading(h) => assert_eq!(h.text, "Saved save:Dune at list/done"),
            other => panic!("{other:?}"),
        },
        other => panic!("{other:?}"),
    }
}
