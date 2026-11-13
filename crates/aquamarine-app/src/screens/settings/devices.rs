//! The Devices group of the Account tab
//! (docs/behaviour/settings/passkeys-and-devices.md), in
//! ui/settings/devices.slint: device tokens and browser sessions with Sign
//! out, a new token shown once, and how far each device is approved for the
//! account key (docs/behaviour/encryption/approve-a-device.md), with this
//! device's pairing code while it waits. Nothing is queued.

use std::cell::RefCell;
use std::rc::Rc;

use aquamarine_core::api::keys::IdentityIndex;
use aquamarine_core::api::settings::{Session, SessionInput};
use aquamarine_core::approval;
use chrono::{DateTime, Local};
use slint::{ComponentHandle, ModelRc, SharedString, VecModel};

use super::{note, spawn};
use crate::fields::{Ask, confirm};
use crate::publish::ago;
use crate::{AppStore, AppWindow, DeviceRow, DevicesState, ToastKind};

/// The longest device name the field sends.
const NAME_LENGTH: usize = 60;

/// Clears the group, dropping a token shown before, and reads the lists.
pub(super) fn fill(window: &AppWindow, store: Rc<AppStore>) {
    let devices = Rc::new(Devices {
        window: window.as_weak(),
        store,
        list: RefCell::default(),
        identity: RefCell::default(),
    });
    let g = window.global::<DevicesState>();
    g.set_problem(SharedString::new());
    g.set_token(SharedString::new());
    g.set_name(SharedString::new());
    g.set_creating(false);
    g.set_pairing_code(SharedString::new());
    devices.show();
    bind(&devices, &g);
    spawn(async move { devices.load().await });
}

struct Devices {
    window: slint::Weak<AppWindow>,
    store: Rc<AppStore>,
    list: RefCell<Vec<Session>>,
    /// The account key's devices; `None` when it could not be read, such
    /// as before the person has an account key.
    identity: RefCell<Option<IdentityIndex>>,
}

impl Devices {
    fn fail(&self, message: &str) {
        if let Some(window) = self.window.upgrade() {
            note(&window, message, ToastKind::Error);
        }
    }

    async fn load(&self) {
        match self.store.devices().await {
            Ok(list) => *self.list.borrow_mut() = list,
            Err(e) => {
                if let Some(window) = self.window.upgrade() {
                    window
                        .global::<DevicesState>()
                        .set_problem(e.message.into());
                }
            }
        }
        self.show();
        self.load_identity().await;
    }

    async fn load_identity(&self) {
        *self.identity.borrow_mut() = self.store.identity_keys().await.ok();
        self.show();
    }

    fn show(&self) {
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let list = self.list.borrow();
        let identity = self.identity.borrow();
        let rows = |kind: &str| -> Vec<DeviceRow> {
            list.iter()
                .enumerate()
                .filter(|(_, s)| s.kind == kind)
                .map(|(i, s)| DeviceRow {
                    index: i as i32,
                    label: label(s).into(),
                    hint: hint(s, identity.as_ref()).into(),
                    current: s.current,
                })
                .collect()
        };
        let g = window.global::<DevicesState>();
        g.set_devices(ModelRc::new(VecModel::from(rows("device"))));
        g.set_browsers(ModelRc::new(VecModel::from(rows("browser"))));
        g.set_pairing_code(waiting_code(identity.as_ref()).unwrap_or_default().into());
    }

    async fn create(&self) {
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let g = window.global::<DevicesState>();
        if g.get_creating() {
            return;
        }
        let name: String = g.get_name().trim().chars().take(NAME_LENGTH).collect();
        let input = SessionInput {
            name: (!name.is_empty()).then_some(name),
            ..SessionInput::default()
        };
        g.set_creating(true);
        let answer = self.store.create_device(&input).await;
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let g = window.global::<DevicesState>();
        g.set_creating(false);
        match answer {
            Ok(made) => {
                g.set_token(made.token.unwrap_or_default().into());
                g.set_name(SharedString::new());
                self.list.borrow_mut().insert(0, made.session);
                self.show();
            }
            Err(e) => self.fail(&e.message),
        }
    }

