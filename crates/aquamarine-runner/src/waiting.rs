//! The note writes that "Save at once" workflow runs left waiting for a
//! device that holds the notes key, built, sealed and applied here as
//! `applyWaiting` in `clients/app/src/ai_session.ts` and `sealedNote` in
//! `store.ts` do it. The text helpers are `aquamarine_core::note_write`.
use std::collections::HashMap;
use std::time::{Duration, Instant};

use aquamarine_core::crypto;
use aquamarine_core::note_write::{derived_fields, log, render_template, with_section};
use chrono::{DateTime, NaiveDate};
use reqwest::StatusCode;
use serde_json::{Value, json};

use crate::api::{self, Api};
use crate::keys::Keys;
use crate::notes::{self, Listed};

const WRITES: [&str; 5] = [
    "notes_create",
    "notes_append",
    "notes_upsert",
    "notes_replace_section",
    "notes_update",
];
/// How long a change the server refused waits before it is tried again.
const PARKED_RETRY: Duration = Duration::from_secs(5 * 60);
const DAILY_FOLDER: &str = "Daily notes";
const DAILY_TEMPLATE: &str = "Daily note";
/// Where a workflow's new note goes when it names no folder (pages.rs).
const SYSTEM_FOLDER: &str = "System";

/// Why a change was not applied.
enum Refusal {
    /// Not sent, or the answer was lost: tried on the next pass.
    Unreachable,
    /// Refused for now: tried again after `PARKED_RETRY`.
    Later,
    /// Can never be applied, so it is skipped and the server drops its text.
    Final,
    /// Another device decided it, or its note changed: `now` is the change
    /// as the server has it.
    Conflict(Value),
    /// The note changed after the run read it.
    ReadStale,
}

fn refusal(e: &api::Error) -> Refusal {
    match e.status {
        None => Refusal::Unreachable,
        Some(StatusCode::UNPROCESSABLE_ENTITY) => Refusal::Final,
        Some(StatusCode::CONFLICT) if e.body.get("action").is_some_and(Value::is_object) => {
            Refusal::Conflict(e.body["action"].clone())
        }
        Some(_) => Refusal::Later,
    }
}

/// The ids of changes refused for now, with when each is tried again.
pub type Parked = HashMap<String, Instant>;

/// The notes, folders and templates this pass reads, with sealed titles
/// opened.
struct Workspace {
    listed: Vec<Listed>,
    titles: HashMap<String, String>,
}

impl Workspace {
    async fn read(api: &Api, keys: &Keys) -> api::Result<Self> {
        let mut listed = notes::list_all(api).await?;
        // Newest first, as the app's page list.
        listed.reverse();
        let titles = notes::sealed_titles(api, keys)
            .await?
            .into_iter()
            .map(|(id, title, _)| (id, title))
            .collect();
        Ok(Self { listed, titles })
    }

    fn title<'a>(&'a self, page: &'a Listed) -> &'a str {
        self.titles
            .get(&page.id)
            .map(String::as_str)
            .or(page.title.as_deref())
            .unwrap_or("")
    }

    /// `pageByTitle`: the newest note or template with this title.
    fn by_title(&self, title: &str) -> Option<&Listed> {
        let wanted = title.trim().to_lowercase();
        self.listed
            .iter()
            .find(|p| p.kind == "page" && self.title(p).to_lowercase() == wanted)
    }
}

