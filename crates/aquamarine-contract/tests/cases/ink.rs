//! /ink: handwriting on a note's text or a task's notes, one row per group
//! of strokes.
use aquamarine_contract::{Body, Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case, keys};

pub const CASES: &[Case] = &[
    case("ink/groups", groups),
    case("ink/invalid", invalid),
    case("ink/scopes", scopes),
    case("ink/changes", changes),
    case("ink/follows-its-target", follows_target),
    case("ink/sealed", sealed),
];

/// A group as a device sends it: the anchored words, and strokes encoded
/// by aquamarine-core's `ink::encode`.
fn group(quote: &str) -> Value {
    json!({
        "v": 1,
        "mode": "text",
        "anchor": { "quote": quote, "prefix": "Grow ", "suffix": " in spring", "start": 5 },
        "strokes": "AQABAgA=",
        "size": 0.125,
        "color": null
    })
}

fn add(ws: &Workspace, kind: &str, target: &str, quote: &str) -> Result<String, String> {
    ws.create(
        "/ink",
        json!({ "target_kind": kind, "target_id": target, "data": group(quote) }),
    )
}

/// A note's and a task's groups, each listed under its own target, paged
/// by id, changed and erased.
fn groups(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let note = ws.create(
        "/pages",
        json!({ "title": "Garden", "body": "Grow beans in spring" }),
    )?;
    let task = ws.create(
        "/tasks",
        json!({ "title": "Plant", "notes": "Grow beans in spring" }),
    )?;

    let made = ws.post(
        "/ink",
        json!({ "target_kind": "page", "target_id": note, "data": group("beans") }),
    )?;
    made.status(201)?;
    made.same("/target_kind", json!("page"))?;
    made.same("/target_id", json!(note))?;
    made.same("/field", json!("body"))?;
    made.same("/user_id", json!(ws.user_id.to_string()))?;
    made.same("/data/anchor/quote", json!("beans"))?;
    made.same("/ciphertext", Value::Null)?;
    let first = aquamarine_contract::id_of(&made.body)?;
    let mut ids = vec![first.clone()];
    for quote in ["Grow", "spring"] {
        ids.push(add(&ws, "page", &note, quote)?);
    }
    let on_task = ws.made(
        "POST",
        "/ink",
        json!({ "target_kind": "task", "target_id": task, "data": group("beans") }),
    )?;
    if on_task["field"] != json!("notes") {
        return Err(format!("task ink field {}", on_task["field"]));
    }
    ids.sort();

    let listed = ws.get(&format!("/ink?target_kind=page&target_id={note}"))?;
    if listed.pluck("", "id") != ids.iter().map(|i| json!(i)).collect::<Vec<_>>() {
        return Err(format!(
            "listed {:?}, want {ids:?} by id",
            listed.pluck("", "id")
        ));
    }
    let page = ws.get(&format!("/ink?target_kind=page&target_id={note}&limit=2"))?;
    if page.pluck("", "id").len() != 2 {
        return Err("limit=2 answered another count".into());
    }
    let rest = ws.get(&format!(
        "/ink?target_kind=page&target_id={note}&after={}",
        ids[1]
    ))?;
    rest.same("/0/id", json!(ids[2]))?;
    if rest.pluck("", "id").len() != 1 {
        return Err("after skipped the wrong groups".into());
    }
    // Every task's ink, for the workspace folder.
    let all_tasks = ws.get("/ink?target_kind=task")?;
    all_tasks.same("/0/target_id", json!(task))?;

    let changed = ws.patch(
        &format!("/ink/{first}"),
        json!({ "data": group("beans in") }),
    )?;
    changed.status(200)?;
    changed.same("/data/anchor/quote", json!("beans in"))?;
    ws.delete(&format!("/ink/{first}"))?.status(204)?;
    ws.delete(&format!("/ink/{first}"))?.status(404)?;
    let left = ws.get(&format!("/ink?target_kind=page&target_id={note}"))?;
    if left.pluck("", "id").contains(&json!(first)) {
        return Err("an erased group is still listed".into());
    }
    Ok(())
}

