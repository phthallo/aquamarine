//! The Reviewer (G14): a standing agent (`users.agent_slug = 'reviewer'`)
//! that looks at another agent's change set when its run ends, before Needs
//! you shows it or a notification says it waits.
//!
//! A rule pass runs first and needs no model: a set is held back when one
//! of its changes is about a record that was deleted, or that someone other
//! than an agent changed after the run started (stale), or when an older
//! waiting set of another agent already has every change it has
//! (duplicate). A set that only shares a record with an older one
//! (overlap) is sent to the model, which says whether one set should be
//! shown inside the other (merged); with AI off nothing happens to it.
//!
//! What the Reviewer finds about a set is one `review_holds` row with a
//! one-line reason. On Auto it holds the set, and the hold is its own
//! change (`needs_hold`) with a receipt in Activity, whose Undo puts the set
//! back. On Ask or Suggest it holds nothing and Needs you shows the reason
//! on the card. It never accepts or dismisses a change.
use chrono::{TimeDelta, Timelike};
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use super::suggestions::structured;
use super::{agent, etiquette, providers};
use crate::queue::{self, Failure, Job};
use crate::routes::sealed;
use crate::{jobs, time};

pub(crate) const SLUG: &str = "reviewer";
/// The Reviewer's own change: holding a set back.
pub(crate) const HOLD_TOOL: &str = "needs_hold";
/// The undo of [`HOLD_TOOL`].
pub(crate) const RELEASE: &str = "release_hold";
/// Whether the set of `ai_actions` row `a` is held back.
pub(crate) const HELD_SQL: &str =
    "EXISTS (SELECT 1 FROM review_holds h WHERE h.ai_run_id = a.ai_run_id AND h.held)";
/// Overlap checks a member's Reviewer may send to a model in a day.
const AI_CHECKS_A_DAY: i64 = 20;
const REASON_LIMIT: usize = 120;
const AI_TOKENS: u32 = 300;

/// What the Reviewer may do, from its tier.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Mode {
    /// Auto: holds sets back and merges them.
    Hold,
    /// Ask or Suggest: only adds the reason line.
    Note,
}

impl Mode {
    /// From the stored tier, or with none from its workflows'
    /// (enabled, saves) the way the Agents screen reads them. None is Off.
    fn of(tier: Option<&str>, workflows: &[(bool, bool)]) -> Option<Self> {
        match tier {
            Some("auto") => Some(Self::Hold),
            Some("ask" | "suggest") => Some(Self::Note),
            Some(_) => None,
            None => {
                let on: Vec<bool> = workflows.iter().filter(|w| w.0).map(|w| w.1).collect();
                if on.is_empty() {
                    None
                } else if on.iter().any(|saves| *saves) {
                    Some(Self::Hold)
                } else {
                    Some(Self::Note)
                }
            }
        }
    }
}

struct Reviewer {
    id: Uuid,
    /// The workflow its own changes are filed under, so they show as the
    /// Reviewer's in Activity and on the Agents screen.
    workflow: Option<Uuid>,
    provider: Option<Uuid>,
    mode: Mode,
}

