//! The times of a task that has several. The next one is the task's own
//! `scheduled_at` and `duration_minutes`; the others are in `other_times` of
//! the same row. A time is in one of the two, never both.
use aquamarine_core::api::tasks::{Task, TaskTime};
use axum::Json;
use axum::extract::{Path, State};
use chrono::{DateTime, Datelike, NaiveDateTime, TimeDelta, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::{
    COLUMNS, Fields, Stored, TasksController, Ws, find_for_update, lock_for_move, one,
    reopen_by_hand, rows, save, tried,
};
use crate::auth::Ctx;
use crate::changes::Changes;
use crate::params::{self, Params, Patch};
use crate::queue::Failure;
use crate::{ApiError, AppState, time};

/// The most times one task has, the next one included.
pub(super) const LIMIT: usize = 50;
pub(super) const REPEATS: &str = "A task that repeats has one time";
/// How long a task keeps no next time after a client that knows of one cleared
/// it. Until then the same request, sent again, clears no second one.
const CLEARED: TimeDelta = TimeDelta::minutes(5);
/// Whether a task has a time in `$2..=$3` beside its next one. Follows
/// `scheduled_at BETWEEN $2 AND $3 `.
pub(crate) const OR_OTHER_IN_RANGE: &str = "OR (other_times <> '[]' AND EXISTS (SELECT 1 FROM \
    jsonb_array_elements(other_times) o WHERE (o->>'starts_at')::timestamptz AT TIME ZONE 'UTC' \
    BETWEEN $2 AND $3))";

/// A time in `tasks.other_times`.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub(crate) struct Time {
    pub(crate) id: Uuid,
    starts_at: DateTime<Utc>,
    minutes: Option<i64>,
    pub(crate) done: bool,
}

impl Time {
    pub(crate) fn starts(&self) -> NaiveDateTime {
        self.starts_at.naive_utc()
    }

    fn ends(&self, ws: &Ws) -> NaiveDateTime {
        self.starts() + TimeDelta::minutes(self.minutes.unwrap_or(ws.default_minutes))
    }

    pub(super) fn json(&self, ws: &Ws) -> TaskTime {
        TaskTime {
            id: self.id.to_string(),
            starts_at: time::json(self.starts(), ws.zone),
            ends_at: time::json(self.ends(ws), ws.zone),
            minutes: self.minutes,
            done: self.done,
        }
    }
}

impl Stored {
    /// The id of the time in `scheduled_at`.
    pub(crate) fn time_id(&self) -> Uuid {
        self.f.time_id.unwrap_or(self.id)
    }

    /// The time in `scheduled_at`, unticked.
    pub(crate) fn next_time(&self) -> Option<Time> {
        Some(Time {
            id: self.time_id(),
            starts_at: self.f.scheduled_at?.and_utc(),
            minutes: self.f.duration_minutes,
            done: false,
        })
    }

    pub(crate) fn take_next(&mut self) -> Option<Time> {
        let next = self.next_time()?;
        self.f.scheduled_at = None;
        self.f.time_id = None;
        Some(next)
    }

    fn put_next(&mut self, next: Time) {
        self.f.scheduled_at = Some(next.starts());
        self.f.duration_minutes = next.minutes;
        self.f.time_id = (next.id != self.id).then_some(next.id);
        self.f.duration_before_focus = None;
    }

    /// The unticked times that are not in `scheduled_at`.
    fn open_others(&self) -> impl Iterator<Item = &Time> {
        self.f.other_times.iter().filter(|t| !t.done)
    }

    /// Puts the earliest unticked time that has not ended in `scheduled_at`,
    /// and what was there among the others. With none ahead the one there
    /// stays, or the last of the others takes an empty place.
    pub(crate) fn settle(&mut self, ws: &Ws, now: NaiveDateTime) {
        if self.closed() || self.open_others().next().is_none() {
            return;
        }
        let current = self.next_time();
        let ahead = |t: &&Time| t.ends(ws) > now;
        let best = current
            .iter()
            .chain(self.open_others())
            .filter(ahead)
            .min_by_key(|t| t.starts())
            .or(current.as_ref())
            .or_else(|| self.open_others().max_by_key(|t| t.starts()))
            .cloned();
        if let Some(best) = best
            && Some(best.id) != current.map(|c| c.id)
        {
            let was = self.take_next();
            self.f.other_times.retain(|t| t.id != best.id);
            self.f.other_times.extend(was);
            self.put_next(best);
        }
        self.f.other_times.sort_by_key(|t| (t.starts(), t.id));
    }

