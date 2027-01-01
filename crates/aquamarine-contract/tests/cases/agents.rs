//! Agents: users of one workspace with no identity and no membership,
//! made by a member, which tasks can be assigned to.
use aquamarine_contract::{Body, Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case, run_job};

pub const CASES: &[Case] = &[
    case("agents/not-members", not_members),
    case("agents/managed-by-their-owner", managed),
    case("agents/workspace-count", workspace_count),
    case("agents/assignment-starts-their-workflow", assignment_starts),
    case("agents/workflow-levels", workflow_levels),
    case("agents/runs-of-every-workflow", runs_of_every_workflow),
    case("agents/handoffs", handoffs),
    case("agents/ask-in-place", ask_in_place),
    case("agents/edit-an-open-note", edit_note),
    case(
        "agents/an-ask-on-a-sealed-note-takes-no-plain-text",
        ask_on_a_sealed_note,
    ),
    case("agents/asked-from-outside", asked_from_outside),
    case("agents/self-tuning", self_tuning),
    case("agents/auto-offer", auto_offer),
];

/// The workflow that acts for `agent` on tasks assigned to it.
pub(super) fn agent_workflow(ws: &Workspace, agent: &str) -> Result<Uuid, String> {
    let listed = ws.get("/workflows")?;
    let id = listed
        .body
        .as_array()
        .and_then(|all| all.iter().find(|w| w["agent_id"] == json!(agent)))
        .and_then(|w| w["id"].as_str())
        .ok_or_else(|| format!("no workflow acts for {agent}: {}", listed.body))?;
    uuid(id)
}

/// The workflow as the member's list answers it.
fn listed_workflow(ws: &Workspace, id: Uuid) -> Result<Value, String> {
    let listed = ws.get("/workflows")?;
    listed
        .body
        .as_array()
        .and_then(|all| all.iter().find(|w| w["id"] == json!(id.to_string())))
        .cloned()
        .ok_or_else(|| format!("no workflow {id}: {}", listed.body))
}

/// A finished run of `workflow` with `context`, and a waiting change of it
/// that calls `tool` with `arguments`; answers the change's id.
pub(super) fn run_change(
    ws: &Workspace,
    workflow: Uuid,
    context: Value,
    tool: &str,
    arguments: Value,
) -> Result<Uuid, String> {
    let run = Uuid::new_v4();
    ws.env.exec(
        sqlx::query(
            "INSERT INTO ai_runs (id, user_id, account_id, conversation_id, prompt, reply, status, \
             workflow_id, context, created_at, updated_at) \
             VALUES ($5, $1, $2, $5, 'Work', 'OK', 'done', $3, $4, now(), now())",
        )
        .bind(ws.user_id)
        .bind(ws.account_id)
        .bind(workflow)
        .bind(context)
        .bind(run),
    )?;
    ws.env.insert(
        sqlx::query(
            "INSERT INTO ai_actions (ai_run_id, user_id, account_id, tool, arguments, summary, \
             created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $4, now(), now()) RETURNING id",
        )
        .bind(run)
        .bind(ws.user_id)
        .bind(ws.account_id)
        .bind(tool)
        .bind(arguments),
    )
}

/// A notification from the run that made `change`, with `status`.
fn notification(ws: &Workspace, change: Uuid, status: &str) -> Outcome {
    ws.env.exec(
        sqlx::query(
            "INSERT INTO ai_actions (ai_run_id, user_id, account_id, tool, arguments, summary, \
             status, applied_at, created_at, updated_at) \
             SELECT ai_run_id, user_id, account_id, 'notify_me', '{\"title\": \"Done\"}'::jsonb, \
             'Notify you', $2, CASE $2 WHEN 'applied' THEN now() END, now(), now() \
             FROM ai_actions WHERE id = $1",
        )
        .bind(change)
        .bind(status),
    )?;
    Ok(())
}

