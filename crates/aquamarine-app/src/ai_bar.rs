//! The AI bar (docs/behaviour/ai/ai-bar.md) and its proposed actions
//! (ai/proposed-actions.md). The window hosts it once (`AiBarHost` in
//! app.slint). `shell::ask_ai` opens it through `AiBarState.open(route,
//! selection)`; it opens only for a user who turned AI on.
//!
//! Each opening starts a new conversation. A run is started on the server
//! and asked for again until it is no longer running; actions are accepted,
//! skipped and undone on the server, which runs the tool, and the change
//! then arrives with a sync.

use std::cell::{Cell, RefCell};
use std::collections::HashSet;
use std::rc::{Rc, Weak};
use std::time::Duration;

use aquamarine_core::api::ai::{Action, ActionConflict, NewRun, Run, RunContext};
use aquamarine_core::store::ApiError;
use aquamarine_kit::Fact;
use serde_json::Value;
use slint::{ComponentHandle, Model, ModelRc, SharedString, VecModel};

use crate::gate::sleep;
use crate::route::Route;
use crate::screens::{Context, markdown_blocks};
use crate::{AiActionRow, AiBarState, AiRunRow, AppState, AppWindow, shell};

/// The selected text sent with a question, at most.
const SELECTION_LIMIT: usize = 8000;
/// A run is asked for again after this, then every `POLL_EVERY`.
const FIRST_POLL: Duration = Duration::from_millis(300);
const POLL_EVERY: Duration = Duration::from_secs(1);

/// Connects `AiBarState`'s callbacks to one bar for the window.
pub(crate) fn connect(state: &Rc<AppState>, window: &AppWindow) {
    let bar = Rc::new(Bar {
        app: Rc::downgrade(state),
        window: window.as_weak(),
        session: RefCell::new(None),
        generation: Cell::new(0),
        runs: RefCell::new(Vec::new()),
        rows: Rc::new(VecModel::default()),
        working: Cell::new(false),
        deciding: RefCell::new(HashSet::new()),
    });
    let g = window.global::<AiBarState>();
    g.set_earlier(ModelRc::from(bar.rows.clone()));
    let b = bar.clone();
    g.on_open(move |route, selection| b.open(&route, &selection));
    let b = bar.clone();
    g.on_send(move |text| b.send(&text));
    let b = bar.clone();
    g.on_decide(move |id, verb| b.decide(&id, &verb));
    let b = bar.clone();
    g.on_accept_all_pressed(move || b.accept_all());
    let b = bar.clone();
    g.on_new_conversation(move || b.restart());
    g.on_dismissed(move || bar.close());
}

struct Session {
    cx: Context,
    context: RunContext,
}

struct Bar {
    app: Weak<AppState>,
    window: slint::Weak<AppWindow>,
    session: RefCell<Option<Session>>,
    /// Raised by each opening, new conversation and close; work started
    /// under an older value no longer shows.
    generation: Cell<u64>,
    runs: RefCell<Vec<Run>>,
    rows: Rc<VecModel<AiRunRow>>,
    working: Cell<bool>,
    /// Actions whose accept, skip or undo the server has not answered.
    deciding: RefCell<HashSet<String>>,
}

#[derive(Clone, Copy, PartialEq)]
enum Verb {
    Apply,
    Reject,
    Undo,
}

impl Bar {
    fn state(&self, f: impl FnOnce(&AiBarState)) {
        if let Some(window) = self.window.upgrade() {
            f(&window.global::<AiBarState>());
        }
    }

    fn cx(&self) -> Option<Context> {
        self.session.borrow().as_ref().map(|s| s.cx.clone())
    }

