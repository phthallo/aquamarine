//! `GET /agents`: the member's agents (agent users, A4), in name order,
//! each with its workflows, where they run and what it did in the last 7
//! days, `workspace_count`, every member's agents, and
//! `weekly_report_page_id`, the note of the member's latest weekly report.
//! `GET /agents/:id` answers one.
//!
//! An agent's work is the changes its workflows' runs made or proposed
//! (`workflows.agent_id`). Counts and token sums only: no record text.
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{NaiveDateTime, TimeDelta};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::activity::limit_of;
use super::ai::usage::{ANY_UNREPORTED, COUNTED_TOKENS};
use super::ai::workspace::in_place;
use super::workflow_levels::Level;
use crate::auth::{Controller, Ctx, Rule};
use crate::params::Params;
use crate::{ApiError, AppState, queue, time};

pub struct AgentsController;

impl Controller for AgentsController {
    const PATH: &'static str = "agents";
    // Agents spend the member's own AI key, which `/ai` answers only to a
    // full session.
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/agents", get(index))
        .route("/agents/{id}", get(show))
        .route("/agents/{id}/asks", post(ask))
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct AskSent {
    page_id: Option<String>,
    block_from: Option<usize>,
    block_to: Option<usize>,
    ask: Option<String>,
    #[serde(deserialize_with = "super::ai::flag")]
    edit: bool,
}

const SEALED_ASK: &str = "Notes here are end-to-end encrypted, so an agent can't read the \
     selection. Ask from the assistant instead.";

/// `POST /agents/:id/asks` (G38): runs agent `id` on blocks `block_from` to
/// `block_to` of note `page_id`, with the member's optional `ask`. The
/// server reads the lines from the note, so no note text is sent. The
/// run's changes wait in the note's margin. Answers the run's id. Where
/// notes are sealed the app runs the ask itself (`ai/device_asks.rs`).
/// `edit`: the member asked for an edit of the whole note, so there are no
/// blocks, and its changes go into the note (`ai/note_edits.rs`).
async fn ask(
    ctx: Ctx<AgentsController>,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    params: Params,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let sent: AskSent = params.parse()?;
    super::ai::require_ai_enabled(&ctx.user)?;
    let page = sent
        .page_id
        .as_deref()
        .and_then(|p| Uuid::parse_str(p).ok())
        .ok_or_else(|| crate::params::invalid(&["Page id must be a note's id".to_string()]))?;
    let edit = sent.edit;
    let whole = edit.then_some(0);
    let (Some(block_from), Some(block_to)) = (whole.or(sent.block_from), whole.or(sent.block_to))
    else {
        return Err(crate::params::invalid(&[
            "Block from and block to must be numbers".to_string(),
        ]));
    };
    let ask = sent
        .ask
        .map(|a| a.trim().to_string())
        .filter(|a| !a.is_empty());
    if ask
        .as_ref()
        .is_some_and(|a| a.chars().count() > in_place::ASK_CHARS)
    {
        return Err(crate::params::invalid(&[format!(
            "Ask is too long (maximum is {} characters)",
            in_place::ASK_CHARS
        )]));
    }
    if edit && ask.is_none() {
        return Err(crate::params::invalid(&["Say what to change".to_string()]));
    }
    super::ai::runs::rate_limited(&state, ctx.user.id)?;
    let mut tx = state.pool.begin().await?;
    let mine: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM users WHERE id = $1 AND is_agent AND account_id = $2 \
         AND owner_id = $3)",
    )
    .bind(id)
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .fetch_one(&mut *tx)
    .await?;
    if !mine {
        return Err(ApiError::not_found());
    }
    // Checked before the note is read: the server has no text to send.
    if super::sealed::current_version(&mut tx, ctx.account.id, "pages")
        .await?
        .is_some()
    {
        return Err(ApiError::new(StatusCode::CONFLICT, SEALED_ASK));
    }
    let note: Option<(Option<String>, Option<String>, String)> = sqlx::query_as(
        "SELECT title, body, kind FROM pages WHERE id = $1 AND account_id = $2 \
         AND archived_at IS NULL",
    )
    .bind(page)
    .bind(ctx.account.id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((title, body, kind)) = note else {
        return Err(ApiError::not_found());
    };
    if kind == "canvas" {
        return Err(crate::params::invalid(&[
            "A canvas has no lines to ask about".to_string(),
        ]));
    }
    let body = body.unwrap_or_default();
    let lines = if edit {
        in_place::whole(body)
    } else {
        in_place::selection(&body, block_from, block_to)
    }
    .map_err(|why| crate::params::invalid(&[why.to_string()]))?;
    let asked = in_place::InPlace {
        page_id: page,
        block_from,
        block_to,
        ask,
        edit,
        lines,
        title: title.unwrap_or_default(),
    };
    let started = super::workflows::ask_in_place(
        &mut tx,
        ctx.account.id,
        ctx.user.id,
        id,
        &asked,
        super::workflows::FromDevice::Nothing,
    )
    .await;
    // A run that could not start is kept as failed, with its reason.
    tx.commit().await?;
    let run = started?;
    queue::wake_now();
    Ok((
        StatusCode::CREATED,
        Json(json!({ "run_id": run.to_string() })),
    ))
}

