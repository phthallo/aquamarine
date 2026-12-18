//! A note published as a booking page (publication kind `booking`): the
//! free times of its workspace in the work hours, and a visitor's request
//! for one, which waits for the publisher as a proposed event. Busy times
//! come from autoplan's own reading of the calendar and scheduled tasks
//! (`routes/tasks.rs`), which selects no titles, so a visitor sees free
//! times only.
use chrono::{Days, NaiveDate, NaiveDateTime, TimeDelta, TimeZone, Timelike};
use chrono_tz::Tz;
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use crate::auth::Account;
use crate::params::{self, Params};
use crate::routes::tasks::{self, Busy, Ws};
use crate::{ApiError, preferences, time};

pub(crate) const KIND: &str = "booking";
/// The lengths a booking may have, in minutes.
pub(crate) const LENGTHS: &[i64] = &[15, 30, 45, 60, 90];
/// How many days ahead, today included, a booking page offers.
pub(crate) const REACHES: &[i64] = &[7, 14, 30];
const DEFAULT_LENGTH: i64 = 30;
const DEFAULT_REACH: i64 = 14;
/// The soonest a visitor may book, from now.
const NOTICE: TimeDelta = TimeDelta::hours(2);
/// Requests from one page that may wait for the publisher at once; past
/// it the page takes no more until some are decided.
pub(crate) const MAX_WAITING: i64 = 20;
const NAME_LIMIT: usize = 80;
const EMAIL_LIMIT: usize = 254;
pub(crate) const MESSAGE_LIMIT: usize = 1000;
/// The key of a booking request's run context, holding the publication.
pub(crate) const RUN_KEY: &str = "booking";
/// How a page writes a time's start for the visitor to send back: the UTC
/// instant, whatever zone the visitor reads it in.
pub(crate) const START_FORMAT: &str = "%Y-%m-%dT%H:%MZ";

/// A booking page's settings, from the publication's `options`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Options {
    pub(crate) minutes: i64,
    pub(crate) days: i64,
}

impl Options {
    pub(crate) fn of(stored: &Value) -> Self {
        let pick = |key: &str, allowed: &[i64], default: i64| {
            stored
                .get(key)
                .and_then(params::integer)
                .filter(|n| allowed.contains(n))
                .unwrap_or(default)
        };
        Self {
            minutes: pick("minutes", LENGTHS, DEFAULT_LENGTH),
            days: pick("days", REACHES, DEFAULT_REACH),
        }
    }

    /// What the publisher sent, checked: each key left out takes its
    /// default.
    pub(crate) fn checked(sent: &Map<String, Value>) -> Result<Value, Vec<String>> {
        let mut errors = Vec::new();
        let mut read = |key: &str, allowed: &[i64], default: i64, label: &str| match sent.get(key) {
            None | Some(Value::Null) => default,
            Some(value) => match params::integer(value).filter(|n| allowed.contains(n)) {
                Some(n) => n,
                None => {
                    let listed: Vec<String> = allowed.iter().map(i64::to_string).collect();
                    errors.push(format!("{label} must be one of {}", listed.join(", ")));
                    default
                }
            },
        };
        let minutes = read("minutes", LENGTHS, DEFAULT_LENGTH, "Booking length");
        let days = read("days", REACHES, DEFAULT_REACH, "Days ahead");
        if errors.is_empty() {
            Ok(json!({ "minutes": minutes, "days": days }))
        } else {
            Err(errors)
        }
    }

    fn length(self) -> TimeDelta {
        TimeDelta::minutes(self.minutes)
    }

    /// Times start on the quarter hour for 15-minute bookings and on the
    /// half hour otherwise.
    fn step(self) -> i64 {
        if self.minutes < 30 { 15 } else { 30 }
    }
}

/// One day of a booking page: the local start of each time a visitor may
/// request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Day {
    pub(crate) date: NaiveDate,
    pub(crate) starts: Vec<NaiveDateTime>,
}

