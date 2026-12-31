//! What a member gives an outside agent of theirs in the app: a task, with its title
//! and notes as the goal. It is a brief as an orchestrator's (`briefs.rs`), so the
//! agent claims the task, asks and finishes as with any it was given. Nobody checks
//! the work, which waits for the member then (`checks.rs`).
//!
//! Only an agent that is signed in for this member and may read and change tasks gets
//! one. Nothing is started: the agent hears of it when it next waits or reads.
use axum::Json;
use axum::Router;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::put;
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::orchestrator::works;
use super::questions::line;
use super::{ChannelsCtx, Draft, GENERAL_OFF, MAX_CHARS, OFF, Who, app_only, briefs, claims};
use super::{hold, id_in, key, lock, open, post, project_of, refused, shown, tell};
use crate::auth;
use crate::changes::Changes;
use crate::params::Params;
use crate::routes::tasks::{self, Stored, Ws};
use crate::{ApiError, AppState, time};
use aquamarine_core::untrusted::invisible;

pub(super) fn router() -> Router<AppState> {
    Router::new().route("/channels/given/{task}", put(give).delete(take_back))
}

/// The message that gives `task` to `client`, and the goal in it: the title and notes,
/// or only the title when both are too long for a message.
fn words(task: &Stored, client: &str) -> (String, String) {
    let title = line(task.f.title.as_deref().unwrap_or_default());
    let notes = task.f.notes.as_deref().unwrap_or_default();
    let notes: String = notes.chars().filter(|c| !invisible(*c)).collect();
    let said = |goal: &str| format!("@{client}\n\nGoal: {goal}");
    let whole = format!("{title}\n\n{}", notes.trim());
    let goal = match whole.trim() {
        whole if said(whole).chars().count() <= MAX_CHARS => whole.to_string(),
        _ => title,
    };
    (said(&goal), goal)
}

/// Ends the claim on `task` and its open `brief`, for `reason`, as the triggers
/// `end_task_claim` and `end_task_given` do. The caller has the locks of both.
async fn release(
    conn: &mut PgConnection,
    task: Uuid,
    brief: Option<&briefs::Brief>,
    reason: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE task_claims SET ended_at = $2, end_reason = $3 WHERE task_id = $1 \
         AND ended_at IS NULL",
    )
    .bind(task)
    .bind(time::now())
    .bind(reason)
    .execute(&mut *conn)
    .await?;
    let Some(brief) = brief else {
        return Ok(());
    };
    briefs::end(conn, brief.id, reason).await?;
    if matches!(&*brief.state, "checking" | "yours") {
        sqlx::query(
            "UPDATE task_checks SET ended_at = COALESCE(ended_at, $2), \
             end_reason = COALESCE(end_reason, $3), told = checker_user IS NULL, \
             doer_told = false WHERE brief_id = $1 \
             AND round = (SELECT max(round) FROM task_checks WHERE brief_id = $1)",
        )
        .bind(brief.id)
        .bind(time::now())
        .bind(reason)
        .execute(conn)
        .await?;
    }
    Ok(())
}

/// Whether the app `client` of `user` has a task already: by the claim of `holder`,
/// else by a `brief` that it didn't take yet.
async fn has_it(
    conn: &mut PgConnection,
    holder: Option<claims::Holder>,
    brief: Option<&briefs::Brief>,
    user: Uuid,
    client: &str,
) -> Result<bool, sqlx::Error> {
    if let Some(holder) = holder {
        return sqlx::query_scalar(
            "SELECT (holder_id, client) = ($2, $3) FROM task_claims WHERE id = $1",
        )
        .bind(holder.claim)
        .bind(user)
        .bind(client)
        .fetch_one(conn)
        .await;
    }
    Ok(brief.is_some_and(|brief| {
        brief.state == "given"
            && brief.to_agent.is_none()
            && (brief.by_user, &*brief.to_client) == (user, client)
    }))
}

