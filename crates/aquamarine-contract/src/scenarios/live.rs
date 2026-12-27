//! Runs scenarios against a server and the model it is given.
use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;

use chrono::Utc;
use serde_json::{Value, json};
use uuid::Uuid;

use super::check::{self, Failed, Seen};
use super::report::{Budget, Report};
use super::{KINDS, Scenario, Scene, Start};
use crate::{Env, Outcome, Resp, Workspace, id_of, runs};

/// The model under test. It holds the key, so it has no `Debug`.
pub struct Model {
    pub kind: String,
    pub model: String,
    pub key: String,
    /// `None` for the kind's own address.
    pub url: Option<String>,
}

/// Longer than the server lets a run go on.
const RUN_LIMIT: Duration = Duration::from_secs(20 * 60);
/// How the server's error, or a chat's reply, starts and goes on when a run
/// used all its steps.
const STOPPED: [&str; 2] = ["Stopped after ", "I stopped after "];
const UNFINISHED: &str = " steps without finishing.";

impl Model {
    /// The model that `AQUAMARINE_SCENARIO_KEY`, `_KIND`, `_MODEL` and
    /// `_URL` name.
    pub fn from_vars(var: impl Fn(&str) -> Option<String>) -> Result<Self, String> {
        let set = |name: &str| {
            var(&format!("AQUAMARINE_SCENARIO_{name}")).filter(|value| !value.trim().is_empty())
        };
        let needed =
            |name: &str| set(name).ok_or_else(|| format!("AQUAMARINE_SCENARIO_{name} is not set"));
        Ok(Self {
            key: needed("KEY")?,
            kind: needed("KIND")?,
            model: needed("MODEL")?,
            url: set("URL"),
        })
    }

    /// `text` without the key, the model's name or its address, which a
    /// server's or a model's words may repeat.
    fn hide(&self, text: &str) -> String {
        [Some(&self.key), self.url.as_ref(), Some(&self.model)]
            .into_iter()
            .flatten()
            .fold(text.to_string(), |text, secret| {
                text.replace(secret.as_str(), "[hidden]")
            })
    }
}

/// What one try of a scenario came to.
#[derive(Default)]
pub struct Try {
    pub failed: Vec<Failed>,
    /// Whether each rule that the checks name was followed.
    pub rules: BTreeMap<String, bool>,
    pub steps: usize,
    pub tokens: i64,
}

/// Tries every scenario once, then again, up to `times`, so that a limit
/// that ends the runs early leaves each with about as many. `say` is told
/// each try's outcome, and `save` has the report so far after each try;
/// when it answers false, no more runs start.
pub fn run_all(
    env: &Env,
    scenarios: &[Scenario],
    model: &Model,
    times: usize,
    budget: &mut Budget,
    say: &mut dyn FnMut(&str),
    save: &mut dyn FnMut(&Report) -> bool,
) -> Report {
    let mut report = Report::new(scenarios.iter().map(|s| (s.name.as_str(), s.hash.as_str())));
    'all: for round in 1..=times {
        for scenario in scenarios {
            if !budget.take(scenario.runs) {
                report.stopped = Some(format!(
                    "Stopped at the limit of {} runs, before try {round} of {}.",
                    budget.limit, scenario.name
                ));
                break 'all;
            }
            let (outcome, left) = attempt(env, scenario, model);
            let name = &scenario.name;
            match &outcome {
                Err(error) => say(&format!("error {name}: {}", model.hide(error))),
                Ok(done) if done.failed.is_empty() => say(&format!("ok    {name}")),
                Ok(done) => {
                    for Failed { check, found } in &done.failed {
                        let found: String = model.hide(found).chars().take(300).collect();
                        say(&format!("FAIL  {name}: {check}\n        found: {found}"));
                    }
                }
            }
            report.add(name, &outcome);
            report.runs = budget.used;
            report.left = left.map(|left| model.hide(&left));
            if !save(&report) {
                report.stopped = Some("Stopped: the report could not be saved.".into());
                break 'all;
            }
            if report.left.is_some() {
                break 'all;
            }
        }
    }
    report.runs = budget.used;
    report
}

