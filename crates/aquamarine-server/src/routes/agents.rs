//! `GET /agents`: the member's agents (agent users, A4) for the Agents
//! screen, in name order, each with its workflows, where they run and what
//! it did in the last 7 days, and `workspace_count`, every member's agents.
//! `GET /agents/:id` answers one.
//!
//! An agent's work is the changes its workflows' runs made or proposed
//! (`workflows.agent_id`). Counts and token sums only: no record text.
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chrono::{NaiveDateTime, TimeDelta};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::activity::limit_of;
use super::ai::workspace::in_place;
use crate::auth::{Controller, Ctx, Rule};
use crate::params::Params;
use crate::{ApiError, AppState, time};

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
        .route("/agents/{id}/tiers", put(set_tier))
        .route("/agents/{id}/asks", post(ask))
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct AskSent {
    page_id: Option<String>,
    block_from: Option<usize>,
    block_to: Option<usize>,
    ask: Option<String>,
}

const SEALED_ASK: &str = "Notes here are end-to-end encrypted, so an agent can't read the \
     selection. Ask from the assistant instead.";

/// `POST /agents/:id/asks` (G38): runs agent `id` on blocks `block_from` to
/// `block_to` of note `page_id`, with the member's optional `ask`. The
/// server reads the lines from the note, so no note text is sent. The
/// run's changes wait in the note's margin. Answers the run's id.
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
    let (Some(block_from), Some(block_to)) = (sent.block_from, sent.block_to) else {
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
    let lines = in_place::selection(&body.unwrap_or_default(), block_from, block_to)
        .map_err(|why| crate::params::invalid(&[why.to_string()]))?;
    let asked = in_place::InPlace {
        page_id: page,
        block_from,
        block_to,
        ask,
        lines,
        title: title.unwrap_or_default(),
    };
    let started =
        super::workflows::ask_in_place(&mut tx, ctx.account.id, ctx.user.id, id, &asked).await;
    // A run that could not start is kept as failed, with its reason.
    tx.commit().await?;
    let run = started?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "run_id": run.to_string() })),
    ))
}

/// How much an agent does without the member (the trust ladder, G5).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Tier {
    /// Its workflows don't start.
    Off,
    /// Its changes wait as proposals shown only where they apply.
    Suggest,
    /// Its changes wait in Needs you.
    Ask,
    /// Its changes are saved, each with a receipt.
    Auto,
}

impl Tier {
    pub(crate) fn parse(text: &str) -> Option<Self> {
        match text {
            "off" => Some(Self::Off),
            "suggest" => Some(Self::Suggest),
            "ask" => Some(Self::Ask),
            "auto" => Some(Self::Auto),
            _ => None,
        }
    }

    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Suggest => "suggest",
            Self::Ask => "ask",
            Self::Auto => "auto",
        }
    }

    /// The tier an agent's workflows' (enabled, saves) amount to when the
    /// member set none: None when they disagree.
    fn of_workflows(workflows: &[(bool, bool)]) -> Option<Self> {
        let on: Vec<bool> = workflows.iter().filter(|w| w.0).map(|w| w.1).collect();
        if on.is_empty() {
            Some(Self::Off)
        } else if on.iter().all(|saves| *saves) {
            Some(Self::Auto)
        } else if on.iter().all(|saves| !saves) {
            Some(Self::Ask)
        } else {
            None
        }
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct TierSent {
    tier: Option<String>,
    /// What an earlier answer's `before` held, to undo that change.
    restore: Option<Restore>,
}

/// An agent's tier and workflow switches as they were, to put back.
#[derive(Deserialize, serde::Serialize, Default)]
pub(crate) struct Restore {
    tier: Option<String>,
    workflows: Vec<WorkflowSwitch>,
    /// When it went to Auto, for a tier of auto; older answers have none.
    #[serde(default)]
    auto_since: Option<NaiveDateTime>,
}

#[derive(Deserialize, serde::Serialize)]
struct WorkflowSwitch {
    id: Uuid,
    enabled: bool,
    saves: bool,
}

const UNKNOWN_TIER: &str = "tier must be off, suggest, ask or auto";

/// What [`change_tier`] does to an agent.
pub(crate) enum TierChange {
    To(Tier),
    Restore(Restore),
}

/// `PUT /agents/:id/tiers`: sets the agent's tier, and its workflows to
/// match: off disables them; suggest, ask and auto enable them, and only
/// auto saves. With `restore`, puts back the tier and workflows an earlier
/// answer's `before` held. Answers the agent's row and `before`.
async fn set_tier(
    ctx: Ctx<AgentsController>,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let sent: TierSent = params.parse()?;
    let unknown = || ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, UNKNOWN_TIER);
    let change = match (sent.restore, sent.tier) {
        (Some(restore), _) => TierChange::Restore(restore),
        (None, Some(text)) => TierChange::To(Tier::parse(&text).ok_or_else(unknown)?),
        (None, None) => return Err(unknown()),
    };
    let mut tx = state.pool.begin().await?;
    let (mut answer, before) =
        change_tier(&mut tx, (ctx.account.id, ctx.user.id), id, change, None).await?;
    answer["before"] = json!(before);
    tx.commit().await?;
    Ok(Json(answer))
}