/// The member dismisses 5 change sets of Sorter's workflow, whose runs also
/// sent a notification: Self-tuning, on Auto, proposes new instructions
/// that wait for the member. Its model can't be reached here, so the
/// proposal is the rule line. Accepting it saves the instructions and keeps
/// the old ones as a version; Undo puts them back. Another dismissal
/// doesn't propose a second tuning.
fn self_tuning(env: &Env) -> Outcome {
    let (ws, _) = with_model(env)?;
    let tuner = add_agent(&ws, json!({ "name": "Self-tuning", "slug": "self-tuning" }))?;
    // As the agents gallery installs the pack: the agent, then its workflow.
    ws.create(
        "/workflows",
        json!({ "name": "Tune dismissed workflows", "instructions": "Tune.", "level": "auto",
                "agent_id": tuner }),
    )?;
    let sorter = add_agent(&ws, json!({ "name": "Sorter", "instructions": "Sort." }))?;
    let workflow = agent_workflow(&ws, &sorter)?;
    let before: String = env.scalar(
        sqlx::query_scalar("SELECT instructions FROM workflows WHERE id = $1").bind(workflow),
    )?;
    let dismiss = |n: usize| -> Outcome {
        let change = run_change(
            &ws,
            workflow,
            json!({ "unattended": true, "saves": false }),
            "tasks_create",
            json!({ "title": format!("Idea {n}") }),
        )?;
        notification(&ws, change, "applied")?;
        ws.post(&format!("/ai/actions/{change}/reject"), json!({}))?
            .ok()?;
        Ok(())
    };
    let tunings = || -> Result<Vec<Value>, String> {
        env.scalar(
            sqlx::query_scalar(
                "SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'status', status, \
                 'summary', summary, 'arguments', arguments)), '[]'::jsonb) \
                 FROM ai_actions WHERE tool = 'workflows_tune' AND account_id = $1",
            )
            .bind(ws.account_id),
        )
        .map(|all: Value| all.as_array().cloned().unwrap_or_default())
    };
    for n in 0..4 {
        dismiss(n)?;
    }
    let queued: i64 = env.scalar(sqlx::query_scalar(
        "SELECT count(*) FROM queue_jobs WHERE kind = 'SelfTuneJob'",
    ))?;
    if queued != 0 {
        return Err(format!("{queued} tunings queued after 4 dismissed sets"));
    }
    dismiss(4)?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    let tuning = loop {
        if let Some(found) = tunings()?.pop() {
            break found;
        }
        if std::time::Instant::now() > deadline {
            return Err("no tuning was proposed after 5 dismissed sets".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
    };
    let after = format!("{before}\n\nPropose fewer of these; 5 were dismissed: new tasks (5).");
    let expected = json!({
        "status": "proposed",
        "summary": "Sorter, dismissed 5 times in 14 days",
        "arguments": { "id": workflow.to_string(), "instructions": after, "before": before },
    });
    if tuning["status"] != expected["status"]
        || tuning["summary"] != expected["summary"]
        || tuning["arguments"] != expected["arguments"]
    {
        return Err(format!("the tuning is {tuning}, not {expected}"));
    }
    // Waiting already, another dismissal proposes nothing more.
    dismiss(5)?;
    run_job(
        env,
        "SelfTuneJob",
        json!({ "workflow": workflow.to_string() }),
    )?;
    if tunings()?.len() != 1 {
        return Err(format!("tunings: {:?}", tunings()?));
    }

    // No model wrote the rule line, so it can be taken with AI off.
    env.exec(sqlx::query("UPDATE users SET ai_enabled = false WHERE id = $1").bind(ws.user_id))?;
    let id = uuid(tuning["id"].as_str().unwrap_or_default())?;
    let (status, error) = applied(&ws, id)?;
    let instructions = |label: &str, want: &str| -> Outcome {
        let now: String = env.scalar(
            sqlx::query_scalar("SELECT instructions FROM workflows WHERE id = $1").bind(workflow),
        )?;
        if now != want {
            return Err(format!("{label}, the instructions read {now:?}"));
        }
        Ok(())
    };
    if status != "applied" {
        return Err(format!("accepting the tuning: {status} {error:?}"));
    }
    instructions("accepted", &after)?;
    let kept: Option<String> = env.scalar(
        sqlx::query_scalar(
            "SELECT (SELECT settings->>'instructions' FROM workflow_versions \
             WHERE workflow_id = $1 ORDER BY created_at LIMIT 1)",
        )
        .bind(workflow),
    )?;
    if kept.as_deref() != Some(before.as_str()) {
        return Err(format!("the kept version holds {kept:?}"));
    }
    ws.post(&format!("/ai/actions/{id}/undo"), json!({}))?
        .ok()?;
    instructions("undone", &before)
}

/// The member accepts every change of a workflow on Ask: once 5 sets are a
/// day past their Undo, the workflow is offered Auto, in Needs you, once.
/// Dismissed, it isn't offered again for 60 days; accepted, that workflow
/// alone is on Auto since today, and Undo puts it back on Ask. An undone
/// change stops the offer and takes a waiting one away. A workflow that
/// publishes, fetches web pages, or whose changes went to another service,
/// is never offered Auto.
fn auto_offer(env: &Env) -> Outcome {
    let (ws, _) = with_model(env)?;
    // A workflow of one tool step on Ask.
    let workflow_of = |name: &str, tool: &str, arguments: Value| -> Result<Uuid, String> {
        uuid(&ws.create(
            "/workflows",
            json!({ "name": name, "instructions": null, "level": "ask", "tool": tool,
                    "tool_arguments": arguments }),
        )?)
    };
    // A set of one change the member accepts; `old` puts it past its Undo.
    let accept = |workflow: Uuid, title: &str, old: bool| -> Result<Uuid, String> {
        let change = run_change(
            &ws,
            workflow,
            json!({ "unattended": true, "saves": false }),
            "tasks_create",
            json!({ "title": title }),
        )?;
        let (status, error) = applied(&ws, change)?;
        if status != "applied" {
            return Err(format!("accepting {title}: {status} {error:?}"));
        }
        if old {
            env.exec(
                sqlx::query(
                    "UPDATE ai_actions SET applied_at = applied_at - interval '2 days' WHERE id = $1",
                )
                .bind(change),
            )?;
        }
        Ok(change)
    };
    let offers = |workflow: Uuid| -> Result<Vec<Value>, String> {
        env.scalar(
            sqlx::query_scalar(
                "SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'status', status, \
                 'summary', summary, 'arguments', arguments) ORDER BY created_at), '[]'::jsonb) \
                 FROM ai_actions WHERE tool = 'workflows_set_level' \
                 AND arguments->>'workflow' = $1",
            )
            .bind(workflow.to_string()),
        )
        .map(|all: Value| all.as_array().cloned().unwrap_or_default())
    };
    let offer = |workflow: Uuid| {
        // On another day, as each takes a place (`asks.rs`).
        super::asks::age(&ws, 1)?;
        run_job(
            env,
            "AutoOfferJob",
            json!({ "workflow": workflow.to_string() }),
        )
    };
    let waiting = |workflow: Uuid| -> Result<Option<Uuid>, String> {
        Ok(offers(workflow)?
            .iter()
            .find(|o| o["status"] == "proposed")
            .and_then(|o| o["id"].as_str())
            .and_then(|id| Uuid::parse_str(id).ok()))
    };

    // Closer's agent has a second workflow, on assigned tasks, that stays
    // on Ask throughout.
    let agent = add_agent(&ws, json!({ "name": "Closing" }))?;
    let assigned = agent_workflow(&ws, &agent)?;
    let closer = workflow_of("Closer", "tasks_close_out", json!({}))?;
    ws.patch(
        &format!("/workflows/{closer}"),
        json!({ "agent_id": agent }),
    )?
    .ok()?;
    for n in 0..4 {
        let change = accept(closer, &format!("Close {n}"), true)?;
        // One that couldn't be sent leaves the set accepted.
        if n == 0 {
            notification(&ws, change, "failed")?;
        }
    }
    // A run that only sent a notification is not a set.
    let told = run_change(
        &ws,
        closer,
        json!({ "unattended": true, "saves": false }),
        "notify_me",
        json!({ "title": "All closed" }),
    )?;
    env.exec(
        sqlx::query(
            "UPDATE ai_actions SET status = 'applied', applied_at = now() - interval '2 days' \
             WHERE id = $1",
        )
        .bind(told),
    )?;
    offer(closer)?;
    if !offers(closer)?.is_empty() {
        return Err("offered Auto after 4 sets and a notification".into());
    }
    // The fifth can still be undone for a day, so the offer waits for it.
    accept(closer, "Close 4", false)?;
    let later: bool = env.scalar(
        sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM queue_jobs WHERE kind = 'AutoOfferJob' \
             AND args->>'workflow' = $1 AND run_at > (now() AT TIME ZONE 'UTC') + interval '23 hours')",
        )
        .bind(closer.to_string()),
    )?;
    if !later || !offers(closer)?.is_empty() {
        return Err(format!("the fifth set's offer: queued for later {later}"));
    }
    env.exec(
        sqlx::query(
            "UPDATE ai_actions SET applied_at = applied_at - interval '2 days' \
             WHERE account_id = $1 AND arguments->>'title' = 'Close 4'",
        )
        .bind(ws.account_id),
    )?;
    offer(closer)?;
    let found = offers(closer)?;
    let expected = json!([{
        "status": "proposed",
        "summary": "You accepted all of Closer's changes 5 times in 2 weeks. Let it save without asking?",
        "arguments": { "workflow": closer.to_string(), "level": "auto", "before": "ask" },
    }]);
    let shown: Vec<Value> = found
        .iter()
        .map(|o| json!({ "status": o["status"], "summary": o["summary"], "arguments": o["arguments"] }))
        .collect();
    if json!(shown) != expected {
        return Err(format!("the offers are {shown:?}, not {expected}"));
    }
    // It waits in Needs you, under the workflow and its agent.
    let needs = ws.get("/needs")?;
    let listed = needs.body.to_string();
    if !listed.contains("workflows_set_level") || !listed.contains(&agent) {
        return Err(format!(
            "Needs you doesn't list the offer under Closer: {listed}"
        ));
    }
    // One at a time.
    offer(closer)?;
    if offers(closer)?.len() != 1 {
        return Err(format!("offers: {:?}", offers(closer)?));
    }

    // Dismissed, it stays away for 60 days.
    let first = waiting(closer)?.ok_or("no offer waits")?;
    ws.post(&format!("/ai/actions/{first}/reject"), json!({}))?
        .ok()?;
    offer(closer)?;
    if waiting(closer)?.is_some() {
        return Err("offered again right after a dismiss".into());
    }
    env.exec(
        sqlx::query(
            "UPDATE ai_actions SET created_at = created_at - interval '61 days', \
             updated_at = updated_at - interval '61 days' WHERE id = $1",
        )
        .bind(first),
    )?;
    offer(closer)?;
    let second = waiting(closer)?.ok_or("no offer 60 days after the dismiss")?;

    // Accepted: Auto since today, for this workflow only; Undo puts Ask back.
    let (status, error) = applied(&ws, second)?;
    if status != "applied" {
        return Err(format!("accepting the offer: {status} {error:?}"));
    }
    let on = listed_workflow(&ws, closer)?;
    if on["level"] != json!("auto") || !on["auto_since"].is_string() {
        return Err(format!("after the offer was accepted: {on}"));
    }
    if listed_workflow(&ws, assigned)?["level"] != json!("ask") {
        return Err("accepting Closer's offer changed the agent's other workflow".into());
    }
    // Its first run on Auto that saves tells the member, once.
    ws.patch(
        "/me",
        json!({ "preferences": { "timezone": "UTC", "work_start": "00:00", "work_end": "00:00",
            "work_days": ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] } }),
    )?
    .ok()?;
    let today = chrono::Utc::now().date_naive();
    ws.create(
        "/tasks",
        json!({ "title": "Book trains", "due_on": (today - chrono::Days::new(3)).to_string() }),
    )?;
    env.exec(
        sqlx::query(
            "UPDATE changes SET created_at = created_at - interval '10 minutes' WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    env.exec(
        sqlx::query(
            "INSERT INTO member_presence (account_id, user_id, last_seen_at) \
             VALUES ($1, $2, now() - interval '3 hours')",
        )
        .bind(ws.account_id)
        .bind(ws.user_id),
    )?;
    let notices = || -> Result<Value, String> {
        env.scalar(
            sqlx::query_scalar(
                "SELECT COALESCE(jsonb_agg(jsonb_build_object('title', title, 'data', data)), '[]') \
                 FROM notifications WHERE account_id = $1 AND kind = 'workflow_auto'",
            )
            .bind(ws.account_id),
        )
    };
    for _ in 0..2 {
        let before: i64 = env.scalar(
            sqlx::query_scalar("SELECT count(*) FROM ai_runs WHERE workflow_id = $1").bind(closer),
        )?;
        ws.post(&format!("/workflows/{closer}/run"), json!({}))?
            .status(201)?;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        loop {
            let ended: i64 = env.scalar(
                sqlx::query_scalar(
                    "SELECT count(*) FROM ai_runs WHERE workflow_id = $1 AND status <> 'running'",
                )
                .bind(closer),
            )?;
            if ended > before {
                break;
            }
            if std::time::Instant::now() > deadline {
                return Err("Closer's run on Auto did not end".into());
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        let told = notices()?;
        let told = told.as_array().cloned().unwrap_or_default();
        if told.len() != 1 || told[0]["data"]["workflow_id"] != json!(closer.to_string()) {
            return Err(format!("the first run on Auto told: {told:?}"));
        }
    }
    ws.post(&format!("/ai/actions/{second}/undo"), json!({}))?
        .ok()?;
    let off = listed_workflow(&ws, closer)?;
    if off["level"] != json!("ask") || !off["auto_since"].is_null() {
        return Err(format!("after the offer was undone: {off}"));
    }

    // An undone change takes the waiting offer away and stops another. This
    // workflow has no agent.
    let keeper = workflow_of("Keeper", "tasks_find_stuck", json!({}))?;
    for n in 0..5 {
        accept(keeper, &format!("Keep {n}"), true)?;
    }
    offer(keeper)?;
    waiting(keeper)?.ok_or("Keeper wasn't offered Auto")?;
    let undone = accept(keeper, "Keep 5", false)?;
    ws.post(&format!("/ai/actions/{undone}/undo"), json!({}))?
        .ok()?;
    offer(keeper)?;
    if waiting(keeper)?.is_some() {
        return Err("an offer waits after a change was undone".into());
    }

    // Publishing, fetching, or a change sent to another service, keeps a
    // workflow on Ask.
    let post = ws.create("/pages", json!({ "title": "Launch post" }))?;
    let publisher = workflow_of("Publisher", "notes_publish", json!({ "id": post }))?;
    let mailer = workflow_of("Mailer", "tasks_draft_follow_ups", json!({}))?;
    let fetcher = workflow_of("Fetcher", "tasks_find_stuck", json!({}))?;
    env.exec(sqlx::query("UPDATE workflows SET fetches = true WHERE id = $1").bind(fetcher))?;
    for n in 0..5 {
        accept(publisher, &format!("Publish {n}"), true)?;
        accept(mailer, &format!("Mail {n}"), true)?;
        accept(fetcher, &format!("Fetch {n}"), true)?;
    }
    env.exec(
        sqlx::query(
            "UPDATE ai_actions SET tool = '0b6f0c55-0000-4000-8000-000000000000__send_email' \
             WHERE account_id = $1 AND arguments->>'title' = 'Mail 0'",
        )
        .bind(ws.account_id),
    )?;
    for (name, workflow) in [
        ("Publisher", publisher),
        ("Mailer", mailer),
        ("Fetcher", fetcher),
    ] {
        offer(workflow)?;
        if !offers(workflow)?.is_empty() {
            return Err(format!("{name} reaches others and was offered Auto"));
        }
    }
    Ok(())
}

/// Until dropped, every AI run job the queue gets starts an hour later, so
/// a run stays queued however fast the worker is.
struct HeldRuns<'a>(&'a Env);

impl Drop for HeldRuns<'_> {
    fn drop(&mut self) {
        let _ = self.0.exec(sqlx::query(
            "DROP TRIGGER IF EXISTS contract_hold_runs ON queue_jobs",
        ));
    }
}

