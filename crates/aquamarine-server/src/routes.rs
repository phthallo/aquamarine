use aquamarine_core::api::AccountRef;
use aquamarine_core::api::workspace::{
    Account, DIAGNOSTICS_CONSENT_VERSION, Me, OtherMember, PendingInvitation, User,
};
use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use serde_json::{Map, Value};
use sqlx::{PgConnection, Row};

use crate::auth::{Controller, Ctx, Rule};
use crate::changes::Changes;
use crate::params::Params;
use crate::preferences::{self, Shape};
use crate::{ApiError, AppState};

pub mod about;
pub mod access_requests;
pub mod accounts;
pub mod activity;
pub mod admin;
pub mod agent_access;
pub mod agent_instructions;
pub mod agent_report;
pub mod agents;
pub mod ai;
pub mod asks;
pub mod attachments;
pub mod calendar;
pub mod calendar_feeds;
pub mod capture_token;
pub mod captures;
pub mod changelog;
pub mod channels;
pub(crate) mod client_ids;
pub mod collections;
pub mod community;
pub mod connections;
pub mod deleted_items;
pub mod diagnostics;
pub mod docs;
pub mod download;
pub mod export;
pub mod extension_encryptions;
pub mod extension_files;
pub mod extension_records;
pub mod extensions;
pub mod facts;
pub mod focus;
pub mod goal_keeper;
pub mod home;
pub mod identity;
pub mod ink;
pub mod integrations;
pub mod journal;
pub mod journal_runs;
pub mod keys;
pub mod launch_signups;
pub mod live;
pub mod live_reload;
pub mod llms;
pub mod marks;
pub mod mcp_oauth;
pub mod members;
pub mod needs;
pub mod notifications;
pub mod onboarding;
pub mod page_ai_comments;
pub mod pages;
pub mod presence;
pub mod projects;
pub mod published;
pub mod publishing_domains;
pub mod push_subscriptions;
pub mod rates;
mod records;
pub mod related;
pub mod reports;
pub mod routines;
pub(crate) mod sealed;
pub mod sessions;
pub mod settings_ask;
pub mod settings_devices;
pub mod settings_passkeys;
pub mod settings_runners;
pub mod settings_sign_in;
pub mod settings_tags;
pub mod settings_webhooks;
pub mod sign_in;
pub mod site_assets;
pub mod suggestion_decisions;
pub mod task_agents;
pub mod tasks;
pub mod view_feeds;
pub mod views;
pub mod web_app;
pub mod web_read;
pub mod web_watches;
pub mod workflow_conditions;
pub mod workflow_keys;
pub mod workflow_levels;
pub mod workflow_notices;
pub mod workflow_requests;
pub mod workflow_sessions;
pub mod workflow_starts;
pub mod workflow_tries;
pub mod workflow_versions;
pub mod workflows;
pub mod working;
pub mod workspace_picker;

/// Rails' `/up`: the process answers.
pub async fn health() -> StatusCode {
    StatusCode::OK
}

pub async fn not_found() -> ApiError {
    ApiError::not_found()
}

/// `Membership` roles by their stored number.
pub(crate) const ROLES: &[&str] = &["member", "admin", "owner"];
pub(crate) const ADMIN: i32 = 1;
pub(crate) const OWNER: i32 = 2;

/// `user`'s stored role in `account`, if a member.
pub(crate) async fn role(
    conn: &mut PgConnection,
    user: uuid::Uuid,
    account: uuid::Uuid,
) -> Result<Option<i32>, ApiError> {
    Ok(
        sqlx::query_scalar("SELECT role FROM memberships WHERE user_id = $1 AND account_id = $2")
            .bind(user)
            .bind(account)
            .fetch_optional(&mut *conn)
            .await?,
    )
}

/// The refusal for a member who is neither an admin nor the owner.
pub(crate) fn managers_only() -> ApiError {
    ApiError::forbidden("Only workspace admins can do that.")
}

/// `BaseController#require_manager`, for workspace-wide settings. A token
/// acts as its user, so the user's role decides.
pub(crate) async fn require_manager<C>(
    conn: &mut PgConnection,
    ctx: &Ctx<C>,
) -> Result<(), ApiError> {
    match role(conn, ctx.user.id, ctx.account.id).await? {
        Some(ADMIN | OWNER) => Ok(()),
        _ => Err(managers_only()),
    }
}

pub struct MeController;

impl Controller for MeController {
    const PATH: &'static str = "me";
    const READ: Rule = Rule::All(&["read:workspace"]);
    const WRITE: Rule = Rule::All(&["write:settings"]);
}

