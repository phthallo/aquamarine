//! /tasks, /captures and /parse.
use aquamarine_contract::{Body, Env, Outcome, Resp, Workspace};
use serde_json::{Value, json};

use super::{Case, case, crossed, meanwhile, today};

pub const CASES: &[Case] = &[
    case("tasks/create", create),
    case("tasks/create-with-subtasks", create_with_subtasks),
    case("tasks/update", update),
    case("tasks/subtasks-one-level", one_level),
    case("tasks/notes-stale-base", notes_stale_base),
    case("tasks/journal-source", journal_source),
    case("tasks/agent-creator", agent_creator),
    case("tasks/pause-and-resume", pause_resume),
    case("tasks/complete-and-reopen", complete_reopen),
    case("tasks/wont-do", wont_do),
    case("tasks/repeat-from-completion", repeat_from_completion),
    case("tasks/repeat-moved-once", repeat_moved_once),
    case("tasks/reminder", reminder),
    case("tasks/assignee", assignee),
    case("tasks/reminder-goes-to-the-assignee", reminder_assignee),
    case("tasks/reminder-once-for-each-time", reminder_once),
    case("tasks/reminder-unsent-is-sent-later", reminder_unsent),
    case("tasks/reminder-read-stays-sent-after-undo", reminder_undone),
    case(
        "tasks/reminder-withdrawn-takes-the-feed-lock-last",
        reminder_feed_lock_last,
    ),
    case("tasks/index-by-assignee", index_assignee),
    case("tasks/unschedule", unschedule),
    case("tasks/several-times", several_times),
    case("tasks/several-times-old-clients", times_old_clients),
    case("tasks/several-times-move-on", times_move_on),
    case("tasks/several-times-reminders", times_reminders),
    case("tasks/reorder", reorder),
    case("tasks/autoplan", autoplan),
    case("tasks/autoplan-preview", autoplan_preview),
    case("tasks/autoplan-replan", autoplan_replan),
    case("tasks/autoplan-apply-times", autoplan_apply_times),
    case("tasks/autoplan-limits", autoplan_limits),
    case("tasks/autoplan-next-work-day", autoplan_next_work_day),
    case("tasks/snooze-and-blocked-by", snooze_blocked),
    case("tasks/complete-blocked", complete_blocked),
    case("tasks/autoplan-skips-snoozed-and-blocked", autoplan_skips),
    case("tasks/autoplan-after-blocker", autoplan_after_blocker),
    case("tasks/autoplan-blocker-first", autoplan_blocker_first),
    case("tasks/autoplan-estimates", autoplan_estimates),
    case("tasks/autoplan-realistic", autoplan_realistic),
    case("tasks/show-and-destroy", show_destroy),
    case("tasks/extension-deletes-its-own", extension_destroy),
    case("tasks/index", index),
    case("tasks/index-by-reference", index_reference),
    case("tasks/refuse-other-workspaces", other_workspace),
    case("tasks/change-feed", change_feed),
    case("tasks/renamed-meanwhile", renamed_meanwhile),
    case("tasks/ticked-meanwhile", ticked_meanwhile),
    case("tasks/reordered-meanwhile", reordered_meanwhile),
    case("tasks/autoplanned-meanwhile", autoplanned_meanwhile),
    case(
        "tasks/undo-while-the-next-occurrence-is-deleted",
        undo_against_delete,
    ),
    case("tasks/deleted-with-its-next-occurrence", delete_both),
    case(
        "tasks/subtask-added-to-a-task-that-goes",
        added_while_it_goes,
    ),
    case("tasks/bulk-edits-lock-in-one-order", bulk_edits),
    case(
        "tasks/closed-while-its-subtasks-are-reordered",
        closed_with_subtasks,
    ),
    case(
        "tasks/ai-undo-while-a-waiting-task-is-reordered",
        ai_undo_waiting,
    ),
    case("tasks/captures-create", capture),
    case("tasks/captures-bullets", capture_bullets),
    case("tasks/parse", parse),
];

pub(super) const HAS_SUBTASKS: &str = "A task that has subtasks can't be put under another task";
pub(super) const UNDER_SUBTASK: &str = "Parent is itself a subtask, and a subtask can't have subtasks. Use its own parent, or leave parent_id out";

fn plant(ws: &Workspace) -> Result<String, String> {
    let project = ws.create(
        "/projects",
        json!({ "name": "Garden", "color": "green", "keyword": "garden" }),
    )?;
    ws.create(
        "/tasks",
        json!({ "title": "Plant tomatoes", "project_id": project, "priority": 2, "duration_minutes": 45,
            "scheduled_at": format!("{}T09:00:00Z", today()), "tags": ["garden", "outside"], "location": "Allotment" }),
    )
}

fn create(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let project = ws.create("/projects", json!({ "name": "Garden" }))?;
    let resp = ws.post(
        "/tasks",
        json!({ "title": "Plant tomatoes", "project_id": project, "priority": 2, "duration_minutes": 45,
            "scheduled_at": format!("{}T09:00:00Z", today()), "tags": ["garden", "outside"], "location": "Allotment" }),
    )?;
    env.expect(&resp, "tasks_create")?;
    resp.same("/title", json!("Plant tomatoes"))?;
    resp.same("/project_id", json!(project))?;
    resp.same("/tags", json!(["garden", "outside"]))?;
    resp.same("/scheduled_at", json!(format!("{}T09:00:00.000Z", today())))?;
    let child = ws.post(
        "/tasks",
        json!({ "title": "Water", "parent_id": resp.at("/id") }),
    )?;
    child.status(201)?;
    child.same("/parent_id", resp.at("/id").clone())?;
    ws.post(
        "/tasks",
        json!({ "title": " ", "priority": 7, "duration_minutes": 0, "recurrence": "FREQ=DAILY;COUNT=3",
            "board_column": 9, "record_refs": ["not a ref"] }),
    )?
    .refused(
        422,
        "Title can't be blank, Record refs must be at most 20 \"<extension>/<record id>\" links, \
         Priority is not included in the list, Duration minutes must be in 1..1440, \
         Recurrence is not included in the list, and Board column is not included in the list",
    )?;
    ws.post(
        "/tasks",
        json!({ "title": "Twice", "tags": ["Home", "home"] }),
    )?
    .refused(422, "Taggings is invalid")
}

/// An extension's task and its subtasks: all of them or none, and one set
/// however often the create is sent.
fn create_with_subtasks(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let account = ws.account();
    let token = super::calendar::extension_session(&ws, "recipes", &["write:tasks"])?;
    let post = |body: &Value| {
        env.call(
            "POST",
            "/tasks",
            Some(&token),
            Some(&account),
            Body::Json(body),
        )
    };
    let id = || uuid::Uuid::new_v4().to_string();
    let titles = ["2 eggs", "Flour", "2 eggs", "Apples"];
    let ids = titles.map(|_| id());
    let subtasks: Vec<Value> = ids
        .iter()
        .zip(titles)
        .map(|(id, title)| json!({ "id": id, "title": title }))
        .collect();
    let list = json!({ "id": id(), "title": "Pancakes", "subtasks": subtasks });

    // One that is refused leaves nothing behind, so the same ids still work.
    let with = |key: &str, value: Value| {
        let mut body = list.clone();
        body[key] = value;
        body
    };
    let mut blank = list.clone();
    blank["subtasks"][3]["title"] = json!(" ");
    post(&blank)?.refused(422, "Title can't be blank")?;
    let mut long = list.clone();
    long["subtasks"][3]["title"] = json!("a".repeat(301));
    post(&long)?.refused(422, "Title is too long (maximum is 300 characters)")?;
    let many = vec![json!({ "title": "Egg" }); 201];
    post(&with("subtasks", json!(many)))?.refused(422, "Subtasks must be at most 200 tasks")?;
    post(&with("project_id", json!(id())))?.refused(404, "not found")?;
    let other = ws.create("/tasks", json!({ "title": "Shopping" }))?;
    post(&with("parent_id", json!(other)))?.refused(422, "A subtask can't have subtasks")?;
    if ws.get("/tasks")?.pluck("", "title") != vec![json!("Shopping")] {
        return Err("a refused list left a task".into());
    }

    let made = post(&list)?;
    made.status(201)?;
    let again = post(&list)?;
    again.status(200)?;
    let shown = ws.get(&format!(
        "/tasks/{}",
        list["id"].as_str().unwrap_or_default()
    ))?;
    for resp in [&made, &again, &shown] {
        resp.same("/subtasks_total", json!(4))?;
        if resp.pluck("/subtasks", "id") != ids.each_ref().map(|id| json!(id))
            || resp.pluck("/subtasks", "title") != titles.map(|title| json!(title))
        {
            return Err(format!("subtasks: {}", resp.body));
        }
        resp.same("/subtasks/3/parent_id", list["id"].clone())?;
        resp.same("/subtasks/3/extension_id", json!("recipes"))?;
    }
    // Each is a new task to webhooks, workflows and other devices.
    let created = env.exec(
        sqlx::query("SELECT 1 FROM changes WHERE account_id = $1 AND record_type = 'Task' AND action = 'created' AND record_id::text <> $2")
            .bind(ws.account_id)
            .bind(&other),
    )?;
    if created != 5 {
        return Err(format!("{created} tasks in the change feed, not 5"));
    }
    Ok(())
}

fn update(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ws.create(
        "/tasks",
        json!({ "title": "Call the bank", "notes": "About the card" }),
    )?;
    let resp = ws.patch(
        &format!("/tasks/{id}"),
        json!({ "title": "Call the bank today", "priority": 1, "category": "errand" }),
    )?;
    env.expect(&resp, "tasks_update")?;
    resp.same("/title", json!("Call the bank today"))?;
    resp.same("/notes", json!("About the card"))?;
    resp.same("/category", json!("errand"))?;
    // JSON of the wrong type is refused by name and changes nothing.
    ws.patch(
        &format!("/tasks/{id}"),
        json!({ "title": "Skipped", "priority": "high" }),
    )?
    .refused(422, "Priority has the wrong type")?;
    ws.get(&format!("/tasks/{id}"))?
        .same("/title", json!("Call the bank today"))
}

/// A task and its subtask, which has the higher id.
pub(super) fn ordered(ws: &Workspace) -> Result<(String, String), String> {
    let mut ids = [(); 2].map(|()| uuid::Uuid::new_v4().to_string());
    ids.sort();
    let [low, high] = ids;
    ws.create("/tasks", json!({ "id": low, "title": "Low" }))?;
    ws.create(
        "/tasks",
        json!({ "id": high, "title": "High", "parent_id": low }),
    )?;
    Ok((low, high))
}

/// For `meanwhile`: locks task `next` as well, as a reorder of both would,
/// and puts the one it holds under `parent`.
pub(super) fn lock_then_nest(next: &str, parent: &str) -> String {
    format!(
        "WITH next AS (SELECT 1 FROM tasks WHERE id = '{next}' FOR UPDATE) \
         UPDATE tasks SET parent_id = '{parent}' FROM next WHERE id = $1"
    )
}

/// Subtasks stay one level deep, also when two changes come at once. The app's
/// and an extension's create goes to the top task, where another client's is
/// refused, and a task that is deeper already can still be edited.
fn one_level(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let make = |title: &str, parent: Option<&String>| {
        ws.create("/tasks", json!({ "title": title, "parent_id": parent }))
    };
    let parent_of = |id: &String| -> Result<Value, String> {
        Ok(ws.get(&format!("/tasks/{id}"))?.at("/parent_id").clone())
    };
    let put = |id: &String, parent: &String| {
        ws.patch(&format!("/tasks/{id}"), json!({ "parent_id": parent }))
    };
    let corner = make("Set up the craft corner", None)?;
    let ribbon = make("Sort the ribbon box", None)?;
    let ends = make("Cut the frayed ends", Some(&ribbon))?;
    put(&ribbon, &corner)?.refused(422, HAS_SUBTASKS)?;
    let glue = make("Buy glue", None)?;
    put(&glue, &ends)?.refused(422, UNDER_SUBTASK)?;
    if parent_of(&make("Find the scissors", Some(&ends))?)? != json!(ribbon) {
        return Err("the app's create did not go to the top task".into());
    }
    let client = ws.scoped(&["write:tasks"])?;
    let body = json!({ "title": "Find the tape", "parent_id": ends });
    let account = ws.account();
    let extension = super::calendar::extension_session(&ws, "people", &["write:tasks"])?;
    env.call(
        "POST",
        "/tasks",
        Some(&extension),
        Some(&account),
        Body::Json(&body),
    )?
    .same("/parent_id", json!(ribbon))?;
    env.call(
        "POST",
        "/tasks",
        Some(&client),
        Some(&account),
        Body::Json(&body),
    )?
    .refused(422, UNDER_SUBTASK)?;

    // The parent, then the task itself, changes while the move waits for it.
    let under_corner = format!("UPDATE tasks SET parent_id = '{corner}' WHERE id = $1");
    let shelf = make("Clear the shelf", None)?;
    meanwhile(env, "tasks", &shelf, &under_corner, || put(&glue, &shelf))?
        .refused(422, UNDER_SUBTASK)?;
    let drawer = make("Clear the drawer", None)?;
    let made = meanwhile(env, "tasks", &drawer, &under_corner, || {
        make("Wipe the drawer", Some(&drawer))
    })?;
    if parent_of(&made)? != json!(corner) {
        return Err("a create did not see that its parent moved".into());
    }
    // A create and a delete lock a task and its subtask in a reorder's order.
    let (low, high) = ordered(&ws)?;
    let made = meanwhile(env, "tasks", &low, &lock_then_nest(&high, &corner), || {
        make("Dust the drawer", Some(&high))
    })?;
    if parent_of(&made)? != json!(corner) {
        return Err("a create did not see that the top task moved".into());
    }
    let (low, high) = ordered(&ws)?;
    meanwhile(env, "tasks", &low, &lock_then_nest(&high, &corner), || {
        ws.delete(&format!("/tasks/{low}"))
    })?
    .status(204)?;
    let label = format!(
        "INSERT INTO tasks (account_id, title, parent_id, created_at, updated_at) \
         VALUES ('{account}', 'Label the jars', $1, now(), now())"
    );
    let jars = make("Wash the jars", None)?;
    meanwhile(env, "tasks", &jars, &label, || put(&jars, &corner))?.refused(422, HAS_SUBTASKS)?;
    let (one, two) = (make("Fold the felt", None)?, make("Roll the felt", None)?);
    let (first, second) = crossed(env, &one, || put(&one, &two), || put(&two, &one))?;
    let mut both = [first.status, second.status];
    both.sort_unstable();
    if both != [200, 422] {
        return Err(format!("two tasks put under each other: {both:?}"));
    }

    env.exec(
        sqlx::query("UPDATE tasks SET parent_id = $1::text::uuid WHERE id::text = $2")
            .bind(corner.clone())
            .bind(ribbon.clone()),
    )?;
    for id in [&ribbon, &ends] {
        let parent = parent_of(id)?;
        ws.patch(
            &format!("/tasks/{id}"),
            json!({ "title": "Sorted", "parent_id": parent }),
        )?
        .same("/title", json!("Sorted"))?;
    }
    if parent_of(&make("Iron the ribbons", Some(&ends))?)? != json!(corner) {
        return Err("a create under a deeper task did not go to the top one".into());
    }
    Ok(())
}

