//! `access_request`, with which an agent asks its member for more than its token may do,
//! and what a yes lets it do (`routes/agent_access.rs` keeps both).
//!
//! What a member allowed reaches the tools of [`LENT`] and `search`, and nothing else. A
//! call of one goes through [`way`]: by the token's own scopes where they do, else by a
//! row that is held, whose project the call must stay in. A write is checked again in
//! its own transaction, under locks ([`check`]). Answers keep only the fields named here
//! ([`trimmed`]), without what lies outside the project.
use std::collections::HashSet;
use std::time::Duration;

use axum::http::StatusCode;
use chrono_tz::Tz;
use serde_json::{Map, Value, json};
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

use super::super::actions::{self, ActionStatus};
use super::super::executor::{self, Failure};
use super::super::toolbox;
use super::super::workspace::{self, Reply, Tool, Writes};
use super::Caller;
use crate::access::Level;
use crate::auth::{Ctx, Grant, Session};
use crate::changes::Maker;
use crate::meaning::Asked as Meaning;
use crate::routes::agent_access::{self, Ask, Asked, Held};
use crate::routes::channels::questions::line;
use crate::routes::identity::PROJECT_SHOWN;
use crate::routes::pages::publications::Publisher;
use crate::routes::sealed;
use crate::routes::tasks::{self, Ws};
use crate::webhooks::Events;
use crate::{ApiError, params, time};

pub(in crate::routes::ai) const TOOL: &str = "access_request";
/// The scope of a tool that every token has.
pub(in crate::routes::ai) const ANY_TOKEN: &str = "any token";

const MAX_REASON: usize = 300;
const MAX_ITEMS: usize = 20;
/// New requests of one token within [`WITHIN`].
const ASKS: u32 = 20;
const WITHIN: Duration = Duration::from_secs(60 * 60);

/// The tools that a held row reaches, their area and whether they write.
const LENT: &[(&str, &str, bool)] = &[
    ("tasks_list", "tasks", false),
    ("tasks_get", "tasks", false),
    ("tasks_create", "tasks", true),
    ("tasks_update", "tasks", true),
    ("tasks_complete", "tasks", true),
    ("tasks_reopen", "tasks", true),
    ("notes_list", "notes", false),
    ("notes_get", "notes", false),
    ("notes_create", "notes", true),
    ("notes_update", "notes", true),
    ("notes_append", "notes", true),
    ("notes_upsert", "notes", true),
    ("notes_replace_section", "notes", true),
    ("events_list", "calendar", false),
    ("events_create", "calendar", true),
    ("events_update", "calendar", true),
];
const SEARCH: &str = "search";
const SEARCHED: usize = 20;

pub(in crate::routes::ai) fn tool() -> Tool {
    Tool {
        name: TOOL,
        scope: ANY_TOKEN,
        write: false,
        description: "Ask the person for access that you don't have, when a tool is missing or refused and the work needs it. They allow it always, for one hour, or not at all, and nothing changes until then. For `tasks` and `notes` name one `project`; its notes are the project's own note and the pages under it. `delete` asks to delete the events in `items`, and only those: after a yes they are gone. Ask once. The answer comes with your next call of any tool, with channel_wait, or when you ask again. After a no, don't ask again. You can't ask to message or invite people, or to change settings or access.",
        input_schema: json!({
            "type": "object",
            "properties": {
                "area": { "type": "string", "enum": ["tasks", "notes", "calendar"] },
                "level": { "type": "string", "enum": ["read", "suggest", "change", "delete"], "description": "The least that the work needs. `suggest` and `change` can read too" },
                "project": { "type": "string", "description": "The project's id or its exact name. Not for `calendar`" },
                "items": { "type": "array", "maxItems": MAX_ITEMS, "items": { "type": "string" }, "description": "With `delete`: the ids of the events" },
                "reason": { "type": "string", "description": "What you need it for, in one or two sentences of at most 300 characters. The person reads it as your words" },
            },
            "required": ["area", "level", "reason"],
        }),
    }
}

fn no(why: impl AsRef<str>) -> Reply {
    workspace::failure(&format!("Nothing was asked. {}", why.as_ref()), Map::new())
}

fn says(status: &str, message: String) -> Result<Reply, ApiError> {
    workspace::reply(Ok(json!({ "status": status, "message": message })))
}

const ONLY_A_TOKEN: &str = "Only a token that the person made in Settings or signed in with can ask, \
     not one that carries keys, is an extension's or was made with another token.";
const WAITS: &str = "It waits for the person, and nothing has changed yet. The answer comes with \
     your next call of any tool, with channel_wait, or when you ask again. Go on with other work.";
/// The same whether there is such a project or not, for a token that can't read projects.
const IF_THERE_IS: &str = "If the workspace has such a project, and a note for it when you ask for \
     notes, the person sees your request now. Nothing has changed yet. The answer comes with your \
     next call of any tool, with channel_wait, or when you ask again. Go on with other work.";

/// The level that the token's own scopes give in `area`.
fn own(session: &Session, area: &str) -> Level {
    for (verb, level) in [
        ("write", Level::Change),
        ("suggest", Level::Suggest),
        ("read", Level::Read),
    ] {
        if session.allows(&format!("{verb}:{area}")) {
            return level;
        }
    }
    Level::None
}

