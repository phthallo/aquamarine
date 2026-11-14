//! The gate (docs/behaviour/start): read the session from the keychain,
//! then choose a server, sign in, name the profile and choose a workspace,
//! in that order, skipping what is already done.

use std::cell::Cell;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;

use aquamarine_core::api::AccountRef;
use aquamarine_core::api::session::{GithubWebStarted, Profile, Server, SignedIn};
use aquamarine_core::api::workspace::Me;
use aquamarine_core::store::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use slint::{ComponentHandle, ModelRc, SharedString, Timer, TimerMode, VecModel};

use crate::keychain::{KeychainError, MemoryKeychain};
use crate::platform::device_timezone;
use crate::storage::SESSION_SLOT;
use crate::{AppState, AppWindow, GateState, GateStep, off_thread, shell};

/// The device name the server lists for this app's tokens.
const DEVICE_NAME: &str = "Desktop app";
/// "Waiting for the system keychain..." shows after this long.
const KEYCHAIN_HINT_AFTER: Duration = Duration::from_millis(1500);
const GITHUB_POLL_EVERY: Duration = Duration::from_secs(3);
/// Where the chosen server and its sign-in methods are kept.
pub(crate) const SERVER_FILE: &str = "server";

#[derive(Default)]
pub(crate) struct Gate {
    server: Option<SavedServer>,
    token: String,
    accounts: Vec<AccountRef>,
    hint: Timer,
    /// Raised when a GitHub sign-in starts or is abandoned, so the polls
    /// of an older one stop.
    github_run: Rc<Cell<u32>>,
}

impl Gate {
    /// The signed-in token and the server it is for.
    pub(crate) fn session(&self) -> (String, String) {
        let address = self.server.as_ref().map(|s| s.address.clone());
        (self.token.clone(), address.unwrap_or_default())
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct SavedServer {
    address: String,
    github: bool,
    email: bool,
}

/// The `SERVER_FILE` value for the server that served the web app. The page
/// is opened signed in, and signs in again on the server's own page, so the
/// sign-in methods here are never offered.
#[cfg(target_arch = "wasm32")]
pub(crate) fn saved_server(address: &str) -> String {
    let saved = SavedServer {
        address: address.to_string(),
        github: false,
        email: true,
    };
    serde_json::to_string(&saved).expect("a server serializes")
}

/// The store's session value: its token and workspace.
#[derive(Deserialize)]
struct Session {
    token: String,
    account: Option<String>,
}

pub(crate) fn connect(state: &Rc<AppState>, window: &AppWindow) {
    let gate = window.global::<GateState>();
    gate.on_connect(with_text(state, choose_server));
    gate.on_send_code(with_text(state, send_code));
    gate.on_sign_in_with_code(with_text(state, sign_in_with_code));
    gate.on_save_profile(with_text(state, save_profile));
    gate.on_create_workspace(with_text(state, create_workspace));
    gate.on_back(with(state, |s| {
        ui(s, |g| {
            g.set_error("".into());
            g.set_step(GateStep::Email);
        })
    }));
    gate.on_change_server(with(state, change_server));
    gate.on_github_start(with(state, start_github));
    gate.on_sign_out(with(state, sign_out));
    gate.on_keychain_retry(with(state, start));
    gate.on_keychain_skip(with(state, |s| {
        *s.keychain.borrow_mut() = Arc::new(MemoryKeychain::default());
        start(s);
    }));
    let weak = Rc::downgrade(state);
    gate.on_choose_workspace(move |index| {
        let Some(state) = weak.upgrade() else { return };
        let account = usize::try_from(index)
            .ok()
            .and_then(|i| state.gate.borrow().accounts.get(i).cloned());
        if let Some(account) = account {
            open_workspace(&state, &account);
        }
    });
}

fn with(state: &Rc<AppState>, f: fn(&Rc<AppState>)) -> impl Fn() + 'static {
    let weak = Rc::downgrade(state);
    move || {
        if let Some(state) = weak.upgrade() {
            f(&state);
        }
    }
}

fn with_text(state: &Rc<AppState>, f: fn(&Rc<AppState>, &str)) -> impl Fn(SharedString) + 'static {
    let weak = Rc::downgrade(state);
    move |text| {
        if let Some(state) = weak.upgrade() {
            f(&state, &text);
        }
    }
}

fn ui(state: &AppState, f: impl FnOnce(&GateState)) {
    if let Some(window) = state.window.upgrade() {
        f(&window.global::<GateState>());
    }
}

fn busy(state: &AppState, busy: bool) {
    ui(state, |g| {
        g.set_busy(busy);
        if busy {
            g.set_error("".into());
        }
    });
}

fn fail(state: &AppState, error: &str) {
    ui(state, |g| {
        g.set_busy(false);
        g.set_error(error.into());
    });
}

