//! Which of several people a name in a journal entry means. The names are
//! found from the records in People ([`first_names::Entry`]), not by the
//! model. Until the member chooses, the run links nothing to such a name, and
//! the changes to People that it makes for it wait here, in the run's blocks,
//! not among the changes that wait in Needs you. A choice carries them out.
//!
//! [`BLOCK`] is one for each name: `word` as written, `key`, the ids of
//! `people`, and once chosen `chosen` and `made`, the change that added them. `past`
//! has the changes of a choice that was taken back.
//! [`WAITS`] has the `changes`: a `tool` and its `args`, where a change of a
//! person has only what it adds, `of` with the person that `args` name for
//! each key, and the `action` that it became.
use std::collections::{HashMap, HashSet};

use axum::http::StatusCode;
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::agent::propose;
use super::executor::{self, Failure};
use super::extension_tools::{self, Declared};
use super::first_names::{self, Entry, Unclear};
use super::toolbox::{self, Tool};
use super::workspace::array;
use super::{actions, sheet};
use crate::routes::identity::standing;
use crate::routes::tasks::Ws;
use crate::webhooks::Events;
use crate::{ApiError, params, time};

pub(super) const BLOCK: &str = "which_person";
pub(super) const WAITS: &str = "which_person_waits";

const PEOPLE: &str = "people";
/// The most people kept for one name. The app shows five of them.
const KEPT: usize = 50;
/// The most names of one entry, and the most changes that wait for them.
const NAMES: usize = 10;
const CHANGES: usize = 20;
/// A field that holds at least this much is text that a change adds to.
const LONG_TEXT: u64 = 1_000;
/// So many words of the old text in a new one are not what an entry adds.
const REPEATED: usize = 3;
const WORD_LIMIT: usize = 120;

const KEEPS: &str = "Kept until the user says who";
const ONLY_NEW: &str = "Nothing was kept. Which person is meant isn't known yet, so send only what the message adds, without what the record says already.";
const NO_LINK: &str = "Nothing was saved. Which person is meant isn't known yet. Make this again with the name as the message writes it, without a link or an id.";

type Who = (Uuid, Uuid, Uuid);

/// The entry of a run with the people it can name.
pub(super) struct Names(Entry);

fn is(block: &Value, kind: &str) -> bool {
    block["type"] == json!(kind)
}

fn id_of(value: &Value) -> Option<Uuid> {
    Uuid::parse_str(value.as_str()?.trim()).ok()
}

fn people_of(block: &Value) -> Vec<Uuid> {
    let people = block["people"].as_array().into_iter().flatten();
    people.filter_map(id_of).collect()
}

fn named(blocks: &[Value]) -> impl Iterator<Item = &Value> {
    blocks.iter().filter(|block| is(block, BLOCK))
}

/// Adds the name to the run's blocks, unless the member settled who it means
/// and the model means nobody else (`by_model`). Whether it is among them.
async fn ask(
    conn: &mut PgConnection,
    who: (Uuid, Uuid),
    (name, best): (Unclear, Vec<Uuid>),
    by_model: Option<Uuid>,
    shown: &mut Vec<Value>,
) -> Result<bool, ApiError> {
    if named(shown).any(|block| block["key"] == json!(name.key)) {
        return Ok(true);
    }
    let merges = standing(conn, who.0).await?;
    let settled = first_names::settled(conn, who, &merges, &name.key).await?;
    let fitting: Vec<&Uuid> = name
        .people
        .iter()
        .filter(|id| settled.contains(id))
        .collect();
    if let [one] = fitting[..]
        && best.contains(one)
        && by_model.is_none_or(|id| id == *one)
    {
        return Ok(false);
    }
    if named(shown).count() >= NAMES {
        return Ok(false);
    }
    let mut people = name.people;
    // The one that the member has chosen before is likelier.
    people.sort_by_key(|id| !settled.contains(id));
    people.truncate(KEPT);
    let word: String = name.word.chars().take(WORD_LIMIT).collect();
    shown.push(json!({ "type": BLOCK, "word": word, "key": name.key, "people": people }));
    Ok(true)
}

