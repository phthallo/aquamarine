//! The Ask tab's "Anthropic API key" row (docs/behaviour/settings/ask-key.md)
//! over `AskKeyState` in ui/settings/ask_key.slint. The key goes straight
//! to the server and is held only in the field, never in the store.

use std::rc::Rc;

use aquamarine_core::api::settings::{AskSettings, AskSettingsInput};
use slint::{ComponentHandle, SharedString};

use super::{note, spawn};
use crate::screens::Context;
use crate::{AppStore, AppWindow, AskKeyState, ToastKind};

const HINT: &str = "Only used for questions typed on the Ask page.";

/// Shows the row when `shown`, reading whether a key is saved.
pub(super) fn show(window: &AppWindow, cx: &Context, shown: bool) {
    let g = window.global::<AskKeyState>();
    g.set_shown(shown);
    if !shown {
        return;
    }
    let row = Rc::new(KeyRow {
        window: window.as_weak(),
        store: cx.store.clone(),
    });
    g.set_hint(SharedString::new());
    g.set_key(SharedString::new());
    g.set_key_set(false);
    g.set_saving(false);
    let r = row.clone();
    g.on_save(move || {
        let r = r.clone();
        spawn(async move { r.save().await });
    });
    let r = row.clone();
    g.on_remove(move || {
        let r = r.clone();
        spawn(async move { r.remove().await });
    });
    spawn(async move { row.load().await });
}

struct KeyRow {
    window: slint::Weak<AppWindow>,
    store: Rc<AppStore>,
}

impl KeyRow {
    fn state(&self, f: impl FnOnce(&AskKeyState)) {
        if let Some(window) = self.window.upgrade() {
            f(&window.global::<AskKeyState>());
        }
    }

    fn note(&self, text: &str, kind: ToastKind) {
        if let Some(window) = self.window.upgrade() {
            note(&window, text, kind);
        }
    }

    async fn load(&self) {
        match self.store.ask_settings().await {
            Ok(settings) => self.put(&settings),
            Err(e) => self.state(|g| g.set_hint(e.message.as_str().into())),
        }
    }

    fn put(&self, settings: &AskSettings) {
        let hint = match (settings.key_set, settings.key_hint.as_deref()) {
            (true, Some(ending)) => format!("Saved key ending {ending}. {HINT}"),
            _ => HINT.to_string(),
        };
        self.state(|g| {
            g.set_key_set(settings.key_set);
            g.set_hint(hint.into());
        });
    }

    /// Sends the trimmed key; a blank one is never sent. A refused key
    /// stays in the field.
    async fn save(&self) {
        let mut key = String::new();
        self.state(|g| {
            if !g.get_saving() {
                key = g.get_key().trim().to_string();
            }
        });
        if key.is_empty() {
            return;
        }
        self.state(|g| g.set_saving(true));
        let input = AskSettingsInput {
            ai_api_key: Some(key),
            ..AskSettingsInput::default()
        };
        let answer = self.store.update_ask_settings(&input).await;
        self.state(|g| g.set_saving(false));
        match answer {
            Ok(settings) => {
                self.put(&settings);
                self.state(|g| g.set_key(SharedString::new()));
                self.note("Key saved", ToastKind::Info);
            }
            Err(e) => self.note(&e.message, ToastKind::Error),
        }
    }

    async fn remove(&self) {
        let input = AskSettingsInput {
            clear_key: Some(true),
            ..AskSettingsInput::default()
        };
        match self.store.update_ask_settings(&input).await {
            Ok(settings) => self.put(&settings),
            Err(e) => self.note(&e.message, ToastKind::Error),
        }
    }
}
