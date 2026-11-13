//! The Calendar screen (docs/behaviour/calendar/calendar-views.md): day
//! columns of events and scheduled tasks from `GET /calendar`, a task
//! dropped on a column scheduled at the slot under the pointer, and the
//! event dialog in [`editor`].

mod editor;
mod layout;

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use aquamarine_core::api::calendar::{Calendar, CalendarDay, CalendarEvent, EventContent};
use aquamarine_core::api::settings::Connection;
use aquamarine_core::api::tasks::{Task, TaskInput, planned_note};
use aquamarine_core::recurrence::Day;
use aquamarine_core::store::{Event, Write};
use aquamarine_kit::{DragItem, IconName, SegmentOption};
use chrono::{Duration, NaiveDate, Timelike};
use serde_json::Value;
use slint::{Color, ComponentHandle, ModelRc, SharedString, VecModel};

use self::editor::Opening;
use self::layout::{Mode, WEEKDAYS};
use crate::drops::OnDrop;
use crate::fields::colors::color_of;
use crate::fields::open::{Opening as Reference, open_reference};
use crate::route::Route;
use crate::screens::{Context, Shown};
use crate::task_editor::{self, TaskTarget};
use crate::task_line::today;
use crate::{
    CalendarBlock, CalendarChip, CalendarColumn, CalendarSource, CalendarState, MenuEntry,
    MenuKind,
};

/// A task without a length is drawn this long.
const TASK_MINUTES: i64 = 30;

thread_local! {
    /// The mode chosen last in this session.
    static CHOSEN: Cell<Mode> = const { Cell::new(Mode::Week) };
    static FIT_DAY: Cell<bool> = const { Cell::new(false) };
}

pub fn open(cx: &Context, _route: &Route) -> Box<dyn Shown> {
    let screen = Rc::new(CalendarScreen {
        cx: cx.clone(),
        anchor: Cell::new(None),
        fit: Cell::new(7),
        calendar: RefCell::new(None),
        loading: Cell::new(false),
        problem: RefCell::new(String::new()),
        generation: Cell::new(0),
        first_hour: Cell::new(0),
        sources: RefCell::new(Vec::new()),
        on_drop: RefCell::new(None),
    });
    screen.connect();
    screen.read();
    screen.show();
    Box::new(Showing(screen))
}

struct Showing(Rc<CalendarScreen>);

impl Shown for Showing {
    fn changed(&self, events: &[Event]) {
        if events
            .iter()
            .any(|e| matches!(e, Event::TodayStale | Event::Reloaded | Event::ProfileChanged))
        {
            self.0.read();
        }
        self.0.show();
    }
}

struct CalendarScreen {
    cx: Context,
    /// The day the range is built around; `None` until the server names
    /// today.
    anchor: Cell<Option<Day>>,
    /// How many day columns fit the pane.
    fit: Cell<i64>,
    /// The answer drawn, kept while the next range loads.
    calendar: RefCell<Option<Calendar>>,
    loading: Cell<bool>,
    problem: RefCell<String>,
    /// Only the newest answer is drawn.
    generation: Cell<u64>,
    /// The hour of the top row drawn, which drops are measured from.
    first_hour: Cell<u32>,
    /// The connected calendars, in the "Calendars" dialog's order.
    sources: RefCell<Vec<Connection>>,
    on_drop: RefCell<Option<Rc<OnDrop>>>,
}

