//! `POST /ask` (`Api::V1::AsksController` and `NoteQuery`): answers a
//! question from the workspace's notes with the asking member's own model,
//! the one picked under Settings > Search answers or else their chosen one.
//! Notes are picked by the word search the assistant uses.
use std::time::Duration;

use aquamarine_core::note_search::Query;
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
use super::workspace::found;
use super::{internal, require_ai_enabled};
use crate::auth::{Controller, Ctx, Rule};
use crate::params::{self, Params};
use crate::routes::pages::canvas;
use crate::routes::tasks::date_order;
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

const NOTE_LIMIT: usize = 8;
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
pub(super) struct Note {
    pub(super) id: Uuid,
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
    let turn = found::turn().await;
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
    drop((conn, turn));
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
pub(super) async fn pick(
    conn: &mut PgConnection,
    account: Uuid,
    question: &str,
) -> Result<Vec<Note>, sqlx::Error> {
    let clause = "archived_at IS NULL AND kind IN ('page', 'canvas')";
    answering_notes(conn, account, question, clause, (NOTE_LIMIT, NOTE_CHARS)).await
}

/// The first `limit` notes that `clause` allows and that share a word with
/// `question`, best first, each cut to the passages that match it best, at
/// most `chars` characters.
async fn answering_notes(
    conn: &mut PgConnection,
    account: Uuid,
    question: &str,
    clause: &str,
    (limit, chars): (usize, usize),
) -> Result<Vec<Note>, sqlx::Error> {
    let order = date_order(&preferences::of_account(conn, account).await?);
    let query = Query::question(question, order);
    let found = found::notes(conn, account, query, clause, limit).await?;
    let mut notes: Vec<Note> = sqlx::query_as(&format!(
        "SELECT id, title, icon, {} AS body FROM pages WHERE account_id = $1 AND id = ANY($2)",
        canvas::SEARCHED_BODY
    ))
    .bind(account)
    .bind(&found.ids)
    .fetch_all(&mut *conn)
    .await?;
    notes.sort_by_key(|note| found.ids.iter().position(|id| *id == note.id));
    for note in &mut notes {
        note.body = note.body.take().map(|body| found.excerpt(&body, chars));
    }
    Ok(notes)
}

/// Notes a search-first answer starts from, and how much of each.
pub(crate) const FOUND_LIMIT: i64 = 5;
pub(crate) const FOUND_CHARS: usize = 1_500;

/// A note a search-first answer starts from.
pub(crate) struct Found {
    pub id: Uuid,
    pub title: String,
    pub text: String,
}

/// `found`: up to [`FOUND_LIMIT`] notes that share a word with `question`,
/// best first, each cut to [`FOUND_CHARS`]: active, readable here, and not
/// a template, a draft or a folder. Any one word is enough, so a question
/// put another way still finds a note through the words they share.
pub(crate) async fn found(
    conn: &mut PgConnection,
    account: Uuid,
    question: &str,
) -> Result<Vec<Found>, sqlx::Error> {
    let clause = "archived_at IS NULL AND ciphertext IS NULL \
                  AND NOT template AND NOT draft AND kind IN ('page', 'canvas')";
    let cut = (FOUND_LIMIT as usize, FOUND_CHARS);
    let notes = answering_notes(conn, account, question, clause, cut).await?;
    Ok(notes
        .into_iter()
        .map(|note| Found {
            id: note.id,
            title: note.display_title().to_string(),
            text: note.body.unwrap_or_default(),
        })
        .collect())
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
