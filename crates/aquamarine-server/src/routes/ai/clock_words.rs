//! Whether an AI tool call puts a task or an event in the hours in which the
//! member lets AI schedule nothing (`crate::ai_hours`), and the clock times
//! in words, which keep the time the member or a read appointment gave.
use std::sync::LazyLock;

use aquamarine_core::dates::{DateOrder, phrases};
use chrono::{Days, NaiveDate, NaiveDateTime, NaiveTime, TimeDelta};
use chrono_tz::Tz;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use super::actions::NEW;
use super::toolbox::Tool;
use crate::ai_hours::{Hours, Times};
use crate::routes::tasks::Ws;
use crate::{ApiError, params, recurrence, time};

/// The most of one text that is read for times.
const READ_CHARS: usize = 60_000;

/// Where a call puts its task or event.
pub(super) struct Placed {
    /// The item's own time, and those of its repeats that can be at another
    /// time of the member's day.
    times: Vec<Times>,
    /// The zone an event is in.
    zone: Tz,
}

#[derive(sqlx::FromRow)]
struct Event {
    starts_at: NaiveDateTime,
    ends_at: NaiveDateTime,
    all_day: bool,
    timezone: Option<String>,
    recurrence: Option<String>,
    excluded_dates: String,
}

impl Event {
    fn times(&self) -> Option<Times> {
        (!self.all_day).then_some((self.starts_at, self.ends_at))
    }

    /// The event that the arguments of an `events_create` make.
    fn made(args: &Map<String, Value>, zone: Tz) -> Option<Self> {
        let timezone = filled(args, "timezone");
        let own = recurrence::zone(timezone.as_deref(), zone);
        let at = |key| time::parse_time(&filled(args, key)?, own);
        Some(Self {
            starts_at: at("starts_at")?,
            ends_at: at("ends_at")?,
            all_day: args.get("all_day").and_then(params::boolean) == Some(true),
            recurrence: filled(args, "recurrence"),
            excluded_dates: String::new(),
            timezone,
        })
    }
}

fn filled(args: &Map<String, Value>, key: &str) -> Option<String> {
    let value = args.get(key).filter(|v| params::present(v))?;
    Some(params::to_s(value))
}

fn id_in(args: &Map<String, Value>, key: &str) -> Option<Uuid> {
    Uuid::parse_str(filled(args, key)?.trim()).ok()
}

/// The arguments of the waiting change that `id` names as `new:<its id>`.
async fn proposed(
    conn: &mut PgConnection,
    account: Uuid,
    args: &Map<String, Value>,
) -> Result<Option<Map<String, Value>>, sqlx::Error> {
    let id = filled(args, "id").unwrap_or_default();
    let Some(id) = id.trim().strip_prefix(NEW) else {
        return Ok(None);
    };
    let found: Option<Value> =
        sqlx::query_scalar("SELECT arguments FROM ai_actions WHERE id = $1 AND account_id = $2")
            .bind(Uuid::parse_str(id).ok())
            .bind(account)
            .fetch_optional(conn)
            .await?;
    Ok(found.and_then(|args| args.as_object().cloned()))
}

/// Where the call of `tool` with `args` puts a task or an event. None when it
/// gives no time or takes up no more of the day than the item did.
async fn placed(
    conn: &mut PgConnection,
    ws: &Ws,
    home: Tz,
    tool: &Tool,
    args: &Map<String, Value>,
) -> Result<Option<Placed>, sqlx::Error> {
    if tool.server.is_some() || tool.extension.is_some() {
        return Ok(None);
    }
    let sends = |keys: &[&str]| keys.iter().any(|key| args.contains_key(*key));
    let found = match tool.name.as_str() {
        "tasks_create" if sends(&["scheduled_at"]) => task(conn, ws, args).await?,
        "tasks_update" if sends(&["scheduled_at", "duration_minutes"]) => {
            task(conn, ws, args).await?
        }
        "events_create" => event(conn, ws, home, args).await?,
        "events_update" if sends(&["starts_at", "ends_at", "all_day"]) => {
            event(conn, ws, home, args).await?
        }
        _ => None,
    };
    Ok(found
        .filter(|(placed, was)| {
            let (from, to) = placed.times[0];
            !was.is_some_and(|was| was.0 <= from && to <= was.1)
        })
        .map(|(placed, _)| placed))
}