/// Finds the unclear names of the entry that `run` reads.
pub(super) async fn start(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    entry: &str,
    shown: &mut Vec<Value>,
) -> Result<Names, ApiError> {
    let entry = Entry::read(conn, account, entry).await?;
    for name in entry.unclear() {
        ask(conn, (account, user), name, None, shown).await?;
    }
    Ok(Names(entry))
}

/// The names for the model, or nothing. The ids only, as the transcript
/// outlives the names where People is encrypted later.
pub(super) fn listing(shown: &[Value]) -> String {
    let names: Vec<String> = named(shown)
        .map(|block| {
            let ids: Vec<String> = people_of(block).iter().map(Uuid::to_string).collect();
            format!(
                "“{}”: {}",
                block["word"].as_str().unwrap_or_default(),
                ids.join(", ")
            )
        })
        .collect();
    if names.is_empty() {
        return String::new();
    }
    format!(
        "\n\n<unclear_names>\nEach of these names in the message fits several people in People, by id:\n{}\nThe app asks the user which one is meant. Don't ask, don't link the name, and don't say anything about it. If the message says something to save about them in People, make that change once with any of the ids and only what the message adds: the app saves it for the person the user picks. Do everything else in the message as usual, with the name as written.\n</unclear_names>",
        names.join("\n")
    )
}

/// Whether the model's question is the one that the app asks.
pub(super) fn asks(shown: &[Value], question: &str) -> bool {
    named(shown)
        .any(|block| first_names::has_word(question, block["key"].as_str().unwrap_or_default()))
}

pub(super) const ASKED: &str =
    "The app asks the user this already. Don't ask it. Go on with the rest of the message.";

/// Takes the links of a `journal_note` call out of `input` whose words fit
/// several people, and answers what the model is told of them.
pub(super) async fn links(
    conn: &mut PgConnection,
    who: (Uuid, Uuid),
    names: &Names,
    input: &mut Value,
    shown: &mut Vec<Value>,
) -> Result<String, ApiError> {
    let mut told = String::new();
    let mut kept = Vec::new();
    for link in array(input.get("links")) {
        let words = link.get("words").map(params::to_s).unwrap_or_default();
        let id = link.get("id").map(params::to_s).unwrap_or_default();
        // As a reference it ends with the id.
        let id = id.len().checked_sub(36).and_then(|at| id.get(at..));
        let id = id.and_then(|id| Uuid::parse_str(id).ok());
        let person = match id {
            Some(id) => first_names::details(conn, who.0, id).await?.map(|_| id),
            None => None,
        };
        let unclear = match person {
            Some(id) => match names.0.called(&words) {
                Some(name) => ask(conn, who, name, Some(id), shown).await?,
                None => named(shown).any(|block| {
                    people_of(block).contains(&id)
                        && first_names::same_words(
                            &words,
                            block["word"].as_str().unwrap_or_default(),
                        )
                }),
            },
            None => false,
        };
        match unclear {
            true => told.push_str(&format!(
                " Not linked: \"{words}\" fits several people, and the app asks the user which one."
            )),
            false => kept.push(link),
        }
    }
    input["links"] = json!(kept);
    Ok(told)
}

/// Every id in `value`.
fn ids_in(value: &Value, out: &mut HashSet<Uuid>) {
    match value {
        Value::String(_) => out.extend(id_of(value)),
        Value::Array(items) => items.iter().for_each(|item| ids_in(item, out)),
        Value::Object(fields) => fields.values().for_each(|field| ids_in(field, out)),
        _ => {}
    }
}