/// Changes agent `id` of member `owner` in workspace `account`, as Settings,
/// Agents does: `set_tier` and the accepted offer of Auto (`auto_offer.rs`)
/// both come here. With `from`, refused unless the agent's tier is still
/// that. Answers the agent's row and what it held before.
pub(crate) async fn change_tier(
    conn: &mut PgConnection,
    (account, owner): (Uuid, Uuid),
    id: Uuid,
    change: TierChange,
    from: Option<&str>,
) -> Result<(Value, Restore), ApiError> {
    let agent = sqlx::query(&format!("{AGENTS} AND u.id = $3 FOR UPDATE OF u"))
        .bind(account)
        .bind(owner)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(ApiError::not_found)?;
    let workflows: Vec<WorkflowSwitch> = sqlx::query(
        "SELECT id, enabled, saves FROM workflows WHERE agent_id = $1 ORDER BY id FOR UPDATE",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(|w| {
        Ok(WorkflowSwitch {
            id: w.try_get("id")?,
            enabled: w.try_get("enabled")?,
            saves: w.try_get("saves")?,
        })
    })
    .collect::<Result<_, sqlx::Error>>()?;
    let before = Restore {
        tier: agent.try_get("agent_tier")?,
        workflows,
        auto_since: agent.try_get("agent_auto_since")?,
    };
    if let Some(from) = from
        && before.tier.as_deref() != Some(from)
    {
        let name: String = agent.try_get("name")?;
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            format!("{name}'s tier was changed since."),
        ));
    }
    match change {
        TierChange::Restore(restore) => {
            if restore
                .tier
                .as_deref()
                .is_some_and(|t| Tier::parse(t).is_none())
            {
                return Err(ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    UNKNOWN_TIER,
                ));
            }
            let auto = restore.tier.as_deref() == Some(Tier::Auto.name());
            sqlx::query("UPDATE users SET agent_tier = $2, agent_auto_since = $3 WHERE id = $1")
                .bind(id)
                .bind(&restore.tier)
                .bind(auto.then(|| restore.auto_since.unwrap_or_else(time::now)))
                .execute(&mut *conn)
                .await?;
            for w in &restore.workflows {
                sqlx::query(
                    "UPDATE workflows SET enabled = $3, saves = $4, updated_at = $5 \
                     WHERE id = $1 AND agent_id = $2",
                )
                .bind(w.id)
                .bind(id)
                .bind(w.enabled)
                .bind(w.saves)
                .bind(time::now())
                .execute(&mut *conn)
                .await?;
            }
        }
        TierChange::To(tier) => set(conn, id, tier).await?,
    }
    let since = time::now() - TimeDelta::days(WEEK_DAYS);
    let agent = sqlx::query(&format!("{AGENTS} AND u.id = $3"))
        .bind(account)
        .bind(owner)
        .bind(id)
        .fetch_one(&mut *conn)
        .await?;
    Ok((row(conn, &agent, since).await?, before))
}

