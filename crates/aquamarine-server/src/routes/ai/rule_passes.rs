//! The notes agents' rule passes (G16, G18, G19, G21 in the agents plan):
//! tools a workflow's tool step runs with no model, so they work with AI
//! off. Each reads the notes the server can read, through the rules in
//! `aquamarine_core::note_agents`, and proposes concrete changes in the
//! run's change set: `notes_replace_line`, `notes_upsert` or a template
//! made with `notes_create`.
//!
//! They are not workspace tools: neither the app's AI nor MCP clients see
//! them. Only `fixed_step` lists and runs them. Notes sealed end to end are
//! skipped and counted; a device could run the same core rules on them
//! (the wasm build exports them), which is not built yet.
use std::collections::{HashMap, HashSet};

use aquamarine_core::identity;
use aquamarine_core::note_agents::{
    self, DISTIL_SECTION, Daily, LinkOptions, Newer, Target, Topic,
};
use chrono::{NaiveDate, NaiveDateTime, TimeDelta};
use serde_json::{Value, json};
use sqlx::{Connection, PgConnection, PgPool, Row};
use uuid::Uuid;

use super::fixed_step::{self, Saved};
use super::toolbox::{self, Tool};
use super::{agent, corrections, existing_records};
use crate::routes::identity::PROJECT_SHOWN;
use crate::routes::tasks::Ws;
use crate::{ApiError, time};

pub(crate) const REPLACE_LINE: &str = "notes_replace_line";
pub(crate) const GARDEN_LINKS: &str = "notes_garden_links";
pub(crate) const CHECK_LINES: &str = "notes_check_lines";
pub(crate) const DISTIL: &str = "notes_distil";
pub(crate) const SPOT_TEMPLATES: &str = "notes_spot_templates";
pub(crate) const FIND_MERGES: &str = "notes_find_merges";
pub(crate) const FIND_HOMES: &str = "notes_find_homes";

mod tidy;

const PASSES: &[(&str, &str)] = &[
    (
        GARDEN_LINKS,
        "Link plain-text mentions of other notes' titles, people and projects in the notes changed since the last run. An exact, unique name is linked; a near one waits as a suggestion in the note's margin. At most 10 links a note a day, and never a link that was removed or ignored.",
    ),
    (
        CHECK_LINES,
        "Find lines in notes from the last 30 days that still read as ahead although their day has passed (\"due Friday\"), or are to be decided where a newer linked note settles them. Each waits as a suggestion in the note's margin.",
    ),
    (
        DISTIL,
        "Gather lines from the last week's daily notes that link or tag a note, and propose adding them to that note under \"From daily notes\", each linking back to its day.",
    ),
    (
        SPOT_TEMPLATES,
        "When three or more notes share the same headings, offer a template made from them.",
    ),
    (
        FIND_MERGES,
        "Find notes or open tasks with the same title, and notes whose text is mostly inside another's, and propose merging each pair: the note that holds the other stays, otherwise the older one. At most 20 a run, and never a pair proposed before.",
    ),
    (
        FIND_HOMES,
        "For notes a week old with no folder, links or tags, propose the folder their closest notes share and links to those notes; propose merging tags that differ only in case, separators, a plural or one letter.",
    ),
];

/// Links one note gets from the gardener in a day.
const LINKS_A_DAY: i64 = 10;
/// The most notes one pass reads in full.
const NOTES_READ: i64 = 200;
/// The most titles the gardener links to.
const TARGETS: usize = 2000;
/// How far back the line check reads notes.
const CHECK_DAYS: i64 = 30;
/// How far back the distiller reads daily notes.
const DISTIL_DAYS: i64 = 7;
/// How far back template spotting reads notes.
const TEMPLATE_DAYS: i64 = 90;
/// Notes that share headings before a template is offered.
const TEMPLATE_AFTER: usize = 3;
/// The text a pass's reply gives for sealed notes it could not read.
const SKIPPED: &str = "encrypted notes skipped";

pub(crate) fn is_pass(name: &str) -> bool {
    PASSES.iter().any(|(pass, _)| *pass == name)
}

/// The passes as tools a fixed step may choose. They take no arguments.
pub(super) fn tools() -> Vec<Tool> {
    PASSES
        .iter()
        .map(|(name, description)| Tool {
            name: (*name).to_string(),
            description: (*description).to_string(),
            input_schema: json!({ "type": "object", "properties": {} }),
            write: true,
            server: None,
            remote_name: None,
            extension: None,
        })
        .collect()
}