fn with_ids(value: &mut Value, ids: &HashMap<Uuid, Uuid>) {
    match value {
        Value::String(_) => {
            if let Some(new) = id_of(value).and_then(|id| ids.get(&id)) {
                *value = json!(new);
            }
        }
        Value::Array(items) => {
            items.iter_mut().for_each(|item| with_ids(item, ids));
            let mut seen: Vec<Value> = Vec::new();
            items.retain(|item| {
                let new = !item.is_string() || !seen.contains(item);
                seen.push(item.clone());
                new
            });
        }
        Value::Object(fields) => fields.values_mut().for_each(|field| with_ids(field, ids)),
        _ => {}
    }
}

fn long_text(schema: &Value) -> bool {
    schema["type"] == "string"
        && schema["maxLength"]
            .as_u64()
            .is_some_and(|most| most >= LONG_TEXT)
}

/// What `new` adds to the field `old` of a record; nothing when it says the
/// same, and an error when it repeats the old text in other words, which could
/// then end up in another person's record.
fn added(schema: &Value, old: &Value, new: &Value, entry: &str) -> Result<Option<Value>, ()> {
    if old == new {
        return Ok(None);
    }
    Ok(match (old, new) {
        (Value::String(old), Value::String(new)) if long_text(schema) && !params::blank(old) => {
            let old = old.trim();
            let rest = match new.split_once(old) {
                Some((before, after)) => {
                    let after = after.trim_start_matches([' ', '\n', '.', ',', ';']);
                    [before.trim(), after].join("\n")
                }
                None if first_names::repeats(new, old, entry) >= REPEATED => return Err(()),
                None => new.clone(),
            };
            let rest = rest.trim();
            (!rest.is_empty()).then(|| json!(rest))
        }
        (Value::Array(old), Value::Array(new)) => {
            let new: Vec<&Value> = new.iter().filter(|item| !old.contains(item)).collect();
            (!new.is_empty()).then(|| json!(new))
        }
        (Value::Object(old), Value::Object(new)) => {
            let mut out = Map::new();
            for (key, value) in new {
                let was = old.get(key).unwrap_or(&Value::Null);
                if let Some(value) = added(&schema["properties"][key], was, value, entry)? {
                    out.insert(key.clone(), value);
                }
            }
            (!out.is_empty()).then_some(Value::Object(out))
        }
        _ => Some(new.clone()),
    })
}

/// The field `old` with what [`added`] found.
fn joined(schema: &Value, old: &Value, new: &Value) -> Value {
    match (old, new) {
        (Value::String(old), Value::String(new)) if long_text(schema) && !params::blank(old) => {
            json!(format!("{}\n{new}", old.trim_end()))
        }
        (Value::Array(old), Value::Array(new)) => {
            let more = new.iter().filter(|item| !old.contains(item));
            Value::Array(old.iter().chain(more).cloned().collect())
        }
        (Value::Object(old), Value::Object(new)) => {
            let mut out = old.clone();
            for (key, value) in new {
                let was = old.get(key).unwrap_or(&Value::Null);
                out.insert(key.clone(), joined(&schema["properties"][key], was, value));
            }
            Value::Object(out)
        }
        _ => new.clone(),
    }
}

/// A change of a person, not of an interaction, a gift or a debt.
fn of_person(declared: &Declared) -> bool {
    declared.updates() && declared.collection() == PEOPLE
}

fn fields_of(declared: &Declared) -> Value {
    let schema = declared.install.schema_for(&declared.collection());
    schema.map_or(Value::Null, |schema| schema["properties"].clone())
}

