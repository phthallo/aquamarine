//! What the server keeps of text that a run got from a connected service,
//! and for how long. `catalog` lists the tools it covers.
use std::collections::HashSet;

use chrono::TimeDelta;
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use crate::routes::ai::agent::{NOT_SAVED, WAITING};
use crate::routes::ai::catalog;
use crate::routes::ai::own_style::HELD;
use crate::routes::ai::servers::Reached;
use crate::routes::ai::toolbox::call_tool::{self, CALL_TOOL};
use crate::time;

/// How long a handled message, and the transcript of a run that called a
/// service, stay on the server.
const KEPT: TimeDelta = TimeDelta::days(30);
/// The most changes, and the most conversations, one pass empties.
const BATCH: i64 = 100;
pub(in crate::routes::ai) const NOT_KEPT: &str = "Search results aren't kept.";
const MAIL_NOT_KEPT: &str = "Mail isn't kept.";
const EXAMPLES_NOT_KEPT: &str = "The user's own messages aren't kept.";
/// How an OpenAI-style transcript marks a failed call
/// (`aquamarine_core::agent::tool_result_messages`).
const FAILED: &str = "Error: ";

/// What an accepted call of `tool` may store of its answer.
pub(in crate::routes::ai) fn kept<'a>(tool: &str, answer: &'a str) -> &'a str {
    match catalog::with_tool(tool) {
        Some(service) if service.unstored.contains(&tool) => NOT_KEPT,
        // Nobody reads it, and it has not been through the reader step.
        Some(service) if service.mail() => MAIL_NOT_KEPT,
        _ => answer,
    }
}

/// Replaces the results that a service forbids storing, and the member's own
/// messages that a run was shown as examples, in what an ended run saves.
/// Answers whether the run called a listed service's tool.
pub(in crate::routes::ai) fn strip(
    transcript: &mut [Value],
    question: Option<&mut Value>,
    servers: &[Reached],
) -> bool {
    let mut called = false;
    let mut unstored: HashSet<String> = HashSet::new();
    for (id, name) in service_calls(transcript) {
        if let Some((service, tool)) = catalog::called(&name, servers) {
            called = true;
            if service.unstored.contains(&tool) {
                unstored.insert(id.to_string());
            }
        }
    }
    let strip = |result: &mut Value, id: &str| {
        let content = result["content"].as_str().unwrap_or_default();
        if content
            .strip_prefix(FAILED)
            .unwrap_or(content)
            .starts_with(HELD)
        {
            let failed = match content.starts_with(FAILED) {
                true => FAILED,
                false => "",
            };
            result["content"] = json!(format!("{failed}{HELD} {EXAMPLES_NOT_KEPT}"));
            return;
        }
        if result
            .get(id)
            .is_some_and(|id| unstored.contains(&id.to_string()))
        {
            let failed = result["content"]
                .as_str()
                .is_some_and(|text| text.starts_with(FAILED));
            result["content"] = match failed {
                true => json!(format!("{FAILED}{NOT_KEPT}")),
                false => json!(NOT_KEPT),
            };
        }
    };
    for message in transcript.iter_mut() {
        strip(message, "tool_call_id");
        let blocks = message.get_mut("content").and_then(Value::as_array_mut);
        for block in blocks.into_iter().flatten() {
            strip(block, "tool_use_id");
        }
    }
    let results = question.and_then(|q| q.get_mut("results")?.as_array_mut());
    for result in results.into_iter().flatten() {
        strip(result, "id");
    }
    called
}

/// The calls of other services' tools in a transcript of either kind of
/// provider, in order: each one's id and the model's name for the tool,
/// `<server>__<tool>`.
pub(in crate::routes::ai) fn service_calls(transcript: &[Value]) -> Vec<(&Value, String)> {
    let mut calls = Vec::new();
    let mut call = |id, name: &Value, input: &Value| {
        let name = match name.as_str() {
            Some(CALL_TOOL) => call_tool::named(input),
            name => name.map(str::to_string),
        };
        if let Some(name) = name.filter(|name| name.contains("__")) {
            calls.push((id, name));
        }
    };
    for message in transcript {
        for block in items(&message["content"]) {
            if block["type"] == "tool_use" {
                call(&block["id"], &block["name"], &block["input"]);
            }
        }
        for made in items(&message["tool_calls"]) {
            let function = &made["function"];
            call(&made["id"], &function["name"], &function["arguments"]);
        }
    }
    calls
}