    /// Before a save over `before`. A writer that names no time can send
    /// another time of the task as `scheduled_at`, as a full save or a retry
    /// does: that changes nothing. When it clears `scheduled_at`, no other
    /// time takes the place for [`CLEARED`].
    pub(super) fn keep_times(&mut self, before: &Fields) {
        let named = self.names_time;
        let f = &mut self.f;
        if f.other_times.is_empty() {
            return;
        }
        if !named
            && f.scheduled_at != before.scheduled_at
            && f.time_id == before.time_id
            && f.scheduled_at
                .is_some_and(|at| f.other_times.iter().any(|t| t.starts() == at))
        {
            f.scheduled_at = before.scheduled_at;
            f.duration_minutes = before.duration_minutes;
        }
        if f.scheduled_at.is_none() {
            f.time_id = None;
        } else if self.f.other_times.iter().any(|t| t.id == self.time_id()) {
            // A time set in the empty place while another has the task's id.
            self.f.time_id = Some(Uuid::new_v4());
        }
    }

    /// Whether Postgres, which reads the other times as text, can read them.
    pub(super) fn readable_times(&self) -> bool {
        let years = 1..=9999;
        let mut times = self.f.other_times.iter();
        times.all(|t| years.contains(&t.starts().year()))
    }

    /// Gives the task the times of `from`, which is merged into it: the next
    /// one too, unless it is already this task's or `from` has just that one.
    /// Answers those that it can't take.
    pub(crate) fn merge_times(&mut self, from: &Stored) -> Vec<NaiveDateTime> {
        let mut left = Vec::new();
        if from.f.other_times.is_empty() {
            return left;
        }
        let taken = from
            .next_time()
            .into_iter()
            .chain(from.f.other_times.iter().cloned());
        for t in taken {
            let same = self.f.scheduled_at == Some(t.starts())
                || self.f.other_times.iter().any(|o| o.starts() == t.starts());
            if same {
                continue;
            }
            if self.f.recurrence.is_none() && self.f.other_times.len() + 1 < LIMIT {
                self.f.other_times.push(t);
            } else {
                left.push(t.starts());
            }
        }
        left
    }

    /// Adds a time. One that the task has already, by its id, is left as is.
    fn add_time(&mut self, new: Time) -> Result<(), ApiError> {
        let known = self.next_time().is_some_and(|t| t.id == new.id)
            || self.f.other_times.iter().any(|t| t.id == new.id);
        if known {
            return Ok(());
        }
        if self.f.other_times.is_empty() && self.f.scheduled_at.is_none() && !new.done {
            self.put_next(new);
            return Ok(());
        }
        if self.f.recurrence.is_some() {
            return Err(params::invalid(&[REPEATS.into()]));
        }
        if self.f.other_times.len() + usize::from(self.f.scheduled_at.is_some()) >= LIMIT {
            return Err(params::invalid(&[format!(
                "A task can have at most {LIMIT} times"
            )]));
        }
        self.f.other_times.push(new);
        Ok(())
    }

    /// Removes time `id`; the next one takes its place.
    pub(crate) fn remove_time(&mut self, id: Uuid, ws: &Ws) {
        if self.f.scheduled_at.is_some() && self.time_id() == id {
            self.take_next();
            self.settle(ws, time::now());
        } else {
            self.f.other_times.retain(|t| t.id != id);
        }
    }

    /// Whether `id` names no time of a task that has others: a change of it
    /// comes from a device that hasn't heard that the time is gone.
    pub(super) fn time_gone(&self, id: Uuid) -> bool {
        let next = self.f.scheduled_at.is_some().then(|| self.time_id());
        let mut ids = next
            .into_iter()
            .chain(self.f.other_times.iter().map(|t| t.id))
            .peekable();
        ids.peek().is_some() && ids.all(|known| known != id)
    }

    /// Changes the start or length of time `id`, one of `other_times`.
    pub(super) fn change_other(
        &mut self,
        id: Uuid,
        starts: Option<NaiveDateTime>,
        minutes: Option<Option<i64>>,
    ) {
        if let Some(t) = self.f.other_times.iter_mut().find(|t| t.id == id) {
            t.starts_at = starts.map_or(t.starts_at, |at| at.and_utc());
            t.minutes = minutes.unwrap_or(t.minutes);
        }
    }

