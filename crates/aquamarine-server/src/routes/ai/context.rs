//! `context_now`: where the member is and what is in front of them, in one
//! read. Presence (`presence.rs`), the screen their app last reported, the
//! Now task and the next two items of Today, a running focus session, the
//! receipts of what happened since they were last seen, and how many
//! proposals and questions wait for them. Every part is read when asked;
//! nothing here is stored.
use chrono::{DateTime, NaiveDate, NaiveDateTime};
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::workspace::{self, TODAY_EVENT_FIELDS, TODAY_TASK_FIELDS, brief};
use crate::key_ring::{KeySource, Keys};
use crate::routes::tasks::{self, Stored, Ws};
use crate::routes::views::{self, family};
use crate::routes::{activity, calendar, needs, sealed};
use crate::{ApiError, presence, time};

/// The receipts `missed` lists; the rest are counted by `more`.
const MISSED: i64 = 10;
/// The items after Now that `next` lists.
const NEXT: usize = 2;

/// Who asks: a run of the member's AI or workflows, or an MCP client's token.
pub(super) struct Asker<'a> {
    pub(super) user: Uuid,
    pub(super) identity: Uuid,
    /// A run, or a session with every scope: sees the AI's changes among the
    /// receipts and the Needs-you count.
    pub(super) full: bool,
    /// The scopes the asker reads with; a run reads everything.
    pub(super) allows: &'a (dyn Fn(&str) -> bool + Sync),
    /// Opens end-to-end encrypted notes and events the asker holds keys for.
    pub(super) keys_from: Option<KeySource<'a>>,
}

pub(super) const TOOL: &str = "context_now";
const NOT_SHARED: &str = "This token does not share context. The member can turn on Share context for it in Settings, Devices.";

/// Whether token `session` may call `context_now` (`sessions.share_context`).
pub(super) async fn shares(conn: &mut PgConnection, session: Uuid) -> Result<bool, ApiError> {
    Ok(
        sqlx::query_scalar("SELECT share_context FROM sessions WHERE id = $1")
            .bind(session)
            .fetch_optional(conn)
            .await?
            .unwrap_or(false),
    )
}

/// `context_now` for an MCP client: refused unless its token shares
/// context, and trimmed to the families the token reads.
pub(super) async fn for_token(
    conn: &mut PgConnection,
    ws: &Ws,
    session: &crate::auth::Session,
    user: Uuid,
) -> Result<Value, ApiError> {
    if !shares(conn, session.id).await? {
        return Err(ApiError::new(axum::http::StatusCode::FORBIDDEN, NOT_SHARED));
    }
    let allows = |scope: &str| session.allows(scope);
    let asker = Asker {
        user,
        identity: session.identity_id,
        full: session.full(),
        allows: &allows,
        keys_from: Some(KeySource::Token(session)),
    };
    context_now(conn, ws, &asker).await
}

/// The identity of member `user`, whose own writes `missed` leaves out.
pub(super) async fn identity_of(conn: &mut PgConnection, user: Uuid) -> Result<Uuid, ApiError> {
    Ok(
        sqlx::query_scalar("SELECT identity_id FROM users WHERE id = $1")
            .bind(user)
            .fetch_one(conn)
            .await?,
    )
}