/// `body` with the one line that reads `line` replaced by `text`. The line
/// must occur exactly once, so that the change lands where it was meant.
pub(crate) fn replace_line(body: &str, line: &str, text: &str) -> Result<String, &'static str> {
    if line.is_empty() || line.contains('\n') {
        return Err("Give the line as the note has it, without line breaks.");
    }
    if text.contains('\n') {
        return Err("The new text must be one line.");
    }
    let mut found = 0;
    let mut out = String::with_capacity(body.len() + text.len());
    for piece in body.split_inclusive('\n') {
        let (content, end) = match piece.strip_suffix("\r\n") {
            Some(content) => (content, "\r\n"),
            None => match piece.strip_suffix('\n') {
                Some(content) => (content, "\n"),
                None => (piece, ""),
            },
        };
        if content == line {
            found += 1;
            out.push_str(text);
        } else {
            out.push_str(content);
        }
        out.push_str(end);
    }
    match found {
        0 => Err("The line is no longer in the note."),
        1 => Ok(out),
        _ => Err("The line is in the note more than once."),
    }
}

/// One change a pass proposes.
struct Proposal {
    tool: &'static str,
    args: Value,
    summary: String,
    /// Saved at once when the step saves; otherwise it waits.
    may_save: bool,
    /// Shown only as a suggestion mark in the note's margin.
    margin_only: bool,
}

/// A note as the passes read it.
struct Note {
    id: Uuid,
    title: String,
    body: String,
    aliases: Vec<String>,
    link_titles: Vec<String>,
    note_date: Option<NaiveDate>,
    created_at: NaiveDateTime,
    updated_at: NaiveDateTime,
}

const NOTE_COLUMNS: &str = "id, title, COALESCE(body, '') AS body, aliases, \
     COALESCE(link_titles, '{}') AS link_titles, note_date, created_at, updated_at";
/// Notes a pass may read and change: pages, not archived, drafts or
/// templates, and not sealed.
const PLAIN_NOTES: &str = "account_id = $1 AND kind = 'page' AND archived_at IS NULL \
     AND NOT template AND NOT draft AND ciphertext IS NULL";

fn note(row: &sqlx::postgres::PgRow) -> Result<Note, sqlx::Error> {
    Ok(Note {
        id: row.try_get("id")?,
        title: row.try_get("title")?,
        body: row.try_get("body")?,
        aliases: row.try_get("aliases")?,
        link_titles: row.try_get("link_titles")?,
        note_date: row
            .try_get::<Option<String>, _>("note_date")?
            .and_then(|d| NaiveDate::parse_from_str(&d, "%Y-%m-%d").ok()),
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}

/// The run's workflow, its agent, and when the workflow's run before this
/// one started.
struct Run {
    workflow: Uuid,
    agent: Option<Uuid>,
    previous: Option<NaiveDateTime>,
}

async fn of_run(conn: &mut PgConnection, run: Uuid) -> Result<Run, sqlx::Error> {
    let row = sqlx::query(
        "SELECT r.workflow_id, w.agent_id, (SELECT max(p.created_at) FROM ai_runs p \
         WHERE p.workflow_id = r.workflow_id AND p.id <> r.id AND p.created_at <= r.created_at \
         AND NOT p.context ? 'replay') AS previous \
         FROM ai_runs r JOIN workflows w ON w.id = r.workflow_id WHERE r.id = $1",
    )
    .bind(run)
    .fetch_one(&mut *conn)
    .await?;
    Ok(Run {
        workflow: row.try_get("workflow_id")?,
        agent: row.try_get("agent_id")?,
        previous: row.try_get("previous")?,
    })
}

/// SQL for the actions `a` this agent proposed before, by workflow `$2`
/// or any workflow of agent `$3`, with tool `$4`.
const MINE: &str = "a.account_id = $1 AND a.tool = $4 AND EXISTS (SELECT 1 FROM ai_runs hr \
     JOIN workflows hw ON hw.id = hr.workflow_id WHERE hr.id = a.ai_run_id \
     AND (hw.id = $2 OR hw.agent_id = $3))";

async fn sealed_count(
    conn: &mut PgConnection,
    account: Uuid,
    since: NaiveDateTime,
) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT count(*) FROM pages WHERE account_id = $1 AND kind = 'page' \
         AND archived_at IS NULL AND ciphertext IS NOT NULL AND updated_at > $2",
    )
    .bind(account)
    .bind(since)
    .fetch_one(conn)
    .await
}

