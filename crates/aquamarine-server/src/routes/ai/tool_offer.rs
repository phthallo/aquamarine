//! The offer to always allow one tool of one connected service. It keeps the
//! rules of the offer of Auto (`auto_offer.rs`), counting the changes that the
//! member accepted of that tool. Only a tool listed in `catalog::Offered` is
//! offered, so never one of a server that the member added by its address.
//!
//! The proposal (`services_allow_tool {tool, accepted}`) always waits for the
//! member, under the agent or workflow of the last accepted change. Accepting
//! it adds the tool to the connection's `allowed_tools`; Undo, and the switch
//! on the service's page, take it out. A call then saves at once
//! (`reply::save_allowed`) where `labels::decide` lets it.
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::actions::Action;
use super::auto_offer::{self, About, Due};
use super::catalog::Service;
use super::servers;
use crate::queue::Failure;
use crate::{ApiError, jobs, time};

pub(crate) const TOOL: &str = "services_allow_tool";
/// The undo of [`TOOL`].
pub(super) const UNDO: &str = "service_tool";
/// In the result of a change that was saved without asking.
pub(super) const UNASKED: &str = "unasked";

pub(super) const DESCRIPTION: &str = "Let `tool` of a connected service run without asking.";

pub(super) fn input_schema() -> Value {
    json!({
        "tool": { "type": "string", "description": "The connection's id, `__` and the tool's name" },
        "accepted": { "type": "integer", "description": "How many changes were accepted in a row" },
    })
}

/// `tool` is as `ai_actions.tool` has it, with its connection's id.
fn about(tool: &str) -> About<'_> {
    About {
        offer: TOOL,
        key: "tool",
        id: tool,
        changes: "a.tool = $1 AND a.result ->> 'unasked' IS NULL",
    }
}

/// The connection of `tool` and the tool's own name.
fn parts(tool: &str) -> Option<(Uuid, &str)> {
    let (server, name) = tool.split_once("__")?;
    Some((Uuid::parse_str(server).ok()?, name))
}

/// The question for `tool`, and who has the connection, while the tool can be
/// offered and is not allowed.
async fn open(conn: &mut PgConnection, tool: &str) -> Result<Option<(Uuid, String)>, ApiError> {
    let Some((id, name)) = parts(tool) else {
        return Ok(None);
    };
    let Some((server, owner)) = servers::load(conn, id).await? else {
        return Ok(None);
    };
    Ok(server
        .offers(name)
        .filter(|_| !server.always_allowed(name))
        .map(|offered| (owner, format!("Always allow {}?", offered.does))))
}

/// After the member accepted `action`: queues an offer for its tool for when
/// it is due.
pub(super) async fn after_accept(conn: &mut PgConnection, action: &Action) -> Result<(), ApiError> {
    if open(conn, &action.tool).await?.is_none() {
        return Ok(());
    }
    auto_offer::schedule(conn, jobs::TOOL_OFFER, &about(&action.tool)).await
}

/// After the member dismissed or undid `action`: an offer that waits for its
/// tool goes.
pub(super) async fn after_refusal(
    conn: &mut PgConnection,
    action: &Action,
) -> Result<(), sqlx::Error> {
    if action.remote() {
        auto_offer::withdraw(conn, &about(&action.tool)).await?;
    }
    Ok(())
}

/// After a sign-in to the connection `server`, maybe with another account: its
/// tools allowed by an offer ask again.
pub(super) async fn signed_in(
    conn: &mut PgConnection,
    server: Uuid,
    service: &Service,
) -> Result<(), sqlx::Error> {
    let offered: Vec<&str> = service.offered.iter().map(|o| o.tool).collect();
    sqlx::query("UPDATE remote_mcp_servers SET allowed_tools = allowed_tools - $2 WHERE id = $1")
        .bind(server)
        .bind(offered)
        .execute(&mut *conn)
        .await?;
    withdraw_all(conn, server).await
}

/// Takes back the offers for the connection `server`, which is being removed
/// or signed in to again.
pub(super) async fn withdraw_all(conn: &mut PgConnection, server: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE ai_actions SET status = 'replaced', updated_at = $3 WHERE tool = $1 \
         AND status = 'proposed' AND starts_with(arguments->>'tool', $2)",
    )
    .bind(TOOL)
    .bind(format!("{server}__"))
    .bind(time::now())
    .execute(conn)
    .await?;
    Ok(())
}

