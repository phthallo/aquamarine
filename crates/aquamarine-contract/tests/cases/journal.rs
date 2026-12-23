//! `POST /journal`: an entry for the Journal section of a note, sent by a
//! client that holds only the entry.
use aquamarine_contract::{Body, Env, Outcome, Resp, Workspace};
use chrono::{Days, TimeDelta, Utc};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case, keys, meanwhile, run_job, today};

pub const CASES: &[Case] = &[
    case("journal/create", create),
    case("journal/several-lines", several_lines),
    case("journal/repeat", repeat),
    case("journal/same-id-at-once", same_id_at_once),
    case("journal/taken-by-the-app", taken_by_the_app),
    case("journal/two-devices", two_devices),
    case("journal/changed-meanwhile", changed_meanwhile),
    case("journal/archived", archived),
    case("journal/members", members),
    case("journal/meeting-note", meeting_note),
    case("journal/repeating-meeting", repeating_meeting),
    case("journal/encrypted", encrypted),
    case("journal/scopes", scopes),
    case("journal/refused", refused),
    case("journal/limit", limit),
];

fn yesterday() -> String {
    (today() - Days::new(1)).to_string()
}

fn walk(at: &str) -> Value {
    json!({ "id": Uuid::new_v4().to_string(), "text": "walk", "written_at": at })
}

fn now(text: &str) -> Value {
    json!({ "id": Uuid::new_v4().to_string(), "text": text, "written_at": Utc::now().to_rfc3339() })
}

fn send_as(ws: &Workspace, token: &str, entry: &Value) -> Result<Resp, String> {
    ws.env.call(
        "POST",
        "/journal",
        Some(token),
        Some(&ws.account()),
        Body::Json(entry),
    )
}

fn body(ws: &Workspace, title: &str) -> Result<String, String> {
    ws.env.scalar(
        sqlx::query_scalar("SELECT body FROM pages WHERE account_id = $1 AND title = $2")
            .bind(ws.account_id)
            .bind(title.to_string()),
    )
}

fn holds(ws: &Workspace, title: &str, want: &str) -> Outcome {
    let body = body(ws, title)?;
    if body != want {
        return Err(format!("{title} holds {body:?}, not {want:?}"));
    }
    Ok(())
}

fn rows(ws: &Workspace, table: &str) -> Result<i64, String> {
    ws.env.scalar(
        sqlx::query_scalar(&format!(
            "SELECT count(*) FROM {table} WHERE account_id = $1"
        ))
        .bind(ws.account_id),
    )
}

/// An event that is on now, linked to `notes`.
fn meeting(ws: &Workspace, title: &str, notes: &[&str]) -> Outcome {
    let refs: Vec<String> = notes
        .iter()
        .map(|id| format!("aquamarine/note-{id}"))
        .collect();
    let now = Utc::now();
    ws.create(
        "/calendar_events",
        json!({ "title": title, "record_refs": refs,
            "starts_at": (now - TimeDelta::hours(1)).to_rfc3339(),
            "ends_at": (now + TimeDelta::hours(1)).to_rfc3339() }),
    )?;
    Ok(())
}

/// The entry goes in the note of the day it was written, by its time, both
/// in the workspace's zone.
fn create(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let day = yesterday();
    ws.create(
        "/pages",
        json!({ "title": day, "body": "## Journal\n\n**08:00** coffee\n\n**14:00** lunch\n\n## Tasks\n" }),
    )?;
    let entry = walk(&format!("{day}T09:05:00Z"));
    let resp = ws.post("/journal", entry.clone())?;
    resp.status(201)?;
    if resp.body != json!({ "id": entry["id"], "repeat": false, "written": true, "reading": false })
    {
        return Err(format!("the answer is {}", resp.body));
    }
    holds(
        &ws,
        &day,
        "## Journal\n\n**08:00** coffee\n\n**09:05** walk\n\n**14:00** lunch\n\n## Tasks\n",
    )?;

    ws.patch(
        "/me",
        json!({ "preferences": { "timezone": "Pacific/Tongatapu" } }),
    )?
    .ok()?;
    ws.post("/journal", walk(&format!("{day}T11:30:00Z")))?
        .status(201)?;
    holds(&ws, &today().to_string(), "## Journal\n\n**00:30** walk\n")
}

