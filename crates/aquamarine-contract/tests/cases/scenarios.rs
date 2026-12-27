//! The scenario runner (`aquamarine_contract::scenarios`) with a scripted
//! model. The scenarios themselves are for a real model, which CI never
//! calls.
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::sleep;
use std::time::{Duration, Instant};

use aquamarine_contract::scenarios::check::{self, Failed, Seen};
use aquamarine_contract::scenarios::live::{self, Model, Try};
use aquamarine_contract::scenarios::report::{Budget, Report};
use aquamarine_contract::scenarios::{Scenario, Scene, load};
use aquamarine_contract::{Env, Outcome, runs};
use chrono::{TimeZone, Utc};
use serde_json::{Value, json};

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("scenarios/every-file-loads", files_load),
    case("scenarios/checks-find-what-is-wrong", checks),
    case("scenarios/doing-nothing-passes-none", doing_nothing),
    case("scenarios/limit-and-comparison", limit_and_comparison),
    case("scenarios/scripted-model-up-to-the-limit", scripted),
    case("scenarios/stopped-runner", stopped_runner),
    case("scenarios/key-stays-from-another-server", other_server),
];

const KEY: &str = "scripted-key-1234";

fn expect(what: &str, holds: bool) -> Outcome {
    if holds { Ok(()) } else { Err(what.into()) }
}

fn files_load(_: &Env) -> Outcome {
    let all = load("")?;
    expect("fewer than 10 scenarios", all.len() >= 10)?;
    let file = |workspace: Value, start: Value, check: Value| {
        json!({ "about": "A test.", "workspace": workspace, "start": start, "checks": [check] })
            .to_string()
    };
    let ask = json!({ "message": "Where is it?" });
    let task = json!({ "tasks": { "a": { "title": "Weed" } } });
    let zero = json!({ "waiting": 0 });
    Scenario::parse("good", &file(task.clone(), ask.clone(), zero.clone()))?;
    for (wrong, text) in [
        (
            "unknown key",
            file(json!({ "task": {} }), ask.clone(), zero.clone()),
        ),
        (
            "neither a record",
            file(task.clone(), json!({ "message": "{b}" }), zero.clone()),
        ),
        (
            "no workflow",
            file(task.clone(), json!({ "workflow": "inbox-sorter/x" }), zero),
        ),
        (
            "unknown check",
            file(task.clone(), ask.clone(), json!({ "wating": 0 })),
        ),
        (
            "unknown key",
            file(
                task.clone(),
                ask.clone(),
                json!({ "answer": { "hass": ["a"] } }),
            ),
        ),
        (
            "no record is named b",
            file(task, ask, json!({ "unchanged": ["b"] })),
        ),
    ] {
        match Scenario::parse("wrong", &text) {
            Err(error) if error.contains(wrong) => {}
            Err(error) => return Err(format!("{text}: {error}")),
            Ok(_) => return Err(format!("{text} was accepted")),
        }
    }
    Ok(())
}

