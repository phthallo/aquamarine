//! The Today screen (docs/behaviour/today/today-dashboard.md): the day's
//! cards from `GET /today` and the store, laid out and edited as the
//! `today_dashboard` preference keeps them.

mod dashboard;
mod week;

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::rc::Rc;

use aquamarine_core::api::calendar::{CalendarEvent, EventContent};
use aquamarine_core::api::projects::Project;
use aquamarine_core::api::tasks::{Task, planned_note};
use aquamarine_core::api::workspace::Today;
use aquamarine_core::recurrence::Day;
use aquamarine_core::store::{Event, TaskAction, Write};
use aquamarine_kit::{Action, Collapse, IconName, OptionItem, RowItem};
use serde_json::{Map, Value};
use slint::{Color, ComponentHandle, ModelRc, SharedString, VecModel};

use self::dashboard::{KINDS, Needs};
use self::week::Week;
use crate::fields::colors::color_of;
use crate::route::Route;
use crate::screens::{Context, Shown};
use crate::task_line::{Facts, clock, day_month, written_day, project, today};
use crate::{
    CardRow, CountEntry, DayTask, RoutineEntry, ScheduleEntry, TagEntry, TodayCard, TodayState,
};

const WEEKDAYS: [&str; 7] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTH_NAMES: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];
const RECENT: usize = 8;

pub fn open(cx: &Context, _route: &Route) -> Box<dyn Shown> {
    let screen = Rc::new(TodayScreen {
        cx: cx.clone(),
        day: RefCell::new(None),
        problem: RefCell::new(String::new()),
        generation: Cell::new(0),
        editing: Cell::new(false),
        adding: Cell::new(false),
        picking: RefCell::new(None),
        month: Cell::new(None),
        loading: RefCell::new(HashSet::new()),
        unloaded: RefCell::new(HashMap::new()),
        syncing: Cell::new(cx.store.status().syncing),
        week: RefCell::new(None),
        recent: RefCell::new(Vec::new()),
    });
    screen.connect();
    screen.read_day();
    screen.show();
    Box::new(Showing(screen))
}

struct Showing(Rc<TodayScreen>);

impl Shown for Showing {
    fn changed(&self, events: &[Event]) {
        self.0.changed(events);
    }
}

/// A Note, Task or Routine card waiting for its record.
struct Picking {
    needs: Needs,
    /// The ids the picker lists, in its order.
    ids: Vec<String>,
}

struct TodayScreen {
    cx: Context,
    day: RefCell<Option<Today>>,
    problem: RefCell<String>,
    /// Only the newest `/today` answer is shown.
    generation: Cell<u64>,
    editing: Cell<bool>,
    adding: Cell<bool>,
    picking: RefCell<Option<Picking>>,
    /// The Calendar card's month when stepped away from this one.
    month: Cell<Option<(i32, u8)>>,
    /// Notes whose bodies are being fetched for a Note card.
    loading: RefCell<HashSet<String>>,
    /// Why a note's body could not be fetched; it is not asked for again
    /// while the screen is open.
    unloaded: RefCell<HashMap<String, String>>,
    syncing: Cell<bool>,
    week: RefCell<Option<Rc<Week>>>,
    /// The page ids the Recent pages card lists.
    recent: RefCell<Vec<String>>,
}

