//! `/ai/actions` (`Api::V1::Ai::ActionsController` and `AiAction`):
//! accepting, rejecting and undoing what the assistant proposed, and
//! listing what MCP clients changed. Only the user who ran the request sees
//! its changes, and only in the workspace it ran in.
use std::collections::HashMap;

use aquamarine_core::api::tasks::TaskSource;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::{Datelike, NaiveDate, NaiveDateTime};
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::postgres::PgQueryResult;
use sqlx::{FromRow, PgConnection, Row};
use uuid::Uuid;

use super::change_titles::with_plain_lines;
use super::executor::{self, Failure};
use super::moved_dates::{self, SHOWN};
use super::sealed_changes;
use super::workspace::{
    self, SEALED_EVENT_FIELDS, SealedEvent, SealedFolder, SealedPage, versions,
};
use super::{
    agent, corrections, fact_doubts, fixed_step, line_changes, merges, old_instructions,
    own_collections, require_ai_enabled, toolbox, whats_new,
};
use crate::auth::{self, Controller, Ctx, Rule};
use crate::changes::{Maker, Writer};
use crate::params::{self, Params};
use crate::routes::goal_keeper;
use crate::routes::pages::publications::Publisher;
use crate::routes::sealed;
use crate::routes::tasks::{self, DIFFERS_FROM, Ws};
use crate::{ApiError, AppState, time};

pub(super) mod reply;
pub(crate) mod service_text;

pub struct ActionsController;

impl Controller for ActionsController {
    const PATH: &'static str = "ai/actions";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

/// The routes a self-hosted runner also reaches, to seal and apply the
/// note writes that wait for a device: listing them, applying one and
/// skipping one that can never be applied (`runner_may_decide`).
pub struct WaitingActionsController;

impl Controller for WaitingActionsController {
    const PATH: &'static str = ActionsController::PATH;
    const READ: Rule = ActionsController::READ;
    const WRITE: Rule = ActionsController::WRITE;
    const RUNNER_READ: Rule = Rule::Own;
    const RUNNER_WRITE: Rule = Rule::Own;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/ai/actions", get(index))
        .route("/ai/actions/batch", post(batch))
        .route("/ai/actions/{id}", patch(edit))
        .route("/ai/actions/{id}/apply", post(apply))
        .route("/ai/actions/{id}/reject", post(reject))
        .route("/ai/actions/{id}/undo", post(undo))
        .route("/ai/actions/{id}/reopen", post(reopen))
        .merge(reply::router())
        .merge(super::note_edits::router())
}

fn columns() -> String {
    format!(
        "{} AS sealed, a.id, a.ai_run_id, a.user_id, a.account_id, a.remote_mcp_server_id, a.tool, a.arguments, \
         a.summary, a.status, a.result, a.undo, a.error, a.applied_at, a.client, a.created_at, \
         a.page_updated_at, a.suggested, a.burst_id, a.read_on_device, a.wait_reason, a.depends_on, \
         a.send_started_at, a.moved_with, a.goal, a.memory, a.source, a.drafted, a.closed_at, \
         (SELECT t.id FROM tasks t WHERE t.reply_action_id = a.id \
          AND COALESCE(t.assignee_id, a.user_id) = a.user_id \
          ORDER BY t.status IN ('done', 'wont_do'), t.created_at, t.id LIMIT 1) AS task_id, {} AS moves, s.name AS server_name, s.preset AS server_preset, \
         s.url AS server_url, (SELECT w.name FROM ai_runs r \
         JOIN workflows w ON w.id = r.workflow_id WHERE r.id = a.ai_run_id) AS workflow_name, \
         (SELECT r.workflow_id FROM ai_runs r WHERE r.id = a.ai_run_id) AS workflow_id, \
         (SELECT r.prompt FROM ai_runs r WHERE r.id = a.ai_run_id AND r.context ? '{}') AS booking, \
         COALESCE((SELECT w.suggest_only FROM ai_runs r JOIN workflows w ON w.id = r.workflow_id \
          WHERE r.id = a.ai_run_id), false) AS suggest_only, \
         (SELECT jsonb_build_object('id', ag.id, 'name', ag.name) \
          FROM ai_runs r JOIN workflows w ON w.id = r.workflow_id \
          JOIN users ag ON ag.id = w.agent_id AND ag.is_agent WHERE r.id = a.ai_run_id) AS agent, \
         (SELECT jsonb_build_object('kind', h.kind, 'reason', h.reason, 'held', h.held, \
            'merged_into', h.merged_into, 'receipt_id', h.receipt_id) \
          FROM review_holds h WHERE h.ai_run_id = a.ai_run_id) AS review, \
         {} AS auto_apply",
        sealed_changes::SEALED,
        moved_dates::MOVES,
        crate::public_form::booking::RUN_KEY,
        agent::auto_apply_sql()
    )
}
const FROM: &str = "ai_actions a LEFT JOIN remote_mcp_servers s ON s.id = a.remote_mcp_server_id";

/// The `kind` of the undo record that holds a note's earlier ciphertext.
pub(crate) const SEALED_PAGE_UNDO: &str = "sealed_page";

text_column! {
    /// Where a change an AI run or an MCP client made stands. `tried`: made
    /// by a workflow's try (`workflow_tries`), shown and never applied.
    ActionStatus {
        Proposed = "proposed",
        Applied = "applied",
        Rejected = "rejected",
        Replaced = "replaced",
        Failed = "failed",
        Undone = "undone",
        Tried = "tried",
    }
}

#[derive(FromRow)]
pub(super) struct Action {
    pub(super) id: Uuid,
    /// The run that made the change, which Needs you groups a set by.
    pub(super) ai_run_id: Option<Uuid>,
    pub(super) user_id: Uuid,
    pub(super) account_id: Uuid,
    pub(super) remote_mcp_server_id: Option<Uuid>,
    pub(super) tool: String,
    pub(super) arguments: Value,
    summary: String,
    pub(super) status: ActionStatus,
    pub(super) result: Option<Value>,
    pub(super) undo: Option<Value>,
    pub(super) error: Option<String>,
    pub(super) applied_at: Option<NaiveDateTime>,
    client: Option<String>,
    created_at: NaiveDateTime,
    page_updated_at: Option<NaiveDateTime>,
    /// An outside agent on the level Suggest, or over its limit, asked for it.
    suggested: bool,
    /// The card it waits in with its client's other changes over the limit.
    burst_id: Option<Uuid>,
    /// A device run made it from what the device sent: `page_updated_at`
    /// is then its note's or record's as the device read it.
    pub(super) read_on_device: bool,
    server_name: Option<String>,
    server_preset: Option<String>,
    server_url: Option<String>,
    /// When the message this change sends was last being sent, or a change
    /// of another service last being saved (`reply::Claim`). Null again
    /// once it is known how each of its calls ended.
    send_started_at: Option<NaiveDateTime>,
    /// The workflow whose run made the change.
    pub(super) workflow_name: Option<String>,
    workflow_id: Option<Uuid>,
    /// A booking request's run: its title, "Booking request from <name>".
    booking: Option<String>,
    /// Its workflow is on Suggest, so it shows only where it applies.
    suggest_only: bool,
    /// The agent whose workflow's run made the change: id and name.
    agent: Option<Value>,
    /// What the Reviewer found about the change's set (`reviewer.rs`).
    review: Option<Value>,
    /// A workflow run with "Save at once" made it, so the app applies it
    /// without asking when it is still waiting.
    auto_apply: bool,
    /// Why a workflow's change waits although the workflow saves at once.
    wait_reason: Option<String>,
    /// The earlier changes whose records this one uses (`new:<id>`).
    pub(super) depends_on: Vec<Uuid>,
    /// On the half of a move that skips the date: the one that stands for
    /// both, which has `moves` (`moved_dates.rs`).
    pub(super) moved_with: Option<Uuid>,
    moves: Option<Value>,
    /// The run that made it saves it now ([`locked_for_run`]), not the member
    /// or a job.
    #[sqlx(skip)]
    pub(super) saved_by_run: bool,
    /// The goal it is suggested for (`goal_keeper.rs`).
    pub(super) goal: Option<Value>,
    /// What a nightly look suggests a change of a line from (`line_changes.rs`).
    pub(super) memory: Option<Value>,
    /// The change's arguments and summary, as the app sealed them.
    pub(super) sealed: Option<Value>,
    /// What the task it makes is from (`origins.rs`).
    pub(super) source: Option<sqlx::types::Json<Box<TaskSource>>>,
    /// The AI's words of a reply that the member changed.
    drafted: Option<String>,
    /// When a reply was closed with its task, which may be open again.
    closed_at: Option<NaiveDateTime>,
    /// The member's task that a reply belongs to.
    task_id: Option<Uuid>,
    /// What it does to a collection made without an extension
    /// ([`of_collections`]).
    #[sqlx(skip)]
    collection: Option<own_collections::Told>,
}

impl Action {
    pub(super) fn summary(&self) -> &str {
        &self.summary
    }

    /// The other half of a move.
    pub(super) fn other_half(&self) -> Option<Uuid> {
        self.moved_with
            .or_else(|| Uuid::parse_str(self.moves.as_ref()?.get("id")?.as_str()?).ok())
    }

    /// The id of the record the change made, once it is applied: its
    /// result's, or its undo record's. A note write for encrypted notes
    /// keeps only the note's id in its arguments once decided.
    pub(super) fn created_id(&self) -> Option<String> {
        if self.status != ActionStatus::Applied || self.remote() {
            return None;
        }
        let id_in = |value: Option<&Value>| {
            value
                .and_then(|v| v.get("id"))
                .map(params::to_s)
                .filter(|id| Uuid::parse_str(id).is_ok())
        };
        let undone_by_removing = self
            .undo
            .as_ref()
            .and_then(|u| u.get("kind"))
            .and_then(Value::as_str)
            .is_some_and(|kind| CREATE_UNDOS.contains(&kind));
        if undone_by_removing && self.tool != "notes_restore" {
            return id_in(self.undo.as_ref());
        }
        if !self.tool.ends_with("_create") {
            return None;
        }
        id_in(self.result.as_ref())
            .or_else(|| id_in(Some(&self.arguments)).filter(|_| self.tool == "notes_create"))
    }

    /// The outside agent whose suggestion this is.
    pub(super) fn suggested_by(&self) -> Option<&str> {
        self.client.as_deref().filter(|_| self.suggested)
    }

    pub(super) fn remote(&self) -> bool {
        self.remote_mcp_server_id.is_some() || self.tool.contains("__")
    }

    /// Why it waits for the member although it could be saved at once.
    pub(super) fn wait_reason(&self) -> Option<&str> {
        self.wait_reason.as_deref()
    }

    /// `undoable?`.
    pub(super) fn undoable(&self) -> bool {
        self.status == ActionStatus::Applied && self.undo.as_ref().is_some_and(params::present)
    }

    /// The times, length and priority that an applied change of a task or an
    /// event replaced, as they were before it. Never a text: the undo record
    /// can hold one from before its calendar was encrypted.
    fn was(&self) -> Map<String, Value> {
        let undo = match &self.undo {
            Some(undo) if self.status == ActionStatus::Applied => undo,
            _ => return Map::new(),
        };
        let shown: &[&str] = match undo["kind"].as_str() {
            Some("task") => &["due_on", "scheduled_at", "duration_minutes", "priority"],
            Some("event") => &["starts_at", "ends_at", "all_day"],
            _ => return Map::new(),
        };
        // `after` names the fields that the change set (`executor::fields`).
        // The times of an event are read together.
        let set = |key: &&&str| !undo["after"][**key].is_null();
        let event = undo["kind"] == "event";
        if !shown.iter().any(|key| set(&key)) {
            return Map::new();
        }
        shown
            .iter()
            .filter(|key| event || set(key))
            .filter(|key| !undo["attrs"][**key].is_null())
            .map(|key| ((*key).to_string(), undo["attrs"][*key].clone()))
            .collect()
    }

    /// Why a change that was already decided cannot be decided again.
    pub(super) fn decided(&self) -> Option<String> {
        if self.status == ActionStatus::Replaced && self.closed_at.is_some() {
            return Some("The task of this reply is already closed.".into());
        }
        (self.status != ActionStatus::Proposed)
            .then(|| format!("This change was already {}.", self.status.as_str()))
    }

    /// Whether the change is past the time the app offers its Undo.
    pub(super) fn undo_expired(&self) -> bool {
        self.applied_at
            .is_none_or(|at| at <= time::now() - UNDO_KEPT)
    }

