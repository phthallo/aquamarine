//! What the client (`clients/app/src/wasm_runs.ts`) needs for an AI run that
//! it drives itself where notes are end-to-end encrypted. Its own module, so
//! that no start of the app loads it. It also reads the action items of an
//! event's meeting notes (`clients/app/src/action_items.ts`), merges two
//! records (`clients/app/src/merging.ts`), and saves the records of end-to-end
//! encrypted collections made without an extension
//! (`clients/app/src/extensions/own_sealed.ts`), and finds what comes close to a
//! search on this device (`clients/app/src/close_matches.ts`). Values are JSON; input that
//! can't be read finds nothing.
use std::collections::HashMap;

use aquamarine_core::browser_task::{self, driver::Driver, results, turn};
use aquamarine_core::dates::DateOrder;
use aquamarine_core::folder_habits::{Habits, Opened};
use aquamarine_core::identity::{self, Later, Merges, Record, Shared, Why};
use aquamarine_core::meetings::{self, Made};
use aquamarine_core::note_agents::{in_place, passes};
use aquamarine_core::note_search::{self, Query, Scan};
use aquamarine_core::own_collections::{self, Kind, Shape, Step};
use aquamarine_core::people;
use aquamarine_core::pictures::{self, Opened as OpenedPicture};
use chrono::{DateTime, NaiveDate};
use serde_json::{Map, Value, json};
use wasm_bindgen::JsError;
use wasm_bindgen::prelude::wasm_bindgen;

/// The records that come close to `query`, as `GET /search` finds them on the
/// server (views/close.rs). Records come as their `titles` and `texts`, one
/// section after another, with the number in each as `sections`, each in the
/// order that equal matches keep. `daily` is 1 for a note, which a date for a
/// title makes a daily note. Answers JSON: for each section the best `limit` as
/// `{n, words}`, the record's place among all and the words of its text that
/// matched, empty when the title has as many of the query's.
#[wasm_bindgen]
pub fn close_matches(
    query: &str,
    order: &str,
    limit: usize,
    sections: Vec<u32>,
    titles: Vec<String>,
    texts: Vec<String>,
    daily: Vec<u8>,
) -> String {
    let Some(query) = Query::close(query, DateOrder::of_format(order)) else {
        return "[]".into();
    };
    let mut records = titles.iter().zip(&texts).zip(&daily).enumerate();
    let found = sections.into_iter().map(|count| {
        let mut scan = Scan::new(&query);
        for (n, ((title, text), daily)) in records.by_ref().take(count as usize) {
            scan.add(n, title, text, *daily == 1);
        }
        let (found, weights) = scan.ranked();
        let found = found.into_iter().take(limit).map(|n| {
            let words = note_search::matched(&query, &weights, &titles[n], &texts[n]);
            json!({ "n": n, "words": words.join(" ") })
        });
        found.collect::<Value>()
    });
    found.collect::<Value>().to_string()
}

/// The open action items of a note as `meetings_tasks` reads them
/// (action_items.ts): `members` is a JSON array of `{user_id, name}`, and
/// `titles` one of the titles of the note's tasks. `task` is the id of the
/// task the item's line links, and `make` whether a task would be made for it.
#[wasm_bindgen]
pub fn action_items(body: &str, today: &str, order: &str, members: &str, titles: &str) -> String {
    let Ok(today) = NaiveDate::parse_from_str(today, "%Y-%m-%d") else {
        return "[]".into();
    };
    let members: Vec<Value> = serde_json::from_str(members).unwrap_or_default();
    let titles: Vec<String> = serde_json::from_str(titles).unwrap_or_default();
    let name = |m: &Value| m["name"].as_str().unwrap_or_default().to_string();
    let members: Vec<(String, &Value)> = members.iter().map(|m| (name(m), &m["user_id"])).collect();
    let member =
        |owner: &str| people::member_named(&members, |(name, _)| name, owner).map(|(_, id)| *id);
    let known = titles.iter().map(|t| t.to_lowercase()).collect();
    let found = meetings::open_items(body, today, DateOrder::of_format(order), member, known);
    let items: Vec<Value> = found
        .into_iter()
        .map(|listed| {
            json!({
                "title": listed.title,
                "what": listed.item.what,
                "owner": listed.item.owner,
                "due_on": listed.item.due_on.map(|d| d.to_string()),
                "make": listed.made == Made::No,
                "task": match listed.made {
                    Made::Linked(id) => Some(id),
                    _ => None,
                },
            })
        })
        .collect();
    Value::Array(items).to_string()
}