/// Notes written on an older copy of the task are refused with the task as it
/// is now. A write without a base, or without notes, is saved.
fn notes_stale_base(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let made = ws.made(
        "POST",
        "/tasks",
        json!({ "title": "Pack", "notes": "Socks" }),
    )?;
    let path = format!("/tasks/{}", made["id"].as_str().unwrap_or_default());
    let old = "2000-01-01T00:00:00Z";
    let refused = ws.patch(
        &path,
        json!({ "title": "Pack today", "notes": "Hat", "base_updated_at": old }),
    )?;
    refused.status(409)?;
    refused.same("/task/notes", json!("Socks"))?;
    let task = ws.get(&path)?;
    task.same("/title", json!("Pack"))?;
    task.same("/notes", json!("Socks"))?;
    let saved = ws.patch(
        &path,
        json!({ "notes": "Hat", "base_updated_at": refused.at("/task/updated_at") }),
    )?;
    saved.status(200)?;
    saved.same("/notes", json!("Hat"))?;
    ws.patch(&path, json!({ "priority": 1, "base_updated_at": old }))?
        .status(200)?;
    let saved = ws.patch(&path, json!({ "notes": "Scarf" }))?;
    saved.status(200)?;
    saved.same("/notes", json!("Scarf"))
}

/// A token limited to some scopes is an agent's, and the tasks it makes
/// carry its name as a client's, whatever the name says; the next task of a
/// recurring one is the workspace's.
fn agent_creator(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let token_named = |name: &str| -> Result<String, String> {
        let device = ws.post(
            "/settings/devices",
            json!({ "name": name, "scopes": ["read:tasks", "write:tasks"] }),
        )?;
        Ok(device.at("/token").as_str().ok_or("no token")?.to_string())
    };
    let token = token_named("Raycast")?;
    let body = json!({
        "title": "Water the fig",
        "recurrence": "daily",
        "created_by": "Someone",
        "created_by_kind": "workflow",
    });
    let made = env.call(
        "POST",
        "/tasks",
        Some(&token),
        Some(&ws.account()),
        Body::Json(&body),
    )?;
    made.status(201)?;
    made.same("/created_by", json!("Raycast"))?;
    made.same("/created_by_kind", json!("client"))?;
    let id = made.at("/id").as_str().unwrap_or_default().to_string();
    ws.patch(
        &format!("/tasks/{id}"),
        json!({ "title": "Water the figs", "created_by": null }),
    )?
    .same("/created_by", json!("Raycast"))?;
    ws.post(&format!("/tasks/{id}/complete"), json!({}))?
        .status(200)?;
    let next = ws.get("/tasks?status=inbox")?;
    next.same("/0/title", json!("Water the figs"))?;
    next.same("/0/created_by", json!(null))?;
    next.same("/0/created_by_kind", json!(null))?;
    ws.post(
        "/tasks",
        json!({ "title": "Mine", "created_by": "Someone" }),
    )?
    .same("/created_by", json!(null))?;
    // A Cherokee letter gets a name past the "Workflow:" check; the task
    // still reads as a client's.
    let look_alike = "\u{13b3}orkflow: Tidy";
    let sown = env.call(
        "POST",
        "/tasks",
        Some(&token_named(look_alike)?),
        Some(&ws.account()),
        Body::Json(&json!({ "title": "Sow the beans" })),
    )?;
    sown.same("/created_by", json!(look_alike))?;
    sown.same("/created_by_kind", json!("client"))
}

/// A task made from a journal entry keeps the entry's time; the time names
/// an entry in that one note, so moving the task to another note drops it.
fn journal_source(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let day = ws.create("/pages", json!({ "title": "2026-11-21" }))?;
    let other = ws.create("/pages", json!({ "title": "Ideas" }))?;
    let made = ws.post(
        "/captures",
        json!({ "text": "Call mum", "page_id": day, "source_anchor": " 09:05 " }),
    )?;
    made.status(201)?;
    made.same("/tasks/0/page_id", json!(day))?;
    made.same("/tasks/0/source_anchor", json!("09:05"))?;
    // Another workspace's note is not found, and nothing is made.
    let stranger = env.workspace()?;
    let theirs = stranger.create("/pages", json!({ "title": "2026-11-21" }))?;
    ws.post(
        "/captures",
        json!({ "text": "Steal", "page_id": theirs, "source_anchor": "09:05" }),
    )?
    .status(404)?;
    if ws.get("/tasks?status=inbox")?.pluck("", "title") != vec![json!("Call mum")] {
        return Err("a refused capture made a task".into());
    }
    let id = made
        .at("/tasks/0/id")
        .as_str()
        .unwrap_or_default()
        .to_string();
    let path = format!("/tasks/{id}");
    ws.patch(&path, json!({ "title": "Call mum back" }))?
        .same("/source_anchor", json!("09:05"))?;
    ws.patch(&path, json!({ "page_id": other }))?
        .same("/source_anchor", Value::Null)?;
    // A second entry in the same minute is stamped with its seconds.
    ws.patch(
        &path,
        json!({ "page_id": day, "source_anchor": "09:05:12" }),
    )?
    .same("/source_anchor", json!("09:05:12"))?;
    ws.patch(&path, json!({ "page_id": null, "source_anchor": "09:05" }))?
        .same("/source_anchor", Value::Null)?;
    // Whether the AI read an entry is unknown until the app says that it
    // didn't, and stays known when the entry's tasks are deleted.
    let captures = format!("/pages/{day}/captures");
    ws.get(&captures)?.same("", json!([]))?;
    let plain = json!({ "text": "Buy milk", "page_id": day, "source_anchor": "10:30", "entry_read": false });
    for _ in 0..2 {
        let milk = ws.post("/captures", plain.clone())?;
        let milk = milk.at("/tasks/0/id").as_str().unwrap_or_default();
        ws.delete(&format!("/tasks/{milk}"))?.ok()?;
    }
    ws.get(&captures)?.same(
        "",
        json!([{ "anchor": "10:30", "ai_read": false, "tasks": 2 }]),
    )?;
    stranger.get(&captures)?.status(404)?;
    for bad in ["24:00", "09:05:1"] {
        ws.post(
            "/tasks",
            json!({ "title": "Bad", "page_id": day, "source_anchor": bad }),
        )?
        .refused(422, "Source anchor must be a time as HH:MM or HH:MM:SS")?;
    }
    Ok(())
}

fn pause_resume(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = plant(&ws)?;
    let paused = ws.post(&format!("/tasks/{id}/pause"), json!({}))?;
    env.expect(&paused, "tasks_pause")?;
    if paused.at("/paused_at").is_null() {
        return Err("pause left paused_at empty".into());
    }
    let resumed = ws.post(&format!("/tasks/{id}/resume"), json!({}))?;
    env.expect(&resumed, "tasks_resume")?;
    resumed.same("/paused_at", Value::Null)
}

fn complete_reopen(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let yesterday = (today() - chrono::Days::new(1)).to_string();
    let id = ws.create(
        "/tasks",
        json!({ "title": "Mow the lawn", "recurrence": "weekly", "due_on": yesterday, "tags": ["garden"] }),
    )?;
    let edges = ws.create(
        "/tasks",
        json!({ "title": "Trim the edges", "parent_id": id }),
    )?;
    ws.create(
        "/tasks",
        json!({ "title": "Empty the box", "parent_id": id }),
    )?;
    ws.post(&format!("/tasks/{edges}/complete"), json!({}))?
        .ok()?;
    let parent = ws.get(&format!("/tasks/{id}"))?;
    parent.same("/subtasks_done", json!(1))?;
    parent.same("/subtasks_total", json!(2))?;
    let done = ws.post(&format!("/tasks/{id}/complete"), json!({}))?;
    env.expect(&done, "tasks_complete")?;
    done.same("/status", json!("done"))?;
    // A recurring task leaves its next occurrence, a week on, with its
    // subtasks open again.
    let next = ws.get("/tasks?status=inbox")?;
    next.same("/0/title", json!("Mow the lawn"))?;
    next.same(
        "/0/due_on",
        json!((today() + chrono::Days::new(6)).to_string()),
    )?;
    next.same("/0/recurrence", json!("weekly"))?;
    next.same("/0/tags", json!(["garden"]))?;
    next.same("/0/subtasks_done", json!(0))?;
    next.same("/0/subtasks_total", json!(2))?;
    let copies = ws.get(&format!(
        "/tasks/{}",
        next.at("/0/id").as_str().unwrap_or_default()
    ))?;
    copies.same("/subtasks/0/title", json!("Trim the edges"))?;
    copies.same("/subtasks/0/status", json!("inbox"))?;
    let reopened = ws.post(&format!("/tasks/{id}/reopen"), json!({}))?;
    env.expect(&reopened, "tasks_reopen")?;
    if reopened.at("/status") == &json!("done") {
        return Err("reopen left the task done".into());
    }
    // Reopening takes back the untouched occurrence and its subtasks.
    let open = ws.get("/tasks?status=inbox")?;
    if open.pluck("", "id") != vec![json!(id)] {
        return Err(format!("after reopen: {:?}", open.pluck("", "title")));
    }
    // One edited since keeps its place.
    ws.post(&format!("/tasks/{id}/complete"), json!({}))?.ok()?;
    let next = ws.get("/tasks?status=inbox")?;
    let next_id = next.at("/0/id").as_str().unwrap_or_default().to_string();
    ws.patch(
        &format!("/tasks/{next_id}"),
        json!({ "notes": "Front only" }),
    )?
    .ok()?;
    ws.post(&format!("/tasks/{id}/reopen"), json!({}))?.ok()?;
    ws.get(&format!("/tasks/{next_id}"))?
        .same("/notes", json!("Front only"))?;
    // So does one that gets a subtask while the reopen waits.
    ws.delete(&format!("/tasks/{next_id}"))?.status(204)?;
    ws.post(&format!("/tasks/{id}/complete"), json!({}))?.ok()?;
    let next = ws.get("/tasks?status=inbox")?;
    let next_id = next.at("/0/id").as_str().unwrap_or_default().to_string();
    let add = super::ai::add_subtask(&ws);
    meanwhile(env, "tasks", &next_id, &add, || {
        ws.post(&format!("/tasks/{id}/reopen"), json!({}))
    })?
    .ok()?;
    ws.get(&format!("/tasks/{next_id}"))?
        .same("/subtasks_total", json!(3))
}

/// Won't do closes a task without finishing it: no completed time, off the
/// open lists, not counted among done subtasks, allowed while blocked, and a
/// repeating task still moves on to its next occurrence. Reopen undoes it.
fn wont_do(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let yesterday = (today() - chrono::Days::new(1)).to_string();
    let blocker = ws.create("/tasks", json!({ "title": "Fix the mower" }))?;
    let id = ws.create(
        "/tasks",
        json!({ "title": "Mow the lawn", "recurrence": "weekly", "due_on": yesterday,
            "blocked_by": [blocker] }),
    )?;
    let edges = ws.create(
        "/tasks",
        json!({ "title": "Trim the edges", "parent_id": id }),
    )?;
    ws.create(
        "/tasks",
        json!({ "title": "Empty the box", "parent_id": id }),
    )?;
    let skipped = ws.patch(&format!("/tasks/{edges}"), json!({ "status": "wont_do" }))?;
    skipped.same("/status", json!("wont_do"))?;
    skipped.same("/completed_at", Value::Null)?;
    let parent = ws.get(&format!("/tasks/{id}"))?;
    parent.same("/subtasks_done", json!(0))?;
    parent.same("/subtasks_total", json!(1))?;

    let closed = ws.post(&format!("/tasks/{id}/wont_do"), json!({}))?;
    closed.same("/status", json!("wont_do"))?;
    closed.same("/completed_at", Value::Null)?;
    let listed = ws.get("/tasks?status=wont_do")?;
    if listed.pluck("", "id") != vec![json!(id)] {
        return Err(format!("wont_do list: {:?}", listed.pluck("", "title")));
    }
    let day = ws.get("/today")?;
    if !day.pluck("/overdue", "title").is_empty() {
        return Err(format!("overdue: {:?}", day.pluck("/overdue", "title")));
    }
    let next = ws.get("/tasks?status=inbox")?;
    let due = json!((today() + chrono::Days::new(6)).to_string());
    let found =
        next.at("").as_array().into_iter().flatten().any(|t| {
            t["title"] == json!("Mow the lawn") && t["due_on"] == due && t["id"] != json!(id)
        });
    if !found {
        return Err(format!("no next occurrence: {:?}", next.pluck("", "title")));
    }
    // Closing it again makes no second occurrence.
    ws.post(&format!("/tasks/{id}/wont_do"), json!({}))?.ok()?;
    if ws.get("/tasks?status=inbox")?.pluck("", "id").len() != 2 {
        return Err("a second won't do made another occurrence".into());
    }

    let reopened = ws.post(&format!("/tasks/{id}/reopen"), json!({}))?;
    reopened.same("/status", json!("inbox"))?;
    let open = ws.get("/tasks?status=inbox")?;
    let mut ids = open.pluck("", "id");
    ids.sort_by_key(|v| v.to_string());
    let mut want = vec![json!(blocker), json!(id)];
    want.sort_by_key(|v| v.to_string());
    if ids != want {
        return Err(format!("after reopen: {:?}", open.pluck("", "title")));
    }
    Ok(())
}

