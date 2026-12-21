//! Google Calendar API v3 (`Integrations::GoogleCalendar::Client` and
//! `Sync`): events come in as calendar events, scheduled tasks go out as
//! events, and a push channel is kept when the server is reachable over
//! https.
use axum::http::HeaderMap;
use chrono::{NaiveDateTime, TimeDelta};
use serde_json::{Map, Value, json};
use sqlx::{PgPool, Row};
use url::Url;
use uuid::Uuid;

use super::{
    Answer, Body, BoxFut, Connection, Error, Link, OAuth, Provider, Pushed, Revoke, header_text,
    payload_text, request,
};
use crate::changes::Changes;
use crate::params::{self, Params};
use crate::routes::calendar;
use crate::routes::tasks::{self, Ws};
use crate::{auth, time};

const API: &str = "https://www.googleapis.com/calendar/v3";
const UNREACHABLE: &str = "Google Calendar could not be reached.";
const TASK_PROPERTY: &str = "aquamarine_task_id";

/// `Google::Apis::Error`'s message: the error body's message, else the
/// status.
fn failure(answer: &Answer) -> Error {
    let message = answer
        .body
        .get("error")
        .and_then(|e| e.get("message"))
        .and_then(Value::as_str)
        .filter(|m| !m.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("Google Calendar answered {}", answer.status));
    Error::Provider(message)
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

/// The URL of `calendars/<id>/events` plus `more` path segments.
fn events_url(connection: &Connection, more: &[&str]) -> String {
    let mut url = Url::parse(API).expect("fixed URL");
    if let Ok(mut segments) = url.path_segments_mut() {
        segments
            .push("calendars")
            .push(&calendar_id(connection))
            .push("events");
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
    connection: &Connection,
    sync_token: Option<&str>,
) -> Result<(Vec<Value>, Option<String>), Error> {
    let now = time::now();
    let mut events = Vec::new();
    let mut page_token: Option<String> = None;
    let mut token = None;
    loop {
        let mut url = Url::parse(&events_url(connection, &[])).expect("built URL");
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
        let answer = request(
            "GET",
            url.to_string(),
            Some(connection.access()),
            Body::Empty,
            UNREACHABLE,
        )
        .await?;
        if !answer.success() {
            if sync_token.is_some() && answer.status == 410 {
                return Box::pin(list_events(connection, None)).await;
            }
            return Err(failure(&answer));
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
    request(method, url, Some(connection.access()), body, UNREACHABLE).await
}

/// `Sync#pull`.
async fn pull(pool: &PgPool, ws: &Ws, connection: Connection) -> Result<(), Error> {
    let connection = connection.ensure_fresh(pool).await?;
    let (events, token) = list_events(&connection, connection.cursor()).await?;
    for event in &events {
        apply_remote(pool, ws, &connection, event).await?;
    }
    let cursor = token.or_else(|| connection.sync_cursor.clone());
    connection.mark_synced(pool, cursor.as_deref()).await?;
    ensure_watch(pool, &connection).await
}

/// `Sync#ensure_watch`: a push channel, renewed a day before it expires,
/// when the server is reachable over https; polling covers the rest.
async fn ensure_watch(pool: &PgPool, connection: &Connection) -> Result<(), Error> {
    let origin = crate::site::origin();
    if !origin.starts_with("https:") {
        return Ok(());
    }
    // The settings as `mark_synced!` left them.
    let Some(connection) = Connection::load(pool, connection.id).await? else {
        return Ok(());
    };
    let expires_at = connection
        .settings
        .get("channel_expires_at")
        .and_then(Value::as_str)
        .and_then(|t| time::parse_time(t, chrono_tz::Tz::UTC));
    if expires_at.is_some_and(|at| at > time::now() + TimeDelta::days(1)) {
        return Ok(());
    }
    let channel_id = Uuid::new_v4().to_string();
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes)
        .map_err(|_| Error::Provider("No randomness for the channel token.".into()))?;
    let token = crate::auth::hex(&bytes);
    let address = format!("{origin}/integrations/google_calendar/notifications");
    let answer = send(
        &connection,
        "POST",
        events_url(&connection, &["watch"]),
        Body::Json(json!({
            "id": channel_id,
            "type": "web_hook",
            "address": address,
            "token": token,
        })),
    )
    .await?;
    if !answer.success() {
        return Err(failure(&answer));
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
    let mut settings = connection.settings.as_object().cloned().unwrap_or_default();
    let old_channel = settings.get("channel_id").cloned();
    let old_resource = settings.get("channel_resource_id").cloned();
    settings.insert("channel_id".into(), json!(channel_id));
    settings.insert("channel_token".into(), json!(token));
    settings.insert("channel_resource_id".into(), resource_id);
    settings.insert("channel_expires_at".into(), json!(iso8601(expires)));
    connection
        .save_settings(pool, &Value::Object(settings))
        .await?;
    if let Some(old) = old_channel.filter(params::present) {
        stop(&connection, &old, old_resource.unwrap_or(Value::Null)).await?;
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
        format!("{API}/channels/stop"),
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
/// on; a task that is deleted, unscheduled or done loses its event.
async fn push(
    pool: &PgPool,
    ws: &Ws,
    connection: Connection,
    pushed: &Pushed,
) -> Result<(), Error> {
    if pushed.record_type != "Task" {
        return Ok(());
    }
    if !params::boolean(&connection.setting("push_tasks")).unwrap_or(false) {
        return Ok(());
    }
    let connection = connection.ensure_fresh(pool).await?;
    let mut conn = pool.acquire().await?;
    let link = Link::for_record(&mut conn, connection.id, "Task", pushed.record_id).await?;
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
        delete_event(&connection, &link.external_id).await?;
        Link::destroy(&mut conn, link.id).await?;
        return Ok(());
    };
    let attributes = event_attributes(task, ws);
    match link {
        Some(link) => {
            let answer = send(
                &connection,
                "PATCH",
                events_url(&connection, &[&link.external_id]),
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
                events_url(&connection, &[]),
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
            Link::create(&mut conn, &connection, "Task", task.id, &id, false).await?;
        }
    }
    Ok(())
}

/// `Client#delete_event`: an event already gone (404, 410) is fine.
async fn delete_event(connection: &Connection, id: &str) -> Result<(), Error> {
    let answer = send(
        connection,
        "DELETE",
        events_url(connection, &[id]),
        Body::Empty,
    )
    .await?;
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

/// `Sync#times_for`: an all-day event's dates are local midnights.
fn times_for(event: &Value, ws: &Ws) -> (Option<NaiveDateTime>, Option<NaiveDateTime>, bool) {
    let part = |key: &str, field: &str| {
        event
            .get(key)
            .and_then(|p| p.get(field))
            .and_then(Value::as_str)
            .map(str::to_string)
    };
    match part("start", "date") {
        Some(date) => (
            time::parse_time(&date, ws.zone),
            part("end", "date").and_then(|d| time::parse_time(&d, ws.zone)),
            true,
        ),
        None => (
            part("start", "dateTime").and_then(|t| time::parse_time(&t, ws.zone)),
            part("end", "dateTime").and_then(|t| time::parse_time(&t, ws.zone)),
            false,
        ),
    }
}

fn text(value: Option<&Value>) -> Option<String> {
    value.filter(|v| !v.is_null()).map(params::to_s)
}

/// `Sync#apply_remote`.
async fn apply_remote(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    event: &Value,
) -> Result<(), Error> {
    let external_id = text(event.get("id")).unwrap_or_default();
    let mut tx = pool.begin().await?;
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

    if event.get("status").and_then(Value::as_str) == Some("cancelled") {
        match (&record, &link) {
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

    let (Some(starts), Some(ends), all_day) = times_for(event, ws) else {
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
            let params = Params(fields);
            let saved = match &record {
                Some((kind, id)) if kind == "CalendarEvent" => {
                    calendar::update_event(
                        &mut tx,
                        &mut changes,
                        ws.account_id,
                        ws.zone,
                        &id.to_string(),
                        &params,
                        None,
                    )
                    .await?
                }
                _ => {
                    calendar::create_event(
                        &mut tx,
                        &mut changes,
                        ws.account_id,
                        ws.zone,
                        &params,
                        Some(("google".into(), None)),
                        None,
                    )
                    .await?
                }
            };
            let link_id = match &link {
                Some(link) => link.id,
                None => {
                    let id = saved
                        .get("id")
                        .and_then(Value::as_str)
                        .and_then(|s| Uuid::parse_str(s).ok())
                        .ok_or_else(|| Error::Provider("The event was not saved.".into()))?;
                    Link::create(&mut tx, connection, "CalendarEvent", id, &external_id, true)
                        .await?
                }
            };
            let etag = text(event.get("etag"));
            Link::touch(&mut tx, link_id, true, etag.as_deref()).await?;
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
        ("scope", "https://www.googleapis.com/auth/calendar.events"),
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
                "provider = 'google_calendar' AND settings->>'channel_id' = $1",
                &[payload_text(payload.get("channel_id"))],
            )
            .await
        })
    }
}
