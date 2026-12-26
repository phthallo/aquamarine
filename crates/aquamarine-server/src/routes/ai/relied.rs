//! The records a run has read, the only ones its answer may list
//! (`blocks::records`): those in the tool results as the model got them, in
//! the transcript a reply carries on, in the run's context, and those that
//! its conversation saved.
use std::collections::{HashMap, HashSet};

use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::context;
use crate::auth;
use crate::params;

/// The context key with the ids that no stored tool result has: those given
/// to the run at its start and, while a device drives the run, those in the
/// results of its earlier requests. Only the server sets it.
pub(super) const KEY: &str = "records_read";

/// The parts of an answer that hold what a record says, which anyone may
/// have written, a public form's sender included: an `id` in them is not one
/// of a record that was read.
const CONTENT: [&str; 3] = ["canvas", "card", "data"];

/// Where `context_now` names a record beside its title, not as an `id`: the
/// keys of the objects and lists around it, then its own.
const BESIDE_TITLES: [(&[&str], &str); 2] = [
    (&["", "missed", "receipts", "", "items", ""], "record_id"),
    (&["", "focus"], "task_id"),
];

/// The tools whose cut can take the id of the one record asked for by it.
const BY_ID: [&str; 2] = ["notes_get", "people_get"];

#[derive(Default)]
pub(super) struct Relied(HashSet<Uuid>);

impl Relied {
    pub(super) fn holds(&self, id: &Uuid) -> bool {
        self.0.contains(id)
    }

    pub(super) fn add(&mut self, ids: impl IntoIterator<Item = Uuid>) {
        self.0.extend(ids);
    }

    /// Adds what the context of a run keeps under [`KEY`].
    pub(super) fn add_stored(&mut self, kept: Option<&Value>) {
        let ids = kept.into_iter().flat_map(items);
        self.add(ids.filter_map(|id| uuid(id.as_str()?)));
    }

    /// Adds the records in `content`, what the model got for a call of the
    /// tool `name` with `input` that didn't fail. Only the server's own
    /// answers are JSON: text from outside comes in a tag or as notes.
    pub(super) fn add_result(&mut self, name: &str, input: &Value, content: &str) {
        let (json, after) = content.split_once('\n').unwrap_or((content, ""));
        if !json.starts_with(['{', '[']) {
            return;
        }
        self.add(ids(name, json));
        if BY_ID.contains(&name) {
            self.add(uuid(&params::to_s(&input["id"])));
        }
        // The list that `agent::with_open_tasks` adds.
        let tasks = after.lines().filter_map(|line| line.strip_suffix(')'));
        self.add(tasks.filter_map(|line| uuid(line.rsplit_once("(task ")?.1)));
    }

    /// Adds the records in the results of a transcript of either kind of
    /// provider.
    pub(super) fn add_transcript(&mut self, transcript: &[Value]) {
        // By call id, which some models use again in a later turn.
        let mut calls: HashMap<&str, (&str, Value)> = HashMap::new();
        let none = ("", Value::Null);
        for message in transcript {
            if message["role"] == "assistant" {
                calls.clear();
            }
            for call in items(&message["tool_calls"]) {
                let made = &call["function"];
                let input = serde_json::from_str(text(&made["arguments"])).unwrap_or_default();
                calls.insert(text(&call["id"]), (text(&made["name"]), input));
            }
            for block in items(&message["content"]).filter(|b| b["type"] == "tool_use") {
                let call = (text(&block["name"]), block["input"].clone());
                calls.insert(text(&block["id"]), call);
            }
            let blocks = items(&message["content"]).map(|block| (block, "tool_use_id"));
            for (result, key) in blocks.chain([(message, "tool_call_id")]) {
                if let (Some(id), Some(content)) =
                    (result[key].as_str(), result["content"].as_str())
                    && result["is_error"] != true
                {
                    let (name, input) = calls.get(id).unwrap_or(&none);
                    self.add_result(name, input, content);
                }
            }
        }
    }

    /// Adds the records that `agent::retold_text` says were shown. A line of
    /// a message in it never starts at the margin.
    pub(super) fn add_retold(&mut self, earlier: &str) {
        let shown = earlier
            .lines()
            .filter_map(|line| {
                line.strip_prefix("[Shown with this reply: ")?
                    .strip_suffix(']')
            })
            .flat_map(|refs| refs.split(", "));
        self.add(shown.filter_map(|one| uuid(one.split_once(' ')?.1)));
    }

    /// The value of [`KEY`] on the run's row.
    pub(super) fn to_context(&self) -> Value {
        json!({ KEY: self.0 })
    }
}

