//! Runs of workflows that the owner asked for and that wait to start. The
//! cases insert them; `capture_requests` has those that an entry asks for.
use aquamarine_contract::{Body, Env, Outcome, Resp, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::ai::enabled;
use super::{Case, case, run_job};

pub const CASES: &[Case] = &[
    case("workflow_requests/server-workflow", server_workflow),
    case("workflow_requests/device-workflow", device_workflow),
    case("workflow_requests/left-to-the-server", left_to_the_server),
    case(
        "workflow_requests/started-by-the-app-or-deleted",
        started_by_the_app_or_deleted,
    ),
    case("workflow_requests/lapsed-claim", lapsed_claim),
    case("workflow_requests/two-claims-at-once", two_claims_at_once),
    case("workflow_requests/run-without-its-id", run_without_its_id),
    case("workflow_requests/too-late", too_late),
    case(
        "workflow_requests/too-late-but-already-made",
        too_late_but_already_made,
    ),
    case("workflow_requests/failed-starts", failed_starts),
];

fn uuid(id: &str) -> Result<Uuid, String> {
    Uuid::parse_str(id).map_err(|e| e.to_string())
}

/// A workflow of two tool steps, which needs no model.
fn tidy(ws: &Workspace, runs_on: &str) -> Result<String, String> {
    ws.create(
        "/workflows",
        json!({ "name": "Tidy", "runs_on": runs_on, "level": "auto", "steps": [
            { "kind": "tool", "tool": "tasks_create", "arguments": { "title": "Book the venue" } },
            { "kind": "tool", "tool": "tasks_create", "arguments": { "title": "Call the caterer" } },
        ] }),
    )
}

/// Asks for a run of the workflow `minutes` ago, and answers the run's id.
pub(super) fn ask(env: &Env, workflow: &str, minutes: i32) -> Result<String, String> {
    let run = Uuid::new_v4();
    env.exec(
        sqlx::query(
            "INSERT INTO workflow_requests (run_id, workflow_id, asked_at, start_by) \
             VALUES ($1, $2, now() AT TIME ZONE 'UTC' - make_interval(mins => $3), \
             now() AT TIME ZONE 'UTC' + interval '1 hour')",
        )
        .bind(run)
        .bind(uuid(workflow)?)
        .bind(minutes),
    )?;
    Ok(run.to_string())
}

pub(super) fn waits(env: &Env, run: &str) -> Result<bool, String> {
    env.scalar(
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM workflow_requests WHERE run_id = $1)")
            .bind(uuid(run)?),
    )
}

fn made(env: &Env, run: &str) -> Result<bool, String> {
    env.scalar(
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM ai_runs WHERE id = $1)").bind(uuid(run)?),
    )
}

/// The job runs once, and the request is then as `started` says: made into a
/// run and gone, or still waiting with no run.
fn after_job(env: &Env, run: &str, started: bool, when: &str) -> Outcome {
    run_job(env, "WorkflowsDueJob", json!({}))?;
    if made(env, run)? != started || waits(env, run)? == started {
        return Err(format!(
            "{when}: run made {}, request waiting {}",
            made(env, run)?,
            waits(env, run)?
        ));
    }
    Ok(())
}

fn end_runs(env: &Env, workflow: &str) -> Outcome {
    env.exec(
        sqlx::query("UPDATE ai_runs SET status = 'done' WHERE workflow_id = $1")
            .bind(uuid(workflow)?),
    )?;
    Ok(())
}

/// The next job starts a server workflow's request, also of a paused one,
/// and while a run of it is going the request waits for the run's end.
fn server_workflow(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let workflow = tidy(&ws, "server")?;
    ws.patch(
        &format!("/workflows/{workflow}"),
        json!({ "enabled": false }),
    )?
    .ok()?;
    let going = Uuid::new_v4();
    env.exec(
        sqlx::query(
            "INSERT INTO ai_runs (id, user_id, account_id, conversation_id, workflow_id, prompt, \
             context, status, created_at, updated_at) VALUES ($1, $2, $3, $1, $4, '', '{}', \
             'running', now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')",
        )
        .bind(going)
        .bind(ws.user_id)
        .bind(ws.account_id)
        .bind(uuid(&workflow)?),
    )?;
    let run = ask(env, &workflow, 0)?;
    after_job(env, &run, false, "while another run was going")?;
    end_runs(env, &workflow)?;
    after_job(env, &run, true, "once the other run had ended")
}

