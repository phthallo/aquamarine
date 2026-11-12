//! The note editor driven through window events, as a platform delivers
//! them, and read back from its Rust model.

use std::path::Path;

use aquamarine_kit::editor::{EditorHost, ItemKind};
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit::theme;
use aquamarine_kit_gallery::NoteEditorStage;
use aquamarine_kit_gallery::compare::{self, Tolerance};
use aquamarine_kit_gallery::editor_stage::{self, DRAFT, TRIP};
use aquamarine_kit_gallery::render::{self, DESKTOP, LARGE_TILE, Live, State};
use i_slint_backend_testing::ElementHandle;
use i_slint_core::input::{InternalKeyEvent, KeyEventType};
use slint::platform::{Key, PointerEventButton, WindowEvent};
use slint::{ComponentHandle, LogicalPosition, SharedString};

const TRIP_EDITOR: i32 = 0;
const DRAFT_EDITOR: i32 = 1;

fn open() -> (Live<NoteEditorStage>, EditorHost) {
    let mut host = None;
    let stage = render::live(|| {
        let stage = NoteEditorStage::new()?;
        theme::apply(&stage, &render::default_look());
        aquamarine_kit::text::install(&stage);
        let h = editor_stage::fill(&stage);
        h.set_os(Os::Linux);
        host = Some(h);
        stage.show()?;
        Ok(stage)
    })
    .unwrap();
    stage.render(State::Default, DESKTOP, 1.0).unwrap();
    (stage, host.unwrap())
}

/// Runs the deferred `changed` handlers, as the next frame would.
fn frame() {
    slint::platform::update_timers_and_animations();
}

fn editor_origin(stage: &NoteEditorStage, label: &str) -> LogicalPosition {
    let element = ElementHandle::find_by_accessible_label(stage, label)
        .next()
        .unwrap_or_else(|| panic!("no element labelled {label:?}"));
    element.absolute_position()
}

fn click_at(window: &slint::Window, position: LogicalPosition) {
    let button = PointerEventButton::Left;
    window.dispatch_event(WindowEvent::PointerMoved { position });
    window.dispatch_event(WindowEvent::PointerPressed { position, button });
    window.dispatch_event(WindowEvent::PointerReleased { position, button });
}

/// Clicks editor `id` at source offset `off`.
fn click_offset(stage: &NoteEditorStage, host: &EditorHost, label: &str, id: i32, off: usize) {
    let origin = editor_origin(stage, label);
    let caret = host
        .update(id, |e| {
            e.set_selection(off, off);
            let c = e.caret();
            (c.x, c.y + c.h / 2.0 - e.scroll())
        })
        .unwrap();
    click_at(
        stage.window(),
        LogicalPosition::new(origin.x + caret.0, origin.y + caret.1),
    );
}

fn key(window: &slint::Window, text: impl Into<SharedString>) {
    let text = text.into();
    window.dispatch_event(WindowEvent::KeyPressed { text: text.clone() });
    window.dispatch_event(WindowEvent::KeyReleased { text });
}

fn with(window: &slint::Window, modifier: Key, text: impl Into<SharedString>) {
    window.dispatch_event(WindowEvent::KeyPressed {
        text: modifier.into(),
    });
    key(window, text);
    window.dispatch_event(WindowEvent::KeyReleased {
        text: modifier.into(),
    });
}

fn compose(window: &slint::Window, event_type: KeyEventType, text: &str) {
    let mut event = InternalKeyEvent {
        event_type,
        ..Default::default()
    };
    match event_type {
        KeyEventType::UpdateComposition => event.preedit_text = text.into(),
        _ => event.key_event.text = text.into(),
    }
    window.dispatch_event(WindowEvent::internal(event));
}

fn source(host: &EditorHost, id: i32) -> String {
    host.update(id, |e| e.source().to_string()).unwrap()
}