/// Runs the pass `name` for the run `by` (its id, user and workspace) and
/// answers its reply. Each proposal joins the run's change set; one the
/// pass may save is saved when the step saves, as a fixed step's is.
pub(super) async fn run(
    pool: &PgPool,
    by: (Uuid, Uuid, Uuid),
    name: &str,
    saves: bool,
) -> Result<Result<String, String>, ApiError> {
    let (run_id, user, account) = by;
    let mut conn = pool.acquire().await?;
    let workspace = agent::account(&mut conn, account).await?;
    let ws = Ws::new(&workspace, time::zone_of(&workspace.preferences));
    let run = of_run(&mut conn, run_id).await?;
    let now = time::now();
    let (proposals, since) = match name {
        GARDEN_LINKS => {
            let since = run.previous.unwrap_or(now - TimeDelta::days(1));
            let markdown =
                crate::preferences::get(&workspace.preferences, "link_style") == json!("markdown");
            (
                garden(&mut conn, account, &run, since, now, markdown).await?,
                since,
            )
        }
        CHECK_LINES => {
            let since = now - TimeDelta::days(CHECK_DAYS);
            (
                check(
                    &mut conn,
                    account,
                    &run,
                    since,
                    time::today(ws.zone),
                    ws.zone,
                )
                .await?,
                since,
            )
        }
        DISTIL => {
            let since = now - TimeDelta::days(DISTIL_DAYS);
            (
                distil(&mut conn, account, &run, time::today(ws.zone)).await?,
                since,
            )
        }
        // Both read the whole workspace, so every sealed note was skipped.
        FIND_MERGES => (
            tidy::find_merges(&mut conn, (user, account), &run, now, ws.zone).await?,
            NaiveDateTime::default(),
        ),
        FIND_HOMES => {
            let markdown =
                crate::preferences::get(&workspace.preferences, "link_style") == json!("markdown");
            (
                tidy::find_homes(&mut conn, (user, account), &run, now, markdown).await?,
                NaiveDateTime::default(),
            )
        }
        _ => {
            let since = now - TimeDelta::days(TEMPLATE_DAYS);
            (templates(&mut conn, account, &run, since).await?, since)
        }
    };
    let skipped = sealed_count(&mut conn, account, since).await?;
    let own = toolbox::own_tools(&mut conn, account).await?;
    let mut done = 0;
    let mut waiting = 0;
    let mut problems = Vec::new();
    let mut left_out = 0;
    for proposal in proposals {
        let Some(tool) = own.iter().find(|t| t.name == proposal.tool) else {
            continue;
        };
        let of = (tool, &proposal.args, proposal.summary.as_str());
        if corrections::was_refused(&mut conn, (account, user), of).await? {
            left_out += 1;
            continue;
        }
        let mut tx = conn.begin().await?;
        if !agent::hold_running(&mut tx, run_id).await? {
            return Err(agent::run_ended());
        }
        let action = agent::propose(
            &mut tx,
            by,
            tool,
            proposal.args,
            &proposal.summary,
            now,
            None,
        )
        .await?;
        if proposal.margin_only {
            sqlx::query("UPDATE ai_actions SET margin_only = true WHERE id = $1")
                .bind(action)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        if !(saves && proposal.may_save) {
            waiting += 1;
            continue;
        }
        match fixed_step::save_now(pool, by, action, &ws).await? {
            Saved::Done => done += 1,
            Saved::Failed(error) => problems.push(format!("{}: {error}", proposal.summary)),
            Saved::Held(_) | Saved::Refused(_) | Saved::Rejected(_) => waiting += 1,
        }
    }
    let reply = reply(done, waiting, skipped, &problems);
    let left_out = corrections::left_out(left_out);
    Ok(Ok(format!("{reply} {left_out}").trim_end().to_string()))
}

fn reply(done: usize, waiting: usize, skipped: i64, problems: &[String]) -> String {
    let mut parts = Vec::new();
    if done > 0 {
        parts.push(format!("{done} saved"));
    }
    if waiting > 0 {
        parts.push(format!("{waiting} waiting for you"));
    }
    if parts.is_empty() {
        parts.push("Nothing to change".into());
    }
    let mut out = format!("{}.", parts.join(", "));
    if skipped > 0 {
        out.push_str(&format!(" {skipped} {SKIPPED}."));
    }
    for problem in problems {
        out.push_str(&format!(" {}.", problem.trim_end_matches('.')));
    }
    out
}

async fn notes_where(
    conn: &mut PgConnection,
    account: Uuid,
    filter: &str,
    bind: NaiveDateTime,
) -> Result<Vec<Note>, sqlx::Error> {
    let rows = sqlx::query(&format!(
        "SELECT {NOTE_COLUMNS} FROM pages WHERE {PLAIN_NOTES} AND {filter} \
         ORDER BY updated_at DESC LIMIT {NOTES_READ}"
    ))
    .bind(account)
    .bind(bind)
    .fetch_all(&mut *conn)
    .await?;
    rows.iter().map(note).collect()
}

/// G16: mentions in the notes changed since the last run.
async fn garden(
    conn: &mut PgConnection,
    account: Uuid,
    run: &Run,
    since: NaiveDateTime,
    now: NaiveDateTime,
    markdown: bool,
) -> Result<Vec<Proposal>, ApiError> {
    let changed = notes_where(conn, account, "updated_at > $2", since).await?;
    if changed.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(&format!(
        "SELECT id, title, aliases, parent_id FROM pages WHERE {PLAIN_NOTES} \
         AND note_date IS NULL AND btrim(title) <> '' ORDER BY updated_at DESC"
    ))
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    let folders = if markdown {
        folder_paths(conn, account).await?
    } else {
        HashMap::new()
    };
    let mut targets = Vec::with_capacity(rows.len());
    for (n, row) in rows.iter().enumerate() {
        let parent: Option<Uuid> = row.try_get("parent_id")?;
        targets.push(Target {
            id: target_id(n, row.try_get("id")?),
            title: row.try_get("title")?,
            aliases: row.try_get("aliases")?,
            folders: parent
                .and_then(|p| folders.get(&p).cloned())
                .unwrap_or_default(),
            record: None,
        });
    }
    targets.extend(people_targets(conn, account).await?);
    // Each project with its own note, which doesn't link to it.
    let projects = sqlx::query(&format!(
        "SELECT id, name, other_names, page_id FROM projects WHERE account_id = $1 \
         AND archived_at IS NULL AND {PROJECT_SHOWN} ORDER BY updated_at DESC"
    ))
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    let mut own_projects: Vec<(Uuid, String)> = Vec::new();
    for (n, row) in projects.iter().enumerate() {
        let record: Uuid = row.try_get("id")?;
        let id = target_id(n, record);
        let page: Option<Uuid> = row.try_get("page_id")?;
        own_projects.extend(page.map(|page| (page, id.clone())));
        targets.push(Target {
            record: Some(format!("aquamarine/project-{record}")),
            id,
            title: row.try_get("name")?,
            aliases: row.try_get("other_names")?,
            folders: Vec::new(),
        });
    }
    let mut out = Vec::new();
    for note in changed {
        // Every link this agent ever proposed for the note, whatever became
        // of it: undone, ignored, removed later or still waiting.
        let history = sqlx::query(&format!(
            "SELECT a.arguments->>'link' AS link, a.created_at > $6 AS today FROM ai_actions a \
             WHERE {MINE} AND a.arguments->>'id' = $5 AND a.arguments ? 'link'"
        ))
        .bind(account)
        .bind(run.workflow)
        .bind(run.agent)
        .bind(REPLACE_LINE)
        .bind(note.id.to_string())
        .bind(now - TimeDelta::days(1))
        .fetch_all(&mut *conn)
        .await?;
        let mut tried = HashSet::new();
        let mut today = 0;
        for row in &history {
            let link: Option<String> = row.try_get("link")?;
            tried.extend(link.map(|l| l.to_lowercase()));
            if row.try_get::<bool, _>("today")? {
                today += 1;
            }
        }
        let left = (LINKS_A_DAY - today).max(0) as usize;
        if left == 0 {
            continue;
        }
        let skip = targets
            .iter()
            .filter(|t| tried.contains(&t.title.to_lowercase()))
            .map(|t| t.id.clone())
            .chain(
                own_projects
                    .iter()
                    .filter(|(page, _)| *page == note.id)
                    .map(|(_, id)| id.clone()),
            )
            .chain([String::new()])
            .collect();
        let options = LinkOptions {
            own_title: note.title.clone(),
            markdown,
            limit: left,
            skip,
        };
        for edit in note_agents::link_mentions(&note.body, &targets, &options) {
            let mut args = json!({
                "id": note.id.to_string(),
                "line": edit.line,
                "text": edit.text,
                "link": edit.title,
            });
            if !edit.exact {
                args["reason"] = json!(format!("Close to “{}”", edit.title));
            }
            out.push(Proposal {
                tool: REPLACE_LINE,
                summary: format!("Link “{}” to {}", edit.found, edit.title),
                args,
                may_save: edit.exact,
                margin_only: !edit.exact,
            });
        }
    }
    Ok(out)
}

/// The id of the `n`th target of its kind. One past `TARGETS` has none and is
/// not linked: it is there so that its name counts as taken.
fn target_id(n: usize, id: Uuid) -> String {
    if n < TARGETS {
        id.to_string()
    } else {
        String::new()
    }
}

/// The people a mention may link to. None while People is end-to-end
/// encrypted, also for a record its device has yet to seal.
async fn people_targets(conn: &mut PgConnection, account: Uuid) -> Result<Vec<Target>, ApiError> {
    let plain: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM extension_installs WHERE account_id = $1 \
         AND extension_id = 'people' \
         AND COALESCE(encrypted_collections -> 'people', 'null') = 'null')",
    )
    .bind(account)
    .fetch_one(&mut *conn)
    .await?;
    if !plain {
        return Ok(Vec::new());
    }
    let people = existing_records::readable(conn, account, ("people", "people"), None).await?;
    let text = |value: &Value| {
        value
            .as_str()
            .map(str::trim)
            .unwrap_or_default()
            .to_string()
    };
    Ok(people
        .into_iter()
        .rev()
        .filter(|(_, data)| data["archived"] != json!(true) && !text(&data["name"]).is_empty())
        .enumerate()
        .map(|(n, (id, data))| Target {
            id: target_id(n, id),
            title: text(&data["name"]),
            aliases: std::iter::once(text(&data["nickname"]))
                .chain(identity::other_names(&data).map(String::from))
                .collect(),
            folders: Vec::new(),
            record: Some(format!("people/{id}")),
        })
        .collect())
}

