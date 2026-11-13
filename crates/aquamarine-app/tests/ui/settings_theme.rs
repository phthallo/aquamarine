//! The Settings Theme tab against a fake server: a preset and an override
//! save the preferences the web client saves and change the theme on
//! screen, a web client theme file imports and exports, and renders.

use std::rc::Rc;

use aquamarine_app::{App, AppWindow, ConfirmState, ShellState, Theme, ThemeState};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, PHONE, State, Viewport};
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use serde_json::{Value, json};
use slint::platform::{Key, PointerEventButton, WindowEvent};
use slint::{Color, ComponentHandle, LogicalPosition, Model};

use crate::common::{FakeServer, TempDir, key, match_references, signed_in_with, wait_until};

/// Tall enough that the whole tab and the preset list are on screen.
const TALL: Viewport = Viewport {
    name: "tall",
    width: 1280,
    height: 2400,
};

fn draw(app: &Live<App>) {
    app.render(State::Default, TALL, 1.0).unwrap();
}

fn pick(app: &Live<App>, select: &str, option: &str) {
    let window = &app.component.window;
    get(window, select, AccessibleRole::Combobox).invoke_accessible_expand_action();
    draw(app);
    // Rows scrolled out of the list are not in the accessibility tree.
    for _ in 0..20 {
        let shown = ElementHandle::find_by_accessible_label(window, option)
            .any(|e| e.accessible_role() == Some(AccessibleRole::ListItem));
        if shown {
            break;
        }
        key(window, Key::DownArrow);
        draw(app);
    }
    get(window, option, AccessibleRole::ListItem).invoke_accessible_default_action();
    draw(app);
}

/// The tab opened on a workspace whose saved preferences are `saved`.
fn opened(name: &str, saved: Value) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let dir = TempDir::new(name);
    let server = Rc::new(FakeServer {
        pages: Some(json!([])),
        ..FakeServer::default()
    });
    *server.preferences.borrow_mut() = saved.as_object().unwrap().clone();
    let app = signed_in_with(&dir, Os::Linux, server.clone());
    app.component
        .window
        .global::<ShellState>()
        .invoke_go("settings/theme".into());
    draw(&app);
    (dir, server, app)
}

fn get(window: &AppWindow, label: &str, role: AccessibleRole) -> ElementHandle {
    ElementHandle::find_by_accessible_label(window, label)
        .find(|e| e.accessible_role() == Some(role) && e.size().height > 0.0)
        .unwrap_or_else(|| panic!("no {role:?} {label:?}"))
}

fn press(app: &Live<App>, label: &str) {
    get(&app.component.window, label, AccessibleRole::Button).invoke_accessible_default_action();
    draw(app);
}

/// The dialog's Import, beside the tab's own Import.
fn import_pasted(window: &AppWindow) {
    ElementHandle::find_by_accessible_label(window, "Import")
        .find(|e| e.accessible_description().as_deref() == Some("Import the pasted theme"))
        .expect("no Import in the dialog")
        .invoke_accessible_default_action();
}

/// The preferences sent in each `PATCH /me`.
fn sent(server: &FakeServer) -> Vec<Value> {
    server
        .log
        .borrow()
        .iter()
        .filter(|(m, p, _)| *m == Method::Patch && p == "/me")
        .map(|(_, _, body)| serde_json::from_str::<Value>(body).unwrap()["preferences"].clone())
        .collect()
}

fn wait_for_sent(server: &FakeServer, key: &str, value: Value) -> Value {
    wait_until(&format!("{key} = {value}"), || {
        sent(server).iter().any(|p| p[key] == value)
    });
    sent(server).into_iter().find(|p| p[key] == value).unwrap()
}

fn background(window: &AppWindow) -> Color {
    window.global::<Theme>().get_main().palette.bg
}

