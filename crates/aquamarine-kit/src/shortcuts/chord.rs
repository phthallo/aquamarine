//! Chords: a key with modifiers, written once for every platform and
//! resolved to the physical keys of one.

use std::fmt;
use std::sync::OnceLock;

use slint::platform::Key as SlintKey;

/// The platform a chord is resolved and labelled for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Os {
    Mac,
    Windows,
    Linux,
}

impl Os {
    pub const ALL: [Os; 3] = [Os::Mac, Os::Windows, Os::Linux];

    /// The platform this build runs on. iOS and iPadOS keyboards use the
    /// macOS modifiers; Android and other systems use the Linux ones.
    pub fn current() -> Os {
        if let Some(os) = CURRENT.get() {
            *os
        } else if cfg!(target_vendor = "apple") {
            Os::Mac
        } else if cfg!(target_os = "windows") {
            Os::Windows
        } else {
            Os::Linux
        }
    }

    /// Makes `current` return `os`, for a build whose target does not name
    /// the platform: the web build reads it from the browser. Only the
    /// first call counts.
    pub fn set_current(os: Os) {
        let _ = CURRENT.set(os);
    }
}

static CURRENT: OnceLock<Os> = OnceLock::new();

/// Physical modifiers. `meta` is Command on macOS, the Windows key on
/// Windows and Super on Linux.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Modifiers {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub meta: bool,
}

