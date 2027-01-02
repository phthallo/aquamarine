//! One moved date of a repeating event, which a run makes as two changes: an
//! `events_update` that skips the date and an `events_create` in its place.
//! [`pair`] alone decides which two are one move. The new event then stands
//! for both: the other is left out of every list and count ([`SHOWN`]), and a
//! decision on one is made on both (`actions::decide_in`). Only changes that
//! wait for the member are paired before they are saved. Two that a run saved at
//! once are joined after it ([`join_saved`]), for the lists alone: neither waits
//! for the other, and Undo brings the date back where the new event was edited.
//!
//! `ai_actions` rows are locked in id order, and before the calendar event.
use std::collections::HashMap;

use aquamarine_core::recurrence::excluded;
use chrono::{NaiveDate, NaiveDateTime, NaiveTime, TimeDelta};
use chrono_tz::Tz;
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::actions::WITH_HALVES;
use crate::recurrence::{self, Rule};
use crate::routes::tasks::Ws;
use crate::{params, time};

/// Leaves out the `ai_actions` rows `a` that another change stands for, and
/// those suggested for a goal whose switch is off (`goal_keeper.rs`).
pub(crate) const SHOWN: &str = "a.moved_with IS NULL AND (a.goal ? 'off') IS NOT TRUE";

/// What the change `a` moves, with the repeating event's title as it was when
/// the date was moved, which the undo of the skip has, else as it is now.
pub(crate) const MOVES: &str = "(a.moves || jsonb_build_object('title', COALESCE( \
     (SELECT NULLIF(s.undo#>>'{attrs,title}', '') FROM ai_actions s \
      WHERE s.moved_with = a.id LIMIT 1), \
     (SELECT NULLIF(e.title, '') FROM calendar_events e \
      WHERE e.id = (a.moves->>'series')::uuid AND e.account_id = a.account_id))))";

/// Whether the move `moves` is of two changes that were saved at once.
pub(super) fn saved(moves: Option<&Value>) -> bool {
    moves.is_some_and(|moves| moves["saved"] == true)
}

/// Why a move can't be accepted: the date was skipped, moved or taken out of
/// the repeat since, or the event was deleted.
pub(super) const DATE_GONE: &str = "The repeating event no longer has this date.";

type Times = (NaiveDateTime, NaiveDateTime);

#[derive(sqlx::FromRow)]
struct Series {
    starts_at: NaiveDateTime,
    ends_at: NaiveDateTime,
    all_day: bool,
    timezone: Option<String>,
    recurrence: Option<String>,
    excluded_dates: String,
}

impl Series {
    async fn find(
        conn: &mut PgConnection,
        account: Uuid,
        id: Uuid,
        lock: &str,
    ) -> Result<Option<Self>, sqlx::Error> {
        sqlx::query_as(&format!(
            "SELECT starts_at, ends_at, all_day, timezone, recurrence, excluded_dates \
             FROM calendar_events WHERE id = $1 AND account_id = $2 {lock}"
        ))
        .bind(id)
        .bind(account)
        .fetch_optional(conn)
        .await
    }

    /// Its occurrence on `day`, a date on its own clock.
    fn on(&self, day: NaiveDate, home: Tz) -> Option<Times> {
        let rule = self.recurrence.as_deref();
        rule.and_then(Rule::parse)?;
        let zone = recurrence::zone(self.timezone.as_deref(), home);
        let midnight = |day: NaiveDate| time::local(zone, day.and_time(NaiveTime::MIN));
        recurrence::occurrences(
            rule,
            &self.excluded_dates,
            (self.starts_at, self.ends_at),
            self.all_day,
            (midnight(day), midnight(day.succ_opt()?)),
            zone,
        )
        .into_iter()
        .find(|(start, _)| time::date_in(*start, zone) == day)
    }
}

/// A move that waits from this conversation or an earlier run of the workflow.
#[derive(sqlx::FromRow)]
pub(super) struct Move {
    skip: Uuid,
    create: Uuid,
    run: Uuid,
    day: NaiveDate,
    moves: Value,
}