/// The request that reads a message's pictures (device_loop.ts), or nothing
/// when none could be opened. The first `own` are the message's. `opened` is a JSON array of `pictures::Opened`.
#[wasm_bindgen]
pub fn pictures_body(
    kind: &str,
    model: &str,
    question: &str,
    own: usize,
    opened: &str,
) -> Option<String> {
    let opened: Vec<OpenedPicture> = serde_json::from_str(opened).unwrap_or_default();
    pictures::reader_body(kind, model, question, own, &opened).map(|body| body.to_string())
}

/// Whether a provider's error to that request says that the model takes no
/// pictures.
#[wasm_bindgen]
pub fn pictures_refused(status: u16, body: &str) -> bool {
    pictures::refused(status, body)
}

/// Whether the model's answer to it says that it got none.
#[wasm_bindgen]
pub fn pictures_unseen(answer: &str) -> bool {
    pictures::answered_unseen(answer)
}

/// What the run with tools is given of them. `blind` names a model that takes
/// no pictures.
#[wasm_bindgen]
pub fn pictures_told(answer: Option<String>, blind: Option<String>, opened: &str) -> String {
    let opened: Vec<OpenedPicture> = serde_json::from_str(opened).unwrap_or_default();
    pictures::told(answer.as_deref(), blind.as_deref(), &opened)
}

/// A browser task that this app runs.
#[wasm_bindgen]
pub struct BrowserTaskDriver(Driver);

#[wasm_bindgen]
impl BrowserTaskDriver {
    /// `start` is `{ run, title, sites, own }` and `now` milliseconds since
    /// 1970. Fails on anything else.
    #[wasm_bindgen(constructor)]
    pub fn new(start: &str, now: f64) -> Result<BrowserTaskDriver, JsError> {
        Driver::new(start, now as i64)
            .map(Self)
            .ok_or_else(|| JsError::new("not a browser task"))
    }

    /// `Driver::step`: what happened and what comes of it.
    pub fn step(&mut self, happened: &str, now: f64) -> String {
        self.0.step(happened, now as i64).to_string()
    }

    /// The sites and choices the task starts with, for the model.
    pub fn choices(&self) -> String {
        self.0.choices()
    }
}

/// What a browser task's model is told first: `{ system, tools }`.
#[wasm_bindgen]
pub fn browser_task_offer() -> String {
    json!({ "system": turn::SYSTEM, "tools": browser_task::tools() }).to_string()
}

/// `turn::shorten` of a transcript, an array of messages.
#[wasm_bindgen]
pub fn browser_task_shorten(transcript: &str) -> String {
    let mut transcript: Vec<Value> = serde_json::from_str(transcript).unwrap_or_default();
    turn::shorten(&mut transcript);
    json!(transcript).to_string()
}

/// `results::place`: a canvas's body with the `cards` (an array of Markdown)
/// in a group named `title`, or an empty string when `body` is no canvas.
#[wasm_bindgen]
pub fn browser_task_place(body: &str, title: &str, cards: &str) -> String {
    let cards: Vec<String> = serde_json::from_str(cards).unwrap_or_default();
    results::place(body, title, &cards).unwrap_or_default()
}

/// `passes::over`: what a notes agent's rule pass `tool` proposes over the
/// notes this app opened (device_passes.ts), `opened` being a
/// `passes::Opened`. Answers an array of `passes::Proposal`.
#[wasm_bindgen]
pub fn note_pass(tool: &str, opened: &str) -> String {
    let opened = serde_json::from_str(opened).unwrap_or_default();
    json!(passes::over(tool, opened)).to_string()
}

