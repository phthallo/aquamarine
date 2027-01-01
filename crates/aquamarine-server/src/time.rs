//! Times as Rails renders them in JSON: milliseconds, in the workspace's
//! zone (`Current.account=` sets `Time.zone`), "Z" only when that zone is
//! UTC itself.
use chrono::offset::LocalResult;
use chrono::{NaiveDate, NaiveDateTime, NaiveTime, TimeDelta, TimeZone, Timelike};
use chrono_tz::{OffsetName, Tz};
use serde_json::Value;

use crate::{preferences, zones};

/// The zone a `timezone` preference names; UTC for one chrono-tz lacks.
pub fn zone(name: &str) -> Tz {
    zones::iana(name).parse().unwrap_or(Tz::UTC)
}

/// The zone of a workspace's preferences.
pub fn zone_of(preferences: &Value) -> Tz {
    zone(
        preferences::get(preferences, "timezone")
            .as_str()
            .unwrap_or("UTC"),
    )
}

/// A `timestamp without time zone` column, which Rails writes in UTC.
pub fn json(at: NaiveDateTime, zone: Tz) -> String {
    let local = zone.from_utc_datetime(&at);
    let base = local.format("%Y-%m-%dT%H:%M:%S%.3f");
    match local.offset().abbreviation() {
        Some("UTC" | "UCT") => format!("{base}Z"),
        _ => format!("{base}{}", local.format("%:z")),
    }
}

/// A UTC time as ISO 8601 text, to the second. The seal of a workflow key copy
/// holds this text, so its form must stay.
pub(crate) fn utc_text(at: NaiveDateTime) -> String {
    at.format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// A UTC time as ISO 8601 text, to the microsecond, as Postgres keeps it.
pub(crate) fn utc_micros_text(at: NaiveDateTime) -> String {
    at.format("%Y-%m-%dT%H:%M:%S%.6fZ").to_string()
}

/// A UTC time in microseconds, as Postgres keeps it.
pub(crate) fn micros(at: NaiveDateTime) -> i64 {
    at.and_utc().timestamp_micros()
}

/// A length in microseconds.
pub(crate) fn micros_of(length: TimeDelta) -> i64 {
    length.num_microseconds().unwrap_or(i64::MAX)
}

/// The current time as Rails stores it: UTC, to the microsecond.
pub fn now() -> NaiveDateTime {
    let now = chrono::Utc::now().naive_utc();
    now.with_nanosecond(now.nanosecond() / 1000 * 1000)
        .unwrap_or(now)
}

/// Today's date in `zone`.
pub fn today(zone: Tz) -> NaiveDate {
    zone.from_utc_datetime(&chrono::Utc::now().naive_utc())
        .date_naive()
}

/// A local time in `zone` as UTC. A time skipped by a clock change moves
/// an hour on, as ActiveSupport does.
pub fn local(zone: Tz, at: NaiveDateTime) -> NaiveDateTime {
    match zone.from_local_datetime(&at) {
        LocalResult::Single(t) | LocalResult::Ambiguous(t, _) => t.naive_utc(),
        LocalResult::None => zone
            .from_local_datetime(&(at + TimeDelta::hours(1)))
            .earliest()
            .map_or(at, |t| t.naive_utc()),
    }
}

/// A UTC time as the clock and calendar of `zone` show it.
pub fn wall(at: NaiveDateTime, zone: Tz) -> NaiveDateTime {
    zone.from_utc_datetime(&at).naive_local()
}

/// The local date of a UTC time in `zone`.
pub fn date_in(at: NaiveDateTime, zone: Tz) -> NaiveDate {
    zone.from_utc_datetime(&at).date_naive()
}

/// A date at the start of `text`: `YYYY-M-D`, as `Date.parse` reads the
/// forms clients send. `None` for anything else.
pub fn parse_date(text: &str) -> Option<NaiveDate> {
    let (date, _) = split_date(text.trim())?;
    Some(date)
}

fn split_date(text: &str) -> Option<(NaiveDate, &str)> {
    let mut parts = text.splitn(3, '-');
    let year = parts.next()?;
    let month = parts.next()?;
    let rest = parts.next()?;
    let day_len = rest.bytes().take_while(u8::is_ascii_digit).count();
    let (day, tail) = rest.split_at(day_len);
    let digits = |s: &str, min: usize, max: usize| {
        (min..=max).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit())
    };
    if !digits(year, 4, 4) || !digits(month, 1, 2) || !digits(day, 1, 2) {
        return None;
    }
    let date = NaiveDate::from_ymd_opt(year.parse().ok()?, month.parse().ok()?, day.parse().ok()?)?;
    Some((date, tail))
}

