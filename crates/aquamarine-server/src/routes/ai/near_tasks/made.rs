//! `POST /ai/covers`: whether an open task covers a task or an event that the
//! app has just made on its own. The app names the open tasks near it, and the
//! member's model says which one covers it, if any. Sent back as `same_as`, that
//! task gets what it lacks and the new record goes, in one transaction: an app
//! that was closed meanwhile never asks for that, and both stay. The app sends
//! ids only, so the text of an encrypted record never comes here.
use std::time::Duration;

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::super::suggestions::structured;
use super::super::{internal, providers, require_ai_enabled};
use super::{
    ANOTHER, DATA, EVENT_QUESTION, EVENT_REMINDER, Given, Open, SAME_AS, TASK_QUESTION, as_task,
    day_in, nearest, open, several_days, text,
};
use crate::auth::{Controller, Ctx, Rule};
use crate::changes::Changes;
use crate::params::{self, Params};
use crate::routes::about::{self, Kind};
use crate::routes::tasks::{self, Fields, Locks, Ws};
use crate::routes::{calendar, sealed};
use crate::{ApiError, AppState, reminders, tags, time};

pub struct CoversController;

impl Controller for CoversController {
    const PATH: &'static str = "ai/covers";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new().route("/ai/covers", post(create))
}

const RATE: u32 = 20;
const RATE_WINDOW: Duration = Duration::from_secs(60);
const TOKENS: u32 = 2_048;
/// What an event can have that a task in its place could not take.
const ONLY_EVENT: &str = "location meeting_url description record_refs recurrence excluded_dates \
     series_id task_id extension_id ciphertext";

/// One of the two new records, and the open tasks near it or, to have it
/// taken away, the one that covers it.
#[derive(Deserialize, Default)]
#[serde(default)]
struct Sent {
    task_id: Option<Uuid>,
    event_id: Option<Uuid>,
    near: Vec<Uuid>,
    same_as: Option<Uuid>,
}

struct New<'a> {
    ws: &'a Ws,
    user: Uuid,
    id: Uuid,
    event: bool,
}

async fn create(
    ctx: Ctx<CoversController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    require_ai_enabled(&ctx.user)?;
    let sent: Sent = params.parse()?;
    let ws = Ws::of(&ctx);
    let new = New {
        ws: &ws,
        user: ctx.user.id,
        id: sent
            .event_id
            .or(sent.task_id)
            .ok_or_else(params::bad_request)?,
        event: sent.event_id.is_some(),
    };
    let mut tx = state.pool.begin().await?;
    for (collection, holds) in [("pages", true), ("calendar_events", new.event)] {
        let version = sealed::current_version(&mut tx, ws.account_id, collection).await?;
        if holds && version.is_some() {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                "This workspace is encrypted, so its records are not sent to a model.",
            ));
        }
    }
    if let Some(open) = sent.same_as {
        let mut changes = Changes::new(ws.account_id);
        let taken = new.take(&mut tx, &mut changes, open).await?;
        let events = changes.save(&mut tx).await?;
        tx.commit().await?;
        events.send(&state.pool);
        return Ok(Json(taken));
    }
    let mut args = new.args(&mut tx).await?;
    let near = new.fits(&mut tx, &args, &sent.near).await?;
    if near.is_empty() {
        return Ok(Json(json!({ "same_as": null })));
    }
    let chosen = providers::chosen(&mut tx, new.user).await?;
    let chosen = chosen.ok_or_else(ApiError::not_found)?;
    let provider = providers::load(&mut tx, chosen).await?;
    let provider = provider.ok_or_else(ApiError::not_found)?;
    tx.rollback().await?;
    if state
        .rate_limits
        .exceeded_for("ai/covers", None, Some(new.user), RATE, RATE_WINDOW)
    {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many requests. Try again in a minute.",
        ));
    }
    let ids: Vec<Uuid> = near.iter().map(|(task, _)| task.id).collect();
    args.remove(EVENT_REMINDER);
    let listed: Vec<Value> = near.iter().map(|(task, _)| task.json(true)).collect();
    let asked = json!({ "new": args, "open_tasks": listed }).to_string();
    let (kind, question) = if new.event {
        ("event", EVENT_QUESTION)
    } else {
        ("task", TASK_QUESTION)
    };
    let system = format!(
        "A person just wrote down the new {kind}. {question} If one does, give its id as \
         {SAME_AS}. If {ANOTHER}, give an empty {SAME_AS}. {DATA}"
    );
    let schema = json!({
        "type": "object",
        "additionalProperties": false,
        "required": [SAME_AS],
        "properties": { SAME_AS: { "type": "string" } },
    });
    let answer = tokio::task::spawn_blocking(move || {
        structured(&provider, &system, asked, "covers", schema, TOKENS, false)
    })
    .await
    .map_err(|_| internal("the covers request panicked"))?
    .map_err(|message| ApiError::new(StatusCode::BAD_GATEWAY, &message))?;
    let id = Uuid::parse_str(text(&answer, SAME_AS).trim()).ok();
    let id = id.filter(|id| ids.contains(id));
    Ok(Json(json!({ "same_as": id })))
}