fn hold_runs(env: &Env) -> Result<HeldRuns<'_>, String> {
    env.exec(sqlx::query(
        "CREATE OR REPLACE FUNCTION contract_hold_runs() RETURNS trigger AS $$ BEGIN \
         IF NEW.kind = 'Ai::RunJob' THEN NEW.run_at := NEW.run_at + interval '1 hour'; END IF; \
         RETURN NEW; END $$ LANGUAGE plpgsql",
    ))?;
    env.exec(sqlx::query(
        "DROP TRIGGER IF EXISTS contract_hold_runs ON queue_jobs",
    ))?;
    env.exec(sqlx::query(
        "CREATE TRIGGER contract_hold_runs BEFORE INSERT ON queue_jobs \
         FOR EACH ROW EXECUTE FUNCTION contract_hold_runs()",
    ))?;
    Ok(HeldRuns(env))
}

/// A change's status and error once the member applied it.
pub(super) fn applied(ws: &Workspace, change: Uuid) -> Result<(String, Option<String>), String> {
    let answer = ws.post(&format!("/ai/actions/{change}/apply"), json!({}))?;
    let row: Value = ws.env.scalar(
        sqlx::query_scalar(
            "SELECT jsonb_build_object('status', status, 'error', error) FROM ai_actions WHERE id = $1",
        )
        .bind(change),
    )?;
    if row["status"] == json!("proposed") {
        answer.ok()?;
    }
    Ok((
        row["status"].as_str().unwrap_or_default().to_string(),
        row["error"].as_str().map(str::to_string),
    ))
}

