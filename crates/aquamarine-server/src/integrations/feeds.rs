//! Calendar feeds: ICS files the server fetches by URL (an `https://` or
//! `webcal://` link) and keeps as read-only events. Each occurrence from 14
//! days back to 180 days ahead is its own `calendar_events` row with source
//! `feed`, so repeats, skipped dates and moved occurrences are worked out
//! here, once per fetch, and the calendar's own rule reader never sees them.
//!
//! A sync writes no change rows: they would start "event changed" workflows
//! on every refresh. The calendar reads the rows again on each sync.
use std::collections::{HashMap, HashSet};
use std::time::Duration;

use chrono::{DateTime, Days, NaiveDate, NaiveDateTime, NaiveTime, TimeDelta, TimeZone, Utc};
use chrono_tz::Tz;
use hmac::{Hmac, Mac};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use crate::queue::{self, Failure, Job};
use crate::{ApiError, encryption, jobs, outbound, time, verifier, zones};

/// How far back and ahead of today occurrences are kept.
const DAYS_BACK: u64 = 14;
const DAYS_AHEAD: u64 = 180;
const MAX_BYTES: u64 = 5 * 1024 * 1024;
const MAX_OCCURRENCES: usize = 5000;
/// Occurrences worked out per fetch, over all events, before the rest of
/// the file is left out: a file of many events that each repeat every
/// minute would otherwise take minutes and gigabytes.
const MAX_EXPANDED: usize = 100_000;
const MAX_REDIRECTS: usize = 5;
/// The longest title an event may have.
const TITLE_LIMIT: usize = 300;
/// Every occurrence holds its own copy of these.
const DESCRIPTION_LIMIT: usize = 10_000;
const LOCATION_LIMIT: usize = 1_000;
/// Failures in a row after which a feed shows its error and is checked
/// hourly instead of every 15 minutes.
pub(crate) const FAILURES_SHOWN: i32 = 3;
/// The tag colours, less gray; a new feed takes the next one.
pub(crate) const COLOURS: &[&str] = &["blue", "teal", "green", "amber", "rose", "violet", "gray"];

pub(crate) const NOT_A_CALENDAR: &str = "That link isn't a calendar file. Use the calendar's ICS or webcal link, and for a private calendar its secret address.";

/// `webcal://` and `webcals://` as `https://`; `None` for anything that is
/// not an http or https link once turned.
pub(crate) fn normalize_url(text: &str) -> Option<String> {
    let text = text.trim();
    let lower = text.to_ascii_lowercase();
    let url = ["webcal://", "webcals://"]
        .iter()
        .find(|scheme| lower.starts_with(*scheme))
        .map_or_else(
            || text.to_string(),
            |scheme| format!("https://{}", &text[scheme.len()..]),
        );
    let lower = url.to_ascii_lowercase();
    (lower.starts_with("https://") || lower.starts_with("http://")).then_some(url)
}

/// What the unique index compares, so the URL itself can stay encrypted.
pub(crate) fn digest(url: &str) -> String {
    static KEY: std::sync::OnceLock<[u8; 32]> = std::sync::OnceLock::new();
    let key = KEY.get_or_init(|| verifier::signing_key("calendar_feed_url"));
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("any key length");
    mac.update(url.as_bytes());
    crate::auth::hex(&mac.finalize().into_bytes())
}

/// The host a feed is shown under; the rest of the URL may be a secret.
pub(crate) fn host(url: &str) -> String {
    url::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_default()
}

// ---------------------------------------------------------------------------
// Parsing and expanding

/// One occurrence to keep, its times in UTC as the columns hold them.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Occurrence {
    /// The event's UID and the start of the occurrence it is or replaces,
    /// which stays the same across fetches.
    pub key: String,
    pub title: String,
    pub starts_at: NaiveDateTime,
    pub ends_at: NaiveDateTime,
    pub all_day: bool,
    pub location: Option<String>,
    pub description: Option<String>,
    pub meeting_url: Option<String>,
}

#[derive(Debug)]
pub(crate) struct Calendar {
    /// `X-WR-CALNAME`, or `NAME`.
    pub name: Option<String>,
    pub occurrences: Vec<Occurrence>,
}

/// The occurrences of `text` overlapping `window` (UTC), in start order and
/// at most [`MAX_OCCURRENCES`]. All-day events and times without a zone are
/// placed in `zone`, the workspace's; an unknown zone counts as no zone.
pub(crate) fn parse(
    text: &str,
    window: (NaiveDateTime, NaiveDateTime),
    zone: Tz,
) -> Result<Calendar, &'static str> {
    let lines = unfold(text);
    let starts_calendar = lines
        .iter()
        .find(|l| !l.trim().is_empty())
        .is_some_and(|l| l.trim().eq_ignore_ascii_case("BEGIN:VCALENDAR"));
    if !starts_calendar {
        return Err(NOT_A_CALENDAR);
    }
    let mut name = None;
    let mut floating = zone;
    let mut events = Vec::new();
    // The components open around the current line, outermost first.
    let mut open: Vec<String> = Vec::new();
    let mut event = VEvent::default();
    for raw in &lines {
        let Some(line) = content_line(raw) else {
            continue;
        };
        match line.name.as_str() {
            "BEGIN" => {
                let component = line.value.to_ascii_uppercase();
                if component == "VEVENT" && open.len() == 1 {
                    event = VEvent::default();
                }
                open.push(component);
                continue;
            }
            "END" => {
                if open.pop().as_deref() == Some("VEVENT") && open.len() == 1 {
                    events.push(std::mem::take(&mut event));
                }
                continue;
            }
            _ => {}
        }
        match open.as_slice() {
            [calendar] if calendar == "VCALENDAR" => match line.name.as_str() {
                "X-WR-CALNAME" => name = Some(unescape(&line.value)),
                "NAME" if name.is_none() => name = Some(unescape(&line.value)),
                "X-WR-TIMEZONE" => {
                    if let Some(tz) = named_zone(&line.value) {
                        floating = tz;
                    }
                }
                _ => {}
            },
            [calendar, vevent] if calendar == "VCALENDAR" && vevent == "VEVENT" => {
                event.read(&line)
            }
            _ => {}
        }
    }
    let zones = Zones { zone, floating };
    let name = name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
    Ok(Calendar {
        name,
        occurrences: expand(&events, window, zones),
    })
}

/// RFC 5545 line unfolding: a line that starts with a space or tab goes on
/// the one before, less that character.
fn unfold(text: &str) -> Vec<String> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut lines: Vec<String> = Vec::new();
    for line in text.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        match (line.chars().next(), lines.last_mut()) {
            (Some(' ' | '\t'), Some(last)) => last.push_str(&line[1..]),
            _ => lines.push(line.to_string()),
        }
    }
    lines
}

struct Line {
    /// Upper case.
    name: String,
    /// Names upper case; values without their quotes.
    params: Vec<(String, String)>,
    value: String,
}

impl Line {
    fn param(&self, name: &str) -> Option<&str> {
        self.params
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_str())
    }
}

