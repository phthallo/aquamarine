//! The calendar ranges this device keeps for when the server cannot be
//! reached, and the event writes still waiting laid over every answer
//! (docs/behaviour/calendar/calendar-views.md).
//!
//! Events are not a synced collection: the server expands repeating events
//! per range and the change feed only says the calendar changed. Ranges are
//! kept as the server sent them, sealed text still sealed.
use super::platform::{Clock, Keys, Method, Storage, Transport};
use super::{ApiError, EventDraft, Store, Write};
use crate::api::calendar::{Calendar, CalendarDay, CalendarEvent, EventContent, EventFields};
use crate::api::{NO_BODY, optional};
use crate::recurrence::Day;

/// How many fetched ranges this device keeps.
const CALENDARS_KEPT: usize = 12;
/// The most days one answer has; the server cuts a longer range.
const MAX_DAYS: i64 = 31;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

impl<S: Storage, T: Transport, K: Keys, C: Clock> Store<S, T, K, C> {
    /// `GET /calendar`: the days from `from` to `to` (YYYY-MM-DD), at most
    /// 31; the server's current week without them. The event writes still
    /// waiting are laid over the answer.
    ///
    /// With the server unreachable the days are built here: each day's
    /// events from the last ranges fetched, and its tasks from this device.
    /// Without dates, that is the range fetched last. Status 0 still comes
    /// back when there are no dates to build.
    ///
    /// Days are the dates times are written in, as the server writes them
    /// in the workspace's time zone.
    pub async fn calendar(
        &self,
        from: Option<&str>,
        to: Option<&str>,
    ) -> Result<Calendar, ApiError> {
        let generation = self.generation.get();
        let query = optional(&[("from", from), ("to", to)]);
        let answer: Result<Calendar, ApiError> = self
            .request(Method::Get, "/calendar", &query, NO_BODY)
            .await;
        let calendar = match answer {
            Ok(calendar) => {
                if !self.stale(generation) {
                    self.keep_calendar(&calendar);
                }
                calendar
            }
            Err(e) if e.status == 0 && !self.stale(generation) => {
                self.built_calendar(from, to).ok_or(e)?
            }
            Err(e) => return Err(e),
        };
        let mut calendar = self.with_waiting_events(calendar);
        for day in &mut calendar.days {
            day.events = self.open_events(std::mem::take(&mut day.events));
        }
        Ok(calendar)
    }

    fn keep_calendar(&self, calendar: &Calendar) {
        {
            let mut st = self.state.borrow_mut();
            let kept = &mut st.calendars;
            kept.retain(|c| c.from != calendar.from || c.to != calendar.to);
            kept.push(calendar.clone());
            let over = kept.len().saturating_sub(CALENDARS_KEPT);
            kept.drain(..over);
        }
        self.save();
    }

    fn built_calendar(&self, from: Option<&str>, to: Option<&str>) -> Option<Calendar> {
        let st = self.state.borrow();
        let last = st.calendars.last();
        let (from, to) = match (from.and_then(Day::parse), to.and_then(Day::parse)) {
            (Some(from), Some(to)) => (from, to),
            _ => {
                let last = last?;
                (Day::parse(&last.from)?, Day::parse(&last.to)?)
            }
        };
        let today = match last {
            Some(last) => last.today.clone(),
            None => Day::new(1970, 1, 1)?
                .add_days(self.clock.now_ms().div_euclid(DAY_MS))
                .to_string(),
        };
        let roots: Vec<_> = st
            .records
            .tasks
            .values()
            .filter(|t| t.parent_id.is_none())
            .collect();
        let mut days = Vec::new();
        let mut date = from;
        while date <= to && days.len() < MAX_DAYS as usize {
            let iso = date.to_string();
            let events = st
                .calendars
                .iter()
                .rev()
                .flat_map(|c| &c.days)
                .find(|d| d.date == iso)
                .map(|d| d.events.clone())
                .unwrap_or_default();
            let mut scheduled: Vec<_> = roots
                .iter()
                .filter(|t| t.scheduled_at.as_deref().and_then(written_day) == Some(date))
                .map(|t| (*t).clone())
                .collect();
            scheduled.sort_by(|a, b| a.scheduled_at.cmp(&b.scheduled_at));
            let due = roots
                .iter()
                .filter(|t| {
                    t.scheduled_at.is_none()
                        && t.status != "done"
                        && t.due_on.as_deref() == Some(&iso)
                })
                .map(|t| (*t).clone())
                .collect();
            days.push(CalendarDay {
                date: iso,
                events,
                scheduled,
                due,
            });
            date = date.add_days(1);
        }
        Some(Calendar {
            from: from.to_string(),
            to: days
                .last()
                .map_or_else(|| to.to_string(), |d| d.date.clone()),
            today,
            hours: last.map(|c| c.hours.clone()).unwrap_or_default(),
            days,
        })
    }

