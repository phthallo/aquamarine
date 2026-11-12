//! Chords that belong to text fields, input methods, focus movement or the
//! operating system.

use std::fmt;

use super::chord::{Chord, Key, Os};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Reserved {
    /// Caret movement, selection, deletion, clipboard and undo in a text
    /// field.
    TextEditing,
    /// Switching or toggling an input method.
    InputMethod,
    /// Tab and Shift+Tab move keyboard focus.
    FocusMovement,
    /// The operating system takes the chord before the app sees it.
    System,
    /// An app shortcut available everywhere.
    App { action: String },
}

impl fmt::Display for Reserved {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Reserved::TextEditing => f.write_str("text editing"),
            Reserved::InputMethod => f.write_str("input method switching"),
            Reserved::FocusMovement => f.write_str("moving keyboard focus"),
            Reserved::System => f.write_str("the operating system"),
            Reserved::App { action } => write!(f, "the app's {action:?}"),
        }
    }
}

fn caret(key: Key) -> bool {
    matches!(
        key,
        Key::Up
            | Key::Down
            | Key::Left
            | Key::Right
            | Key::Home
            | Key::End
            | Key::PageUp
            | Key::PageDown
            | Key::Backspace
            | Key::Delete
    )
}

fn letter_in(key: Key, letters: &str) -> bool {
    matches!(key, Key::Char(c) if letters.contains(c))
}

/// Chords a text field handles itself.
pub fn text_editing(chord: Chord, os: Os) -> bool {
    let Chord { mods: m, key } = chord;
    match os {
        Os::Mac => {
            // Option moves by word and Command by line or document, each
            // with Shift to select.
            (caret(key) && !m.ctrl)
                || (m.meta && !m.ctrl && !m.alt && letter_in(key, "acvxz"))
                // Emacs keys in every Cocoa text field.
                || (m.ctrl && !m.meta && !m.alt && !m.shift && letter_in(key, "abdefhknp"))
        }
        Os::Windows | Os::Linux => {
            (caret(key) && !m.alt && !m.meta)
                || (m.ctrl && !m.alt && !m.meta && letter_in(key, "acvxyz"))
                || (key == Key::Insert && !m.alt && !m.meta && m.ctrl != m.shift)
        }
    }
}

fn space(chord: Chord, ctrl: bool, alt: bool, shift: bool, meta: bool) -> bool {
    let m = chord.mods;
    chord.key == Key::Space && (m.ctrl, m.alt, m.shift, m.meta) == (ctrl, alt, shift, meta)
}

/// Default input method and keyboard layout switching chords.
pub fn input_method(chord: Chord, os: Os) -> bool {
    match os {
        Os::Mac => {
            space(chord, true, false, false, false) || space(chord, true, true, false, false)
        }
        Os::Windows => {
            space(chord, true, false, false, false)
                || space(chord, false, false, true, false)
                || space(chord, false, false, false, true)
                || (chord.key == Key::Char('`')
                    && (chord.mods.ctrl, chord.mods.alt, chord.mods.meta) == (false, true, false))
        }
        Os::Linux => {
            space(chord, true, false, false, false)
                || space(chord, false, false, true, false)
                || space(chord, false, false, false, true)
        }
    }
}

pub fn focus_movement(chord: Chord) -> bool {
    let m = chord.mods;
    chord.key == Key::Tab && !m.ctrl && !m.alt && !m.meta
}

/// Chords the operating system or window manager takes.
pub fn system(chord: Chord, os: Os) -> bool {
    let m = chord.mods;
    let only = |ctrl: bool, alt: bool, meta: bool| m.ctrl == ctrl && m.alt == alt && m.meta == meta;
    match os {
        Os::Mac => {
            (only(false, false, true) && chord.key == Key::Tab)
                || (only(false, false, true) && !m.shift && chord.key == Key::Space)
                || (only(false, false, true) && !m.shift && letter_in(chord.key, "hq"))
        }
        Os::Windows => {
            (only(false, true, false) && chord.key == Key::Tab)
                || (only(false, true, false) && !m.shift && chord.key == Key::F(4))
                || (only(false, false, true) && !m.shift && letter_in(chord.key, "dl"))
        }
        Os::Linux => {
            (only(false, true, false) && chord.key == Key::Tab)
                || (only(false, true, false) && !m.shift && chord.key == Key::F(4))
        }
    }
}

/// What a chord is reserved for regardless of who binds it.
pub fn for_everyone(chord: Chord, os: Os) -> Option<Reserved> {
    system(chord, os).then_some(Reserved::System)
}

/// What a chord is reserved for when an extension binds it, apart from the
/// app's own global shortcuts.
pub fn for_extensions(chord: Chord, os: Os) -> Option<Reserved> {
    if text_editing(chord, os) {
        Some(Reserved::TextEditing)
    } else if input_method(chord, os) {
        Some(Reserved::InputMethod)
    } else if focus_movement(chord) {
        Some(Reserved::FocusMovement)
    } else {
        None
    }
}

/// Whether a press inside a text field may reach shortcuts outside it.
/// Typing, caret keys, clipboard, undo and input method keys stay in the
/// field; command chords, Escape, Tab and function keys leave it.
pub fn leaves_text_field(chord: Chord, os: Os) -> bool {
    if text_editing(chord, os) || input_method(chord, os) {
        return false;
    }
    let m = chord.mods;
    // Option with a key types a character on macOS.
    let command = m.ctrl || m.meta || (m.alt && os != Os::Mac);
    command || matches!(chord.key, Key::Escape | Key::Tab | Key::F(_))
}