#[test]
fn typing_edits_the_source_and_undo_takes_it_back() {
    let (stage, host) = open();
    let window = stage.component.window();
    let at = TRIP.find("Ask").unwrap();
    click_offset(&stage.component, &host, "Trip plans", TRIP_EDITOR, at);
    assert_eq!(host.update(TRIP_EDITOR, |e| e.selection()).unwrap(), at..at);

    for c in "Now ".chars() {
        key(window, c.to_string());
    }
    let typed = TRIP.replacen("Ask", "Now Ask", 1);
    assert_eq!(source(&host, TRIP_EDITOR), typed);
    let surface = ElementHandle::find_by_accessible_label(&stage.component, "Trip plans")
        .next()
        .unwrap();
    stage.render(State::Default, DESKTOP, 1.0).unwrap();
    assert_eq!(surface.accessible_value().unwrap(), typed);

    key(window, Key::Backspace);
    key(window, "\n");
    assert!(source(&host, TRIP_EDITOR).contains("Now\nAsk"));

    with(window, Key::Control, "z");
    with(window, Key::Control, "z");
    assert_eq!(source(&host, TRIP_EDITOR), typed);
    with(window, Key::Control, "z");
    assert_eq!(source(&host, TRIP_EDITOR), TRIP);
}

#[test]
fn shift_arrows_select_across_paragraphs_and_cut_removes_it() {
    let (stage, host) = open();
    let window = stage.component.window();
    let at = TRIP.find("booking").unwrap();
    click_offset(&stage.component, &host, "Trip plans", TRIP_EDITOR, at);
    with(window, Key::Shift, Key::UpArrow);
    with(window, Key::Shift, Key::UpArrow);
    let selected = host
        .update(TRIP_EDITOR, |e| e.selected_text().to_string())
        .unwrap();
    assert!(selected.contains('\n'), "{selected:?}");
    assert!(selected.ends_with("The `"), "{selected:?}");

    with(window, Key::Control, "x");
    frame();
    let after = source(&host, TRIP_EDITOR);
    assert_eq!(after.len(), TRIP.len() - selected.len());
    assert!(!after.contains("The `"));
}

#[test]
fn the_input_method_composes_commits_and_cancels() {
    let (stage, host) = open();
    let window = stage.component.window();
    click_offset(&stage.component, &host, "Draft", DRAFT_EDITOR, DRAFT.len());
    frame();
    assert_eq!(
        host.update(DRAFT_EDITOR, |e| e.preedit().to_string())
            .unwrap(),
        ""
    );

    compose(window, KeyEventType::UpdateComposition, "かな");
    frame();
    assert_eq!(
        host.update(DRAFT_EDITOR, |e| e.preedit().to_string())
            .unwrap(),
        "かな"
    );
    assert_eq!(source(&host, DRAFT_EDITOR), DRAFT);
    // Keys belong to the composition: the editor neither moves nor edits.
    key(window, Key::LeftArrow);
    key(window, Key::Backspace);
    assert_eq!(source(&host, DRAFT_EDITOR), DRAFT);

    compose(window, KeyEventType::CommitComposition, "仮名");
    frame();
    assert_eq!(source(&host, DRAFT_EDITOR), format!("{DRAFT}仮名"));
    assert_eq!(
        host.update(DRAFT_EDITOR, |e| e.preedit().to_string())
            .unwrap(),
        ""
    );

    compose(window, KeyEventType::UpdateComposition, "x");
    frame();
    compose(window, KeyEventType::UpdateComposition, "");
    frame();
    assert_eq!(source(&host, DRAFT_EDITOR), format!("{DRAFT}仮名"));
    assert_eq!(
        host.update(DRAFT_EDITOR, |e| e.preedit().to_string())
            .unwrap(),
        ""
    );
}

#[test]
fn clicking_a_checkbox_toggles_its_task() {
    let (stage, host) = open();
    let origin = editor_origin(&stage.component, "Trip plans");
    let (rect, at) = host
        .update(TRIP_EDITOR, |e| {
            let item = e
                .items()
                .into_iter()
                .find(|i| i.kind == ItemKind::Task { checked: false })
                .unwrap();
            (item.rect, item.at)
        })
        .unwrap();
    assert_eq!(&TRIP[at..at + 6], "- [ ] ");
    let position = LogicalPosition::new(
        origin.x + rect.x + rect.w / 2.0,
        origin.y + rect.y + rect.h / 2.0,
    );
    click_at(stage.component.window(), position);
    assert_eq!(
        source(&host, TRIP_EDITOR),
        TRIP.replace("- [ ] Pack", "- [x] Pack")
    );
    with(stage.component.window(), Key::Control, "z");
    assert_eq!(source(&host, TRIP_EDITOR), TRIP);
}

#[test]
fn the_stage_matches_its_reference() {
    let image = render::render("note-editor", State::Default, LARGE_TILE, 1.0).unwrap();
    let file = "note-editor-large-tile-default@1x.png";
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