/// The days "this week" covers.
pub(crate) const WEEK_DAYS: i64 = 7;

#[derive(Deserialize, Default)]
#[serde(default)]
struct Sent {
    after: Option<String>,
    limit: Option<Value>,
}

/// The agent columns a row is made from; `$1` is the workspace, `$2` the
/// member who owns the agents.
const AGENTS: &str = "SELECT u.id, u.name, u.memory_page_id, u.agent_slug, p.name AS model \
     FROM users u LEFT JOIN ai_providers p ON p.id = u.ai_provider_id \
     WHERE u.is_agent AND u.account_id = $1 AND u.owner_id = $2";

/// Every member's agents in workspace `account`, which `MAX_AGENTS` in
/// members.rs limits.
pub(super) async fn workspace_count(
    conn: &mut PgConnection,
    account: Uuid,
) -> Result<i64, ApiError> {
    Ok(
        sqlx::query_scalar("SELECT count(*) FROM users WHERE account_id = $1 AND is_agent")
            .bind(account)
            .fetch_one(conn)
            .await?,
    )
}

/// What one agent's workflows did since `$2`: changes saved, undone,
/// waiting for the member, and dismissed, and the tokens their runs used.
/// An offer of Auto is filed under the agent but is not its work, the member
/// added a left-off item, and a sent notification is no change.
const WEEK: &str = "SELECT \
       count(*) FILTER (WHERE a.status IN ('applied', 'undone') AND a.tool <> 'notify_me') AS done, \
       count(*) FILTER (WHERE a.status = 'undone') AS undone, \
       count(*) FILTER (WHERE a.status = 'proposed') AS waiting, \
       count(*) FILTER (WHERE a.status = 'rejected' AND a.tool <> 'notify_me') AS dismissed \
     FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
     JOIN workflows w ON w.id = r.workflow_id \
     WHERE w.agent_id = $1 AND a.created_at >= $2 AND NOT r.context ? 'tier_offer' \
       AND NOT a.left_off AND a.moved_with IS NULL";

/// An agent's last 7 days.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct Week {
    pub(crate) done: i64,
    pub(crate) undone: i64,
    pub(crate) waiting: i64,
    pub(crate) dismissed: i64,
    /// Input and output, cached input at its price (`ai/usage.rs`).
    pub(crate) counted_tokens: i64,
    pub(crate) output_tokens: i64,
    /// Some model call came back without token counts, so both are too low.
    pub(crate) unreported: bool,
}

impl Week {
    /// The share of decided changes the member kept, as a whole percent:
    /// saved and not undone, over saved, undone and dismissed. None before
    /// any was decided.
    pub(crate) fn kept(&self) -> Option<i64> {
        let decided = self.done + self.dismissed;
        (decided > 0).then(|| ((self.done - self.undone) * 100 + decided / 2) / decided)
    }

    fn json(&self) -> Value {
        json!({
            "done": self.done,
            "undone": self.undone,
            "waiting": self.waiting,
            "dismissed": self.dismissed,
            "kept": self.kept(),
            "counted_tokens": self.counted_tokens,
            "output_tokens": self.output_tokens,
            "unreported": self.unreported,
        })
    }
}

