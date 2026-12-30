//! The agents' weekly report (G15): on Sunday from 18:00 in the workspace's
//! zone, each member who has agents gets a draft note in
//! "System/Agents/Weekly" with what each agent did in the last 7 days, and
//! a notification. Rule-only: counts from the same queries as the Agents
//! tab, so it is written with AI off too. Where notes are end-to-end
//! encrypted the server can't write the note, and the notification alone
//! carries the summary.
//!
//! An agent that kept under half of its decided changes is named under
//! "Kept under half"; the list of workflows offers "Lower to Suggest" for
//! each workflow that did.
use chrono::{Datelike, NaiveDate, TimeDelta, TimeZone, Timelike, Weekday};
use serde_json::{Map, json};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use super::agents::{WEEK_DAYS, Week, week};
use super::notifications::{self, ForMember};
use crate::changes::Changes;
use crate::params::Params;
use crate::queue::Failure;
use crate::{ApiError, preferences, time};

/// The local hour on Sunday from which the report is written.
const REPORT_HOUR: u32 = 18;
/// Below this share kept, the report offers a lower level.
const LOW_KEPT: i64 = 50;
/// Fewer decided changes than this say too little to offer one.
const LOW_KEPT_MIN_DECIDED: i64 = 4;
const AGENTS_FOLDER: &str = "Agents";
const WEEKLY_FOLDER: &str = "Weekly";
const REPORT_KIND: &str = "agents_weekly";

/// One agent's line in the report.
pub(crate) struct Line {
    pub(crate) name: String,
    pub(crate) week: Week,
}

impl Line {
    /// Whether the report offers to lower it.
    pub(crate) fn low(&self) -> bool {
        self.week.done + self.week.dismissed >= LOW_KEPT_MIN_DECIDED
            && self.week.kept().is_some_and(|kept| kept < LOW_KEPT)
    }
}

/// "12.4k tokens", "950 tokens", and for a sum that is too low "950 tokens,
/// not all reported" or "tokens not reported".
fn tokens(week: &Week) -> String {
    let count = week.counted_tokens;
    if week.unreported && count == 0 {
        return "tokens not reported".to_string();
    }
    let text = if count >= 1000 {
        format!("{:.1}k tokens", count as f64 / 1000.0)
    } else {
        format!("{count} tokens")
    };
    if week.unreported {
        format!("{text}, not all reported")
    } else {
        text
    }
}

/// The note's title for the week ending on `sunday`.
pub(crate) fn title(sunday: NaiveDate) -> String {
    format!("Week to {}", sunday.format("%-d %B %Y"))
}

/// The note's Markdown: a section per agent that did anything, then the
/// ones kept under half.
pub(crate) fn body(lines: &[Line]) -> String {
    let mut out = String::new();
    for line in lines {
        let w = &line.week;
        let mut parts = vec![format!("{} done", w.done)];
        if let Some(kept) = w.kept() {
            parts.push(format!("{kept}% kept"));
        }
        if w.undone > 0 {
            parts.push(format!("{} undone", w.undone));
        }
        if w.waiting > 0 {
            parts.push(format!("{} waiting", w.waiting));
        }
        parts.push(tokens(w));
        out.push_str(&format!("## {}\n\n{}\n\n", line.name, lines_of(&parts)));
    }
    let low: Vec<&str> = lines
        .iter()
        .filter(|l| l.low())
        .map(|l| l.name.as_str())
        .collect();
    if !low.is_empty() {
        out.push_str(&format!("## Kept under half\n\n{}\n", low.join(", ")));
    }
    out.trim_end().to_string() + "\n"
}

/// Two facts at most in a line; two spaces at a line's end break it.
fn lines_of(facts: &[String]) -> String {
    let lines: Vec<String> = facts.chunks(2).map(|two| two.join(", ")).collect();
    lines.join("  \n")
}

/// The notification's one line.
fn summary(lines: &[Line]) -> String {
    let done: i64 = lines.iter().map(|l| l.week.done).sum();
    let low = lines.iter().filter(|l| l.low()).count();
    let mut text = format!("{done} done by {} agents", lines.len());
    if low > 0 {
        text.push_str(&format!(", {low} kept under half"));
    }
    text
}

/// The Sunday a report is due for at `now` in `zone`, from 18:00 on.
fn due(zone: chrono_tz::Tz, now: chrono::NaiveDateTime) -> Option<NaiveDate> {
    let local = zone.from_utc_datetime(&now).naive_local();
    (local.weekday() == Weekday::Sun && local.hour() >= REPORT_HOUR).then(|| local.date())
}

/// `AgentsWeeklyJob`, every 15 minutes: writes each due report once.
pub(crate) async fn write_due(pool: &PgPool) -> Result<(), Failure> {
    let owners = sqlx::query(
        "SELECT DISTINCT u.account_id, u.owner_id, a.preferences AS workspace, \
           m.preferences AS member \
         FROM users u JOIN accounts a ON a.id = u.account_id \
         JOIN memberships m ON m.account_id = u.account_id AND m.user_id = u.owner_id \
         WHERE u.is_agent",
    )
    .fetch_all(pool)
    .await?;
    let now = time::now();
    for owner in owners {
        let stored = preferences::merge(&owner.try_get("workspace")?, &owner.try_get("member")?);
        let Some(sunday) = due(time::zone_of(&stored), now) else {
            continue;
        };
        let mut tx = pool.begin().await?;
        let account: Uuid = owner.try_get("account_id")?;
        let user: Uuid = owner.try_get("owner_id")?;
        let claimed = sqlx::query(
            "INSERT INTO agent_weekly_reports (account_id, user_id, week, created_at) \
             VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
        )
        .bind(account)
        .bind(user)
        .bind(sunday)
        .bind(now)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if claimed == 1 {
            write(&mut tx, account, user, sunday).await?;
        }
        tx.commit().await?;
    }
    Ok(())
}