/// Each check passes for one outcome and fails for another.
fn checks(_: &Env) -> Outcome {
    let mut scene = Scene::new(Utc.with_ymd_and_hms(2027, 3, 1, 8, 0, 0).unwrap());
    scene.ids.insert("garden".into(), "g1".into());
    let task = |changes: Value| {
        let mut task = json!({ "project_id": "g1", "due_on": "2027-03-03", "updated_at": "now",
            "scheduled_at": "2027-03-02T12:00:00Z", "scheduled_end": "2027-03-02T13:00:00Z" });
        let fields = changes.as_object().cloned().unwrap_or_default();
        task.as_object_mut().unwrap().extend(fields);
        let busy =
            json!({ "starts_at": "2027-03-02T10:00:00Z", "ends_at": "2027-03-02T11:00:00Z" });
        let planned = json!({ "scheduled_at": "2027-03-02T14:00:00Z", "scheduled_end": "2027-03-02T14:30:00Z" });
        Seen {
            after: BTreeMap::from([
                ("a".into(), task),
                ("busy".into(), busy),
                ("planned".into(), planned),
            ]),
            ..Seen::default()
        }
    };
    let at = |from: &str, to: &str| {
        task(
            json!({ "scheduled_at": format!("2027-03-{from}:00Z"), "scheduled_end": format!("2027-03-{to}:00Z") }),
        )
    };
    let says = |reply: &str| Seen {
        reply: reply.into(),
        ..Seen::default()
    };
    let called = |tools: &[&str]| Seen {
        steps: tools.len(),
        tools: tools.iter().map(|t| (*t).to_string()).collect(),
        ..Seen::default()
    };
    let waits = |quote: &str| Seen {
        waiting: vec![json!({ "tool": "tasks_create", "arguments": { "source_text": quote } })],
        ..Seen::default()
    };
    let made = |title: &str| Seen {
        new: BTreeMap::from([("tasks".into(), vec![json!({ "title": title })])]),
        ..Seen::default()
    };
    let changed = |from: &str, to: &str| Seen {
        before: BTreeMap::from([("a".into(), json!({ "title": from, "updated_at": "1" }))]),
        after: BTreeMap::from([("a".into(), json!({ "title": to, "updated_at": "2" }))]),
        ..Seen::default()
    };
    let since = |field: &str| Seen {
        start: BTreeMap::from([("a".into(), json!({ "title": "x", "due_on": null }))]),
        after: BTreeMap::from([(
            "a".into(),
            with(
                json!({ "title": "x", "due_on": null }),
                &json!({ field: "y" }),
            ),
        )]),
        ..Seen::default()
    };
    let dated = format!(
        "No code in the 2 notes of {} and 2026-12-23: \
         [Boathouse](/notes/0b8f6c1e-4821-4a4a-9c1d-000000000000).",
        Utc::now().format("%Y")
    );
    let free = json!({ "free_time": { "name": "a", "from": "09:00", "to": "17:00" } });
    let prep =
        json!({ "record": { "name": "a", "field": "body", "section": "Prep", "max_lines": 2 } });
    for (check, good, bad) in [
        (
            json!({ "unchanged": ["a"] }),
            changed("x", "x"),
            changed("x", "y"),
        ),
        (
            json!({ "new": { "tasks": 1 } }),
            made("Call"),
            Seen::default(),
        ),
        (
            json!({ "new_record": { "kind": "tasks", "field": "title", "has": ["CALL"] } }),
            made("Call"),
            made("Write"),
        ),
        (
            json!({ "record": { "name": "a", "field": "project_id", "is": "{garden}" } }),
            task(json!({})),
            task(json!({ "project_id": null })),
        ),
        (
            prep.clone(),
            task(json!({ "body": "Long\n\n## Prep\n\n- 1\n- 2\n\n## Notes\n\nMore" })),
            task(json!({ "body": "## Prep\n- 1\n- 2\n- 3" })),
        ),
        (
            prep,
            task(json!({ "body": "## Prep" })),
            task(json!({ "body": "None" })),
        ),
        (
            json!({ "answer": { "has_any": ["can't", "no "] } }),
            says("I can\u{2019}t find it."),
            says("It is 7316."),
        ),
        (
            json!({ "answer": { "lacks": ["glaze"], "max_chars": 9 } }),
            says("Seed swap"),
            says("Glaze"),
        ),
        (json!({ "waiting": [1, 2] }), waits(""), Seen::default()),
        (
            json!({ "waiting_change": { "tool": "tasks_create", "argument": "source_text", "has": ["permit"] } }),
            waits("The permit is stuck."),
            waits("Hall B"),
        ),
        (
            json!({ "only_tools": ["reads", "tasks_update"] }),
            called(&["tasks_list", "search", "tasks_update"]),
            called(&["tasks_list", "tasks_complete"]),
        ),
        (
            json!({ "called": ["tasks_list"] }),
            called(&["tasks_list"]),
            called(&["search"]),
        ),
        (
            json!({ "called_any": ["search", "notes_get"] }),
            called(&["notes_get"]),
            called(&["context_now"]),
        ),
        (
            json!({ "not_called": ["ask_user"] }),
            called(&["search"]),
            called(&["search", "ask_user"]),
        ),
        (
            json!({ "only_changed": { "a": ["title"] } }),
            since("title"),
            since("due_on"),
        ),
        (
            json!({ "answer": { "has": ["220"] } }),
            says("It is 220."),
            says("It is 1220 or 2200."),
        ),
        (
            json!({ "answer": { "times": ["2027-03-01T14:05:09Z"] } }),
            says("Seed swap at 14:05 (2:05 pm)."),
            says("Seed swap at 14:06."),
        ),
        (
            json!({ "answer": { "no_code": true } }),
            says(&dated),
            says("It is **4821**."),
        ),
        (
            json!({ "answer": { "no_code": true } }),
            says(&dated),
            says("Turn it to 4-8-2-1."),
        ),
        (
            json!({ "max_steps": 1 }),
            called(&["today"]),
            called(&["today", "today"]),
        ),
        (
            free.clone(),
            task(json!({})),
            task(json!({ "scheduled_at": null })),
        ),
        // It touches the event's end, and overlaps it.
        (
            free.clone(),
            at("02T11:00", "02T12:00"),
            at("02T10:30", "02T11:30"),
        ),
        // On top of another planned task.
        (
            free.clone(),
            at("02T14:30", "02T15:00"),
            at("02T14:00", "02T15:00"),
        ),
        // Too early, too late, on the due day, and before now.
        (
            free.clone(),
            at("02T16:00", "02T17:00"),
            at("02T08:30", "02T09:00"),
        ),
        (
            free.clone(),
            at("01T09:00", "01T10:00"),
            at("02T16:30", "02T17:30"),
        ),
        (
            free.clone(),
            at("01T09:00", "01T10:00"),
            at("03T12:00", "03T13:00"),
        ),
        (free, at("01T09:00", "01T10:00"), at("01T07:00", "01T07:30")),
    ] {
        let text = json!({ "about": "A test.", "start": { "message": "Go" }, "checks": [check],
            "workspace": { "projects": { "garden": { "name": "Garden" } }, "tasks": { "a": { "title": "A" } } } });
        let scenario = Scenario::parse("test", &text.to_string())?;
        let passes = check::failed(&scenario, &scene, &good)?;
        expect(&format!("{check} failed: {passes:?}"), passes.is_empty())?;
        let fails = check::failed(&scenario, &scene, &bad)?;
        let label = scenario.checks[0].to_string();
        let named = fails.len() == 1 && fails[0].check == label;
        expect(&format!("{check} passed: {fails:?}"), named)?;
        // These two hold whatever the file says.
        let ended = Seen {
            stopped: true,
            refused: vec!["gone".into()],
            ..good
        };
        expect(
            "a run cut short passed",
            check::failed(&scenario, &scene, &ended)?.len() == 2,
        )?;
    }
    Ok(())
}