/// A heading, a stamp or a code block in an entry doesn't split it when the
/// next entry is placed.
fn several_lines(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let day = yesterday();
    let mut entry = walk(&format!("{day}T09:05:00Z"));
    entry["text"] = json!("one\n## Plan\n**14:00 · Bob** joins\n```\n# x\n```");
    ws.post("/journal", entry)?.status(201)?;
    ws.post("/journal", walk(&format!("{day}T10:00:00Z")))?
        .status(201)?;
    holds(
        &ws,
        &day,
        "## Journal\n\n**09:05** one\n ## Plan\n **14:00 · Bob** joins\n```\n # x\n```\n\n**10:00** walk\n",
    )
}

/// Sent again, an entry is not written again, also once it was taken out of
/// the note. Its row goes after 90 days.
fn repeat(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let day = yesterday();
    let entry = walk(&format!("{day}T09:05:00Z"));
    ws.post("/journal", entry.clone())?.status(201)?;
    let again = ws.post("/journal", entry.clone())?;
    again.status(200)?;
    again.same("/repeat", json!(true))?;
    holds(&ws, &day, "## Journal\n\n**09:05** walk\n")?;

    env.exec(
        sqlx::query("UPDATE pages SET body = '' WHERE account_id = $1 AND title = $2")
            .bind(ws.account_id)
            .bind(&day),
    )?;
    let again = ws.post("/journal", entry)?;
    again.status(200)?;
    again.same("/written", json!(true))?;
    holds(&ws, &day, "")?;

    let age = |days: i32| {
        env.exec(
            sqlx::query(
                "UPDATE journal_entries SET created_at = (now() AT TIME ZONE 'UTC') - make_interval(days => $2) \
                 WHERE account_id = $1",
            )
            .bind(ws.account_id)
            .bind(days),
        )
    };
    for (days, left) in [(89, 1), (91, 0)] {
        age(days)?;
        // The job fails later on, in `signups::clean_up`.
        let _ = run_job(env, "SessionCleanupJob", json!({}));
        if rows(&ws, "journal_entries")? != left {
            return Err(format!("not {left} rows after {days} days"));
        }
    }
    Ok(())
}

fn same_id_at_once(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let day = yesterday();
    let entry = walk(&format!("{day}T09:05:00Z"));
    let answers = std::thread::scope(|scope| {
        let both = [(); 2].map(|()| scope.spawn(|| ws.post("/journal", entry.clone())));
        both.map(|one| {
            one.join()
                .unwrap_or_else(|_| Err("a request panicked".into()))
        })
    });
    let mut statuses = Vec::new();
    for answer in answers {
        statuses.push(answer?.status);
    }
    statuses.sort_unstable();
    if statuses != [200, 201] {
        return Err(format!("the two requests answered {statuses:?}"));
    }
    holds(&ws, &day, "## Journal\n\n**09:05** walk\n")
}