pub(super) async fn context_now(
    conn: &mut PgConnection,
    ws: &Ws,
    asker: &Asker<'_>,
) -> Result<Value, ApiError> {
    let now = time::now();
    let reads = |family: &str| (asker.allows)(&format!("read:{family}"));
    let me = presence::of(conn, ws.account_id, asker.user, now).await?;
    let screen = match &me.screen {
        Some(screen) => Some(screen_json(conn, ws, asker, screen, &reads).await?),
        None => None,
    };
    let event_keys = keys(conn, ws, asker, "calendar_events").await?;
    let today = if reads("tasks") || reads("calendar") {
        Some(today(conn, ws, asker.user, now, event_keys.as_ref(), &reads).await?)
    } else {
        None
    };
    let focus = if reads("focus") {
        focus(conn, ws, asker.user, now, &reads).await?
    } else {
        Value::Null
    };
    let since = me.away_since;
    let mut sent = activity::Sent::default();
    sent.since = since;
    sent.not_yours = true;
    let reader = activity::Reader {
        account_id: ws.account_id,
        user_id: asker.user,
        identity_id: asker.identity,
        zone: ws.zone,
        full: asker.full,
        types: activity::readable(|scope| (asker.allows)(scope)),
        at_rest: crate::encryption::key()?,
        app: false,
    };
    let missed = match since {
        Some(_) => activity::list(conn, &reader, &sent, MISSED).await?,
        None => json!({ "receipts": [], "next": null }),
    };
    let needs = if asker.full {
        json!(needs::count(conn, ws.account_id, asker.user, ws.zone).await?)
    } else {
        Value::Null
    };
    let (now_item, next) = today.unwrap_or((Value::Null, Vec::new()));
    Ok(json!({
        "presence": {
            "state": me.state.as_str(),
            "last_seen_at": me.last_seen_at.map(|at| time::json(at, ws.zone)),
            "idle_minutes": me.idle_minutes,
        },
        "screen": screen,
        "now": now_item,
        "next": next,
        "focus": focus,
        "missed": {
            "since": since.map(|at| time::json(at, ws.zone)),
            "receipts": missed["receipts"],
            "more": !missed["next"].is_null(),
        },
        "needs_you": needs,
    }))
}

async fn keys(
    conn: &mut PgConnection,
    ws: &Ws,
    asker: &Asker<'_>,
    collection: &str,
) -> Result<Option<Keys>, ApiError> {
    match asker.keys_from {
        Some(source) => sealed::keys(conn, source, ws.account_id, collection).await,
        None => Ok(None),
    }
}

/// The reported screen, with its record's title when the asker may read
/// it. An end-to-end encrypted note the asker holds no key for gives its id
/// and `sealed`, never its title.
async fn screen_json(
    conn: &mut PgConnection,
    ws: &Ws,
    asker: &Asker<'_>,
    screen: &presence::Screen,
    reads: &(dyn Fn(&str) -> bool + Sync),
) -> Result<Value, ApiError> {
    let record = match &screen.record {
        None => Value::Null,
        Some((kind, id)) => {
            let readable = family(kind).is_some_and(reads);
            let found = if readable {
                match workspace::one(conn, ws, kind, *id).await {
                    Ok(found) => Some(found),
                    Err(error) if error.status() == axum::http::StatusCode::NOT_FOUND => None,
                    Err(error) => return Err(error),
                }
            } else {
                None
            };
            let (title, sealed) = match found {
                Some(page) if kind == "Page" => {
                    let keys = keys(conn, ws, asker, "pages").await?;
                    let page = workspace::opened(page, keys.as_ref());
                    if page.get("ciphertext").is_some_and(|c| !c.is_null()) {
                        (Value::Null, true)
                    } else {
                        (page["title"].clone(), false)
                    }
                }
                Some(other) => (other["name"].clone(), false),
                None => (Value::Null, false),
            };
            json!({ "type": kind, "id": id, "title": title, "sealed": sealed })
        }
    };
    Ok(json!({ "route": screen.route, "record": record }))
}

/// What a candidate for Now or next needs.
struct Slot {
    id: Uuid,
    start: Option<NaiveDateTime>,
    end: Option<NaiveDateTime>,
    due: Option<NaiveDate>,
    priority: i64,
    created: NaiveDateTime,
}

impl Slot {
    fn of(task: &Stored, ws: &Ws) -> Self {
        Self {
            id: task.id,
            start: task.f.scheduled_at,
            end: task.scheduled_end(ws),
            due: task.f.due_on,
            priority: task.f.priority.unwrap_or(0),
            created: task.created_at,
        }
    }
}

