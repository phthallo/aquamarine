use std::cell::Cell;
use std::rc::Rc;

use aquamarine_kit::shortcuts::{
    BindError, Binding, BindingHandle, Conflict, DEFAULTS, KeyEvent, Os, Owner, Registry, Reserved,
    ScopeHandle, ScopeId, ScopeKind, Shortcut, SlintModifiers,
};
use slint::ComponentHandle as _;
use slint::platform::{Key, WindowEvent};

fn shortcut(text: &str) -> Shortcut {
    Shortcut::parse(text).unwrap()
}

fn app(action: &str, keys: &str) -> Binding {
    Binding::new(Owner::App("test".into()), action, action, shortcut(keys))
}

fn extension(action: &str, keys: &str) -> Binding {
    Binding::new(
        Owner::Extension("recipes".into()),
        action,
        action,
        shortcut(keys),
    )
}

/// A press as Slint reports it: `control` is Command on macOS.
fn slint_press(text: &str, mods: SlintModifiers, os: Os) -> KeyEvent {
    KeyEvent::from_slint(text, mods, false, os).unwrap()
}

fn plain(text: &str, os: Os) -> KeyEvent {
    slint_press(text, SlintModifiers::default(), os)
}

/// Slint's `control`: Control, or Command on macOS.
fn control(text: &str, os: Os) -> KeyEvent {
    slint_press(
        text,
        SlintModifiers {
            control: true,
            ..SlintModifiers::default()
        },
        os,
    )
}

fn action(registry: &Registry, event: &KeyEvent, focus: ScopeId) -> Option<String> {
    registry.dispatch(event, focus).map(|m| m.action)
}

#[test]
fn same_scope_conflict_names_both_owners() {
    let registry = Registry::new(Os::Linux);
    let screen = registry
        .scope(ScopeId::GLOBAL, ScopeKind::Screen, "recipes")
        .unwrap();
    let _first = registry
        .bind(screen.id(), app("save", "Primary+G"), || {})
        .unwrap();

    let err = registry
        .bind(screen.id(), extension("search", "Ctrl+G"), || {})
        .err()
        .unwrap();
    assert_eq!(
        err,
        BindError::Conflict(Box::new(Conflict {
            chord: "Ctrl+G".into(),
            action: "search".into(),
            owner: Owner::Extension("recipes".into()),
            bound_action: "save".into(),
            bound_owner: Owner::App("test".into()),
        }))
    );
    let message = err.to_string();
    assert!(
        message.contains("extension \"recipes\"") && message.contains("app (test)"),
        "{message}"
    );
}

#[test]
fn enclosing_scopes_conflict_in_both_orders_and_sibling_screens_do_not() {
    let registry = Registry::new(Os::Linux);
    let pages = registry
        .scope(ScopeId::GLOBAL, ScopeKind::Screen, "pages")
        .unwrap();
    let focus = registry
        .scope(ScopeId::GLOBAL, ScopeKind::Screen, "focus")
        .unwrap();
    let list = registry
        .scope(focus.id(), ScopeKind::Component, "list")
        .unwrap();

    let _save = registry
        .bind(pages.id(), app("pages.save", "Primary+S"), || {})
        .unwrap();
    let _subtask = registry
        .bind(focus.id(), app("focus.add-subtask", "Primary+S"), || {})
        .expect("two screens are never in one focus chain");

    // Outer first, then inner.
    let _global = registry
        .bind(ScopeId::GLOBAL, app("sync", "Primary+G"), || {})
        .unwrap();
    assert!(matches!(
        registry.bind(list.id(), app("list.go", "Primary+G"), || {}),
        Err(BindError::Conflict(c)) if c.bound_action == "sync"
    ));
    // Inner first, then outer.
    let _row = registry
        .bind(list.id(), app("list.open", "Primary+O"), || {})
        .unwrap();
    assert!(matches!(
        registry.bind(ScopeId::GLOBAL, app("open", "Primary+O"), || {}),
        Err(BindError::Conflict(c)) if c.bound_action == "list.open"
    ));
    // One binding repeating its own chord through two spellings is not a conflict.
    assert!(
        registry
            .bind(
                list.id(),
                app("list.x", "Primary+X").or(shortcut("Ctrl+X")),
                || {}
            )
            .is_ok()
    );
}