/// Each folder's path, top first, for Markdown links.
async fn folder_paths(
    conn: &mut PgConnection,
    account: Uuid,
) -> Result<HashMap<Uuid, Vec<String>>, sqlx::Error> {
    let rows: Vec<(Uuid, Option<Uuid>, String)> = sqlx::query_as(
        "SELECT id, parent_id, title FROM pages WHERE account_id = $1 AND kind <> 'page' \
         AND archived_at IS NULL",
    )
    .bind(account)
    .fetch_all(conn)
    .await?;
    let by_id: HashMap<Uuid, (Option<Uuid>, String)> =
        rows.into_iter().map(|(id, p, t)| (id, (p, t))).collect();
    let mut out = HashMap::new();
    for id in by_id.keys() {
        let mut path = Vec::new();
        let mut at = Some(*id);
        while let Some(current) = at {
            let Some((parent, title)) = by_id.get(&current) else {
                break;
            };
            path.push(title.clone());
            at = *parent;
            if path.len() > 32 {
                break;
            }
        }
        path.reverse();
        out.insert(*id, path);
    }
    Ok(out)
}

/// The day a note was written, when all of it was: a daily note's day, or
/// the day of a note made and last changed on the same day.
fn written_on(note: &Note, zone: chrono_tz::Tz) -> Option<NaiveDate> {
    note.note_date.or_else(|| {
        let made = time::date_in(note.created_at, zone);
        (made == time::date_in(note.updated_at, zone)).then_some(made)
    })
}

