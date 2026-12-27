//! `tasks_hand_off` (G36): an agent's run gives a task to another of its
//! owner's agents, with a plan in a note in "System/Handoffs" that every
//! agent down the chain reads and adds to, and starts that agent's
//! assigned-tasks workflow (`workflows::hand_off`).
//!
//! A change an agent makes starts a workflow only by a tag it adds, so this
//! is the only other way one agent's work starts another's. The chain is kept
//! in the started run's context: it is at most `MAX_DEPTH` handoffs long and
//! never comes back to an agent already in it. A chain whose runs keep failing
//! stops at the workflows' own failure pause.
use aquamarine_core::untrusted;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::{Writes, refused, save_page, text};
use crate::ApiError;
use crate::params::Params;
use crate::routes::ai::agent;
use crate::routes::members::system_note;
use crate::routes::tasks::{self, Ws};

pub(crate) const TOOL: &str = "tasks_hand_off";
/// The most handoffs in one chain: A to B, then B to C.
pub(crate) const MAX_DEPTH: usize = 2;
pub(crate) const PLAN_CHARS: usize = 4_000;
const FOLDER: &str = "Handoffs";

pub(crate) const DESCRIPTION: &str = "Give a task to another agent of the owner's, who starts on \
     it at once. Say in `plan` what is done, what is left and what you need from them; it goes in \
     a plan note every agent in the handoff reads. Use this, never tasks_update, to assign a task \
     to another agent. A task is handed on at most twice in a row, and never back to an agent \
     that already had it.";

pub(crate) const TOO_DEEP: &str = "This work was already handed on twice. Finish the task \
     yourself, or say in its notes what you need from the owner.";
pub(crate) const BACK_AGAIN: &str = "That agent already had this work earlier in the handoff. \
     Finish the task yourself, or say in its notes what you need from the owner.";
const NOT_AN_AGENT_RUN: &str = "Only an agent's run can hand a task on.";
const TO_ITSELF: &str = "The task is already yours.";

/// What a run that a handoff started keeps in `context.handoff`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct HandOff {
    pub(crate) task: Uuid,
    /// How many handoffs led to this run, 1 for the first.
    pub(crate) depth: usize,
    /// The agent that handed the task on, by name.
    pub(crate) from: String,
    /// Every agent in the chain so far, first giver first, this run's last.
    pub(crate) chain: Vec<Uuid>,
    /// The shared plan note; none where notes are end-to-end encrypted.
    pub(crate) plan_id: Option<Uuid>,
    /// The mark of the run that handed the task on, when it had read outside
    /// text, and that of the task's own text. The started run keeps it under
    /// the context's own keys.
    #[serde(skip)]
    pub(crate) outside: Option<Value>,
}

impl HandOff {
    /// The handoff a run's context holds, if a handoff started it.
    pub(crate) fn of(context: &Value) -> Option<Self> {
        serde_json::from_value(context.get("handoff")?.clone()).ok()
    }

    /// What follows the workflow's instructions in the started run's prompt.
    pub(crate) fn prompt(&self, title: &str, plan: Option<&str>) -> String {
        let mut out = format!(
            "\n\n{} handed you the task \"{title}\" (id {}).",
            self.from, self.task
        );
        match (self.plan_id, plan.map(str::trim)) {
            (Some(id), Some(plan)) => {
                let plan = if self.outside.is_some() {
                    untrusted::wrap("the handoff's plan note", plan)
                } else {
                    format!("<plan>\n{plan}\n</plan>")
                };
                out.push_str(&format!(
                    " The plan note (id {id}) says:\n{plan}\nAdd what you do to it with \
                     notes_append on that id."
                ));
            }
            (Some(id), None) => out.push_str(&format!(
                " Read the plan note with notes_get on the id {id}, and add what you do to it with \
                 notes_append."
            )),
            (None, _) => {}
        }
        if self.depth >= MAX_DEPTH {
            out.push_str(" You cannot hand it on again.");
        }
        out
    }
}