/// Keeps a call of a tool that changes People while it is about a person whom
/// the entry doesn't name for sure, and answers what the model is told and
/// whether it is an error; nothing for a call that goes on as any other.
/// `waits`: why its change waits for the member even after the choice.
#[allow(clippy::too_many_arguments)]
pub(super) async fn hold(
    conn: &mut PgConnection,
    ws: &Ws,
    (run, user, account): Who,
    (names, entry): (&Names, &str),
    tool: &Tool,
    input: &Value,
    waits: Option<&str>,
    shown: &mut Vec<Value>,
) -> Result<Option<(String, bool)>, ApiError> {
    if !tool.write || tool.server.is_some() {
        return Ok(None);
    }
    let mut args = tool.sent_args(input);
    let Some(declared) = tool
        .extension
        .as_ref()
        .filter(|declared| declared.install.extension_id == PEOPLE)
    else {
        let text = Value::Object(args).to_string().to_lowercase();
        let linked = named(shown)
            .flat_map(people_of)
            .any(|id| text.contains(&format!("people/{id}")));
        return Ok(linked.then(|| (NO_LINK.into(), true)));
    };
    if declared.encrypted() {
        return Ok(None);
    }
    let adds_person = declared.creates() && declared.collection() == PEOPLE;
    if adds_person {
        let name = args.get("name").map(params::to_s).unwrap_or_default();
        let same = |block: &&Value| {
            first_names::same_words(&name, block["word"].as_str().unwrap_or_default())
        };
        if let Some(block) = named(shown).find(same) {
            return Ok(Some((told(&[block]), false)));
        }
    }
    let merges = standing(conn, account).await?;
    let mut ids = HashSet::new();
    ids_in(&Value::Object(args.clone()), &mut ids);
    let direct = ids.clone();
    ids.extend(first_names::about(conn, account, &merges, &args).await?);
    let mut of: Map<String, Value> = Map::new();
    for id in &ids {
        if !named(shown).any(|block| people_of(block).contains(id))
            && let Some(name) = names.0.of_person(*id)
        {
            ask(conn, (account, user), name, Some(*id), shown).await?;
        }
        let block = named(shown).find(|block| people_of(block).contains(id));
        if let Some(key) = block.and_then(|block| block["key"].as_str()) {
            of.insert(key.into(), json!(id));
        }
    }
    if of.is_empty() {
        return Ok(None);
    }
    let asked: Vec<&Value> = named(shown)
        .filter(|block| of.contains_key(block["key"].as_str().unwrap_or_default()))
        .collect();
    let told = told(&asked);
    // Of a record that is there already, it is only right for its own person.
    let only = of
        .values()
        .filter_map(id_of)
        .any(|id| !direct.contains(&id));
    if of_person(declared)
        && let Some(id) = args.get("id").and_then(id_of)
        && of.values().any(|of| id_of(of) == Some(id))
    {
        let old = first_names::details(conn, account, id)
            .await?
            .unwrap_or_default();
        let fields = fields_of(declared);
        let mut new = Map::new();
        for (key, value) in args
            .iter()
            .filter(|(key, _)| !["id", "tags"].contains(&key.as_str()))
        {
            match added(
                &fields[key],
                old.get(key).unwrap_or(&Value::Null),
                value,
                entry,
            ) {
                Ok(Some(value)) => {
                    new.insert(key.clone(), value);
                }
                Ok(None) => {}
                Err(()) => return Ok(Some((ONLY_NEW.into(), true))),
            }
        }
        if new.is_empty() {
            return Ok(Some((told, false)));
        }
        new.insert("id".into(), json!(id));
        args = new;
    }
    let mut change = json!({ "tool": tool.name, "args": args, "of": of });
    if only {
        change["only"] = json!(true);
    }
    if let Some(why) = waits {
        change["waits"] = json!(why);
    }
    if !shown.iter().any(|block| is(block, WAITS)) {
        shown.push(json!({ "type": WAITS, "changes": [] }));
    }
    let Some(changes) = shown
        .iter_mut()
        .find(|block| is(block, WAITS))
        .and_then(|block| block["changes"].as_array_mut())
    else {
        return Ok(None);
    };
    if changes.contains(&change) || changes.len() >= CHANGES {
        return Ok(Some((told, false)));
    }
    // Made and taken back, so that the model hears of what the record refuses.
    let mut tx = sqlx::Connection::begin(&mut *conn).await?;
    let same: HashMap<String, Uuid> = of_keys(&change).collect();
    let tried = carry(&mut tx, (run, user, account), ws, &change, &same).await?;
    let failed = match tried {
        Some((action, _)) => {
            let row = actions::reload(&mut tx, action).await?;
            row.error
                .filter(|_| row.status == actions::ActionStatus::Failed)
        }
        None => None,
    };
    tx.rollback().await?;
    if let Some(why) = failed {
        return Ok(Some((format!("The change failed: {why}"), true)));
    }
    changes.push(change);
    Ok(Some((told, false)))
}