fn type_token(app: &Live<App>, label: &str, text: &str) {
    let window = &app.component.window;
    let field = get(window, label, AccessibleRole::TextInput);
    let (at, size) = (field.absolute_position(), field.size());
    let position = LogicalPosition::new(at.x + size.width / 2.0, at.y + size.height / 2.0);
    let button = PointerEventButton::Left;
    window
        .window()
        .dispatch_event(WindowEvent::PointerPressed { position, button });
    window
        .window()
        .dispatch_event(WindowEvent::PointerReleased { position, button });
    field.set_accessible_value(text);
    key(window, Key::Return);
    draw(app);
}

#[test]
fn a_preset_and_an_override_save_what_the_web_client_saves() {
    let (_dir, server, app) = opened("settings-theme-preset", json!({ "theme": "light" }));
    let window = &app.component.window;

    pick(&app, "Preset", "Paper");
    // The Paper preset of clients/app/src/theme.ts, as presetPrefs saves it.
    let paper = json!({
        "bg": "#f7f1e5", "surface": "#efe6d4", "surface-2": "#e6dbc5", "line": "#d8cbb0",
        "ink": "#2b2418", "ink-2": "#6b5f4a", "accent": "#9a4f1f", "accent-ink": "#f7f1e5",
        "radius": "8px",
    });
    let saved = wait_for_sent(&server, "theme_tokens", json!({ "light": paper }));
    assert_eq!(saved["theme"], "light");
    assert_eq!(saved["accent"], "blue");
    assert_eq!(saved["theme_style"], "");
    wait_until("the Paper background", || {
        draw(&app);
        background(window) == Color::from_rgb_u8(0xf7, 0xf1, 0xe5)
    });

    type_token(&app, "Background", "#102030");
    let mut edited = paper.clone();
    edited["bg"] = json!("#102030");
    wait_for_sent(&server, "theme_tokens", json!({ "light": edited }));
    wait_until("the edited background", || {
        draw(&app);
        background(window) == Color::from_rgb_u8(0x10, 0x20, 0x30)
    });

    let count = sent(&server).len();
    type_token(&app, "Corner radius", "huge");
    aquamarine_kit_render::run_pending().unwrap();
    assert_eq!(sent(&server).len(), count, "an invalid radius was sent");
    let row = window.global::<ThemeState>().get_tokens();
    assert_eq!(row.row_data(8).unwrap().error, "Use a length such as 8px");

    press(&app, "Reset Background");
    let mut reset = paper.clone();
    reset.as_object_mut().unwrap().remove("bg");
    wait_for_sent(&server, "theme_tokens", json!({ "light": reset }));
}

/// A file as the web client's exportTheme writes it, with custom CSS.
const WEB_FILE: &str = r##"{
  "format": "aquamarine-theme",
  "version": 1,
  "name": "Night shift",
  "look": {
    "theme": "dark",
    "accent": "green",
    "font": "serif",
    "density": "compact",
    "panels": "rounded"
  },
  "tokens": {
    "dark": {
      "bg": "#101418",
      "radius": "4px"
    }
  },
  "css": ".sidebar { opacity: 0.9; }",
  "style": ""
}
"##;

#[test]
fn a_web_client_theme_file_imports_after_asking_and_exports_again() {
    let (_dir, server, app) = opened("settings-theme-import", json!({}));
    let window = &app.component.window;
    let state = window.global::<ThemeState>();

    press(&app, "Import");
    get(window, "Theme file", AccessibleRole::TextInput).set_accessible_value("{ not json");
    import_pasted(window);
    draw(&app);
    assert_eq!(state.get_file_error(), "That text is not JSON");

    let asked = window.global::<ConfirmState>().get_asked();
    get(window, "Theme file", AccessibleRole::TextInput).set_accessible_value(WEB_FILE);
    import_pasted(window);
    let confirm = window.global::<ConfirmState>();
    wait_until("the question", || confirm.get_asked() != asked);
    assert_eq!(
        confirm.get_title(),
        "Import \"Night shift\" with its custom CSS?"
    );
    confirm.invoke_answered(true);

    let snapshot = json!({
        "look": {
            "theme": "dark", "accent": "green", "font": "serif",
            "density": "compact", "panels": "rounded",
        },
        "tokens": { "dark": { "bg": "#101418", "radius": "4px" } },
        "css": ".sidebar { opacity: 0.9; }",
        "style": "",
    });
    let saved = wait_for_sent(&server, "themes", json!({ "Night shift": snapshot }));
    assert_eq!(saved["theme"], "dark");
    assert_eq!(saved["accent"], "green");
    assert_eq!(saved["font"], "serif");
    assert_eq!(saved["theme_tokens"], snapshot["tokens"]);
    assert_eq!(saved["custom_css"], ".sidebar { opacity: 0.9; }");

    wait_until("the saved theme", || {
        draw(&app);
        state.get_saved().row_count() == 1
    });
    state.invoke_export(0);
    draw(&app);
    let exported = state.get_file_text();
    assert!(exported.ends_with("}\n"));
    assert_eq!(
        serde_json::from_str::<Value>(&exported).unwrap(),
        serde_json::from_str::<Value>(WEB_FILE).unwrap()
    );
    assert_eq!(
        state.get_file_hint(),
        "Copy this text into a file named Night shift.theme.json."
    );
}