#[test]
fn innermost_shadowing_binding_wins_and_extensions_cannot_shadow() {
    let registry = Registry::new(Os::Linux);
    let screen = registry
        .scope(ScopeId::GLOBAL, ScopeKind::Screen, "focus")
        .unwrap();
    let list = registry
        .scope(screen.id(), ScopeKind::Component, "list")
        .unwrap();
    let _edit = registry
        .bind(screen.id(), app("focus.edit-task", "Enter"), || {})
        .unwrap();
    let _open = registry
        .bind(list.id(), app("list.open", "Enter").shadowing(), || {})
        .unwrap();

    let enter = plain("\n", Os::Linux);
    assert_eq!(
        action(&registry, &enter, list.id()).as_deref(),
        Some("list.open")
    );
    assert_eq!(
        action(&registry, &enter, screen.id()).as_deref(),
        Some("focus.edit-task")
    );

    let ext = registry
        .scope(screen.id(), ScopeKind::Component, "ext")
        .unwrap();
    assert!(matches!(
        registry.bind(ext.id(), extension("open", "Enter").shadowing(), || {}),
        Err(BindError::Conflict(_))
    ));
}

#[test]
fn extensions_cannot_take_text_editing_input_method_focus_or_app_chords() {
    let reserved = |os: Os, keys: &str| {
        let registry = Registry::new(os);
        let view = registry
            .scope(ScopeId::GLOBAL, ScopeKind::Screen, "ext")
            .unwrap();
        match registry.bind(view.id(), extension("x", keys), || {}) {
            Err(BindError::Reserved { reserved, .. }) => Some(reserved),
            Ok(_) => None,
            Err(other) => panic!("{other}"),
        }
    };
    let app_action = |action: &str| {
        Some(Reserved::App {
            action: action.into(),
        })
    };

    for os in Os::ALL {
        for keys in [
            "Primary+C",
            "Primary+V",
            "Primary+X",
            "Primary+Z",
            "Primary+Shift+Z",
            "Primary+A",
            "Left",
            "Shift+End",
            "Backspace",
        ] {
            assert_eq!(
                reserved(os, keys),
                Some(Reserved::TextEditing),
                "{os:?} {keys}"
            );
        }
        assert_eq!(
            reserved(os, "Ctrl+Space"),
            Some(Reserved::InputMethod),
            "{os:?}"
        );
        assert_eq!(
            reserved(os, "Shift+Tab"),
            Some(Reserved::FocusMovement),
            "{os:?}"
        );
        // Reserved for the app's global shortcuts even though none is bound.
        assert_eq!(
            reserved(os, "Primary+N"),
            app_action("capture.open"),
            "{os:?}"
        );
        assert_eq!(reserved(os, "Primary+Shift+G"), None, "{os:?}");
    }
    assert_eq!(
        reserved(Os::Linux, "Primary+Y"),
        Some(Reserved::TextEditing)
    );
    assert_eq!(reserved(Os::Mac, "Alt+Left"), Some(Reserved::TextEditing));
    assert_eq!(reserved(Os::Linux, "Alt+K"), app_action("palette.open"));
    assert_eq!(reserved(Os::Mac, "Primary+K"), app_action("palette.open"));
    assert_eq!(reserved(Os::Mac, "Alt+K"), None);
    assert_eq!(reserved(Os::Mac, "Primary+Tab"), Some(Reserved::System));

    // The app may give arrows to a component, but never a system chord.
    let registry = Registry::new(Os::Mac);
    let list = registry
        .scope(ScopeId::GLOBAL, ScopeKind::Component, "list")
        .unwrap();
    assert!(
        registry
            .bind(list.id(), app("list.next", "Down"), || {})
            .is_ok()
    );
    assert!(matches!(
        registry.bind(ScopeId::GLOBAL, app("tab.next", "Primary+Tab"), || {}),
        Err(BindError::Reserved {
            reserved: Reserved::System,
            ..
        })
    ));
}

