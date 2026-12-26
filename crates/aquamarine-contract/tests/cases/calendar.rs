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
    case("calendar/events-repeat", repeat),
    case("calendar/events-refused-writes", refused_writes),
    case("calendar/events-extension-token", extension_token),
    case("calendar/show", calendar_show),
    case("calendar/show-range", calendar_range),
    case("calendar/all-day-zones", all_day_zones),
    case("calendar/feeds", feeds),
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
    let path = format!("/calendar_events/{id}");
    let refused = ws.patch(
        &path,
        json!({ "excluded_dates": ["2026-11-20"], "base_updated_at": "2000-01-01T00:00:00Z" }),
    )?;
    refused.status(409)?;
    refused.same("/event/excluded_dates", json!([]))?;
    let saved = ws.patch(
        &path,
        json!({ "excluded_dates": ["2026-11-20"], "base_updated_at": refused.at("/event/updated_at") }),
    )?;
    saved.status(200)?;
    saved.same("/excluded_dates", json!(["2026-11-20"]))?;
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

/// A class on Mondays and Wednesdays at 09:00 in Sydney, whose clocks go
/// back an hour on 5 April 2026: its occurrences, a skipped one, one moved
/// to another time, and what deleting the class takes with it.
fn repeat(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let class = ws.post(
        "/calendar_events",
        json!({ "title": "CS101", "timezone": "Australia/Sydney", "starts_at": "2026-03-02T09:00", "ends_at": "2026-03-02T10:00",
            "recurrence": "freq=weekly;byday=we,mo;until=20260408" }),
    )?;
    class.status(201)?;
    class.same(
        "/recurrence",
        json!("freq=weekly;byday=we,mo;until=20260408"),
    )?;
    class.same("/series_starts_at", json!("2026-03-01T22:00:00.000Z"))?;
    let id = aquamarine_contract::id_of(&class.body)?;
    let path = format!("/calendar_events/{id}");
    let starts = |from: &str, to: &str| -> Result<Vec<serde_json::Value>, String> {
        let resp = ws.get(&format!(
            "/calendar?from={from}&to={to}&zone=Australia%2FSydney"
        ))?;
        resp.status(200)?;
        Ok(resp
            .pluck("/days", "events")
            .iter()
            .flat_map(|events| events.as_array().cloned().unwrap_or_default())
            .map(|event| json!([event["id"], event["starts_at"]]))
            .collect())
    };
    let own = |start: &str| json!([id, start]);

    // 09:00 on both sides of the clock change; the last class is on the
    // rule's last day.
    let around = starts("2026-03-30", "2026-04-12")?;
    let expected = vec![
        own("2026-03-30T09:00:00.000+11:00"),
        own("2026-04-01T09:00:00.000+11:00"),
        own("2026-04-06T09:00:00.000+10:00"),
        own("2026-04-08T09:00:00.000+10:00"),
    ];
    if around != expected {
        return Err(format!("occurrences: {around:?}"));
    }

    // Wednesday 1 April is skipped, and Monday 6 April moves to the afternoon.
    ws.patch(
        &path,
        json!({ "excluded_dates": ["2026-04-06", "2026-04-01", "2026-04-01"] }),
    )?
    .same("/excluded_dates", json!(["2026-04-01", "2026-04-06"]))?;
    let moved = ws.post(
        "/calendar_events",
        json!({ "title": "CS101", "timezone": "Australia/Sydney", "starts_at": "2026-04-06T14:00", "ends_at": "2026-04-06T15:00",
            "series_id": id, "original_date": "2026-04-06" }),
    )?;
    moved.status(201)?;
    moved.same("/series_id", json!(id))?;
    moved.same("/original_date", json!("2026-04-06"))?;
    moved.same("/series_starts_at", json!(null))?;
    let moved = aquamarine_contract::id_of(&moved.body)?;
    let week = starts("2026-03-30", "2026-04-12")?;
    let expected = vec![
        own("2026-03-30T09:00:00.000+11:00"),
        json!([moved, "2026-04-06T14:00:00.000+10:00"]),
        own("2026-04-08T09:00:00.000+10:00"),
    ];
    if week != expected {
        return Err(format!("after a skip and a move: {week:?}"));
    }
    let changed = ws.get(&format!("/calendar_events?series_id={id}"))?;
    if changed.pluck("", "id") != vec![json!(moved)] {
        return Err(format!(
            "changed occurrences: {:?}",
            changed.pluck("", "id")
        ));
    }

    for (body, message) in [
        (
            json!({ "recurrence": "FREQ=HOURLY" }),
            "Recurrence is not included in the list",
        ),
        (
            json!({ "excluded_dates": ["April 1"] }),
            "Excluded dates must be at most 500 YYYY-MM-DD dates",
        ),
        (
            json!({ "original_date": "2026-04-06" }),
            "Series and original date must be given together",
        ),
    ] {
        ws.patch(&path, body)?.refused(422, message)?;
    }
    ws.patch(
        &format!("/calendar_events/{moved}"),
        json!({ "recurrence": "weekly" }),
    )?
    .refused(422, "Recurrence must be blank on a changed occurrence")?;

    // An event made its own again outlives the class.
    let kept = ws.create(
        "/calendar_events",
        json!({ "title": "CS101 revision", "starts_at": "2026-04-01T14:00:00Z", "ends_at": "2026-04-01T15:00:00Z",
            "series_id": id, "original_date": "2026-04-01" }),
    )?;
    let freed = ws.patch(
        &format!("/calendar_events/{kept}"),
        json!({ "series_id": null, "original_date": null }),
    )?;
    freed.same("/series_id", json!(null))?;
    freed.same("/original_date", json!(null))?;

    // The class takes the moved one with it.
    ws.delete(&path)?.status(204)?;
    ws.get(&format!("/calendar_events/{kept}"))?.status(200)?;
    ws.delete(&format!("/calendar_events/{kept}"))?
        .status(204)?;
    ws.get(&format!("/calendar_events/{moved}"))?
        .refused(404, "not found")?;
    if !starts("2026-03-30", "2026-04-12")?.is_empty() {
        return Err("events left after the class was deleted".into());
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

    // Read on both sides of the request, so that a week that turns over
    // during it still matches.
    let this_monday = || {
        let day = today();
        day - chrono::Days::new(u64::from(day.weekday().num_days_from_monday()))
    };
    let before = this_monday();
    let current = ws.get("/calendar")?;
    let after = this_monday();
    let monday = if current.at("/from") == &json!(before.to_string()) {
        before
    } else {
        after
    };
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

/// All-day events are on the days they name, in whichever zone the calendar
/// shows and wherever the range starts and ends.
fn all_day_zones(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.patch(
        "/me",
        json!({ "preferences": { "timezone": "Australia/Sydney" } }),
    )?
    .ok()?;
    let sydney = "Australia/Sydney";
    // Title, zone, first day, the day after the last, rule and the days
    // it is on. Sydney's clocks go back on 5 April, New York's on 1 November;
    // Cairo's skip the midnight that starts 24 April.
    type Days = &'static [&'static str];
    type AllDay = (
        &'static str,
        &'static str,
        &'static str,
        &'static str,
        &'static str,
        Days,
    );
    let events: [AllDay; 13] = [
        (
            "Leave",
            sydney,
            "2026-12-27",
            "2026-12-28",
            "",
            &["2026-12-27"],
        ),
        (
            "No zone",
            sydney,
            "2026-12-27",
            "2026-12-28",
            "",
            &["2026-12-27"],
        ),
        (
            "No length",
            sydney,
            "2026-12-27",
            "2026-12-28",
            "",
            &["2026-12-27"],
        ),
        (
            "Visit",
            "America/New_York",
            "2026-12-27",
            "2026-12-28",
            "",
            &["2026-12-27"],
        ),
        (
            "First",
            "Pacific/Kiritimati",
            "2026-12-27",
            "2026-12-28",
            "",
            &["2026-12-27"],
        ),
        (
            "Last",
            "Etc/GMT+12",
            "2026-12-27",
            "2026-12-28",
            "",
            &["2026-12-27"],
        ),
        (
            "Trip",
            sydney,
            "2026-12-26",
            "2026-12-29",
            "",
            &["2026-12-26", "2026-12-27", "2026-12-28"],
        ),
        (
            "Birthday",
            sydney,
            "2000-12-27",
            "2000-12-28",
            "yearly",
            &["2026-12-27"],
        ),
        (
            "Camp",
            sydney,
            "2026-04-04",
            "2026-04-05",
            "FREQ=DAILY;COUNT=3",
            &["2026-04-04", "2026-04-05", "2026-04-06"],
        ),
        (
            "Fair",
            "America/New_York",
            "2026-10-31",
            "2026-11-01",
            "FREQ=DAILY;COUNT=3",
            &["2026-10-31", "2026-11-01", "2026-11-02"],
        ),
        (
            "Fast",
            "Africa/Cairo",
            "2026-04-22",
            "2026-04-23",
            "FREQ=DAILY;COUNT=4",
            &["2026-04-22", "2026-04-23", "2026-04-24", "2026-04-25"],
        ),
        (
            "Eve",
            "Africa/Cairo",
            "2026-04-23",
            "2026-04-24",
            "FREQ=WEEKLY;COUNT=2",
            &["2026-04-23", "2026-04-30"],
        ),
        (
            "Feast",
            "Africa/Cairo",
            "2026-04-17",
            "2026-04-19",
            "FREQ=WEEKLY;COUNT=2",
            &["2026-04-17", "2026-04-18", "2026-04-24", "2026-04-25"],
        ),
    ];
    for (title, zone, first, after, rule, _) in events {
        ws.create(
            "/calendar_events",
            json!({ "title": title, "timezone": zone, "all_day": true, "recurrence": rule,
                "starts_at": format!("{first}T00:00"), "ends_at": format!("{after}T00:00") }),
        )?;
    }
    // 17:00 on the 26th in New York.
    ws.create(
        "/calendar_events",
        json!({ "title": "Swim", "starts_at": "2026-12-27T09:00", "ends_at": "2026-12-27T10:00" }),
    )?;
    // As a feed saves its events, and as they were saved before the end was
    // the day after.
    env.exec(
        sqlx::query("UPDATE calendar_events SET timezone = NULL WHERE account_id = $1 AND title = 'No zone'")
            .bind(ws.account_id),
    )?;
    env.exec(
        sqlx::query("UPDATE calendar_events SET ends_at = starts_at WHERE account_id = $1 AND title = 'No length'")
            .bind(ws.account_id),
    )?;

    let on = |from: &str, to: &str, zone: &str| -> Result<Vec<(String, String)>, String> {
        let resp = ws.get(&format!(
            "/calendar?from={from}&to={to}&zone={}",
            zone.replace('+', "%2B")
        ))?;
        resp.status(200)?;
        let mut found = Vec::new();
        for day in resp.at("/days").as_array().into_iter().flatten() {
            for event in day["events"].as_array().into_iter().flatten() {
                let text = |value: &serde_json::Value| value.as_str().unwrap_or("").to_string();
                found.push((text(&event["title"]), text(&day["date"])));
            }
        }
        found.sort();
        Ok(found)
    };
    let expected = |from: &str, to: &str, swim: &str| {
        let all_day = events
            .iter()
            .flat_map(|e| e.5.iter().map(|day| (e.0, *day)));
        let mut days: Vec<_> = all_day
            .chain([("Swim", swim)])
            .filter(|(_, day)| (from..=to).contains(day))
            .map(|(title, day)| (title.to_string(), day.to_string()))
            .collect();
        days.sort();
        days
    };
    for (zone, swim) in [
        (sydney, "2026-12-27"),
        ("America/New_York", "2026-12-26"),
        ("Etc/UTC", "2026-12-26"),
        ("Pacific/Kiritimati", "2026-12-27"),
        ("Etc/GMT+12", "2026-12-26"),
    ] {
        for (from, to) in [
            ("2026-12-21", "2026-12-31"),
            ("2026-12-25", "2026-12-25"),
            ("2026-12-26", "2026-12-26"),
            ("2026-12-27", "2026-12-27"),
            ("2026-12-28", "2026-12-28"),
            ("2026-12-29", "2026-12-29"),
            ("2026-04-01", "2026-04-10"),
            ("2026-04-15", "2026-05-02"),
            ("2026-10-28", "2026-11-04"),
        ] {
            let (found, expected) = (on(from, to, zone)?, expected(from, to, swim));
            if found != expected {
                return Err(format!(
                    "{from} to {to} in {zone}: {found:?}, expected {expected:?}"
                ));
            }
        }
    }

    // Today and the AI's tools list the same days, and name them.
    for date in ["2026-12-26", "2026-12-27", "2026-12-28"] {
        let titles = |events: &serde_json::Value| {
            let mut titles: Vec<_> = events
                .as_array()
                .into_iter()
                .flatten()
                .map(|e| e["title"].clone())
                .collect();
            titles.sort_by_key(ToString::to_string);
            titles
        };
        let expected: Vec<_> = expected(date, date, "2026-12-27")
            .into_iter()
            .map(|(title, _)| json!(title))
            .collect();
        let listed = titles(ws.get(&format!("/today?date={date}"))?.at("/events"));
        let tool =
            |name: &str, arguments: serde_json::Value| -> Result<serde_json::Value, String> {
                let text = super::sealed::mcp_tool(&ws, &ws.token, name, arguments)?;
                serde_json::from_str(&text).map_err(|e| format!("{name}: {e}: {text}"))
            };
        let brief = tool("today", json!({ "date": date }))?["events"].clone();
        let range = tool("events_list", json!({ "from": date, "to": date }))?;
        for (place, found) in [
            ("/today", listed),
            ("today", titles(&brief)),
            ("events_list", titles(&range)),
        ] {
            if found != expected {
                return Err(format!(
                    "{place} on {date}: {found:?}, expected {expected:?}"
                ));
            }
        }
        // Written back as they are listed, an event's days stay its own.
        for (title, _, first, after, rule, _) in events {
            let listed = |found: &serde_json::Value| {
                let mut found = found.as_array().into_iter().flatten();
                found.find(|e| e["title"] == title).cloned()
            };
            let Some(event) = listed(&range).filter(|_| rule.is_empty()) else {
                continue;
            };
            let days = json!([first, after]);
            let of = |event: &serde_json::Value| json!([event["starts_at"], event["ends_at"]]);
            let stored = || {
                ws.get(&format!("/calendar_events/{}", event["id"].as_str()?))
                    .ok()
            };
            let before = stored().ok_or("no event")?;
            let sent = json!({ "id": event["id"], "starts_at": event["starts_at"], "ends_at": event["ends_at"] });
            let answered = tool("events_update", sent)?;
            // Midnight on the day as a client in Sydney writes it.
            let midnight =
                json!({ "id": event["id"], "starts_at": format!("{first}T00:00:00+11:00") });
            let moved = tool("events_update", midnight)?;
            let found = tool("search", json!({ "query": title }))?["events"].clone();
            let about = tool(
                "about",
                json!({ "record": format!("event:{}", event["id"].as_str().unwrap_or("")) }),
            )?;
            for (place, shown) in [
                ("events_list", of(&event)),
                ("events_update", of(&answered)),
                ("events_update to midnight in Sydney", of(&moved)),
                ("search", of(&listed(&found).ok_or("not found")?)),
                ("about", json!([about["record"]["date"], after])),
            ] {
                if shown != days {
                    return Err(format!("{title} in {place}: {shown}, expected {days}"));
                }
            }
            let now = stored().ok_or("no event")?;
            if title != "No length" && of(&now.body) != of(&before.body) {
                return Err(format!("{title} moved: {} to {}", before.body, now.body));
            }
        }
        if date == "2026-12-27" {
            let when = |title: &str| {
                brief
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|e| e["title"] == title)
                    .map(|e| e["when"].clone())
            };
            if when("Visit") != when("Leave") {
                return Err(format!("one day named two ways: {brief}"));
            }
        }
    }
    Ok(())
}