/// A device workflow's request is listed as due, and one device gets it. Its
/// run has the id that was asked for, and the workflow's next scheduled time
/// stays where it was, also when that time had come.
fn device_workflow(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let workflow = tidy(&ws, "device")?;
    let path = format!("/workflows/{workflow}");
    ws.patch(
        &path,
        json!({ "starts": [{ "kind": "interval", "every_hours": 1 }] }),
    )?
    .ok()?;
    env.exec(
        sqlx::query(
            "UPDATE workflow_starts SET next_run_at = now() AT TIME ZONE 'UTC' - interval '1 minute' \
             WHERE workflow_id = $1",
        )
        .bind(uuid(&workflow)?),
    )?;
    let run = ask(env, &workflow, 0)?;
    let other = env.session(ws.identity_id, None, None)?;
    let as_other = |route: &str, body: Value| -> Result<Resp, String> {
        env.call(
            "POST",
            &format!("{path}/{route}"),
            Some(&other),
            Some(&ws.account()),
            Body::Json(&body),
        )
    };

    let listed = ws.get("/workflows/due")?.pluck("", "id");
    if listed != [json!(workflow)] {
        return Err(format!("listed as due: {listed:?}"));
    }
    ws.post(&format!("{path}/claim"), json!({}))?
        .same("/run_id", json!(run))?;
    // Neither the request nor the start that is due too is left to another.
    as_other("claim", json!({}))?.status(409)?;
    ws.get("/workflows/due")?.same("", json!([]))?;

    let offer = ws.post(
        &format!("{path}/run"),
        json!({ "id": run, "loop": "device", "driver": Uuid::new_v4().to_string() }),
    )?;
    offer.status(201)?;
    offer.same("/run_id", json!(run))?;
    if waits(env, &run)? {
        return Err("the request was kept after its run was made".into());
    }
    end_runs(env, &workflow)?;
    ws.get("/workflows/due")?.same("/0/id", json!(workflow))?;
    let due = as_other("claim", json!({}))?;
    due.status(200)?;
    due.same("/run_id", Value::Null)
}

/// The server takes a device workflow's request that no device claimed for 2
/// minutes, but not one that a device holds, one whose model only the
/// member's device can call, or one in a workspace with encrypted notes.
fn left_to_the_server(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let workflow = tidy(&ws, "device")?;
    let run = ask(env, &workflow, 0)?;
    after_job(env, &run, false, "just asked for")?;
    // Claimed before it is made older, which any case's job could act on.
    ws.post(&format!("/workflows/{workflow}/claim"), json!({}))?
        .status(200)?;
    env.exec(
        sqlx::query(
            "UPDATE workflow_requests SET asked_at = asked_at - interval '5 minutes' \
             WHERE run_id = $1",
        )
        .bind(uuid(&run)?),
    )?;
    after_job(env, &run, false, "claimed by a device")?;
    env.exec(
        sqlx::query("UPDATE workflow_requests SET claimed_until = asked_at WHERE run_id = $1")
            .bind(uuid(&run)?),
    )?;
    after_job(env, &run, true, "left by its device")?;

    ws.create(
        "/ai/providers",
        json!({ "name": "Ollama", "kind": "openai", "base_url": "http://localhost:11434/v1",
            "model": "llama3.1", "local": true, "selected": true }),
    )?;
    let asks_model = ws.create(
        "/workflows",
        json!({ "name": "Digest", "instructions": "Read the plans.", "runs_on": "device" }),
    )?;
    let local = ask(env, &asks_model, 5)?;
    after_job(env, &local, false, "with a model on the device")?;

    super::keys::encrypt_pages(env, &ws)?;
    let sealed = tidy(&ws, "device")?;
    let sealed = ask(env, &sealed, 5)?;
    after_job(env, &sealed, false, "with encrypted notes and no key copy")
}