/// Reads the session from the keychain on a thread, with a hint once it
/// takes long; the window stays responsive while the keychain waits.
pub(crate) fn start(state: &Rc<AppState>) {
    ui(state, |g| {
        g.set_step(GateStep::Starting);
        g.set_keychain_slow(false);
        g.set_error("".into());
    });
    let weak = Rc::downgrade(state);
    state
        .gate
        .borrow()
        .hint
        .start(TimerMode::SingleShot, KEYCHAIN_HINT_AFTER, move || {
            if let Some(state) = weak.upgrade() {
                ui(&state, |g| g.set_keychain_slow(true));
            }
        });
    let keychain = state.keychain.borrow().clone();
    let read = off_thread(move || keychain.get(SESSION_SLOT));
    let state = state.clone();
    state.clone().spawn(async move {
        let read = read.await.unwrap_or(Ok(None));
        state.gate.borrow().hint.stop();
        session_read(&state, read);
    });
}

fn session_read(state: &Rc<AppState>, read: Result<Option<String>, KeychainError>) {
    let session = match read {
        Ok(session) => session,
        Err(error) => {
            let session_only = matches!(error, KeychainError::Failed(_));
            ui(state, |g| {
                g.set_keychain_message(error.message().into());
                g.set_keychain_session_only(session_only);
                g.set_step(GateStep::Keychain);
            });
            return;
        }
    };
    let server = state
        .files
        .get(SERVER_FILE)
        .and_then(|s| serde_json::from_str::<SavedServer>(&s).ok());
    let Some(server) = server else {
        ui(state, |g| g.set_step(GateStep::Server));
        return;
    };
    state.gate.borrow_mut().server = Some(server.clone());
    let store = state.open_store(&server.address, session.clone());
    let Some(session) = session.and_then(|s| serde_json::from_str::<Session>(&s).ok()) else {
        return sign_in_step(state);
    };
    state.gate.borrow_mut().token = session.token;
    if session.account.is_some() && store.signed_in() {
        shell::open(state);
    } else {
        find_workspace(state);
    }
}

/// The first sign-in step the saved server offers. The web app signs in on
/// the server's sign-in page.
fn sign_in_step(state: &Rc<AppState>) {
    let Some(server) = state.gate.borrow().server.clone() else {
        ui(state, |g| g.set_step(GateStep::Server));
        return;
    };
    #[cfg(target_arch = "wasm32")]
    {
        leaving(state);
        crate::platform::leave_for_sign_in(&server.address);
    }
    #[cfg(not(target_arch = "wasm32"))]
    ask_to_sign_in(state, &server);
}

/// Shown while the page goes to one of the server's sign-in pages.
#[cfg(target_arch = "wasm32")]
fn leaving(state: &AppState) {
    ui(state, |g| {
        g.set_busy(false);
        g.set_error("".into());
        g.set_step(GateStep::Starting);
    });
}

#[cfg(not(target_arch = "wasm32"))]
fn ask_to_sign_in(state: &Rc<AppState>, server: &SavedServer) {
    ui(state, |g| {
        g.set_server_address(server.address.clone().into());
        g.set_busy(false);
        g.set_error("".into());
    });
    if server.github && !server.email {
        start_github(state);
    } else {
        ui(state, |g| g.set_step(GateStep::Email));
    }
}

/// The address with spaces and trailing slashes removed, if it has an
/// http(s) scheme and a host.
fn clean_address(text: &str) -> Option<String> {
    let address = text.trim().trim_end_matches('/');
    let rest = address
        .strip_prefix("https://")
        .or_else(|| address.strip_prefix("http://"))?;
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    let valid = !host.is_empty()
        && !rest.contains(char::is_whitespace)
        && host != ":"
        && !host.starts_with(':');
    valid.then(|| address.to_string())
}

fn choose_server(state: &Rc<AppState>, text: &str) {
    let Some(address) = clean_address(text) else {
        fail(
            state,
            "Enter the address of your Aquamarine server, starting with https://",
        );
        return;
    };
    busy(state, true);
    let api = state.api(&address);
    let state = state.clone();
    state.clone().spawn(async move {
        let server: Server = match api.call(Method::Get, "/server", None, "").await {
            Ok(server) => server,
            Err(error) => return fail(&state, &error),
        };
        if server.name != "Aquamarine" {
            return fail(&state, "That address is not an Aquamarine server.");
        }
        let saved = SavedServer {
            address,
            github: server.sign_in.github,
            email: server.sign_in.email,
        };
        let json = serde_json::to_string(&saved).expect("a server serializes");
        if let Err(error) = state.files.set(SERVER_FILE, &json) {
            return fail(&state, &error.0);
        }
        state.gate.borrow_mut().server = Some(saved);
        sign_in_step(&state);
    });
}

