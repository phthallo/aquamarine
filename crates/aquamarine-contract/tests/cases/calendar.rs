//! /calendar_events and /calendar, for plain events.
use aquamarine_contract::{Body, Env, Outcome, Workspace};
use chrono::Datelike;
use serde_json::json;
use uuid::Uuid;

use super::{Case, case, today};

pub const CASES: &[Case] = &[
    case("calendar/events-create", create),
    case("calendar/events-update-and-show", update),
    case("calendar/events-index-needs-a-filter", index_missing),
    case("calendar/events-index-by-extension", index_extension),
    case("calendar/events-index-by-reference", index_reference),
    case("calendar/events-index-by-tag", index_tag),
    case("calendar/events-destroy", destroy),
    case("calendar/events-refused-writes", refused_writes),
    case("calendar/events-extension-token", extension_token),
    case("calendar/show", calendar_show),
    case("calendar/show-range", calendar_range),
];

/// A record link; events only check its form, so no record is made.
fn person() -> String {
    format!("people/{}", Uuid::new_v4().simple())
}

fn lunch(ws: &Workspace, extra: serde_json::Value) -> Result<String, String> {
    let mut body = json!({ "title": "Lunch with Lee", "starts_at": format!("{}T12:00:00Z", today()),
        "ends_at": format!("{}T13:00:00Z", today()), "location": "Cafe", "tags": ["friends"] });
    if let (Some(map), Some(more)) = (body.as_object_mut(), extra.as_object()) {
        map.extend(more.clone());
    }
    ws.create("/calendar_events", body)
}

fn create(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let reference = person();
    let resp = ws.post(
        "/calendar_events",
        json!({ "title": "Lunch with Lee", "starts_at": format!("{}T12:00:00Z", today()), "ends_at": format!("{}T13:00:00Z", today()),
            "location": "Cafe", "tags": ["friends"], "record_refs": [reference] }),
    )?;
    env.expect(&resp, "calendar_events_create")?;
    resp.same("/starts_at", json!(format!("{}T12:00:00.000Z", today())))?;
    resp.same("/record_refs", json!([reference]))?;
    resp.same("/tags", json!(["friends"]))?;
    resp.same("/timezone", json!("Etc/UTC"))?;

    // Times without an offset are read on the event's own clock.
    let honolulu = ws.post(
        "/calendar_events",
        json!({ "title": "Surf", "timezone": "Pacific/Honolulu", "starts_at": "2026-11-20T09:00", "ends_at": "2026-11-20T10:00" }),
    )?;
    honolulu.same("/timezone", json!("Pacific/Honolulu"))?;
    honolulu.same("/starts_at", json!("2026-11-20T19:00:00.000Z"))?;
    ws.post(
        "/calendar_events",
        json!({ "title": "Surf", "timezone": "Mars/Olympus", "starts_at": "2026-11-20T09:00", "ends_at": "2026-11-20T10:00" }),
    )?
    .refused(422, "Timezone is not a known timezone")
}

fn update(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = lunch(&ws, json!({}))?;
    let resp = ws.patch(
        &format!("/calendar_events/{id}"),
        json!({ "meeting_url": "https://meet.example.com/lunch" }),
    )?;
    env.expect(&resp, "calendar_events_update")?;
    resp.same("/meeting_url", json!("https://meet.example.com/lunch"))?;
    ws.patch(
        &format!("/calendar_events/{id}"),
        json!({ "description": "Bring the **lease**" }),
    )?
    .same("/description", json!("Bring the **lease**"))?;
    let shown = ws.get(&format!("/calendar_events/{id}"))?;
    env.expect_unsealed(&shown, "calendar_events_show_sealed")?;
    shown.same("/description", json!("Bring the **lease**"))?;
    shown.same("/title", json!("Lunch with Lee"))
}

fn index_missing(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let resp = ws.get("/calendar_events")?;
    env.expect(&resp, "calendar_events_index_missing")?;
    resp.refused(400, "tag or extension_id is required")
}

fn index_extension(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let reference = person();
    let record = reference.trim_start_matches("people/");
    ws.create(
        "/calendar_events",
        json!({ "title": "Lee's birthday", "starts_at": format!("{}T00:00:00Z", today()),
            "ends_at": format!("{}T00:00:00Z", today() + chrono::Days::new(1)), "all_day": true, "recurrence": "yearly",
            "extension_id": "people", "record_id": record }),
    )?;
    lunch(&ws, json!({}))?;
    let resp = ws.get(&format!(
        "/calendar_events?extension_id=people&record_id={record}"
    ))?;
    env.expect(&resp, "calendar_events_index_extension")?;
    if resp.pluck("", "title") != vec![json!("Lee's birthday")] {
        return Err(format!("events: {:?}", resp.pluck("", "title")));
    }
    Ok(())
}