pub(super) async fn request(caller: &Caller, args: &Map<String, Value>) -> Result<Reply, ApiError> {
    let text = |key: &str| args.get(key).map(params::to_s).unwrap_or_default();
    let session = &caller.session;
    if session.full() {
        return says("allowed", "Your token can do this already.".into());
    }
    if !session.asks() {
        return Ok(no(ONLY_A_TOKEN));
    }
    let area = match text("area").as_str() {
        "tasks" => "tasks",
        "notes" => "notes",
        _ => "calendar",
    };
    let deletes = text("level") == "delete";
    let level = Level::parse(&text("level")).unwrap_or(Level::Change);
    // The card puts it in quotation marks, which it can't end.
    let reason = line(&text("reason")).replace(['“', '”', '"'], "'");
    if reason.is_empty() || reason.chars().count() > MAX_REASON {
        return Ok(no(format!(
            "Send `reason`: what you need it for, in at most {MAX_REASON} characters."
        )));
    }
    if own(session, area) >= level {
        return says("allowed", "Your token can do this already.".into());
    }
    let account = caller.account.id;
    let mut tx = caller.state.pool.begin().await?;
    let collection = match area {
        "notes" => Some("pages"),
        "calendar" => Some("calendar_events"),
        _ => None,
    };
    if let Some(collection) = collection
        && sealed::current_version(&mut tx, account, collection)
            .await?
            .is_some()
    {
        return Ok(no(
            "This data is end-to-end encrypted, so only a token with its keys can read or change \
             it. The person makes one in the desktop app.",
        ));
    }
    let mut known = true;
    let mut project = None;
    let mut items = None;
    let named = text("project");
    if deletes {
        if area != "calendar" {
            return Ok(no(
                "Only events can be deleted. No tool deletes tasks or notes.",
            ));
        }
        let reads =
            own(session, area) >= Level::Read || caller.held.iter().any(|held| held.area == area);
        if !reads {
            return Ok(no("Ask to read the calendar first."));
        }
        let ids: Vec<String> = args
            .get("items")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(params::to_s)
            .collect();
        match events(&mut tx, account, &ids).await? {
            Ok(found) => items = Some(found),
            Err(why) => return Ok(no(why)),
        }
    } else if area == "calendar" {
        if !named.trim().is_empty() {
            return Ok(no(
                "Events have no project. Ask for the calendar without `project`.",
            ));
        }
    } else {
        let named = named.trim();
        if named.is_empty() {
            return Ok(no(
                "Name the one `project` that you need, by its id or its name.",
            ));
        }
        let found: Vec<(Uuid, String, Option<Uuid>)> = sqlx::query_as(&format!(
            "SELECT id, name, page_id FROM projects WHERE account_id = $1 AND archived_at IS NULL \
             AND {PROJECT_SHOWN} AND (id::text = lower($2) OR lower(name) = lower($2)) \
             ORDER BY id LIMIT 2"
        ))
        .bind(account)
        .bind(named)
        .fetch_all(&mut *tx)
        .await?;
        known = session.allows("read:projects")
            || found
                .iter()
                .any(|(id, ..)| caller.held.iter().any(|held| held.project == Some(*id)));
        let why = match found.as_slice() {
            [] => Some("There is no such project."),
            [(_, _, None)] if area == "notes" => {
                Some("This project has no note. The person can link one to it.")
            }
            [_] => None,
            _ => Some("Two projects have this name. Send the id."),
        };
        match why {
            Some(why) if known => return Ok(no(why)),
            Some(_) => return says("waiting", IF_THERE_IS.into()),
            None => project = found.into_iter().next(),
        }
    }
    let ask = Ask {
        area,
        level,
        project,
        reason,
        items,
    };
    let asked = agent_access::ask(&mut tx, (account, caller.user.id, session.id), &ask).await?;
    match asked {
        Asked::Held(until) => {
            let until = until.map_or(String::new(), |at| {
                format!(" until {}", time::json(at, caller.zone))
            });
            says(
                "allowed",
                format!("You can do this already{until}. List your tools again."),
            )
        }
        Asked::Refused => Ok(no("The person said no to this. Don't ask for it again.")),
        Asked::TooMany => Ok(no(format!(
            "{} of your requests wait already. Wait for an answer.",
            agent_access::MOST
        ))),
        Asked::Waits(false, _) => {
            let limits = &caller.state.rate_limits;
            if limits.exceeded_for("access_request", None, Some(session.id), ASKS, WITHIN) {
                return Ok(no(
                    "You asked for too much in the last hour. Ask again later.",
                ));
            }
            tx.commit().await?;
            says("waiting", if known { WAITS } else { IF_THERE_IS }.into())
        }
        Asked::Waits(true, first) => match first {
            Some(first) if known && !deletes && first != level.as_str() => says(
                "waiting",
                format!("Your earlier request, to {first} there, waits still. {WAITS}"),
            ),
            _ if deletes => says(
                "waiting",
                format!(
                    "A request to delete events waits already, and this one wasn't added. {WAITS}"
                ),
            ),
            _ => says("waiting", if known { WAITS } else { IF_THERE_IS }.into()),
        },
    }
}

/// The lines that tell this token what its member answered, each once. After any tool.
pub(super) async fn outcomes(caller: &Caller) -> Vec<String> {
    if !caller.session.asks() {
        return Vec::new();
    }
    let told = async {
        let mut tx = caller.state.pool.begin().await?;
        let (account, session) = (caller.account.id, caller.session.id);
        let lines = agent_access::outcomes(&mut tx, account, session, caller.zone).await?;
        tx.commit().await?;
        Ok::<_, sqlx::Error>(lines)
    };
    told.await.unwrap_or_else(|error| {
        tracing::warn!(?error, "an agent wasn't told what its member answered");
        Vec::new()
    })
}