/// The Now task, as Today's timeline picks it without a task picked on a
/// device: the scheduled task running now, else the newest whose time has
/// passed today, else one due `date` without a time, else the newest whose
/// time passed on an earlier day, else any other. Those without a time go by
/// urgency: due soonest, then higher priority, then the oldest.
fn pick_now(
    scheduled: &[Slot],
    loose: &[Slot],
    now: NaiveDateTime,
    date: NaiveDate,
) -> Option<Uuid> {
    let running = scheduled
        .iter()
        .find(|s| s.start.is_some_and(|a| a <= now) && s.end.is_some_and(|e| e > now));
    let passed = || {
        scheduled
            .iter()
            .filter(|s| s.start.is_some_and(|a| a <= now))
            .max_by_key(|s| s.start)
    };
    let due_today = |s: &&Slot| s.start.is_none() && s.due == Some(date);
    let missed = || {
        loose
            .iter()
            .filter(|s| s.start.is_some())
            .max_by_key(|s| s.start)
    };
    let urgency = |a: &&Slot, b: &&Slot| {
        let due = |s: &Slot| s.due.unwrap_or(NaiveDate::MAX);
        due(a)
            .cmp(&due(b))
            .then(b.priority.cmp(&a.priority))
            .then(a.created.cmp(&b.created))
    };
    running
        .or_else(passed)
        .or_else(|| loose.iter().filter(due_today).min_by(urgency))
        .or_else(missed)
        .or_else(|| loose.iter().min_by(urgency))
        .map(|s| s.id)
}

/// Today's Now task and the next items after it: scheduled tasks and timed
/// events that start later today, soonest first.
async fn today(
    conn: &mut PgConnection,
    ws: &Ws,
    user: Uuid,
    now: NaiveDateTime,
    event_keys: Option<&Keys>,
    reads: &(dyn Fn(&str) -> bool + Sync),
) -> Result<(Value, Vec<Value>), ApiError> {
    let date = time::today(ws.zone);
    let (now_task, mut next): (Option<Value>, Vec<(NaiveDateTime, Value)>) = if reads("tasks") {
        let day = views::day(conn, ws, Some(user), date).await?;
        let open: Vec<Stored> = day.scheduled.into_iter().filter(|t| !t.closed()).collect();
        let unscheduled: Vec<Stored> = day.due.into_iter().chain(day.overdue).collect();
        let slots: Vec<Slot> = open.iter().map(|t| Slot::of(t, ws)).collect();
        let loose: Vec<Slot> = unscheduled.iter().map(|t| Slot::of(t, ws)).collect();
        let picked = pick_now(&slots, &loose, now, date);
        let all: Vec<Stored> = open.into_iter().chain(unscheduled).collect();
        let shown = tasks::serialize(conn, ws, &all).await?;
        let mut now_task = None;
        let mut later = Vec::new();
        for (stored, task) in all.iter().zip(shown) {
            let value = brief(&json!(task), TODAY_TASK_FIELDS, ws.zone);
            if Some(stored.id) == picked {
                now_task = Some(value);
            } else if let Some(start) = stored.f.scheduled_at.filter(|s| *s > now) {
                later.push((start, value));
            }
        }
        (now_task, later)
    } else {
        (None, Vec::new())
    };
    if reads("calendar") {
        let (_, end) = tasks::day_range(date, ws.zone);
        let events = calendar::occurring_json(
            conn,
            ws.account_id,
            (now, end),
            (ws.zone, ws.home),
            50,
            event_keys,
        )
        .await?;
        for event in events {
            if event["all_day"].as_bool() == Some(true) {
                continue;
            }
            let Some(start) = event["starts_at"]
                .as_str()
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .map(|s| s.naive_utc())
                .filter(|s| *s > now)
            else {
                continue;
            };
            next.push((
                start,
                trimmed_event(brief(&event, TODAY_EVENT_FIELDS, ws.zone)),
            ));
        }
    }
    next.sort_by_key(|(start, _)| *start);
    let next = next.into_iter().take(NEXT).map(|(_, v)| v).collect();
    Ok((now_task.unwrap_or(Value::Null), next))
}