async fn reviewer(
    conn: &mut PgConnection,
    account: Uuid,
    member: Uuid,
) -> Result<Option<Reviewer>, sqlx::Error> {
    let Some(row) = sqlx::query(
        "SELECT id, agent_tier, ai_provider_id FROM users WHERE is_agent AND account_id = $1 \
         AND owner_id = $2 AND agent_slug = $3",
    )
    .bind(account)
    .bind(member)
    .bind(SLUG)
    .fetch_optional(&mut *conn)
    .await?
    else {
        return Ok(None);
    };
    let id: Uuid = row.try_get("id")?;
    let workflows = sqlx::query(
        "SELECT id, enabled, saves FROM workflows WHERE agent_id = $1 ORDER BY created_at, id",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    let switches: Vec<(bool, bool)> = workflows
        .iter()
        .map(|w| Ok((w.try_get("enabled")?, w.try_get("saves")?)))
        .collect::<Result<_, sqlx::Error>>()?;
    let tier: Option<String> = row.try_get("agent_tier")?;
    let Some(mode) = Mode::of(tier.as_deref(), &switches) else {
        return Ok(None);
    };
    Ok(Some(Reviewer {
        id,
        workflow: workflows.first().map(|w| w.try_get("id")).transpose()?,
        provider: row.try_get("ai_provider_id")?,
        mode,
    }))
}

/// One change of a set, as the rule pass compares them.
#[derive(Clone, Debug)]
struct Change {
    tool: String,
    arguments: Value,
}

impl Change {
    /// The arguments with object keys in order and titles and names folded,
    /// so two changes that say the same thing compare equal.
    fn key(&self) -> String {
        fn norm(value: &Value, folded: bool) -> Value {
            match value {
                Value::Object(map) => {
                    let mut keys: Vec<&String> = map.keys().collect();
                    keys.sort();
                    let mut out = Map::new();
                    for k in keys {
                        out.insert(k.clone(), norm(&map[k], k == "title" || k == "name"));
                    }
                    Value::Object(out)
                }
                Value::Array(items) => Value::Array(items.iter().map(|v| norm(v, false)).collect()),
                Value::String(text) if folded => Value::String(text.trim().to_lowercase()),
                other => other.clone(),
            }
        }
        format!("{}:{}", self.tool, norm(&self.arguments, false))
    }

    /// The record the change is about: the one it changes in place, or for
    /// a new record its kind and title. None when it names neither.
    fn record(&self) -> Option<String> {
        if let Some(t) = etiquette::target(&self.tool, &self.arguments) {
            return Some(format!("{}:{}", t.record_type, t.id));
        }
        if !self.tool.ends_with("_create") {
            return None;
        }
        let title = ["title", "name"]
            .iter()
            .find_map(|k| self.arguments.get(*k).and_then(Value::as_str))?
            .trim()
            .to_lowercase();
        (!title.is_empty()).then(|| format!("{}:{title}", self.tool))
    }
}

/// How a newer set stands to an older one.
#[derive(Debug, PartialEq, Eq)]
enum Relation {
    /// The older set has every change the newer one has.
    Same,
    /// They share a record but not every change.
    Overlap,
    Apart,
}

fn relation(newer: &[Change], older: &[Change]) -> Relation {
    if newer.is_empty() || older.is_empty() {
        return Relation::Apart;
    }
    let keys: Vec<String> = older.iter().map(Change::key).collect();
    if newer.iter().all(|c| keys.contains(&c.key())) {
        return Relation::Same;
    }
    let records: Vec<String> = older.iter().filter_map(Change::record).collect();
    if newer
        .iter()
        .filter_map(Change::record)
        .any(|r| records.contains(&r))
    {
        Relation::Overlap
    } else {
        Relation::Apart
    }
}

/// A waiting set of an agent's run.
struct Set {
    run: Uuid,
    agent: String,
    changes: Vec<Change>,
}

/// The waiting changes of the agents' runs of `member`, by run, oldest run
/// first: not held, not saved without asking, not a Suggest agent's or the
/// Reviewer's, and not an answer to an ask in place, which the member
/// reads at once. `only`: just that run's.
async fn waiting_sets(
    conn: &mut PgConnection,
    account: Uuid,
    member: Uuid,
    only: Option<Uuid>,
) -> Result<Vec<Set>, sqlx::Error> {
    let rows = sqlx::query(&format!(
        "SELECT a.ai_run_id, a.tool, a.arguments, ag.name FROM ai_actions a \
         JOIN ai_runs r ON r.id = a.ai_run_id JOIN workflows w ON w.id = r.workflow_id \
         JOIN users ag ON ag.id = w.agent_id \
         WHERE a.account_id = $1 AND a.user_id = $2 AND a.status = 'proposed' \
         AND a.agent_pending IS NULL AND a.remote_mcp_server_id IS NULL \
         AND ($3::uuid IS NULL OR a.ai_run_id = $3) AND NOT {HELD_SQL} AND NOT {} \
         AND NOT r.context ? 'in_place' \
         AND ag.agent_slug IS DISTINCT FROM '{SLUG}' \
         AND ag.agent_tier IS DISTINCT FROM 'suggest' \
         ORDER BY r.created_at, r.id, a.created_at, a.id",
        agent::auto_apply_sql()
    ))
    .bind(account)
    .bind(member)
    .bind(only)
    .fetch_all(&mut *conn)
    .await?;
    let mut sets: Vec<Set> = Vec::new();
    for row in rows {
        let run: Uuid = row.try_get("ai_run_id")?;
        let change = Change {
            tool: row.try_get("tool")?,
            arguments: row.try_get("arguments")?,
        };
        match sets.last_mut() {
            Some(set) if set.run == run => set.changes.push(change),
            _ => sets.push(Set {
                run,
                agent: row.try_get("name")?,
                changes: vec![change],
            }),
        }
    }
    Ok(sets)
}

/// What a record a change is about became: deleted, or changed by someone
/// other than an agent since `since`. Answers the reason, or None.
async fn stale(
    conn: &mut PgConnection,
    account: Uuid,
    change: &Change,
    since: chrono::NaiveDateTime,
    agent_name: &str,
    titles: bool,
) -> Result<Option<String>, sqlx::Error> {
    let Some(t) = etiquette::target(&change.tool, &change.arguments) else {
        return Ok(None);
    };
    let (table, noun, gone_sql) = match t.record_type {
        "Page" => ("pages", "The note", "archived_at IS NOT NULL"),
        "Task" => ("tasks", "The task", "false"),
        _ => ("calendar_events", "The event", "false"),
    };
    let row = sqlx::query(&format!(
        "SELECT title, {gone_sql} AS archived FROM {table} WHERE id = $1 AND account_id = $2"
    ))
    .bind(t.id)
    .bind(account)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else {
        return Ok(Some(format!("{noun} was deleted.")));
    };
    let title: String = row.try_get("title")?;
    let name = if titles && !title.trim().is_empty() {
        format!("“{}”", title.trim())
    } else {
        noun.to_string()
    };
    if row.try_get::<bool, _>("archived")? {
        return Ok(Some(format!("{name} was archived.")));
    }
    let changed: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM changes WHERE account_id = $1 AND record_type = $2 \
         AND record_id = $3 AND created_at > $4 AND origin IS DISTINCT FROM 'agent')",
    )
    .bind(account)
    .bind(t.record_type)
    .bind(t.id)
    .bind(since)
    .fetch_one(&mut *conn)
    .await?;
    Ok(changed.then(|| format!("{name} changed after {agent_name} proposed this.")))
}