/// What a connecting client is told that it holds.
pub(super) fn listing(held: &[Held]) -> String {
    let all: Vec<String> = held
        .iter()
        .map(|held| {
            let place = held.project.map_or(String::new(), |id| {
                format!(" in the project \"{}\" ({id})", held.name)
            });
            format!("{} {}{place}", held.level.as_str(), held.area)
        })
        .collect();
    if all.is_empty() {
        return String::new();
    }
    format!(" The person also lets you: {}.", all.join("; "))
}

// ---------------------------------------------------------------------------
// The way a call goes

/// Whether something held lets the token use the tool `name` at all.
pub(super) fn serves(held: &[Held], name: &str) -> bool {
    if name == SEARCH {
        return held.iter().any(|held| held.project.is_some());
    }
    LENT.iter().any(|(tool, area, write)| {
        let least = if *write { Level::Suggest } else { Level::Read };
        *tool == name
            && held
                .iter()
                .any(|held| held.area == *area && held.level >= least)
    })
}

pub(super) enum Way {
    /// By the token's own scopes, as without any of this.
    Own,
    Read,
    Write(Held),
    Refused(String),
}

/// The way that a call of `tool` goes.
pub(super) async fn way(
    caller: &Caller,
    tool: &Tool,
    args: &Map<String, Value>,
) -> Result<Way, ApiError> {
    let Some((_, area, write)) = LENT.iter().find(|(name, ..)| *name == tool.name) else {
        return Ok(Way::Own);
    };
    let own = caller.grant(tool.scope);
    if own == Grant::Allowed || !serves(&caller.held, tool.name) {
        return Ok(Way::Own);
    }
    if !write {
        return Ok(Way::Read);
    }
    let least = if own == Grant::Suggest {
        Level::Change
    } else {
        Level::Suggest
    };
    let mut why = None;
    let mut conn = caller.state.pool.acquire().await?;
    let held = caller.held.iter();
    for held in held.filter(|held| held.area == *area && held.level >= least) {
        match check(&mut conn, &caller.ws(), held, tool.name, args, false).await? {
            Ok(()) => return Ok(Way::Write(held.clone())),
            Err(no) => why = why.or(no),
        }
    }
    if own == Grant::Suggest {
        return Ok(Way::Own);
    }
    let names: Vec<String> = caller
        .held
        .iter()
        .filter(|held| held.area == *area)
        .filter_map(|held| Some(format!("\"{}\" ({})", held.name, held.project?)))
        .collect();
    let places = match (why, names.is_empty()) {
        (Some(why), _) => why,
        (None, true) => "You can't change this event here.".into(),
        _ if *area == "tasks" => {
            format!(
                "You can change tasks only in the project {}.",
                names.join(", ")
            )
        }
        _ => format!(
            "You can change only the note of the project {}, and the pages under it.",
            names.join(", ")
        ),
    };
    Ok(Way::Refused(format!("Nothing was changed. {places}")))
}

const TASK: &[&str] = &[
    "id",
    "title",
    "notes",
    "priority",
    "due_on",
    "scheduled_at",
    "duration_minutes",
    "reminder_minutes",
    "snoozed_until",
    "blocked_by",
    "project_id",
    "parent_id",
    "status",
    "anyway",
    "separate",
];
const NOTE: &[&str] = &[
    "id",
    "title",
    "body",
    "parent_id",
    "kind",
    "version",
    "text",
    "heading",
    "section",
    "entries",
    "separate",
];
const EVENT: &[&str] = &[
    "id",
    "title",
    "starts_at",
    "ends_at",
    "all_day",
    "location",
    "meeting_url",
    "description",
    "reminder",
    "separate",
];

