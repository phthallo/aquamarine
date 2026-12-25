//! Presence: whether a member is active, idle, away, asleep, in focus or in
//! a meeting, worked out when asked from when they last used a device
//! (`member_presence.last_seen_at`), the workday, the running focus session
//! and the current event. Only times of use and the latest screen are
//! stored.
use chrono::{NaiveDateTime, NaiveTime, TimeDelta, TimeZone};
use chrono_tz::Tz;
use serde_json::Value;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use crate::{preferences, recurrence, time};

/// Use within this long counts as active.
const ACTIVE: TimeDelta = TimeDelta::minutes(5);
/// A device that is used writes `last_seen_at` at most this often.
const WRITE_EVERY: TimeDelta = TimeDelta::minutes(1);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum State {
    Active,
    Idle,
    Away,
    Asleep,
    InFocus,
    InMeeting,
}

impl State {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            State::Active => "active",
            State::Idle => "idle",
            State::Away => "away",
            State::Asleep => "asleep",
            State::InFocus => "in_focus",
            State::InMeeting => "in_meeting",
        }
    }

    pub(crate) fn parse(text: &str) -> Option<Self> {
        [
            State::Active,
            State::Idle,
            State::Away,
            State::Asleep,
            State::InFocus,
            State::InMeeting,
        ]
        .into_iter()
        .find(|state| state.as_str() == text)
    }

    /// Whether the member is not around at all.
    fn gone(self) -> bool {
        matches!(self, State::Away | State::Asleep)
    }
}

/// The changes of presence a workflow can start on.
pub(crate) const CHANGES: [&str; 5] = ["back", "away", "asleep", "focus_start", "focus_end"];

/// Whether going from `before` to `now` is the change `on` ([`CHANGES`]).
/// Back is only from away or asleep, never from idle, which every short
/// pause in work hours is; away is only from being around.
pub(crate) fn changed(on: &str, before: State, now: State) -> bool {
    match on {
        "back" => before.gone() && !now.gone() && now != State::Idle,
        "away" => !before.gone() && now == State::Away,
        "asleep" => before != State::Asleep && now == State::Asleep,
        "focus_start" => before != State::InFocus && now == State::InFocus,
        "focus_end" => before == State::InFocus && now != State::InFocus,
        _ => false,
    }
}

/// A reported screen counts for this long; after it, the member is taken to
/// be on no screen.
const SCREEN_FOR: TimeDelta = TimeDelta::minutes(30);

/// One member's presence in one workspace.
#[derive(Clone, Debug)]
pub(crate) struct Presence {
    pub(crate) state: State,
    pub(crate) last_seen_at: Option<NaiveDateTime>,
    /// See [`away_since`].
    pub(crate) away_since: Option<NaiveDateTime>,
    pub(crate) idle_minutes: i64,
    /// The screen the app last reported, while it counts.
    pub(crate) screen: Option<Screen>,
}

/// The screen a device shows: its route head (`page`, `today`, `tasks`, or
/// `ext/<extension>/<view>`) and, on a record's screen, the record.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Screen {
    pub(crate) route: String,
    pub(crate) record: Option<(String, Uuid)>,
}

/// The record types a screen may name.
pub(crate) const SCREEN_RECORDS: &[&str] = &["Page", "Project", "Routine"];

impl Screen {
    /// `?screen=` and `?record=` (`Type:id`) as the app sends them; `None`
    /// for any other route, so no typed text such as a search can be kept.
    /// A record that is not a note, project or routine id, such as a note
    /// not yet synced, is dropped and the route kept.
    pub(crate) fn parse(route: &str, record: Option<&str>) -> Option<Self> {
        let parts: Vec<&str> = route.split('/').collect();
        let word = |p: &&str| {
            !p.is_empty()
                && p.len() <= 64
                && p.chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        };
        let fits = match parts.first() {
            Some(&"ext") => parts.len() <= 3,
            _ => parts.len() == 1,
        };
        if !fits || !parts.iter().all(word) {
            return None;
        }
        let record = record
            .and_then(|r| r.split_once(':'))
            .filter(|(kind, _)| SCREEN_RECORDS.contains(kind))
            .and_then(|(kind, id)| Some((kind.to_string(), Uuid::parse_str(id).ok()?)));
        Some(Self {
            route: route.to_string(),
            record,
        })
    }
}

