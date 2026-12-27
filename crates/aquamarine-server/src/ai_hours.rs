//! The hours in which AI schedules nothing: the member's "AI doesn't schedule
//! between" setting, on the clock of the workspace's zone. Where an AI tool
//! call puts its item is worked out in `routes/ai/clock_words.rs`.
use chrono::{Days, NaiveDateTime, NaiveTime, TimeZone, Timelike};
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

    /// Whether the range has this minute of the day on the clock.
    pub(crate) fn covers(&self, minute: u32) -> bool {
        let of = |at: NaiveTime| at.num_seconds_from_midnight() / 60;
        let (start, end) = (of(self.start), of(self.end));
        if start < end {
            (start..end).contains(&minute)
        } else {
            minute >= start || minute < end
        }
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

    /// What an AI call that puts something at `times` is told, with what it
    /// can do `next`.
    pub(crate) fn refusal(&self, (from, to): Times, next: &str) -> String {
        let local = |at| self.zone.from_utc_datetime(&at);
        format!(
            "Nothing was changed. The person's own setting lets AI schedule nothing between {} and \
             {} ({}), and this would be {} to {}. {next}",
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