fn told(blocks: &[&Value]) -> String {
    let words = blocks.iter().filter_map(|block| block["word"].as_str());
    let words: Vec<String> = words.map(|word| format!("“{word}”")).collect();
    format!(
        "{KEEPS} {} is. The app asks them, and can add someone new. Don't make it again, and don't ask.",
        words.join(" and ")
    )
}

fn of_keys(change: &Value) -> impl Iterator<Item = (String, Uuid)> + '_ {
    let of = change["of"].as_object().into_iter().flatten();
    of.filter_map(|(key, id)| Some((key.clone(), id_of(id)?)))
}

/// Takes out the names that the run found a whole name for: it added that
/// person, such as Sam Smith for "Sam Smith has the keys".
pub(super) async fn ended(
    conn: &mut PgConnection,
    run: Uuid,
    names: &Names,
    shown: &mut Vec<Value>,
) -> Result<(), ApiError> {
    if named(shown).next().is_none() {
        return Ok(());
    }
    let made: Vec<String> = sqlx::query_scalar(
        "SELECT arguments ->> 'name' FROM ai_actions WHERE ai_run_id = $1 AND tool = 'people_add' \
         AND status IN ('applied', 'proposed') AND arguments ->> 'name' IS NOT NULL",
    )
    .bind(run)
    .fetch_all(conn)
    .await?;
    let waits = |key: &Value, shown: &[Value]| {
        changes_of(shown).any(|change| {
            key.as_str()
                .is_some_and(|key| change["of"][key].is_string())
        })
    };
    let all = shown.clone();
    shown.retain(|block| {
        let word = block["word"].as_str().unwrap_or_default();
        !is(block, BLOCK)
            || waits(&block["key"], &all)
            || !made.iter().any(|name| names.0.has_whole(name, word))
    });
    Ok(())
}

fn changes_of(blocks: &[Value]) -> impl Iterator<Item = &Value> {
    let waits = blocks.iter().filter(|block| is(block, WAITS));
    waits
        .filter_map(|block| block["changes"].as_array())
        .flatten()
}

async fn tool_of(
    conn: &mut PgConnection,
    account: Uuid,
    name: &str,
) -> Result<Option<Tool>, ApiError> {
    let declared = extension_tools::declared(conn, account).await?;
    let found = declared
        .into_iter()
        .find(|tool| tool.name == name && tool.install.extension_id == PEOPLE);
    Ok(found
        .filter(|tool| !tool.encrypted())
        .map(Tool::of_extension))
}

/// Makes a waiting change for the people in `chosen`, as a change of the run
/// that the member accepted. Nothing when it is about somebody else's record.
async fn carry(
    conn: &mut PgConnection,
    by: Who,
    ws: &Ws,
    change: &Value,
    chosen: &HashMap<String, Uuid>,
) -> Result<Option<(Uuid, Events)>, ApiError> {
    let account = by.2;
    let ids: HashMap<Uuid, Uuid> = of_keys(change)
        .filter_map(|(key, id)| Some((id, *chosen.get(&key)?)))
        .collect();
    let merges = standing(conn, account).await?;
    let same = ids
        .iter()
        .all(|(was, now)| merges.kept(&was.to_string()) == now.to_string());
    if change["only"] == json!(true) && !same {
        return Ok(None);
    }
    let name = change["tool"].as_str().unwrap_or_default();
    let Some(tool) = tool_of(conn, account, name).await? else {
        return Ok(None);
    };
    let mut args = change["args"].clone();
    with_ids(&mut args, &ids);
    let mut args = args.as_object().cloned().unwrap_or_default();
    if let Some(declared) = tool
        .extension
        .as_ref()
        .filter(|declared| of_person(declared))
        && let Some(id) = args.get("id").and_then(id_of)
        && ids.values().any(|now| *now == id)
    {
        let old = first_names::details(conn, account, id)
            .await?
            .unwrap_or_default();
        let fields = fields_of(declared);
        for (key, value) in args.iter_mut().filter(|(key, _)| *key != "id") {
            *value = joined(&fields[key], old.get(key).unwrap_or(&Value::Null), value);
        }
    }
    let made = save(conn, by, ws, &tool, args, change["waits"].as_str()).await?;
    Ok(Some(made))
}