/// `NAME;PARAM=VALUE;...:value`, where a quoted parameter value may hold
/// `:` and `;`.
fn content_line(raw: &str) -> Option<Line> {
    let mut quoted = false;
    let mut parts = Vec::new();
    let mut start = 0;
    let mut colon = None;
    for (i, c) in raw.char_indices() {
        match c {
            '"' => quoted = !quoted,
            ';' if !quoted => {
                parts.push(&raw[start..i]);
                start = i + 1;
            }
            ':' if !quoted => {
                parts.push(&raw[start..i]);
                colon = Some(i);
                break;
            }
            _ => {}
        }
    }
    let colon = colon?;
    let mut parts = parts.into_iter();
    let name = parts.next()?.trim().to_ascii_uppercase();
    if name.is_empty() {
        return None;
    }
    let params = parts
        .filter_map(|p| {
            let (key, value) = p.split_once('=')?;
            Some((
                key.trim().to_ascii_uppercase(),
                value.trim().trim_matches('"').to_string(),
            ))
        })
        .collect();
    Some(Line {
        name,
        params,
        value: raw[colon + 1..].to_string(),
    })
}

/// TEXT values: `\n`, `\,`, `\;` and `\\`.
fn unescape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut chars = value.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('n' | 'N') => out.push('\n'),
            Some(other) => out.push(other),
            None => {}
        }
    }
    out
}

/// A DATE or DATE-TIME value as written.
#[derive(Debug, Clone, Copy)]
enum Stamp {
    Date(NaiveDate),
    Utc(NaiveDateTime),
    /// A wall-clock time in a zone, or with no zone ("floating").
    Local(NaiveDateTime, Option<Tz>),
}

fn stamp(line: &Line, value: &str) -> Option<Stamp> {
    let value = value.trim();
    let date = |s: &str| NaiveDate::parse_from_str(s, "%Y%m%d").ok();
    if line
        .param("VALUE")
        .is_some_and(|v| v.eq_ignore_ascii_case("DATE"))
        || value.len() == 8
    {
        return date(value.get(..8)?).map(Stamp::Date);
    }
    let (body, utc) = match value.strip_suffix(['Z', 'z']) {
        Some(body) => (body, true),
        None => (value, false),
    };
    let at = NaiveDateTime::parse_from_str(body, "%Y%m%dT%H%M%S").ok()?;
    if utc {
        return Some(Stamp::Utc(at));
    }
    Some(Stamp::Local(at, line.param("TZID").and_then(named_zone)))
}

/// A TZID as an IANA zone: an IANA name, an ActiveSupport or Windows name,
/// or a path that ends in an IANA name ("/mozilla.org/.../Europe/London").
fn named_zone(name: &str) -> Option<Tz> {
    let name = name.trim().trim_matches('"');
    if let Ok(tz) = name.parse::<Tz>() {
        return Some(tz);
    }
    if let Some((_, iana)) = WINDOWS_ZONES
        .iter()
        .find(|(w, _)| w.eq_ignore_ascii_case(name))
    {
        return iana.parse().ok();
    }
    let active_support = zones::iana(name);
    if active_support != name
        && let Ok(tz) = active_support.parse::<Tz>()
    {
        return Some(tz);
    }
    let parts: Vec<&str> = name.split('/').collect();
    (1..parts.len()).find_map(|i| parts[i..].join("/").parse().ok())
}

/// "P1D", "PT1H30M", "P2W"; a negative duration counts as none.
fn duration(value: &str) -> Option<TimeDelta> {
    let value = value.trim().to_ascii_uppercase();
    let value = value.strip_prefix('+').unwrap_or(&value);
    let rest = value.strip_prefix('P')?;
    let mut total = TimeDelta::zero();
    let mut number = String::new();
    let mut in_time = false;
    for c in rest.chars() {
        match c {
            'T' => in_time = true,
            '0'..='9' => number.push(c),
            unit => {
                let n: i64 = std::mem::take(&mut number).parse().ok()?;
                total += match (unit, in_time) {
                    ('W', false) => TimeDelta::weeks(n),
                    ('D', false) => TimeDelta::days(n),
                    ('H', true) => TimeDelta::hours(n),
                    ('M', true) => TimeDelta::minutes(n),
                    ('S', true) => TimeDelta::seconds(n),
                    _ => return None,
                };
            }
        }
    }
    Some(total)
}

#[derive(Default)]
struct VEvent {
    uid: Option<String>,
    summary: Option<String>,
    description: Option<String>,
    location: Option<String>,
    conference: Option<String>,
    start: Option<Stamp>,
    end: Option<Stamp>,
    duration: Option<TimeDelta>,
    rrule: Option<String>,
    rdates: Vec<Stamp>,
    exdates: Vec<Stamp>,
    recurrence_id: Option<Stamp>,
    cancelled: bool,
}

impl VEvent {
    fn read(&mut self, line: &Line) {
        let text = || Some(unescape(&line.value)).filter(|t| !t.trim().is_empty());
        let cut = |limit: usize| text().map(|t| t.chars().take(limit).collect::<String>());
        let list = |line: &Line| -> Vec<Stamp> {
            line.value
                .split(',')
                .filter_map(|v| stamp(line, v))
                .collect()
        };
        match line.name.as_str() {
            "UID" => self.uid = Some(line.value.trim().to_string()),
            "SUMMARY" => self.summary = text(),
            "DESCRIPTION" => self.description = cut(DESCRIPTION_LIMIT),
            "LOCATION" => self.location = cut(LOCATION_LIMIT),
            "X-GOOGLE-CONFERENCE" => self.conference = cut(LOCATION_LIMIT),
            "DTSTART" => self.start = stamp(line, &line.value),
            "DTEND" => self.end = stamp(line, &line.value),
            "DURATION" => self.duration = duration(&line.value),
            "RRULE" => self.rrule = Some(line.value.trim().to_string()),
            "RDATE" => self.rdates.extend(list(line)),
            "EXDATE" => self.exdates.extend(list(line)),
            "RECURRENCE-ID" => self.recurrence_id = stamp(line, &line.value),
            "STATUS" => self.cancelled = line.value.trim().eq_ignore_ascii_case("CANCELLED"),
            _ => {}
        }
    }

    /// Who the event is across fetches: its UID, or its title and start.
    fn identity(&self) -> String {
        self.uid
            .clone()
            .unwrap_or_else(|| format!("{:?}|{:?}", self.summary, self.start))
    }
}

#[derive(Clone, Copy)]
struct Zones {
    /// The workspace's, for all-day events.
    zone: Tz,
    /// For times with no zone: `X-WR-TIMEZONE`, else the workspace's.
    floating: Tz,
}

impl Zones {
    /// The zone an event's times repeat in.
    fn of(self, stamp: Stamp) -> Tz {
        match stamp {
            Stamp::Date(_) => self.zone,
            Stamp::Utc(_) => Tz::UTC,
            Stamp::Local(_, Some(tz)) => tz,
            Stamp::Local(_, None) => self.floating,
        }
    }

    /// The instant a value names. A date is its midnight in the workspace.
    fn instant(self, stamp: Stamp) -> DateTime<Tz> {
        let tz = self.of(stamp);
        let wall = match stamp {
            Stamp::Date(date) => date.and_time(NaiveTime::MIN),
            Stamp::Utc(at) => return Tz::UTC.from_utc_datetime(&at),
            Stamp::Local(at, _) => at,
        };
        tz.from_utc_datetime(&time::local(tz, wall))
    }
}

