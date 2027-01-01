//! The records a run has read, the only ones its answer may list
//! (`blocks::records`): those in the tool results as the model got them, in
//! the transcript a reply carries on, in the run's context, and those that
//! its conversation saved.
use std::collections::{BTreeMap, HashMap};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use unicode_normalization::UnicodeNormalization;
use unicode_normalization::char::is_combining_mark;
use uuid::Uuid;

use super::context;
use crate::auth;
use crate::params;

/// The context key with the ids that no stored tool result has: those given
/// to the run at its start and, while a device drives the run, those in the
/// results of its earlier requests. Only the server sets it.
pub(super) const KEY: &str = "records_read";

/// Beside [`KEY`] while a device drives the run: the text of those records in
/// the results of its earlier requests, by id, which quotes are checked with.
pub(super) const TEXT_KEY: &str = "records_text";
/// The most bytes kept under [`TEXT_KEY`]. A record past it is still listed,
/// without a quote.
const TEXT_LIMIT: usize = 200_000;
/// The most characters of a quote.
pub(super) const QUOTE_LIMIT: usize = 200;
/// Between the fields of a record, and what was read of it at different
/// times: no quote goes across it.
pub(super) const FIELD: char = '\u{1f}';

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

/// Each record with its text as the model got it, [`FIELD`] after each field.
#[derive(Default)]
pub(super) struct Relied(BTreeMap<Uuid, String>);

impl Relied {
    pub(super) fn holds(&self, id: &Uuid) -> bool {
        self.0.contains_key(id)
    }

    pub(super) fn add(&mut self, ids: impl IntoIterator<Item = Uuid>) {
        self.add_read(ids.into_iter().map(|id| (id, String::new())));
    }

    /// Adds records with what was read of each.
    pub(super) fn add_read(&mut self, records: impl IntoIterator<Item = (Uuid, String)>) {
        for (id, text) in records {
            let kept = self.0.entry(id).or_default();
            if !kept.contains(&text) {
                kept.push(FIELD);
                kept.push_str(&text);
            }
        }
    }

    /// Adds what the `context` of a run keeps under [`KEY`] and [`TEXT_KEY`].
    pub(super) fn add_stored(&mut self, context: &Map<String, Value>) {
        let ids = context.get(KEY).into_iter().flat_map(items);
        self.add(ids.filter_map(|id| uuid(id.as_str()?)));
        let texts = context.get(TEXT_KEY).and_then(Value::as_object);
        let texts = texts.into_iter().flatten();
        self.add_read(texts.filter_map(|(id, text)| Some((uuid(id)?, text.as_str()?.into()))));
    }

    /// The words of the record `id` that `asked` quotes, as the record has
    /// them, or none when what was read of it doesn't have them. Its first
    /// line is the line to open the record at.
    pub(super) fn quote(&self, id: &Uuid, asked: &str) -> Option<String> {
        let asked = plain(asked);
        let words: Vec<char> = letters(cut(&asked)).map(|(_, letter)| letter).collect();
        if words.is_empty() {
            return None;
        }
        let fields = self.0.get(id)?.split(FIELD);
        fields
            .filter(|field| !params::blank(field))
            .find_map(|field| quoted_in(&plain(field), &words))
    }