/// G18: lines in recent notes that have gone out of date.
async fn check(
    conn: &mut PgConnection,
    account: Uuid,
    run: &Run,
    since: NaiveDateTime,
    today: NaiveDate,
    zone: chrono_tz::Tz,
) -> Result<Vec<Proposal>, ApiError> {
    let notes = notes_where(conn, account, "updated_at > $2", since).await?;
    let asked: HashSet<(String, String)> = sqlx::query_as::<_, (String, String)>(&format!(
        "SELECT a.arguments->>'id', a.arguments->>'line' FROM ai_actions a \
         WHERE {MINE} AND a.arguments ? 'line' AND a.arguments ? 'id'"
    ))
    .bind(account)
    .bind(run.workflow)
    .bind(run.agent)
    .bind(REPLACE_LINE)
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .collect();
    let by_title: HashMap<String, usize> = notes
        .iter()
        .enumerate()
        .map(|(i, n)| (n.title.to_lowercase(), i))
        .collect();
    let mut out = Vec::new();
    for note in &notes {
        let own = note.title.to_lowercase();
        // Notes it links to and notes that link to it, changed after it.
        let newer: Vec<Newer> = notes
            .iter()
            .filter(|other| other.id != note.id && other.updated_at > note.updated_at)
            .filter(|other| {
                note.link_titles.iter().any(|t| {
                    by_title
                        .get(&t.to_lowercase())
                        .is_some_and(|i| notes[*i].id == other.id)
                }) || other.link_titles.iter().any(|t| t.to_lowercase() == own)
            })
            .map(|other| Newer {
                title: other.title.clone(),
                date: time::date_in(other.updated_at, zone).to_string(),
                body: other.body.clone(),
            })
            .collect();
        for edit in note_agents::stale_lines(&note.body, written_on(note, zone), today, &newer) {
            if asked.contains(&(note.id.to_string(), edit.line.clone())) {
                continue;
            }
            out.push(Proposal {
                tool: REPLACE_LINE,
                summary: format!("Update “{}”", edit.line.trim()),
                args: json!({
                    "id": note.id.to_string(),
                    "line": edit.line,
                    "text": edit.text,
                    "reason": edit.reason,
                }),
                may_save: false,
                margin_only: true,
            });
        }
    }
    Ok(out)
}

