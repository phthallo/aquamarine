//! The Dev agent's server pass (WP 7.9, G39, D7): a task with a
//! "Draft PR: <address>" line, once completed, gets a line in the dev log,
//! the Journal section of the daily note of the day it was completed, as
//! `aq log` writes one (`note_write::journal`). No model, so it runs with
//! AI off. Each line is recorded with `notes_append`, so it waits in Needs
//! you on the agent's tier, and a pull request the agent logged before,
//! whatever became of that line, is never logged again.
//!
//! The Pull requests agent follows the open tasks' pull requests. Only a
//! runner with coding on can read GitHub, so its run is driven there: the
//! runner is offered the addresses ([`open_pulls`]), reads each and sends
//! what it read with the step's one call ([`follow_pulls`]).
//!
//! What I shipped lists the week's finished work in the weekly note, or in
//! today's daily note when the week has none ([`shipped`]).
use std::collections::HashMap;
use std::collections::hash_map::Entry;

use aquamarine_core::note_write::journal;
use chrono::{Datelike, NaiveDate, NaiveDateTime, TimeDelta};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use super::super::toolbox::{self, Tool};
use super::super::{fixed_step, origins};
use super::study_agents::{SAME_AGENT, earlier, own_tool};
use super::task_agents::plain;
use crate::routes::journal::{author, clock};
use crate::routes::tasks::{self, Ws};
use crate::{ApiError, preferences, time};

pub(crate) const DEV_LOG: &str = "dev_log";

/// Its name in the runner is `coding::PULLS_TOOL`.
pub(crate) const PULLS: &str = "dev_pull_requests";

pub(crate) const SHIPPED: &str = "dev_shipped";

pub(crate) const SCANS: &[&str] = &[DEV_LOG, PULLS, SHIPPED];

const APPEND: &str = "notes_append";
/// What a dev log line starts with, after its stamp.
const DONE: &str = "Done: ";
/// The line the coding runner adds to a task's notes.
pub(crate) const PR_LINE: &str = "Draft PR:";
/// Tasks completed this far back are read.
const DONE_HOURS: i64 = 48;
const TASKS_READ: i64 = 100;
/// Open tasks whose pull request one run follows.
const PULLS_READ: usize = 10;
const SHIPPED_HEADING: &str = "What I shipped";
const NEEDS_RUNNER: &str = "This needs a runner set up for code changes.";

pub(in crate::routes::ai) fn tools() -> Vec<Tool> {
    let pass = |name: &str, description: &str| Tool {
        name: name.to_string(),
        description: description.to_string(),
        input_schema: json!({ "type": "object", "properties": {} }),
        write: true,
        server: None,
        remote_name: None,
        extension: None,
    };
    vec![
        pass(
            DEV_LOG,
            "For each task completed in the last 2 days whose notes have a \"Draft PR: <address>\" line, propose a line in the Journal section of that day's daily note naming the task and linking the pull request.",
        ),
        pass(
            PULLS,
            "For each open task whose notes have a \"Draft PR: <address>\" line, at most 10, complete it once the pull request is merged, and propose a \"Fix CI on <branch>\" task while its checks fail. Only a runner set up for code changes can read the pull requests.",
        ),
        pass(
            SHIPPED,
            "List the tasks finished this week and this week's dev log lines under \"What I shipped\" in the weekly note, or in today's daily note when the week has no note. Once a week, and nothing for a week with nothing finished.",
        ),
    ]
}

pub(crate) async fn scan(
    pool: &PgPool,
    by: (Uuid, Uuid, Uuid),
    name: &str,
    saves: bool,
    ws: &Ws,
) -> Result<Result<String, String>, ApiError> {
    match name {
        DEV_LOG => dev_log(pool, by, saves, ws).await,
        PULLS => Ok(Ok(NEEDS_RUNNER.to_string())),
        SHIPPED => shipped(pool, by, saves, ws).await,
        _ => Ok(Err(format!("{name} is not a Dev agent's pass."))),
    }
}

/// The pull request address a task's notes give on a "Draft PR:" line: the
/// first one, when it is an https address.
pub(crate) fn pull_request(notes: &str) -> Option<&str> {
    notes.lines().find_map(|line| {
        let url = line
            .trim()
            .strip_prefix(PR_LINE)?
            .split_whitespace()
            .next()?;
        (url.starts_with("https://") && url.len() > "https://".len()).then_some(url)
    })
}

