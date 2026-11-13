//! The ISO text of dates and times, as the store keeps them.

use crate::{Date, Time};

/// The date of a `YYYY-MM-DD` value, if it names a real day.
pub fn parse(iso: &str) -> Option<Date> {
    let b = iso.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let year: i32 = number(&iso[0..4])?;
    let month: i32 = number(&iso[5..7])?;
    let day: i32 = number(&iso[8..10])?;
    ((1..=12).contains(&month) && (1..=days_in(year, month)).contains(&day)).then_some(Date {
        year,
        month,
        day,
    })
}

/// The time of an `HH:MM` value.
pub fn parse_time(text: &str) -> Option<Time> {
    let (hour, minute) = text.split_once(':')?;
    if hour.len() != 2 || minute.len() != 2 {
        return None;
    }
    let hour: i32 = number(hour)?;
    let minute: i32 = number(minute)?;
    (hour < 24 && minute < 60).then_some(Time {
        hour,
        minute,
        second: 0,
    })
}

fn number(digits: &str) -> Option<i32> {
    digits
        .bytes()
        .all(|b| b.is_ascii_digit())
        .then(|| digits.parse().ok())
        .flatten()
}

fn days_in(year: i32, month: i32) -> i32 {
    match month {
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}
