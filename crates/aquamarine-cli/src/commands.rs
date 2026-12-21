//! Each command's calls to the server. Every write goes through the same
//! routes as the app, so the server keeps the same receipt in Activity.
use aquamarine_core::api::client::{Api, Error, Method, client};
use aquamarine_core::dates::DateOrder;
use aquamarine_core::dates::intent::Project;
use aquamarine_core::note_write::{appended, journal};
use chrono::{NaiveDate, Timelike, Utc};
use chrono_tz::Tz;
use serde_json::{Value, json};

use crate::args::Focus;
use crate::output;
use crate::store::{self, State, Undo};

/// Text for people, and the record `--json` prints.
pub struct Done {
    pub text: String,
    pub json: Value,
}

/// What `aq` says, and the server too, about a note it cannot read.
pub const SEALED_NOTE: &str =
    "this note is end-to-end encrypted; change it on a device that holds the key";

/// A server answer as a line for people.
pub fn refusal(e: &Error) -> String {
    match e.status.map(|s| s.as_u16()) {
        Some(401) => "the server refused aq's token, which may have been revoked in \
                      Settings > Devices; run aq login again"
            .into(),
        Some(403) => format!(
            "{}; aq's token may not have this permission, so run aq login again",
            e.message
        ),
        Some(423) => e.message.clone(),
        _ => e.to_string(),
    }
}

/// A refusal of a note read or write. In a workspace whose notes are
/// end-to-end encrypted the server refuses aq, which holds no key: with 423
/// for a sealed note, or 403 naming the encryption when it would make one.
fn note_refusal(e: &Error) -> String {
    let status = e.status.map(|s| s.as_u16());
    if status == Some(423) || (status == Some(403) && e.message.contains("end-to-end encrypted")) {
        SEALED_NOTE.into()
    } else {
        refusal(e)
    }
}

/// The signed-in workspace and its clock.
pub struct Session {
    pub state: State,
    pub api: Api,
    pub me: Value,
    pub zone: Tz,
}

impl Session {
    pub async fn open() -> Result<Self, String> {
        let state = store::read()
            .map_err(|e| format!("could not read {}: {e}", store::path().display()))?
            .ok_or("not signed in; run aq login --server <address>")?;
        let api = Api::new(client(), &state.server, &state.token).in_account(&state.account);
        let me = api.get("/me").await.map_err(|e| refusal(&e))?;
        let zone = me["account"]["preferences"]["timezone"]
            .as_str()
            .and_then(|z| z.parse().ok())
            .unwrap_or(chrono_tz::UTC);
        Ok(Self {
            state,
            api,
            me,
            zone,
        })
    }

    pub fn today(&self) -> NaiveDate {
        Utc::now().with_timezone(&self.zone).date_naive()
    }

    fn order(&self) -> Option<DateOrder> {
        self.me["account"]["preferences"]["date_format"]
            .as_str()
            .and_then(DateOrder::of_format)
    }

    /// Keeps `undo` as the way back from this write, in place of the last.
    fn remember(&mut self, undo: Option<Undo>) -> Result<(), String> {
        self.state.last = undo;
        store::write(&self.state)
            .map_err(|e| format!("the change was made, but aq could not save how to undo it: {e}"))
    }
}

/// Whether a page came back sealed: the server sends its ciphertext and
/// no body.
pub fn sealed(page: &Value) -> bool {
    page.get("ciphertext").is_some_and(|c| !c.is_null())
}