fn change_server(state: &Rc<AppState>) {
    state.files.remove(SERVER_FILE);
    let mut gate = state.gate.borrow_mut();
    gate.server = None;
    gate.github_run.set(gate.github_run.get() + 1);
    drop(gate);
    ui(state, |g| {
        g.set_server("https://".into());
        g.set_email("".into());
        g.set_code("".into());
        g.set_busy(false);
        g.set_error("".into());
        g.set_step(GateStep::Server);
    });
}

fn server_api(state: &AppState) -> Option<crate::api::Api> {
    let address = state.gate.borrow().server.as_ref()?.address.clone();
    Some(state.api(&address))
}

fn send_code(state: &Rc<AppState>, email: &str) {
    let email = email.trim().to_string();
    let Some(api) = server_api(state).filter(|_| !email.is_empty()) else {
        return;
    };
    busy(state, true);
    let state = state.clone();
    state.clone().spawn(async move {
        let body = json!({ "email_address": email });
        match api
            .call::<Value>(Method::Post, "/session/code", Some(body), "")
            .await
        {
            Ok(_) => ui(&state, |g| {
                g.set_busy(false);
                g.set_code("".into());
                g.set_step(GateStep::Code);
            }),
            Err(error) => fail(&state, &error),
        }
    });
}

fn sign_in_with_code(state: &Rc<AppState>, code: &str) {
    let code = code.trim().to_string();
    let Some(api) = server_api(state).filter(|_| !code.is_empty()) else {
        return;
    };
    busy(state, true);
    let state = state.clone();
    state.clone().spawn(async move {
        let body = json!({ "code": code, "device_name": DEVICE_NAME });
        match api
            .call::<SignedIn>(Method::Post, "/session", Some(body), "")
            .await
        {
            Ok(signed_in) => self::signed_in(&state, signed_in),
            Err(error) => fail(&state, &error),
        }
    });
}

/// Starts a GitHub sign-in in the browser and polls until it finishes.
fn start_github(state: &Rc<AppState>) {
    let Some(api) = server_api(state) else { return };
    let run = state.gate.borrow().github_run.clone();
    run.set(run.get() + 1);
    let this_run = run.get();
    ui(state, |g| {
        g.set_github_opened(false);
        g.set_error("".into());
        g.set_step(GateStep::Github);
    });
    let state = state.clone();
    state.clone().spawn(async move {
        let body = json!({ "device_name": DEVICE_NAME });
        let started: GithubWebStarted = match api
            .call(Method::Post, "/session/github/web", Some(body), "")
            .await
        {
            Ok(started) => started,
            Err(error) => return fail(&state, &error),
        };
        if run.get() != this_run {
            return;
        }
        if let Err(e) = state.browser.sign_in(&started.url) {
            eprintln!("aquamarine: {e}");
        }
        ui(&state, |g| g.set_github_opened(true));
        loop {
            sleep(GITHUB_POLL_EVERY).await;
            if run.get() != this_run {
                return;
            }
            let body = json!({ "code": started.code });
            let reply: Value = match api
                .call(Method::Post, "/session/github/web/token", Some(body), "")
                .await
            {
                Ok(reply) => reply,
                Err(error) => return fail(&state, &error),
            };
            if run.get() != this_run {
                return;
            }
            if reply.get("token").is_some() {
                match serde_json::from_value::<SignedIn>(reply) {
                    Ok(signed_in) => return self::signed_in(&state, signed_in),
                    Err(_) => return fail(&state, "Unexpected reply from the server"),
                }
            }
        }
    });
}

pub(crate) async fn sleep(duration: Duration) {
    let (tx, rx) = futures_channel::oneshot::channel::<()>();
    Timer::single_shot(duration, move || {
        let _ = tx.send(());
    });
    let _ = rx.await;
}

fn signed_in(state: &Rc<AppState>, signed_in: SignedIn) {
    let Some(server) = state.gate.borrow().server.clone() else {
        return;
    };
    let store = state.open_store(&server.address, None);
    store.sign_in(&signed_in.token);
    state.gate.borrow_mut().token = signed_in.token;
    ui(state, |g| {
        g.set_busy(false);
        g.set_code("".into());
    });
    if signed_in.user.is_none() {
        ui(state, |g| g.set_step(GateStep::Profile));
    } else {
        accounts_known(state, signed_in.accounts);
    }
}