/// Whether a write stays in what `held` is about: `Err` with why, or with nothing where
/// it names a record outside. With `lock` it stays so until the transaction ends.
pub(super) async fn check(
    conn: &mut PgConnection,
    ws: &Ws,
    held: &Held,
    name: &str,
    args: &Map<String, Value>,
    lock: bool,
) -> Result<Result<(), Option<String>>, ApiError> {
    let account = ws.account_id;
    let sent = |key: &str| {
        args.get(key)
            .filter(|value| params::present(value))
            .map(params::to_s)
    };
    let fields = match held.area.as_str() {
        "tasks" => TASK,
        "notes" => NOTE,
        _ => EVENT,
    };
    // A new event may repeat. In one that is there, this takes days away.
    let also: &[&str] = if name == "events_create" {
        &["recurrence"]
    } else {
        &[]
    };
    // Also a null, which clears a field: `assignee` takes one.
    let other = args
        .keys()
        .find(|key| !fields.contains(&key.as_str()) && !also.contains(&key.as_str()));
    let id_of = |text: Option<String>| text.map(|text| Uuid::parse_str(text.trim()));
    let outside = Ok(Err(None));
    // The target first: whose field it is says nothing of a record elsewhere.
    match (held.area.as_str(), held.project, held.page) {
        ("tasks", Some(project), _) => {
            let ids = [id_of(sent("id")), id_of(sent("parent_id"))];
            let mut ids: Vec<Uuid> = match ids.into_iter().flatten().collect() {
                Ok(ids) => ids,
                Err(_) => return outside,
            };
            // Read as the tool reads them: one id may come without a list around it.
            let blockers = workspace::array(args.get("blocked_by"));
            for id in blockers.iter().map(params::to_s) {
                match Uuid::parse_str(id.trim()) {
                    Ok(id) => ids.push(id),
                    Err(_) => return outside,
                }
            }
            let named = sent("project_id").map(|id| id.trim().parse() == Ok(project));
            // A new task is in a project by naming it or a task above it, not by a blocker.
            let placed = match name {
                "tasks_create" => sent("parent_id").is_some(),
                _ => !ids.is_empty(),
            };
            if named == Some(false) || (named.is_none() && !placed) {
                return outside;
            }
            let closes = name == "tasks_complete" || tasks::closes(args.get("status"));
            let target = id_of(sent("id")).and_then(Result::ok).filter(|_| closes);
            if lock {
                sqlx::query(
                    "SELECT 1 FROM tasks WHERE account_id = $1 AND (id = ANY($2) OR parent_id = $3 \
                     OR id IN (SELECT parent_id FROM tasks WHERE id = ANY($2))) \
                     ORDER BY id FOR NO KEY UPDATE",
                )
                .bind(account)
                .bind(&ids)
                .bind(target)
                .execute(&mut *conn)
                .await?;
            }
            if in_project(conn, account, project, &ids).await?.len()
                < ids.iter().collect::<HashSet<_>>().len()
            {
                return outside;
            }
            if let Some(target) = target {
                // A repeating task makes its subtasks again, each in its own project.
                let below: Vec<Uuid> =
                    sqlx::query_scalar("SELECT id FROM tasks WHERE parent_id = $1")
                        .bind(target)
                        .fetch_all(&mut *conn)
                        .await?;
                if in_project(conn, account, project, &below).await?.len() < below.len() {
                    return Ok(Err(Some(
                        "A subtask of this task is in another project, so you can't finish it."
                            .into(),
                    )));
                }
                // The tool would name them.
                let blocked: Vec<Uuid> = sqlx::query_scalar(
                    "SELECT b.id FROM tasks t JOIN tasks b ON b.id = ANY(t.blocked_by) \
                     WHERE t.id = $1 AND b.status NOT IN ('done', 'wont_do')",
                )
                .bind(target)
                .fetch_all(&mut *conn)
                .await?;
                let anyway = args.get("anyway").and_then(params::boolean) == Some(true);
                if !anyway
                    && in_project(conn, account, project, &blocked).await?.len() < blocked.len()
                {
                    return Ok(Err(Some(
                        "This task waits for one in another project. Pass anyway to complete it."
                            .into(),
                    )));
                }
            }
        }
        ("notes", Some(_), Some(root)) => {
            let place = match name {
                "notes_create" => sent("parent_id"),
                _ => sent("id"),
            };
            let Some(Ok(page)) = id_of(place) else {
                return Ok(Err(match name {
                    "notes_create" => Some(format!(
                        "Send `parent_id`: the project's note, {root}, or a page under it."
                    )),
                    _ => None,
                }));
            };
            if !inside(conn, account, root, page, lock).await? {
                return outside;
            }
            if name == "notes_create" && sent("kind").is_some_and(|kind| kind != "page") {
                return Ok(Err(Some("You can only add pages here.".into())));
            }
            if name == "notes_update" && args.contains_key("parent_id") {
                return Ok(Err(Some("You can't move this note.".into())));
            }
        }
        ("calendar", None, _) => {
            if name == "events_update" {
                let Some(Ok(id)) = id_of(sent("id")) else {
                    return outside;
                };
                // One that stands for a task or an extension's record changes that too.
                let plain: Option<bool> = sqlx::query_scalar(&format!(
                    "SELECT task_id IS NULL AND extension_id IS NULL AND record_id IS NULL \
                     FROM calendar_events WHERE account_id = $1 AND id = $2 {}",
                    if lock { "FOR UPDATE" } else { "" }
                ))
                .bind(account)
                .bind(id)
                .fetch_optional(&mut *conn)
                .await?;
                if plain != Some(true) {
                    return outside;
                }
            }
        }
        _ => return outside,
    }
    if let Some(key) = other {
        return Ok(Err(Some(format!(
            "With this access you can't send `{key}`."
        ))));
    }
    if lock && !agent_access::still(conn, held).await? {
        return Ok(Err(Some("The person ended this access.".into())));
    }
    Ok(Ok(()))
}

/// Those of `ids` that are in `project`: a subtask only with the task it is under.
async fn in_project(
    conn: &mut PgConnection,
    account: Uuid,
    project: Uuid,
    ids: &[Uuid],
) -> Result<HashSet<Uuid>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(HashSet::new());
    }
    let found: Vec<Uuid> = sqlx::query_scalar(
        "SELECT t.id FROM tasks t LEFT JOIN tasks p ON p.id = t.parent_id \
         WHERE t.account_id = $1 AND t.id = ANY($3) AND CASE WHEN t.parent_id IS NULL \
           THEN t.project_id = $2 \
           ELSE p.project_id = $2 AND COALESCE(t.project_id, $2) = $2 END",
    )
    .bind(account)
    .bind(project)
    .bind(ids)
    .fetch_all(conn)
    .await?;
    Ok(found.into_iter().collect())
}

