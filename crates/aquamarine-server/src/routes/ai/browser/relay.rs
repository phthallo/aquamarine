//! A browser task where notes are end-to-end encrypted: the member's app asks
//! the model and decides each step (`aquamarine_core::browser_task::driver`).
//! It and the Task tab encrypt what they say to each other with a key that the
//! app makes and hands over in the start link's fragment, which no request
//! carries. The server passes the messages on, holds the task's sign-in, start
//! and time limits, and keeps what the app sealed for the member's devices.
use aquamarine_core::browser_task::task::Relay;
use serde::Deserialize;

use super::super::left_off;
use super::super::sealed_changes::{self, Sealed};
use super::task::ms;
use super::{
    ApiError, AppState, BrowserTasksController, Bytes, Ctx, Duration, Ending, Instant, Json,
    NaiveDateTime, POLL, Path, PgConnection, Phase, Reason, SELECT, State, StatusCode, Stored,
    Task, Uuid, Value, coded, emit, end, json, live, mine, over, params, results, runs, sealed,
    settle, task, time, touch,
};

/// How long the app may be silent, as any run that a device drives.
const GONE: chrono::TimeDelta = chrono::TimeDelta::minutes(runs::STALE_AFTER_MINUTES);
const APP_GONE: &str = "The task stopped because the app that ran it was closed.";
/// How long a request waits for the Task tab's next message.
const HELD: Duration = Duration::from_secs(20);
/// A message holds a whole read, twice over in base64.
const MESSAGE_BYTES: usize = 200 * 1024;
const MESSAGES: i64 = 20;

const PLAIN: &str = "This task takes only encrypted messages. Update the Aquamarine extension.";

pub(super) fn plain_refused() -> ApiError {
    coded(StatusCode::UNPROCESSABLE_ENTITY, "sealed_task", PLAIN)
}

/// Why the task is over although no limit of its own is reached.
pub(super) fn due(task: &Task, now: NaiveDateTime) -> Option<Ending> {
    let relay = task.state.relay.as_ref()?;
    let runs = matches!(task.phase, Phase::Ready | Phase::Active);
    (runs && relay.seen_at < ms(now - GONE)).then(|| Ending::failed(APP_GONE))
}

/// Adds what the app sealed to the task as the app shows it.
pub(super) fn show(task: &Task, info: &mut Value) {
    if let Some(relay) = &task.state.relay {
        info["runs_in_app"] = json!(true);
        // For a device that can't open the rest.
        if task.phase == Phase::Active {
            info["state"] = json!(if info["connected"] == true {
                "running"
            } else {
                "paused"
            });
        }
        info["sealed"] = json!(relay.panel);
        info["reply"] = json!({ "sealed": relay.reply });
    }
}

/// Proposes the cards that the app sealed. Answers whether they were kept:
/// not once the notes have moved to a new key.
pub(super) async fn propose(
    conn: &mut PgConnection,
    task: &Task,
    now: NaiveDateTime,
) -> Result<bool, ApiError> {
    let cards = task.state.relay.as_ref().and_then(|r| r.cards.clone());
    let Some(cards) = cards.and_then(|cards| serde_json::from_value::<Sealed>(cards).ok()) else {
        return Ok(true);
    };
    let version = sealed::current_version(conn, task.account, "pages").await?;
    if cards.problem(version).is_some() {
        return Ok(false);
    }
    // A canvas deleted since the task began is not brought back.
    let canvas: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM pages WHERE account_id = $1 AND id = $2 AND kind = 'canvas' \
         AND archived_at IS NULL",
    )
    .bind(task.account)
    .bind(task.state.canvas_id)
    .fetch_optional(&mut *conn)
    .await?;
    let by = (task.run, task.user, task.account);
    let args = match canvas {
        Some(canvas) => json!({ "id": canvas.to_string() }),
        None => json!({}),
    };
    sealed_changes::propose(conn, by, results::TOOL, args, &cards, now).await?;
    Ok(true)
}

/// The encrypted text of a message, or `None` when it is anything else.
fn sealed_text(text: &str) -> Option<&str> {
    let fits = text.len() <= MESSAGE_BYTES && aquamarine_core::crypto::well_formed(text);
    fits.then_some(text)
}

