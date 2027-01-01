//! The notes agents' rule passes (`routes/ai/rule_passes.rs`), run as a
//! workflow's one tool with no model: the link gardener, the line check
//! and template spotting, and the merge finder and homes and tags with the
//! merges they propose.
use aquamarine_contract::{Body, Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case(
        "notes-agents/encrypted-notes-are-read-by-one-device-that-seals-its-changes",
        on_a_device,
    ),
    case(
        "notes-agents/exact-links-save-and-near-ones-wait-in-the-margin",
        garden,
    ),
    case(
        "notes-agents/a-newer-linked-note-settles-a-tbd-line",
        settled,
    ),
    case(
        "notes-agents/three-notes-with-one-structure-offer-a-template",
        template,
    ),
    case(
        "notes-agents/a-note-inside-another-merges-and-undo-restores-every-note",
        merge_notes,
    ),
    case(
        "notes-agents/tasks-with-one-title-merge-and-undo-brings-the-deleted-task-back",
        merge_tasks,
    ),
    case(
        "notes-agents/a-merged-task-keeps-the-other-ones-date-project-and-assignee",
        merge_keeps_fields,
    ),
    case(
        "notes-agents/a-merge-and-its-undo-remind-each-member-of-a-time-once",
        merge_reminders,
    ),
    case(
        "notes-agents/a-task-merge-names-every-value-it-drops",
        merge_names_drops,
    ),
    case(
        "notes-agents/a-merge-in-an-auto-workflow-waits-and-names-the-repeat-it-ends",
        workflow_merge_waits,
    ),
    case(
        "notes-agents/a-merge-in-a-capture-waits-and-tells-equal-titles-apart",
        merge_waits,
    ),
    case(
        "notes-agents/opposite-merges-lock-records-in-one-order",
        merge_lock_order,
    ),
    case(
        "notes-agents/a-note-another-member-just-edited-is-not-merged",
        merge_held_for_member,
    ),
    case(
        "notes-agents/a-homeless-note-gets-a-folder-and-links",
        homes,
    ),
    case(
        "notes-agents/near-duplicate-tags-merge-and-undo-splits-them-again",
        merge_tags,
    ),
];

fn undo(ws: &Workspace, action: &str) -> Outcome {
    ws.post(&format!("/ai/actions/{action}/undo"), json!({}))?
        .ok()
}

fn waiting_with(ws: &Workspace, tool: &str) -> Result<Vec<Value>, String> {
    Ok(waiting_in_needs(ws)?
        .into_iter()
        .filter(|a| a["tool"] == json!(tool))
        .collect())
}

/// Forty-odd words, so that a note holding them is mostly this.
const HALL: &str = "Book the town hall for the spring hackathon in March and ask the council \
    about parking for the visitors who drive in from out of town on the day, and check that the \
    hall has enough tables, chairs, power points and wifi for two hundred people working late";
/// What the plan holds besides [`HALL`], so that it is not inside the
/// booking.
const PIZZA: &str = "Order pizza for forty people, and drinks and snacks from the corner shop \
    before six on the night, with a few vegan boxes.";

/// The server can't read an encrypted note, so it leaves the pass for a
/// device. The first one that sends what it found, sealed, has the run; text
/// sent as it is gets refused, and none is kept.
fn on_a_device(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    super::keys::encrypt_pages(env, &ws)?;
    let page = Uuid::new_v4().to_string();
    ws.post(
        "/pages",
        json!({ "id": page, "ciphertext": super::keys::blob()?, "key_version": 1 }),
    )?
    .status(201)?;
    let gardener = workflow(&ws, "notes_garden_links", true)?;
    let done = run(&ws, &gardener, 1)?;
    if done["reply"] != json!("Nothing to change.") {
        return Err(format!("the run left for a device: {done}"));
    }
    ws.get("/workflows/due")?.same("", json!([]))?;
    let due = ws.get("/workflows/due?passes=1")?;
    due.same("/0/pass/tool", json!("notes_garden_links"))?;
    due.same("/0/pass/earlier", json!([]))?;
    let id = due
        .at("/0/pass/run_id")
        .as_str()
        .unwrap_or_default()
        .to_string();
    ws.get(&format!("/workflows/due?passes=1&had={id}"))?
        .same("", json!([]))?;

    const SECRET: &str = "Marmalade";
    let change = |may_save: bool| -> Result<Value, String> {
        Ok(
            json!({ "tool": "notes_replace_line", "page_id": page, "parent_id": null, "may_save": may_save,
            "sealed": { "id": Uuid::new_v4(), "ciphertext": super::keys::blob()?, "key_version": 1 } }),
        )
    };
    let send = |earlier: i64, changes: Value| {
        ws.post(
            &format!("/ai/runs/{id}/sealed_changes"),
            json!({ "earlier": earlier, "changes": changes }),
        )
    };
    let (mut said, mut plain, mut other) = (change(true)?, change(true)?, change(true)?);
    said["summary"] = json!(SECRET);
    plain["sealed"]["ciphertext"] = json!(SECRET);
    other["tool"] = json!("notes_update");
    for wrong in [said, plain, other] {
        send(0, json!([wrong]))?.status(422)?;
    }
    let mut old = change(true)?;
    old["sealed"]["key_version"] = json!(7);
    send(0, json!([old]))?.status(409)?;
    send(3, json!([change(true)?]))?.same("/code", json!("changed"))?;

    let taken = send(0, json!([change(true)?, change(false)?]))?;
    taken.status(200)?;
    taken.same("/actions/0/auto_apply", json!(true))?;
    taken.same("/actions/1/auto_apply", json!(false))?;
    taken.same("/actions/0/arguments", json!({ "id": page }))?;
    let saved = taken
        .at("/actions/0/id")
        .as_str()
        .unwrap_or_default()
        .to_string();
    taken.same("/save", json!([saved]))?;
    send(2, json!([change(true)?]))?.same("/code", json!("taken"))?;
    ws.get("/workflows/due?passes=1")?.same("", json!([]))?;
    let read = ws.get(&format!("/ai/runs/{id}"))?;
    read.same("/reply", json!("1 saved, 1 waiting for you."))?;

    // Saved as the note the device sealed, and put back by Undo.
    let before = ws.get(&format!("/pages/{page}"))?;
    let note = json!({ "id": page, "ciphertext": super::keys::blob()?, "key_version": 1,
        "base_updated_at": before.at("/updated_at") });
    ws.post(
        &format!("/ai/actions/{saved}/apply"),
        json!({ "sealed": note }),
    )?
    .same("/status", json!("applied"))?;
    let marks = ws.get(&format!("/records/page/{page}/marks"))?;
    if marks.at("/marks/1/sealed/ciphertext").is_null() {
        return Err(format!("a mark without what it says: {}", marks.body));
    }
    undo(&ws, &saved)?;
    let after = ws.get(&format!("/pages/{page}"))?;
    after.same("/ciphertext", before.at("/ciphertext").clone())?;
    // The next run knows of both.
    run(&ws, &gardener, 2)?;
    let again = ws.get("/workflows/due?passes=1")?;
    if again.at("/0/pass/earlier/1/sealed").is_null() {
        return Err(format!("the changes before are missing: {}", again.body));
    }
    Ok(())
}