/// Whether the page is `root` or under it, with nothing archived between them.
async fn inside(
    conn: &mut PgConnection,
    account: Uuid,
    root: Uuid,
    page: Uuid,
    lock: bool,
) -> Result<bool, sqlx::Error> {
    const UP: &str = "WITH RECURSIVE up(id, parent_id, ok, depth) AS ( \
         SELECT id, parent_id, archived_at IS NULL AND kind <> 'canvas', 0 FROM pages \
           WHERE account_id = $1 AND id = $3 \
         UNION ALL SELECT p.id, p.parent_id, p.archived_at IS NULL, up.depth + 1 FROM pages p \
           JOIN up ON p.id = up.parent_id WHERE up.id <> $2 AND up.depth < 50) ";
    if lock {
        sqlx::query(&format!(
            "SELECT 1 FROM pages WHERE id IN ({UP} SELECT id FROM up) ORDER BY id \
             FOR NO KEY UPDATE"
        ))
        .bind(account)
        .bind(root)
        .bind(page)
        .execute(&mut *conn)
        .await?;
    }
    let found: Option<bool> = sqlx::query_scalar(&format!(
        "{UP} SELECT bool_or(id = $2) AND bool_and(ok) FROM up"
    ))
    .bind(account)
    .bind(root)
    .bind(page)
    .fetch_one(conn)
    .await?;
    Ok(found == Some(true))
}

/// The pages under `roots`, those too, newest first.
async fn pages_of(
    conn: &mut PgConnection,
    account: Uuid,
    roots: &[Uuid],
) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "WITH RECURSIVE down(id, depth) AS ( \
           SELECT id, 0 FROM pages WHERE account_id = $1 AND id = ANY($2) AND archived_at IS NULL \
           UNION SELECT p.id, down.depth + 1 FROM pages p JOIN down ON p.parent_id = down.id \
             WHERE p.archived_at IS NULL AND p.account_id = $1 AND down.depth < 50) \
         SELECT id FROM pages WHERE id IN (SELECT id FROM down) AND kind <> 'canvas' \
         ORDER BY updated_at DESC",
    )
    .bind(account)
    .bind(roots)
    .fetch_all(conn)
    .await
}

// ---------------------------------------------------------------------------
// Reading

fn of_area<'a>(caller: &'a Caller, area: &str) -> Vec<&'a Held> {
    caller
        .held
        .iter()
        .filter(|held| held.area == area)
        .collect()
}

/// A read of [`LENT`] for a token whose own scopes don't reach it.
pub(super) async fn read(
    caller: &Caller,
    name: &str,
    args: &Map<String, Value>,
) -> Result<Reply, ApiError> {
    workspace::reply(found(caller, name, args).await)
}

async fn found(caller: &Caller, name: &str, args: &Map<String, Value>) -> Result<Value, ApiError> {
    let ws = caller.ws();
    let account = ws.account_id;
    let mut conn = caller.state.pool.acquire().await?;
    let conn = &mut *conn;
    let text = |key: &str| args.get(key).map(params::to_s).unwrap_or_default();
    let id = Uuid::parse_str(text("id").trim());
    let projects: Vec<Uuid> = of_area(caller, "tasks")
        .iter()
        .filter_map(|h| h.project)
        .collect();
    let roots: Vec<Uuid> = of_area(caller, "notes")
        .iter()
        .filter_map(|h| h.page)
        .collect();
    let area = match name {
        "tasks_get" => {
            let id = id.map_err(|_| ApiError::not_found())?;
            let mut there = false;
            for project in &projects {
                there |= !in_project(conn, account, *project, &[id]).await?.is_empty();
            }
            if !there {
                return Err(ApiError::not_found());
            }
            "tasks"
        }
        "tasks_list" => {
            // A name that isn't a member's is answered with those that are.
            let whose = text("assignee").trim().to_lowercase();
            let known = [
                "",
                "everyone",
                "anyone",
                "all",
                "unassigned",
                "none",
                "nobody",
            ];
            if !known.contains(&whose.as_str()) {
                return Err(ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "assignee can only be everyone or unassigned with this access",
                ));
            }
            "tasks"
        }
        "notes_get" => {
            let id = id.map_err(|_| ApiError::not_found())?;
            let mut there = false;
            for root in &roots {
                there |= inside(conn, account, *root, id, false).await?;
            }
            if !there {
                return Err(ApiError::not_found());
            }
            "notes"
        }
        "notes_list" => {
            let limit = args
                .get("limit")
                .and_then(params::integer)
                .unwrap_or(50)
                .clamp(1, 200);
            let limit = usize::try_from(limit).unwrap_or(50);
            if args.get("archived") == Some(&Value::Bool(true)) {
                return Ok(json!([]));
            }
            let listed = notes(conn, &ws, &roots, &text("query"), limit).await?;
            return trimmed(conn, caller, "notes", listed).await;
        }
        _ => "calendar",
    };
    let mut writes = Writes::of(account, caller.user.id);
    writes.within = Some(projects);
    let reply = workspace::run(conn, &ws, None, &mut writes, name, args, &Meaning::Off).await?;
    if reply.error {
        return Err(ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, reply.text));
    }
    let data = serde_json::from_str(&reply.text).map_err(|_| ApiError::internal())?;
    trimmed(conn, caller, area, data).await
}

/// The words of `query`, each of which a match has.
fn words(query: &str) -> Vec<String> {
    let query: String = query.chars().take(200).collect();
    query
        .split_whitespace()
        .map(|word| format!("%{}%", like(word)))
        .collect()
}