/// The decided changes of workflow `w` in the last [`WEEK_DAYS`], counted as
/// [`WEEK`] counts an agent's, for [`workflow_week`] to read.
pub(super) const WORKFLOW_WEEK: &str = "(SELECT jsonb_build_object( \
       'done', count(*) FILTER (WHERE a.status IN ('applied', 'undone')), \
       'undone', count(*) FILTER (WHERE a.status = 'undone'), \
       'dismissed', count(*) FILTER (WHERE a.status = 'rejected')) \
     FROM ai_actions a JOIN ai_runs k ON k.id = a.ai_run_id \
     WHERE k.workflow_id = w.id AND NOT k.context ? 'tier_offer' AND a.tool <> 'notify_me' \
       AND NOT a.left_off AND a.moved_with IS NULL AND a.created_at >= (now() AT TIME ZONE 'UTC') - interval '7 days')";

/// `{done, dismissed, kept}` from the [`WORKFLOW_WEEK`] of `row`.
pub(super) fn workflow_week(row: &PgRow) -> Result<Value, sqlx::Error> {
    let counts: Value = row.try_get("week")?;
    let count = |key: &str| counts[key].as_i64().unwrap_or(0);
    let week = Week {
        done: count("done"),
        undone: count("undone"),
        dismissed: count("dismissed"),
        ..Week::default()
    };
    Ok(json!({ "done": week.done, "dismissed": week.dismissed, "kept": week.kept() }))
}

/// Agent `agent`'s work since `since`.
pub(crate) async fn week(
    conn: &mut PgConnection,
    agent: Uuid,
    since: NaiveDateTime,
) -> Result<Week, sqlx::Error> {
    let counts = sqlx::query(WEEK)
        .bind(agent)
        .bind(since)
        .fetch_one(&mut *conn)
        .await?;
    let (counted_tokens, output_tokens, unreported) = sqlx::query_as(&format!(
        "SELECT COALESCE(sum({COUNTED_TOKENS}), 0)::bigint, \
         COALESCE(sum((r.usage ->> 'output_tokens')::bigint), 0)::bigint, {ANY_UNREPORTED} \
         FROM ai_runs r JOIN workflows w ON w.id = r.workflow_id \
         WHERE w.agent_id = $1 AND r.created_at >= $2"
    ))
    .bind(agent)
    .bind(since)
    .fetch_one(&mut *conn)
    .await?;
    Ok(Week {
        done: counts.try_get("done")?,
        undone: counts.try_get("undone")?,
        waiting: counts.try_get("waiting")?,
        dismissed: counts.try_get("dismissed")?,
        counted_tokens,
        output_tokens,
        unreported,
    })
}

/// A standing agent as `community/agents/index.json` lists it.
#[derive(Debug, Deserialize, PartialEq)]
pub(crate) struct Standing {
    pub(crate) slug: String,
    pub(crate) kind: String,
    #[serde(default)]
    pub(crate) description: Option<String>,
    /// False for an agent whose instructions the server runs itself, so a
    /// selection cannot be asked of it.
    #[serde(default = "askable_by_default")]
    pub(crate) askable: bool,
}

fn askable_by_default() -> bool {
    true
}

/// The slugs of standing agents a selection cannot be asked of.
pub(crate) fn unaskable_slugs() -> impl Iterator<Item = &'static str> {
    STANDING
        .iter()
        .filter(|s| !s.askable)
        .map(|s| s.slug.as_str())
}

/// The standing agents, from the index built in.
static STANDING: std::sync::LazyLock<Vec<Standing>> = std::sync::LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../../community/agents/index.json"))
        .unwrap_or_default()
});

/// How many agents the "Ready-made" tab offers.
pub(crate) fn standing_count() -> usize {
    STANDING.len()
}

/// The standing agent `slug` was installed from.
pub(crate) fn standing(slug: &str) -> Option<&'static Standing> {
    STANDING.iter().find(|s| s.slug == slug)
}

/// SQL for whether agent `$1` of member `$2` has a workflow an outside
/// client may start.
fn can_ask_sql() -> String {
    format!(
        "SELECT EXISTS (SELECT 1 FROM workflows WHERE workflows.agent_id = $1 \
         AND workflows.user_id = $2 AND {})",
        super::workflows::CALLABLE
    )
}