/// Signed in with no workspace chosen: `GET /me` without one answers the
/// first workspace's, or why there is none.
fn find_workspace(state: &Rc<AppState>) {
    let Some(api) = server_api(state) else { return };
    let token = state.gate.borrow().token.clone();
    let state = state.clone();
    state.clone().spawn(async move {
        match api.call::<Me>(Method::Get, "/me", None, &token).await {
            Ok(me) => accounts_known(&state, me.accounts),
            Err(error) if error == "profile incomplete" => {
                ui(&state, |g| g.set_step(GateStep::Profile))
            }
            Err(error) if error == "no workspace" => accounts_known(&state, Vec::new()),
            Err(error) => {
                accounts_known(&state, Vec::new());
                fail(&state, &error);
            }
        }
    });
}

fn accounts_known(state: &Rc<AppState>, accounts: Vec<AccountRef>) {
    if let [only] = accounts.as_slice() {
        return open_workspace(state, only);
    }
    let names: Vec<SharedString> = accounts.iter().map(|a| a.name.as_str().into()).collect();
    state.gate.borrow_mut().accounts = accounts;
    ui(state, |g| {
        g.set_busy(false);
        g.set_workspaces(ModelRc::new(VecModel::from(names)));
        g.set_step(GateStep::Workspaces);
    });
}

fn save_profile(state: &Rc<AppState>, name: &str) {
    let name = name.trim().to_string();
    let Some(api) = server_api(state).filter(|_| !name.is_empty()) else {
        return;
    };
    busy(state, true);
    let token = state.gate.borrow().token.clone();
    let state = state.clone();
    state.clone().spawn(async move {
        let body = json!({ "name": name, "timezone": device_timezone() });
        match api
            .call::<Profile>(Method::Post, "/profile", Some(body), &token)
            .await
        {
            Ok(profile) => accounts_known(&state, profile.accounts),
            Err(error) => fail(&state, &error),
        }
    });
}

fn create_workspace(state: &Rc<AppState>, name: &str) {
    let name = name.trim().to_string();
    let Some(api) = server_api(state).filter(|_| !name.is_empty()) else {
        return;
    };
    busy(state, true);
    let token = state.gate.borrow().token.clone();
    let state = state.clone();
    state.clone().spawn(async move {
        let body = json!({ "name": name });
        match api
            .call::<AccountRef>(Method::Post, "/accounts", Some(body), &token)
            .await
        {
            Ok(account) => open_workspace(&state, &account),
            Err(error) => fail(&state, &error),
        }
    });
}

fn open_workspace(state: &Rc<AppState>, account: &AccountRef) {
    let Some(store) = state.store() else { return };
    // The gate comes before any write, so nothing waits to be sent.
    if let Err(unsent) = store.choose_workspace(&account.id, None) {
        fail(
            state,
            &format!("{} changes have not been sent yet.", unsent.count),
        );
        return;
    }
    ui(state, |g| {
        g.set_busy(false);
        g.set_workspace_name("".into());
    });
    if let Some(window) = state.window.upgrade() {
        window
            .global::<crate::ShellState>()
            .set_workspace(account.name.as_str().into());
    }
    shell::open(state);
}

/// Signs out at once, as the gate's "Sign out" buttons do (sign-out.md).
/// The web app then signs the browser out on the server too, or the page
/// would be served signed in again.
pub(crate) fn sign_out(state: &Rc<AppState>) {
    let extensions_off = crate::extensions::sign_out(state);
    let store = forget_session(state);
    let signed_out = async move {
        // The extensions' sessions go while this session can still revoke them.
        extensions_off.await;
        if let Some(store) = store {
            let unsent = store.unsent();
            let _ = store.sign_out(Some(unsent)).await;
        }
    };
    #[cfg(not(target_arch = "wasm32"))]
    {
        state.spawn(signed_out);
        sign_in_step(state);
    }
    #[cfg(target_arch = "wasm32")]
    {
        let (_, address) = state.gate.borrow().session();
        leaving(state);
        state.spawn(async move {
            signed_out.await;
            crate::platform::leave_for_sign_out(&address);
        });
    }
}

/// After a 401: the store has already forgotten the session.
pub(crate) fn signed_out_by_server(state: &Rc<AppState>) {
    forget_session(state);
    sign_in_step(state);
}

fn forget_session(state: &AppState) -> Option<Rc<crate::AppStore>> {
    let store = state.store.borrow_mut().take();
    state.gate.borrow_mut().token.clear();
    state.keys.forget();
    store
}

#[cfg(test)]
mod tests {
    use super::clean_address;

    #[test]
    fn a_server_address_needs_a_scheme_and_a_host() {
        assert_eq!(
            clean_address("  https://notes.example.com//  ").as_deref(),
            Some("https://notes.example.com")
        );
        assert_eq!(
            clean_address("http://localhost:3000").as_deref(),
            Some("http://localhost:3000")
        );
        for bad in ["https://", "notes.example.com", "ftp://x", "https://a b"] {
            assert_eq!(clean_address(bad), None, "{bad}");
        }
    }
}
