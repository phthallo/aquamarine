//! Google Calendar API v3 (`Integrations::GoogleCalendar::Client` and
//! `Sync`): events come in as calendar events, scheduled tasks go out as
//! events, and a push channel is kept when the server is reachable over
//! https. Calendar events go out as well once an admin turns that on
//! ([`events`]).
use axum::http::HeaderMap;
use chrono::{NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use serde_json::{Map, Value, json};
use sqlx::{PgPool, Row};
use url::Url;
use uuid::Uuid;

use super::{
    Answer, Body, BoxFut, Connection, Error, Link, OAuth, Provider, Pushed, Revoke, header_text,
    payload_text, request_if_match,
};
use crate::changes::Changes;
use crate::params::{self, Params};
use crate::routes::calendar;
use crate::routes::tasks::{self, Ws};
use crate::{auth, time};

pub(crate) mod events;

const API: &str = "https://www.googleapis.com/calendar/v3";
const UNREACHABLE: &str = "Google Calendar could not be reached.";
const TASK_PROPERTY: &str = "aquamarine_task_id";
const SIGN_IN_AGAIN: &str = "Google Calendar needs you to sign in again.";

/// Where the API is; the flow test runs its own.
fn api() -> String {
    #[cfg(test)]
    if let Some(base) = events::tests::API_BASE.get() {
        return base.clone();
    }
    API.into()
}

/// `Google::Apis::Error`'s message: the error body's message, else the
/// status.
fn message(answer: &Answer) -> String {
    answer.body["error"]["message"]
        .as_str()
        .filter(|m| !m.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("Google Calendar answered {}", answer.status))
}

fn failure(answer: &Answer) -> Error {
    Error::Provider(message(answer))
}

/// What an answer from Google means for the request.
#[derive(Debug, PartialEq)]
enum Reply {
    Done,
    /// The copy is no longer the version the request named (412).
    Changed,
    /// The id is taken (409).
    Exists,
    /// The event or its calendar is not there (404, 410).
    Gone,
    /// Too many requests.
    Wait,
    /// The connection's permissions do not cover the request.
    SignIn,
    /// The access token is no longer taken (401).
    Token,
    /// Asking again gets the same answer.
    Refused,
    /// A fault that may pass.
    Later,
}

fn reply(answer: &Answer) -> Reply {
    let error = &answer.body["error"];
    let reasons: Vec<&str> = ["errors", "details"]
        .iter()
        .filter_map(|list| error[*list].as_array())
        .flatten()
        .filter_map(|entry| entry["reason"].as_str())
        .collect();
    let any = |names: &[&str]| reasons.iter().any(|reason| names.contains(reason));
    match answer.status {
        200..300 => Reply::Done,
        401 => Reply::Token,
        404 | 410 => Reply::Gone,
        409 => Reply::Exists,
        412 => Reply::Changed,
        429 => Reply::Wait,
        403 if any(&[
            "rateLimitExceeded",
            "userRateLimitExceeded",
            "quotaExceeded",
            "dailyLimitExceeded",
            "RATE_LIMIT_EXCEEDED",
        ]) =>
        {
            Reply::Wait
        }
        403 if any(&["insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"]) => {
            Reply::SignIn
        }
        // The API is off in the server's own Google project.
        403 if any(&["accessNotConfigured", "SERVICE_DISABLED"]) => Reply::Later,
        400 | 403 => Reply::Refused,
        _ => Reply::Later,
    }
}

/// Stops the syncing until the user signs in to Google again, and answers
/// the error that says so.
async fn expire(pool: &PgPool, connection: &Connection) -> Result<Error, sqlx::Error> {
    sqlx::query("UPDATE connections SET status = 'expired', updated_at = $2 WHERE id = $1")
        .bind(connection.id)
        .bind(time::now())
        .execute(pool)
        .await?;
    Ok(Error::Provider(SIGN_IN_AGAIN.into()))
}

/// Has the next request fetch a new access token, or the user sign in again
/// when there is no way to.
async fn renew_token(pool: &PgPool, connection: &Connection) -> Result<Error, sqlx::Error> {
    let refreshes = connection
        .refresh_token
        .as_deref()
        .is_some_and(|t| !params::blank(t));
    if !refreshes {
        return expire(pool, connection).await;
    }
    sqlx::query("UPDATE connections SET expires_at = $2, updated_at = $2 WHERE id = $1")
        .bind(connection.id)
        .bind(time::now())
        .execute(pool)
        .await?;
    Ok(Error::Provider(
        "Google Calendar did not accept the access token.".into(),
    ))
}

/// The error of a failed answer, with the connection marked when it is what
/// has to change.
async fn refused(
    pool: &PgPool,
    connection: &Connection,
    answer: &Answer,
) -> Result<Error, sqlx::Error> {
    match reply(answer) {
        Reply::SignIn => expire(pool, connection).await,
        Reply::Token => renew_token(pool, connection).await,
        _ => Ok(failure(answer)),
    }
}

/// `Client#calendar_id`.
fn calendar_id(connection: &Connection) -> String {
    let value = connection.setting("calendar_id");
    let id = if value.is_null() {
        String::new()
    } else {
        params::to_s(&value)
    };
    if params::blank(&id) {
        "primary".into()
    } else {
        id
    }
}

/// The URL of `calendars/<calendar>/events` plus `more` path segments.
fn events_url(calendar: &str, more: &[&str]) -> String {
    let mut url = Url::parse(&api()).expect("fixed URL");
    if let Ok(mut segments) = url.path_segments_mut() {
        segments.push("calendars").push(calendar).push("events");
        for segment in more {
            segments.push(segment);
        }
    }
    url.to_string()
}

fn iso8601(at: NaiveDateTime) -> String {
    at.format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// `Client#list_events`: every page, with the next sync token. A stored
/// token that expired (410) falls back to a full listing.
async fn list_events(
    pool: &PgPool,
    connection: &Connection,
    calendar: &str,
    sync_token: Option<&str>,
) -> Result<(Vec<Value>, Option<String>), Error> {
    let now = time::now();
    let mut events = Vec::new();
    let mut page_token: Option<String> = None;
    let mut token = None;
    loop {
        let mut url = Url::parse(&events_url(calendar, &[])).expect("built URL");
        {
            let mut query = url.query_pairs_mut();
            if let Some(page) = &page_token {
                query.append_pair("pageToken", page);
            }
            query
                .append_pair("singleEvents", "true")
                .append_pair("maxResults", "250")
                .append_pair("showDeleted", "true");
            match sync_token {
                Some(sync) => {
                    query.append_pair("syncToken", sync);
                }
                None => {
                    query
                        .append_pair("timeMin", &iso8601(now - TimeDelta::days(30)))
                        .append_pair("timeMax", &iso8601(now + TimeDelta::days(90)));
                }
            }
        }
        let answer = send(connection, "GET", url.to_string(), Body::Empty).await?;
        if !answer.success() {
            if sync_token.is_some() && answer.status == 410 {
                return Box::pin(list_events(pool, connection, calendar, None)).await;
            }
            return Err(refused(pool, connection, &answer).await?);
        }
        if let Some(items) = answer.body.get("items").and_then(Value::as_array) {
            events.extend(items.iter().cloned());
        }
        if let Some(next) = answer.body.get("nextSyncToken").and_then(Value::as_str) {
            token = Some(next.to_string());
        }
        page_token = answer
            .body
            .get("nextPageToken")
            .and_then(Value::as_str)
            .map(str::to_string);
        if page_token.is_none() {
            break;
        }
    }
    Ok((events, token))
}

async fn send(
    connection: &Connection,
    method: &'static str,
    url: String,
    body: Body,
) -> Result<Answer, Error> {
    send_if_match(connection, method, url, body, None).await
}

async fn send_if_match(
    connection: &Connection,
    method: &'static str,
    url: String,
    body: Body,
    version: Option<String>,
) -> Result<Answer, Error> {
    let token = Some(connection.access());
    request_if_match(method, url, token, body, UNREACHABLE, version).await
}

/// `Sync#pull`, after the changes waiting to go out are sent.
async fn pull(pool: &PgPool, ws: &Ws, connection: Connection) -> Result<(), Error> {
    let Some(mut lease) = events::Lease::take(pool, connection.id).await? else {
        events::sync_later(pool, connection.id, 30).await?;
        return Ok(());
    };
    let pulled = pull_leased(pool, ws, connection.id, &mut lease).await;
    lease.release(pool).await?;
    pulled
}

async fn pull_leased(
    pool: &PgPool,
    ws: &Ws,
    id: Uuid,
    lease: &mut events::Lease,
) -> Result<(), Error> {
    // Read under the lease: the sync before this one moved the cursor.
    let Some(connection) = Connection::load(pool, id).await? else {
        return Ok(());
    };
    let mut unsent = None;
    if events::enabled(&connection) {
        match events::flush(pool, ws, &connection, lease).await? {
            events::Flushed::Done => {}
            events::Flushed::Failed(message) => unsent = Some(message),
            events::Flushed::Lost => return Ok(()),
        }
    }
    let Some(connection) = Connection::load(pool, id).await? else {
        return Ok(());
    };
    let connection = connection.ensure_fresh(pool).await?;
    let calendar = calendar_id(&connection);
    // A cursor reads the calendar it came from only.
    let cursor = connection
        .cursor()
        .filter(|_| connection.cursor_calendar_id.as_deref() == Some(calendar.as_str()));
    let (events, token) = list_events(pool, &connection, &calendar, cursor).await?;
    for event in &events {
        if !lease.renew(pool).await? {
            return Ok(());
        }
        apply_remote(pool, ws, &connection, &calendar, event).await?;
    }
    sqlx::query(
        "UPDATE connections SET status = 'connected', last_error = NULL, last_synced_at = $2, \
         sync_cursor = $3, cursor_calendar_id = $4, updated_at = $2 WHERE id = $1",
    )
    .bind(id)
    .bind(time::now())
    .bind(token.as_deref().or(cursor))
    .bind(&calendar)
    .execute(pool)
    .await?;
    ensure_watch(pool, &connection, &calendar).await?;
    match unsent {
        Some(message) => Err(Error::Provider(message)),
        None => Ok(()),
    }
}

/// `Sync#ensure_watch`: a push channel, renewed a day before it expires and
/// when another calendar is picked, when the server is reachable over
/// https; polling covers the rest.
async fn ensure_watch(pool: &PgPool, connection: &Connection, calendar: &str) -> Result<(), Error> {
    let origin = crate::site::origin();
    if !origin.starts_with("https:") {
        return Ok(());
    }
    let settings = &connection.settings;
    let expires_at = settings["channel_expires_at"]
        .as_str()
        .and_then(|t| time::parse_time(t, Tz::UTC));
    if settings["channel_calendar"] == calendar
        && expires_at.is_some_and(|at| at > time::now() + TimeDelta::days(1))
    {
        return Ok(());
    }
    let channel_id = Uuid::new_v4().to_string();
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes)
        .map_err(|_| Error::Provider("No randomness for the channel token.".into()))?;
    let token = crate::auth::hex(&bytes);
    let address = format!("{origin}/integrations/google_calendar/notifications");
    let answer = send(
        connection,
        "POST",
        events_url(calendar, &["watch"]),
        Body::Json(json!({
            "id": channel_id,
            "type": "web_hook",
            "address": address,
            "token": token,
        })),
    )
    .await?;
    if !answer.success() {
        // Google sends no notifications for some shared calendars.
        if answer.body["error"]["errors"][0]["reason"] == "pushNotSupportedForRequestedResource" {
            return Ok(());
        }
        return Err(refused(pool, connection, &answer).await?);
    }
    let resource_id = answer
        .body
        .get("resourceId")
        .cloned()
        .unwrap_or(Value::Null);
    let expiration_ms = answer
        .body
        .get("expiration")
        .and_then(params::integer)
        .unwrap_or(0);
    let expires = chrono::DateTime::from_timestamp(expiration_ms / 1000, 0)
        .map(|t| t.naive_utc())
        .unwrap_or_default();
    connection
        .merge_settings(
            pool,
            &json!({
                "channel_id": channel_id,
                "channel_token": token,
                "channel_resource_id": resource_id,
                "channel_expires_at": iso8601(expires),
                "channel_calendar": calendar,
            }),
        )
        .await?;
    if params::present(&settings["channel_id"]) {
        let resource = settings["channel_resource_id"].clone();
        stop(connection, &settings["channel_id"], resource).await?;
    }
    Ok(())
}

/// `Client#stop`: a refused stop is ignored.
async fn stop(
    connection: &Connection,
    channel_id: &Value,
    resource_id: Value,
) -> Result<(), Error> {
    let answer = send(
        connection,
        "POST",
        format!("{}/channels/stop", api()),
        Body::Json(json!({ "id": channel_id, "resourceId": resource_id })),
    )
    .await?;
    if answer.success() || (400..500).contains(&answer.status) {
        Ok(())
    } else {
        Err(failure(&answer))
    }
}

/// `Sync#push`: scheduled open tasks become events when `push_tasks` is
/// on; a task that is deleted, unscheduled or done loses its event. A
/// calendar event's change is sent from the outbox its write filled.
async fn push(
    pool: &PgPool,
    ws: &Ws,
    connection: Connection,
    pushed: &Pushed,
) -> Result<(), Error> {
    if pushed.record_type == "CalendarEvent" {
        return events::push(pool, ws, connection).await;
    }
    if pushed.record_type != "Task" {
        return Ok(());
    }
    if !params::boolean(&connection.setting("push_tasks")).unwrap_or(false) {
        return Ok(());
    }
    let connection = connection.ensure_fresh(pool).await?;
    let mut conn = pool.acquire().await?;
    let link = Link::for_record(&mut conn, connection.id, "Task", pushed.record_id).await?;
    let calendar = link
        .as_ref()
        .and_then(|link| link.external_calendar_id.clone())
        .unwrap_or_else(|| calendar_id(&connection));
    let task = if pushed.action == "deleted" {
        None
    } else {
        match tasks::find(&mut conn, ws, &pushed.record_id.to_string()).await {
            Ok(task) => Some(task),
            Err(_) => return Ok(()),
        }
    };
    let schedulable = task
        .as_ref()
        .filter(|t| t.f.scheduled_at.is_some() && !t.closed());
    let Some(task) = schedulable else {
        let Some(link) = link else {
            return Ok(());
        };
        delete_event(&connection, &calendar, &link.external_id).await?;
        Link::destroy(&mut conn, link.id).await?;
        return Ok(());
    };
    let attributes = event_attributes(task, ws);
    match link {
        Some(link) => {
            let answer = send(
                &connection,
                "PATCH",
                events_url(&calendar, &[&link.external_id]),
                Body::Json(attributes),
            )
            .await?;
            if !answer.success() {
                return Err(failure(&answer));
            }
            Link::touch(&mut conn, link.id, false, None).await?;
        }
        None => {
            let answer = send(
                &connection,
                "POST",
                events_url(&calendar, &[]),
                Body::Json(attributes),
            )
            .await?;
            if !answer.success() {
                return Err(failure(&answer));
            }
            let id = answer
                .body
                .get("id")
                .filter(|v| !v.is_null())
                .map(params::to_s)
                .unwrap_or_default();
            let link = Link::create(&mut conn, &connection, "Task", task.id, &id, false).await?;
            sqlx::query("UPDATE sync_links SET external_calendar_id = $2 WHERE id = $1")
                .bind(link)
                .bind(&calendar)
                .execute(&mut *conn)
                .await?;
        }
    }
    Ok(())
}

/// `Client#delete_event`: an event already gone (404, 410) is fine.
async fn delete_event(connection: &Connection, calendar: &str, id: &str) -> Result<(), Error> {
    let url = events_url(calendar, &[id]);
    let answer = send(connection, "DELETE", url, Body::Empty).await?;
    if answer.success() || matches!(answer.status, 404 | 410) {
        Ok(())
    } else {
        Err(failure(&answer))
    }
}

/// `Sync#event_attributes`.
fn event_attributes(task: &tasks::Stored, ws: &Ws) -> Value {
    let start = task.f.scheduled_at.map(iso8601);
    let end = task.scheduled_end(ws).map(iso8601);
    let mut event = Map::new();
    event.insert("summary".into(), json!(task.f.title));
    if let Some(notes) = task.f.notes.as_deref().filter(|n| !params::blank(n)) {
        event.insert("description".into(), json!(notes));
    }
    event.insert("start".into(), json!({ "dateTime": start }));
    event.insert("end".into(), json!({ "dateTime": end }));
    event.insert(
        "extendedProperties".into(),
        json!({ "private": { TASK_PROPERTY: task.id.to_string() } }),
    );
    Value::Object(event)
}

/// `Sync#times_for`: an all-day event's dates are midnights in `zone`.
fn times_for(event: &Value, zone: Tz) -> (Option<NaiveDateTime>, Option<NaiveDateTime>, bool) {
    let part = |key: &str, field: &str| {
        event
            .get(key)
            .and_then(|p| p.get(field))
            .and_then(Value::as_str)
            .map(str::to_string)
    };
    match part("start", "date") {
        Some(date) => (
            time::parse_time(&date, zone),
            part("end", "date").and_then(|d| time::parse_time(&d, zone)),
            true,
        ),
        None => (
            part("start", "dateTime").and_then(|t| time::parse_time(&t, zone)),
            part("end", "dateTime").and_then(|t| time::parse_time(&t, zone)),
            false,
        ),
    }
}

fn text(value: Option<&Value>) -> Option<String> {
    value.filter(|v| !v.is_null()).map(params::to_s)
}

/// `Sync#apply_remote`, for an event of `calendar`. A version already
/// applied or sent is skipped, and a field changed here and not sent yet
/// keeps its value.
async fn apply_remote(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    calendar: &str,
    event: &Value,
) -> Result<(), Error> {
    let external_id = text(event.get("id")).unwrap_or_default();
    let etag = text(event.get("etag"));
    let mut tx = pool.begin().await?;
    if events::in_flight(&mut tx, connection.id, &external_id).await? {
        return Ok(());
    }
    let mut changes = Changes::new(ws.account_id);
    changes.skip_sync(&connection.provider);
    let link = Link::by_external(&mut tx, connection.id, &external_id).await?;
    let record = match &link {
        Some(link) => link
            .record(&mut tx)
            .await?
            .map(|(kind, id)| (kind.to_string(), id)),
        None => None,
    };
    let local = match &record {
        Some((kind, id)) if kind == "CalendarEvent" => {
            // Deleted here since the line above.
            let Some(local) = events::lock(&mut tx, connection.id, *id).await? else {
                return Ok(());
            };
            Some(local)
        }
        _ => None,
    };
    if local.is_some()
        && etag.is_some()
        && link.as_ref().is_some_and(|l| l.external_version == etag)
    {
        return Ok(());
    }

    if event.get("status").and_then(Value::as_str) == Some("cancelled") {
        match (&record, &link) {
            (Some((_, id)), _) if local.as_ref().is_some_and(|l| l.outlives) => {
                events::keep_here(&mut tx, connection.id, *id).await?;
            }
            (Some((kind, id)), _) if kind == "CalendarEvent" => {
                calendar::destroy_event(
                    &mut tx,
                    &mut changes,
                    ws.account_id,
                    ws.zone,
                    &id.to_string(),
                    None,
                )
                .await?;
                Link::destroy_for(&mut tx, "CalendarEvent", *id).await?;
            }
            (Some((kind, id)), Some(link)) if kind == "Task" => {
                // Rails unschedules the task without skip_sync, so this
                // change is pushed. Whoever cancelled the event caused it, so
                // a workflow it starts has the provider's limited reach.
                let mut pushed = Changes::new(ws.account_id);
                pushed.by_provider(&connection.provider);
                let before = tasks::find_for_update(&mut tx, ws, &id.to_string()).await?;
                let mut task = before.clone();
                task.f.scheduled_at = None;
                tasks::save(&mut tx, &mut pushed, ws, &before, task, None).await?;
                Link::destroy(&mut tx, link.id).await?;
                let more = pushed.save(&mut tx).await?;
                let mut events = changes.save(&mut tx).await?;
                events.extend(more);
                tx.commit().await?;
                events.send(pool);
                return Ok(());
            }
            _ => {}
        }
        let events = changes.save(&mut tx).await?;
        tx.commit().await?;
        events.send(pool);
        return Ok(());
    }

    let zone = local.as_ref().and_then(|l| l.zone).unwrap_or(ws.zone);
    let (Some(starts), Some(ends), all_day) = times_for(event, zone) else {
        return Ok(());
    };

    match &record {
        Some((kind, id)) if kind == "Task" => {
            let before = tasks::find_for_update(&mut tx, ws, &id.to_string()).await?;
            let mut task = before.clone();
            let minutes = ((ends - starts).num_seconds() as f64 / 60.0).round() as i64;
            task.f.scheduled_at = Some(starts);
            task.f.duration_minutes = Some(minutes.max(1));
            tasks::save(&mut tx, &mut changes, ws, &before, task, None).await?;
            if let Some(link) = &link {
                Link::touch(&mut tx, link.id, true, None).await?;
            }
        }
        _ if event
            .get("extendedProperties")
            .and_then(|p| p.get("private"))
            .and_then(|p| p.get(TASK_PROPERTY))
            .is_some_and(|v| !v.is_null()) =>
        {
            // Pushed by another Aquamarine install of the same account.
        }
        _ if link.is_none()
            && events::relink(&mut tx, connection, calendar, &external_id, &etag).await? => {}
        _ => {
            let summary = text(event.get("summary")).filter(|s| !params::blank(s));
            let meeting_url = text(event.get("hangoutLink")).or_else(|| {
                text(
                    event
                        .get("conferenceData")
                        .and_then(|c| c.get("entryPoints"))
                        .and_then(|e| e.get(0))
                        .and_then(|e| e.get("uri")),
                )
            });
            let mut fields = Map::new();
            fields.insert(
                "title".into(),
                json!(summary.unwrap_or_else(|| "(No title)".into())),
            );
            fields.insert("starts_at".into(), json!(time_param(starts)));
            fields.insert("ends_at".into(), json!(time_param(ends)));
            fields.insert("all_day".into(), json!(all_day));
            fields.insert("location".into(), json!(text(event.get("location"))));
            fields.insert("meeting_url".into(), json!(meeting_url));
            fields.insert("description".into(), json!(text(event.get("description"))));
            let id = match (&record, &local) {
                (Some((_, id)), Some(local)) => {
                    local.keep(&mut fields);
                    if !fields.is_empty() {
                        calendar::update_event(
                            &mut tx,
                            &mut changes,
                            ws.account_id,
                            ws.zone,
                            &id.to_string(),
                            &Params(fields),
                            None,
                        )
                        .await?;
                    }
                    *id
                }
                _ => {
                    let saved = calendar::create_event(
                        &mut tx,
                        &mut changes,
                        ws.account_id,
                        ws.zone,
                        &Params(fields),
                        Some(("google".into(), None)),
                        None,
                    )
                    .await?;
                    saved["id"]
                        .as_str()
                        .and_then(|s| Uuid::parse_str(s).ok())
                        .ok_or_else(|| Error::Provider("The event was not saved.".into()))?
                }
            };
            let link_id = match &link {
                Some(link) => link.id,
                None => {
                    Link::create(&mut tx, connection, "CalendarEvent", id, &external_id, true)
                        .await?
                }
            };
            // The link of a record that is gone moves to the new event.
            sqlx::query(
                "UPDATE sync_links SET record_type = 'CalendarEvent', record_id = $2, \
                 external_version = COALESCE($3, external_version), external_calendar_id = $4, \
                 pulled_at = $5, updated_at = $5 WHERE id = $1",
            )
            .bind(link_id)
            .bind(id)
            .bind(&etag)
            .bind(calendar)
            .bind(time::now())
            .execute(&mut *tx)
            .await?;
        }
    }
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(pool);
    Ok(())
}

/// A UTC time as the calendar helpers' `starts_at` and `ends_at` read it.
fn time_param(at: NaiveDateTime) -> String {
    at.format("%Y-%m-%dT%H:%M:%S%.6fZ").to_string()
}

/// Google signs nothing: the channel id and token must match a stored
/// connection.
async fn signed(pool: &PgPool, headers: &HeaderMap) -> Result<bool, sqlx::Error> {
    let channel = String::from_utf8_lossy(header_text(headers, "x-goog-channel-id")).into_owned();
    let token = header_text(headers, "x-goog-channel-token");
    let stored: Option<Value> = sqlx::query(
        "SELECT settings FROM connections WHERE provider = 'google_calendar' \
         AND settings->>'channel_id' = $1 ORDER BY id LIMIT 1",
    )
    .bind(&channel)
    .fetch_optional(pool)
    .await?
    .map(|row| row.try_get("settings"))
    .transpose()?;
    Ok(stored.is_some_and(|settings| {
        let expected = settings
            .get("channel_token")
            .map(params::to_s)
            .unwrap_or_default();
        auth::constant_time_eq(expected.as_bytes(), token)
    }))
}

const KEY: &str = "google_calendar";

const OAUTH: OAuth = OAuth {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    revoke: Revoke::Token("https://oauth2.googleapis.com/revoke"),
    authorize_params: &[
        ("response_type", "code"),
        // Reads and writes events, and lists the calendars to pick from.
        (
            "scope",
            "https://www.googleapis.com/auth/calendar.events \
             https://www.googleapis.com/auth/calendar.calendarlist.readonly",
        ),
        ("access_type", "offline"),
        ("prompt", "consent"),
        ("include_granted_scopes", "true"),
    ],
    redirect: true,
    pkce: true,
    grant_type: true,
    ok_field: false,
    team: false,
    label: "Google",
};

pub(crate) struct Google;

impl Provider for Google {
    fn key(&self) -> &'static str {
        KEY
    }

    fn oauth(&self) -> &'static OAuth {
        &OAUTH
    }

    fn verify<'a>(
        &'a self,
        pool: &'a PgPool,
        headers: &'a HeaderMap,
        _body: &'a [u8],
    ) -> BoxFut<'a, Result<bool, sqlx::Error>> {
        Box::pin(signed(pool, headers))
    }

    fn pull<'a>(
        &'a self,
        pool: &'a PgPool,
        ws: &'a Ws,
        connection: Connection,
    ) -> BoxFut<'a, Result<(), Error>> {
        Box::pin(pull(pool, ws, connection))
    }

    fn push<'a>(
        &'a self,
        pool: &'a PgPool,
        ws: &'a Ws,
        connection: Connection,
        pushed: &'a Pushed,
    ) -> BoxFut<'a, Result<(), Error>> {
        Box::pin(push(pool, ws, connection, pushed))
    }

    fn recipients<'a>(
        &'a self,
        pool: &'a PgPool,
        payload: &'a Value,
    ) -> BoxFut<'a, Result<Vec<Connection>, sqlx::Error>> {
        Box::pin(async move {
            Connection::all(
                pool,
                "provider = 'google_calendar' AND settings->>'channel_id' = $1 \
                 AND status IN ('connected', 'error')",
                &[payload_text(payload.get("channel_id"))],
            )
            .await
        })
    }
}
