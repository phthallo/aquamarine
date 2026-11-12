//! Batch 1 components driven through window events, as a platform delivers
//! them, and read back through their accessibility properties.

use aquamarine_kit::render::{self, DESKTOP, Live, State};
use aquamarine_kit::{
    ButtonStage, CheckboxGroupStage, CheckboxStage, Device, FormStage, Gallery, SegmentedStage,
    SwitchStage, TextFieldStage, theme,
};
use i_slint_backend_testing::ElementHandle;
use i_slint_core::input::{InternalKeyEvent, KeyEventType};
use slint::platform::{Key, PointerEventButton, WindowEvent};
use slint::{ComponentHandle, LogicalPosition, SharedString};

/// Shows the stage at desktop size with the default theme.
macro_rules! open {
    ($stage:ty) => {{
        let stage = render::live(|| {
            let stage = <$stage>::new()?;
            theme::apply(&stage, &render::default_look());
            aquamarine_kit::text::install(&stage);
            stage.show()?;
            Ok(stage)
        })
        .unwrap();
        stage.render(State::Default, DESKTOP, 1.0).unwrap();
        stage
    }};
}

fn find(component: &impl ComponentHandle, label: &str) -> ElementHandle {
    ElementHandle::find_by_accessible_label(component, label)
        .next()
        .unwrap_or_else(|| panic!("no element labelled {label:?}"))
}

fn click(window: &slint::Window, element: &ElementHandle) {
    let at = element.absolute_position();
    let size = element.size();
    let position = LogicalPosition::new(at.x + size.width / 2.0, at.y + size.height / 2.0);
    let button = PointerEventButton::Left;
    window.dispatch_event(WindowEvent::PointerMoved { position });
    window.dispatch_event(WindowEvent::PointerPressed { position, button });
    window.dispatch_event(WindowEvent::PointerReleased { position, button });
}

fn key(window: &slint::Window, text: impl Into<SharedString>) {
    let text = text.into();
    window.dispatch_event(WindowEvent::KeyPressed { text: text.clone() });
    window.dispatch_event(WindowEvent::KeyReleased { text });
}

fn type_text(window: &slint::Window, text: &str) {
    for c in text.chars() {
        key(window, c.to_string());
    }
}

/// An input method event: an open composition, or its committed result.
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

fn value(stage: &Live<impl ComponentHandle>, label: &str) -> String {
    find(&stage.component, label)
        .accessible_value()
        .unwrap_or_default()
        .to_string()
}

#[test]
fn a_button_activates_on_click_space_and_enter() {
    let stage = open!(ButtonStage);
    let window = stage.component.window();
    let clicks = || stage.component.global::<Gallery>().get_button_clicks();

    // "Save note" is the first Tab stop.
    key(window, Key::Tab);
    key(window, " ");
    assert_eq!(clicks(), 1, "Space");
    key(window, "\n");
    assert_eq!(clicks(), 2, "Enter");
    click(window, &find(&stage.component, "Save note"));
    assert_eq!(clicks(), 3, "click");
}

#[test]
fn a_disabled_button_does_not_activate() {
    let stage = open!(ButtonStage);
    stage.component.global::<Gallery>().set_enabled(false);
    stage.render(State::Default, DESKTOP, 1.0).unwrap();
    let window = stage.component.window();
    let button = find(&stage.component, "Save note");
    assert_eq!(button.accessible_enabled(), Some(false));

    click(window, &button);
    key(window, Key::Tab);
    key(window, " ");
    key(window, "\n");
    button.invoke_accessible_default_action();
    assert_eq!(stage.component.global::<Gallery>().get_button_clicks(), 0);
}

#[test]
fn toggles_change_state_and_report_it() {
    let switches = open!(SwitchStage);
    let window = switches.component.window();
    let dark = find(&switches.component, "Dark mode");
    assert_eq!(dark.accessible_checkable(), Some(true));
    assert_eq!(dark.accessible_checked(), Some(false));
    click(window, &dark);
    assert_eq!(dark.accessible_checked(), Some(true), "click");
    key(window, " ");
    assert_eq!(dark.accessible_checked(), Some(false), "Space");

    let boxes = open!(CheckboxStage);
    let window = boxes.component.window();
    let remember = find(&boxes.component, "Remember me");
    assert_eq!(remember.accessible_checked(), Some(false));
    click(window, &remember);
    assert_eq!(remember.accessible_checked(), Some(true), "click");
    key(window, " ");
    assert_eq!(remember.accessible_checked(), Some(false), "Space");
    remember.invoke_accessible_default_action();
    assert_eq!(remember.accessible_checked(), Some(true), "screen reader");
}

