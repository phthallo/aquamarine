//! `views_create`, `views_update` and `saved_view_changes`: saved views made
//! and changed from the member's own chat, and on two devices.
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};

use super::ai::{enabled, finished};
use super::sources::{self, Services};
use super::{Case, case, keys};

pub const CASES: &[Case] = &[
    case("views/changed-by-name", changed_by_name),
    case("views/made-in-chat", made_in_chat),
    case("views/of-an-own-collection", of_an_own_collection),
    case("views/undo-keeps-later-changes", undo_keeps_later_changes),
    case("views/quotes-no-encrypted-note", quotes_no_encrypted_note),
];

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

/// What the app sends with a question about a view.
fn sent(open: Option<Value>) -> Value {
    let notes = json!({
        "key": "notes", "told": true,
        "start": { "group": "folder", "columns": ["folder", "tags"] },
        "fields": [
            { "id": "title", "type": "text", "for": ["sort"] },
            { "id": "folder", "type": "choice", "for": ["group", "subtitle", "columns", "sort", "field"] },
            { "id": "tags", "type": "tags", "for": ["group", "subtitle", "columns", "sort", "field"] },
            { "id": "edited", "type": "datetime", "for": ["date", "end", "columns", "sort", "field"] },
        ],
    });
    let tasks = json!({
        "key": "tasks", "told": true, "start": { "filter": { "status": "open" } },
        "fields": [{ "id": "status", "type": "choice", "for": ["group", "columns"], "options": [{ "value": "done" }] }],
    });
    let mut views = json!({ "sources": [notes, tasks] });
    if let Some(open) = open {
        views["view"] = open;
    }
    json!({ "views": views })
}

fn offered(request: &Value) -> Vec<&str> {
    let tools = request["tools"].as_array().into_iter().flatten();
    tools
        .filter_map(|t| t["function"]["name"].as_str())
        .filter(|name| name.starts_with("views_"))
        .collect()
}

fn call(tool: &str, arguments: Value) -> Vec<(String, Value)> {
    vec![(tool.to_string(), arguments)]
}

fn proposal(ws: &Workspace, run: &str) -> Result<Value, String> {
    match finished(ws, run)?
        .at("/actions")
        .as_array()
        .map(Vec::as_slice)
    {
        Some([one]) => Ok(one.clone()),
        other => Err(format!("not one change: {other:?}")),
    }
}

fn decide(ws: &Workspace, action: &Value, verb: &str) -> Result<aquamarine_contract::Resp, String> {
    let id = action["id"].as_str().unwrap_or_default();
    ws.post(&format!("/ai/actions/{id}/{verb}"), json!({}))
}

/// The assistant is told of a field the source doesn't have and nothing is
/// proposed when none is left. The view goes to the member who asked, once,
/// and Undo takes it away. Nobody but the member's own chat has the tools.
fn made_in_chat(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    let make = |kind: &str, group: &str| {
        call(
            "views_create",
            json!({ "source": "notes", "name": "By folder", "kind": kind, "group": group, "columns": ["edited", "pages"] }),
        )
    };
    let run = services.ask(
        &ws,
        json!({ "prompt": "a board of my notes", "context": sent(None) }),
        vec![make("board", "rating"), make("board", "folder")],
    )?;
    let asked = services.last_asked();
    if offered(&asked) != ["views_create"] {
        return Err(format!("offered {:?}", offered(&asked)));
    }
    for told in ["board needs group, one of: folder, tags", "column pages"] {
        if !asked.to_string().contains(told) {
            return Err(format!("the model was not told {told:?}: {asked}"));
        }
    }
    let made = proposal(&ws, &run)?;
    if made["arguments"]["columns"] != json!(["edited"]) || !views(&ws)?["x"].is_null() {
        return Err(format!("proposed {made}"));
    }
    decide(&ws, &made, "apply")?.same("/status", json!("applied"))?;
    decide(&ws, &made, "apply")?.status(409)?;
    let now = views(&ws)?;
    let all: Vec<&Value> = now
        .as_object()
        .into_iter()
        .flat_map(|m| m.values())
        .collect();
    match all.as_slice() {
        [one] if one["group"] == "folder" && one["source"] == json!({ "kind": "notes" }) => {}
        _ => return Err(format!("saved {now}")),
    }
    decide(&ws, &made, "undo")?.same("/status", json!("undone"))?;
    if views(&ws)? != json!({}) {
        return Err("undo left the view".into());
    }

    services.ask(&ws, json!({ "prompt": "what is due?" }), vec![])?;
    let plain = services.last_asked();
    let capture = json!({ "prompt": "a board", "context": { "capture": true, "views": sent(None)["views"] } });
    services.ask(&ws, capture, vec![])?;
    let captured = services.last_asked();
    let workflow = sources::workflow(&ws, &servers, "Morning", "ask")?;
    services.run(&ws, &workflow, vec![])?;
    for (who, request) in [
        ("a chat about something else", plain),
        ("a capture", captured),
        ("a workflow", services.last_asked()),
    ] {
        if request.to_string().contains("views_create") {
            return Err(format!("{who} is offered the tool"));
        }
    }
    Ok(())
}