    /// `workflow_name` is answered only for a workflow's change, `booking`
    /// only for a booking request's, and
    /// `read_updated_at` only for a device run's change made from what its
    /// device sent: the note's or record's `updated_at` as it was read.
    /// `reply` is answered only for a message to another person.
    pub(super) fn json(&self, zone: Tz) -> Value {
        let mut out = json!({
            "id": self.id.to_string(),
            "tool": self.tool,
            "summary": with_plain_lines(&self.tool, &self.summary, &self.arguments),
            "arguments": self.arguments,
            "status": self.status.as_str(),
            "error": self.error,
            "result": self.result,
            "remote": self.remote(),
            "server": self.server_name,
            "undoable": self.undoable(),
            "applied_at": self.applied_at.map(|at| time::json(at, zone)),
            "client": self.client,
            "created_at": time::json(self.created_at, zone),
            "auto_apply": self.auto_apply,
            "suggest_only": self.suggest_only,
            "wait_reason": self.wait_reason,
            "run_id": self.ai_run_id.map(|id| id.to_string()),
            "depends_on": self.depends_on.iter().map(Uuid::to_string).collect::<Vec<_>>(),
            "created_id": self.created_id(),
        });
        if let Some(sealed) = &self.sealed {
            out["sealed"] = sealed.clone();
        }
        let was = self.was();
        if !was.is_empty() {
            out["was"] = Value::Object(was);
        }
        if let Some(name) = &self.workflow_name {
            out["workflow_name"] = json!(name);
            out["workflow_id"] = json!(self.workflow_id.map(|id| id.to_string()));
        }
        if let Some(source) = &self.source {
            out["source"] = json!(source.0);
        }
        if let Some(card) = &self.burst_id {
            out["burst_id"] = json!(card.to_string());
        }
        if let Some(title) = &self.booking {
            out["booking"] = json!(title);
        }
        if let Some(agent) = &self.agent {
            out["agent"] = agent.clone();
        }
        if let Some(review) = &self.review {
            out["review"] = review.clone();
        }
        if let Some(moves) = &self.moves {
            out["moves"] = moves.clone();
        }
        if let Some(goal) = &self.goal {
            out["goal"] = json!({ "id": goal["id"], "reason": goal["reason"] });
        }
        if let Some(memory) = &self.memory {
            let note = memory["note"].is_string();
            let note = note.then(|| json!({ "id": memory["note"], "title": memory["title"] }));
            out["memory"] = json!({ "note": note });
        }
        if let Some(told) = &self.collection {
            out["collection"] = told.json.clone();
            if let Some(title) = &told.title {
                out["summary"] = json!(title);
            }
        }
        if let Some(at) = self.page_updated_at.filter(|_| self.read_on_device) {
            out["read_updated_at"] = json!(time::json(at, zone));
        }
        if let Some((service, sends)) = self.sends() {
            out["summary"] = json!(reply::summary(service, sends));
            out["reply"] = json!(self.reply_json(zone));
        } else if let Some(at) = self.unconfirmed_at(zone) {
            out["error"] = json!(self.not_confirmed());
            out["unconfirmed_at"] = json!(at);
        }
        out
    }

    /// When its service was called, for a waiting change that the service may
    /// or may not have made.
    fn unconfirmed_at(&self, zone: Tz) -> Option<String> {
        let waits = self.status == ActionStatus::Proposed;
        self.send_started_at
            .filter(|_| waits && self.claim() == reply::Claim::Unconfirmed)
            .map(|at| time::json(at, zone))
    }

    /// What the member sees of a waiting change whose service was called.
    pub(super) fn called(&self) -> Option<String> {
        let sends = self.sends().map(|(_, sends)| sends);
        match self.claim() {
            _ if self.status != ActionStatus::Proposed => None,
            reply::Claim::None => None,
            reply::Claim::Sending => Some(
                sends
                    .map_or(BEING_SAVED, |s| reply::IN_PROGRESS.of(s))
                    .into(),
            ),
            reply::Claim::Unconfirmed => Some(sends.map_or_else(
                || self.not_confirmed(),
                |s| reply::NOT_CONFIRMED.of(s).into(),
            )),
        }
    }

    /// What the member sees while nobody knows whether the change was made.
    pub(super) fn not_confirmed(&self) -> String {
        let service = self.server_name.as_deref().unwrap_or("The service");
        executor::not_confirmed(service)
    }
}

/// Has each change of a collection made without an extension say which fields
/// it is about, by their names as they are now, and what it would take out of
/// sight, counted now.
async fn of_collections<'a>(
    conn: &mut PgConnection,
    actions: impl Iterator<Item = &'a mut Action>,
) -> Result<(), ApiError> {
    for action in actions.filter(|a| own_collections::named(&a.tool)) {
        // Boxed, as it is deep and its callers are too.
        let told = Box::pin(own_collections::told_of(conn, action.account_id, action));
        action.collection = told.await?;
    }
    Ok(())
}

/// The actions of runs, in the order a run lists them, a move as one.
pub(super) async fn of_runs(
    conn: &mut PgConnection,
    runs: &[Uuid],
) -> Result<Vec<(Uuid, Action)>, ApiError> {
    let rows = sqlx::query(&format!(
        "SELECT {} FROM {FROM} WHERE a.ai_run_id = ANY($1) AND {SHOWN} ORDER BY a.created_at, a.id",
        columns()
    ))
    .bind(runs)
    .fetch_all(&mut *conn)
    .await?;
    let mut found: Vec<(Uuid, Action)> = rows
        .iter()
        .map(|row| Ok((row.try_get("ai_run_id")?, Action::from_row(row)?)))
        .collect::<Result<_, sqlx::Error>>()?;
    of_collections(conn, found.iter_mut().map(|(_, action)| action)).await?;
    Ok(found)
}

/// `user`'s actions `ids` as `GET /ai/actions` answers them, in the order a
/// run lists them, for Activity and Needs you.
pub(crate) async fn json_of(
    conn: &mut PgConnection,
    user: Uuid,
    ids: &[Uuid],
    zone: Tz,
) -> Result<Vec<Value>, ApiError> {
    let mut actions = sqlx::query_as::<_, Action>(&format!(
        "SELECT {} FROM {FROM} WHERE a.id = ANY($1) AND a.user_id = $2 \
         ORDER BY a.created_at, a.id",
        columns()
    ))
    .bind(ids)
    .bind(user)
    .fetch_all(&mut *conn)
    .await?;
    of_collections(conn, actions.iter_mut()).await?;
    Ok(actions.iter().map(|a| a.json(zone)).collect())
}

/// The `ai_actions` rows with the ids `$1` and the other halves of their moves.
pub(super) const WITH_HALVES: &str = "id = ANY(ARRAY(SELECT unnest($1::uuid[]) \
     UNION SELECT s.id FROM ai_actions s WHERE s.moved_with = ANY($1) \
     UNION SELECT s.moved_with FROM ai_actions s WHERE s.id = ANY($1)))";

/// The lock taken before any row lock by whatever keeps or decides a
/// suggestion of `user`'s outside agents: accepting one locks its row, then
/// its record, then the agent's other suggestions for that record.
pub(super) async fn suggestions_lock(conn: &mut PgConnection, user: Uuid) -> Result<(), ApiError> {
    crate::routes::client_ids::xact_lock(conn, &format!("suggestions:{user}")).await?;
    Ok(())
}

/// [`suggestions_lock`] when one of `ids` is a suggestion.
async fn lock_suggestions(
    conn: &mut PgConnection,
    user: Uuid,
    ids: &[Uuid],
) -> Result<(), ApiError> {
    let any: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM ai_actions WHERE id = ANY($1) AND user_id = $2 AND suggested)",
    )
    .bind(ids)
    .bind(user)
    .fetch_one(&mut *conn)
    .await?;
    if any {
        suggestions_lock(conn, user).await?;
    }
    Ok(())
}

/// `set_action`, locked for the change: `with_lock` reloads the row. Both
/// halves of a move are locked in id order, so two requests that decide it by
/// different halves don't each wait for the other.
pub(super) async fn locked(
    conn: &mut PgConnection,
    user: Uuid,
    account: Uuid,
    id: &str,
) -> Result<Action, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    lock_suggestions(conn, user, &[id]).await?;
    sqlx::query(&format!(
        "SELECT id FROM ai_actions WHERE {WITH_HALVES} AND user_id = $2 AND account_id = $3 \
         ORDER BY id FOR UPDATE"
    ))
    .bind([id].as_slice())
    .bind(user)
    .bind(account)
    .execute(&mut *conn)
    .await?;
    sqlx::query_as(&format!(
        "SELECT {} FROM {FROM} WHERE a.id = $1 AND a.user_id = $2 AND a.account_id = $3 \
         FOR UPDATE OF a",
        columns()
    ))
    .bind(id)
    .bind(user)
    .bind(account)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)
}

/// The change `id` of the run `by` (its id, user and workspace), locked with
/// the run for the run to save it at once; none when the run has ended.
/// "Check watched pages" locks the run itself, once it has read the pages.
pub(super) async fn locked_for_run(
    conn: &mut PgConnection,
    (run, user, account): (Uuid, Uuid, Uuid),
    id: Uuid,
) -> Result<Option<Action>, ApiError> {
    let mut action = locked(conn, user, account, &id.to_string()).await?;
    action.saved_by_run = true;
    let runs = action.tool == whats_new::CHECK_WATCHES || agent::hold_running(conn, run).await?;
    Ok(runs.then_some(action))
}

/// Locks every change that goes with the workflows, agents, members or
/// workspaces `of`, waiting ones too. Removing one of them does this before it
/// locks anything else: an accept holds its change while it waits for the
/// note, the task or the workspace that it writes to.
pub(crate) async fn lock_all_of(conn: &mut PgConnection, of: &[Uuid]) -> Result<(), sqlx::Error> {
    sqlx::query(
        "SELECT 1 FROM ai_actions WHERE id = ANY(ARRAY( \
           SELECT id FROM ai_actions WHERE account_id = ANY($1) OR user_id = ANY($1) \
           UNION SELECT a.id FROM workflows w JOIN ai_runs r ON r.workflow_id = w.id \
             JOIN ai_runs c ON c.id = r.id OR c.conversation_id = r.id \
             JOIN ai_actions a ON a.ai_run_id = c.id \
             WHERE w.id = ANY($1) OR w.agent_id = ANY($1) \
               OR w.agent_id IN (SELECT id FROM users WHERE owner_id = ANY($1)))) \
         ORDER BY id FOR UPDATE",
    )
    .bind(of)
    .execute(conn)
    .await?;
    Ok(())
}

/// Locks the changes made with the token `session`. Deleting a session unlinks
/// them, and removing a member locks them before the sessions.
pub(crate) async fn lock_of_session(
    conn: &mut PgConnection,
    session: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT 1 FROM ai_actions WHERE session_id = $1 ORDER BY id FOR UPDATE")
        .bind(session)
        .execute(conn)
        .await?;
    Ok(())
}

pub(super) async fn reload(conn: &mut PgConnection, id: Uuid) -> Result<Action, ApiError> {
    let mut action = sqlx::query_as(&format!("SELECT {} FROM {FROM} WHERE a.id = $1", columns()))
        .bind(id)
        .fetch_one(&mut *conn)
        .await?;
    of_collections(conn, std::iter::once(&mut action)).await?;
    Ok(action)
}

/// The undo records that remove what a change made.
const CREATE_UNDOS: &[&str] = &[
    "archive_page",
    "destroy_project",
    "destroy_task",
    "destroy_event",
    "destroy_extension_record",
];

/// How a later change of a run names a record an earlier change proposes:
/// `new:<that change's id>`.
pub(super) const NEW: &str = "new:";

/// The change ids `new:<id>` names anywhere in `value`'s strings, once each,
/// in the order they first occur.
pub(super) fn references(value: &Value) -> Vec<Uuid> {
    fn walk(value: &Value, found: &mut Vec<Uuid>) {
        match value {
            Value::String(text) => {
                for (at, _) in text.match_indices(NEW) {
                    let id = text.get(at + NEW.len()..at + NEW.len() + 36);
                    if let Some(id) = id.and_then(|id| Uuid::parse_str(id).ok())
                        && !found.contains(&id)
                    {
                        found.push(id);
                    }
                }
            }
            Value::Array(items) => items.iter().for_each(|v| walk(v, found)),
            Value::Object(map) => map.values().for_each(|v| walk(v, found)),
            _ => {}
        }
    }
    let mut found = Vec::new();
    walk(value, &mut found);
    found
}

/// `value` with each `new:<id>` of `ids` written as the record's id.
pub(super) fn resolve(value: &mut Value, ids: &[(Uuid, String)]) {
    match value {
        Value::String(text) => {
            for (action, id) in ids {
                let named = format!("{NEW}{action}");
                if text.contains(&named) {
                    *text = text.replace(&named, id);
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|v| resolve(v, ids)),
        Value::Object(map) => map.values_mut().for_each(|v| resolve(v, ids)),
        _ => {}
    }
}

/// Where a change another one names as `new:<id>` stands.
pub(super) enum Named {
    /// Applied: the id of what it made.
    Made(String),
    /// Still waiting.
    Waiting,
}

/// The change `named` as a later change of the run `run` uses it: one of the
/// same member's runs in the same conversation that makes a record. `Err` is
/// what the model or the member is told.
pub(super) async fn named(
    conn: &mut PgConnection,
    run: Uuid,
    named: Uuid,
) -> Result<Result<Named, String>, ApiError> {
    let found = sqlx::query_as::<_, Action>(&format!(
        "SELECT {} FROM {FROM} JOIN ai_runs n ON n.id = a.ai_run_id \
         JOIN ai_runs r ON r.conversation_id = n.conversation_id AND r.user_id = n.user_id \
         AND r.account_id = n.account_id WHERE a.id = $1 AND r.id = $2",
        columns()
    ))
    .bind(named)
    .bind(run)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(earlier) = found else {
        return Ok(Err(format!(
            "{NEW}{named} names no change of this conversation. Use new: only with the id of a create you proposed."
        )));
    };
    if earlier.remote() {
        return Ok(Err(format!(
            "{NEW}{named} is another service's change; only workspace records can be named this way."
        )));
    }
    Ok(match earlier.status {
        ActionStatus::Applied => match earlier.created_id() {
            Some(id) => Ok(Named::Made(id)),
            None => Err(format!("Change {named} made no record to use.")),
        },
        ActionStatus::Proposed | ActionStatus::Tried if earlier.tool.ends_with("_create") => {
            Ok(Named::Waiting)
        }
        ActionStatus::Proposed => Err(format!("Change {named} makes no record to use.")),
        status => Err(format!(
            "Change {named} was {}, so it made nothing to use.",
            status.as_str()
        )),
    })
}

/// The arguments of `action` with the ids of the changes it depends on
/// written in, once each of them is applied, saved on the change; or why it
/// cannot be accepted yet. Under the change's row lock.
async fn resolve_dependencies(
    conn: &mut PgConnection,
    action: &Action,
    preferences: &Value,
    zone: Tz,
) -> Result<Option<String>, ApiError> {
    if action.depends_on.is_empty() {
        return Ok(None);
    }
    let earlier = sqlx::query_as::<_, Action>(&format!(
        "SELECT {} FROM {FROM} WHERE a.id = ANY($1) AND a.user_id = $2",
        columns()
    ))
    .bind(&action.depends_on)
    .bind(action.user_id)
    .fetch_all(&mut *conn)
    .await?;
    let mut ids = Vec::new();
    for id in &action.depends_on {
        let Some(earlier) = earlier.iter().find(|e| e.id == *id) else {
            return Ok(Some("A change this one uses is gone.".into()));
        };
        match (earlier.status, earlier.created_id()) {
            (ActionStatus::Applied, Some(made)) => ids.push((*id, made)),
            (ActionStatus::Proposed, _) => {
                return Ok(Some(format!(
                    "Accept {} first: this change uses what it makes.",
                    named_in(&earlier.summary, preferences, time::today(zone))
                )));
            }
            (status, _) => {
                return Ok(Some(format!(
                    "This change uses {}, which was {}.",
                    named_in(&earlier.summary, preferences, time::today(zone)),
                    status.as_str()
                )));
            }
        }
    }
    let mut arguments = action.arguments.clone();
    resolve(&mut arguments, &ids);
    if arguments != action.arguments {
        sqlx::query("UPDATE ai_actions SET arguments = $2 WHERE id = $1")
            .bind(action.id)
            .bind(arguments)
            .execute(&mut *conn)
            .await?;
    }
    Ok(None)
}

/// The waiting changes that use `action`'s record, and those that use
/// theirs, nearest first.
async fn waiting_dependents(
    conn: &mut PgConnection,
    action: Uuid,
) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "WITH RECURSIVE later(id, depth) AS ( \
           SELECT id, 1 FROM ai_actions WHERE $1 = ANY(depends_on) AND status = 'proposed' \
           UNION SELECT a.id, l.depth + 1 FROM ai_actions a JOIN later l ON l.id = ANY(a.depends_on) \
           WHERE a.status = 'proposed' AND l.depth < 50) \
         SELECT id FROM later GROUP BY id ORDER BY min(depth), id",
    )
    .bind(action)
    .fetch_all(&mut *conn)
    .await
}

