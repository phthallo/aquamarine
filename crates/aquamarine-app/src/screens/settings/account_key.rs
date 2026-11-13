//! The "Account key" group of the Account tab
//! (docs/behaviour/encryption/account-key.md, encrypt-a-collection.md), in
//! ui/settings/account_key.slint. The keys stay in
//! [`aquamarine_core::account_key`]; this shows its states and asks before
//! each action. The recovery code is shown once and cleared when its dialog
//! closes.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;
use std::time::Duration;

use aquamarine_core::account_key::{CORE, KeyError, KeyState, LOST_DEVICE_KEY};
use aquamarine_core::api::keys::{Device, Member};
use slint::{ComponentHandle, ModelRc, SharedString, VecModel};
use zeroize::Zeroizing;

use super::{note, spawn};
use crate::fields::{Ask, confirm};
use crate::keys::AppKeys;
use crate::{
    AccountKeyStage, AccountKeyState, AppStore, AppWindow, DevicesState, KeyCollectionRow,
    KeyMemberRow, ToastKind,
};

/// The app's own collections: name, label, and what encrypting them does.
const CORE_COLLECTIONS: [(&str, &str, &str); 2] = [
    (
        "pages",
        "Notes",
        "Titles and bodies are encrypted on this device. The server can no longer search inside notes or export them as a zip, and publishing a note sends its text from this device.",
    ),
    (
        "calendar_events",
        "Calendar event text",
        "Titles, locations and meeting links of events made in Aquamarine are encrypted on this device; times stay readable. Events from connected calendars stay as they are.",
    ),
];

/// "Waiting for the system keychain..." shows after this long.
const SLOW_KEYCHAIN: Duration = Duration::from_millis(1500);

/// Reads the account key and fills the group.
pub(super) fn fill(window: &AppWindow, store: Rc<AppStore>, changed: Rc<dyn Fn()>) {
    let tab = Rc::new(Tab {
        window: window.as_weak(),
        store,
        changed,
        numbers: RefCell::default(),
        members: RefCell::default(),
        extensions: RefCell::default(),
    });
    let g = window.global::<AccountKeyState>();
    g.set_stage(AccountKeyStage::Loading);
    g.set_busy(false);
    g.set_waiting(false);
    g.set_recovery_code(SharedString::new());
    bind(&tab, &g);
    spawn(async move { tab.load().await });
}

struct Tab {
    window: slint::Weak<AppWindow>,
    store: Rc<AppStore>,
    changed: Rc<dyn Fn()>,
    /// Safety numbers shown so far, by identity id.
    numbers: RefCell<HashMap<String, String>>,
    // The rows as drawn, so a click finds what it was on.
    members: RefCell<Vec<Member>>,
    extensions: RefCell<Vec<(String, String, String)>>,
}

impl Tab {
    fn keys(&self) -> &AppKeys {
        self.store.keys()
    }

    fn state(&self, f: impl FnOnce(&AccountKeyState)) {
        if let Some(window) = self.window.upgrade() {
            f(&window.global::<AccountKeyState>());
        }
    }

    fn fail(&self, message: &str) {
        if let Some(window) = self.window.upgrade() {
            note(&window, message, ToastKind::Error);
        }
    }

    fn tell(&self, message: &str) {
        if let Some(window) = self.window.upgrade() {
            note(&window, message, ToastKind::Info);
        }
    }

    async fn ask(&self, title: &str, body: String, action: &str, danger: bool) -> bool {
        let Some(window) = self.window.upgrade() else {
            return false;
        };
        let ask = Ask {
            title: title.into(),
            body,
            action: action.into(),
            danger,
        };
        confirm(&window, ask).await
    }

    async fn load(&self) {
        let keys = self.keys();
        match keys.ring().load(&self.store, keys, false).await {
            Ok(()) => {
                self.show();
                self.rekey_listed().await;
            }
            Err(e) => self.state(|g| {
                g.set_stage(AccountKeyStage::Message);
                g.set_message(e.message().into());
            }),
        }
    }