/// A view of a collection made without an extension is checked by the fields
/// that it has now, also when the app didn't list it, as in the answer that
/// made it. One that was deleted gets none, nor does a view that waits.
fn of_an_own_collection(env: &Env) -> Outcome {
    let services = Services::start()?;
    for sealed in [false, true] {
        let ws = enabled(env)?;
        services.connect(&ws)?;
        if sealed {
            keys::encrypt_pages(env, &ws)?;
        }
        let fields = json!([
            { "name": "Book", "type": "text" }, { "name": "Back by", "type": "date" },
            { "name": "Returned", "type": "checkbox" }, { "name": "Paid", "type": "checkbox" },
        ]);
        let body = json!({ "name": "Lent books", "singular": "book", "fields": fields });
        let id = ws.create("/collections", body)?;
        let path = format!("/collections/{id}");
        ws.patch(&path, json!({ "remove": ["paid"] }))?.ok()?;
        let ask = |filter: &str| {
            let board = json!({
                "source": format!("{id}/records"), "name": "Lent", "kind": "board", "group": "returned",
                "date": "returned", "filter": { filter: "false" },
            });
            let body = json!({ "prompt": "a board of my lent books", "context": sent(None) });
            services.ask(&ws, body, vec![call("views_create", board)])
        };
        let made = proposal(&ws, &ask("paid")?)?;
        let args = &made["arguments"];
        if args["group"] != "returned" || !args["date"].is_null() || !args["filter"].is_null() {
            return Err(format!("proposed {args}"));
        }
        let told = services.told();
        if !told.contains("date returned (fits: back_by)") || !told.contains("filter paid") {
            return Err(format!("the model was told {told}"));
        }
        ws.delete(&path)?.ok()?;
        let deleted = "This collection was deleted.";
        decide(&ws, &made, "apply")?.refused(409, deleted)?;
        let run = ask("returned")?;
        if !services.told().ends_with(deleted) {
            return Err(format!("the model was told {}", services.told()));
        }
        finished(&ws, &run)?.same("/actions", json!([]))?;
        ws.post(&format!("{path}/restore"), json!({}))?.ok()?;
        decide(&ws, &made, "apply")?.same("/status", json!("applied"))?;
    }
    Ok(())
}

