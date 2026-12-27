//! The `meetings_tasks` tool (`aquamarine_core::meetings` and
//! `ai/workspace.rs`), over MCP, and what Meeting prep suggests after a
//! meeting (`ai/meeting_notes.rs`).
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("meetings/tasks-from-action-items", tasks_from_action_items),
    case("meetings/tasks-sealed-refused", sealed_refused),
    case("meetings/suggests-and-keeps-newer-text", keeps_newer_text),
    case("meetings/suggests-nothing-twice", nothing_twice),
    case("meetings/dismissed-stays-dismissed", stays_dismissed),
    case("meetings/remembers-when-added-again", added_again),
    case("meetings/removed-while-accepting", removed_while_accepting),
    case("meetings/keeps-line-endings", keeps_line_endings),
    case("meetings/no-note-no-model", no_note_no_model),
    case(
        "meetings/moved-cancelled-and-repeating",
        moved_and_repeating,
    ),
    case("meetings/two-members-at-one-meeting", two_members),
    case("meetings/two-notes-and-action-lines", two_notes),
];

fn call(ws: &Workspace, page: &str) -> Result<aquamarine_contract::Resp, String> {
    super::mcp::rpc(
        ws,
        &ws.token,
        "tools/call",
        json!({ "name": "meetings_tasks", "arguments": { "page_id": page } }),
    )
}

/// Kim, the one member, gets her item; Ana is no member, so her name stays
/// in the title. Done and linked lines are left out, and a second run makes
/// only the item added since.
fn tasks_from_action_items(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    // The Meetings extension's manifest, with its workflow and blueprint, registers.
    super::extensions::install(&ws, "meetings")?;
    let body = "# Planning\n\n- [ ] Kim: book the room, by 2027-03-12\n- [ ] Ana: send the slides\n- [x] Kim: write the agenda\n- [ ] [Old one](aquamarine:aquamarine/task-1)\n";
    let page = ws.create("/pages", json!({ "title": "Planning", "body": body }))?;

    let first = call(&ws, &page)?;
    first.same("/result/isError", json!(false))?;
    let created = first.at("/result/structuredContent/created");
    let rows: Vec<(Value, Value, Value)> = created
        .as_array()
        .ok_or("no created list")?
        .iter()
        .map(|t| {
            (
                t["title"].clone(),
                t["due_on"].clone(),
                t["page_id"].clone(),
            )
        })
        .collect();
    let wanted = vec![
        (json!("book the room"), json!("2027-03-12"), json!(page)),
        (json!("Ana: send the slides"), Value::Null, json!(page)),
    ];
    if rows != wanted {
        return Err(format!("made {rows:?}"));
    }
    let kim = created[0]["assignee_id"].clone();
    if kim != json!(ws.user_id.to_string()) {
        return Err(format!("the room went to {kim}"));
    }

    // The first run linked its lines; the person then adds an item and
    // writes one again, unlinked, which its title finds.
    let linked = ws.get(&format!("/pages/{page}"))?;
    let current = linked.at("/body").as_str().unwrap_or_default().to_string();
    ws.patch(
        &format!("/pages/{page}"),
        json!({ "body": format!("{current}- [ ] Kim: order lunch\n- [ ] Ana: send the slides\n") }),
    )?
    .status(200)?;
    let again = call(&ws, &page)?;
    again.same("/result/isError", json!(false))?;
    again.same(
        "/result/structuredContent/skipped",
        json!(["Ana: send the slides"]),
    )?;
    again.same(
        "/result/structuredContent/created/0/title",
        json!("order lunch"),
    )?;
    let count: i64 = env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM tasks WHERE account_id = $1 AND page_id = $2")
            .bind(ws.account_id)
            .bind(Uuid::parse_str(&page).map_err(|e| e.to_string())?),
    )?;
    if count != 3 {
        return Err(format!("the note has {count} tasks"));
    }
    let linked = ws.get(&format!("/pages/{page}"))?;
    let text = linked.at("/body").as_str().unwrap_or_default().to_string();
    if !text.contains("- [ ] Kim: [book the room](aquamarine:aquamarine/task-")
        || !text.contains("- [ ] [Ana: send the slides](aquamarine:aquamarine/task-")
    {
        return Err(format!("the note reads {text:?}"));
    }

    // Undoing the first run removes its two tasks and their links.
    let action: Uuid = env.insert(
        sqlx::query(
            "SELECT id FROM ai_actions WHERE account_id = $1 AND tool = 'meetings_tasks' \
             AND status = 'applied' ORDER BY created_at LIMIT 1",
        )
        .bind(ws.account_id),
    )?;
    let undo = || ws.post(&format!("/ai/actions/{action}/undo"), json!({}));
    let room = aquamarine_contract::id_of(&created[0])?;
    let mine = ws.create("/tasks", json!({ "title": "Mine", "parent_id": room }))?;
    undo()?.refused(
        409,
        "This was edited after the change, so undo would lose that edit.",
    )?;
    ws.delete(&format!("/tasks/{mine}"))?.status(204)?;
    undo()?.status(200)?;
    let left: i64 = env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM tasks WHERE account_id = $1 AND page_id = $2")
            .bind(ws.account_id)
            .bind(Uuid::parse_str(&page).map_err(|e| e.to_string())?),
    )?;
    if left != 1 {
        return Err(format!("after undo the note has {left} tasks"));
    }
    let after = ws.get(&format!("/pages/{page}"))?;
    let text = after.at("/body").as_str().unwrap_or_default().to_string();
    if !text.contains("- [ ] Kim: book the room, by 2027-03-12\n- [ ] Ana: send the slides\n") {
        return Err(format!("after undo the note reads {text:?}"));
    }
    Ok(())
}

/// A sealed note's action items can't be read without its key.
fn sealed_refused(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    super::keys::encrypt_pages(env, &ws)?;
    let page = Uuid::new_v4().to_string();
    ws.post(
        "/pages",
        json!({ "id": page, "ciphertext": super::keys::blob()?, "key_version": 1 }),
    )?
    .status(201)?;
    let resp = call(&ws, &page)?;
    resp.same("/result/isError", json!(true))?;
    let text = resp
        .at("/result/content/0/text")
        .as_str()
        .unwrap_or_default()
        .to_string();
    if !text.contains("end-to-end encrypted") {
        return Err(format!("refused with {text:?}"));
    }
    Ok(())
}