/// Saves one change with its Undo, or leaves it waiting for the member when
/// `waits` says why. One that can't be saved stays, with the reason.
async fn save(
    conn: &mut PgConnection,
    by: Who,
    ws: &Ws,
    tool: &Tool,
    args: Map<String, Value>,
    waits: Option<&str>,
) -> Result<(Uuid, Events), ApiError> {
    let summary = toolbox::summary(conn, tool, &args, by.2, ws.zone, None).await?;
    let args = Value::Object(args);
    let action = propose(conn, by, tool, args, &summary, time::now(), None).await?;
    let events = Events::new(by.2);
    if let Some(why) = waits {
        sqlx::query("UPDATE ai_actions SET wait_reason = $2 WHERE id = $1")
            .bind(action)
            .bind(why)
            .execute(conn)
            .await?;
        return Ok((action, events));
    }
    let row = actions::reload(conn, action).await?;
    match executor::apply_fixed(conn, &row, ws).await {
        Ok(events) => Ok((action, events)),
        Err(failure) => Err(refused(failure)),
    }
}

fn refused(failure: Failure) -> ApiError {
    match failure {
        Failure::Refused(why) => ApiError::new(StatusCode::CONFLICT, why),
        Failure::Api(error) => error,
    }
}

/// Whom the member chose for the folded `word` on their entries, newest first.
pub(super) async fn chosen(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    word: &str,
    most: i64,
) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT (b ->> 'chosen')::uuid FROM ai_runs r, jsonb_array_elements(r.blocks) b \
         WHERE r.account_id = $1 AND r.user_id = $2 AND jsonb_typeof(r.blocks) = 'array' \
         AND r.blocks @> jsonb_build_array(jsonb_build_object('type', $3::text, 'key', $4::text)) \
         AND b ->> 'type' = $3 AND b ->> 'key' = $4 AND b ->> 'chosen' IS NOT NULL \
         ORDER BY r.created_at DESC LIMIT $5",
    )
    .bind(account)
    .bind(user)
    .bind(BLOCK)
    .bind(word)
    .bind(most)
    .fetch_all(conn)
    .await
}

/// The names of one run as the app gets them.
fn answer(run: Uuid, anchor: Option<&str>, blocks: &[Value]) -> Value {
    let names: Vec<Value> = named(blocks)
        .map(|block| {
            let key = block["key"].as_str().unwrap_or_default();
            let changes: Vec<&Value> = changes_of(blocks)
                .filter(|change| change["of"][key].is_string())
                .collect();
            let made = block.get("made").into_iter();
            let actions = made
                .chain(changes.iter().filter_map(|change| change.get("action")))
                .chain(block["past"].as_array().into_iter().flatten());
            json!({
                "word": block["word"],
                "key": key,
                "people": block["people"],
                "chosen": block.get("chosen"),
                "made": block.get("made").is_some(),
                "actions": actions.collect::<Vec<_>>(),
                "waits": !changes.is_empty(),
            })
        })
        .collect();
    json!({ "run": run, "anchor": anchor, "names": names })
}