/// The occurrence starts of `event` in `zone`, before skipped dates,
/// overlapping `after..before`; at most `limit` from its rule.
fn starts(
    event: &VEvent,
    start: DateTime<Tz>,
    (after, before): (DateTime<Tz>, DateTime<Tz>),
    zones: Zones,
    limit: usize,
) -> Vec<DateTime<Tz>> {
    let zone = start.timezone();
    let in_window = |at: &DateTime<Tz>| *at >= after && *at <= before;
    let mut out = Vec::new();
    match event
        .rrule
        .as_deref()
        .and_then(|rule| rule_set(rule, start, zones))
    {
        Some(Some(set)) => {
            let rr = |at: DateTime<Tz>| at.with_timezone(&rrule::Tz::Tz(zone));
            let found = set
                .after(rr(after))
                .before(rr(before))
                .all(u16::try_from(limit.min(MAX_OCCURRENCES)).unwrap_or(u16::MAX));
            out.extend(found.dates.iter().map(|at| at.with_timezone(&zone)));
        }
        // An UNTIL before the start: the start alone.
        Some(None) => out.push(start),
        // No rule, or one that does not parse: the start alone.
        None => out.push(start),
    }
    out.retain(in_window);
    for rdate in &event.rdates {
        let at = zones.instant(*rdate).with_timezone(&zone);
        if in_window(&at) && !out.contains(&at) {
            out.push(at);
        }
    }
    out
}

/// The rule of an event starting at `start`, its UNTIL read here: a date or
/// a floating time in the event's zone, as `rrule` wants it in UTC. `None`
/// when the rule does not parse; `Some(None)` when it ends before it starts.
fn rule_set(rule: &str, start: DateTime<Tz>, zones: Zones) -> Option<Option<rrule::RRuleSet>> {
    let zone = start.timezone();
    let rule = rule.trim();
    let rule = rule
        .get(..6)
        .filter(|p| p.eq_ignore_ascii_case("RRULE:"))
        .map_or(rule, |_| &rule[6..]);
    let mut until = None;
    let mut kept = Vec::new();
    for part in rule.split(';').filter(|p| !p.trim().is_empty()) {
        match part.split_once('=') {
            Some((key, value)) if key.trim().eq_ignore_ascii_case("UNTIL") => {
                let value = value.trim();
                let line = Line {
                    name: "UNTIL".into(),
                    params: Vec::new(),
                    value: value.to_string(),
                };
                until = Some(match stamp(&line, value)? {
                    Stamp::Date(date) => zones
                        .instant(Stamp::Local(
                            date.and_time(NaiveTime::from_hms_opt(23, 59, 59)?),
                            Some(zone),
                        ))
                        .with_timezone(&Utc),
                    Stamp::Local(at, _) => zones
                        .instant(Stamp::Local(at, Some(zone)))
                        .with_timezone(&Utc),
                    stamp @ Stamp::Utc(_) => zones.instant(stamp).with_timezone(&Utc),
                });
            }
            _ => kept.push(part),
        }
    }
    let mut parsed: rrule::RRule<rrule::Unvalidated> = kept.join(";").parse().ok()?;
    if let Some(until) = until {
        if until < start.with_timezone(&Utc) {
            return Some(None);
        }
        parsed = parsed.until(until.with_timezone(&rrule::Tz::UTC));
    }
    parsed
        .build(start.with_timezone(&rrule::Tz::Tz(zone)))
        .ok()
        .map(Some)
}

fn expand(
    events: &[VEvent],
    (from, to): (NaiveDateTime, NaiveDateTime),
    zones: Zones,
) -> Vec<Occurrence> {
    let utc = |at: DateTime<Tz>| at.naive_utc();
    // The occurrences replaced by an event of their own (or cancelled).
    let replaced: HashSet<(String, NaiveDateTime)> = events
        .iter()
        .filter_map(|e| Some((e.identity(), utc(zones.instant(e.recurrence_id?)))))
        .collect();
    let mut out: Vec<Occurrence> = Vec::new();
    let mut seen = HashSet::new();
    let mut made = 0;
    for event in events {
        if event.cancelled {
            continue;
        }
        if made >= MAX_EXPANDED {
            break;
        }
        // Only the earliest MAX_OCCURRENCES are kept, so the rest go as
        // the list grows.
        if out.len() >= 2 * MAX_OCCURRENCES {
            out.sort_by(|a, b| (a.starts_at, &a.key).cmp(&(b.starts_at, &b.key)));
            out.truncate(MAX_OCCURRENCES);
            seen = out.iter().map(|o| o.key.clone()).collect();
        }
        let Some(start) = event.start else {
            continue;
        };
        let all_day = matches!(start, Stamp::Date(_));
        let first = zones.instant(start);
        let zone = first.timezone();
        let day = |at: DateTime<Tz>| at.with_timezone(&zones.zone).date_naive();
        // The days of an all-day event, or the length of a timed one.
        let (days, length) = if all_day {
            let days = match (event.end, event.duration) {
                (Some(Stamp::Date(end)), _) => (end - day(first)).num_days(),
                (_, Some(length)) => length.num_days(),
                _ => 1,
            };
            (days.max(1), TimeDelta::days(days.max(1)))
        } else {
            let length = match (event.end, event.duration) {
                (Some(end), _) => zones.instant(end) - first,
                (None, Some(length)) => length,
                (None, None) => TimeDelta::zero(),
            };
            (0, length.max(TimeDelta::zero()))
        };
        let window = (
            Tz::UTC.from_utc_datetime(&from).with_timezone(&zone) - length - TimeDelta::days(1),
            Tz::UTC.from_utc_datetime(&to).with_timezone(&zone),
        );
        let identity = event.identity();
        let skipped_at: HashSet<NaiveDateTime> = event
            .exdates
            .iter()
            .filter(|s| !matches!(s, Stamp::Date(_)))
            .map(|s| utc(zones.instant(*s)))
            .collect();
        let skipped_on: HashSet<NaiveDate> = event
            .exdates
            .iter()
            .filter_map(|s| match s {
                Stamp::Date(date) => Some(*date),
                _ => None,
            })
            .collect();
        let occurrences = if event.recurrence_id.is_some() {
            vec![first]
        } else {
            starts(event, first, window, zones, MAX_EXPANDED - made)
        };
        made += occurrences.len();
        for at in occurrences {
            let original = match event.recurrence_id {
                Some(id) => utc(zones.instant(id)),
                None => utc(at),
            };
            if event.recurrence_id.is_none()
                && (skipped_at.contains(&original)
                    || skipped_on.contains(&at.date_naive())
                    || replaced.contains(&(identity.clone(), original)))
            {
                continue;
            }
            let (starts_at, ends_at) = if all_day {
                let date = day(at);
                let midnight = |d: NaiveDate| time::local(zones.zone, d.and_time(NaiveTime::MIN));
                (midnight(date), midnight(date + Days::new(days as u64)))
            } else {
                (utc(at), utc(at + length))
            };
            if starts_at >= to || ends_at < from || (ends_at == from && starts_at < from) {
                continue;
            }
            let key = format!("{identity}|{original}");
            if !seen.insert(key.clone()) {
                continue;
            }
            let title = event
                .summary
                .as_deref()
                .map(str::trim)
                .filter(|t| !t.is_empty())
                .unwrap_or("Untitled");
            out.push(Occurrence {
                key,
                title: title.chars().take(TITLE_LIMIT).collect(),
                starts_at,
                ends_at,
                all_day,
                location: event.location.clone(),
                description: event.description.clone(),
                meeting_url: event.conference.clone(),
            });
        }
    }
    out.sort_by(|a, b| (a.starts_at, &a.key).cmp(&(b.starts_at, &b.key)));
    out.truncate(MAX_OCCURRENCES);
    out
}