/// Records that member `user` used a device in workspace `account` at `at`.
/// A row written less than a minute ago is left as it is. Use after time
/// away ([`was_away`]) keeps the use before it as `away_seen_at`.
pub(crate) async fn seen(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    at: NaiveDateTime,
) -> Result<(), sqlx::Error> {
    let last: Option<NaiveDateTime> = sqlx::query_scalar(
        "SELECT last_seen_at FROM member_presence WHERE account_id = $1 AND user_id = $2",
    )
    .bind(account)
    .bind(user)
    .fetch_optional(&mut *conn)
    .await?;
    let away = match last {
        Some(last) if at - last < WRITE_EVERY => return Ok(()),
        Some(last) if at - last >= ACTIVE => {
            was_away(&stored(conn, account, user).await?, last, at)
        }
        _ => false,
    };
    sqlx::query(
        "INSERT INTO member_presence (account_id, user_id, last_seen_at) VALUES ($1, $2, $3) \
         ON CONFLICT (account_id, user_id) DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at, \
         away_seen_at = CASE WHEN $5 THEN member_presence.last_seen_at \
           ELSE member_presence.away_seen_at END \
         WHERE member_presence.last_seen_at < $4",
    )
    .bind(account)
    .bind(user)
    .bind(at)
    .bind(at - WRITE_EVERY)
    .bind(away)
    .execute(conn)
    .await?;
    Ok(())
}

/// Whether a break in use from `from` to `to` was time away: presence turned
/// away or asleep during it, because it lasted the idle time or reached
/// outside work hours, where five minutes are enough.
fn was_away(stored: &Value, from: NaiveDateTime, to: NaiveDateTime) -> bool {
    let zone = time::zone_of(stored);
    let idle = TimeDelta::minutes(preferences::integer(&preferences::get(
        stored,
        "idle_minutes",
    )));
    to - from >= ACTIVE
        && (to - from >= idle
            || !working(stored, zone, from + ACTIVE)
            || !working(stored, zone, to))
}

/// Since when the member was away: while they are away, since they were
/// last seen; else since the use before their latest time away. `None` for
/// a member never seen, or never away since they first were. The one
/// definition that "While you were away", `context_now`'s `missed` and
/// presence starts use.
fn away_since(
    stored: &Value,
    last_seen_at: Option<NaiveDateTime>,
    away_seen_at: Option<NaiveDateTime>,
    now: NaiveDateTime,
) -> Option<NaiveDateTime> {
    match last_seen_at {
        Some(at) if was_away(stored, at, now) => Some(at),
        _ => away_seen_at,
    }
}

/// The workspace's preferences with member `user`'s own over them.
async fn stored(conn: &mut PgConnection, account: Uuid, user: Uuid) -> Result<Value, sqlx::Error> {
    let workspace = preferences::of_account(conn, account).await?;
    let member: Option<Value> = sqlx::query_scalar(
        "SELECT preferences FROM memberships WHERE account_id = $1 AND user_id = $2",
    )
    .bind(account)
    .bind(user)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(preferences::merge(
        &workspace,
        &member.unwrap_or(Value::Null),
    ))
}

/// Keeps `screen` as the one member `user` shows now, in place of the last;
/// after [`seen`], which makes the row. `None`, for a report the server
/// refused or that named no screen, clears it rather than keep the old one.
pub(crate) async fn showing(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    screen: Option<&Screen>,
    at: NaiveDateTime,
) -> Result<(), sqlx::Error> {
    let route = screen.map(|s| s.route.as_str());
    let (kind, id) = screen.and_then(|s| s.record.clone()).unzip();
    sqlx::query(
        "UPDATE member_presence SET screen = $3, record_type = $4, record_id = $5, screen_at = $6 \
         WHERE account_id = $1 AND user_id = $2 AND (screen IS DISTINCT FROM $3 \
           OR record_id IS DISTINCT FROM $5 OR screen_at IS NULL OR screen_at < $7)",
    )
    .bind(account)
    .bind(user)
    .bind(route)
    .bind(kind)
    .bind(id)
    .bind(at)
    .bind(at - WRITE_EVERY)
    .execute(conn)
    .await?;
    Ok(())
}