/// What a booking page offers: its days, in the workspace's zone, written
/// with its time and date formats.
pub(crate) struct Offer {
    pub(crate) zone: Tz,
    pub(crate) twelve_hour: bool,
    pub(crate) month_first: bool,
    pub(crate) days: Vec<Day>,
}

impl Offer {
    pub(crate) fn clock(&self, at: NaiveDateTime) -> String {
        if self.twelve_hour {
            at.format("%-I:%M %p").to_string()
        } else {
            at.format("%H:%M").to_string()
        }
    }

    /// A local start as the visitor sends it back: its UTC instant.
    pub(crate) fn instant(&self, local: NaiveDateTime) -> String {
        time::local(self.zone, local)
            .format(START_FORMAT)
            .to_string()
    }

    /// A UTC instant in the workspace's zone.
    pub(crate) fn local(&self, utc: NaiveDateTime) -> NaiveDateTime {
        self.zone.from_utc_datetime(&utc).naive_local()
    }

    /// The zone's name as a visitor reads it: `Australia/Sydney`, `UTC`.
    pub(crate) fn zone_name(&self) -> String {
        self.zone
            .name()
            .trim_start_matches("Etc/")
            .replace('_', " ")
    }

    pub(crate) fn day(&self, date: NaiveDate) -> String {
        if self.month_first {
            date.format("%a %b %-d").to_string()
        } else {
            date.format("%a %-d %b").to_string()
        }
    }
}

/// The workspace's free times for `options`, from `now`: the work days and
/// hours less everything on the calendar, the scheduled tasks and the
/// requests already waiting. Days with no free time are left out.
pub(crate) async fn offer(
    conn: &mut PgConnection,
    account: Uuid,
    options: Options,
    now: NaiveDateTime,
) -> Result<Offer, ApiError> {
    let preferences: Value = sqlx::query_scalar("SELECT preferences FROM accounts WHERE id = $1")
        .bind(account)
        .fetch_one(&mut *conn)
        .await?;
    let zone = time::zone_of(&preferences);
    let workspace = Account {
        id: account,
        name: String::new(),
        preferences,
        onboarded_at: None,
    };
    let ws = Ws::new(&workspace, zone);
    let preferences = workspace.preferences;
    let today = zone.from_utc_datetime(&now).date_naive();
    let last = today + Days::new(u64::try_from(options.days - 1).unwrap_or(0));
    let busy = Busy::load(conn, &ws, today, last).await?;
    let waiting = waiting(conn, account).await?;
    let mut out = Vec::new();
    let mut date = today;
    while date <= last {
        if preferences::work_day(&preferences, date) {
            let day = tasks::open_day(&ws, &preferences, &busy, date, today);
            let starts = day_starts(&day, &waiting, now, options, zone);
            if !starts.is_empty() {
                out.push(Day { date, starts });
            }
        }
        date = date + Days::new(1);
    }
    Ok(Offer {
        zone,
        twelve_hour: preferences::get(&preferences, "time_format") == json!("12h"),
        month_first: preferences::get(&preferences, "date_format")
            .as_str()
            .is_some_and(|f| f.starts_with("month")),
        days: out,
    })
}

/// The local starts on one work day.
fn day_starts(
    day: &aquamarine_core::schedule::Day,
    waiting: &[(i64, i64)],
    now: NaiveDateTime,
    options: Options,
    zone: Tz,
) -> Vec<NaiveDateTime> {
    let length = micros_of(options.length());
    let mut busy = day.busy.clone();
    busy.extend_from_slice(waiting);
    let from = day.cursor.max(micros(now + NOTICE));
    let mut starts = Vec::new();
    for gap in aquamarine_core::plan::free_gaps(from, day.end, &busy, 0, length) {
        let end = gap.at + gap.length;
        let mut at = aligned(gap.at, options.step(), zone);
        while at + length <= end {
            if let Some(utc) = from_micros(at) {
                starts.push(zone.from_utc_datetime(&utc).naive_local());
            }
            at += micros_of(TimeDelta::minutes(options.step()));
        }
    }
    starts
}