/// The dev log's line for a task: what was done and the pull request.
fn log_text(title: &str, url: &str) -> String {
    format!("{DONE}{}", link(title, url))
}

fn link(title: &str, url: &str) -> String {
    let title = title.replace(['[', ']'], " ");
    let title: Vec<&str> = title.split_whitespace().collect();
    format!("[{}]({url})", title.join(" "))
}

/// What `notes_append` is given to add `entry` to a daily note's Journal
/// section, which it adds at the end of the note when missing.
pub(crate) fn append_text(entry: &str) -> String {
    format!("## Journal\n\n{entry}")
}

/// G39 Dev (D7): a dev log line for each task with a draft pull request
/// completed in the last 2 days, in the Journal section of the daily note
/// of the day it was completed, stamped with the time it was completed.
async fn dev_log(
    pool: &PgPool,
    by: (Uuid, Uuid, Uuid),
    saves: bool,
    ws: &Ws,
) -> Result<Result<String, String>, ApiError> {
    let (run, user, account) = by;
    let mut conn = pool.acquire().await?;
    let rows = sqlx::query(
        "SELECT title, notes, completed_at FROM tasks WHERE account_id = $1 \
         AND (assignee_id = $2 OR assignee_id IS NULL) AND completed_at >= $3 \
         AND position($4 in notes) > 0 ORDER BY completed_at, id LIMIT $5",
    )
    .bind(account)
    .bind(user)
    .bind(time::now() - TimeDelta::hours(DONE_HOURS))
    .bind(PR_LINE)
    .bind(TASKS_READ)
    .fetch_all(&mut *conn)
    .await?;
    let mut done: Vec<(String, String, NaiveDateTime)> = Vec::new();
    for row in &rows {
        let notes: String = row.try_get("notes")?;
        if let Some(url) = pull_request(&notes) {
            done.push((
                row.try_get("title")?,
                url.to_string(),
                row.try_get("completed_at")?,
            ));
        }
    }
    if done.is_empty() {
        return Ok(Ok("No finished pull requests to log.".to_string()));
    }
    if crate::routes::sealed::current_version(&mut conn, account, "pages")
        .await?
        .is_some()
    {
        return Ok(Ok(
            "Daily notes are encrypted, so the dev log waits for a device.".to_string(),
        ));
    }
    let Some(append) = own_tool(&mut conn, account, APPEND).await? else {
        return Ok(Err("Notes can't be changed here.".to_string()));
    };
    let logged: Vec<String> = earlier(&mut conn, account, run, APPEND)
        .await?
        .into_iter()
        .filter_map(|(_, a)| a["text"].as_str().map(str::to_string))
        .collect();
    // Entries are signed only where someone else could have written them.
    let author = author(&mut conn, account, user).await?;
    let mut bodies: HashMap<NaiveDate, String> = HashMap::new();
    let mut proposed = 0;
    for (title, url, completed_at) in done {
        if logged.iter().any(|text| text.contains(&format!("({url})"))) {
            continue;
        }
        let at = time::wall(completed_at, ws.zone);
        let day = at.date();
        let body = match bodies.entry(day) {
            Entry::Occupied(known) => known.into_mut(),
            Entry::Vacant(slot) => {
                let body: Option<String> = sqlx::query_scalar(
                    "SELECT body FROM pages WHERE account_id = $1 AND archived_at IS NULL \
                     AND kind = 'page' AND NOT template AND title = $2 LIMIT 1",
                )
                .bind(account)
                .bind(day.format("%Y-%m-%d").to_string())
                .fetch_optional(&mut *conn)
                .await?;
                slot.insert(body.unwrap_or_default())
            }
        };
        let entry = journal::entry(clock(at), &log_text(&title, &url), body, author.as_deref());
        // Two lines in one run each get a stamp of their own.
        *body = journal::with_entry(body, &entry);
        let mut args = Map::new();
        args.insert("date".into(), json!(day.to_string()));
        args.insert("text".into(), json!(append_text(&entry)));
        let line = format!("Add {} to the dev log", toolbox::quoted(&title));
        if fixed_step::record_as(
            pool,
            pool.acquire().await?,
            by,
            &append,
            args,
            saves,
            ws,
            Some(line),
        )
        .await?
        .is_ok()
        {
            proposed += 1;
        }
    }
    Ok(Ok(match proposed {
        0 => "No finished pull requests to log.".to_string(),
        1 => "1 finished pull request for the dev log.".to_string(),
        n => format!("{n} finished pull requests for the dev log."),
    }))
}