    // After a member left, the first desktop that holds the whole key moves
    // what they held to a new key.
    async fn rekey_listed(&self) {
        let keys = self.keys();
        let moved = keys.ring().rekey_listed(&self.store, keys).await;
        if !moved.is_empty() {
            self.took_keys().await;
            self.show();
            self.tell(&format!(
                "A member left the workspace, so {} moved to a new key they do not have.",
                moved.join(", ")
            ));
        }
    }

    /// The store seals and opens with the keys the ring holds now.
    async fn took_keys(&self) {
        self.keys().refresh(&self.store);
        self.store.unlock();
        (self.changed)();
        self.store.flush().await;
    }

    /// Runs a key action with every button waiting, then draws the
    /// result.
    async fn run<F: Future<Output = Result<(), KeyError>>>(&self, action: impl FnOnce() -> F) {
        self.state(|g| g.set_busy(true));
        let result = action().await;
        self.state(|g| g.set_busy(false));
        if let Err(e) = result {
            self.fail(&e.message());
        }
        self.took_keys().await;
        self.show();
        // The Devices group shows each device's approval and its buttons.
        if let Some(window) = self.window.upgrade() {
            window.global::<DevicesState>().invoke_reload();
        }
    }

    fn show(&self) {
        let ring = self.keys().ring();
        let account = self.store.account().unwrap_or_default();
        let status = ring.status();
        let identity = ring.identity();
        let (stage, message) = match status.as_ref().map(|s| s.state) {
            _ if ring.lost_device_key() => (AccountKeyStage::Message, LOST_DEVICE_KEY),
            None => (AccountKeyStage::Start, ""),
            Some(KeyState::None) => (AccountKeyStage::SetUp, ""),
            Some(KeyState::Unapproved) => (AccountKeyStage::Unapproved, ""),
            Some(KeyState::Confirm | KeyState::Reset) => (AccountKeyStage::Confirm, ""),
            Some(KeyState::Approved) => (AccountKeyStage::Approved, ""),
        };
        let full = status
            .as_ref()
            .is_some_and(|s| s.state == KeyState::Approved && s.full);

        let hint = |extension: &str, collection: &str| match ring.version(extension, collection) {
            None => "Encrypted on the server".to_string(),
            Some(v) if ring.holds(&account, extension, collection) => {
                format!("End-to-end encrypted, key {v}")
            }
            Some(v) => format!("End-to-end encrypted, key {v}; this device has no key"),
        };
        let collection_row = |extension: &str, collection: &str, label: String| KeyCollectionRow {
            label: label.into(),
            hint: hint(extension, collection).into(),
            encrypted: ring.version(extension, collection).is_some(),
            held: ring.holds(&account, extension, collection),
        };
        let core: Vec<KeyCollectionRow> = CORE_COLLECTIONS
            .iter()
            .map(|(collection, label, _)| collection_row(CORE, collection, (*label).into()))
            .collect();
        let extensions: Vec<(String, String, String)> = ring
            .installs()
            .into_iter()
            .filter(|i| i.extension_id != CORE)
            .flat_map(|i| {
                i.collections
                    .iter()
                    .map(|c| (i.extension_id.clone(), i.name.clone(), c.clone()))
                    .collect::<Vec<_>>()
            })
            .collect();
        let extension_rows: Vec<KeyCollectionRow> = extensions
            .iter()
            .map(|(id, name, c)| collection_row(id, c, format!("{name}: {c}")))
            .collect();

        let members: Vec<Member> = identity.map(|i| i.members).unwrap_or_default();
        let numbers = self.numbers.borrow();
        let member_rows: Vec<KeyMemberRow> = members
            .iter()
            .map(|m| {
                let verified = status.as_ref().is_some_and(|s| {
                    s.members
                        .iter()
                        .any(|x| x.identity_id == m.identity_id && x.verified)
                });
                member_row(m, verified, numbers.get(&m.identity_id))
            })
            .collect();
        drop(numbers);

        *self.members.borrow_mut() = members;
        *self.extensions.borrow_mut() = extensions;
        self.state(|g| {
            g.set_stage(stage);
            g.set_message(message.into());
            g.set_full(full);
            g.set_pairing_code(
                status
                    .as_ref()
                    .and_then(|s| s.pairing_code.clone())
                    .unwrap_or_default()
                    .into(),
            );
            g.set_reset(status.as_ref().is_some_and(|s| s.state == KeyState::Reset));
            g.set_skipped(status.as_ref().map_or(0, |s| s.skipped as i32));
            g.set_core(ModelRc::new(VecModel::from(core)));
            g.set_extensions(ModelRc::new(VecModel::from(extension_rows)));
            g.set_members(ModelRc::new(VecModel::from(member_rows)));
        });
    }

