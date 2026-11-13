//! The routine dialog (docs/behaviour/routines/routines.md, "While
//! extended"): name, icon, colour, days, cues and the steps. Nothing is
//! written until "Save", which sends the routine with all its steps.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use aquamarine_core::api::routines::{Routine, RoutineInput, StepInput};
use aquamarine_core::store::{Shelf, Write, is_local};
use slint::{ComponentHandle, Model, ModelRc, SharedString, VecModel};

use crate::fields::colors::{index_of, name_at, swatches};
use crate::fields::notes::{NEW_PAGE, NoteSearch, linked_page};
use crate::fields::{Ask, confirm};
use crate::route::Route;
use crate::screens::Context;
use crate::screens::today::spawn;
use crate::{RoutineDayBox, RoutineEditorState, RoutineStepDraft};

/// The server's `Routine::DAYS`, with the labels of the day boxes.
pub const DAYS: [(&str, &str); 7] = [
    ("monday", "Mon"),
    ("tuesday", "Tue"),
    ("wednesday", "Wed"),
    ("thursday", "Thu"),
    ("friday", "Fri"),
    ("saturday", "Sat"),
    ("sunday", "Sun"),
];

/// Opens the dialog for routine `id`, or for a new routine.
pub fn open(cx: &Context, id: Option<&str>) {
    let Some(window) = cx.window.upgrade() else {
        return;
    };
    let g = window.global::<RoutineEditorState>();
    let routine = id.and_then(|id| {
        let id = cx.store.server_id(id);
        cx.store.routines().into_iter().find(|r| r.id == id)
    });
    g.set_heading(if id.is_some() { "Edit routine" } else { "New routine" }.into());
    g.set_existing(routine.is_some());
    g.set_deleted(id.is_some() && routine.is_none());
    g.set_swatches(swatches());
    g.set_icon(field(routine.as_ref().and_then(|r| r.icon.as_deref())));
    g.set_name(field(routine.as_ref().map(|r| r.name.as_str())));
    g.set_color(index_of(routine.as_ref().map_or("blue", |r| r.color.as_str())));
    let days: Vec<RoutineDayBox> = DAYS
        .iter()
        .enumerate()
        .map(|(i, (day, label))| RoutineDayBox {
            label: (*label).into(),
            checked: match &routine {
                Some(r) => r.days.iter().any(|d| d == day),
                None => i < 5,
            },
        })
        .collect();
    g.set_days(ModelRc::new(VecModel::from(days)));
    g.set_halfway_cue(routine.as_ref().is_none_or(|r| r.halfway_cue));
    g.set_sound(routine.as_ref().is_none_or(|r| r.sound));
    let drafts: Vec<RoutineStepDraft> = match &routine {
        Some(r) => r.steps.iter().map(|s| draft(cx, s)).collect(),
        None => vec![blank_step(); 3],
    };
    let steps = Rc::new(VecModel::from(drafts));
    g.set_steps(ModelRc::from(steps.clone()));
    g.set_page_step(-1);

    let weak = window.as_weak();
    let editor = Rc::new(Editor {
        cx: cx.clone(),
        routine,
        steps,
        removed: RefCell::default(),
        pages: NoteSearch::new(move |on| {
            if let Some(w) = weak.upgrade() {
                w.global::<RoutineEditorState>().set_page_searching(on);
            }
        }),
        closed: Cell::new(false),
    });
    g.set_page_suggestions(editor.pages.model());
    bind(&editor, &g);
    g.set_open_requests(g.get_open_requests().wrapping_add(1));
}

fn field(text: Option<&str>) -> SharedString {
    text.unwrap_or_default().into()
}

fn blank_step() -> RoutineStepDraft {
    RoutineStepDraft {
        minutes: "5".into(),
        ..RoutineStepDraft::default()
    }
}