/// A repeat set to count from completion is due one step after the day it
/// was completed, however late, and the next one counts the same way.
fn repeat_from_completion(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let late = (today() - chrono::Days::new(14)).to_string();
    let id = ws.create(
        "/tasks",
        json!({ "title": "Water the fig", "recurrence": "weekly", "due_on": late,
            "repeat_from_completion": true }),
    )?;
    ws.post(&format!("/tasks/{id}/complete"), json!({}))?
        .status(200)?;
    let next = ws.get("/tasks?status=inbox")?;
    next.same(
        "/0/due_on",
        json!((today() + chrono::Days::new(7)).to_string()),
    )?;
    next.same("/0/repeat_from_completion", json!(true))
}

/// An occurrence moved by itself leaves the clock time of the next one, also
/// after a second move. A plain move takes the next one along.
fn repeat_moved_once(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let at = |day, clock: &str| format!("{}T{clock}:00.000Z", on_day(day));
    let moves = |once: &[&str], all: Option<&str>, next: &str| -> Outcome {
        let id = ws.create(
            "/tasks",
            json!({ "title": "Water", "recurrence": "daily", "scheduled_at": at(1, "09:00") }),
        )?;
        for clock in once {
            ws.patch(
                &format!("/tasks/{id}"),
                json!({ "scheduled_at": at(1, clock), "this_one_only": true }),
            )?
            .same("/scheduled_at", json!(at(1, clock)))?;
        }
        if let Some(clock) = all {
            ws.patch(
                &format!("/tasks/{id}"),
                json!({ "scheduled_at": at(1, clock) }),
            )?
            .ok()?;
        }
        ws.post(&format!("/tasks/{id}/complete"), json!({}))?.ok()?;
        let open = ws.get("/tasks?status=planned")?;
        open.same("/0/scheduled_at", json!(at(2, next)))?;
        let made = aquamarine_contract::id_of(open.at("/0"))?;
        ws.delete(&format!("/tasks/{made}"))?;
        Ok(())
    };
    moves(&["09:30", "10:30"], None, "09:00")?;
    moves(&["09:30", "09:00"], None, "09:00")?;
    moves(&["09:30"], Some("11:00"), "11:00")
}

/// A reminder is kept in minutes, goes to the next occurrence of a repeat,
/// is cleared by null, and is refused past a week.
fn reminder(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ws.create(
        "/tasks",
        json!({ "title": "Renew the passport", "due_on": today().to_string(),
            "recurrence": "weekly", "reminder_minutes": 30 }),
    )?;
    ws.get(&format!("/tasks/{id}"))?
        .same("/reminder_minutes", json!(30))?;
    ws.post(&format!("/tasks/{id}/complete"), json!({}))?
        .status(200)?;
    let next = ws.get("/tasks?status=inbox")?;
    next.same("/0/reminder_minutes", json!(30))?;
    let next_id = next.at("/0/id").as_str().unwrap_or_default().to_string();
    ws.patch(
        &format!("/tasks/{next_id}"),
        json!({ "reminder_minutes": 20_000 }),
    )?
    .refused(422, "Reminder minutes must be in 0..10080")?;
    ws.patch(
        &format!("/tasks/{next_id}"),
        json!({ "reminder_minutes": null }),
    )?
    .same("/reminder_minutes", Value::Null)
}

/// Kim, and Ben Okafor as a plain member of her workspace.
fn shared(env: &Env) -> Result<(Workspace<'_>, Workspace<'_>), String> {
    let kim = env.workspace()?;
    let (identity_id, ben, email, token) = env.identity("ben", Some("Ben Okafor"))?;
    let ben = ben.expect("a user");
    env.member(kim.account_id, ben, 0)?;
    let account_id = kim.account_id;
    Ok((
        kim,
        Workspace {
            env,
            account_id,
            identity_id,
            user_id: ben,
            email,
            token,
        },
    ))
}

/// A reminder goes to the task's assignee, and to the member who set it
/// when nobody is assigned.
fn reminder_assignee(env: &Env) -> Outcome {
    let (kim, ben) = shared(env)?;
    let soon = (chrono::Utc::now() + chrono::Duration::minutes(10))
        .format("%Y-%m-%dT%H:%M:00Z")
        .to_string();
    let gate = kim.create(
        "/tasks",
        json!({ "title": "Fix the gate", "scheduled_at": soon, "reminder_minutes": 30,
            "assignee_id": ben.user_id.to_string() }),
    )?;
    kim.create(
        "/tasks",
        json!({ "title": "Buy milk", "scheduled_at": soon, "reminder_minutes": 30,
            "assignee_id": null }),
    )?;
    super::run_job(env, "RemindersDueJob", json!({}))?;
    let titles = |ws: &Workspace| -> Result<Vec<Value>, String> {
        let mut titles = ws.get("/notifications")?.pluck("", "title");
        titles.sort_by_key(|t| t.to_string());
        Ok(titles)
    };
    if titles(&kim)? != vec![json!("Buy milk")] {
        return Err(format!("Kim's notifications: {:?}", titles(&kim)?));
    }
    if titles(&ben)? != vec![json!("Fix the gate")] {
        return Err(format!("Ben's notifications: {:?}", titles(&ben)?));
    }
    // The client words the reminder as past once this has passed.
    let list = ben.get("/notifications")?;
    let starts = list.at("/0/data/starts_at").as_str().unwrap_or_default();
    let read = |text: &str| chrono::DateTime::parse_from_rfc3339(text).ok();
    if read(starts).is_none() || read(starts) != read(&soon) {
        return Err(format!("the reminder's start is {starts:?}, not {soon}"));
    }
    // Reassigned, it goes from Ben's list and Kim is reminded, though Ben
    // had read it.
    ben.post("/notifications/read_all", json!({}))?.ok()?;
    kim.patch(
        &format!("/tasks/{gate}"),
        json!({ "assignee_id": kim.user_id.to_string() }),
    )?
    .ok()?;
    super::run_job(env, "RemindersDueJob", json!({}))?;
    if !titles(&ben)?.is_empty() {
        return Err(format!("Ben still has {:?}", titles(&ben)?));
    }
    if titles(&kim)? != vec![json!("Buy milk"), json!("Fix the gate")] {
        return Err(format!("Kim's after reassigning: {:?}", titles(&kim)?));
    }
    Ok(())
}

/// Deleting a task with a reminded subtask waits for the change feed only
/// once it holds both rows. Two devices that change linked tasks would
/// otherwise each wait for the other.
fn reminder_feed_lock_last(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let soon = (chrono::Utc::now() + chrono::Duration::minutes(10))
        .format("%Y-%m-%dT%H:%M:00Z")
        .to_string();
    let parent = ws.create("/tasks", json!({ "title": "Fix the fence" }))?;
    ws.create(
        "/tasks",
        json!({ "title": "Fix the gate", "parent_id": parent, "scheduled_at": soon,
            "reminder_minutes": 30 }),
    )?;
    super::run_job(env, "RemindersDueJob", json!({}))?;
    if ws.get("/notifications")?.pluck("", "title") != vec![json!("Fix the gate")] {
        return Err("the subtask was not reminded of".into());
    }
    let mut tx = env.begin()?;
    env.exec_in(
        &mut tx,
        sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1::text))").bind(ws.account_id),
    )?;
    let free = std::thread::scope(|scope| {
        let request = scope.spawn(|| ws.delete(&format!("/tasks/{parent}")));
        // Dropping the transaction on a failure lets the request go on.
        let free = (move || {
            env.wait_for_lock("SELECT pg_advisory_xact_lock")?;
            let free: i64 = env.scalar(
                sqlx::query_scalar(
                    "SELECT count(*) FROM (SELECT 1 FROM tasks WHERE title = 'Fix the fence' \
                     AND account_id = $1 FOR UPDATE SKIP LOCKED) free",
                )
                .bind(ws.account_id),
            )?;
            env.commit(tx)?;
            Ok::<_, String>(free)
        })();
        request
            .join()
            .map_err(|_| "the request panicked".to_string())??
            .status(204)?;
        free
    })?;
    if free != 0 {
        return Err("the delete took the change feed before the parent task".into());
    }
    Ok(())
}

/// A task moved away and back is not reminded again of a time whose reminder
/// was read, whatever it was reminded of in between; a time it never had is,
/// unless that is more than 12 hours ago.
fn reminder_once(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let at = |minutes: i64| {
        let time = chrono::Utc::now() + chrono::Duration::minutes(minutes);
        json!(time.format("%Y-%m-%dT%H:%M:00Z").to_string())
    };
    let (first, second) = (at(10), at(20));
    let id = ws.create(
        "/tasks",
        json!({ "title": "Fix the gate", "scheduled_at": first, "reminder_minutes": 30 }),
    )?;
    let moves = [
        ("first time", first.clone(), 1),
        ("tomorrow", at(24 * 60), 0),
        ("second time", second, 1),
        ("first time again", first, 0),
        ("yesterday", at(-24 * 60), 0),
    ];
    for (name, scheduled_at, sent) in moves {
        ws.patch(
            &format!("/tasks/{id}"),
            json!({ "scheduled_at": scheduled_at }),
        )?
        .ok()?;
        super::run_job(env, "RemindersDueJob", json!({}))?;
        let got = ws.get("/notifications")?.pluck("", "title").len();
        if got != sent {
            return Err(format!("{name}: {got} reminders, not {sent}"));
        }
        ws.post("/notifications/read_all", json!({}))?.ok()?;
    }
    Ok(())
}

/// Undo of a delete makes the task and its subtask again under new ids. A
/// reminder that was read isn't sent again, also after a second Undo, until the
/// task has a new time. One that nobody read is.
fn reminder_undone(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let at = |minutes: i64| {
        let time = chrono::Utc::now() + chrono::Duration::minutes(minutes);
        json!(time.format("%Y-%m-%dT%H:%M:00Z").to_string())
    };
    let soon = at(10);
    let sent = |step: &str, want: usize| -> Outcome {
        super::run_job(env, "RemindersDueJob", json!({}))?;
        let got = ws.get("/notifications")?.pluck("", "title").len();
        if got != want {
            return Err(format!("{step}: {got} reminders, not {want}"));
        }
        Ok(())
    };
    let task = |title: &str, parent: Option<&str>, from: &[&str]| {
        ws.create(
            "/tasks",
            json!({ "title": title, "scheduled_at": soon, "reminder_minutes": 30,
                "recurrence": parent.is_none().then_some("daily"),
                "parent_id": parent, "made_from": from }),
        )
    };
    let (mut gate, mut hinge) = (Vec::new(), Vec::new());
    gate.push(task("Fix the gate", None, &[])?);
    hinge.push(task("Oil the hinge", Some(&gate[0]), &[])?);
    sent("first", 2)?;
    ws.post("/notifications/read_all", json!({}))?.ok()?;
    for undo in ["undone", "undone again"] {
        ws.delete(&format!("/tasks/{}", gate[0]))?.ok()?;
        let from: Vec<&str> = gate.iter().map(String::as_str).collect();
        let again = task("Fix the gate", None, &from)?;
        let from: Vec<&str> = hinge.iter().map(String::as_str).collect();
        let under = task("Oil the hinge", Some(&again), &from)?;
        gate.insert(0, again);
        hinge.insert(0, under);
        sent(undo, 0)?;
    }
    ws.patch(
        &format!("/tasks/{}", gate[0]),
        json!({ "scheduled_at": at(20) }),
    )?
    .ok()?;
    sent("a new time", 1)?;
    ws.delete(&format!("/tasks/{}", gate[0]))?.ok()?;
    ws.create(
        "/tasks",
        json!({ "title": "Fix the gate", "scheduled_at": at(20), "reminder_minutes": 30,
            "made_from": [gate[0]] }),
    )?;
    sent("undone unread", 1)
}

/// A time that passed while the task was with a member who has left was
/// sent to nobody, so the next assignee is reminded of it.
fn reminder_unsent(env: &Env) -> Outcome {
    let (kim, ben) = shared(env)?;
    let at = |minutes: i64| {
        let time = chrono::Utc::now() + chrono::Duration::minutes(minutes);
        json!(time.format("%Y-%m-%dT%H:%M:00Z").to_string())
    };
    let soon = at(10);
    let id = kim.create(
        "/tasks",
        json!({ "title": "Fix the gate", "scheduled_at": soon, "reminder_minutes": 30,
            "assignee_id": ben.user_id.to_string() }),
    )?;
    env.exec(
        sqlx::query("DELETE FROM memberships WHERE account_id = $1 AND user_id = $2")
            .bind(kim.account_id)
            .bind(ben.user_id),
    )?;
    let moves = [
        ("Ben left", json!({}), 0),
        (
            "to Kim, tomorrow",
            json!({ "assignee_id": kim.user_id.to_string(), "scheduled_at": at(24 * 60) }),
            0,
        ),
        ("back", json!({ "scheduled_at": soon }), 1),
    ];
    for (name, change, sent) in moves {
        kim.patch(&format!("/tasks/{id}"), change)?.ok()?;
        super::run_job(env, "RemindersDueJob", json!({}))?;
        let got = kim.get("/notifications")?.pluck("", "title").len();
        if got != sent {
            return Err(format!("{name}: {got} reminders, not {sent}"));
        }
    }
    Ok(())
}