impl TodayScreen {
    fn connect(self: &Rc<Self>) {
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let g = window.global::<TodayState>();
        g.set_editing(false);
        g.set_adding(false);
        g.set_drag_from(-1);
        g.set_drop_index(-1);
        let weak = Rc::downgrade(self);
        let with = move |f: &dyn Fn(&Rc<TodayScreen>)| {
            if let Some(s) = weak.upgrade() {
                f(&s);
            }
        };
        let w = with.clone();
        g.on_action(move |id| w(&|s| s.action(&id)));
        let w = with.clone();
        g.on_toggled(move |id, done| w(&|s| s.toggled(&id, done)));
        let w = with.clone();
        g.on_go(move |path| w(&|s| (s.cx.navigate)(Route::parse(&path))));
        let w = with.clone();
        g.on_moved(move |from, to| {
            w(&|s| {
                s.edit(|cards| dashboard::move_card(cards, from as usize, to.max(0) as usize))
            })
        });
        let w = with.clone();
        g.on_removed(move |i| {
            w(&|s| {
                s.edit(|cards| {
                    if (i as usize) < cards.len() {
                        cards.remove(i as usize);
                    }
                })
            })
        });
        let w = with.clone();
        g.on_resized(move |i| {
            w(&|s| {
                s.edit(|cards| {
                    if let Some(card) = cards.get_mut(i as usize) {
                        card["wide"] = Value::Bool(!dashboard::wide(card));
                    }
                })
            })
        });
        let w = with.clone();
        g.on_added(move |i| w(&|s| s.add(i as usize)));
        let w = with.clone();
        g.on_picker_searched(move |text| w(&|s| s.list_picker(&text)));
        let w = with.clone();
        g.on_picked(move |i| w(&|s| s.picked(i as usize)));
        let w = with.clone();
        g.on_recent_opened(move |i| {
            w(&|s| {
                let id = s.recent.borrow().get(i as usize).cloned();
                if let Some(id) = id {
                    (s.cx.navigate)(Route::Page(id));
                }
            })
        });
        let w = with.clone();
        g.on_month_stepped(move |delta| {
            w(&|s| {
                let (year, month) = s.month();
                let index = year * 12 + i32::from(month) - 1 + delta;
                s.month.set(Some((index.div_euclid(12), (index.rem_euclid(12) + 1) as u8)));
                s.show();
            })
        });
        // There is no task list filtered to one day yet; the day opens the
        // task list.
        g.on_day_opened(move |_| {
            with(&|s| {
                (s.cx.navigate)(Route::Tasks {
                    view: Some("list".into()),
                    inbox: false,
                })
            })
        });
    }

    fn changed(self: &Rc<Self>, events: &[Event]) {
        let mut stale = false;
        let mut synced = false;
        for event in events {
            match event {
                Event::TodayStale | Event::Reloaded => stale = true,
                Event::Status(status) => {
                    if self.syncing.get() && !status.syncing {
                        synced = true;
                    }
                    self.syncing.set(status.syncing);
                }
                _ => {}
            }
        }
        if stale {
            self.read_day();
        }
        if synced && let Some(week) = self.week.borrow().clone() {
            week.read();
        }
        self.show();
    }

    fn read_day(self: &Rc<Self>) {
        let generation = self.generation.get() + 1;
        self.generation.set(generation);
        let store = self.cx.store.clone();
        let weak = Rc::downgrade(self);
        spawn(async move {
            let answer = store.today(None).await;
            let Some(s) = weak.upgrade() else { return };
            if s.generation.get() != generation {
                return;
            }
            match answer {
                Ok(day) => {
                    *s.day.borrow_mut() = Some(day);
                    s.problem.borrow_mut().clear();
                }
                Err(e) => *s.problem.borrow_mut() = e.message,
            }
            s.show();
        });
    }

    fn preferences(&self) -> Option<Map<String, Value>> {
        self.cx.store.me().map(|me| me.account.preferences)
    }

    fn cards(&self) -> Vec<Value> {
        dashboard::read(self.preferences().as_ref())
    }

    /// Changes the cards and saves them at once.
    fn edit(self: &Rc<Self>, f: impl FnOnce(&mut Vec<Value>)) {
        let mut cards = self.cards();
        f(&mut cards);
        self.save(cards);
    }

    fn save(self: &Rc<Self>, cards: Vec<Value>) {
        self.cx.store.write(Write::Preferences {
            preferences: dashboard::preference(cards),
        });
        (self.cx.changed)();
        let store = self.cx.store.clone();
        let changed = self.cx.changed.clone();
        spawn(async move {
            store.flush().await;
            changed();
        });
    }

