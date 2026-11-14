//! The Connections group of the Integrations tab
//! (docs/behaviour/settings/connections.md), in
//! ui/settings/connections.slint. "Connect" opens the provider's sign-in in
//! the system browser; the list is read again the first time the window is
//! active after that, which is when the person comes back from it.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use aquamarine_core::api::settings::{Connection, ConnectionUpdate};
use serde_json::{Map, Value};
use slint::{ComponentHandle, ModelRc, SharedString, VecModel};

use super::{note, spawn};
use crate::browser::Browser;
use crate::fields::{Ask, confirm};
use crate::publish::ago;
use crate::{
    AppStore, AppWindow, ConnectionRow, ConnectionSettingRow, ConnectionsState, ToastKind,
};

/// Clears the group and reads the providers.
pub(super) fn fill(window: &AppWindow, store: Rc<AppStore>, browser: Rc<dyn Browser>) {
    let connections = Rc::new(Connections {
        window: window.as_weak(),
        store,
        browser,
        list: RefCell::default(),
        away: Cell::new(false),
    });
    let g = window.global::<ConnectionsState>();
    g.set_problem(SharedString::new());
    connections.show();
    bind(&connections, &g);
    spawn(async move { connections.load().await });
}

struct Connections {
    window: slint::Weak<AppWindow>,
    store: Rc<AppStore>,
    browser: Rc<dyn Browser>,
    list: RefCell<Vec<Connection>>,
    /// The browser was opened to connect and the window has not been
    /// active since.
    away: Cell<bool>,
}

impl Connections {
    fn state(&self, f: impl FnOnce(&ConnectionsState)) {
        if let Some(window) = self.window.upgrade() {
            f(&window.global::<ConnectionsState>());
        }
    }

    fn say(&self, message: &str, kind: ToastKind) {
        if let Some(window) = self.window.upgrade() {
            note(&window, message, kind);
        }
    }

    async fn load(&self) {
        match self.store.connections().await {
            Ok(list) => {
                *self.list.borrow_mut() = list;
                self.state(|g| g.set_problem(SharedString::new()));
            }
            Err(e) => self.state(|g| g.set_problem(e.message.into())),
        }
        self.show();
    }

    fn show(&self) {
        let rows: Vec<ConnectionRow> = self.list.borrow().iter().map(row).collect();
        self.state(|g| g.set_rows(ModelRc::new(VecModel::from(rows))));
    }

    fn provider(&self, index: i32) -> Option<Connection> {
        let index = usize::try_from(index).ok()?;
        self.list.borrow().get(index).cloned()
    }

    fn replace(&self, saved: Connection) {
        if let Some(c) = self
            .list
            .borrow_mut()
            .iter_mut()
            .find(|c| c.provider == saved.provider)
        {
            *c = saved;
        }
        self.show();
    }

    async fn connect(&self, index: i32) {
        let Some(provider) = self.provider(index) else {
            return;
        };
        let opened = match self.store.connect(&provider.provider).await {
            Ok(redirect) => self.browser.sign_in(&redirect.url),
            Err(e) => Err(e.message),
        };
        match opened {
            Ok(()) => self.away.set(true),
            Err(message) => self.say(&message, ToastKind::Error),
        }
    }

    async fn returned(&self) {
        if self.away.replace(false) {
            self.load().await;
        }
    }

    async fn sync(&self, index: i32) {
        let Some(provider) = self.provider(index) else {
            return;
        };
        match self.store.sync_connection(&provider.provider).await {
            Ok(()) => self.say("Sync started", ToastKind::Info),
            Err(e) => self.say(&e.message, ToastKind::Error),
        }
    }

    async fn disconnect(&self, index: i32) {
        let Some(provider) = self.provider(index) else {
            return;
        };
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let ask = Ask {
            title: format!("Disconnect {}?", provider.name),
            body: "Synced items stay.".into(),
            action: "Disconnect".into(),
            danger: true,
        };
        if !confirm(&window, ask).await {
            return;
        }
        match self.store.disconnect(&provider.provider).await {
            Ok(()) => self.replace(Connection {
                connection: None,
                ..provider
            }),
            Err(e) => self.say(&e.message, ToastKind::Error),
        }
    }

    /// Saves setting `setting` of provider `index`: the text of a text
    /// setting, or `checked` of a tick box. An unchanged text is not sent.
    async fn set(&self, index: i32, setting: i32, text: &str, checked: bool) {
        let Some(provider) = self.provider(index) else {
            return;
        };
        let (Some(spec), Some(current)) = (
            usize::try_from(setting)
                .ok()
                .and_then(|i| provider.settings.get(i)),
            provider.connection.as_ref(),
        ) else {
            return;
        };
        let value = if spec.kind == "boolean" {
            Value::Bool(checked)
        } else {
            Value::String(text.to_string())
        };
        let saved = current.settings.get(&spec.key).unwrap_or(&spec.default);
        if *saved == value {
            return;
        }
        let update = ConnectionUpdate {
            settings: Map::from_iter([(spec.key.clone(), value)]),
        };
        match self
            .store
            .update_connection(&provider.provider, &update)
            .await
        {
            Ok(saved) => self.replace(saved),
            Err(e) => {
                self.say(&e.message, ToastKind::Error);
                // Puts the saved value back in the control.
                self.show();
            }
        }
    }
}

fn row(c: &Connection) -> ConnectionRow {
    let Some(state) = &c.connection else {
        return ConnectionRow {
            label: c.name.as_str().into(),
            hint: c.summary.as_str().into(),
            connected: false,
            configured: c.configured,
            settings: ModelRc::default(),
        };
    };
    let mut hint = Vec::new();
    if let Some(team) = &state.team_name {
        hint.push(format!("{team}."));
    }
    hint.push(match state.last_synced_at.as_deref().and_then(ago) {
        Some(ago) => format!("Synced {ago}."),
        None => "Not synced yet.".into(),
    });
    if let Some(error) = &state.last_error {
        hint.push(error.clone());
    }
    let settings: Vec<ConnectionSettingRow> = c
        .settings
        .iter()
        .map(|spec| {
            let value = state.settings.get(&spec.key).unwrap_or(&spec.default);
            ConnectionSettingRow {
                label: spec.label.as_str().into(),
                boolean: spec.kind == "boolean",
                checked: value.as_bool() == Some(true),
                text: value.as_str().unwrap_or_default().into(),
            }
        })
        .collect();
    ConnectionRow {
        label: format!("{} ({})", c.name, state.status).into(),
        hint: hint.join(" ").into(),
        connected: true,
        configured: c.configured,
        settings: ModelRc::new(VecModel::from(settings)),
    }
}

fn bind(connections: &Rc<Connections>, g: &ConnectionsState) {
    let c = connections.clone();
    g.on_connect(move |i| {
        let c = c.clone();
        spawn(async move { c.connect(i).await });
    });
    let c = connections.clone();
    g.on_returned(move || {
        let c = c.clone();
        spawn(async move { c.returned().await });
    });
    let c = connections.clone();
    g.on_sync(move |i| {
        let c = c.clone();
        spawn(async move { c.sync(i).await });
    });
    let c = connections.clone();
    g.on_disconnect(move |i| {
        let c = c.clone();
        spawn(async move { c.disconnect(i).await });
    });
    let c = connections.clone();
    g.on_setting_changed(move |i, setting, text, checked| {
        let c = c.clone();
        spawn(async move { c.set(i, setting, &text, checked).await });
    });
}