/// A model that makes the calls it is given in one turn, then stops.
pub(super) struct Model {
    pub(super) port: u16,
    calls: Arc<Mutex<Vec<(String, Value)>>>,
    asked: Arc<Mutex<Vec<super::settings::Delivery>>>,
    stop: Arc<AtomicBool>,
    listener: Option<std::thread::JoinHandle<()>>,
}

impl Model {
    pub(super) fn start() -> Result<Self, String> {
        let port = super::ai::free_port()?;
        let calls: Arc<Mutex<Vec<(String, Value)>>> = Arc::default();
        let asked: Arc<Mutex<Vec<super::settings::Delivery>>> = Arc::default();
        let stop = Arc::new(AtomicBool::new(false));
        let next = calls.clone();
        let listener = super::ai::listen_raw(
            port,
            asked.clone(),
            stop.clone(),
            move |request, _| {
                let sent: Value = serde_json::from_str(&request.body).unwrap_or_default();
                let answered = sent["messages"]
                    .as_array()
                    .and_then(|m| m.last())
                    .is_some_and(|m| m["role"] == json!("tool"));
                let calls: Vec<Value> = next
                    .lock()
                    .unwrap()
                    .iter()
                    .enumerate()
                    .map(|(n, (name, arguments))| {
                        json!({ "id": format!("call_{n}"), "type": "function",
                        "function": { "name": name, "arguments": arguments.to_string() } })
                    })
                    .collect();
                let message = if answered || calls.is_empty() {
                    json!({ "role": "assistant", "content": "Nothing to add." })
                } else {
                    json!({ "role": "assistant", "content": null, "tool_calls": calls })
                };
                let finish = if message["content"].is_null() {
                    "tool_calls"
                } else {
                    "stop"
                };
                let body = json!({ "choices": [{ "index": 0, "message": message, "finish_reason": finish }] })
                .to_string();
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
            },
        )?;
        Ok(Self {
            port,
            calls,
            asked,
            stop,
            listener: Some(listener),
        })
    }

    pub(super) fn will_call(&self, calls: Vec<(&str, Value)>) {
        *self.calls.lock().unwrap() = calls
            .into_iter()
            .map(|(name, arguments)| (name.to_string(), arguments))
            .collect();
    }

    pub(super) fn times_asked(&self) -> usize {
        self.asked.lock().unwrap().len()
    }

    /// The first message of the newest run.
    pub(super) fn prompt(&self) -> String {
        let asked = self.asked.lock().unwrap();
        let sent: Value = asked
            .last()
            .and_then(|request| serde_json::from_str(&request.body).ok())
            .unwrap_or_default();
        sent["messages"][1].to_string()
    }

    /// What the calls of the newest run were answered, in order.
    pub(super) fn answers(&self) -> Vec<String> {
        let asked = self.asked.lock().unwrap();
        let sent: Value = asked
            .last()
            .and_then(|request| serde_json::from_str(&request.body).ok())
            .unwrap_or_default();
        sent["messages"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|m| m["role"] == json!("tool"))
            .map(|m| m["content"].as_str().unwrap_or_default().to_string())
            .collect()
    }
}

impl Drop for Model {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(listener) = self.listener.take() {
            let _ = listener.join();
        }
    }
}

/// A member with Meeting prep, as the "Ready-made" tab adds it.
struct Member<'e> {
    ws: Workspace<'e>,
    agent: Value,
    /// The workflow that starts when an event ends.
    workflow: String,
}

impl<'e> Member<'e> {
    /// `name`: the agent's own, as no two in a workspace share one.
    fn new(ws: Workspace<'e>, model: &Model, name: &str) -> Result<Self, String> {
        ws.env.exec(
            sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id),
        )?;
        ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{}/v1", model.port), "model": "llama3", "selected": true }),
        )?;
        let pack = pack()?;
        let made = ws.post(
            "/settings/agents",
            json!({ "name": name, "slug": pack["slug"] }),
        )?;
        made.status(201)?;
        let agent = made.body["agents"]
            .as_array()
            .and_then(|agents| agents.iter().find(|a| a["name"] == json!(name)))
            .map(|a| a["user_id"].clone())
            .ok_or_else(|| format!("the answer lists no agent: {}", made.body))?;
        let workflow = add_workflow(&ws, &agent, "recap_after_meetings")?;
        Ok(Self {
            ws,
            agent,
            workflow,
        })
    }

    /// Lets "Prep before meetings" add `line` to the note's "Prep", and
    /// accepts it.
    fn prepare(&self, model: &Model, note: &str, line: &str) -> Outcome {
        let text = format!("## Prep\n\n{line}");
        let workflow = add_workflow(&self.ws, &self.agent, "prep_before_meetings")?;
        model.will_call(vec![("notes_append", json!({ "id": note, "text": text }))]);
        self.ws
            .post(&format!("/workflows/{workflow}/run"), json!({}))?
            .status(201)?;
        super::ai::newest_run(&self.ws, &workflow, 1)?;
        self.accept_all()?;
        model.will_call(Vec::new());
        let body = self.body(note)?;
        let prepared = body.contains(&format!("## Prep\n{line}\n"));
        expect("the prepared note reads", &body, prepared)
    }

    fn run_now(&self, runs: usize) -> Outcome {
        self.ws
            .post(&format!("/workflows/{}/run", self.workflow), json!({}))?
            .status(201)?;
        self.ended(runs)
    }

    fn note(&self, title: &str, body: &str) -> Result<String, String> {
        self.ws
            .create("/pages", json!({ "title": title, "body": body }))
    }

    fn body(&self, note: &str) -> Result<String, String> {
        let page = self.ws.get(&format!("/pages/{note}"))?;
        Ok(page.at("/body").as_str().unwrap_or_default().to_string())
    }

    /// An event that ended `ago` minutes ago and links `notes`.
    fn event(&self, ago: i64, notes: &[&str]) -> Result<String, String> {
        let refs: Vec<String> = notes
            .iter()
            .map(|n| format!("aquamarine/note-{n}"))
            .collect();
        self.ws.create(
            "/calendar_events",
            json!({ "title": "Planning", "starts_at": at(-ago - 30), "ends_at": at(-ago), "record_refs": refs }),
        )
    }

    /// Lets the minute job look at what ended in the last ten minutes, and
    /// waits until the run it starts has ended; the workflow then has
    /// `runs`.
    fn tick(&self, runs: usize) -> Outcome {
        self.ws.env.exec(
            sqlx::query(
                "UPDATE workflow_starts SET checked_through = (now() AT TIME ZONE 'UTC') - interval '10 minutes' \
                 WHERE workflow_id = $1",
            )
            .bind(Uuid::parse_str(&self.workflow).map_err(|e| e.to_string())?),
        )?;
        super::ai::workflows_job(self.ws.env)?;
        self.ended(runs)
    }

    fn ended(&self, runs: usize) -> Outcome {
        if runs == 0 {
            let listed = self.ws.get(&format!("/workflows/{}/runs", self.workflow))?;
            return listed.same("", json!([]));
        }
        super::ai::newest_run(&self.ws, &self.workflow, runs).map(|_| ())
    }

    /// The changes that wait for this member, oldest first.
    fn waiting(&self) -> Result<Vec<Value>, String> {
        let listed = self.ws.get("/ai/actions?status=proposed")?;
        let mut all = listed.body.as_array().cloned().unwrap_or_default();
        all.sort_by_key(|a| a["created_at"].as_str().unwrap_or_default().to_string());
        Ok(all)
    }

    fn accept(&self, action: &Value) -> Result<aquamarine_contract::Resp, String> {
        let id = action["id"].as_str().ok_or("a change has no id")?;
        self.ws.post(&format!("/ai/actions/{id}/apply"), json!({}))
    }

    fn accept_all(&self) -> Outcome {
        for action in self.waiting()? {
            self.accept(&action)?.same("/status", json!("applied"))?;
        }
        Ok(())
    }

    fn told(&self) -> Result<i64, String> {
        self.ws.env.scalar(
            sqlx::query_scalar("SELECT count(*) FROM notifications WHERE user_id = $1")
                .bind(self.ws.user_id),
        )
    }
}

