//! `suggest_browser_task`: the assistant proposes a browser task as a card
//! under its reply. Nothing starts here: the card's button sends
//! `POST /browser/tasks`, whose checks this shares.
use aquamarine_core::untrusted;
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::protocol;
use super::task::{MAX_SITES, TITLE_CHARS, cut};
use super::{REQUEST_CHARS, listed_site, request_text, setup};
use crate::{ApiError, site};

pub(in crate::routes::ai) const SUGGEST_BROWSER_TASK: &str = "suggest_browser_task";
pub(in crate::routes::ai) const BLOCK: &str = "browser_task";

/// The context key of an ask from an app that runs a task itself where notes
/// are encrypted.
pub(in crate::routes::ai) const RUNS_IN_APP: &str = "runs_browser_tasks";

/// Whether the member could start a task in this workspace now, from an app
/// that `runs_in_app` where notes are encrypted.
pub(in crate::routes::ai) async fn can_start(
    conn: &mut PgConnection,
    user: Uuid,
    account: Uuid,
    runs_in_app: bool,
) -> Result<bool, ApiError> {
    Ok(setup(conn, user, account, runs_in_app).await?.is_ok())
}

pub(in crate::routes::ai) fn definition() -> Value {
    json!({
        "name": SUGGEST_BROWSER_TASK,
        "description": "Offer to carry out a task on websites in tabs of the user's own browser, as a card under your reply. This call starts nothing: the user starts the task from the card. Use it only when the answer needs pages opened, filled in or compared in a browser, which your other tools can't do.",
        "input_schema": {
            "type": "object",
            "properties": {
                "title": { "type": "string", "maxLength": TITLE_CHARS, "description": "A name for the task in 2 to 5 words" },
                "task": { "type": "string", "maxLength": REQUEST_CHARS, "description": "The whole request, as the user would write it. Whoever carries it out sees nothing else of this conversation. Leave out private details that the task does not need." },
                "sites": {
                    "type": "array",
                    "maxItems": MAX_SITES,
                    "items": { "type": "string" },
                    "description": "Addresses to start from, when the user named the sites. Leave it out otherwise: more sites are proposed before the start.",
                },
            },
            "required": ["title", "task"],
        },
    })
}

/// A call as a block, and what the model is told.
pub(in crate::routes::ai) fn block(input: &Value) -> (Option<Value>, String) {
    let words = |key: &str| untrusted::clean(input[key].as_str().unwrap_or_default());
    let task = match request_text(&words("task")) {
        Ok(task) => task,
        Err(why) => return (None, format!("Nothing is shown. {why}.")),
    };
    let title = words("title");
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    let title = cut(&protocol::hide_cards(&title), TITLE_CHARS);
    if title.is_empty() {
        return (None, "Nothing is shown. The title was empty.".into());
    }
    let own = protocol::address(&site::origin()).map(|url| protocol::authority(&url));
    let mut sites: Vec<String> = Vec::new();
    for listed in input["sites"].as_array().into_iter().flatten() {
        let Some(url) = listed.as_str().and_then(listed_site) else {
            continue;
        };
        let address = url.to_string();
        if own.as_ref() != Some(&protocol::authority(&url))
            && !protocol::has_card(&address)
            && !sites.contains(&address)
        {
            sites.push(address);
        }
    }
    sites.truncate(MAX_SITES);
    (
        Some(json!({ "type": BLOCK, "title": title, "prompt": task, "sites": sites })),
        "Shown as a card under your reply. Nothing has started: the user starts it from the card. \
         Do not say that it runs, and do not repeat it in your reply."
            .into(),
    )
}
