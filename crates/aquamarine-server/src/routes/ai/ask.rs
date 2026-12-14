//! `POST /ask` (`Api::V1::AsksController` and `NoteQuery`): answers a
//! question from the workspace's notes with the asking member's own model,
//! the one picked under Settings > Search answers or else their chosen one.
//! Notes are picked by a plain full-text search.
use std::time::Duration;

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

use super::providers::{self, Stored, text_reply};
use super::{internal, require_ai_enabled};
use crate::auth::{Controller, Ctx, Rule};
use crate::params::{self, Params};
use crate::routes::pages::canvas;
use crate::{ApiError, AppState, preferences};

pub struct AsksController;

impl Controller for AsksController {
    const PATH: &'static str = "asks";
    const READ: Rule = Rule::All(&["read:notes"]);
    const WRITE: Rule = Rule::All(&["read:notes"]);
}

pub fn router() -> Router<AppState> {
    Router::new().route("/ask", post(create))
}

const NOTE_LIMIT: i64 = 8;
const NOTE_CHARS: usize = 6_000;
const MAX_TOKENS: u32 = 8_192;
const RATE: u32 = 20;
const RATE_WINDOW: Duration = Duration::from_secs(60);
const NO_MODEL: &str = "Set up a model to get answers.";
const SYSTEM: &str = "You answer questions about a person's own notes. Use only the notes given.
Name the notes you drew on with their titles in square brackets, like [Reading list].
If the notes do not cover the question, say so in one sentence.
Keep answers short and plain.
";

#[derive(FromRow)]
struct Note {
    id: Uuid,
    title: Option<String>,
    icon: Option<String>,
    body: Option<String>,
}

impl Note {
    fn source(&self) -> Value {
        json!({ "id": self.id.to_string(), "title": self.title, "icon": self.icon })
    }

    fn display_title(&self) -> &str {
        self.title
            .as_deref()
            .filter(|t| !params::blank(t))
            .unwrap_or("Untitled")
    }
}

fn failed(message: &str, notes: &[Note]) -> Response {
    let sources: Vec<Value> = notes.iter().map(Note::source).collect();
    (
        StatusCode::UNPROCESSABLE_ENTITY,
        Json(json!({ "error": message, "sources": sources })),
    )
        .into_response()
}

async fn create(
    ctx: Ctx<AsksController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Response, ApiError> {
    require_ai_enabled(&ctx.user)?;
    let mut conn = state.pool.acquire().await?;
    let Some(provider) = answering(&mut conn, &ctx).await? else {
        return Err(ApiError::forbidden(NO_MODEL));
    };
    #[derive(Deserialize, Default)]
    #[serde(default)]
    struct Sent {
        #[serde(deserialize_with = "super::stripped")]
        question: String,
    }
    let question = params.parse::<Sent>()?.question;
    if question.is_empty() {
        return Ok(failed("Ask something first.", &[]));
    }
    // Each question spends the member's own model key.
    if state
        .rate_limits
        .exceeded_for("ai/ask", None, Some(ctx.user.id), RATE, RATE_WINDOW)
    {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many questions. Try again in a minute.",
        ));
    }
    let notes = pick(&mut conn, ctx.account.id, &question).await?;
    drop(conn);
    if notes.is_empty() {
        return Ok(failed("Nothing in your notes matched.", &[]));
    }
    let user = prompt(&question, &notes);
    let asked =
        tokio::task::spawn_blocking(move || text_reply(&provider, SYSTEM, &user, MAX_TOKENS))
            .await
            .map_err(|_| internal("the Ask request panicked"))?;
    Ok(match asked {
        Ok(text) => Json(json!({
            "answer": text,
            "sources": notes.iter().map(Note::source).collect::<Vec<_>>(),
        }))
        .into_response(),
        Err(message) => failed(&message, &notes),
    })
}

/// The member's model that answers: the one their `ask_model` preference
/// names, or else their chosen one.
pub(crate) async fn answering<C: Controller>(
    conn: &mut PgConnection,
    ctx: &Ctx<C>,
) -> Result<Option<Stored>, ApiError> {
    let picked = preferences::text(&preferences::get(&ctx.account.preferences, "ask_model"));
    providers::own_or_chosen(conn, ctx.user.id, &picked).await
}

/// `pick`: the active notes that match the question, best first. A canvas
/// is read, matched and quoted by its cards' text, not its JSON.
async fn pick(
    conn: &mut PgConnection,
    account: Uuid,
    question: &str,
) -> Result<Vec<Note>, sqlx::Error> {
    let text = canvas::SEARCHED_BODY;
    let vector = format!("to_tsvector('english', title || ' ' || {text})");
    sqlx::query_as(&format!(
        "SELECT id, title, icon, {text} AS body FROM pages \
         WHERE account_id = $1 AND archived_at IS NULL AND kind IN ('page', 'canvas') \
         AND {vector} @@ plainto_tsquery('english', $2) \
         ORDER BY ts_rank({vector}, plainto_tsquery('english', $2)) DESC LIMIT $3"
    ))
    .bind(account)
    .bind(question)
    .bind(NOTE_LIMIT)
    .fetch_all(&mut *conn)
    .await
}

fn prompt(question: &str, notes: &[Note]) -> String {
    let notes: Vec<String> = notes
        .iter()
        .map(|note| {
            let body: String = note
                .body
                .as_deref()
                .unwrap_or("")
                .chars()
                .take(NOTE_CHARS)
                .collect();
            format!(
                "<note title=\"{}\">\n{body}\n</note>",
                note.display_title().replace('"', "'")
            )
        })
        .collect();
    format!("{}\n\nQuestion: {question}", notes.join("\n\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_prompt_quotes_each_note_by_title() {
        let note = |title: Option<&str>, body: &str| Note {
            id: Uuid::nil(),
            title: title.map(str::to_string),
            icon: None,
            body: Some(body.into()),
        };
        let notes = [
            note(Some("Say \"hi\""), "one"),
            note(Some(" "), &"x".repeat(6_001)),
        ];
        assert_eq!(
            prompt("why?", &notes),
            format!(
                "<note title=\"Say 'hi'\">\none\n</note>\n\n<note title=\"Untitled\">\n{}\n</note>\n\nQuestion: why?",
                "x".repeat(6_000)
            )
        );
    }
}