/// "Hall booking" is mostly inside "Hackathon plan", which stays though it
/// is newer. Accepting moves the one line it lacks, points the link in
/// "Budget" at the plan and archives the booking; Undo puts all three
/// back, and the pair is not proposed again.
fn merge_notes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let booking = ws.create(
        "/pages",
        json!({ "title": "Hall booking", "body": format!("{HALL}.\n\nCall the council on Monday.") }),
    )?;
    let plan = ws.create(
        "/pages",
        json!({ "title": "Hackathon plan", "body": format!("# Plan\n\n{HALL}.\n\n{PIZZA}") }),
    )?;
    let budget = ws.create(
        "/pages",
        json!({ "title": "Budget", "body": "Hall costs: see [[Hall booking|the booking]]." }),
    )?;
    age_edits(env, &ws)?;
    let finder = workflow(&ws, "notes_find_merges", false)?;
    let done = run(&ws, &finder, 1)?;
    let offers = waiting_with(&ws, "notes_merge")?;
    let [offer] = offers.as_slice() else {
        return Err(format!("not one merge offer: {done} {offers:?}"));
    };
    if offer["arguments"] != json!({ "id": plan, "from": booking }) {
        return Err(format!("the plan does not survive: {offer}"));
    }
    let before = (body(&ws, &plan)?, body(&ws, &budget)?);
    decide(&ws, offer["id"].as_str().unwrap_or_default(), "accept")?;
    let merged = body(&ws, &plan)?;
    if merged != format!("# Plan\n\n{HALL}.\n\n{PIZZA}\n\nCall the council on Monday.\n") {
        return Err(format!(
            "the booking's new line did not move alone: {merged:?}"
        ));
    }
    let linked = body(&ws, &budget)?;
    if linked != "Hall costs: see [[Hackathon plan|the booking]]." {
        return Err(format!("the link was not rewritten: {linked:?}"));
    }
    let gone = ws.get(&format!("/pages/{booking}"))?;
    if gone.body["archived_at"].is_null() {
        return Err(format!("the booking was not archived: {}", gone.body));
    }
    undo(&ws, offer["id"].as_str().unwrap_or_default())?;
    if (body(&ws, &plan)?, body(&ws, &budget)?) != before {
        return Err("undo did not put both notes back".into());
    }
    let back = ws.get(&format!("/pages/{booking}"))?;
    if !back.body["archived_at"].is_null() {
        return Err(format!(
            "undo did not bring the booking back: {}",
            back.body
        ));
    }
    let again = run(&ws, &finder, 2)?;
    if again["reply"] != json!("Nothing to change.") {
        return Err(format!("the pair was proposed again: {again}"));
    }
    Ok(())
}