impl Modifiers {
    pub fn none(self) -> bool {
        self == Modifiers::default()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Key {
    /// A key that types a character, stored in lower case.
    Char(char),
    Enter,
    Escape,
    Tab,
    Space,
    Backspace,
    Delete,
    Insert,
    Up,
    Down,
    Left,
    Right,
    Home,
    End,
    PageUp,
    PageDown,
    F(u8),
}

const NAMED: [(&str, Key); 15] = [
    ("Enter", Key::Enter),
    ("Escape", Key::Escape),
    ("Tab", Key::Tab),
    ("Space", Key::Space),
    ("Backspace", Key::Backspace),
    ("Delete", Key::Delete),
    ("Insert", Key::Insert),
    ("Up", Key::Up),
    ("Down", Key::Down),
    ("Left", Key::Left),
    ("Right", Key::Right),
    ("Home", Key::Home),
    ("End", Key::End),
    ("PageUp", Key::PageUp),
    ("PageDown", Key::PageDown),
];

const SLINT_KEYS: [(SlintKey, Key); 15] = [
    (SlintKey::Return, Key::Enter),
    (SlintKey::Escape, Key::Escape),
    (SlintKey::Tab, Key::Tab),
    (SlintKey::Space, Key::Space),
    (SlintKey::Backspace, Key::Backspace),
    (SlintKey::Delete, Key::Delete),
    (SlintKey::Insert, Key::Insert),
    (SlintKey::UpArrow, Key::Up),
    (SlintKey::DownArrow, Key::Down),
    (SlintKey::LeftArrow, Key::Left),
    (SlintKey::RightArrow, Key::Right),
    (SlintKey::Home, Key::Home),
    (SlintKey::End, Key::End),
    (SlintKey::PageUp, Key::PageUp),
    (SlintKey::PageDown, Key::PageDown),
];

const F_KEYS: [SlintKey; 24] = [
    SlintKey::F1,
    SlintKey::F2,
    SlintKey::F3,
    SlintKey::F4,
    SlintKey::F5,
    SlintKey::F6,
    SlintKey::F7,
    SlintKey::F8,
    SlintKey::F9,
    SlintKey::F10,
    SlintKey::F11,
    SlintKey::F12,
    SlintKey::F13,
    SlintKey::F14,
    SlintKey::F15,
    SlintKey::F16,
    SlintKey::F17,
    SlintKey::F18,
    SlintKey::F19,
    SlintKey::F20,
    SlintKey::F21,
    SlintKey::F22,
    SlintKey::F23,
    SlintKey::F24,
];

impl Key {
    /// Whether Shift is part of the character rather than a modifier: digits
    /// and symbols, whose shifted character depends on the keyboard layout.
    /// Such keys match with or without Shift, as Slint's `@keys` does.
    pub fn absorbs_shift(self) -> bool {
        match self {
            Key::Char(c) => c.to_lowercase().eq(c.to_uppercase()),
            _ => false,
        }
    }

    fn char(c: char) -> Key {
        let mut lower = c.to_lowercase();
        match (lower.next(), lower.next()) {
            (Some(l), None) => Key::Char(l),
            _ => Key::Char(c),
        }
    }

    fn parse(name: &str) -> Option<Key> {
        if let Some((_, key)) = NAMED.iter().find(|(n, _)| *n == name) {
            return Some(*key);
        }
        if name == "Plus" {
            return Some(Key::Char('+'));
        }
        if let Some(n) = name.strip_prefix('F').and_then(|n| n.parse::<u8>().ok()) {
            return (1..=24).contains(&n).then_some(Key::F(n));
        }
        let mut chars = name.chars();
        match (chars.next(), chars.next()) {
            (Some(c), None) if !c.is_control() && !c.is_whitespace() => Some(Key::char(c)),
            _ => None,
        }
    }

    /// The key a Slint key event's text stands for. Modifier keys and text
    /// longer than one character are not keys a shortcut can use.
    fn from_slint_text(text: &str) -> Option<(Key, bool)> {
        let mut chars = text.chars();
        let (Some(c), None) = (chars.next(), chars.next()) else {
            return None;
        };
        if c == char::from(SlintKey::Backtab) {
            return Some((Key::Tab, true));
        }
        if c == '\r' {
            return Some((Key::Enter, false));
        }
        if let Some((_, key)) = SLINT_KEYS.iter().find(|(k, _)| char::from(*k) == c) {
            return Some((*key, false));
        }
        if let Some(i) = F_KEYS.iter().position(|k| char::from(*k) == c) {
            return Some((Key::F(i as u8 + 1), false));
        }
        // Control characters and Slint's private-use codes for modifiers and
        // other special keys.
        if c.is_control() || ('\u{F700}'..='\u{F8FF}').contains(&c) {
            return None;
        }
        Some((Key::char(c), false))
    }

    fn label(self, os: Os) -> String {
        let mac = os == Os::Mac;
        let s = match self {
            Key::Char(c) => return c.to_uppercase().collect(),
            Key::F(n) => return format!("F{n}"),
            Key::Enter if mac => "↩",
            Key::Enter => "Enter",
            Key::Escape if mac => "⎋",
            Key::Escape => "Esc",
            Key::Tab if mac => "⇥",
            Key::Tab => "Tab",
            Key::Space => "Space",
            Key::Backspace if mac => "⌫",
            Key::Backspace => "Backspace",
            Key::Delete if mac => "⌦",
            Key::Delete => "Delete",
            Key::Insert => "Insert",
            Key::Up => "↑",
            Key::Down => "↓",
            Key::Left => "←",
            Key::Right => "→",
            Key::Home if mac => "↖",
            Key::Home => "Home",
            Key::End if mac => "↘",
            Key::End => "End",
            Key::PageUp if mac => "⇞",
            Key::PageUp => "Page Up",
            Key::PageDown if mac => "⇟",
            Key::PageDown => "Page Down",
        };
        s.to_string()
    }
}

/// A key and physical modifiers on one platform.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Chord {
    pub mods: Modifiers,
    pub key: Key,
}

impl Chord {
    pub fn new(mut mods: Modifiers, key: Key) -> Chord {
        if key.absorbs_shift() {
            mods.shift = false;
        }
        Chord { mods, key }
    }

    /// Whether some modifier other than Shift is held.
    pub fn has_command_modifier(self) -> bool {
        self.mods.ctrl || self.mods.alt || self.mods.meta
    }

    /// The label shown in menus, buttons and the help screen: `⇧⌘Z` on
    /// macOS, `Ctrl+Shift+Z` elsewhere.
    pub fn label(self, os: Os) -> String {
        let m = self.mods;
        let key = self.key.label(os);
        if os == Os::Mac {
            // Apple's order: Control, Option, Shift, Command.
            let mut out = String::new();
            for (on, symbol) in [(m.ctrl, "⌃"), (m.alt, "⌥"), (m.shift, "⇧"), (m.meta, "⌘")]
            {
                if on {
                    out.push_str(symbol);
                }
            }
            out + &key
        } else {
            let meta = if os == Os::Windows { "Win" } else { "Super" };
            let mut parts: Vec<&str> = [
                (m.ctrl, "Ctrl"),
                (m.alt, "Alt"),
                (m.shift, "Shift"),
                (m.meta, meta),
            ]
            .into_iter()
            .filter_map(|(on, name)| on.then_some(name))
            .collect();
            parts.push(&key);
            parts.join("+")
        }
    }
}

/// A chord as written in data: `Primary` is Command on macOS and Control
/// elsewhere.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct Spec {
    primary: bool,
    mods: Modifiers,
    key: Key,
}