/// `at` (UTC microseconds) moved on to the next local time whose minutes
/// are a multiple of `step`.
fn aligned(at: i64, step: i64, zone: Tz) -> i64 {
    let Some(utc) = from_micros(at) else {
        return at;
    };
    let local = zone.from_utc_datetime(&utc).naive_local();
    let past = i64::from(local.minute()) % step;
    let exact = past == 0 && local.second() == 0 && local.nanosecond() == 0;
    if exact {
        return at;
    }
    let floor = local
        .with_second(0)
        .and_then(|t| t.with_nanosecond(0))
        .unwrap_or(local)
        - TimeDelta::minutes(past);
    micros(time::local(zone, floor + TimeDelta::minutes(step)))
}

fn micros(at: NaiveDateTime) -> i64 {
    at.and_utc().timestamp_micros()
}

fn micros_of(length: TimeDelta) -> i64 {
    length.num_microseconds().unwrap_or(i64::MAX)
}

fn from_micros(at: i64) -> Option<NaiveDateTime> {
    chrono::DateTime::from_timestamp_micros(at).map(|at| at.naive_utc())
}

/// The times of the booking requests still waiting in the workspace, as
/// UTC microseconds, so two visitors are not offered the same time.
async fn waiting(conn: &mut PgConnection, account: Uuid) -> Result<Vec<(i64, i64)>, ApiError> {
    let rows = sqlx::query(
        "SELECT a.arguments->>'starts_at' AS starts, a.arguments->>'ends_at' AS ends \
         FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
         WHERE a.account_id = $1 AND a.status = 'proposed' AND r.context ? $2",
    )
    .bind(account)
    .bind(RUN_KEY)
    .fetch_all(&mut *conn)
    .await?;
    let mut out = Vec::new();
    for row in rows {
        let starts: Option<String> = row.try_get("starts")?;
        let ends: Option<String> = row.try_get("ends")?;
        let at = |text: Option<String>| time::parse_time(&text?, chrono_tz::UTC);
        if let (Some(starts), Some(ends)) = (at(starts), at(ends)) {
            out.push((micros(starts), micros(ends)));
        }
    }
    Ok(out)
}

/// What a visitor sent with a request, checked and cleaned.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Sent {
    /// The start the visitor picked, in UTC.
    pub(crate) start: NaiveDateTime,
    pub(crate) name: String,
    pub(crate) email: String,
    pub(crate) message: String,
}

/// The fields of a request, or what is wrong with them, by field.
pub(crate) fn read(params: &Params) -> Result<Sent, Vec<(&'static str, String)>> {
    let mut errors = Vec::new();
    let start = NaiveDateTime::parse_from_str(params.text("start").trim(), START_FORMAT).ok();
    if start.is_none() {
        errors.push(("start", "Pick a time.".to_string()));
    }
    let name = cleaned(&params.text("name"));
    if name.is_empty() {
        errors.push(("name", "Enter your name.".into()));
    } else if name.chars().count() > NAME_LIMIT {
        errors.push(("name", format!("Use at most {NAME_LIMIT} characters.")));
    }
    let email = cleaned(&params.text("email"));
    if !looks_like_email(&email) {
        errors.push((
            "email",
            "Enter an email address, like name@example.com.".into(),
        ));
    }
    let message = cleaned_text(&params.text("message"));
    if message.chars().count() > MESSAGE_LIMIT {
        errors.push((
            "message",
            format!("Use at most {MESSAGE_LIMIT} characters."),
        ));
    }
    match start {
        Some(start) if errors.is_empty() => Ok(Sent {
            start,
            name,
            email,
            message,
        }),
        _ => Err(errors),
    }
}