/// "Book venue" and "book venue." are one task: the older stays and takes
/// the newer one's notes, tag and subtask, and the newer one is deleted.
/// Undo brings it back with its id, tag and subtask, and lists its unread
/// reminder again, without an alert since its start has passed.
fn merge_tasks(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let started = (chrono::Utc::now() - chrono::Duration::minutes(20))
        .format("%Y-%m-%dT%H:%M:00Z")
        .to_string();
    // Whether each reminder in the list is quiet.
    let reminded = |step: &str, want: &[bool]| -> Outcome {
        super::run_job(env, "RemindersDueJob", json!({}))?;
        let list = ws.get("/notifications")?;
        let got: Vec<bool> = list
            .body
            .as_array()
            .into_iter()
            .flatten()
            .filter(|n| n["kind"] == json!("task_reminder"))
            .map(|n| n["data"]["quiet"] == json!(true))
            .collect();
        if got != want {
            return Err(format!("{step}: reminders {got:?}, not {want:?}"));
        }
        Ok(())
    };
    let older = ws.create(
        "/tasks",
        json!({ "title": "Book venue", "notes": "Town hall" }),
    )?;
    env.exec(
        sqlx::query(
            "UPDATE tasks SET created_at = created_at - interval '2 days' WHERE id = $1::uuid",
        )
        .bind(&older),
    )?;
    let newer = ws.create(
        "/tasks",
        json!({ "title": "book venue.", "notes": "Ask about parking", "tags": ["errands"],
            "scheduled_at": started, "reminder_minutes": 30 }),
    )?;
    let child = ws.create(
        "/tasks",
        json!({ "title": "Call the hall", "parent_id": newer }),
    )?;
    // The finder leaves a repeating task and a done one with that title alone.
    ws.create(
        "/tasks",
        json!({ "title": "Book venue", "due_on": "2026-12-28", "recurrence": "weekly" }),
    )?;
    let finished = ws.create("/tasks", json!({ "title": "Book venue" }))?;
    ws.post(&format!("/tasks/{finished}/complete"), json!({}))?
        .ok()?;
    reminded("sent", &[false])?;
    age_edits(env, &ws)?;
    let finder = workflow(&ws, "notes_find_merges", false)?;
    let done = run(&ws, &finder, 1)?;
    let offers = waiting_with(&ws, "tasks_merge")?;
    let [offer] = offers.as_slice() else {
        return Err(format!("not one task merge: {done} {offers:?}"));
    };
    if offer["arguments"] != json!({ "id": older, "from": newer }) {
        return Err(format!("the older task does not survive: {offer}"));
    }
    let id = offer["id"].as_str().unwrap_or_default().to_string();
    decide(&ws, &id, "accept")?;
    let kept = ws.get(&format!("/tasks/{older}"))?;
    kept.ok()?;
    if kept.body["notes"] != json!("Town hall\n\nAsk about parking")
        || kept.body["tags"] != json!(["errands"])
    {
        return Err(format!(
            "the survivor did not take notes and tag: {}",
            kept.body
        ));
    }
    ws.get(&format!("/tasks/{newer}"))?.status(404)?;
    ws.get(&format!("/tasks/{child}"))?
        .same("/parent_id", json!(older))?;
    // The time moved too, so the reminder is listed for the task that stays.
    reminded("merged", &[true])?;
    // A merge accepted before `tasks` had these columns stored a row without them.
    let stripped = env.exec(
        sqlx::query(
            "UPDATE ai_actions SET undo = undo #- '{steps,-1,row,reminded_for}' #- '{steps,-1,row,other_times}' \
             WHERE id = $1::uuid AND undo #> '{steps,-1,row,reminded_for}' IS NOT NULL",
        )
        .bind(&id),
    )?;
    if stripped != 1 {
        return Err("the stored task has no reminded_for".into());
    }
    undo(&ws, &id)?;
    reminded("undone", &[true])?;
    let back = ws.get(&format!("/tasks/{newer}"))?;
    back.ok()?;
    back.same("/title", json!("book venue."))?;
    back.same("/tags", json!(["errands"]))?;
    ws.get(&format!("/tasks/{child}"))?
        .same("/parent_id", json!(newer))?;
    let kept = ws.get(&format!("/tasks/{older}"))?;
    kept.same("/notes", json!("Town hall"))?;
    kept.same("/tags", json!([]))?;
    Ok(())
}

/// The task that stays takes what it lacks. Where both have a value it keeps
/// its own, and the result names the one that goes. Undo puts both back.
fn merge_keeps_fields(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let (_, run) = super::ai::conversation(&ws)?;
    let home = ws.create("/projects", json!({ "name": "Home" }))?;
    let work = ws.create("/projects", json!({ "name": "Work" }))?;
    let paid = ws.create("/tasks", json!({ "title": "Get paid" }))?;
    let from = json!({ "title": "Pay rent", "due_on": "2026-12-28", "project_id": home,
        "assignee_id": ws.user_id.to_string(), "priority": 2, "duration_minutes": 20,
        "recurrence": "monthly" });
    let own = json!({ "title": "Pay rent", "due_on": "2026-12-30", "project_id": work,
        "assignee_id": ws.user_id.to_string(), "priority": 1, "duration_minutes": 45,
        "recurrence": "weekly" });
    let mut filled = from.clone();
    filled["recurrence"] = Value::Null;
    for (step, into, want, not_kept) in [
        (
            "one is empty",
            json!({ "title": "Pay rent" }),
            &filled,
            json!({ "recurrence": "monthly", "blocked_by": ["Get paid"] }),
        ),
        (
            "both differ",
            own.clone(),
            &own,
            json!({ "due_on": "2026-12-28", "project": "Home", "recurrence": "monthly",
                "priority": 2, "duration_minutes": 20, "blocked_by": ["Get paid"] }),
        ),
    ] {
        let kept = ws.create("/tasks", into)?;
        let mut waits = from.clone();
        waits["blocked_by"] = json!([paid]);
        let gone = ws.create("/tasks", waits)?;
        let read = |id: &str| -> Result<Value, String> {
            let task = ws.get(&format!("/tasks/{id}"))?;
            task.ok()?;
            let mut fields = json!({});
            for key in from.as_object().into_iter().flat_map(|f| f.keys()) {
                fields[key] = task.body[key].clone();
            }
            Ok(fields)
        };
        let before = (read(&kept)?, read(&gone)?);
        let merge =
            super::ai::proposed(&ws, run, "tasks_merge", json!({ "id": kept, "from": gone }))?
                .to_string();
        let done = ws.post(&format!("/ai/actions/{merge}/apply"), json!({}))?;
        done.same("/status", json!("applied"))?;
        done.same("/result/not_kept", not_kept)?;
        let merged = read(&kept)?;
        if merged != *want {
            return Err(format!("{step}: merged into {merged}"));
        }
        undo(&ws, &merge)?;
        let after = (read(&kept)?, read(&gone)?);
        if after != before {
            return Err(format!("{step}: undo left {after:?}, not {before:?}"));
        }
    }
    Ok(())
}