impl CalendarScreen {
    fn connect(self: &Rc<Self>) {
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let g = window.global::<CalendarState>();
        let weak = Rc::downgrade(self);
        let with = move |f: &dyn Fn(&Rc<CalendarScreen>)| {
            if let Some(s) = weak.upgrade() {
                f(&s);
            }
        };
        let w = with.clone();
        g.on_mode_picked(move |i| {
            w(&|s| {
                if let Some(mode) = usize::try_from(i).ok().and_then(|i| Mode::ALL.get(i)) {
                    CHOSEN.set(*mode);
                    s.read();
                    s.show();
                }
            })
        });
        let w = with.clone();
        g.on_previous(move || w(&|s| s.step(-1)));
        let w = with.clone();
        g.on_next(move || w(&|s| s.step(1)));
        let w = with.clone();
        g.on_today(move || {
            w(&|s| {
                s.anchor.set(s.today());
                s.read();
                s.show();
            })
        });
        let w = with.clone();
        g.on_action(move |id| w(&|s| s.action(&id)));
        let w = with.clone();
        g.on_fits(move |n| {
            w(&|s| {
                let before = s.mode();
                s.fit.set(i64::from(n));
                if s.mode() != before {
                    s.read();
                    s.show();
                }
            })
        });
        let w = with.clone();
        g.on_slot_picked(move |date, from, quarters| {
            w(&|s| s.slot_picked(&date, from, quarters))
        });
        let w = with.clone();
        g.on_opened(move |id, task| w(&|s| s.opened(&id, task)));
        let w = with.clone();
        g.on_sync_source(move |i| w(&|s| s.sync_source(i)));
        let weak = Rc::downgrade(self);
        let on_drop: Rc<OnDrop> = Rc::new(move |item: &DragItem, target: &str, gap: i32| {
            if let Some(s) = weak.upgrade() {
                s.dropped(item, target, gap);
            }
        });
        self.cx.drops.route("calendar:", &on_drop);
        *self.on_drop.borrow_mut() = Some(on_drop);
    }

    fn preference(&self, key: &str) -> Option<String> {
        let me = self.cx.store.me()?;
        me.account
            .preferences
            .get(key)
            .and_then(Value::as_str)
            .map(str::to_string)
    }

    fn mode(&self) -> Mode {
        CHOSEN.get().within(self.fit.get())
    }

    /// The workspace's today, else this device's.
    fn today(&self) -> Option<Day> {
        let named = self
            .calendar
            .borrow()
            .as_ref()
            .and_then(|c| Day::parse(&c.today));
        Some(named.unwrap_or_else(today))
    }

    /// The first and last day asked for.
    fn range(&self) -> Option<(Day, Day)> {
        let anchor = self.anchor.get()?;
        let sunday = self.preference("week_start").as_deref() == Some("sunday");
        let mode = self.mode();
        let first = mode.first(anchor, sunday);
        Some((first, first.add_days(mode.days() - 1)))
    }

    fn step(self: &Rc<Self>, by: i64) {
        let Some(anchor) = self.anchor.get() else {
            return;
        };
        self.anchor.set(Some(anchor.add_days(by * self.mode().days())));
        self.read();
        self.show();
    }

    fn read(self: &Rc<Self>) {
        let generation = self.generation.get() + 1;
        self.generation.set(generation);
        self.loading.set(true);
        let range = self.range();
        let store = self.cx.store.clone();
        let weak = Rc::downgrade(self);
        crate::screens::today::spawn(async move {
            let (from, to) = match range {
                Some((from, to)) => (Some(from.to_string()), Some(to.to_string())),
                None => (None, None),
            };
            let answer = store.calendar(from.as_deref(), to.as_deref()).await;
            let Some(s) = weak.upgrade() else { return };
            if s.generation.get() != generation {
                return;
            }
            s.loading.set(false);
            match answer {
                Ok(calendar) => {
                    *s.calendar.borrow_mut() = Some(calendar);
                    s.problem.borrow_mut().clear();
                }
                Err(e) => *s.problem.borrow_mut() = e.message,
            }
            if s.anchor.get().is_none() {
                s.anchor.set(s.today());
                let asked = s.range().map(|(f, t)| (f.to_string(), t.to_string()));
                let got = s.calendar.borrow().as_ref().map(|c| (c.from.clone(), c.to.clone()));
                if asked != got {
                    s.read();
                }
            }
            s.show();
        });
    }

    fn action(self: &Rc<Self>, id: &str) {
        match id {
            "fit-day" => {
                FIT_DAY.set(!FIT_DAY.get());
                self.show();
            }
            "autoplan" => self.autoplan(),
            "focus" => (self.cx.navigate)(Route::Focus(None)),
            "new-event" => {
                let day = match self.mode() {
                    Mode::Day => self.anchor.get(),
                    _ => None,
                }
                .unwrap_or_else(today);
                let start = self
                    .preference("work_start")
                    .and_then(|t| minutes_of(&t))
                    .unwrap_or(9 * 60);
                self.new_event(day, start, start + 60);
            }
            "calendars" => self.read_sources(true),
            _ => {}
        }
    }