/// The window kept around `today`, in UTC.
pub(crate) fn window(today: NaiveDate, zone: Tz) -> (NaiveDateTime, NaiveDateTime) {
    let at = |date: NaiveDate| time::local(zone, date.and_time(NaiveTime::MIN));
    (
        at(today - Days::new(DAYS_BACK)),
        at(today + Days::new(DAYS_AHEAD + 1)),
    )
}

// ---------------------------------------------------------------------------
// Fetching

pub(crate) enum Fetched {
    NotModified,
    Body {
        text: String,
        etag: Option<String>,
        last_modified: Option<String>,
    },
}

/// GETs `url`, following up to [`MAX_REDIRECTS`] redirects, each to a URL
/// that passes the outbound check. Errors are sentences for the person and
/// never quote the URL, which may be a secret.
pub(crate) async fn fetch(
    url: String,
    validators: (Option<String>, Option<String>),
) -> Result<Fetched, String> {
    tokio::task::spawn_blocking(move || fetch_blocking(url, validators))
        .await
        .map_err(|_| "The calendar could not be reached.".to_string())?
}

fn fetch_blocking(
    mut url: String,
    (etag, last_modified): (Option<String>, Option<String>),
) -> Result<Fetched, String> {
    let unreachable = || "The calendar could not be reached.".to_string();
    for _ in 0..=MAX_REDIRECTS {
        let config = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .max_redirects(0)
            .max_redirects_will_error(false)
            .proxy(None)
            .timeout_connect(Some(Duration::from_secs(5)))
            .timeout_global(Some(Duration::from_secs(15)))
            .build();
        let agent = outbound::agent(&url, config)?;
        let mut request = agent
            .get(&url)
            .header("User-Agent", "Aquamarine calendar feeds")
            .header("Accept", "text/calendar, */*;q=0.5");
        if let Some(etag) = &etag {
            request = request.header("If-None-Match", etag);
        }
        if let Some(at) = &last_modified {
            request = request.header("If-Modified-Since", at);
        }
        let mut response = request.call().map_err(|_| unreachable())?;
        let status = response.status().as_u16();
        let header = |name: &str| {
            response
                .headers()
                .get(name)
                .and_then(|v| v.to_str().ok())
                .map(str::to_string)
        };
        match status {
            301 | 302 | 303 | 307 | 308 => {
                let location = header("location").ok_or_else(unreachable)?;
                url = url::Url::parse(&url)
                    .and_then(|base| base.join(&location))
                    .map_err(|_| unreachable())?
                    .to_string();
                continue;
            }
            304 => return Ok(Fetched::NotModified),
            200..=299 => {}
            401 | 403 => return Err("The calendar refused the link. Check that it is the full private or public address.".into()),
            404 | 410 => return Err("The calendar is no longer at that link.".into()),
            _ => return Err(format!("The calendar answered with an error ({status}).")),
        }
        let (etag, last_modified) = (header("etag"), header("last-modified"));
        let bytes = response
            .body_mut()
            .with_config()
            .limit(MAX_BYTES)
            .read_to_vec()
            .map_err(|e| match e {
                ureq::Error::BodyExceedsLimit(_) => {
                    "The calendar file is larger than 5 MB.".to_string()
                }
                _ => unreachable(),
            })?;
        return Ok(Fetched::Body {
            text: String::from_utf8_lossy(&bytes).into_owned(),
            etag,
            last_modified,
        });
    }
    Err("The calendar link redirects too many times.".into())
}

// ---------------------------------------------------------------------------
// Storing

/// A `calendar_feeds` row with its URL in clear text. No `Debug`.
pub(crate) struct Feed {
    pub id: Uuid,
    pub account_id: Uuid,
    pub name: String,
    pub url: String,
    pub colour: String,
    pub visible: bool,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub synced_at: Option<NaiveDateTime>,
    pub checked_at: Option<NaiveDateTime>,
    pub failures: i32,
    pub error: Option<String>,
    pub created_at: NaiveDateTime,
}

pub(crate) const COLUMNS: &str = "id, account_id, name, url, colour, visible, etag, \
     last_modified, synced_at, checked_at, failures, error, created_at";

impl Feed {
    pub(crate) fn from_row(row: &PgRow) -> Result<Self, sqlx::Error> {
        let stored: String = row.try_get("url")?;
        Ok(Self {
            id: row.try_get("id")?,
            account_id: row.try_get("account_id")?,
            name: row.try_get("name")?,
            url: encryption::decrypt(&stored).unwrap_or_default(),
            colour: row.try_get("colour")?,
            visible: row.try_get("visible")?,
            etag: row.try_get("etag")?,
            last_modified: row.try_get("last_modified")?,
            synced_at: row.try_get("synced_at")?,
            checked_at: row.try_get("checked_at")?,
            failures: row.try_get("failures")?,
            error: row.try_get("error")?,
            created_at: row.try_get("created_at")?,
        })
    }

    pub(crate) async fn load(
        conn: &mut PgConnection,
        account: Uuid,
        id: Uuid,
    ) -> Result<Option<Self>, sqlx::Error> {
        let row = sqlx::query(&format!(
            "SELECT {COLUMNS} FROM calendar_feeds WHERE account_id = $1 AND id = $2"
        ))
        .bind(account)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?;
        row.as_ref().map(Self::from_row).transpose()
    }

    /// As `GET /calendar_feeds` answers it: the host, never the URL. The
    /// error shows once it has happened [`FAILURES_SHOWN`] times in a row.
    pub(crate) fn json(&self, zone: Tz) -> Value {
        json!({
            "id": self.id.to_string(),
            "name": self.name,
            "host": host(&self.url),
            "colour": self.colour,
            "visible": self.visible,
            "synced_at": self.synced_at.map(|t| time::json(t, zone)),
            "checked_at": self.checked_at.map(|t| time::json(t, zone)),
            "error": self.error.as_ref().filter(|_| self.failures >= FAILURES_SHOWN),
            "created_at": time::json(self.created_at, zone),
        })
    }
}

/// The row id of an occurrence: the same for the same occurrence of the
/// same feed on every fetch.
fn row_id(feed: Uuid, key: &str) -> Uuid {
    let mut hash = Sha256::new();
    hash.update(feed.as_bytes());
    hash.update(key.as_bytes());
    let bytes: [u8; 16] = hash.finalize()[..16].try_into().expect("16 bytes");
    uuid::Builder::from_random_bytes(bytes).into_uuid()
}