/// `GET /tasks?assignee=` lists as `tasks_list` does: the caller's own and
/// unassigned tasks for `me`, every task for `everyone`, unassigned ones
/// for `unassigned`, and a member's for their user id.
fn index_assignee(env: &Env) -> Outcome {
    let (kim, ben) = shared(env)?;
    kim.create("/tasks", json!({ "title": "Book flights" }))?;
    kim.create(
        "/tasks",
        json!({ "title": "Fix the gate", "assignee_id": ben.user_id.to_string() }),
    )?;
    kim.create(
        "/tasks",
        json!({ "title": "Buy milk", "assignee_id": null }),
    )?;
    let ben_id = ben.user_id.to_string();
    let cases: [(&Workspace, &str, &[&str]); 6] = [
        (&kim, "", &["Book flights", "Buy milk", "Fix the gate"]),
        (&kim, "me", &["Book flights", "Buy milk"]),
        (&ben, "me", &["Buy milk", "Fix the gate"]),
        (
            &kim,
            "everyone",
            &["Book flights", "Buy milk", "Fix the gate"],
        ),
        (&kim, "unassigned", &["Buy milk"]),
        (&kim, &ben_id, &["Fix the gate"]),
    ];
    for (ws, assignee, want) in cases {
        let path = if assignee.is_empty() {
            "/tasks".to_string()
        } else {
            format!("/tasks?assignee={assignee}")
        };
        let mut got = ws.get(&path)?.pluck("", "title");
        got.sort_by_key(|t| t.to_string());
        if got != want.iter().map(|t| json!(t)).collect::<Vec<_>>() {
            return Err(format!("{path}: {got:?}"));
        }
    }
    kim.get(&format!("/tasks?assignee={}", uuid::Uuid::new_v4()))?
        .refused(
            422,
            "Assignee must be a member or an agent of this workspace",
        )?;
    kim.get("/tasks?assignee=nobody-here")?.refused(
        422,
        "Assignee must be a member or an agent of this workspace",
    )
}

/// A task is for one member or for anyone. In a workspace of one nobody is
/// assigned; once shared, a new task is its maker's unless the request
/// names someone, "@name" in a capture names them, each member's Today
/// leaves out the others' tasks, and a removed member's tasks go back to
/// anyone.
fn assignee(env: &Env) -> Outcome {
    let kim = env.workspace()?;
    let alone = kim.create("/tasks", json!({ "title": "Water plants" }))?;
    kim.get(&format!("/tasks/{alone}"))?
        .same("/assignee_id", Value::Null)?;
    let (ben_identity, ben, _, ben_token) = env.identity("ben", Some("Ben Okafor"))?;
    let ben = ben.expect("a user");
    let membership = env.member(kim.account_id, ben, 0)?;
    let ben_ws = Workspace {
        env,
        account_id: kim.account_id,
        identity_id: ben_identity,
        user_id: ben,
        email: String::new(),
        token: ben_token,
    };
    let due = today().to_string();
    let kims = kim.create("/tasks", json!({ "title": "Book flights", "due_on": due }))?;
    kim.get(&format!("/tasks/{kims}"))?
        .same("/assignee_id", json!(kim.user_id.to_string()))?;
    let bens = kim.create(
        "/tasks",
        json!({ "title": "Fix the gate", "due_on": due, "assignee_id": ben.to_string() }),
    )?;
    let anyones = kim.create(
        "/tasks",
        json!({ "title": "Buy milk", "due_on": due, "assignee_id": null }),
    )?;
    kim.get(&format!("/tasks/{anyones}"))?
        .same("/assignee_id", Value::Null)?;
    kim.post(
        "/tasks",
        json!({ "title": "Nobody's", "assignee_id": uuid::Uuid::new_v4().to_string() }),
    )?
    .refused(
        422,
        "Assignee must be a member or an agent of this workspace",
    )?;
    let titles = |resp: &aquamarine_contract::Resp| {
        let mut titles = resp.pluck("/due", "title");
        titles.sort_by_key(|t| t.to_string());
        titles
    };
    let today_of = |ws: &Workspace| ws.get(&format!("/today?date={due}"));
    if titles(&today_of(&kim)?) != vec![json!("Book flights"), json!("Buy milk")] {
        return Err(format!("Kim's Today: {:?}", titles(&today_of(&kim)?)));
    }
    if titles(&today_of(&ben_ws)?) != vec![json!("Buy milk"), json!("Fix the gate")] {
        return Err(format!("Ben's Today: {:?}", titles(&today_of(&ben_ws)?)));
    }
    let captured = kim.post("/captures", json!({ "text": "ring the plumber @ben" }))?;
    captured.same("/tasks/0/title", json!("ring the plumber"))?;
    captured.same("/tasks/0/assignee_id", json!(ben.to_string()))?;
    kim.post("/parse", json!({ "text": "ring the plumber @Ben" }))?
        .same("/assignee_id", json!(ben.to_string()))?;
    kim.delete(&format!("/settings/members/{membership}"))?
        .status(204)?;
    kim.get(&format!("/tasks/{bens}"))?
        .same("/assignee_id", Value::Null)
}

fn unschedule(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = plant(&ws)?;
    let resp = ws.post(&format!("/tasks/{id}/unschedule"), json!({}))?;
    env.expect(&resp, "tasks_unschedule")?;
    resp.same("/scheduled_at", Value::Null)?;
    // A done task keeps its status and completion time.
    let done = ws.create(
        "/tasks",
        json!({ "title": "Water tomatoes", "scheduled_at": format!("{}T10:00:00Z", today()) }),
    )?;
    let completed = ws.post(&format!("/tasks/{done}/complete"), json!({}))?;
    let resp = ws.post(&format!("/tasks/{done}/unschedule"), json!({}))?;
    resp.same("/status", json!("done"))?;
    resp.same("/scheduled_at", Value::Null)?;
    resp.same("/completed_at", completed.at("/completed_at").clone())
}

fn on_day(after: i64) -> chrono::NaiveDate {
    today() + chrono::TimeDelta::days(after)
}

/// A task with a time at 9 on each of `days` from today, the first its own.
fn timed(ws: &Workspace, days: &[i64]) -> Result<(String, Vec<String>), String> {
    let at = |day: &i64| format!("{}T09:00:00.000Z", on_day(*day));
    let id = ws.create(
        "/tasks",
        json!({ "title": "History essay", "scheduled_at": at(&days[0]), "duration_minutes": 120 }),
    )?;
    let mut ids = vec![id.clone()];
    for day in &days[1..] {
        let time = uuid::Uuid::new_v4().to_string();
        let body = json!({ "id": time, "starts_at": at(day), "minutes": 60 });
        ws.post(&format!("/tasks/{id}/times"), body.clone())?.ok()?;
        // Sent again after a lost answer, it adds nothing.
        ws.post(&format!("/tasks/{id}/times"), body)?.ok()?;
        ids.push(time);
    }
    Ok((id, ids))
}

/// Every time of the task by start, as `day` or `day done`, the next one marked.
fn times_of(ws: &Workspace, id: &str) -> Result<Vec<String>, String> {
    let task = ws.get(&format!("/tasks/{id}"))?;
    let day = |at: &Value| at.as_str().unwrap_or_default()[..10].to_string();
    let mut all: Vec<String> = task
        .at("/other_times")
        .as_array()
        .into_iter()
        .flatten()
        .map(|t| {
            let done = if t["done"] == json!(true) {
                " done"
            } else {
                ""
            };
            format!("{}{done}", day(&t["starts_at"]))
        })
        .collect();
    if !task.at("/scheduled_at").is_null() {
        all.push(format!("{} next", day(task.at("/scheduled_at"))));
    }
    all.sort();
    Ok(all)
}

fn has(ws: &Workspace, id: &str, expected: &[(i64, &str)]) -> Outcome {
    let expected: Vec<String> = expected
        .iter()
        .map(|(day, mark)| format!("{}{mark}", on_day(*day)))
        .collect();
    let found = times_of(ws, id)?;
    if found == expected {
        Ok(())
    } else {
        Err(format!("times: {found:?}, expected {expected:?}"))
    }
}

fn several_times(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (id, ids) = timed(&ws, &[1, 3, 5])?;
    let time = |n: usize| format!("/tasks/{id}/times/{}", ids[n]);
    has(&ws, &id, &[(1, " next"), (3, ""), (5, "")])?;
    // The calendar has the task on each of its days, at that day's time.
    let days = ws.get(&format!("/calendar?from={}&to={}", on_day(1), on_day(5)))?;
    for (n, time) in [(0, &ids[0]), (2, &ids[1]), (4, &ids[2])] {
        let task = days.at(&format!("/days/{n}/scheduled/0"));
        let shown = task["time_id"].as_str().unwrap_or(&id);
        if task["id"] != json!(id) || shown != time {
            return Err(format!("day {n}: {task}"));
        }
    }
    // A tick is of one time, and a retry of it ticks no other.
    for _ in 0..2 {
        ws.patch(&time(0), json!({ "done": true }))?
            .same("/status", json!("planned"))?;
        has(&ws, &id, &[(1, " done"), (3, " next"), (5, "")])?;
    }
    // A device that was offline moves the time it knew, not the next one.
    ws.patch(
        &format!("/tasks/{id}"),
        json!({ "scheduled_at": format!("{}T09:00:00Z", on_day(2)), "time_id": id }),
    )?
    .ok()?;
    has(&ws, &id, &[(2, " done"), (3, " next"), (5, "")])?;
    // Removed twice, one goes. Undo adds it again.
    for _ in 0..2 {
        ws.delete(&time(1))?.ok()?;
        has(&ws, &id, &[(2, " done"), (5, " next")])?;
    }
    ws.post(
        &format!("/tasks/{id}/times"),
        json!({ "id": ids[1], "starts_at": format!("{}T09:00:00Z", on_day(3)), "minutes": 60 }),
    )?
    .ok()?;
    has(&ws, &id, &[(2, " done"), (3, " next"), (5, "")])?;
    // Finished early, its later times leave the calendar; reopened, all are back.
    let on = |day: i64| -> Result<Value, String> {
        let day = on_day(day);
        let days = ws.get(&format!("/calendar?from={day}&to={day}"))?;
        Ok(days.at("/days/0/scheduled").clone())
    };
    ws.post(&format!("/tasks/{id}/complete"), json!({}))?.ok()?;
    if on(5)? != json!([]) {
        return Err("a finished task keeps a later time".into());
    }
    ws.post(&format!("/tasks/{id}/reopen"), json!({}))?.ok()?;
    has(&ws, &id, &[(2, " done"), (3, " next"), (5, "")])?;
    // Each moved onto the start of the one after it, as when all move a day.
    ws.patch(
        &time(1),
        json!({ "starts_at": format!("{}T09:00:00Z", on_day(5)) }),
    )?
    .ok()?;
    has(&ws, &id, &[(2, " done"), (5, ""), (5, " next")])?;
    // A tick on the last open time leaves the task to the person.
    ws.patch(&time(2), json!({ "done": true }))?.ok()?;
    ws.patch(&time(1), json!({ "done": true }))?
        .same("/status", json!("inbox"))?;
    has(&ws, &id, &[(2, " done"), (5, " done"), (5, " done")])?;
    // One time for a task that repeats.
    let daily = ws.create("/tasks", json!({ "title": "Water", "recurrence": "daily", "scheduled_at": format!("{}T09:00:00Z", today()) }))?;
    ws.post(
        &format!("/tasks/{daily}/times"),
        json!({ "starts_at": format!("{}T09:00:00Z", on_day(2)) }),
    )?
    .refused(422, "A task that repeats has one time")?;
    let (many, _) = timed(&ws, &(1..=50).collect::<Vec<_>>())?;
    ws.patch(&format!("/tasks/{many}"), json!({ "recurrence": "daily" }))?
        .refused(422, "A task that repeats has one time")?;
    ws.post(
        &format!("/tasks/{many}/times"),
        json!({ "starts_at": format!("{}T09:00:00Z", on_day(51)) }),
    )?
    .refused(422, "A task can have at most 50 times")?;
    // Another workspace's task, and a token that only reads.
    let other = env.workspace()?;
    other
        .patch(&time(0), json!({ "done": false }))?
        .status(404)?;
    other
        .post(
            &format!("/tasks/{id}/times"),
            json!({ "starts_at": "2030-01-01T09:00:00Z" }),
        )?
        .status(404)?;
    other.delete(&time(0))?.status(404)?;
    let token = ws.scoped(&["read:tasks"])?;
    env.call(
        "DELETE",
        &time(0),
        Some(&token),
        Some(&ws.account()),
        Body::None,
    )?
    .status(403)
}