    fn autoplan(self: &Rc<Self>) {
        let Some((from, to)) = self.range() else {
            return;
        };
        let store = self.cx.store.clone();
        let weak = Rc::downgrade(self);
        crate::screens::today::spawn(async move {
            let answer = store
                .plan_unscheduled(Some(&from.to_string()), Some(&to.to_string()))
                .await;
            let Some(s) = weak.upgrade() else { return };
            *s.problem.borrow_mut() = match answer {
                Ok(n) => planned_note(n),
                Err(e) => e.message,
            };
            (s.cx.changed)();
            s.read();
        });
    }

    fn new_event(&self, day: Day, from: i64, to: i64) {
        let Some(date) = layout::naive(day) else {
            return;
        };
        let (Some(start), Some(end)) = (layout::at(date, from), layout::at(date, to)) else {
            return;
        };
        editor::open(&self.cx, Opening::New { start, end });
    }

    fn slot_picked(&self, date: &str, from: i32, quarters: i32) {
        let Some(day) = Day::parse(date) else {
            return;
        };
        let start = i64::from(self.first_hour.get()) * 60 + i64::from(from) * 15;
        self.new_event(day, start, start + i64::from(quarters.max(1)) * 15);
    }

    fn opened(&self, id: &str, task: bool) {
        if task {
            task_editor::open(&self.cx, TaskTarget::Existing(id.to_string()));
            return;
        }
        let event = self
            .calendar
            .borrow()
            .as_ref()
            .and_then(|c| c.days.iter().flat_map(|d| &d.events).find(|e| e.fields.id == id).cloned());
        let Some(event) = event else {
            return;
        };
        if matches!(event.content, EventContent::Sealed { .. }) {
            *self.problem.borrow_mut() = "This event is locked on this device.".into();
            self.show();
            return;
        }
        if let (Some(extension), Some(record)) = (&event.fields.extension_id, &event.fields.record_id) {
            match open_reference(&format!("{extension}/{record}"), "", &[], &[]) {
                Some(Reference::Route(route)) => (self.cx.navigate)(route),
                Some(Reference::Task(task)) => {
                    task_editor::open(&self.cx, TaskTarget::Existing(task));
                }
                Some(Reference::Event(other)) if other != id => self.opened(&other, false),
                Some(Reference::Notice(text)) => {
                    *self.problem.borrow_mut() = text;
                    self.show();
                }
                _ => editor::open(&self.cx, Opening::Existing(Box::new(event))),
            }
            return;
        }
        editor::open(&self.cx, Opening::Existing(Box::new(event)));
    }

    /// A task dropped on a day column: scheduled at the quarter hour `gap`
    /// rows below the first hour, keeping its length.
    fn dropped(&self, item: &DragItem, target: &str, gap: i32) {
        let Some(day) = target.strip_prefix("calendar:").and_then(Day::parse) else {
            return;
        };
        if item.kind != "task" {
            return;
        }
        let Some(task) = self.cx.store.task(&item.id) else {
            return;
        };
        if task.status == "done" {
            return;
        }
        let minutes = i64::from(self.first_hour.get()) * 60 + i64::from(gap.max(0)) * 15;
        let Some(at) = layout::naive(day).and_then(|d| layout::at(d, minutes)) else {
            return;
        };
        self.cx.store.write(Write::UpdateTask {
            id: task.id,
            input: TaskInput {
                scheduled_at: Some(Some(at)),
                ..TaskInput::default()
            },
        });
        (self.cx.changed)();
        let store = self.cx.store.clone();
        let changed = self.cx.changed.clone();
        crate::screens::today::spawn(async move {
            store.flush().await;
            changed();
        });
    }