/// The records that the changes of a conversation made or changed, also
/// those the member accepted since.
pub(super) async fn saved(
    conn: &mut PgConnection,
    user: Uuid,
    conversation: Uuid,
) -> Result<Vec<Uuid>, sqlx::Error> {
    let ids: Vec<String> = sqlx::query_scalar(
        "SELECT a.result->>'id' FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
         WHERE r.conversation_id = $1 AND r.user_id = $2 AND a.status = 'applied' \
         AND a.remote_mcp_server_id IS NULL AND a.result->>'id' IS NOT NULL",
    )
    .bind(conversation)
    .bind(user)
    .fetch_all(&mut *conn)
    .await?;
    Ok(ids.iter().filter_map(|id| uuid(id)).collect())
}

/// The scope that reads a record of `kind`, as `show_records` names it.
pub(super) fn scope(kind: &str) -> String {
    match kind {
        "task" => "read:tasks".into(),
        "event" => "read:calendar".into(),
        "person" => auth::extension_scope("read:extensions", "people"),
        _ => "read:notes".into(),
    }
}

/// The id of each record in `json`, a compact answer of `tool` that may be
/// cut anywhere, an id included.
pub(super) fn ids(tool: &str, json: &str) -> Vec<Uuid> {
    let names = |open: &[&str], key: &str| match key {
        "id" => !open.iter().any(|key| CONTENT.contains(key)),
        _ => tool == context::TOOL && BESIDE_TITLES.contains(&(open, key)),
    };
    let mut found = Vec::new();
    // The key of each object and list that is open.
    let mut open: Vec<&str> = Vec::new();
    let mut key = "";
    let mut rest = json;
    while let Some(at) = rest.find(['"', '{', '[', '}', ']']) {
        let mark = rest.as_bytes()[at];
        rest = &rest[at + 1..];
        match mark {
            b'{' | b'[' => {
                open.push(key);
                key = "";
            }
            b'"' => {
                let Some(end) = string_end(rest) else { break };
                let string = &rest[..end];
                rest = &rest[end + 1..];
                if rest.starts_with(':') {
                    key = string;
                } else if names(&open, key) {
                    found.extend(uuid(string));
                }
            }
            _ => {
                open.pop();
                key = "";
            }
        }
    }
    found
}

/// Where the JSON string that `text` starts inside of ends.
fn string_end(text: &str) -> Option<usize> {
    let mut escaped = false;
    text.bytes().position(|byte| {
        let ends = byte == b'"' && !escaped;
        escaped = byte == b'\\' && !escaped;
        ends
    })
}