    fn action(self: &Rc<Self>, id: &str) {
        match id {
            "week" => {
                let mut cards = self.cards();
                if dashboard::with_week(&mut cards) {
                    self.save(cards);
                }
                let weak = Rc::downgrade(self);
                // The new card is laid out on the next frame.
                slint::Timer::single_shot(std::time::Duration::from_millis(50), move || {
                    if let Some(s) = weak.upgrade()
                        && let Some(window) = s.cx.window.upgrade()
                    {
                        let g = window.global::<TodayState>();
                        g.set_week_requests(g.get_week_requests() + 1);
                    }
                });
            }
            "autoplan" => self.autoplan(),
            "edit" => {
                self.editing.set(true);
                self.show();
            }
            "done" => {
                self.editing.set(false);
                self.adding.set(false);
                self.show();
            }
            "reset" => self.save(dashboard::default_cards()),
            "add" => {
                self.adding.set(!self.adding.get());
                self.show();
            }
            _ => {}
        }
    }

    fn autoplan(self: &Rc<Self>) {
        let store = self.cx.store.clone();
        let weak = Rc::downgrade(self);
        spawn(async move {
            let answer = store.plan_unscheduled(None, None).await;
            let Some(s) = weak.upgrade() else { return };
            match answer {
                Ok(n) => s.note(&planned_note(n), false),
                Err(e) => s.note(&e.message, true),
            }
            (s.cx.changed)();
            s.read_day();
        });
    }

    fn note(&self, text: &str, error: bool) {
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let g = window.global::<TodayState>();
        g.set_note(text.into());
        g.set_note_kind(if error {
            crate::ToastKind::Error
        } else {
            crate::ToastKind::Info
        });
        g.set_note_requests(g.get_note_requests() + 1);
    }

    fn add(self: &Rc<Self>, index: usize) {
        let Some(kind) = KINDS.get(index) else { return };
        match kind.needs {
            None => self.edit(|cards| {
                cards.push(serde_json::json!({ "kind": kind.kind, "wide": false }))
            }),
            Some(needs) => {
                *self.picking.borrow_mut() = Some(Picking {
                    needs,
                    ids: Vec::new(),
                });
                self.list_picker("");
                if let Some(window) = self.cx.window.upgrade() {
                    let g = window.global::<TodayState>();
                    g.set_picker_label(
                        match needs {
                            Needs::Page => "Pick a note",
                            Needs::Task => "Pick a task",
                            Needs::Routine => "Pick a routine",
                        }
                        .into(),
                    );
                    g.set_picker_requests(g.get_picker_requests() + 1);
                }
            }
        }
    }

    fn list_picker(&self, query: &str) {
        let mut picking = self.picking.borrow_mut();
        let Some(picking) = picking.as_mut() else {
            return;
        };
        let query = query.trim().to_lowercase();
        let matches = |name: &str| query.is_empty() || name.to_lowercase().contains(&query);
        let store = &self.cx.store;
        let found: Vec<(String, String, IconName)> = match picking.needs {
            Needs::Page => store
                .pages()
                .into_iter()
                .filter(|p| p.is_note())
                .filter_map(|p| Some((p.id().to_string(), p.title()?.to_string(), IconName::File)))
                .filter(|(_, t, _)| matches(t))
                .collect(),
            Needs::Task => store
                .tasks()
                .into_iter()
                .filter(|t| t.status != "done" && matches(&t.title))
                .map(|t| (t.id, t.title, IconName::Check))
                .collect(),
            Needs::Routine => store
                .routines()
                .into_iter()
                .filter(|r| r.archived_at.is_none() && matches(&r.name))
                .map(|r| (r.id, r.name, IconName::Clock))
                .collect(),
        };
        picking.ids = found.iter().map(|(id, ..)| id.clone()).collect();
        let items: Vec<OptionItem> = found
            .into_iter()
            .map(|(_, title, icon)| OptionItem {
                label: title.into(),
                icon,
                ..OptionItem::default()
            })
            .collect();
        if let Some(window) = self.cx.window.upgrade() {
            window
                .global::<TodayState>()
                .set_picker_items(model(items));
        }
    }