/// Each member is reminded of a time once, whichever of the merged tasks
/// they read it for, and a member who wasn't reminded of it yet still is.
fn merge_reminders(env: &Env) -> Outcome {
    let kim = super::ai::enabled(env)?;
    let lee = super::notifications::second_member(env, &kim)?;
    let (_, run) = super::ai::conversation(&kim)?;
    let soon = |minutes: i64| {
        (chrono::Utc::now() + chrono::Duration::minutes(minutes))
            .format("%Y-%m-%dT%H:%M:00Z")
            .to_string()
    };
    // Sends what is due, counts the reminders Kim and Lee haven't read, and
    // reads them.
    let reminded = |step: &str, want: (usize, usize)| -> Outcome {
        super::run_job(env, "RemindersDueJob", json!({}))?;
        let has = |ws: &Workspace| -> Result<usize, String> {
            let list = super::notifications::listed(ws, "task_reminder")?;
            Ok(list.iter().filter(|n| n[2] == json!(false)).count())
        };
        let got = (has(&kim)?, has(&lee)?);
        if got != want {
            return Err(format!("{step}: Kim and Lee have {got:?}, not {want:?}"));
        }
        for ws in [&kim, &lee] {
            ws.post("/notifications/read_all", json!({}))?.ok()?;
        }
        Ok(())
    };
    let merge = |kept: &str, gone: &str| -> Result<String, String> {
        let args = json!({ "id": kept, "from": gone });
        let merge = super::ai::proposed(&kim, run, "tasks_merge", args)?.to_string();
        kim.post(&format!("/ai/actions/{merge}/apply"), json!({}))?
            .same("/status", json!("applied"))?;
        Ok(merge)
    };
    let delete = |task: &str| -> Outcome { kim.delete(&format!("/tasks/{task}"))?.ok() };
    let assigned = |to: &Workspace| json!(to.user_id.to_string());

    // The task goes from Kim to Lee. Both have read their reminder.
    let mut task = json!({ "title": "Book venue", "scheduled_at": soon(10),
        "reminder_minutes": 30, "assignee_id": null });
    let kept = kim.create("/tasks", task.clone())?;
    task["assignee_id"] = assigned(&lee);
    let gone = kim.create("/tasks", task)?;
    reminded("one task each", (1, 1))?;
    let merged = merge(&kept, &gone)?;
    reminded("handed to Lee", (0, 0))?;
    undo(&kim, &merged)?;
    reminded("handed back to Kim", (0, 0))?;
    delete(&kept)?;
    delete(&gone)?;

    // Kim's task takes the time that only Lee was reminded of.
    let kept = kim.create(
        "/tasks",
        json!({ "title": "Book venue", "assignee_id": assigned(&kim) }),
    )?;
    let gone = kim.create(
        "/tasks",
        json!({ "title": "Book venue", "scheduled_at": soon(12), "reminder_minutes": 30,
            "assignee_id": assigned(&lee) }),
    )?;
    reminded("Lee's task", (0, 1))?;
    merge(&kept, &gone)?;
    reminded("the time is Kim's now", (1, 0))?;
    delete(&kept)?;

    // Kim reads the reminder between the merge and its undo.
    let kept = kim.create(
        "/tasks",
        json!({ "title": "Book venue", "assignee_id": null }),
    )?;
    let gone = kim.create(
        "/tasks",
        json!({ "title": "Book venue", "scheduled_at": soon(14), "reminder_minutes": 30,
            "assignee_id": null }),
    )?;
    let merged = merge(&kept, &gone)?;
    reminded("sent for the merged task", (1, 0))?;
    undo(&kim, &merged)?;
    reminded("undone", (0, 0))
}