/// Reviews the set that run `run` left waiting, when it is an agent's and
/// the member has a Reviewer that is not off. Called as the run ends,
/// before its changes are counted for the notification.
pub(crate) async fn review(conn: &mut PgConnection, run: Uuid) -> Result<(), sqlx::Error> {
    let Some(row) = sqlx::query(
        "SELECT r.account_id, r.user_id, r.created_at, ag.name, ag.agent_slug, ag.agent_tier \
         FROM ai_runs r JOIN workflows w ON w.id = r.workflow_id \
         JOIN users ag ON ag.id = w.agent_id AND ag.is_agent \
         WHERE r.id = $1 AND r.status = 'done' AND NOT r.context ?| array['replay', 'retrying'] \
         AND NOT EXISTS (SELECT 1 FROM review_holds h WHERE h.ai_run_id = r.id)",
    )
    .bind(run)
    .fetch_optional(&mut *conn)
    .await?
    else {
        return Ok(());
    };
    let slug: Option<String> = row.try_get("agent_slug")?;
    let tier: Option<String> = row.try_get("agent_tier")?;
    if slug.as_deref() == Some(SLUG) || tier.as_deref() == Some("suggest") {
        return Ok(());
    }
    let account: Uuid = row.try_get("account_id")?;
    let member: Uuid = row.try_get("user_id")?;
    let started: chrono::NaiveDateTime = row.try_get("created_at")?;
    let agent_name: String = row.try_get("name")?;
    let Some(reviewer) = reviewer(conn, account, member).await? else {
        return Ok(());
    };
    let Some(mine) = waiting_sets(conn, account, member, Some(run)).await?.pop() else {
        return Ok(());
    };
    let titles = !sealed_notes(conn, account).await?;
    for change in &mine.changes {
        if let Some(reason) = stale(conn, account, change, started, &agent_name, titles).await? {
            let found = Found {
                run,
                agent: &agent_name,
                kind: "stale",
                reason: &reason,
                into: None,
            };
            return keep(conn, account, member, &reviewer, found).await;
        }
    }
    let older: Vec<Set> = waiting_sets(conn, account, member, None)
        .await?
        .into_iter()
        .filter(|s| s.run != run)
        .collect();
    // The newest older set it repeats, else the newest it overlaps.
    let mut overlap = None;
    for set in older.iter().rev() {
        match relation(&mine.changes, &set.changes) {
            Relation::Same => {
                let reason = format!("Already waiting from {}.", set.agent);
                let found = Found {
                    run,
                    agent: &agent_name,
                    kind: "duplicate",
                    reason: &reason,
                    into: None,
                };
                return keep(conn, account, member, &reviewer, found).await;
            }
            Relation::Overlap if overlap.is_none() => overlap = Some(set.run),
            _ => {}
        }
    }
    if let Some(other) = overlap.filter(|_| reviewer.mode == Mode::Hold) {
        queue::enqueue(
            conn,
            Job::new(
                jobs::REVIEW_OVERLAP,
                json!({ "run": run.to_string(), "other": other.to_string() }),
            ),
        )
        .await?;
    }
    Ok(())
}