/// The member's entries in the note `page` with such a name, the newest run of
/// each.
pub(super) async fn of_page(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    page: Uuid,
) -> Result<Vec<Value>, ApiError> {
    let rows: Vec<(Uuid, String, Value)> = sqlx::query_as(
        "SELECT DISTINCT ON (context ->> 'journal_anchor') id, context ->> 'journal_anchor', blocks \
         FROM ai_runs WHERE account_id = $1 AND user_id = $2 AND status <> 'running' \
         AND context ->> 'journal_page_id' = $3 AND context ->> 'journal_anchor' IS NOT NULL \
         AND NOT context ? 'answers' AND blocks @> jsonb_build_array(jsonb_build_object('type', $4::text)) \
         ORDER BY context ->> 'journal_anchor', created_at DESC, id DESC",
    )
    .bind(account)
    .bind(user)
    .bind(page.to_string())
    .bind(BLOCK)
    .fetch_all(conn)
    .await?;
    Ok(rows
        .iter()
        .map(|(run, anchor, blocks)| answer(*run, Some(anchor), &array(Some(blocks))))
        .collect())
}

/// Whether the app asks about a name of the run.
pub(super) fn any(blocks: &Value) -> bool {
    blocks
        .as_array()
        .is_some_and(|blocks| named(blocks).next().is_some())
}

/// The member's answer for the name `key` of an ended run: `person`, an id or
/// "new", or null, which takes the last one back. Each does all of it or
/// nothing. With `page_id` and `anchor` it says instead where the app wrote an
/// entry that the server read before that.
pub(super) async fn pressed(
    conn: &mut PgConnection,
    (run, user, account): Who,
    ws: &Ws,
    sent: &Value,
) -> Result<(Value, Events), ApiError> {
    let gone = || ApiError::new(StatusCode::CONFLICT, "This is no longer asked.");
    let (blocks, mut context): (Value, Value) = sqlx::query_as(
        "SELECT blocks, context FROM ai_runs WHERE id = $1 AND status <> 'running' FOR UPDATE",
    )
    .bind(run)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(gone)?;
    let mut blocks = array(Some(&blocks));
    let mut events = Events::new(account);
    if let (Some(page), Some(anchor)) = (id_of(&sent["page_id"]), sent["anchor"].as_str()) {
        if context.get("journal_page_id").is_none()
            && any(&json!(blocks))
            && crate::routes::tasks::valid_anchor(anchor)
        {
            sqlx::query(
                "UPDATE ai_runs SET context = context || $2::jsonb WHERE id = $1 \
                 AND EXISTS (SELECT 1 FROM pages WHERE id = $3 AND account_id = $4)",
            )
            .bind(run)
            .bind(json!({ "journal_page_id": page, "journal_anchor": anchor }))
            .bind(page)
            .bind(account)
            .execute(&mut *conn)
            .await?;
            context["journal_anchor"] = json!(anchor);
        }
        return Ok((
            answer(run, context["journal_anchor"].as_str(), &blocks),
            events,
        ));
    }
    let key = sent["key"].as_str().unwrap_or_default().to_string();
    let at = blocks
        .iter()
        .position(|block| is(block, BLOCK) && block["key"] == json!(key))
        .ok_or_else(gone)?;
    let was = blocks[at].get("chosen").and_then(id_of);
    let person = &sent["person"];
    if person.is_null() {
        if was.is_some() {
            events.extend(take_back(conn, (run, user, account), ws, &mut blocks, at, &key).await?);
            sheet::store(conn, run, &blocks).await?;
        }
        return Ok((
            answer(run, context["journal_anchor"].as_str(), &blocks),
            events,
        ));
    }
    let new = person == "new";
    let merges = standing(conn, account).await?;
    let id = id_of(person).map(|id| merges.kept(&id.to_string()).parse().unwrap_or(id));
    if let Some(was) = was {
        // Pressed twice, or on two devices: the first answer stands.
        if Some(was) == id || new && blocks[at].get("made").is_some() {
            return Ok((
                answer(run, context["journal_anchor"].as_str(), &blocks),
                events,
            ));
        }
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "This was already answered on another device.",
        ));
    }
    let id = match (new, id) {
        (true, _) => {
            let word = blocks[at]["word"].as_str().unwrap_or_default();
            let args = Map::from_iter([("name".to_string(), json!(first_names::as_name(word)))]);
            let tool = tool_of(conn, account, "people_add")
                .await?
                .ok_or_else(gone)?;
            let (action, sent) = save(conn, (run, user, account), ws, &tool, args, None).await?;
            events.extend(sent);
            let row = actions::reload(conn, action).await?;
            let Some(id) = row.created_id().and_then(|id| Uuid::parse_str(&id).ok()) else {
                let why = row
                    .error
                    .unwrap_or_else(|| "The person wasn't added.".into());
                return Err(ApiError::new(StatusCode::CONFLICT, why));
            };
            blocks[at]["made"] = json!(action);
            id
        }
        (false, Some(id)) => {
            let known: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM extension_records WHERE account_id = $1 AND id = $2 \
                 AND extension_id = 'people' AND collection = 'people')",
            )
            .bind(account)
            .bind(id)
            .fetch_one(&mut *conn)
            .await?;
            if !known {
                return Err(ApiError::new(
                    StatusCode::CONFLICT,
                    "This person was deleted.",
                ));
            }
            id
        }
        (false, None) => return Err(params::invalid(&["Person is not an id".to_string()])),
    };
    blocks[at]["chosen"] = json!(id);
    let chosen: HashMap<String, Uuid> = named(&blocks)
        .filter_map(|block| Some((block["key"].as_str()?.to_string(), id_of(&block["chosen"])?)))
        .collect();
    let waits = blocks.iter().position(|block| is(block, WAITS));
    let mut changes: Vec<Value> = changes_of(&blocks).cloned().collect();
    for change in &mut changes {
        let ready = change["of"][key.as_str()].is_string()
            && change.get("action").is_none()
            && of_keys(change).all(|(key, _)| chosen.contains_key(&key));
        if ready
            && let Some((action, sent)) =
                carry(conn, (run, user, account), ws, change, &chosen).await?
        {
            change["action"] = json!(action);
            events.extend(sent);
        }
    }
    if let Some(at) = waits {
        blocks[at]["changes"] = json!(changes);
    }
    sheet::store(conn, run, &blocks).await?;
    Ok((
        answer(run, context["journal_anchor"].as_str(), &blocks),
        events,
    ))
}