/// The links of the dev log lines in a daily note's `body` that `author`
/// signed, or of all of them where nobody signs, each with its address.
fn logged_links<'a>(body: &'a str, author: Option<&str>) -> Vec<(&'a str, &'a str)> {
    body.lines()
        .filter_map(|line| {
            let line = line.trim_end();
            journal::anchor(line)?;
            let (stamp, text) = line.strip_prefix("**")?.split_once("**")?;
            let theirs = |name: &str| stamp.ends_with(&format!(" · {}", name.trim()));
            if !author.is_none_or(theirs) {
                return None;
            }
            let link = text.trim_start().strip_prefix(DONE)?;
            let (_, url) = link.strip_suffix(')')?.rsplit_once("](https://")?;
            let plain = link.starts_with('[') && !url.contains(['(', ')', ' ']);
            plain.then(|| (link, &link[link.len() - url.len() - 9..link.len() - 1]))
        })
        .collect()
}

fn has_heading(body: &str, heading: &str) -> bool {
    body.lines().any(|line| {
        line.starts_with('#')
            && line
                .trim_start_matches('#')
                .trim()
                .eq_ignore_ascii_case(heading)
    })
}

/// G39 Dev: the member's tasks finished this week, theirs or no one's, each
/// with its pull request, then the week's dev log lines of other pull
/// requests, as one section of the weekly note, or of today's daily note when
/// the week has none. A week has one such section, whichever note holds it,
/// and one that was dismissed is not proposed again.
async fn shipped(
    pool: &PgPool,
    by: (Uuid, Uuid, Uuid),
    saves: bool,
    ws: &Ws,
) -> Result<Result<String, String>, ApiError> {
    let (run, user, account) = by;
    let mut conn = pool.acquire().await?;
    if crate::routes::sealed::current_version(&mut conn, account, "pages")
        .await?
        .is_some()
    {
        return Ok(Ok(
            "Notes are encrypted, so what you shipped waits for a device.".to_string(),
        ));
    }
    let prefs = preferences::of_member(&mut conn, account, user).await?;
    let today = time::today(ws.zone);
    let sunday = preferences::get(&prefs, "week_start").as_str() == Some("sunday");
    let back = match sunday {
        true => today.weekday().num_days_from_sunday(),
        false => today.weekday().num_days_from_monday(),
    };
    let first = today - TimeDelta::days(back.into());
    let days: Vec<String> = first
        .iter_days()
        .take(7)
        .map(|day| day.to_string())
        .collect();
    // The ISO week of the Monday among its days, as `weekTitle` in the client.
    let monday = first + TimeDelta::days(sunday.into());
    let week = monday.format("%G-W%V").to_string();
    let rows: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT title, notes FROM tasks WHERE account_id = $1 AND status = 'done' \
         AND (assignee_id = $2 OR assignee_id IS NULL) AND parent_id IS NULL \
         AND completed_at >= $3 ORDER BY completed_at, id LIMIT $4",
    )
    .bind(account)
    .bind(user)
    .bind(tasks::day_range(first, ws.zone).0)
    .bind(TASKS_READ)
    .fetch_all(&mut *conn)
    .await?;
    let notes: Vec<(Uuid, String, String)> = sqlx::query_as(
        "SELECT id, title, COALESCE(body, '') FROM pages WHERE account_id = $1 \
         AND archived_at IS NULL AND kind = 'page' AND NOT template \
         AND (title = ANY($2) OR lower(title) = lower($3)) ORDER BY title, created_at",
    )
    .bind(account)
    .bind(&days)
    .bind(&week)
    .fetch_all(&mut *conn)
    .await?;
    let author = author(&mut conn, account, user).await?;
    let mut urls: Vec<&str> = Vec::new();
    let mut lines: Vec<String> = Vec::new();
    for (title, notes) in &rows {
        match pull_request(notes.as_deref().unwrap_or_default()) {
            Some(url) => {
                urls.push(url);
                lines.push(format!("- {}", link(title, url)));
            }
            None => lines.push(format!("- {}", plain(title))),
        }
    }
    for (_, title, body) in &notes {
        if !days.contains(title) {
            continue;
        }
        for (link, url) in logged_links(body, author.as_deref()) {
            if !urls.contains(&url) {
                urls.push(url);
                lines.push(format!("- {link}"));
            }
        }
    }
    if lines.is_empty() {
        return Ok(Ok("Nothing finished this week.".to_string()));
    }
    let heading = match &author {
        Some(name) => format!("{SHIPPED_HEADING} · {}", plain(name)),
        None => SHIPPED_HEADING.to_string(),
    };
    let weekly = notes.iter().find(|(_, title, _)| !days.contains(title));
    let proposed = earlier(&mut conn, account, run, APPEND).await?;
    let written = notes.iter().any(|(_, _, body)| has_heading(body, &heading))
        || proposed.iter().any(|(_, a)| {
            let to_week = weekly.is_some_and(|(id, ..)| a["id"] == json!(id.to_string()))
                || days.iter().any(|day| a["date"] == json!(day));
            let text = a["text"].as_str().unwrap_or_default();
            to_week && has_heading(text, &heading)
        });
    if written {
        return Ok(Ok("This week is written already.".to_string()));
    }
    let Some(append) = own_tool(&mut conn, account, APPEND).await? else {
        return Ok(Err("Notes can't be changed here.".to_string()));
    };
    drop(conn);
    let mut args = Map::new();
    let note = match weekly {
        Some((id, title, _)) => {
            args.insert("id".into(), json!(id.to_string()));
            title.clone()
        }
        None => {
            args.insert("date".into(), json!(today.to_string()));
            today.to_string()
        }
    };
    args.insert(
        "text".into(),
        json!(format!("## {heading}\n\n{}", lines.join("\n"))),
    );
    let said = format!("Add “{SHIPPED_HEADING}” to {note}");
    let conn = pool.acquire().await?;
    fixed_step::record_as(pool, conn, by, &append, args, saves, ws, Some(said)).await
}

