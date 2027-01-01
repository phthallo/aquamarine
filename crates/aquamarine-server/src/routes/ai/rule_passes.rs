//! The notes agents' rule passes (G16, G18, G19, G21 in the agents plan):
//! tools a workflow's tool step runs with no model, so they work with AI
//! off. Each reads the notes the server can read, through the rules in
//! `aquamarine_core::note_agents`, and proposes concrete changes in the
//! run's change set: `notes_replace_line`, `notes_upsert` or a template
//! made with `notes_create`.
//!
//! They are not workspace tools: neither the app's AI nor MCP clients see
//! them. Only `fixed_step` lists and runs them. Notes sealed end to end are
//! left for a device, which runs the same core rules on them
//! (`device_passes`), or skipped and counted where no device can.
use std::collections::{HashMap, HashSet};

use aquamarine_core::note_agents::Target;
use aquamarine_core::note_agents::passes::{self, Linked, Note, Project, Proposal, Targets};
use aquamarine_core::note_agents::passes::{
    CHECK_DAYS, DISTIL_DAYS, NOTES_READ, TARGETS, TEMPLATE_DAYS,
};
pub(crate) use aquamarine_core::note_agents::passes::{
    CHECK_LINES, DISTIL, FIND_HOMES, GARDEN_LINKS, REPLACE_LINE, SPOT_TEMPLATES, replace_line,
};
use chrono::{NaiveDate, NaiveDateTime, TimeDelta};
use serde_json::{Value, json};
use sqlx::{Connection, PgConnection, PgPool, Row};
use uuid::Uuid;

use super::device_passes;
use super::fixed_step::{self, Saved};
use super::toolbox::{self, Tool};
use super::{agent, corrections, existing_records, merges};
use crate::routes::identity::PROJECT_SHOWN;
use crate::routes::tasks::Ws;
use crate::{ApiError, time};

pub(crate) const FIND_MERGES: &str = "notes_find_merges";

mod tidy;
pub(super) use tidy::{HOMELESS_DAYS, others_changed as others_wrote};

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

const NOTE_COLUMNS: &str = "id, title, COALESCE(body, '') AS body, aliases, \
     COALESCE(link_titles, '{}') AS link_titles, note_date, created_at, updated_at";
/// Notes a pass may read and change: pages, not archived, drafts or
/// templates, and not sealed.
const PLAIN_NOTES: &str = "account_id = $1 AND kind = 'page' AND archived_at IS NULL \
     AND NOT template AND NOT draft AND ciphertext IS NULL";

fn note(row: &sqlx::postgres::PgRow, zone: chrono_tz::Tz) -> Result<Note, sqlx::Error> {
    let note_date = row
        .try_get::<Option<String>, _>("note_date")?
        .and_then(|d| NaiveDate::parse_from_str(&d, "%Y-%m-%d").ok());
    let made = time::date_in(row.try_get("created_at")?, zone);
    let updated_at = row.try_get("updated_at")?;
    let updated_on = time::date_in(updated_at, zone);
    Ok(Note {
        id: row.try_get::<Uuid, _>("id")?.to_string(),
        title: row.try_get("title")?,
        body: row.try_get("body")?,
        aliases: row.try_get("aliases")?,
        link_titles: row.try_get("link_titles")?,
        note_date,
        // A daily note's day, or that of a note made and last changed on the
        // same day.
        written_on: note_date.or_else(|| (made == updated_on).then_some(made)),
        updated_on,
        updated_at,
        folder: None,
    })
}

/// The run's workflow, its agent, and when the workflow's run before this
/// one started.
struct Run {
    workflow: Uuid,
    agent: Option<Uuid>,
    previous: Option<NaiveDateTime>,
    zone: chrono_tz::Tz,
}

async fn of_run(
    conn: &mut PgConnection,
    run: Uuid,
    zone: chrono_tz::Tz,
) -> Result<Run, sqlx::Error> {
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
        zone,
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
    let run = of_run(&mut conn, run_id, ws.zone).await?;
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
                check(&mut conn, account, &run, since, time::today(ws.zone)).await?,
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
    let encrypted = crate::routes::sealed::current_version(&mut conn, account, "pages")
        .await?
        .is_some();
    let skipped = if encrypted && device_passes::on_device(name) {
        device_passes::leave(&mut conn, run_id).await?;
        0
    } else {
        sealed_count(&mut conn, account, since).await?
    };
    let own = toolbox::own_tools(&mut conn, account).await?;
    let mut done = 0;
    let mut waiting = 0;
    let mut problems = Vec::new();
    let mut dropped = Vec::new();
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
            Saved::Done => {
                done += 1;
                if proposal.tool == merges::TASKS_MERGE && proposal.summary.contains(merges::DROPS)
                {
                    dropped.push(proposal.summary.replacen("Merge", "Merged", 1));
                }
            }
            Saved::Failed(error) => problems.push(format!("{}: {error}", proposal.summary)),
            Saved::Held(_) | Saved::Refused(_) | Saved::Rejected(_) => waiting += 1,
        }
    }
    dropped.append(&mut problems);
    let reply = reply(done, waiting, skipped, &dropped);
    let left_out = corrections::left_out(left_out);
    Ok(Ok(format!("{reply} {left_out}").trim_end().to_string()))
}