async fn sealed_notes(conn: &mut PgConnection, account: Uuid) -> Result<bool, sqlx::Error> {
    match sealed::current_version(conn, account, "pages").await {
        Ok(version) => Ok(version.is_some()),
        // Unreadable counts as sealed: no title is shown or sent.
        Err(_) => Ok(true),
    }
}

/// What the Reviewer found about one set.
struct Found<'a> {
    run: Uuid,
    agent: &'a str,
    kind: &'static str,
    reason: &'a str,
    into: Option<(Uuid, &'a str)>,
}

/// Stores what the Reviewer found. On Auto the set is held and the hold is
/// the Reviewer's own change with Undo; otherwise only the reason is kept.
async fn keep(
    conn: &mut PgConnection,
    account: Uuid,
    member: Uuid,
    reviewer: &Reviewer,
    found: Found<'_>,
) -> Result<(), sqlx::Error> {
    let now = time::now();
    let held = reviewer.mode == Mode::Hold;
    let receipt = if held {
        let receipt_run = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO ai_runs (id, user_id, account_id, prompt, context, conversation_id, \
             workflow_id, status, transcript, created_at, updated_at) \
             VALUES ($1, $2, $3, 'Review waiting changes', '{\"review\": true}'::jsonb, $1, $4, \
             'done', '[]'::jsonb, $5, $5)",
        )
        .bind(receipt_run)
        .bind(member)
        .bind(account)
        .bind(reviewer.workflow)
        .bind(now)
        .execute(&mut *conn)
        .await?;
        Some(add_receipt(conn, account, member, receipt_run, &found, now).await?)
    } else {
        None
    };
    sqlx::query(
        "INSERT INTO review_holds (ai_run_id, account_id, user_id, reviewer_id, receipt_id, kind, \
         reason, held, merged_into, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) \
         ON CONFLICT (ai_run_id) DO NOTHING",
    )
    .bind(found.run)
    .bind(account)
    .bind(member)
    .bind(reviewer.id)
    .bind(receipt)
    .bind(found.kind)
    .bind(found.reason)
    .bind(held)
    .bind(found.into.map(|i| i.0))
    .bind(now)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// The Reviewer's change for holding back `found`'s set, saved at once.