fn index_reference(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let reference = person();
    lunch(&ws, json!({ "record_refs": [reference] }))?;
    // A link that only starts the same way is another record.
    let prefix = &reference[..reference.len() - 4];
    ws.create(
        "/calendar_events",
        json!({ "title": "Dentist", "starts_at": format!("{}T08:00:00Z", today()), "ends_at": format!("{}T09:00:00Z", today()) }),
    )?;
    let resp = ws.get(&format!(
        "/calendar_events?reference={}",
        reference.replace('/', "%2F")
    ))?;
    env.expect(&resp, "calendar_events_index_reference")?;
    if resp.pluck("", "title") != vec![json!("Lunch with Lee")] {
        return Err(format!("events: {:?}", resp.pluck("", "title")));
    }
    ws.get(&format!(
        "/calendar_events?reference={}",
        prefix.replace('/', "%2F")
    ))?
    .same("", json!([]))
}

fn index_tag(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    lunch(&ws, json!({}))?;
    ws.create(
        "/calendar_events",
        json!({ "title": "Dentist", "starts_at": format!("{}T08:00:00Z", today()), "ends_at": format!("{}T09:00:00Z", today()) }),
    )?;
    let resp = ws.get("/calendar_events?tag=friends")?;
    env.expect_unsealed(&resp, "calendar_events_index_tag")?;
    if resp.pluck("", "title") != vec![json!("Lunch with Lee")] {
        return Err(format!("events: {:?}", resp.pluck("", "title")));
    }
    Ok(())
}

fn destroy(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = lunch(&ws, json!({}))?;
    ws.delete(&format!("/calendar_events/{id}"))?.status(204)?;
    ws.get(&format!("/calendar_events/{id}"))?
        .refused(404, "not found")
}

fn calendar_show(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    lunch(&ws, json!({}))?;
    ws.create(
        "/tasks",
        json!({ "title": "Plant tomatoes", "scheduled_at": format!("{}T09:00:00Z", today()), "duration_minutes": 45 }),
    )?;
    let from = today().to_string();
    let to = (today() + chrono::Days::new(1)).to_string();
    let resp = ws.get(&format!("/calendar?from={from}&to={to}"))?;
    env.expect_unsealed(&resp, "calendar_show")?;
    resp.same("/from", json!(from))?;
    if resp.at("/days").as_array().map(Vec::len) != Some(2) {
        return Err(format!("days: {}", resp.at("/days")));
    }
    Ok(())
}

fn refused_writes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ws.create(
        "/calendar_events",
        json!({ "title": "Dentist", "starts_at": "2026-11-06T10:00:00Z", "ends_at": "2026-11-06T10:30:00Z" }),
    )?;
    let path = format!("/calendar_events/{id}");
    ws.patch(&path, json!({ "ends_at": "2026-11-06T09:00:00Z" }))?
        .refused(422, "Ends at must be after the start")?;
    ws.post(
        "/calendar_events",
        json!({ "starts_at": "2026-11-06T10:00:00Z", "ends_at": "2026-11-06T10:30:00Z" }),
    )?
    .refused(422, "Title can't be blank")?;
    ws.put(&path, json!({ "title": "Dentist (moved)" }))?
        .same("/title", json!("Dentist (moved)"))?;

    let other = env.workspace()?;
    let stranger = other.create(
        "/calendar_events",
        json!({ "title": "Private", "starts_at": "2026-11-06T10:00:00Z", "ends_at": "2026-11-06T11:00:00Z" }),
    )?;
    ws.patch(
        &format!("/calendar_events/{stranger}"),
        json!({ "title": "Mine now" }),
    )?
    .refused(404, "not found")?;
    ws.delete(&format!("/calendar_events/{stranger}"))?
        .refused(404, "not found")
}

/// A token an installed extension holds for this workspace.
pub(super) fn extension_session(
    ws: &Workspace,
    extension: &str,
    scopes: &[&str],
) -> Result<String, String> {
    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())[..36].to_string();
    let scopes: Vec<String> = scopes.iter().map(|s| s.to_string()).collect();
    ws.env.exec(
        sqlx::query("INSERT INTO sessions (identity_id, token, kind, name, scopes, extension_id, account_id, created_at, updated_at) VALUES ($1, $2, 'extension', 'People', $3, $4, $5, now(), now())")
            .bind(ws.identity_id)
            .bind(aquamarine_contract::token_digest(&token))
            .bind(scopes)
            .bind(extension.to_string())
            .bind(ws.account_id),
    )?;
    Ok(token)
}