fn like(word: &str) -> String {
    word.replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

/// Notes under `roots` that have the words of `query`, without their text.
async fn notes(
    conn: &mut PgConnection,
    ws: &Ws,
    roots: &[Uuid],
    query: &str,
    limit: usize,
) -> Result<Value, ApiError> {
    let ids = pages_of(conn, ws.account_id, roots).await?;
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM pages WHERE id = ANY($1) AND ciphertext IS NULL \
         AND title || ' ' || body ILIKE ALL($2) ORDER BY updated_at DESC LIMIT $3",
    )
    .bind(ids)
    .bind(words(query))
    .bind(limit as i64)
    .fetch_all(&mut *conn)
    .await?;
    let mut found = workspace::of_workspace(conn, ws, ("pages", "Page", true), &ids).await?;
    for note in found.iter_mut().filter_map(Value::as_object_mut) {
        note.remove("body");
    }
    Ok(json!(found))
}

/// What `search` finds in the projects that are held, added to what the token's own
/// scopes found.
pub(super) async fn search(
    caller: &Caller,
    args: &Map<String, Value>,
    own: Option<Value>,
) -> Result<Value, ApiError> {
    let mut conn = caller.state.pool.acquire().await?;
    let conn = &mut *conn;
    let ws = caller.ws();
    let query = args.get("query").map(params::to_s).unwrap_or_default();
    let mut answer = own.unwrap_or_else(|| json!({}));
    let mut any = false;
    if !caller.session.allows("read:tasks") {
        let projects: Vec<Uuid> = of_area(caller, "tasks")
            .iter()
            .filter_map(|h| h.project)
            .collect();
        let ids: Vec<Uuid> = sqlx::query_scalar(
            "SELECT t.id FROM tasks t LEFT JOIN tasks p ON p.id = t.parent_id \
             WHERE t.account_id = $1 AND title_and_notes(t) ILIKE ALL($3) \
             AND CASE WHEN t.parent_id IS NULL THEN t.project_id = ANY($2) \
               ELSE p.project_id = ANY($2) AND COALESCE(t.project_id, p.project_id) = p.project_id END \
             ORDER BY t.status = 'done', t.updated_at DESC LIMIT $4"
                .replace("title_and_notes(t)", "(t.title || ' ' || t.notes)")
                .as_str(),
        )
        .bind(ws.account_id)
        .bind(projects)
        .bind(words(&query))
        .bind(SEARCHED as i64)
        .fetch_all(&mut *conn)
        .await?;
        let found = workspace::serialized(conn, &ws, "Task", &ids).await?;
        any |= !found.is_empty();
        answer["tasks"] = trimmed(conn, caller, "tasks", json!(found)).await?;
    }
    if !caller.session.allows("read:notes") {
        let roots: Vec<Uuid> = of_area(caller, "notes")
            .iter()
            .filter_map(|h| h.page)
            .collect();
        let found = notes(conn, &ws, &roots, &query, SEARCHED).await?;
        any |= found.as_array().is_some_and(|found| !found.is_empty());
        answer["pages"] = trimmed(conn, caller, "notes", found).await?;
    }
    // It was said of the token's own part alone.
    if any && let Some(answer) = answer.as_object_mut() {
        answer.remove("inexact");
        answer.remove("absent");
    }
    Ok(answer)
}

/// The fields that an answer keeps of a record, and of the tool's own.
const SHOWN_TASK: &[&str] = &[
    "id",
    "title",
    "notes",
    "status",
    "priority",
    "duration_minutes",
    "due_on",
    "scheduled_at",
    "scheduled_end",
    "recurrence",
    "repeat_from_completion",
    "reminder_minutes",
    "snoozed_until",
    "board_column",
    "completed_at",
    "paused_at",
    "position",
    "created_at",
    "updated_at",
    "tags",
    "when",
];
const SHOWN_NOTE: &[&str] = &[
    "id",
    "kind",
    "title",
    "icon",
    "body",
    "tags",
    "updated_at",
    "edited_at",
    "date",
    "version",
    "section",
    "heading",
    "all_headings",
    "untrusted",
    "results",
    "repeated_section",
    "encrypted",
];
const SHOWN_EVENT: &[&str] = &[
    "id",
    "title",
    "starts_at",
    "ends_at",
    "all_day",
    "location",
    "meeting_url",
    "description",
    "recurrence",
    "excluded_dates",
    "series_id",
    "original_date",
    "occurrence_date",
    "timezone",
    "reminder",
    "updated_at",
    "tags",
    "read_only",
    "when",
    "encrypted",
];
const SHOWN_ALWAYS: &[&str] = &[
    "receipt_id",
    "status",
    "applied",
    "suggestion_id",
    "message",
    "already_made",
];