/// A workflow on "Auto" that merges two tasks waits for the member, and the
/// change says that the repeat ends and that the task that stays is done.
fn workflow_merge_waits(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let kept = ws.create("/tasks", json!({ "title": "Water plants" }))?;
    ws.post(&format!("/tasks/{kept}/complete"), json!({}))?
        .ok()?;
    let gone = ws.create(
        "/tasks",
        json!({ "title": "Water plants", "due_on": "2026-12-28", "recurrence": "weekly" }),
    )?;
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Tidy", "instructions": null, "level": "auto", "tool": "tasks_merge",
            "tool_arguments": { "id": kept, "from": gone } }),
    )?;
    let done = run(&ws, &workflow, 1)?;
    let waiting = waiting_with(&ws, "tasks_merge")?;
    let summaries: Vec<&Value> = waiting.iter().map(|a| &a["summary"]).collect();
    let want = json!(
        "Merge task “Water plants” (due Mon 28 Dec 2026, repeats weekly) into “Water plants” (already done, no date, doesn't repeat). Drops: repeat every week on Mon"
    );
    if summaries != [&want] {
        return Err(format!("waiting: {summaries:?}, not {want}: {done}"));
    }
    ws.get(&format!("/tasks/{gone}"))?.ok()
}

/// The change of a task merge names each value that goes, times in the
/// workspace's format, and nothing where both tasks have the same. So does the
/// reply of a run that saves the merge itself.
fn merge_names_drops(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.patch("/me", json!({ "preferences": { "time_format": "12h" } }))?
        .ok()?;
    let note = |title: &str| ws.create("/pages", json!({ "title": title, "body": "x" }));
    let (lease, flat) = (note("Lease")?, note("Flat")?);
    let mut blockers = Vec::new();
    for title in ["Ask the bank", "Find the key", "Get paid"] {
        blockers.push(ws.create("/tasks", json!({ "title": title }))?);
    }
    let links: Vec<String> = (0..20).map(|n| format!("people/p{n}")).collect();
    let kept = json!({ "title": "Pay rent", "due_on": "2027-03-03", "scheduled_at": "2027-03-03T09:00:00Z",
        "recurrence": "weekly", "priority": 1, "duration_minutes": 45, "reminder_minutes": 30,
        "page_id": flat, "record_refs": links });
    let gone = json!({ "title": "Pay rent", "due_on": "2027-03-01", "scheduled_at": "2027-03-01T14:30:00Z",
        "recurrence": "weekly", "priority": 3, "duration_minutes": 90, "reminder_minutes": 60,
        "page_id": lease, "record_refs": ["people/p1", "people/p20"], "blocked_by": blockers,
        "location": "Bank" });
    for (from, want) in [
        (
            &gone,
            "Merge task “Pay rent” (at Mon 1 Mar 2027 2:30 pm, due Mon 1 Mar 2027) into “Pay rent” \
             (at Wed 3 Mar 2027 9:00 am, due Wed 3 Mar 2027). \
             Drops: due date Mon 1 Mar 2027, scheduled time Mon 1 Mar 2027 2:30 pm, \
             repeat every week on Mon, priority high, duration 1 h 30 min, reminder 1 hour before, \
             blocked by “Ask the bank”, “Find the key” and 1 more, the linked note, 1 link, location “Bank”",
        ),
        (&kept, "Merge task “Pay rent” into “Pay rent”"),
    ] {
        let into = ws.create("/tasks", kept.clone())?;
        let from = ws.create("/tasks", from.clone())?;
        let workflow = ws.create(
            "/workflows",
            json!({ "name": "Tidy", "instructions": null, "level": "ask", "tool": "tasks_merge",
                "tool_arguments": { "id": into, "from": from } }),
        )?;
        run(&ws, &workflow, 1)?;
        let waiting = waiting_with(&ws, "tasks_merge")?;
        let summary = waiting
            .iter()
            .find(|a| a["arguments"]["from"] == json!(from))
            .map(|a| &a["summary"]);
        if summary != Some(&json!(want)) {
            return Err(format!("the change says {summary:?}, not {want}"));
        }
        for task in [into, from] {
            ws.delete(&format!("/tasks/{task}"))?.ok()?;
        }
    }

    ws.create("/tasks", json!({ "title": "Book venue", "priority": 1 }))?;
    ws.create("/tasks", json!({ "title": "Book venue", "priority": 3 }))?;
    age_edits(env, &ws)?;
    let finder = workflow(&ws, "notes_find_merges", true)?;
    let done = run(&ws, &finder, 1)?;
    let want = "1 saved. Merged task “Book venue” into “Book venue”. Drops: priority high.";
    done.get("reply")
        .filter(|reply| **reply == json!(want))
        .map(|_| ())
        .ok_or_else(|| format!("the run says {}, not {want}", done["reply"]))
}

/// A capture saves its other changes at once, but a merge deletes a task, so
/// it waits. Its summary tells the two tasks apart by their date.
fn merge_waits(env: &Env) -> Outcome {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    let ws = super::ai::enabled(env)?;
    let kept = ws.create("/tasks", json!({ "title": "Pay rent" }))?;
    let gone = ws.create(
        "/tasks",
        json!({ "title": "Pay rent", "due_on": "2026-12-28" }),
    )?;
    let answers: Vec<&'static str> = [
        json!({ "choices": [{ "index": 0, "finish_reason": "tool_calls", "message": { "role": "assistant", "content": null, "tool_calls": [
            { "id": "call_merge", "type": "function", "function": { "name": "tasks_merge", "arguments": json!({ "id": kept, "from": gone }).to_string() } },
        ] } }] }),
        json!({ "choices": [{ "index": 0, "finish_reason": "stop", "message": { "role": "assistant", "content": "Asked." } }] }),
    ]
    .into_iter()
    .map(|a| &*Box::leak(a.to_string().into_boxed_str()))
    .collect();
    let stop = Arc::new(AtomicBool::new(false));
    let port = super::ai::free_port()?;
    let model = super::ai::listen_in_turn(
        port,
        Arc::new(Mutex::new(Vec::new())),
        stop.clone(),
        Box::leak(answers.into_boxed_slice()),
    )?;
    let result = (|| {
        ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{port}/v1"), "model": "llama3" }),
        )?;
        let started = ws.post(
            "/ai/runs",
            json!({ "prompt": "the rent tasks are the same", "context": { "capture": true } }),
        )?;
        let ended = super::ai::finished(&ws, &aquamarine_contract::id_of(&started.body)?)?;
        ended.same("/actions/0/status", json!("proposed"))?;
        ended.same(
            "/actions/0/summary",
            json!("Merge task “Pay rent” (due Mon 28 Dec 2026) into “Pay rent” (no date)"),
        )?;
        ws.get(&format!("/tasks/{gone}"))?.ok()
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = model.join();
    result
}