/// A time a client sent, as `String#in_time_zone` reads it: an ISO 8601
/// date and time with an optional offset, a time without one being local
/// to `zone`, a bare date being its local midnight. `None` for anything
/// else.
pub fn parse_time(text: &str, zone: Tz) -> Option<NaiveDateTime> {
    let (date, tail) = split_date(text.trim())?;
    if tail.is_empty() {
        return Some(local(zone, date.and_hms_opt(0, 0, 0)?));
    }
    let tail = tail.strip_prefix(['T', 't', ' '])?;
    let clock_len = tail
        .find(|c: char| !(c.is_ascii_digit() || c == ':' || c == '.'))
        .unwrap_or(tail.len());
    let (clock, offset) = tail.split_at(clock_len);
    let time = ["%H:%M:%S%.f", "%H:%M"]
        .iter()
        .find_map(|f| NaiveTime::parse_from_str(clock, f).ok())?;
    let at = date.and_time(time);
    let offset = offset.trim();
    if offset.is_empty() {
        return Some(local(zone, at));
    }
    if offset.eq_ignore_ascii_case("z") || offset.eq_ignore_ascii_case("utc") {
        return Some(at);
    }
    let sign = match offset.as_bytes()[0] {
        b'+' => 1,
        b'-' => -1,
        _ => return None,
    };
    let digits: String = offset[1..].chars().filter(|c| *c != ':').collect();
    if !(digits.len() == 2 || digits.len() == 4) || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let hours: i64 = digits[..2].parse().ok()?;
    let minutes: i64 = digits.get(2..4).map_or(Ok(0), str::parse).ok()?;
    Some(at - TimeDelta::minutes(sign * (hours * 60 + minutes)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn client_times_are_read_in_the_workspace_zone_unless_they_carry_an_offset() {
        let berlin = zone("Europe/Berlin");
        let utc = |s: &str| NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S").unwrap();
        assert_eq!(
            parse_time("2026-11-05T10:00:00Z", berlin),
            Some(utc("2026-11-05 10:00:00"))
        );
        assert_eq!(
            parse_time("2026-11-05T10:00:00+05:30", berlin),
            Some(utc("2026-11-05 04:30:00"))
        );
        assert_eq!(
            parse_time("2026-11-05T10:00-08", berlin),
            Some(utc("2026-11-05 18:00:00"))
        );
        assert_eq!(parse_time("2026-11-05T10:00+5", berlin), None);
        assert_eq!(
            parse_time("2026-11-05 10:00", berlin),
            Some(utc("2026-11-05 09:00:00"))
        );
        assert_eq!(
            parse_time("2026-11-05", berlin),
            Some(utc("2026-11-04 23:00:00"))
        );
        assert_eq!(parse_time("nope", berlin), None);
        assert_eq!(parse_time("2026-02-30T10:00:00Z", berlin), None);
        assert_eq!(parse_date("2026-1-5"), NaiveDate::from_ymd_opt(2026, 1, 5));
        assert_eq!(parse_date("garbage"), None);
    }

    #[test]
    fn utc_is_z_and_other_zones_carry_their_offset() {
        let at =
            NaiveDateTime::parse_from_str("2026-01-12 09:11:55.045912", "%Y-%m-%d %H:%M:%S%.f")
                .unwrap();
        assert_eq!(json(at, zone("UTC")), "2026-01-12T09:11:55.045Z");
        assert_eq!(json(at, zone("Etc/UTC")), "2026-01-12T09:11:55.045Z");
        // London is at +00:00 in January but is not UTC, so Rails writes the offset.
        assert_eq!(json(at, zone("London")), "2026-01-12T09:11:55.045+00:00");
        assert_eq!(
            json(at, zone("Europe/Berlin")),
            "2026-01-12T10:11:55.045+01:00"
        );
        assert_eq!(json(at, zone("Kathmandu")), "2026-01-12T14:56:55.045+05:45");
    }
}