/// One agent hands a task to another: the task is assigned to it, a plan
/// note in System/Handoffs holds the plan, and the other agent's workflow
/// starts at once with the handoff in its context and prompt. A chain stops
/// after two handoffs and never goes back to an agent in it; an agent's run
/// can't assign another agent with `tasks_update`; Undo gives the task back
/// and cancels the run while it waits. A handoff from a run that read outside
/// text starts one marked the same, with the plan quoted.
fn handoffs(env: &Env) -> Outcome {
    let (ws, _) = with_model(env)?;
    let researcher = add_agent(
        &ws,
        json!({ "name": "Researcher", "instructions": "Find." }),
    )?;
    let writer = add_agent(&ws, json!({ "name": "Writer", "instructions": "Write." }))?;
    let editor = add_agent(&ws, json!({ "name": "Editor", "instructions": "Edit." }))?;
    let fourth = add_agent(&ws, json!({ "name": "Fourth", "instructions": "More." }))?;
    let (from, to, third) = (
        agent_workflow(&ws, &researcher)?,
        agent_workflow(&ws, &writer)?,
        agent_workflow(&ws, &editor)?,
    );
    let task = ws.create("/tasks", json!({ "title": "Draft venue email" }))?;
    let unattended = json!({ "unattended": true, "saves": false });
    let service = Uuid::new_v4().to_string();
    let handed = run_change(
        &ws,
        from,
        json!({ "unattended": true, "saves": false,
            "untrusted_read": true, "untrusted_from": [service] }),
        "tasks_hand_off",
        json!({ "id": task, "agent": "writer", "plan": "Venue picked: Hall B." }),
    )?;
    // The queue would otherwise start Writer's run before the Undo below.
    let held = hold_runs(env)?;
    let (status, error) = applied(&ws, handed)?;
    if status != "applied" {
        return Err(format!("the handoff is {status}: {error:?}"));
    }
    let assignee: Option<Uuid> = env.scalar(
        sqlx::query_scalar("SELECT assignee_id FROM tasks WHERE id = $1").bind(uuid(&task)?),
    )?;
    if assignee != Some(uuid(&writer)?) {
        return Err(format!("the task is assigned to {assignee:?}, not Writer"));
    }
    let started: Value = env.scalar(
        sqlx::query_scalar(
            "SELECT jsonb_build_object('id', id, 'context', context, 'prompt', prompt) \
             FROM ai_runs WHERE workflow_id = $1 ORDER BY created_at DESC LIMIT 1",
        )
        .bind(to),
    )?;
    let run = uuid(started["id"].as_str().unwrap_or_default())?;
    let prompt = started["prompt"].as_str().unwrap_or_default();
    let handoff = &started["context"]["handoff"];
    if handoff["depth"] != json!(1) || handoff["from"] != json!("Researcher") {
        return Err(format!("Writer's run holds the handoff {handoff}"));
    }
    if !prompt.contains("Researcher handed you the task \"Draft venue email\"")
        || !prompt.contains("Venue picked: Hall B.")
    {
        return Err(format!("Writer's prompt: {prompt}"));
    }
    let context = &started["context"];
    if context["untrusted_read"] != json!(true)
        || context["untrusted_from"] != json!([service, "other"])
        || !prompt.contains("<outside_text source=\"the handoff's plan note\">")
    {
        return Err(format!(
            "Researcher read outside text, and Writer's run started as {started}"
        ));
    }
    let plan: String = env.scalar(
        sqlx::query_scalar(
            "SELECT p.body FROM pages p JOIN pages f ON f.id = p.parent_id \
             WHERE f.title = 'Handoffs' AND p.account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    if plan != "## Researcher to Writer\n\nVenue picked: Hall B." {
        return Err(format!("the plan note holds {plan:?}"));
    }
    // Working now names who handed the work on.
    let working = ws.get("/working")?;
    let row = working.body["items"]
        .as_array()
        .and_then(|items| items.iter().find(|i| i["id"] == json!(run.to_string())))
        .ok_or_else(|| format!("Working now lists no handed-on run: {}", working.body))?;
    if row["handed_by"]["name"] != json!("Researcher") || row["target"]["id"] != json!(task) {
        return Err(format!("the Working now row: {row}"));
    }
    // Undo gives the task back and cancels the run, which has not begun.
    ws.post(&format!("/ai/actions/{handed}/undo"), json!({}))?
        .ok()?;
    let assignee: Option<Uuid> = env.scalar(
        sqlx::query_scalar("SELECT assignee_id FROM tasks WHERE id = $1").bind(uuid(&task)?),
    )?;
    let run_status: String =
        env.scalar(sqlx::query_scalar("SELECT status FROM ai_runs WHERE id = $1").bind(run))?;
    if assignee == Some(uuid(&writer)?) || run_status != "cancelled" {
        return Err(format!(
            "after Undo the task is {assignee:?}'s and the run is {run_status}"
        ));
    }
    // A task that a service wrote marks the run as well.
    let synced = ws.create("/tasks", json!({ "title": "Answer the venue" }))?;
    let connection = Uuid::new_v4();
    env.exec(
        sqlx::query("UPDATE tasks SET outside_from = $2 WHERE id = $1")
            .bind(uuid(&synced)?)
            .bind(connection),
    )?;
    let handed = run_change(
        &ws,
        from,
        unattended.clone(),
        "tasks_hand_off",
        json!({ "id": synced, "agent": "writer", "plan": "Say yes." }),
    )?;
    applied(&ws, handed)?;
    let context: Value = env.scalar(
        sqlx::query_scalar(
            "SELECT context FROM ai_runs WHERE workflow_id = $1 ORDER BY created_at DESC LIMIT 1",
        )
        .bind(to),
    )?;
    ws.post(&format!("/ai/actions/{handed}/undo"), json!({}))?
        .ok()?;
    drop(held);
    if context["untrusted_from"] != json!([connection.to_string()]) {
        return Err(format!("the synced task started a run with {context}"));
    }

    // Writer's run, started by Researcher, may not hand back to Researcher.
    let chain = |depth: i64, agents: &[&str]| -> Result<Value, String> {
        let chain: Vec<&str> = agents.to_vec();
        Ok(json!({ "unattended": true, "saves": false, "handoff": {
            "task": task, "depth": depth, "from": "Researcher", "chain": chain, "plan_id": null,
        } }))
    };
    let back = run_change(
        &ws,
        to,
        chain(1, &[&researcher, &writer])?,
        "tasks_hand_off",
        json!({ "id": task, "agent": researcher, "plan": "Back to you." }),
    )?;
    match applied(&ws, back)? {
        (status, Some(error)) if status == "failed" && error.contains("already had this work") => {}
        other => return Err(format!("handing back to Researcher: {other:?}")),
    }
    // A third handoff in a row is refused.
    let deep = run_change(
        &ws,
        third,
        chain(2, &[&researcher, &writer, &editor])?,
        "tasks_hand_off",
        json!({ "id": task, "agent": "Fourth", "plan": "Your turn." }),
    )?;
    match applied(&ws, deep)? {
        (status, Some(error)) if status == "failed" && error.contains("handed on twice") => {}
        other => return Err(format!("a third handoff: {other:?}")),
    }
    // An agent's run can't assign another agent the plain way.
    let plain = run_change(
        &ws,
        from,
        unattended,
        "tasks_update",
        json!({ "id": task, "assignee": fourth }),
    )?;
    match applied(&ws, plain)? {
        (status, Some(error)) if status == "failed" && error.contains("tasks_hand_off") => Ok(()),
        other => Err(format!("tasks_update assigning another agent: {other:?}")),
    }
}

/// The member asks an agent to edit a note they have open. Each change is held
/// for the app, which accepts it or has it wait beside its paragraph; undoing
/// one takes back its own line only, after the member wrote more, and not one
/// they wrote in. Without the note open the server saves the change itself.
/// Every byte the agent did not change stays.
fn edit_note(env: &Env) -> Outcome {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    const BODY: &str = "---\r\ntags: sale\r\n---\r\nWe can get in from 8:30.\r\n\r\n| a  |b|\r\n|--|:-:|\r\n| 1 | 2|\r\n\r\n*  Theo has the cash box.\r\n\r\nEverything needs a label.  \r\n\r\nMaya is asking her class.\r\n";
    let ws = env.workspace()?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    let note = ws.create(
        "/pages",
        json!({ "title": "Library bake sale", "body": BODY }),
    )?;
    let other = ws.create("/pages", json!({ "title": "Other", "body": "Mine." }))?;
    let stop = Arc::new(AtomicBool::new(false));
    let port = super::ai::free_port()?;
    let requests = Arc::new(Mutex::new(Vec::new()));
    let (page, elsewhere) = (note.clone(), other.clone());
    let listener = super::ai::listen_raw(port, requests.clone(), stop.clone(), move |_, n| {
        let line = |id: &str, line: &str, text: &str| {
            (
                "notes_replace_line",
                json!({ "id": id, "line": line, "text": text }),
            )
        };
        let calls = match n {
            0 => vec![
                line(&page, "We can get in from 8:30.", "The hall opens at 8:30."),
                line(
                    &page,
                    "*  Theo has the cash box.",
                    "*  Theo brings the cash box.",
                ),
                line(&page, "Everything needs a label.  ", "Label everything."),
                line(&page, "Not in the note", "x"),
                // The member wrote on in this one before the agent came to it.
                line(&page, "Maya is asking", "Maya asks"),
                line(&elsewhere, "Mine.", "Yours."),
            ],
            2 => vec![(
                "notes_insert_after",
                json!({ "id": page, "after": "Everything needs a label.  ", "text": "Bring labels." }),
            )],
            _ => vec![],
        };
        let calls: Vec<Value> = calls.iter().enumerate().map(|(i, (name, args))| {
            json!({ "id": format!("call_{n}_{i}"), "type": "function", "function": { "name": name, "arguments": args.to_string() } })
        }).collect();
        let message = match calls.is_empty() {
            true => json!({ "role": "assistant", "content": "Done." }),
            false => json!({ "role": "assistant", "content": null, "tool_calls": calls }),
        };
        let body =
            json!({ "choices": [{ "index": 0, "finish_reason": "stop", "message": message }] })
                .to_string();
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    })?;
    let result = (|| {
        ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{port}/v1"), "model": "llama3" }),
        )?;
        let writer = add_agent(&ws, json!({ "name": "Writer", "instructions": "Write." }))?;
        let asks = format!("/agents/{writer}/asks");
        let marks = format!("/records/page/{note}/marks");
        let viewing = format!("/records/page/{note}/viewing");
        let body = |id: &str| -> Result<String, String> {
            env.scalar(sqlx::query_scalar("SELECT body FROM pages WHERE id = $1").bind(uuid(id)?))
        };
        let is = |id: &str, want: &str| match body(id)? {
            now if now == want => Ok(()),
            now => Err(format!("the note reads {now:?}, not {want:?}")),
        };
        let start = || -> Result<(), String> {
            let started = ws.post(
                &asks,
                json!({ "page_id": note, "edit": true, "ask": "Clearer" }),
            )?;
            started.status(201)?;
            let run = started.body["run_id"].as_str().unwrap_or_default();
            super::ai::finished(&ws, run)?.same("/status", json!("done"))
        };
        ws.post(&asks, json!({ "page_id": note, "edit": true }))?
            .status(422)?;

        ws.put(&viewing, json!({ "focused": true }))?.status(204)?;
        start()?;
        is(&note, BODY)?;
        is(&other, "Mine.")?;
        run_job(env, "AgentPendingJob", json!({}))?;
        is(&note, BODY)?;
        let shown = ws.get(&marks)?;
        shown.same("/marks/0/arguments/line", json!("Maya is asking"))?;
        shown.same("/marks/1", Value::Null)?;
        shown.same("/edit/name", json!("Writer"))?;
        shown.same("/edit/status", json!("done"))?;
        let held: Vec<String> = (0..3)
            .map(|i| {
                shown.body["edit"]["held"][i]["id"]
                    .as_str()
                    .unwrap_or_default()
                    .to_string()
            })
            .collect();
        shown.same("/edit/held/3", Value::Null)?;

        // Two go into the note and the third waits for the member.
        ws.post(
            "/ai/actions/batch",
            json!({ "ids": held[..2], "decision": "accept" }),
        )?
        .ok()?;
        ws.post(&format!("/ai/actions/{}/wait", held[2]), json!({}))?
            .status(204)?;
        let edited = BODY
            .replace("We can get in from", "The hall opens at")
            .replace("Theo has", "Theo brings");
        is(&note, &edited)?;
        let shown = ws.get(&marks)?;
        shown.same("/edit/held", json!([]))?;
        shown.same("/edit/made/0/id", json!(held[1]))?;
        shown.same("/edit/made/1/id", json!(held[0]))?;
        shown.same("/edit/made/2", Value::Null)?;
        shown.same("/marks/0/kind", json!("suggestion"))?;

        // One that went in as the member began to write there goes back to waiting.
        let back = format!("/ai/actions/{}/wait", held[1]);
        ws.post(&back, json!({}))?.status(204)?;
        is(&note, &edited.replace("Theo brings", "Theo has"))?;
        ws.post(
            "/ai/actions/batch",
            json!({ "ids": [held[1]], "decision": "accept" }),
        )?
        .same("/results/0/status", json!(200))?;
        is(&note, &edited)?;

        // The member writes on, in one of the two lines as well.
        let written = edited.replace("the cash box.", "the cash box and coins.");
        ws.patch(
            &format!("/pages/{note}"),
            json!({ "body": format!("{written}More.\r\n") }),
        )?
        .ok()?;
        let undone = ws.post(
            "/ai/actions/batch",
            json!({ "ids": held[..2], "decision": "undo", "together": true }),
        )?;
        undone.same("/results/0/status", json!(200))?;
        undone.same("/results/1/status", json!(409))?;
        let left = written.replace("The hall opens at", "We can get in from");
        is(&note, &format!("{left}More.\r\n"))?;

        // Stop leaves out what was held.
        env.exec(
            sqlx::query(
                "UPDATE ai_actions SET agent_pending = now() WHERE id = $1 AND status = 'proposed'",
            )
            .bind(uuid(&held[2])?),
        )?;
        env.exec(
            sqlx::query("UPDATE ai_runs SET status = 'running' WHERE id = (SELECT ai_run_id FROM ai_actions WHERE id = $1)")
                .bind(uuid(&held[2])?),
        )?;
        let run = ws.get(&marks)?.body["edit"]["run_id"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        ws.post(&format!("/working/{run}/stop"), json!({}))?.ok()?;
        run_job(env, "AgentPendingJob", json!({}))?;
        let shown = ws.get(&marks)?;
        shown.same("/edit/status", json!("cancelled"))?;
        shown.same("/edit/held", json!([]))?;

        // However it was stopped, nothing goes in once the note is closed.
        env.exec(
            sqlx::query(
                "UPDATE ai_actions SET status = 'proposed', agent_pending = now() WHERE id = $1",
            )
            .bind(uuid(&held[2])?),
        )?;
        ws.delete(&viewing)?.status(204)?;
        is(&note, &format!("{left}More.\r\n"))?;

        // With the note closed there is nobody to decide.
        ws.delete(&viewing)?.status(204)?;
        start()?;
        let added = left.replace("label.  \r\n", "label.  \r\n\nBring labels.\n");
        is(&note, &format!("{added}More.\r\n"))
    })();
    stop.store(true, Ordering::Relaxed);
    listener.join().ok();
    result
}

/// The member selects lines of a note and asks an Auto agent about them.
/// The run reads the note's own lines, and its edit and its new text wait
/// beside the selection, never in Needs you and never saved at once; the
/// new text goes below the list when accepted. With AI off the ask is
/// refused, and where notes are end-to-end encrypted it is refused before
/// any run starts.
fn ask_in_place(env: &Env) -> Outcome {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    let ws = env.workspace()?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    let body = "# Venue\n\nWe need a **hall** for 60.\n\n- Hall B: free";
    let note = ws.create("/pages", json!({ "title": "Trip", "body": body }))?;
    let stop = Arc::new(AtomicBool::new(false));
    let requests = Arc::new(Mutex::new(Vec::new()));
    let port = super::ai::free_port()?;
    let page = note.clone();
    let listener = super::ai::listen_raw(port, requests.clone(), stop.clone(), move |_, n| {
        let call = |name: &str, arguments: Value| {
            json!({ "choices": [{ "index": 0, "finish_reason": "tool_calls", "message": { "role": "assistant", "content": null,
                "tool_calls": [{ "id": format!("call_{name}"), "type": "function", "function": { "name": name, "arguments": arguments.to_string() } }] } }] })
            .to_string()
        };
        let body = match n {
            0 => call("notes_replace_line", json!({ "id": page, "line": "We need a **hall** for 60.", "text": "We need a hall for 60 people." })),
            2 => call("notes_insert_after", json!({ "id": page, "after": "- Hall B: free", "text": "Ask about parking." })),
            _ => r#"{"choices":[{"index":0,"finish_reason":"stop","message":{"role":"assistant","content":"Done."}}]}"#.into(),
        };
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    })?;
    let result = (|| {
        ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{port}/v1"), "model": "llama3" }),
        )?;
        let writer = add_agent(&ws, json!({ "name": "Writer", "instructions": "Write." }))?;
        let writing = agent_workflow(&ws, &writer)?;
        ws.patch(&format!("/workflows/{writing}"), json!({ "level": "auto" }))?
            .ok()?;
        let listed = ws.get(&format!("/agents/{writer}"))?;
        listed.same("/askable", json!(true))?;
        // The Reviewer and Self-tuning have instructions workflows, as their
        // packs install them, but the server runs those itself.
        for (name, slug) in [("Reviewer", "reviewer"), ("Self-tuning", "self-tuning")] {
            let agent = add_agent(&ws, json!({ "name": name, "slug": slug }))?;
            ws.create(
                "/workflows",
                json!({ "name": name, "instructions": "Look.", "agent_id": agent }),
            )?;
            ws.get(&format!("/agents/{agent}"))?
                .same("/askable", json!(false))?;
            ws.post(
                &format!("/agents/{agent}/asks"),
                json!({ "page_id": note, "block_from": 1, "block_to": 1 }),
            )?
            .status(404)?;
        }
        let asks = format!("/agents/{writer}/asks");
        let marks = format!("/records/page/{note}/marks");

        // An edit: the paragraph, block 1.
        let asked = ws.post(
            &asks,
            json!({ "page_id": note, "block_from": 1, "block_to": 1, "ask": "Plainer" }),
        )?;
        asked.status(201)?;
        let run = asked.body["run_id"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        super::ai::finished(&ws, &run)?.same("/status", json!("done"))?;
        let first = requests
            .lock()
            .unwrap()
            .first()
            .map(|r| r.body.clone())
            .unwrap_or_default();
        if !first.contains("<selection>\\nWe need a **hall** for 60.\\n</selection>")
            || !first.contains("Plainer")
        {
            return Err(format!("the run's prompt: {first}"));
        }
        let shown = ws.get(&marks)?;
        shown.same("/marks/0/tool", json!("notes_replace_line"))?;
        shown.same("/marks/0/kind", json!("suggestion"))?;
        let needs = ws.get("/needs")?;
        needs.same("/count", json!(0))?;
        let kept: String = env.scalar(
            sqlx::query_scalar("SELECT body FROM pages WHERE id = $1").bind(uuid(&note)?),
        )?;
        if kept != body {
            return Err(format!("an Auto agent's ask saved at once: {kept:?}"));
        }

        // New text: the list, block 2, with no words after the pick.
        let asked = ws.post(
            &asks,
            json!({ "page_id": note, "block_from": 2, "block_to": 2 }),
        )?;
        asked.status(201)?;
        let run = asked.body["run_id"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        super::ai::finished(&ws, &run)?.same("/status", json!("done"))?;
        let shown = ws.get(&marks)?;
        let insert = shown.body["marks"]
            .as_array()
            .and_then(|m| m.iter().find(|m| m["tool"] == json!("notes_insert_after")))
            .and_then(|m| m["id"].as_str())
            .ok_or_else(|| format!("no insert mark: {}", shown.body))?
            .to_string();
        ws.post(&format!("/ai/actions/{insert}/apply"), json!({}))?
            .ok()?;
        let after: String = env.scalar(
            sqlx::query_scalar("SELECT body FROM pages WHERE id = $1").bind(uuid(&note)?),
        )?;
        if after != format!("{body}\n\nAsk about parking.") {
            return Err(format!("after Insert below the note reads {after:?}"));
        }

        // AI off.
        env.exec(
            sqlx::query("UPDATE users SET ai_enabled = false WHERE id = $1").bind(ws.user_id),
        )?;
        ws.post(
            &asks,
            json!({ "page_id": note, "block_from": 1, "block_to": 1 }),
        )?
        .status(403)?;
        env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;

        // Sealed notes: refused, and no run is made.
        super::keys::install(env, ws.account_id, json!({ "pages": 1 }))?;
        let runs = || -> Result<i64, String> {
            env.scalar(
                sqlx::query_scalar("SELECT count(*) FROM ai_runs WHERE account_id = $1")
                    .bind(ws.account_id),
            )
        };
        let before = runs()?;
        ws.post(
            &asks,
            json!({ "page_id": note, "block_from": 1, "block_to": 1 }),
        )?
        .status(409)?;
        if runs()? != before {
            return Err("an ask on sealed notes made a run".into());
        }
        Ok(())
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    result
}

/// The app runs an ask on an encrypted note itself. The server is told
/// neither the member's words nor the lines, refuses a change that isn't
/// sealed, and keeps nothing the model said.
fn ask_on_a_sealed_note(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "base_url": "http://127.0.0.1:1/v1", "model": "llama3" }),
    )?;
    let writer = add_agent(&ws, json!({ "name": "Writer", "instructions": "Write." }))?;
    let asks = format!("/agents/{writer}/asks/device");
    let plain = ws.create("/pages", json!({ "title": "Trip", "body": "One" }))?;
    ws.post(
        &asks,
        json!({ "page_id": plain, "block_from": 0, "block_to": 0 }),
    )?
    .status(409)?;
    super::keys::encrypt_pages(env, &ws)?;
    let page = Uuid::new_v4().to_string();
    ws.post(
        "/pages",
        json!({ "id": page, "ciphertext": super::keys::blob()?, "key_version": 1 }),
    )?
    .status(201)?;

    const SECRET: &str = "Marmalade";
    let ask = json!({ "page_id": page, "block_from": 0, "block_to": 1 });
    let mut said = ask.clone();
    said["ask"] = json!(SECRET);
    ws.post(&asks, said)?.status(422)?;
    let offer = ws.post(&asks, ask.clone())?;
    offer.status(201)?;
    let names: Vec<Value> = offer.body["tools"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|t| t["name"].clone())
        .collect();
    if names != [json!("notes_replace_line"), json!("notes_insert_after")] {
        return Err(format!("the app was offered {names:?}"));
    }
    ws.post(&asks, ask)?.status(409)?;
    let run = offer.body["run_id"]
        .as_str()
        .unwrap_or_default()
        .to_string();

    let call = json!({ "id": "1", "name": "notes_replace_line",
        "arguments": { "id": page, "line": SECRET, "text": SECRET } });
    ws.post(
        &format!("/ai/runs/{run}/tool_calls"),
        json!({ "calls": [call] }),
    )?
    .status(422)?;
    let changes = format!("/ai/runs/{run}/asked_changes");
    let change = || -> Result<Value, String> {
        Ok(json!({ "tool": "notes_insert_after",
            "sealed": { "id": Uuid::new_v4(), "ciphertext": super::keys::blob()?, "key_version": 1 } }))
    };
    let (mut said, mut open) = (change()?, change()?);
    said["arguments"] = json!({ "text": SECRET });
    open["sealed"]["ciphertext"] = json!(SECRET);
    for wrong in [said, open] {
        ws.post(&changes, wrong)?.status(422)?;
    }
    ws.post(&changes, change()?)?.status(201)?;
    ws.post(
        &format!("/ai/runs/{run}/finish"),
        json!({ "reply": SECRET, "failed": false, "error": null }),
    )?
    .same("/reply", json!("Finished without a summary."))?;
    ws.post(&changes, change()?)?
        .same("/code", json!("ended"))?;

    let marks = ws.get(&format!("/records/page/{page}/marks"))?;
    marks.same("/marks/0/kind", json!("suggestion"))?;
    marks.same("/marks/0/arguments", json!({ "id": page }))?;
    ws.get("/needs")?.same("/count", json!(0))?;
    let kept: bool = env.scalar(
        sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM ai_runs r LEFT JOIN ai_actions a ON a.ai_run_id = r.id \
             WHERE r.account_id = $1 AND (r::text || coalesce(a::text, '')) LIKE '%' || $2 || '%')",
        )
        .bind(ws.account_id)
        .bind(SECRET),
    )?;
    if kept {
        return Err("text sent in the open was kept".into());
    }
    Ok(())
}