/// What a change means for the moves of its series that wait already.
#[derive(Default)]
pub(super) struct Earlier {
    /// The halves that it takes the place of.
    pub(super) replaced: Vec<Uuid>,
    /// The move whose skip the new event takes over.
    pub(super) kept: Option<Move>,
}

/// How the call `tool` with `args`, not yet proposed, bears on the moves that
/// wait, with those that it names itself (`named`), from any conversation: one
/// about the same date replaces that move, and every other one stays.
/// Their dates are left out of a list of skipped dates, as each move skips its
/// own. `Err` when the list names only dates of several moves.
pub(super) async fn earlier(
    conn: &mut PgConnection,
    ws: &Ws,
    run: Uuid,
    (tool, named): (&str, &[Uuid]),
    args: &mut Map<String, Value>,
) -> Result<Result<Earlier, String>, sqlx::Error> {
    let mut found = Earlier::default();
    let skips = tool == "events_update";
    let Some(series) = record(args, if skips { "id" } else { "series_id" }) else {
        return Ok(Ok(found));
    };
    let mut waiting: Vec<Move> = sqlx::query_as(
        "SELECT s.id AS skip, c.id AS create, c.ai_run_id AS run, \
           (c.moves->>'on')::date AS day, c.moves \
         FROM ai_actions c JOIN ai_actions s ON s.moved_with = c.id \
         JOIN ai_runs r ON r.id = c.ai_run_id JOIN ai_runs me ON me.id = $1 \
         WHERE c.status = 'proposed' AND c.user_id = me.user_id AND c.moves->>'series' = $2 \
         AND NOT r.context ? 'replay' AND (r.id = me.id \
           OR r.conversation_id = me.conversation_id OR r.workflow_id = me.workflow_id \
           OR c.id = ANY($3))",
    )
    .bind(run)
    .bind(series.to_string())
    .bind(named)
    .fetch_all(&mut *conn)
    .await?;
    if !skips {
        let day = date(args.get("original_date"));
        waiting.retain(|m| Some(m.day) == day && m.run != run);
        found.kept = waiting.pop();
        found.replaced = found.kept.iter().map(|m| m.create).collect();
        return Ok(Ok(found));
    }
    let Some(sent) = dates(args.get("excluded_dates")) else {
        return Ok(Ok(found));
    };
    waiting.retain(|m| sent.contains(&m.day));
    if waiting.is_empty() {
        return Ok(Ok(found));
    }
    let Some(series) = Series::find(conn, ws.account_id, series, "").await? else {
        return Ok(Ok(found));
    };
    let now = excluded(&series.excluded_dates);
    let known = |day: &NaiveDate| waiting.iter().any(|m| m.day == *day);
    if args.len() == 2 && sent.iter().all(|day| now.contains(day) || known(day)) {
        let [old] = waiting.as_slice() else {
            return Ok(Err(
                "Not done: these dates each wait to be moved already. Send excluded_dates with only the date you want to change."
                    .into(),
            ));
        };
        found.replaced.push(old.skip);
        if old.run != run {
            found.replaced.push(old.create);
        }
        return Ok(Ok(found));
    }
    let own: Vec<String> = sent
        .iter()
        .filter(|day| !known(day))
        .map(NaiveDate::to_string)
        .collect();
    args.insert("excluded_dates".into(), json!(own));
    Ok(Ok(found))
}

/// Gives the skip of `old`, whose new event was replaced, to the new event
/// `create` of `run`.
pub(super) async fn keep_skip(
    conn: &mut PgConnection,
    old: &Move,
    create: Uuid,
    run: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE ai_actions SET moves = $2 WHERE id = $1")
        .bind(create)
        .bind(&old.moves)
        .execute(&mut *conn)
        .await?;
    sqlx::query(
        "UPDATE ai_actions SET moved_with = $2, ai_run_id = $3 \
         WHERE id = $1 AND status = 'proposed'",
    )
    .bind(old.skip)
    .bind(create)
    .bind(run)
    .execute(conn)
    .await?;
    Ok(())
}