/// `data`, one record of `area` or a list of them, with only what this token may see: the
/// fields above, and ids of records that it reaches.
async fn trimmed(
    conn: &mut PgConnection,
    caller: &Caller,
    area: &str,
    data: Value,
) -> Result<Value, ApiError> {
    let (records, many) = match data {
        Value::Array(records) => (records, true),
        one => (vec![one], false),
    };
    let id = |value: &Value| value.as_str().and_then(|id| Uuid::parse_str(id).ok());
    let mut named: Vec<Uuid> = Vec::new();
    for record in &records {
        named.extend(id(&record["parent_id"]));
        named.extend(
            record["blocked_by"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(id),
        );
        let subtasks = record["subtasks"].as_array().into_iter().flatten();
        named.extend(subtasks.filter_map(|task| id(&task["id"])));
    }
    let account = caller.account.id;
    let mut reached: HashSet<Uuid> = HashSet::new();
    match area {
        "tasks" => {
            for project in of_area(caller, area).iter().filter_map(|held| held.project) {
                reached.extend(in_project(conn, account, project, &named).await?);
            }
        }
        "notes" => {
            let roots: Vec<Uuid> = of_area(caller, area)
                .iter()
                .filter_map(|held| held.page)
                .collect();
            if !named.is_empty() {
                reached.extend(pages_of(conn, account, &roots).await?);
            }
        }
        _ => {}
    }
    let there = |value: &Value| id(value).is_some_and(|id| reached.contains(&id));
    let shown = match area {
        "tasks" => SHOWN_TASK,
        "notes" => SHOWN_NOTE,
        _ => SHOWN_EVENT,
    };
    let keep = |record: &Value| -> Value {
        let mut out: Map<String, Value> = record
            .as_object()
            .into_iter()
            .flatten()
            .filter(|(key, _)| {
                shown.contains(&key.as_str()) || SHOWN_ALWAYS.contains(&key.as_str())
            })
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect();
        if there(&record["parent_id"]) {
            out.insert("parent_id".into(), record["parent_id"].clone());
        }
        if area == "tasks" {
            let project = id(&record["project_id"]);
            if caller
                .held
                .iter()
                .any(|held| project.is_some() && held.project == project)
            {
                out.insert("project_id".into(), record["project_id"].clone());
            }
            if let Some(all) = record["blocked_by"].as_array() {
                let all: Vec<&Value> = all.iter().filter(|id| there(id)).collect();
                out.insert("blocked_by".into(), json!(all));
            }
        }
        Value::Object(out)
    };
    let mut out: Vec<Value> = Vec::new();
    for record in &records {
        let mut kept = keep(record);
        if let Some(all) = record["subtasks"].as_array() {
            let all = all.iter().filter(|task| there(&task["id"]));
            kept["subtasks"] = all.map(keep).collect();
        }
        out.push(kept);
    }
    Ok(match many {
        true => Value::Array(out),
        false => out.pop().unwrap_or_default(),
    })
}

/// A write's answer for a token whose own scopes can't read the area.
pub(super) async fn trimmed_reply(
    caller: &Caller,
    held: &Held,
    reply: Reply,
) -> Result<Reply, ApiError> {
    if reply.error || own(&caller.session, &held.area) >= Level::Read {
        return Ok(reply);
    }
    let data = serde_json::from_str(&reply.text).map_err(|_| ApiError::internal())?;
    let mut conn = caller.state.pool.acquire().await?;
    workspace::reply(trimmed(&mut conn, caller, &held.area, data).await)
}

// ---------------------------------------------------------------------------
// Deleting events

/// An event as the card shows it. `stamp` is when it last changed.
#[derive(FromRow)]
struct Named {
    id: Uuid,
    title: Option<String>,
    starts_at: Option<chrono::NaiveDateTime>,
    ends_at: Option<chrono::NaiveDateTime>,
    all_day: bool,
    timezone: Option<String>,
    repeats: bool,
    stamp: String,
}

async fn named(
    conn: &mut PgConnection,
    account: Uuid,
    ids: &[Uuid],
    lock: bool,
) -> Result<Vec<Value>, sqlx::Error> {
    let shown = crate::routes::calendar::shown(conn, account, "id").await?;
    let rows: Vec<Named> = sqlx::query_as(&format!(
        "SELECT id, title, starts_at, ends_at, COALESCE(all_day, false) AS all_day, timezone, \
         recurrence IS NOT NULL AS repeats, updated_at::text AS stamp FROM calendar_events \
         WHERE account_id = $1 AND id = ANY($2) AND source <> 'feed' \
         AND (ciphertext IS NULL OR ciphertext = '') {shown} ORDER BY id {}",
        if lock { "FOR UPDATE" } else { "" }
    ))
    .bind(account)
    .bind(ids)
    .fetch_all(conn)
    .await?;
    let mut found: Vec<Value> = rows
        .into_iter()
        .map(|event| {
            let at = |at: Option<chrono::NaiveDateTime>| at.map(|at| time::json(at, Tz::UTC));
            json!({
                "id": event.id,
                "title": event.title.as_deref().map(agent_access::plain),
                "starts_at": at(event.starts_at),
                "ends_at": at(event.ends_at),
                "all_day": event.all_day,
                "timezone": event.timezone,
                "repeats": event.repeats,
                "stamp": event.stamp,
            })
        })
        .collect();
    let place = |event: &Value| {
        let id = event["id"].as_str().and_then(|id| Uuid::parse_str(id).ok());
        ids.iter().position(|one| Some(*one) == id)
    };
    found.sort_by_key(place);
    Ok(found)
}

/// The events `ids` for a new request, or why it can't be made.
async fn events(
    conn: &mut PgConnection,
    account: Uuid,
    ids: &[String],
) -> Result<Result<Vec<Value>, String>, ApiError> {
    let mut parsed: Vec<Uuid> = ids
        .iter()
        .filter_map(|id| Uuid::parse_str(id.trim()).ok())
        .collect();
    let all = parsed.len() == ids.len();
    let mut seen = HashSet::new();
    parsed.retain(|id| seen.insert(*id));
    if parsed.is_empty() || parsed.len() > MAX_ITEMS {
        return Ok(Err(format!(
            "Send `items`: the ids of 1 to {MAX_ITEMS} events."
        )));
    }
    let found = named(conn, account, &parsed, false).await?;
    if !all || found.len() < parsed.len() {
        return Ok(Err(
            "Not every one of `items` is an event that can be deleted here.".into(),
        ));
    }
    Ok(Ok(found))
}

/// `items` as they are now, without those that are gone.
pub(in crate::routes) async fn as_now(
    conn: &mut PgConnection,
    account: Uuid,
    items: &[Value],
) -> Result<Vec<Value>, sqlx::Error> {
    named(conn, account, &ids_of(items), false).await
}

fn ids_of(items: &[Value]) -> Vec<Uuid> {
    let ids = items.iter().filter_map(|item| item["id"].as_str());
    ids.filter_map(|id| Uuid::parse_str(id).ok()).collect()
}

/// The member who said yes, and the agent that asked.
pub(in crate::routes) struct By<'a> {
    ws: Ws,
    account: Uuid,
    preferences: &'a Value,
    user: Uuid,
    user_name: &'a str,
    identity: Uuid,
    session: Uuid,
    agent: String,
}