/// After the change `old` was replaced by `new`, the waiting changes that
/// used `old`'s record use `new`'s. Answers their ids. `only` limits it to
/// some of them.
pub(super) async fn carry_dependents(
    conn: &mut PgConnection,
    old: Uuid,
    new: Uuid,
    only: Option<&[Uuid]>,
) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "UPDATE ai_actions SET depends_on = array_replace(depends_on, $1, $2), \
         arguments = replace(arguments::text, $3, $4)::jsonb \
         WHERE $1 = ANY(depends_on) AND status = 'proposed' \
         AND ($5::uuid[] IS NULL OR id = ANY($5)) RETURNING id",
    )
    .bind(old)
    .bind(new)
    .bind(format!("{NEW}{old}"))
    .bind(format!("{NEW}{new}"))
    .bind(only)
    .fetch_all(&mut *conn)
    .await
}

/// Lets the change `id` wait again after the one that replaced it could not
/// be saved. Answers whether it does: one whose text was deleted when it was
/// replaced stays replaced.
pub(super) async fn restore(conn: &mut PgConnection, id: Uuid) -> Result<bool, sqlx::Error> {
    let restored = sqlx::query(&format!(
        "UPDATE ai_actions a SET status = 'proposed', updated_at = $2 \
         WHERE a.id = $1 AND a.status = 'replaced' AND a.arguments <> '{{}}'::jsonb \
         AND NOT EXISTS (SELECT 1 FROM ai_runs r WHERE r.id = a.ai_run_id AND {READ_SEALED})"
    ))
    .bind(id)
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    Ok(restored.rows_affected() > 0)
}

/// `GET /ai/actions`: what MCP clients changed, newest first. With
/// `status=proposed`, the changes the assistant proposed in this workspace
/// that are still waiting, so the app can show them again after a reload.
/// With `status=undoable`, the ones applied in the last `UNDO_KEPT` that
/// can still be undone, so their Undo comes back too. With `auto_apply=1`,
/// the waiting changes of workflow runs that save at once, oldest first, for
/// the app to apply without asking.
async fn index(
    ctx: Ctx<WaitingActionsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Vec<Value>>, ApiError> {
    #[derive(Deserialize, Default)]
    #[serde(default)]
    struct Sent {
        status: Option<Value>,
        #[serde(deserialize_with = "super::flag")]
        auto_apply: bool,
    }
    let sent: Sent = params.parse()?;
    let status = sent.status.as_ref().and_then(Value::as_str);
    let waiting = sent.auto_apply;
    if ctx.session.runner() && !waiting {
        return Err(ApiError::forbidden(RUNNER_ONLY));
    }
    let (filter, order) = match status {
        _ if waiting => (
            format!(
                "a.ai_run_id IS NOT NULL AND a.status = 'proposed' AND {}",
                agent::auto_apply_sql()
            ),
            "a.created_at, a.id",
        ),
        Some("proposed") => (
            "(a.ai_run_id IS NOT NULL OR a.suggested) AND a.status = 'proposed'".into(),
            "a.created_at DESC, a.id DESC",
        ),
        Some("undoable") => (
            "(a.ai_run_id IS NOT NULL OR a.suggested) AND a.status = 'applied' AND a.undo IS NOT NULL \
             AND a.undo <> 'null'::jsonb AND a.applied_at > $3"
                .into(),
            "a.created_at DESC, a.id DESC",
        ),
        _ => (
            "a.client IS NOT NULL AND a.status IN ('applied', 'undone')".into(),
            "a.created_at DESC, a.id DESC",
        ),
    };
    let status = status.filter(|_| !waiting);
    let sql = format!(
        "SELECT {} FROM {FROM} WHERE a.user_id = $1 AND a.account_id = $2 \
         AND {SHOWN} AND {filter} ORDER BY {order} LIMIT 100",
        columns()
    );
    let mut query = sqlx::query_as::<_, Action>(&sql)
        .bind(ctx.user.id)
        .bind(ctx.account.id);
    if status == Some("undoable") {
        query = query.bind(time::now() - UNDO_KEPT);
    }
    let mut actions = query.fetch_all(&state.pool).await?;
    of_collections(&mut *state.pool.acquire().await?, actions.iter_mut()).await?;
    Ok(Json(actions.iter().map(|a| a.json(ctx.zone)).collect()))
}

/// `sealed_event`: an event the app encrypted when accepting it. Answers
/// it, if one was sent. Rails raises `ActionController::BadRequest`, whose
/// own message is not rendered.
fn sealed_event(sealed: Option<&Value>) -> Result<Option<SealedEvent>, ApiError> {
    let Some(sealed) = sealed.filter(|s| !s.is_null()) else {
        return Ok(None);
    };
    let field = |key: &str| sealed.get(key).map(params::to_s).unwrap_or_default();
    let id = field("id");
    let uuid = id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        });
    let blank = |key: &str| sealed.get(key).is_none_or(|v| !params::present(v));
    if !uuid || blank("ciphertext") || blank("key_version") {
        return Err(params::bad_request());
    }
    // `assign_ciphertext` stores `version.to_i`; a value past an int column
    // is refused as the other malformed fields are.
    let key_version = sealed
        .get("key_version")
        .map(crate::preferences::integer)
        .unwrap_or_default();
    let key_version = i32::try_from(key_version).map_err(|_| params::bad_request())?;
    let filled = |key: &str| Some(field(key)).filter(|text| !params::blank(text));
    // The app sends a note's tags as a list; a page write takes them joined.
    let tag_names = match sealed.get("tag_names") {
        Some(Value::Array(names)) => {
            Some(names.iter().map(params::to_s).collect::<Vec<_>>().join(","))
        }
        Some(Value::Null) | None => None,
        Some(names) => Some(params::to_s(names)),
    };
    let folder = match sealed.get("folder").filter(|f| !f.is_null()) {
        Some(folder) => {
            let SealedEvent {
                id,
                ciphertext,
                key_version,
                ..
            } = sealed_event(Some(folder))?.ok_or_else(params::bad_request)?;
            Some(Box::new(SealedFolder {
                id,
                ciphertext,
                key_version,
            }))
        }
        None => None,
    };
    Ok(Some(SealedEvent {
        id: Uuid::parse_str(&id).map_err(|_| params::bad_request())?,
        ciphertext: field("ciphertext"),
        key_version,
        page: SealedPage {
            category: filled("category"),
            date: filled("date"),
            tag_names,
            base_updated_at: filled("base_updated_at"),
            created: sealed.get("created").and_then(params::boolean) == Some(true),
            parent_id: filled("parent_id"),
            folder,
        },
    }))
}

enum Step {
    Apply {
        /// Checked once the action is found.
        sealed: Box<Result<Option<SealedEvent>, ApiError>>,
        /// The `unconfirmed_at` of a call the member decided to repeat.
        again: Option<String>,
        /// The `parts` of a collection's change as its card showed them.
        shown: Option<Value>,
    },
    Reject,
    Undo,
    /// Puts a dismissed change back to waiting.
    Reopen,
}

/// Accepting, skipping or editing a change needs AI turned on, unless every
/// change named is one a workflow's fixed step made: no model had a part in
/// those. The run says so, not the workflow, which may have had a tool put
/// in place of its instructions since a model proposed the change.
async fn require_ai<C: Controller>(
    ctx: &Ctx<C>,
    state: &AppState,
    ids: &[String],
) -> Result<(), ApiError> {
    if ctx.user.ai_enabled {
        return Ok(());
    }
    let mut named = Vec::new();
    for id in ids {
        match Uuid::parse_str(id) {
            Ok(id) if !named.contains(&id) => named.push(id),
            Ok(_) => {}
            Err(_) => return require_ai_enabled(&ctx.user),
        }
    }
    // A booking request from a published page came from no model either, and
    // an outside agent runs without the app's AI.
    let fixed: i64 = sqlx::query_scalar(&format!(
        "SELECT COUNT(*) FROM ai_actions a LEFT JOIN ai_runs r ON r.id = a.ai_run_id \
         WHERE a.id = ANY($1) AND a.user_id = $2 AND a.account_id = $3 \
         AND (a.suggested OR (r.workflow_id IS NOT NULL AND {}) OR r.context ? $4)",
        fixed_step::RUN_IS_FIXED
    ))
    .bind(&named)
    .bind(ctx.user.id)
    .bind(ctx.account.id)
    .bind(crate::public_form::booking::RUN_KEY)
    .fetch_one(&state.pool)
    .await?;
    if !named.is_empty() && usize::try_from(fixed).ok() == Some(named.len()) {
        return Ok(());
    }
    require_ai_enabled(&ctx.user)
}

const RUNNER_ONLY: &str = "a runner decides only the note writes that wait for a device";

/// A runner reaches only the changes the app would apply without asking:
/// waiting note writes of a "Save at once" run, which it seals itself.
async fn runner_may_decide(
    ctx: &Ctx<WaitingActionsController>,
    state: &AppState,
    id: &str,
) -> Result<(), ApiError> {
    if !ctx.session.runner() {
        return Ok(());
    }
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    let waiting: bool = sqlx::query_scalar(&format!(
        "SELECT EXISTS (SELECT 1 FROM ai_actions a WHERE a.id = $1 AND a.user_id = $2 \
         AND a.account_id = $3 AND a.status = 'proposed' AND {})",
        agent::auto_apply_sql()
    ))
    .bind(id)
    .bind(ctx.user.id)
    .bind(ctx.account.id)
    .fetch_one(&state.pool)
    .await?;
    if waiting {
        Ok(())
    } else {
        Err(ApiError::forbidden(RUNNER_ONLY))
    }
}