/// Writes `edit` of a page's body, with the page's `updated_at` as the
/// base so a save made since is never overwritten: on a conflict the edit
/// is made again, once, on the newer body.
async fn edit_page(
    api: &Api,
    mut page: Value,
    edit: impl Fn(&str) -> Result<String, String>,
) -> Result<Value, String> {
    for attempt in 0..2 {
        if sealed(&page) {
            return Err(SEALED_NOTE.into());
        }
        let id = page["id"]
            .as_str()
            .ok_or("the server sent a note without an id")?;
        let body = edit(page["body"].as_str().unwrap_or_default())?;
        let sent = json!({ "body": body, "base_updated_at": page["updated_at"] });
        match api.patch(&format!("/pages/{id}"), &sent).await {
            Ok(saved) => return Ok(saved),
            Err(e) if attempt == 0 && e.status.is_some_and(|s| s.as_u16() == 409) => {
                page = e.body["page"].clone();
            }
            Err(e) => return Err(note_refusal(&e)),
        }
    }
    Err("the note kept changing while aq wrote to it; try again".into())
}

pub async fn add(s: &mut Session, text: &str) -> Result<Done, String> {
    let projects: Vec<Project> =
        serde_json::from_value(s.api.get("/projects").await.map_err(|e| refusal(&e))?)
            .unwrap_or_default();
    let today = s.today();
    let bodies = crate::compose::tasks(text, today, s.order(), &projects, s.zone);
    if bodies.is_empty() {
        return Err("give the task".into());
    }
    let mut made = Vec::new();
    for body in &bodies {
        match s.api.post("/tasks", body).await {
            Ok(task) => made.push(task),
            Err(e) => {
                // Tasks made before the refusal can still be undone.
                let message = refusal(&e);
                if !made.is_empty() {
                    s.remember(Some(tasks_undo(&made)))?;
                }
                return Err(message);
            }
        }
    }
    s.remember(Some(tasks_undo(&made)))?;
    Ok(Done {
        text: output::added(&made, today, s.zone),
        json: json!({ "tasks": made, "undo": "aq undo" }),
    })
}

fn tasks_undo(made: &[Value]) -> Undo {
    Undo::Tasks {
        ids: made
            .iter()
            .filter_map(|t| t["id"].as_str().map(str::to_string))
            .collect(),
        titles: made.iter().map(|t| output::title(t, "task")).collect(),
    }
}

pub async fn today(s: &Session) -> Result<Done, String> {
    let answer = s.api.get("/today").await.map_err(|e| refusal(&e))?;
    let day = answer["date"]
        .as_str()
        .and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok())
        .unwrap_or_else(|| s.today());
    Ok(Done {
        text: output::today(&answer, day, s.zone),
        json: answer,
    })
}

pub async fn log(s: &mut Session, text: &str) -> Result<Done, String> {
    // In an encrypted workspace the server refuses to make a new daily note
    // for a request without the key, so no entry text is sent.
    let daily = s
        .api
        .get("/pages/daily")
        .await
        .map_err(|e| note_refusal(&e))?;
    if sealed(&daily) {
        return Err(SEALED_NOTE.into());
    }
    let now = Utc::now().with_timezone(&s.zone);
    let at = journal::Clock {
        hour: now.hour(),
        minute: now.minute(),
        second: now.second(),
    };
    // Entries are signed only where someone else could have written them.
    let others = s.me["account"]["others"]
        .as_array()
        .is_some_and(|o| !o.is_empty());
    let author = others.then(|| s.me["user"]["name"].as_str()).flatten();
    let written = std::cell::RefCell::new(String::new());
    let saved = edit_page(&s.api, daily, |body| {
        let entry = journal::entry(at, text, body, author);
        let out = journal::with_entry(body, &entry);
        *written.borrow_mut() = entry;
        Ok(out)
    })
    .await?;
    let title = output::title(&saved, "note");
    s.remember(Some(Undo::Text {
        page_id: saved["id"].as_str().unwrap_or_default().to_string(),
        title: title.clone(),
        text: written.into_inner(),
    }))?;
    Ok(Done {
        text: format!("Added to {title} ({})", output::UNDO_HINT),
        json: json!({ "page": saved, "undo": "aq undo" }),
    })
}

