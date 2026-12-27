//! The Goal keeper's daily check of the goals switched on for it
//! (`routes/goal_keeper.rs`).
use aquamarine_contract::{Env, Outcome, Resp, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::meetings::{Model, answered, expect};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case(
        "goal-keeper/off-by-default-and-within-limits",
        within_limits,
    ),
    case("goal-keeper/no-model-when-nothing-changed", nothing_changed),
    case("goal-keeper/nothing-twice", nothing_twice),
    case("goal-keeper/one-question", one_question),
    case("goal-keeper/withdrawn-hidden-and-refused", withdrawn),
    case(
        "goal-keeper/paused-removed-and-failed",
        paused_removed_failed,
    ),
    case("goal-keeper/encrypted-goals-keep-no-text", encrypted),
];

const PACK: &str = include_str!("../../../../community/agents/standing/goal-keeper.json");
const GOALS: &str = "/extensions/goals/records/goals";

struct Member<'e> {
    ws: Workspace<'e>,
    workflow: String,
    agent: String,
}

fn uuid(id: &str) -> Result<Uuid, String> {
    Uuid::parse_str(id).map_err(|e| e.to_string())
}

fn add_model(ws: &Workspace, model: &Model) -> Outcome {
    ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{}/v1", model.port), "model": "llama3", "selected": true }),
    )
    .map(|_| ())
}

/// Adds the agent and its workflow, as the "Ready-made" tab does.
fn add_agent(ws: &Workspace) -> Result<(String, String), String> {
    let pack: Value = serde_json::from_str(PACK).map_err(|e| e.to_string())?;
    let made = ws.post(
        "/settings/agents",
        json!({ "name": pack["name"], "slug": pack["slug"] }),
    )?;
    made.status(201)?;
    let agent = made.body["agents"]
        .as_array()
        .and_then(|all| all.iter().find(|a| a["name"] == pack["name"]))
        .and_then(|a| a["user_id"].as_str())
        .ok_or("no agent was added")?
        .to_string();
    let entry = &pack["workflows"][0];
    let workflow = ws.create(
        "/workflows",
        json!({ "name": entry["name"], "instructions": entry["instructions"], "starts": entry["starts"],
                "agent_id": agent, "level": pack["tier"] }),
    )?;
    Ok((agent, workflow))
}

impl<'e> Member<'e> {
    fn new(env: &'e Env, model: &Model) -> Result<Self, String> {
        let ws = env.workspace()?;
        super::extensions::install(&ws, "goals")?;
        env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
        add_model(&ws, model)?;
        let (agent, workflow) = add_agent(&ws)?;
        Ok(Self {
            ws,
            workflow,
            agent,
        })
    }

    /// A goal on a project of its own, and that project.
    fn goal(&self, title: &str) -> Result<(String, String), String> {
        let project = self.ws.create("/projects", json!({ "name": title }))?;
        let goal = self.ws.create(
            GOALS,
            json!({ "data": { "title": title, "project": format!("aquamarine/project-{project}") } }),
        )?;
        Ok((goal, project))
    }

    fn task(&self, project: &str, title: &str) -> Result<String, String> {
        self.ws
            .create("/tasks", json!({ "title": title, "project_id": project }))
    }

    fn switch(&self, goal: &str, on: bool) -> Result<Resp, String> {
        let resp = self
            .ws
            .put(&format!("/goals/{goal}/keeper"), json!({ "on": on }))?;
        resp.status(200)?;
        Ok(resp)
    }

    fn state(&self, goal: &str) -> Result<Resp, String> {
        self.ws.get(&format!("/goals/{goal}/keeper"))
    }

    /// Makes the workflow due and runs the minute job; afterwards it has
    /// `runs`, all ended.
    fn morning(&self, runs: usize) -> Outcome {
        self.ws.env.exec(
            sqlx::query(
                "UPDATE workflow_starts SET next_run_at = now() AT TIME ZONE 'UTC' - interval '1 minute' \
                 WHERE workflow_id = $1",
            )
            .bind(uuid(&self.workflow)?),
        )?;
        super::ai::workflows_job(self.ws.env)?;
        if runs == 0 {
            let listed = self.ws.get(&format!("/workflows/{}/runs", self.workflow))?;
            return listed.same("", json!([]));
        }
        super::ai::newest_run(&self.ws, &self.workflow, runs).map(|_| ())
    }