/// Makes the feed's rows `occurrences`: rows no longer in it go, new ones
/// are added and changed ones updated. Answers whether anything changed.
pub(crate) async fn replace_rows(
    conn: &mut PgConnection,
    account: Uuid,
    feed: Uuid,
    occurrences: &[Occurrence],
) -> Result<bool, sqlx::Error> {
    let ids: Vec<Uuid> = occurrences.iter().map(|o| row_id(feed, &o.key)).collect();
    let gone = sqlx::query(
        "DELETE FROM calendar_events WHERE account_id = $1 AND feed_id = $2 AND id <> ALL($3)",
    )
    .bind(account)
    .bind(feed)
    .bind(&ids)
    .execute(&mut *conn)
    .await?
    .rows_affected();
    let column = |f: fn(&Occurrence) -> Option<String>| -> Vec<Option<String>> {
        occurrences.iter().map(f).collect()
    };
    let written = sqlx::query(
        "INSERT INTO calendar_events (id, account_id, feed_id, source, title, starts_at, ends_at, \
         all_day, location, description, meeting_url, created_at, updated_at) \
         SELECT u.id, $1, $2, 'feed', u.title, u.starts_at, u.ends_at, u.all_day, u.location, \
         u.description, u.meeting_url, $3, $3 \
         FROM UNNEST($4::uuid[], $5::text[], $6::timestamp[], $7::timestamp[], $8::bool[], \
         $9::text[], $10::text[], $11::text[]) \
         AS u(id, title, starts_at, ends_at, all_day, location, description, meeting_url) \
         WHERE NOT EXISTS (SELECT 1 FROM calendar_events e WHERE e.id = u.id AND e.feed_id = $2 \
         AND (e.title, e.starts_at, e.ends_at, e.all_day, e.location, e.description, e.meeting_url) \
         IS NOT DISTINCT FROM (u.title, u.starts_at, u.ends_at, u.all_day, u.location, \
         u.description, u.meeting_url)) \
         ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, starts_at = EXCLUDED.starts_at, \
         ends_at = EXCLUDED.ends_at, all_day = EXCLUDED.all_day, location = EXCLUDED.location, \
         description = EXCLUDED.description, meeting_url = EXCLUDED.meeting_url, \
         updated_at = EXCLUDED.updated_at \
         WHERE calendar_events.feed_id = EXCLUDED.feed_id AND \
         (calendar_events.title, calendar_events.starts_at, calendar_events.ends_at, \
         calendar_events.all_day, calendar_events.location, calendar_events.description, \
         calendar_events.meeting_url) IS DISTINCT FROM (EXCLUDED.title, EXCLUDED.starts_at, \
         EXCLUDED.ends_at, EXCLUDED.all_day, EXCLUDED.location, EXCLUDED.description, \
         EXCLUDED.meeting_url)",
    )
    .bind(account)
    .bind(feed)
    .bind(time::now())
    .bind(&ids)
    .bind(
        occurrences
            .iter()
            .map(|o| o.title.clone())
            .collect::<Vec<_>>(),
    )
    .bind(occurrences.iter().map(|o| o.starts_at).collect::<Vec<_>>())
    .bind(occurrences.iter().map(|o| o.ends_at).collect::<Vec<_>>())
    .bind(occurrences.iter().map(|o| o.all_day).collect::<Vec<_>>())
    .bind(column(|o| o.location.clone()))
    .bind(column(|o| o.description.clone()))
    .bind(column(|o| o.meeting_url.clone()))
    .execute(&mut *conn)
    .await?
    .rows_affected();
    Ok(gone + written > 0)
}

/// Drops a hidden feed's rows; showing it again fetches them. The
/// validators go with them, as a 304 would leave the feed with no rows.
pub(crate) async fn clear_rows(
    conn: &mut PgConnection,
    account: Uuid,
    feed: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM calendar_events WHERE account_id = $1 AND feed_id = $2")
        .bind(account)
        .bind(feed)
        .execute(&mut *conn)
        .await?;
    sqlx::query(
        "UPDATE calendar_feeds SET etag = NULL, last_modified = NULL, synced_at = NULL \
         WHERE account_id = $1 AND id = $2",
    )
    .bind(account)
    .bind(feed)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// The name and colour of each feed in `ids`, as event answers carry them.
pub(crate) async fn labels(
    conn: &mut PgConnection,
    ids: &[Uuid],
) -> Result<HashMap<Uuid, Value>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = sqlx::query("SELECT id, name, colour FROM calendar_feeds WHERE id = ANY($1)")
        .bind(ids)
        .fetch_all(&mut *conn)
        .await?;
    rows.iter()
        .map(|row| {
            let id: Uuid = row.try_get("id")?;
            Ok((
                id,
                json!({
                    "id": id.to_string(),
                    "name": row.try_get::<String, _>("name")?,
                    "colour": row.try_get::<String, _>("colour")?,
                }),
            ))
        })
        .collect()
}

/// What a refresh found.
pub(crate) enum Refreshed {
    /// The rows were written or confirmed unchanged.
    Synced,
    /// The fetch or parse failed with this sentence; the failure is counted.
    Failed(String),
}

/// Fetches `feed` and replaces its rows. A fetch made within a day sends
/// the validators from the last one; an older one does not, so the window
/// moves on even for a feed that never changes.
pub(crate) async fn refresh(pool: &PgPool, feed: &Feed, zone: Tz) -> Result<Refreshed, ApiError> {
    let now = time::now();
    let recent = feed
        .synced_at
        .is_some_and(|at| at > now - TimeDelta::days(1));
    let validators = if recent {
        (feed.etag.clone(), feed.last_modified.clone())
    } else {
        (None, None)
    };
    let outcome = match fetch(feed.url.clone(), validators).await {
        Ok(Fetched::NotModified) => Ok(None),
        Ok(Fetched::Body {
            text,
            etag,
            last_modified,
        }) => parse(&text, window(time::today(zone), zone), zone)
            .map(|calendar| Some((calendar, etag, last_modified)))
            .map_err(str::to_string),
        Err(message) => Err(message),
    };
    let mut tx = pool.begin().await?;
    // Hidden or removed while it was fetched: its rows stay gone.
    let shown: Option<bool> =
        sqlx::query_scalar("SELECT visible FROM calendar_feeds WHERE id = $1 FOR UPDATE")
            .bind(feed.id)
            .fetch_optional(&mut *tx)
            .await?;
    if shown != Some(true) {
        return Ok(Refreshed::Synced);
    }
    let refreshed = match outcome {
        Ok(found) => {
            if let Some((calendar, etag, last_modified)) = found {
                replace_rows(&mut tx, feed.account_id, feed.id, &calendar.occurrences).await?;
                sqlx::query(
                    "UPDATE calendar_feeds SET etag = $2, last_modified = $3, synced_at = $4 \
                     WHERE id = $1",
                )
                .bind(feed.id)
                .bind(etag)
                .bind(last_modified)
                .bind(now)
                .execute(&mut *tx)
                .await?;
            }
            sqlx::query(
                "UPDATE calendar_feeds SET checked_at = $2, failures = 0, error = NULL, \
                 updated_at = $2 WHERE id = $1",
            )
            .bind(feed.id)
            .bind(now)
            .execute(&mut *tx)
            .await?;
            Refreshed::Synced
        }
        Err(message) => {
            sqlx::query(
                "UPDATE calendar_feeds SET checked_at = $2, failures = failures + 1, error = $3, \
                 updated_at = $2 WHERE id = $1",
            )
            .bind(feed.id)
            .bind(now)
            .bind(&message)
            .execute(&mut *tx)
            .await?;
            Refreshed::Failed(message)
        }
    };
    tx.commit().await?;
    Ok(refreshed)
}

