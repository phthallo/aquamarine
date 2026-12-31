//! `saved_view_changes`: saved views changed on two devices.
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};

use super::{Case, case};

pub const CASES: &[Case] = &[case("views/changed-by-name", changed_by_name)];

const VIEWS: &str = "/account/preferences/saved_views";

fn view(name: &str) -> Value {
    json!({ "name": name, "source": { "kind": "notes" }, "kind": "table", "created_at": "2026-12-01T00:00:00Z" })
}

fn views(ws: &Workspace) -> Result<Value, String> {
    Ok(ws.get("/me")?.at(VIEWS).clone())
}

fn change(ws: &Workspace, changes: Value) -> Outcome {
    let whole = json!({ "saved_views": {} });
    ws.patch(
        "/me",
        json!({ "saved_view_changes": changes, "preferences": whole }),
    )?
    .ok()
}

/// Two devices that change two views, or two settings of one, both keep
/// theirs. An app that sends the whole map from an old copy is refused where
/// that would lose what it has not seen, and can still add a view after it
/// read them again.
fn changed_by_name(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    // An app that only ever sent the map goes on as before.
    ws.patch(
        "/me",
        json!({ "preferences": { "saved_views": { "a": view("A") } } }),
    )?
    .ok()?;
    let old = views(&ws)?;
    change(&ws, json!({ "b": view("B") }))?;
    change(&ws, json!({ "a": { "kind": "board", "group": "folder" } }))?;
    change(
        &ws,
        json!({ "a": { "name": "A2" }, "gone": { "name": "No" } }),
    )?;
    let now = views(&ws)?;
    if now["a"]["name"] != "A2"
        || now["a"]["kind"] != "board"
        || now["b"]["name"] != "B"
        || now["gone"] != Value::Null
    {
        return Err(format!("a change was lost: {now}"));
    }
    let send = |map: &Value| ws.patch("/me", json!({ "preferences": { "saved_views": map } }));
    let mut stale = old;
    stale["c"] = view("C");
    let refused = "Your saved views changed on another device, so this was not saved. Update Aquamarine here to delete a view.";
    send(&stale)?.refused(422, refused)?;
    let mut fresh = views(&ws)?;
    fresh["c"] = view("C");
    send(&fresh)?.ok()?;
    change(&ws, json!({ "a": null }))?;
    let left = views(&ws)?;
    match (&left["a"], &left["b"]["name"], &left["c"]["name"]) {
        (Value::Null, b, c) if b == "B" && c == "C" => Ok(()),
        _ => Err(format!("not the views left: {left}")),
    }
}