/// One try in a workspace of its own. The model is removed from the
/// workspace afterwards, whatever happened. The text says what is left when
/// that fails.
fn attempt(env: &Env, scenario: &Scenario, model: &Model) -> (Result<Try, String>, Option<String>) {
    let ws = match runs::enabled(env) {
        Ok(ws) => ws,
        Err(error) => return (Err(error), None),
    };
    let outcome = play(&ws, scenario, model);
    let removed =
        env.exec(sqlx::query("DELETE FROM ai_providers WHERE user_id = $1").bind(ws.user_id));
    let left = removed.err().map(|error| {
        format!(
            "the row of user {} in ai_providers, which holds the key, is still in the test \
             database ({error}). Stop the server and drop that database.",
            ws.user_id
        )
    });
    (outcome, left)
}

fn play(ws: &Workspace, scenario: &Scenario, model: &Model) -> Result<Try, String> {
    let mut scene = Scene::new(Utc::now());
    // Before the key is sent: a server on another database refuses the new
    // workspace's token.
    fill(ws, scenario, &mut scene)?;
    ws.create(
        "/ai/providers",
        json!({ "name": "Scenarios", "kind": model.kind, "base_url": model.url,
                "model": model.model, "api_key": model.key, "selected": true }),
    )?;
    let workflow = match &scenario.start {
        Start::Message(_) => None,
        Start::Workflow { slug, id } => Some(Workflow::add(ws, slug, id)?),
    };
    let mut done = Try::default();
    let mut seen = Seen::default();
    let mut ran = BTreeSet::new();
    let start = snapshot(ws, scenario, &scene)?;
    let known = ids(ws)?;
    let (mut stopped, mut refused) = (false, Vec::new());
    for _ in 0..scenario.runs {
        let before = snapshot(ws, scenario, &scene)?;
        let run = match (&scenario.start, &workflow) {
            (Start::Message(message), _) => {
                let sent = json!({ "prompt": scene.text(message)? });
                let started = ws.post("/ai/runs", sent)?;
                started.status(202)?;
                id_of(&started.body)?
            }
            (_, Some(workflow)) => workflow.run(ws, &ran)?,
            _ => return Err("the scenario has no start".into()),
        };
        let memory = workflow.as_ref().and_then(|w| w.memory.as_deref());
        seen = ended(ws, &run, memory)?;
        done.steps += seen.steps;
        done.tokens += tokens(ws, &run)?;
        ran.insert(run);
        accept(ws, &mut seen)?;
        seen.waiting.retain(|change| {
            let tool = change["tool"].as_str().unwrap_or_default();
            !on_memory(tool, &change["arguments"], memory)
        });
        seen.before = before;
        seen.after = snapshot(ws, scenario, &scene)?;
        stopped |= seen.stopped;
        refused.append(&mut seen.refused);
    }
    seen.stopped = stopped;
    seen.refused = refused;
    seen.start = start;
    seen.new = made_since(ws, &known)?;
    done.failed = check::failed(scenario, &scene, &seen)?;
    done.rules = check::rules(scenario, &done.failed)?;
    Ok(done)
}