/// Queues a refresh of each shown feed checked more than 15 minutes ago,
/// or an hour once it has failed [`FAILURES_SHOWN`] times in a row. The
/// check time is set when it is queued, so a slow fetch is not queued twice.
pub(crate) async fn queue_due(pool: &PgPool) -> Result<(), Failure> {
    let now = time::now();
    let due: Vec<Uuid> = sqlx::query_scalar(
        "UPDATE calendar_feeds SET checked_at = $1 WHERE visible AND (checked_at IS NULL \
         OR checked_at < $1 - CASE WHEN failures >= $2 THEN interval '60 minutes' \
         ELSE interval '15 minutes' END) RETURNING id",
    )
    .bind(now)
    .bind(FAILURES_SHOWN)
    .fetch_all(pool)
    .await?;
    for id in due {
        queue::enqueue_now(pool, Job::new(jobs::FEED_SYNC, json!({ "feed_id": id }))).await?;
    }
    Ok(())
}

/// The job [`queue_due`] queues, with `feed_id` in `args`.
pub(crate) async fn perform(pool: &PgPool, args: &Value) -> Result<(), Failure> {
    let Some(id) = args["feed_id"]
        .as_str()
        .and_then(|s| Uuid::parse_str(s).ok())
    else {
        return Err(Failure::Fail("bad arguments".into()));
    };
    let mut conn = pool.acquire().await?;
    let Some(row) = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM calendar_feeds WHERE id = $1"
    ))
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    else {
        return Ok(());
    };
    let feed = Feed::from_row(&row)?;
    if !feed.visible {
        return Ok(());
    }
    let Some((_, ws)) = super::workspace(&mut conn, feed.account_id).await? else {
        return Ok(());
    };
    drop(conn);
    refresh(pool, &feed, ws.zone).await?;
    Ok(())
}

/// The Windows zone names Outlook and Exchange write as TZID, with the IANA
/// zone of each: CLDR's `windowsZones.xml`, territory "001".
#[rustfmt::skip]
const WINDOWS_ZONES: &[(&str, &str)] = &[
    ("Dateline Standard Time", "Etc/GMT+12"), ("UTC-11", "Etc/GMT+11"),
    ("Aleutian Standard Time", "America/Adak"), ("Hawaiian Standard Time", "Pacific/Honolulu"),
    ("Marquesas Standard Time", "Pacific/Marquesas"), ("Alaskan Standard Time", "America/Anchorage"),
    ("UTC-09", "Etc/GMT+9"), ("Pacific Standard Time (Mexico)", "America/Tijuana"),
    ("UTC-08", "Etc/GMT+8"), ("Pacific Standard Time", "America/Los_Angeles"),
    ("US Mountain Standard Time", "America/Phoenix"), ("Mountain Standard Time (Mexico)", "America/Mazatlan"),
    ("Mountain Standard Time", "America/Denver"), ("British Columbia Standard Time", "America/Vancouver"),
    ("Yukon Standard Time", "America/Whitehorse"), ("Alberta Standard Time", "America/Edmonton"),
    ("Central America Standard Time", "America/Guatemala"), ("Central Standard Time", "America/Chicago"),
    ("Easter Island Standard Time", "Pacific/Easter"), ("Central Standard Time (Mexico)", "America/Mexico_City"),
    ("Canada Central Standard Time", "America/Regina"), ("Manitoba Standard Time", "America/Winnipeg"),
    ("SA Pacific Standard Time", "America/Bogota"), ("Eastern Standard Time (Mexico)", "America/Cancun"),
    ("Eastern Standard Time", "America/New_York"), ("Haiti Standard Time", "America/Port-au-Prince"),
    ("Cuba Standard Time", "America/Havana"), ("US Eastern Standard Time", "America/Indianapolis"),
    ("Turks And Caicos Standard Time", "America/Grand_Turk"), ("Paraguay Standard Time", "America/Asuncion"),
    ("Atlantic Standard Time", "America/Halifax"), ("Venezuela Standard Time", "America/Caracas"),
    ("Central Brazilian Standard Time", "America/Cuiaba"), ("SA Western Standard Time", "America/La_Paz"),
    ("Pacific SA Standard Time", "America/Santiago"), ("Newfoundland Standard Time", "America/St_Johns"),
    ("Tocantins Standard Time", "America/Araguaina"), ("E. South America Standard Time", "America/Sao_Paulo"),
    ("SA Eastern Standard Time", "America/Cayenne"), ("Argentina Standard Time", "America/Buenos_Aires"),
    ("Greenland Standard Time", "America/Godthab"), ("Montevideo Standard Time", "America/Montevideo"),
    ("Magallanes Standard Time", "America/Punta_Arenas"), ("Saint Pierre Standard Time", "America/Miquelon"),
    ("Bahia Standard Time", "America/Bahia"), ("UTC-02", "Etc/GMT+2"),
    ("Azores Standard Time", "Atlantic/Azores"), ("Cape Verde Standard Time", "Atlantic/Cape_Verde"),
    ("UTC", "Etc/UTC"), ("GMT Standard Time", "Europe/London"),
    ("Greenwich Standard Time", "Atlantic/Reykjavik"), ("Sao Tome Standard Time", "Africa/Sao_Tome"),
    ("Morocco Standard Time", "Africa/Casablanca"), ("W. Europe Standard Time", "Europe/Berlin"),
    ("Central Europe Standard Time", "Europe/Budapest"), ("Romance Standard Time", "Europe/Paris"),
    ("Central European Standard Time", "Europe/Warsaw"), ("W. Central Africa Standard Time", "Africa/Lagos"),
    ("Jordan Standard Time", "Asia/Amman"), ("GTB Standard Time", "Europe/Bucharest"),
    ("Middle East Standard Time", "Asia/Beirut"), ("Egypt Standard Time", "Africa/Cairo"),
    ("E. Europe Standard Time", "Europe/Chisinau"), ("Syria Standard Time", "Asia/Damascus"),
    ("West Bank Standard Time", "Asia/Hebron"), ("South Africa Standard Time", "Africa/Johannesburg"),
    ("FLE Standard Time", "Europe/Kiev"), ("Israel Standard Time", "Asia/Jerusalem"),
    ("South Sudan Standard Time", "Africa/Juba"), ("Kaliningrad Standard Time", "Europe/Kaliningrad"),
    ("Sudan Standard Time", "Africa/Khartoum"), ("Libya Standard Time", "Africa/Tripoli"),
    ("Namibia Standard Time", "Africa/Windhoek"), ("Arabic Standard Time", "Asia/Baghdad"),
    ("Turkey Standard Time", "Europe/Istanbul"), ("Arab Standard Time", "Asia/Riyadh"),
    ("Belarus Standard Time", "Europe/Minsk"), ("Russian Standard Time", "Europe/Moscow"),
    ("E. Africa Standard Time", "Africa/Nairobi"), ("Iran Standard Time", "Asia/Tehran"),
    ("Arabian Standard Time", "Asia/Dubai"), ("Astrakhan Standard Time", "Europe/Astrakhan"),
    ("Azerbaijan Standard Time", "Asia/Baku"), ("Russia Time Zone 3", "Europe/Samara"),
    ("Mauritius Standard Time", "Indian/Mauritius"), ("Saratov Standard Time", "Europe/Saratov"),
    ("Georgian Standard Time", "Asia/Tbilisi"), ("Volgograd Standard Time", "Europe/Volgograd"),
    ("Caucasus Standard Time", "Asia/Yerevan"), ("Afghanistan Standard Time", "Asia/Kabul"),
    ("West Asia Standard Time", "Asia/Tashkent"), ("Ekaterinburg Standard Time", "Asia/Yekaterinburg"),
    ("Pakistan Standard Time", "Asia/Karachi"), ("Qyzylorda Standard Time", "Asia/Qyzylorda"),
    ("India Standard Time", "Asia/Calcutta"), ("Sri Lanka Standard Time", "Asia/Colombo"),
    ("Nepal Standard Time", "Asia/Katmandu"), ("Central Asia Standard Time", "Asia/Bishkek"),
    ("Bangladesh Standard Time", "Asia/Dhaka"), ("Omsk Standard Time", "Asia/Omsk"),
    ("Myanmar Standard Time", "Asia/Rangoon"), ("SE Asia Standard Time", "Asia/Bangkok"),
    ("Altai Standard Time", "Asia/Barnaul"), ("W. Mongolia Standard Time", "Asia/Hovd"),
    ("North Asia Standard Time", "Asia/Krasnoyarsk"), ("N. Central Asia Standard Time", "Asia/Novosibirsk"),
    ("Tomsk Standard Time", "Asia/Tomsk"), ("China Standard Time", "Asia/Shanghai"),
    ("North Asia East Standard Time", "Asia/Irkutsk"), ("Singapore Standard Time", "Asia/Singapore"),
    ("W. Australia Standard Time", "Australia/Perth"), ("Taipei Standard Time", "Asia/Taipei"),
    ("Ulaanbaatar Standard Time", "Asia/Ulaanbaatar"), ("Aus Central W. Standard Time", "Australia/Eucla"),
    ("Transbaikal Standard Time", "Asia/Chita"), ("Tokyo Standard Time", "Asia/Tokyo"),
    ("North Korea Standard Time", "Asia/Pyongyang"), ("Korea Standard Time", "Asia/Seoul"),
    ("Yakutsk Standard Time", "Asia/Yakutsk"), ("Cen. Australia Standard Time", "Australia/Adelaide"),
    ("AUS Central Standard Time", "Australia/Darwin"), ("E. Australia Standard Time", "Australia/Brisbane"),
    ("AUS Eastern Standard Time", "Australia/Sydney"), ("West Pacific Standard Time", "Pacific/Port_Moresby"),
    ("Tasmania Standard Time", "Australia/Hobart"), ("Vladivostok Standard Time", "Asia/Vladivostok"),
    ("Lord Howe Standard Time", "Australia/Lord_Howe"), ("Bougainville Standard Time", "Pacific/Bougainville"),
    ("Russia Time Zone 10", "Asia/Srednekolymsk"), ("Magadan Standard Time", "Asia/Magadan"),
    ("Norfolk Standard Time", "Pacific/Norfolk"), ("Sakhalin Standard Time", "Asia/Sakhalin"),
    ("Central Pacific Standard Time", "Pacific/Guadalcanal"), ("Russia Time Zone 11", "Asia/Kamchatka"),
    ("New Zealand Standard Time", "Pacific/Auckland"), ("UTC+12", "Etc/GMT-12"),
    ("Fiji Standard Time", "Pacific/Fiji"), ("Chatham Islands Standard Time", "Pacific/Chatham"),
    ("UTC+13", "Etc/GMT-13"), ("Tonga Standard Time", "Pacific/Tongatapu"),
    ("Samoa Standard Time", "Pacific/Apia"), ("Line Islands Standard Time", "Pacific/Kiritimati"),
];

