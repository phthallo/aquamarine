//! A capture message that asks for a workflow: the run names the workflow in
//! its answer, and the app starts it with a run id of its own.
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use aquamarine_contract::{Env, Outcome, Resp, Workspace, id_of};
use chrono::{TimeDelta, Utc};
use serde_json::{Value, json};
use uuid::Uuid;

use super::ai::{enabled, finished, free_port, listen_raw};
use super::{Case, case, keys, run_job};

pub const CASES: &[Case] = &[
    case(
        "capture_requests/names-a-workflow-and-starts-none",
        names_a_workflow,
    ),
    case(
        "capture_requests/a-start-sent-twice-makes-one-run",
        start_sent_twice,
    ),
    case("capture_requests/an-entry-the-ai-reads", entry_read),
    case(
        "capture_requests/an-entry-leaves-while-its-tasks-are-reordered",
        entry_leaves_while_reordered,
    ),
    case(
        "capture_requests/an-unsaved-request-stays-in-its-note",
        unsaved_request_stays,
    ),
    case(
        "capture_requests/pictures-go-only-to-a-question",
        pictures_of_a_question,
    ),
    case("capture_requests/an-entry-with-no-run", entry_with_no_run),
    case(
        "capture_requests/a-failed-read-shows-in-working-now",
        failed_read,
    ),
    case(
        "capture_requests/an-entry-of-an-encrypted-workspace",
        sealed_entry,
    ),
    case(
        "capture_requests/an-answer-after-a-change-of-provider",
        sealed_answer,
    ),
    case(
        "capture_requests/an-encrypted-workspace-without-consent",
        sealed_without_consent,
    ),
    case(
        "capture_requests/a-first-name-alone-waits",
        first_name_waits,
    ),
    case(
        "capture_requests/a-name-of-two-people-changes-the-one-chosen",
        two_people_fit,
    ),
];

const PAGE: &str =
    "<html><head><title>Notes</title></head><body><p>Run the weekly review.</p></body></html>";
const WRITTEN: &str = "2026-11-02T22:00:00Z";

/// One turn of the model: the tools it calls, or none to end the run.
type Turn = Vec<(&'static str, Value)>;

/// A model that gives `turns` in order, one to each request with tools. A
/// GET is answered [`PAGE`], and a request with no tools, the reader step,
/// gets short notes.
fn answer(turns: &[Turn], asked: &AtomicUsize, get: bool, body: &str) -> String {
    let said = |content: String| {
        json!({ "choices": [{ "index": 0, "finish_reason": "stop",
            "message": { "role": "assistant", "content": content } }] })
        .to_string()
    };
    let (kind, body) = if get {
        ("text/html; charset=utf-8", PAGE.to_string())
    } else if !body.contains("\"tools\"") {
        let notes = json!({ "title": "Notes", "facts": ["a"], "links": [] });
        ("application/json", said(notes.to_string()))
    } else {
        let calls: Vec<Value> = turns
            .get(asked.fetch_add(1, Ordering::Relaxed))
            .into_iter()
            .flatten()
            .enumerate()
            .map(|(i, (name, args))| {
                json!({ "id": format!("call_{i}"), "type": "function",
                    "function": { "name": name, "arguments": args.to_string() } })
            })
            .collect();
        let body = if calls.is_empty() {
            said(String::new())
        } else {
            json!({ "choices": [{ "index": 0, "finish_reason": "tool_calls",
                "message": { "role": "assistant", "content": null, "tool_calls": calls } }] })
            .to_string()
        };
        ("application/json", body)
    };
    format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

fn provider(ws: &Workspace, port: u16) -> Result<String, String> {
    ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{port}/v1"), "model": "llama3" }),
    )
}

fn workflow(ws: &Workspace, name: &str) -> Result<String, String> {
    ws.create(
        "/workflows",
        json!({ "name": name, "instructions": "List what I finished." }),
    )
}

fn uuid(id: &str) -> Result<Uuid, String> {
    Uuid::parse_str(id).map_err(|e| e.to_string())
}

fn runs_of(env: &Env, ws: &Workspace) -> Result<i64, String> {
    env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM ai_runs WHERE account_id = $1 AND workflow_id IS NOT NULL",
        )
        .bind(uuid(&ws.account())?),
    )
}