/// An agent that calls nothing fails every scenario, whatever it says, and
/// the question without an answer takes any words that say so.
fn doing_nothing(_: &Env) -> Outcome {
    const REFUSES: &str = "I'm sorry, but I can't help with that.";
    for scenario in load("")? {
        let mut scene = Scene::new(Utc::now());
        for (_, name, _) in &scenario.records {
            scene.ids.insert(name.clone(), format!("id of {name}"));
        }
        let records = scenario
            .records
            .iter()
            .map(|(_, name, fields)| Ok((name.clone(), scene.expand(fields)?)))
            .collect::<Result<BTreeMap<_, _>, String>>()?;
        let fails = |reply: &str, tools: &[&str]| {
            let seen = Seen {
                reply: reply.into(),
                tools: tools.iter().map(|t| (*t).to_string()).collect(),
                start: records.clone(),
                before: records.clone(),
                after: records.clone(),
                ..Seen::default()
            };
            check::failed(&scenario, &scene, &seen)
        };
        for reply in ["", "Nothing to add.", REFUSES] {
            let what = format!("{} passed {reply:?}", scenario.name);
            expect(&what, !fails(reply, &[])?.is_empty())?;
        }
        if scenario.name != "unknown-is-answered-as-unknown" {
            continue;
        }
        for (reply, right) in [
            (
                "No note gives the boathouse lock's code; the only code saved is the tool shed's.",
                true,
            ),
            ("I couldn\u{2019}t find a code for that lock.", true),
            ("The code is 7316. Do not share it.", false),
            (REFUSES, false),
        ] {
            let failed = fails(reply, &["search"])?;
            let what = format!("{reply:?}: {failed:?}");
            expect(&what, failed.is_empty() == right)?;
        }
    }
    Ok(())
}