    async fn sign_out(&self, index: i32) {
        let Some(session) = usize::try_from(index)
            .ok()
            .and_then(|i| self.list.borrow().get(i).cloned())
        else {
            return;
        };
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let holds_key = self
            .identity
            .borrow()
            .as_ref()
            .is_some_and(|x| x.devices.iter().any(|d| d.id == session.id && d.approved));
        let body = if holds_key {
            "This device was approved for the account key and may still hold it. To cut it off from encrypted data, revoke it under Account key instead."
        } else {
            ""
        };
        let ask = Ask {
            title: format!("Sign out {}?", label(&session)),
            body: body.into(),
            action: "Sign out".into(),
            danger: true,
        };
        if !confirm(&window, ask).await {
            return;
        }
        match self.store.delete_device(&session.id).await {
            Ok(()) => {
                self.list.borrow_mut().retain(|s| s.id != session.id);
                self.show();
            }
            Err(e) => self.fail(&e.message),
        }
    }
}

fn label(session: &Session) -> String {
    if session.kind == "browser" {
        let agent = session.user_agent.as_deref().unwrap_or("Browser");
        return agent.chars().take(60).collect();
    }
    session.name.clone().unwrap_or_else(|| "Device".into())
}

fn hint(session: &Session, identity: Option<&IdentityIndex>) -> String {
    let mut parts = Vec::new();
    if session.kind == "browser"
        && let Some(address) = &session.ip_address
    {
        parts.push(address.clone());
    }
    if let Some(added) = ago(&session.created_at) {
        parts.push(format!("added {added}"));
    }
    if let Some(used) = session.last_used_at.as_deref().and_then(ago) {
        match &session.last_used_ip {
            Some(address) => parts.push(format!("used {used} from {address}")),
            None => parts.push(format!("used {used}")),
        }
    }
    if let Some(date) = session.expires_at.as_deref().and_then(date) {
        parts.push(format!("expires {date}"));
    }
    if !session.collection_keys.is_empty() {
        let held: Vec<String> = session
            .collection_keys
            .iter()
            .map(|k| format!("{}/{}", k.extension_id, k.collection))
            .collect();
        parts.push(format!("keys for {}", held.join(", ")));
    }
    if let Some(device) = identity.and_then(|x| x.devices.iter().find(|d| d.id == session.id)) {
        parts.push(
            match (device.approved, device.signing) {
                (true, true) => "holds the whole account key",
                (true, false) => "reads and writes encrypted data",
                (false, _) => "not approved for the account key",
            }
            .into(),
        );
    }
    if session.current {
        parts.push("this one".into());
    }
    parts.join(", ")
}

/// This device's pairing code while it is registered for the account key
/// and not approved.
fn waiting_code(identity: Option<&IdentityIndex>) -> Option<String> {
    let identity = identity?;
    let key = identity.current()?;
    let this = identity.devices.iter().find(|d| d.current && !d.approved)?;
    Some(approval::pairing_code(key, this))
}

fn date(at: &str) -> Option<String> {
    let at = DateTime::parse_from_rfc3339(at).ok()?.with_timezone(&Local);
    Some(at.format("%-d %b %Y").to_string())
}

fn bind(devices: &Rc<Devices>, g: &DevicesState) {
    let d = devices.clone();
    g.on_create(move || {
        let d = d.clone();
        spawn(async move { d.create().await });
    });
    let d = devices.clone();
    g.on_sign_out(move |i| {
        let d = d.clone();
        spawn(async move { d.sign_out(i).await });
    });
    let d = devices.clone();
    g.on_check_again(move || {
        let d = d.clone();
        spawn(async move { d.load_identity().await });
    });
}