type Move = (Placed, Option<Times>);

async fn task(
    conn: &mut PgConnection,
    ws: &Ws,
    args: &Map<String, Value>,
) -> Result<Option<Move>, sqlx::Error> {
    let at = |args: &Map<String, Value>| time::parse_time(&filled(args, "scheduled_at")?, ws.zone);
    let minutes = |args: &Map<String, Value>| {
        let sent = filled(args, "duration_minutes")?;
        sent.trim().parse::<i64>().ok()
    };
    let (mut start, mut length, mut saved) = (None, None, false);
    if let Some(waiting) = proposed(conn, ws.account_id, args).await? {
        (start, length) = (at(&waiting), minutes(&waiting));
    } else if let Some(id) = id_in(args, "id") {
        let row: Option<(Option<NaiveDateTime>, Option<i32>)> = sqlx::query_as(
            "SELECT scheduled_at, duration_minutes FROM tasks WHERE id = $1 AND account_id = $2",
        )
        .bind(id)
        .bind(ws.account_id)
        .fetch_optional(conn)
        .await?;
        if let Some(row) = row {
            (start, length, saved) = (row.0, row.1.map(i64::from), true);
        }
    }
    let times = |start: Option<NaiveDateTime>, length: Option<i64>| {
        let length = length.unwrap_or(ws.default_minutes).clamp(0, 1440);
        start.map(|start| (start, start + TimeDelta::minutes(length)))
    };
    let was = times(start, length).filter(|_| saved);
    if args.contains_key("scheduled_at") {
        start = at(args);
    }
    if args.contains_key("duration_minutes") {
        length = minutes(args);
    }
    Ok(times(start, length).map(|now| {
        let placed = Placed {
            times: vec![now],
            zone: ws.zone,
        };
        (placed, was)
    }))
}

async fn event(
    conn: &mut PgConnection,
    ws: &Ws,
    home: Tz,
    args: &Map<String, Value>,
) -> Result<Option<Move>, sqlx::Error> {
    // A new event in place of one date of a series replaces that date.
    let series = id_in(args, "series_id");
    let date = filled(args, "original_date").and_then(|day| time::parse_date(&day));
    let (before, saved) = match proposed(conn, ws.account_id, args).await? {
        Some(waiting) => (Event::made(&waiting, ws.zone), false),
        None => {
            let found: Option<Event> = sqlx::query_as(
                "SELECT starts_at, ends_at, all_day, timezone, recurrence, excluded_dates \
                 FROM calendar_events WHERE id = $1 AND account_id = $2",
            )
            .bind(id_in(args, "id").or(series))
            .bind(ws.account_id)
            .fetch_optional(conn)
            .await?;
            (found, true)
        }
    };
    let was = before.as_ref().filter(|_| saved).and_then(|before| {
        let (start, end) = before.times()?;
        if args.contains_key("id") {
            return Some((start, end));
        }
        let own = recurrence::zone(before.timezone.as_deref(), ws.home);
        let start = time::local(own, date?.and_time(time::wall(start, own).time()));
        Some((start, start + (end - before.starts_at)))
    });
    let replaced = before.filter(|_| args.contains_key("id"));
    let made = match replaced {
        None => Event::made(args, ws.zone),
        Some(mut event) => {
            let own = recurrence::zone(event.timezone.as_deref(), ws.zone);
            let at = |key| filled(args, key).and_then(|text| time::parse_time(&text, own));
            let length = event.ends_at - event.starts_at;
            if let Some(start) = at("starts_at") {
                (event.starts_at, event.ends_at) = (start, start + length);
            }
            if let Some(end) = at("ends_at") {
                event.ends_at = end;
            }
            if let Some(all_day) = args.get("all_day").and_then(params::boolean) {
                event.all_day = all_day;
            }
            if args.contains_key("recurrence") {
                event.recurrence = filled(args, "recurrence");
            }
            Some(event)
        }
    };
    let Some(made) = made else { return Ok(None) };
    let Some(first) = made.times() else {
        return Ok(None);
    };
    let zone = recurrence::zone(made.timezone.as_deref(), ws.zone);
    let mut times = vec![first];
    // In the member's zone every repeat is at the same time of the day. In
    // another, a clock change there or here moves it: a year has them all.
    if zone != home && made.recurrence.is_some() {
        times.extend(recurrence::occurrences(
            made.recurrence.as_deref(),
            &made.excluded_dates,
            first,
            false,
            (first.0, first.0 + Days::new(366)),
            zone,
        ));
    }
    Ok(Some((Placed { times, zone }, was)))
}

