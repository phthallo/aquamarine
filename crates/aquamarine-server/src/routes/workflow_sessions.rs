//! Sessions: a workflow run with more work than its steps allow calls
//! `session_continue` with a plan. The plan goes in a note in
//! "System/Sessions", and the workflow is due again a minute after the run
//! ends, like a time start, so the server, a device or a runner takes the
//! next run as it takes any due workflow. Each run of the chain is an
//! ordinary run with its own steps and limits; what carries over is the
//! plan note, never the transcript.

use chrono::{NaiveDateTime, TimeDelta};
use serde_json::{Map, Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use aquamarine_core::untrusted;

use super::ai::agent;
use super::members::{notes_sealed, system_note};
use crate::changes::Changes;
use crate::params::Params;
use crate::webhooks::Events;
use crate::{ApiError, time};

pub(crate) const TOOL: &str = "session_continue";
/// The most runs one session has, the first included.
pub(crate) const MAX_RUNS: i64 = 8;
/// The most runs of sessions one workflow starts in a day.
const MAX_PER_DAY: i64 = 24;
/// How long after a run ends the session's next one is due.
const GAP: TimeDelta = TimeDelta::minutes(1);
pub(crate) const PLAN_CHARS: usize = 8_000;
const FOLDER: &str = "Sessions";

pub(crate) const DESCRIPTION: &str = "Continue this work in another run of this workflow, when \
     this run cannot finish it. Give the plan: what is done, what is left and how to go on. It is \
     kept in a note in System/Sessions, and the next run starts from it about a minute after this \
     one ends. Call it once, as the last thing you do.";

/// The next run of a session, which a time start of its workflow begins.
pub(crate) struct Next {
    pub(crate) id: Uuid,
    number: i64,
    plan_id: Uuid,
    plan: String,
    /// The mark of the run that wrote the plan, when it had read outside
    /// text.
    outside: Option<Value>,
}

impl Next {
    /// What follows the workflow's instructions in the run's prompt.
    pub(crate) fn prompt(&self) -> String {
        let plan = if self.outside.is_some() {
            untrusted::wrap("the session's plan note", &self.plan)
        } else {
            self.plan.clone()
        };
        let next = if self.number >= MAX_RUNS {
            "This is the session's last run: finish what you can and say what is left.".to_string()
        } else {
            format!("To go on in another run, call {TOOL} again with the plan brought up to date.")
        };
        format!(
            "\n\nThis is run {} of at most {MAX_RUNS} of a session. The previous run left this \
             plan in the note with the id {}:\n\n{plan}\n\nCarry on from it. {next}",
            self.number, self.plan_id
        )
    }

    /// Marks the run's context, which `session_continue` and the next run read.
    pub(crate) fn mark(&self, context: &mut Value) {
        context["session"] = json!({ "run": self.number });
        context["session_plan"] = json!(self.plan_id.to_string());
        // The run starts as one that has read outside text, so the member's
        // settings for sending after such a read hold from its first call.
        if let (Some(context), Some(Value::Object(outside))) =
            (context.as_object_mut(), &self.outside)
        {
            context.extend(outside.clone());
        }
    }
}

/// The last run of the session whose next run is due.
pub(crate) struct Last {
    session: Uuid,
    /// Null when the member deleted the session's runs.
    context: Value,
    runs: i64,
}

impl Last {
    /// Whether the run had `key`, `saves` or `fetches`, on.
    pub(crate) fn on(&self, key: &str) -> bool {
        self.context[key] == json!(true)
    }

    /// Why the next run's changes wait when this one's did.
    pub(crate) fn wait_reason(&self) -> String {
        wait_reason(&self.context)
    }
}

/// [`Last::wait_reason`] of a run with this context.
pub(crate) fn wait_reason(context: &Value) -> String {
    context["wait_reason"]
        .as_str()
        .unwrap_or("Waits for you because the session's last run asked first.")
        .to_string()
}

/// The last run of the session that is due for the workflow `row`, read
/// under its lock: none when no session waits.
pub(crate) async fn last(
    conn: &mut PgConnection,
    row: &PgRow,
    now: NaiveDateTime,
) -> Result<Option<Last>, sqlx::Error> {
    let (Some(id), Some(at)) = (
        row.try_get::<Option<Uuid>, _>("session_id")?,
        row.try_get::<Option<NaiveDateTime>, _>("session_next_at")?,
    ) else {
        return Ok(None);
    };
    if at > now {
        return Ok(None);
    }
    let found: Option<(Value, i64)> = sqlx::query_as(
        "SELECT context, (SELECT count(*) FROM ai_runs WHERE session_id = $1) FROM ai_runs \
         WHERE session_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1",
    )
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?;
    let (context, runs) = found.unwrap_or_default();
    Ok(Some(Last {
        session: id,
        context,
        runs,
    }))
}

/// The next run of the session that `last` left due: none when its plan note
/// is gone or the server can no longer read it.
pub(crate) async fn next(
    conn: &mut PgConnection,
    account: Uuid,
    last: &Last,
) -> Result<Option<Next>, ApiError> {
    if last.runs >= MAX_RUNS {
        return Ok(None);
    }
    planned(conn, account, (last.session, last.runs + 1), &last.context).await
}

/// The run of the session `id` with this context again, which failed.
pub(crate) async fn same(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
    context: &Value,
) -> Result<Option<Next>, ApiError> {
    let number = context["session"]["run"].as_i64().unwrap_or(MAX_RUNS);
    planned(conn, account, (id, number), context).await
}

/// Run `number` of the session `id`, with the plan that `context` names.
async fn planned(
    conn: &mut PgConnection,
    account: Uuid,
    (id, number): (Uuid, i64),
    context: &Value,
) -> Result<Option<Next>, ApiError> {
    let Some(plan_id) = plan_of(context) else {
        return Ok(None);
    };
    if notes_sealed(conn, account).await? {
        return Ok(None);
    }
    let plan: Option<Option<String>> = sqlx::query_scalar(
        "SELECT body FROM pages WHERE id = $1 AND account_id = $2 AND archived_at IS NULL",
    )
    .bind(plan_id)
    .bind(account)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(plan) = plan else {
        return Ok(None);
    };
    Ok(Some(Next {
        id,
        number,
        plan_id,
        plan: plan.unwrap_or_default().chars().take(PLAN_CHARS).collect(),
        outside: agent::passed_on(context),
    }))
}

fn plan_of(context: &Value) -> Option<Uuid> {
    context
        .get("session_plan")
        .and_then(Value::as_str)
        .and_then(|id| Uuid::parse_str(id).ok())
}

/// Why a run may not call `session_continue`, from its context; none when
/// it may. The note is plain text the server keeps, so a run that read
/// what the server cannot (a keyed run, or a device's where notes or People
/// are end-to-end encrypted) never writes one, and the next run is not
/// limited, so a run with limited access starts none. One that is only held
/// from saving or fetching may: `workflows::begin` holds the next one too.
pub(crate) fn refusal(context: &Map<String, Value>, read_sealed: bool) -> Option<&'static str> {
    let on = |key: &str| context.get(key) == Some(&Value::Bool(true));
    if on("keyed") || read_sealed {
        Some("A run that read end-to-end encrypted data cannot continue in another run.")
    } else if context.get("limited_to").is_some() || context.get("budget").is_some() {
        Some("A run with limited access cannot continue in another run.")
    } else if context
        .get("session")
        .and_then(|s| s.get("run"))
        .and_then(Value::as_i64)
        .is_some_and(|run| run >= MAX_RUNS)
    {
        Some("This is the session's last run.")
    } else {
        None
    }
}