impl<'a> By<'a> {
    pub(in crate::routes) fn of<C>(ctx: &'a Ctx<C>, session: Uuid, agent: String) -> Self {
        Self {
            ws: Ws::of(ctx),
            account: ctx.account.id,
            preferences: &ctx.account.preferences,
            user: ctx.user.id,
            user_name: &ctx.user.name,
            identity: ctx.session.identity_id,
            session,
            agent,
        }
    }
}

const DELETE: &str = "events_delete";

/// Deletes `items` as changes of the agent that the member accepts, so that they are
/// listed and undone as those. `None`, with nothing deleted that the caller keeps, when
/// one isn't as the card showed it.
pub(in crate::routes) async fn delete(
    conn: &mut PgConnection,
    by: &By<'_>,
    items: &[Value],
) -> Result<Option<(Vec<Uuid>, Events)>, ApiError> {
    let now = named(conn, by.account, &ids_of(items), true).await?;
    let same = |a: &Value, b: &Value| a["id"] == b["id"] && a["stamp"] == b["stamp"];
    if now.len() != items.len() || !now.iter().zip(items).all(|(a, b)| same(a, b)) {
        return Ok(None);
    }
    let publisher = Publisher {
        account_id: by.account,
        preferences: by.preferences,
        user_id: by.user,
        user_name: by.user_name,
        zone: by.ws.zone,
        full_session: true,
        maker: Maker::mcp_client(&by.agent),
    };
    let tool = toolbox::workspace_tool(conn, by.account, DELETE, false, false).await?;
    let tool = tool.ok_or_else(ApiError::internal)?;
    let mut made = Vec::new();
    let mut events = Events::new(by.account);
    for item in items {
        // Deleting a series took the events that replace single days of it along.
        if named(conn, by.account, &ids_of(std::slice::from_ref(item)), false)
            .await?
            .is_empty()
        {
            continue;
        }
        let args = Map::from_iter([("id".to_string(), item["id"].clone())]);
        let summary = toolbox::summary(conn, &tool, &args, by.account, by.ws.zone, None).await?;
        let id: Uuid = sqlx::query_scalar(
            "INSERT INTO ai_actions (user_id, account_id, session_id, client, tool, arguments, \
             summary, status, suggested, created_at, updated_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true, $9, $9) RETURNING id",
        )
        .bind(by.user)
        .bind(by.account)
        .bind(by.session)
        .bind(&by.agent)
        .bind(DELETE)
        .bind(Value::Object(args))
        .bind(summary)
        .bind(ActionStatus::Proposed.as_str())
        .bind(time::now())
        .fetch_one(&mut *conn)
        .await?;
        let action = actions::reload(conn, id).await?;
        let writer = actions::suggester(conn, &action, by.identity).await?;
        let applied = executor::apply(conn, &action, &by.ws, None, &publisher);
        match crate::changes::as_writer(writer, applied).await {
            Ok(sends) => events.extend(sends),
            Err(Failure::Refused(why)) => {
                return Err(ApiError::new(StatusCode::CONFLICT, why));
            }
            Err(Failure::Api(error)) => return Err(error),
        }
        if actions::reload(conn, id).await?.status != ActionStatus::Applied {
            return Ok(None);
        }
        made.push(id);
    }
    Ok(Some((made, events)))
}

/// Puts back what [`delete`] deleted, and answers those of `items` as they are now: an
/// event that comes back has another id.
pub(in crate::routes) async fn put_back(
    conn: &mut PgConnection,
    by: &By<'_>,
    made: &[Uuid],
    items: &[Value],
) -> Result<(Events, Vec<Value>), ApiError> {
    let mut events = Events::new(by.account);
    let mut items = items.to_vec();
    for id in made.iter().rev() {
        let action = actions::reload(conn, *id).await?;
        // Undone already, under "Changes they made".
        if action.status != ActionStatus::Applied {
            continue;
        }
        match executor::undo(conn, &action, &by.ws).await {
            Ok((sends, _)) => {
                let mut back = sends.changed().iter();
                let back =
                    back.find(|(record, what, _)| *record == "CalendarEvent" && *what == "created");
                let was = &action.arguments["id"];
                if let (Some((.., id)), Some(item)) =
                    (back, items.iter_mut().find(|item| item["id"] == *was))
                {
                    item["id"] = json!(id);
                }
                events.extend(sends);
            }
            Err(Failure::Refused(why)) => {
                return Err(ApiError::new(StatusCode::CONFLICT, why));
            }
            Err(Failure::Api(error)) => return Err(error),
        }
    }
    let items = as_now(conn, by.account, &items).await?;
    Ok((events, items))
}
