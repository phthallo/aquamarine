//! Settings, AI, History (docs/behaviour/ai/ai-history.md): the past AI bar
//! conversations as the server lists them, newest first. One opens to its
//! runs in the AI bar's run view, without Accept, Skip or Undo.

use std::cell::RefCell;
use std::collections::HashSet;
use std::rc::Rc;

use aquamarine_core::api::ai::{Conversation, Run};
use chrono::{DateTime, Local};
use slint::{ComponentHandle, Model, SharedString};

use super::ai::model;
use super::{note, spawn};
use crate::ai_bar::run_row;
use crate::fields::{Ask, confirm};
use crate::screens::Context;
use crate::{
    AiActionRow, AiConversationRow, AiRunRow, AiSettingsState, AppStore, AppWindow, ToastKind,
};

pub(super) fn show(window: &AppWindow, cx: &Context) {
    let history = Rc::new(History {
        window: window.as_weak(),
        store: cx.store.clone(),
        list: RefCell::default(),
        open: RefCell::default(),
    });
    let g = window.global::<AiSettingsState>();
    g.set_history_loading(true);
    g.set_conversations(model(Vec::new()));
    let h = history.clone();
    g.on_conversation_pressed(move |id| {
        let h = h.clone();
        spawn(async move { h.pressed(&id).await });
    });
    let h = history.clone();
    g.on_remove_conversation(move |id| {
        let h = h.clone();
        spawn(async move { h.remove(&id).await });
    });
    spawn(async move { history.load().await });
}

struct History {
    window: slint::Weak<AppWindow>,
    store: Rc<AppStore>,
    list: RefCell<Vec<Conversation>>,
    /// The conversation shown, with its runs.
    open: RefCell<Option<(String, Vec<Run>)>>,
}

impl History {
    fn fail(&self, message: &str) {
        if let Some(window) = self.window.upgrade() {
            note(&window, message, ToastKind::Error);
        }
    }

    async fn load(&self) {
        match self.store.ai_conversations().await {
            Ok(list) => *self.list.borrow_mut() = list,
            Err(e) => self.fail(&e.message),
        }
        if let Some(window) = self.window.upgrade() {
            window
                .global::<AiSettingsState>()
                .set_history_loading(false);
        }
        self.draw();
    }

    fn draw(&self) {
        let twelve_hour = self
            .store
            .me()
            .and_then(|me| me.account.preferences.get("time_format").cloned())
            .is_some_and(|f| f == "12h");
        let open = self.open.borrow();
        let rows: Vec<AiConversationRow> = self
            .list
            .borrow()
            .iter()
            .map(|c| {
                let runs = open
                    .as_ref()
                    .filter(|(id, _)| *id == c.id)
                    .map(|(_, runs)| runs.iter().map(past_run).collect());
                AiConversationRow {
                    id: c.id.as_str().into(),
                    prompt: c.prompt.as_str().into(),
                    hint: hint(c, twelve_hour).into(),
                    open: runs.is_some(),
                    runs: model(runs.unwrap_or_default()),
                }
            })
            .collect();
        drop(open);
        if let Some(window) = self.window.upgrade() {
            window
                .global::<AiSettingsState>()
                .set_conversations(model(rows));
        }
    }

    /// Shows the conversation's runs, or hides them when shown.
    async fn pressed(&self, id: &str) {
        let shown = self.open.borrow().as_ref().is_some_and(|(open, _)| open == id);
        if shown {
            *self.open.borrow_mut() = None;
        } else {
            match self.store.ai_conversation(id).await {
                Ok(runs) => *self.open.borrow_mut() = Some((id.to_string(), runs)),
                Err(e) => self.fail(&e.message),
            }
        }
        self.draw();
    }

    async fn remove(&self, id: &str) {
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let ask = Ask {
            title: "Delete this conversation?".into(),
            body: "Changes you accepted stay.".into(),
            action: "Delete".into(),
            danger: true,
        };
        let confirmed = confirm(&window, ask).await;
        drop(window);
        if !confirmed {
            return;
        }
        if let Err(e) = self.store.delete_ai_conversation(id).await {
            self.fail(&e.message);
            return;
        }
        self.list.borrow_mut().retain(|c| c.id != id);
        let mut open = self.open.borrow_mut();
        if open.as_ref().is_some_and(|(open, _)| open == id) {
            *open = None;
        }
        drop(open);
        self.draw();
    }
}

/// "12 Nov 2026 09:11", with " · 2 messages" for a longer conversation.
fn hint(c: &Conversation, twelve_hour: bool) -> String {
    let when = DateTime::parse_from_rfc3339(&c.created_at)
        .map(|at| {
            let at = at.with_timezone(&Local);
            let time = if twelve_hour { "%-I:%M %p" } else { "%H:%M" };
            at.format(&format!("%-d %b %Y {time}")).to_string()
        })
        .unwrap_or_default();
    if c.runs > 1 {
        format!("{when} · {} messages", c.runs)
    } else {
        when
    }
}

/// The run as the AI bar draws it, with nothing left to decide: an action
/// still proposed shows "Not accepted".
fn past_run(run: &Run) -> AiRunRow {
    let row = run_row(run, &HashSet::new());
    let actions: Vec<AiActionRow> = row
        .actions
        .iter()
        .map(|mut action| {
            action.can_decide = false;
            action.can_undo = false;
            action.details_open = false;
            if action.status.is_empty() {
                action.status = SharedString::from("Not accepted");
            }
            action
        })
        .collect();
    AiRunRow {
        actions: model(actions),
        ..row
    }
}