/// G19: the last week's daily-note lines, gathered into the notes they
/// name.
async fn distil(
    conn: &mut PgConnection,
    account: Uuid,
    run: &Run,
    today: NaiveDate,
) -> Result<Vec<Proposal>, ApiError> {
    let from = today - TimeDelta::days(DISTIL_DAYS);
    let rows = sqlx::query(&format!(
        "SELECT {NOTE_COLUMNS} FROM pages WHERE {PLAIN_NOTES} AND note_date >= $2 \
         ORDER BY note_date LIMIT {NOTES_READ}"
    ))
    .bind(account)
    // `note_date` is text, YYYY-MM-DD, so it sorts as the days do.
    .bind(from.to_string())
    .fetch_all(&mut *conn)
    .await?;
    let days: Vec<Note> = rows.iter().map(note).collect::<Result<_, _>>()?;
    let named: HashSet<String> = days
        .iter()
        .flat_map(|d| d.link_titles.iter().map(|t| t.to_lowercase()))
        .collect();
    let mut daily = Vec::with_capacity(days.len());
    for day in &days {
        let Some(date) = day.note_date else { continue };
        daily.push(Daily {
            title: day.title.clone(),
            date: date.to_string(),
            body: day.body.clone(),
        });
    }
    // Topics: notes a daily note links to, or whose title a tag spells.
    let rows = sqlx::query(&format!(
        "SELECT {NOTE_COLUMNS} FROM pages WHERE {PLAIN_NOTES} AND note_date IS NULL \
         AND btrim(title) <> '' ORDER BY updated_at DESC LIMIT {TARGETS}"
    ))
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    let candidates: Vec<Note> = rows.iter().map(note).collect::<Result<_, _>>()?;
    let text: String = daily.iter().map(|d| d.body.to_lowercase()).collect();
    let topics: Vec<(&Note, Topic)> = candidates
        .iter()
        .filter(|n| {
            let tag = format!(
                "#{}",
                n.title
                    .trim()
                    .to_lowercase()
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join("-")
            );
            named.contains(&n.title.to_lowercase()) || text.contains(&tag)
        })
        .map(|n| {
            (
                n,
                Topic {
                    id: n.id.to_string(),
                    title: n.title.clone(),
                    aliases: n.aliases.clone(),
                },
            )
        })
        .collect();
    let waiting: HashSet<String> = sqlx::query_scalar::<_, String>(&format!(
        "SELECT a.arguments->>'id' FROM ai_actions a WHERE {MINE} AND a.status = 'proposed' \
         AND a.arguments ? 'id'"
    ))
    .bind(account)
    .bind(run.workflow)
    .bind(run.agent)
    .bind("notes_upsert")
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .collect();
    let only: Vec<Topic> = topics.iter().map(|(_, t)| t.clone()).collect();
    let bodies: HashMap<String, &str> = topics
        .iter()
        .map(|(n, t)| (t.id.clone(), n.body.as_str()))
        .collect();
    let mut out = Vec::new();
    for found in note_agents::distil(&daily, &only) {
        if waiting.contains(&found.topic) {
            continue;
        }
        let body = bodies.get(&found.topic).copied().unwrap_or_default();
        let entries: Vec<String> = found
            .entries
            .into_iter()
            .filter(|e| !body.contains(e.trim_start_matches("- ")))
            .collect();
        if entries.is_empty() {
            continue;
        }
        let count = entries.len();
        out.push(Proposal {
            tool: "notes_upsert",
            summary: format!(
                "Add {count} {} from daily notes to “{}”",
                if count == 1 { "line" } else { "lines" },
                found.title
            ),
            args: json!({ "id": found.topic, "section": DISTIL_SECTION, "entries": entries }),
            may_save: true,
            margin_only: false,
        });
    }
    Ok(out)
}