    /// Adds the records in `content`, what the model got for a call of the
    /// tool `name` with `input` that didn't fail. Only the server's own
    /// answers are JSON: text from outside comes in a tag or as notes.
    pub(super) fn add_result(&mut self, name: &str, input: &Value, content: &str) {
        let (json, after) = content.split_once('\n').unwrap_or((content, ""));
        if !json.starts_with(['{', '[']) {
            return;
        }
        let (records, rest) = records(name, json);
        self.add_read(records);
        if BY_ID.contains(&name) {
            self.add_read(uuid(&params::to_s(&input["id"])).map(|id| (id, rest)));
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

    /// The value of [`KEY`] on the run's row, and with `texts` that of
    /// [`TEXT_KEY`].
    pub(super) fn to_context(&self, texts: bool) -> Value {
        let mut context = json!({ KEY: self.0.keys().collect::<Vec<_>>() });
        if texts {
            let mut left = TEXT_LIMIT;
            let kept = self.0.iter().filter(|(_, text)| {
                let fits = left.checked_sub(text.len());
                left = fits.unwrap_or(left);
                fits.is_some() && !params::blank(text)
            });
            context[TEXT_KEY] = json!(kept.collect::<BTreeMap<_, _>>());
        }
        context
    }
}

/// The part of `text` whose letters and digits are `words`, on whole words
/// and numbers.
fn quoted_in(text: &str, words: &[char]) -> Option<String> {
    let read: Vec<(usize, char)> = letters(text).collect();
    let (start, end) = read.windows(words.len()).find_map(|part| {
        let same = part.iter().zip(words).all(|((_, read), word)| read == word);
        if !same {
            return None;
        }
        let (start, last) = (part.first()?.0, part.last()?.0);
        let mut after = text[last..].char_indices().skip(1);
        let end = after
            .find(|(_, c)| !is_combining_mark(*c))
            .map_or(text.len(), |(at, _)| last + at);
        let first = text[start..].chars().next()?;
        let last = text[last..].chars().next()?;
        (!goes_on(first, text[..start].chars().rev()) && !goes_on(last, text[end..].chars()))
            .then_some((start, end))
    })?;
    // With the signs of a number, and the marks that end the sentence.
    let number = |c: Option<char>| c.is_some_and(char::is_numeric);
    let mut from = &text[..start];
    if number(text[start..].chars().next()) {
        from = from.trim_end_matches(|c| "+-−±<>≤≥~$€£¥".contains(c));
    }
    let mut after = &text[end..];
    if number(text[..end].chars().next_back()) {
        after = after.trim_start_matches(|c| "%‰°$€£¥".contains(c));
    }
    after = after.trim_start_matches(|c| ".!?…。！？”’»」\"')".contains(c));
    let lines = text[from.len()..text.len() - after.len()]
        .lines()
        .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "));
    let lines: Vec<String> = lines.filter(|line| !line.is_empty()).collect();
    let quote: String = lines
        .join("\n")
        .chars()
        .filter(|c| *c == '\n' || !c.is_control())
        .collect();
    let quote = cut(&quote).trim_end();
    (!quote.is_empty()).then(|| quote.to_string())
}

/// `text` as the app shows it: links as their words, and without the signs
/// of Markdown at the start of a line and around words. A sign that can be
/// the text's own, as in `2*3` or `a == b`, stays.
pub(super) fn plain(text: &str) -> String {
    static LINK: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"!?\[([^\[\]]*)\]\([^()\s]*\)|\[\[(?:[^\[\]|]*\|)?([^\[\]|]*)\]\]").unwrap()
    });
    static START: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?m)^[ \t]*(?:(?:#{1,6}|>+)[ \t]+)*(?:(?:[-+*]|\d{1,3}[.)])[ \t]+)?(?:\[[ xX]\][ \t]+)?",
        )
        .unwrap()
    });
    static AROUND: LazyLock<Vec<Regex>> = LazyLock::new(|| {
        [("`", "`"), (r"\*\*\*", "*"), (r"\*\*", "*"), (r"\*", "*"), ("==", "=")]
            .iter()
            .map(|(mark, sign)| {
                Regex::new(&format!(
                    r"(?m)(^|[^\w{sign}\\]){mark}([^\s{sign}\\]|[^\s{sign}][^\n]*?[^\s{sign}\\]){mark}($|[^\w{sign}])"
                ))
                .unwrap()
            })
            .collect()
    });
    static ESCAPED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\\([[:punct:]])").unwrap());
    let text = START.replace_all(text, "");
    let mut text = LINK.replace_all(&text, "$1$2").into_owned();
    for mark in &*AROUND {
        // Twice, as neighbours share the character between them.
        for _ in 0..2 {
            text = mark.replace_all(&text, "$1$2$3").into_owned();
        }
    }
    ESCAPED.replace_all(&text, "$1").into_owned()
}

/// The start of `text` with at most [`QUOTE_LIMIT`] characters, up to the end
/// of a word. Empty when its first word is longer.
fn cut(text: &str) -> &str {
    let Some((limit, _)) = text.char_indices().nth(QUOTE_LIMIT) else {
        return text;
    };
    let ends = |at: usize| {
        let around = [text[..at].chars().next_back(), text[at..].chars().next()];
        let parts = |c: char| c.is_whitespace() || unspaced(c);
        around.into_iter().flatten().any(parts)
    };
    let places = text.char_indices().map(|(at, _)| at);
    let place = places.take_while(|at| *at <= limit).filter(|at| ends(*at));
    &text[..place.last().unwrap_or(0)]
}