fn is_id(text: &str) -> bool {
    let hex = |s: &str, n: usize| s.len() == n && s.bytes().all(|b| b.is_ascii_hexdigit());
    let parts: Vec<&str> = text.split('-').collect();
    parts.len() == 5
        && hex(parts[0], 8)
        && hex(parts[1], 4)
        && hex(parts[2], 4)
        && hex(parts[3], 4)
        && hex(parts[4], 12)
}

/// The one record `query` names: by its exact title, else the only one
/// whose title has it in it.
pub fn pick<'a>(records: &'a [Value], query: &str, what: &str) -> Result<&'a Value, String> {
    let wanted = query.trim().to_lowercase();
    let title = |r: &Value| r["title"].as_str().unwrap_or_default().to_lowercase();
    let exact: Vec<&Value> = records.iter().filter(|r| title(r) == wanted).collect();
    let found = if exact.is_empty() {
        records
            .iter()
            .filter(|r| title(r).contains(&wanted))
            .collect()
    } else {
        exact
    };
    match found.as_slice() {
        [one] => Ok(one),
        [] => Err(format!("no {what} is called {query}")),
        many => Err(format!(
            "{} {what}s match {query}; give one's id:\n{}",
            many.len(),
            many.iter()
                .map(|r| format!(
                    "  {}  {}",
                    r["id"].as_str().unwrap_or_default(),
                    output::title(r, what)
                ))
                .collect::<Vec<_>>()
                .join("\n")
        )),
    }
}