/// A client that knows only `scheduled_at` neither drops nor doubles a time.
fn times_old_clients(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (id, ids) = timed(&ws, &[1, 3])?;
    let at = |day: i64| format!("{}T09:00:00.000Z", on_day(day));
    let path = format!("/tasks/{id}");
    // A save of the whole task it read before the first time was ticked.
    ws.patch(&format!("{path}/times/{}", ids[0]), json!({ "done": true }))?
        .ok()?;
    ws.patch(
        &path,
        json!({ "title": "Essay", "scheduled_at": at(1), "duration_minutes": 120 }),
    )?
    .same("/duration_minutes", json!(60))?;
    has(&ws, &id, &[(1, " done"), (3, " next")])?;
    // A move past another time, twice as after a lost answer.
    let (id, _) = timed(&ws, &[1, 3])?;
    let path = format!("/tasks/{id}");
    for _ in 0..2 {
        ws.patch(&path, json!({ "scheduled_at": at(6) }))?.ok()?;
        has(&ws, &id, &[(3, " next"), (6, "")])?;
    }
    // No time, twice, both ways that clients say it. A new one adds to the rest.
    for way in 0..2 {
        for _ in 0..2 {
            if way == 0 {
                ws.patch(&path, json!({ "scheduled_at": null }))?.ok()?;
            } else {
                ws.post(&format!("{path}/unschedule"), json!({}))?.ok()?;
            }
            has(&ws, &id, &[(6, "")])?;
        }
        ws.patch(&path, json!({ "scheduled_at": at(4) }))?.ok()?;
        has(&ws, &id, &[(4, " next"), (6, "")])?;
    }
    Ok(())
}

/// Once a time ends, the next one takes its place, and the missed one stays.
fn times_move_on(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (id, _) = timed(&ws, &[1, 3])?;
    env.exec(
        sqlx::query(
            "UPDATE tasks SET scheduled_at = scheduled_at - interval '3 days' WHERE id = $1::uuid",
        )
        .bind(&id),
    )?;
    has(&ws, &id, &[(-2, " next"), (3, "")])?;
    let run = || super::run_job(env, "RemindersDueJob", json!({}));
    // The time that a focus session runs on stays, also over an edit.
    let focus = ws.create("/focus_sessions", json!({ "task_id": id }))?;
    ws.patch(&format!("/tasks/{id}"), json!({ "title": "Essay" }))?
        .ok()?;
    run()?;
    has(&ws, &id, &[(-2, " next"), (3, "")])?;
    ws.post(&format!("/focus_sessions/{focus}/finish"), json!({}))?
        .ok()?;
    run()?;
    has(&ws, &id, &[(-2, ""), (3, " next")])?;
    // An older app clears the time, and the one after it is still planned.
    let (id, _) = timed(&ws, &[1, 3])?;
    ws.patch(&format!("/tasks/{id}"), json!({ "scheduled_at": null }))?
        .ok()?;
    run()?;
    has(&ws, &id, &[(3, "")])?;
    env.exec(
        sqlx::query(
            "UPDATE tasks SET updated_at = updated_at - interval '6 minutes' WHERE id = $1::uuid",
        )
        .bind(&id),
    )?;
    run()?;
    has(&ws, &id, &[(3, " next")])?;
    // A start that Postgres can't read would stop every workspace's times.
    ws.post(
        &format!("/tasks/{id}/times"),
        json!({ "starts_at": "0000-06-01T09:00:00Z" }),
    )?
    .refused(422, "Scheduled at is not a time")
}

/// A time that is ticked and unticked isn't reminded of twice.
fn times_reminders(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let at = |minutes: i64| (chrono::Utc::now() + chrono::TimeDelta::minutes(minutes)).to_rfc3339();
    let id = ws.create(
        "/tasks",
        json!({ "title": "Essay", "scheduled_at": at(10), "reminder_minutes": 30 }),
    )?;
    ws.post(
        &format!("/tasks/{id}/times"),
        json!({ "starts_at": at(3000) }),
    )?
    .ok()?;
    let listed = || super::notifications::listed(&ws, "task_reminder").map(|list| list.len());
    super::run_job(env, "RemindersDueJob", json!({}))?;
    if listed()? != 1 {
        return Err("no reminder of the next time".into());
    }
    for done in [true, false] {
        ws.patch(&format!("/tasks/{id}/times/{id}"), json!({ "done": done }))?
            .ok()?;
        super::run_job(env, "RemindersDueJob", json!({}))?;
        if listed()? != 0 {
            return Err(format!("reminded again, done {done}"));
        }
    }
    Ok(())
}

fn reorder(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let a = ws.create("/tasks", json!({ "title": "A" }))?;
    let b = ws.create("/tasks", json!({ "title": "B" }))?;
    let resp = ws.post(
        "/tasks/reorder",
        json!({ "ids": [b, a], "board_column": 1 }),
    )?;
    env.expect(&resp, "tasks_reorder")?;
    let shown = ws.get(&format!("/tasks/{b}"))?;
    shown.same("/board_column", json!(1))?;
    shown.same("/position", json!(0))?;
    // The tasks that stay where they are log no change.
    let cursor = ws.get("/me")?.at("/cursor").clone();
    ws.post(
        "/tasks/reorder",
        json!({ "ids": [b, a], "board_column": 1 }),
    )?
    .status(204)?;
    ws.get(&format!("/changes?since={cursor}"))?
        .same("/changes", json!([]))?;
    // Moving into the done column completes the task.
    ws.post("/tasks/reorder", json!({ "ids": [a], "board_column": 3 }))?
        .status(204)?;
    let done = ws.get(&format!("/tasks/{a}"))?;
    done.same("/status", json!("done"))?;
    if done.at("/completed_at").is_null() {
        return Err("a move into the done column left completed_at empty".into());
    }
    Ok(())
}

const WEEK: [&str; 7] = [
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
];

/// Makes every day but `except` a work day, so a plan's days do not
/// depend on the weekday the suite runs on.
fn work_days(ws: &Workspace, except: Option<chrono::NaiveDate>) -> Outcome {
    let off = except.map(|d| d.format("%A").to_string().to_lowercase());
    let days: Vec<&str> = WEEK
        .into_iter()
        .filter(|d| off.as_deref() != Some(*d))
        .collect();
    ws.patch("/me", json!({ "preferences": { "work_days": days } }))?
        .status(200)
}

fn autoplan(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    work_days(&ws, None)?;
    ws.create(
        "/tasks",
        json!({ "title": "Call the bank", "duration_minutes": 30 }),
    )?;
    let from = today().to_string();
    let to = (today() + chrono::Days::new(1)).to_string();
    let resp = ws.post("/tasks/autoplan", json!({ "from": from, "to": to }))?;
    env.expect(&resp, "tasks_autoplan")?;
    resp.same("/from", json!(from))?;
    resp.same("/to", json!(to))?;

    // An all-day event takes the days it names in its own zone, seen from
    // Sydney: its first day from `day(0)`, how many, its rule, the days it
    // skips and those of the four from `day(0)` without room.
    let day = |n: u64| (today() + chrono::Days::new(10 + n)).to_string();
    for (zone, first, count, rule, skipped, full) in [
        ("Australia/Sydney", 1, 1, "", None, vec![1]),
        ("Pacific/Kiritimati", 1, 1, "", None, vec![1]),
        ("Etc/GMT+12", 1, 2, "", None, vec![1, 2]),
        ("no zone", 1, 1, "", None, vec![1]),
        ("moved", 1, 1, "", None, vec![1]),
        ("no length", 1, 1, "", None, vec![1]),
        (
            "America/New_York",
            0,
            1,
            "FREQ=DAILY",
            Some(2),
            vec![0, 1, 3],
        ),
    ] {
        let ws = env.workspace()?;
        work_days(&ws, None)?;
        ws.patch(
            "/me",
            json!({ "preferences": { "timezone": "Australia/Sydney" } }),
        )?
        .ok()?;
        ws.create(
            "/tasks",
            json!({ "title": "Paint", "duration_minutes": 120 }),
        )?;
        let named = if zone.contains('/') {
            zone
        } else {
            "Australia/Sydney"
        };
        ws.create(
            "/calendar_events",
            json!({ "title": "Fair", "all_day": true, "timezone": named, "recurrence": rule,
                "starts_at": day(first), "ends_at": day(first + count),
                "excluded_dates": skipped.map(day).into_iter().collect::<Vec<_>>() }),
        )?;
        // As they were saved before events had a zone, and before the end was
        // the day after.
        let change = match zone {
            "no zone" | "moved" => "timezone = NULL",
            "no length" => "ends_at = starts_at",
            _ => "title = title",
        };
        env.exec(
            sqlx::query(&format!(
                "UPDATE calendar_events SET {change} WHERE account_id = $1"
            ))
            .bind(ws.account_id),
        )?;
        if zone == "moved" {
            ws.patch(
                "/me",
                json!({ "preferences": { "timezone": "America/New_York" } }),
            )?
            .ok()?;
        }
        for n in 0..4 {
            let plan = json!({ "from": day(n), "to": day(n), "preview": true });
            let resp = ws.post("/tasks/autoplan", plan)?;
            resp.ok()?;
            let placed = !resp.at("/placements/0").is_null();
            if placed == full.contains(&n) {
                return Err(format!(
                    "{zone} {rule}, day {n}: {}",
                    aquamarine_contract::excerpt(&resp.body)
                ));
            }
        }
    }
    Ok(())
}

/// A preview saves nothing; applying the ids kept from it saves exactly
/// those placements, at the times the preview showed.
fn autoplan_preview(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    work_days(&ws, None)?;
    let first = ws.create(
        "/tasks",
        json!({ "title": "Call the bank", "duration_minutes": 30, "priority": 3 }),
    )?;
    let second = ws.create(
        "/tasks",
        json!({ "title": "Book the dentist", "duration_minutes": 30, "priority": 2 }),
    )?;
    let long = ws.create(
        "/tasks",
        json!({ "title": "Write the report", "duration_minutes": 600 }),
    )?;
    // Two days ahead in any zone, so the plan starts at work start rather
    // than the current minute.
    let day = (today() + chrono::Days::new(2)).to_string();
    let range = json!({ "from": day, "to": day, "preview": true });
    let preview = ws.post("/tasks/autoplan", range.clone())?;
    env.expect(&preview, "tasks_autoplan_preview")?;
    preview.same("/preview", json!(true))?;
    if preview.pluck("/placements", "id") != vec![json!(first), json!(second)] {
        return Err(format!("placements: {}", preview.at("/placements")));
    }
    preview.same("/unplaced/0/id", json!(long))?;
    preview.same("/unplaced/0/reason", json!("too_long"))?;
    for id in [&first, &second] {
        ws.get(&format!("/tasks/{id}"))?
            .same("/scheduled_at", Value::Null)?;
    }

    let mut keep = range;
    keep["preview"] = json!(false);
    keep["ids"] = json!([second]);
    let applied = ws.post("/tasks/autoplan", keep)?;
    env.expect(&applied, "tasks_autoplan")?;
    applied.same("/planned", json!(1))?;
    applied.same("/placements/0", preview.at("/placements/1").clone())?;
    let kept = ws.get(&format!("/tasks/{second}"))?;
    kept.same("/status", json!("planned"))?;
    if time_of(kept.at("/scheduled_at")) != time_of(preview.at("/placements/1/scheduled_at")) {
        return Err(format!(
            "saved at {}, previewed at {}",
            kept.at("/scheduled_at"),
            preview.at("/placements/1/scheduled_at")
        ));
    }
    ws.get(&format!("/tasks/{first}"))?
        .same("/scheduled_at", Value::Null)?;

    // Days that are over: nothing planned, nothing listed as left over.
    let gone = (today() - chrono::Days::new(3)).to_string();
    let over = ws.post(
        "/tasks/autoplan",
        json!({ "from": gone, "to": gone, "preview": true }),
    )?;
    env.expect(&over, "tasks_autoplan_preview")?;
    over.same("/past", json!(true))?;
    over.same("/placements", json!([]))?;
    over.same("/unplaced", json!([]))?;
    preview.same("/past", json!(false))
}

/// With `next_work_day`, a day off is planned as the next work day; without
/// it, the day off stays and nothing fits.
fn autoplan_next_work_day(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let off = today() + chrono::Days::new(2);
    work_days(&ws, Some(off))?;
    let task = ws.create(
        "/tasks",
        json!({ "title": "Call the bank", "duration_minutes": 30 }),
    )?;
    let day = off.to_string();
    let ask = |next: bool| {
        ws.post(
            "/tasks/autoplan",
            json!({ "from": day, "preview": true, "next_work_day": next }),
        )
    };
    let stays = ask(false)?;
    env.expect(&stays, "tasks_autoplan_preview")?;
    stays.same("/from", json!(day))?;
    stays.same("/unplaced/0/reason", json!("no_work_days"))?;
    let moved = ask(true)?;
    env.expect(&moved, "tasks_autoplan_preview")?;
    let next = (off + chrono::Days::new(1)).to_string();
    moved.same("/from", json!(next))?;
    moved.same("/to", json!(next))?;
    moved.same("/placements/0/id", json!(task))
}

