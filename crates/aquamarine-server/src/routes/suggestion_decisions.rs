//! `/pages/:id/suggestion_decisions`: what the signed-in person did with
//! each AI suggestion on a note, kept per person and page so a dismissed
//! suggestion stays dismissed on every device, and the per-kind counts.
//! `/suggestion_decisions/people` lists the people dismissed on any page, as
//! the device hides a dismissed new person in every note, and what was refused
//! of proposals that are on no note (`ai/corrections.rs`), which holds in all.
//! What is about a change of the assistant's can be about any record: only a
//! session with every scope sees one on a note, and only the app the others.
//!
//! The suggestion itself is `data`, plain like a page's body. While the
//! workspace's pages are end-to-end encrypted the device seals it under the
//! pages key instead (see `super::sealed`) and the server keeps only the
//! ciphertext. A move to a newer pages key leaves existing ciphertexts under
//! the key they were sealed with.
use axum::Router;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::{get, patch, post};
use chrono::NaiveDateTime;
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::ai::corrections;
use super::pages::json_response;
use super::sealed;
use crate::auth::{Controller, Ctx, Rule, Storage};
use crate::params::{self, Params, Patch};
use crate::{ApiError, AppState, time};

pub struct SuggestionDecisionsController;

impl Controller for SuggestionDecisionsController {
    const PATH: &'static str = "suggestion_decisions";
    const READ: Rule = Rule::All(&["read:notes"]);
    const WRITE: Rule = Rule::All(&["write:notes"]);
    const KEY_TOKENS: bool = true;
    const STORAGE: Storage = Storage::Sealed;
}

type DecisionCtx = Ctx<SuggestionDecisionsController>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/suggestion_decisions/counts", get(counts))
        .route("/suggestion_decisions/people", get(people))
        .route("/suggestion_decisions", post(create_apart))
        .route("/pages/{id}/suggestion_decisions", get(index).post(create))
        .route("/pages/{id}/captures", get(captures))
        .route(
            "/pages/{id}/suggestion_decisions/{decision_id}",
            patch(update).put(update).delete(destroy),
        )
}

/// The collection a sealed decision is sealed under.
const SEALED: &str = "pages";
const KINDS: &[&str] = &[
    "link", "task", "event", "note", "person", "check", "value", "file", "change",
];
const DECISIONS: &[&str] = &[
    "accepted",
    "dismissed",
    "auto",
    "kept",
    "undone",
    "confirmed",
    "typed",
];
/// A line's value is kept as long as the note has the line, so value rows
/// have their own, larger cap and never push out other decisions.
const VALUE: &str = "value";
const VALUE_LIMIT: i64 = 2000;
/// What counts as taken or skipped; `auto` is later followed by `kept` or
/// `undone`, so it counts as neither.
const ACCEPTED: &[&str] = &["accepted", "kept"];
const SKIPPED: &[&str] = &["dismissed", "undone"];
/// How many of a kind's decisions count, so old ones stop counting. The
/// client's `RECENT` is the same number.
const RECENT: i64 = 30;
/// Dismissals after which the app offers to turn a kind off. The client's
/// `DISMISSALS` is the same number.
const DISMISSED: usize = 5;
/// Starts the key of a captured line whose task was undone. The app adds the
/// row itself, so it says nothing about a suggestion. The client's
/// `UNDONE_LINE` starts the same way.
const UNDONE_LINE: &str = "undone|";
const MAX_DATA_BYTES: usize = 16 * 1024;
/// Rows kept per person and page; the others are dropped on create.
const LIMIT: i64 = 200;
/// What goes last when a page has more than [`LIMIT`]: what the person dismissed
/// by hand. The app deletes sealed undone lines itself, as their key can't be
/// read here.
const BY_HAND: &str = "(decision = 'dismissed' \
     AND NOT COALESCE(starts_with(data->>'key', 'undone|'), false)) DESC";
/// The dismissed people sent at once, over all the person's pages.
const PEOPLE_LIMIT: i64 = 1000;

const COLUMNS: &str =
    "id, page_id, kind, decision, data, ciphertext, key_version, created_at, updated_at";

