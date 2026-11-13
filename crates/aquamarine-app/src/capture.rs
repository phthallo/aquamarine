//! Quick capture (docs/behaviour/shell/quick-capture.md and
//! tasks/inbox.md): the "Capture" dialog. The window hosts it once
//! (`CaptureHost` in app.slint). Open it with [`open`], or from Slint with
//! `CaptureState.open()`.
//!
//! The raw text is queued as one capture write; the server splits and
//! parses it when it is sent. While a single line is typed, the dialog
//! shows what the server would read from it.

use std::cell::Cell;
use std::rc::Rc;
use std::time::Duration;

use aquamarine_core::api::projects::Project;
use aquamarine_core::api::tasks::Parsed;
use aquamarine_core::recurrence::Day;
use aquamarine_core::store::Write;
use slint::{ComponentHandle, SharedString, Timer, TimerMode};

use crate::screens::Context;
use crate::task_editor::values::PRIORITIES;
use crate::task_line::{Facts, project, today};
use crate::{AppState, AppWindow, CaptureState};

/// How long after the last keystroke the line is parsed for the preview.
const PARSE_AFTER: Duration = Duration::from_millis(300);

/// Connects `CaptureState.open()` to the shell's context.
pub(crate) fn connect(state: &Rc<AppState>, window: &AppWindow) {
    let weak = Rc::downgrade(state);
    window.global::<CaptureState>().on_open(move || {
        if let Some(cx) = weak.upgrade().and_then(|s| crate::shell::context(&s)) {
            open(&cx);
        }
    });
}

/// Opens the dialog with an empty text box.
pub fn open(cx: &Context) {
    let Some(window) = cx.window.upgrade() else {
        return;
    };
    let capture = Rc::new(Capture {
        cx: cx.clone(),
        timer: Timer::default(),
        closed: Cell::new(false),
    });
    let g = window.global::<CaptureState>();
    g.set_text(SharedString::new());
    g.set_preview(SharedString::new());
    bind(&capture, &g);
    g.set_open_requests(g.get_open_requests().wrapping_add(1));
}

struct Capture {
    cx: Context,
    timer: Timer,
    closed: Cell<bool>,
}

impl Capture {
    fn state(&self, f: impl FnOnce(&CaptureState)) {
        if let Some(window) = self.cx.window.upgrade() {
            f(&window.global::<CaptureState>());
        }
    }

    fn text(&self) -> Option<String> {
        let window = self.cx.window.upgrade()?;
        Some(window.global::<CaptureState>().get_text().into())
    }

    fn edited(self: &Rc<Self>, text: &str) {
        self.state(|g| g.set_preview(SharedString::new()));
        let line = text.trim();
        // Several lines become several tasks; only one line is previewed.
        if line.is_empty() || line.contains('\n') {
            self.timer.stop();
            return;
        }
        let weak = Rc::downgrade(self);
        self.timer
            .start(TimerMode::SingleShot, PARSE_AFTER, move || {
                if let Some(capture) = weak.upgrade() {
                    spawn(async move { capture.preview().await });
                }
            });
    }

    /// Offline, or when the server refuses, there is no preview.
    async fn preview(&self) {
        let Some(line) = self.text().map(|t| t.trim().to_string()) else {
            return;
        };
        let Ok(parsed) = self.cx.store.parse_capture(&line).await else {
            return;
        };
        if self.closed.get() || self.text().is_none_or(|t| t.trim() != line) {
            return;
        }
        let text = describe(&parsed, &line, &self.cx.store.projects(), today());
        self.state(|g| g.set_preview(text.into()));
    }

    /// From Enter or "Add to inbox". False with blank text.
    fn add(&self) -> bool {
        let Some(text) = self.text().map(|t| t.trim().to_string()) else {
            return false;
        };
        if text.is_empty() {
            return false;
        }
        if self.closed.replace(true) {
            return true;
        }
        self.timer.stop();
        self.cx.store.write(Write::Capture {
            id: String::new(),
            text,
        });
        (self.cx.changed)();
        self.state(|g| g.set_close_requests(g.get_close_requests().wrapping_add(1)));
        let store = self.cx.store.clone();
        let changed = self.cx.changed.clone();
        spawn(async move {
            store.flush().await;
            changed();
        });
        true
    }
}

/// The preview line: the title the task gets and the fields read, or
/// nothing when the server read nothing from `line`.
fn describe(parsed: &Parsed, line: &str, projects: &[Project], today: Day) -> String {
    let mut parts = Facts {
        due_on: parsed.due_on.as_deref(),
        scheduled_at: parsed.scheduled_at.as_deref(),
        duration_minutes: parsed.duration_minutes,
        recurrence: parsed.recurrence.as_deref(),
        location: parsed.location.as_deref(),
        tags: &parsed.tags,
    }
    .parts(today);
    if let Some(p) = project(projects, parsed.project_id.as_deref()) {
        parts.push(p.name.clone());
    }
    if let Some(priority) = usize::try_from(parsed.priority)
        .ok()
        .filter(|p| *p > 0)
        .and_then(|p| PRIORITIES.get(p))
    {
        parts.push((*priority).to_string());
    }
    if parts.is_empty() && parsed.title == line {
        return String::new();
    }
    parts.insert(0, format!("Saved as “{}”", parsed.title));
    parts.join(" · ")
}

fn bind(capture: &Rc<Capture>, g: &CaptureState) {
    let c = capture.clone();
    g.on_edited(move |text| c.edited(&text));
    let c = capture.clone();
    g.on_add(move || c.add());
    let c = capture.clone();
    g.on_dismissed(move || {
        c.closed.set(true);
        c.timer.stop();
    });
}

fn spawn(future: impl std::future::Future<Output = ()> + 'static) {
    if let Err(e) = slint::spawn_local(future) {
        eprintln!("aquamarine: could not start a task: {e}");
    }
}