    /// Reads the connected calendars; `open` shows the dialog.
    fn read_sources(self: &Rc<Self>, open: bool) {
        if open && let Some(window) = self.cx.window.upgrade() {
            let g = window.global::<CalendarState>();
            g.set_sources_loading(true);
            g.set_sources_requests(g.get_sources_requests().wrapping_add(1));
        }
        let store = self.cx.store.clone();
        let weak = Rc::downgrade(self);
        crate::screens::today::spawn(async move {
            let answer = store.connections().await;
            let Some(s) = weak.upgrade() else { return };
            let Some(window) = s.cx.window.upgrade() else {
                return;
            };
            let g = window.global::<CalendarState>();
            g.set_sources_loading(false);
            match answer {
                Ok(all) => {
                    let calendars: Vec<Connection> = all
                        .into_iter()
                        .filter(|c| c.provider.ends_with("calendar"))
                        .collect();
                    let rows: Vec<CalendarSource> = calendars.iter().map(source_row).collect();
                    g.set_sources(ModelRc::new(VecModel::from(rows)));
                    g.set_sources_error(SharedString::new());
                    *s.sources.borrow_mut() = calendars;
                }
                Err(e) => g.set_sources_error(e.message.into()),
            }
        });
    }

    fn sync_source(self: &Rc<Self>, index: i32) {
        let Some(provider) = usize::try_from(index)
            .ok()
            .and_then(|i| self.sources.borrow().get(i).map(|c| c.provider.clone()))
        else {
            return;
        };
        let store = self.cx.store.clone();
        let weak = Rc::downgrade(self);
        crate::screens::today::spawn(async move {
            let answer = store.sync_connection(&provider).await;
            let Some(s) = weak.upgrade() else { return };
            if let Err(e) = answer
                && let Some(window) = s.cx.window.upgrade()
            {
                window
                    .global::<CalendarState>()
                    .set_sources_error(e.message.into());
            }
            s.read_sources(false);
            s.read();
        });
    }