#[test]
fn dropping_a_binding_or_its_scope_unbinds_it() {
    let registry = Registry::new(Os::Linux);
    let press = control("g", Os::Linux);

    let binding = registry
        .bind(ScopeId::GLOBAL, app("first", "Primary+G"), || {})
        .unwrap();
    assert_eq!(
        action(&registry, &press, ScopeId::GLOBAL).as_deref(),
        Some("first")
    );
    drop(binding);
    assert_eq!(action(&registry, &press, ScopeId::GLOBAL), None);
    assert!(registry.bindings().is_empty());

    let screen = registry
        .scope(ScopeId::GLOBAL, ScopeKind::Screen, "ext")
        .unwrap();
    let field = registry
        .scope(screen.id(), ScopeKind::Component, "panel")
        .unwrap();
    let field_id = field.id();
    let _inner = registry
        .bind(field_id, extension("inner", "Primary+G"), || {})
        .unwrap();
    drop(screen);
    assert_eq!(action(&registry, &press, field_id), None);
    assert!(
        registry.bindings().is_empty(),
        "bindings in nested scopes went with the screen"
    );
    // The chord is free again.
    let _second = registry
        .bind(ScopeId::GLOBAL, app("second", "Primary+G"), || {})
        .unwrap();
    drop(field);
    assert_eq!(
        action(&registry, &press, ScopeId::GLOBAL).as_deref(),
        Some("second")
    );
}

#[test]
fn primary_and_the_palette_chord_follow_the_platform() {
    let undo_redo = shortcut("Primary+Shift+Z");
    assert_eq!(undo_redo.label(Os::Mac), "⇧⌘Z");
    assert_eq!(undo_redo.label(Os::Linux), "Ctrl+Shift+Z");
    assert_eq!(undo_redo.label(Os::Windows), "Ctrl+Shift+Z");
    assert_eq!(shortcut("Meta+Alt+Up").label(Os::Windows), "Alt+Win+↑");
    assert_eq!(shortcut("Meta+Alt+Up").label(Os::Linux), "Alt+Super+↑");
    assert_eq!(
        shortcut("Ctrl+Alt+Shift+Meta+Enter").label(Os::Mac),
        "⌃⌥⇧⌘↩"
    );

    for (os, label) in [
        (Os::Mac, "⌘K"),
        (Os::Linux, "Alt+K"),
        (Os::Windows, "Alt+K"),
    ] {
        let registry = Registry::new(os);
        let _palette = registry
            .bind_default(ScopeId::GLOBAL, "palette.open", || {})
            .unwrap();
        assert_eq!(registry.label("palette.open").as_deref(), Some(label));
    }
    // Ctrl+Alt+digit is AltGr on Windows.
    for (os, label) in [
        (Os::Mac, "⌥⌘1"),
        (Os::Linux, "Ctrl+Alt+1"),
        (Os::Windows, "Alt+1"),
    ] {
        let registry = Registry::new(os);
        let editor = registry
            .scope(ScopeId::GLOBAL, ScopeKind::TextInput, "editor")
            .unwrap();
        let _h1 = registry
            .bind_default(editor.id(), "editor.heading-1", || {})
            .unwrap();
        assert_eq!(registry.label("editor.heading-1").as_deref(), Some(label));
    }

    // Slint reports Command as `control` on macOS.
    let mac = Registry::new(Os::Mac);
    let _palette = mac
        .bind_default(ScopeId::GLOBAL, "palette.open", || {})
        .unwrap();
    assert_eq!(
        action(&mac, &control("k", Os::Mac), ScopeId::GLOBAL).as_deref(),
        Some("palette.open")
    );
    let mac_ctrl_k = slint_press(
        "k",
        SlintModifiers {
            meta: true,
            ..SlintModifiers::default()
        },
        Os::Mac,
    );
    assert_eq!(action(&mac, &mac_ctrl_k, ScopeId::GLOBAL), None);

    let linux = Registry::new(Os::Linux);
    let _palette = linux
        .bind_default(ScopeId::GLOBAL, "palette.open", || {})
        .unwrap();
    let alt_k = slint_press(
        "k",
        SlintModifiers {
            alt: true,
            ..SlintModifiers::default()
        },
        Os::Linux,
    );
    assert_eq!(
        action(&linux, &alt_k, ScopeId::GLOBAL).as_deref(),
        Some("palette.open")
    );
    // The earlier palette chords are gone.
    for press in [control("k", Os::Linux), control("p", Os::Linux)] {
        assert_eq!(action(&linux, &press, ScopeId::GLOBAL), None);
    }
}