    fn waiting(&self) -> Result<Vec<Value>, String> {
        let listed = self.ws.get("/ai/actions?status=proposed")?;
        let mut all = listed.body.as_array().cloned().unwrap_or_default();
        all.sort_by_key(|a| a["created_at"].as_str().unwrap_or_default().to_string());
        Ok(all)
    }

    fn decide(&self, action: &Value, verb: &str) -> Result<Resp, String> {
        let id = action["id"].as_str().ok_or("a change has no id")?;
        self.ws.post(&format!("/ai/actions/{id}/{verb}"), json!({}))
    }

    /// Makes the goal and all tasks `days` days older.
    fn age(&self, days: i32) -> Outcome {
        for table in ["tasks", "extension_records"] {
            self.ws.env.exec(
                sqlx::query(&format!(
                    "UPDATE {table} SET created_at = created_at - make_interval(days => $2), \
                     updated_at = updated_at - make_interval(days => $2) WHERE account_id = $1"
                ))
                .bind(self.ws.account_id)
                .bind(days),
            )?;
        }
        Ok(())
    }

    fn questions(&self) -> Result<Vec<Value>, String> {
        let needs = self.ws.get("/needs")?;
        let items = needs.at("/items").as_array().cloned().unwrap_or_default();
        Ok(items
            .into_iter()
            .filter(|i| i["kind"] == "question")
            .collect())
    }
}

fn next(goal: &str, title: &str) -> (&'static str, Value) {
    (
        "tasks_create",
        json!({ "goal_id": goal, "title": title, "why": "It comes first" }),
    )
}

fn due(goal: &str, task: &str, day: &str) -> (&'static str, Value) {
    (
        "tasks_update",
        json!({ "goal_id": goal, "id": task, "due_on": day, "why": "Seeds take two weeks" }),
    )
}

fn titles(actions: &[Value]) -> Vec<&str> {
    actions
        .iter()
        .map(|a| a["arguments"]["title"].as_str().unwrap_or("-"))
        .collect()
}

