//! A run of a routine (docs/behaviour/routines/routine-runs.md). Each
//! press is a call to the server, not a queued write: a run cannot go on
//! without it.

use std::cell::{Cell, RefCell};
use std::rc::{Rc, Weak};
use std::time::Duration;

use aquamarine_core::api::routines::{Advance, RoutineRun, StepRun};
use aquamarine_core::store::{ApiError, Collection, Event};
use chrono::{DateTime, Local};
use slint::{ComponentHandle, ModelRc, Timer, TimerMode, VecModel};

use super::super::today::{fmt_seconds, spawn};
use super::{NO_ICON, note};
use crate::fields::{Ask, confirm};
use crate::route::Route;
use crate::screens::Context;
use crate::task_line::clock;
use crate::{RoutineRunState, RunStepLine};

const LOADING: i32 = 0;
const RUNNING: i32 = 1;
const FINISHED: i32 = 2;
const STOPPED: i32 = 3;
const DELETED: i32 = 4;

pub struct Run {
    cx: Context,
    routine_id: String,
    run: RefCell<Option<RoutineRun>>,
    busy: Cell<bool>,
    timer: Timer,
}

/// Opens the routine's run in progress, or starts one.
pub fn open(cx: &Context, routine_id: &str) -> Rc<Run> {
    let run = Rc::new(Run {
        cx: cx.clone(),
        routine_id: routine_id.to_string(),
        run: RefCell::default(),
        busy: Cell::new(true),
        timer: Timer::default(),
    });
    run.state(|g| {
        g.set_phase(LOADING);
        g.set_busy(true);
        g.set_steps(ModelRc::default());
    });
    run.bind();
    let weak = Rc::downgrade(&run);
    run.timer
        .start(TimerMode::Repeated, Duration::from_secs(1), move || {
            if let Some(run) = weak.upgrade() {
                run.tick();
            }
        });
    let store = cx.store.clone();
    let id = routine_id.to_string();
    let weak = Rc::downgrade(&run);
    spawn(async move {
        let answer = store.open_run(&id).await;
        let Some(run) = weak.upgrade() else { return };
        match answer {
            Ok(answer) => run.show(answer),
            Err(e) if e.status == 404 => run.state(|g| g.set_phase(DELETED)),
            Err(e) => {
                note(&run.cx, &e.message, true);
                (run.cx.navigate)(Route::Routines(None));
            }
        }
    });
    run
}

impl Run {
    fn state(&self, f: impl FnOnce(&RoutineRunState)) {
        if let Some(window) = self.cx.window.upgrade() {
            f(&window.global::<RoutineRunState>());
        }
    }

    pub fn changed(&self, events: &[Event]) {
        let id = self.cx.store.server_id(&self.routine_id);
        let gone = events.iter().any(|e| {
            matches!(e, Event::Removed { collection: Collection::Routines, id: removed } if *removed == id)
        });
        if gone {
            self.timer.stop();
            self.state(|g| g.set_phase(DELETED));
        }
    }

    /// The callbacks hold the run weakly, so the screen's run ends, with
    /// its timer, when the route changes.
    fn bind(self: &Rc<Self>) {
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let g = window.global::<RoutineRunState>();
        let on = |f: fn(&Rc<Run>)| {
            let weak: Weak<Run> = Rc::downgrade(self);
            move || {
                if let Some(run) = weak.upgrade() {
                    f(&run);
                }
            }
        };
        g.on_done(on(|r| r.advance(Some("done"))));
        g.on_skip(on(|r| r.advance(Some("skipped"))));
        g.on_later(on(|r| r.advance(None)));
        g.on_stop(on(|r| r.stop()));
        g.on_back(on(|r| r.go(Route::Routines(None))));
        g.on_open_note(on(|r| {
            if let Some(page) = r.current_page() {
                r.go(Route::Page(page));
            }
        }));
    }

    /// Slint will not replace the callbacks while one of them runs.
    fn go(&self, route: Route) {
        let navigate = self.cx.navigate.clone();
        spawn(async move { navigate(route) });
    }

    /// Ends the current step as `outcome`, or with `None` moves it to the
    /// end of the run ("Later").
    fn advance(self: &Rc<Self>, outcome: Option<&'static str>) {
        let Some(run_id) = self.running_id() else {
            return;
        };
        let store = self.cx.store.clone();
        let routine_id = self.routine_id.clone();
        self.call(async move {
            match outcome {
                Some(outcome) => {
                    let advance = Advance {
                        outcome: Some(outcome.to_string()),
                    };
                    store.advance_run(&routine_id, &run_id, &advance).await
                }
                None => store.defer_run(&routine_id, &run_id).await,
            }
        });
    }

    fn stop(self: &Rc<Self>) {
        let (Some(window), Some(run_id)) = (self.cx.window.upgrade(), self.running_id()) else {
            return;
        };
        let asked = confirm(
            &window,
            Ask {
                title: "Stop this routine?".into(),
                body: String::new(),
                action: "Stop".into(),
                danger: true,
            },
        );
        let run = self.clone();
        spawn(async move {
            if !asked.await {
                return;
            }
            let store = run.cx.store.clone();
            let routine_id = run.routine_id.clone();
            run.call(async move { store.abandon_run(&routine_id, &run_id).await });
        });
    }

    /// One call at a time; the buttons wait for the answer.
    fn call(
        self: &Rc<Self>,
        call: impl std::future::Future<Output = Result<RoutineRun, ApiError>> + 'static,
    ) {
        if self.busy.replace(true) {
            return;
        }
        self.state(|g| g.set_busy(true));
        let weak = Rc::downgrade(self);
        spawn(async move {
            let answer = call.await;
            let Some(run) = weak.upgrade() else { return };
            run.busy.set(false);
            run.state(|g| g.set_busy(false));
            match answer {
                Ok(answer) => run.show(answer),
                Err(e) => note(&run.cx, &e.message, true),
            }
            (run.cx.changed)();
        });
    }