/// An app that starts the run itself, with the id it asked with, answers the
/// request, so that it does not run twice. Deleting the workflow deletes its
/// requests.
fn started_by_the_app_or_deleted(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let workflow = tidy(&ws, "device")?;
    let run = ask(env, &workflow, 0)?;
    ws.post(
        &format!("/workflows/{workflow}/run"),
        json!({ "asked": true, "id": run, "loop": "device", "driver": Uuid::new_v4().to_string() }),
    )?
    .same("/run_id", json!(run))?;
    if waits(env, &run)? {
        return Err("the request was kept after the app started its run".into());
    }
    let run = ask(env, &workflow, 0)?;
    ws.delete(&format!("/workflows/{workflow}"))?.status(204)?;
    if waits(env, &run)? {
        return Err("the request outlived its workflow".into());
    }
    Ok(())
}

fn runs_of(ws: &Workspace, workflow: &str) -> Result<Vec<Value>, String> {
    let listed = ws.get(&format!("/workflows/{workflow}/runs"))?;
    listed.status(200)?;
    Ok(listed.body.as_array().cloned().unwrap_or_default())
}

/// A device that claimed a request and was asleep past the claim's end
/// starts no second run, whether or not the server made the run meanwhile,
/// and whether or not the device sends the run's id. "Run now" on the same
/// device still works.
fn lapsed_claim(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let workflow = tidy(&ws, "device")?;
    let path = format!("/workflows/{workflow}");
    let run = ask(env, &workflow, 0)?;
    let with_id = json!({ "id": run, "loop": "device", "driver": Uuid::new_v4().to_string() });
    let without = json!({ "loop": "device" });
    ws.post(&format!("{path}/claim"), json!({}))?.status(200)?;
    env.exec(
        sqlx::query(
            "UPDATE workflow_requests SET claimed_until = now() AT TIME ZONE 'UTC' \
             WHERE run_id = $1",
        )
        .bind(uuid(&run)?),
    )?;
    for body in [&with_id, &without] {
        ws.post(&format!("{path}/run"), body.clone())?.status(409)?;
    }
    if !waits(env, &run)? || made(env, &run)? {
        return Err("a device with no claim started the run".into());
    }

    env.exec(
        sqlx::query(
            "UPDATE workflow_requests SET asked_at = asked_at - interval '5 minutes' \
             WHERE run_id = $1",
        )
        .bind(uuid(&run)?),
    )?;
    after_job(env, &run, true, "left by its device")?;
    super::ai::finished(&ws, &run)?.same("/status", json!("done"))?;
    let late = ws.post(&format!("{path}/run"), with_id)?;
    late.status(200)?;
    late.same("/repeated", json!(true))?;
    ws.post(&format!("{path}/run"), without)?.status(409)?;
    let runs = runs_of(&ws, &workflow)?.len();
    if runs != 1 {
        return Err(format!("one request made {runs} runs"));
    }
    ws.post(
        &format!("{path}/run"),
        json!({ "asked": true, "loop": "device" }),
    )?
    .status(201)
}

/// Apps up to 0.1.11 and their runner claim a request and don't send its id.
/// They still make the run that was asked for.
fn run_without_its_id(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let workflow = tidy(&ws, "device")?;
    let path = format!("/workflows/{workflow}");
    let run = ask(env, &workflow, 0)?;
    ws.post(&format!("{path}/claim"), json!({}))?.status(200)?;
    let offer = ws.post(&format!("{path}/run"), json!({ "loop": "device" }))?;
    offer.status(201)?;
    offer.same("/run_id", json!(run))?;
    if waits(env, &run)? {
        return Err("the request was kept after its run was made".into());
    }
    Ok(())
}

fn two_claims_at_once(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let workflow = tidy(&ws, "device")?;
    ask(env, &workflow, 0)?;
    let other = env.session(ws.identity_id, None, None)?;
    let path = format!("/workflows/{workflow}/claim");
    let nothing = json!({});
    let answers = std::thread::scope(|scope| {
        let both = [&ws.token, &other].map(|token| {
            let (ws, path, nothing) = (&ws, &path, &nothing);
            scope.spawn(move || {
                let account = ws.account();
                env.call(
                    "POST",
                    path,
                    Some(token),
                    Some(&account),
                    Body::Json(nothing),
                )
            })
        });
        both.map(|one| {
            one.join()
                .unwrap_or_else(|_| Err("a request panicked".into()))
        })
    });
    let mut statuses = Vec::new();
    for answer in answers {
        statuses.push(answer?.status);
    }
    statuses.sort_unstable();
    if statuses != [200, 409] {
        return Err(format!("the two claims answered {statuses:?}"));
    }
    Ok(())
}