/// A run of `workflow` as the server starts one unattended, with one
/// proposed task, and answers the change's id.
fn agent_change(ws: &Workspace, workflow: Uuid, saves: bool, title: &str) -> Result<Uuid, String> {
    // A run starts its own conversation.
    let run = Uuid::new_v4();
    ws.env.exec(
        sqlx::query(
            "INSERT INTO ai_runs (id, user_id, account_id, conversation_id, prompt, reply, status, \
             workflow_id, context, created_at, updated_at) \
             VALUES ($5, $1, $2, $5, 'Sort', 'OK', 'done', $3, $4, now(), now())",
        )
        .bind(ws.user_id)
        .bind(ws.account_id)
        .bind(workflow)
        .bind(json!({ "unattended": true, "saves": saves }))
        .bind(run),
    )?;
    ws.env.insert(
        sqlx::query(
            "INSERT INTO ai_actions (ai_run_id, user_id, account_id, tool, arguments, summary, \
             created_at, updated_at) VALUES ($1, $2, $3, 'tasks_create', $4, $5, now(), now()) RETURNING id",
        )
        .bind(run)
        .bind(ws.user_id)
        .bind(ws.account_id)
        .bind(json!({ "title": title }))
        .bind(format!("Create task {title}")),
    )
}

/// `GET /workflows/runs` answers the member's own runs with their workflow,
/// newest first and without tries, and each of its filters.
fn runs_of_every_workflow(env: &Env) -> Outcome {
    let (ws, _) = with_model(env)?;
    let add = |name: &str| {
        ws.create(
            "/workflows",
            json!({ "name": name, "instructions": "Work." }),
        )
    };
    let tidy = add("Tidy notes")?;
    let brief = add("Daily brief")?;
    let change = |workflow: &str, context: Value| {
        run_change(
            &ws,
            uuid(workflow)?,
            context,
            "tasks_create",
            json!({ "title": "Call Ana" }),
        )
    };
    let skipped = change(&tidy, json!({ "unattended": true }))?;
    ws.post(&format!("/ai/actions/{skipped}/reject"), json!({}))?
        .ok()?;
    change(&brief, json!({ "unattended": true }))?;
    change(&tidy, json!({ "unattended": true, "replay": {} }))?;

    let all = ws.get("/workflows/runs")?;
    if all.pluck("", "workflow")
        != [
            json!({ "id": brief, "name": "Daily brief" }),
            json!({ "id": tidy, "name": "Tidy notes" }),
        ]
    {
        return Err(format!("newest first, without the try: {}", all.body));
    }
    all.same("/0/actions/0/status", json!("proposed"))?;
    let newest = all
        .at("/0/id")
        .as_str()
        .ok_or("a run has no id")?
        .to_string();
    for (query, names) in [
        (format!("before={newest}"), vec!["Tidy notes"]),
        (format!("workflow={tidy}"), vec!["Tidy notes"]),
        ("q=BRIEF".into(), vec!["Daily brief"]),
        ("result=review".into(), vec!["Daily brief"]),
        ("result=failed".into(), vec![]),
        ("days=1".into(), vec!["Daily brief", "Tidy notes"]),
    ] {
        let found = ws.get(&format!("/workflows/runs?{query}"))?;
        let got: Vec<Value> = found
            .pluck("", "workflow")
            .iter()
            .map(|w| w["name"].clone())
            .collect();
        if json!(got) != json!(names) {
            return Err(format!("{query}: {got:?} instead of {names:?}"));
        }
    }
    ws.get("/workflows/runs?result=lost")?.status(422)?;

    // A run that ended well is under "failed" too when a change of it failed.
    env.exec(sqlx::query("UPDATE ai_actions SET status = 'failed' WHERE id = $1").bind(skipped))?;
    env.exec(
        sqlx::query(
            "UPDATE ai_runs SET question = '{\"text\": \"Which one?\"}' \
             WHERE id = (SELECT ai_run_id FROM ai_actions WHERE id = $1)",
        )
        .bind(skipped),
    )?;
    let failed = ws.get("/workflows/runs?result=failed")?;
    if failed.pluck("", "workflow") != [json!({ "id": tidy, "name": "Tidy notes" })] {
        return Err(format!("the run with a failed change: {}", failed.body));
    }
    failed.same("/0/asks", json!(true))?;
    ws.get(&format!("/workflows/{brief}/runs"))?
        .same("/0/asks", json!(false))?;
    ws.get(&format!("/workflows/{tidy}/runs"))?
        .same("/0/asks", json!(true))?;

    let (_, lee, _, lee_token) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee.ok_or("Lee has no user")?, 0)?;
    env.call(
        "GET",
        "/workflows/runs",
        Some(&lee_token),
        Some(&ws.account()),
        Body::Json(&json!({})),
    )?
    .same("", json!([]))
}

