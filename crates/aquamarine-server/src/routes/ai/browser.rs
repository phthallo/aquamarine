//! Browser tasks: an AI run whose steps the member's own browser carries
//! out. The server asks the model for the next actions and sends them to the
//! extension's Task tab as server-sent events; the Task tab posts each
//! result, and only it can answer a question or allow a site.
//!
//! `aquamarine_core::browser_task` holds the messages and what each one
//! changes, [`turn`] is the job that asks the model, and [`results`] proposes
//! the cards. Where notes are end-to-end encrypted the member's app does all
//! three, and [`relay`] passes on what it encrypted. Message bodies and the task's
//! key are never logged.
use std::collections::{HashMap, VecDeque};
use std::convert::Infallible;
use std::time::Duration;

use aquamarine_core::agent::{BROWSER_MINUTES, BROWSER_STEPS, tool_result_messages};
use aquamarine_core::browser_task::{protocol, task};
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::NaiveDateTime;
use futures_util::stream;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, PgPool, Row};
use tokio::sync::watch;
use tokio::time::Instant;
use uuid::Uuid;

use super::runs::{self, RunStatus};
use super::toolbox::Outside;
use super::{agent, providers, require_ai_enabled};
use crate::auth::{self, Controller, Ctx, Rule, Storage};
use crate::browser::Browser;
use crate::params::{self, Params};
use crate::queue::{self, Failure};
use crate::routes::home::{FONT_PRELOAD, Section, SitePage, nonce, site_response};
use crate::routes::site_assets::versioned;
use crate::routes::workflows;
use crate::routes::{live, sealed};
use crate::{ApiError, AppState, site, time};

mod relay;
pub(super) mod results;
pub(super) mod suggest;
mod turn;

use task::{Ending, Phase, Reason, Site, Taken, Task, Todo};
pub(crate) use turn::{discarded, perform};

/// The scope that the extension's sign-in needs for a task.
pub(crate) const SCOPE: &str = "browser:tasks";

/// The member's own screens: starting, pausing and showing a task.
pub struct BrowserTasksController;

impl Controller for BrowserTasksController {
    const PATH: &'static str = "browser/tasks";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
    // `create` leaves such a task to the app that asks (`relay`).
    const STORAGE: Storage = Storage::Sealed;
}

/// What the extension's Task tab calls.
pub struct TaskTabController;

impl Controller for TaskTabController {
    const PATH: &'static str = "browser/tasks";
    const READ: Rule = Rule::All(&[SCOPE]);
    const WRITE: Rule = Rule::All(&[SCOPE]);
    const STORAGE: Storage = Storage::Sealed;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/browser/tasks", post(create))
        .route("/browser/tasks/{id}", get(look))
        .route("/browser/tasks/{id}/pause", post(pause))
        .route("/browser/tasks/{id}/drive", post(relay::drive))
        .route("/browser/tasks/{id}/start", post(start))
        .route("/browser/tasks/{id}/resume", get(resume))
        .route("/browser/tasks/{id}/events", get(events))
        .route("/browser/tasks/{id}/messages", post(messages))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

/// The page a start link opens.
pub fn site_router() -> Router<AppState> {
    Router::new().route("/browser/start/{id}", get(start_page))
}

/// A read holds up to 12,000 characters of up to 4 bytes, and its addresses.
const BODY_LIMIT: usize = 256 * 1024;
const REQUEST_CHARS: usize = 2_000;
const TASK_KEY: &str = "x-aquamarine-task-key";
/// Well above what a task's steps need: a few messages each.
const RATE: u32 = 300;
const RATE_WINDOW: Duration = Duration::from_secs(60);
const POLL: Duration = Duration::from_millis(500);
const BEAT: Duration = Duration::from_secs(10);
const COMMENT: Duration = Duration::from_secs(15);
/// The Task tab then connects again, and its sign-in is checked anew.
const LIFETIME: Duration = Duration::from_secs(5 * 60);

fn coded(status: StatusCode, code: &str, said: &str) -> ApiError {
    ApiError::with(status, json!({ "error": said, "code": code }))
}

fn gone() -> ApiError {
    coded(StatusCode::GONE, "ended", "This task has ended.")
}

const SELECT: &str = "SELECT t.*, r.user_id, r.account_id FROM browser_tasks t \
     JOIN ai_runs r ON r.id = t.run_id";

/// A task and who may use it.
trait Stored: Sized {
    fn from_row(row: &PgRow) -> Result<Self, sqlx::Error>;