/// A goal is off until it is switched on, and then only that one is read. A
/// run makes at most two suggestions for a goal and five in all, each of a
/// kind it may make, and an accepted task lands in the goal's project.
fn within_limits(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    let (garden, plan) = kim.goal("Grow vegetables")?;
    let (cello, _) = kim.goal("Learn the cello")?;
    let seeds = kim.task(&plan, "Order the seeds")?;
    let bed = kim.task(&plan, "Build the raised bed")?;
    kim.age(16)?;
    let fresh = kim.task(&plan, "Fix the tap")?;
    kim.state(&garden)?.same("/on", json!(false))?;
    kim.morning(0)?;
    expect(
        "the model was asked",
        model.times_asked(),
        model.times_asked() == 0,
    )?;

    kim.switch(&garden, true)?.same("/state", json!("ready"))?;
    model.will_call(vec![
        (
            "tasks_create",
            json!({ "goal_id": garden, "title": "Mark out the corners", "step_of": bed }),
        ),
        (
            "tasks_create",
            json!({ "goal_id": garden, "title": "Find a wrench", "step_of": fresh }),
        ),
        next(&cello, "Book a lesson"),
        (
            "tasks_create",
            json!({ "goal_id": garden, "title": "Buy soil" }),
        ),
        next(&garden, "order the seeds"),
        (
            "tasks_update",
            json!({ "goal_id": garden, "id": seeds, "due_on": "2020-01-01", "why": "Soon" }),
        ),
        ("goals_list", json!({})),
        (
            "tasks_update",
            json!({ "goal_id": garden, "id": seeds, "due_on": "2099-01-08", "why": "Soon",
                                  "scheduled_at": "2099-01-08T10:00:00Z", "title": "Mine" }),
        ),
        next(&garden, "Water the bed"),
    ]);
    kim.morning(1)?;
    for (at, text) in [
        (1, "listed with waited_days"),
        (2, "a goal this run is for"),
        (3, "say in why"),
        (4, "has a task with this title"),
        (5, "today or a later day"),
        (6, "There is no tool"),
        (8, "two suggestions wait"),
    ] {
        answered(&model, at, text)?;
    }
    let prompt = model.prompt();
    expect(
        "the goal that is off was read",
        &prompt,
        !prompt.contains("cello"),
    )?;
    let waiting = kim.waiting()?;
    let [step, day] = &waiting[..] else {
        return Err(format!("these wait: {waiting:#?}"));
    };
    expect(
        "the first step",
        step,
        step["goal"]
            == json!({ "id": garden, "reason": "“Build the raised bed” has waited 16 days" })
            && step["arguments"] == json!({ "title": "Mark out the corners", "project_id": plan }),
    )?;
    expect(
        "the due date",
        day,
        day["arguments"] == json!({ "id": seeds, "due_on": "2099-01-08" }),
    )?;
    let made = kim.decide(step, "apply")?;
    made.same("/status", json!("applied"))?;
    kim.decide(day, "apply")?
        .same("/status", json!("applied"))?;
    let task = made.at("/result/id").as_str().unwrap_or_default();
    kim.ws
        .get(&format!("/tasks/{task}"))?
        .same("/project_id", json!(plan))?;

    // Two each for two more goals, and one for the third.
    let mut goals = Vec::new();
    for title in ["Read more", "Run a race", "Paint the hall"] {
        let (goal, _) = kim.goal(title)?;
        kim.switch(&goal, true)?;
        goals.push(goal);
    }
    kim.switch(&garden, false)?;
    let calls = goals.iter().flat_map(|goal| {
        ["Alpha", "Beta"].map(|word| next(goal, &format!("{word} {}", &goal[..8])))
    });
    model.will_call(calls.collect());
    kim.morning(2)?;
    answered(&model, 5, "five suggestions")?;
    let prompt = model.prompt();
    expect(
        "the goal switched off was read",
        &prompt,
        !prompt.contains("Grow vegetables"),
    )?;
    let waiting = kim.waiting()?;
    expect("five wait", waiting.len(), waiting.len() == 5)
}

/// The model is asked once, and not again until the goal or its tasks
/// change. The check is still kept as one.
fn nothing_changed(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    let (goal, project) = kim.goal("Grow vegetables")?;
    kim.task(&project, "Order the seeds")?;
    kim.switch(&goal, true)?.same("/checked_at", Value::Null)?;
    kim.morning(1)?;
    let asked = model.times_asked();
    expect("the model was not asked", asked, asked > 0)?;
    env.exec(
        sqlx::query("UPDATE goal_keepers SET checked_at = '2020-01-01' WHERE user_id = $1")
            .bind(kim.ws.user_id),
    )?;
    kim.morning(1)?;
    expect(
        "the model was asked again",
        model.times_asked(),
        model.times_asked() == asked,
    )?;
    let state = kim.state(&goal)?;
    let checked = state
        .at("/checked_at")
        .as_str()
        .unwrap_or_default()
        .to_string();
    expect("the last check", &checked, checked.as_str() > "2026")?;
    kim.ws
        .post(&format!("/workflows/{}/run", kim.workflow), json!({}))?
        .refused(
            409,
            "No goal with Goal keeper on has changed since the last check.",
        )?;
    kim.task(&project, "Fix the tap")?;
    kim.morning(2)?;
    expect(
        "a change was missed",
        model.times_asked(),
        model.times_asked() > asked,
    )
}

