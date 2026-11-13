//! The note editor driven through window events, as a platform delivers
//! them, and read back from its Rust model.

use std::cell::RefCell;
use std::path::Path;
use std::rc::Rc;

use aquamarine_kit::editor::{
    EditorFonts, EditorHost, History, ImageStatus, ImageView, ItemKind, NoteEditor,
};
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit::theme;
use aquamarine_kit_gallery::compare::{self, Tolerance};
use aquamarine_kit_gallery::editor_stage::{self, DRAFT, LAKE, TRIP};
use aquamarine_kit_gallery::render::{self, DESKTOP, LARGE_TILE, Live, State};
use aquamarine_kit_gallery::{NoteEditorStage, NoteImagesStage};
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

fn editor_origin(stage: &impl ComponentHandle, label: &str) -> LogicalPosition {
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
    let value = surface.accessible_value().unwrap();
    assert!(
        value.starts_with("Trip plans\n\nNow Ask Anna B about the train times"),
        "{value:?}"
    );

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
    let (selected, range) = host
        .update(TRIP_EDITOR, |e| (e.selected_text(), e.selection()))
        .unwrap();
    assert_eq!(
        selected,
        "\nAsk [[Anna|Anna B]] about the **train times** and *hotel*.\nThe "
    );

    with(window, Key::Control, "x");
    frame();
    assert_eq!(
        source(&host, TRIP_EDITOR),
        format!("{}{}", &TRIP[..range.start], &TRIP[range.end..])
    );
}

/// The `TextInput` the editor surface hands to screen readers.
fn exposed_input(stage: &NoteEditorStage, label: &str) -> (String, usize, usize) {
    use i_slint_core::accessibility::{AccessibleStringProperty, find_exposed_text_input};
    use i_slint_core::item_tree::ItemRc;
    use i_slint_core::window::WindowInner;

    fn find(item: ItemRc, label: &str) -> Option<ItemRc> {
        if item
            .accessible_string_property(AccessibleStringProperty::Label)
            .as_deref()
            == Some(label)
        {
            return Some(item);
        }
        let mut child = item.first_child();
        while let Some(c) = child {
            child = c.next_sibling();
            if let Some(found) = find(c, label) {
                return Some(found);
            }
        }
        None
    }
    let root = ItemRc::new(WindowInner::from_pub(stage.window()).component(), 0);
    let surface = find(root, label).unwrap_or_else(|| panic!("no element labelled {label:?}"));
    let (_, input) = find_exposed_text_input(&surface).expect("an exposed text input");
    let input = input.as_pin_ref();
    (
        input.text().to_string(),
        input.anchor_position_byte_offset() as usize,
        input.cursor_position_byte_offset() as usize,
    )
}

#[test]
fn screen_readers_read_the_shown_text_and_the_selection() {
    let (stage, host) = open();
    frame();
    let (text, anchor, focus) = exposed_input(&stage.component, "Trip plans");
    assert!(
        text.starts_with("Trip plans\n\nAsk Anna B about the train times and hotel.\nThe booking code is in my email.\n"),
        "{text:?}"
    );
    assert_eq!(&text[anchor..focus], "times and hotel.\nThe ");

    // A screen reader moves the selection.
    let surface = ElementHandle::find_by_accessible_label(&stage.component, "Trip plans")
        .next()
        .unwrap();
    let hotel = text.find("hotel").unwrap();
    surface.set_accessible_selection_offsets(hotel as i32, (hotel + 5) as i32);
    frame();
    let selected = host.update(TRIP_EDITOR, |e| e.selected_text()).unwrap();
    assert_eq!(selected, "*hotel*");
    let (_, anchor, focus) = exposed_input(&stage.component, "Trip plans");
    assert_eq!((anchor, focus), (hotel, hotel + 5));

    // Source mode reads the Markdown as written, on the same bytes.
    let range = host
        .update(TRIP_EDITOR, |e| {
            e.run_action("editor.toggle-source");
            e.selection()
        })
        .unwrap();
    frame();
    // The opening marker sits on the caret stop before "hotel".
    assert_eq!(&TRIP[range.clone()], "*hotel");
    let (text, anchor, focus) = exposed_input(&stage.component, "Trip plans");
    assert_eq!(text, TRIP);
    assert_eq!((anchor, focus), (range.start, range.end));
}

/// 200 lines of plain text, far more than the hidden input holds.
fn long_note() -> String {
    (1..=200)
        .map(|i| format!("Line {i} of a note long enough to need a window."))
        .collect::<Vec<_>>()
        .join("\n")
}

