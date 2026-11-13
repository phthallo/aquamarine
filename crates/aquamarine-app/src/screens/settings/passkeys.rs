//! The Passkeys group of the Account tab
//! (docs/behaviour/settings/passkeys-and-devices.md), in
//! ui/settings/passkeys.slint: rename and remove. Adding one needs a
//! platform WebAuthn bridge this app does not have yet.

use std::cell::RefCell;
use std::rc::Rc;

use aquamarine_core::api::settings::Passkey;
use slint::{ComponentHandle, Model, ModelRc, SharedString, VecModel};

use super::{note, spawn};
use crate::fields::{Ask, confirm};
use crate::publish::ago;
use crate::{AppStore, AppWindow, PasskeyRow, PasskeysState, ToastKind};

/// The longest name the field sends; the server takes 80.
const NAME_LENGTH: usize = 60;

pub(super) fn fill(window: &AppWindow, store: Rc<AppStore>) {
    let passkeys = Rc::new(Passkeys {
        window: window.as_weak(),
        store,
        list: RefCell::default(),
        rows: Rc::new(VecModel::default()),
        sent: RefCell::default(),
    });
    let g = window.global::<PasskeysState>();
    g.set_loading(true);
    g.set_problem(SharedString::new());
    g.set_rows(ModelRc::from(passkeys.rows.clone()));
    bind(&passkeys, &g);
    spawn(async move { passkeys.load().await });
}

struct Passkeys {
    window: slint::Weak<AppWindow>,
    store: Rc<AppStore>,
    list: RefCell<Vec<Passkey>>,
    rows: Rc<VecModel<PasskeyRow>>,
    /// The passkey id and name of the last rename sent and not accepted.
    sent: RefCell<Option<(String, String)>>,
}

impl Passkeys {
    fn fail(&self, message: &str) {
        if let Some(window) = self.window.upgrade() {
            note(&window, message, ToastKind::Error);
        }
    }

    async fn load(&self) {
        let read = self.store.passkeys().await;
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let g = window.global::<PasskeysState>();
        g.set_loading(false);
        match read {
            Ok(list) => {
                self.rows.set_vec(list.iter().map(row).collect::<Vec<_>>());
                *self.list.borrow_mut() = list;
            }
            Err(e) => g.set_problem(e.message.into()),
        }
    }

    fn passkey(&self, index: i32) -> Option<(usize, Passkey)> {
        let index = usize::try_from(index).ok()?;
        Some((index, self.list.borrow().get(index)?.clone()))
    }

    /// Sends the name in row `index`'s field. Blank or unchanged sends
    /// nothing, and Enter then focus leaving send the same name once.
    async fn rename(&self, index: i32) {
        let Some((i, passkey)) = self.passkey(index) else {
            return;
        };
        let Some(shown) = self.rows.row_data(i) else {
            return;
        };
        let name: String = shown.name.trim().chars().take(NAME_LENGTH).collect();
        let attempt = (passkey.id.clone(), name.clone());
        if name.is_empty() || name == passkey.name || self.sent.borrow().as_ref() == Some(&attempt)
        {
            return;
        }
        *self.sent.borrow_mut() = Some(attempt);
        match self.store.rename_passkey(&passkey.id, &name).await {
            Ok(saved) => {
                *self.sent.borrow_mut() = None;
                let mut list = self.list.borrow_mut();
                if let Some(i) = list.iter().position(|p| p.id == saved.id) {
                    self.rows.set_row_data(i, row(&saved));
                    list[i] = saved;
                }
            }
            Err(e) => self.fail(&e.message),
        }
    }

    async fn remove(&self, index: i32) {
        let Some((_, passkey)) = self.passkey(index) else {
            return;
        };
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let ask = Ask {
            title: format!("Remove {}?", passkey.name),
            body: "You can still sign in with an email code.".into(),
            action: "Remove".into(),
            danger: true,
        };
        if !confirm(&window, ask).await {
            return;
        }
        match self.store.delete_passkey(&passkey.id).await {
            Ok(()) => {
                let mut list = self.list.borrow_mut();
                if let Some(i) = list.iter().position(|p| p.id == passkey.id) {
                    list.remove(i);
                    self.rows.remove(i);
                }
            }
            Err(e) => self.fail(&e.message),
        }
    }
}

fn row(passkey: &Passkey) -> PasskeyRow {
    PasskeyRow {
        saved: passkey.name.as_str().into(),
        name: passkey.name.as_str().into(),
        added: ago(&passkey.created_at)
            .map(|ago| format!("added {ago}"))
            .unwrap_or_default()
            .into(),
    }
}

fn bind(passkeys: &Rc<Passkeys>, g: &PasskeysState) {
    let p = passkeys.clone();
    g.on_renamed(move |i| {
        let p = p.clone();
        spawn(async move { p.rename(i).await });
    });
    let p = passkeys.clone();
    g.on_remove(move |i| {
        let p = p.clone();
        spawn(async move { p.remove(i).await });
    });
}
