//! `/ai/actions` (`Api::V1::Ai::ActionsController` and `AiAction`):
//! accepting, rejecting and undoing what the assistant proposed, and
//! listing what MCP clients changed. Only the user who ran the request sees
//! its changes, and only in the workspace it ran in.
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::NaiveDateTime;
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::postgres::PgQueryResult;
use sqlx::{FromRow, PgConnection, Row};
use uuid::Uuid;

use super::executor::{self, Failure};
use super::workspace::{SEALED_EVENT_FIELDS, SealedEvent, SealedFolder, SealedPage};
use super::{agent, fixed_step, require_ai_enabled, toolbox};
use crate::auth::{Controller, Ctx, Rule};
use crate::changes::Maker;
use crate::params::{self, Params};
use crate::routes::pages::publications::Publisher;
use crate::routes::sealed;
use crate::routes::tasks::Ws;
use crate::{ApiError, AppState, time};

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
}

fn columns() -> String {
    format!(
        "a.id, a.ai_run_id, a.user_id, a.remote_mcp_server_id, a.tool, a.arguments, \
         a.summary, a.status, a.result, a.undo, a.error, a.applied_at, a.client, a.created_at, \
         a.page_updated_at, a.read_on_device, a.wait_reason, s.name AS server_name, (SELECT w.name FROM ai_runs r \
         JOIN workflows w ON w.id = r.workflow_id WHERE r.id = a.ai_run_id) AS workflow_name, \
         {} AS auto_apply",
        agent::auto_apply_sql()
    )
}
const FROM: &str = "ai_actions a LEFT JOIN remote_mcp_servers s ON s.id = a.remote_mcp_server_id";

/// The `kind` of the undo record that holds a note's earlier ciphertext.
pub(crate) const SEALED_PAGE_UNDO: &str = "sealed_page";

text_column! {
    /// Where a change an AI run or an MCP client made stands.
    ActionStatus {
        Proposed = "proposed",
        Applied = "applied",
        Rejected = "rejected",
        Replaced = "replaced",
        Failed = "failed",
        Undone = "undone",
    }
}

#[derive(FromRow)]
pub(super) struct Action {
    pub(super) id: Uuid,
    pub(super) user_id: Uuid,
    pub(super) remote_mcp_server_id: Option<Uuid>,
    pub(super) tool: String,
    pub(super) arguments: Value,
    summary: String,
    pub(super) status: ActionStatus,
    pub(super) result: Option<Value>,
    pub(super) undo: Option<Value>,
    pub(super) error: Option<String>,
    applied_at: Option<NaiveDateTime>,
    client: Option<String>,
    created_at: NaiveDateTime,
    page_updated_at: Option<NaiveDateTime>,
    /// A device run made it from what the device sent: `page_updated_at`
    /// is then its note's or record's as the device read it.
    read_on_device: bool,
    server_name: Option<String>,
    /// The workflow whose run made the change.
    pub(super) workflow_name: Option<String>,
    /// A workflow run with "Save at once" made it, so the app applies it
    /// without asking when it is still waiting.
    auto_apply: bool,
    /// Why a workflow's change waits although the workflow saves at once.
    wait_reason: Option<String>,
}

impl Action {
    pub(super) fn remote(&self) -> bool {
        self.remote_mcp_server_id.is_some() || self.tool.contains("__")
    }

    /// `undoable?`.
    pub(super) fn undoable(&self) -> bool {
        self.status == ActionStatus::Applied && self.undo.as_ref().is_some_and(params::present)
    }

    /// Why a change that was already decided cannot be decided again.
    pub(super) fn decided(&self) -> Option<String> {
        (self.status != ActionStatus::Proposed)
            .then(|| format!("This change was already {}.", self.status.as_str()))
    }

    /// Whether the change is past the time the app offers its Undo.
    pub(super) fn undo_expired(&self) -> bool {
        self.applied_at
            .is_none_or(|at| at <= time::now() - UNDO_KEPT)
    }

    /// `workflow_name` is answered only for a workflow's change, and
    /// `read_updated_at` only for a device run's change made from what its
    /// device sent: the note's or record's `updated_at` as it was read.
    pub(super) fn json(&self, zone: Tz) -> Value {
        let mut out = json!({
            "id": self.id.to_string(),
            "tool": self.tool,
            "summary": self.summary,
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
            "wait_reason": self.wait_reason,
        });
        if let Some(name) = &self.workflow_name {
            out["workflow_name"] = json!(name);
        }
        if let Some(at) = self.page_updated_at.filter(|_| self.read_on_device) {
            out["read_updated_at"] = json!(time::json(at, zone));
        }
        out
    }
}