    /// `calendar` with each waiting create, change and delete of an event
    /// applied, in the order they were made.
    fn with_waiting_events(&self, mut calendar: Calendar) -> Calendar {
        let st = self.state.borrow();
        for queued in &st.outbox {
            match &queued.write {
                Write::CreateEvent { id, draft } => {
                    remove_event(&mut calendar.days, id);
                    let event = changed(blank(id), draft);
                    place_event(&mut calendar.days, event);
                }
                Write::UpdateEvent { id, draft, .. } => {
                    let known = find_event(&calendar.days, id).or_else(|| {
                        st.calendars
                            .iter()
                            .rev()
                            .find_map(|c| find_event(&c.days, id))
                    });
                    remove_event(&mut calendar.days, id);
                    if let Some(known) = known {
                        place_event(&mut calendar.days, changed(known, draft));
                    }
                }
                Write::DeleteEvent { id } => remove_event(&mut calendar.days, id),
                _ => {}
            }
        }
        calendar
    }
}

fn blank(id: &str) -> CalendarEvent {
    CalendarEvent {
        fields: EventFields {
            id: id.to_string(),
            starts_at: String::new(),
            ends_at: String::new(),
            all_day: false,
            source: "aquamarine".into(),
            task_id: None,
            extension_id: None,
            record_id: None,
            recurrence: None,
            updated_at: String::new(),
            tags: Vec::new(),
            timezone: None,
        },
        content: EventContent::Plain {
            title: String::new(),
            location: None,
            meeting_url: None,
            description: None,
            record_refs: Vec::new(),
        },
    }
}

/// `event` with the fields `draft` sets.
fn changed(mut event: CalendarEvent, draft: &EventDraft) -> CalendarEvent {
    let input = &draft.input;
    let f = &mut event.fields;
    if let Some(at) = &input.starts_at {
        f.starts_at.clone_from(at);
    }
    if let Some(at) = &input.ends_at {
        f.ends_at.clone_from(at);
    }
    if let Some(all_day) = input.all_day {
        f.all_day = all_day;
    }
    if let Some(rule) = &input.recurrence {
        f.recurrence.clone_from(rule);
    }
    if let Some(tags) = &input.tags {
        f.tags.clone_from(tags);
    } else if let Some(names) = &input.tag_names {
        f.tags = names
            .split(',')
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .map(str::to_string)
            .collect();
    }
    if input.extension_id.is_some() {
        f.extension_id.clone_from(&input.extension_id);
    }
    if let Some(record) = &input.record_id {
        f.record_id.clone_from(record);
    }
    if let Some(text) = &draft.text {
        event.content = EventContent::Plain {
            title: text.title.clone(),
            location: text.location.clone(),
            meeting_url: text.meeting_url.clone(),
            description: text.description.clone(),
            record_refs: text.record_refs.clone(),
        };
    }
    event
}

fn find_event(days: &[CalendarDay], id: &str) -> Option<CalendarEvent> {
    days.iter()
        .flat_map(|d| &d.events)
        .find(|e| e.fields.id == id)
        .cloned()
}

fn remove_event(days: &mut [CalendarDay], id: &str) {
    for day in days {
        day.events.retain(|e| e.fields.id != id);
    }
}

/// Puts `event` on each day it covers. One that ends at midnight does not
/// cover the day it ends on.
fn place_event(days: &mut [CalendarDay], event: CalendarEvent) {
    let Some(first) = written_day(&event.fields.starts_at) else {
        return;
    };
    let ends = &event.fields.ends_at;
    let last = match written_day(ends) {
        Some(end) if end > first && at_midnight(ends) => end.add_days(-1),
        Some(end) => end.max(first),
        None => first,
    };
    for day in days {
        let Some(date) = Day::parse(&day.date) else {
            continue;
        };
        if (first..=last).contains(&date) {
            day.events.push(event.clone());
            day.events
                .sort_by(|a, b| clock_of(&a.fields.starts_at).cmp(clock_of(&b.fields.starts_at)));
        }
    }
}

/// The date a time is written on: "2026-11-12T09:00:00+11:00" is the 12th.
fn written_day(at: &str) -> Option<Day> {
    Day::parse(at.split_once('T')?.0)
}

fn clock_of(at: &str) -> &str {
    at.split_once('T').map_or("", |(_, clock)| clock)
}

fn at_midnight(at: &str) -> bool {
    clock_of(at).starts_with("00:00:00")
}