/// One side writes an entry: the server when it was sent first, or else the
/// app that took it, and then the phone's send that arrives later writes
/// nothing. Asking again gives the same answer, as the app may have closed
/// before it wrote the line.
fn taken_by_the_app(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let day = yesterday();
    let entry = walk(&format!("{day}T09:05:00Z"));
    let path = |entry: &Value| format!("/journal/{}/taken", entry["id"].as_str().unwrap_or(""));
    let mine = json!({ "id": entry["id"], "written": false, "page_id": null, "anchor": null,
        "left_note": false, "ai_run_id": null, "workflow": null, "workflow_run_id": entry["id"] });
    let take = || ws.put(&path(&entry), json!({}));
    take()?.same("", mine.clone())?;
    let late = ws.post("/journal", entry.clone())?;
    late.status(200)?;
    late.same("/written", json!(false))?;
    take()?.same("", mine)?;
    if rows(&ws, "pages")? != 0 {
        return Err("the server wrote an entry the app took".into());
    }

    let sent = walk(&format!("{day}T09:05:00Z"));
    ws.post("/journal", sent.clone())?.status(201)?;
    let page: Uuid = env.scalar(
        sqlx::query_scalar("SELECT id FROM pages WHERE account_id = $1 AND kind = 'page'")
            .bind(ws.account_id),
    )?;
    ws.put(&path(&sent), json!({}))?.same(
        "",
        json!({ "id": sent["id"], "written": true, "page_id": page.to_string(), "anchor": "09:05",
            "left_note": false, "ai_run_id": null, "workflow": null, "workflow_run_id": sent["id"] }),
    )?;

    // At once: whichever is second learns of the first.
    let both = walk(&format!("{day}T10:00:00Z"));
    let (posted, taken) = std::thread::scope(|scope| {
        let posted = scope.spawn(|| ws.post("/journal", both.clone()));
        let taken = ws.put(&path(&both), json!({}));
        let panicked = |_| Err("a request panicked".to_string());
        (posted.join().unwrap_or_else(panicked), taken)
    });
    if json!(posted?.status == 201) != *taken?.at("/written") {
        return Err("both sides or neither write the entry".into());
    }

    let token = ws.scoped(&["write:notes"])?;
    env.call(
        "PUT",
        &path(&entry),
        Some(&token),
        Some(&ws.account()),
        Body::Json(&json!({})),
    )?
    .status(403)
}

/// A phone's entry and a desktop's edit of the same note: the desktop's save
/// is refused with the phone's line, and the phone sending again after the
/// desktop merged adds nothing.
fn two_devices(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let day = yesterday();
    let id = ws.create(
        "/pages",
        json!({ "title": day, "body": "## Journal\n\n**08:00** coffee\n" }),
    )?;
    let page = format!("/pages/{id}");
    let read = ws.get(&page)?.at("/updated_at").clone();
    let entry = walk(&format!("{day}T09:05:00Z"));
    ws.post("/journal", entry.clone())?.status(201)?;

    let desktop = "## Journal\n\n**08:00** coffee\n\n**10:00** desk\n";
    let late = ws.patch(&page, json!({ "body": desktop, "base_updated_at": read }))?;
    late.status(409)?;
    let stored = "## Journal\n\n**08:00** coffee\n\n**09:05** walk\n";
    late.same("/page/body", json!(stored))?;

    let merged = "## Journal\n\n**08:00** coffee\n\n**09:05** walk\n\n**10:00** desk\n";
    ws.patch(
        &page,
        json!({ "body": merged, "base_updated_at": late.at("/page/updated_at") }),
    )?
    .ok()?;
    ws.post("/journal", entry)?.status(200)?;
    holds(&ws, &day, merged)
}

/// A save that lands while the entry waits for the note is kept.
fn changed_meanwhile(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let day = yesterday();
    let id = ws.create("/pages", json!({ "title": day, "body": "Rain" }))?;
    meanwhile(
        env,
        "pages",
        &id,
        "UPDATE pages SET body = 'Rain, then sun', updated_at = now() WHERE id = $1",
        || ws.post("/journal", walk(&format!("{day}T09:05:00Z"))),
    )?
    .status(201)?;
    holds(
        &ws,
        &day,
        "Rain, then sun\n\n## Journal\n\n**09:05** walk\n",
    )
}