    fn open(&self, route: &str, selection: &str) {
        let Some(cx) = self.app.upgrade().and_then(|s| shell::context(&s)) else {
            return;
        };
        if !cx.store.me().is_some_and(|me| me.user.ai_enabled) {
            return;
        }
        let selection = Some(selection.trim())
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(SELECTION_LIMIT).collect());
        let context = run_context(&Route::parse(route), selection);
        let about = describe(&context);
        *self.session.borrow_mut() = Some(Session { cx, context });
        self.restart();
        self.state(|g| {
            g.set_prompt(SharedString::new());
            g.set_context(about.into());
            g.set_open_requests(g.get_open_requests().wrapping_add(1));
        });
    }

    /// Forgets the conversation; the next prompt starts a new one.
    fn restart(&self) {
        self.close();
        self.runs.borrow_mut().clear();
        self.working.set(false);
        self.deciding.borrow_mut().clear();
        self.show_error("");
        self.refresh();
    }

    fn close(&self) {
        self.generation.set(self.generation.get().wrapping_add(1));
    }

    fn current(&self, generation: u64) -> bool {
        self.generation.get() == generation
    }

    fn show_error(&self, message: &str) {
        self.state(|g| g.set_error(message.into()));
    }

    fn send(self: &Rc<Self>, text: &str) {
        let prompt = text.trim().to_string();
        if prompt.is_empty() || self.working.get() {
            return;
        }
        let Some(new) = self.session.borrow().as_ref().map(|s| NewRun {
            prompt,
            conversation_id: self.runs.borrow().last().map(|r| r.conversation_id.clone()),
            context: Some(s.context.clone()),
        }) else {
            return;
        };
        self.working.set(true);
        self.show_error("");
        self.refresh();
        let bar = self.clone();
        let generation = self.generation.get();
        spawn(async move { bar.run(new, generation).await });
    }

    async fn run(&self, new: NewRun, generation: u64) {
        let Some(cx) = self.cx().filter(|_| self.current(generation)) else {
            return;
        };
        let started = cx.store.start_ai_run(&new).await;
        if !self.current(generation) {
            return;
        }
        match started {
            Ok(mut run) => {
                self.put(run.clone());
                self.state(|g| g.set_prompt(SharedString::new()));
                let mut delay = FIRST_POLL;
                while run.status == "running" {
                    sleep(delay).await;
                    delay = POLL_EVERY;
                    if !self.current(generation) {
                        return;
                    }
                    let answer = cx.store.ai_run(&run.id).await;
                    if !self.current(generation) {
                        return;
                    }
                    match answer {
                        Ok(now) => {
                            run = now;
                            self.put(run.clone());
                        }
                        Err(e) => {
                            self.show_error(&e.message);
                            break;
                        }
                    }
                }
            }
            Err(e) => self.show_error(&e.message),
        }
        self.working.set(false);
        self.refresh();
    }

    fn put(&self, run: Run) {
        let mut runs = self.runs.borrow_mut();
        match runs.iter_mut().find(|r| r.id == run.id) {
            Some(old) => *old = run,
            None => runs.push(run),
        }
        drop(runs);
        self.refresh();
    }

    fn action(&self, id: &str) -> Option<Action> {
        self.runs
            .borrow()
            .iter()
            .flat_map(|r| &r.actions)
            .find(|a| a.id == id)
            .cloned()
    }

    fn replace(&self, action: Action) {
        for run in self.runs.borrow_mut().iter_mut() {
            for old in run.actions.iter_mut().filter(|a| a.id == action.id) {
                *old = action.clone();
            }
        }
    }

    /// The last run's undecided actions that do not call a remote server.
    fn bulk(&self) -> Vec<Action> {
        self.runs
            .borrow()
            .last()
            .map(|run| {
                run.actions
                    .iter()
                    .filter(|a| a.status == "proposed" && !a.remote)
                    .cloned()
                    .collect()
            })
            .unwrap_or_default()
    }

    fn decide(self: &Rc<Self>, id: &str, verb: &str) {
        let verb = match verb {
            "apply" => Verb::Apply,
            "reject" => Verb::Reject,
            "undo" => Verb::Undo,
            _ => return,
        };
        let Some(action) = self.action(id) else {
            return;
        };
        if !self.deciding.borrow_mut().insert(action.id.clone()) {
            return;
        }
        self.refresh();
        let bar = self.clone();
        let generation = self.generation.get();
        spawn(async move {
            let changed = bar.send_decision(&action, verb, generation).await;
            if changed && bar.current(generation) {
                bar.synced().await;
            }
        });
    }

    /// Accepts each in turn, stopping at the first the server does not
    /// apply.
    fn accept_all(self: &Rc<Self>) {
        let actions = self.bulk();
        if actions.is_empty() || !self.deciding.borrow().is_empty() {
            return;
        }
        self.deciding
            .borrow_mut()
            .extend(actions.iter().map(|a| a.id.clone()));
        self.refresh();
        let bar = self.clone();
        let generation = self.generation.get();
        spawn(async move {
            let mut changed = false;
            for (i, action) in actions.iter().enumerate() {
                if !bar.send_decision(action, Verb::Apply, generation).await {
                    if !bar.current(generation) {
                        return;
                    }
                    for left in &actions[i + 1..] {
                        bar.deciding.borrow_mut().remove(&left.id);
                    }
                    bar.refresh();
                    break;
                }
                changed = true;
            }
            if changed && bar.current(generation) {
                bar.synced().await;
            }
        });
    }

    /// Sends one accept, skip or undo and shows the action as the server
    /// answers it. True when a change of this workspace was made.
    async fn send_decision(&self, action: &Action, verb: Verb, generation: u64) -> bool {
        let Some(cx) = self.cx().filter(|_| self.current(generation)) else {
            return false;
        };
        let answer: Result<Result<Action, ActionConflict>, ApiError> = match verb {
            Verb::Apply => cx.store.apply_ai_action(action).await,
            Verb::Reject => cx.store.reject_ai_action(&action.id).await,
            Verb::Undo => cx.store.undo_ai_action(&action.id).await,
        };
        if !self.current(generation) {
            return false;
        }
        self.deciding.borrow_mut().remove(&action.id);
        let done = match answer {
            Ok(Ok(now)) => {
                let applied = now.status != "failed";
                self.replace(now);
                applied
            }
            Ok(Err(conflict)) => {
                self.replace(conflict.action);
                self.show_error(&conflict.error);
                false
            }
            Err(e) => {
                self.show_error(&e.message);
                false
            }
        };
        self.refresh();
        done && verb != Verb::Reject && !action.remote
    }

    async fn synced(&self) {
        let Some(cx) = self.cx() else { return };
        cx.store.sync().await;
        (cx.changed)();
    }

    fn refresh(&self) {
        let runs = self.runs.borrow();
        let deciding = self.deciding.borrow();
        let earlier = &runs[..runs.len().saturating_sub(1)];
        for (i, run) in earlier.iter().enumerate() {
            let row = run_row(run, &deciding);
            if i < self.rows.row_count() {
                self.rows.set_row_data(i, row);
            } else {
                self.rows.push(row);
            }
        }
        while self.rows.row_count() > earlier.len() {
            self.rows.remove(self.rows.row_count() - 1);
        }
        let latest = runs.last().map(|r| run_row(r, &deciding));
        let working = self.working.get();
        let last = runs.last();
        let question = last
            .filter(|r| !working && r.status == "done")
            .and_then(|r| r.question.as_ref());
        let options: Vec<SharedString> = question
            .and_then(|q| q.options.as_ref())
            .into_iter()
            .flatten()
            .map(SharedString::from)
            .collect();
        let placeholder = match (last, question) {
            (None, _) => "Ask, or describe a change",
            (Some(_), Some(_)) => "Or type an answer",
            (Some(_), None) => "Reply",
        };
        drop((runs, deciding));
        let accept_all = self.bulk().len() > 1;
        self.state(|g| {
            g.set_has_latest(latest.is_some());
            g.set_latest(latest.unwrap_or_default());
            g.set_working(working);
            g.set_placeholder(placeholder.into());
            g.set_options(ModelRc::new(VecModel::from(options)));
            g.set_accept_all(accept_all);
        });
    }
}

