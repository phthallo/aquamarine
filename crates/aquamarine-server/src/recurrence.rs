//! Repeating calendar events on the server: the rules themselves are
//! `aquamarine_core::recurrence`; this places their days in an event's
//! zone. Occurrences keep the event's wall clock in that zone, so a 10:00
//! class stays at 10:00 across a clock change.
use chrono::{Days, NaiveDate, NaiveDateTime, NaiveTime, TimeDelta, TimeZone};
use chrono_tz::Tz;
use serde_json::{Value, json};

pub(crate) use aquamarine_core::recurrence::{Rule, excluded};

use crate::time;

/// The most occurrences one event gives one request.
const MAX_OCCURRENCES: usize = 1000;

/// The zone an event repeats in: its own, or `fallback` for an event that
/// has none (one from a connected calendar).
pub(crate) fn zone(timezone: Option<&str>, fallback: Tz) -> Tz {
    timezone.and_then(|z| z.parse().ok()).unwrap_or(fallback)
}

/// The first and last day of an all-day event in its own `zone`. An end on
/// or before the start's day counts as that day, for events saved before the
/// end was exclusive. `allDayDays` in clients/app/src/zone.ts is the same.
pub(crate) fn all_day_days(
    (starts, ends): (NaiveDateTime, NaiveDateTime),
    zone: Tz,
) -> (NaiveDate, NaiveDate) {
    let first = time::date_in(starts, zone);
    let last = time::date_in(ends - TimeDelta::microseconds(1), zone);
    (first, last.max(first))
}

/// The end of an all-day event moved to start on `day`, which keeps its
/// number of days: the midnight after its last.
pub(crate) fn all_day_end(
    times: (NaiveDateTime, NaiveDateTime),
    day: NaiveDate,
    zone: Tz,
) -> NaiveDateTime {
    let (first, last) = all_day_days(times, zone);
    let after = day + (last - first) + TimeDelta::days(1);
    time::local(zone, after.and_time(NaiveTime::MIN))
}

/// The day an event starts on: an all-day one's first day in its own zone,
/// any other's in `home`.
pub(crate) fn first_day(
    starts: NaiveDateTime,
    all_day: bool,
    timezone: Option<&str>,
    home: Tz,
) -> NaiveDate {
    time::date_in(starts, if all_day { zone(timezone, home) } else { home })
}

/// Gives an all-day event, as the API answers it, its first day and the day
/// after its last in place of the times, which are on other days in another
/// zone.
pub(crate) fn name_days(event: &mut Value, home: Tz) {
    if event["all_day"] != json!(true) {
        return;
    }
    let own = zone(event["timezone"].as_str(), home);
    for (starts, ends) in [
        ("starts_at", "ends_at"),
        ("series_starts_at", "series_ends_at"),
    ] {
        let at = |key: &str| time::parse_time(event[key].as_str()?, own);
        if let Some(times) = at(starts).zip(at(ends)) {
            let (first, last) = all_day_days(times, own);
            event[starts] = json!(first.to_string());
            event[ends] = json!((last + Days::new(1)).to_string());
        }
    }
}

/// A part of the calendar, `from..to`, shown in `zone`. `home` is the
/// workspace's zone, which an all-day event without its own is in.
#[derive(Clone, Copy)]
pub(crate) struct Span {
    pub(crate) from: NaiveDateTime,
    pub(crate) to: NaiveDateTime,
    pub(crate) zone: Tz,
    pub(crate) home: Tz,
}

impl Span {
    /// The times to read events between before [`Span::holds`] picks them:
    /// a date's midnights in two zones are up to 26 hours apart.
    pub(crate) fn reach(&self) -> (NaiveDateTime, NaiveDateTime) {
        (self.from - TimeDelta::days(2), self.to + TimeDelta::days(2))
    }

    /// Whether an event is on this part: a timed one that overlaps it, and
    /// an all-day one whose own days are among its days, whatever the zone.
    pub(crate) fn holds(
        &self,
        (starts, ends): (NaiveDateTime, NaiveDateTime),
        all_day: bool,
        timezone: Option<&str>,
    ) -> bool {
        if !all_day {
            return starts < self.to && ends > self.from;
        }
        let (first, last) = all_day_days((starts, ends), zone(timezone, self.home));
        first <= time::date_in(self.to - TimeDelta::microseconds(1), self.zone)
            && last >= time::date_in(self.from, self.zone)
    }
}

