//! A browser task's results in the workspace: the pages it read, and the one
//! change that adds its cards to a canvas once the member accepts it. The
//! cards themselves are `aquamarine_core::browser_task::results`.
use aquamarine_core::browser_task::results::Read;
pub(in crate::routes::ai) use aquamarine_core::browser_task::results::{place, plain};
use aquamarine_core::browser_task::task::Task;
use chrono::NaiveDateTime;
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::super::agent;
use super::super::toolbox::workspace_tool;
use crate::ApiError;
use crate::routes::sealed;

/// The change a task proposes. No model is offered it.
pub(in crate::routes::ai) const TOOL: &str = "notes_add_results";
pub(in crate::routes::ai) const DESCRIPTION: &str = "Add a browser task's results to the canvas `id`, or to a new canvas named `title`, as text cards in a group named `title`.";

pub(in crate::routes::ai) fn input_schema() -> Value {
    json!({
        "id": { "type": "string", "description": "The canvas's id" },
        "title": { "type": "string" },
        "cards": { "type": "array", "items": { "type": "string" }, "description": "Markdown, one per card" },
    })
}
pub(super) async fn reads(conn: &mut PgConnection, run: Uuid) -> Result<Vec<Read>, sqlx::Error> {
    let rows: Vec<(String, String, NaiveDateTime)> = sqlx::query_as(
        "SELECT url, text, read_at FROM browser_task_reads WHERE run_id = $1 ORDER BY id DESC",
    )
    .bind(run)
    .fetch_all(conn)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(url, text, at)| Read::new(url, &text, at))
        .collect())
}

/// Proposes the task's cards as one change. Answers whether they were kept:
/// not in a workspace whose notes have been encrypted since the task began.
pub(super) async fn propose(
    conn: &mut PgConnection,
    task: &Task,
    now: NaiveDateTime,
) -> Result<bool, ApiError> {
    let cards: Vec<&Value> = task
        .state
        .findings
        .iter()
        .map(|card| &card["text"])
        .collect();
    if cards.is_empty() {
        return Ok(true);
    }
    if sealed::current_version(conn, task.account, "pages")
        .await?
        .is_some()
    {
        return Ok(false);
    }
    // A canvas deleted since the task began is not brought back.
    let canvas: Option<(Uuid, String)> = sqlx::query_as(
        "SELECT id, title FROM pages WHERE account_id = $1 AND id = $2 AND kind = 'canvas' \
         AND archived_at IS NULL",
    )
    .bind(task.account)
    .bind(task.state.canvas_id)
    .fetch_optional(&mut *conn)
    .await?;
    let count = match cards.len() {
        1 => "1 result".to_string(),
        n => format!("{n} results"),
    };
    let mut args = json!({ "title": task.state.title, "cards": cards });
    let summary = match canvas {
        Some((id, title)) => {
            args["id"] = json!(id.to_string());
            format!("Add {count} to “{title}”")
        }
        None => format!("Add {count} to a new canvas “{}”", task.state.title),
    };
    let Some(tool) = workspace_tool(conn, task.account, TOOL, false, true).await? else {
        return Err(super::super::internal("the results tool is missing"));
    };
    let mut args = args.as_object().cloned().unwrap_or_default();
    if agent::link_step_images(conn, task.run, task.account, &tool, &mut args)
        .await?
        .is_some()
    {
        return Ok(false);
    }
    agent::propose(
        conn,
        (task.run, task.user, task.account),
        &tool,
        Value::Object(args),
        &summary,
        now,
        None,
    )
    .await?;
    Ok(true)
}