/// A day whose note is archived takes no entry and gets no second note, also
/// when the note is archived while the entry waits for it.
fn archived(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let day = yesterday();
    let id = ws.create("/pages", json!({ "title": day, "body": "Rain" }))?;
    let entry = walk(&format!("{day}T09:05:00Z"));
    meanwhile(
        env,
        "pages",
        &id,
        "UPDATE pages SET archived_at = now(), updated_at = now() WHERE id = $1",
        || ws.post("/journal", entry.clone()),
    )?
    .status(409)?;
    ws.post("/journal", entry)?
        .refused(409, &format!("The note for {day} is archived."))?;
    if rows(&ws, "pages")? != 1 || rows(&ws, "journal_entries")? != 0 {
        return Err("a refused entry left something behind".into());
    }
    holds(&ws, &day, "Rain")
}

/// One member can't use up the id of another's entry, and entries are signed
/// once the workspace has two members.
fn members(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let day = yesterday();
    let entry = walk(&format!("{day}T09:05:00Z"));
    ws.post("/journal", entry.clone())?.status(201)?;
    let (_, sam, _, token) = env.identity("sam", Some("Sam"))?;
    env.member(ws.account_id, sam.expect("a user"), 0)?;
    send_as(&ws, &token, &entry)?.status(201)?;
    holds(
        &ws,
        &day,
        "## Journal\n\n**09:05** walk\n\n**09:05:00 · Sam** walk\n",
    )?;

    let (_, _, _, outsider) = env.identity("lee", Some("Lee"))?;
    send_as(&ws, &outsider, &walk(&format!("{day}T10:00:00Z")))?.status(404)?;
    if rows(&ws, "journal_entries")? != 2 {
        return Err("someone else's entry was written".into());
    }
    Ok(())
}

/// During the one meeting that has one note, the entry goes in that note.
fn meeting_note(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let note = ws.create("/pages", json!({ "title": "Standup", "body": "" }))?;
    let canvas = ws.create("/pages", json!({ "title": "Board", "kind": "canvas" }))?;
    meeting(&ws, "Standup", &[&note, &canvas])?;
    ws.post("/journal", now("in the meeting"))?.status(201)?;
    let written = body(&ws, "Standup")?;
    if !written.ends_with(" in the meeting\n") {
        return Err(format!("the meeting's note holds {written:?}"));
    }

    // Written before today: the note of its day, whatever is on now.
    ws.post("/journal", walk(&format!("{}T09:05:00Z", yesterday())))?
        .status(201)?;
    holds(&ws, &yesterday(), "## Journal\n\n**09:05** walk\n")?;

    // Two meetings on at once: today's note.
    meeting(&ws, "Call", &[])?;
    ws.post("/journal", now("which one"))?.status(201)?;
    if body(&ws, "Standup")? != written {
        return Err("the entry went in one of two meetings' notes".into());
    }
    let daily: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM pages WHERE account_id = $1 AND body LIKE '%** which one%'",
        )
        .bind(ws.account_id),
    )?;
    if daily != 1 {
        return Err(format!("the entry is in {daily} notes"));
    }
    Ok(())
}

/// Every occurrence shares one note, and stamps have no date, so an entry
/// goes after last week's whatever their time.
fn repeating_meeting(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let before = "## Journal\n\n**00:00** last week\n\n**23:59** last week\n";
    let note = ws.create("/pages", json!({ "title": "Standup", "body": before }))?;
    let start = Utc::now() - TimeDelta::hours(1) - TimeDelta::days(7);
    ws.create(
        "/calendar_events",
        json!({ "title": "Standup", "recurrence": "weekly",
            "record_refs": [format!("aquamarine/note-{note}")],
            "starts_at": start.to_rfc3339(),
            "ends_at": (start + TimeDelta::hours(2)).to_rfc3339() }),
    )?;
    ws.post("/journal", now("this week"))?.status(201)?;
    let written = body(&ws, "Standup")?;
    if !written.starts_with(before) || !written.ends_with(" this week\n") {
        return Err(format!("the meeting's note holds {written:?}"));
    }
    Ok(())
}

