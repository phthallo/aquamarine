//! What follows a journal entry (`journal_entries`): which side writes its
//! line, and what the AI run that read it asked for. The server follows the
//! runs of the entries it wrote, so that the workflow such an entry asks for
//! starts with no device open.
use aquamarine_core::note_write::journal::{has_entry, line, without_entry};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{delete, put};
use axum::{Json, Router};
use chrono::NaiveDateTime;
use serde_json::{Value, json};
use sqlx::{Connection, FromRow, PgConnection, PgPool};
use uuid::Uuid;

use super::ai::runs::{self, Asked};
use super::needs::QUESTION_DAYS;
use super::workflow_requests::{self, MAX_WAITING};
use super::{client_ids, journal, pages};
use crate::auth::{Controller, Ctx, Rule};
use crate::changes::Changes;
use crate::webhooks::Events;
use crate::{ApiError, AppState, time};

pub struct JournalEntryController;

impl Controller for JournalEntryController {
    const PATH: &'static str = journal::JournalController::PATH;
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/journal/{id}/taken", put(taken))
        .route("/journal/{id}/workflow", delete(dismiss))
}

fn entry_id(id: &str) -> Result<Uuid, ApiError> {
    Uuid::parse_str(id).map_err(|_| ApiError::not_found())
}

/// `PUT /journal/:id/taken`: the app is about to write an entry that the
/// phone may have sent as well. `written` says whether the server wrote it.
/// When it did not, a later `POST /journal` with the id writes nothing, so
/// the app writes the line. The same lock as that route's decides which of
/// the two came first. An `ai_run_id` without `written` is the run that reads
/// an encrypted workspace's entry. `left_note` says that the entry is only a
/// request: the server took its line out of the note again, where another entry
/// may have its `anchor` since, or the app leaves its line out.
/// `workflow` says what became of the workflow that the entry asked for: it has
/// a run (`started`), waits to start by itself (`queued`) or for the member's
/// Run (`asks`), or was dismissed or replaced by a newer entry's (`answered`).
/// Null: none was asked for, or saving that failed. `workflow_run_id` is the
/// run it has or starts with.
async fn taken(
    ctx: Ctx<JournalEntryController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let id = entry_id(&id)?;
    let (account, user) = (ctx.account.id, ctx.user.id);
    let mut tx = state.pool.begin().await?;
    client_ids::xact_lock(&mut tx, &journal::lock_name(account, user)).await?;
    sqlx::query(
        "INSERT INTO journal_entries (account_id, user_id, id, created_at) \
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
    )
    .bind(account)
    .bind(user)
    .bind(id)
    .bind(time::now())
    .execute(&mut *tx)
    .await?;
    type Row = (
        Option<Uuid>,
        Option<String>,
        bool,
        Option<Uuid>,
        Uuid,
        Option<String>,
    );
    let (page, anchor, left_note, run, workflow_run, workflow): Row = sqlx::query_as(
        "SELECT e.page_id, e.anchor, e.left_note, e.ai_run_id, r.id, CASE \
           WHEN EXISTS (SELECT 1 FROM ai_runs a WHERE a.id = r.id AND a.account_id = $1) \
             THEN 'started' \
           WHEN EXISTS (SELECT 1 FROM workflow_requests q JOIN workflows w \
             ON w.id = q.workflow_id WHERE q.run_id = r.id AND w.account_id = $1) THEN 'queued' \
           WHEN e.workflow_id IS NOT NULL THEN 'asks' \
           WHEN e.workflow_answered THEN 'answered' END \
         FROM journal_entries e \
         CROSS JOIN LATERAL (SELECT COALESCE(e.workflow_run_id, e.id) AS id) r \
         WHERE e.account_id = $1 AND e.user_id = $2 AND e.id = $3",
    )
    .bind(account)
    .bind(user)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({
        "id": id.to_string(),
        "written": anchor.is_some(),
        "page_id": page.map(|p| p.to_string()),
        "anchor": anchor,
        "left_note": left_note,
        "ai_run_id": run.map(|r| r.to_string()),
        "workflow": workflow,
        "workflow_run_id": workflow_run.to_string(),
    })))
}