/// The chain after `from` hands work on to `to`, or why it may not. `parent`
/// is the handoff that started `from`'s run, if any.
pub(crate) fn next(
    parent: Option<&HandOff>,
    from: Uuid,
    to: Uuid,
) -> Result<(usize, Vec<Uuid>), &'static str> {
    if from == to {
        return Err(TO_ITSELF);
    }
    let (depth, mut chain) = match parent {
        Some(p) => (p.depth + 1, p.chain.clone()),
        None => (1, vec![from]),
    };
    if !chain.contains(&from) {
        chain.push(from);
    }
    if chain.contains(&to) {
        return Err(BACK_AGAIN);
    }
    if depth > MAX_DEPTH {
        return Err(TOO_DEEP);
    }
    chain.push(to);
    Ok((depth, chain))
}

/// The agent a run acts for and the owner it works for: the run's
/// workflow's agent.
pub(crate) async fn run_agent(
    conn: &mut PgConnection,
    run: Uuid,
) -> Result<Option<(Uuid, String, Uuid, Value)>, sqlx::Error> {
    let row = sqlx::query(
        "SELECT a.id, a.name, w.user_id, r.context FROM ai_runs r \
         JOIN workflows w ON w.id = r.workflow_id JOIN users a ON a.id = w.agent_id \
         WHERE r.id = $1",
    )
    .bind(run)
    .fetch_optional(conn)
    .await?;
    row.map(|r| {
        Ok((
            r.try_get("id")?,
            r.try_get("name")?,
            r.try_get("user_id")?,
            r.try_get("context")?,
        ))
    })
    .transpose()
}

/// Whether `user` is another agent of the owner of `run`'s agent, other
/// than that agent: a task an agent's run assigns to one must go through
/// [`TOOL`].
pub(crate) async fn assigns_other_agent(
    conn: &mut PgConnection,
    run: Option<Uuid>,
    user: Uuid,
) -> Result<bool, sqlx::Error> {
    let Some(run) = run else { return Ok(false) };
    let Some((agent, _, owner, _)) = run_agent(conn, run).await? else {
        return Ok(false);
    };
    if agent == user {
        return Ok(false);
    }
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM users WHERE id = $1 AND is_agent AND owner_id = $2)",
    )
    .bind(user)
    .bind(owner)
    .fetch_one(conn)
    .await
}

pub(crate) const USE_HAND_OFF: &str =
    "To give a task to another agent, use tasks_hand_off with a plan.";

/// `tasks_hand_off`.
pub(super) async fn hand_off(
    conn: &mut PgConnection,
    ws: &Ws,
    writes: &mut Writes,
    args: &Map<String, Value>,
) -> Result<Value, ApiError> {
    let account = ws.account_id;
    let Some(run) = writes.run else {
        return Err(refused(NOT_AN_AGENT_RUN));
    };
    let Some((from, from_name, owner, context)) = run_agent(conn, run).await? else {
        return Err(refused(NOT_AN_AGENT_RUN));
    };
    let named = text(args, "agent");
    let named = named.trim();
    let agents = sqlx::query(
        "SELECT id, name FROM users WHERE is_agent AND account_id = $1 AND owner_id = $2 \
         ORDER BY lower(name), id",
    )
    .bind(account)
    .bind(owner)
    .fetch_all(&mut *conn)
    .await?;
    let found: Vec<(Uuid, String)> = agents
        .iter()
        .map(|a| Ok((a.try_get("id")?, a.try_get("name")?)))
        .collect::<Result<_, sqlx::Error>>()?;
    let to = found
        .iter()
        .find(|(id, name)| id.to_string() == named || name.eq_ignore_ascii_case(named))
        .cloned();
    let Some((to, to_name)) = to else {
        let names: Vec<&str> = found
            .iter()
            .filter(|(id, _)| *id != from)
            .map(|(_, n)| n.as_str())
            .collect();
        return Err(refused(&format!(
            "No agent is called {named}. The agents are: {}",
            names.join(", ")
        )));
    };
    let parent = HandOff::of(&context);
    let (depth, chain) = next(parent.as_ref(), from, to).map_err(refused)?;
    let plan = text(args, "plan");
    let plan = plan.trim();
    if plan.is_empty() {
        return Err(refused("Give the plan."));
    }
    if plan.chars().count() > PLAN_CHARS {
        return Err(refused(&format!(
            "The plan can be at most {PLAN_CHARS} characters."
        )));
    }
    let id = text(args, "id");
    let before = tasks::find_for_update(conn, ws, &id).await?;
    let mut task = before.clone();
    task.f.assignee_id = Some(to);
    let task = tasks::save(conn, &mut writes.changes, ws, &before, task, None).await?;
    let title = task.f.title.clone().unwrap_or_default();
    let plan_id = keep_plan(
        conn,
        account,
        writes,
        parent.as_ref().and_then(|p| p.plan_id),
        &title,
        &format!("## {from_name} to {to_name}\n\n{plan}"),
    )
    .await?;
    let handoff = HandOff {
        task: task.id,
        depth,
        from: from_name,
        chain,
        plan_id,
        outside: agent::handed_on(conn, account, &context, task.id).await?,
    };
    let started = crate::routes::workflows::hand_off(conn, account, owner, to, &handoff)
        .await?
        .map_err(|why| refused(&why))?;
    Ok(json!({
        "id": task.id.to_string(),
        "agent_id": to.to_string(),
        "agent": to_name,
        "run_id": started.to_string(),
        "plan_id": plan_id.map(|p| p.to_string()),
        "depth": depth,
    }))
}