    fn show(&self) {
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let g = window.global::<CalendarState>();
        let mode = self.mode();
        let twelve_hour = self.preference("time_format").as_deref() == Some("12h");
        let fit_day = FIT_DAY.get();

        let modes: Vec<SegmentOption> = Mode::ALL
            .iter()
            .map(|m| SegmentOption {
                label: m.label().into(),
                icon: IconName::None,
            })
            .collect();
        g.set_modes(ModelRc::new(VecModel::from(modes)));
        g.set_mode(Mode::ALL.iter().position(|m| *m == CHOSEN.get()).unwrap_or(2) as i32);
        g.set_step(mode.step().into());
        g.set_fit_day(fit_day);
        g.set_loading(self.loading.get());
        g.set_notice(self.problem.borrow().as_str().into());
        g.set_actions(ModelRc::new(VecModel::from(vec![
            MenuEntry {
                kind: MenuKind::Check,
                checked: fit_day,
                ..entry("fit-day", "Fit day", IconName::None)
            },
            entry("autoplan", "Autoplan", IconName::Clock),
            entry("focus", "Focus", IconName::None),
            entry("new-event", "New event", IconName::Plus),
            entry("calendars", "Calendars", IconName::Calendar),
        ])));

        // While a range loads, the last answer stays drawn.
        let calendar = self.calendar.borrow();
        let days: Vec<Day> = match (calendar.as_ref(), self.range()) {
            (Some(c), _) if self.loading.get() || self.range().is_none() => {
                c.days.iter().filter_map(|d| Day::parse(&d.date)).collect()
            }
            (_, Some((from, _))) => (0..mode.days()).map(|n| from.add_days(n)).collect(),
            _ => Vec::new(),
        };
        g.set_heading(match (days.first(), days.last()) {
            (Some(first), Some(last)) => layout::heading(*first, *last).into(),
            _ => SharedString::new(),
        });

        let workspace_today = calendar
            .as_ref()
            .and_then(|c| Day::parse(&c.today))
            .unwrap_or_else(today);
        let projects = self.cx.store.projects();
        let task_color = |task: &Task| {
            task.project_id
                .as_ref()
                .and_then(|id| projects.iter().find(|p| p.id == *id))
                .map_or_else(|| color_of("gray"), |p| color_of(&p.color))
        };
        let mut columns: Vec<(Day, Vec<Placed>, Vec<CalendarChip>)> = Vec::new();
        for day in &days {
            let found = calendar
                .as_ref()
                .and_then(|c| c.days.iter().find(|d| d.date == day.to_string()));
            let (placed, chips) = match (found, layout::naive(*day)) {
                (Some(found), Some(date)) => self.blocks(found, date, twelve_hour, &task_color),
                _ => (Vec::new(), Vec::new()),
            };
            columns.push((*day, placed, chips));
        }

        let workday = calendar.as_ref().map(|c| c.hours.clone()).unwrap_or_default();
        let (first, last) = layout::visible_hours(
            &workday,
            columns.iter().flat_map(|(_, p, _)| p.iter().map(|b| b.span)),
        );
        self.first_hour.set(first);
        g.set_first_hour(first as i32);
        let hours: Vec<SharedString> = (first..=last)
            .map(|h| hour_label(h, twelve_hour).into())
            .collect();
        g.set_hours(ModelRc::new(VecModel::from(hours)));

        let now = chrono::Local::now().naive_local();
        let device_today = today();
        let rows: Vec<CalendarColumn> = columns
            .into_iter()
            .map(|(day, placed, chips)| {
                let offset = i64::from(first) * 60;
                let minute = layout::minute_of(now);
                let shows_now = day == device_today
                    && day == workspace_today
                    && minute >= offset
                    && minute < i64::from(last + 1) * 60;
                let spans: Vec<(i64, i64)> = placed.iter().map(|b| b.span).collect();
                let lanes = layout::lanes(&spans);
                let blocks: Vec<CalendarBlock> = placed
                    .into_iter()
                    .zip(lanes)
                    .map(|(b, (lane, count))| CalendarBlock {
                        top: (b.span.0 - offset) as f32 / 15.0,
                        rows: (b.span.1 - b.span.0) as f32 / 15.0,
                        lane,
                        lanes: count,
                        ..b.block
                    })
                    .collect();
                CalendarColumn {
                    date: day.to_string().into(),
                    weekday: WEEKDAYS[usize::from(day.weekday())].into(),
                    day: day.day().to_string().into(),
                    label: layout::day_label(day).into(),
                    today: day == workspace_today,
                    blocks: ModelRc::new(VecModel::from(blocks)),
                    chips: ModelRc::new(VecModel::from(chips)),
                    now: if shows_now {
                        (minute - offset) as f32 / 15.0
                    } else {
                        -1.0
                    },
                }
            })
            .collect();
        g.set_columns(ModelRc::new(VecModel::from(rows)));
    }

    /// The timed blocks of one day, and its all-day events and due tasks.
    fn blocks(
        &self,
        day: &CalendarDay,
        date: NaiveDate,
        twelve_hour: bool,
        task_color: &dyn Fn(&Task) -> Color,
    ) -> (Vec<Placed>, Vec<CalendarChip>) {
        let mut placed = Vec::new();
        let mut chips = Vec::new();
        for event in &day.events {
            let title = event_title(event);
            if event.fields.all_day {
                chips.push(CalendarChip {
                    id: event.fields.id.as_str().into(),
                    task: false,
                    title: title.into(),
                    done: false,
                });
                continue;
            }
            let (Some(start), Some(end)) = (
                layout::local(&event.fields.starts_at),
                layout::local(&event.fields.ends_at),
            ) else {
                continue;
            };
            let Some(span) = layout::on_day(date, start, end) else {
                continue;
            };
            let mut detail = times(&event.fields.starts_at, &event.fields.ends_at, twelve_hour);
            if let EventContent::Plain {
                location: Some(place),
                ..
            } = &event.content
                && !place.is_empty()
            {
                detail = format!("{detail} · {place}");
            }
            let external = event.fields.source != "aquamarine";
            placed.push(Placed {
                span,
                block: CalendarBlock {
                    id: event.fields.id.as_str().into(),
                    task: false,
                    title: title.into(),
                    detail: detail.into(),
                    color: color_of(if external { "teal" } else { "blue" }),
                    ..CalendarBlock::default()
                },
            });
        }
        for task in &day.scheduled {
            let Some(at) = task.scheduled_at.as_deref() else {
                continue;
            };
            let Some(start) = layout::local(at) else {
                continue;
            };
            let end = task
                .scheduled_end
                .as_deref()
                .and_then(layout::local)
                .unwrap_or_else(|| {
                    start + Duration::minutes(task.duration_minutes.unwrap_or(TASK_MINUTES))
                });
            let Some(span) = layout::on_day(date, start, end) else {
                continue;
            };
            let detail = clock_here(at, twelve_hour).unwrap_or_default();
            placed.push(Placed {
                span,
                block: CalendarBlock {
                    id: task.id.as_str().into(),
                    task: true,
                    title: task.title.as_str().into(),
                    detail: detail.into(),
                    color: task_color(task),
                    done: task.status == "done",
                    ..CalendarBlock::default()
                },
            });
        }
        for task in &day.due {
            chips.push(CalendarChip {
                id: task.id.as_str().into(),
                task: true,
                title: task.title.as_str().into(),
                done: task.status == "done",
            });
        }
        (placed, chips)
    }
}