/// The actions of runs, in the order a run lists them.
pub(super) async fn of_runs(
    conn: &mut PgConnection,
    runs: &[Uuid],
) -> Result<Vec<(Uuid, Action)>, sqlx::Error> {
    let rows = sqlx::query(&format!(
        "SELECT {} FROM {FROM} WHERE a.ai_run_id = ANY($1) ORDER BY a.created_at, a.id",
        columns()
    ))
    .bind(runs)
    .fetch_all(&mut *conn)
    .await?;
    rows.iter()
        .map(|row| Ok((row.try_get("ai_run_id")?, Action::from_row(row)?)))
        .collect()
}

/// `set_action`, locked for the change: `with_lock` reloads the row.
pub(super) async fn locked(
    conn: &mut PgConnection,
    user: Uuid,
    account: Uuid,
    id: &str,
) -> Result<Action, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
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

pub(super) async fn reload(conn: &mut PgConnection, id: Uuid) -> Result<Action, ApiError> {
    Ok(
        sqlx::query_as(&format!("SELECT {} FROM {FROM} WHERE a.id = $1", columns()))
            .bind(id)
            .fetch_one(&mut *conn)
            .await?,
    )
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
            "a.ai_run_id IS NOT NULL AND a.status = 'proposed'".into(),
            "a.created_at DESC, a.id DESC",
        ),
        Some("undoable") => (
            "a.ai_run_id IS NOT NULL AND a.status = 'applied' AND a.undo IS NOT NULL \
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
         AND {filter} ORDER BY {order} LIMIT 100",
        columns()
    );
    let mut query = sqlx::query_as::<_, Action>(&sql)
        .bind(ctx.user.id)
        .bind(ctx.account.id);
    if status == Some("undoable") {
        query = query.bind(time::now() - UNDO_KEPT);
    }
    let actions = query.fetch_all(&state.pool).await?;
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
    /// The sealed event is checked once the action is found.
    Apply(Result<Option<SealedEvent>, ApiError>),
    Reject,
    Undo,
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
    let fixed: i64 = sqlx::query_scalar(&format!(
        "SELECT COUNT(*) FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
         WHERE a.id = ANY($1) AND a.user_id = $2 AND a.account_id = $3 \
         AND r.workflow_id IS NOT NULL AND {}",
        fixed_step::RUN_IS_FIXED
    ))
    .bind(&named)
    .bind(ctx.user.id)
    .bind(ctx.account.id)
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
    }
    let sealed = params.parse::<Sent>()?.sealed;
    if ctx.session.runner() && sealed.is_none() {
        return Err(ApiError::forbidden(RUNNER_ONLY));
    }
    decide(ctx, state, id, Step::Apply(sealed_event(sealed.as_ref()))).await
}

async fn reject(
    ctx: Ctx<WaitingActionsController>,
    state: State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    require_ai(&ctx, &state, std::slice::from_ref(&id)).await?;
    runner_may_decide(&ctx, &state, &id).await?;
    decide(ctx, state, id, Step::Reject).await
}

async fn undo(
    ctx: Ctx<ActionsController>,
    state: State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    decide(ctx, state, id, Step::Undo).await
}