/// Serves `/school.ics` (a weekly class from tomorrow, three times, with an
/// ETag it answers 304 to) and `/page.html` (a sign-in page) on a loopback
/// `port` until `stop`; every request fails with 503 while `down`.
fn serve_feed(
    port: u16,
    stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
    down: std::sync::Arc<std::sync::atomic::AtomicBool>,
) -> Result<std::thread::JoinHandle<()>, String> {
    use std::io::{Read, Write};
    use std::sync::atomic::Ordering;

    let start = (today() + chrono::Days::new(1)).format("%Y%m%d");
    let ics = format!(
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//School//EN\r\nX-WR-CALNAME:School\r\n\
         BEGIN:VEVENT\r\nUID:maths@school\r\nDTSTART:{start}T090000Z\r\nDTEND:{start}T100000Z\r\n\
         RRULE:FREQ=WEEKLY;COUNT=3\r\nSUMMARY:Maths\r\nLOCATION:Room 4\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
    );
    let listener = std::net::TcpListener::bind(("127.0.0.1", port))
        .map_err(|e| format!("cannot listen on 127.0.0.1:{port}: {e}"))?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    Ok(std::thread::spawn(move || {
        while !stop.load(Ordering::Relaxed) {
            let Ok((mut stream, _)) = listener.accept() else {
                std::thread::sleep(std::time::Duration::from_millis(50));
                continue;
            };
            let _ = stream.set_nonblocking(false);
            let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(10)));
            let mut data = Vec::new();
            let mut buf = [0u8; 4096];
            while !data.windows(4).any(|w| w == b"\r\n\r\n") {
                match stream.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => data.extend_from_slice(&buf[..n]),
                }
            }
            let head = String::from_utf8_lossy(&data).to_ascii_lowercase();
            let (status, kind, body) = if down.load(Ordering::Relaxed) {
                ("503 Service Unavailable", "text/plain", "")
            } else if !head.starts_with("get /school.ics") {
                (
                    "200 OK",
                    "text/html",
                    "<!doctype html><title>Sign in</title>",
                )
            } else if head.contains("if-none-match: \"v1\"") {
                ("304 Not Modified", "text/calendar", "")
            } else {
                ("200 OK", "text/calendar", ics.as_str())
            };
            let _ = stream.write_all(
                format!(
                    "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nETag: \"v1\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .as_bytes(),
            );
        }
    }))
}