#[test]
fn text_fields_keep_typing_and_composition_from_shortcuts() {
    for os in Os::ALL {
        let registry = Registry::new(os);
        let screen = registry
            .scope(ScopeId::GLOBAL, ScopeKind::Screen, "focus")
            .unwrap();
        let list = registry
            .scope(screen.id(), ScopeKind::Component, "list")
            .unwrap();
        let field = registry
            .scope(list.id(), ScopeKind::TextInput, "field")
            .unwrap();
        let finished = Rc::new(Cell::new(0));
        let count = finished.clone();
        let _finish = registry
            .bind_default(screen.id(), "focus.finish", move || {
                count.set(count.get() + 1)
            })
            .unwrap();
        let _subtask = registry
            .bind_default(screen.id(), "focus.add-subtask", || {})
            .unwrap();
        let _next = registry
            .bind_default(list.id(), "list.next", || {})
            .unwrap();
        let _leave = registry
            .bind_default(list.id(), "list.leave", || {})
            .unwrap();
        let submitted = Rc::new(Cell::new(0));
        let count = submitted.clone();
        let _submit = registry
            .bind_default(field.id(), "field.submit", move || {
                count.set(count.get() + 1)
            })
            .unwrap();

        let e = plain("e", os);
        let shift_e = slint_press(
            "E",
            SlintModifiers {
                shift: true,
                ..SlintModifiers::default()
            },
            os,
        );
        let down = plain(&char::from(Key::DownArrow).to_string(), os);
        for typed in [&e, &shift_e, &down] {
            assert_eq!(
                action(&registry, typed, field.id()),
                None,
                "{os:?} {typed:?}"
            );
            assert!(
                registry.key_pressed(typed, field.id()),
                "the field keeps {typed:?}"
            );
        }
        assert_eq!(
            action(&registry, &e, list.id()).as_deref(),
            Some("focus.finish")
        );
        assert_eq!(
            action(&registry, &control("s", os), field.id()).as_deref(),
            Some("focus.add-subtask")
        );
        assert_eq!(
            action(&registry, &plain("\u{1b}", os), field.id()).as_deref(),
            Some("list.leave")
        );
        assert!(
            !registry.key_pressed(&plain("\t", os), field.id()),
            "Tab moves focus on"
        );

        let enter = plain("\n", os);
        let composing = KeyEvent {
            composing: true,
            ..enter
        };
        assert_eq!(registry.dispatch(&composing, field.id()), None);
        assert!(registry.key_pressed(&composing, field.id()));
        assert_eq!(submitted.get(), 0);
        assert!(registry.key_pressed(&enter, field.id()));
        assert_eq!(submitted.get(), 1);
        assert_eq!(finished.get(), 0);
    }
}

struct AllDefaults {
    registry: Registry,
    _scopes: Vec<ScopeHandle>,
    _bindings: Vec<BindingHandle>,
    errors: Vec<String>,
}

fn context_names(kind: ScopeKind) -> Vec<&'static str> {
    let mut names: Vec<&str> = DEFAULTS
        .iter()
        .filter(|d| d.kind == kind)
        .map(|d| d.context)
        .collect();
    names.sort();
    names.dedup();
    names
}

impl AllDefaults {
    fn bind_here(&mut self, id: ScopeId, kind: ScopeKind, name: &str) {
        for d in DEFAULTS
            .iter()
            .filter(|d| d.kind == kind && d.context == name)
        {
            match self.registry.bind_default(id, d.action, || {}) {
                Ok(handle) => self._bindings.push(handle),
                Err(e) => self.errors.push(e.to_string()),
            }
        }
    }

    fn scope(&mut self, parent: ScopeId, kind: ScopeKind, name: &str) -> ScopeId {
        let handle = self.registry.scope(parent, kind, name).unwrap();
        let id = handle.id();
        self._scopes.push(handle);
        self.bind_here(id, kind, name);
        id
    }