/// G21: a template for each heading structure three notes share, once.
async fn templates(
    conn: &mut PgConnection,
    account: Uuid,
    run: &Run,
    since: NaiveDateTime,
) -> Result<Vec<Proposal>, ApiError> {
    let notes = notes_where(
        conn,
        account,
        "updated_at > $2 AND note_date IS NULL",
        since,
    )
    .await?;
    let template_bodies: Vec<String> = sqlx::query_scalar(
        "SELECT COALESCE(body, '') FROM pages WHERE account_id = $1 AND template \
         AND archived_at IS NULL AND ciphertext IS NULL",
    )
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    let offered: Vec<String> = sqlx::query_scalar(&format!(
        "SELECT COALESCE(a.arguments->>'body', '') FROM ai_actions a WHERE {MINE} \
         AND a.arguments @> '{{\"template\": true}}'::jsonb"
    ))
    .bind(account)
    .bind(run.workflow)
    .bind(run.agent)
    .bind("notes_create")
    .fetch_all(&mut *conn)
    .await?;
    let taken: HashSet<String> = template_bodies
        .iter()
        .chain(&offered)
        .filter_map(|b| note_agents::heading_signature(b))
        .collect();
    let mut groups: HashMap<String, Vec<&Note>> = HashMap::new();
    for note in &notes {
        if let Some(signature) = note_agents::heading_signature(&note.body) {
            groups.entry(signature).or_default().push(note);
        }
    }
    let mut groups: Vec<(String, Vec<&Note>)> = groups
        .into_iter()
        .filter(|(signature, notes)| notes.len() >= TEMPLATE_AFTER && !taken.contains(signature))
        .collect();
    groups.sort_by_key(|(_, notes)| std::cmp::Reverse(notes[0].updated_at));
    Ok(groups
        .into_iter()
        .map(|(_, notes)| {
            let first = notes[0];
            let body = note_agents::template_body(&first.body);
            let title = template_title(&body, &first.title);
            Proposal {
                tool: "notes_create",
                summary: format!(
                    "Make a template from {} notes like “{}”",
                    notes.len(),
                    first.title
                ),
                args: json!({ "title": title, "body": body, "template": true }),
                may_save: true,
                margin_only: false,
            }
        })
        .collect())
}

/// A template's title: its first heading without the date, else the note's
/// title, then "template".
fn template_title(body: &str, fallback: &str) -> String {
    let name = heading_name(body)
        .or_else(|| heading_name(&note_agents::template_body(&format!("# {fallback}\n"))))
        .unwrap_or_default();
    if name.is_empty() {
        "Template".into()
    } else {
        format!("{name} template")
    }
}