fn pack() -> Result<Value, String> {
    serde_json::from_str(include_str!(
        "../../../../community/agents/standing/meeting-prep.json"
    ))
    .map_err(|e| e.to_string())
}

fn add_workflow(ws: &Workspace, agent: &Value, id: &str) -> Result<String, String> {
    let pack = pack()?;
    let entry = pack["workflows"]
        .as_array()
        .and_then(|all| all.iter().find(|w| w["id"] == json!(id)))
        .ok_or_else(|| format!("the pack has no workflow {id}"))?;
    ws.create(
        "/workflows",
        json!({ "name": entry["name"], "instructions": entry["instructions"], "starts": entry["starts"],
                "agent_id": agent, "level": pack["tier"] }),
    )
}

fn at(minutes: i64) -> String {
    (chrono::Utc::now() + chrono::TimeDelta::minutes(minutes))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string()
}

fn decision(note: &str, line: &str, quote: &str) -> (&'static str, Value) {
    (
        "notes_upsert",
        json!({ "id": note, "section": "Decisions", "entries": [line], "source_text": quote }),
    )
}

fn task(note: &str, title: &str, quote: &str) -> (&'static str, Value) {
    (
        "tasks_create",
        json!({ "title": title, "page_id": note, "source_text": quote }),
    )
}

pub(super) fn expect(what: &str, found: impl std::fmt::Debug, wanted: bool) -> Outcome {
    if wanted {
        Ok(())
    } else {
        Err(format!("{what}: {found:?}"))
    }
}

/// Whether the newest run's call `at` was answered with `text`.
pub(super) fn answered(model: &Model, at: usize, text: &str) -> Outcome {
    let answers = model.answers();
    match answers.get(at) {
        Some(answer) if answer.contains(text) => Ok(()),
        _ => Err(format!("call {at} was not answered {text:?}: {answers:#?}")),
    }
}

const NOTES: &str = "# Planning\n\n## Decisions\n\n- Tickets are free.\n- Ana runs the desk.\n\n## Notes\n\nWe take Hall B for the fair. The permit is stuck at the city office.\n";

/// A decision and a task wait, each with the sentence it comes from. What
/// the person writes before accepting stays, in its place, and the note
/// only gets lines. Replacing the section or the note isn't offered, and a
/// change with no quote, or with words the note doesn't have, isn't made.
fn keeps_newer_text(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env.workspace()?, &model, "Meeting prep")?;
    let note = kim.note("Planning", NOTES)?;
    kim.event(8, &[&note])?;
    let other = kim.note("Other", "We take Hall B for the fair.")?;
    model.will_call(vec![
        decision(&note, "Hall B is the venue", "We take Hall B for the fair."),
        task(&note, "Call the city office", "The permit is stuck at the city office."),
        ("notes_replace_section", json!({ "id": note, "heading": "Decisions", "text": "- Mine", "version": "1" })),
        ("notes_update", json!({ "id": note, "body": "Mine" })),
        ("notify_me", json!({ "title": "Done" })),
        ("notes_upsert", json!({ "id": note, "section": "Decisions", "entries": ["Doors open at nine"] })),
        decision(&note, "Doors open at nine", "Doors open at nine."),
        decision(&note, "Admission costs nothing", "Tickets are free."),
        decision(&note, "Tickets are free", "We take Hall B"),
        decision(&other, "Hall B is the venue", "We take Hall B for the fair."),
        ("notes_upsert", json!({ "id": note, "section": "Recap", "entries": ["Hall B"], "source_text": "We take Hall B" })),
    ]);
    kim.tick(1)?;
    for (at, text) in [
        (2, "There is no tool"),
        (3, "There is no tool"),
        (4, "There is no tool"),
        (5, "copy the sentence"),
        (6, "word for word"),
        (7, "in the section Decisions already"),
        (8, "has it already"),
        (9, "a note this run is for"),
        (10, "add decisions to the section Decisions"),
    ] {
        answered(&model, at, text)?;
    }
    let waiting = kim.waiting()?;
    let quotes: Vec<&Value> = waiting
        .iter()
        .map(|a| &a["arguments"]["source_text"])
        .collect();
    if quotes
        != [
            &json!("We take Hall B for the fair."),
            &json!("The permit is stuck at the city office."),
        ]
    {
        return Err(format!("these wait: {waiting:?}"));
    }

    // The person puts their own order and words in the section meanwhile.
    let edited = NOTES.replace(
        "- Tickets are free.\n- Ana runs the desk.\n",
        "- Ana runs the desk.\n- Tickets are free for children.\n- Doors open at ten.\n",
    ) + "\nSam brings the chairs.\n";
    ws_body(&kim, &note, &edited)?;
    kim.accept_all()?;
    let wanted = edited.replace(
        "- Doors open at ten.\n",
        "- Doors open at ten.\n- Hall B is the venue\n",
    );
    let now = kim.body(&note)?;
    expect("after accepting, the note reads", &now, now == wanted)?;
    let made = kim.ws.get("/tasks?status=inbox")?;
    let titles = made.pluck("", "title");
    expect(
        "the tasks are",
        &titles,
        titles == [json!("Call the city office")],
    )?;
    made.same("/0/page_id", json!(note))?;

    // Only the same words are the same decision.
    let body = "## Decisions\n\n- Tickets cost 5 euros for every adult.\n\n## Notes\n\nAdults pay 8 euros after all. Doors open on 3 May. Ana has the keys on 3 May. Children pay too. Am 10. Mai proben wir. Am 12. Mai ist das Fest.\n";
    ws_body(&kim, &note, body)?;
    let entry = |line: &str, quote: &str| decision(&note, line, quote);
    model.will_call(vec![
        entry(
            "Tickets cost 8 euros for every adult",
            "Adults pay 8 euros after all.",
        ),
        entry("3 May: doors open", "Doors open on 3 May."),
        entry("3 May: Ana has the keys", "Ana has the keys on 3 May."),
        entry(
            "* tickets cost 5 euros for every  Adult",
            "Children pay too.",
        ),
        entry("10. Mai: Probe", "Am 10. Mai proben wir."),
        entry("12. Mai: **Fest**", "Am 12. Mai ist das Fest."),
    ]);
    kim.run_now(2)?;
    answered(&model, 3, "has it already")?;
    kim.accept_all()?;
    let now = kim.body(&note)?;
    let wanted = body.replace(
        "adult.\n",
        "adult.\n- Tickets cost 8 euros for every adult\n- 3 May: doors open\n- 3 May: Ana has the keys\n- 10\\. Mai: Probe\n- 12\\. Mai: \\*\\*Fest\\*\\*\n",
    );
    expect("with each decision, the note reads", &now, now == wanted)
}