/// A subscribed calendar: its events show read-only on the calendar, its
/// link is never sent back, and hiding or removing it takes them away.
fn feeds(env: &Env) -> Outcome {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    let stop = Arc::new(AtomicBool::new(false));
    let down = Arc::new(AtomicBool::new(false));
    let port = super::ai::free_port()?;
    let server = serve_feed(port, stop.clone(), down.clone())?;
    let result = feed_checks(env, &down, port);
    stop.store(true, Ordering::Relaxed);
    let _ = server.join();
    result
}

fn feed_checks(env: &Env, down: &std::sync::atomic::AtomicBool, port: u16) -> Outcome {
    use std::sync::atomic::Ordering;

    let ws = env.workspace()?;
    let url = format!("http://127.0.0.1:{port}/school.ics?token=secret");
    let added = ws.post("/calendar_feeds", json!({ "url": url }))?;
    added.status(201)?;
    added.same("/name", json!("School"))?;
    added.same("/host", json!("127.0.0.1"))?;
    added.same("/visible", json!(true))?;
    if added.body.to_string().contains("secret") {
        return Err(format!("the feed answer carries its link: {}", added.body));
    }
    let feed = aquamarine_contract::id_of(&added.body)?;
    ws.get("/calendar_feeds")?.same("/0/id", json!(feed))?;

    ws.post("/calendar_feeds", json!({ "url": url }))?
        .refused(422, "That calendar is already added.")?;
    ws.post(
        "/calendar_feeds",
        json!({ "url": format!("http://127.0.0.1:{port}/page.html") }),
    )?
    .refused(
        422,
        "That link isn't a calendar file. Use the calendar's ICS or webcal link, and for a private calendar its secret address.",
    )?;
    ws.post(
        "/calendar_feeds",
        json!({ "url": "ftp://example.com/a.ics" }),
    )?
    .refused(
        422,
        "Paste a calendar link that starts with https:// or webcal://.",
    )?;

    let from = today() + chrono::Days::new(1);
    let to = from + chrono::Days::new(14);
    let range = format!("/calendar?from={from}&to={to}");
    let days = ws.get(&range)?;
    let events: Vec<serde_json::Value> = days
        .at("/days")
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|d| d["events"].as_array().cloned().unwrap_or_default())
        .collect();
    if events.len() != 3 {
        return Err(format!("expected 3 occurrences of Maths, got {events:?}"));
    }
    let first = &events[0];
    if first["title"] != json!("Maths")
        || first["read_only"] != json!(true)
        || first["feed"] != json!({ "id": feed, "name": "School", "colour": added.at("/colour") })
        || first["starts_at"] != json!(format!("{from}T09:00:00.000Z"))
    {
        return Err(format!("feed event: {first}"));
    }

    let event = format!("/calendar_events/{}", first["id"].as_str().unwrap_or(""));
    ws.patch(&event, json!({ "title": "Skip" }))?
        .refused(403, "Read-only: from a calendar feed")?;
    ws.delete(&event)?
        .refused(403, "Read-only: from a calendar feed")?;

    ws.patch(
        &format!("/calendar_feeds/{feed}"),
        json!({ "colour": "rose", "name": "Classes" }),
    )?
    .same("/colour", json!("rose"))?;
    ws.get(&range)?
        .same("/days/0/events/0/feed/name", json!("Classes"))?;

    ws.patch(
        &format!("/calendar_feeds/{feed}"),
        json!({ "visible": false }),
    )?
    .same("/visible", json!(false))?;
    ws.get(&range)?.same("/days/0/events", json!([]))?;
    ws.post(&format!("/calendar_feeds/{feed}/refresh"), json!({}))?
        .refused(422, "Show the calendar to refresh it.")?;
    ws.patch(
        &format!("/calendar_feeds/{feed}"),
        json!({ "visible": true }),
    )?;
    ws.get(&range)?
        .same("/days/0/events/0/title", json!("Maths"))?;

    // Shown again while the calendar is down: the next fetch must not send
    // the old ETag, or its 304 would leave the feed with no events.
    ws.patch(
        &format!("/calendar_feeds/{feed}"),
        json!({ "visible": false }),
    )?;
    down.store(true, Ordering::Relaxed);
    ws.patch(
        &format!("/calendar_feeds/{feed}"),
        json!({ "visible": true }),
    )?
    .same("/visible", json!(true))?;
    ws.get(&range)?.same("/days/0/events", json!([]))?;
    down.store(false, Ordering::Relaxed);
    ws.post(&format!("/calendar_feeds/{feed}/refresh"), json!({}))?
        .status(200)?;
    ws.get(&range)?
        .same("/days/0/events/0/title", json!("Maths"))?;

    let other = env.workspace()?;
    other
        .delete(&format!("/calendar_feeds/{feed}"))?
        .refused(404, "not found")?;

    ws.delete(&format!("/calendar_feeds/{feed}"))?.status(204)?;
    ws.get(&range)?.same("/days/0/events", json!([]))?;
    ws.get("/calendar_feeds")?.same("", json!([]))
}