#[derive(sqlx::FromRow)]
struct Decision {
    id: Uuid,
    page_id: Option<Uuid>,
    kind: String,
    decision: String,
    data: Option<Value>,
    ciphertext: Option<String>,
    key_version: Option<i32>,
    created_at: NaiveDateTime,
    updated_at: NaiveDateTime,
}

impl Decision {
    fn json(&self, zone: Tz) -> Value {
        json!({
            "id": self.id.to_string(),
            "page_id": self.page_id,
            "kind": self.kind,
            "decision": self.decision,
            "data": self.data,
            "ciphertext": self.ciphertext,
            "key_version": self.key_version,
            "created_at": time::json(self.created_at, zone),
            "updated_at": time::json(self.updated_at, zone),
        })
    }
}

/// Who and where: the person, the workspace and a page in it.
pub(super) struct Owner {
    pub(super) account: Uuid,
    pub(super) user: Uuid,
    pub(super) page: Uuid,
}

/// The page in the request's workspace, else 404.
pub(super) async fn owner(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    page: &str,
) -> Result<Owner, ApiError> {
    let page = Uuid::parse_str(page).map_err(|_| ApiError::not_found())?;
    let found: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM pages WHERE account_id = $1 AND id = $2")
            .bind(account)
            .bind(page)
            .fetch_optional(&mut *conn)
            .await?;
    Ok(Owner {
        account,
        user,
        page: found.ok_or_else(ApiError::not_found)?,
    })
}

async fn find(conn: &mut PgConnection, owner: &Owner, id: &str) -> Result<Decision, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM suggestion_decisions \
         WHERE id = $1 AND account_id = $2 AND user_id = $3 \
           AND (page_id = $4 OR page_id IS NULL) FOR UPDATE"
    ))
    .bind(id)
    .bind(owner.account)
    .bind(owner.user)
    .bind(owner.page)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)
}

/// The sealed or plain suggestion a write sends, checked against whether
/// the workspace's pages are end-to-end encrypted. `None` when the request
/// sends neither.
pub(super) enum Payload {
    Plain(Value),
    Sealed(String, i32),
}

/// `max` bounds the plain JSON; a ciphertext may be a third larger, as
/// sealing base64-encodes it.
pub(super) fn payload(
    params: &Params,
    current: Option<i64>,
    max: usize,
) -> Result<Option<Payload>, ApiError> {
    if let Some((ciphertext, version)) = sealed::client_ciphertext(params, &["data"])? {
        if let Some(problem) = sealed::ciphertext_problem(SEALED, current, &ciphertext, version)? {
            return Err(params::invalid(&[problem]));
        }
        if ciphertext.len() > max / 3 * 4 + 1024 {
            return Err(params::invalid(&["Ciphertext is too large".into()]));
        }
        return Ok(Some(Payload::Sealed(ciphertext, version)));
    }
    let Some(data) = params.get("data") else {
        return Ok(None);
    };
    if current.is_some() {
        return Err(params::invalid(&[
            "Data must be sent as a ciphertext while pages are end-to-end encrypted".into(),
        ]));
    }
    if !data.is_object() {
        return Err(params::invalid(&["Data must be an object".into()]));
    }
    if data.to_string().len() > max {
        return Err(params::invalid(&[format!(
            "Data is larger than {} KB",
            max / 1024
        )]));
    }
    Ok(Some(Payload::Plain(data.clone())))
}

/// What a create sends besides the suggestion, which `payload` reads.
#[derive(Deserialize, Default)]
#[serde(default)]
struct Sent {
    id: Patch<Value>,
    ciphertext: Option<Value>,
    kind: Option<String>,
    decision: Patch<String>,
}

/// The `kind` or `decision` sent, which must be one of `allowed`.
fn choice(sent: Option<String>, label: &str, allowed: &[&str]) -> Result<String, ApiError> {
    match sent {
        Some(value) if allowed.contains(&value.as_str()) => Ok(value),
        _ => Err(params::invalid(&[format!(
            "{label} is not included in the list"
        )])),
    }
}