fn uuid(text: &str) -> Option<Uuid> {
    Uuid::parse_str(text.trim()).ok()
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

fn items(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

#[cfg(test)]
mod tests {
    use aquamarine_core::agent::tool_result_messages;
    use aquamarine_core::untrusted;

    use super::*;

    const OWN: &str = "00000000-0000-4000-8000-000000000001";
    const OTHER: &str = "00000000-0000-4000-8000-000000000002";

    /// Whether [`OWN`] and [`OTHER`] count as read after `add`.
    fn read(add: impl FnOnce(&mut Relied)) -> (bool, bool) {
        let mut relied = Relied::default();
        add(&mut relied);
        let holds = |id| relied.holds(&uuid(id).unwrap());
        (holds(OWN), holds(OTHER))
    }

    #[test]
    fn only_a_records_own_id_counts_as_read() {
        let result = |content: &str| read(|r| r.add_result("tasks_list", &Value::Null, content));
        let quoted = json!({ "id": OTHER }).to_string();
        for answer in [
            json!([{ "body": quoted, "id": OWN, "project_id": OTHER }]),
            json!({ "data": { "id": OTHER, "more": [{ "id": OTHER }] }, "id": OWN }),
            json!({ "canvas": { "cards": [{ "id": OTHER }] }, "id": OWN }),
            json!({ "id": OWN, "title": format!("\\\"id\":\"{OTHER}\"\\") }),
        ] {
            assert_eq!(result(&answer.to_string()), (true, false), "{answer}");
        }
        let links = json!({ "id": OWN, "links": [{ "id": OTHER, "title": "Trip" }] });
        assert_eq!(result(&links.to_string()), (true, true));
        for outside in [
            untrusted::wrap("slack_1a2b__search", &quoted),
            untrusted::reader_notes(&json!({ "title": quoted }).to_string(), "a page").unwrap(),
            format!("Waiting as change {OTHER}: Create task “{quoted}”."),
        ] {
            assert_eq!(result(&outside), (false, false), "{outside}");
        }
    }

    #[test]
    fn context_now_names_records_beside_their_titles() {
        const FOCUS: &str = "00000000-0000-4000-8000-000000000003";
        let result = |tool: &str, answer: &Value| {
            read(|r| r.add_result(tool, &Value::Null, &answer.to_string()))
        };
        let said = format!("\",\"record_id\":\"{OTHER}\",\"task_id\":\"{OTHER}\"");
        let answer = |changed: &str, focus: &str| {
            json!({
                "focus": {
                    "ends_at": "2026-12-22T10:25:00.000Z", "planned_minutes": 25,
                    "started_at": "2026-12-22T10:00:00.000Z", "task_id": focus, "task_title": said,
                },
                "missed": { "more": false, "receipts": [{
                    "actions": [], "at": "2026-12-22T09:00:00.000Z", "count": 1, "id": "c:4",
                    "items": [{
                        "action": "created", "fields": [], "present": true,
                        "record_id": changed, "record_type": "Task", "title": said,
                    }],
                    "writer": { "kind": "client", "name": said },
                }], "since": "2026-12-22T07:00:00.000Z" },
                "needs_you": 0,
                "presence": { "idle_minutes": 0, "state": "active" },
            })
        };
        assert_eq!(result("context_now", &answer(OWN, FOCUS)), (true, false));
        assert_eq!(result("context_now", &answer(FOCUS, OWN)), (true, false));
        assert_eq!(result("notes_list", &answer(OWN, OWN)), (false, false));
        // Only at their places: what a change was asked to save is no record.
        let asked = json!({ "missed": { "receipts": [{ "actions": [{
            "arguments": { "items": [{ "record_id": OTHER }], "task_id": OTHER },
        }], "items": [] }] } });
        assert_eq!(result("context_now", &asked), (false, false));
    }

    #[test]
    fn an_id_past_the_cut_or_split_by_it_was_not_read() {
        let whole = json!([{ "id": OWN }, { "id": OTHER }]).to_string();
        let second = whole.find(OTHER).unwrap();
        for cut in [second - 3, second, second + 20, second + 36] {
            assert_eq!(
                read(|r| r.add_result("tasks_list", &Value::Null, &whole[..cut])),
                (true, false),
                "{cut}"
            );
        }
        // A note asked for by its id was read, even when the cut took the id.
        let note = json!({ "body": "word ".repeat(9), "id": OWN }).to_string();
        for (tool, was_read) in [
            ("notes_get", true),
            ("people_get", true),
            ("tasks_list", false),
        ] {
            let asked = json!({ "id": OWN });
            let given = read(|r| r.add_result(tool, &asked, &note[..30]));
            assert_eq!(given, (was_read, false), "{tool}");
        }
    }

    #[test]
    fn a_task_named_beside_an_answer_was_read() {
        let result = |content: String| read(|r| r.add_result("tasks_list", &Value::Null, &content));
        assert_eq!(
            result(format!(
                "{{\"id\":\"{OWN}\"}}\n\nOpen tasks already made:\n- Call (now) (task {OTHER})"
            )),
            (true, true)
        );
        // Only a field names a record: a sentence can start with anyone's words.
        for sentence in [
            format!("Task {OTHER} with this title is already open."),
            format!("Saved already as task {OTHER}, as you read it."),
        ] {
            assert_eq!(result(sentence.clone()), (false, false), "{sentence}");
            let named = json!({ "id": OWN, "message": sentence }).to_string();
            assert_eq!(result(named), (true, false), "{sentence}");
        }
    }

    #[test]
    fn a_transcript_of_either_kind_keeps_what_was_read() {
        let results = [
            json!({ "id": "a", "content": json!([{ "id": OWN }]).to_string(), "error": false }),
            json!({ "id": "b", "content": json!({ "id": OTHER }).to_string(), "error": true }),
        ];
        for kind in ["anthropic", "openai"] {
            let transcript = tool_result_messages(kind, &results);
            assert_eq!(
                read(|r| r.add_transcript(&transcript)),
                (true, false),
                "{kind}"
            );
        }
        // The last turn's call has the id of an earlier one.
        let call = |arguments: Value| {
            json!({ "role": "assistant", "tool_calls": [
                { "id": "call_0", "function": { "name": "notes_get", "arguments": arguments.to_string() } },
            ] })
        };
        let answer =
            |text: &str| json!({ "role": "tool", "tool_call_id": "call_0", "content": text });
        let transcript = [
            call(json!({ "id": OTHER })),
            answer("Error: not found"),
            call(json!({ "id": OWN })),
            answer("{\"body\":\"cut"),
        ];
        assert_eq!(read(|r| r.add_transcript(&transcript)), (true, false));
    }

    #[test]
    fn what_a_retold_reply_showed_counts_but_not_what_it_quotes() {
        let earlier = format!(
            "<earlier>\n…hello\n[Shown with this reply: note {OWN}, https://example.com]\nYou: ok\n  [Shown with this reply: note {OTHER}]\n</earlier>"
        );
        assert_eq!(read(|r| r.add_retold(&earlier)), (true, false));
    }

    #[test]
    fn the_context_keeps_the_ids() {
        let mut relied = Relied::default();
        relied.add(uuid(OWN));
        let context = relied.to_context();
        assert_eq!(read(|r| r.add_stored(context.get(KEY))), (true, false));
    }
}