async fn decide<C: Controller>(
    ctx: Ctx<C>,
    State(state): State<AppState>,
    id: String,
    step: Step,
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

/// One decision in its own transaction, under the action's row lock. A
/// refusal rolls back.
async fn decide_one<C: Controller>(
    ctx: &Ctx<C>,
    state: &AppState,
    id: &str,
    step: Step,
) -> Result<Decided, ApiError> {
    let ws = Ws::of(ctx);
    let mut tx = state.pool.begin().await?;
    let action = locked(&mut tx, ctx.user.id, ctx.account.id, id).await?;
    // Unlike the check below, the base stays: the run never read the record
    // as it is now, so the change cannot be accepted after it changed.
    if matches!(step, Step::Apply(_))
        && action.status == ActionStatus::Proposed
        && let Some(refusal) = read_on_device_stale(&mut tx, &action, ctx.account.id).await?
    {
        tx.rollback().await?;
        let mut conn = state.pool.acquire().await?;
        let body = reload(&mut conn, action.id).await?.json(ctx.zone);
        return Ok(Decided::Refused(refusal.into(), body));
    }
    if matches!(step, Step::Apply(_))
        && action.status == ActionStatus::Proposed
        && !action.read_on_device
        && let Some(now) = changed_since(&mut tx, &action, ctx.account.id).await?
    {
        sqlx::query("UPDATE ai_actions SET page_updated_at = $2 WHERE id = $1")
            .bind(action.id)
            .bind(now)
            .execute(&mut *tx)
            .await?;
        let body = reload(&mut tx, action.id).await?.json(ctx.zone);
        tx.commit().await?;
        return Ok(Decided::Refused(STALE.into(), body));
    }
    let outcome = match step {
        Step::Apply(sealed) => {
            let by = Publisher {
                account_id: ctx.account.id,
                preferences: &ctx.account.preferences,
                user_id: ctx.user.id,
                user_name: &ctx.user.name,
                zone: ctx.zone,
                full_session: ctx.session.full(),
                // The member accepts it, but the app's own AI proposed it.
                maker: Maker::agent(),
            };
            let before = match page_of(&action) {
                Some(page) => record_updated_at(&mut tx, ctx.account.id, page).await?,
                None => None,
            };
            let applied = executor::apply(&mut tx, &action, &ws, sealed?, &by).await;
            if applied.is_ok() {
                carry_siblings(&mut tx, &action, ctx.account.id, before).await?;
            }
            applied
        }
        Step::Undo => executor::undo(&mut tx, &action, &ws).await,
        Step::Reject => reject_action(&mut tx, &action, ctx.account.id)
            .await
            .map(|()| crate::webhooks::Events::new(ctx.account.id)),
    };
    match outcome {
        Ok(events) => {
            let body = reload(&mut tx, action.id).await?.json(ctx.zone);
            tx.commit().await?;
            events.send(&state.pool);
            Ok(Decided::Done(body))
        }
        Err(Failure::Api(error)) => Err(error),
        Err(Failure::Refused(message)) => {
            tx.rollback().await?;
            let mut conn = state.pool.acquire().await?;
            let body = reload(&mut conn, action.id).await?.json(ctx.zone);
            Ok(Decided::Refused(message, body))
        }
    }
}

pub(crate) const UNDO_KEPT: chrono::TimeDelta = chrono::TimeDelta::hours(24);

const STALE: &str = "The note changed since this edit was proposed. Check the changes again.";

/// Whether accepting `tool` with `args` replaces text of a note that the
/// user may have changed since. An append only adds.
pub(super) fn edits_body(tool: &str, args: &Value) -> bool {
    match tool {
        "notes_update" => args.get("body").is_some_and(|b| !b.is_null()),
        "notes_replace_section" => true,
        _ => false,
    }
}

/// The note's `updated_at` when it was saved after the proposed edit was
/// made or last shown.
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
    let now = page_updated_at(conn, account, page).await?;
    Ok(now.filter(|now| stale(action.page_updated_at, *now)))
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

async fn page_updated_at(
    conn: &mut PgConnection,
    account: Uuid,
    page: Uuid,
) -> Result<Option<NaiveDateTime>, sqlx::Error> {
    sqlx::query_scalar("SELECT updated_at FROM pages WHERE account_id = $1 AND id = $2")
        .bind(account)
        .bind(page)
        .fetch_optional(&mut *conn)
        .await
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
/// as does that of a whole-body `notes_update`, which would undo the save.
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
         AND NOT (tool = 'notes_update' \
                  AND COALESCE(arguments->'body', 'null'::jsonb) <> 'null'::jsonb)",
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

/// `POST /ai/actions/batch {ids, decision, sealed?}`: decides each change in
/// order, each in its own transaction, so one refusal leaves the others
/// decided. `sealed` maps an event's action id to its encrypted event.
/// Answers each id's status with the action or the error.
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
    }
    let sent: Sent = params.parse()?;
    let decision = sent.decision.as_ref().and_then(Value::as_str).unwrap_or("");
    let ids: Option<Vec<String>> = match &sent.ids {
        Some(Value::Array(ids)) => Some(ids.iter().map(params::to_s).collect()),
        _ => None,
    };
    if decision != "undo" {
        require_ai(&ctx, &state, ids.as_deref().unwrap_or_default()).await?;
    }
    let unprocessable = |message: &str| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, message);
    if !["accept", "skip", "undo"].contains(&decision) {
        return Err(unprocessable("Decision must be accept, skip or undo."));
    }
    let Some(ids) = ids else {
        return Err(unprocessable("Name the changes to decide."));
    };
    if ids.is_empty() || ids.len() > BATCH_LIMIT {
        return Err(unprocessable(&format!(
            "Decide 1 to {BATCH_LIMIT} changes at a time."
        )));
    }
    let mut results = Vec::with_capacity(ids.len());
    for id in ids {
        let step = match decision {
            "accept" => Step::Apply(sealed_event(sent.sealed.as_ref().and_then(|s| s.get(&id)))),
            "skip" => Step::Reject,
            _ => Step::Undo,
        };
        results.push(match decide_one(&ctx, &state, &id, step).await {
            Ok(Decided::Done(action)) => json!({ "id": id, "status": 200, "action": action }),
            Ok(Decided::Refused(error, action)) => {
                json!({ "id": id, "status": 409, "error": error, "action": action })
            }
            Err(error) => {
                let mut result = json!({ "id": id, "status": error.status().as_u16() });
                result["error"] = error.body().get("error").cloned().unwrap_or(Value::Null);
                result
            }
        });
    }
    Ok(Json(json!({ "results": results })).into_response())
}