fn invalid(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let note = ws.create("/pages", json!({ "title": "Garden" }))?;
    ws.post(
        "/ink",
        json!({ "target_kind": "event", "target_id": note, "data": group("x") }),
    )?
    .refused(422, "Target kind must be page or task")?;
    ws.post("/ink", json!({ "target_kind": "page", "data": group("x") }))?
        .refused(422, "Target can't be blank")?;
    ws.post("/ink", json!({ "target_kind": "page", "target_id": note }))?
        .refused(422, "Data can't be blank")?;
    ws.post(
        "/ink",
        json!({ "target_kind": "page", "target_id": note, "data": "beans" }),
    )?
    .refused(422, "Data must be an object")?;
    ws.post(
        "/ink",
        json!({ "target_kind": "page", "target_id": note, "data": { "strokes": "x".repeat(70 * 1024) } }),
    )?
    .refused(422, "Data is larger than 64 KB")?;
    // A page of another workspace, or none, is not found.
    let other = env.workspace()?;
    let theirs = other.create("/pages", json!({ "title": "Theirs" }))?;
    ws.post(
        "/ink",
        json!({ "target_kind": "page", "target_id": theirs, "data": group("x") }),
    )?
    .status(404)?;
    ws.post(
        "/ink",
        json!({ "target_kind": "task", "target_id": Uuid::new_v4().to_string(), "data": group("x") }),
    )?
    .status(404)?;
    // A plain workspace takes no ciphertext.
    ws.post(
        "/ink",
        json!({ "target_kind": "page", "target_id": note, "id": Uuid::new_v4().to_string(),
                "ciphertext": keys::blob()?, "key_version": 1 }),
    )?
    .refused(422, "Ciphertext is only for end-to-end encrypted pages")
}

/// A note's ink needs the notes scopes and a task's the tasks scopes.
fn scopes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let note = ws.create("/pages", json!({ "title": "Garden" }))?;
    let task = ws.create("/tasks", json!({ "title": "Plant" }))?;
    add(&ws, "page", &note, "beans")?;
    add(&ws, "task", &task, "beans")?;
    let account = ws.account();
    let call = |token: &str, method: &str, path: &str, body: Body| {
        env.call(method, path, Some(token), Some(&account), body)
    };

    let notes = ws.scoped(&["read:notes"])?;
    call(
        &notes,
        "GET",
        &format!("/ink?target_kind=page&target_id={note}"),
        Body::None,
    )?
    .status(200)?;
    call(
        &notes,
        "GET",
        &format!("/ink?target_kind=task&target_id={task}"),
        Body::None,
    )?
    .refused(403, "this token needs read:tasks for ink on a task")?;
    call(
        &notes,
        "POST",
        "/ink",
        Body::Json(&json!({ "target_kind": "page", "target_id": note, "data": group("x") })),
    )?
    .refused(403, "this token needs write:notes for ink on a page")?;

    let tasks = ws.scoped(&["read:tasks", "write:tasks"])?;
    call(
        &tasks,
        "GET",
        &format!("/ink?target_kind=page&target_id={note}"),
        Body::None,
    )?
    .status(403)?;
    call(
        &tasks,
        "POST",
        "/ink",
        Body::Json(&json!({ "target_kind": "task", "target_id": task, "data": group("x") })),
    )?
    .status(201)?;
    Ok(())
}

/// Ink reaches other devices through the change feed, as `PageInk` or
/// `TaskInk`, so a token that reads only notes never gets task ink.
fn changes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let note = ws.create("/pages", json!({ "title": "Garden" }))?;
    let task = ws.create("/tasks", json!({ "title": "Plant" }))?;
    let cursor = ws.get("/changes?since=0")?.at("/cursor").clone();
    let on_note = add(&ws, "page", &note, "beans")?;
    let on_task = add(&ws, "task", &task, "beans")?;
    ws.delete(&format!("/ink/{on_note}"))?.status(204)?;

    let feed = ws.get(&format!("/changes?since={cursor}"))?;
    let seen: Vec<(Value, Value, Value)> = feed.body["changes"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|c| {
            (
                c["type"].clone(),
                c["record_id"].clone(),
                c["action"].clone(),
            )
        })
        .collect();
    for want in [
        (json!("PageInk"), json!(on_note), json!("created")),
        (json!("TaskInk"), json!(on_task), json!("created")),
        (json!("PageInk"), json!(on_note), json!("deleted")),
    ] {
        if !seen.contains(&want) {
            return Err(format!("feed lacks {want:?}: {seen:?}"));
        }
    }
    let task_change = feed.body["changes"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|c| c["type"] == json!("TaskInk"))
        .ok_or("no TaskInk change")?;
    if task_change["record"]["target_id"] != json!(task) {
        return Err(format!("TaskInk record {}", task_change["record"]));
    }

    let notes = ws.scoped(&["read:notes"])?;
    let theirs = env.call(
        "GET",
        &format!("/changes?since={cursor}"),
        Some(&notes),
        Some(&ws.account()),
        Body::None,
    )?;
    if theirs.body["changes"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|c| c["type"] == json!("TaskInk"))
    {
        return Err("a notes-only token was sent task ink".into());
    }
    Ok(())
}

