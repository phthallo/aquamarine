//! The `meetings_tasks` tool (`aquamarine_core::meetings` and
//! `ai/workspace.rs`), over MCP.
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("meetings/tasks-from-action-items", tasks_from_action_items),
    case("meetings/tasks-sealed-refused", sealed_refused),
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
    ws.post(&format!("/ai/actions/{action}/undo"), json!({}))?
        .status(200)?;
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