/// `GET /pages/:id/suggestion_decisions`: the person's latest decisions on
/// the page, newest first.
async fn index(
    ctx: DecisionCtx,
    State(state): State<AppState>,
    Path(page): Path<String>,
) -> Result<Response, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let owner = owner(&mut conn, ctx.account.id, ctx.user.id, &page).await?;
    let rows: Vec<Decision> = sqlx::query_as(&format!(
        "(SELECT {COLUMNS} FROM suggestion_decisions \
          WHERE account_id = $1 AND user_id = $2 AND page_id = $3 AND kind <> $4 \
            AND decision <> 'edited' AND (action_id IS NULL OR $5) \
          ORDER BY {BY_HAND}, created_at DESC, id DESC LIMIT {LIMIT}) \
         UNION ALL \
         (SELECT {COLUMNS} FROM suggestion_decisions \
          WHERE account_id = $1 AND user_id = $2 AND page_id = $3 AND kind = $4 \
          ORDER BY created_at DESC, id DESC LIMIT {VALUE_LIMIT}) \
         ORDER BY created_at DESC, id DESC"
    ))
    .bind(owner.account)
    .bind(owner.user)
    .bind(owner.page)
    .bind(VALUE)
    .bind(ctx.session.full())
    .fetch_all(&mut *conn)
    .await?;
    let out = rows.iter().map(|row| row.json(ctx.zone)).collect();
    Ok(json_response(StatusCode::OK, Value::Array(out)))
}

/// `GET /pages/:id/captures`: the journal entries of the page that Capture
/// made something from, each by its stamp, with whether the AI read it and how
/// many of its checkbox lines became tasks. One that isn't listed is from
/// before that was kept, or nothing was made from it.
async fn captures(
    ctx: DecisionCtx,
    State(state): State<AppState>,
    Path(page): Path<String>,
) -> Result<Response, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let owner = owner(&mut conn, ctx.account.id, ctx.user.id, &page).await?;
    let out: Value = sqlx::query_scalar(
        "SELECT COALESCE(jsonb_agg(jsonb_build_object('anchor', anchor, 'ai_read', ai_read, \
         'tasks', tasks) ORDER BY anchor), '[]') FROM journal_captures WHERE page_id = $1",
    )
    .bind(owner.page)
    .fetch_one(&mut *conn)
    .await?;
    Ok(json_response(StatusCode::OK, out))
}

/// `GET /suggestion_decisions/people`: the people the person dismissed on
/// any page, newest first.
async fn people(ctx: DecisionCtx, State(state): State<AppState>) -> Result<Response, ApiError> {
    let rows: Vec<Decision> = sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM suggestion_decisions \
         WHERE account_id = $1 AND user_id = $2 AND decision = 'dismissed' \
           AND (action_id IS NULL AND kind = 'person' OR page_id IS NULL AND $3) \
         ORDER BY created_at DESC, id DESC LIMIT {PEOPLE_LIMIT}"
    ))
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(ctx.session.app())
    .fetch_all(&state.pool)
    .await?;
    let out = rows.iter().map(|row| row.json(ctx.zone)).collect();
    Ok(json_response(StatusCode::OK, Value::Array(out)))
}

/// `POST /suggestion_decisions`: a change to an encrypted note that the member
/// refused and that names no note there is. The server keeps the others itself
/// (`ai/corrections.rs`).
async fn create_apart(
    ctx: DecisionCtx,
    State(state): State<AppState>,
    params: Params,
) -> Result<Response, ApiError> {
    if params.text("ciphertext").is_empty() {
        return Err(params::invalid(&["Ciphertext can't be blank".into()]));
    }
    save(ctx, state, None, params).await
}

/// `POST /pages/:id/suggestion_decisions`. A device sealing the suggestion
/// picks the row's `id`, which the ciphertext is bound to.
async fn create(
    ctx: DecisionCtx,
    State(state): State<AppState>,
    Path(page): Path<String>,
    params: Params,
) -> Result<Response, ApiError> {
    save(ctx, state, Some(page), params).await
}

