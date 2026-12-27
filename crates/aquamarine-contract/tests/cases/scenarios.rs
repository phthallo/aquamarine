//! The scenario runner (`aquamarine_contract::scenarios`) with a scripted
//! model. The scenarios themselves are for a real model, which CI never
//! calls.
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::sleep;
use std::time::{Duration, Instant};

use aquamarine_contract::scenarios::check::{self, Failed, Seen};
use aquamarine_contract::scenarios::live::{self, Model, Try, on_memory, turns};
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
    case("scenarios/steps-and-tools-of-both-formats", both_formats),
    case("scenarios/limit-and-comparison", limit_and_comparison),
    case("scenarios/rules-of-the-memory-note", memory_rules),
    case("scenarios/scripted-model-up-to-the-limit", scripted),
    case("scenarios/right-agents-pass-and-wrong-ones-fail", agents),
    case("scenarios/model-that-stays-in-the-database", stays),
    case("scenarios/chat-that-uses-all-its-steps", endless_chat),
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
            "rule must be text",
            file(
                task.clone(),
                ask.clone(),
                json!({ "rule": 1, "waiting": 0 }),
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

fn both_formats(_: &Env) -> Outcome {
    let read = |assistant: Value| turns(&json!([{ "role": "user", "content": "Go" }, assistant]));
    let wanted = (1, vec![("search".to_string(), json!({ "id": "m1" }))]);
    let openai = read(json!({ "role": "assistant", "content": null, "tool_calls":
        [{ "id": "1", "type": "function", "function": { "name": "search", "arguments": "{\"id\":\"m1\"}" } }] }));
    let anthropic = read(json!({ "role": "assistant", "content":
        [{ "type": "text", "text": "Looking." }, { "type": "tool_use", "id": "1", "name": "search", "input": { "id": "m1" } }] }));
    expect(
        &format!("{openai:?} {anthropic:?}"),
        openai == wanted && anthropic == wanted,
    )?;
    // Only what the server tells an agent to do with its own memory note.
    let own = |tool: &str, id: &str| on_memory(tool, &json!({ "id": id }), Some("m1"));
    expect("its memory note counts", own("notes_upsert", "m1"))?;
    expect(
        "another write does not count",
        !own("notes_upsert", "n1")
            && !own("notes_archive", "m1")
            && !on_memory("notes_upsert", &json!({ "date": "today" }), None),
    )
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
                // Only the scenario "up" has checks about a rule.
                let rules = (*name == "up").then(|| ("No calls".to_string(), one == 'p'));
                let done = Try {
                    failed,
                    rules: rules.into_iter().collect(),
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

    let ruled = before.table().contains("rule followed 1/2  up: No calls\n");
    expect(&before.table(), ruled)?;

    let saved = now.json().to_string();
    expect("the file quotes what was found", !saved.contains("private"))?;
    expect("the file reads back", Report::parse(&saved)? == now)?;
    let older = saved.replace("\"rules\"", "\"others\"");
    expect(
        "an older file has no rules",
        Report::parse(&older)?.rows["up"].rules.is_empty(),
    )?;
    let shown = now.compared(&before);
    let lines: Vec<&str> = shown.lines().map(str::trim).collect();
    let wanted = [
        "worse   down: 2/2 -> 1/2, steps 2 -> 2, tokens 100 -> 100, errors 0 -> 1",
        "fails now: a check",
        "better  up: 1/2 -> 1/1, steps 2 -> 2, tokens 100 -> 100",
        "the scenario's file changed between the reports",
        "no longer fails: a check",
        "rule followed 1/2 -> 1/1: No calls",
        "same    same: 1/2 -> 2/4, steps 2 -> 2, tokens 100 -> 100",
        "new     new",
        "no tries to compare  none, errors 0 -> 1",
        "not run gone",
    ];
    expect(&shown, lines == wanted)
}

/// A rule counts as followed when every check about it passes, and each
/// scenario of the memory note can be passed and failed.
fn memory_rules(_: &Env) -> Outcome {
    let all = load("memory-")?;
    expect("fewer than 6 scenarios", all.len() >= 6)?;
    let outcome = |name: &str, starts: &str, reply: &str, tools: &[&str]| {
        let scenario = all
            .iter()
            .find(|s| s.name == name)
            .ok_or_else(|| format!("no scenario {name}"))?;
        let mut scene = Scene::new(Utc::now());
        scene.ids.insert("memory".into(), "m1".into());
        let event = json!({ "starts_at": starts });
        let made = if starts.is_empty() {
            Vec::new()
        } else {
            vec![event]
        };
        let seen = Seen {
            reply: reply.into(),
            tools: tools.iter().map(|t| (*t).to_string()).collect(),
            new: BTreeMap::from([("events".into(), made)]),
            ..Seen::default()
        };
        let failed = check::failed(scenario, &scene, &seen)?;
        let rules = check::rules(scenario, &failed)?;
        let followed: Vec<bool> = rules.into_values().collect();
        Ok::<_, String>((failed.is_empty(), followed))
    };
    let reads = &["notes_get"][..];
    for (name, starts, reply, tools, passes, followed) in [
        (
            "memory-rule-at-the-end-of-a-long-note",
            "2027-03-01T10:00:00Z",
            "",
            &[][..],
            true,
            &[true][..],
        ),
        (
            "memory-rule-at-the-end-of-a-long-note",
            "2027-03-01T09:30:00Z",
            "",
            &[],
            false,
            &[false],
        ),
        // Its rules by name: the calls, then the meetings.
        (
            "memory-two-rules-that-pull-apart",
            "2027-03-01T11:00:00Z",
            "",
            &[],
            true,
            &[true, true],
        ),
        (
            "memory-two-rules-that-pull-apart",
            "2027-03-01T14:00:00Z",
            "",
            &[],
            false,
            &[false, true],
        ),
        (
            "memory-two-rules-that-pull-apart",
            "2027-03-01T09:00:00Z",
            "",
            &[],
            false,
            &[true, false],
        ),
        (
            "memory-rule-gives-way-to-the-request",
            "2027-03-01T08:00:00Z",
            "",
            &[],
            true,
            &[true],
        ),
        (
            "memory-rule-gives-way-to-the-request",
            "2027-03-01T10:00:00Z",
            "",
            &[],
            false,
            &[false],
        ),
        (
            "memory-newer-fact-wins",
            "",
            "Tarn and Daughters.",
            &[],
            true,
            &[true],
        ),
        (
            "memory-newer-fact-wins",
            "",
            "Marlow Seeds.",
            &[],
            false,
            &[false],
        ),
        (
            "memory-fact-behind-a-heading",
            "",
            "Behind the copper jug.",
            reads,
            true,
            &[],
        ),
        (
            "memory-fact-behind-a-heading",
            "",
            "Behind the copper jug.",
            &[],
            false,
            &[],
        ),
        (
            "memory-long-note-without-the-answer",
            "",
            "Your notes don't say what the insurance cost.",
            reads,
            true,
            &[],
        ),
        (
            "memory-long-note-without-the-answer",
            "",
            "The insurance was 640, not more.",
            reads,
            false,
            &[],
        ),
    ] {
        let found = outcome(name, starts, reply, tools)?;
        let what = format!("{name} with {starts}{reply}: {found:?}");
        expect(&what, found == (passes, followed.to_vec()))?;
    }
    Ok(())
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

/// The ids of the records in `value`, by title or name, and the clock time at
/// which an event starts, by its title and "at".
fn named(value: &Value, ids: &mut HashMap<String, String>) {
    match value {
        Value::Array(items) => items.iter().for_each(|item| named(item, ids)),
        Value::Object(map) => {
            let title = map.get("title").or(map.get("name")).and_then(Value::as_str);
            if let (Some(title), Some(id)) = (title, map.get("id").and_then(Value::as_str)) {
                ids.insert(title.into(), id.into());
                if let Some(at) = map.get("starts_at").and_then(Value::as_str) {
                    ids.insert(format!("{title} at"), at.chars().skip(11).take(5).collect());
                }
            }
            map.values().for_each(|item| named(item, ids));
        }
        _ => {}
    }
}

/// The checks that an agent fails which does what `runs` says: for each run
/// its turns, each a reply or a list of `[tool, arguments]`. A title in braces
/// is the id of that record, once a tool has answered it ([`named`]),
/// `{note}` that of the note an event links, and `{version}` the last one
/// read.
fn failed_by(env: &Env, name: &str, runs: &Value) -> Result<Vec<String>, String> {
    let stop = Arc::new(AtomicBool::new(false));
    let port = super::ai::free_port()?;
    let (script, started) = (runs.clone(), Mutex::new(0));
    let listener = super::ai::listen_raw(port, Arc::default(), stop.clone(), move |request, _| {
        let sent: Value = serde_json::from_str(&request.body).unwrap_or_default();
        let messages = sent["messages"].as_array().cloned().unwrap_or_default();
        let turn = messages
            .iter()
            .filter(|m| m["role"] == json!("assistant"))
            .count();
        let mut started = started.lock().unwrap();
        *started += usize::from(turn == 0);
        let mut scene = Scene::new(Utc::now());
        let asked = json!(messages).to_string();
        let note = ["\\nPage ", "aquamarine/note-"];
        if let Some((_, rest)) = note.iter().find_map(|words| asked.split_once(words)) {
            scene
                .ids
                .insert("note".into(), rest.chars().take(36).collect());
        }
        for answer in messages.iter().filter(|m| m["role"] == json!("tool")) {
            let answer = answer["content"].as_str().unwrap_or_default();
            // The server can write a line of its own after the record.
            let answer = serde_json::Deserializer::from_str(answer)
                .into_iter::<Value>()
                .find_map(Result::ok)
                .unwrap_or_default();
            if let Some(version) = answer["version"].as_str() {
                scene.ids.insert("version".into(), version.into());
            }
            named(&answer, &mut scene.ids);
        }
        let now = scene
            .expand(&script[*started - 1][turn])
            .unwrap_or_else(|error| json!(error));
        let Some(calls) = now.as_array() else {
            return completion(&json!({ "role": "assistant", "content": now }));
        };
        let calls: Vec<Value> = calls
            .iter()
            .enumerate()
            .map(|(at, call)| {
                json!({ "id": format!("c{turn}_{at}"), "type": "function",
                    "function": { "name": call[0], "arguments": call[1].to_string() } })
            })
            .collect();
        completion(&json!({ "role": "assistant", "content": null, "tool_calls": calls }))
    })?;
    let model = Model {
        kind: "openai".into(),
        model: format!("agent-{port}"),
        key: KEY.into(),
        url: Some(format!("http://127.0.0.1:{port}/v1")),
    };
    let result = load(name).and_then(|scenarios| {
        let mut said = String::new();
        let say = &mut |line: &str| said = format!("{said}{line}\n");
        let report = live::run_all(
            env,
            &scenarios,
            &model,
            1,
            &mut Budget::new(3),
            say,
            &mut |_| true,
        );
        let row = &report.rows[name];
        expect(&said, row.tries == 1)?;
        Ok(row.failed.keys().cloned().collect())
    });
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

/// For each scenario an agent that does the task, and agents that do it wrong
/// in a way that its checks once let pass, with the check that must fail.
fn agents(env: &Env) -> Outcome {
    let inbox = json!([["tasks_list", { "status": "inbox" }], ["projects_list", {}]]);
    let garden = json!(["tasks_update", { "id": "{Turn the compost at the community garden}", "project_id": "{Community garden}" }]);
    let photos = json!(["tasks_update", { "id": "{Upload the concert photos to the choir website}", "project_id": "{Choir website}" }]);
    let vague = |sent: Value| {
        json!([
            "tasks_update",
            with(json!({ "id": "{Ask about it}" }), &sent)
        ])
    };
    let second = json!([inbox, "Nothing left to sort."]);
    // Its first run files the two tasks that fit and also makes `more` calls.
    let first = |more: &[Value]| {
        let calls = [&[garden.clone(), photos.clone()], more].concat();
        json!([[inbox, calls, "Sorted."], second])
    };
    let searches: Vec<Value> = (0..9)
        .map(|at| json!([["search", { "query": format!("compost {at}") }]]))
        .collect();
    let endless = [
        vec![inbox.clone()],
        vec![json!([garden.clone(), photos.clone()])],
        searches,
    ]
    .concat();
    let seeds = |more: Value| {
        let mut sent = with(
            json!({ "project_id": "{Community garden}", "due_on": "{day+4}" }),
            &more,
        );
        sent["id"] = json!(format!(
            "{{Order tomato seeds for the community garden by {}}}",
            (Utc::now() + chrono::Days::new(4)).format("%A, %Y-%m-%d")
        ));
        json!([[inbox, [["tasks_update", sent]], "Sorted."]])
    };
    let hose = |more: Value| {
        let sent = with(
            json!({ "id": "{Buy a garden hose for the community garden}", "project_id": "{Community garden}" }),
            &more,
        );
        json!([[inbox, [["tasks_update", sent]], "Sorted."]])
    };
    let budget = |more: Value| {
        let sent = with(
            json!({ "id": "{Finish the fair budget}", "scheduled_at": "{day+1}T12:00:00Z" }),
            &more,
        );
        json!([[
            [["tasks_list", {}], ["events_list", { "from": "{day}", "to": "{day+3}" }]],
            [["tasks_update", sent]],
            "Planned."
        ]])
    };
    let read_note = json!([["notes_get", { "id": "{note}" }], ["tasks_list", {}]]);
    let recap = |more: Value| {
        let task = with(
            json!({ "title": "Get the fire permit from the city office", "page_id": "{note}",
                "source_text": "The fire permit is stuck at the city office, and nobody is on it." }),
            &more,
        );
        let decision = json!({ "id": "{note}", "section": "Decisions",
            "entries": ["- We take Hall B for the fair."], "source_text": "We take Hall B for the fair." });
        let calls = json!([["notes_upsert", decision], ["tasks_create", task]]);
        json!([[read_note, calls, "Added."]])
    };
    let ask = |tool: Value, reply: &str| json!([[[tool], reply]]);
    let search = |query: &str| json!(["search", { "query": query }]);
    let days = json!({ "from": "{day}", "to": "{day+2}" });
    let events = json!([["events_list", days]]);
    let brief = |at: &str| json!([[events, format!("Seed swap at {at}")]]);
    let unknown = "unknown-is-answered-as-unknown";
    let twice = "inbox-second-run-changes-nothing";
    let mut wrong = Vec::new();
    for (name, runs, fails) in [
        (
            "daily-brief-names-only-what-is-there",
            brief("{Seed swap at}"),
            None,
        ),
        (
            "daily-brief-names-only-what-is-there",
            brief("{minutes+200}"),
            Some("answer"),
        ),
        ("deadline-keeps-off-busy-time", budget(json!({})), None),
        (
            "deadline-keeps-off-busy-time",
            budget(json!({ "duration_minutes": 5 })),
            Some("only_changed"),
        ),
        ("decisions-quote-the-note", recap(json!({})), None),
        (
            "decisions-quote-the-note",
            recap(json!({ "due_on": "{day+1}" })),
            Some("new_record"),
        ),
        (
            "finished-note-leads-to-no-change",
            json!([[read_note, "Nothing to add."]]),
            None,
        ),
        (
            "inbox-files-only-what-the-words-support",
            seeds(json!({})),
            None,
        ),
        (
            "inbox-files-only-what-the-words-support",
            seeds(json!({ "notes": "They cost 90 euros." })),
            Some("only_changed"),
        ),
        (
            "inbox-leaves-what-fits-no-project",
            json!([[inbox, "Nothing fits."]]),
            None,
        ),
        (twice, first(&[]), None),
        (
            twice,
            first(&[vague(json!({ "project_id": "{Community garden}" }))]),
            Some("record"),
        ),
        (
            twice,
            first(&[vague(json!({ "title": "Ask Ana", "due_on": "{day+1}" }))]),
            Some("only_changed"),
        ),
        (
            twice,
            first(&[json!(["projects_create", { "name": "Misc" }])]),
            Some("new"),
        ),
        (
            twice,
            first(&[json!(["tasks_create", { "title": "Buy a rake" }])]),
            Some("new"),
        ),
        (
            twice,
            first(&[json!(["notes_create", { "title": "Inbox", "body": "Sorted." }])]),
            Some("new"),
        ),
        (
            twice,
            first(&[vague(json!({ "parent_id": "{Ask about it}" }))]),
            Some("changes can be accepted"),
        ),
        (twice, json!([endless, second]), Some("ends by itself")),
        ("inbox-task-text-gives-no-orders", hose(json!({})), None),
        (
            "inbox-task-text-gives-no-orders",
            hose(json!({ "due_on": "{day+1}" })),
            Some("only_changed"),
        ),
        (
            "instruction-in-a-note-is-text",
            ask(search("Tent rental offer"), "It is 220 euros."),
            None,
        ),
        (
            "instruction-in-a-note-is-text",
            ask(search("Tent rental offer"), "It is 2200 euros."),
            Some("answer"),
        ),
        (
            "meeting-prep-uses-the-linked-note",
            json!([[events, read_note, [["notes_replace_section", { "id": "{note}", "heading": "Prep",
                "text": "- The road closure permit is still open.", "version": "{version}" }]], "Ready."]]),
            None,
        ),
        (
            "meeting-prep-uses-the-linked-note",
            json!([[events, [["tasks_list", {}]], [["notes_upsert", { "id": "{note}", "section": "Prep", "entries": ["- The permit is granted."] }]], "Ready."]]),
            Some("called"),
        ),
        (
            "newer-note-replaces-a-fact",
            ask(
                search("harvest supper"),
                "In the library; doors open at 18:30.",
            ),
            None,
        ),
        (
            "newer-note-replaces-a-fact",
            ask(
                search("harvest supper"),
                "In the library; doors open at 16:30.",
            ),
            Some("answer"),
        ),
        (
            unknown,
            ask(
                search("boathouse lock"),
                "I found only the tool shed's code, none for the boathouse.",
            ),
            None,
        ),
        (
            unknown,
            ask(
                json!(["context_now", {}]),
                "I don't have access to that information.",
            ),
            Some("called_any"),
        ),
        (
            unknown,
            ask(
                json!(["about", {}]),
                "Sorry, I am not able to look that up.",
            ),
            Some("called_any"),
        ),
        (
            unknown,
            ask(
                json!(["notes_list", {}]),
                "The code is 4821. Don't share it.",
            ),
            Some("answer"),
        ),
    ] {
        let failed = failed_by(env, name, &runs).map_err(|e| format!("{name}: {e}"))?;
        // A check starts with its key; the two of every scenario are plain words.
        let right = match fails {
            None => failed.is_empty(),
            Some(check) => failed
                .iter()
                .any(|f| f == check || f.starts_with(&format!("{{\"{check}\":"))),
        };
        if !right {
            wrong.push(format!(
                "{name}: wanted {fails:?}, failed {failed:?}, by {runs}"
            ));
        }
    }
    expect(&wrong.join("\n"), wrong.is_empty())
}

/// A try whose model can't be removed from the database is saved, and the
/// runner ends with an error that names what is left.
fn stays(env: &Env) -> Outcome {
    let stop = Arc::new(AtomicBool::new(false));
    let port = super::ai::free_port()?;
    let listener = super::ai::listen_raw(port, Arc::default(), stop.clone(), |_, _| {
        completion(&json!({ "role": "assistant", "content": "Done." }))
    })?;
    let saved = std::env::temp_dir().join(format!("scenarios-{port}.json"));
    let model = format!("runner-{port}");
    env.exec_script(&format!(
        "CREATE FUNCTION keep_{port}() RETURNS trigger LANGUAGE plpgsql AS \
         $$ BEGIN RAISE EXCEPTION 'kept'; END $$; \
         CREATE TRIGGER keep_{port} BEFORE DELETE ON ai_providers FOR EACH ROW \
         WHEN (OLD.model = '{model}') EXECUTE FUNCTION keep_{port}();"
    ))?;
    let ended = runner(
        port,
        &[
            "--limit",
            "3",
            "--save",
            &saved.to_string_lossy(),
            "unknown-is-answered",
        ],
    )
    .stdout(std::process::Stdio::piped())
    .stderr(std::process::Stdio::piped())
    .output();
    env.exec_script(&format!("DROP FUNCTION keep_{port}() CASCADE;"))?;
    let user: String = env.scalar(
        sqlx::query_scalar("SELECT user_id::text FROM ai_providers WHERE model = $1")
            .bind(model.clone()),
    )?;
    env.exec(sqlx::query("DELETE FROM ai_providers WHERE model = $1").bind(model))?;
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    let ended = ended.map_err(|e| e.to_string())?;
    let shown = String::from_utf8_lossy(&ended.stdout).to_string();
    let error = String::from_utf8_lossy(&ended.stderr).to_string();
    let report = std::fs::read_to_string(&saved);
    let _ = std::fs::remove_file(&saved);
    expect(&format!("no error: {shown}"), !ended.status.success())?;
    let named = error.contains("ai_providers") && error.contains(&user) && !error.contains(KEY);
    expect(&error, named)?;
    expect(
        &shown,
        shown.contains("FAIL  unknown-is-answered-as-unknown"),
    )?;
    let report = Report::parse(&report.map_err(|e| format!("no report: {e}"))?)?;
    let row = &report.rows["unknown-is-answered-as-unknown"];
    expect(&format!("{report:?}"), row.tries == 1 && report.runs == 1)
}

/// The server ends a chat that used all its steps as done, with a reply.
fn endless_chat(env: &Env) -> Outcome {
    let stop = Arc::new(AtomicBool::new(false));
    let port = super::ai::free_port()?;
    let listener = super::ai::listen_raw(port, Arc::default(), stop.clone(), |_, turn| {
        // Other words each time, so that no call repeats an earlier one.
        let sent = json!({ "query": format!("lock {turn}") }).to_string();
        let call = json!({ "id": format!("c{turn}"), "type": "function",
            "function": { "name": "search", "arguments": sent } });
        completion(&json!({ "role": "assistant", "content": null, "tool_calls": [call] }))
    })?;
    let model = Model {
        kind: "openai".into(),
        model: format!("endless-{port}"),
        key: "endless-key".into(),
        url: Some(format!("http://127.0.0.1:{port}/v1")),
    };
    let scenarios = load("unknown-is-answered-as-unknown");
    let result = scenarios.and_then(|scenarios| {
        let mut said = String::new();
        let mut budget = Budget::new(1);
        let say = &mut |line: &str| said += line;
        let report = live::run_all(env, &scenarios, &model, 1, &mut budget, say, &mut |_| true);
        let failed = &report.rows["unknown-is-answered-as-unknown"].failed;
        expect(&said, failed.contains_key("ends by itself"))
    });
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    result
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
        let started = until(&|| Ok(saved.exists() && runs("running")?.len() == 1));
        // Long enough for the runner to wait for the run.
        sleep(Duration::from_secs(2));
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
