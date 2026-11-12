//! The app's own shortcuts. `docs/rewrite/shortcuts.md` lists where each
//! one comes from in the web client.

use super::ScopeKind;
use super::chord::{Chord, Os, Shortcut};

/// One app action and its chords. Screens and components bind it with
/// `Registry::bind_default` on a scope whose kind and name match.
#[derive(Clone, Copy, Debug)]
pub struct DefaultBinding {
    pub action: &'static str,
    pub label: &'static str,
    pub kind: ScopeKind,
    /// `app` for the global scope, else the screen or component name.
    pub context: &'static str,
    keys: &'static [PerOs],
    /// The binding takes its chords from enclosing scopes while focus is
    /// inside it.
    pub shadows: bool,
}

impl DefaultBinding {
    pub fn shortcuts(&self) -> impl Iterator<Item = Shortcut> + '_ {
        self.keys.iter().map(|(mac, windows, linux)| {
            Shortcut::per_os(mac, windows, linux).expect("default shortcuts are valid")
        })
    }
}

/// A chord as (macOS, Windows, Linux).
type PerOs = (&'static str, &'static str, &'static str);

const fn bind(
    kind: ScopeKind,
    context: &'static str,
    action: &'static str,
    label: &'static str,
    keys: &'static [PerOs],
) -> DefaultBinding {
    DefaultBinding {
        action,
        label,
        kind,
        context,
        keys,
        shadows: false,
    }
}

const fn shadowing(binding: DefaultBinding) -> DefaultBinding {
    DefaultBinding {
        shadows: true,
        ..binding
    }
}

const fn all(chord: &'static str) -> PerOs {
    (chord, chord, chord)
}

use ScopeKind::{Component, Global, Screen, TextInput};

pub const DEFAULTS: &[DefaultBinding] = &[
    // Shell and workspace.
    bind(
        Global,
        "app",
        "palette.open",
        "Open palette",
        &[("Primary+K", "Alt+K", "Alt+K")],
    ),
    bind(Global, "app", "ai.ask", "Ask AI", &[all("Primary+J")]),
    bind(
        Global,
        "app",
        "ai.ask-selection",
        "Ask AI about the selection",
        &[all("Primary+Shift+J")],
    ),
    bind(
        Global,
        "app",
        "capture.open",
        "Capture",
        &[all("Primary+N")],
    ),
    bind(Global, "app", "sync.now", "Sync now", &[all("Primary+R")]),
    bind(
        Global,
        "app",
        "go.today",
        "Go to Today",
        &[all("Primary+1")],
    ),
    bind(
        Global,
        "app",
        "go.tasks",
        "Go to Tasks",
        &[all("Primary+2")],
    ),
    bind(
        Global,
        "app",
        "go.calendar",
        "Go to Calendar",
        &[all("Primary+3")],
    ),
    bind(
        Global,
        "app",
        "go.routines",
        "Go to Routines",
        &[all("Primary+4")],
    ),
    bind(
        Global,
        "app",
        "go.pages",
        "Go to Pages",
        &[all("Primary+5")],
    ),
    bind(Global, "app", "tab.new", "New tab", &[all("Primary+T")]),
    bind(Global, "app", "tab.close", "Close tab", &[all("Primary+W")]),
    // Command+Tab is the macOS app switcher, so tabs cycle with Control.
    bind(Global, "app", "tab.next", "Next tab", &[all("Ctrl+Tab")]),
    bind(
        Global,
        "app",
        "tab.previous",
        "Previous tab",
        &[all("Ctrl+Shift+Tab")],
    ),
    // Pages.
    bind(
        Screen,
        "pages",
        "pages.next-mode",
        "Next view mode",
        &[all("Primary+E")],
    ),
    bind(Screen, "pages", "pages.save", "Save", &[all("Primary+S")]),
    // Focus, before a session starts.
    bind(
        Screen,
        "focus",
        "focus.start-1",
        "Start up-next task 1",
        &[all("1")],
    ),
    bind(
        Screen,
        "focus",
        "focus.start-2",
        "Start up-next task 2",
        &[all("2")],
    ),
    bind(
        Screen,
        "focus",
        "focus.start-3",
        "Start up-next task 3",
        &[all("3")],
    ),
    bind(
        Screen,
        "focus",
        "focus.start-4",
        "Start up-next task 4",
        &[all("4")],
    ),
    bind(
        Screen,
        "focus",
        "focus.start-5",
        "Start up-next task 5",
        &[all("5")],
    ),
    bind(
        Screen,
        "focus",
        "focus.start-6",
        "Start up-next task 6",
        &[all("6")],
    ),
    bind(
        Screen,
        "focus",
        "focus.start-7",
        "Start up-next task 7",
        &[all("7")],
    ),
    bind(
        Screen,
        "focus",
        "focus.start-8",
        "Start up-next task 8",
        &[all("8")],
    ),
    bind(
        Screen,
        "focus",
        "focus.start-9",
        "Start up-next task 9",
        &[all("9")],
    ),
    bind(Screen, "focus", "focus.start", "Start focus", &[all("S")]),
    bind(Screen, "focus", "focus.pick", "Pick a task", &[all("P")]),
    // Focus, during a session.
    bind(
        Screen,
        "focus",
        "focus.finish-now",
        "Finish now",
        &[all("Primary+E")],
    ),
    bind(
        Screen,
        "focus",
        "focus.add-subtask",
        "Add subtask",
        &[all("Primary+S")],
    ),
    bind(Screen, "focus", "focus.finish", "Finish", &[all("E")]),
    bind(
        Screen,
        "focus",
        "focus.extend",
        "Extend",
        &[all("Plus"), all("=")],
    ),
    bind(Screen, "focus", "focus.shorten", "Shorten", &[all("-")]),
    bind(
        Screen,
        "focus",
        "focus.auto-extend",
        "Auto-extend",
        &[all("A")],
    ),
    bind(Screen, "focus", "focus.actions", "Actions", &[all("/")]),
    bind(Screen, "focus", "focus.pause", "Pause", &[all("Space")]),
    bind(
        Screen,
        "focus",
        "focus.edit-task",
        "Edit task",
        &[all("Enter")],
    ),
    // Lists of rows.
    bind(
        Component,
        "list",
        "list.next",
        "Next row",
        &[all("Down"), all("J")],
    ),
    bind(
        Component,
        "list",
        "list.previous",
        "Previous row",
        &[all("Up"), all("K")],
    ),
    bind(Component, "list", "list.first", "First row", &[all("Home")]),
    bind(Component, "list", "list.last", "Last row", &[all("End")]),
    shadowing(bind(
        Component,
        "list",
        "list.open",
        "Open row",
        &[all("Enter")],
    )),
    shadowing(bind(
        Component,
        "list",
        "list.check",
        "Check off task",
        &[all("Space"), all("X")],
    )),
    bind(
        Component,
        "list",
        "list.start-focus",
        "Start focus on task",
        &[all("F")],
    ),
    bind(
        Component,
        "list",
        "list.leave",
        "Leave list",
        &[all("Escape")],
    ),
    // Other components.
    bind(
        Component,
        "drawer",
        "drawer.close",
        "Close sidebar",
        &[all("Escape")],
    ),
    bind(Component, "menu", "menu.next", "Next item", &[all("Down")]),
    bind(
        Component,
        "menu",
        "menu.previous",
        "Previous item",
        &[all("Up")],
    ),
    bind(
        Component,
        "menu",
        "menu.first",
        "First item",
        &[all("Home")],
    ),
    bind(Component, "menu", "menu.last", "Last item", &[all("End")]),
    shadowing(bind(
        Component,
        "menu",
        "menu.choose",
        "Choose item",
        &[all("Enter"), all("Space")],
    )),
    bind(
        Component,
        "menu",
        "menu.close",
        "Close menu",
        &[all("Escape")],
    ),
    bind(
        Component,
        "dialog",
        "dialog.close",
        "Close dialog",
        &[all("Escape")],
    ),
    bind(
        Component,
        "popover",
        "popover.close",
        "Close popover",
        &[all("Escape")],
    ),
    bind(
        Component,
        "dropdown",
        "dropdown.open",
        "Open list",
        &[all("Down"), all("Up")],
    ),
    bind(
        Component,
        "tabs",
        "tabs.next",
        "Next tab",
        &[all("Down"), all("Right")],
    ),
    bind(
        Component,
        "tabs",
        "tabs.previous",
        "Previous tab",
        &[all("Up"), all("Left")],
    ),
    bind(
        Component,
        "workspace-tab",
        "workspace-tab.close",
        "Close tab",
        &[all("Delete")],
    ),
    bind(
        Component,
        "widget-tab",
        "widget-tab.remove",
        "Remove widget",
        &[all("Delete")],
    ),
    bind(
        Component,
        "widget-tab",
        "widget-tab.previous",
        "Previous widget",
        &[all("Left"), all("Up")],
    ),
    bind(
        Component,
        "widget-tab",
        "widget-tab.next",
        "Next widget",
        &[all("Right"), all("Down")],
    ),
    bind(
        Component,
        "widget-tab",
        "widget-tab.dock-left",
        "Dock left",
        &[all("Shift+Left")],
    ),
    bind(
        Component,
        "widget-tab",
        "widget-tab.dock-right",
        "Dock right",
        &[all("Shift+Right")],
    ),
    bind(
        Component,
        "widget-tab",
        "widget-tab.dock-top",
        "Dock top",
        &[all("Shift+Up")],
    ),
    bind(
        Component,
        "widget-tab",
        "widget-tab.dock-bottom",
        "Dock bottom",
        &[all("Shift+Down")],
    ),
    bind(
        Component,
        "resizer",
        "resizer.shrink",
        "Shrink",
        &[all("Left"), all("Up")],
    ),
    bind(
        Component,
        "resizer",
        "resizer.grow",
        "Grow",
        &[all("Right"), all("Down")],
    ),
    bind(
        Component,
        "swatches",
        "swatches.previous",
        "Previous colour",
        &[all("Left"), all("Up")],
    ),
    bind(
        Component,
        "swatches",
        "swatches.next",
        "Next colour",
        &[all("Right"), all("Down")],
    ),
    bind(Component, "tree-row", "tree.rename", "Rename", &[all("F2")]),
    shadowing(bind(
        Component,
        "tree-row",
        "tree.toggle",
        "Expand or collapse",
        &[all("Enter")],
    )),
    bind(
        Component,
        "form",
        "form.save",
        "Save",
        &[all("Primary+Enter")],
    ),
    bind(
        Component,
        "drag",
        "drag.cancel",
        "Cancel drag",
        &[all("Escape")],
    ),
    bind(
        Component,
        "sortable",
        "sortable.move-up",
        "Move up",
        &[all("Alt+Up")],
    ),
    bind(
        Component,
        "sortable",
        "sortable.move-down",
        "Move down",
        &[all("Alt+Down")],
    ),
    // Text fields that extend their own keys.
    shadowing(bind(
        TextInput,
        "picker",
        "picker.next",
        "Next suggestion",
        &[all("Down")],
    )),
    shadowing(bind(
        TextInput,
        "picker",
        "picker.previous",
        "Previous suggestion",
        &[all("Up")],
    )),
    shadowing(bind(
        TextInput,
        "picker",
        "picker.choose",
        "Choose suggestion",
        &[all("Enter"), all("Tab")],
    )),
    shadowing(bind(
        TextInput,
        "picker",
        "picker.close",
        "Close suggestions",
        &[all("Escape")],
    )),
    shadowing(bind(
        TextInput,
        "picker",
        "picker.remove-last",
        "Remove last choice",
        &[all("Backspace")],
    )),
    shadowing(bind(
        TextInput,
        "field",
        "field.submit",
        "Submit",
        &[all("Enter")],
    )),
    shadowing(bind(
        TextInput,
        "field",
        "field.cancel",
        "Cancel",
        &[all("Escape")],
    )),
    shadowing(bind(
        TextInput,
        "multiline",
        "multiline.submit",
        "Send",
        &[all("Enter")],
    )),
    bind(
        TextInput,
        "editor",
        "editor.bold",
        "Bold",
        &[all("Primary+B")],
    ),
    bind(
        TextInput,
        "editor",
        "editor.italic",
        "Italic",
        &[all("Primary+I")],
    ),
    bind(
        TextInput,
        "editor",
        "editor.strike",
        "Strikethrough",
        &[all("Primary+Shift+X")],
    ),
    bind(
        TextInput,
        "editor",
        "editor.code",
        "Code",
        &[all("Primary+`")],
    ),
    // Windows reports AltGr as Ctrl+Alt, and AltGr+digit types a character
    // on many layouts, so Windows leaves out the Ctrl.
    bind(
        TextInput,
        "editor",
        "editor.paragraph",
        "Paragraph",
        &[("Primary+Alt+0", "Alt+0", "Primary+Alt+0")],
    ),
    bind(
        TextInput,
        "editor",
        "editor.heading-1",
        "Heading 1",
        &[("Primary+Alt+1", "Alt+1", "Primary+Alt+1")],
    ),
    bind(
        TextInput,
        "editor",
        "editor.heading-2",
        "Heading 2",
        &[("Primary+Alt+2", "Alt+2", "Primary+Alt+2")],
    ),
    bind(
        TextInput,
        "editor",
        "editor.heading-3",
        "Heading 3",
        &[("Primary+Alt+3", "Alt+3", "Primary+Alt+3")],
    ),
    // On macOS this is the palette's Command+K; in the editor it adds a link.
    shadowing(bind(
        TextInput,
        "editor",
        "editor.link",
        "Add link",
        &[all("Primary+K")],
    )),
    // Primary+E is taken by Pages and Focus, and Ctrl+Shift+E is the IBus
    // emoji picker on Linux.
    bind(
        TextInput,
        "editor",
        "editor.toggle-source",
        "Source mode",
        &[all("Primary+Shift+M")],
    ),
];

pub fn find(action: &str) -> Option<&'static DefaultBinding> {
    DEFAULTS.iter().find(|d| d.action == action)
}

/// The global app action bound to `chord` on `os`, which extensions may
/// never take, whether or not it is bound right now.
pub fn global_action(chord: Chord, os: Os) -> Option<&'static str> {
    DEFAULTS
        .iter()
        .filter(|d| d.kind == Global)
        .find(|d| d.shortcuts().any(|s| s.resolve(os) == chord))
        .map(|d| d.action)
}