/// The server can't write an encrypted note, and leaves nothing behind, so
/// that the device can send the entry again.
fn encrypted(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    // A note not sealed yet, whose meeting is on now.
    let note = ws.create("/pages", json!({ "title": "Standup", "body": "Plan" }))?;
    meeting(&ws, "Standup", &[&note])?;
    keys::install(env, ws.account_id, json!({ "pages": 1 }))?;
    let now = Utc::now().to_rfc3339();
    for at in [format!("{}T09:05:00Z", yesterday()), now] {
        let resp = ws.post("/journal", walk(&at))?;
        resp.refused(
            403,
            "this note is end-to-end encrypted; change it on a device that holds the key",
        )?;
        resp.same("/locked", json!(true))?;
    }
    if rows(&ws, "pages")? != 1 || rows(&ws, "journal_entries")? != 0 {
        return Err("a refused entry left something behind".into());
    }
    holds(&ws, "Standup", "Plan")
}

fn scopes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let entry = walk(&format!("{}T09:05:00Z", yesterday()));
    for scope in ["read:notes", "write:tasks"] {
        send_as(&ws, &ws.scoped(&[scope])?, &entry)?.status(403)?;
    }
    let notes = ws.scoped(&["write:notes"])?;
    let mut read = entry.clone();
    read["read"] = json!(true);
    send_as(&ws, &notes, &read)?
        .refused(403, "Only a full token can have the AI read an entry.")?;
    let asked = json!({ "host": "api.anthropic.com", "terms": 3 });
    let (asked, account) = (Body::Json(&asked), ws.account());
    env.call(
        "POST",
        "/journal/check",
        Some(&notes),
        Some(&account),
        asked,
    )?
    .status(403)?;
    send_as(&ws, &notes, &entry)?.status(201)
}

fn refused(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let with = |key: &str, value: Value| {
        let mut entry = walk(&format!("{}T09:05:00Z", yesterday()));
        entry[key] = value;
        ws.post("/journal", entry)
    };
    for (key, value) in [
        ("id", Value::Null),
        ("text", Value::Null),
        ("text", json!(" \n")),
        ("text", json!(["walk"])),
        ("text", json!("wa\0lk")),
        ("written_at", Value::Null),
    ] {
        with(key, value)?.status(400)?;
    }
    let old = (Utc::now() - TimeDelta::days(91)).to_rfc3339();
    for (key, value) in [
        ("text", json!("a".repeat(20_001))),
        ("written_at", json!("soon")),
        ("written_at", json!(old)),
    ] {
        with(key, value)?.status(422)?;
    }
    with("text", json!(format!("walk #{}", "a".repeat(41))))?
        .refused(422, "A tag is too long (maximum is 40 characters)")?;
    if rows(&ws, "pages")? != 0 {
        return Err("a refused entry made a note".into());
    }

    // A device whose clock is ahead: the entry counts as written now.
    let ahead = (Utc::now() + TimeDelta::days(3)).to_rfc3339();
    with("written_at", json!(ahead))?.status(201)?;
    let late: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM journal_entries WHERE account_id = $1 \
             AND written_at > (now() AT TIME ZONE 'UTC')",
        )
        .bind(ws.account_id),
    )?;
    if late != 0 {
        return Err("the entry was written in the future".into());
    }
    Ok(())
}

/// 60 entries an hour for each member. Neither a refused request nor a
/// repeat counts.
fn limit(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let at = format!("{}T09:05:00Z", yesterday());
    ws.post("/journal", json!({}))?.status(400)?;
    let first = walk(&at);
    ws.post("/journal", first.clone())?.status(201)?;
    ws.post("/journal", first.clone())?.status(200)?;
    for _ in 1..60 {
        ws.post("/journal", walk(&at))?.status(201)?;
    }
    ws.post("/journal", walk(&at))?
        .refused(429, "Too many entries. Try again in an hour.")?;
    ws.post("/journal", first)?.status(200)?;

    let (_, sam, _, token) = env.identity("sam", Some("Sam"))?;
    env.member(ws.account_id, sam.expect("a user"), 0)?;
    send_as(&ws, &token, &walk(&at))?.status(201)
}