/// An event the asker could not open keeps only when it is, with `sealed`.
fn trimmed_event(mut event: Value) -> Value {
    if event.get("ciphertext").is_none_or(Value::is_null) {
        return event;
    }
    let keep = ["id", "starts_at", "ends_at", "all_day", "when"];
    if let Some(fields) = event.as_object_mut() {
        fields.retain(|k, _| keep.contains(&k.as_str()));
        fields.insert("sealed".into(), Value::Bool(true));
    }
    event
}

/// The focus session the member is in, with its task's title when the
/// asker reads tasks.
async fn focus(
    conn: &mut PgConnection,
    ws: &Ws,
    user: Uuid,
    now: NaiveDateTime,
    reads: &(dyn Fn(&str) -> bool + Sync),
) -> Result<Value, ApiError> {
    let row = sqlx::query(
        "SELECT f.task_id, f.started_at, f.planned_minutes, t.title FROM focus_sessions f \
         LEFT JOIN tasks t ON t.id = f.task_id \
         WHERE f.account_id = $1 AND f.ended_at IS NULL AND (f.user_id = $2 OR f.user_id IS NULL) \
         AND f.started_at + make_interval(mins => f.planned_minutes) > $3 \
         ORDER BY f.started_at DESC LIMIT 1",
    )
    .bind(ws.account_id)
    .bind(user)
    .bind(now)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else {
        return Ok(Value::Null);
    };
    let started: NaiveDateTime = row.try_get("started_at")?;
    let planned: i32 = row.try_get("planned_minutes")?;
    let task: Option<Uuid> = row.try_get("task_id")?;
    let title: Option<String> = row.try_get("title")?;
    Ok(json!({
        "task_id": task,
        "task_title": title.filter(|_| reads("tasks")),
        "started_at": time::json(started, ws.zone),
        "planned_minutes": planned,
        "ends_at": time::json(started + chrono::TimeDelta::minutes(planned.into()), ws.zone),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(h: u32, m: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(2026, 12, 21)
            .unwrap()
            .and_hms_opt(h, m, 0)
            .unwrap()
    }

    fn slot(start: Option<(u32, u32)>, minutes: i64) -> Slot {
        let start = start.map(|(h, m)| at(h, m));
        Slot {
            id: Uuid::new_v4(),
            start,
            end: start.map(|s| s + chrono::TimeDelta::minutes(minutes)),
            due: None,
            priority: 0,
            created: at(0, 0),
        }
    }

    #[test]
    fn picks_now_as_the_timeline_does() {
        let day = at(0, 0).date();
        let early = slot(Some((9, 0)), 30);
        let running = slot(Some((10, 0)), 60);
        let later = slot(Some((15, 0)), 30);
        let scheduled = [early, running, later];
        assert_eq!(
            pick_now(&scheduled, &[], at(10, 30), day),
            Some(scheduled[1].id),
            "the task running now"
        );
        assert_eq!(
            pick_now(&scheduled, &[], at(11, 30), day),
            Some(scheduled[1].id),
            "else the newest whose time passed"
        );
        let mut due = slot(None, 0);
        due.due = Some(day);
        let mut urgent = slot(None, 0);
        urgent.due = due.due;
        urgent.priority = 3;
        let loose = [slot(None, 0), due, urgent];
        assert_eq!(
            pick_now(&scheduled[2..], &loose, at(11, 30), day),
            Some(loose[2].id),
            "else due soonest, then higher priority"
        );
        let ago = |days, hour| {
            let mut missed = slot(Some((hour, 0)), 30);
            missed.start = missed.start.map(|s| s - chrono::TimeDelta::days(days));
            missed.due = missed.start.map(|s| s.date());
            missed
        };
        let mut overdue = slot(None, 0);
        overdue.due = day.pred_opt();
        let away = [overdue, ago(90, 9), ago(3, 15)];
        assert_eq!(
            pick_now(&[], &away, at(11, 30), day),
            Some(away[2].id),
            "else the newest missed on an earlier day"
        );
        assert_eq!(pick_now(&[], &[], at(11, 30), day), None);
    }
}
