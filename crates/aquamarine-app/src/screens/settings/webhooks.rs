//! The Webhooks group of the Integrations tab
//! (docs/behaviour/settings/webhooks.md), in ui/settings/webhooks.slint.
//! Nothing is queued; a new webhook's secret is shown until the tab is left.

use std::cell::RefCell;
use std::rc::Rc;

use aquamarine_core::api::settings::{Webhook, WebhookInput};
use aquamarine_kit::CheckOption;
use slint::{ComponentHandle, ModelRc, SharedString, VecModel};

use super::{note, spawn};
use crate::fields::{Ask, confirm};
use crate::{AppStore, AppWindow, ToastKind, WebhookRow, WebhooksState};

/// The server's `Webhook::EVENTS`.
const EVENTS: [&str; 6] = [
    "task.created",
    "task.updated",
    "task.completed",
    "page.updated",
    "routine_run.finished",
    "focus_session.finished",
];

/// Clears the group and reads the webhooks.
pub(super) fn fill(window: &AppWindow, store: Rc<AppStore>) {
    let webhooks = Rc::new(Webhooks {
        window: window.as_weak(),
        store,
        list: RefCell::default(),
        events: RefCell::new([true; EVENTS.len()]),
    });
    let g = window.global::<WebhooksState>();
    g.set_secret(SharedString::new());
    g.set_address(SharedString::new());
    g.set_adding(false);
    webhooks.show();
    bind(&webhooks, &g);
    spawn(async move { webhooks.load().await });
}

struct Webhooks {
    window: slint::Weak<AppWindow>,
    store: Rc<AppStore>,
    list: RefCell<Vec<Webhook>>,
    /// Which events the new webhook sends.
    events: RefCell<[bool; EVENTS.len()]>,
}

impl Webhooks {
    fn state(&self, f: impl FnOnce(&WebhooksState)) {
        if let Some(window) = self.window.upgrade() {
            f(&window.global::<WebhooksState>());
        }
    }

    fn fail(&self, message: &str) {
        if let Some(window) = self.window.upgrade() {
            note(&window, message, ToastKind::Error);
        }
    }

    async fn load(&self) {
        match self.store.webhooks().await {
            Ok(list) => *self.list.borrow_mut() = list,
            Err(e) => self.fail(&e.message),
        }
        self.show();
    }

    fn show(&self) {
        let rows: Vec<WebhookRow> = self.list.borrow().iter().map(row).collect();
        let events: Vec<CheckOption> = EVENTS
            .iter()
            .zip(self.events.borrow().iter())
            .map(|(event, on)| CheckOption {
                label: (*event).into(),
                hint: SharedString::new(),
                checked: *on,
                disabled: false,
            })
            .collect();
        self.state(|g| {
            g.set_rows(ModelRc::new(VecModel::from(rows)));
            g.set_events(ModelRc::new(VecModel::from(events)));
        });
    }

    fn webhook(&self, index: i32) -> Option<Webhook> {
        let index = usize::try_from(index).ok()?;
        self.list.borrow().get(index).cloned()
    }

    fn replace(&self, saved: Webhook) {
        if let Some(w) = self.list.borrow_mut().iter_mut().find(|w| w.id == saved.id) {
            *w = saved;
        }
        self.show();
    }

    async fn add(&self) {
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let g = window.global::<WebhooksState>();
        let url = g.get_address().trim().to_string();
        if url.is_empty() || g.get_adding() {
            return;
        }
        let events: Vec<String> = EVENTS
            .iter()
            .zip(self.events.borrow().iter())
            .filter(|(_, on)| **on)
            .map(|(event, _)| (*event).to_string())
            .collect();
        g.set_adding(true);
        let input = WebhookInput {
            url: Some(url),
            enabled: None,
            events: Some(events),
        };
        let answer = self.store.create_webhook(&input).await;
        self.state(|g| g.set_adding(false));
        match answer {
            Ok(mut webhook) => {
                let secret = webhook.secret.take().unwrap_or_default();
                self.list.borrow_mut().push(webhook);
                self.show();
                self.state(|g| {
                    g.set_secret(secret.into());
                    g.set_address(SharedString::new());
                    g.set_added(g.get_added().wrapping_add(1));
                });
            }
            Err(e) => self.fail(&e.message),
        }
    }

    async fn toggle(&self, index: i32) {
        let Some(webhook) = self.webhook(index) else {
            return;
        };
        let input = WebhookInput {
            url: None,
            enabled: Some(!webhook.enabled),
            events: None,
        };
        match self.store.update_webhook(&webhook.id, &input).await {
            Ok(saved) => self.replace(saved),
            Err(e) => self.fail(&e.message),
        }
    }

    async fn remove(&self, index: i32) {
        let Some(webhook) = self.webhook(index) else {
            return;
        };
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let ask = Ask {
            title: "Remove this webhook?".into(),
            body: webhook.url.clone(),
            action: "Remove".into(),
            danger: true,
        };
        if !confirm(&window, ask).await {
            return;
        }
        match self.store.delete_webhook(&webhook.id).await {
            Ok(()) => {
                self.list.borrow_mut().retain(|w| w.id != webhook.id);
                self.show();
            }
            Err(e) => self.fail(&e.message),
        }
    }
}

fn row(w: &Webhook) -> WebhookRow {
    let hint: Vec<&str> = (!w.enabled)
        .then_some("disabled")
        .into_iter()
        .chain(w.events.iter().map(String::as_str))
        .collect();
    WebhookRow {
        url: w.url.as_str().into(),
        hint: hint.join(", ").into(),
        enabled: w.enabled,
    }
}

fn bind(webhooks: &Rc<Webhooks>, g: &WebhooksState) {
    let w = webhooks.clone();
    g.on_add(move || {
        let w = w.clone();
        spawn(async move { w.add().await });
    });
    let w = webhooks.clone();
    g.on_event_toggled(move |i, on| {
        let mut events = w.events.borrow_mut();
        if let Some(event) = usize::try_from(i).ok().and_then(|i| events.get_mut(i)) {
            *event = on;
        }
    });
    let w = webhooks.clone();
    g.on_toggle(move |i| {
        let w = w.clone();
        spawn(async move { w.toggle(i).await });
    });
    let w = webhooks.clone();
    g.on_remove(move |i| {
        let w = w.clone();
        spawn(async move { w.remove(i).await });
    });
}