/// One message from the Task tab, `{ id, sealed }`, kept for the app.
pub(super) async fn take(
    conn: &mut PgConnection,
    task: &mut Task,
    message: &Value,
    now: NaiveDateTime,
) -> Result<(), ApiError> {
    let known = |key: &String| matches!(key.as_str(), "id" | "sealed");
    let only = message.as_object().is_some_and(|m| m.keys().all(known));
    let id = message["id"]
        .as_str()
        .and_then(|id| Uuid::parse_str(id).ok());
    let sealed = message["sealed"].as_str().and_then(sealed_text);
    let (true, Some(id), Some(sealed)) = (only, id, sealed) else {
        return Err(plain_refused());
    };
    sqlx::query(
        "INSERT INTO browser_task_messages (run_id, id, sealed) VALUES ($1, $2, $3) \
         ON CONFLICT DO NOTHING",
    )
    .bind(task.run)
    .bind(id)
    .bind(sealed)
    .execute(&mut *conn)
    .await?;
    settle(conn, task, now).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SentEvent {
    name: String,
    /// The action's id, by which it is sent again to a new stream.
    id: Option<String>,
    /// None for `pause`, which says nothing.
    sealed: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SentEnd {
    reason: String,
    /// Why a failed task failed, without any text of a page or the model.
    error: Option<String>,
    reply: Option<Sealed>,
}

/// What the app says of a task it runs. Unknown fields are refused, so that
/// no text gets here by mistake.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Sent {
    /// The last message that the app has read.
    after: i64,
    /// Wait for the next message when there is none.
    #[serde(default)]
    wait: bool,
    #[serde(default)]
    events: Vec<SentEvent>,
    /// The ids of the actions that the Task tab has yet to answer.
    unanswered: Option<Vec<String>>,
    #[serde(default)]
    drop_pauses: bool,
    panel: Option<Sealed>,
    /// How many questions the Task tab shows.
    waiting: Option<usize>,
    cards: Option<Sealed>,
    end: Option<SentEnd>,
}

fn ending(end: &SentEnd) -> Result<Ending, ApiError> {
    let reason = [
        Reason::Finished,
        Reason::Stopped,
        Reason::StepLimit,
        Reason::TimeLimit,
        Reason::PausedTooLong,
        Reason::Failed,
    ]
    .into_iter()
    .find(|reason| reason.as_str() == end.reason)
    .ok_or_else(|| params::invalid(&["Reason is not one a task ends for".to_string()]))?;
    Ok(match reason {
        Reason::Failed => {
            let said = end.error.as_deref().unwrap_or("The task failed.");
            Ending::failed(said.chars().take(500).collect::<String>())
        }
        reason => Ending::of(reason),
    })
}

/// `POST /browser/tasks/:id/drive`: the app that runs the task sends what is
/// next and is answered the Task tab's messages. It asks again at once, so
/// that a tab in the background isn't held up by its timers.
pub(super) async fn drive(
    ctx: Ctx<BrowserTasksController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    let sent: Sent = serde_json::from_slice(&body)
        .map_err(|_| params::invalid(&["The message does not fit".to_string()]))?;
    if !ctx.session.app() {
        return Err(ApiError::forbidden("Only the app runs a task."));
    }
    let now = time::now();
    let mut tx = state.pool.begin().await?;
    // Removing a member locks the workspace before its runs.
    left_off::lock_accounts(&mut tx, &[ctx.account.id]).await?;
    let mut task = mine(&mut tx, &ctx, &id, now).await?;
    let Some(mut relay) = task.state.relay.clone() else {
        return Err(params::invalid(&["The server runs this task".to_string()]));
    };
    if over(&mut tx, &mut task, now).await? {
        tx.commit().await?;
        return Ok(Json(json!({ "ended": true })));
    }
    let version = sealed::current_version(&mut tx, ctx.account.id, "pages").await?;
    let reply = sent.end.as_ref().and_then(|end| end.reply.as_ref());
    for text in [&sent.panel, &sent.cards]
        .into_iter()
        .flatten()
        .chain(reply)
    {
        if let Some(problem) = text.problem(version) {
            return Err(problem);
        }
    }
    let changed = sent.panel.is_some() || sent.waiting.is_some();
    relay.seen_at = ms(now);
    if let Some(panel) = &sent.panel {
        relay.panel = Some(panel.json());
    }
    if let Some(cards) = &sent.cards {
        relay.cards = Some(cards.json());
    }
    if let Some(reply) = reply {
        relay.reply = Some(reply.json());
    }
    let pause = sent.wait && std::mem::take(&mut relay.pause);
    task.state.relay = Some(relay);
    if let Some(count) = sent.waiting {
        task.ask_unread(count.min(task::MAX_SITES), now);
    }
    sqlx::query("UPDATE browser_task_messages SET sealed = NULL WHERE run_id = $1 AND seq <= $2")
        .bind(task.run)
        .bind(sent.after)
        .execute(&mut *tx)
        .await?;
    if sent.drop_pauses {
        sqlx::query("DELETE FROM browser_task_events WHERE run_id = $1 AND name = 'pause'")
            .bind(task.run)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(unanswered) = &sent.unanswered {
        sqlx::query(
            "DELETE FROM browser_task_events WHERE run_id = $1 AND name = 'action' \
             AND NOT data ->> 'id' = ANY($2)",
        )
        .bind(task.run)
        .bind(unanswered)
        .execute(&mut *tx)
        .await?;
    }
    for event in &sent.events {
        let sealed = event.sealed.as_deref().and_then(sealed_text);
        let data = match (event.name.as_str(), sealed) {
            ("pause", None) => json!({}),
            ("action", Some(sealed)) => json!({ "id": event.id, "sealed": sealed }),
            ("site", Some(sealed)) => json!({ "sealed": sealed }),
            _ => return Err(plain_refused()),
        };
        emit(&mut tx, &mut task, &event.name, data).await?;
    }
    if let Some(sent) = &sent.end {
        end(&mut tx, &mut task, ending(sent)?, now).await?;
    } else {
        settle(&mut tx, &mut task, now).await?;
        if changed {
            touch(&mut tx, task.run, now).await?;
        }
    }
    let run = task.run;
    tx.commit().await?;

    let waits = sent.wait && !pause && sent.end.is_none();
    let until = Instant::now() + if waits { HELD } else { Duration::ZERO };
    let was = (task.phase, task.alive(now));
    let mut closing = live::closing(&state.pool);
    loop {
        let messages: Vec<(i64, String)> = sqlx::query_as(
            "SELECT seq, sealed FROM browser_task_messages WHERE run_id = $1 AND seq > $2 \
             AND sealed IS NOT NULL ORDER BY seq LIMIT $3",
        )
        .bind(run)
        .bind(sent.after)
        .bind(MESSAGES)
        .fetch_all(&state.pool)
        .await?;
        let row = sqlx::query(&format!("{SELECT} WHERE t.run_id = $1"))
            .bind(run)
            .fetch_optional(&state.pool)
            .await?;
        let Some(task) = row.as_ref().map(Task::from_row).transpose()? else {
            return Err(ApiError::not_found());
        };
        let now = time::now();
        let wants = task.state.relay.as_ref().is_some_and(|r| r.pause);
        let news = !messages.is_empty() || wants || was != (task.phase, task.alive(now));
        if news || Instant::now() >= until || *closing.borrow() {
            let messages: Vec<Value> = messages
                .into_iter()
                .map(|(seq, sealed)| json!({ "seq": seq, "sealed": sealed }))
                .collect();
            return Ok(Json(json!({
                "messages": messages,
                "pause": pause,
                "connected": task.alive(now),
                "started": task.phase == Phase::Active,
                "ended": task.phase == Phase::Ended,
                "title": task.state.title,
                "sites": task.state.sites,
                "own": task.state.own,
                "key_version": version,
            })));
        }
        tokio::select! {
            _ = tokio::time::sleep(POLL) => {}
            _ = closing.changed() => {}
        }
    }
}

/// A new task's relay: the app runs it from the start.
pub(super) fn begun(now: NaiveDateTime) -> Relay {
    Relay {
        seen_at: ms(now),
        ..Relay::default()
    }
}
