//! The facts shown beside a task's title, in task rows and in the quick
//! capture preview: due day, scheduled time, length, repeat, place and tags.

use aquamarine_core::api::projects::Project;
use aquamarine_core::recurrence::{Day, summary};
use chrono::{DateTime, Datelike, Local, NaiveDate, Timelike};

use crate::task_editor::values::minutes;

const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/// This device's date.
pub(crate) fn today() -> Day {
    day_of(Local::now().date_naive()).expect("chrono gives real dates")
}

/// The day on this device of a server time.
pub(crate) fn local_day(iso: &str) -> Option<Day> {
    day_of(local(iso)?.date_naive())
}

fn local(iso: &str) -> Option<DateTime<Local>> {
    Some(
        DateTime::parse_from_rfc3339(iso)
            .ok()?
            .with_timezone(&Local),
    )
}

fn day_of(date: NaiveDate) -> Option<Day> {
    Day::new(date.year(), date.month() as u8, date.day() as u8)
}

/// "today", "tomorrow" and "yesterday" by name, else "13 Nov"; another
/// year adds it. Text that is not a date is shown as it is.
pub(crate) fn day(iso: &str, today: Day) -> String {
    let Some(date) = Day::parse(iso) else {
        return iso.to_string();
    };
    if date == today {
        return "today".into();
    }
    if date == today.add_days(1) {
        return "tomorrow".into();
    }
    if date == today.add_days(-1) {
        return "yesterday".into();
    }
    if date.year() == today.year() {
        day_month(date)
    } else {
        format!("{} {}", day_month(date), date.year())
    }
}

/// "13 Nov".
pub(crate) fn day_month(date: Day) -> String {
    format!("{} {}", date.day(), MONTHS[usize::from(date.month() - 1)])
}

/// The day of a server time in the offset it is written in, which is the
/// workspace's, as the task editor reads it.
pub(crate) fn written_day(iso: &str) -> Option<Day> {
    day_of(DateTime::parse_from_rfc3339(iso).ok()?.date_naive())
}

/// The clock of a server time in the offset it is written in: "09:30", or
/// "9:30 am" with `twelve_hour`.
pub(crate) fn clock(iso: &str, twelve_hour: bool) -> Option<String> {
    let local = DateTime::parse_from_rfc3339(iso).ok()?;
    if !twelve_hour {
        return Some(local.format("%H:%M").to_string());
    }
    let suffix = if local.hour() < 12 { "am" } else { "pm" };
    let hour = match local.hour() % 12 {
        0 => 12,
        h => h,
    };
    Some(format!("{hour}:{:02} {suffix}", local.minute()))
}

/// A server time as this device's day and clock, such as "tomorrow 17:00".
fn at(iso: &str, today: Day) -> Option<String> {
    let local = local(iso)?;
    let date = day_of(local.date_naive())?;
    Some(format!(
        "{} {}",
        day(&date.to_string(), today),
        local.format("%H:%M")
    ))
}

/// What a task row or the capture preview lists, before the project.
#[derive(Default)]
pub(crate) struct Facts<'a> {
    pub due_on: Option<&'a str>,
    pub scheduled_at: Option<&'a str>,
    pub duration_minutes: Option<i64>,
    pub recurrence: Option<&'a str>,
    pub location: Option<&'a str>,
    pub tags: &'a [String],
}

impl Facts<'_> {
    /// The facts in order, such as ["due tomorrow", "15 min", "#home"].
    pub(crate) fn parts(&self, today: Day) -> Vec<String> {
        let mut parts = Vec::new();
        if let Some(at) = self.scheduled_at.and_then(|s| at(s, today)) {
            parts.push(at);
        }
        if let Some(due) = self.due_on {
            parts.push(format!("due {}", day(due, today)));
        }
        if let Some(m) = self.duration_minutes.filter(|m| *m > 0) {
            parts.push(minutes(m));
        }
        if self.recurrence.is_some_and(|r| !r.is_empty()) {
            parts.push(summary(self.recurrence).to_string());
        }
        if let Some(place) = self.location.filter(|l| !l.is_empty()) {
            parts.push(format!("@ {place}"));
        }
        parts.extend(self.tags.iter().map(|t| format!("#{t}")));
        parts
    }
}

/// The project with `id`, if this device has it.
pub(crate) fn project<'a>(projects: &'a [Project], id: Option<&str>) -> Option<&'a Project> {
    let id = id?;
    projects.iter().find(|p| p.id == id)
}