async fn apply(
    ctx: Ctx<WaitingActionsController>,
    state: State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Response, ApiError> {
    require_ai(&ctx, &state, std::slice::from_ref(&id)).await?;
    runner_may_decide(&ctx, &state, &id).await?;
    #[derive(Deserialize, Default)]
    #[serde(default)]
    struct Sent {
        sealed: Option<Value>,
        again: Option<String>,
        shown: Option<Value>,
    }
    let sent: Sent = params.parse()?;
    if ctx.session.runner() && sent.sealed.is_none() {
        return Err(ApiError::forbidden(RUNNER_ONLY));
    }
    let step = || Step::Apply {
        sealed: Box::new(sealed_event(sent.sealed.as_ref())),
        again: sent.again.clone(),
        shown: sent.shown.clone(),
    };
    decide(ctx, state, id, step).await
}

async fn reject(
    ctx: Ctx<WaitingActionsController>,
    state: State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    require_ai(&ctx, &state, std::slice::from_ref(&id)).await?;
    runner_may_decide(&ctx, &state, &id).await?;
    decide(ctx, state, id, || Step::Reject).await
}

async fn undo(
    ctx: Ctx<ActionsController>,
    state: State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    decide(ctx, state, id, || Step::Undo).await
}

async fn reopen(
    ctx: Ctx<ActionsController>,
    state: State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    decide(ctx, state, id, || Step::Reopen).await
}

async fn decide<C: Controller>(
    ctx: Ctx<C>,
    State(state): State<AppState>,
    id: String,
    step: impl Fn() -> Step,
) -> Result<Response, ApiError> {
    Ok(match decide_one(&ctx, &state, &id, step).await? {
        Decided::Done(body) => Json(body).into_response(),
        Decided::Refused(message, body) => (
            StatusCode::CONFLICT,
            Json(json!({ "error": message, "action": body })),
        )
            .into_response(),
    })
}

enum Decided {
    Done(Value),
    /// The refusal and the action as it stands.
    Refused(String, Value),
}

/// How many transactions a decision gets when each ends in a deadlock, or in
/// a wait that `together_once` cuts short. A change can lock rows that nobody
/// can name before it runs: the changes that use its record or name the same
/// one, the notes that link to a merged one, a daily note, a new tag. Only the
/// transaction is repeated: webhooks and other services hear of it once it has
/// committed.
const TRIES: usize = 3;

const MEANWHILE: &str = "Something this change uses was being changed. Try again.";

/// One decision in its own transaction. An accepted change of another service
/// is only marked there, and saved after it.
async fn decide_one<C: Controller>(
    ctx: &Ctx<C>,
    state: &AppState,
    id: &str,
    step: impl Fn() -> Step,
) -> Result<Decided, ApiError> {
    let mut tries = 1;
    let (action, outcome) = loop {
        match decide_once(ctx, state, id, step()).await {
            Err(error) if error.deadlock() && tries < TRIES => tries += 1,
            Err(error) if error.deadlock() => {
                let named = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
                let mut conn = state.pool.acquire().await?;
                let found = json_of(&mut conn, ctx.user.id, &[named], ctx.zone).await?;
                let body = found.into_iter().next().ok_or_else(ApiError::not_found)?;
                return Ok(Decided::Refused(MEANWHILE.into(), body));
            }
            done => break done?,
        }
    };
    match outcome {
        Outcome::Claimed(claimed) => {
            executor::call_claimed(&state.pool, *claimed).await?;
            let mut conn = state.pool.acquire().await?;
            let action = reload(&mut conn, action).await?;
            let body = action.json(ctx.zone);
            Ok(match action.error {
                // Rejected: its service was disconnected meanwhile.
                Some(error)
                    if matches!(
                        action.status,
                        ActionStatus::Proposed | ActionStatus::Rejected
                    ) =>
                {
                    Decided::Refused(error, body)
                }
                _ => Decided::Done(body),
            })
        }
        Outcome::Done(body, events) => {
            events.send(&state.pool);
            Ok(Decided::Done(body))
        }
        Outcome::Kept(message, body) => Ok(Decided::Refused(message, body)),
        Outcome::Refused(message) => {
            let mut conn = state.pool.acquire().await?;
            let body = reload(&mut conn, action).await?.json(ctx.zone);
            Ok(Decided::Refused(message, body))
        }
    }
}

/// The transaction of [`decide_one`], under the action's row lock. A refusal
/// rolls back.
async fn decide_once<C: Controller>(
    ctx: &Ctx<C>,
    state: &AppState,
    id: &str,
    step: Step,
) -> Result<(Uuid, Outcome), ApiError> {
    let mut tx = state.pool.begin().await?;
    let action = locked(&mut tx, ctx.user.id, ctx.account.id, id).await?;
    let outcome = decide_in(&mut tx, ctx, &action, step).await?;
    match outcome {
        Outcome::Refused(_) => tx.rollback().await?,
        _ => tx.commit().await?,
    }
    Ok((action.id, outcome))
}

/// How one decision ended inside its transaction.
enum Outcome {
    /// Decided: the change as it now stands, and what to tell webhooks once
    /// the transaction commits.
    Done(Value, crate::webhooks::Events),
    /// Refused, with what was written on the way kept: the change as shown
    /// again against its note.
    Kept(String, Value),
    /// Refused; everything it wrote is rolled back.
    Refused(String),
    /// Accepted, to be saved with its service once the transaction commits.
    Claimed(Box<executor::Claimed>),
}

pub(super) const BEING_SAVED: &str = "This change is being saved.";

impl Step {
    /// The same decision for the other half of a move.
    fn for_other_half(&self) -> Self {
        match self {
            Self::Apply { .. } => Self::Apply {
                sealed: Box::new(Ok(None)),
                again: None,
                shown: None,
            },
            Self::Reject => Self::Reject,
            Self::Undo => Self::Undo,
            Self::Reopen => Self::Reopen,
        }
    }
}

/// One decision on `action`, locked in `conn`'s transaction, and on the other
/// half of a move. When either is refused the caller rolls both back.
async fn decide_in<C: Controller>(
    conn: &mut PgConnection,
    ctx: &Ctx<C>,
    action: &Action,
    step: Step,
) -> Result<Outcome, ApiError> {
    let Some(other) = action.other_half() else {
        // Boxed, as it is deep and its callers are too.
        return Box::pin(decide_half(conn, ctx, action, step)).await;
    };
    let other = locked(conn, ctx.user.id, ctx.account.id, &other.to_string()).await?;
    let accepts = matches!(step, Step::Apply { .. });
    // The date is skipped before the new event is made, and undone after it.
    let skip_first = !matches!(step, Step::Undo);
    let for_other = step.for_other_half();
    let mut halves = [(action, step), (&other, for_other)];
    if action.moved_with.is_some() != skip_first {
        halves.reverse();
    }
    let mut events = crate::webhooks::Events::new(ctx.account.id);
    let mut left = Vec::new();
    // Of two changes that were only joined for the lists, Undo brings the date
    // back also when the new event was edited, which then stays.
    let saved = [&action.moves, &other.moves];
    let apart = !skip_first && saved.iter().any(|moves| moved_dates::saved(moves.as_ref()));
    let mut kept = None;
    for (half, step) in halves {
        if apart {
            sqlx::query("SAVEPOINT half").execute(&mut *conn).await?;
        }
        match Box::pin(decide_half(conn, ctx, half, step)).await? {
            Outcome::Refused(why) if apart && half.moved_with.is_none() => {
                sqlx::query("ROLLBACK TO SAVEPOINT half")
                    .execute(&mut *conn)
                    .await?;
                left.push(json!(format!("{} record", half.id)));
                kept = Some(why);
            }
            Outcome::Refused(why) => return Ok(Outcome::Refused(kept.unwrap_or(why))),
            Outcome::Done(body, _) if accepts && body["status"] != "applied" => {
                return Ok(Outcome::Refused(params::to_s(&body["error"])));
            }
            Outcome::Done(body, sent) => {
                left.extend(body["left"].as_array().into_iter().flatten().cloned());
                events.extend(sent);
            }
            refused => return Ok(refused),
        }
    }
    if kept.is_some() {
        moved_dates::part(conn, &[action.id, other.id]).await?;
    }
    let mut body = reload(conn, action.id).await?.json(ctx.zone);
    if !left.is_empty() {
        body["left"] = json!(left);
    }
    Ok(Outcome::Done(body, events))
}

/// One decision on `action` alone.
async fn decide_half<C: Controller>(
    conn: &mut PgConnection,
    ctx: &Ctx<C>,
    action: &Action,
    step: Step,
) -> Result<Outcome, ApiError> {
    let ws = Ws::of(ctx);
    let proposed = action.status == ActionStatus::Proposed;
    if matches!(step, Step::Apply { .. })
        && proposed
        && let Some((_, sends)) = action.sends()
    {
        return Ok(Outcome::Refused(reply::FROM_ITS_CARD.of(sends).into()));
    }
    let answers_fact = matches!(step, Step::Reject) && action.tool == fact_doubts::TOOL;
    if (matches!(step, Step::Apply { .. }) || answers_fact)
        && proposed
        && let Some(why) = line_changes::refused(conn, ctx.account.id, action).await?
    {
        set_status(conn, action.id, ActionStatus::Replaced).await?;
        let body = reload(conn, action.id).await?.json(ctx.zone);
        return Ok(Outcome::Kept(why.into(), body));
    }
    if matches!(step, Step::Apply { .. })
        && proposed
        && let Some(now) = suggestion_stale(conn, action, &ws).await?
    {
        let mut args = action.arguments.as_object().cloned().unwrap_or_default();
        list_tasks(conn, &ws, &action.tool, &mut args).await?;
        sqlx::query("UPDATE ai_actions SET page_updated_at = $2, arguments = $3 WHERE id = $1")
            .bind(action.id)
            .bind(now)
            .bind(Value::Object(args))
            .execute(&mut *conn)
            .await?;
        let body = reload(conn, action.id).await?.json(ctx.zone);
        return Ok(Outcome::Kept(SUGGESTION_STALE.into(), body));
    }
    // Unlike the check below, the base stays: the run never read the record
    // as it is now, so the change cannot be accepted after it changed.
    if matches!(step, Step::Apply { .. })
        && proposed
        && let Some(refusal) = read_on_device_stale(conn, action, ctx.account.id).await?
    {
        return Ok(Outcome::Refused(refusal.into()));
    }
    if matches!(step, Step::Apply { .. })
        && proposed
        && !action.read_on_device
        && !action.suggested
        && let Some(now) = changed_since(conn, action, ctx.account.id).await?
    {
        sqlx::query("UPDATE ai_actions SET page_updated_at = $2 WHERE id = $1")
            .bind(action.id)
            .bind(now)
            .execute(&mut *conn)
            .await?;
        let body = reload(conn, action.id).await?.json(ctx.zone);
        return Ok(Outcome::Kept(STALE.into(), body));
    }
    let mut left = Vec::new();
    let outcome = match step {
        Step::Apply {
            sealed,
            again,
            shown,
        } => {
            if proposed
                && let Some(refusal) =
                    resolve_dependencies(conn, action, &ctx.account.preferences, ctx.zone).await?
            {
                return Ok(Outcome::Refused(refusal));
            }
            let action = &reload(conn, action.id).await?;
            // Not a token either, also one with full access.
            if action.tool == super::tool_offer::TOOL && !ctx.session.app() {
                let refusal = "Allow a tool from the app, signed in.";
                return Ok(Outcome::Refused(refusal.into()));
            }
            if proposed && action.remote() {
                let again = again.is_some() && again == action.unconfirmed_at(ctx.zone);
                return match executor::claim_remote(conn, action, action.ai_run_id, again).await {
                    Ok(claimed) => Ok(Outcome::Claimed(Box::new(claimed))),
                    Err(Failure::Refused(message)) => Ok(Outcome::Refused(message)),
                    Err(Failure::Api(error)) => Err(error),
                };
            }
            if let Some(shown) = shown.filter(|_| proposed)
                && own_collections::loses_other(conn, ctx.account.id, action, &shown).await?
            {
                let body = reload(conn, action.id).await?.json(ctx.zone);
                return Ok(Outcome::Kept(own_collections::STALE.into(), body));
            }
            let by = Publisher {
                account_id: ctx.account.id,
                preferences: &ctx.account.preferences,
                user_id: ctx.user.id,
                user_name: &ctx.user.name,
                zone: ctx.zone,
                full_session: ctx.session.full(),
                // The member accepts it, but someone else proposed it.
                maker: action
                    .suggested_by()
                    .map_or_else(Maker::agent, Maker::mcp_client),
            };
            let before = match page_of(action) {
                Some(page) => record_updated_at(conn, ctx.account.id, page).await?,
                None => None,
            };
            let applied = if action.suggested {
                let writer = suggester(conn, action, ctx.session.identity_id).await?;
                let apply = Box::pin(executor::apply(conn, action, &ws, (*sealed)?, &by));
                crate::changes::as_writer(writer, apply).await
            } else {
                Box::pin(executor::apply(conn, action, &ws, (*sealed)?, &by)).await
            };
            if applied.is_ok() {
                carry_siblings(conn, action, ctx.account.id, before).await?;
                carry_suggestions(conn, action, ctx.account.id).await?;
                let saved = reload(conn, action.id).await?;
                corrections::accepted(conn, ctx.account.id, &saved).await?;
                super::auto_offer::after_accept(conn, action.ai_run_id).await?;
            }
            applied
        }
        Step::Undo => match applied_dependent(conn, action.id).await? {
            Some(summary) => Err(Failure::Refused(format!(
                "Undo {} first: it uses what this change made.",
                named_in(&summary, &ctx.account.preferences, time::today(ctx.zone))
            ))),
            None => {
                // The member added a left-off item, and Undo has it wait again.
                let added: bool = sqlx::query_scalar(
                    "SELECT EXISTS (SELECT 1 FROM left_off_items WHERE ai_action_id = $1)",
                )
                .bind(action.id)
                .fetch_one(&mut *conn)
                .await?;
                let undone = executor::undo(conn, action, &ws).await;
                if undone.is_ok() {
                    super::auto_offer::after_undo(conn, action.id).await?;
                    super::tool_offer::after_refusal(conn, action).await?;
                    if !added && says_plainly(conn, action, ctx.account.id).await? {
                        corrections::keep(conn, ctx.account.id, action).await?;
                    }
                }
                undone.map(|(events, kept)| {
                    left = kept;
                    events
                })
            }
        },
        Step::Reject => {
            let rejected = reject_action(conn, action, ctx.account.id).await;
            if rejected.is_ok() {
                super::tool_offer::after_refusal(conn, action).await?;
            }
            rejected.map(|()| crate::webhooks::Events::new(ctx.account.id))
        }
        Step::Reopen => reopen_action(conn, action, ctx.account.id, ctx.zone)
            .await
            .map(|()| crate::webhooks::Events::new(ctx.account.id)),
    };
    match outcome {
        Ok(events) => {
            let mut body = reload(conn, action.id).await?.json(ctx.zone);
            // The fields that Undo left as they were edited since.
            if !left.is_empty() {
                body["left"] = json!(left);
            }
            Ok(Outcome::Done(body, events))
        }
        Err(Failure::Api(error)) => Err(error),
        Err(Failure::Refused(message)) => Ok(Outcome::Refused(message)),
    }
}

/// The writer of what a suggestion changes: the agent's session, so that a
/// workflow it starts reaches only what the agent does now, for the member
/// `identity` who accepts it. A signed-out agent has no scopes.
pub(super) async fn suggester(
    conn: &mut PgConnection,
    action: &Action,
    identity: Uuid,
) -> Result<Writer, sqlx::Error> {
    let session: Option<Uuid> =
        sqlx::query_scalar("SELECT session_id FROM ai_actions WHERE id = $1")
            .bind(action.id)
            .fetch_one(&mut *conn)
            .await?;
    let writer = match session {
        // The member makes the change, so it is no call of the agent's.
        Some(session) => auth::writer_of(conn, session).await?.map(|writer| Writer {
            call: None,
            app: false,
            ..writer
        }),
        None => None,
    };
    Ok(writer.unwrap_or(Writer {
        id: Uuid::nil(),
        identity,
        scopes: Some(Vec::new()),
        app: false,
        call: None,
    }))
}

/// Changes' summaries with each quoted daily note's title, an ISO day, in
/// the `date_format` of the workspace's preferences. As in the app, the year
/// shows only where it isn't `today`'s or the format is numeric.
pub(crate) fn with_day_labels(summaries: &str, preferences: &Value, today: NaiveDate) -> String {
    static QUOTED_DAY: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"“(\d{4}-\d{2}-\d{2})”").unwrap());
    let format = crate::preferences::get(preferences, "date_format");
    let format = format.as_str().unwrap_or("day_month");
    let this_year = format!(" {}", today.year());
    let label = |found: &regex::Captures| {
        let day = aquamarine_core::markdown::day_label(&found[1], format);
        let day = day.as_deref().unwrap_or(&found[1]);
        format!("“{}”", day.strip_suffix(&this_year).unwrap_or(day))
    };
    QUOTED_DAY.replace_all(summaries, label).into_owned()
}