/// A task whose time has passed is left out of a plan, unless it is named
/// in `task_ids` with `replan` ("Replan").
fn autoplan_replan(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    work_days(&ws, None)?;
    let missed = ws.create(
        "/tasks",
        json!({ "title": "Call the bank", "duration_minutes": 30,
                "scheduled_at": format!("{}T09:00:00Z", today() - chrono::Days::new(3)) }),
    )?;
    let day = (today() + chrono::Days::new(2)).to_string();
    let ask = |replan: bool| {
        ws.post(
            "/tasks/autoplan",
            json!({ "from": day, "to": day, "preview": true, "task_ids": [missed], "replan": replan }),
        )
    };
    let plain = ask(false)?;
    env.expect(&plain, "tasks_autoplan_preview")?;
    plain.same("/placements", json!([]))?;
    let again = ask(true)?;
    env.expect(&again, "tasks_autoplan_preview")?;
    again.same("/placements/0/id", json!(missed))?;

    // Over seven days whose first two are full, a task past due lands on
    // the third; one due on the second day is never placed after it.
    let first = today() + chrono::Days::new(2);
    let third = first + chrono::Days::new(2);
    ws.create(
        "/calendar_events",
        json!({ "title": "Conference", "starts_at": format!("{first}T00:00:00Z"),
            "ends_at": format!("{third}T00:00:00Z") }),
    )?;
    let late_due = (today() - chrono::Days::new(3)).to_string();
    let late = ws.create(
        "/tasks",
        json!({ "title": "Renew the insurance", "duration_minutes": 60, "due_on": late_due }),
    )?;
    let soon = ws.create(
        "/tasks",
        json!({ "title": "Book the venue", "duration_minutes": 30,
            "due_on": (first + chrono::Days::new(1)).to_string() }),
    )?;
    let week = |extra: Value| {
        let mut body = json!({ "from": first.to_string(),
            "to": (first + chrono::Days::new(6)).to_string(), "task_ids": [late, soon], "replan": true });
        body.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        ws.post("/tasks/autoplan", body)
    };
    let preview = week(json!({ "preview": true }))?;
    preview.same("/placements/0/id", json!(late))?;
    preview.same("/unplaced/0/id", json!(soon))?;
    preview.same("/unplaced/0/reason", json!("due_date"))?;
    let at = preview.at("/placements/0/scheduled_at").clone();
    let start = time_of(&at).ok_or("the late task has no time")?;
    if start.date_naive() != third {
        return Err(format!("the late task lands at {start}, not on {third}"));
    }

    // Its time is taken before the plan is applied: the server plans it
    // again, still on a free day, and keeps its due date.
    ws.create(
        "/calendar_events",
        json!({ "title": "Dentist", "starts_at": at,
            "ends_at": (start + chrono::TimeDelta::minutes(60)).to_rfc3339() }),
    )?;
    let applied = week(json!({ "placements": [{ "id": late, "scheduled_at": at }] }))?;
    applied.same("/planned", json!(1))?;
    applied.same("/moved", json!(1))?;
    let saved = ws.get(&format!("/tasks/{late}"))?;
    saved.same("/due_on", json!(late_due))?;
    let moved = time_of(saved.at("/scheduled_at")).ok_or("the late task was not saved")?;
    if moved == start || moved.date_naive() < third {
        return Err(format!("saved at {moved}, previewed at {start}"));
    }
    Ok(())
}

/// Applying with the preview's placements saves them at the previewed
/// times even when a fresh plan would shift them; one whose time was taken
/// meanwhile is planned again and counted in `moved`.
fn autoplan_apply_times(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    work_days(&ws, None)?;
    let first = ws.create(
        "/tasks",
        json!({ "title": "Call the bank", "duration_minutes": 30, "priority": 3 }),
    )?;
    let second = ws.create(
        "/tasks",
        json!({ "title": "Book the dentist", "duration_minutes": 30, "priority": 2 }),
    )?;
    let day = (today() + chrono::Days::new(2)).to_string();
    let preview = ws.post(
        "/tasks/autoplan",
        json!({ "from": day, "to": day, "preview": true }),
    )?;
    if preview.pluck("/placements", "id") != vec![json!(first), json!(second)] {
        return Err(format!("placements: {}", preview.at("/placements")));
    }
    let taken = preview.at("/placements/0/scheduled_at").clone();
    let start = time_of(&taken).ok_or("first placement has no time")?;
    ws.create(
        "/calendar_events",
        json!({ "title": "Standup", "starts_at": taken,
            "ends_at": (start + chrono::TimeDelta::minutes(30)).to_rfc3339() }),
    )?;
    let sent: Vec<Value> = [0, 1]
        .iter()
        .map(|i| {
            json!({ "id": preview.at(&format!("/placements/{i}/id")),
                "scheduled_at": preview.at(&format!("/placements/{i}/scheduled_at")) })
        })
        .collect();
    let applied = ws.post(
        "/tasks/autoplan",
        json!({ "from": day, "to": day, "placements": sent }),
    )?;
    env.expect(&applied, "tasks_autoplan")?;
    applied.same("/planned", json!(2))?;
    applied.same("/moved", json!(1))?;
    let kept = ws.get(&format!("/tasks/{second}"))?;
    if time_of(kept.at("/scheduled_at")) != time_of(preview.at("/placements/1/scheduled_at")) {
        return Err(format!(
            "saved at {}, previewed at {}",
            kept.at("/scheduled_at"),
            preview.at("/placements/1/scheduled_at")
        ));
    }
    let moved = time_of(ws.get(&format!("/tasks/{first}"))?.at("/scheduled_at"));
    if moved.is_none() || moved == Some(start) {
        return Err(format!("first task saved at {moved:?}, its time was taken"));
    }
    Ok(())
}

/// Only work days are planned, a task due before the first work day is
/// left out with `due_date`, and `task_ids` narrows the tasks considered.
fn autoplan_limits(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let off = today() + chrono::Days::new(2);
    let on = off + chrono::Days::new(1);
    work_days(&ws, Some(off))?;
    let undated = ws.create(
        "/tasks",
        json!({ "title": "Call the bank", "duration_minutes": 30 }),
    )?;
    let due = ws.create(
        "/tasks",
        json!({ "title": "Pay the rent", "duration_minutes": 30, "due_on": off.to_string() }),
    )?;
    ws.create(
        "/tasks",
        json!({ "title": "Not asked for", "duration_minutes": 30 }),
    )?;
    let preview = ws.post(
        "/tasks/autoplan",
        json!({ "from": off.to_string(), "to": on.to_string(), "preview": true,
            "task_ids": [undated, due] }),
    )?;
    if preview.pluck("/placements", "id") != vec![json!(undated)] {
        return Err(format!("placements: {}", preview.at("/placements")));
    }
    let placed = time_of(preview.at("/placements/0/scheduled_at")).ok_or("no time")?;
    if placed.date_naive() != on {
        return Err(format!("placed on {placed}, the first work day is {on}"));
    }
    preview.same("/unplaced/0/id", json!(due))?;
    preview.same("/unplaced/0/reason", json!("due_date"))?;

    let closed = ws.post(
        "/tasks/autoplan",
        json!({ "from": off.to_string(), "to": off.to_string(), "preview": true,
            "task_ids": [undated] }),
    )?;
    closed.same("/past", json!(false))?;
    closed.same("/placements", json!([]))?;
    closed.same("/unplaced/0/reason", json!("no_work_days"))
}

/// Both fields round-trip; a blocker must not wait for the task it blocks,
/// an id of no task here is dropped, and deleting a blocker frees the task.
fn snooze_blocked(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let first = ws.create("/tasks", json!({ "title": "Book the venue" }))?;
    let wake = format!("{}T09:00:00Z", today() + chrono::Days::new(3));
    let resp = ws.post(
        "/tasks",
        json!({ "title": "Send invitations", "snoozed_until": wake,
            "blocked_by": [first, "00000000-0000-0000-0000-000000000000"] }),
    )?;
    env.expect(&resp, "tasks_create")?;
    let second = resp.at("/id").as_str().unwrap_or_default().to_string();
    resp.same("/blocked_by", json!([first]))?;
    resp.same(
        "/snoozed_until",
        json!(format!("{}T09:00:00.000Z", today() + chrono::Days::new(3))),
    )?;
    ws.patch(
        &format!("/tasks/{first}"),
        json!({ "blocked_by": [second] }),
    )?
    .refused(422, "Blocked by can't name a task that waits for this one")?;
    ws.patch(&format!("/tasks/{first}"), json!({ "blocked_by": [first] }))?
        .refused(422, "A task can't be blocked by itself")?;
    ws.patch(
        &format!("/tasks/{second}"),
        json!({ "blocked_by": ["soon"] }),
    )?
    .refused(422, "Blocked by must list task ids")?;
    let woken = ws.patch(&format!("/tasks/{second}"), json!({ "snoozed_until": "" }))?;
    woken.same("/snoozed_until", Value::Null)?;
    ws.delete(&format!("/tasks/{first}"))?.status(204)?;
    ws.get(&format!("/tasks/{second}"))?
        .same("/blocked_by", json!([]))
}

/// Completing a task that waits for an open one is refused until `anyway`;
/// once the blocker is done it completes as usual.
fn complete_blocked(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let first = ws.create("/tasks", json!({ "title": "Book the venue" }))?;
    let second = ws.create(
        "/tasks",
        json!({ "title": "Send invitations", "blocked_by": [first] }),
    )?;
    let third = ws.create(
        "/tasks",
        json!({ "title": "Order flowers", "blocked_by": [first] }),
    )?;
    ws.post(&format!("/tasks/{second}/complete"), json!({}))?
        .refused(422, "Blocked by Book the venue; pass anyway to complete it")?;
    ws.get(&format!("/tasks/{second}"))?
        .same("/status", json!("inbox"))?;
    let done = ws.post(
        &format!("/tasks/{second}/complete"),
        json!({ "anyway": true }),
    )?;
    env.expect(&done, "tasks_complete")?;
    done.same("/status", json!("done"))?;
    ws.post(&format!("/tasks/{first}/complete"), json!({}))?
        .ok()?;
    ws.post(&format!("/tasks/{third}/complete"), json!({}))?
        .same("/status", json!("done"))
}

/// Autoplan leaves out tasks waiting for an open task and tasks snoozed past
/// the range, and places a task that wakes inside it no earlier than then.
fn autoplan_skips(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    work_days(&ws, None)?;
    let day = today() + chrono::Days::new(2);
    let blocker = ws.create(
        "/tasks",
        json!({ "title": "Book the venue", "duration_minutes": 30, "priority": 3 }),
    )?;
    let blocked = ws.create(
        "/tasks",
        json!({ "title": "Send invitations", "duration_minutes": 30, "blocked_by": [blocker] }),
    )?;
    let asleep = ws.create(
        "/tasks",
        json!({ "title": "Renew the lease", "duration_minutes": 30,
            "snoozed_until": format!("{}T00:00:00Z", day + chrono::Days::new(5)) }),
    )?;
    let range = json!({ "from": day.to_string(), "to": day.to_string(), "preview": true });
    let preview = ws.post("/tasks/autoplan", range.clone())?;
    env.expect(&preview, "tasks_autoplan_preview")?;
    let listed: Vec<Value> = preview
        .pluck("/placements", "id")
        .into_iter()
        .chain(preview.pluck("/unplaced", "id"))
        .collect();
    if listed != vec![json!(blocker)] {
        return Err(format!(
            "planned other than {blocker}, not {blocked} or {asleep}: {}",
            preview.body
        ));
    }
    let first_slot = time_of(preview.at("/placements/0/scheduled_at"));
    // Waking later on the day, after the first free slot: placed after it.
    let wake = first_slot
        .map(|at| at + chrono::TimeDelta::hours(2))
        .ok_or("no first slot")?;
    ws.patch(
        &format!("/tasks/{asleep}"),
        json!({ "snoozed_until": wake.to_rfc3339() }),
    )?
    .ok()?;
    let again = ws.post("/tasks/autoplan", range)?;
    let placed = again
        .at("/placements")
        .as_array()
        .and_then(|list| list.iter().find(|p| p["id"] == json!(asleep)))
        .ok_or_else(|| format!("not placed: {}", again.body))?;
    match time_of(&placed["scheduled_at"]) {
        Some(at) if at >= wake => Ok(()),
        _ => Err(format!("placed before it wakes: {placed}")),
    }
}

/// The placement of `id` in an autoplan answer.
fn placed_at(resp: &Resp, id: &str) -> Option<chrono::DateTime<chrono::FixedOffset>> {
    let list = resp.at("/placements").as_array()?;
    time_of(&list.iter().find(|p| p["id"] == json!(id))?["scheduled_at"])
}

/// A task whose open blocker already has a time is planned after the
/// blocker ends.
fn autoplan_after_blocker(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    work_days(&ws, None)?;
    let day = today() + chrono::Days::new(2);
    let blocker = ws.create(
        "/tasks",
        json!({ "title": "Book the venue", "duration_minutes": 30 }),
    )?;
    let blocked = ws.create(
        "/tasks",
        json!({ "title": "Send invitations", "duration_minutes": 30, "blocked_by": [blocker] }),
    )?;
    let range = json!({ "from": day.to_string(), "to": day.to_string(), "preview": true });
    let first = ws.post("/tasks/autoplan", range.clone())?;
    let start = placed_at(&first, &blocker).ok_or_else(|| format!("{}", first.body))?;
    let booked = start + chrono::TimeDelta::hours(2);
    ws.patch(
        &format!("/tasks/{blocker}"),
        json!({ "scheduled_at": booked.to_rfc3339() }),
    )?
    .ok()?;
    let preview = ws.post("/tasks/autoplan", range)?;
    env.expect(&preview, "tasks_autoplan_preview")?;
    match placed_at(&preview, &blocked) {
        Some(at) if at >= booked + chrono::TimeDelta::minutes(30) => Ok(()),
        _ => Err(format!("not placed after its blocker: {}", preview.body)),
    }
}