/// Each workflow has its own level. One on Suggest, with no agent, keeps
/// its changes out of Needs you and sends no notification, and still marks
/// the note it would edit. An agent's workflow on Ask waits there beside
/// the same agent's one on Suggest. Undoing a change saved on Auto moves
/// only the workflow that made it to Ask. Off keeps the level to resume.
fn workflow_levels(env: &Env) -> Outcome {
    use super::reviewer::{reviews, run};

    let (ws, _) = with_model(env)?;
    let note = ws.create(
        "/pages",
        json!({ "title": "Trip", "body": "# Venue\n\nWe need a hall." }),
    )?;
    let set = |workflow: &str, level: &str| {
        ws.patch(&format!("/workflows/{workflow}"), json!({ "level": level }))?
            .same("/level", json!(level))
    };
    let task = |title: &str| json!([{ "id": "a", "name": "tasks_create", "arguments": { "title": title } }]);

    let plain = ws.create(
        "/workflows",
        json!({ "name": "Tidy", "instructions": "Tidy up.", "runs_on": "device", "level": "suggest" }),
    )?;
    run(
        &ws,
        &plain,
        json!([
            { "id": "a", "name": "tasks_create", "arguments": { "title": "Call Ana" } },
            { "id": "b", "name": "notes_replace_line", "arguments":
                { "id": note, "line": "We need a hall.", "text": "We need a hall for 60." } },
        ]),
        || Ok(()),
    )?;
    ws.get("/needs")?.same("/count", json!(0))?;
    if reviews(env, &ws)? != 0 {
        return Err("a workflow on Suggest notified the member".into());
    }
    let marks = ws.get(&format!("/records/page/{note}/marks"))?;
    marks.same("/marks/0/tool", json!("notes_replace_line"))?;
    let actions = ws.get("/ai/actions?status=proposed")?;
    actions.same("/0/suggest_only", json!(true))?;

    let scout = add_agent(&ws, json!({ "name": "Scout" }))?;
    let suggests = agent_workflow(&ws, &scout)?.to_string();
    let asks = ws.create(
        "/workflows",
        json!({ "name": "Scout tonight", "instructions": "Propose today's changes.",
                "runs_on": "device", "agent_id": scout }),
    )?;
    set(&suggests, "suggest")?;
    agent_change(&ws, uuid(&suggests)?, false, "Reply to Ana")?;
    ws.get("/needs")?.same("/count", json!(0))?;
    run(&ws, &asks, task("Call Maya"), || Ok(()))?;
    ws.get("/needs")?.same("/count", json!(1))?;
    if reviews(env, &ws)? != 1 {
        return Err("a workflow on Ask didn't notify the member".into());
    }

    set(&suggests, "auto")?;
    set(&asks, "auto")?;
    let saved = agent_change(&ws, uuid(&suggests)?, true, "File receipt")?;
    ws.post(&format!("/ai/actions/{saved}/apply"), json!({}))?
        .ok()?;
    ws.post(&format!("/ai/actions/{saved}/undo"), json!({}))?
        .ok()?;
    // A sent notification is not a change the member kept.
    notification(&ws, saved, "applied")?;
    let lowered = listed_workflow(&ws, uuid(&suggests)?)?;
    if lowered["level"] != json!("ask") || !lowered["auto_since"].is_null() {
        return Err(format!("the undone change's workflow: {lowered}"));
    }
    if lowered["week"] != json!({ "done": 1, "dismissed": 0, "kept": 0 }) {
        return Err(format!("the undone change's workflow this week: {lowered}"));
    }
    if listed_workflow(&ws, uuid(&asks)?)?["level"] != json!("auto") {
        return Err("the Undo lowered the agent's other workflow".into());
    }
    let after = ws.get(&format!("/agents/{scout}"))?;
    after.same("/week/done", json!(1))?;
    after.same("/week/undone", json!(1))?;
    after.same("/week/waiting", json!(2))?;

    let path = format!("/workflows/{plain}");
    set(&plain, "off")?;
    ws.patch(&path, json!({ "enabled": true }))?
        .same("/level", json!("suggest"))?;
    ws.patch(&path, json!({ "level": "always" }))?
        .refused(422, "Level must be off, suggest, ask or auto")
}

