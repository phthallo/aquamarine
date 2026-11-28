//! The routes ported so far; docs/server-routes.md lists the rest.
use aquamarine_core::api::AccountRef;
use aquamarine_core::api::workspace::{Account, Me, PendingInvitation, User};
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

pub mod accounts;
pub mod ai;
pub mod calendar;
pub mod captures;
pub mod community;
pub mod connections;
pub mod docs;
pub mod export;
pub mod extension_encryptions;
pub mod extension_files;
pub mod extension_records;
pub mod extensions;
pub mod focus;
pub mod home;
pub mod integrations;
pub mod keys;
pub mod members;
pub mod notifications;
pub mod onboarding;
pub mod page_ai_comments;
pub mod pages;
pub mod projects;
pub mod published;
pub mod publishing_domains;
mod records;
pub mod routines;
pub(crate) mod sealed;
pub mod sessions;
pub mod settings_ask;
pub mod settings_devices;
pub mod settings_passkeys;
pub mod settings_tags;
pub mod settings_webhooks;
pub mod sign_in;
pub mod site_assets;
pub mod suggestion_decisions;
pub mod tasks;
pub mod views;
pub mod web_app;

/// Rails' `/up`: the process answers.
pub async fn health() -> StatusCode {
    StatusCode::OK
}

pub async fn not_found() -> ApiError {
    ApiError::not_found()
}

/// `Membership#manager?`: an admin or the owner.
pub(crate) async fn is_manager<C>(conn: &mut PgConnection, ctx: &Ctx<C>) -> Result<bool, ApiError> {
    let role: Option<i32> =
        sqlx::query_scalar("SELECT role FROM memberships WHERE user_id = $1 AND account_id = $2")
            .bind(ctx.user.id)
            .bind(ctx.account.id)
            .fetch_optional(&mut *conn)
            .await?;
    Ok(matches!(role, Some(1 | 2)))
}

/// `BaseController#require_manager`, for workspace-wide settings.
pub(crate) async fn require_manager<C>(
    conn: &mut PgConnection,
    ctx: &Ctx<C>,
) -> Result<(), ApiError> {
    if is_manager(conn, ctx).await? {
        Ok(())
    } else {
        Err(ApiError::forbidden("Only workspace admins can do that."))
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
/// pass through whole and the cast trims them.
pub async fn update_me(
    ctx: Ctx<MeController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Me>, ApiError> {
    let account = ctx.account.id;
    let mut raw = onboarding::preference_params(&params);
    let mut tx = state.pool.begin().await?;
    // Custom CSS styles every member's app, so only an admin sets it.
    let manager = is_manager(&mut tx, &ctx).await?;
    if !manager {
        raw.remove("custom_css");
        raw.remove("custom_css_in_extensions");
    }
    let before = onboarding::load(&mut tx, account).await?;
    // A saved theme carries custom CSS that applying it would set, so one a
    // member saves keeps the CSS already stored under its name, or none.
    if let (false, Some(Value::Object(themes))) = (manager, raw.get_mut("themes")) {
        let kept = preferences::get(&before.preferences, "themes");
        for (name, theme) in themes.iter_mut() {
            if let Some(theme) = theme.as_object_mut() {
                let css = kept.get(name).and_then(|t| t.get("css")).cloned();
                theme.insert(
                    "css".into(),
                    css.unwrap_or_else(|| Value::String(String::new())),
                );
            }
        }
    }
    let mut after = before.clone();
    for (key, shape) in preferences::shapes() {
        let Some(value) = raw.get(key) else { continue };
        let permitted = match shape {
            Shape::Scalar => onboarding::scalar(value),
            Shape::List => value
                .as_array()
                .is_some_and(|items| items.iter().all(onboarding::scalar)),
            Shape::Hash => value.is_object(),
        };
        if permitted {
            preferences::write(&mut after.preferences, key, value.clone());
        }
    }
    let mut changes = Changes::new(account);
    onboarding::save(&mut tx, &mut changes, account, &before, &after, true).await?;
    let events = changes.save(&mut tx).await?;
    let body = me_payload(&mut tx, ctx, &after.preferences).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(body))
}

/// `MeController#payload`, with the account's preferences as saved.
async fn me_payload(
    conn: &mut PgConnection,
    ctx: Ctx<MeController>,
    prefs: &Value,
) -> Result<Me, ApiError> {
    let accounts = sqlx::query(
        "SELECT a.id, a.name FROM accounts a JOIN memberships m ON m.account_id = a.id \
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
        })
    })
    .collect::<Result<Vec<_>, sqlx::Error>>()?;
    let invitations = sqlx::query(
        "SELECT i.id, a.name FROM invitations i JOIN accounts a ON a.id = i.account_id \
         WHERE i.accepted_at IS NULL AND i.email_address = $1 AND NOT EXISTS \
         (SELECT 1 FROM memberships m WHERE m.account_id = i.account_id AND m.user_id = $2) \
         ORDER BY i.created_at, i.id",
    )
    .bind(&ctx.email_address)
    .bind(ctx.user.id)
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(|row| {
        Ok(PendingInvitation {
            id: row.try_get::<uuid::Uuid, _>("id")?.to_string(),
            account_name: row.try_get("name")?,
        })
    })
    .collect::<Result<Vec<_>, sqlx::Error>>()?;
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
    Ok(Me {
        user: User {
            id: ctx.user.id.to_string(),
            name: ctx.user.name,
            email_address: ctx.email_address,
            ai_enabled: ctx.user.ai_enabled,
        },
        account: Account {
            id: ctx.account.id.to_string(),
            name: ctx.account.name,
            onboarded: ctx.account.onboarded_at.is_some(),
            preferences: preferences::all(prefs),
        },
        accounts,
        invitations,
        cursor: cursor.unwrap_or(0),
        tag_colors,
    })
}
