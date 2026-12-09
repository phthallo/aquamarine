//! The notes a run reads, chosen and cut as `notesSince`, `deviceContext`,
//! `memoryNotes` and `sealedMemory` in `clients/app/src/device_workflows.ts`
//! and `store.ts` choose them. Lengths count code points, as the server does.
use aquamarine_core::agent::{ContextNote, DeviceNote};
use chrono::{DateTime, Utc};
use serde_json::{Value, json};

use crate::api::{self, Api};
use crate::keys::Keys;

pub const MAX_NOTES: usize = 40;
const NOTE_CHARS: usize = 20_000;
const NOTES_CHARS: usize = 300_000;
const CONTEXT_NOTES: usize = 40;
const CONTEXT_CHARS: usize = 100_000;
const TITLE_CHARS: usize = 400;
const MEMORY_LIMIT: usize = 2_000;
const FIRST_RUN_DAYS: i64 = 30;
/// `GET /pages` answers this many notes at a time.
const LISTED: usize = 200;
/// The sealed records `GET /extensions/aquamarine/encryption/pages/records`
/// answers at a time.
const RECORDS: usize = 500;

fn cut(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

fn length(text: &str) -> usize {
    text.chars().count()
}

fn millis(at: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(at)
        .ok()
        .map(|t| t.timestamp_millis())
}

/// A note as `GET /pages` lists it.
pub struct Listed {
    pub id: String,
    /// Null where the note is sealed.
    pub title: Option<String>,
    pub updated_at: String,
    at: i64,
    tags: Vec<String>,
}

/// The workspace's notes, not templates and not archived, oldest first.
pub async fn list(api: &Api) -> api::Result<Vec<Listed>> {
    let mut out = Vec::new();
    for offset in (0..).step_by(LISTED) {
        let page = api.get(&format!("/pages?offset={offset}")).await?;
        let items = page.as_array().cloned().unwrap_or_default();
        let notes = items
            .iter()
            .filter(|p| p.get("kind").and_then(Value::as_str).unwrap_or("page") == "page")
            .count();
        for p in &items {
            let kind = p.get("kind").and_then(Value::as_str).unwrap_or("page");
            let template = p.get("template").and_then(Value::as_bool).unwrap_or(false);
            let archived = !p.get("archived_at").is_none_or(Value::is_null);
            let updated_at = p.get("updated_at").and_then(Value::as_str).unwrap_or("");
            let (Some(at), Some(id)) = (millis(updated_at), p.get("id").and_then(Value::as_str))
            else {
                continue;
            };
            if kind != "page" || template || archived {
                continue;
            }
            out.push(Listed {
                id: id.to_string(),
                title: p.get("title").and_then(Value::as_str).map(str::to_string),
                updated_at: updated_at.to_string(),
                at,
                tags: p
                    .get("tags")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect(),
            });
        }
        if notes < LISTED {
            break;
        }
    }
    out.sort_by_key(|n| n.at);
    Ok(out)
}

/// A note's title and body, opened here when sealed, and its `updated_at`.
pub struct Loaded {
    pub title: String,
    pub body: Option<String>,
    pub updated_at: Option<String>,
}

/// `GET /pages/:id`, `None` when it was deleted.
pub async fn load(api: &Api, keys: &Keys, id: &str) -> api::Result<Option<Loaded>> {
    let page = match api.get(&format!("/pages/{id}")).await {
        Ok(page) => page,
        Err(e) if e.status == Some(reqwest::StatusCode::NOT_FOUND) => return Ok(None),
        Err(e) => return Err(e),
    };
    let field = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).map(str::to_string);
    let updated_at = field(&page, "updated_at");
    let sealed = page.get("ciphertext").and_then(Value::as_str);
    let version = page
        .get("key_version")
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok());
    if let (Some(ciphertext), Some(version)) = (sealed, version) {
        let opened = keys.open_page(id, version, ciphertext);
        return Ok(Some(Loaded {
            title: opened
                .as_ref()
                .and_then(|o| field(o, "title"))
                .unwrap_or_default(),
            body: opened.as_ref().and_then(|o| field(o, "body")),
            updated_at,
        }));
    }
    Ok(Some(Loaded {
        title: field(&page, "title").unwrap_or_default(),
        body: field(&page, "body"),
        updated_at,
    }))
}

pub struct Batch {
    pub notes: Vec<DeviceNote>,
    pub through: Option<String>,
    pub more: bool,
}

/// The notes changed after `since`, oldest first, within the server's
/// limits.
pub async fn since(
    api: &Api,
    keys: &Keys,
    listed: &[Listed],
    since: Option<&str>,
    now: DateTime<Utc>,
) -> api::Result<Batch> {
    let floor = match since {
        Some(at) => millis(at).unwrap_or(i64::MIN),
        None => match listed.len().checked_sub(MAX_NOTES).map(|i| &listed[i]) {
            Some(recent) => {
                (now.timestamp_millis() - FIRST_RUN_DAYS * 86_400_000).min(recent.at - 1)
            }
            None => i64::MIN,
        },
    };
    let changed: Vec<&Listed> = listed.iter().filter(|n| n.at > floor).collect();
    let mut notes = Vec::new();
    let mut total = 0;
    let mut through = None;
    let mut taken = 0;
    for note in &changed {
        if notes.len() == MAX_NOTES {
            break;
        }
        let loaded = load(api, keys, &note.id).await?;
        let title = loaded
            .as_ref()
            .map(|l| l.title.trim().to_string())
            .unwrap_or_default();
        let body = loaded
            .as_ref()
            .and_then(|l| l.body.as_deref())
            .map(|b| cut(b.trim(), NOTE_CHARS))
            .unwrap_or_default();
        let size = length(&title) + length(&body);
        if !body.is_empty() && total + size > NOTES_CHARS {
            break;
        }
        taken += 1;
        through = Some(note.updated_at.clone());
        if body.is_empty() {
            continue;
        }
        total += size;
        notes.push(DeviceNote {
            id: note.id.clone(),
            title,
            body,
            updated_at: Some(note.updated_at.clone()),
        });
    }
    Ok(Batch {
        notes,
        through,
        more: taken < changed.len(),
    })
}