/// The presence of member `user` in workspace `account` at `now`. The
/// function later work (`context_now`, presence starts) calls.
pub(crate) async fn of(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    now: NaiveDateTime,
) -> Result<Presence, sqlx::Error> {
    let stored = stored(conn, account, user).await?;
    let row = sqlx::query(
        "SELECT last_seen_at, away_seen_at, screen, record_type, record_id, screen_at \
         FROM member_presence WHERE account_id = $1 AND user_id = $2",
    )
    .bind(account)
    .bind(user)
    .fetch_optional(&mut *conn)
    .await?;
    let last_seen_at: Option<NaiveDateTime> = row
        .as_ref()
        .map(|r| r.try_get("last_seen_at"))
        .transpose()?;
    let away_seen_at: Option<NaiveDateTime> = match &row {
        Some(r) => r.try_get("away_seen_at")?,
        None => None,
    };
    let screen = match &row {
        Some(r) => {
            let at: Option<NaiveDateTime> = r.try_get("screen_at")?;
            let route: Option<String> = r.try_get("screen")?;
            let kind: Option<String> = r.try_get("record_type")?;
            let id: Option<Uuid> = r.try_get("record_id")?;
            route
                .filter(|_| at.is_some_and(|at| now - at < SCREEN_FOR))
                .map(|route| Screen {
                    route,
                    record: kind.zip(id),
                })
        }
        None => None,
    };
    // A session from before sessions had a member counts for everyone. One
    // left running past its planned end (auto-extend moves the end) no
    // longer counts.
    let focus: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM focus_sessions WHERE account_id = $1 \
         AND ended_at IS NULL AND (user_id = $2 OR user_id IS NULL) \
         AND started_at + make_interval(mins => planned_minutes) > $3)",
    )
    .bind(account)
    .bind(user)
    .bind(now)
    .fetch_one(&mut *conn)
    .await?;
    let zone = time::zone_of(&stored);
    let meeting = in_event(conn, account, zone, now).await?;
    let idle_minutes = preferences::integer(&preferences::get(&stored, "idle_minutes"));
    let state = decide(&Inputs {
        now,
        zone,
        last_seen_at,
        idle: TimeDelta::minutes(idle_minutes),
        focus,
        meeting,
        working: working(&stored, zone, now),
        night: clock(&stored, "quiet_start").zip(clock(&stored, "quiet_end")),
    });
    Ok(Presence {
        state,
        last_seen_at,
        away_since: away_since(&stored, last_seen_at, away_seen_at, now),
        idle_minutes,
        screen,
    })
}

/// Whether a timed event of the workspace is on at `now`. Events have no
/// attendees, so an event counts for every member.
async fn in_event(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    now: NaiveDateTime,
) -> Result<bool, sqlx::Error> {
    let until = now + TimeDelta::seconds(1);
    let rows = sqlx::query(
        "SELECT starts_at, ends_at, recurrence, excluded_dates, timezone FROM calendar_events \
         WHERE account_id = $1 AND task_id IS NULL AND NOT all_day AND starts_at < $3 \
         AND (recurrence IS NOT NULL OR ends_at > $2)",
    )
    .bind(account)
    .bind(now)
    .bind(until)
    .fetch_all(conn)
    .await?;
    for row in rows {
        let timezone: Option<String> = row.try_get("timezone")?;
        let recurrence: Option<String> = row.try_get("recurrence")?;
        let excluded: String = row.try_get("excluded_dates")?;
        let on = recurrence::occurrences(
            recurrence.as_deref(),
            &excluded,
            (row.try_get("starts_at")?, row.try_get("ends_at")?),
            false,
            (now, until),
            recurrence::zone(timezone.as_deref(), zone),
        );
        if !on.is_empty() {
            return Ok(true);
        }
    }
    Ok(false)
}

fn clock(stored: &Value, key: &str) -> Option<NaiveTime> {
    NaiveTime::parse_from_str(&preferences::text(&preferences::get(stored, key)), "%H:%M").ok()
}

/// Whether `now` falls in the workday: a work day, between "Work starts"
/// and "Work ends", in the workspace's zone.
fn working(stored: &Value, zone: Tz, now: NaiveDateTime) -> bool {
    let local = zone.from_utc_datetime(&now).naive_local();
    let (Some(start), Some(end)) = (clock(stored, "work_start"), clock(stored, "work_end")) else {
        return false;
    };
    preferences::work_day(stored, local.date()) && start <= local.time() && local.time() < end
}