#[cfg(test)]
mod tests {
    use super::*;

    const SYDNEY: Tz = chrono_tz::Australia::Sydney;

    fn at(text: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M").unwrap()
    }

    /// 2026-12-01 to 2027-06-01, UTC.
    fn window() -> (NaiveDateTime, NaiveDateTime) {
        (at("2026-12-01T00:00"), at("2027-06-01T00:00"))
    }

    /// Title, start and end in UTC, and whether it is all day.
    fn seen(text: &str) -> Vec<(String, String, String, bool)> {
        let calendar = parse(text, window(), SYDNEY).unwrap();
        let show = |t: NaiveDateTime| t.format("%Y-%m-%dT%H:%M").to_string();
        calendar
            .occurrences
            .iter()
            .map(|o| {
                (
                    o.title.clone(),
                    show(o.starts_at),
                    show(o.ends_at),
                    o.all_day,
                )
            })
            .collect()
    }

    /// Title, start, end and all day of one occurrence.
    type Row = (String, String, String, bool);

    fn row(title: &str, starts: &str, ends: &str, all_day: bool) -> Row {
        (title.into(), starts.into(), ends.into(), all_day)
    }

    /// What the app's .ics export and a saved view's feed write reads back
    /// the same here, escaped and folded text included.
    #[test]
    fn exported_calendars_read_back() {
        use aquamarine_core::ics;
        let event = |uid: &str, summary: &str, when: ics::When| ics::Event {
            uid: uid.into(),
            summary: summary.into(),
            when,
            description: Some("Bring the forms;\nand a pen, please".into()),
            location: Some("Room 2".into()),
            url: Some("https://meet.example/abc".into()),
            stamp: at("2026-12-01T09:00"),
        };
        let day = |d: &str| chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").unwrap();
        // Over 75 octets, so the writer folds it.
        let long =
            "Write the opening talk for the hackathon and send the run of show to every volunteer";
        let doc = ics::write(
            "Hack week",
            &[
                event(
                    "task-1@host",
                    long,
                    ics::When::Utc(at("2026-12-21T22:00"), at("2026-12-21T22:30")),
                ),
                event(
                    "event-2@host",
                    "Holiday, home",
                    ics::When::Days(day("2026-12-24"), day("2026-12-25")),
                ),
            ],
        );
        let calendar = parse(&doc, window(), SYDNEY).unwrap();
        assert_eq!(calendar.name.as_deref(), Some("Hack week"));
        assert_eq!(
            seen(&doc),
            vec![
                row(long, "2026-12-21T22:00", "2026-12-21T22:30", false),
                row(
                    "Holiday, home",
                    "2026-12-23T13:00",
                    "2026-12-25T13:00",
                    true
                ),
            ]
        );
        let first = &calendar.occurrences[0];
        assert_eq!(
            first.description.as_deref(),
            Some("Bring the forms;\nand a pen, please")
        );
        assert_eq!(first.location.as_deref(), Some("Room 2"));
    }