fn ws_body(member: &Member, note: &str, body: &str) -> Outcome {
    member
        .ws
        .patch(&format!("/pages/{note}"), json!({ "body": body }))?
        .status(200)
}

/// A second run on the same note, asked for with "Run now", suggests
/// nothing again: not what waits, what was accepted, what was dismissed, nor
/// what the person did themselves, also when it is quoted or worded another
/// way. It then leaves no card and no notification.
fn nothing_twice(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env.workspace()?, &model, "Meeting prep")?;
    let body = "Notes of the day.\n\nWe take Hall B for the fair. The permit is stuck at the city office.\n\nAna sends the slides. Lee asks for a quote.\n";
    let note = kim.note("Planning", body)?;
    kim.event(8, &[&note])?;
    let calls = || {
        vec![
            decision(&note, "Hall B is the venue", "We take Hall B for the fair."),
            task(
                &note,
                "Call the city office",
                "The permit is stuck at the city office.",
            ),
            task(&note, "Send the slides", "Ana sends the slides."),
        ]
    };
    model.will_call(calls());
    kim.tick(1)?;
    let waiting = kim.waiting()?;
    let [venue, permit, slides] = &waiting[..] else {
        return Err(format!("these wait: {waiting:?}"));
    };
    kim.accept(venue)?.same("/status", json!("applied"))?;
    let dismissed = permit["id"].as_str().unwrap_or_default();
    kim.ws
        .post(&format!("/ai/actions/{dismissed}/reject"), json!({}))?
        .ok()?;
    // A note without the section got one.
    let now = kim.body(&note)?;
    expect(
        "the note reads",
        &now,
        now == format!("{body}\n## Decisions\n- Hall B is the venue\n"),
    )?;
    // The person moves the decision out, and makes a task of the note that
    // is done by now.
    ws_body(&kim, &note, body)?;
    let quote = kim.ws.create(
        "/tasks",
        json!({ "title": "Ask for a quote", "page_id": note }),
    )?;
    kim.ws
        .post(&format!("/tasks/{quote}/complete"), json!({}))?
        .ok()?;
    let told = kim.told()?;

    model.will_call(vec![
        decision(&note, "The fair is in Hall B", "We take Hall B"),
        task(
            &note,
            "Ring the city about the permit",
            "The permit is stuck at the city office.",
        ),
        task(&note, "Mail the slides", "sends the slides"),
        task(&note, "Ask for a quote", "Lee asks for a quote."),
    ]);
    kim.ws
        .post(&format!("/workflows/{}/run", kim.workflow), json!({}))?
        .status(201)?;
    kim.ended(2)?;
    for at in 0..4 {
        answered(&model, at, "Leave this")?;
    }
    let left = kim.waiting()?;
    if left.len() != 1 || left[0]["id"] != slides["id"] {
        return Err(format!("after the second run these wait: {left:?}"));
    }
    let now = kim.told()?;
    expect("notifications", now, now == told)?;

    // A later decision for the section doesn't take an earlier one's place.
    for (runs, line, quote) in [
        (3, "Ana shows the slides", "Ana sends the slides."),
        (4, "Lee compares prices", "Lee asks for a quote."),
    ] {
        model.will_call(vec![decision(&note, line, quote)]);
        kim.run_now(runs)?;
    }
    let left = kim.waiting()?.len();
    expect("changes that wait", left, left == 3)?;

    // A dismissed quote of two words doesn't stand for a sentence with them.
    ws_body(&kim, &note, "Lee likes Hall B\n")?;
    model.will_call(vec![decision(&note, "Hall B it is", "Hall B")]);
    kim.run_now(5)?;
    let waiting = kim.waiting()?;
    let short = waiting.last().ok_or("nothing waits")?;
    expect("it waits", short, waiting.len() == 4)?;
    let short = short["id"].as_str().unwrap_or_default();
    kim.ws
        .post(&format!("/ai/actions/{short}/reject"), json!({}))?
        .ok()?;
    let deposit = "We pay the deposit for Hall B before June.";
    ws_body(&kim, &note, &format!("{deposit}\n"))?;
    model.will_call(vec![decision(&note, "Pay the deposit by June", deposit)]);
    kim.run_now(6)?;
    let left = kim.waiting()?.len();
    expect("with the longer sentence these wait", left, left == 4)
}