/// The dates of `series` that accepted moves skip, with `since` only those
/// accepted after that run began, which its changes can't know of, and none that
/// the run saved itself.
async fn accepted(
    conn: &mut PgConnection,
    account: Uuid,
    series: Uuid,
    since: Option<Uuid>,
) -> Result<Vec<NaiveDate>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT (moves->>'on')::date FROM ai_actions WHERE account_id = $1 \
         AND status = 'applied' AND moves->>'series' = $2 AND ($3::uuid IS NULL \
           OR applied_at > (SELECT created_at FROM ai_runs WHERE id = $3) \
             AND (ai_run_id <> $3 OR NOT moves ? 'saved'))",
    )
    .bind(account)
    .bind(series.to_string())
    .bind(since)
    .fetch_all(conn)
    .await
}

/// The dates of `series` that `run` brings back: it deletes the event in place
/// of each.
async fn restored(
    conn: &mut PgConnection,
    account: Uuid,
    series: Uuid,
    run: Uuid,
) -> Result<Vec<NaiveDate>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT COALESCE(e.original_date, (a.undo#>>'{attrs,original_date}')::date) \
         FROM ai_actions a LEFT JOIN calendar_events e \
           ON e.account_id = a.account_id AND e.id::text = lower(btrim(a.arguments->>'id')) \
         WHERE a.ai_run_id = $3 AND a.account_id = $1 AND a.tool = 'events_delete' \
         AND a.status IN ('proposed', 'applied') \
         AND COALESCE(e.series_id::text, a.undo#>>'{attrs,series_id}') = $2::text \
         AND COALESCE(e.original_date::text, a.undo#>>'{attrs,original_date}') IS NOT NULL",
    )
    .bind(account)
    .bind(series)
    .bind(run)
    .fetch_all(conn)
    .await
}

/// Before an update of `run` that skips one more date is saved: its list keeps
/// the dates moved since the run began.
pub(super) async fn keep_accepted(
    conn: &mut PgConnection,
    ws: &Ws,
    run: Uuid,
    args: &mut Map<String, Value>,
) -> Result<(), sqlx::Error> {
    let Some((id, mut sent)) = record(args, "id").zip(dates(args.get("excluded_dates"))) else {
        return Ok(());
    };
    let Some(series) = Series::find(conn, ws.account_id, id, "FOR UPDATE").await? else {
        return Ok(());
    };
    let now = excluded(&series.excluded_dates);
    if sent.iter().all(|day| now.contains(day)) {
        return Ok(());
    }
    let mut moved = accepted(conn, ws.account_id, id, Some(run)).await?;
    moved.retain(|day| now.contains(day) && !sent.contains(day));
    if moved.is_empty() {
        return Ok(());
    }
    sent.extend(moved);
    let sent: Vec<String> = sent.iter().map(NaiveDate::to_string).collect();
    args.insert("excluded_dates".into(), json!(sent));
    Ok(())
}

/// Locks every change that [`pair`] can join or part, and `action`, before any
/// other change is locked.
pub(super) async fn lock(
    conn: &mut PgConnection,
    (user, account): (Uuid, Uuid),
    action: Option<Uuid>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "SELECT id FROM ai_actions WHERE user_id = $1 AND account_id = $2 AND status = 'proposed' \
         AND (id = $3 OR tool IN ('events_update', 'events_create') AND NOT suggested) \
         ORDER BY id FOR UPDATE",
    )
    .bind(user)
    .bind(account)
    .bind(action)
    .execute(conn)
    .await?;
    Ok(())
}

/// Finds the moved dates among the waiting changes of `run`, again after each
/// change to its events: an update that sets nothing but the skipped dates and
/// adds one, with the one new event that replaces that date of that event. The
/// run's earlier updates count as made. Two that are a move stay one while they
/// name the same date, whatever the event has become since. An update that also
/// brings a date back shows by itself.
pub(super) async fn pair(conn: &mut PgConnection, ws: &Ws, run: Uuid) -> Result<(), sqlx::Error> {
    let waiting: Vec<(Uuid, String, Value, Option<NaiveDate>)> = sqlx::query_as(
        "SELECT a.id, a.tool, a.arguments, (SELECT (c.moves->>'on')::date FROM ai_actions c \
           WHERE c.id = a.moved_with) \
         FROM ai_actions a WHERE a.ai_run_id = $1 AND a.status = 'proposed' \
         AND a.agent_pending IS NULL AND a.remote_mcp_server_id IS NULL \
         AND a.tool IN ('events_update', 'events_create') \
         ORDER BY a.created_at, a.id",
    )
    .bind(run)
    .fetch_all(&mut *conn)
    .await?;
    let of = |tool: &str| {
        waiting
            .iter()
            .filter(move |(_, name, ..)| name == tool)
            .filter_map(|(id, _, args, on)| Some((*id, args.as_object()?, *on)))
            .collect::<Vec<_>>()
    };
    let new = of("events_create");
    let mut earlier: HashMap<Uuid, Vec<NaiveDate>> = HashMap::new();
    let mut found = Vec::new();
    for (update, args, before) in of("events_update") {
        let Some((id, sent)) = record(args, "id").zip(dates(args.get("excluded_dates"))) else {
            continue;
        };
        let skipped = earlier.entry(id).or_default();
        let added: Vec<NaiveDate> = sent
            .iter()
            .filter(|day| !skipped.contains(day))
            .copied()
            .collect();
        skipped.extend(&sent);
        if args.len() != 2 || added.is_empty() {
            continue;
        }
        let Some(series) = Series::find(conn, ws.account_id, id, "").await? else {
            continue;
        };
        let now = excluded(&series.excluded_dates);
        let moved_before = accepted(conn, ws.account_id, id, None).await?;
        let back = restored(conn, ws.account_id, id, run).await?;
        if now
            .iter()
            .any(|day| back.contains(day) && !sent.contains(day))
        {
            continue;
        }
        let kept = |day: &NaiveDate| sent.contains(day) || moved_before.contains(day);
        let mut added = added.into_iter().filter(|day| !now.contains(day));
        let day = match (before, added.next(), added.next()) {
            (Some(day), ..) => day,
            (None, Some(day), None) if now.iter().all(kept) => day,
            _ => continue,
        };
        let mut replaces = new.iter().filter(|(_, args, _)| {
            record(args, "series_id") == Some(id) && date(args.get("original_date")) == Some(day)
        });
        let (Some((create, args, _)), None) = (replaces.next(), replaces.next()) else {
            continue;
        };
        let mut moves = series
            .on(day, ws.home)
            .and_then(|was| moved(&series, was, args, ws.home));
        if let Some(moves) = &mut moves {
            moves["id"] = json!(update.to_string());
            moves["series"] = json!(id.to_string());
            moves["on"] = json!(day.to_string());
        } else if before.is_none() {
            continue;
        }
        found.push((update, *create, moves));
    }
    let halves: Vec<Uuid> = found.iter().flat_map(|(a, b, _)| [*a, *b]).collect();
    sqlx::query(
        "UPDATE ai_actions SET moved_with = NULL, moves = NULL WHERE ai_run_id = $1 \
         AND status = 'proposed' AND (moved_with IS NOT NULL OR moves IS NOT NULL) \
         AND id <> ALL($2)",
    )
    .bind(run)
    .bind(&halves)
    .execute(&mut *conn)
    .await?;
    for (update, create, moves) in found {
        sqlx::query("UPDATE ai_actions SET moves = COALESCE($2, moves) WHERE id = $1")
            .bind(create)
            .bind(moves)
            .execute(&mut *conn)
            .await?;
        sqlx::query("UPDATE ai_actions SET moved_with = $2 WHERE id = $1")
            .bind(update)
            .bind(create)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

/// The other half of each of `ids`, which another change replaced or which are
/// saved without it, is a change of its own again.
pub(super) async fn part(conn: &mut PgConnection, ids: &[Uuid]) -> Result<(), sqlx::Error> {
    sqlx::query(&format!(
        "UPDATE ai_actions SET moved_with = NULL, moves = NULL WHERE {WITH_HALVES}"
    ))
    .bind(ids)
    .execute(conn)
    .await?;
    Ok(())
}

/// Joins the skipped date and the new event in its place that `run` saved at
/// once, each already saved by itself, so that the lists show one line. As in
/// [`pair`], the skip sets nothing else, and only one new event is for its date.
/// The changes stay saved when this fails.
pub(super) async fn join_saved(pool: &PgPool, ws: &Ws, run: Uuid) {
    if let Err(error) = join(pool, ws, run).await {
        tracing::warn!(%run, %error, "a moved date could not be joined for the lists");
    }
}

async fn join(pool: &PgPool, ws: &Ws, run: Uuid) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    let rows: Vec<(Uuid, String, Value, Option<Value>, bool)> = sqlx::query_as(
        "SELECT id, tool, arguments, undo, status = 'applied' AND moves IS NULL \
           AND moved_with IS NULL AND undo IS NOT NULL FROM ai_actions \
         WHERE ai_run_id = $1 AND account_id = $2 AND status IN ('applied', 'proposed') \
         AND remote_mcp_server_id IS NULL AND tool IN ('events_update', 'events_create') \
         ORDER BY id FOR UPDATE",
    )
    .bind(run)
    .bind(ws.account_id)
    .fetch_all(&mut *tx)
    .await?;
    for (skip, _, args, undo, free) in rows.iter().filter(|row| row.1 == "events_update") {
        let (Some(args), Some(undo), true) = (args.as_object(), undo, *free) else {
            continue;
        };
        let (Some(series), Some(after)) = (record(args, "id"), undo["dates"].as_str()) else {
            continue;
        };
        let was = excluded(undo["attrs"]["excluded_dates"].as_str().unwrap_or_default());
        let after = excluded(after);
        let mut added = after.iter().filter(|day| !was.contains(day));
        let (Some(day), None) = (added.next(), added.next()) else {
            continue;
        };
        if undo["after"].as_object().is_none_or(|set| set.len() != 1)
            || was.iter().any(|day| !after.contains(day))
        {
            continue;
        }
        let mut made = rows.iter().filter(|(_, tool, args, ..)| {
            args.as_object().is_some_and(|args| {
                tool == "events_create"
                    && record(args, "series_id") == Some(series)
                    && date(args.get("original_date")) == Some(*day)
            })
        });
        let (Some((create, _, new, _, true)), None) = (made.next(), made.next()) else {
            continue;
        };
        let Some(mut event) = Series::find(&mut tx, ws.account_id, series, "").await? else {
            continue;
        };
        event.excluded_dates.clear();
        let moves = event
            .on(*day, ws.home)
            .zip(new.as_object())
            .and_then(|(was, new)| moved(&event, was, new, ws.home));
        let Some(mut moves) = moves else { continue };
        moves["id"] = json!(skip.to_string());
        moves["series"] = json!(series.to_string());
        moves["on"] = json!(day.to_string());
        moves["saved"] = json!(true);
        sqlx::query(
            "UPDATE ai_actions SET moves = CASE WHEN id = $1 THEN $3::jsonb END, \
               moved_with = CASE WHEN id = $2 THEN $1 END WHERE id IN ($1, $2)",
        )
        .bind(create)
        .bind(skip)
        .bind(moves)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await
}

/// Whether the event `id` still repeats on each of `days`, skipped or not.
pub(super) async fn repeats_on(
    conn: &mut PgConnection,
    ws: &Ws,
    id: &str,
    days: &[NaiveDate],
) -> Result<bool, sqlx::Error> {
    let Ok(id) = Uuid::parse_str(id) else {
        return Ok(false);
    };
    let Some(mut series) = Series::find(conn, ws.account_id, id, "").await? else {
        return Ok(false);
    };
    series.excluded_dates.clear();
    Ok(days.iter().all(|day| series.on(*day, ws.home).is_some()))
}

/// The dates that the event skips once the move `create` is accepted: those it
/// skips now and the moved one. `None` when it no longer has that date.
pub(super) async fn skips(
    conn: &mut PgConnection,
    ws: &Ws,
    create: Uuid,
) -> Result<Option<Value>, sqlx::Error> {
    let moves: Option<Value> = sqlx::query_scalar("SELECT moves FROM ai_actions WHERE id = $1")
        .bind(create)
        .fetch_one(&mut *conn)
        .await?;
    let moves = moves.as_ref().and_then(Value::as_object);
    let Some((id, day)) = moves.and_then(|m| record(m, "series").zip(date(m.get("on")))) else {
        return Ok(None);
    };
    let Some(series) = Series::find(conn, ws.account_id, id, "FOR UPDATE").await? else {
        return Ok(None);
    };
    Ok(series.on(day, ws.home).map(|_| {
        let days = excluded(&series.excluded_dates);
        json!(
            days.iter()
                .chain([&day])
                .map(NaiveDate::to_string)
                .collect::<Vec<_>>()
        )
    }))
}

/// The days a title names, and the times where they change: `at` for new clock
/// times, `all_day` for an event that had times, `until` for a last day when it
/// lasts another number of days. With `at` or `all_day`, `was` has the clock
/// times until now, none for an event that was all day. `old` and `new` are the
/// times themselves, but of an all-day event, for a calendar shown in another zone.
fn moved(series: &Series, was: Times, args: &Map<String, Value>, home: Tz) -> Option<Value> {
    let own = args.get("timezone").and_then(Value::as_str);
    let zone = recurrence::zone(own, home);
    let read = |key: &str| {
        let at = args.get(key).filter(|at| params::present(at))?;
        time::parse_time(&params::to_s(at), zone)
    };
    let start = read("starts_at")?;
    let end = read("ends_at").unwrap_or(start);
    let all_day = args.get("all_day").and_then(params::boolean) == Some(true);
    let days = |times: Times, all_day: bool, timezone: Option<&str>| {
        if all_day {
            return recurrence::all_day_days(times, recurrence::zone(timezone, home));
        }
        (time::date_in(times.0, home), time::date_in(times.1, home))
    };
    let (from, was_last) = days(was, series.all_day, series.timezone.as_deref());
    let (to, last) = days((start, end), all_day, own);
    let mut out = json!({ "from": from.to_string(), "to": to.to_string() });
    let times = |(start, end): Times| [start, end].map(|at| time::json(at, Tz::UTC));
    if !series.all_day {
        out["old"] = json!(times(was));
    }
    if !all_day {
        out["new"] = json!(times((start, end)));
    }
    let length = |first: NaiveDate, last: NaiveDate| -> TimeDelta { last - first };
    let clock = |(start, end): Times| {
        [start, end].map(|at| time::wall(at, home).format("%H:%M").to_string())
    };
    if all_day {
        if !series.all_day {
            out["all_day"] = json!(true);
            out["was"] = json!(clock(was));
        }
        if last > to && (!series.all_day || length(from, was_last) != length(to, last)) {
            out["until"] = json!(last.to_string());
        }
        return Some(out);
    }
    if series.all_day
        || clock(was) != clock((start, end))
        || length(from, was_last) != length(to, last)
    {
        out["at"] = json!(clock((start, end)));
        out["was"] = if series.all_day {
            json!([])
        } else {
            json!(clock(was))
        };
    }
    Some(out)
}

fn record(args: &Map<String, Value>, key: &str) -> Option<Uuid> {
    Uuid::parse_str(args.get(key)?.as_str()?.trim()).ok()
}

fn date(value: Option<&Value>) -> Option<NaiveDate> {
    time::parse_date(value?.as_str()?.trim())
}

/// A list of dates as the model can send it: a list, or text with commas.
/// `None` when any of it is no date.
fn dates(value: Option<&Value>) -> Option<Vec<NaiveDate>> {
    let text = match value? {
        Value::Array(days) => days
            .iter()
            .map(Value::as_str)
            .collect::<Option<Vec<_>>>()?
            .join(","),
        Value::String(days) => days.clone(),
        _ => return None,
    };
    text.split(',')
        .map(|day| time::parse_date(day.trim()))
        .collect()
}