/// Kim, with AI on and a model, in a workspace of her own.
fn with_model(env: &Env) -> Result<(Workspace<'_>, String), String> {
    let ws = env.workspace()?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    let provider = ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "base_url": "http://127.0.0.1:9/v1", "model": "llama3" }),
    )?;
    Ok((ws, provider))
}

/// An MCP client with `run:workflows` lists the member's agents and asks
/// one that has a workflow with the start "An outside client asks". An
/// agent without one, and an id that is no agent, get the same refusal;
/// the asked workflow keeps `workflows_run`'s input check and gap.
fn asked_from_outside(env: &Env) -> Outcome {
    let (ws, _) = with_model(env)?;
    let writer = add_agent(&ws, json!({ "name": "Writer", "instructions": "Write." }))?;
    let clerk = add_agent(&ws, json!({ "name": "Clerk", "instructions": "File." }))?;
    ws.create(
        "/workflows",
        json!({ "name": "Take a request", "tool": "tasks_create",
                "tool_arguments": { "title": "Asked for" }, "starts": [{ "kind": "call" }],
                "level": "auto", "agent_id": clerk }),
    )?;
    let client = ws.scoped(&["run:workflows"])?;
    let tool = |name: &str, arguments: Value| {
        super::mcp::rpc(
            &ws,
            &client,
            "tools/call",
            json!({ "name": name, "arguments": arguments }),
        )
    };
    // Clerk's two workflows, one on Auto and one on Ask, share no level.
    tool("agents_list", json!({}))?.same(
        "/result/structuredContent/items",
        json!([
            { "id": clerk, "name": "Clerk", "kind": null, "level": null, "can_ask": true },
            { "id": writer, "name": "Writer", "kind": null, "level": "ask", "can_ask": false },
        ]),
    )?;

    let refusal = "No agent of yours with this id or name can be asked from outside. Only one \
        with a workflow that has the start \"An outside client asks\" can.";
    for agent in ["Writer", &Uuid::new_v4().to_string()] {
        let refused = tool("ask_agent", json!({ "agent": agent }))?;
        refused.same("/result/isError", json!(true))?;
        refused.same("/result/content/0/text", json!(refusal))?;
    }
    let with_input = tool("ask_agent", json!({ "agent": "Clerk", "input": "Today." }))?;
    with_input.same("/result/isError", json!(true))?;
    with_input.same(
        "/result/content/0/text",
        json!("This workflow takes no input: it holds a key copy or runs one tool."),
    )?;

    let asked = tool("ask_agent", json!({ "agent": clerk }))?;
    asked.same("/result/isError", json!(false))?;
    let run = asked
        .at("/result/structuredContent/run_id")
        .as_str()
        .ok_or_else(|| format!("no run id: {}", asked.body))?
        .to_string();
    // Clerk is on Auto, but a run a client asked for with limited access
    // waits for the member, as with workflows_run.
    let ran = super::ai::finished(&ws, &run)?;
    ran.same("/status", json!("done"))?;
    ran.same("/actions/0/tool", json!("tasks_create"))?;
    ran.same("/actions/0/agent/name", json!("Clerk"))?;
    ran.same("/actions/0/status", json!("proposed"))?;
    let again = tool("ask_agent", json!({ "agent": "Clerk" }))?;
    again.same("/result/isError", json!(true))?;
    again.same(
        "/result/content/0/text",
        json!("This workflow started less than 5 minutes ago. Ask again later."),
    )
}

/// Adds an agent and answers its user id.
pub(super) fn add_agent(ws: &Workspace, body: Value) -> Result<String, String> {
    let made = ws.post("/settings/agents", body.clone())?;
    made.status(201)?;
    let name = body["name"].clone();
    made.body["agents"]
        .as_array()
        .and_then(|agents| agents.iter().find(|a| a["name"] == name))
        .and_then(|a| a["user_id"].as_str())
        .map(str::to_string)
        .ok_or_else(|| format!("the answer lists no agent {name}: {}", made.body))
}

fn uuid(id: &str) -> Result<Uuid, String> {
    Uuid::parse_str(id).map_err(|e| e.to_string())
}

/// An agent is listed apart from the members everywhere a client reads
/// them, never counts as another member, has no identity, and can't be
/// made with one. Only a full sign-in with AI on adds one, and its name
/// can't collide with anyone's.
fn not_members(env: &Env) -> Outcome {
    let (ws, provider) = with_model(env)?;
    let agent = add_agent(
        &ws,
        json!({ "name": "Scout", "instructions": "Find flights.", "provider_id": provider }),
    )?;
    let listed = ws.get("/settings/members")?;
    listed.same("/members/0/name", json!("Kim"))?;
    if listed.at("/members").as_array().map(Vec::len) != Some(1) {
        return Err(format!("the agent is among the members: {}", listed.body));
    }
    listed.same("/agents/0/user_id", json!(agent))?;
    listed.same("/agents/0/owner_name", json!("Kim"))?;
    listed.same("/agents/0/yours", json!(true))?;
    listed.same("/agents/0/provider_id", json!(provider))?;
    listed.same("/agents/0/instructions", json!("Find flights."))?;
    if !listed.at("/agents/0/memory_page_id").is_string() {
        return Err(format!(
            "the agent has no memory note: {}",
            listed.at("/agents/0")
        ));
    }
    // A workspace of one stays one: `others` is left out.
    let me = ws.get("/me")?;
    me.same(
        "/account/agents",
        json!([{ "user_id": agent, "name": "Scout" }]),
    )?;
    if !me.at("/account/others").is_null() {
        return Err(format!("the agent counts as another member: {}", me.body));
    }
    // Nothing can sign in as it: it has no identity, and the database
    // refuses an agent that has one.
    let identity: Option<Uuid> = env.scalar(
        sqlx::query_scalar("SELECT identity_id FROM users WHERE id = $1").bind(uuid(&agent)?),
    )?;
    if identity.is_some() {
        return Err("the agent has an identity".into());
    }
    let (spare, _, _, _) = env.identity("spare", None)?;
    let with_identity = env.exec(
        sqlx::query(
            "INSERT INTO users (identity_id, name, timezone, created_at, updated_at, is_agent, \
             owner_id, account_id) VALUES ($1, 'Twin', 'UTC', now(), now(), true, $2, $3)",
        )
        .bind(spare)
        .bind(ws.user_id)
        .bind(ws.account_id),
    );
    match with_identity {
        Err(e) if e.contains("users_agent_shape") => {}
        other => return Err(format!("an agent with an identity was stored: {other:?}")),
    }

    for (name, refusal) in [
        ("", "Name can't be blank"),
        (
            "Kim",
            "Someone in this workspace already goes by that name or its first word",
        ),
        (
            "scout bot",
            "Someone in this workspace already goes by that name or its first word",
        ),
        ("Memory", "Name can't be Memory"),
        ("Ops/Inbox", "Name can't contain / \\ [ ] | or #"),
    ] {
        ws.post("/settings/agents", json!({ "name": name }))?
            .refused(422, refusal)?;
    }
    ws.post(
        "/settings/agents",
        json!({ "name": "Ada", "provider_id": Uuid::new_v4().to_string() }),
    )?
    .refused(422, "Model must be one of your models")?;
    let token = ws.scoped(&["read:settings", "write:settings"])?;
    env.call(
        "POST",
        "/settings/agents",
        Some(&token),
        Some(&ws.account()),
        Body::Json(&json!({ "name": "Ada" })),
    )?
    .refused(403, "Only a full sign-in can add, change or remove agents.")?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = false WHERE id = $1").bind(ws.user_id))?;
    ws.post("/settings/agents", json!({ "name": "Ada" }))?
        .refused(403, "Turn on Use AI in Settings > Behaviour first.")?;

    // A task can be assigned to it, but not to another workspace's agent.
    let task = ws.post(
        "/tasks",
        json!({ "title": "Book flights", "assignee_id": agent }),
    )?;
    task.status(201)?;
    task.same("/assignee_id", json!(agent))?;
    let (other, _) = with_model(env)?;
    let theirs = add_agent(&other, json!({ "name": "Scout" }))?;
    ws.post(
        "/tasks",
        json!({ "title": "Book trains", "assignee_id": theirs }),
    )?
    .refused(
        422,
        "Assignee must be a member or an agent of this workspace",
    )?;
    Ok(())
}

