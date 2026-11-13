//! Which days a mode shows and where timed blocks go in a day column.
//! Times are this device's clock, as in the event dialog.

use aquamarine_core::recurrence::Day;
use chrono::{DateTime, Local, NaiveDate, NaiveDateTime, Timelike};

/// A block shorter than this many minutes is drawn taller (18 px at 48 px
/// an hour) and holds its lane for the time it is drawn over.
const DRAWN_MINUTES: i64 = 23;

const MONTHS: [&str; 12] = [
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
pub const WEEKDAYS: [&str; 7] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const LONG_WEEKDAYS: [&str; 7] = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Day,
    ThreeDays,
    Week,
}

impl Mode {
    pub const ALL: [Mode; 3] = [Mode::Day, Mode::ThreeDays, Mode::Week];

    pub fn days(self) -> i64 {
        match self {
            Mode::Day => 1,
            Mode::ThreeDays => 3,
            Mode::Week => 7,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Mode::Day => "Day",
            Mode::ThreeDays => "3 days",
            Mode::Week => "Week",
        }
    }

    /// What the arrows move by, as in "Next week".
    pub fn step(self) -> &'static str {
        match self {
            Mode::Day => "day",
            Mode::ThreeDays => "3 days",
            Mode::Week => "week",
        }
    }

    /// The mode drawn when `fit` day columns fit the pane: the chosen one,
    /// or fewer days.
    pub fn within(self, fit: i64) -> Mode {
        if self.days() <= fit {
            self
        } else if fit >= 3 {
            Mode::ThreeDays
        } else {
            Mode::Day
        }
    }

    /// The first day shown around `anchor`.
    pub fn first(self, anchor: Day, sunday: bool) -> Day {
        match self {
            Mode::Week => week_start(anchor, sunday),
            _ => anchor,
        }
    }
}

/// The first day of the week holding `day`.
pub fn week_start(day: Day, sunday: bool) -> Day {
    let monday_based = i64::from(day.weekday());
    let shift = if sunday {
        (monday_based + 1) % 7
    } else {
        monday_based
    };
    day.add_days(-shift)
}

/// "9 – 15 November 2026", or "Thursday 12 November 2026" for one day.
pub fn heading(from: Day, to: Day) -> String {
    let month = |d: Day| MONTHS[usize::from(d.month() - 1)];
    if from == to {
        return format!(
            "{} {} {} {}",
            LONG_WEEKDAYS[usize::from(from.weekday())],
            from.day(),
            month(from),
            from.year()
        );
    }
    if from.year() != to.year() {
        return format!(
            "{} {} {} – {} {} {}",
            from.day(),
            month(from),
            from.year(),
            to.day(),
            month(to),
            to.year()
        );
    }
    if from.month() != to.month() {
        return format!(
            "{} {} – {} {} {}",
            from.day(),
            month(from),
            to.day(),
            month(to),
            to.year()
        );
    }
    format!("{} – {} {} {}", from.day(), to.day(), month(to), to.year())
}

/// "Thursday 12 November".
pub fn day_label(day: Day) -> String {
    format!(
        "{} {} {}",
        LONG_WEEKDAYS[usize::from(day.weekday())],
        day.day(),
        MONTHS[usize::from(day.month() - 1)]
    )
}

pub fn naive(day: Day) -> Option<NaiveDate> {
    NaiveDate::from_ymd_opt(day.year(), u32::from(day.month()), u32::from(day.day()))
}

/// A server time on this device's clock.
pub fn local(iso: &str) -> Option<NaiveDateTime> {
    Some(
        DateTime::parse_from_rfc3339(iso)
            .ok()?
            .with_timezone(&Local)
            .naive_local(),
    )
}

/// The minutes after midnight of `date` that `start..end` covers on that
/// date, or `None` when it misses the date.
pub fn on_day(date: NaiveDate, start: NaiveDateTime, end: NaiveDateTime) -> Option<(i64, i64)> {
    let midnight = date.and_hms_opt(0, 0, 0)?;
    let from = (start - midnight).num_minutes();
    let to = (end - midnight).num_minutes().max(from);
    let covers = from < 24 * 60 && (to > 0 || (from == 0 && to == 0));
    covers.then_some((from.max(0), to.min(24 * 60)))
}

/// Each block's lane and how many lanes its run of overlapping blocks
/// shares, in the order given. A block takes the first lane free when it
/// starts.
pub fn lanes(spans: &[(i64, i64)]) -> Vec<(i32, i32)> {
    let mut order: Vec<usize> = (0..spans.len()).collect();
    order.sort_by_key(|&i| spans[i]);
    let mut placed = vec![(0, 1); spans.len()];
    let mut cluster: Vec<(usize, i32)> = Vec::new();
    let mut ends: Vec<i64> = Vec::new();
    let flush = |cluster: &mut Vec<(usize, i32)>, ends: &mut Vec<i64>, placed: &mut [(i32, i32)]| {
        for (i, lane) in cluster.drain(..) {
            placed[i] = (lane, ends.len() as i32);
        }
        ends.clear();
    };
    for i in order {
        let (start, end) = spans[i];
        if !ends.is_empty() && ends.iter().all(|&e| e <= start) {
            flush(&mut cluster, &mut ends, &mut placed);
        }
        let lane = ends.iter().position(|&e| e <= start).unwrap_or(ends.len());
        let held = end.max(start + DRAWN_MINUTES);
        if lane == ends.len() {
            ends.push(held);
        } else {
            ends[lane] = held;
        }
        cluster.push((i, lane as i32));
    }
    flush(&mut cluster, &mut ends, &mut placed);
    placed
}

/// The first and last hour rows: the workday `hours`, widened to cover
/// every span. An end on the hour is covered by the row before it.
pub fn visible_hours(hours: &[u32], spans: impl Iterator<Item = (i64, i64)>) -> (u32, u32) {
    let mut first = hours.first().copied().unwrap_or(8);
    let mut last = hours.last().copied().unwrap_or(18);
    for (start, end) in spans {
        first = first.min((start / 60) as u32);
        let row = if end % 60 > 0 { end / 60 } else { end / 60 - 1 };
        last = last.max(row.clamp(0, 23) as u32);
    }
    (first, last.max(first))
}

/// `date` at `minutes` after midnight on this device, written with its
/// offset.
pub fn at(date: NaiveDate, minutes: i64) -> Option<String> {
    let naive = date.and_hms_opt(0, 0, 0)? + chrono::Duration::minutes(minutes);
    let local = naive.and_local_timezone(Local).earliest()?;
    Some(local.to_rfc3339_opts(chrono::SecondsFormat::Secs, false))
}

/// The minutes after midnight of a local time.
pub fn minute_of(time: NaiveDateTime) -> i64 {
    i64::from(time.hour()) * 60 + i64::from(time.minute())
}