    fn running_id(&self) -> Option<String> {
        let run = self.run.borrow();
        let run = run.as_ref().filter(|r| r.status == "running")?;
        (!self.busy.get()).then(|| run.id.clone())
    }

    fn show(&self, answer: RoutineRun) {
        self.busy.set(false);
        let phase = match answer.status.as_str() {
            "running" => RUNNING,
            "finished" => FINISHED,
            _ => STOPPED,
        };
        let mut steps: Vec<&StepRun> = answer.steps.iter().collect();
        steps.sort_by_key(|s| s.position);
        let current = answer.current_step_run_id.as_deref();
        let lines: Vec<RunStepLine> = steps
            .iter()
            .map(|s| RunStepLine {
                icon: s.icon.as_deref().unwrap_or_default().into(),
                name: s.name.as_str().into(),
                time: match s.outcome.as_deref() {
                    Some("skipped") => "Skipped".into(),
                    Some(_) => fmt_seconds(s.elapsed_seconds).into(),
                    None => fmt_seconds(s.predicted_seconds).into(),
                },
                state: if s.outcome.is_some() {
                    2
                } else if Some(s.id.as_str()) == current {
                    1
                } else {
                    0
                },
            })
            .collect();
        let routine = self.routine();
        let total = match (
            parse(&answer.started_at),
            answer.finished_at.as_deref().and_then(parse),
        ) {
            (Some(start), Some(end)) => (end - start).num_seconds(),
            _ => answer.steps.iter().map(|s| s.elapsed_seconds).sum(),
        };
        self.state(|g| {
            g.set_phase(phase);
            g.set_busy(false);
            g.set_icon(
                routine
                    .as_ref()
                    .and_then(|r| r.icon.clone())
                    .filter(|i| !i.is_empty())
                    .unwrap_or_else(|| NO_ICON.into())
                    .into(),
            );
            g.set_name(routine.map(|r| r.name).unwrap_or_default().into());
            g.set_total(format!("{} in total", fmt_seconds(total)).into());
            g.set_steps(ModelRc::new(VecModel::from(lines)));
        });
        if phase != RUNNING {
            self.timer.stop();
        }
        *self.run.borrow_mut() = Some(answer);
        self.state(|g| {
            g.set_note_title(
                self.current_page()
                    .and_then(|p| self.cx.store.page(&p))
                    .map(|p| p.title().filter(|t| !t.is_empty()).unwrap_or("Untitled").to_string())
                    .unwrap_or_default()
                    .into(),
            )
        });
        self.tick();
    }

    fn routine(&self) -> Option<aquamarine_core::api::routines::Routine> {
        let id = self.cx.store.server_id(&self.routine_id);
        self.cx.store.routines().into_iter().find(|r| r.id == id)
    }

    /// The note linked to the routine step the current step came from.
    fn current_page(&self) -> Option<String> {
        let run = self.run.borrow();
        let run = run.as_ref()?;
        let current = run.current_step_run_id.as_deref()?;
        let step_id = run.steps.iter().find(|s| s.id == current)?.step_id.clone()?;
        self.routine()?
            .steps
            .into_iter()
            .find(|s| s.id == step_id)?
            .page_id
    }

    /// The clock, the bar and the pace line of the current step, from this
    /// device's clock.
    fn tick(&self) {
        let run = self.run.borrow();
        let Some(run) = run.as_ref().filter(|r| r.status == "running") else {
            return;
        };
        let current = run
            .current_step_run_id
            .as_deref()
            .and_then(|id| run.steps.iter().find(|s| s.id == id));
        let Some(current) = current else { return };
        let now = Local::now();
        let started = current
            .started_at
            .as_deref()
            .and_then(parse)
            .unwrap_or(now);
        let elapsed = (now - started).num_seconds().max(0);
        let predicted = current.predicted_seconds;
        let left = predicted - elapsed;
        let waiting: i64 = run
            .steps
            .iter()
            .filter(|s| s.outcome.is_none() && s.id != current.id)
            .map(|s| s.predicted_seconds)
            .sum();
        let finish = (started + chrono::Duration::seconds(predicted)).max(now)
            + chrono::Duration::seconds(waiting);
        let remaining = left.max(0) + waiting;
        let twelve_hour = self
            .cx
            .store
            .me()
            .and_then(|me| me.account.preferences.get("time_format").cloned())
            .and_then(|v| v.as_str().map(|s| s == "12h"))
            .unwrap_or(false);
        let at = clock(&finish.to_rfc3339(), twelve_hour).unwrap_or_default();
        self.state(|g| {
            if predicted > 0 {
                g.set_clock(timer_text(left).into());
                g.set_over(left < 0);
                g.set_progress((elapsed as f32 / predicted as f32).min(1.0));
            } else {
                g.set_clock(timer_text(elapsed).into());
                g.set_over(false);
                g.set_progress(0.0);
            }
            g.set_pace(format!("Done around {at} · {} left", fmt_seconds(remaining)).into());
        });
    }
}

fn parse(iso: &str) -> Option<DateTime<Local>> {
    DateTime::parse_from_rfc3339(iso)
        .ok()
        .map(|t| t.with_timezone(&Local))
}

/// "4:05", "1:02:03", or "-0:30" past the prediction.
fn timer_text(seconds: i64) -> String {
    let sign = if seconds < 0 { "-" } else { "" };
    let s = seconds.abs();
    if s >= 3600 {
        format!("{sign}{}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60)
    } else {
        format!("{sign}{}:{:02}", s / 60, s % 60)
    }
}