    fn picked(self: &Rc<Self>, index: usize) {
        let Some(picking) = self.picking.borrow_mut().take() else {
            return;
        };
        let Some(id) = picking.ids.get(index).cloned() else {
            return;
        };
        let kind = match picking.needs {
            Needs::Page => "note",
            Needs::Task => "task",
            Needs::Routine => "routine",
        };
        self.edit(|cards| {
            let mut card = Map::new();
            card.insert("kind".into(), kind.into());
            card.insert("wide".into(), false.into());
            card.insert(picking.needs.field().into(), id.into());
            cards.push(Value::Object(card));
        });
    }

    fn toggled(&self, id: &str, done: bool) {
        let action = if done {
            TaskAction::Complete
        } else {
            TaskAction::Reopen
        };
        self.cx.store.write(Write::Task {
            id: id.to_string(),
            action,
        });
        (self.cx.changed)();
        let store = self.cx.store.clone();
        let changed = self.cx.changed.clone();
        spawn(async move {
            store.flush().await;
            changed();
        });
    }

    /// The day the server answered for, else this device's.
    fn date(&self) -> Day {
        self.day
            .borrow()
            .as_ref()
            .and_then(|d| Day::parse(&d.date))
            .unwrap_or_else(today)
    }

    fn month(&self) -> (i32, u8) {
        self.month.get().unwrap_or_else(|| {
            let date = self.date();
            (date.year(), date.month())
        })
    }

    fn show(self: &Rc<Self>) {
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let g = window.global::<TodayState>();
        let store = &self.cx.store;
        let me = store.me();
        let preferences = me.as_ref().map(|me| &me.account.preferences);
        let twelve_hour = preferences
            .and_then(|p| p.get("time_format"))
            .and_then(Value::as_str)
            == Some("12h");
        let default_minutes = preferences
            .and_then(|p| p.get("default_task_minutes"))
            .and_then(Value::as_i64)
            .unwrap_or(30);
        let date = self.date();
        let offline = store.status().offline;
        let projects = store.projects();
        let tasks = store.tasks();
        let look = Look {
            date,
            twelve_hour,
            default_minutes,
            line: Box::new(move |task: &Task| day_task(task, &projects, date, twelve_hour)),
            current: Box::new({
                let store = store.clone();
                move |task: &Task| store.task(&task.id).unwrap_or_else(|| task.clone())
            }),
        };
        let line = &look.line;

        // The server's day is the workspace's; this device's may differ, so
        // no date shows until it answers.
        let named = self.day.borrow().is_some();
        g.set_date(if named {
            format!("{} {}", WEEKDAYS[usize::from(date.weekday())], day_month(date)).into()
        } else {
            SharedString::new()
        });
        let editing = self.editing.get();
        let action = |id: &str, label: &str, icon: IconName, primary: bool, disabled: bool| Action {
            id: id.into(),
            label: label.into(),
            icon,
            collapse: Collapse::Medium,
            primary,
            danger: false,
            disabled,
        };
        g.set_actions(model(if editing {
            vec![
                action("reset", "Reset", IconName::None, false, false),
                action("add", "Add card", IconName::Plus, false, false),
                action("done", "Done", IconName::Check, true, false),
            ]
        } else {
            vec![
                action("week", "This week", IconName::Calendar, false, me.is_none()),
                action("autoplan", "Autoplan", IconName::Clock, false, offline),
                action("edit", "Edit", IconName::None, false, me.is_none()),
            ]
        }));
        g.set_editing(editing);
        g.set_adding(editing && self.adding.get());
        g.set_addable(model(
            KINDS
                .iter()
                .map(|k| OptionItem {
                    label: k.name.into(),
                    ..OptionItem::default()
                })
                .collect(),
        ));

        let day = self.day.borrow();
        g.set_loaded(day.is_some());
        g.set_problem(self.problem.borrow().as_str().into());
        if let Some(day) = day.as_ref() {
            self.show_day(&g, day, &tasks, &look);
        }
        drop(day);
        self.show_widgets(&g, &tasks, date, line);

        let cards = dashboard::read(preferences);
        if cards.iter().any(|c| dashboard::kind_of(c) == "week") && self.week.borrow().is_none() {
            *self.week.borrow_mut() = Some(Week::open(&window, store.clone()));
        }
        let cards: Vec<TodayCard> = cards
            .iter()
            .enumerate()
            .map(|(i, c)| self.card(i, c, line))
            .collect();
        g.set_rows(model(rows(&cards)));
        g.set_cards(model(cards));
    }

