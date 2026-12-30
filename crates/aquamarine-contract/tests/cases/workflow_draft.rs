//! `draft_workflow`: the app's chat drafts a workflow, and the member saves it.
use aquamarine_contract::{Env, Outcome};
use serde_json::{Value, json};

use super::ai::{enabled, finished};
use super::sources::{self, Services};
use super::{Case, case};

pub const CASES: &[Case] = &[case("workflows/drafted-in-chat", drafted)];

fn offered(request: &Value) -> bool {
    let tools = request["tools"].as_array().into_iter().flatten();
    tools
        .filter_map(|t| t["function"]["name"].as_str())
        .any(|name| name == "draft_workflow")
}

/// A chat answer drafts a workflow as a button, with a draft that the form
/// would refuse sent back to the model, and nothing is saved: no workflow, no
/// change, no tag that a start names, no switch of the service. The next
/// answer has only its own draft. A capture, a workflow's run and a chat with
/// a local model are not offered the tool.
fn drafted(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    let before = ws.get("/ai/settings")?;
    let slack = json!(servers.slack);
    let draft = |starts: Value, service: &str| {
        let arguments = json!({
            "name": "Slack requests", "starts": starts, "services": [service],
            "instructions": "Find Slack messages since the last run that ask me for something.",
        });
        vec![("draft_workflow".to_string(), arguments)]
    };
    let weekdays = |at: &str| json!([{ "kind": "schedule", "days": "weekdays", "run_at": at }]);
    let shown = |run: &str| -> Result<Value, String> {
        let ended = finished(&ws, run)?;
        let blocks = ended.at("/blocks").as_array().into_iter().flatten();
        let buttons: Vec<&Value> = blocks.filter(|b| b["type"] == "actions").collect();
        match buttons.as_slice() {
            [one] if one["items"].as_array().map(Vec::len) == Some(1) => {
                Ok(one["items"][0].clone())
            }
            _ => Err(format!("not one button: {}", ended.body)),
        }
    };

    let tagged = json!([{ "kind": "change", "on_record": "Task", "on_action": "tagged:quokka" }]);
    let run = services.ask(
        &ws,
        json!({ "prompt": "do that every morning by yourself" }),
        vec![
            draft(weekdays("9am"), "Slack"),
            draft(weekdays("09:00"), "Teams"),
            draft(tagged, "Slack"),
            draft(weekdays("09:00"), "Slack"),
        ],
    )?;
    let asked = services.last_asked();
    for told in [
        "Run at must be a time such as 07:00",
        "No connected service is called",
    ] {
        if !asked.to_string().contains(told) {
            return Err(format!("the model was not told {told:?}: {asked}"));
        }
    }
    if !offered(&asked) {
        return Err("the chat is not offered the tool".into());
    }
    let button = shown(&run)?;
    let filled = &button["draft"];
    if button["open"] != "workflows"
        || filled["name"] != "Slack requests"
        || filled["starts"][0]["run_at"] != "09:00"
        || filled["services"] != json!([{ "id": slack, "name": "Slack" }])
        || filled["fetches"] != false
    {
        return Err(format!("the button brings {button}"));
    }

    let first = finished(&ws, &run)?;
    let hourly = json!([{ "kind": "interval", "every_hours": 1 }]);
    let next = services.ask(
        &ws,
        json!({ "prompt": "make it hourly", "conversation_id": first.at("/conversation_id") }),
        vec![draft(hourly, "Slack")],
    )?;
    if shown(&next)?["draft"]["starts"][0]["every_hours"] != 1 {
        return Err("the second answer has no draft of its own".into());
    }

    ws.get("/workflows")?.same("", json!([]))?;
    ws.get("/ai/actions?status=proposed")?.same("", json!([]))?;
    ws.get("/ai/settings")?
        .same("/servers", before.at("/servers").clone())?;
    let tags: i64 = env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM tags WHERE account_id = $1 AND name = 'quokka'")
            .bind(ws.account_id),
    )?;
    if tags != 0 {
        return Err("the check of a draft made a tag".into());
    }

    let capture = json!({ "prompt": "Check Slack every day", "context": { "capture": true } });
    services.ask(&ws, capture, vec![])?;
    if offered(&services.last_asked()) {
        return Err("a capture is offered the tool".into());
    }
    let workflow = sources::workflow(&ws, &servers, "Morning", "ask")?;
    services.run(&ws, &workflow, vec![])?;
    if offered(&services.last_asked()) {
        return Err("a workflow's run is offered the tool".into());
    }

    // The app calls a local model itself, and that run keeps no buttons.
    ws.create(
        "/ai/providers",
        json!({ "name": "Ollama", "kind": "openai", "base_url": "http://localhost:11434/v1", "model": "llama3.1", "local": true, "selected": true }),
    )?;
    let local = ws.post("/ai/runs", json!({ "prompt": "Do that every morning" }))?;
    local.status(202)?;
    let tools = local.at("/device_loop/tools").as_array().cloned();
    let tools = tools.ok_or("the app is not given the run")?;
    match tools.iter().any(|t| t["name"] == "draft_workflow") {
        true => Err("a run with a local model is offered the tool".into()),
        false => Ok(()),
    }
}