fn draft(cx: &Context, step: &aquamarine_core::api::routines::Step) -> RoutineStepDraft {
    let page = step.page_id.clone().unwrap_or_default();
    let page_text = match cx.store.page(&page) {
        Some(p) => p.title().filter(|t| !t.is_empty()).unwrap_or("Untitled").to_string(),
        None => String::new(),
    };
    RoutineStepDraft {
        id: step.id.as_str().into(),
        icon: field(step.icon.as_deref()),
        name: step.name.as_str().into(),
        minutes: minutes_text(step.estimated_seconds).into(),
        optional: step.optional,
        page: page.into(),
        page_text: page_text.into(),
    }
}

/// "5", or "2.5" for a half minute.
fn minutes_text(seconds: i64) -> String {
    let halves = (seconds as f64 / 30.0).round() as i64;
    if halves % 2 == 0 {
        (halves / 2).to_string()
    } else {
        format!("{}.5", halves / 2)
    }
}

/// The minutes field as seconds: 0.5 to 480 minutes in half minutes, and 5
/// minutes when blank, zero or not a number.
pub fn step_seconds(text: &str) -> i64 {
    let minutes = text
        .trim()
        .replace(',', ".")
        .parse::<f64>()
        .ok()
        .filter(|m| m.is_finite() && *m > 0.0)
        .unwrap_or(5.0)
        .clamp(0.5, 480.0);
    ((minutes * 2.0).round() * 30.0) as i64
}

struct Editor {
    cx: Context,
    /// The routine as the dialog opened it; `None` for a new one.
    routine: Option<Routine>,
    steps: Rc<VecModel<RoutineStepDraft>>,
    /// Steps the server has, removed in the dialog.
    removed: RefCell<Vec<String>>,
    pages: NoteSearch,
    closed: Cell<bool>,
}

impl Editor {
    fn state(&self, f: impl FnOnce(&RoutineEditorState)) {
        if let Some(window) = self.cx.window.upgrade() {
            f(&window.global::<RoutineEditorState>());
        }
    }

    fn close(&self) {
        self.closed.set(true);
        self.state(|g| g.set_close_requests(g.get_close_requests().wrapping_add(1)));
    }

    fn step_moved(&self, index: usize, by: i32) {
        let Some(to) = index.checked_add_signed(by as isize) else {
            return;
        };
        if to >= self.steps.row_count() {
            return;
        }
        let step = self.steps.remove(index);
        self.steps.insert(to, step);
    }

    fn step_removed(&self, index: usize) {
        if index >= self.steps.row_count() {
            return;
        }
        let step = self.steps.remove(index);
        self.forget(&step);
    }

    /// A removed step the server knows is sent with `_destroy`.
    fn forget(&self, step: &RoutineStepDraft) {
        if !step.id.is_empty() && !is_local(&step.id) {
            self.removed.borrow_mut().push(step.id.to_string());
        }
    }

    fn set_page(&self, index: usize, page: &str, text: &str) {
        let Some(mut step) = self.steps.row_data(index) else {
            return;
        };
        step.page = page.into();
        step.page_text = text.into();
        self.steps.set_row_data(index, step);
    }

    fn save(self: &Rc<Self>, then: Option<Route>) {
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let g = window.global::<RoutineEditorState>();
        let name = g.get_name().trim().to_string();
        if name.is_empty() || self.closed.get() {
            return;
        }
        let store = &self.cx.store;
        let mut steps = Vec::new();
        for step in self.steps.iter() {
            let step_name = step.name.trim();
            if step_name.is_empty() {
                self.forget(&step);
                continue;
            }
            let page = linked_page(store, &step.page, step_name);
            steps.push(StepInput {
                id: Some(step.id.to_string()).filter(|id| !id.is_empty() && !is_local(id)),
                name: Some(step_name.to_string()),
                icon: Some(blank(&step.icon)),
                estimated_seconds: Some(step_seconds(&step.minutes)),
                optional: Some(step.optional),
                position: Some(steps.len() as i64),
                page_id: Some(page),
                ..StepInput::default()
            });
        }
        steps.extend(self.removed.borrow().iter().map(|id| StepInput {
            id: Some(id.clone()),
            destroy: Some(true),
            ..StepInput::default()
        }));
        let days = g
            .get_days()
            .iter()
            .zip(DAYS)
            .filter(|(b, _)| b.checked)
            .map(|(_, (day, _))| day.to_string())
            .collect();
        let input = RoutineInput {
            name: Some(name),
            icon: Some(blank(&g.get_icon())),
            color: Some(name_at(g.get_color()).unwrap_or("blue").to_string()),
            finish_by: Some(None),
            halfway_cue: Some(g.get_halfway_cue()),
            sound: Some(g.get_sound()),
            days: Some(days),
            steps_attributes: Some(steps),
        };
        self.write(match &self.routine {
            Some(r) => Write::UpdateRoutine {
                id: r.id.clone(),
                input,
            },
            None => Write::CreateRoutine {
                id: String::new(),
                input,
            },
        });
        self.close();
        if let Some(route) = then {
            (self.cx.navigate)(route);
        }
    }