    /// The task once for each of its times, that time in `scheduled_at` and
    /// the rest in `other_times`. A ticked one reads as done. A closed task
    /// leaves out the times after the day it was closed on.
    pub(crate) fn at_times(self, ws: &Ws) -> Vec<Stored> {
        if self.f.other_times.is_empty() {
            return vec![self];
        }
        let closed = self
            .closed()
            .then(|| time::date_in(self.f.completed_at.unwrap_or(self.updated_at), ws.zone));
        let mut all = self.f.other_times.clone();
        all.extend(self.next_time());
        all.sort_by_key(|t| (t.starts(), t.id));
        all.iter()
            .filter(|t| {
                t.done || closed.is_none_or(|day| time::date_in(t.starts(), ws.zone) <= day)
            })
            .map(|t| {
                let mut at = self.clone();
                at.put_next(t.clone());
                at.f.other_times = all.iter().filter(|o| o.id != t.id).cloned().collect();
                if t.done {
                    at.f.status = aquamarine_core::api::tasks::Status::Done;
                }
                at
            })
            .collect()
    }
}

/// `tasks` once for each time in `from..=to`, by start.
pub(crate) fn in_range(
    tasks: Vec<Stored>,
    ws: &Ws,
    (from, to): (NaiveDateTime, NaiveDateTime),
) -> Vec<Stored> {
    let mut all: Vec<Stored> = tasks
        .into_iter()
        .flat_map(|t| t.at_times(ws))
        .filter(|t| t.f.scheduled_at.is_some_and(|at| (from..=to).contains(&at)))
        .collect();
    all.sort_by_key(|t| t.f.scheduled_at);
    all
}

/// Whether a focus session on the task runs. Its next time then stays, also
/// once it has ended: it is the one that the session's Done ticks, and the
/// session can still make it longer.
pub(super) async fn in_focus(conn: &mut PgConnection, task: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM focus_sessions WHERE task_id = $1 AND ended_at IS NULL)",
    )
    .bind(task)
    .fetch_one(conn)
    .await
}

/// Moves on the tasks whose next time has ended while another is ahead, once
/// a minute, and those left without a next time for [`CLEARED`]. One in a
/// running focus session waits ([`in_focus`]).
pub(crate) async fn settle_due(pool: &PgPool) -> Result<(), Failure> {
    let now = time::now();
    let found: Vec<(Uuid, Uuid, Value)> = sqlx::query_as(
        "SELECT t.id, t.account_id, a.preferences FROM tasks t JOIN accounts a ON a.id = t.account_id \
         WHERE t.other_times <> '[]' AND (t.scheduled_at IS NOT NULL OR t.updated_at <= $2) \
         AND t.status NOT IN ('done', 'wont_do') \
         AND EXISTS (SELECT 1 FROM jsonb_array_elements(t.other_times) o \
           WHERE NOT (o->>'done')::boolean \
           AND CASE WHEN t.scheduled_at IS NULL \
             THEN (o->>'starts_at')::timestamptz AT TIME ZONE 'UTC' > $1 \
             ELSE (o->>'starts_at')::timestamptz AT TIME ZONE 'UTC' > $1 - interval '1 day' \
             AND (t.scheduled_at <= $1 \
               OR (o->>'starts_at')::timestamptz AT TIME ZONE 'UTC' < t.scheduled_at) END) \
         AND NOT EXISTS (SELECT 1 FROM focus_sessions f WHERE f.task_id = t.id AND f.ended_at IS NULL)",
    )
    .bind(now)
    .bind(now - CLEARED)
    .fetch_all(pool)
    .await?;
    for (id, account, preferences) in found {
        // One that can't be saved doesn't hold back the others, or the reminders.
        if let Err(error) = move_on(pool, account, id, &preferences, now).await {
            tracing::warn!(%id, ?error, "a task's next time was not moved on");
        }
    }
    Ok(())
}

async fn move_on(
    pool: &PgPool,
    account: Uuid,
    id: Uuid,
    preferences: &Value,
    now: NaiveDateTime,
) -> Result<(), ApiError> {
    let ws = Ws::of_account(account, preferences);
    let mut tx = pool.begin().await?;
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM tasks WHERE id = $1 FOR UPDATE SKIP LOCKED"
    ))
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let Some(before) = rows(&row)?.pop() else {
        return Ok(());
    };
    // Cleared since it was found.
    if before.f.scheduled_at.is_none() && before.updated_at > now - CLEARED {
        return Ok(());
    }
    let mut task = before.clone();
    task.settle(&ws, now);
    if task.f == before.f {
        return Ok(());
    }
    let mut changes = Changes::new(account);
    save(&mut tx, &mut changes, &ws, &before, task, None).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(pool);
    Ok(())
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct TimePatch {
    starts_at: Patch<String>,
    minutes: Patch<i64>,
    done: Option<bool>,
}

