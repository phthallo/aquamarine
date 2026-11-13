//! The event dialog (docs/behaviour/calendar/calendar-events.md): a new
//! event from a slot or "New event", or an event opened from its block.
//! Times are this device's clock.

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::Duration;

use aquamarine_core::api::calendar::{CalendarEvent, EventContent, EventInput};
use aquamarine_core::api::tasks::{Parsed, TaskInput};
use aquamarine_core::links::{CoreKind, CoreRef};
use aquamarine_core::store::{EventDraft, EventTextDraft, Write};
use chrono::{NaiveDate, NaiveDateTime, NaiveTime};
use slint::{ComponentHandle, SharedString, Timer, TimerMode};

use super::layout;
use crate::EventEditorState;
use crate::fields::record_links::RecordLinks;
use crate::fields::values::{TagsInput, known_tags};
use crate::fields::{Ask, confirm};
use crate::screens::Context;
use crate::screens::today::spawn;
use crate::task_editor::{self, TaskTarget};

const PARSE_AFTER: Duration = Duration::from_millis(300);
const EXAMPLE: &str = "Try “lunch friday 1pm 90m @ Café Lune #social”";
/// Where the events made here come from; any other source is a connected
/// calendar.
const OWN_SOURCE: &str = "aquamarine";

pub enum Opening {
    /// Starts and ends written with this device's offset.
    New { start: String, end: String },
    Existing(Box<CalendarEvent>),
}

/// Opens the dialog, in place of one already open.
pub fn open(cx: &Context, opening: Opening) {
    let Some(window) = cx.window.upgrade() else {
        return;
    };
    let (event, start, end) = match opening {
        Opening::New { start, end } => (None, layout::local(&start), layout::local(&end)),
        Opening::Existing(event) => {
            let start = layout::local(&event.fields.starts_at);
            let end = layout::local(&event.fields.ends_at);
            (Some(*event), start, end)
        }
    };
    let searching = |set: fn(&EventEditorState, bool)| {
        let weak = window.as_weak();
        move |on| {
            if let Some(w) = weak.upgrade() {
                set(&w.global::<EventEditorState>(), on);
            }
        }
    };
    let own = event.as_ref().map(|e| {
        CoreRef {
            kind: CoreKind::Event,
            id: e.fields.id.clone(),
        }
        .to_string()
    });
    let editor = Rc::new(Editor {
        cx: cx.clone(),
        tags: TagsInput::new(
            known_tags(&cx.store),
            searching(|g, on| g.set_tag_searching(on)),
        ),
        links: RecordLinks::new(own, searching(|g, on| g.set_link_searching(on))),
        timer: Timer::default(),
        parsed: RefCell::new(None),
        shown: RefCell::new(Times::default()),
        location_shown: RefCell::new(String::new()),
        tags_by_hand: Cell::new(false),
        closed: Cell::new(false),
        event,
    });
    let g = window.global::<EventEditorState>();
    let (title, location, meeting_url, refs) = match editor.event.as_ref().map(|e| &e.content) {
        Some(EventContent::Plain {
            title,
            location,
            meeting_url,
            record_refs,
        }) => (
            title.clone(),
            location.clone().unwrap_or_default(),
            meeting_url.clone().unwrap_or_default(),
            record_refs.clone(),
        ),
        _ => Default::default(),
    };
    let existing = editor.event.as_ref();
    g.set_heading(if existing.is_some() { "Event" } else { "New event" }.into());
    g.set_existing(existing.is_some());
    g.set_source(
        existing
            .filter(|e| e.fields.source != OWN_SOURCE)
            .map(|e| {
                format!(
                    "From {}. Changes here do not reach that calendar.",
                    e.fields.source
                )
            })
            .unwrap_or_default()
            .into(),
    );
    g.set_error(SharedString::new());
    g.set_saving(false);
    g.set_title(title.as_str().into());
    g.set_title_hint(if title.is_empty() { EXAMPLE } else { "" }.into());
    g.set_kind(0);
    g.set_all_day(existing.is_some_and(|e| e.fields.all_day));
    g.set_location(location.as_str().into());
    g.set_meeting_url(meeting_url.as_str().into());
    g.set_tag_text(SharedString::new());
    g.set_link_text(SharedString::new());
    *editor.location_shown.borrow_mut() = location;
    editor.show_times(&g, Times::of(start, end));
    editor
        .tags
        .set(existing.map(|e| e.fields.tags.clone()).unwrap_or_default());
    editor.links.set(&cx.store, refs);
    g.set_tag_chips(editor.tags.chips());
    g.set_tag_suggestions(editor.tags.suggestions());
    g.set_link_chips(editor.links.chips());
    g.set_link_suggestions(editor.links.suggestions());
    bind(&editor, &g);
    g.set_open_requests(g.get_open_requests().wrapping_add(1));
}