/// A suggestion that waits, was dismissed or was undone doesn't come back in
/// other words, also after the agent was removed and added again.
fn nothing_twice(env: &Env) -> Outcome {
    let model = Model::start()?;
    let mut kim = Member::new(env, &model)?;
    let (goal, project) = kim.goal("Grow vegetables")?;
    let bed = kim.task(&project, "Build the raised bed")?;
    let seeds = kim.task(&project, "Order the seeds")?;
    kim.age(20)?;
    kim.switch(&goal, true)?;
    model.will_call(vec![
        (
            "tasks_create",
            json!({ "goal_id": goal, "title": "Measure the garden", "step_of": bed }),
        ),
        due(&goal, &seeds, "2099-01-08"),
    ]);
    kim.morning(1)?;
    let waiting = kim.waiting()?;
    kim.decide(&waiting[0], "reject")?
        .same("/status", json!("rejected"))?;
    kim.decide(&waiting[1], "apply")?
        .same("/status", json!("applied"))?;
    kim.decide(&waiting[1], "undo")?
        .same("/status", json!("undone"))?;
    let again = || {
        vec![
            next(&goal, "Measure the whole garden"),
            (
                "tasks_create",
                json!({ "goal_id": goal, "title": "Draw a plan", "step_of": bed }),
            ),
            due(&goal, &seeds, "2099-02-01"),
            next(&goal, "Buy soil"),
        ]
    };
    kim.age(20)?;
    kim.task(&project, "Fix the tap")?;
    model.will_call(again());
    kim.morning(2)?;
    let twice = |third: &str| {
        answered(&model, 0, "suggested before")?;
        answered(&model, 1, "suggested before")?;
        answered(&model, 2, "suggested before")?;
        answered(&model, 3, third)
    };
    twice("Waiting as change")?;
    kim.task(&project, "Ask for the compost bin")?;
    model.will_call(vec![next(&goal, "Buy the soil")]);
    kim.morning(3)?;
    answered(&model, 0, "suggested before")?;

    kim.decide(&kim.waiting()?[0], "reject")?.status(200)?;
    kim.ws
        .delete(&format!("/settings/agents/{}", kim.agent))?
        .ok()?;
    kim.state(&goal)?.same("/state", json!("removed"))?;
    (kim.agent, kim.workflow) = add_agent(&kim.ws)?;
    kim.state(&goal)?.same("/state", json!("ready"))?;
    let texts = kim.state(&goal)?.pluck("/earlier", "text");
    expect(
        "the earlier suggestions",
        &texts,
        texts == [json!("Buy soil"), json!("Measure the garden")],
    )?;
    kim.task(&project, "Sweep the path")?;
    model.will_call(again());
    kim.morning(1)?;
    twice("suggested before")
}

/// After a week without progress one question waits, for one goal at a time.
/// The answer is kept with the goal and given to the next run.
fn one_question(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    let (cello, project) = kim.goal("Learn the cello")?;
    let (race, _) = kim.goal("Run a race")?;
    kim.switch(&cello, true)?;
    kim.switch(&race, true)?;
    let ask = |goal: &str| {
        (
            "goals_ask",
            json!({ "goal_id": goal, "options": ["Book a lesson", "Practise on Sunday"] }),
        )
    };
    kim.age(6)?;
    model.will_call(vec![ask(&cello)]);
    kim.morning(1)?;
    answered(&model, 0, "may not ask")?;
    kim.age(1)?;
    model.will_call(vec![ask(&cello), ask(&race), next(&cello, "Tune it")]);
    kim.morning(2)?;
    answered(&model, 0, "Asked")?;
    answered(&model, 1, "waits already")?;
    answered(&model, 2, "you asked about it")?;
    let questions = kim.questions()?;
    let [question] = &questions[..] else {
        return Err(format!("these wait: {questions:?}"));
    };
    expect(
        "the question",
        question,
        question["question"]
            == json!({ "text": "Nothing has moved on “Learn the cello” for a week. What comes next?",
                       "options": ["Book a lesson", "Practise on Sunday"], "goal_id": cello })
            && question["workflow_name"] == json!("Goal keeper"),
    )?;
    // Another goal changes; the question still waits, so none is added.
    kim.ws
        .patch(
            &format!("{GOALS}/{race}"),
            json!({ "data": { "why": "Fun" } }),
        )?
        .status(200)?;
    model.will_call(vec![ask(&race)]);
    kim.morning(3)?;
    answered(&model, 0, "waits already")?;

    kim.switch(&cello, false)?;
    expect(
        "a question of a goal that is off",
        kim.questions()?,
        kim.questions()?.is_empty(),
    )?;
    kim.switch(&cello, true)?;
    let answers = format!("/goals/{cello}/keeper/answers");
    let answer = json!({ "run_id": question["id"], "text": "Scales first" });
    kim.ws.post(&answers, answer.clone())?.status(204)?;
    kim.ws
        .post(&answers, answer)?
        .refused(409, "This question was already answered or dismissed.")?;
    expect(
        "an answered question",
        kim.questions()?,
        kim.questions()?.is_empty(),
    )?;
    kim.state(&cello)?.same(
        "/earlier",
        json!([{ "text": "Scales first", "due_on": null, "outcome": "answered" }]),
    )?;
    // The answer counts as progress, so the goal isn't asked about again.
    model.will_call(vec![ask(&cello)]);
    kim.task(&project, "Oil the pegs")?;
    kim.morning(4)?;
    answered(&model, 0, "may not ask")?;
    let prompt = model.prompt();
    expect(
        "the answer was not given",
        &prompt,
        prompt.contains("Scales first"),
    )
}