/// The notes tagged with an extension's id, newest first, when its
/// workflow's tools reach notes and notes are sealed. Each with the
/// `updated_at` it had when read here.
pub async fn context(
    api: &Api,
    keys: &Keys,
    listed: &[Listed],
    reach: &Value,
) -> api::Result<Vec<(ContextNote, String)>> {
    let mut out = Vec::new();
    let reaches = reach.get("notes").and_then(Value::as_bool).unwrap_or(false);
    let Some(extension) = reach.get("extension").and_then(Value::as_str) else {
        return Ok(out);
    };
    if !reaches || !keys.sealed() {
        return Ok(out);
    }
    let tag = extension.to_lowercase();
    let mut total = 0;
    for note in listed
        .iter()
        .rev()
        .filter(|n| n.tags.iter().any(|t| t.to_lowercase() == tag))
    {
        if out.len() == CONTEXT_NOTES {
            break;
        }
        let Some(loaded) = load(api, keys, &note.id).await? else {
            continue;
        };
        let (Some(whole), Some(updated_at)) = (loaded.body, loaded.updated_at) else {
            continue;
        };
        let title = cut(loaded.title.trim(), TITLE_CHARS);
        let whole = whole.trim();
        let body = cut(whole, NOTE_CHARS);
        let size = length(&title) + length(&body);
        if total + size > CONTEXT_CHARS {
            continue;
        }
        total += size;
        let was_cut = body.len() < whole.len();
        out.push((
            ContextNote {
                id: note.id.clone(),
                title,
                body,
                cut: was_cut,
            },
            updated_at,
        ));
    }
    Ok(out)
}

/// What the server keeps of `<device_context>`: ids and times only.
pub fn context_ids(context: &[(ContextNote, String)]) -> Value {
    if context.is_empty() {
        return Value::Null;
    }
    json!({ "notes": context.iter().map(|(n, at)| json!({ "id": n.id, "cut": n.cut, "updated_at": at })).collect::<Vec<_>>() })
}

/// Every sealed note's id, title and body, opened here.
pub async fn sealed_titles(api: &Api, keys: &Keys) -> api::Result<Vec<(String, String, String)>> {
    let mut out = Vec::new();
    if !keys.sealed() {
        return Ok(out);
    }
    for offset in (0..).step_by(RECORDS) {
        let rows = api
            .get(&format!(
                "/extensions/aquamarine/encryption/pages/records?offset={offset}"
            ))
            .await?;
        let rows = rows.as_array().cloned().unwrap_or_default();
        for row in &rows {
            let id = row.get("id").and_then(Value::as_str).unwrap_or("");
            let version = row
                .get("key_version")
                .and_then(Value::as_u64)
                .and_then(|v| u32::try_from(v).ok());
            let opened = match (row.get("ciphertext").and_then(Value::as_str), version) {
                (Some(c), Some(v)) => keys.open_page(id, v, c),
                _ => row.get("data").cloned(),
            };
            let Some(opened) = opened else { continue };
            let field = |key: &str| {
                opened
                    .get(key)
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string()
            };
            out.push((id.to_string(), field("title"), field("body")));
        }
        if rows.len() < RECORDS {
            break;
        }
    }
    Ok(out)
}

fn is_memory(title: &str) -> bool {
    title.trim().to_lowercase() == "memory"
}

/// The ids of the notes titled "memory", so that the server refuses writes
/// to them, and, where notes are sealed and the member is alone in the
/// workspace, the memory note's text.
pub fn memory(
    listed: &[Listed],
    opened: &[(String, String, String)],
    batch: &Batch,
    context: &[(ContextNote, String)],
    alone: bool,
) -> (Vec<String>, Option<String>) {
    let mut ids: Vec<String> = Vec::new();
    let mut add = |id: &str| {
        if !ids.iter().any(|i| i == id) {
            ids.push(id.to_string());
        }
    };
    for n in listed.iter().rev() {
        let title = n
            .title
            .as_deref()
            .or_else(|| opened.iter().find(|o| o.0 == n.id).map(|o| o.1.as_str()))
            .unwrap_or("");
        if is_memory(title) {
            add(&n.id);
        }
    }
    for n in &batch.notes {
        if is_memory(&n.title) {
            add(&n.id);
        }
    }
    for (n, _) in context {
        if is_memory(&n.title) {
            add(&n.id);
        }
    }
    ids.truncate(MAX_NOTES);
    let text = (alone && !opened.is_empty())
        .then(|| {
            listed
                .iter()
                .rev()
                .find_map(|n| opened.iter().find(|o| o.0 == n.id && is_memory(&o.1)))
        })
        .flatten()
        .map(|o| &o.2)
        .filter(|body| !body.trim().is_empty())
        .map(|body| cut(body, MEMORY_LIMIT));
    (ids, text)
}