    async fn start(&self) {
        let window = self.window.clone();
        let slow = slint::Timer::default();
        slow.start(slint::TimerMode::SingleShot, SLOW_KEYCHAIN, move || {
            if let Some(w) = window.upgrade() {
                w.global::<AccountKeyState>().set_waiting(true);
            }
        });
        let keys = self.keys();
        self.run(|| keys.ring().load(&self.store, keys, true)).await;
        drop(slow);
        self.state(|g| g.set_waiting(false));
    }

    async fn set_up(&self, confirmed: bool) {
        let ring = self.keys().ring();
        if !confirmed
            && ring.replacing()
            && !self
                .ask(
                    "Make a new account key?",
                    "Your account key was reset. A new key replaces it: every other device must be approved again, and keys only the old one held are lost.".into(),
                    "Make a new key",
                    true,
                )
                .await
        {
            return;
        }
        let keys = self.keys();
        let code: RefCell<Option<Zeroizing<String>>> = RefCell::default();
        self.run(|| async {
            *code.borrow_mut() = Some(keys.ring().set_up(&self.store, keys).await?);
            Ok(())
        })
        .await;
        if let Some(code) = code.take() {
            self.state(|g| {
                g.set_recovery_code(code.as_str().into());
                g.set_recovery_shown(g.get_recovery_shown().wrapping_add(1));
            });
        }
    }

    async fn replace(&self) {
        if self
            .ask(
                "Replace the account key?",
                "Use this only if no device can open your account key and the recovery code is lost. Everything encrypted end to end becomes unreadable, and every device must be approved again.".into(),
                "Replace",
                true,
            )
            .await
        {
            self.set_up(true).await;
        }
    }

    async fn reload(&self) {
        let keys = self.keys();
        self.run(|| keys.ring().load(&self.store, keys, false)).await;
    }

    async fn trust(&self) {
        let keys = self.keys();
        self.run(|| keys.ring().trust_approval(&self.store, keys)).await;
    }

    async fn recover(&self, code: Zeroizing<String>) {
        let keys = self.keys();
        self.run(|| keys.ring().recover(&self.store, keys, code.trim()))
            .await;
    }

    fn device(&self, id: &str) -> Option<Device> {
        let identity = self.keys().ring().identity()?;
        identity.devices.into_iter().find(|d| d.id == id)
    }

    fn member(&self, index: i32) -> Option<Member> {
        let index = usize::try_from(index).ok()?;
        self.members.borrow().get(index).cloned()
    }

    async fn approve(&self, id: &str, full: bool) {
        let Some(device) = self.device(id) else {
            return;
        };
        let ring = self.keys().ring();
        let (name, code) = match ring.approval(&device.id) {
            Ok(found) => found,
            Err(e) => return self.fail(&e.message()),
        };
        let reach = if full {
            "read, change and share your encrypted data, and approve other devices"
        } else {
            "read and change your encrypted data"
        };
        let body = format!(
            "Approve \u{201c}{name}\u{201d}? It will be able to {reach}.\n\nCheck that it shows this code:\n\n{code}\n\nIf the codes differ, cancel."
        );
        if !self.ask("Approve a device?", body, "Approve", false).await {
            return;
        }
        let keys = self.keys();
        self.run(|| keys.ring().approve(&self.store, keys, &device.id, full))
            .await;
    }