/// `GET /me`.
pub async fn me(
    ctx: Ctx<MeController>,
    State(state): State<AppState>,
) -> Result<Json<Me>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let prefs = ctx.account.preferences.clone();
    Ok(Json(me_payload(&mut conn, ctx, &prefs).await?))
}

/// `PATCH /me`: every preference the web settings edit. Hash preferences
/// pass through whole and the cast trims them, except `extensions`: each
/// device changes it one id at a time through `extension_approvals`
/// (`{ id: approval }` sets one, `{ id: null }` removes it), so two devices
/// changing different extensions at once both keep their change. An app sends
/// the saved views it changed in `saved_view_changes`
/// ([`preferences::change_views`]). It sends the whole map too, for a server
/// from before that, and that is ignored here; without it, a map that would
/// lose a view is refused.
pub async fn update_me(
    ctx: Ctx<MeController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Me>, ApiError> {
    let account = ctx.account.id;
    let raw = onboarding::preference_params(&params);
    let mut tx = state.pool.begin().await?;
    let before = onboarding::load(&mut tx, account, ctx.user.id).await?;
    let mut after = before.clone();
    let views = params.get("saved_view_changes").and_then(Value::as_object);
    for (key, shape) in preferences::shapes() {
        if key == "extensions" || (key == "saved_views" && views.is_some()) {
            continue;
        }
        let Some(value) = raw.get(key) else { continue };
        let permitted = match shape {
            Shape::Scalar => onboarding::scalar(value),
            Shape::List => value
                .as_array()
                .is_some_and(|items| items.iter().all(onboarding::scalar)),
            Shape::Hash => value.is_object(),
        };
        if permitted {
            if key == "saved_views"
                && preferences::loses_views(&preferences::get(&before.preferences, key), value)
            {
                return Err(ApiError::unprocessable(
                    "Your saved views changed on another device, so this was not saved. Update Aquamarine here to delete a view.",
                ));
            }
            preferences::write(&mut after.preferences, key, value.clone());
        }
    }
    if let Some(changes) = views {
        let stored = preferences::get(&after.preferences, "saved_views");
        let changed = preferences::change_views(stored, changes);
        preferences::write(&mut after.preferences, "saved_views", changed);
    }
    if let Some(Value::Object(approvals)) = params.get("extension_approvals") {
        let mut map = match preferences::get(&after.preferences, "extensions") {
            Value::Object(map) => map,
            _ => serde_json::Map::new(),
        };
        for (id, approval) in approvals {
            match approval {
                Value::Object(_) => {
                    map.insert(id.clone(), approval.clone());
                }
                Value::Null => {
                    map.remove(id);
                }
                _ => {}
            }
        }
        preferences::write(&mut after.preferences, "extensions", Value::Object(map));
    }
    if let Some(consent) = params.get("diagnostics_consent") {
        set_diagnostics_consent(&mut tx, &ctx, consent).await?;
    }
    let mut changes = Changes::new(account);
    onboarding::save(&mut tx, &mut changes, account, &before, &after, true).await?;
    let events = changes.save(&mut tx).await?;
    ai::member_questions::switched(&mut tx, account, ctx.user.id, &after.preferences).await?;
    let body = me_payload(&mut tx, ctx, &after.preferences).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(body))
}