/// `DELETE /journal/:id/workflow`: the member doesn't want the workflow that
/// the entry asked for and that waits for Run or to start by itself. A run
/// that started goes on.
async fn dismiss(
    ctx: Ctx<JournalEntryController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let (owner, entry) = ((ctx.account.id, ctx.user.id), entry_id(&id)?);
    let mut tx = state.pool.begin().await?;
    withdraw(&mut tx, owner, entry).await?;
    answered(&mut tx, owner, entry).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Takes back the request that the entry made or joined, if it still waits to
/// start, for every entry that asked for the same run.
async fn withdraw(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    entry: Uuid,
) -> Result<(), sqlx::Error> {
    let run: Option<Uuid> = sqlx::query_scalar(
        "SELECT COALESCE(workflow_run_id, id) FROM journal_entries \
         WHERE account_id = $1 AND user_id = $2 AND id = $3",
    )
    .bind(account)
    .bind(user)
    .bind(entry)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(run) = run else {
        return Ok(());
    };
    if !workflow_requests::withdraw(conn, (account, user), run).await? {
        return Ok(());
    }
    sqlx::query(
        "UPDATE journal_entries SET workflow_answered = true \
         WHERE account_id = $1 AND user_id = $2 AND (id = $3 OR workflow_run_id = $3)",
    )
    .bind(account)
    .bind(user)
    .bind(run)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// The run that a newer entry asked `workflow` for, when the entry's own
/// request no longer waits: an app that has not heard of it still offers Run.
pub(super) async fn newer(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    entry: Uuid,
    workflow: Uuid,
) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT r.id FROM journal_entries e \
         JOIN journal_entries n ON n.account_id = e.account_id AND n.user_id = e.user_id \
           AND (COALESCE(n.written_at, n.created_at), n.id) \
             > (COALESCE(e.written_at, e.created_at), e.id) \
         CROSS JOIN LATERAL (SELECT COALESCE(n.workflow_run_id, n.id) AS id) r \
         WHERE e.account_id = $1 AND e.user_id = $2 AND e.id = $3 \
           AND e.workflow_id IS NULL AND e.workflow_answered AND (n.workflow_id = $4 \
             OR EXISTS (SELECT 1 FROM workflow_requests q \
               WHERE q.run_id = r.id AND q.workflow_id = $4) \
             OR EXISTS (SELECT 1 FROM ai_runs a WHERE a.id = r.id AND a.workflow_id = $4)) \
         ORDER BY COALESCE(n.written_at, n.created_at) DESC, n.id DESC LIMIT 1",
    )
    .bind(account)
    .bind(user)
    .bind(entry)
    .bind(workflow)
    .fetch_optional(conn)
    .await
}

/// Ends the wait of the entry's workflow for Run.
pub(super) async fn answered(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    entry: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE journal_entries SET workflow_id = NULL, workflow_answered = true \
         WHERE account_id = $1 AND user_id = $2 AND id = $3 AND workflow_id IS NOT NULL",
    )
    .bind(account)
    .bind(user)
    .bind(entry)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

#[derive(FromRow)]
struct Entry {
    account_id: Uuid,
    user_id: Uuid,
    id: Uuid,
    page_id: Option<Uuid>,
    /// Null when the app writes the line.
    anchor: Option<String>,
    written_at: NaiveDateTime,
}

/// What is left to do once the run's end is saved.
pub(super) struct Followed {
    /// The run asked for, of the workflow to start.
    start: Uuid,
    events: Option<Events>,
}

impl Followed {
    pub(super) async fn go(self, pool: &PgPool) {
        if let Some(events) = self.events {
            events.send(pool);
        }
        workflow_requests::start_waiting(pool, self.start, time::now()).await;
    }
}

