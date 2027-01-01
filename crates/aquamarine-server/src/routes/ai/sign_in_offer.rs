//! `offer_sign_in`: a button under the reply that signs the member in to a
//! service they added and are signed out of, whose tools the run lacks. The
//! button sends `POST /ai/servers/:id/sign_in`. The question can then run
//! again once, as `after_sign_in` of `POST /ai/runs`.
use axum::http::StatusCode;
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::runs::RunStatus;
use super::servers;
use crate::{ApiError, params};

pub(super) const OFFER_SIGN_IN: &str = "offer_sign_in";
pub(super) const BLOCK: &str = "sign_in";
/// In a run's context: the run whose question it asks again.
const ASKS_AGAIN: &str = "asks_again";
/// In a run's context: the service signed in to since the run before it.
const SIGNED_IN: &str = "signed_in";

/// An added service that is signed out.
pub(super) struct Offer {
    id: Uuid,
    name: String,
    service: Option<String>,
}

impl Offer {
    fn of(server: &servers::Stored) -> Self {
        Self {
            id: server.id,
            name: server.name().to_string(),
            service: server.service().map(|s| s.key.to_string()),
        }
    }

    fn block(&self) -> Value {
        json!({ "type": BLOCK, "id": self.id, "name": self.name, "service": self.service })
    }
}

/// The services of `user` that a sign-in would give a run the tools of.
pub(super) async fn offers(conn: &mut PgConnection, user: Uuid) -> Result<Vec<Offer>, ApiError> {
    Ok(servers::of_user(conn, user)
        .await?
        .iter()
        .filter(|s| s.enabled && !s.authorized() && !params::blank(s.name()))
        .map(Offer::of)
        .collect())
}

pub(super) fn definition(offers: &[Offer]) -> Value {
    let mut names: Vec<&str> = Vec::new();
    for offer in offers {
        if !names.contains(&offer.name.as_str()) {
            names.push(&offer.name);
        }
    }
    json!({
        "name": OFFER_SIGN_IN,
        "description": "Show a button that signs the user in to one of their services that is signed out. You have no tools for these services until then. Use it only when the request needs that service.",
        "input_schema": {
            "type": "object",
            "properties": {
                "service": { "type": "string", "enum": names, "description": "The service to sign in to" },
            },
            "required": ["service"],
        },
    })
}

/// A call as a block, and what the model is told.
pub(super) fn block(input: &Value, offers: &[Offer]) -> (Option<Value>, String) {
    let named = input["service"].as_str().unwrap_or_default().trim();
    let Some(offer) = offers.iter().find(|o| o.name == named) else {
        return (
            None,
            "Nothing is shown. No signed-out service has that name.".into(),
        );
    };
    (
        Some(offer.block()),
        format!(
            "Shown under your reply as a \"Sign in\" button. Say in one sentence that {} is signed out, \
             and answer what you can without it.",
            offer.name
        ),
    )
}

/// The block for a server whose call `told` that its sign-in has ended.
pub(super) fn ended(server: &servers::Stored, told: &str) -> Option<Value> {
    server.signed_out(told).then(|| Offer::of(server).block())
}

/// Marks the offers of a run that called a service's tool that may have
/// changed something there: its question must not run again by itself.
pub(super) fn acted(shown: &mut [Value]) {
    for block in shown.iter_mut().filter(|b| b["type"] == json!(BLOCK)) {
        block["acted"] = json!(true);
    }
}

/// A run whose question may run again now that its service is signed in to.
pub(super) struct Again {
    run: Uuid,
    service: String,
}

impl Again {
    pub(super) fn mark(self, context: &mut Map<String, Value>) {
        context.insert(ASKS_AGAIN.into(), json!(self.run));
        context.insert(SIGNED_IN.into(), json!(self.service));
    }
}

/// Refuses to ask again (`after_sign_in`) a run that offered no sign-in,
/// whose service is still signed out, that made or proposed a change, or that
/// was asked again already.
pub(super) async fn may_ask_again(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    conversation: Option<Uuid>,
    run: Option<&Value>,
) -> Result<Option<Again>, ApiError> {
    let Some(run) = run.filter(|id| params::present(id)) else {
        return Ok(None);
    };
    let run = Uuid::parse_str(&params::to_s(run)).map_err(|_| ApiError::not_found())?;
    // Requests for one run wait for each other here, so the second sees the
    // run that the first one made.
    let row: Option<(RunStatus, Value, bool)> = sqlx::query_as(
        "SELECT status, blocks, context @> '{\"capture\": true}' FROM ai_runs \
         WHERE id = $1 AND account_id = $2 AND user_id = $3 AND workflow_id IS NULL \
         AND conversation_id = $4 FOR UPDATE",
    )
    .bind(run)
    .bind(account)
    .bind(user)
    .bind(conversation)
    .fetch_optional(&mut *conn)
    .await?;
    let (status, blocks, capture) = row.ok_or_else(ApiError::not_found)?;
    let (changed, asked): (bool, bool) = sqlx::query_as(
        "SELECT EXISTS (SELECT 1 FROM ai_actions WHERE ai_run_id = $1), \
         EXISTS (SELECT 1 FROM ai_runs WHERE user_id = $2 AND conversation_id = $3 \
           AND context ->> 'asks_again' = $1::text)",
    )
    .bind(run)
    .bind(user)
    .bind(conversation)
    .fetch_one(&mut *conn)
    .await?;
    let refused = |why: &str| Err(ApiError::new(StatusCode::CONFLICT, why));
    let offered = blocks
        .as_array()
        .and_then(|blocks| blocks.iter().find(|b| b["type"] == json!(BLOCK)));
    let Some(offered) = offered.filter(|_| status == RunStatus::Done && !capture) else {
        return refused("Only an answer that offered a sign-in can be asked again.");
    };
    if changed || offered["acted"] == json!(true) {
        return refused("This run already made changes, so it can't run again by itself.");
    }
    if asked {
        return refused("This question already ran again.");
    }
    let server = servers::of_user(conn, user)
        .await?
        .into_iter()
        .find(|s| offered["id"] == json!(s.id));
    match server {
        Some(server) if server.enabled && server.authorized() => Ok(Some(Again {
            run,
            service: server.name().to_string(),
        })),
        _ => refused("The service is still signed out."),
    }
}

/// What a run's first message says of the sign-in before it.
pub(super) fn signed_in_line(context: &Map<String, Value>) -> String {
    context
        .get(SIGNED_IN)
        .and_then(Value::as_str)
        .map_or_else(String::new, |name| {
            format!("\n\nThe user has signed in to {name} since the last answer, so its tools can be used now.")
        })
}

/// Keeps the sign-in on a run that tries `first` again, whose message would
/// not tell of it otherwise.
pub(super) async fn carry(
    conn: &mut PgConnection,
    first: Uuid,
    context: &mut Map<String, Value>,
) -> Result<(), ApiError> {
    let name: Option<String> =
        sqlx::query_scalar("SELECT context ->> 'signed_in' FROM ai_runs WHERE id = $1")
            .bind(first)
            .fetch_optional(&mut *conn)
            .await?
            .flatten();
    if let Some(name) = name {
        context.insert(SIGNED_IN.into(), json!(name));
    }
    Ok(())
}