/// A merge that waits for the record with the lower id holds nothing on the
/// other, whichever of the two it keeps, so that the opposite merge can't
/// wait for it in turn.
fn merge_lock_order(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let (_, run) = super::ai::conversation(&ws)?;
    for (table, tool) in [("pages", "notes_merge"), ("tasks", "tasks_merge")] {
        let mut ids = [
            ws.create(&format!("/{table}"), json!({ "title": "Book venue" }))?,
            ws.create(&format!("/{table}"), json!({ "title": "Book the venue" }))?,
        ];
        ids.sort();
        let [low, high] = ids;
        let merge = super::ai::proposed(&ws, run, tool, json!({ "id": high, "from": low }))?;
        let lock_other =
            format!("SELECT 1 FROM {table} WHERE id <> $1 AND id = '{high}' FOR UPDATE NOWAIT");
        super::meanwhile(env, table, &low, &lock_other, || {
            ws.post(&format!("/ai/actions/{merge}/apply"), json!({}))
        })
        .map_err(|e| format!("{tool}: {e}"))?
        .ok()?;
    }
    Ok(())
}

/// A note another member edited in the last day is theirs to tidy: no
/// merge is proposed for it until the day is over.
fn merge_held_for_member(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create(
        "/pages",
        json!({ "title": "Venue options", "body": "Town hall" }),
    )?;
    let theirs = ws.create(
        "/pages",
        json!({ "title": "venue options", "body": "Library" }),
    )?;
    let (_, lee, _, token) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee.ok_or("no user")?, 0)?;
    env.call(
        "PUT",
        &format!("/pages/{theirs}"),
        Some(&token),
        Some(&ws.account()),
        Body::Json(&json!({ "body": "Library, 80 people" })),
    )?
    .ok()?;
    age_edits(env, &ws)?;
    let finder = workflow(&ws, "notes_find_merges", false)?;
    let held = run(&ws, &finder, 1)?;
    if held["reply"] != json!("Nothing to change.") {
        return Err(format!("a note Lee just edited was merged: {held}"));
    }
    // A day on, and the notes changed since the last run.
    env.exec(
        sqlx::query(
            "UPDATE changes SET created_at = created_at - interval '2 days' WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    env.exec(
        sqlx::query("UPDATE pages SET updated_at = now() WHERE account_id = $1")
            .bind(ws.account_id),
    )?;
    let later = run(&ws, &finder, 2)?;
    if waiting_with(&ws, "notes_merge")?.len() != 1 {
        return Err(format!("the pair was not proposed after the day: {later}"));
    }
    Ok(())
}

/// A week-old note at the top level with no links or tags gets the
/// folder its closest notes share and links to them. A sealed note is
/// skipped and counted.
fn homes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let events = ws.create("/pages", json!({ "title": "Events", "kind": "folder" }))?;
    ws.create(
        "/pages",
        json!({ "title": "Hackathon venue", "parent_id": events,
            "body": "Town hall booking, catering for the hackathon, judges table" }),
    )?;
    ws.create(
        "/pages",
        json!({ "title": "Hackathon judges", "parent_id": events,
            "body": "Judges for the hackathon, catering, prizes" }),
    )?;
    let lost = ws.create(
        "/pages",
        json!({ "title": "Hackathon catering", "body": "Catering quotes for the hackathon judges and the venue" }),
    )?;
    env.exec(
        sqlx::query(
            "UPDATE pages SET created_at = created_at - interval '8 days' WHERE id = $1::uuid",
        )
        .bind(&lost),
    )?;
    env.exec(
        sqlx::query(
            "INSERT INTO pages (account_id, title, body, ciphertext, key_version, created_at, updated_at) \
             VALUES ($1, '', '', 'sealed', 1, now(), now())",
        )
        .bind(ws.account_id),
    )?;
    age_edits(env, &ws)?;
    let finder = workflow(&ws, "notes_find_homes", false)?;
    let done = run(&ws, &finder, 1)?;
    if !done["reply"]
        .as_str()
        .is_some_and(|r| r.ends_with("1 encrypted notes skipped."))
    {
        return Err(format!("the sealed note was not counted: {done}"));
    }
    let moves = waiting_with(&ws, "notes_move")?;
    let [moved] = moves.as_slice() else {
        return Err(format!("not one folder offer: {done} {moves:?}"));
    };
    if moved["arguments"] != json!({ "id": lost, "parent_id": events }) {
        return Err(format!("not the Events folder: {moved}"));
    }
    let links = waiting_with(&ws, "notes_append")?;
    let [link] = links.as_slice() else {
        return Err(format!("not one links offer: {links:?}"));
    };
    let text = link["arguments"]["text"].as_str().unwrap_or_default();
    if link["arguments"]["id"] != json!(lost)
        || !text.starts_with("Related: [[")
        || !text.contains("[[Hackathon venue]]")
    {
        return Err(format!("not links to its closest notes: {link}"));
    }
    Ok(())
}