/// `agents_list` for an MCP client: the member's agents in name order, each
/// with `can_ask`, true when `ask_agent` may start it, and `level`, the one
/// its workflows share.
pub(crate) async fn for_client(
    conn: &mut PgConnection,
    account: Uuid,
    owner: Uuid,
) -> Result<Vec<Value>, ApiError> {
    let agents = sqlx::query(&format!("{AGENTS} ORDER BY lower(u.name), u.id"))
        .bind(account)
        .bind(owner)
        .fetch_all(&mut *conn)
        .await?;
    let mut rows = Vec::with_capacity(agents.len());
    for agent in &agents {
        let id: Uuid = agent.try_get("id")?;
        let levels: Vec<Level> = sqlx::query_as::<_, (bool, bool, bool)>(
            "SELECT enabled, suggest_only, saves FROM workflows WHERE agent_id = $1",
        )
        .bind(id)
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .map(|(enabled, suggest_only, saves)| Level::of(enabled, suggest_only, saves))
        .collect();
        let can_ask: bool = sqlx::query_scalar(&can_ask_sql())
            .bind(id)
            .bind(owner)
            .fetch_one(&mut *conn)
            .await?;
        let slug: Option<String> = agent.try_get("agent_slug")?;
        rows.push(json!({
            "id": id,
            "name": agent.try_get::<String, _>("name")?,
            "kind": slug.as_deref().and_then(standing).map(|s| &s.kind),
            "level": Level::shared(&levels).map(Level::name),
            "can_ask": can_ask,
        }));
    }
    Ok(rows)
}

/// The one answer for an agent an outside client may not ask, whatever the
/// reason, so that it cannot tell which agents exist.
const NOT_ASKABLE_OUTSIDE: &str = "No agent of yours with this id or name can be asked from \
     outside. Only one with a workflow that has the start \"An outside client asks\" can.";

/// `ask_agent` for an MCP client: starts agent `agent`'s (id or exact name)
/// first workflow an outside client may start, through
/// [`super::workflows::ask`], so with all of `workflows_run`'s limits.
/// Answers the run's id.
pub(crate) async fn ask_from_outside(
    pool: &sqlx::PgPool,
    session: &crate::auth::Session,
    account: Uuid,
    user: &crate::auth::User,
    agent: &str,
    input: Option<String>,
) -> Result<Uuid, ApiError> {
    super::workflows::may_call(session)?;
    let found: Option<Uuid> = sqlx::query_scalar(&format!(
        "SELECT workflows.id FROM workflows JOIN users ag ON ag.id = workflows.agent_id \
         WHERE ag.is_agent AND ag.account_id = $1 AND ag.owner_id = $2 \
           AND workflows.user_id = $2 AND (ag.id::text = $3 OR ag.name = $3) AND {} \
         ORDER BY ag.id::text = $3 DESC, ag.id, workflows.created_at, workflows.id LIMIT 1",
        super::workflows::CALLABLE
    ))
    .bind(account)
    .bind(user.id)
    .bind(agent)
    .fetch_optional(pool)
    .await?;
    let Some(workflow) = found else {
        return Err(ApiError::new(StatusCode::NOT_FOUND, NOT_ASKABLE_OUTSIDE));
    };
    super::workflows::ask(pool, session, account, user, &workflow.to_string(), input).await
}

