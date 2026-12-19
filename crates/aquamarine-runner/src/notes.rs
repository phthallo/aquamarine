//! The notes a run reads, chosen and cut as `notesSince`, `deviceContext`,
//! `memoryNotes` and `sealedMemory` in `clients/app/src/device_workflows.ts`
//! and `store.ts` choose them. Lengths count code points, as the server does.
use aquamarine_core::agent::{
    ContextNote, ContextPerson, ContextRecord, DeviceContext, DeviceNote,
};
use chrono::{DateTime, Utc};
use serde_json::{Value, json};

use crate::api::{self, Api};
use crate::keys::Keys;
use crate::{people, records};

pub const MAX_NOTES: usize = 40;
const NOTE_CHARS: usize = 20_000;
const NOTES_CHARS: usize = 300_000;
const CONTEXT_NOTES: usize = 40;
const CONTEXT_CHARS: usize = 100_000;
const TITLE_CHARS: usize = 400;
const MAX_PEOPLE: usize = 500;
const NAME_CHARS: usize = 200;
const MAX_RECORDS: usize = 200;
const RECORD_CHARS: usize = 4_000;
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

/// A note, folder or section as `GET /pages` lists it.
pub struct Listed {
    pub id: String,
    /// Null where the note is sealed.
    pub title: Option<String>,
    pub updated_at: String,
    pub kind: String,
    pub template: bool,
    pub parent_id: Option<String>,
    /// The notes key version a sealed note is sealed with.
    key_version: Option<u32>,
    at: i64,
    tags: Vec<String>,
}

impl Listed {
    pub fn is_note(&self) -> bool {
        self.kind == "page" && !self.template
    }
}

/// A notes key version some sealed note is sealed with that this runner
/// does not hold. It claims no run then: the run would miss those notes.
pub fn missing_key(listed: &[Listed], keys: &Keys) -> Option<u32> {
    listed
        .iter()
        .filter_map(|n| n.key_version)
        .find(|v| !keys.pages.contains_key(v))
}

/// The workspace's notes, not templates and not archived, oldest first.
pub async fn list(api: &Api) -> api::Result<Vec<Listed>> {
    let mut all = list_all(api).await?;
    all.retain(Listed::is_note);
    Ok(all)
}