/// What was dismissed or undone stays away when a later run quotes more or
/// less of the sentence, in the same words or others, also once the note was
/// edited. Another part of the sentence, or the same words in another place,
/// is something new.
fn stays_dismissed(env: &Env) -> Outcome {
    const HALL: &str =
        "We take Hall B because it is closer to the station and costs less than Hall C.";
    const BUS: &str =
        "Sam books the bus for everyone from the north who said they would come on Friday.";
    let model = Model::start()?;
    let kim = Member::new(env.workspace()?, &model, "Meeting prep")?;
    let body = format!(
        "{HALL} {BUS}\n\nLee pays and Ana asks for a quote.\n\n会場はホールBに決めました。\n\n## Budget\n\nApproved.\n"
    );
    let note = kim.note("Planning", &body)?;
    kim.event(8, &[&note])?;
    let capitals = note.to_uppercase();
    let plain = note.replace('-', "");
    let mut hall = decision(&capitals, "Hall B is the venue", "We take Hall B");
    hall.1["source_around"] = json!("Mine");
    model.will_call(vec![
        hall,
        decision(&note, "The bus is booked", BUS),
        task(&plain, "Pay for the hall", HALL),
        task(&note, "Book the bus", "Sam books the bus"),
        decision(&plain, "Lee pays", "Lee pays"),
        decision(&note, "会場はホールB", "会場はホールBに決めました。"),
        decision(&note, "The budget is approved", "Approved."),
    ]);
    kim.tick(1)?;
    let waiting = kim.waiting()?;
    expect("these wait", &waiting, waiting.len() == 7)?;
    for (at, action) in waiting.iter().enumerate() {
        let id = action["id"].as_str().unwrap_or_default();
        let how = if at < 2 { "undo" } else { "reject" };
        if how == "undo" {
            kim.accept(action)?.same("/status", json!("applied"))?;
        }
        kim.ws
            .post(&format!("/ai/actions/{id}/{how}"), json!({}))?
            .ok()?;
    }
    let now = kim.body(&note)?;
    expect("the note reads", &now, now == body)?;

    let edited = body.replace("than Hall C.", "than Hall C does.") + "\n## Venue\n\nApproved.\n";
    let runs = [
        (
            &body,
            vec![
                (decision(&note, "Hall B is the venue", HALL), false),
                (
                    decision(&note, "A bus is booked", "Sam books the bus"),
                    false,
                ),
                (task(&note, "Pay for the hall", "We take Hall B"), false),
                (task(&note, "Get a bus", BUS), false),
                (
                    decision(&note, "ホールBに決定", "場はホールBに決めました"),
                    false,
                ),
                (decision(&note, "Lee pays", "Lee pays"), false),
                (
                    decision(&note, "Ana gets a quote", "Ana asks for a quote"),
                    true,
                ),
            ],
        ),
        (
            &edited,
            vec![
                (
                    decision(&note, "The fair is in Hall B", "We take Hall B because"),
                    false,
                ),
                (
                    task(&note, "Pay for Hall B", "We take Hall B because"),
                    false,
                ),
                (
                    decision(&note, "The budget is fine", "Budget\n\nApproved."),
                    false,
                ),
                (
                    decision(&note, "The venue is approved", "Venue\n\nApproved."),
                    true,
                ),
            ],
        ),
    ];
    let mut wrong = Vec::new();
    for (run, (body, calls)) in runs.into_iter().enumerate() {
        ws_body(&kim, &note, body)?;
        let before = kim.waiting()?.len();
        model.will_call(calls.iter().map(|(call, _)| call.clone()).collect());
        kim.run_now(run + 2)?;
        let answers = model.answers();
        for (at, (call, new)) in calls.iter().enumerate() {
            let refused = answers
                .get(at)
                .is_some_and(|a| a.contains("suggested from the same words before"));
            if refused == *new {
                wrong.push(call.1.clone());
            }
        }
        let added = kim.waiting()?.len() - before;
        if added != calls.iter().filter(|(_, new)| *new).count() {
            wrong.push(json!(added));
        }
    }
    expect("decided the wrong way", &wrong, wrong.is_empty())?;

    // What is kept to know the sentence by is the server's own, and goes with
    // the quote and when the notes are encrypted.
    let id = Uuid::parse_str(waiting[0]["id"].as_str().unwrap_or_default())
        .map_err(|e| e.to_string())?;
    let around = || -> Result<Option<String>, String> {
        env.scalar(
            sqlx::query_scalar("SELECT source_around FROM ai_actions WHERE id = $1").bind(id),
        )
    };
    let kept = around()?;
    expect("kept", &kept, kept == Some(format!("{HALL} {BUS}\n")))?;
    for shown in [
        kim.ws.get("/ai/actions?status=proposed")?.body,
        kim.ws.get(&format!("/records/page/{note}/marks"))?.body,
        json!(waiting),
    ] {
        let shown = shown.to_string();
        let leaks = [
            "source_around",
            "Mine",
            "closer to the station and costs less than Hall C. Sam",
        ];
        expect(
            "answered",
            &shown,
            !leaks.iter().any(|text| shown.contains(text)),
        )?;
    }
    env.exec(
        sqlx::query("UPDATE ai_actions SET arguments = arguments - 'source_text' WHERE id = $1")
            .bind(id),
    )?;
    let kept = around()?;
    expect("without its quote, kept", &kept, kept.is_none())?;
    super::keys::encrypt_pages(env, &kim.ws)?;
    let left: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM ai_actions WHERE account_id = $1 AND source_around IS NOT NULL",
        )
        .bind(kim.ws.account_id),
    )?;
    expect("with the notes encrypted, kept", left, left == 0)
}