/// What the question is about, from the route shown and the selected text.
fn run_context(route: &Route, selection: Option<String>) -> RunContext {
    let path = route.path();
    let screen = path.split('/').next().unwrap_or_default().to_string();
    let page_id = match route {
        Route::Page(id) if id != "new" && id != "daily" => Some(id.clone()),
        _ => None,
    };
    let extension_id = match route {
        Route::Extension(rest) => rest.split('/').next().map(str::to_string),
        _ => None,
    };
    RunContext {
        selection,
        page_id,
        screen: Some(screen),
        extension_id,
        ..RunContext::default()
    }
}

/// "With selected text, this page", or "No selection".
fn describe(context: &RunContext) -> String {
    let count = |ids: &Option<Vec<String>>, one: &str| {
        let n = ids.as_ref().map_or(0, Vec::len);
        (n > 0).then(|| format!("{n} {one}{}", if n == 1 { "" } else { "s" }))
    };
    let parts: Vec<String> = [
        context
            .selection
            .as_ref()
            .map(|_| "selected text".to_string()),
        context.page_id.as_ref().map(|_| "this page".to_string()),
        count(&context.task_ids, "task"),
        count(&context.event_ids, "event"),
        count(&context.page_ids, "page"),
    ]
    .into_iter()
    .flatten()
    .collect();
    if parts.is_empty() {
        "No selection".into()
    } else {
        format!("With {}", parts.join(", "))
    }
}