    /// Every default bound in the scope tree it can appear in: each screen
    /// inside the global scope, each component inside each screen and each
    /// text field inside each component.
    fn new(os: Os) -> AllDefaults {
        let mut all = AllDefaults {
            registry: Registry::new(os),
            _scopes: Vec::new(),
            _bindings: Vec::new(),
            errors: Vec::new(),
        };
        all.bind_here(ScopeId::GLOBAL, ScopeKind::Global, "app");
        for screen in context_names(ScopeKind::Screen) {
            let s = all.scope(ScopeId::GLOBAL, ScopeKind::Screen, screen);
            for component in context_names(ScopeKind::Component) {
                let c = all.scope(s, ScopeKind::Component, component);
                for field in context_names(ScopeKind::TextInput) {
                    all.scope(c, ScopeKind::TextInput, field);
                }
            }
        }
        all
    }
}

#[test]
fn default_bindings_have_no_conflicts_on_any_platform() {
    for os in Os::ALL {
        let all = AllDefaults::new(os);
        assert!(all.errors.is_empty(), "{os:?}:\n{}", all.errors.join("\n"));
        let registry = &all.registry;
        let global: Vec<_> = registry
            .bindings()
            .into_iter()
            .filter(|b| b.scope_kind == ScopeKind::Global)
            .collect();
        assert_eq!(
            global.len(),
            DEFAULTS
                .iter()
                .filter(|d| d.kind == ScopeKind::Global)
                .count()
        );
        for removed in ["Primary+P", "Primary+Shift+F"] {
            let chord = shortcut(removed).resolve(os);
            assert!(
                !global.iter().any(|b| b.chord == chord),
                "{os:?}: {removed} was removed"
            );
        }
    }
}

slint::slint! {
    import { ShortcutScope, KitShortcuts } from "../ui/shortcuts.slint";
    export { KitShortcuts }

    export component ShortcutHarness inherits Window {
        in property <int> screen-scope;
        in property <int> field-scope;
        out property <string> typed <=> field.text;
        width: 200px;
        height: 100px;

        ShortcutScope {
            scope: root.screen-scope;
            ShortcutScope {
                scope: root.field-scope;
                field := TextInput { }
            }
        }

        init => {
            field.focus();
        }
    }
}

#[test]
fn shortcut_scope_forwards_what_the_text_field_rejects() {
    let os = Os::current();
    let registry = Registry::new(os);
    let screen = registry
        .scope(ScopeId::GLOBAL, ScopeKind::Screen, "focus")
        .unwrap();
    let field = registry
        .scope(screen.id(), ScopeKind::TextInput, "field")
        .unwrap();
    let finished = Rc::new(Cell::new(0));
    let subtasks = Rc::new(Cell::new(0));
    let (f, s) = (finished.clone(), subtasks.clone());
    let _finish = registry
        .bind_default(screen.id(), "focus.finish", move || f.set(f.get() + 1))
        .unwrap();
    let _subtask = registry
        .bind_default(screen.id(), "focus.add-subtask", move || s.set(s.get() + 1))
        .unwrap();

    let live = aquamarine_kit::render::live(|| {
        let ui = ShortcutHarness::new()?;
        ui.show()?;
        Ok(ui)
    })
    .unwrap();
    let ui = &live.component;
    ui.set_screen_scope(screen.id().raw());
    ui.set_field_scope(field.id().raw());
    let forward = registry.clone();
    ui.global::<KitShortcuts>().on_key_pressed(move |p, scope| {
        let mods = SlintModifiers {
            control: p.control,
            alt: p.alt,
            shift: p.shift,
            meta: p.meta,
        };
        KeyEvent::from_slint(&p.text, mods, p.composing, os)
            .is_some_and(|event| forward.key_pressed(&event, ScopeId::from_raw(scope)))
    });

    let window = ui.window();
    let tap = |text: slint::SharedString| {
        window.dispatch_event(WindowEvent::KeyPressed { text: text.clone() });
        window.dispatch_event(WindowEvent::KeyReleased { text });
    };
    tap("e".into());
    assert_eq!(ui.get_typed(), "e");
    assert_eq!(
        finished.get(),
        0,
        "typing E in the field does not finish the session"
    );

    let primary: slint::SharedString = Key::Control.into();
    window.dispatch_event(WindowEvent::KeyPressed {
        text: primary.clone(),
    });
    tap("s".into());
    window.dispatch_event(WindowEvent::KeyReleased { text: primary });
    assert_eq!(subtasks.get(), 1, "Primary+S reaches the screen");
    assert_eq!(ui.get_typed(), "e");
}