impl Spec {
    fn parse(text: &str) -> Result<Spec, ParseError> {
        let error = |reason| ParseError {
            text: text.to_string(),
            reason,
        };
        let parts: Vec<&str> = text.split('+').collect();
        let (key_name, modifiers) = parts.split_last().ok_or(error("empty"))?;
        let key = Key::parse(key_name).ok_or(error("unknown key"))?;
        let mut spec = Spec {
            primary: false,
            mods: Modifiers::default(),
            key,
        };
        for name in modifiers {
            let flag = match *name {
                "Primary" => &mut spec.primary,
                "Ctrl" => &mut spec.mods.ctrl,
                "Alt" => &mut spec.mods.alt,
                "Shift" => &mut spec.mods.shift,
                "Meta" => &mut spec.mods.meta,
                _ => return Err(error("unknown modifier")),
            };
            if *flag {
                return Err(error("modifier repeated"));
            }
            *flag = true;
        }
        if spec.mods.shift && key.absorbs_shift() {
            return Err(error(
                "Shift with a digit or symbol depends on the keyboard layout; write the character it types",
            ));
        }
        Ok(spec)
    }

    fn resolve(self, os: Os) -> Chord {
        let mut mods = self.mods;
        if self.primary {
            if os == Os::Mac {
                mods.meta = true;
            } else {
                mods.ctrl = true;
            }
        }
        Chord::new(mods, self.key)
    }
}

/// A shortcut for every platform: one chord written with `Primary`, or a
/// separate chord per platform.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Shortcut {
    mac: Spec,
    windows: Spec,
    linux: Spec,
}

impl Shortcut {
    /// Parses `Primary+Shift+Z`, `Alt+Up`, `F2` or `/`. Modifiers are
    /// `Primary`, `Ctrl`, `Alt`, `Shift` and `Meta`; keys are one character,
    /// `Plus`, `F1` to `F24` or one of Enter, Escape, Tab, Space, Backspace,
    /// Delete, Insert, Up, Down, Left, Right, Home, End, PageUp, PageDown.
    pub fn parse(text: &str) -> Result<Shortcut, ParseError> {
        let spec = Spec::parse(text)?;
        Ok(Shortcut {
            mac: spec,
            windows: spec,
            linux: spec,
        })
    }

    /// A shortcut with its own chord on each platform.
    pub fn per_os(mac: &str, windows: &str, linux: &str) -> Result<Shortcut, ParseError> {
        Ok(Shortcut {
            mac: Spec::parse(mac)?,
            windows: Spec::parse(windows)?,
            linux: Spec::parse(linux)?,
        })
    }

    pub fn resolve(self, os: Os) -> Chord {
        let spec = match os {
            Os::Mac => self.mac,
            Os::Windows => self.windows,
            Os::Linux => self.linux,
        };
        spec.resolve(os)
    }

    pub fn label(self, os: Os) -> String {
        self.resolve(os).label(os)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParseError {
    pub text: String,
    pub reason: &'static str,
}

impl fmt::Display for ParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "shortcut {:?}: {}", self.text, self.reason)
    }
}

impl std::error::Error for ParseError {}

/// The modifier fields of a Slint `KeyEvent`, named as Slint names them.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SlintModifiers {
    pub control: bool,
    pub alt: bool,
    pub shift: bool,
    pub meta: bool,
}

/// A key press, as the registry sees it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KeyEvent {
    pub chord: Chord,
    /// The press belongs to an input method composition.
    pub composing: bool,
}

impl KeyEvent {
    pub fn new(chord: Chord) -> KeyEvent {
        KeyEvent {
            chord,
            composing: false,
        }
    }

    /// Builds the event from the fields of a Slint `KeyEvent`, whose
    /// `control` is Command and `meta` is Control on macOS. Returns `None`
    /// for presses of a modifier key alone.
    pub fn from_slint(
        text: &str,
        slint: SlintModifiers,
        composing: bool,
        os: Os,
    ) -> Option<KeyEvent> {
        let (key, backtab) = Key::from_slint_text(text)?;
        let (ctrl, meta) = if os == Os::Mac {
            (slint.meta, slint.control)
        } else {
            (slint.control, slint.meta)
        };
        let mods = Modifiers {
            ctrl,
            alt: slint.alt,
            shift: slint.shift || backtab,
            meta,
        };
        Some(KeyEvent {
            chord: Chord::new(mods, key),
            composing,
        })
    }
}