/// One agent as the Agents tab lists it.
async fn row(
    conn: &mut PgConnection,
    agent: &PgRow,
    since: NaiveDateTime,
) -> Result<Value, ApiError> {
    let id: Uuid = agent.try_get("id")?;
    let workflows = sqlx::query(
        "SELECT id, name, enabled, suggest_only, saves, runs_on FROM workflows \
         WHERE agent_id = $1 ORDER BY lower(name), id",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    // Where its enabled workflows run, server first.
    let mut runs_on: Vec<String> = Vec::new();
    for w in workflows.iter().filter(|w| w.get::<bool, _>("enabled")) {
        let place: String = w.try_get("runs_on")?;
        if !runs_on.contains(&place) {
            runs_on.push(place);
        }
    }
    runs_on.sort_by_key(|place| place != "server");
    let workflows: Vec<Value> = workflows
        .iter()
        .map(|w| {
            let level = Level::of(
                w.try_get("enabled")?,
                w.try_get("suggest_only")?,
                w.try_get("saves")?,
            );
            Ok(json!({
                "id": w.try_get::<Uuid, _>("id")?,
                "name": w.try_get::<String, _>("name")?,
                "level": level.name(),
            }))
        })
        .collect::<Result<_, sqlx::Error>>()?;
    let askable: bool = sqlx::query_scalar(&format!(
        "SELECT EXISTS (SELECT 1 FROM workflows w WHERE w.agent_id = $1 AND {})",
        *super::workflows::ASKABLE
    ))
    .bind(id)
    .fetch_one(&mut *conn)
    .await?;
    let slug: Option<String> = agent.try_get("agent_slug")?;
    let standing = slug.as_deref().and_then(standing);
    Ok(json!({
        "id": id,
        "name": agent.try_get::<String, _>("name")?,
        "slug": slug,
        "kind": standing.map(|s| &s.kind),
        "description": standing.and_then(|s| s.description.as_ref()),
        "model": agent.try_get::<Option<String>, _>("model")?,
        "memory_page_id": agent.try_get::<Option<Uuid>, _>("memory_page_id")?,
        "runs_on": runs_on,
        "workflows": workflows,
        // Offered when the member types `@` over a selection (G38).
        "askable": askable,
        "week": week(conn, id, since).await?.json(),
    }))
}

async fn index(
    ctx: Ctx<AgentsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let sent: Sent = params.parse()?;
    let limit = limit_of(params.get("limit"))?;
    let after = match sent.after.as_deref().filter(|a| !a.is_empty()) {
        None => None,
        Some(text) => Some(Uuid::parse_str(text).map_err(|_| {
            ApiError::new(
                StatusCode::BAD_REQUEST,
                "after is not a cursor this route gave",
            )
        })?),
    };
    let mut conn = state.pool.acquire().await?;
    let agents = sqlx::query(&format!(
        "{AGENTS} AND ($3::uuid IS NULL OR (lower(u.name), u.id) > \
           (SELECT lower(name), id FROM users WHERE id = $3)) \
         ORDER BY lower(u.name), u.id LIMIT $4"
    ))
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(after)
    .bind(limit + 1)
    .fetch_all(&mut *conn)
    .await?;
    let more = agents.len() as i64 > limit;
    let since = time::now() - TimeDelta::days(WEEK_DAYS);
    let mut rows = Vec::new();
    for agent in agents.iter().take(limit as usize) {
        rows.push(row(&mut conn, agent, since).await?);
    }
    let next = more.then(|| rows.last().map(|r| r["id"].clone())).flatten();
    let workspace_count = workspace_count(&mut conn, ctx.account.id).await?;
    let report: Option<Uuid> = sqlx::query_scalar(
        "SELECT p.id FROM agent_weekly_reports w JOIN pages p ON p.id = w.page_id \
         WHERE w.account_id = $1 AND w.user_id = $2 AND p.archived_at IS NULL \
         ORDER BY w.week DESC LIMIT 1",
    )
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(Json(json!({
        "agents": rows,
        "next": next,
        "workspace_count": workspace_count,
        "weekly_report_page_id": report,
    })))
}

async fn show(
    ctx: Ctx<AgentsController>,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let agent = sqlx::query(&format!("{AGENTS} AND u.id = $3"))
        .bind(ctx.account.id)
        .bind(ctx.user.id)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(ApiError::not_found)?;
    let since = time::now() - TimeDelta::days(WEEK_DAYS);
    Ok(Json(row(&mut conn, &agent, since).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every pack the index points to says the same slug, name, kind and
    /// description as its index line, so `/agents` describes an installed
    /// agent as the pack it came from.
    #[test]
    fn the_index_matches_each_standing_agent_pack() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../community/agents");
        let index: Vec<Value> =
            serde_json::from_str(&std::fs::read_to_string(root.join("index.json")).unwrap())
                .unwrap();
        assert_eq!(index.len(), STANDING.len(), "an index line doesn't parse");
        for line in &index {
            let path = line["path"].as_str().unwrap();
            let pack: Value =
                serde_json::from_str(&std::fs::read_to_string(root.join(path)).unwrap()).unwrap();
            for key in ["slug", "name", "kind", "description", "askable"] {
                assert_eq!(line[key], pack[key], "{path}: {key}");
            }
            assert!(
                Level::parse(pack["tier"].as_str().unwrap()).is_some(),
                "{path}: tier"
            );
        }
        assert_eq!(standing("daily-brief").unwrap().kind, "notes");
    }
}