    #[test]
    fn feeds_from_each_kind_of_calendar_give_their_occurrences_in_utc() {
        let cases: &[(&str, &str, Vec<Row>)] = &[
            (
                // A weekly rule with UNTIL in UTC and one date skipped.
                "google",
                include_str!("../../tests/fixtures/ics/google.ics"),
                vec![
                    row("Standup", "2026-12-13T22:00", "2026-12-13T22:30", false),
                    row("Standup", "2026-12-27T22:00", "2026-12-27T22:30", false),
                ],
            ),
            (
                // Windows zone names, an UNTIL without a zone, and a zone
                // name nobody knows (read as the workspace's).
                "outlook",
                include_str!("../../tests/fixtures/ics/outlook.ics"),
                vec![
                    row("Tutorial", "2027-01-05T03:00", "2027-01-05T04:00", false),
                    row("Tutorial", "2027-01-12T03:00", "2027-01-12T04:00", false),
                    row("Tutorial", "2027-01-19T03:00", "2027-01-19T04:00", false),
                    row(
                        "Review in Berlin",
                        "2027-02-10T09:00",
                        "2027-02-10T10:00",
                        false,
                    ),
                    row(
                        "Unknown zone",
                        "2027-02-10T23:00",
                        "2027-02-11T00:00",
                        false,
                    ),
                ],
            ),
            (
                // Folded lines, DURATION and COUNT.
                "apple",
                include_str!("../../tests/fixtures/ics/apple.ics"),
                vec![
                    row(
                        "Morning walk with the dog",
                        "2027-03-01T14:00",
                        "2027-03-01T15:30",
                        false,
                    ),
                    row(
                        "Morning walk with the dog",
                        "2027-03-02T14:00",
                        "2027-03-02T15:30",
                        false,
                    ),
                    row(
                        "Morning walk with the dog",
                        "2027-03-03T14:00",
                        "2027-03-03T15:30",
                        false,
                    ),
                ],
            ),
            (
                // All-day dates at the workspace's midnight, a yearly rule
                // with a date UNTIL, no DTEND, and a day before the window.
                "holidays",
                include_str!("../../tests/fixtures/ics/holidays.ics"),
                vec![
                    row(
                        "Christmas Day",
                        "2026-12-24T13:00",
                        "2026-12-25T13:00",
                        true,
                    ),
                    row("Boxing Day", "2026-12-25T13:00", "2026-12-26T13:00", true),
                ],
            ),
            (
                // RECURRENCE-ID: one occurrence moved, one cancelled.
                "moved",
                include_str!("../../tests/fixtures/ics/moved.ics"),
                vec![
                    row("Sync call", "2027-01-04T10:00", "2027-01-04T11:00", false),
                    row(
                        "Sync call (moved)",
                        "2027-01-12T15:00",
                        "2027-01-12T16:00",
                        false,
                    ),
                ],
            ),
            (
                "all day across days",
                include_str!("../../tests/fixtures/ics/multiday.ics"),
                vec![row(
                    "Conference",
                    "2027-01-31T13:00",
                    "2027-02-03T13:00",
                    true,
                )],
            ),
            (
                "floating time",
                include_str!("../../tests/fixtures/ics/floating.ics"),
                vec![row("Gym", "2027-02-28T21:00", "2027-02-28T22:00", false)],
            ),
            (
                "empty",
                include_str!("../../tests/fixtures/ics/empty.ics"),
                vec![],
            ),
        ];
        for (name, text, expected) in cases {
            assert_eq!(&seen(text), expected, "{name}");
        }
    }

    #[test]
    fn a_daily_rule_from_years_ago_fills_the_whole_window() {
        let seen = seen(include_str!("../../tests/fixtures/ics/old_daily.ics"));
        // 7:00 in Sydney, from 2 December (1 December's ends before the
        // window) to 1 June; the clocks go back on 4 April.
        assert_eq!(seen.len(), 182);
        assert_eq!(
            seen[0],
            row("Pills", "2026-12-01T20:00", "2026-12-01T20:15", false)
        );
        assert_eq!(
            seen[181],
            row("Pills", "2027-05-31T21:00", "2027-05-31T21:15", false)
        );
    }

    #[test]
    fn a_file_of_many_events_repeating_every_minute_is_worked_out_only_so_far() {
        let mut text = String::from("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n");
        let long = "a".repeat(DESCRIPTION_LIMIT * 2);
        for i in 0..30 {
            let description = if i == 0 { long.as_str() } else { "short" };
            text.push_str(&format!(
                "BEGIN:VEVENT\r\nUID:spam-{i}\r\nDTSTART:20261201T000000Z\r\nDTEND:20261201T000100Z\r\n\
                 RRULE:FREQ=MINUTELY\r\nSUMMARY:Spam\r\nDESCRIPTION:{description}\r\nEND:VEVENT\r\n"
            ));
        }
        // After the budget is spent: left out, though it starts first.
        text.push_str(
            "BEGIN:VEVENT\r\nUID:late\r\nDTSTART:20261130T235000Z\r\nDTEND:20261201T000500Z\r\n\
             SUMMARY:Late\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
        );
        let calendar = parse(&text, window(), SYDNEY).unwrap();
        assert_eq!(calendar.occurrences.len(), MAX_OCCURRENCES);
        assert!(calendar.occurrences.iter().all(|o| o.title == "Spam"));
        let longest = calendar
            .occurrences
            .iter()
            .filter_map(|o| o.description.as_ref())
            .map(|d| d.chars().count())
            .max();
        assert_eq!(longest, Some(DESCRIPTION_LIMIT));
    }

    #[test]
    fn text_fields_are_unescaped_and_the_conference_link_kept() {
        let calendar = parse(
            include_str!("../../tests/fixtures/ics/google.ics"),
            window(),
            SYDNEY,
        )
        .unwrap();
        assert_eq!(calendar.name.as_deref(), Some("Team rota"));
        let first = &calendar.occurrences[0];
        assert_eq!(
            first.description.as_deref(),
            Some("Bring one update, one blocker.\nKeep it short.")
        );
        assert_eq!(first.location.as_deref(), Some("Room 4; level 2"));
        assert_eq!(
            first.meeting_url.as_deref(),
            Some("https://meet.google.com/abc-defg-hij")
        );
        // The same occurrence keeps its key, and so its row, across fetches.
        let again = parse(
            include_str!("../../tests/fixtures/ics/google.ics"),
            window(),
            SYDNEY,
        )
        .unwrap();
        assert_eq!(
            row_id(Uuid::nil(), &first.key),
            row_id(Uuid::nil(), &again.occurrences[0].key)
        );
        assert_ne!(
            row_id(Uuid::nil(), &calendar.occurrences[0].key),
            row_id(Uuid::nil(), &calendar.occurrences[1].key)
        );
    }

    #[test]
    fn what_is_not_a_calendar_file_is_refused() {
        for text in [
            include_str!("../../tests/fixtures/ics/login_page.html"),
            "",
            "BEGIN:VEVENT\nEND:VEVENT\n",
        ] {
            assert_eq!(parse(text, window(), SYDNEY).unwrap_err(), NOT_A_CALENDAR);
        }
        assert_eq!(
            parse(
                include_str!("../../tests/fixtures/ics/empty.ics"),
                window(),
                SYDNEY
            )
            .unwrap()
            .name
            .as_deref(),
            Some("Nothing yet")
        );
    }

    #[test]
    fn every_windows_zone_names_a_known_zone() {
        for (windows, iana) in WINDOWS_ZONES {
            assert!(iana.parse::<Tz>().is_ok(), "{windows} → {iana}");
        }
    }

    #[test]
    fn webcal_links_become_https_and_other_schemes_are_refused() {
        let cases = [
            (
                "webcal://p01-calendars.icloud.com/x.ics",
                Some("https://p01-calendars.icloud.com/x.ics"),
            ),
            ("  WEBCALS://example.com/a  ", Some("https://example.com/a")),
            (
                "https://example.com/a.ics",
                Some("https://example.com/a.ics"),
            ),
            ("ftp://example.com/a.ics", None),
            ("example.com/a.ics", None),
        ];
        for (text, expected) in cases {
            assert_eq!(normalize_url(text).as_deref(), expected, "{text}");
        }
    }
}
