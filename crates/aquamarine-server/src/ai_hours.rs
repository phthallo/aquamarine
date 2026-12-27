//! The hours in which AI schedules nothing: the member's "AI doesn't schedule
//! between" setting, on the clock of the workspace's zone. What an AI tool
//! call may still place in them is in `routes/ai/clock_words.rs`.
use chrono::{Days, NaiveDateTime, NaiveTime, TimeZone};
use chrono_tz::Tz;
use serde_json::Value;
use sqlx::PgConnection;
use uuid::Uuid;

use crate::{preferences, time};

pub(crate) const START: &str = "ai_off_start";
pub(crate) const END: &str = "ai_off_end";

/// A stretch of time in UTC, as stored.
pub(crate) type Times = (NaiveDateTime, NaiveDateTime);

#[derive(Clone, Copy, Debug)]
pub(crate) struct Hours {
    start: NaiveTime,
    /// At or before `start` when the range passes midnight.
    end: NaiveTime,
    pub(crate) zone: Tz,
}

/// "HH:MM" as a time field sends it.
pub(crate) fn clock(text: &str) -> Option<NaiveTime> {
    (text.len() == 5)
        .then(|| NaiveTime::parse_from_str(text, "%H:%M").ok())
        .flatten()
}

impl Hours {
    /// The range in a member's merged preferences. None when a field is
    /// empty or both are the same time.
    pub(crate) fn of(preferences: &Value) -> Option<Self> {
        let at = |key| clock(&preferences::text(&preferences::get(preferences, key)));
        let (start, end) = (at(START)?, at(END)?);
        (start != end).then(|| Self {
            start,
            end,
            zone: time::zone_of(preferences),
        })
    }

    pub(crate) async fn of_member(
        conn: &mut PgConnection,
        account: Uuid,
        user: Uuid,
    ) -> Result<Option<Self>, sqlx::Error> {
        Ok(Self::of(
            &preferences::of_member(conn, account, user).await?,
        ))
    }

    /// The parts of the range that `times` touches. A time without a length
    /// touches the one it is in.
    pub(crate) fn within(&self, (from, to): Times) -> Vec<Times> {
        let last = time::date_in(to.max(from), self.zone);
        // An hour that the clocks repeat is in the range both times.
        let ends = |at: NaiveDateTime| {
            let latest = self.zone.from_local_datetime(&at).latest();
            latest.map_or_else(|| time::local(self.zone, at), |t| t.naive_utc())
        };
        (time::date_in(from, self.zone) - Days::new(1))
            .iter_days()
            .take_while(|day| *day <= last)
            .map(|day| {
                let after = day + Days::new(u64::from(self.end < self.start));
                (
                    time::local(self.zone, day.and_time(self.start)),
                    ends(after.and_time(self.end)),
                )
            })
            .filter(|(start, end)| from < *end && (to > *start || from == *start))
            .collect()
    }

    /// What an AI call that puts something at `times` is told.
    pub(crate) fn refusal(&self, (from, to): Times) -> String {
        let local = |at| self.zone.from_utc_datetime(&at);
        format!(
            "Nothing was changed. The person lets AI schedule nothing between {} and {} ({}), and \
             this would be {} to {}. Choose a time outside that range and call again.",
            self.start.format("%H:%M"),
            self.end.format("%H:%M"),
            self.zone.name(),
            local(from).format("%a %-d %b %H:%M"),
            local(to).format("%H:%M"),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn hours(start: &str, end: &str, zone: &str) -> Option<Hours> {
        Hours::of(&json!({ START: start, END: end, "timezone": zone }))
    }

    fn at(text: &str) -> NaiveDateTime {
        time::parse_time(text, Tz::UTC).expect("a time")
    }

    #[test]
    fn an_empty_field_or_two_equal_times_is_off() {
        assert!(Hours::of(&json!({})).is_none());
        for (start, end) in [("21:00", ""), ("", "09:00"), ("09:00", "09:00")] {
            assert!(hours(start, end, "UTC").is_none(), "{start} to {end}");
        }
    }

    #[test]
    fn any_part_of_a_time_in_the_range_counts_also_past_midnight() {
        let night = hours("21:00", "09:00", "UTC").expect("a range");
        let lunch = hours("12:00", "13:00", "UTC").expect("a range");
        for (range, from, to, inside) in [
            (night, "2027-01-10T20:00", "2027-01-10T21:00", false),
            (night, "2027-01-10T20:30", "2027-01-10T21:01", true),
            (night, "2027-01-10T23:30", "2027-01-11T00:30", true),
            (night, "2027-01-11T03:00", "2027-01-11T03:30", true),
            (night, "2027-01-11T08:59", "2027-01-11T09:30", true),
            (night, "2027-01-11T09:00", "2027-01-11T10:00", false),
            (night, "2027-01-11T21:00", "2027-01-11T21:00", true),
            (night, "2027-01-11T09:00", "2027-01-11T09:00", false),
            (night, "2027-01-11T10:00", "2027-01-12T10:00", true),
            (lunch, "2027-01-11T11:00", "2027-01-11T12:00", false),
            (lunch, "2027-01-11T11:00", "2027-01-11T14:00", true),
            (lunch, "2027-01-11T13:00", "2027-01-11T14:00", false),
        ] {
            let touched = !range.within((at(from), at(to))).is_empty();
            assert_eq!(touched, inside, "{from} to {to}");
        }
    }

    #[test]
    fn the_range_follows_the_clock_over_a_clock_change() {
        // London goes back from 02:00 to 01:00 on 31 October 2027, and forward
        // from 01:00 to 02:00 on 28 March 2027.
        let range = hours("23:00", "01:30", "Europe/London").expect("a range");
        for (from, to, inside) in [
            ("2027-10-30T21:30Z", "2027-10-30T22:00Z", false),
            ("2027-10-30T22:00Z", "2027-10-30T22:15Z", true),
            ("2027-10-31T00:15Z", "2027-10-31T00:20Z", true),
            ("2027-10-31T01:15Z", "2027-10-31T01:20Z", true),
            ("2027-10-31T01:30Z", "2027-10-31T02:00Z", false),
            ("2027-03-28T00:30Z", "2027-03-28T00:45Z", true),
            ("2027-03-28T01:30Z", "2027-03-28T02:00Z", false),
        ] {
            let touched = !range.within((at(from), at(to))).is_empty();
            assert_eq!(touched, inside, "{from} to {to}");
        }
    }
}