    async fn revoke(&self, id: &str) {
        let Some(device) = self.device(id) else {
            return;
        };
        let label = device_label(&device);
        let ok = self
            .ask(
                &format!("Revoke {label}?"),
                "Signs it out, replaces the account key and moves every encrypted collection to a new key, so what it kept opens nothing written later.".into(),
                "Revoke",
                true,
            )
            .await;
        if ok {
            let keys = self.keys();
            self.run(|| keys.ring().revoke(&self.store, keys, &device.id))
                .await;
        }
    }

    /// The collection behind a row: (extension, collection, shown name).
    fn collection(&self, extension: bool, index: i32) -> Option<(String, String, String)> {
        let index = usize::try_from(index).ok()?;
        if extension {
            let (id, name, collection) = self.extensions.borrow().get(index).cloned()?;
            Some((id, collection, name))
        } else {
            let (collection, label, _) = CORE_COLLECTIONS.get(index)?;
            Some((CORE.into(), (*collection).into(), (*label).into()))
        }
    }

    async fn move_to_new_key(&self, extension: bool, index: i32, turning_on: bool) {
        let Some((extension_id, collection, name)) = self.collection(extension, index) else {
            return;
        };
        let (title, body, action) = match (extension, turning_on) {
            (false, true) => (
                format!("Encrypt {} end to end?", name.to_lowercase()),
                format!(
                    "{} Every member's account key gets the key, and MCP clients and the AI assistant need a token that carries it.",
                    CORE_COLLECTIONS[index as usize].2
                ),
                "Encrypt",
            ),
            (false, false) => (
                format!("Move {} to a new key?", name.to_lowercase()),
                "Everything is re-encrypted on this device. Everyone who holds the current key gets the new one; a device or token signed out since then does not.".to_string(),
                "Move to a new key",
            ),
            (true, true) => (
                format!("Encrypt {name}'s {collection} end to end?"),
                "Records are encrypted on this device. The server can no longer search them or check them against the schema, and MCP clients need a token that carries the key. Every member's account key gets the key; devices you approved under Account key can open them.".to_string(),
                "Encrypt",
            ),
            (true, false) => (
                format!("Move {name}'s {collection} to a new key?"),
                "Records are re-encrypted on this device. Everyone who holds the current key gets the new one; a device or token signed out since then does not.".to_string(),
                "Move to a new key",
            ),
        };
        if !self.ask(&title, body, action, false).await {
            return;
        }
        let keys = self.keys();
        let left = Cell::new(0);
        self.run(|| async {
            left.set(
                keys.ring()
                    .move_to_new_key(&self.store, keys, &extension_id, &collection, &[])
                    .await?,
            );
            Ok(())
        })
        .await;
        let left = left.get();
        if left > 0 {
            let (tokens, them) = if left == 1 {
                ("A token".to_string(), "it")
            } else {
                (format!("{left} tokens"), "them")
            };
            self.tell(&format!(
                "{tokens} made before token signatures did not get the new key for {collection}. Make {them} again in Settings to keep using {collection} there."
            ));
        }
    }

    fn show_number(&self, index: i32) {
        let Some(member) = self.member(index) else {
            return;
        };
        if let Ok(number) = self.keys().ring().safety_number(&member.identity_id) {
            self.numbers
                .borrow_mut()
                .insert(member.identity_id.clone(), number);
            self.show();
        }
    }

    async fn verify(&self, index: i32) {
        let Some(member) = self.member(index) else {
            return;
        };
        let (name, number) = match self.keys().ring().verification(&member.identity_id) {
            Ok(found) => found,
            Err(e) => return self.fail(&e.message()),
        };
        let body = format!(
            "Compare this number with {name}, in person or on a call you trust. Their app shows the same number for you.\n\n{number}\n\nOnly confirm if every digit matches."
        );
        if !self
            .ask("Verify a member", body, "The numbers match", false)
            .await
        {
            return;
        }
        let keys = self.keys();
        self.run(|| keys.ring().verify_member(&self.store, keys, &member.identity_id))
            .await;
    }

