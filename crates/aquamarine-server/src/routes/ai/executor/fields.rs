//! What Undo leaves alone in a record that was edited after the change: each
//! field with a newer edit. The undo record keeps a digest of every field that
//! the change set, so Undo can tell those from the fields it may put back, and
//! one of all that its records hold, so that an edit that was undone is none.
use std::collections::BTreeSet;

use aquamarine_core::recurrence::excluded;
use chrono::NaiveDate;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgConnection;
use uuid::Uuid;

use super::{
    By, Failure, event_attrs, field, gone, merges, page_attrs, project_attrs, refused,
    stamp_records, stamped_kind, task_attrs, uuids,
};
use crate::ApiError;
use crate::routes::ai::{extension_tools, moved_dates};
use crate::routes::projects;
use crate::routes::tasks::{self, Ws};

/// Fields that make sense only together, so an edit of one keeps them all.
const TOGETHER: &[&[&str]] = &[
    &["status", "completed_at", "paused_at", "board_column"],
    &["page_id", "source_anchor"],
    &["parent_id", "position"],
    // A project's new name leaves its other names.
    &["name", "other_names"],
    &["scheduled_at", "time_id", "other_times"],
    &[
        "starts_at",
        "ends_at",
        "all_day",
        "timezone",
        "recurrence",
        "excluded_dates",
        "series_id",
        "original_date",
    ],
];

/// What an event's Undo never writes.
const NOT_WRITTEN: &[&str] = &["source", "task_id", "outside_from"];

/// The field of an event that holds the dates it skips.
const DATES: &str = "excluded_dates";

/// Before the name of a field of an extension's record, which may be any word.
const DATA: &str = "data.";

pub(super) fn digest(value: &Value) -> String {
    format!("{:x}", Sha256::digest(value.to_string()))
}

fn has_fields(undo: &Value) -> bool {
    matches!(
        undo["kind"].as_str(),
        Some("page" | "task" | "event" | "project" | "extension_record")
    )
}