/// The four time fields as they show: `YYYY-MM-DD` and `HH:MM`.
#[derive(Clone, Default, PartialEq)]
struct Times {
    start_date: String,
    start_time: String,
    end_date: String,
    end_time: String,
}

impl Times {
    fn of(start: Option<NaiveDateTime>, end: Option<NaiveDateTime>) -> Times {
        let date = |t: Option<NaiveDateTime>| t.map(|t| t.format("%Y-%m-%d").to_string());
        let time = |t: Option<NaiveDateTime>| t.map(|t| t.format("%H:%M").to_string());
        Times {
            start_date: date(start).unwrap_or_default(),
            start_time: time(start).unwrap_or_default(),
            end_date: date(end).unwrap_or_default(),
            end_time: time(end).unwrap_or_default(),
        }
    }

    fn read(g: &EventEditorState) -> Times {
        Times {
            start_date: g.get_start_date().into(),
            start_time: g.get_start_time().into(),
            end_date: g.get_end_date().into(),
            end_time: g.get_end_time().into(),
        }
    }

    /// The start and end; a blank time is midnight.
    fn span(&self) -> Option<(NaiveDateTime, NaiveDateTime)> {
        let at = |date: &str, time: &str| {
            let date = NaiveDate::parse_from_str(date, "%Y-%m-%d").ok()?;
            let time = if time.is_empty() {
                NaiveTime::MIN
            } else {
                NaiveTime::parse_from_str(time, "%H:%M").ok()?
            };
            Some(date.and_time(time))
        };
        Some((
            at(&self.start_date, &self.start_time)?,
            at(&self.end_date, &self.end_time)?,
        ))
    }
}

struct Editor {
    cx: Context,
    /// The event being edited; `None` for a new one.
    event: Option<CalendarEvent>,
    tags: TagsInput,
    links: RecordLinks,
    timer: Timer,
    /// The title the server last parsed and its answer.
    parsed: RefCell<Option<(String, Parsed)>>,
    /// The times the dialog last put in the fields; fields that differ
    /// were changed by hand and a parse leaves them.
    shown: RefCell<Times>,
    location_shown: RefCell<String>,
    tags_by_hand: Cell<bool>,
    closed: Cell<bool>,
}

impl Editor {
    fn state(&self, f: impl FnOnce(&EventEditorState)) {
        if let Some(window) = self.cx.window.upgrade() {
            f(&window.global::<EventEditorState>());
        }
    }

    fn show_times(&self, g: &EventEditorState, times: Times) {
        g.set_start_date(times.start_date.as_str().into());
        g.set_start_time(times.start_time.as_str().into());
        g.set_end_date(times.end_date.as_str().into());
        g.set_end_time(times.end_time.as_str().into());
        *self.shown.borrow_mut() = times;
    }

    fn close(&self) {
        self.closed.set(true);
        self.timer.stop();
        self.state(|g| g.set_close_requests(g.get_close_requests().wrapping_add(1)));
    }

    fn title_edited(self: &Rc<Self>, text: &str) {
        self.parsed.borrow_mut().take();
        self.state(|g| g.set_title_hint(if text.trim().is_empty() { EXAMPLE } else { "" }.into()));
        let weak = Rc::downgrade(self);
        self.timer.start(TimerMode::SingleShot, PARSE_AFTER, move || {
            if let Some(editor) = weak.upgrade() {
                spawn(async move { editor.parse().await });
            }
        });
    }

