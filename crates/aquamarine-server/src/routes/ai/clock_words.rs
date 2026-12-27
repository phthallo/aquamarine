//! Where an AI tool call puts a task or an event, for the hours in which the
//! member lets AI schedule nothing (`crate::ai_hours`), and whether words of
//! the member name that time.
use std::sync::LazyLock;

use aquamarine_core::dates::phrases;
use chrono::{Days, NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use regex::Regex;
use serde_json::{Map, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use super::actions::NEW;
use super::toolbox::Tool;
use crate::ai_hours::{Hours, Times};
use crate::routes::tasks::Ws;
use crate::{ApiError, params, recurrence, time};

/// Where a call puts its task or event.
pub(super) struct Placed {
    /// The item's own time, and those of its repeats that can be at another
    /// time of the member's day.
    pub(super) times: Vec<Times>,
    /// The time that the member's words have to name: the start, or the end,
    /// with `true`, when the call changes only that.
    pub(super) named: (NaiveDateTime, bool),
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
        "events_update" if sends(&["starts_at", "ends_at", "all_day", "recurrence"]) => {
            event(conn, ws, home, args).await?
        }
        _ => None,
    };
    Ok(found.and_then(|(times, was)| {
        let (from, to) = times[0];
        if was.is_some_and(|was| was.0 <= from && to <= was.1) {
            return None;
        }
        let end_only = was.is_some_and(|was| was.0 == from);
        let named = if end_only { (to, true) } else { (from, false) };
        Some(Placed { times, named })
    }))
}

/// Where the call puts the item, and where the saved item was.
type Move = (Vec<Times>, Option<Times>);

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
    Ok(times(start, length).map(|now| (vec![now], was)))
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
    let mut was = before.as_ref().filter(|_| saved).and_then(|before| {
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
                let sent = filled(args, "recurrence");
                // Other repeats are new times, also when the first one stays.
                was = was.filter(|_| sent.is_none() || sent == event.recurrence);
                event.recurrence = sent;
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
    Ok(Some((times, was)))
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
/// an MCP client's, one an agent worked out without a model, or a step's that
/// an earlier step's output filled in.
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
    let next = "Choose a time outside it, or the person can add this in Aquamarine themselves.";
    Ok(inside.map(|(times, _)| hours.refusal(times, next)))
}

/// Whether `text` names the clock time of `at` with its half of the day:
/// "9 pm", but not "at 9". `end`: as the end of a range too. A time in a link
/// or straight after "after", "before", "until", "by" or "closes at" is not
/// one to put something at.
pub(super) fn names(text: &str, ws: &Ws, at: NaiveDateTime, end: bool) -> bool {
    static LINK: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)\S*(?:://|\.[a-z]{2,}/)\S*").expect("a valid pattern"));
    static LIMIT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\b(?:after|before|until|by|closes at)\s+").expect("a valid pattern")
    });
    let text = LINK.replace_all(text, " ");
    // Written against the word after it, a time is no longer read as one.
    let text = LIMIT.replace_all(&text, "x");
    let clock = Some(time::wall(at, ws.zone).time());
    phrases(&text, time::today(ws.zone), ws.date_order)
        .iter()
        .any(|named| named.exact && (named.time == clock || (end && named.end == clock)))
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

    #[test]
    fn a_time_in_words_counts_only_with_its_half_of_the_day() {
        let ws = ws("Etc/UTC");
        for (text, times) in [
            ("Dinner at 9 pm", &["21:00"][..]),
            ("Dinner at 9 p.m. on Tuesday", &["21:00"]),
            ("Dinner Tuesday 9PM sharp", &["21:00"]),
            ("Dinner at 9 with Sam, a few words before Tuesday", &[]),
            ("Call Ana 9:30 tomorrow", &[]),
            ("Standup 09:30", &["09:30"]),
            ("Train 22:15 on Friday", &["22:15"]),
            ("Film 8-10pm", &["20:00"]),
            ("Lunch at noon", &["12:00"]),
            ("Dinner Tuesday 9 o'clock", &[]),
            ("Dinner from 9 to 11", &[]),
            ("Call mum in two hours", &[]),
            (
                "The shop closes at 9pm. Don't go after 10 pm or by 23:00",
                &[],
            ),
            (
                "See https://example.com/a?at=22:15 and example.com/21:30",
                &[],
            ),
        ] {
            let found: Vec<String> = (0..96)
                .map(|quarter| {
                    let day = chrono::NaiveDate::from_ymd_opt(2027, 1, 4).expect("a day");
                    day.and_time(chrono::NaiveTime::MIN) + TimeDelta::minutes(quarter * 15)
                })
                .filter(|at| names(text, &ws, *at, false))
                .map(|at| at.format("%H:%M").to_string())
                .collect();
            assert_eq!(found, times, "{text}");
        }
    }
}
