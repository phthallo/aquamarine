//! The extension sample tree, rendered from JSON and used through window
//! events as a platform delivers them.

use std::cell::RefCell;
use std::path::Path;
use std::rc::Rc;

use aquamarine_kit::extension::Event;
use aquamarine_kit::theme;
use aquamarine_kit_gallery::ExtensionStage;
use aquamarine_kit_gallery::compare::{self, Tolerance};
use aquamarine_kit_gallery::extension_stage;
use aquamarine_kit_gallery::render::{self, DESKTOP, Live, State};
use i_slint_backend_testing::ElementHandle;
use serde_json::{Value, json};
use slint::platform::{PointerEventButton, WindowEvent};
use slint::{ComponentHandle, LogicalPosition};

fn open() -> (Live<ExtensionStage>, Rc<RefCell<Vec<Event>>>) {
    let mut events = None;
    let stage = render::live(|| {
        let stage = ExtensionStage::new()?;
        theme::apply(&stage, &render::default_look());
        aquamarine_kit::text::install(&stage);
        let (_host, e) = extension_stage::fill(&stage);
        events = Some(e);
        stage.show()?;
        Ok(stage)
    })
    .unwrap();
    stage.render(State::Default, DESKTOP, 1.0).unwrap();
    (stage, events.unwrap())
}

fn click(stage: &ExtensionStage, label: &str) {
    let element = ElementHandle::find_by_accessible_label(stage, label)
        .next()
        .unwrap_or_else(|| panic!("no element labelled {label:?}"));
    let at = element.absolute_position();
    let size = element.size();
    let position = LogicalPosition::new(at.x + size.width / 2.0, at.y + size.height / 2.0);
    let button = PointerEventButton::Left;
    let window = stage.window();
    window.dispatch_event(WindowEvent::PointerMoved { position });
    window.dispatch_event(WindowEvent::PointerPressed { position, button });
    window.dispatch_event(WindowEvent::PointerReleased { position, button });
}

#[test]
fn clicking_a_button_in_the_tree_sends_its_action() {
    let (stage, events) = open();

    click(&stage.component, "Export list");

    assert_eq!(
        *events.borrow(),
        [Event {
            node: "/columns/children/0/stack/children/11/button".to_string(),
            action: "export".to_string(),
            value: "csv".to_string(),
        }]
    );
}

#[test]
fn a_form_submits_its_named_fields_once_required_ones_are_filled() {
    let (stage, events) = open();

    click(&stage.component, "Save book");
    assert_eq!(*events.borrow(), [], "the title is required");

    click(&stage.component, "Book title");
    for letter in ["D", "u", "n", "e"] {
        let text = letter.into();
        stage
            .component
            .window()
            .dispatch_event(WindowEvent::KeyPressed { text });
    }
    click(&stage.component, "Save book");

    let events = events.borrow();
    let [event] = &events[..] else {
        panic!("expected one event, got {events:?}");
    };
    assert_eq!(event.node, "/columns/children/2/form");
    assert_eq!(event.action, "add-book");
    let fields: Value = serde_json::from_str(&event.value).unwrap();
    assert_eq!(
        fields,
        json!({
            "title": "Dune",
            "notes": "",
            "shelf": "reading",
            "format": "paper",
            "tags": ["fiction"],
            "lent": false,
            "remind": true,
            "started": "2026-11-01",
        })
    );
}

#[test]
fn the_sample_tree_matches_its_reference_at_desktop_size() {
    let image = render::render("extension", State::Default, DESKTOP, 1.0).unwrap();
    let file = "extension-desktop-default@1x.png";
    let reference = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/reference")
        .join(file);
    let out = Path::new(env!("CARGO_TARGET_TMPDIR"))
        .join("kit-references")
        .join(file);
    if !reference.exists() {
        compare::save_png(&image, &out).unwrap();
        panic!("no reference; the render is at {}", out.display());
    }
    let result = compare::check(&image, &reference, &out, Tolerance::default()).unwrap();
    assert!(
        result.passed(),
        "{} pixels differ; see {}",
        result.differing_pixels,
        out.display()
    );
}