pub(super) fn reply(done: usize, waiting: usize, skipped: i64, problems: &[String]) -> String {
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
    zone: chrono_tz::Tz,
) -> Result<Vec<Note>, sqlx::Error> {
    let rows = sqlx::query(&format!(
        "SELECT {NOTE_COLUMNS} FROM pages WHERE {PLAIN_NOTES} AND {filter} \
         ORDER BY updated_at DESC LIMIT {NOTES_READ}"
    ))
    .bind(account)
    .bind(bind)
    .fetch_all(&mut *conn)
    .await?;
    rows.iter().map(|row| note(row, zone)).collect()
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
    let changed = notes_where(conn, account, "updated_at > $2", since, run.zone).await?;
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
    let mut notes = Vec::with_capacity(rows.len());
    for row in &rows {
        let parent: Option<Uuid> = row.try_get("parent_id")?;
        notes.push(Target {
            id: row.try_get::<Uuid, _>("id")?.to_string(),
            title: row.try_get("title")?,
            aliases: row.try_get("aliases")?,
            folders: parent
                .and_then(|p| folders.get(&p).cloned())
                .unwrap_or_default(),
            record: None,
        });
    }
    let mut targets = Targets::default();
    targets.add_notes(notes);
    targets.add_people(people(conn, account).await?);
    let rows = sqlx::query(&format!(
        "SELECT id, name, other_names, page_id FROM projects WHERE account_id = $1 \
         AND archived_at IS NULL AND {PROJECT_SHOWN} ORDER BY updated_at DESC"
    ))
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    let mut projects = Vec::with_capacity(rows.len());
    for row in &rows {
        projects.push(Project {
            id: row.try_get::<Uuid, _>("id")?.to_string(),
            name: row.try_get("name")?,
            other_names: row.try_get("other_names")?,
            note: row
                .try_get::<Option<Uuid>, _>("page_id")?
                .map(|id| id.to_string()),
        });
    }
    targets.add_projects(projects);
    let mut before = HashMap::new();
    for note in &changed {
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
        .bind(&note.id)
        .bind(now - TimeDelta::days(1))
        .fetch_all(&mut *conn)
        .await?;
        let mut earlier = Linked::default();
        for row in &history {
            let link: Option<String> = row.try_get("link")?;
            earlier.titles.extend(link.map(|l| l.to_lowercase()));
            if row.try_get::<bool, _>("today")? {
                earlier.today += 1;
            }
        }
        before.insert(note.id.clone(), earlier);
    }
    Ok(passes::garden(&changed, &targets, &before, markdown))
}

/// The people a mention may link to, the latest first. None while People is end-to-end
/// encrypted, also for a record its device has yet to seal.
async fn people(conn: &mut PgConnection, account: Uuid) -> Result<Vec<(String, Value)>, ApiError> {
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
    let latest = people.into_iter().rev();
    Ok(latest.map(|(id, data)| (id.to_string(), data)).collect())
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

/// G18: lines in recent notes that have gone out of date.
async fn check(
    conn: &mut PgConnection,
    account: Uuid,
    run: &Run,
    since: NaiveDateTime,
    today: NaiveDate,
) -> Result<Vec<Proposal>, ApiError> {
    let notes = notes_where(conn, account, "updated_at > $2", since, run.zone).await?;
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
    Ok(passes::check(&notes, &asked, today))
}

/// G19: the last week's daily-note lines, gathered into the notes they
/// name.
async fn distil(
    conn: &mut PgConnection,
    account: Uuid,
    run: &Run,
    today: NaiveDate,
) -> Result<Vec<Proposal>, ApiError> {
    let zone = run.zone;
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
    let days: Vec<Note> = rows
        .iter()
        .map(|row| note(row, zone))
        .collect::<Result<_, _>>()?;
    // Topics: notes a daily note links to, or whose title a tag spells.
    let rows = sqlx::query(&format!(
        "SELECT {NOTE_COLUMNS} FROM pages WHERE {PLAIN_NOTES} AND note_date IS NULL \
         AND btrim(title) <> '' ORDER BY updated_at DESC LIMIT {TARGETS}"
    ))
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    let candidates: Vec<Note> = rows
        .iter()
        .map(|row| note(row, zone))
        .collect::<Result<_, _>>()?;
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
    Ok(passes::distil_days(&days, &candidates, &waiting))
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
        run.zone,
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
    let known: Vec<String> = template_bodies.into_iter().chain(offered).collect();
    Ok(passes::templates(&notes, &known))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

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