/// A task that blocks one that already has a time is planned to end before
/// that time, and left out with `blocks` when there is no room for that.
fn autoplan_blocker_first(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    work_days(&ws, None)?;
    let day = today() + chrono::Days::new(2);
    let blocker = ws.create(
        "/tasks",
        json!({ "title": "Book the venue", "duration_minutes": 30 }),
    )?;
    let range = json!({ "from": day.to_string(), "to": day.to_string(), "preview": true });
    let first = ws.post("/tasks/autoplan", range.clone())?;
    let start = placed_at(&first, &blocker).ok_or_else(|| format!("{}", first.body))?;
    // The task it blocks takes the day's first slot.
    let blocked = ws.create(
        "/tasks",
        json!({ "title": "Send invitations", "duration_minutes": 30,
            "scheduled_at": start.to_rfc3339(), "blocked_by": [blocker] }),
    )?;
    let squeezed = ws.post("/tasks/autoplan", range.clone())?;
    env.expect(&squeezed, "tasks_autoplan_preview")?;
    squeezed.same("/placements", json!([]))?;
    squeezed.same("/unplaced/0/id", json!(blocker))?;
    squeezed.same("/unplaced/0/reason", json!("blocks"))?;

    let later = start + chrono::TimeDelta::hours(3);
    ws.patch(
        &format!("/tasks/{blocked}"),
        json!({ "scheduled_at": later.to_rfc3339() }),
    )?
    .ok()?;
    let room = ws.post("/tasks/autoplan", range)?;
    match placed_at(&room, &blocker) {
        Some(at) if at + chrono::TimeDelta::minutes(30) <= later => Ok(()),
        _ => Err(format!("not placed before its task: {}", room.body)),
    }
}

/// A task without a duration is planned for as long as similar done tasks
/// took: here the time from each one's start to done.
fn autoplan_estimates(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    work_days(&ws, None)?;
    let started = (chrono::Utc::now() - chrono::TimeDelta::minutes(40)).to_rfc3339();
    for title in ["Weekly review", "weekly reviews"] {
        let id = ws.create("/tasks", json!({ "title": title, "scheduled_at": started }))?;
        ws.post(&format!("/tasks/{id}/complete"), json!({}))?.ok()?;
    }
    let open = ws.create("/tasks", json!({ "title": "Do the weekly review" }))?;
    let other = ws.create("/tasks", json!({ "title": "Plant tomatoes" }))?;
    let day = (today() + chrono::Days::new(2)).to_string();
    let preview = ws.post(
        "/tasks/autoplan",
        json!({ "from": day, "to": day, "preview": true }),
    )?;
    let minutes = |id: &str| {
        preview
            .at("/placements")
            .as_array()
            .and_then(|list| list.iter().find(|p| p["id"] == json!(id)))
            .map(|p| p["duration_minutes"].clone())
    };
    if minutes(&open) != Some(json!(40)) || minutes(&other) != Some(json!(30)) {
        return Err(format!("lengths: {}", preview.at("/placements")));
    }
    // Both lengths were filled in, and each says from what.
    let given = |id: &str| {
        preview
            .at("/placements")
            .as_array()
            .and_then(|list| list.iter().find(|p| p["id"] == json!(id)))
            .map(|p| (p["given_minutes"].clone(), p["given_from"].clone()))
    };
    if given(&open) != Some((json!(40), json!({ "kind": "similar", "count": 2 })))
        || given(&other) != Some((json!(30), json!({ "kind": "default", "count": null })))
    {
        return Err(format!("sources: {}", preview.at("/placements")));
    }
    Ok(())
}

/// With `realistic`, a length the person set is scaled by how long their
/// tasks really took against the lengths they set; without it, it is kept.
/// Saving writes `duration_minutes` and leaves `estimated_minutes`.
fn autoplan_realistic(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    work_days(&ws, None)?;
    // Ten done tasks set at 30 minutes that each took an hour.
    for n in 0..10 {
        let id = ws.create(
            "/tasks",
            json!({ "title": format!("Errand {n} {}", ["bank", "post", "shop", "vet", "tip"][n % 5]), "duration_minutes": 30 }),
        )?;
        ws.patch(&format!("/tasks/{id}"), json!({ "actual_minutes": 60 }))?
            .ok()?;
        ws.post(&format!("/tasks/{id}/complete"), json!({}))?.ok()?;
    }
    let open = ws.create(
        "/tasks",
        json!({ "title": "Book the venue", "duration_minutes": 45 }),
    )?;
    let day = (today() + chrono::Days::new(2)).to_string();
    let ask = |realistic: bool, preview: bool| {
        ws.post(
            "/tasks/autoplan",
            json!({ "from": day, "to": day, "task_ids": [open], "preview": preview, "realistic": realistic }),
        )
    };
    let plain = ask(false, true)?;
    env.expect(&plain, "tasks_autoplan_preview")?;
    plain.same("/realistic", json!(1))?;
    plain.same("/placements/0/duration_minutes", json!(45))?;
    plain.same("/placements/0/given_minutes", Value::Null)?;
    let real = ask(true, true)?;
    real.same("/placements/0/duration_minutes", json!(90))?;
    real.same("/placements/0/given_minutes", json!(90))?;
    real.same(
        "/placements/0/given_from",
        json!({ "kind": "all", "count": 10 }),
    )?;
    let saved = ask(true, false)?;
    saved.same("/planned", json!(1))?;
    let task = ws.get(&format!("/tasks/{open}"))?;
    task.same("/duration_minutes", json!(90))?;
    task.same("/estimated_minutes", json!(45))
}

fn time_of(value: &Value) -> Option<chrono::DateTime<chrono::FixedOffset>> {
    chrono::DateTime::parse_from_rfc3339(value.as_str()?).ok()
}

fn show_destroy(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = plant(&ws)?;
    let child = ws.create("/tasks", json!({ "title": "Buy stakes", "parent_id": id }))?;
    let resp = ws.get(&format!("/tasks/{id}"))?;
    env.expect(&resp, "tasks_show")?;
    resp.same("/location", json!("Allotment"))?;
    resp.same("/subtasks/0/id", json!(child))?;
    let only = |id: &str, made: Value| {
        ws.call(
            "DELETE",
            &format!("/tasks/{id}"),
            Body::Json(&json!({ "only_subtasks": made })),
        )
    };
    let alone = |id: &str| only(id, json!([]));
    let since = "This was edited after the change, so undo would lose that edit.";
    alone(&id)?.refused(409, since)?;
    ws.post(&format!("/tasks/{child}/complete"), json!({}))?
        .ok()?;
    alone(&id)?.refused(409, since)?;
    alone(&child)?.status(204)?;
    let add = super::ai::add_subtask(&ws);
    meanwhile(env, "tasks", &id, &add, || alone(&id))?.refused(409, since)?;
    let child = aquamarine_contract::id_of(ws.get(&format!("/tasks/{id}"))?.at("/subtasks/0"))?;
    // With a list, one that isn't in it keeps the whole tree, whatever its depth.
    let other = ws.create("/tasks", json!({ "title": "Buy string", "parent_id": id }))?;
    only(&id, json!([child]))?.refused(409, since)?;
    // A subtask goes or stays with a task that is in its list.
    only(&child, json!([id, child, other]))?.refused(409, since)?;
    only(&id, json!(child))?.status(400)?;
    only(&id, Value::Null)?.status(400)?;
    let nested = ws.create("/tasks", json!({ "title": "Which colour?" }))?;
    env.exec(
        sqlx::query("UPDATE tasks SET parent_id = $1::uuid WHERE id = $2::uuid")
            .bind(&other)
            .bind(&nested),
    )?;
    only(&id, json!([child, other]))?.refused(409, since)?;
    let left = ws.get(&format!("/tasks/{id}"))?.pluck("/subtasks", "id");
    if left.len() != 2 {
        return Err(format!("subtasks after the refusals: {left:?}"));
    }
    only(&other, json!([nested, "local-1"]))?.status(204)?;
    ws.get(&format!("/tasks/{nested}"))?
        .refused(404, "not found")?;
    // Subtasks go with their task.
    let deleted = ws.delete(&format!("/tasks/{id}"))?;
    env.expect(&deleted, "tasks_destroy")?;
    ws.get(&format!("/tasks/{id}"))?.refused(404, "not found")?;
    ws.get(&format!("/tasks/{child}"))?
        .refused(404, "not found")
}

/// An extension's own token marks the tasks it makes and deletes only those.
fn extension_destroy(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let account = ws.account();
    let scopes = ["read:tasks", "write:tasks"];
    let people = super::calendar::extension_session(&ws, "people", &scopes)?;
    let recipes = super::calendar::extension_session(&ws, "recipes", &scopes)?;
    let call = |token: &String, method: &str, path: &str, body: Value| {
        env.call(method, path, Some(token), Some(&account), Body::Json(&body))
    };
    let made = call(
        &people,
        "POST",
        "/tasks",
        json!({ "title": "Cancel or keep Netflix?" }),
    )?;
    made.status(201)?;
    made.same("/extension_id", json!("people"))?;
    let own = aquamarine_contract::id_of(&made.body)?;
    let mine = plant(&ws)?;
    ws.get(&format!("/tasks/{mine}"))?
        .same("/extension_id", json!(null))?;

    call(&recipes, "DELETE", &format!("/tasks/{own}"), json!({}))?.refused(404, "not found")?;
    call(&people, "DELETE", &format!("/tasks/{mine}"), json!({}))?.refused(404, "not found")?;
    ws.get(&format!("/tasks/{mine}"))?.status(200)?;
    call(&people, "DELETE", &format!("/tasks/{own}"), json!({}))?.status(204)?;
    ws.get(&format!("/tasks/{own}"))?.refused(404, "not found")
}

fn index(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    plant(&ws)?;
    ws.create("/tasks", json!({ "title": "Call the bank" }))?;
    let resp = ws.get("/tasks")?;
    env.expect(&resp, "tasks_index")?;
    let mut titles = resp.pluck("", "title");
    titles.sort_by_key(|v| v.to_string());
    if titles != vec![json!("Call the bank"), json!("Plant tomatoes")] {
        return Err(format!("tasks: {titles:?}"));
    }
    let titles = |path: &str| ws.get(path).map(|r| r.pluck("", "title"));
    if titles("/tasks?status=inbox")? != vec![json!("Call the bank")] {
        return Err(format!("inbox: {:?}", titles("/tasks?status=inbox")?));
    }
    let on_day = format!("/tasks?date={}", today());
    if titles(&on_day)? != vec![json!("Plant tomatoes")] {
        return Err(format!("scheduled today: {:?}", titles(&on_day)?));
    }
    let tomorrow = format!("/tasks?date={}", today() + chrono::Days::new(1));
    if !titles(&tomorrow)?.is_empty() {
        return Err(format!("scheduled tomorrow: {:?}", titles(&tomorrow)?));
    }
    Ok(())
}

fn index_reference(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    // Refs are checked for their form only, so no record is needed.
    let reference = "people/7f73f511-80dc-46ee-b740-81f42efa8db7";
    ws.create(
        "/tasks",
        json!({ "title": "Call Lee", "record_refs": [reference] }),
    )?;
    ws.create("/tasks", json!({ "title": "Call the bank" }))?;
    let encoded = reference.replace('/', "%2F");
    let resp = ws.get(&format!("/tasks?reference={encoded}"))?;
    env.expect(&resp, "tasks_index_reference")?;
    if resp.pluck("", "title") != vec![json!("Call Lee")] {
        return Err(format!("tasks: {:?}", resp.pluck("", "title")));
    }
    resp.same("/0/record_refs", json!([reference]))
}

fn other_workspace(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let other = env.workspace()?;
    let theirs = other.create("/tasks", json!({ "title": "Theirs" }))?;
    ws.get(&format!("/tasks/{theirs}"))?
        .refused(404, "not found")?;
    ws.patch(&format!("/tasks/{theirs}"), json!({ "title": "Hijacked" }))?
        .refused(404, "not found")?;
    other
        .get(&format!("/tasks/{theirs}"))?
        .same("/title", json!("Theirs"))?;
    let project = other.create("/projects", json!({ "name": "Their project" }))?;
    ws.post(
        "/tasks",
        json!({ "title": "Sneaky", "project_id": project }),
    )?
    .refused(404, "not found")?;
    ws.get("/tasks")?.same("", json!([]))
}

/// Every write leaves one row per record in the log `GET /changes` reads.
fn change_feed(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let made = ws.made(
        "POST",
        "/tasks",
        json!({ "title": "Prune", "tags": ["garden"] }),
    )?;
    let id = aquamarine_contract::id_of(&made)?;
    ws.patch(&format!("/tasks/{id}"), json!({ "title": "Prune roses" }))?
        .status(200)?;
    ws.delete(&format!("/tasks/{id}"))?.status(204)?;
    let rows = |record_type: &str, action: &str| {
        ws.env.exec(
            sqlx::query(
                "SELECT 1 FROM changes WHERE account_id = $1 AND record_type = $2 AND action = $3",
            )
            .bind(ws.account_id)
            .bind(record_type.to_string())
            .bind(action.to_string()),
        )
    };
    let logged = [
        ("Task", "created", rows("Task", "created")?),
        ("Task", "updated", rows("Task", "updated")?),
        ("Task", "deleted", rows("Task", "deleted")?),
        ("Tag", "created", rows("Tag", "created")?),
    ];
    if logged.iter().any(|(_, _, n)| *n != 1) {
        return Err(format!("changes logged: {logged:?}"));
    }
    Ok(())
}

fn capture(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let resp = ws.post(
        "/captures",
        json!({ "text": "Email Sam tomorrow 3pm #work", "source": "api" }),
    )?;
    env.expect(&resp, "captures_create")?;
    resp.same("/tasks/0/title", json!("Email Sam"))?;
    let tomorrow = today() + chrono::Days::new(1);
    resp.same(
        "/tasks/0/scheduled_at",
        json!(format!("{tomorrow}T15:00:00.000Z")),
    )
}

