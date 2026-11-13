//! The Routines screen (docs/behaviour/routines/routines.md): the routines
//! in their order, then the archived ones. `routines/<id>` runs routine
//! `<id>` (`run`).

mod editor;
mod run;

use std::rc::Rc;

use aquamarine_core::api::routines::Routine;
use aquamarine_core::store::{Collection, Event, Shelf, Write};
use aquamarine_kit::{IconName, RowItem};
use slint::{ComponentHandle, ModelRc, VecModel};

use super::today::{fmt_seconds, spawn};
use crate::fields::colors::color_of;
use crate::route::Route;
use crate::screens::{Context, Shown};
use crate::{RoutineLine, RoutineRunState, RoutinesState, ToastKind};

/// Shown for a routine with no icon.
const NO_ICON: &str = "◷";

pub fn open(cx: &Context, route: &Route) -> Box<dyn Shown> {
    let list = Rc::new(List { cx: cx.clone() });
    list.bind();
    list.show();
    let run = match route {
        Route::Routines(Some(id)) => Some(run::open(cx, id)),
        _ => {
            if let Some(window) = cx.window.upgrade() {
                window.global::<RoutineRunState>().set_phase(-1);
            }
            None
        }
    };
    Box::new(RoutinesScreen { list, run })
}

struct RoutinesScreen {
    list: Rc<List>,
    run: Option<Rc<run::Run>>,
}

impl Shown for RoutinesScreen {
    fn changed(&self, events: &[Event]) {
        let routines = events.iter().any(|e| match e {
            Event::Changed { collection, .. }
            | Event::Removed { collection, .. }
            | Event::Adopted { collection, .. } => *collection == Collection::Routines,
            Event::Reloaded => true,
            _ => false,
        });
        if routines {
            self.list.show();
        }
        if let Some(run) = &self.run {
            run.changed(events);
        }
    }
}

struct List {
    cx: Context,
}

impl List {
    fn bind(self: &Rc<Self>) {
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let g = window.global::<RoutinesState>();
        let cx = self.cx.clone();
        g.on_new_routine(move || editor::open(&cx, None));
        let cx = self.cx.clone();
        g.on_edit(move |id| editor::open(&cx, Some(&id)));
        let navigate = self.cx.navigate.clone();
        // Slint will not replace the callbacks while one of them runs.
        g.on_start(move |id| {
            let navigate = navigate.clone();
            spawn(async move { navigate(Route::Routines(Some(id.to_string()))) });
        });
        let cx = self.cx.clone();
        g.on_restore(move |id| {
            editor::write_now(
                &cx,
                Write::Routine {
                    id: id.to_string(),
                    action: Shelf::Restore,
                },
            );
        });
    }

    fn show(&self) {
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let mut routines = self.cx.store.routines();
        routines.sort_by(|a, b| a.position.cmp(&b.position).then(a.name.cmp(&b.name)));
        let (archived, active): (Vec<_>, Vec<_>) =
            routines.iter().partition(|r| r.archived_at.is_some());
        let g = window.global::<RoutinesState>();
        g.set_active(lines(&active));
        g.set_archived(lines(&archived));
    }
}

fn lines(routines: &[&Routine]) -> ModelRc<RoutineLine> {
    let lines: Vec<RoutineLine> = routines.iter().map(|r| line(r)).collect();
    ModelRc::new(VecModel::from(lines))
}

fn line(routine: &Routine) -> RoutineLine {
    let icon = routine
        .icon
        .as_deref()
        .filter(|i| !i.is_empty())
        .unwrap_or(NO_ICON);
    let steps = routine.steps.len();
    RoutineLine {
        id: routine.id.as_str().into(),
        icon: icon.into(),
        item: RowItem {
            title: routine.name.as_str().into(),
            subtitle: format!(
                "{steps} {} · {}",
                if steps == 1 { "step" } else { "steps" },
                fmt_seconds(routine.predicted_seconds)
            )
            .into(),
            trailing: Default::default(),
            icon: IconName::None,
            initials: Default::default(),
            archived: routine.archived_at.is_some(),
            disabled: false,
        },
        accent: color_of(&routine.color),
        can_start: steps > 0,
    }
}

/// A status note under the screen; `error` draws it as an error.
fn note(cx: &Context, text: &str, error: bool) {
    let Some(window) = cx.window.upgrade() else {
        return;
    };
    let g = window.global::<RoutinesState>();
    g.set_note(text.into());
    g.set_note_kind(if error {
        ToastKind::Error
    } else {
        ToastKind::Info
    });
    g.set_note_requests(g.get_note_requests().wrapping_add(1));
}