/// One line of outside text: cleaned, squished and trimmed.
fn cleaned(text: &str) -> String {
    aquamarine_core::untrusted::clean(text)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Outside text that may run over lines, cleaned and trimmed.
fn cleaned_text(text: &str) -> String {
    aquamarine_core::untrusted::clean(&text.replace("\r\n", "\n"))
        .trim()
        .to_string()
}

fn looks_like_email(text: &str) -> bool {
    let Some((local, domain)) = text.split_once('@') else {
        return false;
    };
    text.len() <= EMAIL_LIMIT
        && !local.is_empty()
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
        && !text.contains(char::is_whitespace)
        && !domain.contains('@')
}

/// Where a request ended.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Requested {
    /// It waits for the publisher; the start and end in UTC.
    Waiting(NaiveDateTime, NaiveDateTime),
    /// The time is no longer free.
    Taken,
    /// Too many requests from this page are waiting.
    Full,
    /// No member of the workspace can decide it.
    Closed,
}

/// The context of the run a request leaves: the page it came from, and the
/// label of a run that read outside text.
fn run_context(publication: Uuid) -> Value {
    let mut context = Map::new();
    context.insert(RUN_KEY.into(), json!(publication.to_string()));
    context.insert("untrusted_read".into(), json!(true));
    Value::Object(context)
}

/// The publication a request is for: its id, workspace, author, title and
/// address.
pub(crate) struct Page<'a> {
    pub(crate) id: Uuid,
    pub(crate) account: Uuid,
    pub(crate) author: Option<Uuid>,
    pub(crate) title: &'a str,
    pub(crate) url: &'a str,
    pub(crate) options: Options,
}