/// After the member undid change `action`: when an agent's workflow saved
/// it without asking, the agent drops one step, from Auto to Ask. With no
/// tier set, only that workflow stops saving. Nothing ever moves up.
pub(crate) async fn step_down(conn: &mut PgConnection, action: Uuid) -> Result<(), sqlx::Error> {
    let row = sqlx::query(
        "SELECT w.id AS workflow, u.id AS agent, u.agent_tier FROM ai_actions a \
         JOIN ai_runs r ON r.id = a.ai_run_id JOIN workflows w ON w.id = r.workflow_id \
         JOIN users u ON u.id = w.agent_id \
         WHERE a.id = $1 AND r.context @> '{\"unattended\": true, \"saves\": true}'::jsonb",
    )
    .bind(action)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else { return Ok(()) };
    match row.try_get::<Option<String>, _>("agent_tier")?.as_deref() {
        Some("auto") => set(conn, row.try_get("agent")?, Tier::Ask).await,
        Some(_) => Ok(()),
        None => {
            sqlx::query("UPDATE workflows SET saves = false, updated_at = $2 WHERE id = $1")
                .bind(row.try_get::<Uuid, _>("workflow")?)
                .bind(time::now())
                .execute(&mut *conn)
                .await?;
            Ok(())
        }
    }
}

/// Sets agent `agent`'s tier and its workflows to match.
pub(crate) async fn set(
    conn: &mut PgConnection,
    agent: Uuid,
    tier: Tier,
) -> Result<(), sqlx::Error> {
    // Auto again keeps the day it first went to Auto.
    sqlx::query(
        "UPDATE users SET agent_tier = $2, agent_auto_since = CASE WHEN $2 <> 'auto' THEN NULL \
         WHEN agent_tier = 'auto' THEN COALESCE(agent_auto_since, $3) ELSE $3 END WHERE id = $1",
    )
    .bind(agent)
    .bind(tier.name())
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "UPDATE workflows SET enabled = $2, saves = $3, updated_at = $4 WHERE agent_id = $1",
    )
    .bind(agent)
    .bind(tier != Tier::Off)
    .bind(tier == Tier::Auto)
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    Ok(())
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
const AGENTS: &str = "SELECT u.id, u.name, u.memory_page_id, u.agent_tier, u.agent_slug, \
     u.agent_auto_since, p.name AS model \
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
/// An offer of Auto is filed under the agent but is not its work.
const WEEK: &str = "SELECT \
       count(*) FILTER (WHERE a.status IN ('applied', 'undone')) AS done, \
       count(*) FILTER (WHERE a.status = 'undone') AS undone, \
       count(*) FILTER (WHERE a.status = 'proposed') AS waiting, \
       count(*) FILTER (WHERE a.status = 'rejected') AS dismissed \
     FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
     JOIN workflows w ON w.id = r.workflow_id \
     WHERE w.agent_id = $1 AND a.created_at >= $2 AND NOT r.context ? 'tier_offer'";

const TOKENS: &str = "SELECT \
       COALESCE(sum((r.usage ->> 'input_tokens')::bigint), 0)::bigint AS input, \
       COALESCE(sum((r.usage ->> 'output_tokens')::bigint), 0)::bigint AS output \
     FROM ai_runs r JOIN workflows w ON w.id = r.workflow_id \
     WHERE w.agent_id = $1 AND r.created_at >= $2";