/// What waits for a goal is hidden while its switch is off, withdrawn once
/// it is finished or deleted, and refused once the task changed.
fn withdrawn(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    let (goal, project) = kim.goal("Grow vegetables")?;
    let seeds = kim.task(&project, "Order the seeds")?;
    let tap = kim.task(&project, "Fix the tap")?;
    kim.switch(&goal, true)?;
    model.will_call(vec![
        due(&goal, &seeds, "2099-01-08"),
        due(&goal, &tap, "2099-01-09"),
    ]);
    kim.morning(1)?;
    let waiting = kim.waiting()?;
    expect("two wait", waiting.len(), waiting.len() == 2)?;

    kim.switch(&goal, false)?;
    expect(
        "changes of a goal that is off",
        kim.waiting()?,
        kim.waiting()?.is_empty(),
    )?;
    kim.ws.get("/needs")?.same("/count", json!(0))?;
    kim.switch(&goal, true)?;
    expect("they wait again", kim.waiting()?, kim.waiting()?.len() == 2)?;

    kim.ws
        .patch(
            &format!("/tasks/{seeds}"),
            json!({ "due_on": "2098-05-05" }),
        )?
        .status(200)?;
    kim.decide(&waiting[0], "apply")?
        .refused(409, "The task has a due date already.")?;
    kim.ws
        .post(&format!("/tasks/{tap}/complete"), json!({}))?
        .status(200)?;
    kim.decide(&waiting[1], "apply")?
        .refused(409, "The task is finished.")?;

    let status = |status: &str| {
        kim.ws.patch(
            &format!("{GOALS}/{goal}"),
            json!({ "data": { "status": status } }),
        )
    };
    status("done")?.status(200)?;
    kim.ws.get("/needs")?.same("/count", json!(0))?;
    kim.decide(&waiting[0], "apply")?
        .refused(409, "This change was already replaced.")?;
    let asked = model.times_asked();
    kim.morning(1)?;
    expect(
        "a finished goal was read",
        model.times_asked(),
        model.times_asked() == asked,
    )?;

    // Active again, it is read again, and a withdrawn suggestion can come.
    kim.ws
        .patch(
            &format!("{GOALS}/{goal}"),
            json!({ "data": { "status": null } }),
        )?
        .status(200)?;
    model.will_call(vec![next(&goal, "Buy soil")]);
    kim.morning(2)?;
    let waiting = kim.waiting()?;
    expect(
        "one waits",
        titles(&waiting),
        titles(&waiting) == ["Buy soil"],
    )?;
    kim.ws.delete(&format!("{GOALS}/{goal}"))?.status(204)?;
    expect(
        "changes of a deleted goal",
        kim.waiting()?,
        kim.waiting()?.is_empty(),
    )?;
    kim.state(&goal)?.status(404)
}