/// "#meeting" and "#meetings" are one tag: the more used one stays. The
/// merge retags note text and records; Undo makes "meeting" again with its
/// records and text.
fn merge_tags(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let note = ws.create(
        "/pages",
        json!({ "title": "Standup", "body": "Notes #meeting" }),
    )?;
    ws.create(
        "/pages",
        json!({ "title": "Retro", "body": "Went well #meetings" }),
    )?;
    ws.create(
        "/tasks",
        json!({ "title": "Book room", "tags": ["meetings"] }),
    )?;
    age_edits(env, &ws)?;
    let finder = workflow(&ws, "notes_find_homes", false)?;
    let done = run(&ws, &finder, 1)?;
    let offers = waiting_with(&ws, "tags_merge")?;
    let [offer] = offers.as_slice() else {
        return Err(format!("not one tag merge: {done} {offers:?}"));
    };
    if offer["arguments"] != json!({ "from": "meeting", "into": "meetings" }) {
        return Err(format!("not meeting into meetings: {offer}"));
    }
    let id = offer["id"].as_str().unwrap_or_default().to_string();
    decide(&ws, &id, "accept")?;
    if body(&ws, &note)? != "Notes #meetings" {
        return Err(format!(
            "the text was not retagged: {:?}",
            body(&ws, &note)?
        ));
    }
    let names = |ws: &Workspace| -> Result<Vec<Value>, String> {
        Ok(ws.get("/settings/tags")?.pluck("", "name"))
    };
    if names(&ws)? != vec![json!("meetings")] {
        return Err(format!("meeting was not folded in: {:?}", names(&ws)?));
    }
    undo(&ws, &id)?;
    if body(&ws, &note)? != "Notes #meeting" {
        return Err(format!(
            "undo did not put the text back: {:?}",
            body(&ws, &note)?
        ));
    }
    let tags = ws.get("/settings/tags")?;
    let meeting = tags
        .body
        .as_array()
        .into_iter()
        .flatten()
        .find(|t| t["name"] == json!("meeting"))
        .ok_or_else(|| format!("undo did not make the tag again: {}", tags.body))?;
    if meeting["uses"] != json!(1) {
        return Err(format!("the tag's note was not tagged again: {meeting}"));
    }
    Ok(())
}