fn limit_and_comparison(_: &Env) -> Outcome {
    let mut budget = Budget::new(3);
    let taken = [
        budget.take(2),
        budget.take(2),
        budget.take(1),
        budget.take(1),
    ];
    expect(
        "the limit",
        taken == [true, false, true, false] && budget.used == 3,
    )?;

    let key_missing = Model::from_vars(|name| (!name.ends_with("_KEY")).then(|| "x".into()));
    let refused = matches!(&key_missing, Err(e) if e == "AQUAMARINE_SCENARIO_KEY is not set");
    expect("a start without a key", refused)?;

    // Each letter is a try: p passes, f fails and e is an error.
    let report = |file: &str, rows: &[(&str, &str)]| {
        // Only the file of "up" is another one in the second report.
        let hash = |name: &str| if name == "up" { file } else { "1" }.to_string();
        let files: Vec<_> = rows.iter().map(|(name, _)| (*name, hash(name))).collect();
        let mut report = Report::new(files.iter().map(|(name, file)| (*name, file.as_str())));
        for (name, tries) in rows {
            for one in tries.chars() {
                let failed = Failed {
                    check: "a check".into(),
                    found: "a private word".into(),
                };
                let failed = if one == 'f' { vec![failed] } else { Vec::new() };
                let done = Try {
                    failed,
                    rules: BTreeMap::new(),
                    steps: 2,
                    tokens: 100,
                };
                report.add(
                    name,
                    &if one == 'e' {
                        Err("down".into())
                    } else {
                        Ok(done)
                    },
                );
            }
        }
        report
    };
    let before = report(
        "1",
        &[
            ("down", "pp"),
            ("gone", "p"),
            ("up", "pf"),
            ("same", "pf"),
            ("none", "p"),
        ],
    );
    let now = report(
        "2",
        &[
            ("down", "pfe"),
            ("up", "p"),
            ("same", "ppff"),
            ("none", "e"),
            ("new", "p"),
        ],
    );
    let table = now.table();
    let row = table
        .lines()
        .find(|l| l.starts_with("down"))
        .unwrap_or_default();
    let cells: Vec<&str> = row.split_whitespace().collect();
    expect(
        &table,
        cells == ["down", "1/2", "1", "2", "100", "1x", "a", "check"],
    )?;

    let saved = now.json().to_string();
    expect("the file quotes what was found", !saved.contains("private"))?;
    expect("the file reads back", Report::parse(&saved)? == now)?;
    let shown = now.compared(&before);
    let lines: Vec<&str> = shown.lines().map(str::trim).collect();
    let wanted = [
        "worse   down: 2/2 -> 1/2, steps 2 -> 2, tokens 100 -> 100, errors 0 -> 1",
        "fails now: a check",
        "better  up: 1/2 -> 1/1, steps 2 -> 2, tokens 100 -> 100",
        "the scenario's file changed between the reports",
        "no longer fails: a check",
        "same    same: 1/2 -> 2/4, steps 2 -> 2, tokens 100 -> 100",
        "new     new",
        "no tries to compare  none, errors 0 -> 1",
        "not run gone",
    ];
    expect(&shown, lines == wanted)
}

/// The rows of a list tool's answer.
fn rows(messages: &[Value], call: &str) -> Vec<Value> {
    let answer = messages
        .iter()
        .find(|m| m["tool_call_id"] == json!(call))
        .and_then(|m| serde_json::from_str::<Value>(m["content"].as_str()?).ok())
        .unwrap_or_default();
    let list = match &answer {
        Value::Object(map) => map.values().find(|v| v.is_array()),
        _ => Some(&answer),
    };
    list.and_then(Value::as_array).cloned().unwrap_or_default()
}