/// `ToolOfferJob`: makes the offer for `args.tool` when it is due, or queues
/// itself again for when it will be.
pub(crate) async fn offer(pool: &PgPool, args: &Value) -> Result<(), Failure> {
    let tool = args.get("tool").and_then(Value::as_str).unwrap_or_default();
    let Some((server, _)) = parts(tool) else {
        return Ok(());
    };
    let mut tx = pool.begin().await?;
    // One offer at a time.
    sqlx::query("SELECT 1 FROM remote_mcp_servers WHERE id = $1 FOR UPDATE")
        .bind(server)
        .execute(&mut *tx)
        .await?;
    let Some((owner, question)) = open(&mut tx, tool).await? else {
        return Ok(());
    };
    let now = time::now();
    let accepted = match auto_offer::counted(&mut tx, &about(tool), now).await? {
        Due::Now(accepted) => accepted,
        Due::At(at) => {
            auto_offer::enqueue(&mut tx, jobs::TOOL_OFFER, &about(tool), at).await?;
            tx.commit().await?;
            return Ok(());
        }
        Due::No => return Ok(()),
    };
    // Where the member decided last, if they are still there.
    let place: Option<(Uuid, Option<Uuid>)> = sqlx::query_as(
        "SELECT a.account_id, r.workflow_id FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
         JOIN memberships m ON m.account_id = a.account_id AND m.user_id = a.user_id \
         WHERE a.tool = $1 AND a.user_id = $2 AND a.status = 'applied' \
         ORDER BY a.applied_at DESC LIMIT 1",
    )
    .bind(tool)
    .bind(owner)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((account, workflow)) = place else {
        return Ok(());
    };
    auto_offer::propose(
        &mut tx,
        (owner, account, workflow),
        (TOOL, DESCRIPTION, input_schema()),
        json!({ "tool": tool, "accepted": accepted }),
        (&question, &question),
        now,
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Accepts an offer for the member it waited for. Answers the undo.
pub(super) async fn apply(
    conn: &mut PgConnection,
    member: Option<Uuid>,
    args: &Map<String, Value>,
) -> Result<(Value, Value), ApiError> {
    let tool = args.get("tool").and_then(Value::as_str).unwrap_or_default();
    let (Some(member), Some((id, name))) = (member, parts(tool)) else {
        return Err(ApiError::not_found());
    };
    let own = servers::load(conn, id).await?;
    if !own.is_some_and(|(server, owner)| owner == member && server.offers(name).is_some()) {
        return Err(ApiError::not_found());
    }
    let allowed = sqlx::query(
        "UPDATE remote_mcp_servers SET allowed_tools = allowed_tools || to_jsonb($2::text), \
         updated_at = $3 WHERE id = $1 AND NOT allowed_tools ? $2 \
         AND tools @> jsonb_build_array(jsonb_build_object('name', $2::text))",
    )
    .bind(id)
    .bind(name)
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    if allowed.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    Ok((
        json!({ "tool": tool }),
        json!({ "kind": UNDO, "tool": tool }),
    ))
}

/// Undoes an accepted offer: the tool asks again.
pub(super) async fn revert(conn: &mut PgConnection, undo: &Value) -> Result<(), ApiError> {
    let Some((id, name)) = undo["tool"].as_str().and_then(parts) else {
        return Err(ApiError::not_found());
    };
    sqlx::query(
        "UPDATE remote_mcp_servers SET allowed_tools = allowed_tools - $2::text, updated_at = $3 \
         WHERE id = $1",
    )
    .bind(id)
    .bind(name)
    .bind(time::now())
    .execute(conn)
    .await?;
    Ok(())
}

/// Whether the member always allows `tool` now, for a run that read its tools
/// earlier.
pub(super) async fn still_allowed(
    conn: &mut PgConnection,
    server: Uuid,
    tool: &str,
) -> Result<bool, ApiError> {
    let now = servers::load(conn, server).await?;
    Ok(now.is_some_and(|(server, _)| server.enabled && server.always_allowed(tool)))
}