/// Another member sees an agent's name and owner, not its model or
/// instructions, and can't change it; a plain member can't remove it, an
/// admin can. Removing the owner from the workspace removes their agents
/// and unassigns their tasks.
fn managed(env: &Env) -> Outcome {
    let (ws, _) = with_model(env)?;
    let (_, lee, _, lee_token) = env.identity("lee", Some("Lee"))?;
    let lee = lee.ok_or("Lee has no user")?;
    let membership = env.member(ws.account_id, lee, 0)?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(lee))?;
    let as_lee = |method: &str, path: &str, body: Value| {
        env.call(
            method,
            path,
            Some(&lee_token),
            Some(&ws.account()),
            Body::Json(&body),
        )
    };
    let scout = add_agent(
        &ws,
        json!({ "name": "Scout", "instructions": "Find flights." }),
    )?;
    let seen = as_lee("GET", "/settings/members", json!({}))?;
    seen.same("/agents/0/yours", json!(false))?;
    for hidden in ["provider_id", "instructions"] {
        if seen.body["agents"][0].get(hidden).is_some() {
            return Err(format!("another member sees the agent's {hidden}"));
        }
    }
    let path = format!("/settings/agents/{scout}");
    as_lee("PATCH", &path, json!({ "name": "Spy" }))?
        .refused(403, "Only the member who made an agent can change it.")?;
    as_lee("DELETE", &path, json!({}))?.refused(403, "Only workspace admins can do that.")?;
    ws.patch(&path, json!({ "name": "Scout Two", "instructions": null }))?
        .same("/agents/0/name", json!("Scout Two"))?;

    // Lee's own agent goes when Lee is removed, and its task is unassigned.
    let made = as_lee("POST", "/settings/agents", json!({ "name": "Rook" }))?;
    made.status(201)?;
    let rook = made.body["agents"]
        .as_array()
        .and_then(|a| a.iter().find(|a| a["name"] == json!("Rook")))
        .and_then(|a| a["user_id"].as_str())
        .ok_or("Rook is not listed")?
        .to_string();
    let task = ws.create(
        "/tasks",
        json!({ "title": "Sort mail", "assignee_id": rook }),
    )?;
    ws.delete(&format!("/settings/members/{membership}"))?
        .status(204)?;
    let agents = ws.get("/settings/members")?;
    if agents.pluck("/agents", "name") != [json!("Scout Two")] {
        return Err(format!(
            "the removed member's agent stayed: {}",
            agents.body
        ));
    }
    ws.get(&format!("/tasks/{task}"))?
        .same("/assignee_id", Value::Null)?;

    // An admin removes another's agent; its tasks are unassigned and its
    // workflow goes.
    let scout_task = ws.create(
        "/tasks",
        json!({ "title": "Find hotels", "assignee_id": scout }),
    )?;
    ws.delete(&path)?.status(204)?;
    ws.get("/settings/members")?.same("/agents", json!([]))?;
    ws.get(&format!("/tasks/{scout_task}"))?
        .same("/assignee_id", Value::Null)?;
    let left: i64 = env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM workflows WHERE account_id = $1")
            .bind(ws.account_id),
    )?;
    if left != 0 {
        return Err(format!("{left} workflows outlived the agents"));
    }
    Ok(())
}

/// `GET /agents` lists the member's own agents, and on every page counts
/// every member's in `workspace_count`, which `MAX_AGENTS` limits.
fn workspace_count(env: &Env) -> Outcome {
    let (ws, _) = with_model(env)?;
    let (_, lee, _, lee_token) = env.identity("lee", Some("Lee"))?;
    let lee = lee.ok_or("Lee has no user")?;
    env.member(ws.account_id, lee, 0)?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(lee))?;
    add_agent(&ws, json!({ "name": "Scout" }))?;
    add_agent(&ws, json!({ "name": "Rook" }))?;
    env.call(
        "POST",
        "/settings/agents",
        Some(&lee_token),
        Some(&ws.account()),
        Body::Json(&json!({ "name": "Wren" })),
    )?
    .status(201)?;
    let first = ws.get("/agents?limit=1")?;
    first.same("/agents/0/name", json!("Rook"))?;
    first.same("/workspace_count", json!(3))?;
    let after = first.body["next"].as_str().ok_or("no next page")?;
    let second = ws.get(&format!("/agents?limit=1&after={after}"))?;
    second.same("/agents/0/name", json!("Scout"))?;
    second.same("/workspace_count", json!(3))?;
    let theirs = env.call(
        "GET",
        "/agents",
        Some(&lee_token),
        Some(&ws.account()),
        Body::Json(&json!({})),
    )?;
    if theirs.pluck("/agents", "name") != [json!("Wren")] {
        return Err(format!("Lee's list is not only Lee's: {}", theirs.body));
    }
    theirs.same("/workspace_count", json!(3))?;
    Ok(())
}

/// A new agent has a workflow on tasks assigned to it. Assigning a task
/// starts a run with the agent's model and instructions; a later edit of
/// the still-assigned task does not, and assigning another task, by hand
/// or with "@Name" in a capture, does.
fn assignment_starts(env: &Env) -> Outcome {
    let (ws, _) = with_model(env)?;
    let own = ws.create(
        "/ai/providers",
        json!({ "name": "Agent model", "kind": "openai", "base_url": "http://127.0.0.1:9/v1", "model": "small" }),
    )?;
    let agent = add_agent(
        &ws,
        json!({ "name": "Scout", "instructions": "Find flights.", "provider_id": own }),
    )?;
    let listed = ws.get("/workflows")?;
    let workflow = listed
        .body
        .as_array()
        .and_then(|all| all.iter().find(|w| w["agent_id"] == json!(agent)))
        .ok_or_else(|| format!("no workflow acts for the agent: {}", listed.body))?
        .clone();
    if workflow["level"] != json!("ask") {
        return Err(format!("the agent's workflow isn't on Ask: {workflow}"));
    }
    let id = workflow["id"].as_str().ok_or("the workflow has no id")?;
    let runs = || -> Result<i64, String> {
        env.scalar(
            sqlx::query_scalar("SELECT count(*) FROM ai_runs WHERE workflow_id = $1")
                .bind(uuid(id)?),
        )
    };
    // The model is unreachable, so each run fails: mark them ended, older
    // than the wait between two runs a change starts, and not failures that
    // pause the workflow.
    let settle = || -> Outcome {
        env.exec(
            sqlx::query(
                "UPDATE ai_runs SET status = 'done', created_at = created_at - interval '6 minutes' \
                 WHERE workflow_id = $1",
            )
            .bind(uuid(id)?),
        )?;
        env.exec(sqlx::query("UPDATE workflows SET failures = 0 WHERE id = $1").bind(uuid(id)?))?;
        Ok(())
    };
    let job = || run_job(env, "WorkflowsDueJob", json!({}));

    ws.create("/tasks", json!({ "title": "Water plants" }))?;
    job()?;
    if runs()? != 0 {
        return Err("an unassigned task started the agent's workflow".into());
    }
    let task = ws.create(
        "/tasks",
        json!({ "title": "Book flights", "assignee_id": agent }),
    )?;
    job()?;
    match runs()? {
        1 => {}
        n => return Err(format!("{n} runs after the assignment, not 1")),
    }
    let (provider, prompt): (Option<Uuid>, String) = (
        env.scalar(
            sqlx::query_scalar("SELECT ai_provider_id FROM ai_runs WHERE workflow_id = $1")
                .bind(uuid(id)?),
        )?,
        env.scalar(
            sqlx::query_scalar("SELECT prompt FROM ai_runs WHERE workflow_id = $1").bind(uuid(id)?),
        )?,
    );
    if provider != Some(uuid(&own)?) {
        return Err(format!("the run used {provider:?}, not the agent's model"));
    }
    if !prompt.starts_with("You are Scout, an agent in this workspace.\nFind flights.") {
        return Err(format!("the run's prompt: {prompt}"));
    }
    settle()?;
    ws.patch(
        &format!("/tasks/{task}"),
        json!({ "title": "Book flights to Oslo" }),
    )?
    .ok()?;
    job()?;
    if runs()? != 1 {
        return Err("editing an assigned task started another run".into());
    }
    let later = ws.create("/tasks", json!({ "title": "Find hotels" }))?;
    ws.patch(&format!("/tasks/{later}"), json!({ "assignee_id": agent }))?
        .ok()?;
    job()?;
    if runs()? != 2 {
        return Err(format!(
            "{} runs after assigning a second task, not 2",
            runs()?
        ));
    }
    // "@Name" in a capture assigns the task to the agent, even in a
    // workspace with one member, and starts its workflow too.
    settle()?;
    let captured = ws.post("/captures", json!({ "text": "Renew passport @Scout" }))?;
    captured.status(201)?;
    captured.same("/tasks/0/title", json!("Renew passport"))?;
    captured.same("/tasks/0/assignee_id", json!(agent))?;
    job()?;
    match runs()? {
        3 => Ok(()),
        n => Err(format!("{n} runs after a captured assignment, not 3")),
    }
}