async fn save(
    ctx: DecisionCtx,
    state: AppState,
    page: Option<String>,
    params: Params,
) -> Result<Response, ApiError> {
    let mut tx = state.pool.begin().await?;
    let (account, user) = (ctx.account.id, ctx.user.id);
    let page = match page {
        Some(page) => Some(owner(&mut tx, account, user, &page).await?.page),
        None => None,
    };
    let p: Sent = params.parse()?;
    let id = if !matches!(p.id, Patch::Keep) || p.ciphertext.as_ref().is_some_and(params::present) {
        sealed::client_id(&params)?
    } else {
        Uuid::new_v4()
    };
    let kind = choice(p.kind, "Kind", KINDS)?;
    let decision = choice(p.decision.sent().flatten(), "Decision", DECISIONS)?;
    let current = sealed::current_version(&mut tx, account, SEALED).await?;
    let (data, ciphertext, key_version) = match payload(&params, current, MAX_DATA_BYTES)? {
        Some(Payload::Plain(data)) => (Some(data), None, None),
        Some(Payload::Sealed(ciphertext, version)) => (None, Some(ciphertext), Some(version)),
        None if current.is_some() => {
            return Err(params::invalid(&[
                "Ciphertext is required while pages are end-to-end encrypted".into(),
            ]));
        }
        None => (Some(Value::Object(Map::new())), None, None),
    };
    sealed::match_current_key(
        &mut tx,
        account,
        SEALED,
        ciphertext.as_deref(),
        key_version,
        data.is_none(),
    )
    .await?;
    let stamp = time::now();
    let about = data
        .as_ref()
        .and_then(|data| data["about"]["record"].as_str());
    let about = corrections::record_of(about);
    let saved: Decision = sqlx::query_as(&format!(
        "INSERT INTO suggestion_decisions (id, account_id, user_id, page_id, kind, decision, \
         data, ciphertext, key_version, created_at, updated_at, record_id) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10, $11) \
         ON CONFLICT (id) DO NOTHING RETURNING {COLUMNS}"
    ))
    .bind(id)
    .bind(account)
    .bind(user)
    .bind(page)
    .bind(&kind)
    .bind(&decision)
    .bind(&data)
    .bind(&ciphertext)
    .bind(key_version)
    .bind(stamp)
    .bind(about)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| params::invalid(&["Id has already been taken".into()]))?;
    if page.is_none() {
        corrections::trim(&mut tx, (account, user)).await?;
    }
    let (same, first, keep) = if kind == VALUE {
        ("=", String::new(), VALUE_LIMIT)
    } else {
        ("<>", format!("{BY_HAND}, "), LIMIT)
    };
    sqlx::query(&format!(
        "DELETE FROM suggestion_decisions WHERE id IN (SELECT id FROM suggestion_decisions \
         WHERE account_id = $1 AND user_id = $2 AND page_id = $3 AND kind {same} $4 \
         ORDER BY {first}created_at DESC, id DESC OFFSET {keep})"
    ))
    .bind(account)
    .bind(user)
    .bind(page)
    .bind(VALUE)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(json_response(StatusCode::CREATED, saved.json(ctx.zone)))
}

/// `PATCH /pages/:id/suggestion_decisions/:decision_id`: the decision, the
/// suggestion, or both.
async fn update(
    ctx: DecisionCtx,
    State(state): State<AppState>,
    Path((page, id)): Path<(String, String)>,
    params: Params,
) -> Result<Response, ApiError> {
    let mut tx = state.pool.begin().await?;
    let owner = owner(&mut tx, ctx.account.id, ctx.user.id, &page).await?;
    let mut row = find(&mut tx, &owner, &id).await?;
    #[derive(Deserialize, Default)]
    #[serde(default)]
    struct Change {
        decision: Patch<String>,
    }
    let p: Change = params.parse()?;
    if let Some(sent) = p.decision.sent() {
        row.decision = choice(sent, "Decision", DECISIONS)?;
    }
    let current = sealed::current_version(&mut tx, owner.account, SEALED).await?;
    if let Some(payload) = payload(&params, current, MAX_DATA_BYTES)? {
        (row.data, row.ciphertext, row.key_version) = match payload {
            Payload::Plain(data) => (Some(data), None, None),
            Payload::Sealed(ciphertext, version) => (None, Some(ciphertext), Some(version)),
        };
        sealed::match_current_key(
            &mut tx,
            owner.account,
            SEALED,
            row.ciphertext.as_deref(),
            row.key_version,
            row.data.is_none(),
        )
        .await?;
    }
    row.updated_at = time::now();
    sqlx::query(
        "UPDATE suggestion_decisions SET decision = $2, data = $3, ciphertext = $4, \
         key_version = $5, updated_at = $6 WHERE id = $1",
    )
    .bind(row.id)
    .bind(&row.decision)
    .bind(&row.data)
    .bind(&row.ciphertext)
    .bind(row.key_version)
    .bind(row.updated_at)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(json_response(StatusCode::OK, row.json(ctx.zone)))
}