fn extension_token(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let account = ws.account();
    let token = extension_session(&ws, "people", &["read:calendar", "write:calendar"])?;
    let people = |method: &str, path: &str, body: serde_json::Value| {
        env.call(
            method,
            path,
            Some(&token),
            Some(&account),
            Body::Json(&body),
        )
    };
    // The token's extension wins over the one the request names.
    let birthday = people(
        "POST",
        "/calendar_events",
        json!({ "title": "Anna's birthday", "starts_at": "2000-03-14T00:00:00Z", "ends_at": "2000-03-15T00:00:00Z",
            "all_day": true, "recurrence": "yearly", "record_id": "r1", "extension_id": "crm" }),
    )?;
    birthday.status(201)?;
    birthday.same("/extension_id", json!("people"))?;
    let id = aquamarine_contract::id_of(&birthday.body)?;

    let day = ws.get("/calendar?from=2026-03-14&to=2026-03-14")?;
    day.same("/days/0/events/0/id", json!(id))?;
    day.same(
        "/days/0/events/0/starts_at",
        json!("2026-03-14T00:00:00.000Z"),
    )?;
    let after = ws.get("/calendar?from=2026-03-15&to=2026-03-20")?;
    if after
        .pluck("/days", "events")
        .iter()
        .any(|e| e != &json!([]))
    {
        return Err(format!(
            "a yearly event outside its day: {}",
            after.at("/days")
        ));
    }

    people(
        "POST",
        "/calendar_events",
        json!({ "title": "Lunch with Anna", "starts_at": "2026-03-20T12:00:00Z", "ends_at": "2026-03-20T13:00:00Z", "record_id": "r1" }),
    )?
    .status(201)?;
    let by_id = env.call(
        "GET",
        &format!("/calendar_events?record_id=r1&id={id}"),
        Some(&token),
        Some(&account),
        Body::None,
    )?;
    if by_id.pluck("", "id") != vec![json!(id)] {
        return Err(format!("events: {:?}", by_id.pluck("", "id")));
    }
    let mine = ws.create(
        "/calendar_events",
        json!({ "title": "Dentist", "starts_at": "2026-03-20T09:00:00Z", "ends_at": "2026-03-20T10:00:00Z" }),
    )?;
    people(
        "PATCH",
        &format!("/calendar_events/{mine}"),
        json!({ "title": "Moved" }),
    )?
    .refused(404, "not found")
}

fn calendar_range(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    for (title, starts, ends) in [
        ("Standup", "2026-11-03T09:00:00Z", "2026-11-03T09:15:00Z"),
        ("Next week", "2026-11-10T09:00:00Z", "2026-11-10T10:00:00Z"),
    ] {
        ws.create(
            "/calendar_events",
            json!({ "title": title, "starts_at": starts, "ends_at": ends }),
        )?;
    }
    ws.create(
        "/tasks",
        json!({ "title": "Write report", "scheduled_at": "2026-11-04T14:00:00Z" }),
    )?;
    ws.create(
        "/tasks",
        json!({ "title": "Pay rent", "due_on": "2026-11-05" }),
    )?;
    let week = ws.get("/calendar?from=2026-11-02&to=2026-11-08")?;
    env.expect_unsealed(&week, "calendar_show")?;
    week.same("/to", json!("2026-11-08"))?;
    week.same("/hours", json!((8..=18).collect::<Vec<_>>()))?;
    week.same("/days/1/events/0/title", json!("Standup"))?;
    week.same("/days/2/scheduled/0/title", json!("Write report"))?;
    week.same("/days/3/due/0/title", json!("Pay rent"))?;
    week.same("/days/0/events", json!([]))?;
    if week.at("/days").as_array().map(Vec::len) != Some(7) {
        return Err(format!("days: {}", week.at("/days")));
    }

    ws.get("/calendar?from=2026-11-10&to=2026-11-10")?
        .same("/days/0/events/0/title", json!("Next week"))?;
    // Ends before the start: a single day.
    ws.get("/calendar?from=2026-11-10&to=2026-11-01")?
        .same("/to", json!("2026-11-10"))?;
    ws.get("/calendar?from=2026-01-01&to=2026-12-31")?
        .same("/to", json!("2026-01-31"))?;

    let monday = today() - chrono::Days::new(u64::from(today().weekday().num_days_from_monday()));
    let current = ws.get("/calendar")?;
    current.same("/from", json!(monday.to_string()))?;
    current.same("/to", json!((monday + chrono::Days::new(6)).to_string()))?;

    // Another zone moves an event to the day it falls on there.
    let honolulu = ws.get("/calendar?from=2026-11-09&to=2026-11-09&zone=Pacific/Honolulu")?;
    honolulu.same("/days/0/events/0/title", json!("Next week"))?;
    honolulu.same(
        "/days/0/events/0/starts_at",
        json!("2026-11-09T23:00:00.000-10:00"),
    )?;
    ws.get("/calendar?zone=Mars/Olympus")?
        .refused(400, "unknown timezone")?;

    ws.get("/calendar?from=yesterday")?
        .refused(400, "dates must be YYYY-MM-DD")
}