/// The member's agents that did anything in the last 7 days.
async fn lines(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<Vec<Line>, sqlx::Error> {
    let agents = sqlx::query(
        "SELECT id, name FROM users WHERE is_agent AND account_id = $1 AND owner_id = $2 \
         ORDER BY lower(name), id",
    )
    .bind(account)
    .bind(user)
    .fetch_all(&mut *conn)
    .await?;
    let since = time::now() - TimeDelta::days(WEEK_DAYS);
    let mut lines = Vec::new();
    for agent in agents {
        let id: Uuid = agent.try_get("id")?;
        let week = week(conn, id, since).await?;
        if week != Week::default() {
            lines.push(Line {
                name: agent.try_get("name")?,
                week,
            });
        }
    }
    Ok(lines)
}

async fn write(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    sunday: NaiveDate,
) -> Result<(), ApiError> {
    let lines = lines(conn, account, user).await?;
    if lines.is_empty() {
        return Ok(());
    }
    let mut changes = Changes::new(account);
    let page = if super::members::notes_sealed(conn, account).await? {
        None
    } else {
        let system = super::pages::system_folder(conn, account, None, &mut changes).await?;
        let agents = folder_in(conn, account, system, AGENTS_FOLDER, &mut changes).await?;
        let weekly = folder_in(conn, account, agents, WEEKLY_FOLDER, &mut changes).await?;
        let mut attrs = Map::new();
        attrs.insert("title".into(), json!(title(sunday)));
        attrs.insert("body".into(), json!(body(&lines)));
        attrs.insert("parent_id".into(), json!(weekly.to_string()));
        let page = super::pages::save_page(conn, account, &mut changes, None, None, &Params(attrs))
            .await?;
        // A draft: the member keeps or discards it (U5).
        sqlx::query("UPDATE pages SET draft = true WHERE id = $1")
            .bind(page)
            .execute(&mut *conn)
            .await?;
        sqlx::query(
            "UPDATE agent_weekly_reports SET page_id = $4 \
             WHERE account_id = $1 AND user_id = $2 AND week = $3",
        )
        .bind(account)
        .bind(user)
        .bind(sunday)
        .bind(page)
        .execute(&mut *conn)
        .await?;
        Some(page)
    };
    let _ = changes.save(&mut *conn).await?;
    let path = match page {
        Some(page) => format!("/{account}/pages/{page}"),
        None => format!("/{account}/workflows?tab=agents"),
    };
    notifications::notify_member(
        conn,
        ForMember {
            account,
            user,
            kind: REPORT_KIND,
            title: "Agents this week",
            body: Some(&summary(&lines)),
            path: &path,
        },
    )
    .await?;
    Ok(())
}

/// The folder titled `title` in folder `parent`, made when missing.
async fn folder_in(
    conn: &mut PgConnection,
    account: Uuid,
    parent: Uuid,
    title: &str,
    changes: &mut Changes,
) -> Result<Uuid, ApiError> {
    let found: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM pages WHERE account_id = $1 AND parent_id = $2 AND kind = 'folder' \
         AND template = false AND archived_at IS NULL AND title = $3 \
         ORDER BY created_at, id LIMIT 1",
    )
    .bind(account)
    .bind(parent)
    .bind(title)
    .fetch_optional(&mut *conn)
    .await?;
    if let Some(found) = found {
        return Ok(found);
    }
    let mut attrs = Map::new();
    attrs.insert("title".into(), json!(title));
    attrs.insert("kind".into(), json!("folder"));
    attrs.insert("parent_id".into(), json!(parent.to_string()));
    super::pages::save_page(conn, account, changes, None, None, &Params(attrs)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(name: &str, done: i64, undone: i64, dismissed: i64, tokens: i64) -> Line {
        Line {
            name: name.into(),
            week: Week {
                done,
                undone,
                dismissed,
                counted_tokens: tokens,
                ..Week::default()
            },
        }
    }

    #[test]
    fn the_report_lists_each_agent_and_names_the_ones_kept_under_half() {
        let lines = [
            line("Link gardener", 41, 1, 0, 12_400),
            line("Distiller", 5, 1, 3, 950),
        ];
        assert_eq!(
            body(&lines),
            "## Link gardener\n\n41 done, 98% kept  \n1 undone, 12.4k tokens\n\n\
             ## Distiller\n\n5 done, 50% kept  \n1 undone, 950 tokens\n"
        );
        for (tokens, told) in [
            (0, "tokens not reported"),
            (950, "950 tokens, not all reported"),
        ] {
            let mut local = line("Local", 1, 0, 0, tokens);
            local.week.unreported = true;
            assert_eq!(
                body(&[local]),
                format!("## Local\n\n1 done, 100% kept  \n{told}\n")
            );
        }
        let lines = [line("Distiller", 4, 2, 2, 0)];
        assert!(body(&lines).ends_with("## Kept under half\n\nDistiller\n"));
        assert_eq!(summary(&lines), "4 done by 1 agents, 1 kept under half");
    }

    #[test]
    fn the_report_is_due_on_sunday_from_six_in_the_evening_local_time() {
        let zone: chrono_tz::Tz = "Australia/Sydney".parse().unwrap();
        let utc =
            |text: &str| chrono::NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap();
        // 17:59 and 18:00 on Sunday 20 December in Sydney (UTC+11).
        assert_eq!(due(zone, utc("2026-12-20 06:59")), None);
        assert_eq!(
            due(zone, utc("2026-12-20 07:00")),
            NaiveDate::from_ymd_opt(2026, 12, 20)
        );
        assert_eq!(due(zone, utc("2026-12-20 13:00")), None);
    }
}
