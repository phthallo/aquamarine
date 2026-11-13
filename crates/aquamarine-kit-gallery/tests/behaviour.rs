//! Kit components driven through window events, as a platform delivers
//! them, and read back through their accessibility properties.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use aquamarine_kit::shortcuts::{KeyEvent, Os, Registry, ScopeId, ScopeKind, SlintModifiers};
use aquamarine_kit::suggest::Suggestions;
use aquamarine_kit::{OptionItem, RowItem, theme};
use aquamarine_kit_gallery::render::{self, DESKTOP, Live, PHONE, SMALL_TILE, State};
use aquamarine_kit_gallery::{
    ButtonStage, ChartStage, CheckboxGroupStage, CheckboxStage, DashboardStage, Device,
    DialogStage, DragStage, DropdownMenuStage, FormActionsStage, FormStage, Gallery, KitDrag,
    KitShortcuts, Menus, PickerAsyncStage, ResizerStage, RowListStage, SegmentedStage, SwitchStage,
    TabsStage, TextFieldStage,
};
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use i_slint_core::input::{InternalKeyEvent, KeyEventType};
use slint::platform::{Key, PointerEventButton, WindowEvent};
use slint::{ComponentHandle, LogicalPosition, Model, SharedString, VecModel};

/// Shows the stage at desktop size with the default theme. Overlay stages
/// stay closed.
macro_rules! open {
    ($stage:ty) => {{
        let stage = render::live(|| {
            let stage = <$stage>::new()?;
            theme::apply(&stage, &render::default_look());
            aquamarine_kit::text::install(&stage);
            stage.global::<Gallery>().set_auto_open(false);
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

/// Presses `text` and lets focus moves and popup changes land.
fn press(stage: &Live<impl ComponentHandle>, text: impl Into<SharedString>) {
    key(stage.component.window(), text);
    stage.render(State::Default, DESKTOP, 1.0).unwrap();
}

fn count(component: &impl ComponentHandle, label: &str) -> usize {
    ElementHandle::find_by_accessible_label(component, label).count()
}

#[test]
fn a_dialog_keeps_focus_inside_and_gives_it_back_on_close() {
    let stage = open!(DialogStage);
    let window = stage.component.window();
    let title = || value(&stage, "Title");
    let open = || count(&stage.component, "Close") > 0;

    click(window, &find(&stage.component, "Rename page"));
    stage.render(State::Default, DESKTOP, 1.0).unwrap();
    assert!(open());

    // The dialog has focus, so Tab goes through its controls only: Close,
    // Title, Delete page and Save, then Close again. Tab into a field
    // selects its text, so typing replaces it.
    press(&stage, Key::Tab);
    press(&stage, Key::Tab);
    press(&stage, "a");
    assert_eq!(title(), "a");
    for _ in 0..4 {
        press(&stage, Key::Tab);
    }
    press(&stage, "b");
    assert_eq!(title(), "b", "Tab came back round");

    press(&stage, Key::Escape);
    assert!(!open());
    assert_eq!(stage.component.global::<Gallery>().get_dismissals(), 1);

    // Focus is back on the button that opened it.
    press(&stage, " ");
    assert!(open(), "Space on the opener opens the dialog again");
}

#[test]
fn escape_closes_only_the_innermost_overlay() {
    let stage = open!(DialogStage);
    let window = stage.component.window();
    let closes = || count(&stage.component, "Close");

    click(window, &find(&stage.component, "Rename page"));
    stage.render(State::Default, DESKTOP, 1.0).unwrap();
    click(window, &find(&stage.component, "Delete page"));
    stage.render(State::Default, DESKTOP, 1.0).unwrap();
    assert_eq!(closes(), 2, "the confirmation is open over the dialog");

    press(&stage, Key::Escape);
    assert_eq!(closes(), 1, "the confirmation closed, the dialog did not");
    press(&stage, Key::Escape);
    assert_eq!(closes(), 0);
    assert_eq!(stage.component.global::<Gallery>().get_dismissals(), 2);
}

#[test]
fn an_overlay_offers_escape_to_its_shortcut_scope_first() {
    let stage = open!(DropdownMenuStage);
    let registry = Rc::new(Registry::new(Os::Linux));
    let screen = registry
        .scope(ScopeId::GLOBAL, ScopeKind::Screen, "pages")
        .unwrap();
    let menu = registry
        .scope(screen.id(), ScopeKind::Component, "menu")
        .unwrap();
    let ran = Rc::new(Cell::new(0));
    let counter = ran.clone();
    let _binding = registry
        .bind_default(menu.id(), "menu.close", move || {
            counter.set(counter.get() + 1)
        })
        .unwrap();
    let forward = registry.clone();
    stage
        .component
        .global::<KitShortcuts>()
        .on_key_pressed(move |p, scope| {
            let mods = SlintModifiers {
                control: p.control,
                alt: p.alt,
                shift: p.shift,
                meta: p.meta,
            };
            KeyEvent::from_slint(&p.text, mods, p.composing, Os::Linux)
                .is_some_and(|event| forward.key_pressed(&event, ScopeId::from_raw(scope)))
        });
    let gallery = stage.component.global::<Gallery>();
    gallery.set_overlay_scope(menu.id().raw());

    press(&stage, Key::Tab);
    press(&stage, Key::DownArrow);
    assert!(count(&stage.component, "Rename") > 0, "the menu opened");
    press(&stage, Key::Escape);
    assert_eq!(ran.get(), 1, "the screen's binding ran");
    assert!(
        count(&stage.component, "Rename") > 0,
        "the screen decides whether to close it"
    );

    // Without a binding for it, Escape closes the menu.
    gallery.set_overlay_scope(screen.id().raw());
    press(&stage, Key::Escape);
    assert_eq!(count(&stage.component, "Rename"), 0);
    assert_eq!(ran.get(), 1);
}

#[test]
fn menu_keys_skip_separators_open_sub_menus_and_choose() {
    let stage = open!(DropdownMenuStage);
    let registry = Registry::new(Os::Linux);
    let screen = registry
        .scope(ScopeId::GLOBAL, ScopeKind::Screen, "pages")
        .unwrap();
    let row = registry
        .scope(screen.id(), ScopeKind::Component, "tree-row")
        .unwrap();
    let _rename = registry
        .bind_default(row.id(), "tree.rename", || {})
        .unwrap();

    // The screen labels entries with the keys the registry has bound.
    let menus = stage.component.global::<Menus>();
    let items: Vec<_> = menus
        .get_items()
        .iter()
        .map(|mut entry| {
            if entry.id == "rename" {
                entry.shortcut = registry.label("tree.rename").unwrap().into();
            }
            entry
        })
        .collect();
    menus.set_items(Rc::new(VecModel::from(items)).into());
    let chosen = || stage.component.global::<Gallery>().get_menu_choice();

    press(&stage, Key::Tab);
    press(&stage, Key::DownArrow);
    assert_eq!(
        find(&stage.component, "Rename").accessible_description(),
        Some("F2".into())
    );

    // Open, Rename, Pin to sidebar, then past the separator to Sort by.
    press(&stage, Key::Home);
    for _ in 0..3 {
        press(&stage, Key::DownArrow);
    }
    press(&stage, Key::RightArrow);
    assert!(
        count(&stage.component, "Date edited") > 0,
        "the sub-menu opened"
    );
    press(&stage, Key::LeftArrow);
    assert_eq!(count(&stage.component, "Date edited"), 0, "and closed");

    press(&stage, Key::RightArrow);
    press(&stage, Key::End);
    press(&stage, "\n");
    assert_eq!(chosen(), "sort-date");
    assert_eq!(
        count(&stage.component, "Rename"),
        0,
        "choosing closes the menu"
    );

    press(&stage, Key::DownArrow);
    press(&stage, Key::End);
    press(&stage, " ");
    assert_eq!(chosen(), "delete");
}

#[test]
fn tabs_are_one_tab_stop_and_arrows_move_the_selection() {
    let stage = open!(TabsStage);
    let selected = |label| find(&stage.component, label).accessible_item_selected();

    assert_eq!(selected("List"), Some(true));
    press(&stage, Key::Tab);
    press(&stage, Key::RightArrow);
    assert_eq!(selected("Board"), Some(true));
    assert_eq!(selected("List"), Some(false));
    press(&stage, Key::End);
    assert_eq!(selected("Calendar"), Some(true));
    press(&stage, Key::RightArrow);
    assert_eq!(selected("List"), Some(true), "wraps around");

    // Tab leaves the strip for the next one, whose selected tab takes it.
    press(&stage, Key::Tab);
    press(&stage, Key::LeftArrow);
    assert_eq!(selected("Today"), Some(true));

    // The disabled tab is skipped.
    press(&stage, Key::Tab);
    press(&stage, Key::RightArrow);
    press(&stage, Key::RightArrow);
    assert_eq!(selected("Open"), Some(true));
    assert_eq!(selected("Archived"), Some(false));
}

fn pointer(window: &slint::Window, event: fn(LogicalPosition) -> WindowEvent, x: f32, y: f32) {
    window.dispatch_event(event(LogicalPosition::new(x, y)));
}

fn centre(element: &ElementHandle) -> (f32, f32) {
    let at = element.absolute_position();
    let size = element.size();
    (at.x + size.width / 2.0, at.y + size.height / 2.0)
}

#[test]
fn drags_start_past_five_pixels_and_escape_cancels_them() {
    let moved = |position| WindowEvent::PointerMoved { position };
    let down = |position| WindowEvent::PointerPressed {
        position,
        button: PointerEventButton::Left,
    };
    let up = |position| WindowEvent::PointerReleased {
        position,
        button: PointerEventButton::Left,
    };

    let stage = open!(ResizerStage);
    let window = stage.component.window();
    let width = || value(&stage, "Sidebar width");
    let (x, y) = centre(&find(&stage.component, "Sidebar width"));
    pointer(window, moved, x, y);
    pointer(window, down, x, y);
    pointer(window, moved, x + 4.0, y);
    assert_eq!(width(), "120", "four pixels is not a drag");
    pointer(window, moved, x + 40.0, y);
    assert_eq!(width(), "160");
    key(window, Key::Escape);
    assert_eq!(width(), "120", "Escape puts it back");
    pointer(window, moved, x + 60.0, y);
    assert_eq!(width(), "120", "and the press does not drag again");
    pointer(window, up, x + 60.0, y);

    let stage = open!(TabsStage);
    let window = stage.component.window();
    let moves = || stage.component.global::<Gallery>().get_tab_moves();
    let (x, y) = centre(&find(&stage.component, "Today"));
    let (end, _) = centre(&find(&stage.component, "Recipes"));
    pointer(window, moved, x, y);
    pointer(window, down, x, y);
    pointer(window, moved, end + 10.0, y);
    key(window, Key::Escape);
    pointer(window, up, end + 10.0, y);
    assert_eq!(moves(), 0, "a canceled drag moves nothing");
    assert_eq!(
        find(&stage.component, "Today").accessible_item_selected(),
        Some(true),
        "the press still chose the tab"
    );

    pointer(window, down, x, y);
    pointer(window, moved, x + 3.0, y);
    pointer(window, up, x + 3.0, y);
    assert_eq!(moves(), 0, "three pixels is a click");

    pointer(window, down, x, y);
    pointer(window, moved, end + 10.0, y);
    pointer(window, up, end + 10.0, y);
    assert_eq!(moves(), 1);
}

/// The list items `parent` has built, by label.
fn items(parent: &ElementHandle) -> Vec<String> {
    parent
        .query_descendants()
        .match_accessible_role(AccessibleRole::ListItem)
        .find_all()
        .iter()
        .map(|e| e.accessible_label().unwrap_or_default().to_string())
        .collect()
}

#[test]
fn arrow_keys_move_a_row_list_selection_and_enter_opens_the_row() {
    let stage = open!(RowListStage);
    let window = stage.component.window();
    let selected = |label| find(&stage.component, label).accessible_item_selected();

    click(window, &find(&stage.component, "Launch plan"));
    assert_eq!(selected("Launch plan"), Some(true));
    press(&stage, Key::DownArrow);
    assert_eq!(selected("Soup recipes"), Some(true));
    assert_eq!(selected("Launch plan"), Some(false));
    press(&stage, Key::End);
    assert_eq!(selected("Old journal"), Some(true));
    press(&stage, Key::Home);
    assert_eq!(selected("Launch plan"), Some(true));
    press(&stage, Key::UpArrow);
    assert_eq!(
        selected("Launch plan"),
        Some(true),
        "Up stops at the first row"
    );

    press(&stage, Key::DownArrow);
    press(&stage, "\n");
    assert_eq!(stage.component.global::<Gallery>().get_row_activated(), 1);
}

#[test]
fn an_empty_row_list_shows_its_empty_state_until_rows_arrive() {
    let stage = open!(RowListStage);
    let list = find(&stage.component, "Search results");
    assert!(items(&list).is_empty());
    assert!(count(&stage.component, "No pages match") > 0);
    assert!(count(&stage.component, "New page") > 0);

    let row = RowItem {
        title: "Soup".into(),
        ..Default::default()
    };
    let rows = Rc::new(VecModel::from(vec![row]));
    stage.component.global::<Gallery>().set_rows(rows.into());
    stage.render(State::Default, DESKTOP, 1.0).unwrap();
    assert_eq!(items(&list), ["Soup"]);
    assert_eq!(count(&stage.component, "No pages match"), 0);
}

#[test]
fn a_long_row_list_builds_only_the_rows_in_view() {
    let stage = open!(RowListStage);
    let rows: Vec<RowItem> = (1..=1000)
        .map(|n| RowItem {
            title: format!("Row {n}").into(),
            ..Default::default()
        })
        .collect();
    let rows = Rc::new(VecModel::from(rows));
    stage.component.global::<Gallery>().set_rows(rows.into());
    stage.render(State::Default, DESKTOP, 1.0).unwrap();

    let list = find(&stage.component, "Search results");
    assert_eq!(list.accessible_item_count(), Some(1000));
    let built = items(&list);
    assert!(built.len() < 20, "built {} rows", built.len());
    assert_eq!(built[0], "Row 1");

    click(stage.component.window(), &find(&stage.component, "Row 1"));
    press(&stage, Key::End);
    let built = items(&list);
    assert!(built.len() < 20, "built {} rows", built.len());
    assert!(!built.contains(&"Row 1".to_string()));
    assert_eq!(
        find(&stage.component, "Row 1000").accessible_item_selected(),
        Some(true),
        "End scrolls the last row into view"
    );
}

#[test]
fn a_chart_reads_out_its_summary_and_every_point() {
    let stage = open!(ChartStage);
    let chart = find(&stage.component, "Focus hours");
    assert_eq!(
        chart.accessible_description().as_deref(),
        Some("Most focus on Friday, 6 h; none on Thursday.")
    );
    assert_eq!(
        items(&chart),
        [
            "Mon: 2 h",
            "Tue: 5 h",
            "Wed: 3.5 h",
            "Thu: 0 h",
            "Fri: 6 h",
            "Sat: 1 h",
            "Sun: 4 h"
        ]
    );
}

#[test]
fn a_dashboard_tile_lays_out_for_its_size() {
    let stage = open!(DashboardStage);
    let tile_height = || find(&stage.component, "Tasks done").size().height;
    let full = tile_height();
    assert_eq!(count(&stage.component, "November 2026"), 1);

    stage.render(State::Default, SMALL_TILE, 1.0).unwrap();
    let compact = tile_height();
    assert!(
        compact < full * 0.7,
        "the number moves beside the label: {compact} against {full}"
    );
    assert_eq!(
        count(&stage.component, "November 2026"),
        0,
        "a short tile drops the month"
    );
}

#[test]
fn form_actions_stack_full_width_with_save_first_when_labels_do_not_fit() {
    let stage = open!(FormActionsStage);
    let place = |label| {
        let button = find(&stage.component, label);
        (button.absolute_position(), button.size())
    };

    let (save, _) = place("Save");
    let (cancel, _) = place("Cancel");
    assert_eq!(save.y, cancel.y, "short labels sit side by side");

    stage.render(State::Default, PHONE, 1.0).unwrap();
    let (save, save_size) = place("Speichern");
    let (cancel, cancel_size) = place("Abbrechen");
    let (delete, delete_size) = place("Endgültig löschen");
    assert!(
        save.y < cancel.y && cancel.y < delete.y,
        "save, cancel, delete"
    );
    assert_eq!((save.x, cancel.x, delete.x), (save.x, save.x, save.x));
    assert_eq!(cancel_size.width, save_size.width);
    assert_eq!(delete_size.width, save_size.width);
    assert!(save_size.width > PHONE.width as f32 / 2.0, "full width");
}

type Drops = Rc<RefCell<Vec<(String, String, i32)>>>;

/// Records every `KitDrag.dropped` as (item id, target, index).
fn record_drops(stage: &Live<DragStage>) -> Drops {
    let drops = Drops::default();
    let log = drops.clone();
    stage
        .component
        .global::<KitDrag>()
        .on_dropped(move |item, target, index| {
            log.borrow_mut()
                .push((item.id.into(), target.into(), index));
        });
    drops
}

/// Drags the element labelled `from` by the pointer and lets go at (x, y).
fn drag_to(stage: &Live<DragStage>, from: &str, x: f32, y: f32) {
    let window = stage.component.window();
    let moved = |position| WindowEvent::PointerMoved { position };
    let (fx, fy) = centre(&find(&stage.component, from));
    pointer(window, moved, fx, fy);
    let down = |position| WindowEvent::PointerPressed {
        position,
        button: PointerEventButton::Left,
    };
    pointer(window, down, fx, fy);
    for (px, py) in [(fx, fy + 10.0), (x, y - 4.0), (x, y)] {
        pointer(window, moved, px, py);
    }
    let up = |position| WindowEvent::PointerReleased {
        position,
        button: PointerEventButton::Left,
    };
    pointer(window, up, x, y);
    stage.render(State::Default, DESKTOP, 1.0).unwrap();
}

#[test]
fn a_task_dropped_on_another_list_reports_the_list_and_the_gap() {
    let stage = open!(DragStage);
    let drops = record_drops(&stage);

    // Below the middle of "Taxes", the second and last item of Later.
    let (x, y) = centre(&find(&stage.component, "Taxes"));
    drag_to(&stage, "Launch", x, y + 8.0);
    assert_eq!(*drops.borrow(), [("t1".into(), "later".into(), 2)]);

    let (x, y) = centre(&find(&stage.component, "Friday"));
    drag_to(&stage, "Home", x, y);
    assert_eq!(drops.borrow()[1], ("t2".into(), "friday".into(), 0));
}

#[test]
fn a_zone_that_does_not_take_the_kind_refuses_the_drop() {
    let stage = open!(DragStage);
    let drops = record_drops(&stage);

    let (x, y) = centre(&find(&stage.component, "Pages"));
    drag_to(&stage, "Launch", x, y);
    assert_eq!(*drops.borrow(), []);
    assert!(
        !stage.component.global::<KitDrag>().get_active(),
        "the drag ended"
    );
}

#[test]
fn the_item_menu_moves_a_task_without_a_pointer() {
    let stage = open!(DragStage);
    let drops = record_drops(&stage);

    press(&stage, Key::Tab);
    press(&stage, Key::DownArrow);
    press(&stage, Key::Menu);
    press(&stage, Key::End);
    press(&stage, "\n");
    assert_eq!(*drops.borrow(), [("t2".into(), "friday".into(), 0)]);
}

#[test]
fn a_late_answer_to_an_older_query_does_not_replace_the_newer_one() {
    let stage = open!(PickerAsyncStage);
    let weak = stage.component.as_weak();
    let suggestions = Rc::new(Suggestions::new(move |on| weak.unwrap().set_searching(on)));
    stage.component.set_found(suggestions.model());
    let asked = Rc::new(RefCell::new(Vec::new()));
    let log = asked.clone();
    let source = suggestions.clone();
    stage.component.on_query(move |text| {
        log.borrow_mut().push((text.to_string(), source.ask()));
    });
    let names = |names: &[&str]| -> Vec<OptionItem> {
        names
            .iter()
            .map(|name| OptionItem {
                label: (*name).into(),
                ..Default::default()
            })
            .collect()
    };
    let query = |text: &str| {
        asked
            .borrow()
            .iter()
            .rev()
            .find(|(t, _)| t == text)
            .map(|(_, q)| *q)
            .unwrap_or_else(|| panic!("no query for {text:?}"))
    };

    let window = stage.component.window();
    press(&stage, Key::Tab);
    type_text(window, "a");
    stage.render(State::Default, DESKTOP, 1.0).unwrap();
    type_text(window, "da");
    stage.render(State::Default, DESKTOP, 1.0).unwrap();
    // The stage's static cells show "Ada Lovelace" too.
    let shown_before = count(&stage.component, "Ada Lovelace");

    assert!(suggestions.answer(query("ada"), names(&["Ada Lovelace"])));
    assert!(
        !suggestions.answer(query("a"), names(&["Ada Lovelace", "Alan Turing"])),
        "the answer to \"a\" came too late"
    );
    stage.render(State::Default, DESKTOP, 1.0).unwrap();
    assert!(count(&stage.component, "Ada Lovelace") > shown_before);
    assert_eq!(count(&stage.component, "Alan Turing"), 0);
    assert!(!stage.component.get_searching());
}