/// A block with its minutes on the day, before its lane is known.
struct Placed {
    span: (i64, i64),
    block: CalendarBlock,
}

fn entry(id: &str, label: &str, icon: IconName) -> MenuEntry {
    MenuEntry {
        id: id.into(),
        label: label.into(),
        icon,
        ..MenuEntry::default()
    }
}

pub(super) fn event_title(event: &CalendarEvent) -> String {
    match &event.content {
        EventContent::Plain { title, .. } if !title.trim().is_empty() => title.clone(),
        EventContent::Plain { .. } => "Untitled event".into(),
        EventContent::Sealed { .. } => "Locked event".into(),
    }
}

fn times(starts_at: &str, ends_at: &str, twelve_hour: bool) -> String {
    match (clock_here(starts_at, twelve_hour), clock_here(ends_at, twelve_hour)) {
        (Some(start), Some(end)) => format!("{start} – {end}"),
        (Some(start), None) => start,
        _ => String::new(),
    }
}

/// A server time's clock on this device: "09:30", or "9:30 am".
fn clock_here(iso: &str, twelve_hour: bool) -> Option<String> {
    let local = layout::local(iso)?;
    if !twelve_hour {
        return Some(local.format("%H:%M").to_string());
    }
    Some(format!(
        "{}:{:02} {}",
        twelve(local.hour()),
        local.minute(),
        if local.hour() < 12 { "am" } else { "pm" }
    ))
}

fn twelve(hour: u32) -> u32 {
    match hour % 12 {
        0 => 12,
        h => h,
    }
}

fn hour_label(hour: u32, twelve_hour: bool) -> String {
    if !twelve_hour {
        return format!("{hour:02}:00");
    }
    format!("{} {}", twelve(hour), if hour < 12 { "am" } else { "pm" })
}

/// The minutes after midnight of "09:30".
fn minutes_of(clock: &str) -> Option<i64> {
    let (h, m) = clock.split_once(':')?;
    Some(h.trim().parse::<i64>().ok()? * 60 + m.trim().parse::<i64>().ok()?)
}

fn source_row(connection: &Connection) -> CalendarSource {
    let state = connection.connection.as_ref();
    let status = match state {
        Some(s) if s.connected => match (&s.last_error, &s.last_synced_at) {
            (Some(error), _) if !error.is_empty() => format!("Connected. Last sync failed: {error}"),
            (_, Some(at)) => format!(
                "Connected. Synced {}",
                crate::task_line::day(&at[..at.len().min(10)], today())
            ),
            _ => "Connected".into(),
        },
        Some(s) => s.status.clone(),
        None if connection.configured => "Not connected".into(),
        None => "Not set up on this server".into(),
    };
    CalendarSource {
        name: connection.name.as_str().into(),
        status: status.into(),
        connected: state.is_some_and(|s| s.connected),
    }
}