/// Leaves the request waiting for the page's author as a proposed event,
/// when its time is still one the page offers. The event and the run that
/// proposed it say they hold outside text, so an AI run reading them is
/// labelled. On `conn`, which should be a transaction: the time is checked
/// and taken under one lock per workspace.
pub(crate) async fn request(
    conn: &mut PgConnection,
    page: &Page<'_>,
    sent: &Sent,
    now: NaiveDateTime,
) -> Result<Requested, ApiError> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("booking:{}", page.account))
        .execute(&mut *conn)
        .await?;
    let Some(author) = page.author else {
        return Ok(Requested::Closed);
    };
    let member: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM memberships WHERE user_id = $1 AND account_id = $2)",
    )
    .bind(author)
    .bind(page.account)
    .fetch_one(&mut *conn)
    .await?;
    if !member {
        return Ok(Requested::Closed);
    }
    let waiting: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
         WHERE a.account_id = $1 AND a.status = 'proposed' AND r.context->>$2 = $3",
    )
    .bind(page.account)
    .bind(RUN_KEY)
    .bind(page.id.to_string())
    .fetch_one(&mut *conn)
    .await?;
    if waiting >= MAX_WAITING {
        return Ok(Requested::Full);
    }
    let offer = offer(conn, page.account, page.options, now).await?;
    let zone = offer.zone;
    let start = zone.from_utc_datetime(&sent.start).naive_local();
    let offered = offer.days.iter().any(|day| day.starts.contains(&start));
    if !offered {
        return Ok(Requested::Taken);
    }
    let end = start + page.options.length();
    let at = |local: NaiveDateTime| {
        zone.from_utc_datetime(&time::local(zone, local))
            .to_rfc3339()
    };
    let title = format!("{} with {}", page.title.trim(), sent.name);
    let mut description = format!(
        "Requested on [{url}]({url}) by {name} ({email}).",
        url = page.url,
        name = sent.name,
        email = sent.email
    );
    if !sent.message.is_empty() {
        description.push_str("\n\n");
        for line in sent.message.lines() {
            description.push_str("> ");
            description.push_str(line);
            description.push('\n');
        }
    }
    let arguments = json!({
        "title": title,
        "starts_at": at(start),
        "ends_at": at(end),
        "description": description,
    });
    let summary = format!(
        "Create event “{}” at {}",
        title,
        start.format("%a %-d %b %H:%M")
    );
    let run = Uuid::new_v4();
    // The member sees the proposal; `GET /ai/runs` leaves the run out.
    sqlx::query(
        "INSERT INTO ai_runs (id, user_id, account_id, prompt, context, conversation_id, \
         status, transcript, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $1, 'done', '[]'::jsonb, $6, $6)",
    )
    .bind(run)
    .bind(author)
    .bind(page.account)
    .bind(format!("Booking request from {}", sent.name))
    .bind(run_context(page.id))
    .bind(now)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "INSERT INTO ai_actions (ai_run_id, user_id, account_id, tool, arguments, summary, \
         status, created_at, updated_at) \
         VALUES ($1, $2, $3, 'events_create', $4, $5, 'proposed', $6, $6)",
    )
    .bind(run)
    .bind(author)
    .bind(page.account)
    .bind(arguments)
    .bind(summary)
    .bind(now)
    .execute(&mut *conn)
    .await?;
    Ok(Requested::Waiting(
        sent.start,
        sent.start + page.options.length(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono_tz::Australia::Sydney;

    fn at(text: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap()
    }

    fn params(pairs: &[(&str, &str)]) -> Params {
        Params(
            pairs
                .iter()
                .map(|(k, v)| (k.to_string(), json!(v)))
                .collect(),
        )
    }

    #[test]
    fn times_are_cut_from_free_gaps_on_local_half_hours() {
        let zone = Sydney;
        let utc = |local: &str| micros(time::local(zone, at(local)));
        let day = aquamarine_core::schedule::Day {
            date: 0,
            open: utc("2026-12-21 09:00"),
            cursor: utc("2026-12-21 09:00"),
            end: utc("2026-12-21 12:00"),
            window: 0,
            busy: vec![(utc("2026-12-21 09:40"), utc("2026-12-21 10:10"))],
        };
        let waiting = [(utc("2026-12-21 11:00"), utc("2026-12-21 11:30"))];
        let now = time::local(zone, at("2026-12-20 09:00"));
        let options = Options {
            minutes: 30,
            days: 7,
        };
        let starts = day_starts(&day, &waiting, now, options, zone);
        assert_eq!(
            starts,
            vec![
                at("2026-12-21 09:00"),
                at("2026-12-21 10:30"),
                at("2026-12-21 11:30"),
            ]
        );
    }

    #[test]
    fn nothing_is_offered_inside_the_notice() {
        let zone = Sydney;
        let utc = |local: &str| micros(time::local(zone, at(local)));
        let day = aquamarine_core::schedule::Day {
            date: 0,
            open: utc("2026-12-21 09:00"),
            cursor: utc("2026-12-21 09:00"),
            end: utc("2026-12-21 13:00"),
            window: 0,
            busy: vec![],
        };
        let now = time::local(zone, at("2026-12-21 09:50"));
        let options = Options {
            minutes: 60,
            days: 7,
        };
        let starts = day_starts(&day, &[], now, options, zone);
        assert_eq!(starts, vec![at("2026-12-21 12:00")]);
    }

    #[test]
    fn a_request_needs_a_time_a_name_and_an_address() {
        let sent = read(&params(&[
            ("start", "2026-12-21T10:30Z"),
            ("name", "  Sam\u{200b}  Lee "),
            ("email", "sam@example.com"),
            ("message", "About the venue\r\nThanks"),
        ]))
        .unwrap();
        assert_eq!(sent.start, at("2026-12-21 10:30"));
        assert_eq!(sent.name, "Sam Lee");
        assert_eq!(sent.message, "About the venue\nThanks");

        let wrong = read(&params(&[("start", "soon"), ("email", "sam at example")])).unwrap_err();
        let fields: Vec<&str> = wrong.iter().map(|(field, _)| *field).collect();
        assert_eq!(fields, ["start", "name", "email"]);
        let long = "a".repeat(MESSAGE_LIMIT + 1);
        let too_long = read(&params(&[
            ("start", "2026-12-21T10:30Z"),
            ("name", "Sam"),
            ("email", "sam@example.com"),
            ("message", &long),
        ]))
        .unwrap_err();
        assert_eq!(too_long[0].0, "message");
    }
}
