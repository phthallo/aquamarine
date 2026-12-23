//! A capture message that asks for a workflow: the run names the workflow in
//! its answer, and the app starts it with a run id of its own.
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use aquamarine_contract::{Env, Outcome, Resp, Workspace, id_of};
use serde_json::{Value, json};
use uuid::Uuid;

use super::ai::{enabled, finished, free_port, listen_raw};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case(
        "capture_requests/names-a-workflow-and-starts-none",
        names_a_workflow,
    ),
    case(
        "capture_requests/a-start-sent-twice-makes-one-run",
        start_sent_twice,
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
        let listed = format!(
            "<workflows>\\n- Stand-up agenda (id: {agenda})\\n- Weekly review (id: {review})\\n</workflows>"
        );
        if !offered()? || !prompt.contains(&listed) {
            return Err(format!("the prompt lacks {listed}: {prompt}"));
        }
        if !prompt.contains("This message was written on Monday 2 November 2026, 22:00.")
            || !prompt.contains("Now is ")
        {
            return Err(format!("the prompt lacks one of the two times: {prompt}"));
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
            format!("Weekly review (only when started) (id: {review})"),
            format!("Weekly review (daily at 18:00) (id: {evening})"),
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