/// The fields that `undo` puts back, by name, but for what every save of the
/// record works out by itself.
fn fields(undo: &Value, ws: &Ws) -> Map<String, Value> {
    if undo["kind"] == "extension_record" {
        let data = undo["payload"].as_object().into_iter().flatten();
        let mut out: Map<String, Value> = data
            .map(|(key, value)| (format!("{DATA}{key}"), value.clone()))
            .collect();
        let tags: BTreeSet<&str> = undo["tags"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        out.insert("tags".into(), json!(tags));
        return out;
    }
    let mut out = undo["attrs"].as_object().cloned().unwrap_or_default();
    out.retain(|key, _| !NOT_WRITTEN.contains(&key.as_str()));
    // An open task is in the inbox or planned by whether it has a time, and a
    // closed one is in the last column.
    match out.get("status").and_then(Value::as_str) {
        Some("inbox" | "planned") => {
            out.insert("status".into(), json!("open"));
        }
        Some(_) => {
            out.remove("board_column");
        }
        None => {}
    }
    if undo["kind"] == "event" && out.get("timezone").is_none_or(Value::is_null) {
        out.insert("timezone".into(), json!(ws.zone.name()));
    }
    out
}

/// `undo` with the record as it is now in place of what it was.
async fn now(conn: &mut PgConnection, ws: &Ws, undo: &Value) -> Result<Value, ApiError> {
    let id = field(undo, "id");
    let uuid = || Uuid::parse_str(&id).map_err(|_| ApiError::not_found());
    let mut out = undo.clone();
    match undo["kind"].as_str() {
        Some("page") => out["attrs"] = page_attrs(conn, uuid()?).await?,
        Some("task") => {
            let task = tasks::find(conn, ws, &id).await?;
            out["attrs"] = task_attrs(conn, &task).await?;
        }
        Some("project") => {
            out["attrs"] = project_attrs(&projects::find(conn, ws.account_id, &id).await?);
        }
        Some("event") => {
            out["attrs"] = {
                let user = Uuid::parse_str(&field(undo, "reminder_user")).ok();
                event_attrs(conn, uuid()?, user).await?
            }
        }
        _ => {
            let (payload, tags) =
                extension_tools::present(conn, ws.account_id, ws.zone, &id).await?;
            out["payload"] = payload;
            out["tags"] = json!(tags);
        }
    }
    Ok(out)
}

/// Keeps in `undo`, right after its change, what [`narrow`] reads. Each part
/// of a merge gets its own.
pub(super) async fn mark(
    conn: &mut PgConnection,
    ws: &Ws,
    undo: &mut Value,
) -> Result<(), ApiError> {
    if undo["kind"] == merges::MANY {
        for step in undo["steps"].as_array_mut().into_iter().flatten() {
            if !stamped_kind(step) {
                continue;
            }
            if let Some(records) = stamp_records(conn, ws, step, By::Saved).await? {
                step["stamp"] = json!(digest(&json!(records)));
                Box::pin(mark(conn, ws, step)).await?;
            }
        }
        return Ok(());
    }
    if let Some(records) = stamp_records(conn, ws, undo, By::Contents).await? {
        undo["contents"] = json!(digest(&json!(records)));
        // The next occurrence that completing a task made is deleted whole.
        if !uuids(undo.get("spawned")).is_empty() {
            undo["spawned_contents"] = json!(digest(&json!(records[1..])));
        }
    }
    if !has_fields(undo) {
        return Ok(());
    }
    let before = fields(undo, ws);
    let after = fields(&now(conn, ws, undo).await?, ws);
    let names: BTreeSet<&String> = before.keys().chain(after.keys()).collect();
    let set: Map<String, Value> = names
        .into_iter()
        .map(|name| (name, after.get(name).unwrap_or(&Value::Null)))
        .filter(|(name, value)| before.get(*name).unwrap_or(&Value::Null) != *value)
        .map(|(name, value)| (name.clone(), json!(digest(value))))
        .collect();
    // Kept as they are, so that Undo can take back the dates of this change alone.
    if undo["kind"] == "event" && set.contains_key(DATES) {
        undo["dates"] = after.get(DATES).cloned().unwrap_or_default();
    }
    undo["after"] = Value::Object(set);
    Ok(())
}

/// The dates that the event of `undo` skips once the change is undone, where the
/// change set no other of its times and the event was edited since: those it
/// `skips` now but for the ones that the change added, and with the ones that it
/// took out. `None` where the change set more. Refused where a date can't come
/// back, as the event doesn't repeat on it any more.
async fn dates_back(
    conn: &mut PgConnection,
    ws: &Ws,
    undo: &Value,
    (set, together): (&Map<String, Value>, &[&str]),
    skips: &Value,
) -> Result<Option<Value>, Failure> {
    let only = |name: &&str| (**name == *DATES) == set.contains_key(*name);
    let Some(after) = undo["dates"].as_str().filter(|_| together.iter().all(only)) else {
        return Ok(None);
    };
    let of = |text: &Value| excluded(text.as_str().unwrap_or_default());
    let (was, after) = (of(&undo["attrs"][DATES]), excluded(after));
    let mut dates = of(skips);
    let back: Vec<NaiveDate> = after.iter().filter(|d| !was.contains(d)).copied().collect();
    if !moved_dates::repeats_on(conn, ws, &field(undo, "id"), &back).await? {
        return Err(refused(moved_dates::DATE_GONE));
    }
    dates.retain(|day| !back.contains(day));
    dates.extend(was.iter().filter(|day| !after.contains(day)));
    dates.sort_unstable();
    dates.dedup();
    let dates: Vec<String> = dates.iter().map(NaiveDate::to_string).collect();
    Ok(Some(json!(dates.join(","))))
}

/// `undo` without the fields that were edited since, and those it leaves
/// alone, each as its record's id and its name; no undo when none of its fields is left to put back. Its records are
/// locked. Refused where what was edited isn't a field, or where the undo
/// record is from before [`mark`].
pub(super) async fn narrow(
    conn: &mut PgConnection,
    ws: &Ws,
    undo: &Value,
) -> Result<(Option<Value>, Vec<String>), Failure> {
    let edited = || refused(tasks::EDITED_SINCE);
    if undo["kind"] == merges::MANY {
        let mut steps = Vec::new();
        let mut left = Vec::new();
        for step in undo["steps"].as_array().into_iter().flatten() {
            if !stamped_kind(step) {
                steps.push(step.clone());
                continue;
            }
            let Some(records) = stamp_records(conn, ws, step, By::Saved).await? else {
                return Err(gone());
            };
            if step["stamp"] == digest(&json!(records)) {
                steps.push(step.clone());
                continue;
            }
            let (step, kept) = Box::pin(narrow(conn, ws, step)).await?;
            steps.extend(step);
            left.extend(kept);
        }
        let mut out = undo.clone();
        out["steps"] = json!(steps);
        return Ok((Some(out), left));
    }
    let held = stamp_records(conn, ws, undo, By::Contents).await?;
    if undo["contents"].is_string()
        && held
            .as_ref()
            .is_some_and(|records| undo["contents"] == digest(&json!(records)))
    {
        return Ok((Some(undo.clone()), Vec::new()));
    }
    let Some(set) = undo["after"].as_object().filter(|_| has_fields(undo)) else {
        return Err(edited());
    };
    let spawned = !uuids(undo.get("spawned")).is_empty();
    if spawned {
        // An undo record from before `contents` has when they were saved.
        let (kept, records) = match undo.get("spawned_contents") {
            Some(kept) => (kept, held),
            None => (
                &undo["spawned_stamp"],
                stamp_records(conn, ws, undo, By::Saved).await?,
            ),
        };
        if *kept != digest(&json!(records.ok_or_else(gone)?[1..])) {
            return Err(edited());
        }
    }
    let present = now(conn, ws, undo).await?;
    let (was, is) = (fields(undo, ws), fields(&present, ws));
    let value = |of: &Map<String, Value>, name: &str| of.get(name).cloned().unwrap_or_default();
    let mut seen: BTreeSet<&str> = BTreeSet::new();
    let mut back: Vec<&str> = Vec::new();
    let mut left = Vec::new();
    let mut dates = None;
    for name in set.keys().map(String::as_str) {
        if !seen.insert(name) {
            continue;
        }
        let alone = [name];
        let group = TOGETHER
            .iter()
            .find(|names| names.contains(&name))
            .map_or(&alone[..], |names| names);
        seen.extend(group);
        let untouched = |name: &&str| {
            let expected = set.get(*name).cloned();
            let expected = expected.unwrap_or_else(|| json!(digest(&value(&was, name))));
            expected == digest(&value(&is, name))
        };
        if group.iter().all(untouched) {
            back.extend(
                group
                    .iter()
                    .filter(|name| was.contains_key(**name) || is.contains_key(**name)),
            );
        } else if undo["kind"] == "event"
            && group.contains(&DATES)
            && let skips = value(&is, DATES)
            && let Some(after) = dates_back(conn, ws, undo, (set, group), &skips).await?
        {
            // Only what the change did to the dates, so an edit of the rest stays.
            if after != skips {
                back.push(DATES);
            }
            dates = Some(after);
        } else if group
            .iter()
            .any(|name| value(&was, name) != value(&is, name))
        {
            left.push(format!("{} {}", field(undo, "id"), group[0]));
        }
    }
    // Without its task open again, the next occurrence stays too.
    if spawned && set.contains_key("status") && !back.contains(&"status") {
        return Err(edited());
    }
    // Undo of a handoff also stops the run it started.
    let stops = left.is_empty() && undo.get("run").is_some();
    if back.is_empty() && !spawned && !stops {
        return Ok((None, left));
    }
    let mut out = undo.clone();
    match undo["kind"].as_str() {
        Some("extension_record") => {
            out["payload"] = present["payload"].clone();
            for name in back.iter().filter_map(|name| name.strip_prefix(DATA)) {
                match undo["payload"].get(name) {
                    Some(value) => out["payload"][name] = value.clone(),
                    None => {
                        out["payload"].as_object_mut().map(|data| data.remove(name));
                    }
                }
            }
            if !back.contains(&"tags") {
                out.as_object_mut().map(|out| out.remove("tags"));
            }
        }
        kind => {
            // The undo of a task or a project writes every field.
            let mut attrs = match kind {
                Some("task" | "project") => {
                    present["attrs"].as_object().cloned().unwrap_or_default()
                }
                _ => Map::new(),
            };
            for name in back {
                attrs.insert(name.into(), undo["attrs"][name].clone());
            }
            if let Some(dates) = dates.filter(|_| attrs.contains_key(DATES)) {
                attrs.insert(DATES.into(), dates);
            }
            out["attrs"] = Value::Object(attrs);
        }
    }
    Ok((Some(out), left))
}