    async fn share(&self, index: i32) {
        let Some(key_id) = self
            .member(index)
            .and_then(|m| m.keys.iter().find(|k| k.retired_at.is_none()).map(|k| k.id.clone()))
        else {
            return;
        };
        let keys = self.keys();
        self.run(|| async {
            keys.ring().share_with(&self.store, &key_id).await?;
            Ok(())
        })
        .await;
    }
}

fn device_label(d: &Device) -> String {
    if d.kind == "device" {
        d.name.clone().unwrap_or_else(|| "Device".into())
    } else {
        d.user_agent
            .as_deref()
            .unwrap_or("Browser")
            .chars()
            .take(60)
            .collect()
    }
}

fn member_row(m: &Member, verified: bool, number: Option<&String>) -> KeyMemberRow {
    let has_key = m.keys.iter().any(|k| k.retired_at.is_none());
    let hint = match (has_key, verified, number) {
        (false, _, _) => "No account key yet".to_string(),
        (true, true, Some(n)) => format!("Verified, {n}"),
        (true, true, None) => "Verified".to_string(),
        (true, false, Some(n)) => n.clone(),
        (true, false, None) => "Not verified".to_string(),
    };
    let label = m
        .name
        .clone()
        .or_else(|| m.email_address.clone())
        .unwrap_or_else(|| "Member".into());
    KeyMemberRow {
        label: label.into(),
        hint: hint.into(),
        has_key,
        number_shown: number.is_some(),
        verified,
    }
}

fn bind(tab: &Rc<Tab>, g: &AccountKeyState) {
    let t = tab.clone();
    g.on_start(move || {
        let t = t.clone();
        spawn(async move { t.start().await });
    });
    let t = tab.clone();
    g.on_set_up(move || {
        let t = t.clone();
        spawn(async move { t.set_up(false).await });
    });
    let t = tab.clone();
    g.on_replace(move || {
        let t = t.clone();
        spawn(async move { t.replace().await });
    });
    let t = tab.clone();
    g.on_check_again(move || {
        let t = t.clone();
        spawn(async move { t.reload().await });
    });
    let t = tab.clone();
    g.on_trust(move || {
        let t = t.clone();
        spawn(async move { t.trust().await });
    });
    let t = tab.clone();
    g.on_recover(move |code| {
        let t = t.clone();
        let code = Zeroizing::new(code.to_string());
        spawn(async move { t.recover(code).await });
    });
    let t = tab.clone();
    g.on_approve(move |id, full| {
        let t = t.clone();
        spawn(async move { t.approve(&id, full).await });
    });
    let t = tab.clone();
    g.on_revoke(move |id| {
        let t = t.clone();
        spawn(async move { t.revoke(&id).await });
    });
    let t = tab.clone();
    g.on_encrypt(move |extension, i| {
        let t = t.clone();
        spawn(async move { t.move_to_new_key(extension, i, true).await });
    });
    let t = tab.clone();
    g.on_rekey(move |extension, i| {
        let t = t.clone();
        spawn(async move { t.move_to_new_key(extension, i, false).await });
    });
    let t = tab.clone();
    g.on_show_number(move |i| t.show_number(i));
    let t = tab.clone();
    g.on_verify(move |i| {
        let t = t.clone();
        spawn(async move { t.verify(i).await });
    });
    let t = tab.clone();
    g.on_share(move |i| {
        let t = t.clone();
        spawn(async move { t.share(i).await });
    });
    let window = tab.window.clone();
    g.on_recovery_closed(move || {
        if let Some(w) = window.upgrade() {
            w.global::<AccountKeyState>()
                .set_recovery_code(SharedString::new());
        }
    });
}