    /// Whether it is the member's, in the workspace of the request.
    fn of<C: Controller>(&self, ctx: &Ctx<C>) -> bool;
}

impl Stored for Task {
    fn from_row(row: &PgRow) -> Result<Self, sqlx::Error> {
        let phase: String = row.try_get("phase")?;
        Ok(Self {
            run: row.try_get("run_id")?,
            user: row.try_get("user_id")?,
            account: row.try_get("account_id")?,
            phase: Phase::parse(&phase)
                .ok_or_else(|| sqlx::Error::Decode(format!("{phase} is no phase").into()))?,
            session: row.try_get("session_id")?,
            key_digest: row.try_get("key_digest")?,
            start_expires_at: row.try_get("start_expires_at")?,
            stream: row.try_get("stream_id")?,
            stream_seen_at: row.try_get("stream_seen_at")?,
            events: row.try_get("events")?,
            created_at: row.try_get("created_at")?,
            state: row.try_get::<sqlx::types::Json<_>, _>("state")?.0,
            todo: Todo::default(),
        })
    }

    fn of<C: Controller>(&self, ctx: &Ctx<C>) -> bool {
        self.user == ctx.user.id && self.account == ctx.account.id
    }
}

/// The task of run `run`, locked, with its clock brought up to `now`. Every
/// change locks this row before the run's, so that two of them never wait
/// for each other.
async fn lock(
    conn: &mut PgConnection,
    run: Uuid,
    now: NaiveDateTime,
) -> Result<Option<Task>, sqlx::Error> {
    let row = sqlx::query(&format!("{SELECT} WHERE t.run_id = $1 FOR UPDATE OF t"))
        .bind(run)
        .fetch_optional(&mut *conn)
        .await?;
    let mut task = row.as_ref().map(Task::from_row).transpose()?;
    if let Some(task) = &mut task {
        task.stop_clock(now);
    }
    Ok(task)
}

/// Carries a locked task on after a change, and saves it.
async fn settle(
    conn: &mut PgConnection,
    task: &mut Task,
    now: NaiveDateTime,
) -> Result<(), ApiError> {
    let ending = task.due(now).or_else(|| relay::due(task, now));
    let runs_here = task.state.relay.is_none();
    match ending.or_else(|| runs_here.then(|| task.advance(now)).flatten()) {
        Some(ending) => end(conn, task, ending, now).await,
        None => save(conn, task, now).await,
    }
}

async fn save(
    conn: &mut PgConnection,
    task: &mut Task,
    now: NaiveDateTime,
) -> Result<(), ApiError> {
    if task.state.relay.is_some() {
        // The app keeps the events and the clock.
        return Ok(store(conn, task, now).await?);
    }
    let todo = std::mem::take(&mut task.todo);
    if todo.drop_pauses {
        sqlx::query("DELETE FROM browser_task_events WHERE run_id = $1 AND name = 'pause'")
            .bind(task.run)
            .execute(&mut *conn)
            .await?;
    }
    // What is left of the actions is what a new stream sends again.
    sqlx::query(
        "DELETE FROM browser_task_events WHERE run_id = $1 AND name = 'action' \
         AND NOT data ->> 'id' = ANY($2)",
    )
    .bind(task.run)
    .bind(task.unanswered())
    .execute(&mut *conn)
    .await?;
    for (name, data) in todo.events {
        emit(conn, task, name, data).await?;
    }
    for (url, text) in todo.reads {
        sqlx::query(
            "INSERT INTO browser_task_reads (run_id, url, text, read_at) VALUES ($1, $2, $3, $4)",
        )
        .bind(task.run)
        .bind(url)
        .bind(text)
        .bind(now)
        .execute(&mut *conn)
        .await?;
    }
    if todo.outside {
        agent::store_outside(conn, task.run, &Outside::elsewhere()).await?;
    }
    if !todo.results.is_empty() {
        let kind: Option<String> = sqlx::query_scalar(
            "SELECT p.kind FROM ai_runs r JOIN ai_providers p ON p.id = r.ai_provider_id \
             WHERE r.id = $1",
        )
        .bind(task.run)
        .fetch_optional(&mut *conn)
        .await?;
        let messages = tool_result_messages(kind.as_deref().unwrap_or_default(), &todo.results);
        add_to_transcript(conn, task.run, &messages, now).await?;
    }
    if let Some(token) = todo.think {
        turn::enqueue(conn, task.run, token).await?;
    }
    task.start_clock(now);
    store(conn, task, now).await?;
    Ok(())
}

async fn emit(
    conn: &mut PgConnection,
    task: &mut Task,
    name: &str,
    data: Value,
) -> Result<(), sqlx::Error> {
    task.events += 1;
    sqlx::query(
        "INSERT INTO browser_task_events (run_id, seq, name, data) VALUES ($1, $2, $3, $4)",
    )
    .bind(task.run)
    .bind(task.events)
    .bind(name)
    .bind(data)
    .execute(conn)
    .await?;
    Ok(())
}

async fn add_to_transcript(
    conn: &mut PgConnection,
    run: Uuid,
    messages: &[Value],
    now: NaiveDateTime,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE ai_runs SET transcript = transcript || $2, updated_at = $3 \
         WHERE id = $1 AND status = 'running'",
    )
    .bind(run)
    .bind(Value::Array(messages.to_vec()))
    .bind(now)
    .execute(conn)
    .await?;
    Ok(())
}

