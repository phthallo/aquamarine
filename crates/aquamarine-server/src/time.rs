//! Times as Rails renders them in JSON: milliseconds, in the workspace's
//! zone (`Current.account=` sets `Time.zone`), "Z" only when that zone is
//! UTC itself.
use chrono::{NaiveDateTime, TimeZone};
use chrono_tz::{OffsetName, Tz};

use crate::zones;

/// The zone a `timezone` preference names; UTC for one chrono-tz lacks.
pub fn zone(name: &str) -> Tz {
    zones::iana(name).parse().unwrap_or(Tz::UTC)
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

#[cfg(test)]
mod tests {
    use super::*;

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