/// Does what the finished run `run` asked for, when it read an entry sent to
/// `POST /journal`. Part of the transaction that ends the run, so that it is
/// done exactly once; what fails is undone alone and leaves the run ended.
pub(super) async fn ended(
    conn: &mut PgConnection,
    run: Uuid,
) -> Result<Option<Followed>, sqlx::Error> {
    let entry: Option<Entry> = sqlx::query_as(
        "SELECT account_id, user_id, id, page_id, anchor, written_at FROM journal_entries \
         WHERE ai_run_id = $1",
    )
    .bind(run)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(entry) = entry else {
        return Ok(None);
    };
    let asked = runs::asked(conn, run).await?;
    let mut start = ask_to_start(conn, &entry, &asked).await;
    // Such as a deadlock. A workflow deleted since is not found again.
    if matches!(&start, Err(error) if !matches!(error, sqlx::Error::RowNotFound)) {
        start = ask_to_start(conn, &entry, &asked).await;
    }
    // Without a saved request the line stays: nothing else says for certain
    // what the member wrote.
    let start = match start {
        Ok(Some(start)) => start,
        Ok(None) => return Ok(None),
        Err(error) => {
            tracing::error!(%run, %error, "the workflow an entry asked for was not saved");
            return Ok(None);
        }
    };
    let events = match leave_note(conn, &entry, &asked).await {
        Ok(events) => events,
        Err(error) => {
            let error = error.body();
            tracing::warn!(%run, %error, "an entry that is only a request stays in its note");
            None
        }
    };
    Ok(Some(Followed { start, events }))
}

/// Saves the request for the workflow the entry asked for, and answers
/// the id of the run it starts with. `None` when it asked for none, or when
/// the member starts it: text from outside may have asked for it, its time to
/// start by itself has passed, or too many of their requests wait already. A
/// workflow that was deleted since is an error.
async fn ask_to_start(
    conn: &mut PgConnection,
    entry: &Entry,
    asked: &Asked,
) -> Result<Option<Uuid>, sqlx::Error> {
    let Some(workflow) = asked.workflow else {
        return Ok(None);
    };
    let mut tx = conn.begin().await?;
    sqlx::query(
        "SELECT 1 FROM workflows WHERE id = $1 AND account_id = $2 \
         AND user_id = $3 AND proposed_by IS NULL",
    )
    .bind(workflow)
    .bind(entry.account_id)
    .bind(entry.user_id)
    .fetch_one(&mut *tx)
    .await?;
    let start_by = workflow_requests::start_by(entry.written_at, asked.zone);
    let run = if !asked.outside && time::now() < start_by {
        workflow_requests::add(&mut tx, (workflow, entry.user_id), entry.id, start_by).await?
    } else {
        None
    };
    if let Some(run) = run {
        sqlx::query(
            "UPDATE journal_entries SET workflow_run_id = $4 \
             WHERE account_id = $1 AND user_id = $2 AND id = $3 AND id <> $4",
        )
        .bind(entry.account_id)
        .bind(entry.user_id)
        .bind(entry.id)
        .bind(run)
        .execute(&mut *tx)
        .await?;
        // This start answers the earlier entries that wait for Run.
        sqlx::query(
            "UPDATE journal_entries SET workflow_id = NULL, workflow_answered = true \
             WHERE account_id = $1 AND user_id = $2 AND workflow_id = $3 \
               AND COALESCE(written_at, created_at) <= $4",
        )
        .bind(entry.account_id)
        .bind(entry.user_id)
        .bind(workflow)
        .bind(entry.written_at)
        .execute(&mut *tx)
        .await?;
    } else {
        wait_for_member(&mut tx, entry.id, workflow).await?;
    }
    tx.commit().await?;
    Ok(run)
}