async fn store(
    conn: &mut PgConnection,
    task: &Task,
    now: NaiveDateTime,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE browser_tasks SET phase = $2, session_id = $3, key_digest = $4, \
         start_expires_at = $5, stream_id = $6, stream_seen_at = $7, events = $8, state = $9, \
         updated_at = $10 WHERE run_id = $1",
    )
    .bind(task.run)
    .bind(task.phase.as_str())
    .bind(task.session)
    .bind(&task.key_digest)
    .bind(task.start_expires_at)
    .bind(task.stream)
    .bind(task.stream_seen_at)
    .bind(task.events)
    .bind(sqlx::types::Json(&task.state))
    .bind(now)
    .execute(conn)
    .await?;
    Ok(())
}

/// Tells the member's app to read the run again (`create_live_notify_triggers`).
async fn touch(conn: &mut PgConnection, run: Uuid, now: NaiveDateTime) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE ai_runs SET updated_at = $2 WHERE id = $1")
        .bind(run)
        .bind(now)
        .execute(conn)
        .await?;
    Ok(())
}

/// Ends a locked task and its run, proposes the cards it has, and removes
/// the page text it kept.
async fn end(
    conn: &mut PgConnection,
    task: &mut Task,
    ending: Ending,
    now: NaiveDateTime,
) -> Result<(), ApiError> {
    if task.phase == Phase::Ended {
        return Ok(());
    }
    let never_started = task.phase != Phase::Active;
    let kept = match task.state.relay {
        Some(_) => relay::propose(conn, task, now).await?,
        None => results::propose(conn, task, now).await?,
    };
    for table in [
        "browser_task_events",
        "browser_task_messages",
        "browser_task_reads",
    ] {
        sqlx::query(&format!("DELETE FROM {table} WHERE run_id = $1"))
            .bind(task.run)
            .execute(&mut *conn)
            .await?;
    }
    let reason = ending.reason;
    task.close(reason);
    if !never_started {
        emit(conn, task, "end", json!({ "reason": reason.as_str() })).await?;
    }
    store(conn, task, now).await?;

    let because = match reason {
        Reason::StepLimit => Some(format!(
            "The task reached its limit of {BROWSER_STEPS} steps."
        )),
        Reason::TimeLimit => Some(format!(
            "The task reached its limit of {BROWSER_MINUTES} minutes."
        )),
        Reason::PausedTooLong if never_started => {
            Some("The task was not started within a day, so it ended.".into())
        }
        Reason::PausedTooLong => Some("The task was paused for a day, so it ended.".into()),
        Reason::Stopped => Some("You stopped the task.".into()),
        Reason::Finished | Reason::Failed => None,
    };
    let (status, said, error) = match reason {
        Reason::Failed => (RunStatus::Failed, None, ending.said),
        Reason::Stopped => (RunStatus::Cancelled, ending.said, None),
        _ => (RunStatus::Done, ending.said, None),
    };
    let sealed = (!kept).then(|| {
        if task.state.relay.is_some() {
            "Its results were not kept, because the notes moved to a new key.".to_string()
        } else {
            "Its results were not kept, because notes in this workspace are now encrypted."
                .to_string()
        }
    });
    let parts: Vec<String> = [said, because, sealed].into_iter().flatten().collect();
    let reply = match (status, parts.is_empty()) {
        // The app opens the summary in its place.
        (RunStatus::Done, true) if task.state.relay.as_ref().is_some_and(|r| r.reply.is_some()) => {
            None
        }
        (RunStatus::Done, true) => Some("The task is done.".to_string()),
        (_, true) => None,
        _ => Some(parts.join("\n\n")),
    };
    let failure = (status == RunStatus::Failed)
        .then(|| workflows::said_failure(error.as_deref().unwrap_or_default(), now));
    sqlx::query(
        "UPDATE ai_runs SET status = $2, reply = $3, error = $4, transcript = '[]'::jsonb, \
         updated_at = $5, failure = $6 WHERE id = $1 AND status = 'running'",
    )
    .bind(task.run)
    .bind(status.as_str())
    .bind(reply)
    .bind(error)
    .bind(now)
    .bind(failure)
    .execute(&mut *conn)
    .await?;
    agent::forget_sealed_text(conn, task.run).await?;
    Ok(())
}