/// The names of the calls in `service_calls` that the service answered. A
/// call that failed, and one that waits for the member as a change, got
/// nothing from it.
pub(in crate::routes::ai) fn answered_calls(transcript: &[Value]) -> Vec<String> {
    let got_nothing = |result: &Value| {
        let text = result["content"].as_str().unwrap_or_default();
        result["is_error"] == true
            || [FAILED, WAITING, NOT_SAVED]
                .iter()
                .any(|start| text.starts_with(start))
    };
    let mut answered: Vec<&Value> = Vec::new();
    for message in transcript {
        let blocks = items(&message["content"]).map(|block| (block, "tool_use_id"));
        for (result, id) in blocks.chain([(message, "tool_call_id")]) {
            if let Some(id) = result.get(id).filter(|_| !got_nothing(result)) {
                answered.push(id);
            }
        }
    }
    let calls = service_calls(transcript).into_iter();
    calls
        .filter(|(id, _)| answered.contains(id))
        .map(|(_, name)| name)
        .collect()
}

fn items(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

/// Empties each message handled `KEPT` ago; an unconfirmed send of that age
/// counts as handled. Then empties the transcripts of the runs that called a
/// service, once one of their conversation is that old, unless a change of
/// the conversation still waits or a message of it was handled since.
pub(crate) async fn forget_old(conn: &mut PgConnection) -> Result<(), sqlx::Error> {
    let before = time::now() - KEPT;
    // The tools are written into the SQL so that the partial index fits.
    let message = format!(
        "split_part(a.tool, '__', 2) IN ({})",
        catalog::send_tools_sql()
    );
    sqlx::query(&format!(
        "UPDATE ai_actions SET arguments = '{{}}'::jsonb, summary = {}, \
         result = NULL, error = NULL, drafted = NULL, \
         status = CASE status WHEN 'proposed' THEN 'rejected' ELSE status END \
         WHERE id IN (SELECT a.id FROM ai_actions a WHERE {message} \
         AND a.arguments <> '{{}}'::jsonb AND a.updated_at <= $1 \
         AND (a.status <> 'proposed' OR a.send_started_at IS NOT NULL) \
         LIMIT {BATCH} FOR UPDATE SKIP LOCKED)",
        catalog::send_labels_sql()
    ))
    .bind(before)
    .execute(&mut *conn)
    .await?;
    let conversations: Vec<Uuid> = sqlx::query_scalar(&format!(
        "SELECT DISTINCT r.conversation_id FROM ai_runs r \
         WHERE r.read_service AND r.transcript <> '[]'::jsonb AND r.created_at <= $1 \
         AND NOT EXISTS (SELECT 1 FROM ai_runs o LEFT JOIN ai_actions a ON a.ai_run_id = o.id \
         WHERE o.conversation_id = r.conversation_id AND (o.status = 'running' \
         OR a.status = 'proposed' OR ({message} AND a.updated_at > $1))) LIMIT {BATCH}"
    ))
    .bind(before)
    .fetch_all(&mut *conn)
    .await?;
    if conversations.is_empty() {
        return Ok(());
    }
    sqlx::query(
        "UPDATE ai_runs SET transcript = '[]'::jsonb, question = CASE \
         WHEN jsonb_typeof(question) = 'object' THEN question - 'results' - 'call_id' \
         ELSE question END WHERE conversation_id = ANY($1) AND read_service",
    )
    .bind(&conversations)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use aquamarine_core::agent::tool_result_messages;

    use super::*;

    const SEARCH: &str = "slack_1a2b__slack_search_public";
    const THREAD: &str = "slack_1a2b__slack_read_thread";

    #[test]
    fn search_results_are_not_kept_for_either_kind_of_provider() {
        let mut anthropic = vec![
            json!({ "role": "assistant", "content": [
                { "type": "text", "text": "Looking." },
                { "type": "tool_use", "id": "s", "name": SEARCH, "input": {} },
                { "type": "tool_use", "id": "t", "name": THREAD, "input": {} },
                { "type": "tool_use", "id": "c", "name": CALL_TOOL, "input": { "name": SEARCH, "arguments": {} } },
                { "type": "tool_use", "id": "d", "name": CALL_TOOL, "input": { "name": THREAD, "arguments": {} } },
            ] }),
            json!({ "role": "user", "content": [
                { "type": "tool_result", "tool_use_id": "s", "content": "private words" },
                { "type": "tool_result", "tool_use_id": "t", "content": "a thread" },
                { "type": "tool_result", "tool_use_id": "c", "content": "private words" },
                { "type": "tool_result", "tool_use_id": "d", "content": "a thread" },
            ] }),
        ];
        assert!(strip(&mut anthropic, None, &[]));
        for (at, kept) in [NOT_KEPT, "a thread", NOT_KEPT, "a thread"]
            .iter()
            .enumerate()
        {
            assert_eq!(anthropic[1]["content"][at]["content"], *kept);
        }

        // The results of the turn that asked a question are in the question.
        let mut openai = vec![
            json!({ "role": "assistant", "content": null, "tool_calls": [
            { "id": "s", "type": "function", "function": { "name": SEARCH, "arguments": "{}" } },
            { "id": "u", "type": "function", "function": { "name": SEARCH, "arguments": "{}" } },
        ] }),
        ];
        openai.push(json!({ "role": "tool", "tool_call_id": "s", "content": "private words" }));
        let mut question = json!({ "text": "Which?", "results": [
            { "id": "u", "content": "private words", "error": false },
        ] });
        assert!(strip(&mut openai, Some(&mut question), &[]));
        assert_eq!(openai[1]["content"], NOT_KEPT);
        assert_eq!(question["results"][0]["content"], NOT_KEPT);
        assert_eq!(question["text"], "Which?");

        // A run whose only service call went through `call_tool`.
        let arguments = json!({ "name": SEARCH, "arguments": {} }).to_string();
        let mut through = vec![
            json!({ "role": "assistant", "content": null, "tool_calls": [
                { "id": "c", "type": "function", "function": { "name": CALL_TOOL, "arguments": arguments } },
            ] }),
            json!({ "role": "tool", "tool_call_id": "c", "content": "private words" }),
        ];
        assert!(strip(&mut through, None, &[]));
        assert_eq!(through[1]["content"], NOT_KEPT);
    }

    /// `strip` runs first, as it does when a run ends.
    #[test]
    fn a_call_that_failed_or_waits_as_a_change_was_not_answered() {
        let send = "slack_1a2b__slack_send_message";
        // The tool, what the call got, whether it failed.
        let calls = [
            (SEARCH, "Studio: Friday", false),
            (SEARCH, "Slack is down", true),
            ("slack_1a2b__no_such_tool", "There is no such tool", true),
            (send, "Waiting as change 7: Send a message.", false),
            (send, "Not saved (too long); change 8 waits.", false),
            (THREAD, "a thread", false),
        ];
        let mut anthropic = Vec::new();
        let mut openai = Vec::new();
        for (id, (name, text, failed)) in calls.iter().enumerate() {
            let id = id.to_string();
            let results = [json!({ "id": id, "content": text, "error": failed })];
            anthropic.push(json!({ "role": "assistant", "content": [
                { "type": "tool_use", "id": id, "name": name, "input": {} },
            ] }));
            openai.push(json!({ "role": "assistant", "tool_calls": [
                { "id": id, "type": "function", "function": { "name": name, "arguments": "{}" } },
            ] }));
            for (kind, transcript) in [("anthropic", &mut anthropic), ("openai", &mut openai)] {
                transcript.extend(tool_result_messages(kind, &results));
            }
        }
        // The run ended before this one had an answer.
        openai.push(json!({ "role": "assistant", "tool_calls": [
            { "id": "last", "type": "function", "function": { "name": THREAD, "arguments": "{}" } },
        ] }));
        for mut transcript in [anthropic, openai] {
            strip(&mut transcript, None, &[]);
            assert_eq!(answered_calls(&transcript), [SEARCH, THREAD]);
        }
    }

    #[test]
    fn a_run_without_a_services_tool_is_left_as_it_is() {
        let stored = vec![
            json!({ "role": "assistant", "tool_calls": [] }),
            json!({ "role": "assistant", "content": [
                { "type": "tool_use", "id": "s", "name": "search", "input": {} },
                { "type": "tool_use", "id": "m", "name": "mine_1a2b__search", "input": {} },
            ] }),
            json!({ "role": "user", "content": [
                { "type": "tool_result", "tool_use_id": "s", "content": "a note" },
            ] }),
        ];
        let mut transcript = stored.clone();
        assert!(!strip(&mut transcript, None, &[]));
        assert_eq!(transcript, stored);
    }
}
