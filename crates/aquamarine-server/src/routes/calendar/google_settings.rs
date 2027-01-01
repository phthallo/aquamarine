//! The parts of `/settings/connections/google_calendar` that sending events
//! to Google needs: the calendars to pick from, and the events made before
//! sending was turned on. For admins only.
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::auth::Ctx;
use crate::integrations::google::events::{self, Earlier};
use crate::integrations::{Connection, Error};
use crate::routes::connections::ConnectionsController;
use crate::routes::require_manager;
use crate::{ApiError, AppState};

type SettingsCtx = Ctx<ConnectionsController>;

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route("/settings/connections/{provider}/calendars", get(calendars))
        .route(
            "/settings/connections/{provider}/events",
            get(earlier).post(send_earlier),
        )
}

/// The workspace's Google Calendar connection, or 404.
async fn connection(
    ctx: &SettingsCtx,
    state: &AppState,
    provider: &str,
) -> Result<Connection, ApiError> {
    require_manager(&mut *state.pool.acquire().await?, ctx).await?;
    let id: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM connections WHERE account_id = $1 AND provider = $2 \
         AND provider = 'google_calendar'",
    )
    .bind(ctx.account.id)
    .bind(provider)
    .fetch_optional(&state.pool)
    .await?;
    let id = id.ok_or_else(ApiError::not_found)?;
    Connection::load(&state.pool, id)
        .await?
        .ok_or_else(ApiError::not_found)
}

/// `GET /settings/connections/google_calendar/calendars`: the calendars of
/// the Google account, whose `id` is a value of the `calendar_id` setting.
/// None are listed, and `sign_in_again` is true, when the connection was
/// made before Aquamarine asked for permission to list them.
async fn calendars(
    ctx: SettingsCtx,
    State(state): State<AppState>,
    Path(provider): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let connection = connection(&ctx, &state, &provider).await?;
    let found = events::calendars(&state.pool, connection)
        .await
        .map_err(|error| match error {
            Error::Provider(message) | Error::Wait(message, _) => {
                ApiError::new(StatusCode::BAD_GATEWAY, message)
            }
            Error::Database(error) => error.into(),
            Error::Api(error) => error,
        })?;
    let calendars: Vec<Value> = found
        .iter()
        .flatten()
        .map(|c| {
            json!({
                "id": c.id,
                "name": c.name,
                "primary": c.primary,
                "writable": c.writable,
            })
        })
        .collect();
    Ok(Json(json!({
        "calendars": calendars,
        "sign_in_again": found.is_none(),
    })))
}

fn counts(earlier: &Earlier) -> Value {
    json!({
        "ready": earlier.ready,
        "repeating": earlier.repeating,
        "encrypted": earlier.encrypted,
    })
}

/// `GET /settings/connections/google_calendar/events`: how many events made
/// in Aquamarine, that have not ended, are not in Google. `ready` ones can
/// be sent; repeating and encrypted ones cannot.
async fn earlier(
    ctx: SettingsCtx,
    State(state): State<AppState>,
    Path(provider): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let connection = connection(&ctx, &state, &provider).await?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(counts(
        &events::earlier(&mut conn, &connection).await?,
    )))
}

/// `POST /settings/connections/google_calendar/events`: sends the `ready`
/// ones and answers how many that was. Refused while `push_events` is off.
async fn send_earlier(
    ctx: SettingsCtx,
    State(state): State<AppState>,
    Path(provider): Path<String>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let connection = connection(&ctx, &state, &provider).await?;
    let sent = events::send_earlier(&state.pool, &connection)
        .await?
        .ok_or_else(|| {
            ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "Turn on sending calendar events to Google first.",
            )
        })?;
    Ok((StatusCode::ACCEPTED, Json(counts(&sent))))
}