/// Stops the browser task of the member's `run` and answers whether it has
/// one. Called before anything else locks the run.
pub(in crate::routes) async fn stop<C: Controller>(
    conn: &mut PgConnection,
    ctx: &Ctx<C>,
    run: Uuid,
) -> Result<bool, ApiError> {
    let now = time::now();
    let task = lock(conn, run, now).await?;
    let Some(mut task) = task.filter(|task| task.of(ctx)) else {
        return Ok(false);
    };
    end(conn, &mut task, Ending::of(Reason::Stopped), now).await?;
    Ok(true)
}

/// Each run's browser task as the member's app shows it.
pub(crate) async fn infos(
    conn: &mut PgConnection,
    runs: &[Uuid],
) -> Result<HashMap<Uuid, Value>, ApiError> {
    let now = time::now();
    let rows = sqlx::query(&format!("{SELECT} WHERE t.run_id = ANY($1)"))
        .bind(runs)
        .fetch_all(&mut *conn)
        .await?;
    rows.iter()
        .map(|row| {
            let task = Task::from_row(row)?;
            let mut info = task.info(now);
            relay::show(&task, &mut info);
            Ok((task.run, info))
        })
        .collect()
}

/// Ends the open tasks whose time is up, and carries on any other: the
/// queue runs it each minute.
pub(crate) async fn sweep(pool: &PgPool) -> Result<(), Failure> {
    let open: Vec<Uuid> =
        sqlx::query_scalar("SELECT run_id FROM browser_tasks WHERE phase <> 'ended'")
            .fetch_all(pool)
            .await?;
    for run in open {
        if let Err(error) = refresh(pool, run).await {
            tracing::error!(%run, error = %error.body(), "a browser task could not be checked");
        }
    }
    Ok(())
}