/// Undo of a change puts back what the assistant set and keeps what the
/// member set after it, part by part; when that is all of it, or the view was
/// made and then changed, it is refused.
fn undo_keeps_later_changes(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = enabled(env)?;
    services.connect(&ws)?;
    let parts = json!([{ "part": "title" }, { "part": "field", "field": "tags", "as": "text", "label": false }]);
    let mut first = view("Shelf");
    first["kind"] = json!("custom");
    first["layout"] = json!({ "arrange": "shelf", "size": "medium", "parts": parts });
    change(&ws, json!({ "a": first }))?;
    let open = |layout: &Value| {
        let shown = json!({ "id": "a", "name": "Shelf", "source": "notes", "kind": "custom", "layout": layout });
        sent(Some(shown))
    };
    let ask = |args: Value| -> Result<Value, String> {
        let layout = views(&ws)?["a"]["layout"].clone();
        let body = json!({ "prompt": "make the covers bigger", "context": open(&layout) });
        let run = services.ask(&ws, body, vec![call("views_update", args)])?;
        proposal(&ws, &run)
    };
    let bigger = ask(json!({ "layout": { "size": "large", "parts": [{ "part": "title" }] } }))?;
    // By hand while it waited.
    change(&ws, json!({ "a": { "name": "Mine" } }))?;
    decide(&ws, &bigger, "apply")?.same("/status", json!("applied"))?;
    let now = views(&ws)?;
    if now["a"]["name"] != "Mine" || now["a"]["layout"]["size"] != "large" {
        return Err(format!("accepted as {now}"));
    }
    let mut layout = now["a"]["layout"].clone();
    layout["parts"] = json!([{ "part": "field", "field": "folder", "as": "text", "label": false }]);
    change(&ws, json!({ "a": { "layout": layout } }))?;
    decide(&ws, &bigger, "undo")?.same("/status", json!("undone"))?;
    let now = views(&ws)?;
    if now["a"]["layout"]["size"] != "medium" || now["a"]["layout"]["parts"] != layout["parts"] {
        return Err(format!("undone to {now}"));
    }
    let table = ask(json!({ "kind": "table" }))?;
    decide(&ws, &table, "apply")?.ok()?;
    change(&ws, json!({ "a": { "kind": "gallery" } }))?;
    decide(&ws, &table, "undo")?.status(409)?;
    if views(&ws)?["a"]["kind"] != "gallery" {
        return Err("undo lost the later change".into());
    }
    // An events view keeps a tag only, so another filter must not take it away.
    let mut events = view("Calls");
    events["source"] = json!({ "kind": "events" });
    events["tag"] = json!("calls");
    change(&ws, json!({ "e": events }))?;
    let shown = json!({ "id": "e", "name": "Calls", "source": "events", "kind": "table" });
    let mut context = sent(Some(shown));
    context["views"]["sources"] = json!([{
        "key": "events", "told": true,
        "fields": [{ "id": "all_day", "type": "boolean", "for": ["group"] }],
    }]);
    let args = json!({ "name": "All day", "filter": { "all_day": "true" } });
    let body = json!({ "prompt": "only all day events in this view", "context": context });
    let run = services.ask(&ws, body, vec![call("views_update", args)])?;
    decide(&ws, &proposal(&ws, &run)?, "apply")?.ok()?;
    let now = views(&ws)?;
    if now["e"]["name"] != "All day" || now["e"]["tag"] != "calls" {
        return Err(format!("the tag went: {now}"));
    }
    change(&ws, json!({ "a": null }))?;
    let gone = json!({ "prompt": "smaller", "context": open(&layout) });
    let run = services.ask(
        &ws,
        gone,
        vec![call("views_update", json!({ "kind": "table" }))],
    )?;
    match finished(&ws, &run)?.at("/actions") {
        none if *none == json!([]) => Ok(()),
        some => Err(format!("a deleted view was changed: {some}")),
    }
}

/// A saved view is stored in plain, so a filter that the model fills with
/// words of a note is left out before the call is stored.
fn quotes_no_encrypted_note(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = enabled(env)?;
    services.connect(&ws)?;
    keys::encrypt_pages(env, &ws)?;
    ws.create("/tasks", json!({ "title": "Tag it", "tags": ["garden"] }))?;
    let make = |source: &str, filter: Value| {
        call(
            "views_create",
            json!({ "source": source, "name": format!("Of {source}"), "kind": "table", "filter": filter }),
        )
    };
    let secret = "MARKsecret";
    let run = services.ask(
        &ws,
        json!({ "prompt": "tables of tasks about budget, and of notes", "context": sent(None) }),
        vec![
            make(
                "notes",
                json!({ "tag": secret, "folder": secret, "edited": secret }),
            ),
            make(
                "tasks",
                json!({
                    "text": secret, "tag": "garden", "project_id": secret, "status": secret,
                    "when": secret, "priority": secret, "from": secret, "made_by": secret, secret: "",
                }),
            ),
        ],
    )?;
    let actions = finished(&ws, &run)?.at("/actions").clone();
    if actions.as_array().map(Vec::len) != Some(2) || actions.to_string().contains(secret) {
        return Err(format!("stored {actions}"));
    }
    if actions[1]["arguments"]["filter"] != json!({ "tag": "garden", "status": "open" }) {
        return Err(format!("the filter is {}", actions[1]["arguments"]));
    }
    let run = services.ask(
        &ws,
        json!({ "prompt": "tasks about Budget as a table", "context": sent(None) }),
        vec![make("tasks", json!({ "text": "budget" }))],
    )?;
    let typed = proposal(&ws, &run)?;
    match typed["arguments"]["filter"]["text"] == "budget" {
        true => Ok(()),
        false => Err(format!("a typed word was left out: {typed}")),
    }
}