/// A second agent is refused, and the goal says when its keeper can't run or
/// its last check failed.
fn paused_removed_failed(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    let (goal, _) = kim.goal("Grow vegetables")?;
    let (second, _) = kim.goal("Learn the cello")?;
    kim.switch(&goal, true)?;
    kim.switch(&second, true)?;
    kim.ws
        .post(
            "/settings/agents",
            json!({ "name": "Another", "slug": "goal-keeper" }),
        )?
        .refused(422, "You already have this agent")?;
    let level = |level: &str| {
        kim.ws.patch(
            &format!("/workflows/{}", kim.workflow),
            json!({ "level": level }),
        )
    };
    level("off")?.status(200)?;
    kim.state(&goal)?.same("/state", json!("paused"))?;
    level("ask")?.status(200)?;
    kim.state(&goal)?.same("/state", json!("ready"))?;

    env.exec(sqlx::query("DELETE FROM ai_providers WHERE user_id = $1").bind(kim.ws.user_id))?;
    kim.state(&goal)?.same("/state", json!("no_model"))?;
    env.exec(
        sqlx::query(
            "UPDATE workflow_starts SET next_run_at = now() AT TIME ZONE 'UTC' - interval '1 minute' \
             WHERE workflow_id = $1",
        )
        .bind(uuid(&kim.workflow)?),
    )?;
    super::ai::workflows_job(env)?;
    let state = kim.state(&goal)?;
    state.same("/failed", json!(true))?;
    expect(
        "the failed check",
        state.at("/checked_at"),
        state.at("/checked_at").is_string(),
    )?;

    add_model(&kim.ws, &model)?;
    kim.ws
        .delete(&format!("/workflows/{}", kim.workflow))?
        .status(204)?;
    kim.state(&second)?.same("/state", json!("removed"))
}

/// Once goals are end-to-end encrypted, nothing of them stays readable on
/// the server, and no run is made.
fn encrypted(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    let (goal, project) = kim.goal("Zucchini zeal")?;
    let (asked, _) = kim.goal("Zither zest")?;
    let task = kim.task(&project, "Order the seeds")?;
    kim.age(20)?;
    kim.switch(&goal, true)?;
    kim.switch(&asked, true)?;
    model.will_call(vec![
        next(&goal, "Zebra fence"),
        (
            "tasks_create",
            json!({ "goal_id": goal, "title": "Zoom in", "step_of": task }),
        ),
        (
            "goals_ask",
            json!({ "goal_id": asked, "options": ["Zigzag"] }),
        ),
    ]);
    kim.morning(1)?;
    let question = kim.questions()?.pop().ok_or("no question waits")?;
    kim.ws
        .post(
            &format!("/goals/{asked}/keeper/answers"),
            json!({ "run_id": question["id"], "text": "Zen" }),
        )?
        .status(204)?;
    kim.decide(&kim.waiting()?[0], "reject")?.status(200)?;

    super::keys::encrypt(env, &kim.ws, "goals", "goals")?;
    let left: Vec<String> = env.scalar(
        sqlx::query_scalar(
            "SELECT COALESCE(array_agg(t.text), '{}') FROM ( \
               SELECT to_jsonb(r)::text AS text FROM ai_runs r WHERE r.account_id = $1 \
               UNION ALL SELECT to_jsonb(a)::text FROM ai_actions a WHERE a.account_id = $1 \
               UNION ALL SELECT to_jsonb(k)::text FROM goal_keepers k WHERE k.account_id = $1) t \
             WHERE t.text ~ 'Z(ucchini|ither|ebra|oom|igzag|en)'",
        )
        .bind(kim.ws.account_id),
    )?;
    expect("text of the goals is left", &left, left.is_empty())?;
    kim.state(&goal)?.same("/state", json!("encrypted"))?;
    expect(
        "changes still wait",
        kim.waiting()?,
        kim.waiting()?.is_empty(),
    )?;
    let before = model.times_asked();
    kim.morning(1)?;
    expect(
        "the model was asked",
        model.times_asked(),
        model.times_asked() == before,
    )
}