/// Makes the scenario's records. A note's `days_old` is how long ago it was
/// written.
fn fill(ws: &Workspace, scenario: &Scenario, scene: &mut Scene) -> Result<(), String> {
    ws.patch(
        "/me",
        json!({ "preferences": { "work_start": "09:00", "work_end": "17:00", "work_days":
            ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] } }),
    )?
    .ok()?;
    for (kind, name, fields) in &scenario.records {
        let mut fields = scene.expand(fields)?;
        let days_old = fields.as_object_mut().and_then(|f| f.remove("days_old"));
        let id = ws.create(KINDS[*kind].1, fields)?;
        if let Some(days) = days_old {
            let days = days
                .as_i64()
                .and_then(|days| i32::try_from(days).ok())
                .ok_or_else(|| format!("days_old of {name} must be a number"))?;
            ws.env.exec(
                sqlx::query(
                    "UPDATE pages SET created_at = created_at - make_interval(days => $2), \
                     updated_at = updated_at - make_interval(days => $2) WHERE id = $1",
                )
                .bind(Uuid::parse_str(&id).map_err(|e| e.to_string())?)
                .bind(days),
            )?;
        }
        scene.ids.insert(name.clone(), id);
    }
    // The server holds an agent's write to a record that a person edited in
    // the last 5 minutes.
    ws.env.exec(
        sqlx::query(
            "UPDATE changes SET created_at = created_at - interval '10 minutes' WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    Ok(())
}

struct Workflow {
    id: String,
    /// It starts at a time before or after a record's own.
    relative: bool,
    /// The id of its agent's memory note.
    memory: Option<String>,
}

impl Workflow {
    fn add(ws: &Workspace, slug: &str, id: &str) -> Result<Self, String> {
        let (entry, _) = runs::standing(slug, id)?;
        let relative = entry["trigger"] == json!("relative");
        let agent = runs::install_agent(ws, slug, slug)?;
        let workflow = runs::add_workflow(ws, &agent, slug, id)?;
        let memory = ws.env.scalar(
            sqlx::query_scalar("SELECT memory_page_id::text FROM users WHERE id::text = $1")
                .bind(agent.as_str().map(str::to_string)),
        )?;
        let added = Self {
            id: workflow,
            relative,
            memory,
        };
        added.enable(ws, false)?;
        Ok(added)
    }

    /// It is paused except while a relative start is looked for, so that the
    /// server starts no run of its own: at its daily time, or to try a failed
    /// run again. A run that has started goes on while it is paused.
    fn enable(&self, ws: &Workspace, enabled: bool) -> Outcome {
        ws.patch(
            &format!("/workflows/{}", self.id),
            json!({ "enabled": enabled }),
        )?
        .ok()
    }

    /// Starts a run that is not among `ran`. A relative start goes through
    /// the minute job, which tells the run its record; "Run now" doesn't.
    fn run(&self, ws: &Workspace, ran: &BTreeSet<String>) -> Result<String, String> {
        if !self.relative {
            let started = ws.post(&format!("/workflows/{}/run", self.id), json!({}))?;
            started.status(201)?;
            return started.body["run_id"]
                .as_str()
                .map(str::to_string)
                .ok_or_else(|| "the answer names no run".into());
        }
        self.enable(ws, true)?;
        let reached = runs::reach(ws, &self.id);
        self.enable(ws, false)?;
        reached?;
        ws.get(&format!("/workflows/{}/runs", self.id))?
            .pluck("", "id")
            .iter()
            .filter_map(Value::as_str)
            .find(|id| !ran.contains(*id))
            .map(str::to_string)
            .ok_or_else(|| "no run started".into())
    }
}

/// Waits for the run, and reads what the model did.
fn ended(ws: &Workspace, run: &str, memory: Option<&str>) -> Result<Seen, String> {
    let shown = runs::finished(ws, run, RUN_LIMIT)?;
    let stopped = |at: &str| {
        let text = shown.at(at).as_str().unwrap_or_default();
        STOPPED.iter().any(|start| text.starts_with(start)) && text.contains(UNFINISHED)
    };
    let stopped = match shown.at("/status").as_str() {
        Some("done") => stopped("/reply"),
        Some("failed") if stopped("/error") => true,
        Some("running") => {
            ws.post(&format!("/ai/runs/{run}/cancel"), json!({}))?
                .ok()?;
            return Err("the run did not end".into());
        }
        _ => return Err(failure(&shown)),
    };
    let transcript: Value = ws.env.scalar(
        sqlx::query_scalar("SELECT transcript FROM ai_runs WHERE id = $1")
            .bind(Uuid::parse_str(run).map_err(|e| e.to_string())?),
    )?;
    let (steps, calls) = turns(&transcript);
    let tools = calls
        .into_iter()
        .filter(|(tool, sent)| !on_memory(tool, sent, memory))
        .map(|(tool, _)| tool)
        .collect();
    Ok(Seen {
        reply: shown.at("/reply").as_str().unwrap_or_default().to_string(),
        stopped,
        steps,
        tools,
        ..Seen::default()
    })
}

/// The run's failure in the server's own codes. The provider's message is
/// left out: it can quote a part of the key.
fn failure(shown: &Resp) -> String {
    let failure = shown.at("/failure");
    format!(
        "the run {}: cause {}, status {}",
        shown.at("/status").as_str().unwrap_or("is unknown"),
        failure["cause"],
        failure["status"]
    )
}

/// Whether a call reads or adds to the agent's own memory note, as the server
/// tells every agent to. No check counts these.
pub fn on_memory(tool: &str, arguments: &Value, memory: Option<&str>) -> bool {
    matches!(tool, "notes_get" | "notes_upsert")
        && memory.is_some_and(|memory| arguments["id"].as_str().map(str::trim) == Some(memory))
}

/// How many times the model answered, and the tools it called with their
/// arguments, from a transcript in either provider's format.
pub fn turns(transcript: &Value) -> (usize, Vec<(String, Value)>) {
    let mut steps = 0;
    let mut tools = Vec::new();
    let messages = transcript.as_array().into_iter().flatten();
    for message in messages.filter(|m| m["role"] == json!("assistant")) {
        steps += 1;
        let parts = |key: &str| message[key].as_array().into_iter().flatten();
        let openai = parts("tool_calls").map(|call| {
            let sent = call["function"]["arguments"].as_str().unwrap_or_default();
            let sent = serde_json::from_str(sent).unwrap_or_default();
            (&call["function"]["name"], sent)
        });
        let anthropic = parts("content")
            .filter(|part| part["type"] == json!("tool_use"))
            .map(|part| (&part["name"], part["input"].clone()));
        tools.extend(
            openai
                .chain(anthropic)
                .filter_map(|(name, sent)| Some((name.as_str()?.to_string(), sent))),
        );
    }
    (steps, tools)
}

/// Every token the provider reported for the run, cached ones included.
fn tokens(ws: &Workspace, run: &str) -> Result<i64, String> {
    let usage: Option<Value> = ws.env.scalar(
        sqlx::query_scalar("SELECT usage FROM ai_runs WHERE id = $1")
            .bind(Uuid::parse_str(run).map_err(|e| e.to_string())?),
    )?;
    let usage = usage.unwrap_or_default();
    Ok([
        "input_tokens",
        "cache_read_tokens",
        "cache_write_tokens",
        "output_tokens",
    ]
    .iter()
    .filter_map(|key| usage[key].as_i64())
    .sum())
}

/// Accepts every waiting change, oldest first, as the person would.
fn accept(ws: &Workspace, seen: &mut Seen) -> Result<(), String> {
    let listed = ws.get("/ai/actions?status=proposed")?;
    listed.status(200)?;
    seen.waiting = listed.body.as_array().cloned().unwrap_or_default();
    seen.waiting.sort_by_key(|change| {
        change["created_at"]
            .as_str()
            .unwrap_or_default()
            .to_string()
    });
    for change in &seen.waiting {
        let id = change["id"].as_str().ok_or("a change has no id")?;
        let answer = ws.post(&format!("/ai/actions/{id}/apply"), json!({}))?;
        if answer.at("/status") != &json!("applied") {
            seen.refused
                .push(format!("{}: {}", change["tool"], answer.at("/error")));
        }
    }
    Ok(())
}

/// The scenario's records as the API answers them; one that is gone is what
/// the API says instead.
fn snapshot(
    ws: &Workspace,
    scenario: &Scenario,
    scene: &Scene,
) -> Result<BTreeMap<String, Value>, String> {
    scenario
        .records
        .iter()
        .map(|(kind, name, _)| {
            let record = ws.get(&format!("{}/{}", KINDS[*kind].1, scene.ids[name]))?;
            Ok((name.clone(), record.body))
        })
        .collect()
}

/// The ids of every record in the workspace, in the order of [`KINDS`].
fn ids(ws: &Workspace) -> Result<Vec<Vec<String>>, String> {
    KINDS
        .iter()
        .map(|(_, path)| {
            let table = path.trim_start_matches('/');
            ws.env.scalar(
                sqlx::query_scalar(&format!(
                    "SELECT COALESCE(array_agg(id::text), '{{}}') FROM {table} WHERE account_id = $1"
                ))
                .bind(ws.account_id),
            )
        })
        .collect()
}

fn made_since(
    ws: &Workspace,
    known: &[Vec<String>],
) -> Result<BTreeMap<String, Vec<Value>>, String> {
    let mut new = BTreeMap::new();
    for ((kind, path), (now, known)) in KINDS.iter().zip(ids(ws)?.iter().zip(known)) {
        let made = now
            .iter()
            .filter(|id| !known.contains(id))
            .map(|id| Ok(ws.get(&format!("{path}/{id}"))?.body))
            .collect::<Result<Vec<Value>, String>>()?;
        new.insert((*kind).to_string(), made);
    }
    Ok(new)
}
