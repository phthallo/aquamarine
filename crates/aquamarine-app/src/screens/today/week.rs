//! The "This week" card (docs/behaviour/today/week-report.md): the
//! server's report for one week, read when the card opens, after each
//! sync and on each step to another week.

use std::cell::{Cell, RefCell};
use std::rc::{Rc, Weak};

use aquamarine_core::api::workspace::Report;
use aquamarine_core::recurrence::Day;
use aquamarine_kit::ChartPoint;
use slint::{ComponentHandle, ModelRc, SharedString, VecModel};

use super::{fmt_minutes, fmt_seconds, model, spawn};
use crate::task_line::{day_month, written_day};
use crate::{AppStore, AppWindow, CountEntry, WeekState};

const WEEKDAYS: [&str; 7] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

pub(super) struct Week {
    window: slint::Weak<AppWindow>,
    store: Rc<AppStore>,
    /// The date the shown week holds; `None` is this week, which the
    /// server picks in the workspace's timezone.
    anchor: RefCell<Option<String>>,
    report: RefCell<Option<Report>>,
    problem: RefCell<String>,
    /// Only the newest read is shown when answers come out of order.
    generation: Cell<u64>,
}

impl Week {
    pub(super) fn open(window: &AppWindow, store: Rc<AppStore>) -> Rc<Week> {
        let week = Rc::new(Week {
            window: window.as_weak(),
            store,
            anchor: RefCell::new(None),
            report: RefCell::new(None),
            problem: RefCell::new(String::new()),
            generation: Cell::new(0),
        });
        let g = window.global::<WeekState>();
        let step = |weak: Weak<Week>, pick: fn(&Report) -> Option<String>| {
            move || {
                let Some(week) = weak.upgrade() else { return };
                let anchor = week.report.borrow().as_ref().map(pick);
                if let Some(anchor) = anchor {
                    week.go(anchor);
                }
            }
        };
        g.on_previous(step(Rc::downgrade(&week), |r| {
            Some(r.week.previous.clone())
        }));
        g.on_next(step(Rc::downgrade(&week), |r| Some(r.week.next.clone())));
        g.on_this_week(step(Rc::downgrade(&week), |_| None));
        week.show();
        week.read();
        week
    }

    fn go(self: &Rc<Self>, anchor: Option<String>) {
        if *self.anchor.borrow() == anchor {
            return;
        }
        *self.anchor.borrow_mut() = anchor;
        self.read();
    }

    /// Reads the shown week again; the figures on screen stay until the
    /// answer arrives.
    pub(super) fn read(self: &Rc<Self>) {
        let generation = self.generation.get() + 1;
        self.generation.set(generation);
        let anchor = self.anchor.borrow().clone();
        let store = self.store.clone();
        let weak = Rc::downgrade(self);
        spawn(async move {
            let answer = store.week_report(anchor.as_deref()).await;
            let Some(week) = weak.upgrade() else { return };
            if week.generation.get() != generation {
                return;
            }
            match answer {
                Ok(report) => {
                    *week.report.borrow_mut() = Some(report);
                    week.problem.borrow_mut().clear();
                }
                Err(e) => *week.problem.borrow_mut() = e.message,
            }
            week.show();
        });
    }

    fn show(&self) {
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let g = window.global::<WeekState>();
        let report = self.report.borrow();
        let Some(r) = report.as_ref() else {
            g.set_loaded(false);
            g.set_problem(self.problem.borrow().as_str().into());
            g.set_heading(SharedString::new());
            return;
        };
        g.set_loaded(true);
        g.set_empty(r.empty);
        g.set_heading(
            Day::parse(&r.week.start)
                .map(|d| format!("Week of {}", day_month(d)))
                .unwrap_or_default()
                .into(),
        );
        let stat = |value: String, label: &str| CountEntry {
            value: value.into(),
            label: label.into(),
            route: SharedString::new(),
        };
        g.set_stats(model(vec![
            stat(fmt_minutes(r.focus_minutes), "focused"),
            stat(r.flow_sessions.to_string(), "flow sessions (25 min+)"),
            stat(r.tasks_done.to_string(), "tasks done"),
            stat(
                format!("{}%", r.flow_efficiency),
                "of work hours in flow",
            ),
            stat(r.routines_finished.to_string(), "routines finished"),
        ]));
        let points: Vec<ChartPoint> = r
            .by_day
            .iter()
            .map(|d| ChartPoint {
                label: weekday(&d.date).into(),
                value: d.focus_minutes as f32,
                shown: format!(
                    "{} focused, {} done",
                    fmt_minutes(d.focus_minutes),
                    d.tasks_done
                )
                .into(),
            })
            .collect();
        let most = r.by_day.iter().map(|d| d.focus_minutes).max().unwrap_or(0);
        g.set_maximum(most.max(1) as f32);
        g.set_days(model(points));
        g.set_summary(
            match r.peak_day.as_deref() {
                Some(peak) if most > 0 => format!(
                    "Focus time for each day of the week; the most was on {}",
                    weekday(peak)
                ),
                _ => "No focus time this week".to_string(),
            }
            .into(),
        );
        let rows = |rows: Vec<[String; 3]>| {
            let rows: Vec<ModelRc<SharedString>> = rows
                .into_iter()
                .map(|r| model(r.into_iter().map(SharedString::from).collect()))
                .collect();
            ModelRc::new(VecModel::from(rows))
        };
        g.set_projects(rows(
            r.by_project
                .iter()
                .map(|p| {
                    [
                        p.name.clone(),
                        fmt_minutes(p.minutes),
                        match p.tasks {
                            1 => "1 task".to_string(),
                            n => format!("{n} tasks"),
                        },
                    ]
                })
                .collect(),
        ));
        g.set_runs(rows(
            r.routine_runs
                .iter()
                .map(|run| {
                    let name = match run.icon.as_deref().filter(|i| !i.is_empty()) {
                        Some(icon) => format!("{icon} {}", run.name),
                        None => run.name.clone(),
                    };
                    let finished = run
                        .finished_at
                        .as_deref()
                        .and_then(written_day)
                        .map(|d| format!("{} {}", WEEKDAYS[usize::from(d.weekday())], day_month(d)))
                        .unwrap_or_default();
                    [name, finished, fmt_seconds(run.actual_seconds)]
                })
                .collect(),
        ));
    }
}

fn weekday(iso: &str) -> &'static str {
    Day::parse(iso).map_or("", |d| WEEKDAYS[usize::from(d.weekday())])
}