    fn title(&self) -> String {
        let mut title = String::new();
        self.state(|g| title = g.get_title().trim().to_string());
        title
    }

    /// Parses the typed title and fills the times, place and tags not set
    /// by hand. Offline the fields are left to fill by hand.
    async fn parse(self: &Rc<Self>) {
        let raw = self.title();
        let done = self
            .parsed
            .borrow()
            .as_ref()
            .is_some_and(|(r, _)| *r == raw);
        if raw.is_empty() || done {
            return;
        }
        let Ok(parsed) = self.cx.store.parse_capture(&raw).await else {
            return;
        };
        if self.closed.get() || self.title() != raw {
            return;
        }
        self.state(|g| {
            let times = Times::read(g);
            if times == *self.shown.borrow()
                && let Some((start, end)) = times.span()
                && let Some((start, end)) = parsed_times(&parsed, start, end)
            {
                self.show_times(g, Times::of(Some(start), Some(end)));
            }
            if let Some(place) = &parsed.location
                && g.get_location().as_str() == self.location_shown.borrow().as_str()
            {
                g.set_location(place.as_str().into());
                *self.location_shown.borrow_mut() = place.clone();
            }
            if !parsed.tags.is_empty() && !self.tags_by_hand.get() {
                let mut tags = self.tags.tags();
                for tag in &parsed.tags {
                    if !tags.contains(tag) {
                        tags.push(tag.clone());
                    }
                }
                self.tags.set(tags);
            }
            let hint = if parsed.title != raw {
                format!("Saved as “{}”", parsed.title)
            } else {
                String::new()
            };
            g.set_title_hint(hint.into());
        });
        *self.parsed.borrow_mut() = Some((raw, parsed));
    }

    /// The title saved: without the fragments a parse read from it.
    fn saved_title(&self) -> String {
        let raw = self.title();
        match &*self.parsed.borrow() {
            Some((r, parsed)) if *r == raw && !parsed.title.trim().is_empty() => {
                parsed.title.clone()
            }
            _ => raw,
        }
    }

    /// Saves and closes; an event that cannot be saved leaves the dialog
    /// open with the reason.
    fn save(&self) {
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let g = window.global::<EventEditorState>();
        if self.title().is_empty() {
            g.set_error("Add a title".into());
            return;
        }
        let Some((start, end)) = Times::read(&g).span() else {
            g.set_error("Add a start and an end".into());
            return;
        };
        // Checked here because the write may wait offline.
        if end <= start {
            g.set_error("The end must be after the start".into());
            return;
        }
        let (Some(starts_at), Some(ends_at)) = (written(start), written(end)) else {
            return;
        };
        let blank = |text: SharedString| {
            let text = text.trim().to_string();
            (!text.is_empty()).then_some(text)
        };
        let draft = EventDraft {
            input: EventInput {
                starts_at: Some(starts_at),
                ends_at: Some(ends_at),
                all_day: Some(g.get_all_day()),
                tags: Some(self.tags.tags()),
                ..EventInput::default()
            },
            text: Some(EventTextDraft {
                title: self.saved_title(),
                location: blank(g.get_location()),
                meeting_url: blank(g.get_meeting_url()),
                record_refs: self.links.refs(),
            }),
        };
        let write = match &self.event {
            Some(event) => Write::UpdateEvent {
                id: event.fields.id.clone(),
                draft,
                external: event.fields.source != OWN_SOURCE,
            },
            None => Write::CreateEvent {
                id: String::new(),
                draft,
            },
        };
        self.write(write);
        self.close();
    }

    fn write(&self, write: Write) {
        self.cx.store.write(write);
        (self.cx.changed)();
        let store = self.cx.store.clone();
        let changed = self.cx.changed.clone();
        spawn(async move {
            store.flush().await;
            changed();
        });
    }