/// Archiving keeps a note's ink; deleting the note or the task for good
/// deletes theirs.
fn follows_target(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let note = ws.create("/pages", json!({ "title": "Garden" }))?;
    let task = ws.create("/tasks", json!({ "title": "Plant" }))?;
    add(&ws, "page", &note, "beans")?;
    add(&ws, "task", &task, "beans")?;
    let count = |id: &str| -> Result<i64, String> {
        env.scalar(
            sqlx::query_scalar("SELECT count(*) FROM ink WHERE target_id = $1::uuid")
                .bind(id.to_string()),
        )
    };
    ws.post(&format!("/pages/{note}/archive"), json!({}))?
        .ok()?;
    ws.post(&format!("/pages/{note}/restore"), json!({}))?
        .ok()?;
    if count(&note)? != 1 {
        return Err("archive and restore lost the note's ink".into());
    }
    ws.post(&format!("/pages/{note}/archive"), json!({}))?
        .ok()?;
    ws.delete(&format!("/pages/{note}"))?.status(204)?;
    ws.delete(&format!("/tasks/{task}"))?.status(204)?;
    if count(&note)? != 0 || count(&task)? != 0 {
        return Err("ink outlived its deleted target".into());
    }
    Ok(())
}

/// Once pages are end-to-end encrypted, ink is sealed under the pages key
/// whatever its target: turning encryption on seals the ink already there,
/// plain ink is refused after, and the server keeps no quoted words or
/// strokes.
fn sealed(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let note = ws.create(
        "/pages",
        json!({ "title": "Garden", "body": "Grow beans in spring" }),
    )?;
    let task = ws.create(
        "/tasks",
        json!({ "title": "Plant", "notes": "Grow beans in spring" }),
    )?;
    let before = add(&ws, "task", &task, "beans")?;
    let attached = ws.get("/extensions/aquamarine/encryption/pages/attached")?;
    if !attached.pluck("", "id").contains(&json!(before)) {
        return Err("the move to a pages key would not re-seal ink".into());
    }
    keys::encrypt_pages(env, &ws)?;

    ws.post(
        "/ink",
        json!({ "target_kind": "page", "target_id": note, "data": group("beans") }),
    )?
    .refused(
        422,
        "Data must be sent as a ciphertext while pages are end-to-end encrypted",
    )?;
    ws.post("/ink", json!({ "target_kind": "task", "target_id": task }))?
        .refused(
            422,
            "Ciphertext is required while pages are end-to-end encrypted",
        )?;
    let id = Uuid::new_v4().to_string();
    let ciphertext = keys::blob()?;
    let made = ws.post(
        "/ink",
        json!({ "target_kind": "page", "target_id": note, "id": id, "ciphertext": ciphertext, "key_version": 1 }),
    )?;
    made.status(201)?;
    made.same("/data", Value::Null)?;
    let listed = ws.get(&format!("/ink?target_kind=page&target_id={note}"))?;
    listed.same("/0/id", json!(id))?;
    listed.same("/0/ciphertext", json!(ciphertext))?;

    let plain: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM ink WHERE account_id = $1::uuid \
             AND (data IS NOT NULL OR ciphertext IS NULL OR ciphertext LIKE '%beans%' OR ciphertext LIKE '%AQABAgA=%')",
        )
        .bind(ws.account()),
    )?;
    if plain != 0 {
        return Err(format!("{plain} ink rows hold plain quotes or strokes"));
    }
    Ok(())
}