/// `session_continue` for the run `run` of the workflow `workflow`: keeps
/// `plan` in the session's note, made on the first call, and marks the run
/// to be followed. Answers the text for the model, whether it is an error,
/// and the changes to send.
pub(crate) async fn keep_plan(
    conn: &mut PgConnection,
    run: Uuid,
    input: &Value,
) -> Result<(String, bool, Option<Events>), ApiError> {
    let plan = input
        .get("plan")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    if plan.is_empty() {
        return Ok(("Give the plan.".into(), true, None));
    }
    if plan.chars().count() > PLAN_CHARS {
        return Ok((
            format!("The plan can be at most {PLAN_CHARS} characters."),
            true,
            None,
        ));
    }
    let row = sqlx::query(
        "SELECT r.account_id, r.context, r.session_id, r.created_at, w.name FROM ai_runs r \
         JOIN workflows w ON w.id = r.workflow_id WHERE r.id = $1",
    )
    .bind(run)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else {
        return Ok(("Only a workflow's run can continue.".into(), true, None));
    };
    let account: Uuid = row.try_get("account_id")?;
    let context: Value = row.try_get("context")?;
    let session = row.try_get::<Option<Uuid>, _>("session_id")?.unwrap_or(run);
    let mut changes = Changes::new(account);
    changes.by_agent();
    changes.made_by_run(Some(run));
    let existing =
        match plan_of(&context) {
            Some(id) => sqlx::query_scalar::<_, Uuid>(
                "SELECT id FROM pages WHERE id = $1 AND account_id = $2 AND archived_at IS NULL",
            )
            .bind(id)
            .bind(account)
            .fetch_optional(&mut *conn)
            .await?,
            None => None,
        };
    let note = match existing {
        Some(id) => id,
        None => {
            let name: String = row.try_get("name")?;
            let started: NaiveDateTime = row.try_get("created_at")?;
            let title = format!("{name} {}", started.format("%Y-%m-%d %H:%M"));
            match system_note(conn, account, FOLDER, &title, &mut changes).await? {
                Some(id) => id,
                None => {
                    return Ok((
                        "Notes are end-to-end encrypted, so the plan cannot be kept for another run."
                            .into(),
                        true,
                        None,
                    ));
                }
            }
        }
    };
    let mut attrs = Map::new();
    attrs.insert("body".into(), json!(plan));
    super::pages::save_page(
        conn,
        account,
        &mut changes,
        None,
        Some(&note.to_string()),
        &Params(attrs),
    )
    .await?;
    sqlx::query("UPDATE ai_runs SET session_id = $2, context = context || $3 WHERE id = $1")
        .bind(run)
        .bind(session)
        .bind(json!({
            "session_next": true,
            "session_plan": note.to_string(),
        }))
        .execute(&mut *conn)
        .await?;
    let events = changes.save(conn).await?;
    Ok((
        "Kept. The next run starts from this plan about a minute after this one ends.".into(),
        false,
        Some(events),
    ))
}