/// Applies the waiting note writes, oldest first. One that can never be
/// applied is skipped; one refused for another reason waits `PARKED_RETRY`;
/// one that could not be sent waits for the next pass. None of these stops
/// the ones after it.
pub async fn apply(api: &Api, keys: &Keys, parked: &mut Parked) -> Result<(), String> {
    if !keys.sealed() {
        return Ok(());
    }
    let waiting = list(api).await.map_err(|e| e.to_string())?;
    if waiting.is_empty() {
        return Ok(());
    }
    let mut ws = Workspace::read(api, keys)
        .await
        .map_err(|e| e.to_string())?;
    let now = Instant::now();
    parked.retain(|_, until| *until > now);
    for action in waiting {
        let id = text(&action, "id").to_string();
        if text(&action, "status") != "proposed"
            || !WRITES.contains(&text(&action, "tool"))
            || parked.contains_key(&id)
        {
            continue;
        }
        let park = |parked: &mut Parked| {
            parked.insert(id.clone(), Instant::now() + PARKED_RETRY);
        };
        match accept(api, keys, &ws, &action).await {
            Ok(created) => {
                parked.remove(&id);
                // A later change to the same day's note must find this one.
                if created {
                    ws = Workspace::read(api, keys)
                        .await
                        .map_err(|e| e.to_string())?;
                }
            }
            Err(Refusal::Conflict(now)) => {
                let auto = now.get("auto_apply").and_then(Value::as_bool) == Some(true);
                if text(&now, "status") == "proposed" && auto {
                    park(parked);
                }
            }
            Err(Refusal::Final) => {
                if api
                    .post(&format!("/ai/actions/{id}/reject"), &json!({}))
                    .await
                    .is_err()
                {
                    park(parked);
                }
            }
            Err(Refusal::Unreachable) => {}
            Err(Refusal::Later | Refusal::ReadStale) => park(parked),
        }
    }
    Ok(())
}

async fn list(api: &Api) -> api::Result<Vec<Value>> {
    Ok(api
        .get("/ai/actions?auto_apply=1")
        .await?
        .as_array()
        .cloned()
        .unwrap_or_default())
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or("")
}

/// Accepts one change; true when it made a note. A device run's change
/// refused because its note changed after the run read it is asked for
/// again once: accepting an earlier change of the same run moves the time
/// the server keeps for it.
async fn accept(api: &Api, keys: &Keys, ws: &Workspace, action: &Value) -> Result<bool, Refusal> {
    match accept_once(api, keys, ws, action).await {
        Err(Refusal::ReadStale) => {
            let fresh = list(api)
                .await
                .map_err(|_| Refusal::ReadStale)?
                .into_iter()
                .find(|a| text(a, "id") == text(action, "id"))
                .ok_or(Refusal::ReadStale)?;
            let read = |a: &Value| {
                a.get("read_updated_at")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            };
            if read(&fresh).is_none() || read(&fresh) == read(action) {
                return Err(Refusal::ReadStale);
            }
            accept_once(api, keys, ws, &fresh).await
        }
        other => other,
    }
}

async fn accept_once(
    api: &Api,
    keys: &Keys,
    ws: &Workspace,
    action: &Value,
) -> Result<bool, Refusal> {
    let path = format!("/ai/actions/{}/apply", text(action, "id"));
    let mut sealed = seal(api, keys, ws, action).await?;
    let created = sealed.get("created").is_some();
    match api.post(&path, &json!({ "sealed": sealed })).await {
        Ok(_) => return Ok(created),
        Err(e) => match refusal(&e) {
            // The note changed between the read and the accept: once more.
            Refusal::Conflict(now) if !created && text(&now, "status") == "proposed" => {}
            other => return Err(other),
        },
    }
    sealed = seal(api, keys, ws, action).await?;
    let created = sealed.get("created").is_some();
    match api.post(&path, &json!({ "sealed": sealed })).await {
        Ok(_) => Ok(created),
        Err(e) => Err(refusal(&e)),
    }
}

fn arg<'a>(action: &'a Value, key: &str) -> &'a str {
    action["arguments"]
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
}

fn strings(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect()
}

/// A UUID v4, as `crypto.randomUUID()` makes the id of a new note.
fn new_id() -> String {
    let mut b = *crypto::random::<16>();
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    )
}

/// `sealing.note`: the note sealed whole, with what the server would have
/// parsed from its body.
fn sealed_note(
    keys: &Keys,
    id: &str,
    title: &str,
    body: &str,
    tags: Vec<String>,
) -> Result<Value, Refusal> {
    let (ciphertext, key_version) = keys.seal_page(id, title, body).ok_or(Refusal::Later)?;
    let parsed = derived_fields(body);
    let mut names = tags;
    for tag in parsed.tags {
        if !names.contains(&tag) {
            names.push(tag);
        }
    }
    Ok(json!({
        "id": id,
        "ciphertext": ciphertext,
        "key_version": key_version,
        "category": parsed.category,
        "date": parsed.date,
        "tag_names": names,
    }))
}