#[test]
fn backspace_removes_a_whole_emoji_sequence() {
    let stage = open!(TextFieldStage);
    let window = stage.component.window();
    click(window, &find(&stage.component, "Title"));

    type_text(window, "ab");
    key(window, "👩‍👩‍👧");
    assert_eq!(value(&stage, "Title"), "ab👩‍👩‍👧");
    key(window, Key::Backspace);
    assert_eq!(value(&stage, "Title"), "ab");
    key(window, Key::Backspace);
    assert_eq!(value(&stage, "Title"), "a");
}

#[test]
fn enter_during_an_ime_composition_does_not_submit() {
    let stage = open!(TextFieldStage);
    let window = stage.component.window();
    let accepts = || stage.component.global::<Gallery>().get_field_accepts();
    click(window, &find(&stage.component, "Title"));

    compose(window, KeyEventType::UpdateComposition, "かな");
    key(window, "\n");
    assert_eq!(accepts(), 0, "Enter belongs to the input method");
    assert_eq!(value(&stage, "Title"), "");

    compose(window, KeyEventType::CommitComposition, "仮名");
    assert_eq!(value(&stage, "Title"), "仮名");
    key(window, "\n");
    assert_eq!(accepts(), 1, "Enter after the composition submits");
}

#[test]
fn a_form_saves_only_when_its_fields_are_valid() {
    let stage = open!(FormStage);
    let window = stage.component.window();
    let submits = || stage.component.global::<Gallery>().get_form_submits();
    let title = || find(&stage.component, "Title");

    // Untouched required fields show no problem until Save is tried.
    assert_eq!(title().accessible_description().unwrap(), "Required");
    click(window, &find(&stage.component, "Save"));
    assert_eq!(submits(), 0);
    assert_eq!(
        title().accessible_description().unwrap(),
        "Required. Required",
        "the problem is read before the required note"
    );
    let folder = find(&stage.component, "Folder");
    assert_eq!(
        folder.accessible_description().unwrap(),
        "Required. Required"
    );

    click(window, &title());
    type_text(window, "Plans");
    assert_eq!(title().accessible_description().unwrap(), "Required");
    click(window, &find(&stage.component, "Save"));
    assert_eq!(submits(), 0, "the folder is still empty");

    click(window, &folder);
    key(window, Key::Escape);
    key(window, Key::DownArrow);
    assert_eq!(folder.accessible_value().unwrap(), "Inbox");
    click(window, &find(&stage.component, "Save"));
    assert_eq!(submits(), 1);
}

#[test]
fn arrow_keys_move_a_segmented_choice_and_follow_the_screen_in_rtl() {
    let stage = open!(SegmentedStage);
    let window = stage.component.window();
    let chosen = || {
        ["List", "Board", "Calendar"]
            .into_iter()
            .find(|label| find(&stage.component, label).accessible_checked() == Some(true))
    };

    key(window, Key::Tab);
    key(window, Key::RightArrow);
    assert_eq!(chosen(), Some("Board"));
    key(window, Key::LeftArrow);
    assert_eq!(chosen(), Some("List"));
    key(window, Key::End);
    assert_eq!(chosen(), Some("Calendar"));
    key(window, Key::RightArrow);
    assert_eq!(chosen(), Some("List"), "wraps around");

    // In right-to-left text the first choice sits on the right.
    stage.component.global::<Device>().set_right_to_left(true);
    key(window, Key::LeftArrow);
    assert_eq!(chosen(), Some("Board"));
    key(window, Key::RightArrow);
    assert_eq!(chosen(), Some("List"));
}

#[test]
fn a_checkbox_group_is_one_tab_stop_with_arrow_keys_inside() {
    let stage = open!(CheckboxGroupStage);
    let window = stage.component.window();
    // Focus moves land on the next event loop pass.
    let press = |text: SharedString| {
        key(window, text);
        stage.render(State::Default, DESKTOP, 1.0).unwrap();
    };
    let checked = |label| find(&stage.component, label).accessible_checked();

    // The group is the only Tab stop, so Tab comes back to "Mentions".
    press(Key::Tab.into());
    press(Key::Tab.into());
    press(" ".into());
    assert_eq!(checked("Mentions"), Some(false));
    assert_eq!(checked("Replies"), Some(false));

    press(Key::DownArrow.into());
    press(" ".into());
    assert_eq!(checked("Replies"), Some(true));

    // The disabled third option is skipped, and the ends wrap around.
    press(Key::DownArrow.into());
    press(" ".into());
    assert_eq!(checked("Mentions"), Some(true));
    press(Key::UpArrow.into());
    press(" ".into());
    assert_eq!(checked("Replies"), Some(false));

    // Tab returns to the item focused last.
    press(Key::Tab.into());
    press(" ".into());
    assert_eq!(checked("Replies"), Some(true));
}