/// Meeting prep removed and added again still knows what the member decided
/// and what it wrote in "Prep". What only waited can be suggested again.
fn added_again(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env.workspace()?, &model, "Meeting prep")?;
    let note = kim.note("Planning", "## Prep\n")?;
    kim.prepare(&model, &note, "- [ ] Open: the budget")?;
    // Ticked, a prepared line is still one.
    let body = kim.body(&note)?.replace("[ ]", "[x]")
        + "\n## Notes\n\nWe take Hall B. The permit is stuck. Sam books the bus. Ana sends the slides.\n";
    ws_body(&kim, &note, &body)?;
    kim.event(8, &[&note])?;
    model.will_call(vec![
        decision(&note, "Hall B is the venue", "We take Hall B."),
        task(&note, "Call the city office", "The permit is stuck."),
        decision(&note, "Sam has the bus", "Sam books the bus."),
        task(&note, "Send the slides", "Ana sends the slides."),
    ]);
    kim.tick(1)?;
    let waiting = kim.waiting()?;
    let [venue, permit, bus, _slides] = &waiting[..] else {
        return Err(format!("these wait: {waiting:?}"));
    };
    kim.accept(venue)?.same("/status", json!("applied"))?;
    kim.accept(bus)?.same("/status", json!("applied"))?;
    for (action, how) in [(bus, "undo"), (permit, "reject")] {
        let id = action["id"].as_str().unwrap_or_default();
        kim.ws
            .post(&format!("/ai/actions/{id}/{how}"), json!({}))?
            .ok()?;
    }
    // The member took the accepted line out of the note.
    ws_body(&kim, &note, &body)?;

    let mut kim = kim;
    for time in ["first", "second"] {
        let agent = kim.agent.as_str().unwrap_or_default();
        kim.ws
            .delete(&format!("/settings/agents/{agent}"))?
            .status(204)?;
        kim = Member::new(kim.ws, &model, "Meeting prep")?;
        model.will_call(vec![
            decision(&note, "The fair is in Hall B", "We take Hall B"),
            task(&note, "Ring the city", "The permit is stuck."),
            decision(&note, "The bus is booked", "Sam books the bus."),
            decision(&note, "The budget is open", "Open: the budget"),
            task(&note, "Mail the slides", "Ana sends the slides."),
        ]);
        kim.run_now(1)?;
        for at in 0..3 {
            answered(&model, at, "suggested from the same words before")
                .map_err(|e| format!("added again the {time} time, {e}"))?;
        }
        answered(&model, 3, "Prep was written before the meeting")?;
        let left = kim.waiting()?;
        let titles: Vec<&Value> = left.iter().map(|a| &a["arguments"]["title"]).collect();
        expect("these wait", &titles, titles == [&json!("Mail the slides")])?;
    }

    let page = kim.ws.get(&format!("/pages/{note}"))?.body.to_string();
    expect("answered", &page, !page.contains("meeting_record"))?;
    super::keys::encrypt_pages(env, &kim.ws)?;
    let kept: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM pages p WHERE account_id = $1 \
             AND to_jsonb(p) ->> 'meeting_record' IS NOT NULL",
        )
        .bind(kim.ws.account_id),
    )?;
    expect("with the notes encrypted, kept", kept, kept == 0)
}

/// Removing Meeting prep with its workflow, its agent, its member or their
/// workspace while a suggestion is accepted: one waits for the other,
/// whichever is first, and none fails.
fn removed_while_accepting(env: &Env) -> Outcome {
    let model = Model::start()?;
    let mut wrong = Vec::new();
    for how in [
        "workflow",
        "agent",
        "member",
        "leaving",
        "profile",
        "workspace",
    ] {
        for removal_first in [true, false] {
            let owner = env.workspace()?;
            let lee = super::notifications::second_member(env, &owner)?;
            let account = owner.account_id;
            let (ws, other) = if how == "workspace" {
                (owner, lee)
            } else {
                (lee, owner)
            };
            let prep = Member::new(ws, &model, "Meeting prep")?;
            let mut notes = [prep.note("Planning", NOTES)?, prep.note("Budget", NOTES)?];
            notes.sort();
            let [low, high] = &notes;
            prep.event(8, &[low, high])?;
            let quote = "The permit is stuck at the city office.";
            model.will_call(vec![
                task(low, "Call the city office", quote),
                task(high, "Ask about the permit", quote),
                decision(low, "Hall B is the venue", "We take Hall B for the fair."),
            ]);
            prep.tick(1)?;
            let waiting = prep.waiting()?;
            let [first, second, venue] = &waiting[..] else {
                return Err(format!("these wait: {waiting:?}"));
            };
            for action in [first, second] {
                let id = action["id"].as_str().unwrap_or_default();
                prep.ws
                    .post(&format!("/ai/actions/{id}/reject"), json!({}))?
                    .ok()?;
            }
            let ws = &prep.ws;
            let membership: Uuid = env.scalar(
                sqlx::query_scalar(
                    "SELECT id FROM memberships WHERE account_id = $1 AND user_id = $2",
                )
                .bind(account)
                .bind(ws.user_id),
            )?;
            let code = if how == "profile" {
                let ip = format!("203.0.113.{}", 220 + u8::from(removal_first));
                super::keys::profile_code(env, &ws.email, &ip)?
            } else {
                Value::Null
            };
            let remove = || match how {
                "workflow" => ws.delete(&format!("/workflows/{}", prep.workflow)),
                "agent" => ws.delete(&format!(
                    "/settings/agents/{}",
                    prep.agent.as_str().unwrap_or_default()
                )),
                "member" => other.delete(&format!("/settings/members/{membership}")),
                "leaving" => ws.delete("/settings/membership"),
                "profile" => ws.call("DELETE", "/profile", aquamarine_contract::Body::Json(&code)),
                _ => ws.delete(&format!("/accounts/{account}")),
            };
            // Holding one note makes the first request wait halfway.
            let (removed, accepted) = if removal_first {
                super::crossed_on(env, "pages", high, remove, || prep.accept(venue))?
            } else {
                let accept = || prep.accept(venue);
                let (accepted, removed) = super::crossed_on(env, "pages", low, accept, remove)?;
                (removed, accepted)
            };
            let wanted = if removal_first { 404 } else { 200 };
            if removed.status >= 300 || accepted.status != wanted {
                wrong.push((how, removal_first, removed.status, accepted.status));
            }
        }
    }
    expect(
        "removed how, before the accept, the answers",
        &wrong,
        wrong.is_empty(),
    )?;

    // A run that goes on can add a change and then write to its note.
    let kim = Member::new(env.workspace()?, &model, "Meeting prep")?;
    let note = kim.note("Planning", NOTES)?;
    kim.event(8, &[&note])?;
    model.will_call(vec![decision(
        &note,
        "Hall B is the venue",
        "We take Hall B for the fair.",
    )]);
    kim.tick(1)?;
    kim.accept_all()?;
    let mut tx = env.begin()?;
    env.exec_in(
        &mut tx,
        sqlx::query(
            "INSERT INTO ai_actions SELECT (jsonb_populate_record(a, \
             jsonb_build_object('id', gen_random_uuid()))).* FROM ai_actions a WHERE account_id = $1",
        )
        .bind(kim.ws.account_id),
    )?;
    std::thread::scope(|scope| {
        let removed = scope.spawn(|| kim.ws.delete(&format!("/workflows/{}", kim.workflow)));
        let wrote = (move || {
            env.wait_for_lock_of(&mut tx)?;
            let id = Uuid::parse_str(&note).map_err(|e| e.to_string())?;
            let lock = "SELECT 1 FROM pages WHERE id = $1 FOR UPDATE NOWAIT";
            let free = env.exec_in(&mut tx, sqlx::query(lock).bind(id));
            env.commit(tx)?;
            free
        })();
        let removed = removed.join().map_err(|_| "the removal panicked")?;
        wrote?;
        removed?.status(204)
    })
}