/// The part of the call's times that is in `hours`, with where the call puts
/// the item.
pub(super) async fn inside(
    conn: &mut PgConnection,
    ws: &Ws,
    hours: &Hours,
    tool: &Tool,
    args: &Map<String, Value>,
) -> Result<Option<(Times, Placed)>, sqlx::Error> {
    let placed = placed(conn, ws, hours.zone, tool, args).await?;
    Ok(placed.and_then(|placed| {
        let hit = placed.times.iter().find(|t| !hours.within(**t).is_empty());
        hit.copied().map(|hit| (hit, placed))
    }))
}

/// Why `user`'s setting refuses a call that comes with none of their words:
/// an MCP client's, or one an agent worked out without a model.
pub(super) async fn refused(
    conn: &mut PgConnection,
    ws: &Ws,
    user: Uuid,
    tool: &Tool,
    args: &Map<String, Value>,
) -> Result<Option<String>, ApiError> {
    let Some(hours) = Hours::of_member(conn, ws.account_id, user).await? else {
        return Ok(None);
    };
    let inside = inside(conn, ws, &hours, tool, args).await?;
    Ok(inside.map(|(times, _)| hours.refusal(times)))
}

/// The clock times that `text` names. An hour without am or pm is both:
/// "dinner at 9" is 21:00 too.
pub(super) fn clocks(text: &str, today: NaiveDate, order: Option<DateOrder>) -> Vec<NaiveTime> {
    static EXACT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\d[\t ]?[ap]m?\b|\b(?:0\d|1[3-9]|2\d):|@[\t ]*(?:1[3-9]|2\d)|\b(?:noon|midday|midnight)\b")
            .expect("a valid pattern")
    });
    let mut found = Vec::new();
    for phrase in phrases(start_of(text), today, order) {
        let exact = EXACT.is_match(&text[phrase.from..phrase.to]);
        for at in [phrase.time, phrase.end].into_iter().flatten() {
            found.push(at);
            if !exact {
                found.push(at.overflowing_add_signed(TimeDelta::hours(12)).0);
            }
        }
    }
    found
}

fn start_of(text: &str) -> &str {
    text.char_indices()
        .nth(READ_CHARS)
        .map_or(text, |(end, _)| &text[..end])
}

/// The times that a text from outside gives, for the appointment that an
/// event is made from. A run keeps those of what it read in its context
/// under [`ReadTimes::KEY`].
#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
pub(super) struct ReadTimes {
    days: Vec<NaiveDate>,
    clocks: Vec<NaiveTime>,
    /// Written as one ISO 8601 time.
    at: Vec<NaiveDateTime>,
}

impl ReadTimes {
    pub(super) const KEY: &str = "read_times";
    const LIMIT: usize = 200;

    pub(super) fn of(text: &str, ws: &Ws) -> Self {
        static ISO: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(
                r"\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?",
            )
            .expect("a valid pattern")
        });
        let text = start_of(text);
        let mut at = Vec::new();
        for iso in ISO.find_iter(text) {
            at.extend(as_written(iso.as_str()));
            at.extend(time::parse_time(iso.as_str(), ws.zone).map(|t| time::wall(t, ws.zone)));
        }
        let rest = ISO.replace_all(text, " ");
        let today = time::today(ws.zone);
        let mut found = Self {
            days: phrases(&rest, today, ws.date_order)
                .iter()
                .filter_map(|phrase| phrase.date)
                .collect(),
            clocks: clocks(&rest, today, ws.date_order),
            at,
        };
        found.days.sort_unstable();
        found.days.dedup();
        found.days.truncate(Self::LIMIT);
        found.clocks.sort_unstable();
        found.clocks.dedup();
        found.clocks.truncate(Self::LIMIT);
        found.at.sort_unstable();
        found.at.dedup();
        found.at.truncate(Self::LIMIT);
        found
    }

    pub(super) fn any(&self) -> bool {
        !self.clocks.is_empty() || !self.at.is_empty()
    }

    fn holds(&self, wall: NaiveDateTime) -> bool {
        self.at.contains(&wall)
            || (self.clocks.contains(&wall.time())
                && (self.days.is_empty() || self.days.contains(&wall.date())))
    }
}