/// A change as a refusal names it: the title its summary quotes, “Trip”.
/// A daily note's title is only its day, so its change is the whole
/// summary, “Add to 18 Dec”. An extension's, "People: log interaction
/// “2026-12-18”", reads as on its card, “Interaction on 18 Dec”.
fn named_in(summary: &str, preferences: &Value, today: NaiveDate) -> String {
    let quoted = summary
        .split_once('“')
        .and_then(|(before, rest)| Some((before, rest.split_once('”')?.0)));
    let Some((before, title)) = quoted else {
        return summary.into();
    };
    if aquamarine_core::markdown::day_label(title, "iso").is_none() {
        return format!("“{title}”");
    }
    let record = before
        .split_once(": ")
        .and_then(|(_, act)| act.trim().split_once(' '))
        .map(|(_, noun)| format!("{} on “{title}”", toolbox::capitalize(noun)));
    let change = with_day_labels(record.as_deref().unwrap_or(summary), preferences, today);
    format!("“{}”", change.replace(['“', '”'], ""))
}

/// The summary of an applied change that uses what `action` made.
async fn applied_dependent(
    conn: &mut PgConnection,
    action: Uuid,
) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT summary FROM ai_actions WHERE $1 = ANY(depends_on) AND status = 'applied' \
         ORDER BY created_at DESC LIMIT 1",
    )
    .bind(action)
    .fetch_optional(&mut *conn)
    .await
}

pub(crate) const UNDO_KEPT: chrono::TimeDelta = chrono::TimeDelta::hours(24);

const STALE: &str = "The note changed since this edit was proposed. Check the changes again.";

const SUGGESTION_STALE: &str =
    "This record changed since the change was suggested. Check the change again.";

const MEETINGS_TASKS: &str = "meetings_tasks";

/// Puts the tasks a suggested `meetings_tasks` would make in its arguments,
/// for its card. The tool declares no such argument, so accepting makes those
/// of the note as it then is, which the staleness check holds to this list.
pub(super) async fn list_tasks(
    conn: &mut PgConnection,
    ws: &Ws,
    tool: &str,
    args: &mut Map<String, Value>,
) -> Result<(), ApiError> {
    if tool == MEETINGS_TASKS {
        let note = args.get("page_id").map(params::to_s).unwrap_or_default();
        let listed = workspace::listed_action_tasks(conn, ws, &note).await?;
        args.insert("tasks".into(), listed);
    }
    Ok(())
}

/// The id of the record that the suggested `tool` with `args` changes.
fn suggested_record(tool: &str, args: &Value) -> String {
    let key = if tool == MEETINGS_TASKS {
        "page_id"
    } else {
        "id"
    };
    args.get(key).map(params::to_s).unwrap_or_default()
}

/// The table of the record that a suggested change names.
fn suggested_table(tool: &str) -> &'static str {
    if tool == MEETINGS_TASKS {
        return "pages";
    }
    match tool.split('_').next() {
        Some("notes") => "pages",
        Some("tasks") => "tasks",
        Some("projects") => "projects",
        Some("routines") => "routines",
        Some("events") => "calendar_events",
        _ => "extension_records",
    }
}

/// The `updated_at` of the record that `tool` with `args` changes, locked
/// until the transaction ends. `None` for a create, and for text that is
/// only added to a note, which replaces nothing.
pub(super) async fn suggestion_base(
    conn: &mut PgConnection,
    ws: &Ws,
    tool: &str,
    args: &Value,
) -> Result<Option<NaiveDateTime>, ApiError> {
    if toolbox::adds_to_note(tool) {
        return Ok(None);
    }
    let text = suggested_record(tool, args);
    let Ok(id) = Uuid::parse_str(text.trim()) else {
        return Ok(None);
    };
    let table = suggested_table(tool);
    executor::hold_tools_collections(conn, ws.account_id, &[tool], &[]).await?;
    if table == "tasks" {
        // The order every write to tasks locks them in.
        let closes = tool == "tasks_complete" || tasks::closes(args.get("status"));
        tasks::lock_for_move(conn, ws, &text, args.get("parent_id"), closes).await?;
    }
    Ok(sqlx::query_scalar(&format!(
        "SELECT updated_at FROM {table} WHERE account_id = $1 AND id = $2 FOR UPDATE"
    ))
    .bind(ws.account_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?)
}

/// Locks the records that the waiting changes `ids` name, before the first of
/// them is saved. Saving one takes the lock of the workspace's change log
/// (`Changes::save`), which every other write takes after its rows, so a set
/// that waits for a row after that can end in a deadlock. The tables come in
/// the order that other writes lock them in, and the rows of each by id.
async fn lock_records(conn: &mut PgConnection, ws: &Ws, ids: &[Uuid]) -> Result<(), ApiError> {
    // With the changes that they use: one accepted before has its record.
    let mut found = sqlx::query_as::<_, Action>(&format!(
        "SELECT {} FROM {FROM} WHERE a.id = ANY($1) \
         OR a.id IN (SELECT unnest(depends_on) FROM ai_actions WHERE id = ANY($1))",
        columns()
    ))
    .bind(ids)
    .fetch_all(&mut *conn)
    .await?;
    let made: Vec<(Uuid, String)> = found
        .iter()
        .filter_map(|a| Some((a.id, a.created_id()?)))
        .collect();
    found.retain(|a| ids.contains(&a.id) && a.status == ActionStatus::Proposed && !a.remote());
    let tools: Vec<&str> = found.iter().map(|a| a.tool.as_str()).collect();
    let changed: Vec<String> = found
        .iter()
        .filter(|a| a.tool == own_collections::CHANGE)
        .filter_map(|a| a.arguments.as_object().map(own_collections::collection_id))
        .collect();
    executor::hold_tools_collections(conn, ws.account_id, &tools, &changed).await?;
    let mut rows: HashMap<&str, Vec<Uuid>> = HashMap::new();
    // The rows that go with these: a folder's notes, a repeating event's
    // changed occurrences.
    let mut emptied = Vec::new();
    let (mut parents, mut removed, mut toggled) = (Vec::new(), Vec::new(), Vec::new());
    for action in &mut found {
        resolve(&mut action.arguments, &made);
        let (tool, args) = (action.tool.as_str(), &action.arguments);
        let named = |key: &str| Uuid::parse_str(params::to_s(args.get(key)?).trim()).ok();
        let table = suggested_table(tool);
        rows.entry("pages").or_default().extend(named("page_id"));
        rows.entry(table).or_default().extend(named("id"));
        match tool {
            "notes_archive" | "events_delete" => emptied.extend(named("id")),
            merges::NOTES_MERGE => rows.entry(table).or_default().extend(named("from")),
            merges::TASKS_MERGE => removed.extend(named("from")),
            "tasks_create" | "tasks_update" => parents.extend(named("parent_id")),
            _ => {}
        }
        if tool == "tasks_complete" || tool == "tasks_update" && tasks::closes(args.get("status")) {
            toggled.extend(named("id"));
        }
    }
    for (table, inside) in [
        ("pages", "parent_id"),
        ("tasks", "id"),
        ("projects", "id"),
        ("calendar_events", "series_id"),
        ("routines", "id"),
        ("extension_records", "id"),
    ] {
        let named = rows.remove(table).unwrap_or_default();
        if table == "tasks" {
            let locks = tasks::Locks {
                changed: &named,
                parents: &parents,
                removed: &removed,
                toggled: &toggled,
            };
            tasks::lock_with_parents(conn, ws.account_id, locks).await?;
        } else if !named.is_empty() {
            sqlx::query(&format!(
                "SELECT 1 FROM {table} WHERE account_id = $1 \
                 AND (id = ANY($2) OR {inside} = ANY($3)) ORDER BY id FOR UPDATE"
            ))
            .bind(ws.account_id)
            .bind(named)
            .bind(&emptied)
            .execute(&mut *conn)
            .await?;
        }
    }
    Ok(())
}

/// The `updated_at` of a suggested change's record when it isn't the one
/// the change was suggested for.
async fn suggestion_stale(
    conn: &mut PgConnection,
    action: &Action,
    ws: &Ws,
) -> Result<Option<NaiveDateTime>, ApiError> {
    if !action.suggested {
        return Ok(None);
    }
    let now = suggestion_base(conn, ws, &action.tool, &action.arguments).await?;
    Ok(now.filter(|now| action.page_updated_at.is_some_and(|base| base != *now)))
}

/// After the suggestion `applied` changed its record, the same agent's other
/// waiting changes to the record, made for it as it was before, are checked
/// against it as it is now. One that replaces a note's text is not: it would
/// undo what was just saved.
async fn carry_suggestions(
    conn: &mut PgConnection,
    applied: &Action,
    account: Uuid,
) -> Result<(), ApiError> {
    let record = suggested_record(&applied.tool, &applied.arguments);
    let (true, Ok(record), Some(base)) = (
        applied.suggested,
        Uuid::parse_str(record.trim()),
        applied.page_updated_at,
    ) else {
        return Ok(());
    };
    let table = suggested_table(&applied.tool);
    sqlx::query(&format!(
        "UPDATE ai_actions a SET page_updated_at = x.updated_at FROM {table} x \
         WHERE x.account_id = $2 AND x.id = $3 AND a.account_id = $2 AND a.id <> $1 \
         AND a.suggested AND a.status = 'proposed' AND a.page_updated_at = $4 \
         AND EXISTS (SELECT 1 FROM ai_actions d WHERE d.id = $1 \
           AND (d.session_id = a.session_id OR d.burst_id = a.burst_id)) \
         AND lower(trim(a.arguments->>'id')) = $3::text \
         AND NOT (a.tool = 'notes_update' AND a.arguments ? 'body') \
         AND a.tool NOT IN ('notes_replace_section', 'notes_edit_canvas')"
    ))
    .bind(applied.id)
    .bind(account)
    .bind(record)
    .bind(base)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Whether accepting `tool` with `args` replaces text of a note that the
/// user may have changed since. An append only adds.
pub(super) fn edits_body(tool: &str, args: &Value) -> bool {
    args.as_object()
        .is_some_and(|args| versions::overwrites(tool, args))
}

/// The note's `updated_at` when it was saved after the proposed edit was
/// made or last shown, and the text the edit replaces is no longer the
/// version it was made from. A sealed note, and an edit that names no
/// version, have only `updated_at`. The note is locked first, so nothing
/// changes it before the edit is saved.
async fn changed_since(
    conn: &mut PgConnection,
    action: &Action,
    account: Uuid,
) -> Result<Option<NaiveDateTime>, ApiError> {
    if !edits_body(&action.tool, &action.arguments) {
        return Ok(None);
    }
    let Some(page) = page_of(action) else {
        return Ok(None);
    };
    let saved: Option<(NaiveDateTime, Option<String>)> = sqlx::query_as(
        "SELECT updated_at, CASE WHEN ciphertext IS NULL THEN COALESCE(body, '') END \
         FROM pages WHERE account_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(account)
    .bind(page)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((now, body)) = saved.filter(|(now, _)| stale(action.page_updated_at, *now)) else {
        return Ok(None);
    };
    let same = body.is_some_and(|body| made_from(&action.tool, &action.arguments, &body));
    Ok((!same).then_some(now))
}

/// Whether the text `tool` with `args` replaces in `body` is still the
/// version the edit was made from.
fn made_from(tool: &str, args: &Value, body: &str) -> bool {
    args.as_object().is_some_and(|args| {
        let heading = versions::heading_of(tool, args);
        versions::sent_version(args)
            .is_some_and(|sent| versions::is_current(body, heading.as_deref(), &sent))
    })
}

pub(crate) const NOTE_READ_STALE: &str = "This note changed after the update read it.";
pub(crate) const RECORD_READ_STALE: &str = "This record changed after the update read it.";

/// For a change made from what a device sent, why accepting it is refused:
/// its note or record was saved after the device read it. One that is gone
/// is not refused here: accepting it then fails as not found.
async fn read_on_device_stale(
    conn: &mut PgConnection,
    action: &Action,
    account: Uuid,
) -> Result<Option<&'static str>, sqlx::Error> {
    let (true, Some(read), Some(record)) = (
        action.read_on_device,
        action.page_updated_at,
        page_of(action),
    ) else {
        return Ok(None);
    };
    let millis = |at: NaiveDateTime| at.and_utc().timestamp_millis();
    let now = record_updated_at(conn, account, record).await?;
    Ok(now.filter(|now| millis(*now) != millis(read)).map(|_| {
        if action.tool.starts_with("notes_") {
            NOTE_READ_STALE
        } else {
            RECORD_READ_STALE
        }
    }))
}

/// For a device run's change to `record`, which its device read as saved at
/// `read`: why it is refused before it is proposed, when the record was
/// saved since. Not when one of the run's own changes to it was saved
/// meanwhile, which moves the others' base (`carry_siblings`); accepting
/// still checks those.
pub(super) async fn device_edit_stale(
    conn: &mut PgConnection,
    account: Uuid,
    run: Uuid,
    record: Uuid,
    read: NaiveDateTime,
    note: bool,
) -> Result<Option<&'static str>, sqlx::Error> {
    let millis = |at: NaiveDateTime| at.and_utc().timestamp_millis();
    let Some(now) = record_updated_at(conn, account, record).await? else {
        return Ok(None);
    };
    if millis(now) == millis(read) {
        return Ok(None);
    }
    let own: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM ai_actions WHERE ai_run_id = $1 AND status = 'applied' \
         AND lower(trim(arguments->>'id')) = $2)",
    )
    .bind(run)
    .bind(record.to_string())
    .fetch_one(&mut *conn)
    .await?;
    Ok((!own).then_some(if note {
        NOTE_READ_STALE
    } else {
        RECORD_READ_STALE
    }))
}