struct Inputs {
    now: NaiveDateTime,
    zone: Tz,
    last_seen_at: Option<NaiveDateTime>,
    idle: TimeDelta,
    focus: bool,
    meeting: bool,
    working: bool,
    /// The member's night, from the quiet hours' times (whether or not
    /// quiet hours hold notifications); an end before the start is the
    /// next day's.
    night: Option<(NaiveTime, NaiveTime)>,
}

/// Focus comes first, then a meeting for a member who used a device within
/// the idle time, then use: active within five minutes, idle within the
/// idle time in work hours, asleep at night, away else.
fn decide(i: &Inputs) -> State {
    if i.focus {
        return State::InFocus;
    }
    let since = i.last_seen_at.map(|at| i.now - at);
    if i.meeting && since.is_some_and(|s| s < i.idle) {
        return State::InMeeting;
    }
    if since.is_some_and(|s| s < ACTIVE) {
        return State::Active;
    }
    let local = i.zone.from_utc_datetime(&i.now).time();
    let asleep = i.night.is_some_and(|(from, until)| {
        if from <= until {
            from <= local && local < until
        } else {
            local >= from || local < until
        }
    });
    if asleep {
        return State::Asleep;
    }
    if i.working && since.is_some_and(|s| s < i.idle) {
        return State::Idle;
    }
    State::Away
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    fn at(h: u32, m: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(2026, 12, 21)
            .unwrap()
            .and_hms_opt(h, m, 0)
            .unwrap()
    }

    fn inputs(now: NaiveDateTime, seen: Option<NaiveDateTime>) -> Inputs {
        Inputs {
            now,
            zone: chrono_tz::UTC,
            last_seen_at: seen,
            idle: TimeDelta::minutes(120),
            focus: false,
            meeting: false,
            working: true,
            night: Some((
                NaiveTime::from_hms_opt(22, 0, 0).unwrap(),
                NaiveTime::from_hms_opt(7, 0, 0).unwrap(),
            )),
        }
    }

    #[test]
    fn reads_use_against_the_idle_time_and_the_workday() {
        let cases = [
            (
                "used a minute ago",
                inputs(at(10, 0), Some(at(9, 59))),
                State::Active,
            ),
            (
                "used an hour ago",
                inputs(at(10, 0), Some(at(9, 0))),
                State::Idle,
            ),
            (
                "used three hours ago",
                inputs(at(13, 0), Some(at(10, 0))),
                State::Away,
            ),
            ("never used", inputs(at(10, 0), None), State::Away),
            (
                "an hour ago, after work",
                Inputs {
                    working: false,
                    ..inputs(at(19, 0), Some(at(18, 0)))
                },
                State::Away,
            ),
            (
                "at night",
                inputs(at(23, 30), Some(at(23, 0))),
                State::Asleep,
            ),
            (
                "at night, past midnight",
                inputs(at(3, 0), Some(at(1, 0))),
                State::Asleep,
            ),
            (
                "using it at night",
                inputs(at(23, 30), Some(at(23, 28))),
                State::Active,
            ),
        ];
        for (name, i, want) in cases {
            assert_eq!(decide(&i), want, "{name}");
        }
    }

    #[test]
    fn focus_and_meetings_come_before_use() {
        let both = Inputs {
            focus: true,
            meeting: true,
            ..inputs(at(10, 0), Some(at(10, 0)))
        };
        assert_eq!(decide(&both), State::InFocus);
        let meeting = Inputs {
            meeting: true,
            ..inputs(at(10, 0), Some(at(10, 0)))
        };
        assert_eq!(decide(&meeting), State::InMeeting);
    }

    #[test]
    fn a_meeting_does_not_count_for_a_member_who_is_away() {
        let gone = Inputs {
            meeting: true,
            ..inputs(at(14, 0), Some(at(9, 0)))
        };
        assert_eq!(decide(&gone), State::Away);
        let never = Inputs {
            meeting: true,
            ..inputs(at(14, 0), None)
        };
        assert_eq!(decide(&never), State::Away);
    }

    #[test]
    fn keeps_a_screen_only_as_routes_and_record_ids() {
        let id = Uuid::new_v4();
        let page = format!("Page:{id}");
        let person = format!("Person:{id}");
        assert_eq!(
            Screen::parse("page", Some(&page)),
            Some(Screen {
                route: "page".into(),
                record: Some(("Page".into(), id)),
            })
        );
        assert!(Screen::parse("ext/goals/time", None).is_some());
        let refused = [
            ("search?q=salary", None),
            ("tag/salary review", None),
            ("tasks/list", None),
            ("ext/goals/time/abc", None),
            ("", None),
        ];
        for (route, record) in refused {
            assert_eq!(Screen::parse(route, record), None, "{route}");
        }
        let page_only = Some(Screen {
            route: "page".into(),
            record: None,
        });
        for record in ["Page:local-1", "Task:not-an-id", person.as_str()] {
            assert_eq!(Screen::parse("page", Some(record)), page_only, "{record}");
        }
    }

    #[test]
    fn counts_a_break_as_away_by_the_idle_time_and_work_hours() {
        // Work hours 09:00 to 17:00 on Monday 21 December, idle time two hours.
        let stored = serde_json::json!({});
        let cases = [
            ("ten minutes in work hours", at(10, 0), at(10, 10), false),
            ("an hour in work hours", at(10, 0), at(11, 0), false),
            ("two hours in work hours", at(10, 0), at(12, 0), true),
            ("ten minutes after work", at(18, 0), at(18, 10), true),
            (
                "ten minutes across the end of work",
                at(16, 55),
                at(17, 5),
                true,
            ),
            (
                "ten minutes across the start of work",
                at(8, 52),
                at(9, 2),
                true,
            ),
            ("four minutes after work", at(18, 0), at(18, 4), false),
        ];
        for (name, from, to, away) in cases {
            assert_eq!(was_away(&stored, from, to), away, "{name}");
        }
    }

    #[test]
    fn tells_since_when_the_member_was_away() {
        let stored = serde_json::json!({});
        // Back a minute ago after three hours away: the three hours count.
        assert_eq!(
            away_since(&stored, Some(at(13, 0)), Some(at(10, 0)), at(13, 1)),
            Some(at(10, 0))
        );
        // A short pause in work hours keeps the time away before it.
        assert_eq!(
            away_since(&stored, Some(at(13, 0)), Some(at(10, 0)), at(13, 30)),
            Some(at(10, 0))
        );
        // Away now: since they were last seen.
        assert_eq!(
            away_since(&stored, Some(at(10, 0)), Some(at(8, 0)), at(13, 0)),
            Some(at(10, 0))
        );
        assert_eq!(away_since(&stored, Some(at(10, 0)), None, at(10, 1)), None);
        assert_eq!(away_since(&stored, None, None, at(13, 0)), None);
    }

    #[test]
    fn starts_only_on_the_change_named() {
        use State::*;
        let fires = [
            ("back", Away, Active),
            ("back", Asleep, InFocus),
            ("back", Away, InMeeting),
            ("away", Active, Away),
            ("away", Idle, Away),
            ("away", InFocus, Away),
            ("asleep", Idle, Asleep),
            ("asleep", Away, Asleep),
            ("focus_start", Active, InFocus),
            ("focus_end", InFocus, Active),
            ("focus_end", InFocus, Away),
        ];
        for (on, before, now) in fires {
            assert!(changed(on, before, now), "{on} {before:?} -> {now:?}");
        }
        let holds = [
            // A short pause in work hours is not being away.
            ("back", Idle, Active),
            ("back", Away, Away),
            ("back", Away, Asleep),
            // Morning without use: from asleep to away is no leaving.
            ("away", Asleep, Away),
            ("away", Away, Away),
            ("asleep", Asleep, Asleep),
            ("focus_start", InFocus, InFocus),
            ("focus_end", Active, Idle),
            ("later", Away, Active),
        ];
        for (on, before, now) in holds {
            assert!(!changed(on, before, now), "{on} {before:?} -> {now:?}");
        }
        for state in [Active, Idle, Away, Asleep, InFocus, InMeeting] {
            assert_eq!(State::parse(state.as_str()), Some(state));
        }
    }

    #[test]
    fn counts_the_workday_in_the_workspace_zone() {
        let stored = serde_json::json!({ "timezone": "Australia/Sydney" });
        let zone = time::zone_of(&stored);
        // 23:00 UTC on Sunday is 10:00 on Monday in Sydney.
        let now = NaiveDate::from_ymd_opt(2026, 12, 20)
            .unwrap()
            .and_hms_opt(23, 0, 0)
            .unwrap();
        assert!(working(&stored, zone, now));
        assert!(!working(&stored, zone, now + TimeDelta::hours(8)));
    }
}