#[test]
fn custom_css_carries_over_once_and_the_tab_lists_what_did_not() {
    let dir = TempDir::new("settings-theme-carry");
    let server = Rc::new(FakeServer {
        pages: Some(json!([])),
        ..FakeServer::default()
    });
    let css = ":root { --accent: #e11d48; font-family: Georgia, serif; }\n\
               [data-theme=dark] { --bg: #0b0b0b; }\n\
               .sidebar { opacity: 0.9; }";
    // Set on another device since: the automatic run only fills gaps.
    *server.preferences.borrow_mut() = json!({
        "theme": "light",
        "font": "mono",
        "theme_tokens": { "dark": { "bg": "#222222" } },
        "custom_css": css,
    })
    .as_object()
    .unwrap()
    .clone();
    let app = signed_in_with(&dir, Os::Linux, server.clone());
    let window = &app.component.window;

    let saved = wait_for_sent(
        &server,
        "theme_tokens",
        json!({
            "light": { "accent": "#e11d48" },
            "dark": { "accent": "#e11d48", "bg": "#222222" },
        }),
    );
    assert!(saved.get("font").is_none(), "the set font was overwritten");
    assert!(saved.get("custom_css").is_none(), "the CSS was rewritten");
    let shell = window.global::<ShellState>();
    assert!(shell.get_css_skipped());
    assert_eq!(
        shell.get_css_carried(),
        "2 rules of your custom CSS did not carry over. \
         The colours, radius and font it set are now theme settings. \
         Your CSS is kept as it was."
    );

    shell.invoke_go("settings/theme".into());
    draw(&app);
    assert_eq!(shell.get_css_carried(), "");
    let state = window.global::<ThemeState>();
    // "Use them" still offers to overwrite the dark background and font.
    assert!(state.get_carry());
    let skipped: Vec<String> = state.get_skipped().iter().map(|r| r.text.into()).collect();
    assert_eq!(
        skipped,
        [
            ":root { font-family: Georgia, serif }",
            ".sidebar { opacity: 0.9; }",
        ]
    );
}

/// The tab with an override and a saved theme, at desktop and phone sizes.
#[test]
fn renders_match_the_references() {
    let (_dir, _server, app) = opened(
        "settings-theme-render",
        json!({
            "theme": "light",
            "theme_tokens": { "light": { "accent": "#9a4f1f" } },
            "themes": {
                "Reading": {
                    "look": { "theme": "light", "accent": "amber", "font": "serif",
                              "density": "comfortable", "panels": "flush" },
                    "tokens": {}, "css": "", "style": "",
                },
            },
        }),
    );
    wait_until("the saved theme", || {
        draw(&app);
        app.component
            .window
            .global::<ThemeState>()
            .get_saved()
            .row_count()
            == 1
    });
    let shots = [
        (
            "settings-theme-desktop",
            app.render(State::Default, DESKTOP, 1.0).unwrap(),
        ),
        (
            "settings-theme-phone",
            app.render(State::Default, PHONE, 1.0).unwrap(),
        ),
    ];
    match_references("settings-theme-references", &shots);
}
