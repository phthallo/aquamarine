//! /view_feeds: a saved view's calendar feed, a secret `.ics` link to the
//! tasks or events the view shows.
use aquamarine_contract::{Body, Env, Outcome, Resp, Workspace, token_digest};
use serde_json::json;

use super::{Case, case, keys};

pub const CASES: &[Case] = &[
    case("view_feeds/tasks-the-view-shows", tasks_feed),
    case("view_feeds/stop-and-resume", stop_and_resume),
    case("view_feeds/refused", refused),
];

const PATH: &str = "/feeds/views/";

fn save_views(ws: &Workspace) -> Outcome {
    ws.patch(
        "/me",
        json!({ "preferences": { "saved_views": {
            "work": { "name": "Work", "source": { "kind": "tasks" }, "kind": "table", "filter": { "tag": "work" } },
            "days": { "name": "Days", "source": { "kind": "events" }, "kind": "calendar" },
            "notes": { "name": "Notes", "source": { "kind": "notes" }, "kind": "gallery" }
        } } }),
    )?
    .ok()
}

/// The feed's path and secret from the link the server answers once.
fn link(resp: &Resp) -> Result<(String, String), String> {
    let url = resp.at("/url").as_str().ok_or("no url")?;
    let at = url.find(PATH).ok_or_else(|| format!("url {url}"))?;
    let path = url[at..].to_string();
    let secret = path[PATH.len()..].trim_end_matches(".ics").to_string();
    Ok((path, secret))
}

fn text(resp: &Resp) -> String {
    String::from_utf8_lossy(&resp.bytes).into_owned()
}

/// A tasks view's feed holds the dated tasks its filter passes, as
/// all-day events, and the server keeps only the secret's digest.
fn tasks_feed(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    save_views(&ws)?;
    for (title, tags, due) in [
        ("Ship report", json!(["work"]), json!("2030-01-05")),
        ("Water plants", json!(["home"]), json!("2030-01-05")),
        ("Plan offsite", json!(["work"]), json!(null)),
    ] {
        ws.create(
            "/tasks",
            json!({ "title": title, "tags": tags, "due_on": due }),
        )?;
    }

    let made = ws.post("/view_feeds", json!({ "view_id": "work" }))?;
    made.status(201)?;
    made.same("/view_id", json!("work"))?;
    let (path, secret) = link(&made)?;
    if secret.len() != 32 || !secret.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(format!("secret {secret:?}"));
    }
    let stored: String = env.scalar(
        sqlx::query_scalar(
            "SELECT f.token_digest FROM view_feeds f JOIN memberships m ON m.id = f.membership_id \
             WHERE m.account_id = $1 AND f.view_id = 'work'",
        )
        .bind(ws.account_id),
    )?;
    if stored != token_digest(&secret) {
        return Err("the stored value is not the secret's digest".into());
    }

    let listed = ws.get("/view_feeds")?;
    listed.same("/0/view_id", json!("work"))?;
    if listed.at("/0").get("url").is_some() {
        return Err("the list shows the link again".into());
    }

    let feed = env.call_raw("GET", &path)?;
    feed.status(200)?;
    if !feed
        .header("content-type")
        .is_some_and(|c| c.starts_with("text/calendar"))
    {
        return Err(format!("content-type {:?}", feed.header("content-type")));
    }
    let body = text(&feed);
    for want in [
        "BEGIN:VCALENDAR",
        "X-WR-CALNAME:Work",
        "SUMMARY:Ship report",
        "DTSTART;VALUE=DATE:20300105",
        "DTEND;VALUE=DATE:20300106",
    ] {
        if !body.contains(want) {
            return Err(format!("feed lacks {want}:\n{body}"));
        }
    }
    for not in ["Water plants", "Plan offsite"] {
        if body.contains(not) {
            return Err(format!("feed holds {not}, which the view filters out"));
        }
    }

    ws.post("/view_feeds", json!({ "view_id": "work" }))?
        .refused(
            409,
            "This view already has a feed. Stop it to make a new link.",
        )
}

/// Stopping ends the link; resuming brings back the same one.
fn stop_and_resume(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    save_views(&ws)?;
    let (path, _) = link(&ws.post("/view_feeds", json!({ "view_id": "days" }))?)?;
    env.call_raw("GET", &path)?.status(200)?;

    ws.delete("/view_feeds/days")?.status(204)?;
    env.call_raw("GET", &path)?.status(404)?;
    if ws.get("/view_feeds")?.body != json!([]) {
        return Err("a stopped feed is still listed".into());
    }
    ws.delete("/view_feeds/days")?.status(404)?;

    ws.post("/view_feeds/days/resume", json!({}))?.ok()?;
    env.call_raw("GET", &path)?.status(200)?;
    env.call_raw("GET", &format!("{PATH}{}.ics", "a".repeat(32)))?
        .status(404)?;
    env.call_raw("GET", &format!("{PATH}short.ics"))?
        .status(404)
}

/// Only the app makes feeds, only for tasks and events views, and never
/// for events the server cannot read.
fn refused(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    save_views(&ws)?;
    let scoped = ws.scoped(&[
        "read:tasks",
        "write:tasks",
        "read:settings",
        "write:settings",
    ])?;
    let body = json!({ "view_id": "work" });
    env.call(
        "POST",
        "/view_feeds",
        Some(&scoped),
        Some(&ws.account()),
        Body::Json(&body),
    )?
    .status(403)?;
    let only = "Only a saved view of tasks or events can be a calendar feed.";
    ws.post("/view_feeds", json!({ "view_id": "notes" }))?
        .refused(422, only)?;
    ws.post("/view_feeds", json!({ "view_id": "missing" }))?
        .refused(422, only)?;
    ws.post("/view_feeds", json!({ "view_id": "" }))?
        .refused(422, "Name a saved view.")?;

    keys::install(env, ws.account_id, json!({ "calendar_events": 1 }))?;
    ws.post("/view_feeds", json!({ "view_id": "days" }))?
        .refused(
            422,
            "Your calendar is end-to-end encrypted, so it can't be shared as a feed.",
        )?;
    ws.post("/view_feeds", json!({ "view_id": "work" }))?
        .status(201)
}