/// Stores the person's answer to the crash report question with the time
/// and the wording version. Only the app's own session may answer: a token
/// with `write:settings` must not turn reports on for its owner.
async fn set_diagnostics_consent(
    conn: &mut PgConnection,
    ctx: &Ctx<MeController>,
    consent: &Value,
) -> Result<(), ApiError> {
    if !ctx.session.app() {
        return Err(ApiError::forbidden(
            "only the app itself can change whether crash reports are sent",
        ));
    }
    let Some(consent @ ("granted" | "declined")) = consent.as_str() else {
        return Err(crate::params::invalid(&[
            "Diagnostics consent must be granted or declined".to_string(),
        ]));
    };
    sqlx::query(
        "UPDATE users SET diagnostics_consent = $2, diagnostics_consent_at = $3, \
         diagnostics_consent_version = $4 WHERE id = $1",
    )
    .bind(ctx.user.id)
    .bind(consent)
    .bind(crate::time::now())
    .bind(DIAGNOSTICS_CONSENT_VERSION)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// `MeController#payload`, with the account's preferences as saved.
async fn me_payload(
    conn: &mut PgConnection,
    ctx: Ctx<MeController>,
    prefs: &Value,
) -> Result<Me, ApiError> {
    let accounts = sqlx::query(
        "SELECT a.id, a.name, a.onboarded_at IS NOT NULL AS onboarded, \
         a.onboarded_at IS NOT NULL AND coalesce(m.setup->'done' = 'false'::jsonb, false) AS setup_pending \
         FROM accounts a JOIN memberships m ON m.account_id = a.id \
         WHERE m.user_id = $1 ORDER BY m.created_at, a.id",
    )
    .bind(ctx.user.id)
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(|row| {
        Ok(AccountRef {
            id: row.try_get::<uuid::Uuid, _>("id")?.to_string(),
            name: row.try_get("name")?,
            onboarded: row.try_get("onboarded")?,
            setup_pending: row.try_get("setup_pending")?,
        })
    })
    .collect::<Result<Vec<_>, sqlx::Error>>()?;
    let invitations = accounts::pending_invitations(&mut *conn, &ctx.email_address, ctx.user.id)
        .await?
        .into_iter()
        .map(|(id, account_name)| PendingInvitation {
            id: id.to_string(),
            account_name,
        })
        .collect();
    let cursor: Option<i64> =
        sqlx::query_scalar("SELECT max(id) FROM changes WHERE account_id = $1")
            .bind(ctx.account.id)
            .fetch_one(&mut *conn)
            .await?;
    // Gray is the default, so only the tags given a colour are listed.
    let mut tag_colors = Map::new();
    if ctx.session.allows("read:tags") {
        let rows =
            sqlx::query("SELECT name, color FROM tags WHERE account_id = $1 AND color <> 'gray'")
                .bind(ctx.account.id)
                .fetch_all(&mut *conn)
                .await?;
        for row in rows {
            tag_colors.insert(row.try_get("name")?, Value::String(row.try_get("color")?));
        }
    }
    let diagnostics_consent: Option<String> =
        sqlx::query_scalar("SELECT diagnostics_consent FROM users WHERE id = $1")
            .bind(ctx.user.id)
            .fetch_one(&mut *conn)
            .await?;
    let operator = ctx.session.app() && crate::auth::operator(&ctx.email_address);
    let role = role(conn, ctx.user.id, ctx.account.id)
        .await?
        .and_then(|r| usize::try_from(r).ok())
        .and_then(|r| ROLES.get(r))
        .unwrap_or(&"member");
    let setup_pending: bool = sqlx::query_scalar(
        "SELECT coalesce(setup->'done' = 'false'::jsonb, false) FROM memberships \
         WHERE user_id = $1 AND account_id = $2",
    )
    .bind(ctx.user.id)
    .bind(ctx.account.id)
    .fetch_optional(&mut *conn)
    .await?
    .unwrap_or(false);
    let questions_pending: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = $1 AND m.account_id = $2 \
         AND m.setup ? 'owed' AND m.created_at <= \
         (SELECT min(p.created_at) FROM ai_providers p WHERE p.user_id = $1) \
         AND NOT EXISTS (SELECT 1 FROM memberships o WHERE o.user_id = $1 AND o.setup ? 'asked'))",
    )
    .bind(ctx.user.id)
    .bind(ctx.account.id)
    .fetch_one(&mut *conn)
    .await?;
    let others: Vec<OtherMember> = sqlx::query_as::<_, (uuid::Uuid, String)>(
        "SELECT u.id, u.name FROM memberships m JOIN users u ON u.id = m.user_id \
         WHERE m.account_id = $1 AND m.user_id <> $2 ORDER BY m.created_at, u.id",
    )
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .map(|(id, name)| OtherMember {
        user_id: id.to_string(),
        name,
    })
    .collect();
    let agents = sqlx::query_as::<_, (uuid::Uuid, String)>(
        "SELECT id, name FROM users WHERE account_id = $1 AND is_agent ORDER BY created_at, id",
    )
    .bind(ctx.account.id)
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .map(|(id, name)| OtherMember {
        user_id: id.to_string(),
        name,
    })
    .collect();
    let channels =
        !others.is_empty() || channels::in_use(conn, ctx.account.id, ctx.user.id).await?;
    Ok(Me {
        user: User {
            id: ctx.user.id.to_string(),
            name: ctx.user.name,
            email_address: ctx.email_address,
            ai_enabled: ctx.user.ai_enabled,
            diagnostics_consent,
            operator,
        },
        account: Account {
            id: ctx.account.id.to_string(),
            name: ctx.account.name,
            onboarded: ctx.account.onboarded_at.is_some(),
            role: role.to_string(),
            setup_pending: ctx.account.onboarded_at.is_some() && setup_pending,
            questions_pending,
            preferences: preferences::all(prefs),
            others,
            agents,
            channels,
        },
        accounts,
        invitations,
        cursor: cursor.unwrap_or(0),
        tag_colors,
    })
}