/// After the run `run` ended: when it asked to continue and ended done, the
/// workflow's session's next run comes due after `GAP`, unless the session
/// or the workflow's day has had its runs. A failed run ends its session.
pub(crate) async fn after(conn: &mut PgConnection, run: Uuid) -> Result<(), sqlx::Error> {
    let row: Option<(Uuid, Option<Uuid>, String, bool)> = sqlx::query_as(
        "SELECT workflow_id, session_id, status, \
         COALESCE((context->>'session_next')::boolean, false) FROM ai_runs \
         WHERE id = $1 AND workflow_id IS NOT NULL",
    )
    .bind(run)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((workflow, Some(session), status, true)) = row else {
        return Ok(());
    };
    if status != "done" {
        return Ok(());
    }
    let now = time::now();
    let (in_session, today): (i64, i64) = sqlx::query_as(
        "SELECT count(*) FILTER (WHERE session_id = $2), \
         count(*) FILTER (WHERE created_at > $3) FROM ai_runs \
         WHERE workflow_id = $1 AND session_id IS NOT NULL",
    )
    .bind(workflow)
    .bind(session)
    .bind(now - TimeDelta::days(1))
    .fetch_one(&mut *conn)
    .await?;
    if in_session >= MAX_RUNS || today >= MAX_PER_DAY {
        return Ok(());
    }
    sqlx::query(
        "UPDATE workflows SET session_id = $2, session_next_at = $3 WHERE id = $1 AND enabled",
    )
    .bind(workflow)
    .bind(session)
    .bind(now + GAP)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_run_that_read_nothing_sealed_with_full_reach_continues() {
        let of = |v: Value| v.as_object().cloned().unwrap();
        let cases = [
            (json!({ "unattended": true }), false, None),
            (json!({ "unattended": true }), true, Some("encrypted")),
            (json!({ "keyed": true }), false, Some("encrypted")),
            (
                json!({ "limited_to": ["read:tasks"] }),
                false,
                Some("limited"),
            ),
            (json!({ "budget": "limited" }), false, Some("limited")),
            (json!({ "session": { "run": 7 } }), false, None),
            (json!({ "session": { "run": 8 } }), false, Some("last run")),
        ];
        for (context, sealed, expected) in cases {
            let got = refusal(&of(context.clone()), sealed);
            match expected {
                None => assert_eq!(got, None, "{context}"),
                Some(word) => assert!(got.is_some_and(|g| g.contains(word)), "{context}: {got:?}"),
            }
        }
    }

    #[test]
    fn the_next_runs_prompt_quotes_a_plan_written_after_outside_text() {
        let next = |untrusted: bool, number| Next {
            id: Uuid::nil(),
            number,
            plan_id: Uuid::nil(),
            plan: "Step 2: compare the fares.".into(),
            outside: untrusted.then(|| json!({ "untrusted_read": true })),
        };
        let plain = next(false, 2).prompt();
        assert!(plain.contains("run 2 of at most 8"));
        assert!(plain.contains("\n\nStep 2: compare the fares.\n\n"));
        assert!(plain.contains(TOOL));
        let quoted = next(true, 2).prompt();
        assert!(!quoted.contains("\n\nStep 2: compare the fares.\n\n"));
        assert!(quoted.contains("Step 2: compare the fares."));
        let last = next(false, MAX_RUNS).prompt();
        assert!(last.contains("last run") && !last.contains(TOOL));
    }
}