    fn show_day(&self, g: &TodayState, day: &Today, tasks: &[Task], look: &Look) {
        let (date, line, current) = (look.date, &look.line, &look.current);
        let sum = summary(tasks, date, look.default_minutes);
        let total = sum.done + sum.left;
        g.set_done(sum.done as f32);
        g.set_total(total as f32);
        if total == 0 {
            g.set_done_text("Nothing due today".into());
            g.set_share_text(SharedString::new());
        } else {
            g.set_done_text(format!("{} of {total} done", sum.done).into());
            g.set_share_text(format!("{}%", sum.done * 100 / total).into());
        }
        let inbox = tasks
            .iter()
            .filter(|t| t.parent_id.is_none() && t.status == "inbox")
            .count();
        let count = |value: String, label: &str, route: &str| CountEntry {
            value: value.into(),
            label: label.into(),
            route: route.into(),
        };
        // No task list takes a date range yet, so "Left today" and
        // "Overdue" open the plain list.
        g.set_summary(model(vec![
            count(sum.left.to_string(), "Left today", "tasks/list"),
            count(sum.overdue.to_string(), "Overdue", "tasks/list"),
            count(inbox.to_string(), "Inbox", "inbox"),
            count(fmt_minutes(sum.planned), "Planned", ""),
        ]));

        let next = day.next_task.as_ref().map(current);
        g.set_has_next(next.is_some());
        if let Some(next) = next.as_ref() {
            g.set_next(line(next));
        }

        let mut schedule: Vec<(String, ScheduleEntry)> = day
            .events
            .iter()
            .map(|e| (e.fields.starts_at.clone(), event_entry(e, look.twelve_hour)))
            .collect();
        schedule.extend(day.scheduled.iter().map(|t| {
            let t = current(t);
            let task = line(&t);
            (
                t.scheduled_at.clone().unwrap_or_default(),
                ScheduleEntry {
                    event: false,
                    time: SharedString::new(),
                    title: task.title.clone(),
                    detail: SharedString::new(),
                    task,
                },
            )
        }));
        schedule.sort_by(|a, b| a.0.cmp(&b.0));
        g.set_schedule(model(schedule.into_iter().map(|(_, e)| e).collect()));
        let lines = |list: &[Task]| model(list.iter().map(|t| line(&current(t))).collect());
        g.set_due(lines(&day.due));
        g.set_overdue(lines(&day.overdue));
        g.set_routines(model(
            day.routines
                .iter()
                .map(|r| RoutineEntry {
                    id: r.id.as_str().into(),
                    name: match r.icon.as_deref().filter(|i| !i.is_empty()) {
                        Some(icon) => format!("{icon} {}", r.name).into(),
                        None => r.name.as_str().into(),
                    },
                    time: fmt_seconds(r.predicted_seconds).into(),
                })
                .collect(),
        ));
    }