impl TimePatch {
    /// The start, length and tick that were sent.
    #[allow(clippy::type_complexity)]
    fn read(
        self,
        ws: &Ws,
    ) -> Result<(Option<NaiveDateTime>, Option<Option<i64>>, Option<bool>), ApiError> {
        let starts = match self.starts_at.sent() {
            Some(at) => Some(
                params::filled(at)
                    .and_then(|at| time::parse_time(&at, ws.zone))
                    .ok_or_else(|| params::invalid(&["Starts at is not a time".into()]))?,
            ),
            None => None,
        };
        let minutes = self.minutes.sent();
        if minutes.flatten().is_some_and(|m| !(1..=1440).contains(&m)) {
            return Err(params::invalid(&["Minutes must be in 1..1440".into()]));
        }
        Ok((starts, minutes, self.done))
    }
}

enum Change {
    Add,
    Update(String),
    Remove(String),
}

/// One change to a task's times, which answers the task.
async fn write(
    ctx: &Ctx<TasksController>,
    state: &AppState,
    task: &str,
    params: &Params,
    change: &Change,
) -> Result<Json<Task>, ApiError> {
    let ws = Ws::of(ctx);
    let named = |id: &str| Uuid::parse_str(id).map_err(|_| ApiError::not_found());
    let p: TimePatch = params.parse()?;
    let (starts, minutes, done) = p.read(&ws)?;
    let mut tx = state.pool.begin().await?;
    let mut changes = Changes::new(ws.account_id);
    lock_for_move(&mut tx, &ws, task, None, done.is_some()).await?;
    let before = find_for_update(&mut tx, &ws, task).await?;
    let mut task = before.clone();
    task.names_time = true;
    // Reopens the task as a whole once its times are saved, as its own save.
    let mut reopens = false;
    match change {
        Change::Add => {
            let id = super::super::client_ids::requested(params)?.unwrap_or_else(Uuid::new_v4);
            let starts =
                starts.ok_or_else(|| params::invalid(&["Starts at is not a time".into()]))?;
            let new = Time {
                id,
                starts_at: starts.and_utc(),
                minutes: minutes.flatten(),
                done: done.unwrap_or(false),
            };
            task.add_time(new)?;
        }
        Change::Remove(id) => task.remove_time(named(id)?, &ws),
        Change::Update(id) => {
            let id = named(id)?;
            let is_next = task.f.scheduled_at.is_some() && task.time_id() == id;
            if !is_next && !task.f.other_times.iter().any(|t| t.id == id) {
                // Not a 404, which tells the app that the task is gone.
                return Err(params::invalid(&["This time was removed".into()]));
            }
            if is_next {
                task.f.scheduled_at = starts.or(task.f.scheduled_at);
                task.f.duration_minutes = minutes.unwrap_or(task.f.duration_minutes);
                task.f.estimated_minutes = minutes.flatten().or(task.f.estimated_minutes);
            } else {
                task.change_other(id, starts, minutes);
            }
            // A tick never finishes the task: another device can have removed
            // the later time for whose sake this one alone was ticked.
            if is_next && done == Some(true) && !before.closed() {
                let ticked = task.take_next().map(|t| Time { done: true, ..t });
                task.f.other_times.extend(ticked);
            } else if let Some(done) = done.filter(|done| !done || !before.closed()) {
                for t in task.f.other_times.iter_mut().filter(|t| t.id == id) {
                    t.done = done;
                }
                reopens = !done && before.closed();
            }
        }
    }
    if task.f.scheduled_at.is_none() || !in_focus(&mut tx, task.id).await? {
        task.settle(&ws, time::now());
    }
    let mut task = if task.f == before.f {
        task
    } else {
        save(&mut tx, &mut changes, &ws, &before, task, None).await?
    };
    if reopens {
        task = reopen_by_hand(&mut tx, &mut changes, &ws, &task).await?;
    }
    let body = one(&mut tx, &ws, &task).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(body))
}

/// `POST /tasks/:id/times`: `starts_at`, `minutes` and `done`. With a client's
/// own `id`, sent again it adds nothing.
pub(super) async fn create(
    ctx: Ctx<TasksController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Task>, ApiError> {
    tried(|| write(&ctx, &state, &id, &params, &Change::Add)).await
}

/// `PATCH /tasks/:id/times/:time_id`.
pub(super) async fn update(
    ctx: Ctx<TasksController>,
    State(state): State<AppState>,
    Path((id, time)): Path<(String, String)>,
    params: Params,
) -> Result<Json<Task>, ApiError> {
    let change = Change::Update(time);
    tried(|| write(&ctx, &state, &id, &params, &change)).await
}

/// `DELETE /tasks/:id/times/:time_id`. One that is gone already is no error.
pub(super) async fn destroy(
    ctx: Ctx<TasksController>,
    State(state): State<AppState>,
    Path((id, time)): Path<(String, String)>,
    params: Params,
) -> Result<Json<Task>, ApiError> {
    let change = Change::Remove(time);
    tried(|| write(&ctx, &state, &id, &params, &change)).await
}
