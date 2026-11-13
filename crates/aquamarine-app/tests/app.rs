//! The app headless against a fake server: the gate, the shell's
//! shortcuts, and renders of both at phone and desktop sizes.

use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use aquamarine_app::api::{Backend, Reply};
use aquamarine_app::keychain::{Keychain, KeychainError, MemoryKeychain, UNANSWERED};
use aquamarine_app::{App, AppWindow, Config, GateState, GateStep, ShellState};
use aquamarine_core::store::{Method, Request, Response, Unreachable};
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::compare::{self, Tolerance};
use aquamarine_kit_render::{DESKTOP, Live, PHONE, State};
use i_slint_backend_testing::ElementHandle;
use slint::ComponentHandle;
use slint::platform::{Key, WindowEvent};

const SERVER: &str = "https://notes.test";
const GOOD_CODE: &str = "K7Q2M9XA";

/// Answers the gate's calls; everything after sign-in is unreachable, so
/// the shell runs offline.
struct FakeServer;

fn reply(status: u16, body: &str) -> Result<Response, Unreachable> {
    Ok(Response {
        status,
        body: body.to_string(),
    })
}

impl Backend for FakeServer {
    fn send(&self, server: &str, request: Request) -> Reply {
        let answer = if server != SERVER {
            Err(Unreachable)
        } else {
            match (request.method, request.path.as_str()) {
                (Method::Get, "/server") => reply(
                    200,
                    r#"{"name":"Aquamarine","origin":"https://notes.test","sign_in":{"github":false,"email":true}}"#,
                ),
                (Method::Post, "/session/code") => reply(202, ""),
                (Method::Post, "/session")
                    if request.body.as_deref().unwrap_or("").contains(GOOD_CODE) =>
                {
                    reply(
                        201,
                        r#"{"token":"device-token","user":{"id":"u1","name":"Ada"},"accounts":[{"id":"a1","name":"Home"}]}"#,
                    )
                }
                (Method::Post, "/session") => reply(
                    401,
                    r#"{"error":"That code has expired. Request a new one."}"#,
                ),
                _ => Err(Unreachable),
            }
        };
        Box::pin(async move { answer })
    }
}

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

struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> TempDir {
        let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("app-{name}"));
        let _ = std::fs::remove_dir_all(&dir);
        TempDir(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn open(dir: &TempDir, keychain: Arc<dyn Keychain>, os: Os) -> Live<App> {
    aquamarine_kit_render::live(|| {
        App::new(Config {
            data_dir: dir.0.clone(),
            backend: Rc::new(FakeServer),
            keychain,
            os,
        })
    })
    .unwrap()
}

/// Runs queued work until `done`, giving threads (the keychain) time to
/// answer.
fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        aquamarine_kit_render::run_pending().unwrap();
        if done() {
            return;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn step(window: &AppWindow) -> GateStep {
    window.global::<GateState>().get_step()
}

fn wait_for_step(window: &AppWindow, wanted: GateStep) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while step(window) != wanted {
        aquamarine_kit_render::run_pending().unwrap();
        let gate = window.global::<GateState>();
        assert!(
            Instant::now() < deadline,
            "waiting for {wanted:?}, still at {:?} with error {:?}",
            gate.get_step(),
            gate.get_error()
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn element(window: &AppWindow, label: &str) -> ElementHandle {
    ElementHandle::find_by_accessible_label(window, label)
        .next()
        .unwrap_or_else(|| panic!("no element labelled {label:?}"))
}

fn fill(window: &AppWindow, label: &str, text: &str) {
    element(window, label).set_accessible_value(text);
}

fn press(window: &AppWindow, label: &str) {
    element(window, label).invoke_accessible_default_action();
}

/// Signs in through the gate with an emailed code; `code` decides whether
/// the fake server accepts it.
fn sign_in(window: &AppWindow, code: &str) {
    wait_for_step(window, GateStep::Server);
    fill(window, "Server", SERVER);
    press(window, "Continue");
    wait_for_step(window, GateStep::Email);
    fill(window, "Email", "ada@example.com");
    press(window, "Send code");
    wait_for_step(window, GateStep::Code);
    fill(window, "Code", code);
    press(window, "Sign in");
}

fn signed_in(dir: &TempDir, os: Os) -> Live<App> {
    let app = open(dir, Arc::new(MemoryKeychain::default()), os);
    sign_in(&app.component.window, GOOD_CODE);
    wait_until("the shell", || app.component.window.get_signed_in());
    wait_until("the first sync", || {
        !app.component.window.global::<ShellState>().get_syncing()
    });
    app
}

fn chord(window: &AppWindow, modifier: Key, text: &str) {
    let window = window.window();
    let modifier: slint::SharedString = modifier.into();
    window.dispatch_event(WindowEvent::KeyPressed {
        text: modifier.clone(),
    });
    window.dispatch_event(WindowEvent::KeyPressed { text: text.into() });
    window.dispatch_event(WindowEvent::KeyReleased { text: text.into() });
    window.dispatch_event(WindowEvent::KeyReleased { text: modifier });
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

    let out = Path::new(env!("CARGO_TARGET_TMPDIR")).join("app-references");
    let mut failed = Vec::new();
    for (name, image) in &shots {
        let file = format!("{name}.png");
        compare::save_png(image, &out.join(&file)).unwrap();
        let reference = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/reference")
            .join(&file);
        let diff = out.join(format!("{name}-diff.png"));
        match compare::check(image, &reference, &diff, Tolerance::default()) {
            Ok(result) if result.passed() => {}
            Ok(result) => failed.push(format!("{file}: {} pixels differ", result.differing_pixels)),
            Err(e) => failed.push(format!("{file}: {e}")),
        }
    }
    assert!(
        failed.is_empty(),
        "{failed:#?}; renders are in {}",
        out.display()
    );
}
