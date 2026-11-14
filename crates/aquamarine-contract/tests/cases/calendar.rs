//! /calendar_events and /calendar, for plain events.
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::json;

use super::extensions::person;
use super::{Case, case, today};

pub const CASES: &[Case] = &[
    case("calendar/events-create", create),
    case("calendar/events-update-and-show", update),
    case("calendar/events-index-needs-a-filter", index_missing),
    case("calendar/events-index-by-extension", index_extension),
    case("calendar/events-index-by-reference", index_reference),
    case("calendar/events-index-by-tag", index_tag),
    case("calendar/events-destroy", destroy),
    case("calendar/show", calendar_show),
];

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
    let reference = person(&ws)?;
    let resp = ws.post(
        "/calendar_events",
        json!({ "title": "Lunch with Lee", "starts_at": format!("{}T12:00:00Z", today()), "ends_at": format!("{}T13:00:00Z", today()),
            "location": "Cafe", "tags": ["friends"], "record_refs": [reference] }),
    )?;
    env.expect(&resp, "calendar_events_create")?;
    resp.same("/starts_at", json!(format!("{}T12:00:00.000Z", today())))?;
    resp.same("/record_refs", json!([reference]))?;
    resp.same("/tags", json!(["friends"]))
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
    let shown = ws.get(&format!("/calendar_events/{id}"))?;
    env.expect_unsealed(&shown, "calendar_events_show_sealed")?;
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
    let reference = person(&ws)?;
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
    let reference = person(&ws)?;
    lunch(&ws, json!({ "record_refs": [reference] }))?;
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
    Ok(())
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