/// `PUT /channels/given/:task` with `client`: gives the task to that app of the
/// member, in the channel of its project, or in General without one. Whoever had it
/// has it no more. Another member's assignment becomes this member's own, whose agent
/// has the task. Answers what `GET /channels/claims` lists for it, null while its agent
/// works on it. Given again, it changes nothing. 422 with the code `channel_off` when
/// that channel is off.
async fn give(
    ctx: ChannelsCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    app_only(&ctx)?;
    let ws = Ws::of(&ctx);
    let (account, user) = (ws.account_id, ctx.user.id);
    let client = params.text("client");
    let who = Who::member(&ctx);
    let mut tx = state.pool.begin().await?;
    lock(&mut tx, account, &who).await?;
    let task = tasks::find_for_update(&mut tx, &ws, &id).await?;
    if task.closed() {
        return Err(refused("This task is closed."));
    }
    let channel = open(&mut tx, account, &key(task.f.project_id), true)
        .await
        .map_err(|error| {
            let why = error.body()["error"].clone();
            if why == json!(OFF) || why == json!(GENERAL_OFF) {
                let body = json!({ "error": why, "code": "channel_off" });
                return ApiError::with(StatusCode::UNPROCESSABLE_ENTITY, body);
            }
            error
        })?;
    let agents = auth::agents_of(&mut tx, account, user).await?;
    let its: Vec<_> = agents.iter().filter(|s| s.client() == client).collect();
    if its.is_empty() {
        return Err(refused("This agent isn't signed in for you."));
    }
    if !its.into_iter().any(works) {
        return Err(refused(format!(
            "{client} may not read and change tasks. Sign it in again with that access."
        )));
    }
    let holder = claims::holder_of(&mut tx, task.id).await?;
    let brief = briefs::open_brief(&mut tx, account, task.id, "FOR UPDATE").await?;
    let mut changes = Changes::new(account);
    if !has_it(&mut tx, holder, brief.as_ref(), user, &client).await? {
        release(&mut tx, task.id, brief.as_ref(), "assigned").await?;
        if task.f.assignee_id.is_some_and(|assignee| assignee != user) {
            let mut own = task.clone();
            own.f.assignee_id = Some(user);
            tasks::save(&mut tx, &mut changes, &ws, &task, own, None).await?;
        }
        hold(&mut tx, &channel).await?;
        let (text, goal) = words(&task, &client);
        let mut draft = Draft::new(&text, None, None, None)?;
        draft.thread = Some(task.id);
        // The notes can have others' words.
        draft.names_nobody = true;
        let (message, _) = post(&mut tx, account, &channel, &who, draft, ctx.zone).await?;
        let message = id_in(message.get("id"), "id")?.ok_or_else(ApiError::internal)?;
        sqlx::query(
            "INSERT INTO channel_mentions (message_id, user_id, client, name) \
             VALUES ($1, $2, $3, $3)",
        )
        .bind(message)
        .bind(user)
        .bind(&client)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "INSERT INTO task_briefs (account_id, channel_id, task_id, message_id, from_id, goal, \
             settled, check_how, stop, for_id, by_user, by_client, by_session, sign_in_id, \
             to_client, created_at, changed_at) \
             VALUES ($1, $2, $3, $4, $4, $5, '', '', '', $6, $6, '', '', $6, $7, $8, $8)",
        )
        .bind(account)
        .bind(channel.id)
        .bind(task.id)
        .bind(message)
        .bind(goal)
        .bind(user)
        .bind(&client)
        .bind(time::now())
        .execute(&mut *tx)
        .await?;
    }
    let resting = briefs::resting(&mut tx, account).await?;
    let now = resting.into_iter().find(|(of, _)| *of == task.id);
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(json!(now.map(|(_, now)| now))))
}

/// `DELETE /channels/given/:task`: takes the task back from the agent that has it, by a
/// claim or because it was given to it. Any member can, as any can assign it to
/// somebody else. 204, also when no agent has it.
async fn take_back(
    ctx: ChannelsCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    app_only(&ctx)?;
    let ws = Ws::of(&ctx);
    let account = ws.account_id;
    let mut tx = state.pool.begin().await?;
    lock(&mut tx, account, &Who::member(&ctx)).await?;
    let task = tasks::find_for_update(&mut tx, &ws, &id).await?;
    // Held, so that archiving the project waits.
    project_of(&mut tx, account, &key(task.f.project_id)).await?;
    claims::holder_of(&mut tx, task.id).await?;
    let brief = briefs::open_brief(&mut tx, account, task.id, "FOR UPDATE").await?;
    release(&mut tx, task.id, brief.as_ref(), "taken_back").await?;
    tell(&mut tx, account, task.f.project_id).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Gives `who`, an outside agent that waits or reads, its place in the channels where a
/// task was given to it and that it hasn't used, just before the message that says so.
pub(super) async fn arrives(
    conn: &mut PgConnection,
    account: Uuid,
    who: &Who,
) -> Result<(), sqlx::Error> {
    if who.kind != "client" {
        return Ok(());
    }
    sqlx::query(&format!(
        "INSERT INTO channel_places (channel_id, reader_id, client, session, read_to, heard_to, \
         used_at) SELECT c.id, $2, $3, $4, \
           LEAST(min(m.number) - 1, GREATEST(c.last_number - 50, 0)), min(m.number) - 1, $5 \
         FROM task_briefs b JOIN channel_messages m ON m.id = b.message_id \
         JOIN channels c ON c.id = b.channel_id \
         WHERE b.account_id = $1 AND b.state = 'given' AND b.by_user = $2 AND b.to_client = $3 \
         AND b.to_agent IS NULL AND COALESCE(b.to_session, $4) = $4 AND {} \
         GROUP BY c.id ORDER BY c.id ON CONFLICT DO NOTHING",
        shown()
    ))
    .bind(account)
    .bind(who.user)
    .bind(&who.client)
    .bind(&who.session)
    .bind(time::now())
    .execute(conn)
    .await?;
    Ok(())
}