/// Puts `note` in the trip editor, focused, with the caret at `at`.
fn open_long(note: &str, at: usize) -> (Live<NoteEditorStage>, EditorHost) {
    let (stage, host) = open();
    host.update(TRIP_EDITOR, |e| {
        e.replace(0..e.source().len(), note);
        e.set_selection(at, at);
        e.reveal_caret();
    });
    click_offset(&stage.component, &host, "Trip plans", TRIP_EDITOR, at);
    frame();
    (stage, host)
}

#[test]
fn screen_readers_read_the_lines_around_the_caret_in_a_long_note() {
    let note = long_note();
    let at = note.find("Line 150 ").unwrap();
    let (stage, host) = open_long(&note, at);
    let (text, anchor, focus) = exposed_input(&stage.component, "Trip plans");
    assert!(text.len() < 2000, "{} bytes", text.len());
    assert!(!text.contains("Line 1 "), "{text:?}");
    assert!(
        text.contains("Line 140 ") && text.contains("Line 160 "),
        "{text:?}"
    );
    assert_eq!(anchor, focus);
    assert!(text[focus..].starts_with("Line 150 "), "{text:?}");

    // A line down stays inside the window, which keeps its text.
    key(stage.component.window(), Key::DownArrow);
    frame();
    let (moved, _, focus) = exposed_input(&stage.component, "Trip plans");
    assert_eq!(moved, text);
    assert!(text[focus..].starts_with("Line 151 "), "{text:?}");

    // Far down, the window follows the caret.
    for _ in 0..30 {
        key(stage.component.window(), Key::DownArrow);
    }
    frame();
    let (text, _, focus) = exposed_input(&stage.component, "Trip plans");
    assert!(text[focus..].starts_with("Line 181 "), "{text:?}");
    assert!(!text.contains("Line 150 "), "{text:?}");

    // A screen reader's selection lands on the same bytes of the note.
    let surface = ElementHandle::find_by_accessible_label(&stage.component, "Trip plans")
        .next()
        .unwrap();
    surface.set_accessible_selection_offsets(focus as i32, (focus + 8) as i32);
    frame();
    let selected = host.update(TRIP_EDITOR, |e| e.selected_text()).unwrap();
    assert_eq!(selected, "Line 181");
}

#[test]
fn select_all_clips_to_the_window_and_copy_takes_the_whole_note() {
    let note = long_note();
    let (stage, host) = open_long(&note, 0);
    let window = stage.component.window();
    with(window, Key::Control, "a");
    frame();
    let (text, anchor, focus) = exposed_input(&stage.component, "Trip plans");
    assert!(text.len() < 2000, "{} bytes", text.len());
    assert!(note.ends_with(&text), "{text:?}");
    assert_eq!((anchor, focus), (0, text.len()));

    with(window, Key::Control, "c");
    frame();
    click_offset(&stage.component, &host, "Draft", DRAFT_EDITOR, DRAFT.len());
    with(window, Key::Control, "v");
    frame();
    assert_eq!(source(&host, DRAFT_EDITOR), format!("{DRAFT}{note}"));
}