/// The note or record an action's `id` argument names.
fn page_of(action: &Action) -> Option<Uuid> {
    action
        .arguments
        .get("id")
        .and_then(|id| Uuid::parse_str(params::to_s(id).trim()).ok())
}

/// The `updated_at` of the note or extension record `id`.
async fn record_updated_at(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
) -> Result<Option<NaiveDateTime>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT updated_at FROM pages WHERE account_id = $1 AND id = $2 UNION ALL \
         SELECT updated_at FROM extension_records WHERE account_id = $1 AND id = $2 LIMIT 1",
    )
    .bind(account)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await
}

/// After `applied` saved its note, or a device run's record, the other
/// changes its run proposed for it were made against it as it was before,
/// so their base moves to the save. A base that was already older stays,
/// as does that of a whole-body `notes_update`, which would undo the save,
/// and of a `notes_replace_section` that names the version it was made
/// from, which `changed_since` compares.
async fn carry_siblings(
    conn: &mut PgConnection,
    applied: &Action,
    account: Uuid,
    before: Option<NaiveDateTime>,
) -> Result<(), sqlx::Error> {
    let Some(page) = page_of(applied) else {
        return Ok(());
    };
    let (Some(before), Some(after)) = (before, record_updated_at(conn, account, page).await?)
    else {
        return Ok(());
    };
    if after <= before {
        return Ok(());
    }
    sqlx::query(
        "UPDATE ai_actions SET page_updated_at = $4 \
         WHERE ai_run_id = (SELECT ai_run_id FROM ai_actions WHERE id = $1) \
         AND id <> $1 AND account_id = $2 AND status = 'proposed' \
         AND lower(arguments->>'id') = $3 AND page_updated_at >= $5 \
         AND NOT (tool = 'notes_update' AND arguments ? 'body') \
         AND NOT (tool = 'notes_replace_section' AND arguments ? 'version')",
    )
    .bind(applied.id)
    .bind(account)
    .bind(page.to_string())
    .bind(after)
    .bind(before)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// A note saved after the edit's base, when the edit has one.
fn stale(base: Option<NaiveDateTime>, now: NaiveDateTime) -> bool {
    base.is_some_and(|base| now > base)
}

const BATCH_LIMIT: usize = 100;

/// `POST /ai/actions/batch {ids, decision, sealed?, again?}`: decides each
/// change in order, each in its own transaction, so one refusal leaves the
/// others decided. `sealed` maps an event's action id to its encrypted event,
/// and `again` the id of a change to repeat to its `unconfirmed_at`. Answers
/// each id's status with the action or the error.
async fn batch(
    ctx: Ctx<ActionsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Response, ApiError> {
    #[derive(Deserialize, Default)]
    #[serde(default)]
    struct Sent {
        decision: Option<Value>,
        ids: Option<Value>,
        sealed: Option<Value>,
        again: Option<Value>,
        shown: Option<Value>,
        #[serde(deserialize_with = "super::flag")]
        together: bool,
    }
    let sent: Sent = params.parse()?;
    let decision = sent.decision.as_ref().and_then(Value::as_str).unwrap_or("");
    let ids: Option<Vec<String>> = match &sent.ids {
        Some(Value::Array(ids)) => Some(ids.iter().map(params::to_s).collect()),
        _ => None,
    };
    if decision != "undo" && decision != "reopen" {
        require_ai(&ctx, &state, ids.as_deref().unwrap_or_default()).await?;
    }
    let unprocessable = |message: &str| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, message);
    if !["accept", "skip", "undo", "reopen"].contains(&decision) {
        return Err(unprocessable(
            "Decision must be accept, skip, undo or reopen.",
        ));
    }
    let Some(ids) = ids else {
        return Err(unprocessable("Name the changes to decide."));
    };
    if ids.is_empty() || ids.len() > BATCH_LIMIT {
        return Err(unprocessable(&format!(
            "Decide 1 to {BATCH_LIMIT} changes at a time."
        )));
    }
    let step = |id: &str| match decision {
        "accept" => Step::Apply {
            sealed: Box::new(sealed_event(sent.sealed.as_ref().and_then(|s| s.get(id)))),
            again: sent
                .again
                .as_ref()
                .and_then(|again| again.get(id)?.as_str())
                .map(str::to_string),
            shown: sent.shown.as_ref().and_then(|shown| shown.get(id)).cloned(),
        },
        "skip" => Step::Reject,
        "reopen" => Step::Reopen,
        _ => Step::Undo,
    };
    if sent.together {
        let results = together(&ctx, &state, &ids, decision, step).await?;
        return Ok(Json(json!({ "results": results })).into_response());
    }
    let mut results = Vec::with_capacity(ids.len());
    for id in ids {
        results.push(result_of(&ctx, &state, &id, || step(&id)).await);
    }
    Ok(Json(json!({ "results": results })).into_response())
}

/// `decide_one` as one entry of a batch's results.
async fn result_of(
    ctx: &Ctx<ActionsController>,
    state: &AppState,
    id: &str,
    step: impl Fn() -> Step,
) -> Value {
    match decide_one(ctx, state, id, step).await {
        Ok(Decided::Done(action)) => json!({ "id": id, "status": 200, "action": action }),
        Ok(Decided::Refused(error, action)) => {
            json!({ "id": id, "status": 409, "error": error, "action": action })
        }
        Err(error) => {
            let mut result = json!({ "id": id, "status": error.status().as_u16() });
            result["error"] = error.body().get("error").cloned().unwrap_or(Value::Null);
            result
        }
    }
}

/// A change set decided in one transaction: every named change is locked
/// in id order, then the records that accepting or undoing the set changes.
/// The changes are decided oldest first (newest first for undo), so a
/// change that uses an earlier one's record finds it made, and an undo
/// removes what used a record before the record. Each decision has its own
/// savepoint, so one refusal leaves the others decided. Accepted changes of
/// other services follow one by one after the transaction, as nothing uses
/// what they make. Answers each id's result in the order the ids were sent.
/// A subtask stays with a task of the set whose undo is refused: the set is
/// then decided anew with the subtask's undo refused as well, for the same reason.
async fn together(
    ctx: &Ctx<ActionsController>,
    state: &AppState,
    ids: &[String],
    decision: &str,
    step: impl Fn(&str) -> Step,
) -> Result<Vec<Value>, ApiError> {
    let mut tries = 1;
    let mut kept = Vec::new();
    let set = loop {
        match together_once(ctx, state, ids, decision, &step, &kept, tries == TRIES).await {
            Ok(Err(stay)) => kept.extend(stay),
            Ok(Ok(set)) => break set,
            Err(error) if error.deadlock() && tries < TRIES => tries += 1,
            Err(error) if error.deadlock() => {
                return Err(ApiError::new(StatusCode::CONFLICT, MEANWHILE));
            }
            Err(error) => return Err(error),
        }
    };
    let DecidedSet {
        mut answers,
        events,
        remote,
    } = set;
    for sent in events {
        sent.send(&state.pool);
    }
    for id in remote {
        let named = id.to_string();
        let answer = result_of(ctx, state, &named, || step(&named)).await;
        answers.push((id, answer));
    }
    Ok(ids
        .iter()
        .map(|id| {
            Uuid::parse_str(id)
                .ok()
                .and_then(|uuid| answers.iter().find(|(found, _)| *found == uuid))
                .map(|(_, answer)| answer.clone())
                .unwrap_or_else(|| {
                    json!({ "id": id, "status": 404, "error": ApiError::not_found().body().get("error").cloned().unwrap_or(Value::Null) })
                })
        })
        .collect())
}

/// What the committed transaction of a set leaves to do.
struct DecidedSet {
    answers: Vec<(Uuid, Value)>,
    events: Vec<crate::webhooks::Events>,
    /// The accepted changes of other services.
    remote: Vec<Uuid>,
}

/// The transaction of [`together`], with the undo of the changes `kept`
/// refused. On the `last` try a change in a deadlock is refused, so that the
/// others are still decided. `Err` in `Ok`: rolled back, as these changes must
/// be kept too.
async fn together_once(
    ctx: &Ctx<ActionsController>,
    state: &AppState,
    ids: &[String],
    decision: &str,
    step: impl Fn(&str) -> Step,
    kept: &[(Uuid, Value)],
    last: bool,
) -> Result<Result<DecidedSet, Vec<(Uuid, Value)>>, ApiError> {
    let mut named: Vec<Uuid> = Vec::new();
    for id in ids {
        if let Ok(id) = Uuid::parse_str(id)
            && !named.contains(&id)
        {
            named.push(id);
        }
    }
    let mut tx = state.pool.begin().await?;
    lock_suggestions(&mut tx, ctx.user.id, &named).await?;
    let mut found: Vec<(Uuid, NaiveDateTime)> = sqlx::query_as(&format!(
        "SELECT id, created_at FROM ai_actions WHERE {WITH_HALVES} AND user_id = $2 \
         AND account_id = $3 ORDER BY id FOR UPDATE"
    ))
    .bind(&named)
    .bind(ctx.user.id)
    .bind(ctx.account.id)
    .fetch_all(&mut *tx)
    .await?;
    found.retain(|(id, _)| named.contains(id));
    let ids_found: Vec<Uuid> = found.iter().map(|(id, _)| *id).collect();
    match decision {
        "accept" => lock_records(&mut tx, &Ws::of(ctx), &ids_found).await?,
        "undo" => {
            let undos: Vec<Value> = sqlx::query_scalar(
                "SELECT undo FROM ai_actions WHERE id = ANY($1) AND status = 'applied' \
                 AND undo IS NOT NULL",
            )
            .bind(&ids_found)
            .fetch_all(&mut *tx)
            .await?;
            executor::hold_own_collections(&mut tx, ctx.account.id, &undos).await?;
            executor::lock_undone(&mut tx, &Ws::of(ctx), &undos).await?;
        }
        _ => {}
    }
    // The subtasks the set made, each with the change that made its task.
    let under: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "SELECT s.id, p.id FROM ai_actions s JOIN tasks t ON t.id::text = s.undo ->> 'id' \
         JOIN ai_actions p ON p.undo ->> 'id' = t.parent_id::text \
         WHERE $2 AND s.id = ANY($1) AND s.undo ->> 'kind' = 'destroy_task' \
         AND p.id = ANY($1) AND p.undo ->> 'kind' = 'destroy_task'",
    )
    .bind(&ids_found)
    .bind(decision == "undo")
    .fetch_all(&mut *tx)
    .await?;
    let mut order = found;
    order.sort_by_key(|(id, at)| (*at, *id));
    if decision == "undo" {
        order.reverse();
    }
    let mut answers: Vec<(Uuid, Value)> = Vec::new();
    let mut events = Vec::new();
    let mut remote = Vec::new();
    let mut with_other_half = Vec::new();
    let mut limited = false;
    for (id, _) in order {
        let action = locked(&mut tx, ctx.user.id, ctx.account.id, &id.to_string()).await?;
        // Its other half, named before it, was decided with it.
        if with_other_half.contains(&Some(id)) {
            let body = action.json(ctx.zone);
            answers.push((
                id,
                json!({ "id": id.to_string(), "status": 200, "action": body }),
            ));
            continue;
        }
        if let Some((_, error)) = kept.iter().find(|(kept, _)| *kept == id) {
            let body = action.json(ctx.zone);
            answers.push((
                id,
                json!({ "id": id.to_string(), "status": 409, "error": error, "action": body }),
            ));
            continue;
        }
        let step = step(&id.to_string());
        if action.remote() && matches!(step, Step::Apply { .. }) {
            remote.push(id);
            continue;
        }
        sqlx::query("SAVEPOINT change_set")
            .execute(&mut *tx)
            .await?;
        let decided = decide_in(&mut tx, ctx, &action, step).await;
        let answer = match decided {
            Ok(Outcome::Done(body, sent)) => {
                sqlx::query("RELEASE SAVEPOINT change_set")
                    .execute(&mut *tx)
                    .await?;
                if !limited && !sent.changed().is_empty() {
                    // The set now holds the change log, which a direct write
                    // waits for while it holds its rows. A wait for a row that
                    // `lock_records` could not name gives up before Postgres
                    // looks for a deadlock (`deadlock_timeout`, 1 s unless it
                    // is set), which can end the other write.
                    sqlx::query("SET LOCAL lock_timeout = '200ms'")
                        .execute(&mut *tx)
                        .await?;
                    limited = true;
                }
                events.push(sent);
                with_other_half.push(action.other_half());
                json!({ "id": id.to_string(), "status": 200, "action": body })
            }
            Ok(Outcome::Kept(error, body)) => {
                sqlx::query("RELEASE SAVEPOINT change_set")
                    .execute(&mut *tx)
                    .await?;
                json!({ "id": id.to_string(), "status": 409, "error": error, "action": body })
            }
            Ok(Outcome::Claimed(_)) => unreachable!("decided after the transaction"),
            Ok(Outcome::Refused(error)) => {
                sqlx::query("ROLLBACK TO SAVEPOINT change_set")
                    .execute(&mut *tx)
                    .await?;
                let body = reload(&mut tx, id).await?.json(ctx.zone);
                json!({ "id": id.to_string(), "status": 409, "error": error, "action": body })
            }
            Err(error) if error.deadlock() && !last => return Err(error),
            Err(error) if error.deadlock() => {
                sqlx::query("ROLLBACK TO SAVEPOINT change_set")
                    .execute(&mut *tx)
                    .await?;
                let body = reload(&mut tx, id).await?.json(ctx.zone);
                json!({ "id": id.to_string(), "status": 409, "error": MEANWHILE, "action": body })
            }
            Err(error) => {
                sqlx::query("ROLLBACK TO SAVEPOINT change_set")
                    .execute(&mut *tx)
                    .await?;
                let mut answer = json!({ "id": id.to_string(), "status": error.status().as_u16() });
                answer["error"] = error.body().get("error").cloned().unwrap_or(Value::Null);
                answer
            }
        };
        answers.push((id, answer));
    }
    // Why the undo of a change of the set was refused.
    let refused = |id: &Uuid| {
        let answer = answers.iter().find(|(found, _)| found == id);
        answer.filter(|(_, answer)| answer["status"] != 200)
    };
    let stay: Vec<(Uuid, Value)> = under
        .iter()
        .filter(|(sub, _)| refused(sub).is_none())
        .filter_map(|(sub, task)| Some((sub, task, &refused(task)?.1["error"])))
        // The task too, which is refused for its subtask the next time.
        .flat_map(|(sub, task, why)| [(*sub, why.clone()), (*task, why.clone())])
        .collect();
    if !stay.is_empty() {
        tx.rollback().await?;
        return Ok(Err(stay));
    }
    // Commits wait for one another when they send a NOTIFY.
    sqlx::query("SET LOCAL lock_timeout TO DEFAULT")
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Ok(DecidedSet {
        answers,
        events,
        remote,
    }))
}