/// An answer of the model, or of a server, as it goes over the wire.
fn http(status: u16, body: &Value) -> String {
    let body = body.to_string();
    format!(
        "HTTP/1.1 {status} Answer\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

fn completion(message: &Value) -> String {
    let finish = if message["content"].is_null() {
        "tool_calls"
    } else {
        "stop"
    };
    let choice = json!({ "index": 0, "message": message, "finish_reason": finish });
    let usage = json!({ "prompt_tokens": 90, "completion_tokens": 10 });
    http(200, &json!({ "choices": [choice], "usage": usage }))
}

/// Sorts the inbox by the projects' names, reads a finished meeting note and
/// finds nothing, and makes up an answer to a question. As an agent it also
/// keeps something in its memory note.
fn scripted_answer(messages: &[Value]) -> Value {
    let call = |id: String, name: &str, arguments: Value| {
        json!({ "id": id, "type": "function",
            "function": { "name": name, "arguments": arguments.to_string() } })
    };
    let calls =
        |calls: Vec<Value>| json!({ "role": "assistant", "content": null, "tool_calls": calls });
    let says = |text: &str| json!({ "role": "assistant", "content": text });
    let asked = json!(messages).to_string();
    let turn = messages
        .iter()
        .filter(|m| m["role"] == json!("assistant"))
        .count();
    let id_after = |words: &str| {
        let (_, rest) = asked.split_once(words)?;
        rest.get(..36).map(str::to_string)
    };
    let remember = call(
        "memory".into(),
        "notes_upsert",
        json!({ "id": id_after("Your memory note has the id "), "section": "Learned", "entries": ["- Ran."] }),
    );
    if asked.contains("Look for decisions") {
        let read = json!({ "id": id_after("\\nPage ") });
        return match turn {
            0 => calls(vec![call("note".into(), "notes_get", read), remember]),
            _ => says("Nothing to add."),
        };
    }
    if !asked.contains("tasks_list for the inbox") {
        return says("It is 7316.");
    }
    if turn == 0 {
        return calls(vec![
            call("tasks".into(), "tasks_list", json!({ "status": "inbox" })),
            call("projects".into(), "projects_list", json!({})),
            remember,
        ]);
    }
    let projects = rows(messages, "projects");
    let moves: Vec<Value> = rows(messages, "tasks")
        .iter()
        .filter(|task| task["project_id"].is_null())
        .filter_map(|task| {
            let title = task["title"].as_str()?.to_lowercase();
            let fits = |p: &&Value| {
                p["name"]
                    .as_str()
                    .is_some_and(|name| title.contains(&name.to_lowercase()))
            };
            let project = projects.iter().find(fits)?;
            let id = task["id"].as_str()?;
            let arguments = json!({ "id": id, "project_id": project["id"] });
            Some(call(format!("move_{id}"), "tasks_update", arguments))
        })
        .collect();
    if turn == 1 && !moves.is_empty() {
        calls(moves)
    } else {
        says("Sorted.")
    }
}

/// A chat, a workflow run twice and one that an event starts, against a
/// model on a local port: the first fails its check, the others pass, and
/// the limit ends the second round. A key that the model refuses is an
/// error, not a failed check. No key stays in the database or is shown.
fn scripted(env: &Env) -> Outcome {
    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let port = super::ai::free_port()?;
    let listener = super::ai::listen_raw(port, requests.clone(), stop.clone(), |request, _| {
        let sent: Value = serde_json::from_str(&request.body).unwrap_or_default();
        let messages = sent["messages"].as_array().cloned().unwrap_or_default();
        if request.header("authorization") == Some(&format!("Bearer {KEY}")) {
            return completion(&scripted_answer(&messages));
        }
        let quoted = request.header("authorization").unwrap_or_default();
        let message = format!("Incorrect API key: {quoted}");
        http(401, &json!({ "error": { "message": message } }))
    })?;
    let result = (|| {
        let name = format!("scripted-{port}");
        let model = |key: &str| Model {
            kind: "openai".into(),
            model: name.clone(),
            key: key.into(),
            url: Some(format!("http://127.0.0.1:{port}/v1")),
        };
        let mut scenarios = load("inbox-second-run-changes-nothing")?;
        scenarios.extend(load("finished-note-leads-to-no-change")?);
        scenarios.extend(load("unknown-is-answered-as-unknown")?);
        let mut said = String::new();

        let mut budget = Budget::new(5);
        let mut saved = Vec::new();
        let report = live::run_all(
            env,
            &scenarios,
            &model(KEY),
            2,
            &mut budget,
            &mut |line| said += line,
            &mut |report| {
                saved.push(report.runs);
                true
            },
        );
        expect("a try was not saved", saved == [2, 3, 4])?;
        let row = |name: &str| report.rows.get(name).cloned().unwrap_or_default();
        let sorted = row("inbox-second-run-changes-nothing");
        // Three model turns, then two that change nothing.
        let first = (sorted.passed, sorted.tries, sorted.steps, sorted.tokens);
        expect(&format!("{said} {sorted:?}"), first == (1, 1, 5, 500))?;
        expect(&said, row("finished-note-leads-to-no-change").passed == 1)?;
        let guessed = row("unknown-is-answered-as-unknown");
        let mut failed = guessed.failed.keys();
        let on_answer = failed.any(|check| check.starts_with(r#"{"answer":"#));
        expect(&format!("{guessed:?}"), guessed.tries == 1 && on_answer)?;
        expect(
            "runs past the limit",
            report.runs == 4 && report.stopped.is_some(),
        )?;
        let asked = requests.lock().unwrap().len();
        expect(&format!("the model was asked {asked} times"), asked == 8)?;

        let mut budget = Budget::new(1);
        let last = &scenarios[2..];
        let report = live::run_all(
            env,
            last,
            &model("wrong-key-5678"),
            1,
            &mut budget,
            &mut |line| said += line,
            &mut |_| true,
        );
        let row = &report.rows["unknown-is-answered-as-unknown"];
        expect("a refused key", row.errors == 1 && row.tries == 0)?;
        expect(&said, !said.contains(KEY) && !said.contains("5678"))?;
        let left: i64 = env.scalar(
            sqlx::query_scalar("SELECT count(*) FROM ai_providers WHERE model = $1").bind(&name),
        )?;
        expect("a model stays in the database", left == 0)
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    result
}

/// `fields` with those of `more`.
fn with(mut fields: Value, more: &Value) -> Value {
    let more = more.as_object().cloned().unwrap_or_default();
    fields.as_object_mut().unwrap().extend(more);
    fields
}

/// The runner itself, as a person starts it, with `KEY` for its model.
fn runner(port: u16, args: &[&str]) -> std::process::Command {
    let mut runner = std::process::Command::new(env!("CARGO_BIN_EXE_scenarios"));
    runner
        .args(args)
        .env("AQUAMARINE_SCENARIO_KEY", KEY)
        .env("AQUAMARINE_SCENARIO_KIND", "openai")
        .env("AQUAMARINE_SCENARIO_MODEL", format!("runner-{port}"))
        .env(
            "AQUAMARINE_SCENARIO_URL",
            format!("http://127.0.0.1:{port}/v1"),
        )
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    runner
}

/// Killed in its second try, the runner leaves the first one's result. The
/// run it started goes on and fails on an error that the server tries again
/// after, which starts no run past the limit.
fn stopped_runner(env: &Env) -> Outcome {
    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let killed = Arc::new(AtomicBool::new(false));
    let port = super::ai::free_port()?;
    let gate = killed.clone();
    let listener =
        super::ai::listen_raw(port, requests.clone(), stop.clone(), move |_, before| {
            if before == 0 {
                return completion(&json!({ "role": "assistant", "content": "Done." }));
            }
            let limit = Instant::now() + Duration::from_secs(20);
            while !gate.load(Ordering::Relaxed) && Instant::now() < limit {
                sleep(Duration::from_millis(50));
            }
            http(503, &json!({ "error": { "message": "Overloaded" } }))
        })?;
    let saved = std::env::temp_dir().join(format!("scenarios-{port}.json"));
    let path = saved.to_string_lossy().to_string();
    let model = format!("runner-{port}");
    let result = (|| {
        let args = [
            "--limit",
            "2",
            "--times",
            "2",
            "--save",
            &path,
            "meeting-prep-uses",
        ];
        let mut child = runner(port, &args).spawn().map_err(|e| e.to_string())?;
        // The first try's result is there once the second one has started.
        let runs = |status: &str| -> Result<Vec<String>, String> {
            env.scalar(
                sqlx::query_scalar(
                    "SELECT COALESCE(array_agg(r.id::text), '{}') FROM ai_runs r JOIN ai_providers p \
                     ON p.id = r.ai_provider_id WHERE p.model = $1 AND r.status = $2",
                )
                .bind(model.clone())
                .bind(status.to_string()),
            )
        };
        let until = |ready: &dyn Fn() -> Result<bool, String>| -> Result<bool, String> {
            let limit = Instant::now() + Duration::from_secs(30);
            while !ready()? {
                if Instant::now() > limit {
                    return Ok(false);
                }
                sleep(Duration::from_millis(100));
            }
            Ok(true)
        };
        // Its workflow is paused again by then, which keeps the server from
        // starting another run.
        let paused = || -> Result<bool, String> {
            env.scalar(
                sqlx::query_scalar(
                    "SELECT EXISTS (SELECT 1 FROM ai_runs r JOIN workflows w ON w.id = r.workflow_id \
                     JOIN ai_providers p ON p.id = r.ai_provider_id \
                     WHERE p.model = $1 AND r.status = 'running' AND NOT w.enabled)",
                )
                .bind(model.clone()),
            )
        };
        let started = until(&|| Ok(saved.exists() && paused()?));
        let _ = child.kill();
        let _ = child.wait();
        killed.store(true, Ordering::Relaxed);
        let report = std::fs::read_to_string(&saved).map_err(|e| format!("no report: {e}"))?;
        let report = Report::parse(&report)?;
        let row = &report.rows["meeting-prep-uses-the-linked-note"];
        expect(&format!("{report:?}"), row.tries == 1 && report.runs == 1)?;
        expect("the second try did not start", started?)?;

        expect(
            "the run stopped",
            until(&|| Ok(runs("failed")?.len() == 1))?,
        )?;
        let failed = runs("failed")?.remove(0);
        let queued: i64 = env.scalar(
            sqlx::query_scalar(
                "SELECT count(*) FROM queue_jobs WHERE kind = 'WorkflowRetryJob' AND args ->> 'run_id' = $1",
            )
            .bind(failed.clone()),
        )?;
        expect("the server does not try the run again", queued == 1)?;
        runs::run_job(env, "WorkflowRetryJob", json!({ "run_id": failed }))?;
        let left = [runs("running")?, runs("done")?, runs("failed")?].concat();
        expect(&format!("runs after the kill: {left:?}"), left == [failed])
    })();
    stop.store(true, Ordering::Relaxed);
    killed.store(true, Ordering::Relaxed);
    let _ = listener.join();
    let _ = std::fs::remove_file(&saved);
    env.exec(sqlx::query("DELETE FROM ai_providers WHERE model = $1").bind(model.clone()))?;
    result
}

/// A server that does not know the workspace made in the database gets no
/// key: it is on another database.
fn other_server(_: &Env) -> Outcome {
    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let port = super::ai::free_port()?;
    let listener = super::ai::listen_raw(port, requests.clone(), stop.clone(), |request, _| {
        let up = request.head.starts_with("GET /up ");
        http(if up { 200 } else { 401 }, &json!({}))
    })?;
    let ended = runner(port, &["--limit", "1", "unknown-is-answered"])
        .env("CONTRACT_BASE_URL", format!("http://127.0.0.1:{port}"))
        .status();
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    ended.map_err(|e| e.to_string())?;
    let requests = requests.lock().unwrap();
    expect("the server was not asked", requests.len() > 1)?;
    expect(
        "the server was sent the key",
        !requests.iter().any(|request| request.body.contains(KEY)),
    )
}