/// Adds `section` to the chain's plan note, or makes the note: its id, or
/// none where notes are end-to-end encrypted.
async fn keep_plan(
    conn: &mut PgConnection,
    account: Uuid,
    writes: &mut Writes,
    existing: Option<Uuid>,
    title: &str,
    section: &str,
) -> Result<Option<Uuid>, ApiError> {
    let open: Option<(Uuid, Option<String>)> = match existing {
        Some(id) => {
            sqlx::query_as(
                "SELECT id, body FROM pages WHERE id = $1 AND account_id = $2 \
             AND archived_at IS NULL FOR UPDATE",
            )
            .bind(id)
            .bind(account)
            .fetch_optional(&mut *conn)
            .await?
        }
        None => None,
    };
    let (note, body) = match open {
        Some((id, body)) => (id, body.unwrap_or_default()),
        None => {
            let title = if title.trim().is_empty() {
                "Handoff".to_string()
            } else {
                title.to_string()
            };
            match system_note(conn, account, FOLDER, &title, &mut writes.changes).await? {
                Some(id) => (id, String::new()),
                None => return Ok(None),
            }
        }
    };
    let body = if body.trim().is_empty() {
        section.to_string()
    } else {
        format!("{}\n\n{section}", body.trim_end())
    };
    let mut attrs = Map::new();
    attrs.insert("body".into(), json!(body));
    save_page(
        conn,
        account,
        &mut writes.changes,
        None,
        Some(&note.to_string()),
        &Params(attrs),
    )
    .await?;
    Ok(Some(note))
}

/// The plan note's text for a handed-on run's prompt: none when it is gone.
pub(crate) async fn plan_text(
    conn: &mut PgConnection,
    account: Uuid,
    handoff: &HandOff,
) -> Result<Option<String>, sqlx::Error> {
    let Some(id) = handoff.plan_id else {
        return Ok(None);
    };
    let body: Option<Option<String>> = sqlx::query_scalar(
        "SELECT body FROM pages WHERE id = $1 AND account_id = $2 AND archived_at IS NULL",
    )
    .bind(id)
    .bind(account)
    .fetch_optional(conn)
    .await?;
    Ok(body.flatten())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(n: u128) -> Uuid {
        Uuid::from_u128(n)
    }

    // The depth and chain rules are proved through the API in the contract
    // case `agents/handoffs`; this keeps the last run's prompt wording.
    #[test]
    fn the_last_run_in_a_chain_is_told_it_cannot_hand_on() {
        let handoff = HandOff {
            task: id(9),
            depth: MAX_DEPTH,
            from: "Researcher".into(),
            chain: vec![id(1), id(2)],
            plan_id: Some(id(5)),
            outside: None,
        };
        assert!(
            handoff
                .prompt("Draft venue email", Some("Venue picked."))
                .ends_with("</plan>\nAdd what you do to it with notes_append on that id. You cannot hand it on again.")
        );
        let first = HandOff {
            depth: 1,
            ..handoff
        };
        assert!(
            !first
                .prompt("Draft venue email", None)
                .contains("cannot hand")
        );
    }
}