/// What a capture run in this app is told of its folders and notes
/// (folder_habits.ts), `opened` being a `folder_habits::Opened`. Answers an
/// array of `folder_habits::Place`, with what the titles alone say.
#[wasm_bindgen]
pub fn filing_places(opened: &str) -> String {
    let opened: Opened = serde_json::from_str(opened).unwrap_or_default();
    json!(Habits::new(&opened).places(true)).to_string()
}

/// `Habits::settle`: what a new note titled `title` gets, in the folder
/// `chosen` if the run named one.
#[wasm_bindgen]
pub fn filing_settled(opened: &str, chosen: Option<String>, title: &str) -> String {
    let opened: Opened = serde_json::from_str(opened).unwrap_or_default();
    json!(Habits::new(&opened).settle(chosen.as_deref(), title)).to_string()
}

/// `passes::replace_line`: fails with why the line can't be changed.
#[wasm_bindgen]
pub fn note_replace_line(body: &str, line: &str, text: &str) -> Result<String, JsError> {
    passes::replace_line(body, line, text).map_err(JsError::new)
}

/// `in_place::selection`: the lines of blocks `from` to `to` of `body`.
/// Fails with why there are none.
#[wasm_bindgen]
pub fn ask_selection(body: &str, from: usize, to: usize) -> Result<String, JsError> {
    in_place::selection(body, from, to).map_err(JsError::new)
}

/// `in_place::prompt`: what an agent asked about `lines` is told after its
/// instructions. An empty `ask` is none.
#[wasm_bindgen]
pub fn ask_prompt(title: &str, id: &str, ask: &str, lines: &str) -> String {
    in_place::prompt(title, id, Some(ask).filter(|a| !a.is_empty()), lines)
}

/// `in_place::changed`: fails with why the agent can't propose the change.
#[wasm_bindgen]
pub fn ask_changed(
    body: &str,
    lines: &str,
    tool: &str,
    line: &str,
    text: &str,
) -> Result<String, JsError> {
    in_place::changed(body, lines, tool, (line, text)).map_err(JsError::new)
}

/// `in_place::insert_after`: fails with why the text can't be added.
#[wasm_bindgen]
pub fn note_insert_after(body: &str, after: &str, text: &str) -> Result<String, JsError> {
    in_place::insert_after(body, after, text).map_err(JsError::new)
}

// Two records that are one person, organisation, place or project (merges.ts
// and same_person.ts), by the rules that the server applies to plain ones.

fn read(json: &str) -> Value {
    serde_json::from_str(json).unwrap_or_default()
}

/// `identity::merged_with`: what `into` gets of `from`, and what Undo needs.
/// `over` names a list that would be longer than `most` lets it.
#[wasm_bindgen]
pub fn merge_records(from: &str, into: &str, id: &str, take: &str, most: &str) -> String {
    let (from, data, most) = (read(from), read(into), read(most));
    let take: Vec<String> = serde_json::from_str(take).unwrap_or_default();
    let changed = identity::merged_with(&from, Record { id, data: &data }, &take);
    let over = changed
        .iter()
        .find(|(field, value)| identity::over(field, value, &most));
    json!({
        "undo": identity::undo_data(&data, &changed, &take),
        "over": over.map(|(field, _)| field),
        "changed": changed,
    })
    .to_string()
}

/// `identity::undone`: `later` is an array of `{ undo, from }`, and the answer
/// has the `undo` of each without this merge.
#[wasm_bindgen]
pub fn undo_merge(undo: &str, into: &str, id: &str, later: &str) -> String {
    let data = read(into);
    let part = |merge: &Value| Later {
        undo: merge["undo"].clone(),
        from: merge["from"].clone(),
    };
    let later = read(later);
    let mut later: Vec<Later> = later.as_array().into_iter().flatten().map(part).collect();
    let (back, left) = identity::undone(&read(undo), Record { id, data: &data }, &mut later);
    let later: Vec<Value> = later.into_iter().map(|merge| merge.undo).collect();
    json!({ "back": back, "left": left, "later": later }).to_string()
}