pub(crate) fn run_row(run: &Run, deciding: &HashSet<String>) -> AiRunRow {
    let reply = markdown_blocks(run.reply.as_deref().unwrap_or_default());
    let error = match (&run.error, run.status.as_str()) {
        (Some(error), "failed") => error.as_str(),
        _ => "",
    };
    let actions: Vec<AiActionRow> = run
        .actions
        .iter()
        .map(|a| action_row(a, deciding.contains(&a.id)))
        .collect();
    AiRunRow {
        prompt: run.prompt.as_str().into(),
        reply: ModelRc::new(VecModel::from(reply)),
        error: error.into(),
        actions: ModelRc::new(VecModel::from(actions)),
    }
}

fn action_row(action: &Action, deciding: bool) -> AiActionRow {
    let status = match action.status.as_str() {
        "applied" => "Done",
        "rejected" => "Skipped",
        "failed" => "Failed",
        "undone" => "Undone",
        _ => "",
    };
    let proposed = action.status == "proposed";
    let arguments: Vec<Fact> = action
        .arguments
        .iter()
        .map(|(key, value)| Fact {
            term: key.as_str().into(),
            value: match value {
                Value::String(text) => text.as_str().into(),
                other => serde_json::to_string_pretty(other)
                    .unwrap_or_default()
                    .into(),
            },
        })
        .collect();
    let details_label = match (&action.server, action.remote) {
        (Some(server), true) => format!("Sent to {server}"),
        _ => "Details".to_string(),
    };
    AiActionRow {
        id: action.id.as_str().into(),
        summary: action.summary.as_str().into(),
        status: status.into(),
        error: action.error.clone().unwrap_or_default().into(),
        arguments: ModelRc::new(VecModel::from(arguments)),
        details_label: details_label.into(),
        details_open: action.remote && proposed,
        can_decide: proposed,
        can_undo: action.status == "applied" && action.undoable,
        deciding,
    }
}

fn spawn(future: impl std::future::Future<Output = ()> + 'static) {
    if let Err(e) = slint::spawn_local(future) {
        eprintln!("aquamarine: could not start a task: {e}");
    }
}