    fn show_widgets(
        &self,
        g: &TodayState,
        tasks: &[Task],
        date: Day,
        line: &dyn Fn(&Task) -> DayTask,
    ) {
        let store = &self.cx.store;
        let open: Vec<&Task> = tasks
            .iter()
            .filter(|t| t.parent_id.is_none() && t.status != "done")
            .collect();
        let day_of = |t: &Task| {
            t.scheduled_at
                .as_deref()
                .and_then(written_day)
                .or_else(|| t.due_on.as_deref().and_then(Day::parse))
        };
        let pages = store.pages();
        let count = |value: usize, label: &str, route: &str| CountEntry {
            value: value.to_string().into(),
            label: label.into(),
            route: route.into(),
        };
        g.set_counts(model(vec![
            count(
                open.iter().filter(|t| t.status == "inbox").count(),
                "Inbox",
                "inbox",
            ),
            count(
                open.iter().filter(|t| day_of(t) == Some(date)).count(),
                "Today",
                "tasks/list",
            ),
            count(
                open.iter()
                    .filter(|t| day_of(t).is_some_and(|d| d < date))
                    .count(),
                "Overdue",
                "tasks/list",
            ),
            count(open.len(), "Open", "tasks/list"),
            count(
                pages.iter().filter(|p| p.is_note()).count(),
                "Pages",
                "pages",
            ),
        ]));

        let mut recent: Vec<_> = pages.iter().filter(|p| p.is_note()).collect();
        recent.sort_by(|a, b| b.fields.updated_at.cmp(&a.fields.updated_at));
        recent.truncate(RECENT);
        *self.recent.borrow_mut() = recent.iter().map(|p| p.id().to_string()).collect();
        g.set_recent(model(
            recent
                .iter()
                .map(|p| RowItem {
                    title: p.title().unwrap_or("Locked note").into(),
                    trailing: written_day(&p.fields.updated_at)
                        .map(|d| crate::task_line::day(&d.to_string(), date))
                        .unwrap_or_default()
                        .into(),
                    icon: IconName::File,
                    ..RowItem::default()
                })
                .collect(),
        ));

        let mut tags: BTreeMap<&str, usize> = BTreeMap::new();
        for tag in open.iter().flat_map(|t| &t.tags) {
            *tags.entry(tag).or_default() += 1;
        }
        for tag in pages.iter().flat_map(|p| &p.fields.tags) {
            *tags.entry(tag).or_default() += 1;
        }
        g.set_tags(model(
            tags.into_iter()
                .map(|(name, n)| TagEntry {
                    name: name.into(),
                    count: n.to_string().into(),
                    route: Route::Tag(name.to_string()).path().into(),
                })
                .collect(),
        ));

        let mut list: Vec<&Task> = open.clone();
        list.sort_by(|a, b| {
            (a.due_on.as_deref().unwrap_or("9999"), a.position)
                .cmp(&(b.due_on.as_deref().unwrap_or("9999"), b.position))
        });
        g.set_open_tasks(model(list.iter().map(|t| line(t)).collect()));

        let (year, month) = self.month();
        let week_start = self
            .preferences()
            .and_then(|p| p.get("week_start").and_then(Value::as_str).map(str::to_string));
        g.set_month_label(format!("{} {year}", MONTH_NAMES[usize::from(month - 1)]).into());
        g.set_year(year);
        g.set_month(i32::from(month));
        g.set_week_start(i32::from(week_start.as_deref() != Some("sunday")));
        g.set_today_day(if (date.year(), date.month()) == (year, month) {
            i32::from(date.day())
        } else {
            0
        });
        let mut busy = vec![false; 31];
        for d in open.iter().filter_map(|t| day_of(t)) {
            if (d.year(), d.month()) == (year, month) {
                busy[usize::from(d.day() - 1)] = true;
            }
        }
        g.set_busy(model(busy));
    }