/// The occurrences of an event from `starts` to `ends` that overlap
/// `from..to`, earliest first: those of its rule less the excluded dates,
/// or the event itself when it has no rule this calendar draws. `zone` is
/// the event's own. Those of an all-day event are whole days, also where
/// the clocks skip midnight.
pub(crate) fn occurrences(
    recurrence: Option<&str>,
    excluded_dates: &str,
    (starts, ends): (NaiveDateTime, NaiveDateTime),
    all_day: bool,
    (from, to): (NaiveDateTime, NaiveDateTime),
    zone: Tz,
) -> Vec<(NaiveDateTime, NaiveDateTime)> {
    let Some(rule) = recurrence.and_then(Rule::parse) else {
        return if starts < to && ends > from {
            vec![(starts, ends)]
        } else {
            Vec::new()
        };
    };
    let skipped = excluded(excluded_dates);
    let first = zone.from_utc_datetime(&starts).naive_local();
    let length = zone.from_utc_datetime(&ends).naive_local() - first;
    // An occurrence that started before the range can still reach into it.
    let reach = Days::new(u64::try_from(length.num_days()).unwrap_or(0) + 1);
    let near = time::date_in(from, zone) - reach;
    let last = time::date_in(to, zone) + Days::new(1);
    let mut out = Vec::new();
    for date in rule.dates(first.date(), near, last) {
        if skipped.contains(&date) {
            continue;
        }
        let (start, end) = if all_day {
            (
                time::local(zone, date.and_time(NaiveTime::MIN)),
                all_day_end((starts, ends), date, zone),
            )
        } else {
            let start = time::local(zone, date.and_time(first.time()));
            // A start that a clock change skips is moved on, and the end with it.
            let end = time::local(zone, time::wall(start, zone) + length);
            (start, end)
        };
        if start < to && end > from {
            out.push((start, end));
            if out.len() >= MAX_OCCURRENCES {
                break;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn date(y: i32, m: u32, d: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, d).expect("a date")
    }

    fn at(y: i32, m: u32, d: u32, h: u32, min: u32) -> NaiveDateTime {
        date(y, m, d).and_hms_opt(h, min, 0).expect("a time")
    }

    /// The local start of each occurrence in `zone` between two local days.
    fn starts(
        rule: &str,
        excluded: &str,
        first: (NaiveDateTime, NaiveDateTime),
        range: (NaiveDate, NaiveDate),
        zone: Tz,
    ) -> Vec<String> {
        let utc = |local: NaiveDateTime| time::local(zone, local);
        let from = utc(range.0.and_hms_opt(0, 0, 0).expect("midnight"));
        let to = utc(range.1.and_hms_opt(0, 0, 0).expect("midnight"));
        occurrences(
            Some(rule),
            excluded,
            (utc(first.0), utc(first.1)),
            false,
            (from, to),
            zone,
        )
        .into_iter()
        .map(|(start, _)| {
            zone.from_utc_datetime(&start)
                .format("%m-%d %H:%M")
                .to_string()
        })
        .collect()
    }

    #[test]
    fn a_class_on_two_weekdays_keeps_its_clock_time_across_a_clock_change() {
        let zone: Tz = "Australia/Sydney".parse().expect("a zone");
        // Monday 28 September 2026; clocks go forward on 4 October.
        let first = (at(2026, 9, 28, 10, 0), at(2026, 9, 28, 11, 30));
        assert_eq!(
            starts(
                "FREQ=WEEKLY;BYDAY=MO,WE",
                "",
                first,
                (date(2026, 9, 28), date(2026, 10, 12)),
                zone
            ),
            ["09-28 10:00", "09-30 10:00", "10-05 10:00", "10-07 10:00"]
        );
    }

    /// `clients/app/test/recurrence.test.ts` has the same meetings.
    #[test]
    fn a_meeting_in_an_hour_the_clocks_skip_or_repeat_ends_after_it_starts() {
        let zone: Tz = "Australia/Sydney".parse().expect("a zone");
        let sundays = |first: NaiveDate, range: (NaiveDateTime, NaiveDateTime)| {
            let utc = |h, m| time::local(zone, first.and_hms_opt(h, m, 0).expect("a time"));
            let event = (utc(2, 30), utc(3, 0));
            occurrences(Some("weekly"), "", event, false, range, zone)
        };
        // The clocks go from 02:00 to 03:00 on 4 October.
        assert_eq!(
            sundays(
                date(2026, 9, 27),
                (at(2026, 9, 26, 0, 0), at(2026, 10, 12, 0, 0))
            ),
            [
                (at(2026, 9, 26, 16, 30), at(2026, 9, 26, 17, 0)),
                (at(2026, 10, 3, 16, 30), at(2026, 10, 3, 17, 0)),
                (at(2026, 10, 10, 15, 30), at(2026, 10, 10, 16, 0)),
            ]
        );
        // They go from 03:00 back to 02:00 on 5 April.
        assert_eq!(
            sundays(
                date(2026, 3, 29),
                (at(2026, 4, 4, 0, 0), at(2026, 4, 12, 0, 0))
            ),
            [
                (at(2026, 4, 4, 15, 30), at(2026, 4, 4, 17, 0)),
                (at(2026, 4, 11, 16, 30), at(2026, 4, 11, 17, 0)),
            ]
        );
    }

    #[test]
    fn occurrences_follow_the_interval_the_end_and_the_skipped_dates() {
        let utc = Tz::UTC;
        let first = (at(2026, 1, 6, 9, 0), at(2026, 1, 6, 10, 0));
        let year = (date(2026, 1, 1), date(2027, 1, 1));
        let cases: [(&str, &str, &[&str]); 7] = [
            (
                "FREQ=WEEKLY;INTERVAL=2;UNTIL=20260217",
                "",
                &["01-06 09:00", "01-20 09:00", "02-03 09:00", "02-17 09:00"],
            ),
            (
                "FREQ=WEEKLY;COUNT=4",
                "2026-01-13",
                &["01-06 09:00", "01-20 09:00", "01-27 09:00"],
            ),
            (
                "FREQ=DAILY;INTERVAL=3;COUNT=3",
                "",
                &["01-06 09:00", "01-09 09:00", "01-12 09:00"],
            ),
            // The first week has only the days from the start on.
            (
                "FREQ=WEEKLY;BYDAY=MO,TH;COUNT=3",
                "",
                &["01-08 09:00", "01-12 09:00", "01-15 09:00"],
            ),
            (
                "FREQ=MONTHLY;INTERVAL=5",
                "",
                &["01-06 09:00", "06-06 09:00", "11-06 09:00"],
            ),
            ("FREQ=YEARLY", "", &["01-06 09:00"]),
            ("FREQ=DAILY;UNTIL=20260107", "2026-01-06,2026-01-07", &[]),
        ];
        for (rule, excluded, expected) in cases {
            assert_eq!(starts(rule, excluded, first, year, utc), expected, "{rule}");
        }
    }

    #[test]
    fn a_far_range_and_short_months_are_reached_without_drift() {
        let utc = Tz::UTC;
        let month_end = (at(2026, 1, 31, 18, 0), at(2026, 1, 31, 19, 0));
        assert_eq!(
            starts(
                "monthly",
                "",
                month_end,
                (date(2026, 2, 1), date(2026, 4, 1)),
                utc
            ),
            ["02-28 18:00", "03-31 18:00"]
        );
        let leap_day = (at(2024, 2, 29, 0, 0), at(2024, 3, 1, 0, 0));
        assert_eq!(
            starts(
                "yearly",
                "",
                leap_day,
                (date(2026, 2, 1), date(2026, 3, 2)),
                utc
            ),
            ["02-28 00:00"]
        );
        let old = (at(2001, 1, 1, 7, 0), at(2001, 1, 1, 7, 30));
        assert_eq!(
            starts(
                "FREQ=DAILY;INTERVAL=2",
                "",
                old,
                (date(2026, 12, 6), date(2026, 12, 9)),
                utc
            ),
            ["12-06 07:00", "12-08 07:00"]
        );
        // An overnight occurrence that began before the range still shows.
        let night = (at(2026, 1, 5, 23, 0), at(2026, 1, 6, 1, 0));
        assert_eq!(
            starts(
                "daily",
                "",
                night,
                (date(2026, 3, 1), date(2026, 3, 2)),
                utc
            ),
            ["02-28 23:00", "03-01 23:00"]
        );
    }

    #[test]
    fn an_event_without_a_rule_occurs_once() {
        let event = (at(2026, 1, 6, 9, 0), at(2026, 1, 6, 10, 0));
        let january = (at(2026, 1, 1, 0, 0), at(2026, 2, 1, 0, 0));
        let march = (at(2026, 3, 1, 0, 0), at(2026, 4, 1, 0, 0));
        for recurrence in [None, Some("sometimes")] {
            assert_eq!(
                occurrences(recurrence, "", event, false, january, Tz::UTC),
                [event]
            );
            assert!(occurrences(recurrence, "", event, false, march, Tz::UTC).is_empty());
        }
    }
}