/// The letters and digits of `text` in lower case and without accents, each
/// with where it is from.
fn letters(text: &str) -> impl Iterator<Item = (usize, char)> {
    text.char_indices().flat_map(|(at, c)| {
        let bare = c
            .nfkd()
            .filter(|c| c.is_alphanumeric() && !is_combining_mark(*c));
        bare.flat_map(char::to_lowercase).map(move |c| (at, c))
    })
}

/// Whether the word or number with `edge` at its end goes on in `beside`,
/// also past a sign inside it, as in "3.50" and "don't".
fn goes_on(edge: char, beside: impl Iterator<Item = char>) -> bool {
    let mut beside = beside.filter(|c| !is_combining_mark(*c));
    let next = beside.next();
    let next = match next {
        Some(c) if ".,:/-−'’_@".contains(c) => beside.next(),
        _ => next,
    };
    in_word(edge) && next.is_some_and(in_word)
}

/// Whether `c` is part of a word that spaces set apart.
fn in_word(c: char) -> bool {
    c.is_alphanumeric() && !unspaced(c)
}

/// Whether `c` is of a script written without spaces between words, where a
/// quote may start and end anywhere: Thai, Lao, Tibetan, Burmese, Khmer,
/// Chinese and Japanese.
fn unspaced(c: char) -> bool {
    matches!(c, '\u{e00}'..='\u{109f}' | '\u{1780}'..='\u{17ff}' | '\u{2e80}'..='\u{312f}'
        | '\u{31a0}'..='\u{9fff}' | '\u{f900}'..='\u{faff}' | '\u{ff66}'..='\u{ff9f}'
        | '\u{20000}'..='\u{3ffff}')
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

/// Each record in `json`, a compact answer of `tool` that may be cut
/// anywhere, an id included, with the text in it, and the text of what has no
/// id.
pub(super) fn records(tool: &str, json: &str) -> (Vec<(Uuid, String)>, String) {
    /// An object or a list that is open: its key, and what it has so far.
    #[derive(Default)]
    struct Open<'a> {
        key: &'a str,
        id: Option<Uuid>,
        text: String,
    }
    let names = |open: &[Open], key: &str| match key {
        "id" => !open.iter().any(|part| CONTENT.contains(&part.key)),
        _ => {
            let within: Vec<&str> = open.iter().map(|part| part.key).collect();
            tool == context::TOOL && BESIDE_TITLES.contains(&(&within, key))
        }
    };
    let mut found = Vec::new();
    let mut loose = String::new();
    // What has no id of its own is text of what it is in.
    let mut close = |open: &mut Vec<Open>| {
        let Some(part) = open.pop() else { return };
        match (part.id, open.last_mut()) {
            (Some(id), _) => found.push((id, part.text)),
            (None, Some(around)) => around.text.push_str(&part.text),
            (None, None) => loose.push_str(&part.text),
        }
    };
    let mut beside = Vec::new();
    let mut open: Vec<Open> = Vec::new();
    let mut key = "";
    let mut rest = json;
    while let Some(at) = rest.find(['"', '{', '[', '}', ']']) {
        let mark = rest.as_bytes()[at];
        rest = &rest[at + 1..];
        match mark {
            b'{' | b'[' => {
                open.push(Open {
                    key,
                    ..Open::default()
                });
                key = "";
            }
            b'"' => {
                let end = string_end(rest);
                let string = &rest[..end.unwrap_or(rest.len())];
                rest = end.map_or("", |end| &rest[end + 1..]);
                if rest.starts_with(':') {
                    key = string;
                } else if key != "id" && !names(&open, key) {
                    if let Some(part) = open.last_mut() {
                        part.text.push_str(&unescaped(string));
                        part.text.push(FIELD);
                    }
                } else if end.is_some() && names(&open, key) {
                    match open.last_mut().filter(|_| key == "id") {
                        Some(part) => part.id = uuid(string),
                        None => beside.extend(uuid(string).map(|id| (id, String::new()))),
                    }
                }
            }
            _ => {
                close(&mut open);
                key = "";
            }
        }
    }
    // The cut can have taken the id of a record inside the answer, whose text
    // is not that of what it is in.
    while open.len() > 1 {
        if open.last().is_some_and(|part| part.id.is_none()) {
            open.pop();
        } else {
            close(&mut open);
        }
    }
    close(&mut open);
    found.append(&mut beside);
    (found, loose)
}