async fn refresh(pool: &PgPool, run: Uuid) -> Result<(), ApiError> {
    let now = time::now();
    let mut tx = pool.begin().await?;
    if let Some(mut task) = lock(&mut tx, run, now).await?
        && task.phase != Phase::Ended
    {
        settle(&mut tx, &mut task, now).await?;
    }
    tx.commit().await?;
    Ok(())
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Sent {
    prompt: String,
    sites: Vec<String>,
    canvas_id: Option<String>,
    page_id: Option<String>,
    /// The app that asks will run it, as it must where notes are encrypted.
    runs_in_app: bool,
}

/// What a task is asked to do, or why it can't be asked that.
fn request_text(prompt: &str) -> Result<String, String> {
    let prompt = params::strip(prompt);
    if prompt.is_empty() {
        return Err("Prompt can't be blank".into());
    }
    if prompt.chars().count() > REQUEST_CHARS {
        return Err(format!(
            "Prompt is too long (maximum is {REQUEST_CHARS} characters)"
        ));
    }
    if protocol::has_card(prompt) {
        return Err(
            "Take the card number out of the request. A task pays only with what a site has saved."
                .into(),
        );
    }
    Ok(prompt.to_string())
}

/// The address a site was named by, with or without `https://`.
fn listed_site(named: &str) -> Option<url::Url> {
    let named = named.trim();
    let url = if named.contains("://") {
        protocol::address(named)
    } else {
        protocol::address(&format!("https://{named}"))
    };
    url.filter(|url| url.as_str().len() <= 2_000)
}

/// The provider a task of the member would use in this workspace, or why
/// one can't start. Where notes are encrypted only the app runs one.
async fn setup(
    conn: &mut PgConnection,
    user: Uuid,
    account: Uuid,
    runs_in_app: bool,
) -> Result<Result<Uuid, ApiError>, ApiError> {
    if !runs_in_app
        && sealed::current_version(conn, account, "pages")
            .await?
            .is_some()
    {
        return Ok(Err(coded(
            StatusCode::UNPROCESSABLE_ENTITY,
            "notes_encrypted",
            "Browser tasks can't be used while notes in this workspace are encrypted.",
        )));
    }
    let provider = match providers::chosen(conn, user).await? {
        Some(id) => providers::load(conn, id).await?.map(|p| (id, p.local)),
        None => None,
    };
    let refused = |said: &str| Err(params::invalid(&[said.to_string()]));
    Ok(match provider {
        None => refused("Add an AI provider in Settings > Models and tools first."),
        Some((_, true)) => {
            refused("Browser tasks need a model that the server can reach, not one on your device.")
        }
        Some((id, false)) => Ok(id),
    })
}

/// `POST /browser/tasks`: `{ prompt, sites?, canvas_id?, page_id? }`, answered
/// as `GET /ai/runs/:id` answers the run it makes. `canvas_id` is the canvas
/// the results go on instead of a new one, and `page_id` a note the task may
/// read: it gets nothing else from the workspace.
async fn create(
    ctx: Ctx<BrowserTasksController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Response, ApiError> {
    require_ai_enabled(&ctx.user)?;
    let sent: Sent = params.parse()?;
    let refused = |said: String| params::invalid(&[said]);
    let prompt = request_text(&sent.prompt).map_err(refused)?;
    if sent.sites.len() > task::MAX_SITES {
        return Err(refused("A task can name up to 20 sites".into()));
    }
    let sites = sent
        .sites
        .iter()
        .map(|url| {
            listed_site(url)
                .map(|url| Site {
                    url: url.to_string(),
                    note: None,
                    ticked: true,
                })
                .ok_or_else(|| refused(format!("{url} is not a web address")))
        })
        .collect::<Result<Vec<_>, _>>()?;
    runs::rate_limited(&state, ctx.user.id)?;

    let mut tx = state.pool.begin().await?;
    let encrypted = sealed::current_version(&mut tx, ctx.account.id, "pages")
        .await?
        .is_some();
    let provider = setup(&mut tx, ctx.user.id, ctx.account.id, sent.runs_in_app).await??;
    let in_app = encrypted && ctx.session.app();
    if encrypted && !in_app {
        return Err(ApiError::forbidden("Only the app runs a task."));
    }
    let canvas_id = page(&mut tx, ctx.account.id, sent.canvas_id.as_deref(), true).await?;
    let page_id = page(&mut tx, ctx.account.id, sent.page_id.as_deref(), false).await?;

    let now = time::now();
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO ai_runs (id, user_id, account_id, ai_provider_id, prompt, context, \
         conversation_id, status, transcript, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, '{\"browser\": true}'::jsonb, $1, 'running', '[]'::jsonb, \
         $6, $6)",
    )
    .bind(id)
    .bind(ctx.user.id)
    .bind(ctx.account.id)
    .bind(provider)
    .bind(&prompt)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    let token = Uuid::new_v4();
    let mut planned = task::State::default();
    planned.relay = in_app.then(|| relay::begun(now));
    planned.sites = sites;
    planned.canvas_id = canvas_id;
    planned.page_id = page_id;
    planned.thinking = Some(token);
    sqlx::query(
        "INSERT INTO browser_tasks (run_id, state, created_at, updated_at) VALUES ($1, $2, $3, $3)",
    )
    .bind(id)
    .bind(sqlx::types::Json(&planned))
    .bind(now)
    .execute(&mut *tx)
    .await?;
    turn::enqueue(&mut tx, id, token).await?;
    let answer = runs::answer(&mut tx, id, ctx.zone).await?;
    tx.commit().await?;
    queue::wake_now();
    Ok((StatusCode::ACCEPTED, Json(answer)).into_response())
}

/// The note or canvas `id` of the workspace.
async fn page(
    conn: &mut PgConnection,
    account: Uuid,
    id: Option<&str>,
    canvas: bool,
) -> Result<Option<Uuid>, ApiError> {
    let Some(id) = id else { return Ok(None) };
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    let found: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM pages WHERE account_id = $1 AND id = $2 AND archived_at IS NULL \
         AND (kind = 'canvas') = $3",
    )
    .bind(account)
    .bind(id)
    .bind(canvas)
    .fetch_optional(&mut *conn)
    .await?;
    found.map(Some).ok_or_else(ApiError::not_found)
}

/// The member's task `id` in this workspace, locked.
async fn mine<C: Controller>(
    conn: &mut PgConnection,
    ctx: &Ctx<C>,
    id: &str,
    now: NaiveDateTime,
) -> Result<Task, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    lock(conn, id, now)
        .await?
        .filter(|task| task.of(ctx))
        .ok_or_else(ApiError::not_found)
}

/// Refuses a browser other than the one that started the task.
fn check_key(task: &Task, headers: &HeaderMap) -> Result<(), ApiError> {
    let sent = headers
        .get(TASK_KEY)
        .and_then(|key| key.to_str().ok())
        .map(auth::token_digest);
    match (&sent, &task.key_digest) {
        (Some(sent), Some(kept)) if auth::constant_time_eq(sent.as_bytes(), kept.as_bytes()) => {
            Ok(())
        }
        _ => Err(coded(
            StatusCode::FORBIDDEN,
            "wrong_task_key",
            "Another browser runs this task.",
        )),
    }
}

/// Whether the task is over, ending it first when its time is up.
async fn over(
    conn: &mut PgConnection,
    task: &mut Task,
    now: NaiveDateTime,
) -> Result<bool, ApiError> {
    if let Some(ending) = task.due(now) {
        end(conn, task, ending, now).await?;
    }
    Ok(task.phase == Phase::Ended)
}