fn same_instant(a: &str, b: &str) -> bool {
    let at = |s: &str| {
        DateTime::parse_from_rfc3339(s)
            .ok()
            .map(|t| t.timestamp_millis())
    };
    at(a).is_some() && at(a) == at(b)
}

/// The day a `notes_append` names with `date`. "today" is the day the
/// change was proposed, in the member's time zone, which the server writes
/// `created_at` in.
fn daily_date(action: &Value) -> Result<String, Refusal> {
    let date = arg(action, "date").trim();
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    let parts: Vec<&str> = date.split('-').collect();
    if let [y, m, d] = parts[..]
        && y.len() == 4
        && m.len() == 2
        && d.len() == 2
        && digits(y)
        && digits(m)
        && digits(d)
    {
        return Ok(date.to_string());
    }
    if !date.eq_ignore_ascii_case("today") {
        return Err(Refusal::Later);
    }
    text(action, "created_at")
        .get(..10)
        .map(str::to_string)
        .ok_or(Refusal::Later)
}

/// The note a change writes, built and sealed here.
async fn seal(api: &Api, keys: &Keys, ws: &Workspace, action: &Value) -> Result<Value, Refusal> {
    let tool = text(action, "tool");
    if tool == "notes_create" {
        let tags = strings(action["arguments"].get("tags"));
        let mut note = sealed_note(
            keys,
            &new_id(),
            arg(action, "title"),
            arg(action, "body"),
            tags,
        )?;
        note["created"] = json!(true);
        let kind = arg(action, "kind");
        if action.get("workflow_name").is_some_and(Value::is_string)
            && arg(action, "parent_id").is_empty()
            && kind != "folder"
            && kind != "section"
        {
            file_in(keys, ws, &mut note, SYSTEM_FOLDER)?;
        }
        return Ok(note);
    }
    let by_id = arg(action, "id");
    let mut date = String::new();
    let id = if by_id.is_empty() {
        date = daily_date(action)?;
        match ws.by_title(&date) {
            Some(known) if !known.template => known.id.clone(),
            _ => return daily_note(api, keys, ws, &date, action).await,
        }
    } else {
        by_id.to_string()
    };
    let page = notes::load(api, keys, &id).await.map_err(|e| refusal(&e))?;
    let page = match page {
        Some(page) if !(by_id.is_empty() && page.archived) => page,
        _ if by_id.is_empty() => {
            return daily_note(api, keys, ws, &date, action).await;
        }
        _ => return Err(Refusal::Final),
    };
    let Some(old) = page.body.as_deref() else {
        return Err(Refusal::Later);
    };
    let updated_at = page.updated_at.clone().unwrap_or_default();
    if let Some(read) = action.get("read_updated_at").and_then(Value::as_str)
        && !by_id.is_empty()
        && !same_instant(read, &updated_at)
    {
        return Err(Refusal::ReadStale);
    }
    let mut title = page.title.clone();
    let mut tags = page.tags.clone();
    let body = match tool {
        "notes_update" => {
            let args = &action["arguments"];
            if let Some(t) = args.get("title").and_then(Value::as_str) {
                title = t.to_string();
            }
            if args.get("tags").is_some_and(Value::is_array) {
                tags = strings(args.get("tags"));
            }
            args.get("body")
                .and_then(Value::as_str)
                .unwrap_or(old)
                .to_string()
        }
        _ => written(action, old, &title)?,
    };
    let mut note = sealed_note(keys, &id, &title, &body, tags)?;
    note["base_updated_at"] = json!(updated_at);
    Ok(note)
}

