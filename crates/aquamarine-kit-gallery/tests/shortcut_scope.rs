use std::cell::Cell;
use std::rc::Rc;

use aquamarine_kit::shortcuts::{KeyEvent, Os, Registry, ScopeId, ScopeKind, SlintModifiers};
use slint::ComponentHandle as _;
use slint::platform::{Key, WindowEvent};

slint::slint! {
    #[edition = "1.19"]
    import { ShortcutScope, KitShortcuts } from "../../aquamarine-kit/ui/shortcuts.slint";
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

    let live = aquamarine_kit_gallery::render::live(|| {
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