fn rate_limited(state: &AppState, user: Uuid) -> Result<(), ApiError> {
    if state
        .rate_limits
        .exceeded_for("browser/tasks", None, Some(user), RATE, RATE_WINDOW)
    {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many requests. Try again in a minute.",
        ));
    }
    Ok(())
}

fn planning() -> ApiError {
    coded(
        StatusCode::CONFLICT,
        "planning",
        "The task's sites are still being chosen.",
    )
}

/// `GET /browser/tasks/:id`: what the task is, without starting it.
async fn look(
    ctx: Ctx<TaskTabController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    rate_limited(&state, ctx.user.id)?;
    let now = time::now();
    let mut tx = state.pool.begin().await?;
    let task = mine(&mut tx, &ctx, &id, now).await?;
    let stands = task.stands(now).ok_or_else(planning)?;
    Ok(Json(json!({
        "kind": "browser_task",
        "id": task.run.to_string(),
        "state": stands,
    })))
}

async fn request(conn: &mut PgConnection, run: Uuid) -> Result<String, sqlx::Error> {
    sqlx::query_scalar("SELECT prompt FROM ai_runs WHERE id = $1")
        .bind(run)
        .fetch_one(conn)
        .await
}

/// `POST /browser/tasks/:id/start`: gives the task to this browser, once.
/// Nothing opens until the member allows the sites there.
async fn start(
    ctx: Ctx<TaskTabController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    rate_limited(&state, ctx.user.id)?;
    let fits = serde_json::from_slice(&body).is_ok_and(|body| protocol::start_fits(&body));
    if !fits {
        return Err(params::invalid(&["The message does not fit".to_string()]));
    }
    let seals = serde_json::from_slice::<Value>(&body).is_ok_and(|body| body["seals"] == true);
    let now = time::now();
    let mut tx = state.pool.begin().await?;
    let mut task = mine(&mut tx, &ctx, &id, now).await?;
    if over(&mut tx, &mut task, now).await? {
        tx.commit().await?;
        return Err(gone());
    }
    // One from before encrypted tasks would send page text as it is.
    if task.state.relay.is_some() && !seals {
        return Err(relay::plain_refused());
    }
    match task.phase {
        Phase::Ready => {}
        Phase::Planning => return Err(planning()),
        _ => {
            return Err(coded(
                StatusCode::CONFLICT,
                "already_started",
                "This task was already started in a browser.",
            ));
        }
    }
    // Two starts from one browser wait for each other here.
    sqlx::query("SELECT 1 FROM sessions WHERE id = $1 FOR NO KEY UPDATE")
        .bind(ctx.session.id)
        .execute(&mut *tx)
        .await?;
    let other: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM browser_tasks WHERE session_id = $1 AND phase = 'active')",
    )
    .bind(ctx.session.id)
    .fetch_one(&mut *tx)
    .await?;
    if other {
        return Err(coded(
            StatusCode::CONFLICT,
            "another_task_running",
            "Another browser task has not ended. Stop it first.",
        ));
    }
    let key = auth::random_urlsafe(32);
    task.phase = Phase::Active;
    task.session = Some(ctx.session.id);
    task.key_digest = Some(auth::token_digest(&key));
    task.start_expires_at = None;
    task.stream_seen_at = Some(now);
    task.state.own = [site::request_origin(&headers), site::origin()]
        .iter()
        .filter_map(|origin| protocol::address(origin))
        .map(|origin| protocol::authority(&origin))
        .collect();
    task.pause("start", now);
    save(&mut tx, &mut task, now).await?;
    touch(&mut tx, task.run, now).await?;
    let mut answer = task.json(&request(&mut tx, task.run).await?);
    answer["key"] = json!(key);
    tx.commit().await?;
    Ok(Json(answer))
}

/// `GET /browser/tasks/:id/resume`: the task again, for a Task tab that was
/// reloaded. The task then waits for the member to resume it there.
async fn resume(
    ctx: Ctx<TaskTabController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    rate_limited(&state, ctx.user.id)?;
    let now = time::now();
    let mut tx = state.pool.begin().await?;
    let mut task = mine(&mut tx, &ctx, &id, now).await?;
    check_key(&task, &headers)?;
    if over(&mut tx, &mut task, now).await? {
        tx.commit().await?;
        return Err(gone());
    }
    task.pause("reload", now);
    save(&mut tx, &mut task, now).await?;
    let answer = task.json(&request(&mut tx, task.run).await?);
    tx.commit().await?;
    Ok(Json(answer))
}