#[test]
fn typing_in_a_very_long_paragraph_keeps_the_input_short() {
    // One 13 KB line, with combining marks so a cut could split a grapheme.
    let note = "café naïve cre\u{301}me word ".repeat(500);
    let at = note[..note.len() / 2].rfind(' ').unwrap() + 1;
    let (stage, host) = open_long(&note, at);
    for c in ["a", "b", "c"] {
        key(stage.component.window(), c);
        frame();
    }
    let typed = format!("{}abc{}", &note[..at], &note[at..]);
    assert_eq!(source(&host, TRIP_EDITOR), typed);
    let (text, anchor, focus) = exposed_input(&stage.component, "Trip plans");
    assert!(text.len() <= 2000, "{} bytes", text.len());
    assert_eq!(anchor, focus);
    let start = typed
        .find(&text)
        .expect("the input holds a slice of the note");
    assert_eq!(start + focus, at + 3);
    assert!(typed[..start].ends_with(' '), "the cut starts at a word");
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

/// The [`LAKE`] note, with a resolver that records each `src` it is asked
/// for and answers `lake.png` with a 1600 by 800 picture.
fn open_images() -> (Live<NoteImagesStage>, EditorHost, Rc<RefCell<Vec<String>>>) {
    let asked = Rc::new(RefCell::new(Vec::new()));
    let mut host = None;
    let seen = asked.clone();
    let stage = render::live(|| {
        let stage = NoteImagesStage::new()?;
        theme::apply(&stage, &render::default_look());
        aquamarine_kit::text::install(&stage);
        let h = EditorHost::install(&stage);
        h.set_os(Os::Linux);
        let answers = h.clone();
        h.on_image_request(move |id, src| {
            seen.borrow_mut().push(src.to_string());
            if src == "lake.png" {
                answers.set_image(id, src, Some(editor_stage::picture(1600, 800)));
            }
        });
        let history = Rc::new(RefCell::new(History::new()));
        h.add(NoteEditor::new(LAKE, EditorFonts::default(), history));
        h.apply_theme(&stage);
        host = Some(h);
        stage.show()?;
        Ok(stage)
    })
    .unwrap();
    stage.render(State::Default, DESKTOP, 1.0).unwrap();
    (stage, host.unwrap(), asked)
}

fn images(host: &EditorHost) -> Vec<ImageView> {
    host.update(0, |e| e.images()).unwrap()
}

#[test]
fn an_image_line_is_a_block_as_tall_as_its_aspect_ratio() {
    let (stage, host, _) = open_images();
    let lake = images(&host)
        .into_iter()
        .find(|i| i.src == "lake.png")
        .unwrap();
    assert_eq!(
        lake.status,
        ImageStatus::Ready {
            width: 1600.0,
            height: 800.0
        }
    );
    assert_eq!(lake.alt, "The lake at dawn");
    // Wider than the column, so it takes the column's width at 2:1.
    assert!(lake.rect.w > 300.0 && lake.rect.w < 1600.0);
    assert_eq!(lake.rect.h, (lake.rect.w / 2.0).round());
    // The next line starts below the image.
    let next = LAKE.find("We walked").unwrap();
    let below = host
        .update(0, |e| {
            e.set_selection(next, next);
            e.caret().y
        })
        .unwrap();
    assert!(below >= lake.rect.y + lake.rect.h);
    let picture = ElementHandle::find_by_accessible_label(&stage.component, "The lake at dawn")
        .next()
        .unwrap();
    assert_eq!(picture.size().height, lake.rect.h);
}

#[test]
fn the_caret_on_an_image_line_shows_its_markdown() {
    let (stage, host, _) = open_images();
    let lake = images(&host)
        .into_iter()
        .find(|i| i.src == "lake.png")
        .unwrap();
    let origin = editor_origin(&stage.component, "Lake trip");
    let scroll = host.update(0, |e| e.scroll()).unwrap();
    click_at(
        stage.component.window(),
        LogicalPosition::new(
            origin.x + lake.rect.x + 10.0,
            origin.y + lake.rect.y + lake.rect.h / 2.0 - scroll,
        ),
    );
    let line = LAKE.find("![The lake").unwrap();
    assert_eq!(host.update(0, |e| e.focus()).unwrap(), line);
    assert!(images(&host).iter().all(|i| i.src != "lake.png"));
    let shown: String = host
        .update(0, |e| {
            let p = (0..e.paragraph_count())
                .find(|&p| e.runs(p).iter().any(|r| r.text.contains("lake")))
                .unwrap();
            e.runs(p).iter().map(|r| r.text.clone()).collect()
        })
        .unwrap();
    assert_eq!(shown, "![The lake at dawn](lake.png)");

    key(stage.component.window(), Key::DownArrow);
    assert!(images(&host).iter().any(|i| i.src == "lake.png"));
}

#[test]
fn images_come_from_the_resolver_and_wait_for_its_answer() {
    let (stage, host, asked) = open_images();
    assert_eq!(
        *asked.borrow(),
        ["lake.png", "https://example.invalid/map.png", "missing.png"]
    );
    let status = |src: &str| {
        images(&host)
            .into_iter()
            .find(|i| i.src == src)
            .unwrap()
            .status
    };
    // Unanswered sources stay placeholders: the editor loads nothing itself.
    assert_eq!(
        status("https://example.invalid/map.png"),
        ImageStatus::Loading
    );
    host.set_image(0, "missing.png", None);
    assert_eq!(status("missing.png"), ImageStatus::Failed);
    // Edits and caret moves do not ask again.
    host.update(0, |e| e.insert("x"));
    key(stage.component.window(), Key::DownArrow);
    assert_eq!(asked.borrow().len(), 3);
}

#[test]
fn the_stage_matches_its_reference() {
    // Normal mode hides the Markdown syntax; source mode shows all of it.
    for name in ["note-editor", "note-editor-source"] {
        match_reference(name);
    }
}

fn match_reference(name: &str) {
    let image = render::render(name, State::Default, LARGE_TILE, 1.0).unwrap();
    let file = format!("{name}-large-tile-default@1x.png");
    let reference = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/reference")
        .join(&file);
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