    fn archive(&self) {
        let Some(routine) = &self.routine else { return };
        self.write(Write::Routine {
            id: routine.id.clone(),
            action: Shelf::Archive,
        });
        self.close();
    }

    fn delete(self: &Rc<Self>) {
        let (Some(window), Some(routine)) = (self.cx.window.upgrade(), self.routine.clone()) else {
            return;
        };
        let asked = confirm(
            &window,
            Ask {
                title: format!("Delete {}?", routine.name),
                body: "Its run history goes with it.".into(),
                action: "Delete".into(),
                danger: true,
            },
        );
        let editor = self.clone();
        spawn(async move {
            if asked.await && !editor.closed.get() {
                editor.write(Write::DeleteRoutine { id: routine.id });
                editor.close();
            }
        });
    }

    fn write(&self, write: Write) {
        write_now(&self.cx, write);
    }
}

/// Applies `write` here at once and sends it in the background.
pub fn write_now(cx: &Context, write: Write) {
    cx.store.write(write);
    (cx.changed)();
    let store = cx.store.clone();
    let changed = cx.changed.clone();
    spawn(async move {
        store.flush().await;
        changed();
    });
}

fn blank(text: &str) -> Option<String> {
    Some(text.trim().to_string()).filter(|t| !t.is_empty())
}

fn bind(editor: &Rc<Editor>, g: &RoutineEditorState) {
    let with_index = |f: fn(&Rc<Editor>, usize)| {
        let editor = editor.clone();
        move |index: i32| {
            if let Ok(index) = usize::try_from(index) {
                f(&editor, index);
            }
        }
    };
    let e = editor.clone();
    g.on_save(move || e.save(None));
    let e = editor.clone();
    g.on_archive(move || e.archive());
    let e = editor.clone();
    g.on_delete(move || e.delete());
    let e = editor.clone();
    g.on_dismissed(move || e.closed.set(true));
    let e = editor.clone();
    g.on_step_added(move || e.steps.push(blank_step()));
    let e = editor.clone();
    g.on_step_moved(move |index, by| {
        if let Ok(index) = usize::try_from(index) {
            e.step_moved(index, by);
        }
    });
    g.on_step_removed(with_index(|e, i| e.step_removed(i)));
    let e = editor.clone();
    g.on_page_query(move |index, text| {
        e.state(|g| g.set_page_step(index));
        e.pages.query(&e.cx.store, &text, None);
    });
    let e = editor.clone();
    g.on_page_picked(move |index, row| {
        let (Ok(index), Ok(row)) = (usize::try_from(index), usize::try_from(row)) else {
            return;
        };
        if let Some(note) = e.pages.picked(row) {
            e.set_page(index, &note.id, &note.title);
        }
    });
    g.on_page_new(with_index(|e, i| e.set_page(i, NEW_PAGE, "New note")));
    // Saves first, as the task editor does; a blank name cannot save, so
    // the note does not open.
    g.on_page_open(with_index(|e, i| {
        let Some(step) = e.steps.row_data(i) else { return };
        if !step.page.is_empty() && step.page != NEW_PAGE {
            e.save(Some(Route::Page(step.page.to_string())));
        }
    }));
}