/// Takes back what the answer for `key` did, the last first.
async fn take_back(
    conn: &mut PgConnection,
    (_, user, account): Who,
    ws: &Ws,
    blocks: &mut [Value],
    at: usize,
    key: &str,
) -> Result<Events, ApiError> {
    let mut events = Events::new(account);
    let mut done: Vec<Value> = Vec::new();
    for block in blocks.iter_mut().filter(|block| is(block, WAITS)) {
        for change in block["changes"].as_array_mut().into_iter().flatten() {
            if change["of"][key].is_string()
                && let Some(action) = change.as_object_mut().and_then(|c| c.remove("action"))
            {
                done.insert(0, action);
            }
        }
    }
    if let Some(block) = blocks[at].as_object_mut() {
        block.remove("chosen");
        done.extend(block.remove("made"));
        let mut past = array(block.get("past"));
        past.extend(done.iter().cloned());
        block.insert("past".into(), json!(past));
    }
    for id in done.iter().filter_map(id_of) {
        let action = actions::locked(conn, user, account, &id.to_string()).await?;
        if action.status == actions::ActionStatus::Applied {
            let (sent, _) = executor::undo(conn, &action, ws).await.map_err(refused)?;
            events.extend(sent);
        } else if [
            actions::ActionStatus::Proposed,
            actions::ActionStatus::Failed,
        ]
        .contains(&action.status)
        {
            actions::set_status(conn, id, actions::ActionStatus::Replaced).await?;
        }
    }
    Ok(events)
}