pub async fn note_append(s: &mut Session, note: &str, text: &str) -> Result<Done, String> {
    let id = if is_id(note) {
        note.to_string()
    } else {
        let path = format!("/pages?q={}", encode(note));
        let listed = s.api.get(&path).await.map_err(|e| refusal(&e))?;
        let notes: Vec<Value> = listed
            .as_array()
            .map(|all| {
                all.iter()
                    .filter(|p| p["kind"] == "page")
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        pick(&notes, note, "note")?["id"]
            .as_str()
            .unwrap_or_default()
            .to_string()
    };
    let page = s
        .api
        .get(&format!("/pages/{id}"))
        .await
        .map_err(|e| refusal(&e))?;
    let saved = edit_page(&s.api, page, |body| Ok(appended(body, text))).await?;
    let title = output::title(&saved, "note");
    s.remember(Some(Undo::Text {
        page_id: id,
        title: title.clone(),
        text: text.trim_matches('\n').to_string(),
    }))?;
    Ok(Done {
        text: format!("Added to {title} ({})", output::UNDO_HINT),
        json: json!({ "page": saved, "undo": "aq undo" }),
    })
}

/// `text` for a query string.
fn encode(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

pub async fn search(s: &Session, query: &str) -> Result<Done, String> {
    let answer = s
        .api
        .get(&format!("/search?q={}", encode(query)))
        .await
        .map_err(|e| refusal(&e))?;
    Ok(Done {
        text: output::search(&answer),
        json: answer,
    })
}

async fn running(s: &Session) -> Result<Option<Value>, String> {
    let sessions = s
        .api
        .get("/focus_sessions")
        .await
        .map_err(|e| refusal(&e))?;
    Ok(sessions
        .as_array()
        .and_then(|all| all.iter().find(|f| f["ended_at"].is_null()).cloned()))
}

pub async fn focus(s: &mut Session, what: &Focus) -> Result<Done, String> {
    match what {
        Focus::Status => {
            let session = running(s).await?;
            Ok(Done {
                text: output::focus(session.as_ref(), s.zone),
                json: json!({ "session": session }),
            })
        }
        Focus::Start(task) => {
            let id = if is_id(task) {
                task.clone()
            } else {
                let all = s.api.get("/tasks").await.map_err(|e| refusal(&e))?;
                let open: Vec<Value> = all
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .filter(|t| t["status"] != "done" && t["status"] != "wont_do")
                            .cloned()
                            .collect()
                    })
                    .unwrap_or_default();
                pick(&open, task, "task")?["id"]
                    .as_str()
                    .unwrap_or_default()
                    .to_string()
            };
            let (status, session) = s
                .api
                .send(
                    Method::POST,
                    "/focus_sessions",
                    Some(&json!({ "task_id": id })),
                )
                .await
                .map_err(|e| refusal(&e))?;
            let on = session["task_title"]
                .as_str()
                .unwrap_or("no task")
                .to_string();
            if status.as_u16() == 200 {
                return Err(format!(
                    "already focusing on {on}; stop it first with aq focus stop"
                ));
            }
            // The app has no undo for a focus session; stopping it is the way back.
            s.remember(None)?;
            Ok(Done {
                text: format!("Focusing on {on} (stop: aq focus stop)"),
                json: json!({ "session": session }),
            })
        }
        Focus::Stop => {
            let session = running(s).await?.ok_or("not focusing")?;
            let id = session["id"].as_str().unwrap_or_default();
            let ended = s
                .api
                .post(
                    &format!("/focus_sessions/{id}/finish"),
                    &json!({ "outcome": "stopped" }),
                )
                .await
                .map_err(|e| refusal(&e))?;
            s.remember(None)?;
            let on = ended["task_title"].as_str().unwrap_or("no task");
            Ok(Done {
                text: format!("Stopped focusing on {on}"),
                json: json!({ "session": ended }),
            })
        }
    }
}

pub async fn undo(s: &mut Session) -> Result<Done, String> {
    let last = s.state.last.clone().ok_or("aq has no change to undo")?;
    let text = match &last {
        Undo::Tasks { ids, titles } => {
            for id in ids {
                match s.api.delete(&format!("/tasks/{id}")).await {
                    Ok(_) => {}
                    // Already deleted elsewhere: nothing left to undo.
                    Err(e) if e.status.is_some_and(|st| st.as_u16() == 404) => {}
                    Err(e) => return Err(refusal(&e)),
                }
            }
            match titles.as_slice() {
                [one] => format!("Deleted task: {one}"),
                many => format!("Deleted {} tasks", many.len()),
            }
        }
        Undo::Text {
            page_id,
            title,
            text,
        } => {
            let page = s
                .api
                .get(&format!("/pages/{page_id}"))
                .await
                .map_err(|e| refusal(&e))?;
            edit_page(&s.api, page, |body| {
                journal::without_entry(body, text).ok_or_else(|| {
                    format!(
                        "the text aq added to {title} has changed since, so aq left it as it is"
                    )
                })
            })
            .await?;
            format!("Took the text aq added out of {title}")
        }
    };
    s.remember(None)?;
    Ok(Done {
        text,
        json: json!({ "undone": last }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_title_picks_one_record_or_says_why_not() {
        let notes = [
            json!({ "id": "1", "title": "Reading list" }),
            json!({ "id": "2", "title": "Reading notes" }),
            json!({ "id": "3", "title": "Trip" }),
        ];
        assert_eq!(pick(&notes, "reading LIST", "note").unwrap()["id"], "1");
        assert_eq!(pick(&notes, "trip", "note").unwrap()["id"], "3");
        assert_eq!(pick(&notes, "rip", "note").unwrap()["id"], "3");
        assert_eq!(
            pick(&notes, "Garden", "note").unwrap_err(),
            "no note is called Garden"
        );
        assert_eq!(
            pick(&notes, "Reading", "note").unwrap_err(),
            "2 notes match Reading; give one's id:\n  1  Reading list\n  2  Reading notes"
        );
    }

    #[test]
    fn ids_and_query_text() {
        assert!(is_id("0f8e6c2a-1b3d-4e5f-8a9b-0c1d2e3f4a5b"));
        assert!(!is_id("Reading list"));
        assert_eq!(encode("a b&c/é"), "a%20b%26c%2F%C3%A9");
    }
}