/// Leaves the workflow that was asked for as the run `run` to the member's
/// Run or Dismiss in Needs you. Of the entries that wait there for one
/// workflow only the newest does, and of all the member's the newest
/// `MAX_WAITING`.
pub(super) async fn wait_for_member(
    conn: &mut PgConnection,
    run: Uuid,
    workflow: Uuid,
) -> Result<(), sqlx::Error> {
    // The workflow's row before the lock, as a caller may hold it already.
    let owner: Option<(Uuid, Uuid)> =
        sqlx::query_as("SELECT account_id, user_id FROM workflows WHERE id = $1 FOR KEY SHARE")
            .bind(workflow)
            .fetch_optional(&mut *conn)
            .await?;
    let Some((account, user)) = owner else {
        return Ok(());
    };
    // Two at once would each miss the other's entry.
    client_ids::xact_lock(conn, &format!("waiting_entries:{account}:{user}")).await?;
    // The entry whose id the run has, and those that joined its request.
    sqlx::query(
        "UPDATE journal_entries SET workflow_id = $4, workflow_run_id = NULL \
         WHERE account_id = $1 AND user_id = $2 AND (id = $3 OR workflow_run_id = $3)",
    )
    .bind(account)
    .bind(user)
    .bind(run)
    .bind(workflow)
    .execute(&mut *conn)
    .await?;
    // One that Needs you no longer shows takes no other's place.
    sqlx::query(&format!(
        "WITH waiting AS (SELECT id, workflow_id, COALESCE(written_at, created_at) AS at \
             FROM journal_entries \
             WHERE account_id = $1 AND user_id = $2 AND workflow_id IS NOT NULL \
               AND created_at > now() AT TIME ZONE 'UTC' - interval '{QUESTION_DAYS} days'), \
           newest AS (SELECT DISTINCT ON (workflow_id) id, at FROM waiting \
             ORDER BY workflow_id, at DESC, id DESC), \
           kept AS (SELECT id FROM newest ORDER BY at DESC, id DESC LIMIT $3) \
         UPDATE journal_entries SET workflow_id = NULL, workflow_answered = true \
         WHERE account_id = $1 AND user_id = $2 AND workflow_id IS NOT NULL \
           AND id NOT IN (SELECT id FROM kept)"
    ))
    .bind(account)
    .bind(user)
    .bind(MAX_WAITING)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Takes an entry that is only a request back out of its note, as `unjournal`
/// in `clients/app/src/capture.ts` does. One edited since stays. An entry whose
/// line the app writes is only marked.
async fn leave_note(
    conn: &mut PgConnection,
    entry: &Entry,
    asked: &Asked,
) -> Result<Option<Events>, ApiError> {
    if !asked.leaves_note {
        return Ok(None);
    }
    let Some(anchor) = &entry.anchor else {
        mark_left(conn, entry).await?;
        return Ok(None);
    };
    let Some(page) = entry.page_id else {
        return Ok(None);
    };
    let mut tx = conn.begin().await?;
    let author = journal::author(&mut tx, entry.account_id, entry.user_id).await?;
    let line = line(anchor, &asked.prompt, author.as_deref());
    let mut changes = Changes::new(entry.account_id);
    changes.by_agent();
    let (mut left, mut shared) = (false, false);
    pages::change_body(&mut tx, entry.account_id, &mut changes, page, |body| {
        let without = without_entry(body, &line);
        left = without.is_some();
        shared = without.as_deref().is_some_and(|b| has_entry(b, anchor));
        without.unwrap_or_else(|| body.to_string())
    })
    .await?;
    if !left {
        return Ok(None);
    }
    // Tasks made from the entry would otherwise link to one that is gone. With
    // another entry of that stamp, nothing says whose they are.
    let tasks: Vec<Uuid> = sqlx::query_scalar(
        "UPDATE tasks SET page_id = NULL, source_anchor = NULL, updated_at = $4 \
         WHERE id IN (SELECT id FROM tasks WHERE account_id = $1 AND page_id = $2 \
         AND source_anchor = $3 AND NOT $5 ORDER BY id FOR UPDATE) RETURNING id",
    )
    .bind(entry.account_id)
    .bind(page)
    .bind(anchor)
    .bind(time::now())
    .bind(shared)
    .fetch_all(&mut *tx)
    .await?;
    for task in tasks {
        changes.updated("Task", task);
    }
    mark_left(&mut tx, entry).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    Ok(Some(events))
}

async fn mark_left(conn: &mut PgConnection, entry: &Entry) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE journal_entries SET left_note = true \
         WHERE account_id = $1 AND user_id = $2 AND id = $3",
    )
    .bind(entry.account_id)
    .bind(entry.user_id)
    .bind(entry.id)
    .execute(conn)
    .await?;
    Ok(())
}