/// What the JSON string `string` says, without its quotation marks. One that
/// was cut can end inside an escape.
fn unescaped(string: &str) -> String {
    const ESCAPES: usize = "\\ud83d\\ude00".len();
    let whole = |end: usize| serde_json::from_str(&format!("\"{}\"", string.get(..end)?)).ok();
    let ends = (string.len().saturating_sub(ESCAPES)..=string.len()).rev();
    ends.into_iter().find_map(whole).unwrap_or_default()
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

    /// What is kept of `asked` when the run read `answer`.
    fn quoted(tool: &str, answer: &str, asked: &str) -> Option<String> {
        let mut relied = Relied::default();
        relied.add_result(tool, &json!({ "id": OWN }), answer);
        relied.quote(&uuid(OWN).unwrap(), asked)
    }

    #[test]
    fn a_quote_is_the_records_own_words_and_only_what_was_read_of_it() {
        let body = "# Move\n\nThe **café** on [Elm Street](record:people/people/1)  closes “early”.\n\
             It was e\u{301}te.\n\n- [x] Pay [[page-1|Ana]] 40 euros\n\n| Rent | 900 |\n\nPay rent. Pay rent.\n\n今日は雨です。";
        let note = json!({ "body": body, "id": OWN, "title": "House" }).to_string();
        for (asked, kept) in [
            (
                "the cafe on Elm Street\ncloses \"early\".",
                Some("The café on Elm Street closes “early”."),
            ),
            (
                "It was **ete**. Pay Ana 40 euros",
                Some("It was e\u{301}te.\nPay Ana 40 euros"),
            ),
            ("| Rent | 900 |", Some("Rent | 900")),
            ("Pay rent.", Some("Pay rent.")),
            ("雨です", Some("雨です。")),
            ("The cafe opens early", None),
            // The body's end and the title are two fields.
            ("今日は雨です。House", None),
            ("ay rent", None),
            ("Pay rent. Pay re", None),
            ("“”", None),
        ] {
            assert_eq!(
                quoted("notes_get", &note, asked).as_deref(),
                kept,
                "{asked}"
            );
        }
        // Another record's words, those of one inside it, and those past the cut.
        let list = json!([
            { "body": "Mine", "id": OWN, "links": [{ "id": OTHER, "title": "Linked" }] },
            { "body": "Theirs", "id": OTHER },
        ]);
        for (asked, kept) in [("Mine", true), ("Linked", false), ("Theirs", false)] {
            let quote = quoted("notes_list", &list.to_string(), asked);
            assert_eq!(quote.is_some(), kept, "{asked}");
        }
        let cut = &note[..note.find("euros").unwrap()];
        assert!(quoted("notes_get", cut, "Pay Ana 40").is_some());
        assert!(quoted("notes_get", cut, "Pay Ana 40 euros").is_none());
        // Numbers and signs stay as they are, and a word is whole.
        let text = "It is -5°, costs $3.50 and 20% off. a == b, 2*3*4, C:\\Users. لا أدفع الإيجار 🎉";
        let note = json!({ "body": text, "id": OWN }).to_string();
        for (asked, kept) in [
            ("5", Some("-5°")),
            ("50 and 20", None),
            ("costs 3", None),
            ("3.50 and 20", Some("$3.50 and 20%")),
            (
                "a == b, 2*3*4, C:\\Users",
                Some("a == b, 2*3*4, C:\\Users."),
            ),
            ("أدفع الإيجار", Some("أدفع الإيجار")),
            ("دفع الإيجار", None),
            ("🎉", None),
        ] {
            assert_eq!(
                quoted("notes_get", &note, asked).as_deref(),
                kept,
                "{asked}"
            );
        }
        // A record inside the note, whose id the cut took.
        let nested = json!({ "links": [{ "body": "Theirs", "id": OTHER }], "id": OWN }).to_string();
        let cut = &nested[..nested.find(OTHER).unwrap()];
        assert!(quoted("notes_get", cut, "Theirs").is_none());
        let canvas =
            json!({ "canvas": { "cards": [{ "id": OTHER, "text": "On a card" }] }, "id": OWN });
        assert!(quoted("notes_get", &canvas.to_string(), "on a card").is_some());
        let long = "word ".repeat(90);
        let quote = quoted(
            "notes_get",
            &json!({ "body": long, "id": OWN }).to_string(),
            &long,
        );
        assert!(quote.is_some_and(|q| q.chars().count() <= QUOTE_LIMIT && q.ends_with("word")));
        let long = format!("買う {}", "雨が降る。".repeat(90));
        let note = json!({ "body": long, "id": OWN }).to_string();
        let quote = quoted("notes_get", &note, &long);
        assert!(quote.is_some_and(|q| q.chars().count() > QUOTE_LIMIT / 2));
    }
}