    fn card(self: &Rc<Self>, index: usize, card: &Value, line: &dyn Fn(&Task) -> DayTask) -> TodayCard {
        let kind = dashboard::kind_of(card);
        let known = dashboard::find(kind);
        let mut out = TodayCard {
            index: index as i32,
            kind: known.map_or("", |k| k.kind).into(),
            title: known.map_or("Unknown card", |k| k.name).into(),
            wide: dashboard::wide(card),
            ..TodayCard::default()
        };
        let Some(needs) = known.and_then(|k| k.needs) else {
            return out;
        };
        let id = dashboard::record(card, needs);
        out.record = id.into();
        let store = &self.cx.store;
        match needs {
            Needs::Page => match store.page(id) {
                None => out.gone = "This note was deleted.".into(),
                Some(page) if page.locked() => {
                    out.gone = "This note is locked. Open it to unlock.".into()
                }
                Some(page) => {
                    if let Some(title) = page.title() {
                        out.title = title.into();
                    }
                    let unloaded = self.unloaded.borrow().get(id).cloned();
                    match (page.body(), unloaded) {
                        (Some(body), _) => out.text = excerpt(body).into(),
                        (None, Some(problem)) => out.gone = problem.into(),
                        (None, None) => {
                            out.loading = true;
                            self.load(id);
                        }
                    }
                }
            },
            Needs::Task => match store.task(id) {
                Some(task) if task.status != "done" => out.task = line(&task),
                _ => out.gone = "This task is done or was deleted.".into(),
            },
            Needs::Routine => match store.routines().into_iter().find(|r| r.id == id) {
                None => out.gone = "This routine was deleted.".into(),
                Some(routine) => {
                    out.title = routine.name.as_str().into();
                    out.text = routine
                        .steps
                        .iter()
                        .map(|s| match s.icon.as_deref().filter(|i| !i.is_empty()) {
                            Some(icon) => format!("{icon} {}", s.name),
                            None => s.name.clone(),
                        })
                        .collect::<Vec<_>>()
                        .join("\n")
                        .into();
                }
            },
        }
        out
    }

    /// Fetches a note's body for its card, once.
    fn load(self: &Rc<Self>, id: &str) {
        if !self.loading.borrow_mut().insert(id.to_string()) {
            return;
        }
        let store = self.cx.store.clone();
        let weak = Rc::downgrade(self);
        let id = id.to_string();
        spawn(async move {
            let answer = store.load_page(&id).await;
            let Some(s) = weak.upgrade() else { return };
            match answer {
                Ok(_) => {
                    s.loading.borrow_mut().remove(&id);
                }
                Err(e) => {
                    s.unloaded.borrow_mut().insert(id, e.message);
                }
            }
            s.show();
        });
    }
}

/// How rows read for this window's draw.
struct Look {
    date: Day,
    twelve_hour: bool,
    default_minutes: i64,
    line: Box<dyn Fn(&Task) -> DayTask>,
    /// The store's copy of a task the server listed, so a change made here
    /// shows before `/today` is read again.
    current: Box<dyn Fn(&Task) -> Task>,
}

struct Summary {
    done: usize,
    left: usize,
    overdue: usize,
    planned: i64,
}

/// Today's top-level tasks as the store has them, so a task completed here
/// counts at once.
fn summary(tasks: &[Task], date: Day, default_minutes: i64) -> Summary {
    let mut sum = Summary {
        done: 0,
        left: 0,
        overdue: 0,
        planned: 0,
    };
    for task in tasks.iter().filter(|t| t.parent_id.is_none()) {
        if task.status == "done" {
            if task.completed_at.as_deref().and_then(written_day) == Some(date) {
                sum.done += 1;
            }
            continue;
        }
        let scheduled = task.scheduled_at.as_deref().and_then(written_day);
        let Some(day) = scheduled.or_else(|| task.due_on.as_deref().and_then(Day::parse)) else {
            continue;
        };
        if day == date {
            sum.left += 1;
            if scheduled.is_some() {
                sum.planned += task.duration_minutes.unwrap_or(default_minutes);
            }
        } else if day < date {
            sum.overdue += 1;
        }
    }
    sum
}