/// What a section edit, an upsert or an append leaves `old`, the body of
/// the note titled `title`, as. Dates without a year are read from the day
/// the change was proposed; the runner does not know the member's date
/// order, so only a numeric date with a part over 12 counts as a day.
fn written(action: &Value, old: &str, title: &str) -> Result<String, Refusal> {
    let today = text(action, "created_at")
        .get(..10)
        .and_then(|day| NaiveDate::parse_from_str(day, "%Y-%m-%d").ok())
        .ok_or(Refusal::Later)?;
    let cx = log::Context {
        today,
        month_first: None,
        title,
    };
    Ok(match text(action, "tool") {
        "notes_replace_section" => with_section(old, arg(action, "heading"), arg(action, "text"))
            .map_err(|_| Refusal::Final)?,
        "notes_upsert" => {
            let entries = strings(action["arguments"].get("entries"));
            log::upsert(old, arg(action, "section"), &entries, &cx).body
        }
        _ => log::append(old, arg(action, "text"), &cx).body,
    })
}

/// A day's note that does not exist yet, whole: the template, then what the
/// change adds.
/// The server makes it with the accept, in the daily notes folder. A
/// runner cannot write pages, so a missing folder is sealed here and sent
/// with the note for the server to make first.
async fn daily_note(
    api: &Api,
    keys: &Keys,
    ws: &Workspace,
    date: &str,
    action: &Value,
) -> Result<Value, Refusal> {
    let template = ws
        .listed
        .iter()
        .find(|p| p.kind == "page" && p.template && ws.title(p) == DAILY_TEMPLATE);
    let start = match template {
        Some(t) => notes::load(api, keys, &t.id)
            .await
            .map_err(|e| refusal(&e))?
            .and_then(|t| t.body)
            .filter(|b| !b.is_empty())
            .map(|b| render_template(&b, date, date))
            .unwrap_or_default(),
        None => String::new(),
    };
    let body = written(action, &start, date)?;
    let mut note = sealed_note(keys, &new_id(), date, &body, Vec::new())?;
    note["created"] = json!(true);
    file_in(keys, ws, &mut note, DAILY_FOLDER)?;
    Ok(note)
}

/// Puts a new sealed note in the top-level folder titled `title`, or in a
/// new one sealed here that the server makes with the note.
fn file_in(keys: &Keys, ws: &Workspace, note: &mut Value, title: &str) -> Result<(), Refusal> {
    let folder = ws.listed.iter().find(|p| {
        p.kind == "folder" && p.parent_id.is_none() && !p.template && ws.title(p) == title
    });
    match folder {
        Some(folder) => note["parent_id"] = json!(folder.id),
        None => {
            let id = new_id();
            let (ciphertext, key_version) = keys.seal_page(&id, title, "").ok_or(Refusal::Later)?;
            note["folder"] =
                json!({ "id": id, "ciphertext": ciphertext, "key_version": key_version });
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use zeroize::Zeroizing;

    #[tokio::test]
    async fn a_workflows_new_note_with_no_folder_goes_in_system() {
        let keys = Keys {
            account_id: "acct".into(),
            pages: HashMap::from([(1, Zeroizing::new(vec![7u8; 32]))]),
            records: HashMap::new(),
        };
        let ws = Workspace {
            listed: Vec::new(),
            titles: HashMap::new(),
        };
        let api = Api::new(api::client(), "http://127.0.0.1:9", "token");
        let create = |extra: Value| {
            let mut action =
                json!({ "tool": "notes_create", "arguments": { "title": "Log", "body": "Text" } });
            if let (Some(action), Some(extra)) = (action.as_object_mut(), extra.as_object()) {
                action.extend(extra.clone());
            }
            action
        };
        let Ok(filed) = seal(
            &api,
            &keys,
            &ws,
            &create(json!({ "workflow_name": "Diary" })),
        )
        .await
        else {
            panic!("the note was not sealed");
        };
        let folder = &filed["folder"];
        let opened = folder["id"]
            .as_str()
            .and_then(|id| keys.open_page(id, 1, folder["ciphertext"].as_str()?));
        assert_eq!(opened, Some(json!({ "title": "System", "body": "" })));
        assert!(filed.get("parent_id").is_none());

        let mut named = create(json!({ "workflow_name": "Diary" }));
        named["arguments"]["parent_id"] = json!("folder-1");
        for action in [create(json!({})), named] {
            let Ok(note) = seal(&api, &keys, &ws, &action).await else {
                panic!("the note was not sealed");
            };
            assert!(note.get("folder").is_none() && note.get("parent_id").is_none());
        }
    }
}