/// `identity::folded`.
#[wasm_bindgen]
pub fn fold_change(sent: &str, into: &str, id: &str, most: &str) -> String {
    let data = read(into);
    let (changed, left) = identity::folded(&read(sent), Record { id, data: &data }, &read(most));
    json!({ "changed": changed, "left": left }).to_string()
}

/// `identity::pairs`: `records` is an array of `[id, data]`, `elsewhere` one of
/// data and `apart` one of `[id, id]`.
#[wasm_bindgen]
pub fn same_pairs(records: &str, elsewhere: &str, apart: &str) -> String {
    let records: Vec<(String, Value)> = serde_json::from_str(records).unwrap_or_default();
    let elsewhere: Vec<Value> = serde_json::from_str(elsewhere).unwrap_or_default();
    let apart = serde_json::from_str(apart).unwrap_or_default();
    let pairs = identity::pairs(&records, &elsewhere, &apart);
    let pairs = pairs.into_iter().map(|pair| {
        let (why, network, name) = match pair.why {
            Why::Shared(Shared::FullName) => ("name", String::new(), String::new()),
            Why::Shared(Shared::Email(email)) => ("email", String::new(), email),
            Why::Shared(Shared::GithubName(name)) => ("account", "github".into(), name),
            Why::Account(network, name) => ("account", network, name),
        };
        json!({ "from": pair.from, "into": pair.into, "why": why, "network": network, "name": name })
    });
    Value::Array(pairs.collect()).to_string()
}

/// `Merges::follow` over `rows`, an array of `[id, data]`. `merges` is one of
/// `[from, into]`.
#[wasm_bindgen]
pub fn follow_links(merges: &str, rows: &str) -> String {
    let merges = Merges::new(serde_json::from_str::<Vec<_>>(merges).unwrap_or_default());
    let mut rows: Vec<(String, Value)> = serde_json::from_str(rows).unwrap_or_default();
    for (id, data) in &mut rows {
        merges.follow(id, data);
    }
    json!(rows).to_string()
}

/// `Merges::unfollow`.
#[wasm_bindgen]
pub fn unfollow_links(merges: &str, id: &str, stored: &str, sent: &str) -> String {
    let merges = Merges::new(serde_json::from_str::<Vec<_>>(merges).unwrap_or_default());
    let mut sent = read(sent);
    merges.unfollow(id, &read(stored), &mut sent);
    sent.to_string()
}

/// An own collection's fields from what `GET /collections` says of it.
fn own_shape(collection: &str) -> Result<Shape, JsError> {
    let own: Value = serde_json::from_str(collection)?;
    let declaration = json!({ "collections": { own_collections::COLLECTION: own } });
    Shape::of(own["name"].as_str().unwrap_or_default(), &declaration)
        .ok_or_else(|| JsError::new("The collection could not be read"))
}

/// By reference, what each person is called and when they were last saved.
fn own_names(names: &str) -> Result<HashMap<String, (String, String)>, JsError> {
    Ok(serde_json::from_str(names)?)
}

/// `Shape::settle`: what a write of `sent` leaves in a record of an
/// end-to-end encrypted own collection that holds `stored`. `names` is what
/// [`own_names`] reads. Fails with why it can't be saved.
#[wasm_bindgen]
pub fn own_settle(
    collection: &str,
    stored: &str,
    sent: &str,
    names: &str,
) -> Result<String, JsError> {
    let names = own_names(names)?;
    own_shape(collection)?
        .settle(
            &serde_json::from_str(stored)?,
            serde_json::from_str(sent)?,
            &|reference| Some(names.get(reference)?.0.clone()),
        )
        .map(|data| json!(data).to_string())
        .map_err(|wrong| JsError::new(&wrong.join(". ")))
}

