//! The app headless against a fake server: the gate, the shell's
//! shortcuts, and renders of both at phone and desktop sizes.

mod common;

use std::sync::mpsc;
use std::sync::{Arc, Mutex};

use aquamarine_app::keychain::{Keychain, KeychainError, MemoryKeychain, UNANSWERED};
use aquamarine_app::{GateState, GateStep, ShellState};
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, PHONE, State};
use i_slint_backend_testing::ElementHandle;
use slint::ComponentHandle;
use slint::platform::Key;

use common::{
    TempDir, chord, element, match_references, open, press, sign_in, signed_in, step,
    wait_for_step, wait_until,
};

/// A keychain that does not answer until the test lets it, then refuses.
struct StuckKeychain {
    release: Mutex<mpsc::Receiver<()>>,
}

impl Keychain for StuckKeychain {
    fn get(&self, _slot: &str) -> Result<Option<String>, KeychainError> {
        let _ = self.release.lock().unwrap().recv();
        Err(KeychainError::Locked(UNANSWERED.into()))
    }

    fn set(&self, _slot: &str, _value: &str) -> Result<(), KeychainError> {
        Err(KeychainError::Locked(UNANSWERED.into()))
    }

    fn delete(&self, _slot: &str) -> Result<(), KeychainError> {
        Err(KeychainError::Locked(UNANSWERED.into()))
    }
}

#[test]
fn primary_and_a_digit_move_between_the_sidebar_routes() {
    let dir = TempDir::new("keys");
    let app = signed_in(&dir, Os::Linux);
    let window = &app.component.window;
    let shell = window.global::<ShellState>();
    assert_eq!(shell.get_current(), "today");

    chord(window, Key::Control, "2");
    assert_eq!(shell.get_current(), "tasks");
    assert_eq!(shell.get_title(), "Tasks");
    chord(window, Key::Control, "5");
    assert_eq!(shell.get_current(), "pages");
    chord(window, Key::Control, "1");
    assert_eq!(shell.get_current(), "today");
    assert!(
        ElementHandle::find_by_accessible_label(window, "Not built yet")
            .next()
            .is_some(),
        "a route without a screen says so"
    );
}

/// The shell's bindings come from the kit defaults; a conflict makes
/// binding them fail when the app opens.
#[test]
fn the_shell_shortcuts_bind_without_conflict_on_every_os() {
    for os in Os::ALL {
        let dir = TempDir::new(&format!("os-{os:?}"));
        let app = open(&dir, Arc::new(MemoryKeychain::default()), os);
        let palette = app
            .component
            .window
            .global::<ShellState>()
            .get_palette_shortcut();
        assert!(!palette.is_empty(), "{os:?} labels the palette shortcut");
    }
}

#[test]
fn a_wrong_code_shows_the_servers_message_and_keeps_the_code() {
    let dir = TempDir::new("bad-code");
    let app = open(&dir, Arc::new(MemoryKeychain::default()), Os::Linux);
    let window = &app.component.window;
    sign_in(window, "WRONG123");
    let gate = window.global::<GateState>();
    wait_until("the refusal", || !gate.get_busy());
    assert_eq!(
        gate.get_error(),
        "That code has expired. Request a new one."
    );
    assert_eq!(step(window), GateStep::Code);
    assert_eq!(gate.get_code(), "WRONG123");
    assert!(!window.get_signed_in());
}

#[test]
fn a_locked_keychain_is_named_and_the_window_keeps_drawing() {
    let dir = TempDir::new("locked");
    let (release, wait) = mpsc::channel();
    let keychain = StuckKeychain {
        release: Mutex::new(wait),
    };
    let app = open(&dir, Arc::new(keychain), Os::Linux);
    let window = &app.component.window;

    // Drawing moves the pinned clock past the hint's delay.
    app.render(State::Default, PHONE, 1.0).unwrap();
    let gate = window.global::<GateState>();
    assert_eq!(step(window), GateStep::Starting);
    assert!(gate.get_keychain_slow(), "the wait is explained");

    release.send(()).unwrap();
    wait_for_step(window, GateStep::Keychain);
    assert_eq!(gate.get_keychain_message(), UNANSWERED);
    element(window, "Try again");
}

/// The gate and the shell at phone and desktop sizes, against the PNGs in
/// tests/reference. Every render is also written to the target folder.
#[test]
fn the_gate_and_the_shell_match_their_references() {
    let dir = TempDir::new("gate-render");
    let gate = open(&dir, Arc::new(MemoryKeychain::default()), Os::Linux);
    wait_for_step(&gate.component.window, GateStep::Server);
    let mut shots = vec![
        (
            "gate-desktop",
            gate.render(State::Default, DESKTOP, 1.0).unwrap(),
        ),
        (
            "gate-phone",
            gate.render(State::Default, PHONE, 1.0).unwrap(),
        ),
    ];
    drop(gate);

    let dir = TempDir::new("shell-render");
    let shell = signed_in(&dir, Os::Linux);
    shots.push((
        "shell-desktop",
        shell.render(State::Default, DESKTOP, 1.0).unwrap(),
    ));
    shots.push((
        "shell-phone",
        shell.render(State::Default, PHONE, 1.0).unwrap(),
    ));
    press(&shell.component.window, "Open sidebar");
    shots.push((
        "shell-phone-drawer",
        shell.render(State::Default, PHONE, 1.0).unwrap(),
    ));

    match_references("app-references", &shots);
}