/// `PATCH /ai/actions/:id {arguments}`: changes what a proposal will do
/// before it is decided, checked against the tool's input schema the way a
/// proposal is.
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
    let Some(Value::Object(arguments)) = params.parse::<Sent>()?.arguments else {
        return Err(unprocessable("Arguments must be an object.".into()));
    };
    let mut tx = state.pool.begin().await?;
    let action = locked(&mut tx, ctx.user.id, ctx.account.id, &id).await?;
    if let Some(error) = action.decided() {
        let body = action.json(ctx.zone);
        return Ok((
            StatusCode::CONFLICT,
            Json(json!({ "error": error, "action": body })),
        )
            .into_response());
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
    if let Some(problem) = toolbox::argument_problem(&tool.input_schema, &arguments) {
        return Err(unprocessable(problem));
    }
    let args = tool.sent_args(&Value::Object(arguments));
    let summary = toolbox::summary(
        &mut tx,
        &tool,
        &args,
        ctx.account.id,
        ctx.zone,
        Some(&ctx.session),
    )
    .await?;
    let done = sqlx::query(&format!(
        "UPDATE ai_actions SET arguments = $2, summary = $3, updated_at = $4 \
         WHERE id = $1 AND {VALID}"
    ))
    .bind(action.id)
    .bind(Value::Object(args))
    .bind(&summary)
    .bind(time::now())
    .execute(&mut *tx)
    .await?;
    saved(&done)?;
    let body = reload(&mut tx, action.id).await?.json(ctx.zone);
    tx.commit().await?;
    Ok(Json(body).into_response())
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
    set_status(conn, action.id, ActionStatus::Rejected).await?;
    forget_sealed(conn, action, account).await?;
    // Last: `forget_sealed_text` writes back the arguments as they were.
    forget_keyed(conn, &[action.id]).await?;
    Ok(())
}

/// What a skipped change forgets where the collection it writes to is end-
/// to-end encrypted.
async fn forget_sealed(
    conn: &mut PgConnection,
    action: &Action,
    account: Uuid,
) -> Result<(), ApiError> {
    if !action.remote()
        && let Some(tool) =
            toolbox::workspace_tool(conn, account, &action.tool, false, true).await?
        && let Some(declared) = tool.extension.as_ref().filter(|d| d.sealed_write())
    {
        return forget_sealed_record(conn, action, &declared.sealed_summary()).await;
    }
    if action.tool == "events_create"
        && sealed::current_version(conn, account, "calendar_events")
            .await?
            .is_some()
    {
        forget_sealed_text(conn, action).await?;
    }
    if !action.remote() && toolbox::seals_note(conn, account, &action.tool).await? {
        forget_sealed_note(conn, action.id, None).await?;
    }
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
         AND a.remote_mcp_server_id IS NULL AND a.tool IN ({}) AND {} FOR UPDATE OF a",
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
         result = NULL, error = NULL, undo = NULL, updated_at = $2 \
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
        assert!(edits_body("notes_replace_section", &json!({ "id": "p" })));
        assert!(!edits_body("notes_append", &json!({ "id": "p" })));
    }
}