async fn add_receipt(
    conn: &mut PgConnection,
    account: Uuid,
    member: Uuid,
    receipt_run: Uuid,
    found: &Found<'_>,
    now: chrono::NaiveDateTime,
) -> Result<Uuid, sqlx::Error> {
    let summary = match found.into {
        Some((_, other)) => format!(
            "Showed {}'s changes with {other}'s: {}",
            found.agent, found.reason
        ),
        None => format!("Held back {}'s changes: {}", found.agent, found.reason),
    };
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO ai_actions (id, ai_run_id, user_id, account_id, tool, arguments, summary, \
         status, undo, applied_at, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'applied', $8, $9, $9, $9)",
    )
    .bind(id)
    .bind(receipt_run)
    .bind(member)
    .bind(account)
    .bind(HOLD_TOOL)
    .bind(json!({ "run_id": found.run.to_string(), "kind": found.kind }))
    .bind(summary)
    .bind(json!({ "kind": RELEASE, "id": found.run.to_string() }))
    .bind(now)
    .execute(&mut *conn)
    .await?;
    Ok(id)
}

/// The undo of a hold: the set waits in Needs you again.
pub(crate) async fn release(
    conn: &mut PgConnection,
    account: Uuid,
    run: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM review_holds WHERE account_id = $1 AND ai_run_id::text = $2")
        .bind(account)
        .bind(run)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

const MERGE_SYSTEM: &str = "You review changes that assistants proposed to a person's notes, \
    tasks and calendar before the person sees them. You get two sets of proposed changes that \
    touch the same records. Answer merge true when the newer set does the same job as the older \
    one, so the person should decide them together; false when they do different things. Give \
    a reason of at most 15 words that names the shared record, in plain words, without \
    mentioning yourself.";

fn merge_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "merge": { "type": "boolean" },
            "reason": { "type": "string" }
        },
        "required": ["merge", "reason"],
        "additionalProperties": false
    })
}