/// What the `remove`, `restore` and `change` of a `PATCH /collections/:id` do
/// to the `records` of an end-to-end encrypted own collection, an array of
/// `{id, updated_at, data}`. Answers the fields the values go `into`, the new
/// `data` of each record that changes by its id in `records`, and what would
/// no longer be seen, as `dry` does for a plain one: `values` and the first
/// three `titles`.
#[wasm_bindgen]
pub fn own_convert(
    collection: &str,
    ops: &str,
    records: &str,
    names: &str,
) -> Result<String, JsError> {
    let mut shape = own_shape(collection)?;
    let names = own_names(names)?;
    let ops: Value = serde_json::from_str(ops)?;
    let records: Vec<Value> = serde_json::from_str(records)?;
    let list = |key: &str| ops[key].as_array().cloned().unwrap_or_default();
    let text = |value: &Value| value.as_str().unwrap_or_default().to_string();
    let wrong = |error: String| JsError::new(&error);
    let mut steps = Vec::new();
    // The order of the server (`routes::collections::apply`). The time of a
    // removal is the server's too, and no step reads it.
    for id in list("remove") {
        steps.extend(shape.remove(&text(&id), "").map_err(wrong)?);
    }
    for id in list("restore") {
        steps.extend(shape.restore(&text(&id), "").map_err(wrong)?);
    }
    for change in list("change") {
        if let Some(kind) = change["type"].as_str() {
            let kind = Kind::parse(kind).map_err(wrong)?;
            let field = text(&change["field"]);
            steps.extend(
                shape
                    .retype(&field, kind, "")
                    .map_err(wrong)?
                    .map(|(_, step)| step),
            );
        }
    }
    let into: Vec<&str> = steps.iter().filter_map(Step::into).collect();
    let (mut values, mut titles) = (0, Vec::new());
    let mut changed = Map::new();
    let time = |text: &str| {
        DateTime::parse_from_rfc3339(text)
            .map(|at| own_collections::stamp(at.naive_utc()))
            .unwrap_or_default()
    };
    // As the server's `run` tells it: somebody who isn't found may have been.
    let renamed = |reference: &str, at: &str| {
        names
            .get(reference)
            .is_none_or(|(_, saved)| time(saved).as_str() > at)
    };
    for record in &records {
        let before = record["data"].as_object().cloned().unwrap_or_default();
        let saved = time(record["updated_at"].as_str().unwrap_or_default());
        let mut data = before.clone();
        let mut unseen = 0;
        for step in &steps {
            let names = |reference: &str| Some(names.get(reference)?.0.clone());
            unseen += usize::from(step.run(&mut data, &saved, &names, &renamed));
        }
        if unseen > 0 {
            values += unseen;
            if titles.len() < 3 {
                titles.extend(before.get(own_collections::TITLE).cloned());
            }
        }
        if data != before {
            changed.insert(text(&record["id"]), json!(data));
        }
    }
    Ok(json!({ "into": into, "records": changed, "values": values, "titles": titles }).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_person_renamed_since_the_type_changed_stays_linked() {
        let field = |kind: Value| json!({ "property": kind, "at": "2027-01-10T00:00:00.000000Z", "after": "title", "into": "who_2" });
        let own = json!({
            "name": "Lent books", "listing": { "singular": "book", "icon": "book", "title": "title" },
            "schema": { "properties": { "title": { "type": "string", "title": "Book" }, "who_2": { "type": "string", "title": "Who" } } },
            "order": ["title", "who_2"],
            "removed": { "who": field(json!({ "type": "string", "title": "Who", "x-ref": "people" })) },
        });
        let record = json!([{ "id": "r", "updated_at": "2027-01-12T00:00:00.000Z",
            "data": { "title": "Dune", "who": "people/1", "who_2": "Lee" } }]);
        let convert = |saved: &str| -> Value {
            let names = json!({ "people/1": ["Leo", saved] });
            let done = own_convert(
                &own.to_string(),
                r#"{"restore":["who"]}"#,
                &record.to_string(),
                &names.to_string(),
            );
            serde_json::from_str(&done.unwrap_or_default()).expect("JSON")
        };
        assert_eq!(convert("2027-01-11T00:00:00.000Z")["records"], json!({}));
        let edited = convert("2027-01-09T00:00:00.000Z");
        assert_eq!(edited["records"]["r"]["who"], json!("Lee"));
    }
}