/// `DELETE /pages/:id/suggestion_decisions/:decision_id`.
async fn destroy(
    ctx: DecisionCtx,
    State(state): State<AppState>,
    Path((page, id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    let owner = owner(&mut tx, ctx.account.id, ctx.user.id, &page).await?;
    let row = find(&mut tx, &owner, &id).await?;
    sqlx::query("DELETE FROM suggestion_decisions WHERE id = $1")
        .bind(row.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `GET /suggestion_decisions/counts`: per kind, how many of the person's
/// last `RECENT` suggestions in this workspace were taken and how many
/// skipped, those in order as `last` (oldest first, true for taken), and the
/// streak: how many of all were taken in a row since the last one skipped,
/// which "Do this without asking" is offered after. For the offer to turn the
/// kind off: when the last one was taken, and when the last ones were dismissed.
async fn counts(ctx: DecisionCtx, State(state): State<AppState>) -> Result<Response, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let rows = sqlx::query(&format!(
        "SELECT kind, COALESCE(min(place) FILTER (WHERE NOT taken) - 1, count(*)) AS streak, \
         array_agg(taken ORDER BY place DESC) FILTER (WHERE place <= $6) AS last, \
         max(updated_at) FILTER (WHERE taken) AS accepted_at, \
         (array_agg(updated_at ORDER BY place) FILTER (WHERE decision = 'dismissed'))[1:{DISMISSED}] \
           AS dismissed_at \
         FROM (SELECT kind, updated_at, decision, decision = ANY($3) AS taken, \
           row_number() OVER (PARTITION BY kind ORDER BY updated_at DESC, id DESC) AS place \
           FROM suggestion_decisions \
           WHERE account_id = $1 AND user_id = $2 AND kind <> $5 AND kind <> 'change' \
             AND page_id IS NOT NULL AND action_id IS NULL \
           AND NOT COALESCE(starts_with(data->>'key', $7), false) \
           AND (decision = ANY($3) OR decision = ANY($4))) d \
         GROUP BY kind ORDER BY kind"
    ))
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(ACCEPTED)
    .bind(SKIPPED)
    .bind(VALUE)
    .bind(RECENT)
    .bind(UNDONE_LINE)
    .fetch_all(&mut *conn)
    .await?;
    let mut out = Map::new();
    for row in rows {
        let streak: i64 = row.try_get("streak")?;
        let last: Vec<bool> = row.try_get("last")?;
        let accepted_at: Option<NaiveDateTime> = row.try_get("accepted_at")?;
        let dismissed: Option<Vec<NaiveDateTime>> = row.try_get("dismissed_at")?;
        let accepted = last.iter().filter(|taken| **taken).count();
        out.insert(
            row.try_get("kind")?,
            json!({
                "accepted": accepted, "skipped": last.len() - accepted, "streak": streak, "last": last,
                "accepted_at": accepted_at.map(|at| time::json(at, ctx.zone)),
                "dismissed_at": dismissed.into_iter().flatten()
                    .map(|at| time::json(at, ctx.zone)).collect::<Vec<_>>(),
            }),
        );
    }
    Ok(json_response(StatusCode::OK, Value::Object(out)))
}