/// `PATCH /ai/actions/:id {arguments}`: changes what a proposal will do
/// before it is decided, checked against the tool's input schema the way a
/// proposal is. Of a message to another person only the text changes.
async fn edit(
    ctx: Ctx<ActionsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Response, ApiError> {
    require_ai(&ctx, &state, std::slice::from_ref(&id)).await?;
    let unprocessable = |message: String| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, message);
    #[derive(Deserialize, Default)]
    #[serde(default)]
    struct Sent {
        arguments: Option<Value>,
    }
    let Some(Value::Object(mut arguments)) = params.parse::<Sent>()?.arguments else {
        return Err(unprocessable("Arguments must be an object.".into()));
    };
    let mut tx = state.pool.begin().await?;
    let by = (ctx.user.id, ctx.account.id);
    let uuid = Uuid::parse_str(&id).ok();
    lock_suggestions(&mut tx, ctx.user.id, uuid.as_slice()).await?;
    moved_dates::lock(&mut tx, by, uuid).await?;
    let action = locked(&mut tx, ctx.user.id, ctx.account.id, &id).await?;
    if let Some(error) = action.decided() {
        let body = action.json(ctx.zone);
        return Ok((
            StatusCode::CONFLICT,
            Json(json!({ "error": error, "action": body })),
        )
            .into_response());
    }
    if let Some((service, sends)) = action.sends() {
        let refused = match action.claim() {
            reply::Claim::None => None,
            reply::Claim::Sending => Some(reply::IN_PROGRESS.of(sends)),
            reply::Claim::Unconfirmed => Some(reply::NOT_CONFIRMED.of(sends)),
        };
        if let Some(error) = refused {
            let body = json!({ "error": error, "action": action.json(ctx.zone) });
            return Ok((StatusCode::CONFLICT, Json(body)).into_response());
        }
        let args = reply::edited(sends, &action.arguments, arguments).map_err(unprocessable)?;
        sqlx::query(
            "UPDATE ai_actions SET drafted = COALESCE(drafted, arguments ->> $5), arguments = $2, \
             summary = $3, updated_at = $4 WHERE id = $1",
        )
        .bind(action.id)
        .bind(args)
        .bind(reply::summary(service, sends))
        .bind(time::now())
        .bind(sends.text)
        .execute(&mut *tx)
        .await?;
        let body = reload(&mut tx, action.id).await?.json(ctx.zone);
        tx.commit().await?;
        return Ok(Json(body).into_response());
    }
    let key_ring = ctx.session.token_secret().is_some();
    let tool = if action.remote() {
        None
    } else {
        toolbox::workspace_tool(&mut tx, ctx.account.id, &action.tool, key_ring, true).await?
    };
    let Some(tool) = tool else {
        return Err(unprocessable("This change cannot be edited.".into()));
    };
    let mut schema = tool.input_schema.clone();
    let differs = action.arguments.get(DIFFERS_FROM);
    let differs = differs.filter(|_| action.tool == "tasks_create");
    if differs.is_some() {
        // Not the member's to edit, and accepting reads it.
        arguments.remove(DIFFERS_FROM);
    }
    if tool.extension.is_none() {
        versions::leave_to_tool(&mut schema);
        // The member edits the change's words, not the versions it was made from.
        for key in versions::READ_ARGS {
            arguments.remove(key);
            if let Some(made_from) = action.arguments.get(key) {
                arguments.insert(key.into(), made_from.clone());
            }
        }
    }
    if let Some(problem) = toolbox::argument_problem(&schema, &arguments) {
        return Err(unprocessable(problem));
    }
    let mut args = tool.sent_args(&Value::Object(arguments));
    let (run, shown): (Option<Uuid>, Option<String>) = sqlx::query_as(
        "SELECT r.id, r.context->>'timezone' FROM ai_actions a \
         LEFT JOIN ai_runs r ON r.id = a.ai_run_id WHERE a.id = $1",
    )
    .bind(action.id)
    .fetch_one(&mut *tx)
    .await?;
    // Read as the run's own times were.
    let zone = shown.as_deref().and_then(|zone| zone.parse().ok());
    let ws = Ws::new(&ctx.account, zone.unwrap_or(ctx.zone));
    let sent = args.clone();
    agent::keep_zone(&mut tx, &ws, shown.is_some(), &tool, &mut args).await?;
    // What the edit leaves keeps the time its card shows. A change stored
    // before `keep_zone` has times without an offset, which its card and
    // accepting it read in the workspace's zone or the moved event's own.
    for (key, value) in sent {
        let stored = action.arguments.get(&key);
        if stored == Some(&value) || (without_offset(&value) && stored.is_some_and(without_offset))
        {
            args.insert(key, value);
        }
    }
    if tool.extension.is_none() && tool.name == "events_create" {
        args.remove("timezone");
        if let Some(own) = action.arguments.get("timezone") {
            args.insert("timezone".into(), own.clone());
        }
    }
    if let Some(differs) = differs {
        args.insert(DIFFERS_FROM.into(), differs.clone());
    }
    let mut depends_on = Vec::new();
    for earlier in references(&Value::Object(args.clone())) {
        let usable = match run {
            Some(run) => named(&mut tx, run, earlier).await?,
            None => Err(format!(
                "{NEW}{earlier} names no change of this conversation."
            )),
        };
        match usable {
            Ok(_) if earlier != action.id => depends_on.push(earlier),
            Ok(_) => return Err(unprocessable("A change cannot use its own record.".into())),
            Err(problem) => return Err(unprocessable(problem)),
        }
    }
    if action.suggested {
        list_tasks(&mut tx, &ws, &action.tool, &mut args).await?;
    }
    let summary = toolbox::summary(
        &mut tx,
        &tool,
        &args,
        ctx.account.id,
        ws.zone,
        Some(&ctx.session),
    )
    .await?;
    if says_plainly(&mut tx, &action, ctx.account.id).await? {
        corrections::edited(&mut tx, ctx.account.id, &action, &args).await?;
    }
    let done = sqlx::query(&format!(
        "UPDATE ai_actions SET arguments = $2, summary = $3, updated_at = $4, depends_on = $5, \
         wait_reason = NULLIF(wait_reason, $6) \
         WHERE id = $1 AND {VALID}"
    ))
    .bind(action.id)
    .bind(Value::Object(args))
    .bind(&summary)
    .bind(time::now())
    .bind(&depends_on)
    // The edit can have moved it out of those hours.
    .bind(agent::OFF_HOURS_WAIT_REASON)
    .execute(&mut *tx)
    .await?;
    saved(&done)?;
    if let Some(run) = run.filter(|_| action.tool.starts_with("events_")) {
        moved_dates::pair(&mut tx, &ws, run).await?;
    }
    let body = reload(&mut tx, action.id).await?.json(ctx.zone);
    tx.commit().await?;
    Ok(Json(body).into_response())
}

/// Whether `value` is a day and time that names no offset.
fn without_offset(value: &Value) -> bool {
    value.as_str().map(str::trim).is_some_and(|at| {
        time::parse_time(at, Tz::UTC).is_some()
            && at
                .split_once(['T', 't', ' '])
                .is_some_and(|(_, clock)| !clock.contains(['Z', 'z', '+', '-', 'U', 'u']))
    })
}

/// `reject`: an undecided change is skipped. A skipped event for an end-to-
/// end encrypted calendar forgets its text.
async fn reject_action(
    conn: &mut PgConnection,
    action: &Action,
    account: Uuid,
) -> Result<(), Failure> {
    if let Some(refusal) = action.decided() {
        return Err(Failure::Refused(refusal));
    }
    if action.claim() == reply::Claim::Sending {
        let message = action.sends().map(|(_, s)| reply::IN_PROGRESS.of(s));
        return Err(Failure::Refused(message.unwrap_or(BEING_SAVED).into()));
    }
    // First, as a skipped change can forget what it said.
    let plain = says_plainly(conn, action, account).await?;
    skip(conn, action.id, account).await?;
    if plain {
        corrections::keep(conn, account, action).await?;
    }
    old_instructions::keep(conn, action).await?;
    if !fact_doubts::keep(conn, account, action).await? {
        return Err(Failure::Refused(NOTE_READ_STALE.into()));
    }
    super::self_tuning::after_dismissal(conn, action.ai_run_id).await?;
    Ok(())
}

/// Whether the server may keep what `action` says: it writes to nothing that is
/// end-to-end encrypted, and its run read nothing that is.
async fn says_plainly(
    conn: &mut PgConnection,
    action: &Action,
    account: Uuid,
) -> Result<bool, ApiError> {
    let sealed: bool = sqlx::query_scalar(&format!(
        "SELECT EXISTS (SELECT 1 FROM ai_runs r WHERE r.id = $1 AND {READ_SEALED})"
    ))
    .bind(action.ai_run_id)
    .fetch_one(&mut *conn)
    .await?;
    Ok(!sealed && sealed_write(conn, action, account).await?.is_none())
}

/// Skips the waiting changes that call `server`, which is being
/// disconnected. Says nothing about the member's taste, so the assistant
/// learns nothing from it.
pub(super) async fn skip_of_server(conn: &mut PgConnection, server: Uuid) -> Result<(), ApiError> {
    let waiting = format!(
        "SELECT id, account_id FROM ai_actions \
         WHERE remote_mcp_server_id = $1 AND status = 'proposed' AND {VALID} LIMIT 1 FOR UPDATE"
    );
    while let Some((id, account)) = sqlx::query_as(&waiting)
        .bind(server)
        .fetch_optional(&mut *conn)
        .await?
    {
        skip(conn, id, account).await?;
    }
    Ok(())
}

/// Skips a waiting change, and those that use its record, as they can never
/// be accepted.
async fn skip(conn: &mut PgConnection, action: Uuid, account: Uuid) -> Result<(), ApiError> {
    let mut skipped = vec![action];
    skipped.extend(waiting_dependents(conn, action).await?);
    for id in skipped {
        let skip: Action = sqlx::query_as(&format!(
            "SELECT {} FROM {FROM} WHERE a.id = $1 FOR UPDATE OF a",
            columns()
        ))
        .bind(id)
        .fetch_one(&mut *conn)
        .await?;
        set_status(conn, skip.id, ActionStatus::Rejected).await?;
        forget_sealed(conn, &skip, account).await?;
        // Last: `forget_sealed_text` writes back the arguments as they were.
        forget_keyed(conn, &[skip.id]).await?;
    }
    Ok(())
}

/// What a skipped change forgets where the collection it writes to is end-
/// to-end encrypted.
async fn forget_sealed(
    conn: &mut PgConnection,
    action: &Action,
    account: Uuid,
) -> Result<(), ApiError> {
    match sealed_write(conn, action, account).await? {
        Some(SealedWrite::Record(summary)) => forget_sealed_record(conn, action, &summary).await,
        Some(SealedWrite::Event) => forget_sealed_text(conn, action).await,
        Some(SealedWrite::Note) => forget_sealed_note(conn, action.id, None).await,
        None => Ok(()),
    }
}

/// What a change writes to an end-to-end encrypted collection, which
/// `forget_sealed` strips once it is decided.
enum SealedWrite {
    /// An extension's record, with the summary it keeps.
    Record(String),
    Event,
    Note,
}

async fn sealed_write(
    conn: &mut PgConnection,
    action: &Action,
    account: Uuid,
) -> Result<Option<SealedWrite>, ApiError> {
    if !action.remote()
        && let Some(tool) =
            toolbox::workspace_tool(conn, account, &action.tool, false, true).await?
        && let Some(declared) = tool.extension.as_ref().filter(|d| d.sealed_write())
    {
        return Ok(Some(SealedWrite::Record(declared.sealed_summary())));
    }
    if action.tool == "events_create"
        && sealed::current_version(conn, account, "calendar_events")
            .await?
            .is_some()
    {
        return Ok(Some(SealedWrite::Event));
    }
    if !action.remote() && toolbox::seals_note(conn, account, &action.tool).await? {
        return Ok(Some(SealedWrite::Note));
    }
    Ok(None)
}

/// Why a dismissed change cannot be put back.
pub(crate) const NOT_REOPENED: &str = "This change can no longer be put back.";

