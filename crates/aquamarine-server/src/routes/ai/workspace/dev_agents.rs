//! The Dev agent's server pass (WP 7.9, G39, D7): a task with a
//! "Draft PR: <address>" line, once completed, gets a line in the dev log,
//! the Journal section of the daily note of the day it was completed, as
//! `aq log` writes one (`note_write::journal`). No model, so it runs with
//! AI off. Each line is recorded with `notes_append`, so it waits in Needs
//! you on the agent's tier, and a pull request the agent logged before,
//! whatever became of that line, is never logged again.
use std::collections::HashMap;
use std::collections::hash_map::Entry;

use aquamarine_core::note_write::journal;
use chrono::{NaiveDate, NaiveDateTime, TimeDelta, Timelike};
use serde_json::{Map, json};
use sqlx::{PgPool, Row};
use uuid::Uuid;

use super::super::fixed_step;
use super::super::toolbox::{self, Tool};
use super::study_agents::{earlier, own_tool};
use crate::routes::tasks::Ws;
use crate::{ApiError, time};

pub(crate) const DEV_LOG: &str = "dev_log";

pub(crate) const SCANS: &[&str] = &[DEV_LOG];

const APPEND: &str = "notes_append";
/// The line the coding runner adds to a task's notes.
pub(crate) const PR_LINE: &str = "Draft PR:";
/// Tasks completed this far back are read.
const DONE_HOURS: i64 = 48;
const TASKS_READ: i64 = 100;

pub(in crate::routes::ai) fn tools() -> Vec<Tool> {
    vec![Tool {
        name: DEV_LOG.to_string(),
        description: "For each task completed in the last 2 days whose notes have a \"Draft PR: <address>\" line, propose a line in the Journal section of that day's daily note naming the task and linking the pull request.".to_string(),
        input_schema: json!({ "type": "object", "properties": {} }),
        write: true,
        server: None,
        remote_name: None,
        extension: None,
    }]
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
    let title = title.replace(['[', ']'], " ");
    let title: Vec<&str> = title.split_whitespace().collect();
    format!("Done: [{}]({url})", title.join(" "))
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
    let author: Option<String> = sqlx::query_scalar(
        "SELECT u.name FROM users u WHERE u.id = $2 \
         AND (SELECT count(*) FROM memberships WHERE account_id = $1) > 1",
    )
    .bind(account)
    .bind(user)
    .fetch_optional(&mut *conn)
    .await?;
    let mut bodies: HashMap<NaiveDate, String> = HashMap::new();
    let mut proposed = 0;
    for (title, url, completed_at) in done {
        if logged.iter().any(|text| text.contains(&format!("({url})"))) {
            continue;
        }
        let at = time::local(ws.zone, completed_at);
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
        let clock = journal::Clock {
            hour: at.hour(),
            minute: at.minute(),
            second: at.second(),
        };
        let entry = journal::entry(clock, &log_text(&title, &url), body, author.as_deref());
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

#[cfg(test)]
mod tests {
    use aquamarine_core::note_write::log;
    use serde_json::Value;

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
    fn a_task_title_cannot_break_the_link() {
        assert_eq!(
            log_text("Fix [beta] login\n", "https://github.com/a/b/pull/7"),
            "Done: [Fix beta login](https://github.com/a/b/pull/7)"
        );
    }

    #[test]
    fn every_dev_pack_runs_a_dev_pass_or_the_runner() {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../community/agents/dev");
        let mut passes = 0;
        for entry in std::fs::read_dir(root).unwrap() {
            let pack: Value =
                serde_json::from_str(&std::fs::read_to_string(entry.unwrap().path()).unwrap())
                    .unwrap();
            for workflow in pack["workflows"].as_array().unwrap() {
                match workflow["tool"].as_str() {
                    Some(tool) => {
                        assert!(SCANS.contains(&tool));
                        passes += 1;
                    }
                    None => assert_eq!(workflow["runs_on"], json!("device")),
                }
            }
        }
        assert_eq!(passes, SCANS.len());
    }
}