/// `POST /browser/tasks/:id/pause`: the member pauses the task in
/// Aquamarine. Only the Task tab resumes it.
async fn pause(
    ctx: Ctx<BrowserTasksController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let now = time::now();
    let mut tx = state.pool.begin().await?;
    let mut task = mine(&mut tx, &ctx, &id, now).await?;
    if !over(&mut tx, &mut task, now).await? {
        if task.phase != Phase::Active {
            return Err(params::invalid(&["The task has not started".to_string()]));
        }
        match &mut task.state.relay {
            Some(relay) => relay.pause = true,
            None => task.pause_here(now),
        }
        save(&mut tx, &mut task, now).await?;
        touch(&mut tx, task.run, now).await?;
    }
    let answer = runs::answer(&mut tx, task.run, ctx.zone).await?;
    tx.commit().await?;
    Ok(Json(answer))
}

/// `POST /browser/tasks/:id/messages`: one message from the Task tab.
async fn messages(
    ctx: Ctx<TaskTabController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<StatusCode, ApiError> {
    rate_limited(&state, ctx.user.id)?;
    let now = time::now();
    let mut tx = state.pool.begin().await?;
    let mut task = mine(&mut tx, &ctx, &id, now).await?;
    check_key(&task, &headers)?;
    if over(&mut tx, &mut task, now).await? {
        tx.commit().await?;
        return Err(gone());
    }
    let wrong = || params::invalid(&["The message does not fit".to_string()]);
    let mut message: Value = serde_json::from_slice(&body).map_err(|_| wrong())?;
    protocol::drop_nul(&mut message);
    if task.state.relay.is_some() {
        relay::take(&mut tx, &mut task, &message, now).await?;
        tx.commit().await?;
        return Ok(StatusCode::NO_CONTENT);
    }
    let message_id = message["id"]
        .as_str()
        .and_then(|id| Uuid::parse_str(id).ok())
        .filter(|_| protocol::message_fits(&message))
        .ok_or_else(wrong)?;
    let new = sqlx::query(
        "INSERT INTO browser_task_messages (run_id, id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    )
    .bind(task.run)
    .bind(message_id)
    .execute(&mut *tx)
    .await?;
    if new.rows_affected() == 0 {
        return Ok(StatusCode::NO_CONTENT);
    }
    let answer = match task.take(&message, now) {
        Taken::Yes => {
            settle(&mut tx, &mut task, now).await?;
            if task.phase != Phase::Ended {
                touch(&mut tx, task.run, now).await?;
            }
            Ok(StatusCode::NO_CONTENT)
        }
        Taken::Ends(ending) => {
            end(&mut tx, &mut task, ending, now).await?;
            Ok(StatusCode::NO_CONTENT)
        }
        Taken::Broken => {
            end(&mut tx, &mut task, Ending::failed(task::BROKEN_RULE), now).await?;
            Err(params::invalid(&[task::BROKEN_RULE.to_string()]))
        }
        Taken::Unknown => {
            return Err(params::invalid(&[
                "This task sent no such action".to_string()
            ]));
        }
    };
    tx.commit().await?;
    if task.state.thinking.is_some() {
        queue::wake_now();
    }
    answer
}

/// One Task tab's stream. A newer one takes over from it.
struct Feed {
    pool: PgPool,
    run: Uuid,
    id: Uuid,
    session: Uuid,
    /// The number of the last event the Task tab has.
    last: i64,
    first: bool,
    queue: VecDeque<Event>,
    done: bool,
    beat: Instant,
    ends: Instant,
    closing: watch::Receiver<bool>,
}

/// `GET /browser/tasks/:id/events`: the task's events, and first the
/// actions that have no result yet, with their first ids. The task is paused
/// while no stream is open.
async fn events(
    ctx: Ctx<TaskTabController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    rate_limited(&state, ctx.user.id)?;
    let last = headers
        .get("last-event-id")
        .and_then(|id| id.to_str().ok()?.parse().ok())
        .unwrap_or(0);
    let now = time::now();
    let stream_id = Uuid::new_v4();
    let mut tx = state.pool.begin().await?;
    let mut task = mine(&mut tx, &ctx, &id, now).await?;
    check_key(&task, &headers)?;
    if over(&mut tx, &mut task, now).await? {
        // An ended task's last event is `end`.
        if last >= task.events {
            tx.commit().await?;
            return Err(gone());
        }
    } else {
        task.stream = Some(stream_id);
        task.stream_seen_at = Some(now);
        settle(&mut tx, &mut task, now).await?;
        touch(&mut tx, task.run, now).await?;
    }
    tx.commit().await?;
    let feed = Feed {
        closing: live::closing(&state.pool),
        pool: state.pool,
        run: task.run,
        id: stream_id,
        session: ctx.session.id,
        last,
        first: true,
        queue: VecDeque::new(),
        done: false,
        beat: Instant::now() + BEAT,
        ends: Instant::now() + LIFETIME,
    };
    let events = stream::unfold(feed, |mut feed| async move {
        let event = feed.next().await?;
        Some((Ok::<_, Infallible>(event), feed))
    });
    let mut response = Sse::new(events)
        .keep_alive(KeepAlive::new().interval(COMMENT))
        .into_response();
    let headers = response.headers_mut();
    headers.insert("x-accel-buffering", HeaderValue::from_static("no"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

impl Feed {
    async fn next(&mut self) -> Option<Event> {
        loop {
            if let Some(event) = self.queue.pop_front() {
                return Some(event);
            }
            if self.done || *self.closing.borrow() || Instant::now() >= self.ends {
                return None;
            }
            if Instant::now() >= self.beat {
                self.beat = Instant::now() + BEAT;
                match self.beat().await {
                    Ok(true) => {}
                    Ok(false) => return None,
                    Err(error) => {
                        tracing::warn!(run = %self.run, error = %error.body(), "a browser task's stream missed a beat");
                    }
                }
            }
            if let Err(error) = self.read().await {
                tracing::warn!(run = %self.run, %error, "a browser task's events could not be read");
            }
            if self.queue.is_empty() {
                tokio::select! {
                    _ = tokio::time::sleep(POLL) => {}
                    _ = self.closing.changed() => return None,
                }
            }
        }
    }

    async fn read(&mut self) -> Result<(), sqlx::Error> {
        let rows: Vec<(i64, String, Value)> = sqlx::query_as(
            "SELECT e.seq, e.name, e.data FROM browser_task_events e \
             JOIN browser_tasks t ON t.run_id = e.run_id \
             WHERE t.run_id = $1 AND (t.stream_id = $2 OR t.phase = 'ended') \
             AND (e.seq > $3 OR ($4 AND e.name = 'action')) ORDER BY e.seq",
        )
        .bind(self.run)
        .bind(self.id)
        .bind(self.last)
        .bind(self.first)
        .fetch_all(&self.pool)
        .await?;
        self.first = false;
        for (seq, name, data) in rows {
            let mut event = Event::default().event(&name).data(data.to_string());
            // An action sent again keeps the Task tab's place.
            if seq > self.last {
                event = event.id(seq.to_string());
                self.last = seq;
            }
            self.done |= name == "end";
            self.queue.push_back(event);
        }
        Ok(())
    }

    /// Records that the stream is open and checks the limits. Answers
    /// whether the stream goes on: not once another took its place or its
    /// sign-in ended.
    async fn beat(&self) -> Result<bool, ApiError> {
        let now = time::now();
        let mut tx = self.pool.begin().await?;
        let Some(mut task) = lock(&mut tx, self.run, now).await? else {
            return Ok(false);
        };
        if task.phase == Phase::Ended {
            return Ok(true);
        }
        if task.stream != Some(self.id) {
            return Ok(false);
        }
        let signed_in: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM sessions WHERE id = $1 \
             AND (expires_at IS NULL OR expires_at > $2))",
        )
        .bind(self.session)
        .bind(now)
        .fetch_one(&mut *tx)
        .await?;
        if !signed_in {
            return Ok(false);
        }
        task.stream_seen_at = Some(now);
        settle(&mut tx, &mut task, now).await?;
        tx.commit().await?;
        Ok(true)
    }
}

impl Drop for Feed {
    /// Pauses the task as soon as its stream is known to be closed.
    fn drop(&mut self) {
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let (pool, run, id) = (self.pool.clone(), self.run, self.id);
        runtime.spawn(async move {
            let closed = sqlx::query(
                "UPDATE browser_tasks SET stream_id = NULL, stream_seen_at = $3 \
                 WHERE run_id = $1 AND stream_id = $2",
            )
            .bind(run)
            .bind(id)
            .bind(time::now())
            .execute(&pool)
            .await;
            if let Err(error) = closed {
                tracing::warn!(%run, %error, "a browser task's stream could not be closed");
            }
        });
    }
}

/// `GET /browser/start/:id`: the extension opens its Task tab over this
/// page. It says the same for every address, so it tells nobody whether a
/// task exists.
async fn start_page(mut b: Browser) -> Response {
    let nonce = nonce();
    let head = format!(
        r#"{FONT_PRELOAD}
<link rel="stylesheet" href="{css}" />"#,
        css = versioned("/assets/download.css"),
    );
    site_response(
        &mut b,
        &nonce,
        &SitePage {
            title: Some("Browser task"),
            description: None,
            head: &head,
            section: Section::Download,
            body: r#"<main class="site-main dl">
  <h1>Browser task</h1>
  <p class="dl-meta">The Aquamarine extension opens this task here. If nothing opens, install the extension and sign in to it with the same account, then reload this page.</p>
  <div class="dl-btns"><a class="btn-primary big" href="/download">Get the extension</a></div>
</main>"#,
        },
    )
}