/// The one run of the workflow failed with `error`, and its request is gone.
fn ended_with(env: &Env, ws: &Workspace, (workflow, run): (&str, &str), error: &str) -> Outcome {
    if waits(env, run)? {
        return Err("the request still waits".into());
    }
    let runs = runs_of(ws, workflow)?;
    match runs.as_slice() {
        [run] if run["status"] == json!("failed") && run["error"] == json!(error) => Ok(()),
        _ => Err(format!("the workflow's runs are {runs:?}")),
    }
}

/// A run that could not start in time never starts by itself: no device can
/// claim it, and the next job leaves it to the member's Run in Needs you.
fn too_late(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let workflow = tidy(&ws, "device")?;
    let run = ask(env, &workflow, 5)?;
    env.exec(
        sqlx::query(
            "INSERT INTO journal_entries (account_id, user_id, id, created_at) \
             SELECT w.account_id, w.user_id, q.run_id, q.asked_at \
             FROM workflow_requests q JOIN workflows w ON w.id = q.workflow_id \
             WHERE q.run_id = $1",
        )
        .bind(uuid(&run)?),
    )?;
    env.exec(
        sqlx::query("UPDATE workflow_requests SET start_by = asked_at WHERE run_id = $1")
            .bind(uuid(&run)?),
    )?;
    ws.get("/workflows/due")?.same("", json!([]))?;
    ws.post(&format!("/workflows/{workflow}/claim"), json!({}))?
        .status(409)?;
    run_job(env, "WorkflowsDueJob", json!({}))?;
    if waits(env, &run)? {
        return Err("the request still waits".into());
    }
    let runs = runs_of(&ws, &workflow)?;
    if !runs.is_empty() {
        return Err(format!("the workflow's runs are {runs:?}"));
    }
    let needs = ws.get("/needs")?;
    needs.same("/count", json!(1))?;
    needs.same("/items/0/kind", json!("to_start"))?;
    needs.same("/items/0/id", json!(run))?;
    needs.same("/items/0/workflow_id", json!(workflow))
}

/// A request that is too late but whose run was made after all is only
/// deleted: its owner is not told that it could not start.
fn too_late_but_already_made(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let workflow = tidy(&ws, "device")?;
    let run = Uuid::new_v4().to_string();
    ws.post(
        &format!("/workflows/{workflow}/run"),
        json!({ "asked": true, "id": run, "loop": "device" }),
    )?
    .status(201)?;
    end_runs(env, &workflow)?;
    env.exec(
        sqlx::query(
            "INSERT INTO workflow_requests (run_id, workflow_id, asked_at, start_by) \
             VALUES ($1, $2, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')",
        )
        .bind(uuid(&run)?)
        .bind(uuid(&workflow)?),
    )?;
    run_job(env, "WorkflowsDueJob", json!({}))?;
    if waits(env, &run)? {
        return Err("the request still waits".into());
    }
    match runs_of(&ws, &workflow)?.as_slice() {
        [made] if made["status"] == json!("done") => Ok(()),
        runs => Err(format!("the workflow's runs are {runs:?}")),
    }
}

/// A request whose start fails 3 times in a row, here because another
/// workspace's run has its id, ends with a failed run.
fn failed_starts(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let workflow = tidy(&ws, "server")?;
    let other = enabled(env)?;
    let run = Uuid::new_v4();
    env.exec(
        sqlx::query(
            "INSERT INTO ai_runs (id, user_id, account_id, conversation_id, prompt, context, \
             status, created_at, updated_at) VALUES ($1, $2, $3, $1, '', '{}', 'done', \
             now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')",
        )
        .bind(run)
        .bind(other.user_id)
        .bind(other.account_id),
    )?;
    env.exec(
        sqlx::query(
            "INSERT INTO workflow_requests (run_id, workflow_id, asked_at, start_by) \
             VALUES ($1, $2, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC' + interval '1 hour')",
        )
        .bind(run)
        .bind(uuid(&workflow)?),
    )?;
    for _ in 0..3 {
        run_job(env, "WorkflowsDueJob", json!({}))?;
    }
    ended_with(
        env,
        &ws,
        (&workflow, &run.to_string()),
        "This workflow could not be started 3 times in a row.",
    )
}