/// Accepting a decision leaves the line endings of a note from Windows.
fn keeps_line_endings(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env.workspace()?, &model, "Meeting prep")?;
    let body = "## Decisions\r\n\r\n- Tickets are free.\r\n\r\n## Notes\r\n\r\nWe take Hall B.\r\n";
    let note = kim.note("Planning", body)?;
    kim.event(8, &[&note])?;
    model.will_call(vec![decision(
        &note,
        "Hall B is the venue",
        "We take Hall B.",
    )]);
    kim.tick(1)?;
    kim.accept_all()?;
    let now = kim.body(&note)?;
    let wanted = body.replace("free.\r\n", "free.\r\n- Hall B is the venue\r\n");
    expect("the note reads", &now, now == wanted)
}

/// An event with no note, or whose notes say nothing, starts no run and
/// reaches no model, and "Run now" says so.
fn no_note_no_model(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env.workspace()?, &model, "Meeting prep")?;
    let template = "---\ntags: [meeting]\n---\n# Meeting\n\n## Prep\n\n## Notes\n\n- \n\n## Decisions\n\n- \n\n## Actions\n\n- [ ] \n";
    let empty = kim.note("Empty", "")?;
    let untouched = kim.note("Untouched", template)?;
    kim.prepare(&model, &untouched, "- Open: the budget")?;
    let asked_before = model.times_asked();
    let told_before = kim.told()?;
    let archived = kim.note("Archived", "We take Hall B.")?;
    kim.ws
        .post(&format!("/pages/{archived}/archive"), json!({}))?
        .ok()?;
    kim.event(8, &[])?;
    kim.event(8, &[&empty, &untouched])?;
    kim.event(8, &[&archived])?;
    kim.tick(0)?;
    let run = format!("/workflows/{}/run", kim.workflow);
    kim.ws.post(&run, json!({}))?.refused(
        409,
        "No meeting that ended in the last day has a note with text.",
    )?;
    kim.ended(0)?;
    let asked = model.times_asked();
    expect("the model was asked", asked, asked == asked_before)?;
    let told = kim.told()?;
    expect("notifications", told, told == told_before)?;
    // The same event starts one once something is written, also right below
    // the prepared lines, which themselves were not said at the meeting.
    let prepared = kim.body(&untouched)?;
    ws_body(
        &kim,
        &untouched,
        &prepared.replace("the budget\n", "the budget\n\nWe take Hall B.\n"),
    )?;
    model.will_call(vec![
        decision(&untouched, "Hall B is the venue", "We take Hall B."),
        decision(&untouched, "The budget is open", "Open: the budget"),
    ]);
    kim.run_now(1)?;
    answered(&model, 1, "Prep was written before the meeting")?;
    let waiting = kim.waiting()?;
    expect("these wait", &waiting, waiting.len() == 1)?;
    model.will_call(Vec::new());
    kim.tick(2)?;

    // Where notes are end-to-end encrypted, the server can't read one.
    let lee = Member::new(env.workspace()?, &model, "Meeting prep")?;
    super::keys::encrypt_pages(env, &lee.ws)?;
    let sealed = Uuid::new_v4().to_string();
    lee.ws
        .post(
            "/pages",
            json!({ "id": sealed, "ciphertext": super::keys::blob()?, "key_version": 1 }),
        )?
        .status(201)?;
    lee.event(8, &[&sealed])?;
    lee.tick(0)
}

/// A meeting moved to a later time is read when it ends then, a cancelled
/// one never, and one of a repeating event each time. A second time reads
/// the same note and only suggests what is new in it.
fn moved_and_repeating(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env.workspace()?, &model, "Meeting prep")?;
    let note = kim.note("Planning", "We take Hall B for the fair.\n")?;
    let moved = kim.event(8, &[&note])?;
    let cancelled = kim.event(8, &[&note])?;
    let path = format!("/calendar_events/{moved}");
    kim.ws
        .patch(&path, json!({ "starts_at": at(30), "ends_at": at(60) }))?
        .ok()?;
    kim.ws
        .delete(&format!("/calendar_events/{cancelled}"))?
        .ok()?;
    kim.tick(0)?;
    model.will_call(vec![decision(
        &note,
        "Hall B is the venue",
        "We take Hall B for the fair.",
    )]);
    kim.ws
        .patch(&path, json!({ "starts_at": at(-38), "ends_at": at(-8) }))?
        .ok()?;
    kim.tick(1)?;
    kim.accept_all()?;
    kim.ws.delete(&path)?.ok()?;

    let day = |days: i64| at(days * 24 * 60 - 8);
    let weekly = kim.ws.create(
        "/calendar_events",
        json!({ "title": "Weekly", "starts_at": at(-7 * 24 * 60 - 38), "ends_at": day(-7),
                "recurrence": "FREQ=WEEKLY", "record_refs": [format!("aquamarine/note-{note}")] }),
    )?;
    let body = kim.body(&note)? + "\n## Second time\n\nDoors open at nine.\n";
    ws_body(&kim, &note, &body)?;
    model.will_call(vec![
        decision(
            &note,
            "The fair is in Hall B",
            "We take Hall B for the fair.",
        ),
        decision(&note, "Doors open at nine", "Doors open at nine."),
    ]);
    kim.tick(2)?;
    answered(&model, 0, "Leave this")?;
    let waiting = kim.waiting()?;
    if waiting.len() != 1 || waiting[0]["arguments"]["entries"] != json!(["Doors open at nine"]) {
        return Err(format!("after the second time these wait: {waiting:?}"));
    }
    // The day's occurrence is cancelled, the series goes on.
    let today = &day(0)[..10];
    kim.ws
        .patch(
            &format!("/calendar_events/{weekly}"),
            json!({ "excluded_dates": [&at(-38)[..10], today] }),
        )?
        .ok()?;
    kim.tick(2)
}