/// The first heading of a template's body, without its date.
fn heading_name(body: &str) -> Option<String> {
    body.lines()
        .find(|l| l.starts_with('#'))
        .map(|l| {
            l.trim_start_matches('#')
                .replace(note_agents::DATE_PLACEHOLDER, "")
        })
        .map(|l| {
            let mut words: Vec<&str> = l
                .split_whitespace()
                .filter(|w| !matches!(*w, "-" | "–" | "—" | ":" | ","))
                .collect();
            // "Week of {{date}}" names a week, not a "Week of".
            while words.last().is_some_and(|w| {
                matches!(
                    w.to_lowercase().as_str(),
                    "of" | "for" | "on" | "the" | "from"
                )
            }) {
                words.pop();
            }
            words.join(" ").trim_end_matches([':', ',']).to_string()
        })
        .filter(|l| !l.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_is_replaced_only_where_it_occurs_once() {
        let body = "# Plan\r\nVenue: TBD\r\nFood\n";
        assert_eq!(
            replace_line(body, "Venue: TBD", "Venue: Town Hall").as_deref(),
            Ok("# Plan\r\nVenue: Town Hall\r\nFood\n")
        );
        assert_eq!(replace_line("a\nb", "b", "c").as_deref(), Ok("a\nc"));
        assert!(replace_line("a\na", "a", "b").is_err());
        assert!(replace_line("a", "missing", "b").is_err());
        assert!(replace_line("a", "a", "b\nc").is_err());
        assert!(replace_line("a", "", "b").is_err());
        // A line is a whole line: "Venue: TBD later" is not "Venue: TBD".
        assert!(replace_line("Venue: TBD later", "Venue: TBD", "x").is_err());
    }

    /// Every agent pack in `community/agents` is listed in its index under
    /// its own path, and each of its workflows names a tool or instructions
    /// and starts the server would save. A pack that names a rule pass names
    /// one that exists.
    #[test]
    fn every_agent_pack_is_indexed_and_its_workflows_would_save() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../community/agents");
        let index: Vec<Value> =
            serde_json::from_str(&std::fs::read_to_string(root.join("index.json")).unwrap())
                .unwrap();
        let listed: HashMap<String, String> = index
            .iter()
            .map(|e| {
                (
                    e["path"].as_str().unwrap().to_string(),
                    e["slug"].as_str().unwrap().to_string(),
                )
            })
            .collect();
        let mut packs = Vec::new();
        for dir in std::fs::read_dir(&root).unwrap() {
            let dir = dir.unwrap().path();
            if !dir.is_dir() {
                continue;
            }
            for file in std::fs::read_dir(&dir).unwrap() {
                let file = file.unwrap().path();
                if file.extension().is_some_and(|e| e == "json") {
                    packs.push(file);
                }
            }
        }
        assert!(packs.len() >= 4, "{packs:?}");
        for path in packs {
            let relative = path
                .strip_prefix(&root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            let pack: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap())
                .unwrap_or_else(|e| panic!("{relative}: {e}"));
            let slug = pack["slug"].as_str().unwrap();
            assert_eq!(
                listed.get(&relative).map(String::as_str),
                Some(slug),
                "{relative} is not indexed"
            );
            assert_eq!(
                path.file_stem().unwrap().to_string_lossy(),
                slug,
                "{relative}"
            );
            assert!(
                ["notes", "tasks", "research", "people", "team"]
                    .contains(&pack["kind"].as_str().unwrap()),
                "{relative}"
            );
            assert!(
                ["off", "suggest", "ask", "auto"].contains(&pack["tier"].as_str().unwrap()),
                "{relative}"
            );
            assert!(
                pack["description"].as_str().unwrap().chars().count() <= 70,
                "{relative}"
            );
            for workflow in pack["workflows"].as_array().unwrap() {
                let name = workflow["name"].as_str().unwrap_or_default();
                assert!(!name.trim().is_empty(), "{relative}");
                let tool = workflow["tool"].as_str();
                let instructions = workflow["instructions"]
                    .as_str()
                    .filter(|i| !i.trim().is_empty());
                let steps = workflow["steps"].as_array().is_some_and(|s| !s.is_empty());
                assert!(
                    tool.is_some() || instructions.is_some() || steps,
                    "{relative}: {name}"
                );
                if let Some(tool) = tool.filter(|t| t.starts_with("notes_") && !t.contains("__")) {
                    let workspace = super::super::workspace::tools();
                    assert!(
                        is_pass(tool) || workspace.iter().any(|t| t.name == tool),
                        "{relative}: {tool} is not a tool"
                    );
                }
                // A manual workflow, such as the Reviewer's, has no starts.
                let starts = crate::routes::workflow_starts::parse(&workflow["starts"]);
                if let Err(errors) = starts {
                    panic!("{relative}: {name} starts: {errors:?}");
                }
            }
        }
    }
}