impl New<'_> {
    /// The new record as `tasks_create` arguments. Empty once it was changed or
    /// something was linked to it, and when it has what they can't hold.
    async fn args(&self, conn: &mut PgConnection) -> Result<Map<String, Value>, ApiError> {
        let (account, zone) = (self.ws.account_id, self.ws.zone);
        let (kind, table) = if self.event {
            (Kind::Event, "FROM calendar_events t")
        } else {
            (
                Kind::Task,
                "AND NOT EXISTS (SELECT 1 FROM focus_sessions WHERE task_id = t.id) \
                 AND NOT EXISTS (SELECT 1 FROM calendar_events WHERE task_id = t.id) FROM tasks t",
            )
        };
        let untouched = sqlx::query_scalar(&format!(
            "SELECT updated_at = created_at \
             AND NOT EXISTS (SELECT 1 FROM ink WHERE account_id = t.account_id \
             AND target_kind = $3 AND target_id = t.id) \
             {table} WHERE account_id = $1 AND id = $2 FOR UPDATE OF t"
        ))
        .bind(account)
        .bind(self.id)
        .bind(kind.name())
        .fetch_optional(&mut *conn)
        .await?;
        if untouched != Some(true) || about::linked(conn, account, kind, self.id).await? {
            return Ok(Map::new());
        }
        if self.event {
            let mut event = calendar::created_event(conn, account, zone, self.id).await?;
            reminders::show_choices(conn, self.user, [&mut event]).await?;
            let title = text(&event, "title").to_lowercase();
            let event = event.as_object().cloned().unwrap_or_default();
            let has = |key: &str| event.get(key).is_some_and(params::present);
            let fits = event["source"] == json!("aquamarine")
                && !ONLY_EVENT.split_whitespace().any(has)
                // "dinner with sam"
                && !title.split_whitespace().any(|word| word == "with" || word == "w/")
                && !several_days(&event, zone);
            let task = if fits {
                as_task(conn, self.ws, self.user, &event).await?
            } else {
                None
            };
            return Ok(task.unwrap_or_default());
        }
        let f = tasks::find(conn, self.ws, &self.id.to_string()).await?.f;
        let plain = Fields {
            title: f.title.clone(),
            status: f.status,
            priority: f.priority,
            duration_minutes: f.duration_minutes,
            estimated_minutes: f.estimated_minutes,
            due_on: f.due_on,
            scheduled_at: f.scheduled_at,
            project_id: f.project_id,
            position: f.position,
            assignee_id: f.assignee_id.filter(|who| *who == self.user),
            ..Fields::default()
        };
        if f != plain || f.status.closed() {
            return Ok(Map::new());
        }
        let tags = tags::names(conn, "Task", &[self.id]).await?;
        let args = json!({
            "title": f.title,
            "priority": f.priority,
            "duration_minutes": f.duration_minutes,
            "due_on": f.due_on,
            "scheduled_at": f.scheduled_at.map(|at| time::json(at, zone)),
            "project_id": f.project_id,
            "tags": tags.get(&self.id),
        });
        Ok(args.as_object().cloned().unwrap_or_default())
    }

    /// The open tasks among `near` that can stand for the new record in `args`
    /// without losing any of it, each with what it lacks.
    async fn fits(
        &self,
        conn: &mut PgConnection,
        args: &Map<String, Value>,
        near: &[Uuid],
    ) -> Result<Vec<(Open, Map<String, Value>)>, ApiError> {
        let mut open = open(conn, self.ws, self.user, &[self.id], Uuid::nil(), None).await?;
        open.retain(|task| near.contains(&task.id) && !task.hidden);
        let title = args.get("title").map(params::to_s).unwrap_or_default();
        let (day, today) = (day_in(args, self.ws.zone), time::today(self.ws.zone));
        let mut fits = Vec::new();
        for task in nearest(&title, day, today, open) {
            let stored = tasks::find(conn, self.ws, &task.id.to_string()).await?;
            let given = Given::to(conn, self.ws, &stored, args).await?;
            // A repeating task would get it on each of its dates.
            if given.left_out.is_empty() && (given.lacks.is_empty() || !task.repeats) {
                fits.push((task, given.lacks));
            }
        }
        Ok(fits)
    }

    /// Gives the task `open` what it lacks and takes the new record away, when
    /// that still loses nothing. Answers the task and the names of what it got.
    async fn take(
        &self,
        conn: &mut PgConnection,
        changes: &mut Changes,
        open: Uuid,
    ) -> Result<Value, ApiError> {
        let locks = Locks {
            changed: &[open],
            removed: if self.event { &[] } else { &[self.id] },
            ..Locks::default()
        };
        tasks::lock_with_parents(conn, self.ws.account_id, locks).await?;
        let args = self.args(conn).await?;
        let Some((_, lacks)) = self.fits(conn, &args, &[open]).await?.pop() else {
            return Ok(json!({ "task": null }));
        };
        let added: Vec<String> = lacks.keys().cloned().collect();
        let mut task = tasks::find(conn, self.ws, &open.to_string()).await?;
        if !lacks.is_empty() {
            let before = task.clone();
            let tag_names = task.assign(&Params(lacks), conn, self.ws).await?;
            task = tasks::save(conn, changes, self.ws, &before, task, tag_names).await?;
        }
        if self.event {
            let id = self.id.to_string();
            let (account, zone) = (self.ws.account_id, self.ws.zone);
            calendar::destroy_event(conn, changes, account, zone, &id, None).await?;
        } else {
            tasks::destroy_task(conn, changes, self.id).await?;
        }
        let task = tasks::serialize(conn, self.ws, &[task]).await?;
        Ok(json!({ "task": task[0], "added": added }))
    }
}