/// Two members have the agent and were at one meeting. Each gets the
/// suggestions, in their own words, and whoever accepts second adds
/// nothing twice.
fn two_members(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env.workspace()?, &model, "Meeting prep")?;
    let (identity_id, lee, email, token) = env.identity("lee", Some("Lee"))?;
    let user_id = lee.ok_or("Lee has no user")?;
    env.member(kim.ws.account_id, user_id, 0)?;
    let ws = Workspace {
        env,
        account_id: kim.ws.account_id,
        identity_id,
        user_id,
        email,
        token,
    };
    let lee = Member::new(ws, &model, "Desk helper")?;
    let note = kim.note("Planning", NOTES)?;
    kim.event(8, &[&note])?;
    model.will_call(vec![
        decision(&note, "Hall B is the venue", "We take Hall B for the fair."),
        task(
            &note,
            "Call the city office",
            "The permit is stuck at the city office.",
        ),
    ]);
    kim.tick(1)?;
    model.will_call(vec![
        decision(&note, "Hall B is the venue.", "We take Hall B"),
        task(
            &note,
            "Call the city office about the permit",
            "The permit is stuck at the city office.",
        ),
        task(
            &note,
            "Send the slides",
            "The permit is stuck at the city office.",
        ),
    ]);
    lee.tick(1)?;
    let theirs = lee.waiting()?;
    let [venue, permit, slides] = &theirs[..] else {
        return Err(format!("for Lee these wait: {theirs:?}"));
    };
    kim.accept_all()?;
    let body = kim.body(&note)?;
    lee.accept(venue)?
        .refused(409, "The note already has this decision.")?;
    lee.accept(permit)?
        .refused(409, "The note already has this task.")?;
    // The other task of that sentence is one of its own.
    lee.accept(slides)?.same("/status", json!("applied"))?;
    let now = kim.body(&note)?;
    expect("the note reads", &now, now == body)?;
    let tasks: i64 = env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM tasks WHERE account_id = $1")
            .bind(kim.ws.account_id),
    )?;
    expect("tasks", tasks, tasks == 2)?;
    // Kim takes both back, so Lee's say something new again.
    let applied = kim.ws.get("/ai/actions?status=undoable")?;
    for action in applied.body.as_array().into_iter().flatten() {
        let id = action["id"].as_str().unwrap_or_default();
        kim.ws
            .post(&format!("/ai/actions/{id}/undo"), json!({}))?
            .ok()?;
    }
    lee.accept_all()?;

    // What is kept of Lee's decisions without the agent goes with Lee.
    let kept = || -> Result<bool, String> {
        env.scalar(
            sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM pages WHERE account_id = $1 \
                 AND strpos(meeting_record::text, $2) > 0)",
            )
            .bind(kim.ws.account_id)
            .bind(lee.ws.user_id.to_string()),
        )
    };
    let agent = lee.agent.as_str().unwrap_or_default();
    lee.ws
        .delete(&format!("/settings/agents/{agent}"))?
        .status(204)?;
    expect("without the agent, kept", kept()?, kept()?)?;
    let membership: Uuid = env.scalar(
        sqlx::query_scalar("SELECT id FROM memberships WHERE account_id = $1 AND user_id = $2")
            .bind(kim.ws.account_id)
            .bind(lee.ws.user_id),
    )?;
    kim.ws
        .delete(&format!("/settings/members/{membership}"))?
        .ok()?;
    expect("once Lee left, kept", kept()?, !kept()?)
}

/// An event that links two notes: each suggestion goes to the note its
/// sentence is in. The action lines of a meeting note are left to "Tasks
/// from meeting notes" while that is on, and those of another note aren't.
fn two_notes(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env.workspace()?, &model, "Meeting prep")?;
    let full: Value =
        serde_json::from_str(include_str!("../../../../community/meetings/manifest.json"))
            .map_err(|e| e.to_string())?;
    let mut manifest = super::extensions::manifest("meetings")?;
    manifest["scopes"] = full["scopes"].clone();
    manifest["workflows"] = full["workflows"].clone();
    kim.ws.put("/extensions/meetings", manifest)?.ok()?;
    let items =
        "- [ ] Ana: send the slides\n- [ ] [Order lunch](aquamarine:aquamarine/task-1) for all\n";
    let meeting = kim.note(
        "Planning",
        &format!("# Meeting\n\nWe take Hall B.\n\n{items}"),
    )?;
    let other = kim.note(
        "Budget",
        &format!("# Budget\n\nTickets are free.\n\n{items}"),
    )?;
    let calls = || {
        vec![
            decision(&meeting, "Tickets are free", "Tickets are free."),
            decision(&meeting, "Hall B is the venue", "We take Hall B."),
            decision(&other, "Tickets are free", "Tickets are free."),
            task(&meeting, "Send the slides", "Ana: send the slides"),
            task(&meeting, "Get lunch", "for all"),
            task(&other, "Send the budget slides", "Ana: send the slides"),
        ]
    };
    let ensured = kim
        .ws
        .put("/workflows/extensions/meetings/action_items", json!({}))?;
    ensured.ok()?;
    let action_items = ensured.at("/id").as_str().unwrap_or_default().to_string();
    kim.event(8, &[&meeting, &other])?;
    model.will_call(calls());
    kim.tick(1)?;
    answered(&model, 0, "word for word")?;
    answered(&model, 3, "Tasks from meeting notes")?;
    answered(&model, 4, "links a task already")?;
    let waiting = kim.waiting()?;
    let shown = |a: &Value| {
        let args = &a["arguments"];
        let to = args.get("id").or(args.get("page_id")).cloned();
        let what = args.get("title").or(args["entries"].get(0)).cloned();
        (to.unwrap_or_default(), what.unwrap_or_default())
    };
    let found: Vec<(Value, Value)> = waiting.iter().map(shown).collect();
    expect(
        "these wait",
        &found,
        found
            == [
                (json!(meeting), json!("Hall B is the venue")),
                (json!(other), json!("Tickets are free")),
                (json!(other), json!("Send the budget slides")),
            ],
    )?;
    kim.accept_all()?;
    for (note, line) in [
        (&meeting, "- Hall B is the venue\n"),
        (&other, "- Tickets are free\n"),
    ] {
        let body = kim.body(note)?;
        expect(
            "the note reads",
            &body,
            body.ends_with(&format!("{items}\n## Decisions\n{line}")),
        )?;
    }

    // With that workflow off, the meeting note's line gets its task here.
    kim.ws
        .patch(
            &format!("/workflows/{action_items}"),
            json!({ "level": "off" }),
        )?
        .ok()?;
    kim.tick(2)?;
    let found: Vec<(Value, Value)> = kim.waiting()?.iter().map(shown).collect();
    expect(
        "with it off these wait",
        &found,
        found == [(json!(meeting), json!("Send the slides"))],
    )
}