/// `ReviewOverlapJob`: asks the model whether the set of run `run` should
/// show inside the older set of run `other`. Checks again that both still
/// wait, the Reviewer is on Auto, AI is on for the member, notes are not
/// end-to-end encrypted, background work is not paused and today's checks
/// are under [`AI_CHECKS_A_DAY`]. A failed request leaves both sets as
/// they are.
pub(crate) async fn merge_overlap(pool: &PgPool, args: &Value) -> Result<(), Failure> {
    let id = |key: &str| {
        args.get(key)
            .and_then(Value::as_str)
            .and_then(|s| Uuid::parse_str(s).ok())
    };
    let (Some(run), Some(other)) = (id("run"), id("other")) else {
        return Ok(());
    };
    let mut conn = pool.acquire().await?;
    let Some(row) = sqlx::query(
        "SELECT r.account_id, r.user_id, u.ai_enabled, \
         COALESCE((m.preferences ->> 'background_paused')::boolean, false) AS paused \
         FROM ai_runs r JOIN users u ON u.id = r.user_id \
         LEFT JOIN memberships m ON m.account_id = r.account_id AND m.user_id = r.user_id \
         WHERE r.id = $1",
    )
    .bind(run)
    .fetch_optional(&mut *conn)
    .await?
    else {
        return Ok(());
    };
    let account: Uuid = row.try_get("account_id")?;
    let member: Uuid = row.try_get("user_id")?;
    if !row.try_get::<bool, _>("ai_enabled")? || row.try_get::<bool, _>("paused")? {
        return Ok(());
    }
    let Some(reviewer) = reviewer(&mut conn, account, member)
        .await?
        .filter(|r| r.mode == Mode::Hold)
    else {
        return Ok(());
    };
    if sealed_notes(&mut conn, account).await? {
        return Ok(());
    }
    let sets = waiting_sets(&mut conn, account, member, None).await?;
    let (Some(newer), Some(older)) = (
        sets.iter().find(|s| s.run == run),
        sets.iter().find(|s| s.run == other),
    ) else {
        return Ok(());
    };
    let reviewed: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM review_holds WHERE ai_run_id = $1)")
            .bind(run)
            .fetch_one(&mut *conn)
            .await?;
    let now = time::now();
    let day = now - TimeDelta::seconds(i64::from(now.num_seconds_from_midnight()));
    let checks: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM ai_runs WHERE account_id = $1 AND user_id = $2 \
         AND context ? 'review_check' AND created_at >= $3",
    )
    .bind(account)
    .bind(member)
    .bind(day)
    .fetch_one(&mut *conn)
    .await?;
    if reviewed || checks >= AI_CHECKS_A_DAY {
        return Ok(());
    }
    let unreadable = |_| Failure::Fail("the Reviewer's model could not be read".into());
    let provider_id = match reviewer.provider {
        Some(id) => Some(id),
        None => providers::chosen(&mut conn, member)
            .await
            .map_err(unreadable)?,
    };
    let Some(provider_id) = provider_id else {
        return Ok(());
    };
    let Some(provider) = providers::load(&mut conn, provider_id)
        .await
        .map_err(unreadable)?
    else {
        return Ok(());
    };
    let summaries = summaries(&mut conn, &[older.run, newer.run]).await?;
    let prompt = format!(
        "Older set, from {}:\n{}\n\nNewer set, from {}:\n{}",
        older.agent,
        summaries.0.join("\n"),
        newer.agent,
        summaries.1.join("\n")
    );
    // Counted before the request, so a failing provider still uses up checks.
    let check_run = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO ai_runs (id, user_id, account_id, ai_provider_id, prompt, context, \
         conversation_id, workflow_id, status, transcript, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, 'Check overlapping changes', \
         '{\"review\": true, \"review_check\": true}'::jsonb, $1, $5, 'done', '[]'::jsonb, $6, $6)",
    )
    .bind(check_run)
    .bind(member)
    .bind(account)
    .bind(provider_id)
    .bind(reviewer.workflow)
    .bind(now)
    .execute(&mut *conn)
    .await?;
    drop(conn);
    let answer = tokio::task::spawn_blocking(move || {
        structured(
            &provider,
            MERGE_SYSTEM,
            prompt,
            "review",
            merge_schema(),
            AI_TOKENS,
            true,
        )
    })
    .await
    .map_err(|_| Failure::Fail("the overlap check panicked".into()))?;
    let Ok(answer) = answer else {
        return Ok(());
    };
    let Some(reason) = merge_reason(&answer) else {
        return Ok(());
    };
    let mut tx = pool.begin().await?;
    // The sets may have been decided while the model answered.
    let still: i64 = sqlx::query_scalar(&format!(
        "SELECT count(DISTINCT a.ai_run_id) FROM ai_actions a WHERE a.ai_run_id = ANY($1) \
         AND a.status = 'proposed' AND NOT {HELD_SQL}"
    ))
    .bind(&[run, other][..])
    .fetch_one(&mut *tx)
    .await?;
    if still == 2 {
        let receipt = add_receipt(
            &mut tx,
            account,
            member,
            check_run,
            &Found {
                run,
                agent: &newer.agent,
                kind: "merged",
                reason: &reason,
                into: Some((other, &older.agent)),
            },
            time::now(),
        )
        .await?;
        sqlx::query(
            "INSERT INTO review_holds (ai_run_id, account_id, user_id, reviewer_id, receipt_id, \
             kind, reason, held, merged_into, created_at) \
             VALUES ($1, $2, $3, $4, $5, 'merged', $6, true, $7, $8) ON CONFLICT DO NOTHING",
        )
        .bind(run)
        .bind(account)
        .bind(member)
        .bind(reviewer.id)
        .bind(receipt)
        .bind(&reason)
        .bind(other)
        .bind(time::now())
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// The model's reason when it said to merge, cut to one short line.
fn merge_reason(answer: &Value) -> Option<String> {
    if answer.get("merge").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let reason = answer.get("reason").and_then(Value::as_str)?;
    let line = reason.lines().next()?.trim();
    if line.is_empty() {
        return None;
    }
    Some(if line.chars().count() > REASON_LIMIT {
        let cut: String = line.chars().take(REASON_LIMIT - 1).collect();
        format!("{}…", cut.trim_end())
    } else {
        line.to_string()
    })
}

/// The summaries of the waiting changes of two runs, in order.
async fn summaries(
    conn: &mut PgConnection,
    runs: &[Uuid; 2],
) -> Result<(Vec<String>, Vec<String>), sqlx::Error> {
    let rows = sqlx::query(
        "SELECT ai_run_id, summary FROM ai_actions WHERE ai_run_id = ANY($1) \
         AND status = 'proposed' ORDER BY created_at, id LIMIT 100",
    )
    .bind(runs.as_slice())
    .fetch_all(&mut *conn)
    .await?;
    let mut out = (Vec::new(), Vec::new());
    for row in rows {
        let line = format!("- {}", row.try_get::<String, _>("summary")?);
        if row.try_get::<Uuid, _>("ai_run_id")? == runs[0] {
            out.0.push(line);
        } else {
            out.1.push(line);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn change(tool: &str, arguments: Value) -> Change {
        Change {
            tool: tool.into(),
            arguments,
        }
    }

    const TASK: &str = "6f9619ff-8b86-d011-b42d-00cf4fc964ff";

    #[test]
    fn a_set_whose_every_change_waits_already_is_the_same() {
        let older = [
            change("tasks_create", json!({ "title": "Call Maya" })),
            change("tasks_complete", json!({ "id": TASK })),
        ];
        let newer = [change("tasks_create", json!({ "title": " call maya " }))];
        assert_eq!(relation(&newer, &older), Relation::Same);
    }

    #[test]
    fn sets_that_share_a_record_but_not_every_change_overlap() {
        let older = [change(
            "tasks_update",
            json!({ "id": TASK, "due_on": "2026-12-21" }),
        )];
        let newer = [
            change(
                "tasks_update",
                json!({ "id": TASK, "due_on": "2026-12-22" }),
            ),
            change("tasks_create", json!({ "title": "Book room" })),
        ];
        assert_eq!(relation(&newer, &older), Relation::Overlap);
        let created = [change(
            "tasks_create",
            json!({ "title": "BOOK ROOM", "notes": "a" }),
        )];
        assert_eq!(relation(&created, &newer), Relation::Overlap);
    }

    #[test]
    fn sets_about_other_records_are_apart() {
        let older = [change("tasks_create", json!({ "title": "Call Maya" }))];
        let newer = [change("notes_create", json!({ "title": "Call Maya" }))];
        assert_eq!(relation(&newer, &older), Relation::Apart);
        assert_eq!(relation(&[], &older), Relation::Apart);
    }

    #[test]
    fn the_tier_decides_whether_the_reviewer_holds() {
        assert_eq!(Mode::of(Some("auto"), &[]), Some(Mode::Hold));
        assert_eq!(Mode::of(Some("ask"), &[(true, true)]), Some(Mode::Note));
        assert_eq!(Mode::of(Some("suggest"), &[]), Some(Mode::Note));
        assert_eq!(Mode::of(Some("off"), &[(true, true)]), None);
        assert_eq!(Mode::of(None, &[(true, true)]), Some(Mode::Hold));
        assert_eq!(Mode::of(None, &[(true, false)]), Some(Mode::Note));
        assert_eq!(Mode::of(None, &[(false, true)]), None);
    }

    #[test]
    fn only_a_merge_answer_gives_a_one_line_reason() {
        assert_eq!(
            merge_reason(&json!({ "merge": true, "reason": "Both move Budget\nmore" })),
            Some("Both move Budget".into())
        );
        assert_eq!(
            merge_reason(&json!({ "merge": false, "reason": "x" })),
            None
        );
        assert_eq!(merge_reason(&json!({ "merge": true, "reason": " " })), None);
        let long = merge_reason(&json!({ "merge": true, "reason": "a".repeat(300) })).unwrap();
        assert_eq!(long.chars().count(), REASON_LIMIT);
    }
}