/// Every note, template, folder and section not archived, oldest first.
pub async fn list_all(api: &Api) -> api::Result<Vec<Listed>> {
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
            if archived {
                continue;
            }
            out.push(Listed {
                id: id.to_string(),
                title: p.get("title").and_then(Value::as_str).map(str::to_string),
                updated_at: updated_at.to_string(),
                kind: kind.to_string(),
                template,
                parent_id: p
                    .get("parent_id")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                key_version: p
                    .get("key_version")
                    .and_then(Value::as_u64)
                    .and_then(|v| u32::try_from(v).ok()),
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
    pub tags: Vec<String>,
    pub archived: bool,
    /// Sealed with a key this runner does not hold, or damaged: `title` and
    /// `body` are empty because it did not open, not because it is empty.
    pub unopened: bool,
}

impl Loaded {
    /// A run must not read past a note it could not open: it would skip it
    /// for good once `through` moved past it.
    fn opened(self, id: &str) -> api::Result<Self> {
        if self.unopened {
            return Err(api::Error {
                status: None,
                message: format!("note {id} does not open with the keys this runner holds"),
                body: Value::Null,
            });
        }
        Ok(self)
    }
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
    let tags: Vec<String> = page
        .get("tags")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect();
    let archived = !page.get("archived_at").is_none_or(Value::is_null);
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
            tags,
            archived,
            unopened: opened.is_none(),
        }));
    }
    Ok(Some(Loaded {
        title: field(&page, "title").unwrap_or_default(),
        body: field(&page, "body"),
        updated_at,
        tags,
        archived,
        unopened: sealed.is_some(),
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
        let loaded = match load(api, keys, &note.id).await? {
            Some(loaded) => Some(loaded.opened(&note.id)?),
            None => None,
        };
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

/// A run's `<device_context>`, each record with the `updated_at` it had
/// when read here.
#[derive(Default)]
pub struct Context {
    pub notes: Vec<(ContextNote, String)>,
    /// Read when the workflow reaches People's people and they are sealed,
    /// even when there are none.
    pub people: Option<Vec<(ContextPerson, String)>>,
    pub records: Vec<(ContextRecord, String)>,
}

impl Context {
    /// What goes in the prompt, `None` when nothing does.
    pub fn prompt(self) -> Option<DeviceContext> {
        (!self.notes.is_empty() || self.people.is_some() || !self.records.is_empty()).then(|| {
            DeviceContext {
                notes: self.notes.into_iter().map(|(n, _)| n).collect(),
                people: self
                    .people
                    .map(|people| people.into_iter().map(|(p, _)| p).collect()),
                records: self.records.into_iter().map(|(r, _)| r).collect(),
            }
        })
    }

    /// What the server keeps of it: ids and times only.
    pub fn ids(&self) -> Value {
        let mut out = serde_json::Map::new();
        if !self.notes.is_empty() {
            out.insert(
                "notes".into(),
                self.notes
                    .iter()
                    .map(|(n, at)| json!({ "id": n.id, "cut": n.cut, "updated_at": at }))
                    .collect(),
            );
        }
        if let Some(people) = &self.people {
            out.insert(
                "people".into(),
                people
                    .iter()
                    .map(|(p, at)| json!({ "id": p.id, "updated_at": at }))
                    .collect(),
            );
        }
        if !self.records.is_empty() {
            out.insert(
                "records".into(),
                self.records
                    .iter()
                    .map(|(r, at)| {
                        json!({
                            "extension": r.extension, "collection": r.collection,
                            "id": r.id, "updated_at": at,
                        })
                    })
                    .collect(),
            );
        }
        if out.is_empty() {
            Value::Null
        } else {
            Value::Object(out)
        }
    }
}

/// `deviceContext`: the notes tagged with an extension's id, newest first,
/// when its workflow's tools reach notes and notes are sealed, then People's
/// people, those with `close` first, when its tools reach them.
pub async fn context(
    api: &Api,
    keys: &Keys,
    listed: &[Listed],
    reach: &Value,
) -> api::Result<Context> {
    let mut out = Context::default();
    let Some(extension) = reach.get("extension").and_then(Value::as_str) else {
        return Ok(out);
    };
    let flag = |key: &str| reach.get(key).and_then(Value::as_bool).unwrap_or(false);
    let mut total = 0;
    if flag("notes") && keys.sealed() {
        out.notes = context_notes(api, keys, listed, extension, &mut total).await?;
    }
    if flag("people")
        && let Some(mut found) = people::read(api, keys).await?
    {
        found.sort_by_key(|p| p.close == "null");
        let mut sent = Vec::new();
        for person in found {
            let name = cut(&person.name, NAME_CHARS);
            let size = length(&name) + length(&person.close);
            if sent.len() == MAX_PEOPLE || total + size > CONTEXT_CHARS {
                break;
            }
            total += size;
            let name_json = serde_json::to_string(&name).unwrap_or_default();
            sent.push((
                ContextPerson {
                    id: person.id,
                    person: format!("{{\"name\":{name_json},\"close\":{}}}", person.close),
                },
                person.updated_at,
            ));
        }
        out.people = Some(sent);
    }
    out.records = context_records(api, keys, reach, &mut total).await?;
    Ok(out)
}

/// The records of each end-to-end encrypted extension collection the
/// workflow's tools reach (`records`), newest first. A record too long to
/// send whole is left out, as cut JSON would not parse.
async fn context_records(
    api: &Api,
    keys: &Keys,
    reach: &Value,
    total: &mut usize,
) -> api::Result<Vec<(ContextRecord, String)>> {
    let mut out = Vec::new();
    let pairs = reach
        .get("records")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|pair| Some((pair.get(0)?.as_str()?, pair.get(1)?.as_str()?)));
    for (extension, collection) in pairs {
        let Some(mut found) = records::opened(api, keys, extension, collection).await? else {
            continue;
        };
        found.sort_by_key(|r| std::cmp::Reverse(millis(&r.updated_at)));
        for row in found {
            let size = length(&row.json);
            if out.len() == MAX_RECORDS {
                return Ok(out);
            }
            if size > RECORD_CHARS || *total + size > CONTEXT_CHARS {
                continue;
            }
            *total += size;
            out.push((
                ContextRecord {
                    extension: extension.to_string(),
                    collection: collection.to_string(),
                    id: row.id,
                    record: row.json,
                },
                row.updated_at,
            ));
        }
    }
    Ok(out)
}

async fn context_notes(
    api: &Api,
    keys: &Keys,
    listed: &[Listed],
    extension: &str,
    total: &mut usize,
) -> api::Result<Vec<(ContextNote, String)>> {
    let mut out = Vec::new();
    let tag = extension.to_lowercase();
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
        let loaded = loaded.opened(&note.id)?;
        let (Some(whole), Some(updated_at)) = (loaded.body, loaded.updated_at) else {
            continue;
        };
        let title = cut(loaded.title.trim(), TITLE_CHARS);
        let whole = whole.trim();
        let body = cut(whole, NOTE_CHARS);
        let size = length(&title) + length(&body);
        if *total + size > CONTEXT_CHARS {
            continue;
        }
        *total += size;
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
