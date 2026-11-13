//! A task's repeat rule (docs/behaviour/tasks/recurrence.md). The server
//! makes the next occurrence when a repeating task is completed; this
//! works out the same date and time on the device, as `Task#spawn_next_occurrence`
//! and `Task#next_occurrence_date` do, so the editor can show it.
use std::fmt;

use serde::{Deserialize, Serialize};

use crate::api::tasks::Task;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Recurrence {
    Daily,
    /// Monday to Friday.
    Weekdays,
    Weekly,
    /// The same day next month, or its last day when it is shorter.
    Monthly,
}

impl Recurrence {
    /// The "Repeat" field's choices, in order. `None` does not repeat.
    pub const CHOICES: [(Option<Recurrence>, &'static str); 5] = [
        (None, "Does not repeat"),
        (Some(Recurrence::Daily), "Every day"),
        (Some(Recurrence::Weekdays), "Every weekday"),
        (Some(Recurrence::Weekly), "Every week"),
        (Some(Recurrence::Monthly), "Every month"),
    ];

    /// The task's `recurrence` value. Empty or unknown is no rule, as the
    /// server treats a blank one.
    pub fn parse(value: &str) -> Option<Recurrence> {
        match value {
            "daily" => Some(Recurrence::Daily),
            "weekdays" => Some(Recurrence::Weekdays),
            "weekly" => Some(Recurrence::Weekly),
            "monthly" => Some(Recurrence::Monthly),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Recurrence::Daily => "daily",
            Recurrence::Weekdays => "weekdays",
            Recurrence::Weekly => "weekly",
            Recurrence::Monthly => "monthly",
        }
    }

    /// The date after `from`.
    pub fn next(self, from: Day) -> Day {
        match self {
            Recurrence::Daily => from.add_days(1),
            Recurrence::Weekdays => {
                let mut day = from.add_days(1);
                while day.weekday() >= 5 {
                    day = day.add_days(1);
                }
                day
            }
            Recurrence::Weekly => from.add_days(7),
            Recurrence::Monthly => from.add_month(),
        }
    }
}

/// What the "Repeat" field shows for a task's `recurrence`.
pub fn summary(recurrence: Option<&str>) -> &'static str {
    let rule = recurrence.and_then(Recurrence::parse);
    Recurrence::CHOICES
        .iter()
        .find(|(r, _)| *r == rule)
        .map(|(_, label)| *label)
        .expect("every rule has a choice")
}

/// The `recurrence` a task edit sends when the user picks `chosen`:
/// `None` when it is the rule the task already has, which changes nothing.
pub fn rule_edit(current: Option<&str>, chosen: Option<Recurrence>) -> Option<Option<String>> {
    (current.and_then(Recurrence::parse) != chosen).then(|| chosen.map(|r| r.as_str().to_string()))
}

/// The task completing a repeating task makes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Occurrence {
    pub due_on: Day,
    /// The scheduled clock time, kept on the new date, in the zone the
    /// server wrote it in. Across a daylight saving change the clock time
    /// stays and the offset changes.
    pub at: Option<ClockTime>,
}

/// The occurrence completing `task` would make, or `None` when it does not
/// repeat. Counted from the due date, else the scheduled day, else `today`
/// (the workspace's date), even when that is in the past.
///
/// `scheduled_at` is read in the offset it is written in, as the server
/// writes it in the workspace's time zone.
pub fn next_occurrence(task: &Task, today: Day) -> Option<Occurrence> {
    let rule = Recurrence::parse(task.recurrence.as_deref()?)?;
    let scheduled = task.scheduled_at.as_deref().and_then(local_time);
    let from = task
        .due_on
        .as_deref()
        .and_then(Day::parse)
        .or(scheduled.map(|(day, _)| day))
        .unwrap_or(today);
    Some(Occurrence {
        due_on: rule.next(from),
        at: scheduled.map(|(_, at)| at),
    })
}

/// A calendar date, as the API writes dates: "2026-11-12".
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Day {
    year: i32,
    month: u8,
    day: u8,
}

impl Day {
    pub fn new(year: i32, month: u8, day: u8) -> Option<Day> {
        ((1..=12).contains(&month) && day >= 1 && day <= days_in_month(year, month))
            .then_some(Day { year, month, day })
    }

    pub fn parse(text: &str) -> Option<Day> {
        let mut parts = text.splitn(3, '-');
        let year = number(parts.next()?, 4)?;
        let month = number(parts.next()?, 2)?;
        let day = number(parts.next()?, 2)?;
        Day::new(year as i32, month as u8, day as u8)
    }

    pub fn year(self) -> i32 {
        self.year
    }

    pub fn month(self) -> u8 {
        self.month
    }

    pub fn day(self) -> u8 {
        self.day
    }

    /// 0 for Monday to 6 for Sunday.
    pub fn weekday(self) -> u8 {
        // 1970-01-01 was a Thursday.
        (self.days() + 3).rem_euclid(7) as u8
    }

    pub fn add_days(self, n: i64) -> Day {
        Day::from_days(self.days() + n)
    }

    /// The same day next month, or the last day of a shorter month.
    pub fn add_month(self) -> Day {
        let (year, month) = match self.month {
            12 => (self.year + 1, 1),
            m => (self.year, m + 1),
        };
        Day {
            year,
            month,
            day: self.day.min(days_in_month(year, month)),
        }
    }

    // Howard Hinnant's days_from_civil: days since 1970-01-01.
    fn days(self) -> i64 {
        let y = i64::from(self.year) - i64::from(self.month <= 2);
        let era = y.div_euclid(400);
        let yoe = y.rem_euclid(400);
        let m = i64::from(self.month);
        let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + i64::from(self.day) - 1;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        era * 146_097 + doe - 719_468
    }

    fn from_days(days: i64) -> Day {
        let z = days + 719_468;
        let era = z.div_euclid(146_097);
        let doe = z.rem_euclid(146_097);
        let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let day = doy - (153 * mp + 2) / 5 + 1;
        let month = if mp < 10 { mp + 3 } else { mp - 9 };
        let year = yoe + era * 400 + i64::from(month <= 2);
        Day {
            year: year as i32,
            month: month as u8,
            day: day as u8,
        }
    }
}

impl fmt::Display for Day {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:04}-{:02}-{:02}", self.year, self.month, self.day)
    }
}

/// A time of day on a clock.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ClockTime {
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
}

fn days_in_month(year: i32, month: u8) -> u8 {
    match month {
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

fn number(text: &str, digits: usize) -> Option<u32> {
    (text.len() == digits && text.bytes().all(|b| b.is_ascii_digit()))
        .then(|| text.parse().ok())
        .flatten()
}

// "2026-11-03T09:00:00.000+11:00" as written: its date and clock time,
// whatever the offset.
fn local_time(text: &str) -> Option<(Day, ClockTime)> {
    let (date, time) = text.split_once('T')?;
    let day = Day::parse(date)?;
    let mut parts = time.get(..8)?.split(':');
    let hour = number(parts.next()?, 2)?;
    let minute = number(parts.next()?, 2)?;
    let second = number(parts.next()?, 2)?;
    (hour < 24 && minute < 60 && second < 60).then_some((
        day,
        ClockTime {
            hour: hour as u8,
            minute: minute as u8,
            second: second as u8,
        },
    ))
}