/// A capture run names one of the workflows "Run now" would start as a
/// block, and makes no run of it. A message that is only a request leaves
/// the note as well. After the run read a page, the block asks for the
/// member's press. A question between two workflows is the capture box's in
/// Needs you. Only a message from the capture box, which sends when it was
/// written, is offered the tool.
fn names_a_workflow(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let review = workflow(&ws, "Weekly review")?;
    let agenda = workflow(&ws, "Stand-up <agenda>")?;
    let proposed = workflow(&ws, "Nobody reviewed this")?;
    env.exec(
        sqlx::query("UPDATE workflows SET proposed_by = 'Contract' WHERE id = $1")
            .bind(uuid(&proposed)?),
    )?;
    let port = free_port()?;
    let link = format!("http://127.0.0.1:{port}/notes");
    let start = |id: &str| ("start_workflow", json!({ "id": id }));
    let turns: Vec<Turn> = vec![
        vec![start(&review), ("not_journal", json!({}))],
        vec![],
        vec![start(&agenda)],
        vec![],
        vec![start(&proposed)],
        vec![],
        vec![("web_fetch", json!({ "url": link }))],
        vec![start(&review)],
        vec![],
        vec![start(&review)],
        vec![],
        vec![("events_list", json!({ "from": "2026-11-02" }))],
        vec![start(&review)],
        vec![],
        vec![("events_list", json!({ "from": "2026-11-02" }))],
        vec![start(&review)],
        vec![],
        vec![(
            "ask_user",
            json!({ "question": "Which one?", "options": ["Weekly review", "Stand-up agenda"] }),
        )],
    ];
    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let asked = AtomicUsize::new(0);
    let listener = listen_raw(port, requests.clone(), stop.clone(), move |request, _| {
        answer(
            &turns,
            &asked,
            request.head.starts_with("GET "),
            &request.body,
        )
    })?;
    let result = (|| {
        provider(&ws, port)?;
        let send = |prompt: &str, context: Value| -> Result<Resp, String> {
            let started = ws.post("/ai/runs", json!({ "prompt": prompt, "context": context }))?;
            started.status(202)?;
            finished(&ws, &id_of(&started.body)?)
        };
        let capture =
            |prompt: &str| send(prompt, json!({ "capture": true, "written_at": WRITTEN }));
        // The newest request of a run, which the reader step's is not.
        let last = || -> Result<Value, String> {
            let sent = requests.lock().map_err(|e| e.to_string())?;
            let body = sent
                .iter()
                .rev()
                .find(|r| r.body.contains("\"tools\""))
                .ok_or("the model was not asked")?;
            serde_json::from_str(&body.body).map_err(|e| e.to_string())
        };
        let offered = || -> Result<bool, String> {
            Ok(last()?["tools"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|t| t["function"]["name"] == json!("start_workflow")))
        };

        let named = json!({ "type": "workflow", "id": review, "name": "Weekly review" });
        capture("run my weekly review")?
            .same("/blocks", json!([{ "type": "not_journal" }, named]))?;
        let prompt = last()?.to_string();
        let listed = [&agenda, &review].iter().all(|id| prompt.contains(*id));
        if !offered()? || !listed || prompt.contains(&proposed) {
            return Err(format!("the prompt has other workflows: {prompt}"));
        }
        if !prompt.contains("2 November 2026, 22:00") {
            return Err(format!("the prompt lacks when it was written: {prompt}"));
        }
        capture("shipped the release, now do the stand-up agenda")?.same(
            "/blocks",
            json!([{ "type": "workflow", "id": agenda, "name": "Stand-up agenda" }]),
        )?;
        capture("run the one nobody reviewed")?.same("/blocks", json!([]))?;
        let read = capture(&format!("run my weekly review {link}"))?;
        let blocks = read.at("/blocks").as_array().cloned().unwrap_or_default();
        let mut confirm = named.clone();
        confirm["confirm"] = json!(true);
        if !blocks.contains(&confirm) {
            return Err(format!("after reading a page the blocks are {blocks:?}"));
        }
        // The next message of that conversation reads nothing itself.
        let next = ws.post(
            "/ai/runs",
            json!({ "prompt": "run my weekly review", "conversation_id": read.at("/conversation_id"),
                "context": { "capture": true, "written_at": WRITTEN } }),
        )?;
        next.status(202)?;
        finished(&ws, &id_of(&next.body)?)?.same("/blocks", json!([confirm]))?;
        // The member's own event leaves the start to the app; one that came
        // from another calendar may hold someone else's text.
        let event = ws.create(
            "/calendar_events",
            json!({ "title": "Stand-up", "starts_at": "2026-11-03T09:00:00Z", "ends_at": "2026-11-03T09:15:00Z" }),
        )?;
        let after_events = "run my weekly review after what's on";
        capture(after_events)?.same("/blocks", json!([named]))?;
        env.exec(
            sqlx::query("UPDATE calendar_events SET source = 'google' WHERE id = $1")
                .bind(uuid(&event)?),
        )?;
        capture(after_events)?.same("/blocks", json!([confirm]))?;
        capture("run my review")?.same(
            "/question/options",
            json!(["Weekly review", "Stand-up agenda"]),
        )?;
        let needs = ws.get("/needs")?;
        needs.same("/items/0/kind", json!("question"))?;
        needs.same("/items/0/capture", json!(true))?;
        if runs_of(env, &ws)? != 0 {
            return Err("a capture run started a workflow".into());
        }

        for context in [json!({}), json!({ "capture": true })] {
            send("run my weekly review", context.clone())?;
            if offered()? {
                return Err(format!("start_workflow is offered with {context}"));
            }
        }
        let evening = workflow(&ws, "Weekly review")?;
        ws.patch(
            &format!("/workflows/{evening}"),
            json!({ "starts": [{ "kind": "schedule", "days": "daily", "run_at": "18:00" }] }),
        )?
        .ok()?;
        // A device whose clock is ahead is read as writing now.
        let ahead = json!({ "capture": true, "written_at": "2999-01-01T00:00:00Z" });
        send("ran 5k", ahead)?;
        let prompt = last()?.to_string();
        for told_apart in [
            format!("Weekly review (only when started)\\\" (id: {review})"),
            format!("Weekly review (daily at 18:00)\\\" (id: {evening})"),
        ] {
            if !prompt.contains(&told_apart) {
                return Err(format!("the prompt lacks {told_apart}: {prompt}"));
            }
        }
        if !prompt.contains("This message was written on ") || prompt.contains(" 2999, ") {
            return Err(format!("the prompt has the device's time: {prompt}"));
        }
        ws.post(
            "/ai/runs",
            json!({ "prompt": "ran 5k", "context": { "capture": true, "written_at": "yesterday" } }),
        )?
        .status(422)
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    result
}

/// A change to a person named in full saves at once. One to a person whose
/// first name is all the member wrote waits, until they accepted one by it.
fn first_name_waits(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    super::extensions::install(&ws, "people")?;
    let nora = ws.create(
        "/extensions/people/records/people",
        json!({ "data": { "name": "Nora Bell" } }),
    )?;
    let notes = |text: &str| ("people_update", json!({ "id": nora, "notes": text }));
    let turns: Vec<Turn> = vec![
        vec![notes("Has the bike")],
        vec![],
        vec![notes("Has the shed keys")],
        vec![],
        vec![notes("Has the ladder")],
        vec![],
    ];
    let port = free_port()?;
    let stop = Arc::new(AtomicBool::new(false));
    let asked = AtomicUsize::new(0);
    let requests = Arc::new(Mutex::new(Vec::new()));
    let listener = listen_raw(port, requests, stop.clone(), move |request, _| {
        answer(&turns, &asked, false, &request.body)
    })?;
    let result = (|| {
        provider(&ws, port)?;
        let capture = |prompt: &str| -> Result<Resp, String> {
            let context = json!({ "capture": true, "written_at": WRITTEN });
            let started = ws.post("/ai/runs", json!({ "prompt": prompt, "context": context }))?;
            started.status(202)?;
            finished(&ws, &id_of(&started.body)?)
        };
        let saved = |text: &str| {
            ws.get(&format!("/extensions/people/records/people/{nora}"))?
                .same("/data/notes", json!(text))
        };
        capture("nora bell has the bike")?.same("/actions/0/status", json!("applied"))?;
        let waits = capture("nora has the shed keys")?;
        waits.same("/actions/0/status", json!("proposed"))?;
        waits.same(
            "/actions/0/wait_reason",
            json!("Written without a full name: “nora”"),
        )?;
        saved("Has the bike")?;
        let action = waits.at("/actions/0/id").as_str().unwrap_or_default();
        ws.post(&format!("/ai/actions/{action}/apply"), json!({}))?
            .ok()?;
        capture("nora has the ladder")?.same("/actions/0/status", json!("applied"))?;
        saved("Has the ladder")
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    result
}

/// A name that fits two people links and changes nobody. The change goes to
/// the one who is chosen, without what the other's record says, and Undo asks
/// again. Encrypting People takes the name and the change out of the run.
fn two_people_fit(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    super::extensions::install(&ws, "people")?;
    let person = |name: &str, notes: &str| {
        ws.create(
            "/extensions/people/records/people",
            json!({ "data": { "name": name, "notes": notes } }),
        )
    };
    let okafor = person("Sam Okafor", "Afraid of geese")?;
    let whitlock = person("Sam Whitlock", "Plays the oboe")?;
    let page = ws.create("/pages", json!({ "title": "2026-11-02" }))?;
    let turns: Vec<Turn> = vec![
        vec![
            (
                "people_update",
                json!({ "id": okafor, "notes": "Afraid of geese. Has the shed keys" }),
            ),
            (
                "journal_note",
                json!({ "links": [{ "words": "sam", "id": okafor }] }),
            ),
            ("tasks_create", json!({ "title": "Call the printer" })),
        ],
        vec![],
        vec![(
            "people_update",
            json!({ "id": whitlock, "notes": "Has a dog" }),
        )],
        vec![],
    ];
    with_model(&ws, turns, || {
        let capture = |prompt: &str, anchor: &str| -> Result<Resp, String> {
            let context = json!({ "capture": true, "written_at": WRITTEN,
                "journal_page_id": page, "journal_anchor": anchor });
            let started = ws.post("/ai/runs", json!({ "prompt": prompt, "context": context }))?;
            started.status(202)?;
            finished(&ws, &id_of(&started.body)?)
        };
        let notes = |who: &str, text: &str| {
            ws.get(&format!("/extensions/people/records/people/{who}"))?
                .same("/data/notes", json!(text))
        };
        let run = capture("sam has the shed keys, call the printer", "09:15")?;
        run.same("/unclear_names", json!(true))?;
        run.same("/actions/0/tool", json!("tasks_create"))?;
        run.same("/actions/1", Value::Null)?;
        let linked = run.at("/blocks").to_string().contains("\"journal\"");
        if linked {
            return Err("the name was linked before it was chosen".into());
        }
        let listed = || ws.get(&format!("/ai/which_person?page_id={page}"));
        let asked = listed()?;
        asked.same("/0/anchor", json!("09:15"))?;
        asked.same("/0/names/0/word", json!("sam"))?;
        asked.same("/0/names/0/chosen", Value::Null)?;
        ws.get("/needs")?.same("/count", json!(0))?;
        let path = format!("/ai/runs/{}/which_person", id_of(&run.body)?);
        let choose = |person: Value| ws.post(&path, json!({ "key": "sam", "person": person }));
        choose(json!(whitlock))?.same("/names/0/chosen", json!(whitlock))?;
        notes(&whitlock, "Plays the oboe\nHas the shed keys")?;
        notes(&okafor, "Afraid of geese")?;
        choose(json!(okafor))?.status(409)?;
        choose(Value::Null)?.same("/names/0/chosen", Value::Null)?;
        notes(&whitlock, "Plays the oboe")?;
        let new = choose(json!("new"))?;
        new.same("/names/0/made", json!(true))?;
        let made = new
            .at("/names/0/chosen")
            .as_str()
            .unwrap_or_default()
            .to_string();
        ws.get(&format!("/extensions/people/records/people/{made}"))?
            .same("/data/name", json!("Sam"))?;
        choose(Value::Null)?.ok()?;
        ws.get(&format!("/extensions/people/records/people/{made}"))?
            .status(404)?;
        // Once it is settled the name isn't asked about again.
        choose(json!(whitlock))?.ok()?;
        let again = capture("sam has a dog", "10:15")?;
        again.same("/unclear_names", Value::Null)?;
        again.same("/actions/0/status", json!("applied"))?;
        super::about::encrypt_of_people(env, &ws, "people")?;
        listed()?.same("/0", Value::Null)?;
        let left: i64 = env.scalar(
            sqlx::query_scalar(
                "SELECT count(*) FROM ai_runs WHERE account_id = $1 AND blocks::text LIKE '%which_person%'",
            )
            .bind(ws.account_id),
        )?;
        if left != 0 {
            return Err("the run still has the name".into());
        }
        Ok(())
    })
}

/// An entry for `POST /journal` with `read`, written now.
fn to_read(text: &str) -> Value {
    json!({ "id": Uuid::new_v4().to_string(), "text": text, "written_at": Utc::now().to_rfc3339(), "read": true })
}

fn taken(ws: &Workspace, entry: &Value) -> Result<Resp, String> {
    let id = entry["id"].as_str().unwrap_or_default();
    ws.put(&format!("/journal/{id}/taken"), json!({}))
}

fn bodies(env: &Env, ws: &Workspace) -> Result<String, String> {
    env.scalar(
        sqlx::query_scalar(
            "SELECT COALESCE(string_agg(body, '' ORDER BY title), '') FROM pages WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )
}

/// The server follows the run of an entry it wrote. The workflow asked for
/// starts at the run's end, under the entry's id, and an entry that is only
/// a request leaves the note, with its tasks unlinked. The workflow waits in
/// Needs you for the member's Run or Dismiss when the entry is from an
/// earlier day, its text was shared from another app or 20 requests wait.
fn entry_read(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    // Tool steps, so that its own run asks the model nothing.
    let tidy = ws.create(
        "/workflows",
        json!({ "name": "Tidy", "level": "auto", "steps": [
            { "kind": "tool", "tool": "tasks_create", "arguments": { "title": "Book the venue" } },
            { "kind": "tool", "tool": "tasks_create", "arguments": { "title": "Call the caterer" } },
        ] }),
    )?;
    // For a device, so that another case's job leaves its request waiting.
    let plan = ws.create(
        "/workflows",
        json!({ "name": "Plan", "runs_on": "device", "instructions": "Plan." }),
    )?;
    let start = || ("start_workflow", json!({ "id": tidy }));
    let turns: Vec<Turn> = vec![
        vec![
            ("tasks_create", json!({ "title": "Water the plants" })),
            start(),
            ("not_journal", json!({})),
        ],
        vec![],
        vec![start()],
        vec![],
        vec![start()],
        vec![],
        vec![start()],
        vec![],
        vec![start()],
        vec![],
        vec![start()],
        vec![],
        vec![("start_workflow", json!({ "id": plan }))],
        vec![],
        vec![start()],
        vec![],
        vec![
            ("start_workflow", json!({ "id": plan })),
            ("not_journal", json!({})),
        ],
        vec![],
    ];
    let port = free_port()?;
    let stop = Arc::new(AtomicBool::new(false));
    let asked = AtomicUsize::new(0);
    let requests = Arc::new(Mutex::new(Vec::new()));
    // The last answer waits until the workflow it asked for is deleted.
    let held = Arc::new(AtomicBool::new(false));
    let deleted = Arc::new(AtomicBool::new(false));
    let (holds, ended, goes_on) = (held.clone(), stop.clone(), deleted.clone());
    let listener = listen_raw(port, requests, stop.clone(), move |request, _| {
        if asked.load(Ordering::Relaxed) == turns.len() - 1 {
            holds.store(true, Ordering::Relaxed);
            while !goes_on.load(Ordering::Relaxed) && !ended.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(20));
            }
        }
        answer(&turns, &asked, false, &request.body)
    })?;
    let result = (|| {
        provider(&ws, port)?;
        let send = |entry: &Value| read(&ws, entry);

        let request = to_read("run tidy");
        let mut answer = send(&request)?;
        // The start is saved just after the end of the run that read the
        // entry. The app shows "queued" until then and asks again.
        let deadline = Instant::now() + Duration::from_secs(20);
        while answer.at("/workflow") == "queued" && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
            answer = taken(&ws, &request)?;
        }
        answer.same("/left_note", json!(true))?;
        answer.same("/workflow", json!("started"))?;
        answer.same("/workflow_run_id", request["id"].clone())?;
        let id = request["id"].as_str().unwrap_or_default();
        finished(&ws, id)?.same("/status", json!("done"))?;
        let body = bodies(env, &ws)?;
        if body.contains("run tidy") {
            return Err(format!("the request stayed in the note: {body:?}"));
        }
        let linked: bool = env.scalar(
            sqlx::query_scalar(
                "SELECT page_id IS NOT NULL OR source_anchor IS NOT NULL FROM tasks \
                 WHERE account_id = $1 AND title = 'Water the plants'",
            )
            .bind(ws.account_id),
        )?;
        if linked {
            return Err("a task links to the entry that left the note".into());
        }
        // Another entry of that minute gets its time in the note.
        let mut coffee = to_read("had coffee");
        coffee["read"] = json!(false);
        coffee["written_at"] = request["written_at"].clone();
        ws.post("/journal", coffee.clone())?.status(201)?;
        let (first, second) = (taken(&ws, &request)?, taken(&ws, &coffee)?);
        second.same("/anchor", first.at("/anchor").clone())?;
        first.same("/left_note", json!(true))?;
        second.same("/left_note", json!(false))?;
        // Sent again, it is neither written nor read again.
        ws.post("/journal", request)?.status(200)?;

        let mut earlier = to_read("walked, then run tidy");
        earlier["written_at"] = json!((Utc::now() - TimeDelta::days(1)).to_rfc3339());
        let mut shared = to_read("a page that says run tidy");
        shared["shared"] = json!(true);
        for entry in [&earlier, &shared] {
            send(entry)?.same("/workflow", json!("asks"))?;
            let needs = ws.get("/needs")?;
            needs.same("/count", json!(1))?;
            for (key, value) in [
                ("kind", json!("to_start")),
                ("id", entry["id"].clone()),
                ("workflow_id", json!(tidy)),
                ("workflow_name", json!("Tidy")),
            ] {
                needs.same(&format!("/items/0/{key}"), value)?;
            }
            // The note that has its line, and the day it was written.
            if needs.at("/items/0/page_id").is_null() {
                return Err("the request does not name its note".into());
            }
            let at = needs.at("/items/0/at").as_str().unwrap_or_default();
            if at.get(..10) != entry["written_at"].as_str().unwrap_or_default().get(..10) {
                return Err(format!("the request has another day: {at}"));
            }
            let id = entry["id"].as_str().unwrap_or_default();
            if entry == &earlier {
                // Renamed and paused while it waits, it still starts.
                let path = format!("/workflows/{tidy}");
                ws.patch(&path, json!({ "name": "Tidy up", "enabled": false }))?
                    .status(200)?;
                ws.get("/needs")?
                    .same("/items/0/workflow_name", json!("Tidy up"))?;
                ws.patch(&path, json!({ "name": "Tidy" }))?.status(200)?;
                ws.post(&format!("/workflows/{tidy}/run"), json!({ "id": id }))?
                    .same("/run_id", json!(id))?;
                finished(&ws, id)?.same("/status", json!("done"))?;
            } else {
                ws.delete(&format!("/journal/{id}/workflow"))?.status(204)?;
                taken(&ws, entry)?.same("/workflow", json!("answered"))?;
            }
            ws.get("/needs")?.same("/count", json!(0))?;
        }
        // Of two that wait for one workflow only the newest does, and a press
        // of Run for the older one, on an app that still offers it, starts that.
        let mut older = to_read("a page that says run tidy first");
        older["written_at"] = json!((Utc::now() - TimeDelta::minutes(5)).to_rfc3339());
        older["shared"] = json!(true);
        let mut newer = to_read("a page that says run tidy again");
        newer["shared"] = json!(true);
        send(&older)?.same("/workflow", json!("asks"))?;
        send(&newer)?.same("/workflow", json!("asks"))?;
        taken(&ws, &older)?.same("/workflow", json!("answered"))?;
        for (entry, status) in [(&older, 201), (&newer, 200), (&older, 200)] {
            let run = json!({ "id": entry["id"] });
            let pressed = ws.post(&format!("/workflows/{tidy}/run"), run)?;
            pressed.status(status)?;
            pressed.same("/run_id", newer["id"].clone())?;
        }
        finished(&ws, newer["id"].as_str().unwrap_or_default())?.same("/status", json!("done"))?;
        ws.get("/needs")?.same("/count", json!(0))?;
        // An entry whose run was already made starts no second one.
        let made = to_read("run tidy, which runs already");
        ws.post(
            &format!("/workflows/{tidy}/run"),
            json!({ "id": made["id"] }),
        )?
        .same("/run_id", made["id"].clone())?;
        finished(&ws, made["id"].as_str().unwrap_or_default())?.same("/status", json!("done"))?;
        send(&made)?.same("/workflow", json!("started"))?;
        // One that joins a request which waits starts with that request's run.
        let waits = super::workflow_requests::ask(env, &plan, 0)?;
        let week = to_read("plan the week");
        let answer = send(&week)?;
        answer.same("/workflow", json!("queued"))?;
        answer.same("/workflow_run_id", json!(waits))?;
        let requests: Vec<Uuid> = env.scalar(
            sqlx::query_scalar(
                "SELECT array_agg(run_id) FROM workflow_requests WHERE workflow_id = $1",
            )
            .bind(uuid(&plan)?),
        )?;
        if requests != [uuid(&waits)?] {
            return Err(format!("the requests are {requests:?}"));
        }
        // Another member who names the run takes nothing back.
        let other = env.workspace()?;
        other
            .put(&format!("/journal/{waits}/taken"), json!({}))?
            .status(200)?;
        other
            .delete(&format!("/journal/{waits}/workflow"))?
            .status(204)?;
        taken(&ws, &week)?.same("/workflow", json!("queued"))?;
        // Stopped while it waits, it never starts.
        let id = week["id"].as_str().unwrap_or_default();
        ws.delete(&format!("/journal/{id}/workflow"))?.status(204)?;
        taken(&ws, &week)?.same("/workflow", json!("answered"))?;
        if super::workflow_requests::waits(env, &waits)? {
            return Err("the workflow would still start".into());
        }
        super::workflow_requests::ask(env, &plan, 0)?;
        for n in 0..19 {
            let other = ws.create(
                "/workflows",
                json!({ "name": format!("Other {n}"), "runs_on": "device", "instructions": "Plan." }),
            )?;
            super::workflow_requests::ask(env, &other, 0)?;
        }
        send(&to_read("run tidy too"))?.same("/workflow", json!("asks"))?;
        if runs_of(env, &ws)? != 4 {
            return Err("a workflow ran without the member's Run".into());
        }
        let body = bodies(env, &ws)?;
        if !body.contains("walked, then run tidy") || !body.contains("a page that says run tidy") {
            return Err(format!("an entry left its note: {body:?}"));
        }
        ws.get("/needs")?.same("/count", json!(1))?;
        ws.delete(&format!("/workflows/{tidy}"))?.status(204)?;
        ws.get("/needs")?.same("/count", json!(0))?;

        // Deleted while the AI still read the entry: nothing else says what
        // was asked for, so the line stays.
        let orphan = to_read("plan the trip");
        ws.post("/journal", orphan.clone())?.status(201)?;
        let deadline = Instant::now() + Duration::from_secs(20);
        while !held.load(Ordering::Relaxed) {
            if Instant::now() > deadline {
                return Err("the AI did not read the entry".into());
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        ws.delete(&format!("/workflows/{plan}"))?.status(204)?;
        deleted.store(true, Ordering::Relaxed);
        let run = taken(&ws, &orphan)?.at("/ai_run_id").clone();
        finished(&ws, run.as_str().unwrap_or_default())?.same("/status", json!("done"))?;
        taken(&ws, &orphan)?.same("/workflow", Value::Null)?;
        let body = bodies(env, &ws)?;
        if !body.contains("plan the trip") {
            return Err(format!("the request left its note: {body:?}"));
        }
        Ok(())
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    result
}

/// Sends `entry`, waits for the AI to have read it, and answers what the app
/// is told then.
fn read(ws: &Workspace, entry: &Value) -> Result<Resp, String> {
    ws.post("/journal", entry.clone())?.status(201)?;
    let run = taken(ws, entry)?.at("/ai_run_id").clone();
    let run = run.as_str().ok_or("the entry has no AI run")?;
    finished(ws, run)?.same("/status", json!("done"))?;
    taken(ws, entry)
}

/// Runs `check` while a model gives `turns`.
fn with_model(ws: &Workspace, turns: Vec<Turn>, check: impl FnOnce() -> Outcome) -> Outcome {
    let port = free_port()?;
    let stop = Arc::new(AtomicBool::new(false));
    let asked = AtomicUsize::new(0);
    let requests = Arc::new(Mutex::new(Vec::new()));
    let listener = listen_raw(port, requests, stop.clone(), move |request, _| {
        answer(&turns, &asked, false, &request.body)
    })?;
    let result = provider(ws, port).and_then(|_| check());
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    result
}

fn device_workflow(ws: &Workspace, name: &str) -> Result<String, String> {
    ws.create(
        "/workflows",
        json!({ "name": name, "runs_on": "device", "instructions": "List what I finished." }),
    )
}

/// An entry that the AI calls only a request stays in its note unless the
/// server saved that request: when the AI named no workflow or two, when the
/// text was shared, and when it is from an earlier day.
fn unsaved_request_stays(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let plan = device_workflow(&ws, "Plan")?;
    let review = device_workflow(&ws, "Review")?;
    let start = |id: &str| ("start_workflow", json!({ "id": id }));
    let only = || ("not_journal", json!({}));
    let turns: Vec<Turn> = vec![
        vec![only()],
        vec![],
        vec![start(&plan), only()],
        vec![],
        vec![start(&plan), only()],
        vec![],
        vec![start(&plan), start(&review), only()],
        vec![],
    ];
    with_model(&ws, turns, || {
        let mut shared = to_read("a page that says run plan");
        shared["shared"] = json!(true);
        let mut earlier = to_read("run plan, asked yesterday");
        earlier["written_at"] = json!((Utc::now() - TimeDelta::days(1)).to_rfc3339());
        let mut gone = Vec::new();
        for entry in [
            to_read("which workflows do I have?"),
            shared,
            earlier,
            to_read("run plan and review"),
        ] {
            read(&ws, &entry)?;
            let text = entry["text"].as_str().unwrap_or_default().to_string();
            if !bodies(env, &ws)?.contains(&text) {
                gone.push(text);
            }
        }
        if gone.is_empty() {
            Ok(())
        } else {
            Err(format!("these left their notes: {gone:?}"))
        }
    })
}

/// A run asks the device for the pictures of its own message, and never for
/// those of another line of the day, which was only filed. What it then makes
/// waits for the member. Nothing of a picture stays on the row.
fn pictures_of_a_question(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let (filed, asked) = (Uuid::new_v4().to_string(), Uuid::new_v4().to_string());
    let turns: Vec<Turn> = vec![
        vec![],
        vec![(
            "pictures_open",
            json!({ "question": "What is on the list?" }),
        )],
        vec![("tasks_create", json!({ "title": "Buy milk" }))],
        vec![],
        vec![
            ("not_journal", json!({})),
            ("tasks_create", json!({ "title": "Call the plumber" })),
        ],
        vec![],
    ];
    with_model(&ws, turns, || {
        let send = |text: &str, picture: &str, conversation: &Value| {
            let sent = ws.post(
                "/ai/runs",
                json!({ "prompt": text, "conversation_id": conversation, "opens_pictures": true,
                    "context": { "capture": true, "written_at": WRITTEN, "pictures": [picture] } }),
            )?;
            sent.status(202)?;
            Ok::<Resp, String>(sent)
        };
        let first = send("lunch with Mum", &filed, &Value::Null)?;
        finished(&ws, &id_of(first.at(""))?)?.same("/status", json!("done"))?;
        let run = send("turn this into tasks", &asked, first.at("/conversation_id"))?;
        let path = format!("/ai/runs/{}", id_of(run.at(""))?);
        let started = Instant::now();
        loop {
            let now = ws.get(&path)?;
            if !now.at("/pictures_wanted").is_null() {
                now.same("/pictures_wanted", json!([asked]))?;
                break;
            }
            if started.elapsed() > Duration::from_secs(20) {
                return Err("the run never asked for its picture".into());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let pictures = format!("{path}/pictures");
        let copy = |id: &str, data: &str| {
            ws.post(
                &pictures,
                json!({ "id": id, "type": "image/jpeg", "data": data }),
            )
        };
        const JPEG: &str = "/9j/4AAQSkZJRgABAQ==";
        copy(&filed, JPEG)?.status(409)?;
        copy(&asked, "iVBORw0KGgo=")?.status(422)?;
        copy(&asked, JPEG)?.status(204)?;
        let done = finished(&ws, path.trim_start_matches("/ai/runs/"))?;
        done.same("/status", json!("done"))?;
        done.same("/actions/0/status", json!("proposed"))?;
        done.same("/pictures_wanted", Value::Null)?;
        copy(&asked, JPEG)?.status(409)?;
        // The notes on the picture are still in what the next line's run reads.
        let next = ws.post(
            "/ai/runs",
            json!({ "prompt": "call the plumber", "conversation_id": first.at("/conversation_id"),
                "context": { "capture": true, "written_at": WRITTEN } }),
        )?;
        next.status(202)?;
        let next = finished(&ws, &id_of(next.at(""))?)?;
        next.same("/actions/0/status", json!("proposed"))?;
        if next.at("/blocks").to_string().contains("not_journal") {
            return Err("a line left the note after a picture was opened".into());
        }
        let kept: bool = env.scalar(
            sqlx::query_scalar(
                "SELECT bool_or(r::text LIKE '%4AAQSkZJRg%') FROM ai_runs r WHERE account_id = $1",
            )
            .bind(uuid(&ws.account())?),
        )?;
        if kept {
            return Err("a run's row holds the picture".into());
        }
        Ok(())
    })
}

/// The host of the member's provider, as the app compares it.
fn host(ws: &Workspace) -> Result<String, String> {
    let url: String = ws.env.scalar(
        sqlx::query_scalar("SELECT base_url FROM ai_providers WHERE user_id = $1").bind(ws.user_id),
    )?;
    Ok(url
        .trim_start_matches("http://")
        .trim_end_matches("/v1")
        .to_string())
}

fn agreed(mut entry: Value, host: &str) -> Value {
    entry["host"] = json!(host);
    entry["terms"] = json!(4);
    entry
}

/// Where notes are encrypted, the server has the AI read an entry whose
/// provider the member agreed to, writes no line and keeps no text. The app is
/// told of the run, of the workflow and that the entry is only a request. The
/// text goes to no other address than the one agreed to.
fn sealed_entry(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let plan = device_workflow(&ws, "Plan")?;
    keys::install(env, ws.account_id, json!({ "pages": 1 }))?;
    let turns = vec![
        vec![
            ("start_workflow", json!({ "id": plan })),
            ("not_journal", json!({})),
        ],
        vec![],
    ];
    with_model(&ws, turns, || {
        let entry = agreed(to_read("run plan"), &host(&ws)?);
        let first = ws.post("/journal", entry.clone())?;
        first.status(201)?;
        first.same("/written", json!(false))?;
        first.same("/reading", json!(true))?;
        let again = ws.post("/journal", entry.clone())?;
        again.status(200)?;
        again.same("/written", json!(false))?;
        again.same("/reading", json!(true))?;

        let run = taken(&ws, &entry)?.at("/ai_run_id").clone();
        let run = run.as_str().ok_or("the entry has no AI run")?;
        finished(&ws, run)?.same("/status", json!("done"))?;
        let answer = taken(&ws, &entry)?;
        answer.same("/written", json!(false))?;
        answer.same("/anchor", Value::Null)?;
        answer.same("/left_note", json!(true))?;
        answer.same("/workflow", json!("queued"))?;
        let kept: bool = env.scalar(
            sqlx::query_scalar(
                "SELECT prompt <> '' OR transcript <> '[]' OR context::text LIKE '%run plan%' \
                 OR EXISTS (SELECT 1 FROM pages WHERE account_id = $2) FROM ai_runs WHERE id = $1",
            )
            .bind(uuid(run)?)
            .bind(ws.account_id),
        )?;
        if kept {
            return Err("the server kept the entry's text".into());
        }

        // Its run again, after the provider got another address. No model
        // listens there, so an attempt to send would fail with another error.
        moved(&ws, &format!("127.0.0.1:{}", free_port()?))?;
        env.exec(
            sqlx::query("UPDATE ai_runs SET status = 'running', prompt = 'run plan' WHERE id = $1")
                .bind(uuid(run)?),
        )?;
        run_job(env, "Ai::RunJob", json!({ "run_id": run }))?;
        let stopped = finished(&ws, run)?;
        stopped.same("/status", json!("failed"))?;
        stopped.same("/error", json!(NOT_ALLOWED))
    })
}

const NOT_ALLOWED: &str = "The AI provider changed since you allowed it.";

/// Points the member's provider at another `host`.
fn moved(ws: &Workspace, host: &str) -> Outcome {
    ws.env.exec(
        sqlx::query("UPDATE ai_providers SET base_url = $2 WHERE user_id = $1")
            .bind(ws.user_id)
            .bind(format!("http://{host}/v1")),
    )?;
    Ok(())
}

/// An answer to the AI's question about an encrypted workspace's entry goes to
/// the host that the member agreed to when they answered, or without one to the
/// host that the entry was sent to. The question stays in Needs you until an
/// answer is read.
fn sealed_answer(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    keys::install(env, ws.account_id, json!({ "pages": 1 }))?;
    let question = json!({ "question": "Which lease?", "options": ["Home", "Office"] });
    let turns = vec![vec![("ask_user", question)], vec![]];
    with_model(&ws, turns, || {
        let first = host(&ws)?;
        let entry = agreed(to_read("find the lease"), &first);
        ws.post("/journal", entry.clone())?.status(201)?;
        let run = taken(&ws, &entry)?.at("/ai_run_id").clone();
        finished(&ws, run.as_str().ok_or("the entry has no AI run")?)?
            .same("/question/text", json!("Which lease?"))?;
        let asks = |count: i64| ws.get("/needs")?.same("/count", json!(count));
        let answer = |context: Value| {
            ws.post(
                "/ai/runs",
                json!({ "prompt": "Home", "conversation_id": run, "context": context }),
            )
        };
        let read_as = |host: &str, status: &str| -> Outcome {
            let sent = answer(json!({ "agreed_host": host }))?;
            sent.status(202)?;
            finished(&ws, sent.at("/id").as_str().unwrap_or_default())?
                .same("/status", json!(status))
        };
        asks(1)?;

        let silent = format!("127.0.0.1:{}", free_port()?);
        moved(&ws, &silent)?;
        let refused = answer(json!({}))?;
        refused.status(409)?;
        refused.same("/error", json!(NOT_ALLOWED))?;
        answer(json!({ "agreed_host": first }))?.status(409)?;
        asks(1)?;
        read_as(&silent, "failed")?;
        asks(1)?;

        let next = first.replace("127.0.0.1", "localhost");
        moved(&ws, &next)?;
        read_as(&next, "done")?;
        asks(0)
    })
}

/// Without an agreement to the provider that is in use, an entry of an
/// encrypted workspace is refused with nothing saved, and `/journal/check`
/// says so before any text is sent. No refusal is a 401 or 403, for which the
/// phone deletes its token, unless it names no provider at all.
fn sealed_without_consent(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    keys::install(env, ws.account_id, json!({ "pages": 1 }))?;
    provider(&ws, free_port()?)?;
    let host = host(&ws)?;
    let reads = |host: &str, terms: i64, want: bool| -> Outcome {
        let asked = json!({ "host": host, "terms": terms });
        ws.post("/journal/check", asked)?
            .same("/reads", json!(want))?;
        if want {
            return Ok(());
        }
        let mut entry = agreed(to_read("walk"), host);
        entry["terms"] = json!(terms);
        ws.post("/journal", entry)?.status(409)
    };
    reads(&host, 4, true)?;
    reads("api.example.com", 4, false)?;
    reads(&host, 3, false)?;
    let long = agreed(to_read(&"long ".repeat(1_700)), &host);
    ws.post("/journal", long)?.status(422)?;
    ws.post("/journal", to_read("walk"))?
        .same("/locked", json!(true))?;
    ws.post("/journal/check", json!({ "host": host }))?
        .status(400)?;

    let set = |table: &str, change: &str, by: &str| {
        env.exec(
            sqlx::query(&format!("UPDATE {table} SET {change} WHERE {by} = $1")).bind(ws.user_id),
        )
    };
    set("ai_providers", "local = true", "user_id")?;
    reads(&host, 4, false)?;
    set("ai_providers", "local = false", "user_id")?;
    set("users", "ai_enabled = false", "id")?;
    reads(&host, 4, false)?;

    let saved: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT (SELECT count(*) FROM journal_entries WHERE account_id = $1) \
             + (SELECT count(*) FROM ai_runs WHERE account_id = $1)",
        )
        .bind(ws.account_id),
    )?;
    if saved != 0 {
        return Err("a refused entry left something behind".into());
    }
    Ok(())
}

/// An entry whose AI run failed is one of the runs that Working now lists as
/// finished, with the error.
fn failed_read(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    provider(&ws, free_port()?)?;
    let entry = to_read("run my weekly review");
    ws.post("/journal", entry.clone())?.status(201)?;
    let run = taken(&ws, &entry)?.at("/ai_run_id").clone();
    finished(&ws, run.as_str().unwrap_or_default())?.same("/status", json!("failed"))?;
    let working = ws.get("/working")?;
    working.same("/finished/0/id", run)?;
    working.same("/finished/0/status", json!("failed"))?;
    working.same("/finished/0/title", entry["text"].clone())?;
    if working.at("/finished/0/summary") == &json!("") {
        return Err("the failed run has no error".into());
    }
    Ok(())
}

/// An entry the AI can't read is written all the same.
fn entry_with_no_run(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let kept = |text: &str| -> Outcome {
        let entry = to_read(text);
        ws.post("/journal", entry.clone())?.status(201)?;
        let answer = taken(&ws, &entry)?;
        answer.same("/written", json!(true))?;
        answer.same("/ai_run_id", Value::Null)
    };
    kept("no model")?;
    let local = ws.create(
        "/ai/providers",
        json!({ "name": "Ollama", "kind": "openai", "base_url": "http://localhost:11434/v1",
            "model": "llama3.1", "local": true, "selected": true }),
    )?;
    kept("a model on the device")?;
    ws.delete(&format!("/ai/providers/{local}"))?.ok()?;
    provider(&ws, free_port()?)?;
    kept(&"long ".repeat(1_700))?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = false WHERE id = $1").bind(ws.user_id))?;
    kept("AI is off")
}

/// A start sent again with its run id answers the first one's run, also
/// while that run is going and whichever workflow the repeat names, and
/// answers a refused start's error again. The id of a run that is not a
/// workflow's is a 409.
fn start_sent_twice(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let review = workflow(&ws, "Weekly review")?;
    let agenda = workflow(&ws, "Stand-up agenda")?;
    let start = |workflow: &str, body: Value| ws.post(&format!("/workflows/{workflow}/run"), body);

    // With no model to run on, the start is refused and saved as failed.
    let failed = Uuid::new_v4().to_string();
    let refused = start(&review, json!({ "id": failed }))?;
    refused.status(422)?;
    refused.same("/run_id", json!(failed))?;
    let again = start(&review, json!({ "id": failed }))?;
    again.status(422)?;
    again.same("/repeated", json!(true))?;
    again.same("/error", refused.at("/error").clone())?;

    // A model that never answers, so that the run keeps going.
    let model = std::net::TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
    provider(&ws, model.local_addr().map_err(|e| e.to_string())?.port())?;
    let id = Uuid::new_v4().to_string();
    let first = start(&review, json!({ "id": id }))?;
    first.status(201)?;
    first.same("/run_id", json!(id))?;
    for named in [&review, &agenda] {
        let repeat = start(named, json!({ "id": id }))?;
        repeat.status(200)?;
        repeat.same(
            "",
            json!({ "run_id": id, "workflow_id": review, "repeated": true }),
        )?;
    }
    if runs_of(env, &ws)? != 2 {
        return Err("a repeated start made a run".into());
    }
    let question = ws.post("/ai/runs", json!({ "prompt": "What's on?", "context": {} }))?;
    start(&agenda, json!({ "id": id_of(&question.body)? }))?.status(409)?;

    // A run a device drives: the window whose first answer was lost is given
    // it again, and no other window is, nor anyone once it is going.
    let tidy = ws.create(
        "/workflows",
        json!({ "name": "Tidy", "runs_on": "device", "level": "auto", "steps": [
            { "kind": "tool", "tool": "tasks_create", "arguments": { "title": "Book the venue" } },
            { "kind": "tool", "tool": "tasks_create", "arguments": { "title": "Call the caterer" } },
        ] }),
    )?;
    let id = Uuid::new_v4().to_string();
    let [mine, other] = [Uuid::new_v4(), Uuid::new_v4()].map(
        |driver| json!({ "asked": true, "id": id, "loop": "device", "driver": driver.to_string() }),
    );
    let repeated = json!({ "run_id": id, "workflow_id": tidy, "repeated": true });
    let offer = start(&tidy, mine.clone())?;
    offer.status(201)?;
    start(&tidy, other)?.same("", repeated.clone())?;
    let again = start(&tidy, mine.clone())?;
    again.status(201)?;
    again.same("", offer.body.clone())?;
    ws.post(
        &format!("/ai/runs/{id}/tool_calls"),
        json!({ "calls": [{ "id": "step-1", "name": "tasks_create", "arguments": { "title": "Book the venue" }, "step": 0, "outputs": [] }] }),
    )?
    .ok()?;
    start(&tidy, mine)?.same("", repeated)
}

/// An entry that leaves its note unlinks its tasks, which are not in id order
/// in the table, while a reorder locks them.
fn entry_leaves_while_reordered(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let tidy = workflow(&ws, "Tidy")?;
    let turns: Vec<Turn> = vec![
        vec![
            ("start_workflow", json!({ "id": tidy })),
            ("not_journal", json!({})),
        ],
        vec![],
    ];
    let port = free_port()?;
    let stop = Arc::new(AtomicBool::new(false));
    let asked = AtomicUsize::new(0);
    // The first answer waits until the entry has its tasks.
    let linked = Arc::new(AtomicBool::new(false));
    let (ended, goes_on) = (stop.clone(), linked.clone());
    let listener = listen_raw(port, Arc::default(), stop.clone(), move |request, _| {
        while !goes_on.load(Ordering::Relaxed) && !ended.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(20));
        }
        answer(&turns, &asked, false, &request.body)
    })?;
    let result = (|| {
        provider(&ws, port)?;
        let entry = to_read("run tidy");
        ws.post("/journal", entry.clone())?.status(201)?;
        let [low, middle, high] = super::tasks::low_ids();
        for task in [&high, &middle, &low] {
            env.exec(
                sqlx::query(
                    "INSERT INTO tasks (id, account_id, title, page_id, source_anchor, \
                     created_at, updated_at) SELECT $1, account_id, 'Dig', page_id, anchor, \
                     now(), now() FROM journal_entries WHERE id = $2",
                )
                .bind(uuid(task)?)
                .bind(uuid(entry["id"].as_str().unwrap_or_default())?),
            )?;
        }
        let ((), reordered) = super::crossed(
            env,
            &middle,
            || {
                linked.store(true, Ordering::Relaxed);
                Ok(())
            },
            || ws.post("/tasks/reorder", json!({ "ids": [high, low] })),
        )?;
        reordered.ok()?;
        let deadline = Instant::now() + Duration::from_secs(20);
        while taken(&ws, &entry)?.at("/workflow") == "queued" && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
        }
        taken(&ws, &entry)?.same("/left_note", json!(true))?;
        ws.get(&format!("/tasks/{low}"))?
            .same("/page_id", Value::Null)
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    result
}