/// Puts a dismissed change back to waiting: Undo on a dismiss. Refused
/// once the dismiss stripped what the change said (`forget_keyed`,
/// `forget_sealed`), and after `UNDO_KEPT`. The changes a dismiss took
/// with it (`waiting_dependents`) are put back by naming them too; a
/// self-tuning the dismiss queued stays queued.
async fn reopen_action(
    conn: &mut PgConnection,
    action: &Action,
    account: Uuid,
    zone: Tz,
) -> Result<(), Failure> {
    if action.status != ActionStatus::Rejected {
        return Err(Failure::Refused(format!(
            "This change was {}, not dismissed.",
            action.status.as_str()
        )));
    }
    let kept: bool = sqlx::query_scalar(&format!(
        "SELECT a.updated_at > $2 AND NOT EXISTS (SELECT 1 FROM ai_runs r \
         WHERE r.id = a.ai_run_id AND {READ_SEALED}) FROM ai_actions a WHERE a.id = $1"
    ))
    .bind(action.id)
    .bind(time::now() - UNDO_KEPT)
    .fetch_one(&mut *conn)
    .await?;
    let stripped = action.sealed.is_none() && sealed_write(conn, action, account).await?.is_some();
    if !kept || stripped {
        return Err(Failure::Refused(NOT_REOPENED.into()));
    }
    let goal = (action.goal.as_ref(), &action.arguments);
    let whose = (account, action.user_id);
    if let Some(why) = goal_keeper::stays_dismissed(conn, whose, zone, goal).await? {
        return Err(Failure::Refused(why.into()));
    }
    if let Some(why) = line_changes::refused(conn, account, action).await? {
        return Err(Failure::Refused(why.into()));
    }
    corrections::unkeep(conn, action.id).await?;
    old_instructions::unkeep(conn, action).await?;
    fact_doubts::unkeep(conn, account, action).await?;
    set_status(conn, action.id, ActionStatus::Proposed).await?;
    Ok(())
}

/// A decided note change in a workspace whose notes are end-to-end
/// encrypted keeps only the note's id: `page` when the change made or found
/// it, else the id it named. Its summary never held the text. An append
/// that named its note by date said that date in its summary; with the
/// page's id beside it, the two would give the title of a sealed daily
/// note, so the summary then becomes the one of an append by id.
pub(super) async fn forget_sealed_note(
    conn: &mut PgConnection,
    action: Uuid,
    page: Option<Uuid>,
) -> Result<(), ApiError> {
    let done = sqlx::query(&format!(
        "UPDATE ai_actions SET arguments = CASE \
         WHEN $2::text IS NOT NULL THEN jsonb_build_object('id', $2::text) \
         WHEN jsonb_typeof(arguments) = 'object' AND arguments ? 'id' \
         THEN jsonb_build_object('id', arguments -> 'id') ELSE '{{}}'::jsonb END, \
         summary = CASE WHEN $2::text IS NOT NULL AND tool = 'notes_append' \
         THEN 'Add to a note' WHEN $2::text IS NOT NULL AND tool = 'notes_upsert' \
         THEN 'Add entries to a note' ELSE summary END, \
         result = NULL, updated_at = $3 WHERE id = $1 AND {VALID}"
    ))
    .bind(action)
    .bind(page.map(|page| page.to_string()))
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    saved(&done)
}

/// How long a note written for a workspace whose notes are end-to-end
/// encrypted may wait undecided, its text in plain on the server.
const SEALED_NOTE_WAITS: chrono::TimeDelta = chrono::TimeDelta::days(30);

/// Skips the notes that have waited `SEALED_NOTE_WAITS` for a device in a
/// workspace whose notes are end-to-end encrypted, so that their text goes.
pub(crate) async fn reject_old_sealed_notes(conn: &mut PgConnection) -> Result<(), ApiError> {
    let tools: Vec<String> = toolbox::SEALED_NOTE_WRITES
        .iter()
        .map(|name| format!("'{name}'"))
        .collect();
    let old: Vec<Uuid> = sqlx::query_scalar(&format!(
        "SELECT a.id FROM ai_actions a WHERE a.status = 'proposed' AND a.created_at <= $1 \
         AND a.remote_mcp_server_id IS NULL AND a.tool IN ({}) AND {} \
         AND NOT EXISTS (SELECT 1 FROM sealed_changes x WHERE x.action_id = a.id) FOR UPDATE OF a",
        tools.join(", "),
        agent::sealed_notes_sql("a.account_id")
    ))
    .bind(time::now() - SEALED_NOTE_WAITS)
    .fetch_all(&mut *conn)
    .await?;
    for action in old {
        set_status(conn, action, ActionStatus::Rejected).await?;
        forget_sealed_note(conn, action, None).await?;
    }
    Ok(())
}

/// Whether the run `r` read decrypted text: a keyed run, or a device run
/// whose device sent it records (`device_read`).
const READ_SEALED: &str = "(r.context @> '{\"keyed\": true}'::jsonb \
     OR r.context @> '{\"device_read\": true}'::jsonb)";

/// Skips every change a keyed or device workflow run left that has waited
/// `SEALED_NOTE_WAITS`: its arguments may hold text the run read from an
/// encrypted collection. It keeps the id it named, and a summary that
/// quotes nothing.
pub(crate) async fn reject_old_keyed(conn: &mut PgConnection) -> Result<(), ApiError> {
    let old: Vec<Uuid> = sqlx::query_scalar(&format!(
        "SELECT a.id FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
         WHERE a.status = 'proposed' AND a.created_at <= $1 \
         AND {READ_SEALED} FOR UPDATE OF a"
    ))
    .bind(time::now() - SEALED_NOTE_WAITS)
    .fetch_all(&mut *conn)
    .await?;
    for action in &old {
        set_status(conn, *action, ActionStatus::Rejected).await?;
    }
    forget_keyed(conn, &old).await?;
    Ok(())
}

/// A change of a keyed or device workflow run that was skipped, replaced, failed or
/// undone keeps nothing the run may have read from an encrypted collection:
/// its arguments only the ids they name (`id`, `…_id` or `…_ids` holding a
/// UUID or a list of them), its summary only the tool, and no result, error
/// or undo record. Changes of other runs, and those still waiting or
/// applied, are left as they are.
pub(super) async fn forget_keyed(
    conn: &mut PgConnection,
    actions: &[Uuid],
) -> Result<(), ApiError> {
    if actions.is_empty() {
        return Ok(());
    }
    const UUID: &str =
        "'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'";
    sqlx::query(&format!(
        "UPDATE ai_actions a SET arguments = CASE WHEN jsonb_typeof(a.arguments) = 'object' \
         THEN (SELECT COALESCE(jsonb_object_agg(e.key, e.value), '{{}}'::jsonb) \
               FROM jsonb_each(a.arguments) e \
               WHERE (e.key = 'id' OR e.key LIKE '%\\_id' OR e.key LIKE '%\\_ids') \
               AND CASE jsonb_typeof(e.value) \
                   WHEN 'string' THEN e.value #>> '{{}}' ~ {UUID} \
                   WHEN 'array' THEN NOT EXISTS (SELECT 1 FROM jsonb_array_elements(e.value) x \
                        WHERE jsonb_typeof(x) <> 'string' OR NOT (x #>> '{{}}' ~ {UUID})) \
                   ELSE false END) \
         ELSE '{{}}'::jsonb END, \
         summary = upper(left(replace(a.tool, '_', ' '), 1)) || substr(replace(a.tool, '_', ' '), 2), \
         result = NULL, error = NULL, undo = NULL, source = NULL, drafted = NULL, updated_at = $2 \
         WHERE a.id = ANY($1) AND a.status IN ('rejected', 'replaced', 'failed', 'undone') \
         AND EXISTS (SELECT 1 FROM ai_runs r WHERE r.id = a.ai_run_id AND {READ_SEALED})"
    ))
    .bind(actions)
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Deletes the earlier ciphertext kept for Undo from the changes applied
/// more than `UNDO_KEPT` ago, which the app no longer offers to undo.
pub(crate) async fn forget_expired_undo(conn: &mut PgConnection) -> Result<(), sqlx::Error> {
    // The kind is written into the SQL so that the partial index on it fits.
    sqlx::query(&format!(
        "UPDATE ai_actions SET undo = NULL WHERE status = 'applied' \
         AND undo ->> 'kind' = '{SEALED_PAGE_UNDO}' AND applied_at <= $1"
    ))
    .bind(time::now() - UNDO_KEPT)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Deletes the earlier ciphertexts of `page` kept for Undo: after a later
/// change to the page only that one can be undone, and a deleted page has
/// nothing to put back.
pub(crate) async fn forget_page_undo(
    conn: &mut PgConnection,
    account: Uuid,
    page: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(&format!(
        "UPDATE ai_actions SET undo = NULL WHERE account_id = $1 \
         AND undo ->> 'kind' = '{SEALED_PAGE_UNDO}' AND undo ->> 'id' = $2"
    ))
    .bind(account)
    .bind(page.to_string())
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// After a device saved `page` itself: deletes the earlier ciphertexts kept
/// for Undo, which that save put out of use. The rest of each record stays
/// until it expires, so that Undo still answers that the note was edited.
/// Run once the save has committed, never inside its transaction: Undo
/// locks the action's row and then the page's, the other order.
pub(crate) async fn forget_page_undo_text(
    pool: &sqlx::PgPool,
    account: Uuid,
    page: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(&format!(
        "UPDATE ai_actions SET undo = undo - 'ciphertext' WHERE account_id = $1 \
         AND undo ->> 'kind' = '{SEALED_PAGE_UNDO}' AND undo ->> 'id' = $2 \
         AND undo ? 'ciphertext'"
    ))
    .bind(account)
    .bind(page.to_string())
    .execute(pool)
    .await?;
    Ok(())
}

pub(super) async fn set_status(
    conn: &mut PgConnection,
    id: Uuid,
    status: ActionStatus,
) -> Result<(), ApiError> {
    let done = sqlx::query(&format!(
        "UPDATE ai_actions SET status = $2, updated_at = $3 WHERE id = $1 AND {VALID}"
    ))
    .bind(id)
    .bind(status.as_str())
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    saved(&done)
}

/// `validates :ai_run, presence: true, unless: :client`, as a condition on
/// an update; the foreign key cascades, so a run is missing only when its
/// id is.
pub(super) const VALID: &str = "(client IS NOT NULL OR ai_run_id IS NOT NULL)";

/// `update!` of an action that is not [`VALID`] matches no row and fails.
pub(super) fn saved(done: &PgQueryResult) -> Result<(), ApiError> {
    if done.rows_affected() == 0 {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Ai run can't be blank",
        ));
    }
    Ok(())
}

/// A decided create in an end-to-end encrypted extension collection keeps
/// only the record's id.
pub(super) async fn forget_sealed_record(
    conn: &mut PgConnection,
    action: &Action,
    summary: &str,
) -> Result<(), ApiError> {
    let done = sqlx::query(&format!(
        "UPDATE ai_actions SET arguments = '{{}}'::jsonb, \
         result = CASE WHEN result ? 'id' THEN jsonb_build_object('id', result -> 'id') END, \
         summary = $2, updated_at = $3 WHERE id = $1 AND {VALID}"
    ))
    .bind(action.id)
    .bind(summary)
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    saved(&done)
}

/// `forget_sealed_text!`.
pub(super) async fn forget_sealed_text(
    conn: &mut PgConnection,
    action: &Action,
) -> Result<(), ApiError> {
    let mut arguments = action.arguments.as_object().cloned().unwrap_or_default();
    for field in SEALED_EVENT_FIELDS {
        arguments.remove(*field);
    }
    let done = sqlx::query(&format!(
        "UPDATE ai_actions SET arguments = $2, \
         result = CASE WHEN result IS NULL THEN NULL \
                       WHEN result ? 'id' THEN jsonb_build_object('id', result -> 'id') \
                       ELSE '{{}}'::jsonb END, \
         summary = 'Create event (end-to-end encrypted)', updated_at = $3 \
         WHERE id = $1 AND {VALID}"
    ))
    .bind(action.id)
    .bind(Value::Object(arguments))
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    saved(&done)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_edit_of_a_note_saved_since_it_was_proposed_is_shown_again() {
        let at = |s: &str| NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S").unwrap();
        let base = Some(at("2026-12-04 10:00:00"));
        assert!(stale(base, at("2026-12-04 10:00:01")));
        assert!(!stale(base, at("2026-12-04 10:00:00")));
        assert!(!stale(None, at("2026-12-04 10:00:01")));

        let body = json!({ "id": "p", "body": "new" });
        assert!(edits_body("notes_update", &body));
        assert!(!edits_body(
            "notes_update",
            &json!({ "id": "p", "title": "x" })
        ));
        assert!(edits_body(
            "notes_update",
            &json!({ "id": "p", "body": null })
        ));
        assert!(edits_body("notes_replace_section", &json!({ "id": "p" })));
        for (canvas_edit, removes) in [
            (json!({ "id": "p", "remove": ["a"] }), true),
            (json!({ "id": "p", "disconnect": ["e"] }), true),
            (
                json!({ "id": "p", "remove": [], "place": [{ "card": "a", "x": 0 }] }),
                false,
            ),
        ] {
            assert_eq!(edits_body("notes_edit_canvas", &canvas_edit), removes);
        }
        assert!(!edits_body("notes_append", &json!({ "id": "p" })));
    }

    #[test]
    fn summaries_name_a_daily_note_in_the_workspaces_date_format() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 23).unwrap();
        let sent = "Add to “2026-12-18” · Add task “Ring 2026-12-18” · Add to “2026-02-31” · Add to “2025-12-18”";
        assert_eq!(
            with_day_labels(sent, &json!({ "date_format": "month_day" }), today),
            "Add to “Dec 18” · Add task “Ring 2026-12-18” · Add to “2026-02-31” · Add to “Dec 18 2025”"
        );
        assert_eq!(
            with_day_labels("“2026-12-18”", &json!({ "date_format": "dmy" }), today),
            "“18/12/2026”"
        );
        for (summary, named) in [
            ("Edit “2026-12-18”: − 1 line", "“Edit 18 Dec: − 1 line”"),
            (
                "People: log interaction “2026-12-18”",
                "“Interaction on 18 Dec”",
            ),
            ("Code: open PR “2026-12-18”", "“PR on 18 Dec”"),
            ("People: add “Mira”", "“Mira”"),
        ] {
            assert_eq!(named_in(summary, &json!({}), today), named);
        }
    }
}