    fn delete(self: &Rc<Self>) {
        let (Some(window), Some(event)) = (self.cx.window.upgrade(), self.event.clone()) else {
            return;
        };
        let asked = confirm(
            &window,
            Ask {
                title: format!("Delete “{}”?", super::event_title(&event)),
                body: String::new(),
                action: "Delete".into(),
                danger: true,
            },
        );
        let editor = self.clone();
        spawn(async move {
            if asked.await && !editor.closed.get() {
                editor.write(Write::DeleteEvent { id: event.fields.id });
                editor.close();
            }
        });
    }

    /// "Task" in Kind: the same title and time as a scheduled task, in the
    /// task editor, which parses the title again for its own fields.
    fn as_task(&self) {
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let g = window.global::<EventEditorState>();
        let mut input = TaskInput {
            title: Some(self.title()),
            ..TaskInput::default()
        };
        if let Some((start, end)) = Times::read(&g).span() {
            input.scheduled_at = Some(written(start));
            let minutes = (end - start).num_minutes();
            if minutes > 0 {
                input.duration_minutes = Some(Some(minutes));
            }
        }
        self.close();
        task_editor::open(&self.cx, TaskTarget::New(Box::new(input)));
    }
}

/// A local time written with this device's offset.
fn written(time: NaiveDateTime) -> Option<String> {
    layout::at(time.date(), layout::minute_of(time))
}

/// Where a parsed title puts an event that runs `start..end`: a parsed
/// time moves the start, a parsed date alone moves the day and keeps the
/// clock. The length is the parsed one, else the current one. `None` when
/// the title named no time, date or length.
fn parsed_times(
    parsed: &Parsed,
    start: NaiveDateTime,
    end: NaiveDateTime,
) -> Option<(NaiveDateTime, NaiveDateTime)> {
    let current = (end - start).num_minutes();
    let length = parsed
        .duration_minutes
        .unwrap_or(if current > 0 { current } else { 60 });
    let at = if let Some(at) = parsed.scheduled_at.as_deref().and_then(layout::local) {
        at
    } else if let Some(day) = parsed
        .due_on
        .as_deref()
        .and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok())
    {
        day.and_time(start.time())
    } else if parsed.duration_minutes.is_some() {
        start
    } else {
        return None;
    };
    Some((at, at + chrono::Duration::minutes(length)))
}

fn bind(editor: &Rc<Editor>, g: &EventEditorState) {
    let with_text = |f: fn(&Rc<Editor>, &str)| {
        let editor = editor.clone();
        move |text: SharedString| f(&editor, &text)
    };
    let with_index = |f: fn(&Rc<Editor>, usize)| {
        let editor = editor.clone();
        move |index: i32| {
            if let Ok(index) = usize::try_from(index) {
                f(&editor, index);
            }
        }
    };
    let e = editor.clone();
    g.on_save(move || e.save());
    let e = editor.clone();
    g.on_delete(move || e.delete());
    let e = editor.clone();
    g.on_dismissed(move || {
        e.closed.set(true);
        e.timer.stop();
    });
    let e = editor.clone();
    g.on_kind_picked(move |index| {
        if index == 1 {
            e.as_task();
        }
    });
    g.on_title_edited(with_text(|e, text| e.title_edited(text)));
    g.on_tag_query(with_text(|e, text| e.tags.query(text)));
    g.on_tag_picked(with_index(|e, i| {
        e.tags_by_hand.set(e.tags.picked(i) || e.tags_by_hand.get());
        e.state(|g| g.set_tag_text(SharedString::new()));
    }));
    g.on_tag_added(with_text(|e, text| {
        e.tags_by_hand.set(e.tags.added(text) || e.tags_by_hand.get());
        e.state(|g| g.set_tag_text(SharedString::new()));
    }));
    g.on_tag_removed(with_index(|e, i| {
        e.tags_by_hand.set(e.tags.removed(i) || e.tags_by_hand.get());
    }));
    g.on_link_query(with_text(|e, text| e.links.query(&e.cx.store, text)));
    g.on_link_picked(with_index(|e, i| {
        e.links.picked(i);
        e.state(|g| g.set_link_text(SharedString::new()));
    }));
    g.on_link_removed(with_index(|e, i| {
        e.links.removed(i);
    }));
}