/// An agent's last 7 days.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct Week {
    pub(crate) done: i64,
    pub(crate) undone: i64,
    pub(crate) waiting: i64,
    pub(crate) dismissed: i64,
    pub(crate) input_tokens: i64,
    pub(crate) output_tokens: i64,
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
            "input_tokens": self.input_tokens,
            "output_tokens": self.output_tokens,
        })
    }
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
    let tokens = sqlx::query(TOKENS)
        .bind(agent)
        .bind(since)
        .fetch_one(&mut *conn)
        .await?;
    Ok(Week {
        done: counts.try_get("done")?,
        undone: counts.try_get("undone")?,
        waiting: counts.try_get("waiting")?,
        dismissed: counts.try_get("dismissed")?,
        input_tokens: tokens.try_get("input")?,
        output_tokens: tokens.try_get("output")?,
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

/// The standing agent `slug` was installed from.
pub(crate) fn standing(slug: &str) -> Option<&'static Standing> {
    STANDING.iter().find(|s| s.slug == slug)
}

/// The tier the member set for `agent`, or the one its workflows'
/// (enabled, saves) amount to.
fn tier_of(agent: &PgRow, switches: &[(bool, bool)]) -> Result<Option<String>, sqlx::Error> {
    Ok(match agent.try_get::<Option<String>, _>("agent_tier")? {
        Some(tier) => Some(tier),
        None => Tier::of_workflows(switches).map(|t| t.name().to_string()),
    })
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
/// with `can_ask`, true when `ask_agent` may start it.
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
        let switches: Vec<(bool, bool)> =
            sqlx::query_as("SELECT enabled, saves FROM workflows WHERE agent_id = $1")
                .bind(id)
                .fetch_all(&mut *conn)
                .await?;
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
            "tier": tier_of(agent, &switches)?,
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

/// One agent as the Agents screen lists it.
async fn row(
    conn: &mut PgConnection,
    agent: &PgRow,
    since: NaiveDateTime,
) -> Result<Value, ApiError> {
    let id: Uuid = agent.try_get("id")?;
    let workflows = sqlx::query(
        "SELECT id, name, enabled, saves, runs_on FROM workflows WHERE agent_id = $1 \
         ORDER BY lower(name), id",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    let switches: Vec<(bool, bool)> = workflows
        .iter()
        .map(|w| Ok((w.try_get("enabled")?, w.try_get("saves")?)))
        .collect::<Result<_, sqlx::Error>>()?;
    let tier = tier_of(agent, &switches)?;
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
            Ok(json!({
                "id": w.try_get::<Uuid, _>("id")?,
                "name": w.try_get::<String, _>("name")?,
                "enabled": w.try_get::<bool, _>("enabled")?,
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
        "tier": tier,
        "auto_since": agent
            .try_get::<Option<NaiveDateTime>, _>("agent_auto_since")?
            .map(|at| time::json(at, chrono_tz::UTC)),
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
    Ok(Json(
        json!({ "agents": rows, "next": next, "workspace_count": workspace_count }),
    ))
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
                Tier::parse(pack["tier"].as_str().unwrap()).is_some(),
                "{path}: tier"
            );
        }
        assert_eq!(standing("daily-brief").unwrap().kind, "notes");
    }

    #[test]
    fn an_agent_without_a_set_tier_works_as_its_enabled_workflows_do() {
        assert_eq!(Tier::of_workflows(&[]), Some(Tier::Off));
        assert_eq!(Tier::of_workflows(&[(false, true)]), Some(Tier::Off));
        assert_eq!(
            Tier::of_workflows(&[(true, true), (false, false)]),
            Some(Tier::Auto)
        );
        assert_eq!(
            Tier::of_workflows(&[(true, false), (true, false)]),
            Some(Tier::Ask)
        );
        assert_eq!(Tier::of_workflows(&[(true, true), (true, false)]), None);
    }

    #[test]
    fn kept_is_saved_and_not_undone_over_decided() {
        assert_eq!(Week::default().kept(), None);
        let week = |done, undone, dismissed| Week {
            done,
            undone,
            dismissed,
            ..Week::default()
        };
        assert_eq!(week(4, 0, 0).kept(), Some(100));
        assert_eq!(week(5, 1, 3).kept(), Some(50));
        assert_eq!(week(2, 2, 0).kept(), Some(0));
        // Waiting changes are not decided yet.
        assert_eq!(
            Week {
                waiting: 7,
                ..week(1, 0, 1)
            }
            .kept(),
            Some(50)
        );
    }
}