/// A paste makes one task per bullet. Its heading tags them, or puts them
/// in the project it names. Blank text is a missing parameter.
fn capture_bullets(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let resp = ws.post(
        "/captures",
        json!({ "text": "Shopping\n- milk\n- eggs 10m\n* bread #home", "source": "android" }),
    )?;
    resp.status(201)?;
    if resp.pluck("/tasks", "title") != vec![json!("milk"), json!("eggs"), json!("bread")] {
        return Err(format!("titles: {:?}", resp.pluck("/tasks", "title")));
    }
    resp.same("/tasks/1/duration_minutes", json!(10))?;
    resp.same("/tasks/0/tags", json!(["shopping"]))?;
    let mut bread: Vec<String> =
        serde_json::from_value(resp.at("/tasks/2/tags").clone()).map_err(|e| e.to_string())?;
    bread.sort();
    if bread != ["home", "shopping"] {
        return Err(format!("bread tags: {bread:?}"));
    }

    let garden = ws.create("/projects", json!({ "name": "Garden" }))?;
    let resp = ws.post(
        "/captures",
        json!({ "text": "## garden:\n- weed the beds" }),
    )?;
    resp.status(201)?;
    resp.same("/tasks/0/project_id", json!(garden))?;
    resp.same("/tasks/0/tags", json!([]))?;
    ws.post("/captures", json!({ "text": "  " }))?.status(400)
}

/// One member renames a task while another ticks it: the tick stays.
fn renamed_meanwhile(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ws.create("/tasks", json!({ "title": "Sow" }))?;
    let path = format!("/tasks/{id}");
    meanwhile(
        env,
        "tasks",
        &id,
        "UPDATE tasks SET status = 'done', completed_at = now() WHERE id = $1",
        || ws.patch(&path, json!({ "title": "Sow beans" })),
    )?
    .ok()?;
    let task = ws.get(&path)?;
    task.same("/title", json!("Sow beans"))?;
    task.same("/status", json!("done"))
}

/// One member ticks a task while another renames it and moves its date:
/// the tick keeps the new title and date.
fn ticked_meanwhile(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ws.create("/tasks", json!({ "title": "Water" }))?;
    let path = format!("/tasks/{id}");
    let due = today().to_string();
    meanwhile(
        env,
        "tasks",
        &id,
        &format!("UPDATE tasks SET title = 'Water the beans', due_on = '{due}' WHERE id = $1"),
        || ws.post(&format!("{path}/complete"), json!({})),
    )?
    .ok()?;
    let task = ws.get(&path)?;
    task.same("/title", json!("Water the beans"))?;
    task.same("/due_on", json!(due))?;
    task.same("/status", json!("done"))
}

/// One member writes a task's notes while another reorders the list.
fn reordered_meanwhile(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let first = ws.create("/tasks", json!({ "title": "Sow" }))?;
    let id = ws.create("/tasks", json!({ "title": "Water" }))?;
    meanwhile(
        env,
        "tasks",
        &id,
        "UPDATE tasks SET notes = 'At dusk' WHERE id = $1",
        || {
            ws.post(
                "/tasks/reorder",
                json!({ "ids": [first, id], "board_column": 1 }),
            )
        },
    )?
    .status(204)?;
    let task = ws.get(&format!("/tasks/{id}"))?;
    task.same("/notes", json!("At dusk"))?;
    task.same("/position", json!(1))?;
    task.same("/board_column", json!(1))
}

/// A plan being saved keeps the notes written meanwhile, and leaves out a
/// task closed meanwhile.
fn autoplanned_meanwhile(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    work_days(&ws, None)?;
    // Two days ahead in any zone, so the whole work day is free.
    let day = (today() + chrono::Days::new(2)).to_string();
    let plan = |change: &str| {
        let id = ws.create(
            "/tasks",
            json!({ "title": "Call the bank", "duration_minutes": 30 }),
        )?;
        let planned = meanwhile(env, "tasks", &id, change, || {
            ws.post(
                "/tasks/autoplan",
                json!({ "from": day, "to": day, "task_ids": [id] }),
            )
        })?;
        planned.status(200)?;
        Ok::<_, String>((planned, ws.get(&format!("/tasks/{id}"))?))
    };
    let (planned, task) = plan("UPDATE tasks SET notes = 'Ask for Ada' WHERE id = $1")?;
    planned.same("/planned", json!(1))?;
    task.same("/notes", json!("Ask for Ada"))?;
    task.same("/status", json!("planned"))?;

    let (planned, task) =
        plan("UPDATE tasks SET status = 'done', completed_at = now() WHERE id = $1")?;
    planned.same("/planned", json!(0))?;
    task.same("/status", json!("done"))?;
    task.same("/scheduled_at", Value::Null)
}

fn parse(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let resp = ws.post(
        "/parse",
        json!({ "text": "Run 5k every monday 7am 30m !2 #health" }),
    )?;
    env.expect(&resp, "parses_create")?;
    resp.same("/recurrence", json!("weekly"))?;
    resp.same("/duration_minutes", json!(30))?;
    resp.same("/tags", json!(["health"]))?;
    resp.same("/readings/0/kind", json!("task"))?;
    // The readings rank what else a line could be for.
    ws.post(
        "/parse",
        json!({ "text": "every friday 4pm summarise my week" }),
    )?
    .same(
        "/readings/0",
        json!({
            "score": 80,
            "kind": "workflow",
            "start": { "kind": "schedule", "days": "FR", "run_at": "16:00" },
            "instructions": "summarise my week"
        }),
    )?;
    // Parsing makes no task.
    ws.get("/tasks")?.same("", json!([]))
}

/// Ids in order, below any that the server makes.
pub(super) fn low_ids<const N: usize>() -> [String; N] {
    std::array::from_fn(|i| format!("{i:08x}{}", &uuid::Uuid::new_v4().to_string()[8..]))
}

/// The task that completing `id` made.
fn next_of(env: &Env, id: &str) -> Result<String, String> {
    env.scalar(
        sqlx::query_scalar("SELECT id::text FROM tasks WHERE spawned_from_id = $1::text::uuid")
            .bind(id.to_string()),
    )
}

fn renamed(env: &Env, from: &str, to: &str) -> Outcome {
    env.exec(
        sqlx::query("UPDATE tasks SET id = $2::text::uuid WHERE id = $1::text::uuid")
            .bind(from.to_string())
            .bind(to.to_string()),
    )?;
    Ok(())
}

fn both(answers: (Resp, Resp)) -> Outcome {
    answers.0.ok()?;
    answers.1.ok()
}

/// A repeating task with `subtasks`, in that order.
fn repeating(ws: &Workspace, subtasks: &[&String]) -> Result<String, String> {
    let task = ws.create(
        "/tasks",
        json!({ "title": "Water", "recurrence": "daily", "due_on": today().to_string() }),
    )?;
    for (position, id) in subtasks.iter().enumerate() {
        ws.create(
            "/tasks",
            json!({ "id": id, "title": "Fill the can", "parent_id": task, "position": position }),
        )?;
    }
    Ok(task)
}

/// Both delete the next occurrence, which a task with a lower id waits for.
fn undo_against_delete(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let [waiting, next, subtask, first] = low_ids();
    let done = repeating(&ws, &[&first])?;
    ws.post(&format!("/tasks/{done}/complete"), json!({}))?
        .ok()?;
    let made = next_of(env, &done)?;
    renamed(env, &next_of(env, &first)?, &subtask)?;
    renamed(env, &made, &next)?;
    env.exec(
        sqlx::query("UPDATE tasks SET parent_id = $1::text::uuid WHERE id = $2::text::uuid")
            .bind(next.clone())
            .bind(subtask.clone()),
    )?;
    ws.create(
        "/tasks",
        json!({ "id": waiting, "title": "Repot", "blocked_by": [next] }),
    )?;
    let (undone, deleted) = crossed(
        env,
        &subtask,
        || ws.post(&format!("/tasks/{done}/reopen"), json!({})),
        || ws.delete(&format!("/tasks/{next}")),
    )?;
    undone.ok()?;
    // The undo was first, and took the occurrence.
    if ![204, 404].contains(&deleted.status) {
        return Err(format!("the delete answered {}", deleted.status));
    }
    ws.get(&format!("/tasks/{next}"))?.status(404)?;
    ws.get(&format!("/tasks/{waiting}"))?
        .same("/blocked_by", json!([]))
}

/// Deleting a task also writes to the copies that completing it made.
fn delete_both(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let [low, high, one, two] = low_ids();
    let done = repeating(&ws, &[&one, &two])?;
    ws.post(&format!("/tasks/{done}/complete"), json!({}))?
        .ok()?;
    let next = next_of(env, &done)?;
    renamed(env, &next_of(env, &one)?, &high)?;
    renamed(env, &next_of(env, &two)?, &low)?;
    both(crossed(
        env,
        &high,
        || ws.delete(&format!("/tasks/{done}")),
        || ws.delete(&format!("/tasks/{next}")),
    )?)
}

/// A subtask is added while its parent waits to be merged or deleted, and a
/// reorder locks it before that does.
fn added_while_it_goes(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let (_, run) = super::ai::conversation(&ws)?;
    for merges in [true, false] {
        let [added, other, parent] = low_ids();
        ws.create("/tasks", json!({ "id": parent, "title": "Book venue" }))?;
        let waits_for = if merges { vec![] } else { vec![&parent] };
        ws.create(
            "/tasks",
            json!({ "id": other, "title": "Book the venue", "blocked_by": waits_for }),
        )?;
        let merge = json!({ "id": other, "from": parent });
        let merge = super::ai::proposed(&ws, run, "tasks_merge", merge)?;
        let (gone, reordered) = crossed(
            env,
            &other,
            || {
                if merges {
                    ws.post(&format!("/ai/actions/{merge}/apply"), json!({}))
                } else {
                    ws.delete(&format!("/tasks/{parent}"))
                }
            },
            || {
                let subtask = json!({ "id": added, "title": "Call", "parent_id": parent });
                ws.create("/tasks", subtask)?;
                ws.post("/tasks/reorder", json!({ "ids": [other, added] }))
            },
        )?;
        both((gone, reordered)).map_err(|e| format!("merges {merges}: {e}"))?;
        let left = ws.get(&format!("/tasks/{added}"))?;
        if merges {
            left.same("/parent_id", json!(other))?;
        } else {
            left.status(404)?;
        }
    }
    Ok(())
}

/// A project, member or note goes, and its tasks are not in id order in the
/// table.
fn bulk_edits(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    for field in ["project_id", "assignee_id", "page_id"] {
        let (id, path) = match field {
            "project_id" => {
                let id = ws.create("/projects", json!({ "name": "Garden" }))?;
                (id.clone(), format!("/projects/{id}"))
            }
            "assignee_id" => {
                let (_, lee, ..) = env.identity("lee", Some("Lee"))?;
                let lee = lee.ok_or("no user")?;
                let member = env.member(ws.account_id, lee, 0)?;
                (lee.to_string(), format!("/settings/members/{member}"))
            }
            _ => {
                let id = ws.create("/pages", json!({ "title": "Garden" }))?;
                (id.clone(), format!("/pages/{id}"))
            }
        };
        let [low, middle, high] = low_ids();
        for task in [&high, &middle, &low] {
            ws.create("/tasks", json!({ "id": task, "title": "Dig", field: id }))?;
        }
        if field == "page_id" {
            ws.post(&format!("/pages/{id}/archive"), json!({}))?.ok()?;
        }
        both(crossed(
            env,
            &middle,
            || ws.delete(&path),
            || ws.post("/tasks/reorder", json!({ "ids": [high, low] })),
        )?)
        .map_err(|e| format!("{field}: {e}"))?;
        for task in [&low, &middle, &high] {
            ws.get(&format!("/tasks/{task}"))?
                .same(&format!("/{field}"), Value::Null)?;
        }
    }
    Ok(())
}

/// Closing a repeating task copies its subtasks, which locks them.
fn closed_with_subtasks(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let (_, run) = super::ai::conversation(&ws)?;
    for way in ["complete", "wont_do", "update", "column", "focus", "ai"] {
        let [low, high] = low_ids();
        let task = repeating(&ws, &[&low, &high])?;
        let close = || match way {
            "update" => ws.patch(&format!("/tasks/{task}"), json!({ "status": "wont_do" })),
            "column" => ws.post(
                "/tasks/reorder",
                json!({ "ids": [task], "board_column": 3 }),
            ),
            "focus" => {
                let focus = ws.create("/focus_sessions", json!({ "task_id": task }))?;
                ws.post(
                    &format!("/focus_sessions/{focus}/finish"),
                    json!({ "then": "done" }),
                )
            }
            "ai" => {
                let done = super::ai::proposed(&ws, run, "tasks_complete", json!({ "id": task }))?;
                ws.post(&format!("/ai/actions/{done}/apply"), json!({}))
            }
            _ => ws.post(&format!("/tasks/{task}/{way}"), json!({})),
        };
        both(crossed(env, &low, close, || {
            ws.post("/tasks/reorder", json!({ "ids": [task, high] }))
        })?)
        .map_err(|e| format!("{way}: {e}"))?;
        ws.get(&format!("/tasks/{}", next_of(env, &task)?))?
            .same("/subtasks_total", json!(2))?;
    }
    Ok(())
}

/// Undoing a create deletes the task, which writes to those that wait for it.
fn ai_undo_waiting(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let (_, run) = super::ai::conversation(&ws)?;
    let made = super::ai::proposed(&ws, run, "tasks_create", json!({ "title": "Dig" }))?;
    let applied = ws.post(&format!("/ai/actions/{made}/apply"), json!({}))?;
    let task = aquamarine_contract::id_of(applied.at("/result"))?;
    let [low, high] = low_ids();
    for id in [&low, &high] {
        let waiting = json!({ "id": id, "title": "Plant", "blocked_by": [task] });
        ws.create("/tasks", waiting)?;
    }
    both(crossed(
        env,
        &low,
        || ws.post(&format!("/ai/actions/{made}/undo"), json!({})),
        || ws.post("/tasks/reorder", json!({ "ids": [task, high] })),
    )?)
}