/// Makes edits older than edit etiquette's 5 minutes, so a write saves.
fn age_edits(env: &Env, ws: &Workspace) -> Outcome {
    env.exec(
        sqlx::query(
            "UPDATE changes SET created_at = created_at - interval '10 minutes' \
             WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    Ok(())
}

fn workflow(ws: &Workspace, tool: &str, saves: bool) -> Result<String, String> {
    ws.create(
        "/workflows",
        json!({ "name": tool, "instructions": null, "level": if saves { "auto" } else { "ask" }, "tool": tool, "tool_arguments": {} }),
    )
}

/// Runs the workflow and answers its newest run once it ended.
fn run(ws: &Workspace, workflow: &str, count: usize) -> Result<Value, String> {
    ws.post(&format!("/workflows/{workflow}/run"), json!({}))?
        .status(201)?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    loop {
        let runs = ws.get(&format!("/workflows/{workflow}/runs"))?;
        runs.ok()?;
        let runs = runs.body.as_array().cloned().unwrap_or_default();
        if runs.len() == count && runs[0]["status"] != json!("running") {
            return Ok(runs[0].clone());
        }
        if std::time::Instant::now() > deadline {
            return Err(format!(
                "the workflow has {} runs, not {count}: {runs:?}",
                runs.len()
            ));
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

fn body(ws: &Workspace, note: &str) -> Result<String, String> {
    let page = ws.get(&format!("/pages/{note}"))?;
    page.ok()?;
    Ok(page.body["body"].as_str().unwrap_or_default().to_string())
}

fn marks(ws: &Workspace, note: &str) -> Result<Vec<Value>, String> {
    let marks = ws.get(&format!("/records/page/{note}/marks"))?;
    marks.ok()?;
    Ok(marks.body["marks"].as_array().cloned().unwrap_or_default())
}

fn waiting_in_needs(ws: &Workspace) -> Result<Vec<Value>, String> {
    let needs = ws.get("/needs")?;
    needs.ok()?;
    Ok(needs.body["items"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|item| item["actions"].as_array().cloned().unwrap_or_default())
        .collect())
}

fn decide(ws: &Workspace, id: &str, decision: &str) -> Outcome {
    ws.post(
        "/ai/actions/batch",
        json!({ "ids": [id], "decision": decision }),
    )?
    .ok()?;
    Ok(())
}

/// An exact, unique title becomes a link at once. A near one ("caterng")
/// waits as a suggestion mark with its reason, never in Needs you, and is
/// not proposed again after the member ignores it.
fn garden(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create(
        "/pages",
        json!({ "title": "Venue options", "body": "Hall A" }),
    )?;
    ws.create("/pages", json!({ "title": "Catering", "body": "Quotes" }))?;
    let note = ws.create(
        "/pages",
        json!({ "title": "Spring hackathon",
            "body": "See Venue options first.\n\n`Venue options` in code\n\nCaterng is booked." }),
    )?;
    age_edits(env, &ws)?;
    let gardener = workflow(&ws, "notes_garden_links", true)?;
    let first = run(&ws, &gardener, 1)?;
    let text = body(&ws, &note)?;
    if !text.contains("See [[Venue options]] first.") || !text.contains("`Venue options` in code") {
        return Err(format!(
            "the exact title was not linked once, outside code: {text:?} {first}"
        ));
    }
    if text.contains("[[Catering") {
        return Err(format!("the near title was saved without asking: {text:?}"));
    }
    let shown = marks(&ws, &note)?;
    let suggestion = shown
        .iter()
        .find(|m| m["kind"] == json!("suggestion"))
        .ok_or_else(|| format!("no suggestion mark: {shown:?}"))?;
    if suggestion["tool"] != json!("notes_replace_line")
        || suggestion["arguments"]["link"] != json!("Catering")
        || suggestion["arguments"]["text"] != json!("[[Catering|Caterng]] is booked.")
        || suggestion["arguments"]["reason"] != json!("Close to “Catering”")
    {
        return Err(format!("the suggestion is not the near link: {suggestion}"));
    }
    let id = suggestion["id"].as_str().unwrap_or_default().to_string();
    if waiting_in_needs(&ws)?.iter().any(|a| a["id"] == json!(id)) {
        return Err("a margin suggestion is in Needs you".into());
    }
    decide(&ws, &id, "skip")?;
    // A change to the note starts another pass; the ignored link stays out.
    ws.put(
        &format!("/pages/{note}"),
        json!({ "body": format!("{}\n\nMore.", body(&ws, &note)?) }),
    )?
    .ok()?;
    age_edits(env, &ws)?;
    let second = run(&ws, &gardener, 2)?;
    if second["reply"] != json!("Nothing to change.") {
        return Err(format!("the second pass proposed again: {second}"));
    }
    Ok(())
}

/// "Venue: TBD" in a note that links to a newer note saying "Venue
/// confirmed: Town Hall" gets a margin suggestion with Update line's text;
/// accepting it rewrites only that line.
fn settled(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let plan = ws.create(
        "/pages",
        json!({ "title": "Spring hackathon", "body": "See [[Venue confirmed]].\n\nVenue: TBD" }),
    )?;
    env.exec(
        sqlx::query(
            "UPDATE pages SET updated_at = updated_at - interval '1 day' WHERE id = $1::uuid",
        )
        .bind(&plan),
    )?;
    ws.create(
        "/pages",
        json!({ "title": "Venue confirmed", "body": "Venue confirmed: Town Hall." }),
    )?;
    age_edits(env, &ws)?;
    let check = workflow(&ws, "notes_check_lines", false)?;
    let done = run(&ws, &check, 1)?;
    let shown = marks(&ws, &plan)?;
    let line = shown
        .iter()
        .find(|m| m["kind"] == json!("suggestion"))
        .ok_or_else(|| format!("no suggestion: {done} {shown:?}"))?;
    if line["arguments"]["line"] != json!("Venue: TBD")
        || line["arguments"]["text"] != json!("Venue: Town Hall")
        || !line["arguments"]["reason"]
            .as_str()
            .is_some_and(|r| r.starts_with("Newer: Venue confirmed ("))
    {
        return Err(format!("the suggestion does not settle the line: {line}"));
    }
    decide(&ws, line["id"].as_str().unwrap_or_default(), "accept")?;
    let text = body(&ws, &plan)?;
    if text != "See [[Venue confirmed]].\n\nVenue: Town Hall" {
        return Err(format!("the line was not updated alone: {text:?}"));
    }
    Ok(())
}

/// Three notes with the same headings, their dates aside, get one template
/// offer in Needs you; a fourth pass offers nothing more.
fn template(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    for day in ["12 Dec", "19 Dec", "26 Dec"] {
        ws.create(
            "/pages",
            json!({ "title": format!("Standup {day}"),
                "body": format!("# Standup {day}\n## Done\n- x\n## Next\n## Blockers") }),
        )?;
    }
    let spotting = workflow(&ws, "notes_spot_templates", false)?;
    run(&ws, &spotting, 1)?;
    let waiting = waiting_in_needs(&ws)?;
    let offer = waiting
        .iter()
        .find(|a| a["tool"] == json!("notes_create"))
        .ok_or_else(|| format!("no template offer: {waiting:?}"))?;
    let args = &offer["arguments"];
    if args["template"] != json!(true)
        || args["title"] != json!("Standup template")
        || args["body"] != json!("# Standup {{date}}\n\n## Done\n\n## Next\n\n## Blockers\n")
    {
        return Err(format!("the offer is not the template: {offer}"));
    }
    let again = run(&ws, &spotting, 2)?;
    if again["reply"] != json!("Nothing to change.") {
        return Err(format!("the template was offered twice: {again}"));
    }
    Ok(())
}