/// The open tasks `user` follows, theirs or no one's, that name a pull
/// request, each as (id, address): the ones changed last, at most
/// [`PULLS_READ`].
async fn followed(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<Vec<(Uuid, String)>, sqlx::Error> {
    let rows: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT id, notes FROM tasks WHERE account_id = $1 \
         AND (assignee_id = $2 OR assignee_id IS NULL) AND status NOT IN ('done', 'wont_do') \
         AND position($3 in notes) > 0 ORDER BY updated_at DESC, id LIMIT $4",
    )
    .bind(account)
    .bind(user)
    .bind(PR_LINE)
    .bind(TASKS_READ)
    .fetch_all(conn)
    .await?;
    Ok(rows
        .into_iter()
        .filter_map(|(id, notes)| Some((id, pull_request(&notes)?.to_string())))
        .take(PULLS_READ)
        .collect())
}

/// The addresses a runner reads for a run of [`PULLS`].
pub(crate) async fn open_pulls(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<Vec<String>, sqlx::Error> {
    let mut urls: Vec<String> = Vec::new();
    for (_, url) in followed(conn, account, user).await? {
        if !urls.contains(&url) {
            urls.push(url);
        }
    }
    Ok(urls)
}

/// A pull request as a runner read it (`pull_request_status`). GitHub's
/// words in it are only ever names in a task.
#[derive(Deserialize)]
struct Pull {
    url: String,
    state: String,
    #[serde(default)]
    branch: String,
    #[serde(default)]
    checks: String,
    #[serde(default)]
    failing_checks: Vec<String>,
}

/// One line of at most `limit` characters.
fn one_line(text: &str, limit: usize) -> String {
    let words: Vec<&str> = text.split_whitespace().collect();
    let line = words.join(" ");
    line.chars()
        .filter(|c| !c.is_control())
        .take(limit)
        .collect()
}

/// G39 Dev: completes the open tasks whose pull request is merged, and
/// proposes "Fix CI on <branch>" for one that is open with failing checks,
/// unless an open task has that title or this agent's last such task still
/// waits, was dismissed or was deleted. `sent` is what the runner read;
/// without it, no runner with coding on has the run.
pub(crate) async fn follow_pulls(
    pool: &PgPool,
    by: (Uuid, Uuid, Uuid),
    saves: bool,
    ws: &Ws,
    sent: Option<&Value>,
) -> Result<Result<String, String>, ApiError> {
    let (run, user, account) = by;
    let Some(sent) = sent.and_then(Value::as_array) else {
        return Ok(Ok(NEEDS_RUNNER.to_string()));
    };
    let pulls: Vec<Pull> = sent
        .iter()
        .take(PULLS_READ)
        .filter_map(|pull| serde_json::from_value(pull.clone()).ok())
        .collect();
    let mut conn = pool.acquire().await?;
    let tasks = followed(&mut conn, account, user).await?;
    if tasks.is_empty() {
        return Ok(Ok("No open tasks have a pull request.".to_string()));
    }
    let own = (
        own_tool(&mut conn, account, "tasks_complete").await?,
        own_tool(&mut conn, account, "tasks_create").await?,
    );
    let (Some(complete), Some(create)) = own else {
        return Ok(Err("Tasks can't be changed here.".to_string()));
    };
    let completed = earlier(&mut conn, account, run, "tasks_complete").await?;
    // The titles it may not use again. A task made of an earlier one, and
    // since done, is over; one deleted or not done was dismissed.
    let created: Vec<Option<String>> = sqlx::query_scalar(&format!(
        "SELECT a.arguments ->> 'title' FROM ai_actions a WHERE a.account_id = $1 \
         AND a.tool = 'tasks_create' AND {SAME_AGENT} \
         AND NOT (a.status = 'applied' AND EXISTS (SELECT 1 FROM tasks t \
         WHERE t.account_id = $1 AND t.id::text = a.result ->> 'id' AND t.status = 'done'))"
    ))
    .bind(account)
    .bind(run)
    .fetch_all(&mut *conn)
    .await?;
    drop(conn);
    let (mut merged, mut failing, mut unread) = (0, 0, 0);
    let mut titles: Vec<String> = Vec::new();
    for (task, url) in &tasks {
        let Some(pull) = pulls.iter().find(|pull| pull.url == *url) else {
            unread += 1;
            continue;
        };
        let (tool, args) = match (pull.state.as_str(), pull.checks.as_str()) {
            ("merged", _) => {
                let id = json!(task.to_string());
                if completed.iter().any(|(_, a)| a["id"] == id) {
                    continue;
                }
                (&complete, json!({ "id": id }))
            }
            ("open", "failing") => {
                let branch = one_line(&pull.branch, 200);
                let title = format!("Fix CI on {branch}");
                let known = created.iter().flatten().any(|used| *used == title);
                if branch.is_empty() || titles.contains(&title) || known {
                    continue;
                }
                let args = json!({ "title": title });
                let twin = args.as_object().cloned().unwrap_or_default();
                if tasks::open_twin(&mut *pool.acquire().await?, account, &twin, &[])
                    .await?
                    .is_some()
                {
                    continue;
                }
                let checks: Vec<String> = pull
                    .failing_checks
                    .iter()
                    .take(5)
                    .map(|check| one_line(&check.replace('`', " "), 80))
                    .filter(|check| !check.is_empty())
                    // As code, since an address or a tag in words would link.
                    .map(|check| format!("`{check}`"))
                    .collect();
                let mut notes = format!("Pull request: {url}");
                if !checks.is_empty() {
                    notes.push_str(&format!("\n\nFailing: {}", checks.join(", ")));
                }
                titles.push(title);
                (&create, json!({ "title": args["title"], "notes": notes }))
            }
            _ => continue,
        };
        let args = args.as_object().cloned().unwrap_or_default();
        // The runner reads no date of the pull request.
        let link = Map::from_iter([("html_url".to_string(), json!(url))]);
        let source = origins::of_github(&link).map(|origin| Box::new(origin.source));
        let conn = pool.acquire().await?;
        let done = fixed_step::record_from(pool, conn, by, tool, args, saves, ws, source);
        if done.await?.is_ok() {
            match pull.state.as_str() {
                "merged" => merged += 1,
                _ => failing += 1,
            }
        }
    }
    let count = |n: usize, what: &str| match n {
        0 => None,
        1 => Some(format!("1 pull request {what}.")),
        n => Some(format!("{n} pull requests {what}.")),
    };
    let said: Vec<String> = [
        count(merged, "merged"),
        count(failing, "with failing checks"),
        count(unread, "could not be read"),
    ]
    .into_iter()
    .flatten()
    .collect();
    Ok(Ok(match said.is_empty() {
        true => "Nothing new on pull requests.".to_string(),
        false => said.join(" "),
    }))
}

#[cfg(test)]
mod tests {
    use aquamarine_core::note_write::log;

    use super::*;

    #[test]
    fn the_pull_request_is_read_from_the_draft_pr_line() {
        let cases = [
            (
                "Fix login\n\nDraft PR: https://github.com/a/b/pull/7\n\nAdded a check.",
                Some("https://github.com/a/b/pull/7"),
            ),
            (
                "  Draft PR:   https://github.com/a/b/pull/8 (ready)",
                Some("https://github.com/a/b/pull/8"),
            ),
            ("Draft PR: http://github.com/a/b/pull/7", None),
            ("Draft PR: see Slack", None),
            ("Draft PR:", None),
            ("Notes about the Draft PR: https://x.test", None),
            ("", None),
        ];
        for (notes, want) in cases {
            assert_eq!(pull_request(notes), want, "{notes}");
        }
    }

    #[test]
    fn dev_log_lines_are_read_back_with_their_address() {
        let url = "https://github.com/a/b/pull/7";
        let link = format!("[Fix login]({url})");
        let signed = format!("**14:05 · Kim** Done: {link}");
        let plain = format!("**14:05:09** Done: {link}  ");
        let cases = [
            (plain.as_str(), None, true),
            (signed.as_str(), Some("Kim"), true),
            (signed.as_str(), Some("Lee"), false),
            (plain.as_str(), Some("Kim"), false),
            ("**14:05** Done: the dishes", None, false),
            (
                "Done: [Fix login](https://github.com/a/b/pull/7)",
                None,
                false,
            ),
            ("**14:05** Done: [a](https://x.y/(z)) or b)", None, false),
        ];
        for (line, author, read) in cases {
            let want = if read {
                vec![(link.as_str(), url)]
            } else {
                vec![]
            };
            assert_eq!(logged_links(line, author), want, "{line} {author:?}");
        }
    }

    /// `notes_append` puts the entry where `aq log` would. It keeps the
    /// blank lines the note had where `aq log` leaves one, so runs of them
    /// are compared as one.
    #[test]
    fn the_appended_entry_lands_where_aq_log_puts_it() {
        let lines = |body: &str| -> Vec<String> {
            let mut out: Vec<String> = Vec::new();
            for line in body.trim_end().lines() {
                if !(line.is_empty() && out.last().is_some_and(String::is_empty)) {
                    out.push(line.to_string());
                }
            }
            out
        };
        let entry = "**14:05** Done: [Fix login](https://github.com/a/b/pull/7)";
        let bodies = [
            "",
            "# 2026-12-20\n\nPlans for the day.\n",
            "## Journal\n\n**09:00** Started on login\n",
            "## Journal\n\n**09:00** Started on login\n\n## Tasks\n\n- [ ] Review\n",
            "Intro\n\n## Journal\n\n**09:00** Coffee\n\n\n## Later\n",
        ];
        let cx = log::Context {
            today: NaiveDate::from_ymd_opt(2026, 12, 20).unwrap(),
            month_first: None,
            title: "2026-12-20",
        };
        for body in bodies {
            let appended = log::append(body, &append_text(entry), &cx).body;
            assert_eq!(
                lines(&appended),
                lines(&journal::with_entry(body, entry)),
                "{body:?}"
            );
        }
    }

    #[test]
    fn every_dev_pack_runs_a_dev_pass() {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../community/agents/dev");
        let mut passes = 0;
        for entry in std::fs::read_dir(root).unwrap() {
            let pack: Value =
                serde_json::from_str(&std::fs::read_to_string(entry.unwrap().path()).unwrap())
                    .unwrap();
            for workflow in pack["workflows"].as_array().unwrap() {
                let tool = workflow["tool"].as_str().unwrap();
                assert!(SCANS.contains(&tool));
                // Only a runner reads GitHub.
                let on = if tool == PULLS { "device" } else { "server" };
                assert_eq!(workflow["runs_on"], json!(on));
                passes += 1;
            }
        }
        assert_eq!(passes, SCANS.len());
    }
}