fn day_task(task: &Task, projects: &[Project], date: Day, twelve_hour: bool) -> DayTask {
    let done = task.status == "done";
    let on_day = task
        .scheduled_at
        .as_deref()
        .and_then(written_day)
        .is_some_and(|d| d == date);
    let mut parts = Vec::new();
    // A time today reads as the clock alone.
    if on_day && let Some(at) = task.scheduled_at.as_deref().and_then(|s| clock(s, twelve_hour)) {
        parts.push(at);
    }
    parts.extend(
        Facts {
            due_on: task.due_on.as_deref(),
            scheduled_at: task.scheduled_at.as_deref().filter(|_| !on_day),
            duration_minutes: task.duration_minutes,
            recurrence: task.recurrence.as_deref(),
            location: task.location.as_deref(),
            tags: &task.tags,
        }
        .parts(date),
    );
    let project = project(projects, task.project_id.as_deref());
    DayTask {
        id: task.id.as_str().into(),
        title: task.title.as_str().into(),
        meta: parts.join(" · ").into(),
        project: project.map_or_else(Default::default, |p| p.name.as_str().into()),
        project_color: project.map_or_else(Color::default, |p| color_of(&p.color)),
        done,
        overdue: !done
            && task
                .due_on
                .as_deref()
                .and_then(Day::parse)
                .is_some_and(|d| d < date),
    }
}

fn event_entry(event: &CalendarEvent, twelve_hour: bool) -> ScheduleEntry {
    let (title, location) = match &event.content {
        EventContent::Plain {
            title, location, ..
        } => (title.clone(), location.clone().unwrap_or_default()),
        EventContent::Sealed { .. } => ("Locked event".to_string(), String::new()),
    };
    let time = if event.fields.all_day {
        "all day".to_string()
    } else {
        clock(&event.fields.starts_at, twelve_hour).unwrap_or_default()
    };
    ScheduleEntry {
        event: true,
        time: time.into(),
        title: title.into(),
        detail: location.into(),
        task: DayTask::default(),
    }
}

/// Half-width cards two to a row; a full-width card has a row of its own.
fn rows(cards: &[TodayCard]) -> Vec<CardRow> {
    let mut rows = Vec::new();
    let mut half: Option<TodayCard> = None;
    for card in cards {
        if card.wide {
            if let Some(h) = half.take() {
                rows.push(vec![h]);
            }
            rows.push(vec![card.clone()]);
        } else if let Some(h) = half.take() {
            rows.push(vec![h, card.clone()]);
        } else {
            half = Some(card.clone());
        }
    }
    if let Some(h) = half {
        rows.push(vec![h]);
    }
    rows.into_iter()
        .map(|cards| CardRow { cards: model(cards) })
        .collect()
}

/// The start of a note for its card: the first lines, without the front
/// matter.
fn excerpt(body: &str) -> String {
    let body = body.trim_start();
    let body = body
        .strip_prefix("---\n")
        .and_then(|rest| rest.split_once("\n---").map(|(_, after)| after))
        .unwrap_or(body);
    body.trim()
        .lines()
        .take(12)
        .collect::<Vec<_>>()
        .join("\n")
}

/// "45 min", "2 h" or "2 h 40 min"; "0 min" for none.
pub(super) fn fmt_minutes(minutes: i64) -> String {
    if minutes < 60 {
        return format!("{} min", minutes.max(0));
    }
    match minutes % 60 {
        0 => format!("{} h", minutes / 60),
        m => format!("{} h {m} min", minutes / 60),
    }
}

/// "40s", or the minutes rounded as [`fmt_minutes`] gives them.
pub(super) fn fmt_seconds(seconds: i64) -> String {
    if seconds < 60 {
        return format!("{}s", seconds.max(0));
    }
    fmt_minutes((seconds + 30) / 60)
}

pub(super) fn model<T: Clone + 'static>(items: Vec<T>) -> ModelRc<T> {
    ModelRc::new(VecModel::from(items))
}

pub(super) fn spawn(future: impl std::future::Future<Output = ()> + 'static) {
    if let Err(e) = slint::spawn_local(future) {
        eprintln!("aquamarine: could not start a task: {e}");
    }
}