/// An ISO 8601 time on the clock it was written on, to the minute.
fn as_written(text: &str) -> Option<NaiveDateTime> {
    let text = text.trim().get(..16)?.replace(' ', "T");
    NaiveDateTime::parse_from_str(&text, "%Y-%m-%dT%H:%M").ok()
}

impl Placed {
    /// The start and the end on every clock they can have been given on.
    /// `sent`: the call as the model made it.
    fn walls(&self, ws: &Ws, home: Tz, sent: &Value) -> [Vec<NaiveDateTime>; 2] {
        let (from, to) = self.times[0];
        [
            (from, &["starts_at", "scheduled_at"][..]),
            (to, &["ends_at"][..]),
        ]
        .map(|(at, keys)| {
            let written = keys
                .iter()
                .filter_map(|key| as_written(&params::to_s(sent.get(*key)?)));
            [ws.zone, home, self.zone]
                .map(|zone| time::wall(at, zone))
                .into_iter()
                .chain(written)
                .collect()
        })
    }

    /// Whether the member gave the start or the end: `said` has their texts,
    /// newest first, and the first that names a time decides.
    pub(super) fn said_in(&self, ws: &Ws, home: Tz, sent: &Value, said: &[String]) -> bool {
        let today = time::today(ws.zone);
        let named = said
            .iter()
            .map(|text| clocks(text, today, ws.date_order))
            .find(|clocks| !clocks.is_empty())
            .unwrap_or_default();
        let walls = self.walls(ws, home, sent);
        walls.iter().flatten().any(|at| named.contains(&at.time()))
    }

    /// Whether one of `read` gives the event's start.
    pub(super) fn read_in(&self, ws: &Ws, home: Tz, sent: &Value, read: &[ReadTimes]) -> bool {
        let [starts, _] = self.walls(ws, home, sent);
        read.iter()
            .any(|times| starts.iter().any(|at| times.holds(*at)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ws(zone: &str) -> Ws {
        let zone = zone.parse().expect("a zone");
        Ws {
            account_id: Uuid::nil(),
            zone,
            home: zone,
            default_minutes: 30,
            date_order: None,
        }
    }

    fn read(text: &str) -> Vec<String> {
        let today = NaiveDate::from_ymd_opt(2027, 1, 4).expect("a day");
        let mut found: Vec<String> = clocks(text, today, None)
            .iter()
            .map(|at| at.format("%H:%M").to_string())
            .collect();
        found.sort();
        found.dedup();
        found
    }

    #[test]
    fn a_time_in_words_is_read_with_both_halves_of_the_day_unless_it_says_which() {
        for (text, times) in [
            ("Dinner at 9 pm", &["21:00"][..]),
            ("Dinner at 9", &["09:00", "21:00"]),
            ("Call Ana 9:30 tomorrow", &["09:30", "21:30"]),
            ("Standup 09:30", &["09:30"]),
            ("Train 22:15", &["22:15"]),
            ("Film 8-10pm", &["20:00", "22:00"]),
            ("Lunch at noon", &["12:00"]),
            ("Find time for the gym on Friday", &[]),
            ("Buy 9 apples", &[]),
        ] {
            assert_eq!(read(text), times, "{text}");
        }
    }

    #[test]
    fn an_appointment_keeps_its_time_only_on_its_day() {
        let ws = ws("Australia/Sydney");
        let ticket = ReadTimes::of("Date: 9 January 2027\nDoors: 10:30 PM", &ws);
        let invite = ReadTimes::of(r#"{"start":"2027-01-09T11:30:00Z"}"#, &ws);
        for (times, wall, held) in [
            (&ticket, "2027-01-09T22:30", true),
            (&ticket, "2027-01-10T22:30", false),
            (&ticket, "2027-01-09T22:00", false),
            (&invite, "2027-01-09T22:30", true),
            (&invite, "2027-01-09T11:30", true),
            (&invite, "2027-01-10T22:30", false),
        ] {
            let at = as_written(wall).expect("a time");
            assert_eq!(times.holds(at), held, "{wall}");
        }
        assert!(!ReadTimes::of("See you on 9 January 2027", &ws).any());
    }
}
