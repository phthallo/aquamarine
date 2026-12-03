//! `POST /ask` (`Api::V1::AsksController` and `NoteQuery`): answers a
//! question from the workspace's notes with the model and key chosen in
//! Settings > Models and tools. Notes are picked by a plain full-text search.
use std::time::Duration;

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::{answer, http_config, internal};
use crate::auth::{Controller, Ctx, Rule};
use crate::params::{self, Params};
use crate::{ApiError, AppState, encryption, outbound, preferences};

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
const MAX_TOKENS: i64 = 8_192;
const TIMEOUT: Duration = Duration::from_secs(600);
const RATE: u32 = 20;
const RATE_WINDOW: Duration = Duration::from_secs(60);
const OPEN_TIMEOUT: Duration = Duration::from_secs(10);
const SYSTEM: &str = "You answer questions about a person's own notes. Use only the notes given.
Name the notes you drew on with their titles in square brackets, like [Reading list].
If the notes do not cover the question, say so in one sentence.
Keep answers short and plain.
";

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
    let mut conn = state.pool.acquire().await?;
    let stored: Option<String> =
        sqlx::query_scalar("SELECT ai_api_key FROM accounts WHERE id = $1")
            .bind(ctx.account.id)
            .fetch_one(&mut *conn)
            .await?;
    let key = stored.map(|s| encryption::decrypt(&s)).transpose()?;
    let enabled = preferences::get(&ctx.account.preferences, "ai_enabled") == Value::Bool(true);
    let Some(key) = key.filter(|k| enabled && !params::blank(k)) else {
        return Err(ApiError::forbidden("ask not set up"));
    };
    let question =
        params::strip(&params.get("question").map(params::to_s).unwrap_or_default()).to_string();
    if question.is_empty() {
        return Ok(failed("Ask something first.", &[]));
    }
    // Each question spends the workspace's model key.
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
        return Ok(failed(
            "No pages yet. Write some notes, then ask again.",
            &[],
        ));
    }
    let model = preferences::text(&preferences::get(&ctx.account.preferences, "ai_model"));
    let body = json!({
        "model": model,
        "max_tokens": MAX_TOKENS,
        "system": SYSTEM,
        "messages": [{ "role": "user", "content": prompt(&question, &notes) }],
    });
    let asked = tokio::task::spawn_blocking(move || ask(&key, &body))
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

/// `pick`: the active notes that match the question, best first, or else the
/// latest ones.
async fn pick(
    conn: &mut PgConnection,
    account: Uuid,
    question: &str,
) -> Result<Vec<Note>, sqlx::Error> {
    const VECTOR: &str = "to_tsvector('english', title || ' ' || body)";
    let base = "SELECT id, title, icon, body FROM pages \
                WHERE account_id = $1 AND archived_at IS NULL AND kind = 'page'";
    let mut rows = sqlx::query(&format!(
        "{base} AND {VECTOR} @@ plainto_tsquery('english', $2) \
         ORDER BY ts_rank({VECTOR}, plainto_tsquery('english', $2)) DESC LIMIT $3"
    ))
    .bind(account)
    .bind(question)
    .bind(NOTE_LIMIT)
    .fetch_all(&mut *conn)
    .await?;
    // Nothing matched: the latest few notes, fewer than a match sends, as
    // they are a guess.
    if rows.is_empty() {
        rows = sqlx::query(&format!("{base} ORDER BY updated_at DESC LIMIT $2"))
            .bind(account)
            .bind(NOTE_LIMIT / 2)
            .fetch_all(&mut *conn)
            .await?;
    }
    rows.iter()
        .map(|row| {
            Ok(Note {
                id: row.try_get("id")?,
                title: row.try_get("title")?,
                icon: row.try_get("icon")?,
                body: row.try_get("body")?,
            })
        })
        .collect()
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

/// The Anthropic SDK's request: the key in `x-api-key`, two retries on a
/// transport error, 408, 409, 429 or 5xx. Answers the text or the message
/// the user sees.
fn ask(key: &str, body: &Value) -> Result<String, String> {
    let base = std::env::var("ANTHROPIC_BASE_URL")
        .ok()
        .filter(|b| !params::blank(b))
        .unwrap_or_else(|| "https://api.anthropic.com".into());
    let url = format!("{}/v1/messages", base.trim_end_matches('/'));
    let unreachable = || "Could not reach the model. Try again in a moment.".to_string();
    let body = body.to_string();
    let mut attempt = 0;
    let (status, text) = loop {
        let agent =
            outbound::agent(&url, http_config(TIMEOUT, OPEN_TIMEOUT)).map_err(|_| unreachable())?;
        let got = answer(
            agent
                .post(&url)
                .header("Content-Type", "application/json")
                .header("Accept", "application/json")
                .header("anthropic-version", "2023-06-01")
                .header("x-api-key", key)
                .send(body.as_str()),
        );
        let retry = match &got {
            None => true,
            Some((status, _)) => matches!(*status, 408 | 409 | 429 | 500..),
        };
        if retry && attempt < 2 {
            attempt += 1;
            std::thread::sleep(Duration::from_millis(500 * attempt));
            continue;
        }
        break got.ok_or_else(unreachable)?;
    };
    match status {
        200..=299 => {}
        401 => {
            return Err(
                "The model key was rejected. Check it in Settings > Models and tools.".into(),
            );
        }
        status => return Err(format!("The model returned an error ({status}).")),
    }
    let message: Value = serde_json::from_str(&text).map_err(|_| unreachable())?;
    if message.get("stop_reason").and_then(Value::as_str) == Some("refusal") {
        return Err("The model declined to answer that.".into());
    }
    Ok(message
        .get("content")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
        .map(|b| b.get("text").map(params::to_s).unwrap_or_default())
        .collect::<Vec<_>>()
        .join("\n"))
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
