//! Calendar events and scheduled tasks sent to Google Calendar: tasks while
//! `push_tasks` is on, events once an admin turns on `push_events`.
//!
//! A change writes a `calendar_pushes` row in its own transaction
//! ([`record`], [`record_task`]), and [`flush`] sends the rows. A row goes
//! only when Google has the change, has refused it, or has nothing left to
//! change, so a send that fails is tried again by the push job and by every
//! pull. What is particular to tasks is in [`super::scheduled`].
//!
//! - A new event gets an id made from its own, stored before the first try,
//!   so trying again finds the first copy.
//! - An update or a delete names the version it knows (`If-Match`). When
//!   Google's copy is newer (412), it is read into Aquamarine first, except
//!   for the fields changed here, and only those are sent.
//! - A deleted, finished or unscheduled task loses its event, whatever
//!   version of it Google has.
//! - A repeating event is not sent: a pull reads single occurrences, so it
//!   would come back as separate events.
//! - The text of an end-to-end encrypted event is never sent.
use std::collections::HashMap;
use std::time::{Duration, Instant};

use chrono::{DateTime, Days, NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use serde_json::{Map, Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, PgPool, Row as _};
use url::Url;
use uuid::Uuid;

use super::{
    KEY, Reply, TASK_PROPERTY, apply_remote, calendar_id, events_url, expire, failure, message,
    reply, scheduled, send_if_match, text,
};
use crate::integrations::{Answer, Body, Connection, Error, Link, sync_later};
use crate::queue::{self, Job};
use crate::routes::connections;
use crate::routes::tasks::Ws;
use crate::{jobs, key_ring, params, time};

const EVENT: &str = "CalendarEvent";
pub(super) const TASK: &str = "Task";

pub(super) const TITLE: &str = "title";
const LOCATION: &str = "location";
/// An event's description, or a task's notes.
pub(super) const DESCRIPTION: &str = "description";
/// The start, the end and whether the event lasts all day, which Google
/// takes together.
pub(super) const TIME: &str = "time";
/// A task was finished or reopened.
pub(super) const STATUS: &str = "status";
const RECURRENCE: &str = "recurrence";
/// A change to the text of an encrypted event.
const ENCRYPTED_TEXT: &str = "encrypted_text";

/// What Google's copy holds of an event.
const FIELDS: [&str; 4] = [TITLE, LOCATION, DESCRIPTION, TIME];

const SEALED: &str = "COALESCE(btrim(e.ciphertext), '') <> ''";
const REPEATING: &str = "(e.recurrence IS NOT NULL OR e.series_id IS NOT NULL)";

/// Whether Aquamarine may write its events, or its tasks, to Google.
fn on(settings: &Value, record_type: &str) -> bool {
    let key = match record_type {
        EVENT => "push_events",
        TASK => "push_tasks",
        _ => return false,
    };
    params::boolean(&connections::setting_of(KEY, settings, key)).unwrap_or(false)
}

/// The outbox names of an event's changed fields. A change that Google's
/// copy does not hold, such as a tag or the time zone alone, has none.
fn sent_names(changed: &[&'static str]) -> Vec<&'static str> {
    let mut names = Vec::new();
    for field in changed {
        let name = match *field {
            "starts_at" | "ends_at" | "all_day" => TIME,
            name @ (TITLE | LOCATION | DESCRIPTION | RECURRENCE | ENCRYPTED_TEXT) => name,
            _ => continue,
        };
        if !names.contains(&name) {
            names.push(name);
        }
    }
    names
}

/// The outbox names of a task's changed fields. A task's location is not
/// sent, so Google's is left alone.
fn task_names(changed: &[&'static str]) -> Vec<&'static str> {
    let mut names = Vec::new();
    for field in changed {
        let name = match *field {
            "title" => TITLE,
            "notes" => DESCRIPTION,
            "scheduled_at" | "duration_minutes" => TIME,
            "status" => STATUS,
            _ => continue,
        };
        if !names.contains(&name) {
            names.push(name);
        }
    }
    names
}

/// The fields of Google's copy that `names` changes. Encrypted text covers
/// every text field, since which one changed is not known.
fn changed(names: &[String]) -> Vec<&'static str> {
    let has = |name: &str| names.iter().any(|n| n == name);
    FIELDS
        .into_iter()
        .filter(|field| has(field) || (*field != TIME && has(ENCRYPTED_TEXT)))
        .collect()
}

/// The changed fields that can be sent, and those an encrypted event keeps.
fn sendable(names: &[String], sealed: bool) -> (Vec<&'static str>, Vec<&'static str>) {
    changed(names)
        .into_iter()
        .partition(|field| !sealed || *field == TIME)
}

const ID_PREFIX: &str = "aq";
/// Not read by [`own_event`], so a task's event is never taken for an event.
const TASK_ID_PREFIX: &str = "aqt";

/// The Google id of an event made here: base32hex digits only, as Google
/// asks. `copy` counts the ids Google has used up by deleting their events.
fn own_id(record_type: &str, account: Uuid, record: Uuid, copy: u32) -> String {
    let prefix = if record_type == TASK {
        TASK_ID_PREFIX
    } else {
        ID_PREFIX
    };
    let id = format!("{prefix}{}{}", account.simple(), record.simple());
    if copy == 0 { id } else { format!("{id}{copy}") }
}

/// The event of `account` that [`own_id`] made `id` for.
pub(super) fn own_event(account: Uuid, id: &str) -> Option<Uuid> {
    let rest = id
        .strip_prefix(ID_PREFIX)?
        .strip_prefix(&account.simple().to_string())?;
    let (event, copy) = rest.split_at_checked(32)?;
    copy.bytes()
        .all(|b| b.is_ascii_digit())
        .then(|| Uuid::parse_str(event).ok())
        .flatten()
}

/// Writes the outbox row of an event change, in the change's transaction.
/// While `push_events` is off, only an edit of an event Google has, or is
/// being given, gets one, and it is not sent until the setting is on. A
/// delete made meanwhile is never sent.
pub(crate) async fn record(
    conn: &mut PgConnection,
    account: Uuid,
    event: Uuid,
    action: &str,
    changed: &[&'static str],
) -> Result<(), sqlx::Error> {
    // A new event is sent whole.
    let fields = if action == "created" {
        Vec::new()
    } else {
        sent_names(changed)
    };
    if action == "updated" && fields.is_empty() {
        return Ok(());
    }
    let Some(target) = Target::find(conn, account, EVENT, event).await? else {
        return Ok(());
    };
    let stored = if on(&target.settings, EVENT) {
        action == "created" || target.known()
    } else {
        match action {
            "updated" => target.known(),
            // Undoes a delete that still waits, which would be sent.
            "created" => target.waiting.as_deref() == Some("deleted"),
            _ => false,
        }
    };
    if stored {
        target.store(conn, action, &fields).await?;
    }
    Ok(())
}

/// Writes the outbox row of a task change, in the change's transaction. A
/// task Google has, or is being given, gets one even while `push_tasks` is
/// off, so a pull leaves alone what was changed here; it is not sent until
/// the setting is on. Any change to another scheduled task gives it an event,
/// except one `pulled` from Todoist.
pub(crate) async fn record_task(
    conn: &mut PgConnection,
    account: Uuid,
    task: Uuid,
    action: &str,
    changed: &[&'static str],
    pulled: bool,
) -> Result<(), sqlx::Error> {
    let Some(target) = Target::find(conn, account, TASK, task).await? else {
        return Ok(());
    };
    if target.known() {
        let fields = if action == "created" {
            Vec::new()
        } else {
            task_names(changed)
        };
        if action != "updated" || !fields.is_empty() {
            target.store(conn, action, &fields).await?;
        }
        return Ok(());
    }
    if pulled || action == "deleted" || !on(&target.settings, TASK) {
        return Ok(());
    }
    let open: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM tasks WHERE id = $1 AND scheduled_at IS NOT NULL \
         AND status NOT IN ('done', 'wont_do'))",
    )
    .bind(task)
    .fetch_one(&mut *conn)
    .await?;
    if open {
        target.store(conn, "created", &[]).await?;
    }
    Ok(())
}

/// Where a changed record stands with the workspace's Google connection.
struct Target {
    account: Uuid,
    record_type: &'static str,
    record: Uuid,
    connection: Uuid,
    settings: Value,
    external_id: Option<String>,
    calendar: Option<String>,
    version: Option<String>,
    /// The action of the outbox row it already has.
    waiting: Option<String>,
}

impl Target {
    async fn find(
        conn: &mut PgConnection,
        account: Uuid,
        record_type: &'static str,
        record: Uuid,
    ) -> Result<Option<Self>, sqlx::Error> {
        // Waits for a send that is storing its result, so its link is read
        // below.
        sqlx::query("SELECT 1 FROM calendar_pushes WHERE event_id = $1 FOR UPDATE")
            .bind(record)
            .execute(&mut *conn)
            .await?;
        let row = sqlx::query(
            "SELECT c.id, c.settings, l.external_id, l.external_calendar_id, l.external_version, \
             p.action AS waiting FROM connections c \
             LEFT JOIN sync_links l ON l.connection_id = c.id \
             AND l.record_type = $4 AND l.record_id = $2 \
             LEFT JOIN calendar_pushes p ON p.connection_id = c.id AND p.event_id = $2 \
             WHERE c.account_id = $1 AND c.provider = $3",
        )
        .bind(account)
        .bind(record)
        .bind(KEY)
        .bind(record_type)
        .fetch_optional(&mut *conn)
        .await?;
        let Some(row) = row else {
            return Ok(None);
        };
        Ok(Some(Self {
            account,
            record_type,
            record,
            connection: row.try_get("id")?,
            settings: row.try_get("settings")?,
            external_id: row.try_get("external_id")?,
            calendar: row.try_get("external_calendar_id")?,
            version: row.try_get("external_version")?,
            waiting: row.try_get("waiting")?,
        }))
    }

    /// Whether Google has the record or is being given it.
    fn known(&self) -> bool {
        self.external_id.is_some() || self.waiting.is_some()
    }

    async fn store(
        self,
        conn: &mut PgConnection,
        action: &str,
        fields: &[&'static str],
    ) -> Result<(), sqlx::Error> {
        let deleted = action == "deleted";
        let now = time::now();
        let mut edited_off = Map::new();
        if self.record_type == EVENT && !on(&self.settings, EVENT) {
            let at = now.and_utc().timestamp_millis();
            edited_off.extend(fields.iter().map(|f| (f.to_string(), json!(at))));
        }
        sqlx::query(
            "INSERT INTO calendar_pushes AS p (account_id, connection_id, event_id, action, fields, \
             external_id, external_calendar_id, external_version, created_at, updated_at, record_type, \
             edited_off) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10, $11) \
             ON CONFLICT (connection_id, event_id) DO UPDATE SET \
             action = CASE WHEN EXCLUDED.action = 'updated' THEN p.action ELSE EXCLUDED.action END, \
             fields = ARRAY(SELECT DISTINCT unnest(p.fields || EXCLUDED.fields)), \
             edited_off = (p.edited_off - EXCLUDED.fields) || EXCLUDED.edited_off, \
             external_id = COALESCE(EXCLUDED.external_id, p.external_id), \
             external_calendar_id = COALESCE(EXCLUDED.external_calendar_id, p.external_calendar_id), \
             external_version = COALESCE(EXCLUDED.external_version, p.external_version), \
             revision = p.revision + 1, refused = NULL, updated_at = EXCLUDED.updated_at",
        )
        .bind(self.account)
        .bind(self.connection)
        .bind(self.record)
        .bind(action)
        .bind(fields)
        .bind(self.external_id.filter(|_| deleted))
        .bind(self.calendar.filter(|_| deleted))
        .bind(self.version.filter(|_| deleted))
        .bind(now)
        .bind(self.record_type)
        .bind(Value::Object(edited_off))
        .execute(&mut *conn)
        .await?;
        if deleted {
            // Never tried, so Google has nothing to delete.
            sqlx::query(
                "DELETE FROM calendar_pushes WHERE connection_id = $1 AND event_id = $2 \
                 AND external_id IS NULL",
            )
            .bind(self.connection)
            .bind(self.record)
            .execute(&mut *conn)
            .await?;
        }
        Ok(())
    }
}

const LEASE: TimeDelta = TimeDelta::minutes(5);
const RENEW: Duration = Duration::from_secs(60);

/// The right to sync a connection, which one job holds at a time. It is
/// committed rather than a lock, as no transaction stays open across a
/// request to Google.
pub(super) struct Lease {
    connection: Uuid,
    holder: Uuid,
    renewed: Instant,
}

impl Lease {
    /// `None` while another job syncs the connection.
    pub(super) async fn take(pool: &PgPool, connection: Uuid) -> Result<Option<Self>, sqlx::Error> {
        let holder = Uuid::new_v4();
        let now = time::now();
        let taken = sqlx::query(
            "UPDATE connections SET sync_lease = $2, sync_lease_until = $3 \
             WHERE id = $1 AND (sync_lease IS NULL OR sync_lease_until < $4)",
        )
        .bind(connection)
        .bind(holder)
        .bind(now + LEASE)
        .bind(now)
        .execute(pool)
        .await?;
        Ok((taken.rows_affected() > 0).then(|| Self {
            connection,
            holder,
            renewed: Instant::now(),
        }))
    }

    /// Keeps the lease through a long sync. False when it ran out and
    /// another job took it.
    pub(super) async fn renew(&mut self, pool: &PgPool) -> Result<bool, sqlx::Error> {
        if self.renewed.elapsed() < RENEW {
            return Ok(true);
        }
        let kept = sqlx::query(
            "UPDATE connections SET sync_lease_until = $3 WHERE id = $1 AND sync_lease = $2",
        )
        .bind(self.connection)
        .bind(self.holder)
        .bind(time::now() + LEASE)
        .execute(pool)
        .await?;
        self.renewed = Instant::now();
        Ok(kept.rows_affected() > 0)
    }

    pub(super) async fn release(self, pool: &PgPool) -> Result<(), sqlx::Error> {
        sqlx::query(
            "UPDATE connections SET sync_lease = NULL, sync_lease_until = NULL \
             WHERE id = $1 AND sync_lease = $2",
        )
        .bind(self.connection)
        .bind(self.holder)
        .execute(pool)
        .await?;
        Ok(())
    }
}

/// The local side of an outbox row, read with it. A task is one while it is
/// scheduled and open.
struct Event {
    title: String,
    location: Option<String>,
    description: Option<String>,
    starts_at: NaiveDateTime,
    ends_at: NaiveDateTime,
    all_day: bool,
    timezone: Option<String>,
    sealed: bool,
    repeating: bool,
    /// From a calendar feed, or standing for a task.
    foreign: bool,
    from_google: bool,
}

struct Linked {
    id: Uuid,
    external_id: String,
    version: Option<String>,
    calendar: Option<String>,
}

struct Row {
    id: Uuid,
    record_type: String,
    /// The event's id, or the task's.
    event_id: Uuid,
    action: String,
    fields: Vec<String>,
    external_id: Option<String>,
    calendar: Option<String>,
    version: Option<String>,
    revision: i32,
    settings: Value,
    event: Option<Event>,
    link: Option<Linked>,
}

impl Row {
    /// The next row of `types` to send, read with its event or task, link and
    /// settings in one statement so they agree.
    async fn next(
        pool: &PgPool,
        ws: &Ws,
        connection: Uuid,
        types: &[&str],
        tried: &[Uuid],
    ) -> Result<Option<Self>, sqlx::Error> {
        let row = sqlx::query(&format!(
            "SELECT p.id, p.record_type, p.event_id, p.action, p.fields, p.external_id, \
             p.external_calendar_id, p.external_version, p.revision, c.settings, e.id AS found, \
             e.title, e.location, e.description, e.starts_at, e.ends_at, e.all_day, e.timezone, \
             e.source, e.task_id, {SEALED} AS sealed, {REPEATING} AS repeating, \
             t.title AS task_title, t.notes, t.scheduled_at, t.duration_minutes, l.id AS link_id, \
             l.external_id AS link_external_id, l.external_version AS link_version, \
             l.external_calendar_id AS link_calendar \
             FROM calendar_pushes p JOIN connections c ON c.id = p.connection_id \
             LEFT JOIN calendar_events e ON p.record_type = 'CalendarEvent' AND e.id = p.event_id \
             LEFT JOIN tasks t ON p.record_type = 'Task' AND t.id = p.event_id \
             AND t.scheduled_at IS NOT NULL AND t.status NOT IN ('done', 'wont_do') \
             LEFT JOIN sync_links l ON l.connection_id = p.connection_id \
             AND l.record_type = p.record_type AND l.record_id = p.event_id \
             WHERE p.connection_id = $1 AND p.id <> ALL($2) \
             AND p.record_type = ANY($3) AND (p.refused IS NULL \
             OR (p.refused = 'repeating' AND NOT {REPEATING}) \
             OR (p.refused = 'encrypted' AND NOT {SEALED})) \
             ORDER BY p.attempted_at NULLS FIRST, p.created_at LIMIT 1"
        ))
        .bind(connection)
        .bind(tried)
        .bind(types)
        .fetch_optional(pool)
        .await?;
        row.map(|row| Self::from(&row, ws)).transpose()
    }

    fn from(row: &PgRow, ws: &Ws) -> Result<Self, sqlx::Error> {
        let scheduled: Option<NaiveDateTime> = row.try_get("scheduled_at")?;
        let event = match (row.try_get::<Option<Uuid>, _>("found")?, scheduled) {
            (None, None) => None,
            (None, Some(starts_at)) => {
                let minutes = row
                    .try_get::<Option<i32>, _>("duration_minutes")?
                    .map_or(ws.default_minutes, i64::from);
                Some(Event {
                    title: row.try_get("task_title")?,
                    location: None,
                    description: row.try_get("notes")?,
                    starts_at,
                    ends_at: starts_at + TimeDelta::minutes(minutes),
                    all_day: false,
                    timezone: None,
                    sealed: false,
                    repeating: false,
                    foreign: false,
                    from_google: false,
                })
            }
            (Some(_), _) => {
                let source: String = row.try_get("source")?;
                Some(Event {
                    title: row.try_get("title")?,
                    location: row.try_get("location")?,
                    description: row.try_get("description")?,
                    starts_at: row.try_get("starts_at")?,
                    ends_at: row.try_get("ends_at")?,
                    all_day: row.try_get("all_day")?,
                    timezone: row.try_get("timezone")?,
                    sealed: row.try_get("sealed")?,
                    repeating: row.try_get("repeating")?,
                    foreign: source == "feed"
                        || row.try_get::<Option<Uuid>, _>("task_id")?.is_some(),
                    from_google: source == "google",
                })
            }
        };
        let link = match row.try_get::<Option<Uuid>, _>("link_id")? {
            None => None,
            Some(id) => Some(Linked {
                id,
                external_id: row.try_get("link_external_id")?,
                version: row.try_get("link_version")?,
                calendar: row.try_get("link_calendar")?,
            }),
        };
        Ok(Self {
            id: row.try_get("id")?,
            record_type: row.try_get("record_type")?,
            event_id: row.try_get("event_id")?,
            action: row.try_get("action")?,
            fields: row.try_get("fields")?,
            external_id: row.try_get("external_id")?,
            calendar: row.try_get("external_calendar_id")?,
            version: row.try_get("external_version")?,
            revision: row.try_get("revision")?,
            settings: row.try_get("settings")?,
            event,
            link,
        })
    }

    /// Removes the row, unless the event changed again since it was read.
    async fn finish(&self, conn: &mut PgConnection) -> Result<(), sqlx::Error> {
        sqlx::query("DELETE FROM calendar_pushes WHERE id = $1 AND revision = $2")
            .bind(self.id)
            .bind(self.revision)
            .execute(&mut *conn)
            .await?;
        Ok(())
    }

    /// Keeps the row, not to be sent until the event changes again.
    async fn refuse(&self, conn: &mut PgConnection, why: &str) -> Result<(), sqlx::Error> {
        sqlx::query(
            "UPDATE calendar_pushes SET refused = $3, attempted_at = $4 \
             WHERE id = $1 AND revision = $2",
        )
        .bind(self.id)
        .bind(self.revision)
        .bind(why)
        .bind(time::now())
        .execute(&mut *conn)
        .await?;
        Ok(())
    }
}

/// `date` or `dateTime` as Google takes it. A patch clears the other one,
/// which it would keep.
fn time_part(at: NaiveDateTime, day: Option<chrono::NaiveDate>, zone: Tz, patch: bool) -> Value {
    let mut part = match day {
        Some(day) => json!({ "date": day.to_string() }),
        None => json!({ "dateTime": time::utc_text(at), "timeZone": zone.name() }),
    };
    if patch {
        for key in ["date", "dateTime", "timeZone"] {
            if part.get(key).is_none() {
                part[key] = Value::Null;
            }
        }
    }
    part
}

/// `fields` of the event as Google holds them. An all-day event's days are
/// those of its own time zone, the last one exclusive.
fn body(event: &Event, fields: &[&str], zone: Tz, patch: bool) -> Map<String, Value> {
    let mut out = Map::new();
    let filled = |text: &Option<String>| text.clone().filter(|t| !params::blank(t));
    for field in fields {
        match *field {
            TITLE => {
                out.insert("summary".into(), json!(event.title));
            }
            LOCATION | DESCRIPTION => {
                let text = filled(if *field == LOCATION {
                    &event.location
                } else {
                    &event.description
                });
                if patch || text.is_some() {
                    out.insert((*field).into(), json!(text));
                }
            }
            TIME => {
                let zone = event
                    .timezone
                    .as_deref()
                    .and_then(|z| z.parse().ok())
                    .unwrap_or(zone);
                let (first, end) = if event.all_day {
                    let last = time::date_in(event.ends_at - TimeDelta::seconds(1), zone);
                    (
                        Some(time::date_in(event.starts_at, zone)),
                        last.checked_add_days(Days::new(1)),
                    )
                } else {
                    (None, None)
                };
                out.insert(
                    "start".into(),
                    time_part(event.starts_at, first, zone, patch),
                );
                out.insert("end".into(), time_part(event.ends_at, end, zone, patch));
            }
            _ => {}
        }
    }
    out
}

/// Why a row was not sent.
enum Halt {
    /// Google will not take the event as it is.
    Refused,
    /// Tried again on the next push or sync.
    Later(String),
    /// Google asked for fewer requests.
    Wait,
    /// Google said how long to wait before the next one.
    WaitFor(String, Duration),
    /// The connection's permissions do not cover writing.
    SignIn,
    /// Google no longer takes the access token.
    Token,
    Other(Error),
}

impl From<Error> for Halt {
    fn from(error: Error) -> Self {
        match error {
            Error::Provider(message) => Halt::Later(message),
            Error::Wait(message, wait) => Halt::WaitFor(message, wait),
            // One event that cannot be saved must not stop the others.
            Error::Api(error) => Halt::Later(
                error.body()["error"]
                    .as_str()
                    .unwrap_or("Google's copy of an event could not be saved.")
                    .to_string(),
            ),
            other => Halt::Other(other),
        }
    }
}

impl From<sqlx::Error> for Halt {
    fn from(error: sqlx::Error) -> Self {
        Halt::Other(error.into())
    }
}

/// What a caller does with an answer it has no case for.
fn halt(answer: &Answer) -> Halt {
    match reply(answer) {
        Reply::Refused => Halt::Refused,
        Reply::SignIn => Halt::SignIn,
        Reply::Token => Halt::Token,
        Reply::Wait | Reply::Later if answer.wait.is_some() => failure(answer).into(),
        Reply::Wait => Halt::Wait,
        _ => Halt::Later(message(answer)),
    }
}

/// Whether a row is done with for now, or has to be read and sent again.
enum Next {
    Done,
    Again,
}

/// Google's copy of an event.
enum Copy {
    Live(Value),
    Cancelled,
    Missing,
}

/// The URL of a write that mails no guests.
fn write_url(calendar: &str, more: &[&str]) -> String {
    format!("{}?sendUpdates=none", events_url(calendar, more))
}

async fn fetch(connection: &Connection, calendar: &str, id: &str) -> Result<Copy, Halt> {
    let url = events_url(calendar, &[id]);
    let answer = send_if_match(connection, "GET", url, Body::Empty, None).await?;
    match reply(&answer) {
        Reply::Done if answer.body["status"] == "cancelled" => Ok(Copy::Cancelled),
        Reply::Done => Ok(Copy::Live(answer.body)),
        Reply::Gone => {
            // Google answers the same for a calendar that is gone or no
            // longer shared, which says nothing about the event.
            let url = format!("{}?maxResults=1", events_url(calendar, &[]));
            let answer = send_if_match(connection, "GET", url, Body::Empty, None).await?;
            match reply(&answer) {
                Reply::Done => Ok(Copy::Missing),
                _ => Err(halt(&answer)),
            }
        }
        _ => Err(halt(&answer)),
    }
}

/// How a run of [`flush`] ended.
pub(super) enum Flushed {
    Done,
    /// Some rows wait for another try, for this reason.
    Failed(String),
    /// Another job took over the connection.
    Lost,
}

/// How long one run sends before it lets the queue do other work.
const RUN: Duration = Duration::from_secs(120);
const FAILURES: usize = 3;
const PASSES: usize = 4;

/// Sends the waiting changes, oldest first. An error means the connection
/// itself cannot be used.
pub(super) async fn flush(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    lease: &mut Lease,
) -> Result<Flushed, Error> {
    let started = Instant::now();
    let types: Vec<&str> = [EVENT, TASK]
        .into_iter()
        .filter(|record_type| on(&connection.settings, record_type))
        .collect();
    let mut connection = connection.clone();
    let mut tried: Vec<Uuid> = Vec::new();
    let mut passes: HashMap<Uuid, usize> = HashMap::new();
    let mut failures = Vec::new();
    while failures.len() < FAILURES {
        if !lease.renew(pool).await? {
            return Ok(Flushed::Lost);
        }
        let Some(row) = Row::next(pool, ws, connection.id, &types, &tried).await? else {
            break;
        };
        // Turned off since the connection was read.
        if !on(&row.settings, &row.record_type) {
            tried.push(row.id);
            continue;
        }
        if started.elapsed() > RUN {
            sync_later(pool, connection.id, TimeDelta::seconds(30)).await?;
            break;
        }
        connection = connection.ensure_fresh(pool).await?;
        let mut result = send_row(pool, ws, &connection, &row).await;
        if let Ok(Next::Again) = result {
            let count = passes.entry(row.id).or_default();
            *count += 1;
            if *count < PASSES {
                continue;
            }
            result = Err(Halt::Later("The event kept changing in Google.".into()));
        }
        tried.push(row.id);
        match result {
            Ok(_) => {}
            Err(Halt::Refused) => row.refuse(&mut *pool.acquire().await?, "refused").await?,
            Err(Halt::Later(message)) => {
                // Behind the rows that were not tried yet.
                sqlx::query("UPDATE calendar_pushes SET attempted_at = $2 WHERE id = $1")
                    .bind(row.id)
                    .bind(time::now())
                    .execute(pool)
                    .await?;
                failures.push(message);
            }
            Err(Halt::Wait) => {
                sync_later(pool, connection.id, TimeDelta::seconds(300)).await?;
                break;
            }
            Err(Halt::WaitFor(message, wait)) => return Err(Error::Wait(message, wait)),
            Err(Halt::SignIn) => return Err(expire(pool, &connection).await?),
            Err(Halt::Token) => return Err(super::renew_token(pool, &connection).await?),
            Err(Halt::Other(error)) => return Err(error),
        }
    }
    Ok(match failures.into_iter().next() {
        Some(message) => Flushed::Failed(message),
        None => Flushed::Done,
    })
}

/// Sends the waiting changes for the push job of `record`, when that has one.
pub(super) async fn push(
    pool: &PgPool,
    ws: &Ws,
    connection: Connection,
    record_type: &str,
    record: Uuid,
) -> Result<(), Error> {
    if !on(&connection.settings, record_type) {
        return Ok(());
    }
    let waiting: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM calendar_pushes WHERE connection_id = $1 AND event_id = $2)",
    )
    .bind(connection.id)
    .bind(record)
    .fetch_one(pool)
    .await?;
    if !waiting {
        return Ok(());
    }
    let Some(mut lease) = Lease::take(pool, connection.id).await? else {
        sync_later(pool, connection.id, TimeDelta::seconds(30)).await?;
        return Ok(());
    };
    let flushed = flush(pool, ws, &connection, &mut lease).await;
    lease.release(pool).await?;
    match flushed? {
        Flushed::Done | Flushed::Lost => Ok(()),
        Flushed::Failed(message) => Err(Error::Provider(message)),
    }
}

async fn send_row(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    row: &Row,
) -> Result<Next, Halt> {
    if row.action == "deleted" {
        return delete(pool, ws, connection, row).await;
    }
    if row.record_type == TASK {
        return match (&row.event, &row.link) {
            (_, Some(link)) if link.version.is_none() || row.action == "created" => {
                reread(pool, ws, connection, row, link).await
            }
            (None, _) => delete(pool, ws, connection, row).await,
            (Some(event), Some(link)) => {
                let version = link.version.as_deref().unwrap_or_default();
                patch(pool, ws, connection, row, event, link, version).await
            }
            (Some(event), None) => {
                let tried = row.external_id.as_deref();
                insert(pool, ws, connection, row, event, tried).await
            }
        };
    }
    let mut conn = pool.acquire().await?;
    let created = row.action == "created";
    let event = match &row.event {
        // An event Google gave, whose link is gone, is Google's already.
        Some(event)
            if !event.foreign
                && (row.link.is_some()
                    || (created && (row.external_id.is_some() || !event.from_google))) =>
        {
            event
        }
        _ => {
            row.finish(&mut conn).await?;
            return Ok(Next::Done);
        }
    };
    if event.repeating {
        row.refuse(&mut conn, "repeating").await?;
        return Ok(Next::Done);
    }
    drop(conn);
    match &row.link {
        None => {
            let tried = row.external_id.as_deref();
            insert(pool, ws, connection, row, event, tried).await
        }
        Some(link) => match &link.version {
            Some(version) if !created => {
                patch(pool, ws, connection, row, event, link, version).await
            }
            _ => reread(pool, ws, connection, row, link).await,
        },
    }
}

/// Reads Google's copy into Aquamarine, except for the fields changed here,
/// so the row can be sent against the version it then knows.
async fn reread(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    row: &Row,
    link: &Linked,
) -> Result<Next, Halt> {
    let calendar = link
        .calendar
        .clone()
        .unwrap_or_else(|| calendar_id(connection));
    match fetch(connection, &calendar, &link.external_id).await? {
        Copy::Live(copy) => {
            // An undone delete: Google still has the event, so only what
            // changed since is sent.
            sqlx::query(
                "UPDATE calendar_pushes SET action = 'updated', external_id = NULL \
                 WHERE id = $1 AND action = 'created'",
            )
            .bind(row.id)
            .execute(pool)
            .await?;
            apply_remote(pool, ws, connection, &calendar, &copy).await?;
            Ok(Next::Again)
        }
        Copy::Cancelled | Copy::Missing if row.record_type == TASK => {
            cancelled(pool, ws, connection, row).await
        }
        Copy::Cancelled | Copy::Missing => {
            let mut tx = pool.begin().await?;
            sqlx::query("DELETE FROM sync_links WHERE id = $1")
                .bind(link.id)
                .execute(&mut *tx)
                .await?;
            if row.action == "created" {
                // An undone delete that Google already has: the event is
                // made there again.
                sqlx::query("UPDATE calendar_pushes SET external_id = NULL WHERE id = $1")
                    .bind(row.id)
                    .execute(&mut *tx)
                    .await?;
                tx.commit().await?;
                return Ok(Next::Again);
            }
            // Deleted in Google while it was changed here: the event stays
            // here, and Google is not given it again.
            row.finish(&mut tx).await?;
            tx.commit().await?;
            Ok(Next::Done)
        }
    }
}

/// Google no longer has the task's event.
async fn cancelled(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    row: &Row,
) -> Result<Next, Halt> {
    let first = own_id(TASK, connection.account_id, row.event_id, 0);
    if row.link.is_none() && row.external_id.as_deref() == Some(first.as_str()) {
        // An earlier event of the task may have used this id, and a try that
        // was interrupted left it here. The next try finds a free one.
        sqlx::query(
            "UPDATE calendar_pushes SET external_id = NULL WHERE id = $1 AND action = 'created'",
        )
        .bind(row.id)
        .execute(pool)
        .await?;
        return Ok(Next::Again);
    }
    let mut tx = pool.begin().await?;
    let events = scheduled::cancelled(&mut tx, ws, connection, row.event_id).await?;
    tx.commit().await?;
    events.send(pool);
    Ok(Next::Again)
}

async fn patch(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    row: &Row,
    event: &Event,
    link: &Linked,
    version: &str,
) -> Result<Next, Halt> {
    let (send, kept) = sendable(&row.fields, event.sealed);
    if send.is_empty() {
        let mut conn = pool.acquire().await?;
        if kept.is_empty() {
            row.finish(&mut conn).await?;
        } else {
            row.refuse(&mut conn, "encrypted").await?;
        }
        return Ok(Next::Done);
    }
    let calendar = link
        .calendar
        .clone()
        .unwrap_or_else(|| calendar_id(connection));
    let answer = send_if_match(
        connection,
        "PATCH",
        write_url(&calendar, &[&link.external_id]),
        Body::Json(Value::Object(body(event, &send, ws.zone, true))),
        Some(version.to_string()),
    )
    .await?;
    match reply(&answer) {
        Reply::Done => {}
        Reply::Changed | Reply::Gone => {
            return reread(pool, ws, connection, row, link).await;
        }
        _ => return Err(halt(&answer)),
    }
    let version = text(answer.body.get("etag"));
    let mut tx = pool.begin().await?;
    sqlx::query(
        "UPDATE sync_links SET external_version = $2, external_calendar_id = $3, pushed_at = $4, \
         updated_at = $4 WHERE id = $1",
    )
    .bind(link.id)
    .bind(&version)
    .bind(&calendar)
    .bind(time::now())
    .execute(&mut *tx)
    .await?;
    if row.record_type == EVENT {
        saw(&mut tx, connection.id, &answer.body).await?;
    }
    if kept.is_empty() {
        row.finish(&mut tx).await?;
    } else {
        sqlx::query(
            "UPDATE calendar_pushes SET fields = $3, refused = 'encrypted' \
             WHERE id = $1 AND revision = $2",
        )
        .bind(row.id)
        .bind(row.revision)
        .bind(&kept)
        .execute(&mut *tx)
        .await?;
    }
    deleted_since(&mut tx, row, &version).await?;
    tx.commit().await?;
    Ok(Next::Done)
}

/// An event deleted here during the send is deleted in Google at the
/// version the send made.
async fn deleted_since(
    conn: &mut PgConnection,
    row: &Row,
    version: &Option<String>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE calendar_pushes SET external_version = $2 WHERE id = $1 AND action = 'deleted'",
    )
    .bind(row.id)
    .bind(version)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Makes the event in Google. `tried` is the id of an earlier try, which
/// may have reached Google without its answer arriving.
async fn insert(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    row: &Row,
    event: &Event,
    tried: Option<&str>,
) -> Result<Next, Halt> {
    if let Some(id) = tried {
        let calendar = row
            .calendar
            .clone()
            .unwrap_or_else(|| calendar_id(connection));
        match fetch(connection, &calendar, id).await? {
            Copy::Live(copy) => {
                return adopt(pool, ws, connection, row, &calendar, id, &copy).await;
            }
            Copy::Cancelled if row.record_type == TASK => {
                return cancelled(pool, ws, connection, row).await;
            }
            Copy::Cancelled => {
                row.finish(&mut *pool.acquire().await?).await?;
                return Ok(Next::Done);
            }
            Copy::Missing => {}
        }
    }
    if event.sealed {
        row.refuse(&mut *pool.acquire().await?, "encrypted").await?;
        return Ok(Next::Done);
    }
    let calendar = calendar_id(connection);
    for copy in 0..20 {
        // Finishing and unscheduling use up a task's ids quickly, so after
        // the first one a random number finds a free one.
        let copy = match copy {
            1.. if row.record_type == TASK => Uuid::new_v4().as_fields().0,
            _ => copy,
        };
        let id = match tried {
            Some(id) => id.to_string(),
            None => own_id(&row.record_type, connection.account_id, row.event_id, copy),
        };
        // Committed before the request, so a lost answer is looked up. The
        // request sends every field, so only later edits count as changed.
        let stored = sqlx::query(
            "UPDATE calendar_pushes SET action = 'created', external_id = $3, \
             external_calendar_id = $4, fields = '{}', attempted_at = $5 \
             WHERE id = $1 AND revision = $2",
        )
        .bind(row.id)
        .bind(row.revision)
        .bind(&id)
        .bind(&calendar)
        .bind(time::now())
        .execute(pool)
        .await?;
        if stored.rows_affected() == 0 {
            return Ok(Next::Again);
        }
        let mut made = body(event, &FIELDS, ws.zone, false);
        made.insert("id".into(), json!(id));
        if row.record_type == TASK {
            made.insert(
                "extendedProperties".into(),
                json!({ "private": { TASK_PROPERTY: row.event_id } }),
            );
        }
        let answer = send_if_match(
            connection,
            "POST",
            write_url(&calendar, &[]),
            Body::Json(Value::Object(made)),
            None,
        )
        .await?;
        match reply(&answer) {
            Reply::Done => {
                created(pool, connection, row, &calendar, &id, &answer.body).await?;
                return Ok(Next::Done);
            }
            Reply::Exists => match fetch(connection, &calendar, &id).await? {
                Copy::Live(copy) if tried.is_some() => {
                    return adopt(pool, ws, connection, row, &calendar, &id, &copy).await;
                }
                // Sent before a disconnect. Which edit made this row is not
                // known, so the task's values are sent, and only empty notes
                // take Google's.
                Copy::Live(copy) if row.record_type == TASK => {
                    let mut fields = vec![TITLE, TIME];
                    if event
                        .description
                        .as_ref()
                        .is_some_and(|d| !params::blank(d))
                    {
                        fields.push(DESCRIPTION);
                    }
                    sqlx::query(
                        "UPDATE calendar_pushes SET \
                         fields = ARRAY(SELECT DISTINCT unnest(fields || $2)) WHERE id = $1",
                    )
                    .bind(row.id)
                    .bind(&fields)
                    .execute(pool)
                    .await?;
                    return adopt(pool, ws, connection, row, &calendar, &id, &copy).await;
                }
                // Sent before a disconnect. Which side is newer is not
                // known, so neither is changed.
                Copy::Live(copy) => {
                    created(pool, connection, row, &calendar, &id, &copy).await?;
                    return Ok(Next::Done);
                }
                // Google keeps a deleted event's id. An undone delete needs
                // the next one.
                Copy::Cancelled if tried.is_none() => {}
                Copy::Cancelled if row.record_type == TASK => {
                    return cancelled(pool, ws, connection, row).await;
                }
                Copy::Cancelled => {
                    row.finish(&mut *pool.acquire().await?).await?;
                    return Ok(Next::Done);
                }
                Copy::Missing => return Err(Halt::Later(message(&answer))),
            },
            _ => return Err(halt(&answer)),
        }
    }
    Err(Halt::Later("Google has no free id for the event.".into()))
}

/// Links an event to `copy`, which Google just made of it.
async fn created(
    pool: &PgPool,
    connection: &Connection,
    row: &Row,
    calendar: &str,
    id: &str,
    copy: &Value,
) -> Result<(), Error> {
    let version = text(copy.get("etag"));
    let mut tx = pool.begin().await?;
    if edited(&mut tx, row).await? {
        let record = (row.record_type.as_str(), row.event_id);
        link(&mut tx, connection, record, calendar, id, &version).await?;
        if row.record_type == EVENT {
            saw(&mut tx, connection.id, copy).await?;
        }
    }
    row.finish(&mut tx).await?;
    deleted_since(&mut tx, row, &version).await?;
    tx.commit().await?;
    Ok(())
}

/// Makes a created row an update of the copy Google has. False when the
/// event was deleted here since.
async fn edited(conn: &mut PgConnection, row: &Row) -> Result<bool, sqlx::Error> {
    let kept = sqlx::query(
        "UPDATE calendar_pushes SET action = 'updated', external_id = NULL, \
         external_calendar_id = NULL WHERE id = $1 AND action = 'created'",
    )
    .bind(row.id)
    .execute(&mut *conn)
    .await?;
    Ok(kept.rows_affected() > 0)
}

async fn link(
    conn: &mut PgConnection,
    connection: &Connection,
    (record_type, record): (&str, Uuid),
    calendar: &str,
    id: &str,
    version: &Option<String>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO sync_links (account_id, connection_id, record_type, record_id, external_id, \
         external_calendar_id, external_version, pushed_at, created_at, updated_at) \
         VALUES ($1, $2, $8, $3, $4, $5, $6, $7, $7, $7) ON CONFLICT DO NOTHING",
    )
    .bind(connection.account_id)
    .bind(connection.id)
    .bind(record)
    .bind(id)
    .bind(calendar)
    .bind(version)
    .bind(time::now())
    .bind(record_type)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Takes over the copy an earlier try made, which may have changed in
/// Google since: what changed there is read in, and only the fields edited
/// here since the event was made are sent.
async fn adopt(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    row: &Row,
    calendar: &str,
    id: &str,
    copy: &Value,
) -> Result<Next, Halt> {
    let mut tx = pool.begin().await?;
    if !edited(&mut tx, row).await? {
        return Ok(Next::Again);
    }
    let record = (row.record_type.as_str(), row.event_id);
    link(&mut tx, connection, record, calendar, id, &None).await?;
    tx.commit().await?;
    apply_remote(pool, ws, connection, calendar, copy).await?;
    Ok(Next::Again)
}

/// Deletes Google's copy of a deleted event or task, or of a task that is
/// finished or no longer scheduled.
async fn delete(pool: &PgPool, ws: &Ws, connection: &Connection, row: &Row) -> Result<Next, Halt> {
    let task = row.record_type == TASK;
    let link = row.link.as_ref().filter(|_| row.action != "deleted");
    let (id, calendar, version) = match link {
        Some(link) => (Some(&link.external_id), &link.calendar, &link.version),
        None => (row.external_id.as_ref(), &row.calendar, &row.version),
    };
    let Some(id) = id else {
        row.finish(&mut *pool.acquire().await?).await?;
        return Ok(Next::Done);
    };
    // An undone delete: the event is back under another id.
    let back: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM sync_links l JOIN calendar_events e ON e.id = l.record_id \
         WHERE l.connection_id = $1 AND l.external_id = $2 AND l.record_type = 'CalendarEvent')",
    )
    .bind(connection.id)
    .bind(id)
    .fetch_one(pool)
    .await?;
    if back {
        row.finish(&mut *pool.acquire().await?).await?;
        return Ok(Next::Done);
    }
    let calendar = calendar.clone().unwrap_or_else(|| calendar_id(connection));
    let version = match version {
        Some(version) => Some(version.clone()),
        None => match fetch(connection, &calendar, id).await? {
            Copy::Live(copy) => text(copy.get("etag")),
            Copy::Cancelled | Copy::Missing => {
                deleted(pool, connection, row, id).await?;
                return Ok(Next::Done);
            }
        },
    };
    let answer = send_if_match(
        connection,
        "DELETE",
        write_url(&calendar, &[id]),
        Body::Empty,
        version,
    )
    .await?;
    match reply(&answer) {
        Reply::Done => deleted(pool, connection, row, id).await?,
        Reply::Changed | Reply::Gone if task => {
            if let Some(link) = link {
                return reread(pool, ws, connection, row, link).await;
            }
            // The task is gone here, so Google's newer copy goes too.
            sqlx::query("UPDATE calendar_pushes SET external_version = NULL WHERE id = $1")
                .bind(row.id)
                .execute(pool)
                .await?;
            return Ok(Next::Again);
        }
        Reply::Changed | Reply::Gone => {
            let copy = fetch(connection, &calendar, id).await?;
            deleted(pool, connection, row, id).await?;
            // Changed in Google since it was last read: the newer copy
            // stays there and comes back here.
            if let Copy::Live(copy) = copy {
                apply_remote(pool, ws, connection, &calendar, &copy).await?;
            }
        }
        _ => return Err(halt(&answer)),
    }
    Ok(Next::Done)
}

/// Forgets the row and link of a copy that Google deleted.
async fn deleted(
    pool: &PgPool,
    connection: &Connection,
    row: &Row,
    id: &str,
) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query(
        "DELETE FROM sync_links l WHERE l.connection_id = $1 AND l.external_id = $2 \
         AND l.record_type = $3 \
         AND NOT EXISTS (SELECT 1 FROM calendar_events e WHERE e.id = l.record_id)",
    )
    .bind(connection.id)
    .bind(id)
    .bind(&row.record_type)
    .execute(&mut *tx)
    .await?;
    row.finish(&mut tx).await?;
    tx.commit().await
}

/// A keyed digest of each of [`FIELDS`] in Google's copy.
fn digests(copy: &Value) -> Result<Value, Error> {
    let id = text(copy.get("id")).unwrap_or_default();
    // Google may write the same moment with another offset.
    let time = |key: &str| {
        let part = &copy[key];
        match part["dateTime"].as_str() {
            Some(at) => DateTime::parse_from_rfc3339(at)
                .map_or_else(|_| at.to_string(), |at| at.timestamp().to_string()),
            None => part["date"].as_str().unwrap_or_default().to_string(),
        }
    };
    let mut out = Map::new();
    for field in FIELDS {
        let value = match field {
            TIME => format!("{} {}", time("start"), time("end")),
            TITLE => text(copy.get("summary")).unwrap_or_default(),
            _ => text(copy.get(field)).unwrap_or_default(),
        };
        let digest = key_ring::seal(&["google calendar field", &id, field, &value])?;
        out.insert(field.into(), json!(digest));
    }
    Ok(Value::Object(out))
}

/// Stores what a linked event's copy holds, for [`Local::give_way`].
pub(super) async fn saw(
    conn: &mut PgConnection,
    connection: Uuid,
    copy: &Value,
) -> Result<(), Error> {
    sqlx::query(
        "UPDATE sync_links SET external_fields = $3 WHERE connection_id = $1 AND external_id = $2",
    )
    .bind(connection)
    .bind(text(copy.get("id")))
    .bind(digests(copy)?)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// What a pull must know of a linked event before it writes to it.
pub(super) struct Local {
    pub(super) zone: Option<Tz>,
    from_google: bool,
    sealed: bool,
    /// Whether the event stays when Google's copy is deleted: a change made
    /// here is not in Google yet, or it repeats and Google has one of it.
    pub(super) outlives: bool,
    held: Vec<&'static str>,
    /// The held fields that were changed while sending was off, and when, in
    /// milliseconds since 1970.
    edited_off: Vec<(&'static str, i64)>,
}

impl Local {
    /// Lets go of the fields that were changed here while sending was off and
    /// in Google after that: they take Google's value and are not sent.
    /// Google dates the whole event, so a field it changed before the edit
    /// counts as later when both changes are read together. So does one of a
    /// link with no digests yet.
    pub(super) async fn give_way(
        &mut self,
        conn: &mut PgConnection,
        connection: Uuid,
        link: &Link,
        copy: &Value,
    ) -> Result<(), Error> {
        let Some(updated) = copy["updated"]
            .as_str()
            .and_then(|at| DateTime::parse_from_rfc3339(at).ok())
            .map(|at| at.timestamp_millis())
        else {
            return Ok(());
        };
        let mut theirs: Vec<&str> = self
            .edited_off
            .iter()
            .filter(|(_, at)| *at < updated)
            .map(|(field, _)| *field)
            .collect();
        if theirs.is_empty() {
            return Ok(());
        }
        let had: Option<Value> =
            sqlx::query_scalar("SELECT external_fields FROM sync_links WHERE id = $1")
                .bind(link.id)
                .fetch_one(&mut *conn)
                .await?;
        if let Some(had) = had {
            let has = digests(copy)?;
            theirs.retain(|field| had[*field] != has[*field]);
        }
        if theirs.is_empty() {
            return Ok(());
        }
        // What is left may be sendable, so a refusal is forgotten.
        sqlx::query(
            "UPDATE calendar_pushes SET \
             fields = ARRAY(SELECT f FROM unnest(fields) f WHERE f <> ALL($2)), \
             edited_off = edited_off - $2, refused = NULL, revision = revision + 1 \
             WHERE event_id = $1 AND connection_id = $3",
        )
        .bind(link.record_id)
        .bind(&theirs)
        .bind(connection)
        .execute(&mut *conn)
        .await?;
        sqlx::query(
            "DELETE FROM calendar_pushes WHERE event_id = $1 AND connection_id = $2 \
             AND fields = '{}'",
        )
        .bind(link.record_id)
        .bind(connection)
        .execute(&mut *conn)
        .await?;
        self.held.retain(|field| !theirs.contains(field));
        Ok(())
    }

    /// After a disconnect, leaves alone what Google didn't change meanwhile: it can
    /// have been edited here. Without digests that isn't known of any field.
    pub(super) fn hold_unchanged(&mut self, link: &Link, copy: &Value) -> Result<(), Error> {
        let has = digests(copy)?;
        let same = |field: &str| {
            let had = link.external_fields.as_ref();
            had.is_none_or(|had| had[field] == has[field])
        };
        self.held
            .extend(FIELDS.into_iter().filter(|field| same(field)));
        Ok(())
    }

    /// Whether Google's value of `field` is left out: it was changed here
    /// since, it is encrypted here, or it is the time of a repeating event,
    /// which stands for more than Google's copy.
    fn holds(&self, field: &str) -> bool {
        self.held.contains(&field)
    }

    /// Removes the values Google's copy may not overwrite.
    pub(super) fn keep(&self, fields: &mut Map<String, Value>) {
        fields.retain(|name, value| match name.as_str() {
            "starts_at" | "ends_at" | "all_day" => !self.holds(TIME),
            // Never sent to Google, so a missing one says nothing.
            "meeting_url" => self.from_google || (!self.sealed && !value.is_null()),
            name => !self.holds(name),
        });
    }
}

/// The fields a pull leaves alone.
fn held(
    action: Option<&str>,
    names: &[String],
    sealed: bool,
    repeating: bool,
) -> Vec<&'static str> {
    let waiting = changed(names);
    FIELDS
        .into_iter()
        .filter(|field| {
            action == Some("created")
                || waiting.contains(field)
                || (sealed && *field != TIME)
                || (repeating && *field == TIME)
        })
        .collect()
}

/// Locks the event and reads what is waiting to be sent, so an edit made
/// meanwhile is either seen here or made on top of what the pull writes.
pub(super) async fn lock(
    conn: &mut PgConnection,
    connection: Uuid,
    event: Uuid,
) -> Result<Option<Local>, sqlx::Error> {
    let Some(row) = sqlx::query(&format!(
        "SELECT e.timezone, e.source, {SEALED} AS sealed, {REPEATING} AS repeating \
         FROM calendar_events e WHERE e.id = $1 FOR UPDATE"
    ))
    .bind(event)
    .fetch_optional(&mut *conn)
    .await?
    else {
        return Ok(None);
    };
    let push: Option<(String, Vec<String>, Value)> = sqlx::query_as(
        "SELECT action, fields, edited_off FROM calendar_pushes \
         WHERE connection_id = $1 AND event_id = $2",
    )
    .bind(connection)
    .bind(event)
    .fetch_optional(&mut *conn)
    .await?;
    let sealed: bool = row.try_get("sealed")?;
    let repeating: bool = row.try_get("repeating")?;
    let (action, fields, edited_off) = match push {
        Some((action, fields, edited_off)) => (Some(action), fields, edited_off),
        None => (None, Vec::new(), Value::Null),
    };
    let named = |name: &str| fields.iter().any(|f| f == name);
    // A field that is also held for another reason is not let go.
    let edited_off = FIELDS
        .into_iter()
        .filter(|field| {
            action.as_deref() == Some("updated")
                && named(field)
                && if *field == TIME {
                    !repeating
                } else {
                    !sealed && !named(ENCRYPTED_TEXT)
                }
        })
        .filter_map(|field| Some((field, edited_off[field].as_i64()?)))
        .collect();
    Ok(Some(Local {
        zone: row
            .try_get::<Option<String>, _>("timezone")?
            .and_then(|z| z.parse().ok()),
        from_google: row.try_get::<String, _>("source")? == "google",
        sealed,
        outlives: action.is_some() || repeating,
        held: held(action.as_deref(), &fields, sealed, repeating),
        edited_off,
    }))
}

/// Deleted in Google: the event stays here and is no longer linked.
pub(super) async fn keep_here(
    conn: &mut PgConnection,
    connection: Uuid,
    event: Uuid,
) -> Result<(), sqlx::Error> {
    for table in [
        "sync_links WHERE record_type = 'CalendarEvent' AND record_id",
        "calendar_pushes WHERE event_id",
    ] {
        sqlx::query(&format!("DELETE FROM {table} = $2 AND connection_id = $1"))
            .bind(connection)
            .bind(event)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

/// Whether an unlinked copy in Google belongs to an event still being made
/// there, or deleted here and not there yet.
pub(super) async fn in_flight(
    conn: &mut PgConnection,
    connection: Uuid,
    external_id: &str,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM calendar_pushes WHERE connection_id = $1 \
         AND external_id = $2)",
    )
    .bind(connection)
    .bind(external_id)
    .fetch_one(&mut *conn)
    .await
}

/// Links an event made here to its copy in Google again, after a disconnect
/// removed the link. Nothing is overwritten: which side is newer is not
/// known. False when the event is gone.
pub(super) async fn relink(
    conn: &mut PgConnection,
    connection: &Connection,
    calendar: &str,
    external_id: &str,
    version: &Option<String>,
) -> Result<bool, sqlx::Error> {
    let Some(event) = own_event(connection.account_id, external_id) else {
        return Ok(false);
    };
    let found: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM calendar_events WHERE id = $1 AND account_id = $2)",
    )
    .bind(event)
    .bind(connection.account_id)
    .fetch_one(&mut *conn)
    .await?;
    if found {
        let record = (EVENT, event);
        link(conn, connection, record, calendar, external_id, version).await?;
    }
    Ok(found)
}

/// Where an event stands with Google, as `google_sync` answers it.
fn state(linked: bool, push: Option<Option<&str>>, sealed: bool, repeating: bool) -> &'static str {
    match push {
        _ if repeating => "repeating",
        Some(Some("refused")) => "refused",
        Some(Some("encrypted")) if sealed => "encrypted",
        Some(_) => "pending",
        None if linked => "synced",
        None if sealed => "encrypted",
        None => "not_sent",
    }
}

/// `google_sync` of the events in workspaces that send theirs to Google.
/// Events from a feed and events standing for a task have none.
pub(crate) async fn states(
    conn: &mut PgConnection,
    events: &[Uuid],
) -> Result<HashMap<Uuid, &'static str>, sqlx::Error> {
    if events.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = sqlx::query(&format!(
        "SELECT e.id, c.settings, l.id IS NOT NULL AS linked, p.id IS NOT NULL AS waiting, \
         p.refused, {SEALED} AS sealed, {REPEATING} AS repeating FROM calendar_events e \
         JOIN connections c ON c.account_id = e.account_id AND c.provider = $2 \
         AND c.settings ? 'push_events' \
         LEFT JOIN sync_links l ON l.connection_id = c.id \
         AND l.record_type = 'CalendarEvent' AND l.record_id = e.id \
         LEFT JOIN calendar_pushes p ON p.connection_id = c.id AND p.event_id = e.id \
         WHERE e.id = ANY($1) AND e.source <> 'feed' AND e.task_id IS NULL"
    ))
    .bind(events)
    .bind(KEY)
    .fetch_all(&mut *conn)
    .await?;
    let mut out = HashMap::new();
    for row in rows {
        if !on(&row.try_get("settings")?, EVENT) {
            continue;
        }
        let refused: Option<String> = row.try_get("refused")?;
        let push = row
            .try_get::<bool, _>("waiting")?
            .then_some(refused.as_deref());
        out.insert(
            row.try_get("id")?,
            state(
                row.try_get("linked")?,
                push,
                row.try_get("sealed")?,
                row.try_get("repeating")?,
            ),
        );
    }
    Ok(out)
}

/// The events made in Aquamarine before the option was turned on, that have
/// not ended.
const EARLIER: &str = "FROM calendar_events e WHERE e.account_id = $1 AND e.source = 'aquamarine' \
     AND e.task_id IS NULL AND (e.ends_at > $3 OR e.recurrence IS NOT NULL) \
     AND NOT EXISTS (SELECT 1 FROM sync_links l WHERE l.connection_id = $2 \
     AND l.record_type = 'CalendarEvent' AND l.record_id = e.id) \
     AND NOT EXISTS (SELECT 1 FROM calendar_pushes p WHERE p.connection_id = $2 \
     AND p.event_id = e.id)";

/// How many earlier events can be sent, and how many cannot.
pub(crate) struct Earlier {
    pub(crate) ready: i64,
    pub(crate) repeating: i64,
    pub(crate) encrypted: i64,
}

pub(crate) async fn earlier(
    conn: &mut PgConnection,
    connection: &Connection,
) -> Result<Earlier, sqlx::Error> {
    let row = sqlx::query(&format!(
        "SELECT count(*) FILTER (WHERE NOT {REPEATING} AND NOT {SEALED}) AS ready, \
         count(*) FILTER (WHERE {REPEATING}) AS repeating, \
         count(*) FILTER (WHERE {SEALED} AND NOT {REPEATING}) AS encrypted {EARLIER}"
    ))
    .bind(connection.account_id)
    .bind(connection.id)
    .bind(time::now())
    .fetch_one(&mut *conn)
    .await?;
    Ok(Earlier {
        ready: row.try_get("ready")?,
        repeating: row.try_get("repeating")?,
        encrypted: row.try_get("encrypted")?,
    })
}

/// Queues the earlier events that can be sent, and a sync to send them.
/// `None` while the option is off.
pub(crate) async fn send_earlier(
    pool: &PgPool,
    connection: &Connection,
) -> Result<Option<Earlier>, sqlx::Error> {
    if !on(&connection.settings, EVENT) {
        return Ok(None);
    }
    let mut tx = pool.begin().await?;
    let mut counts = earlier(&mut tx, connection).await?;
    let queued = sqlx::query(&format!(
        "INSERT INTO calendar_pushes (account_id, connection_id, event_id, action, created_at, \
         updated_at) SELECT e.account_id, $2::uuid, e.id, 'created', $3::timestamp, $3::timestamp {EARLIER} \
         AND NOT {REPEATING} AND NOT {SEALED} ON CONFLICT DO NOTHING"
    ))
    .bind(connection.account_id)
    .bind(connection.id)
    .bind(time::now())
    .execute(&mut *tx)
    .await?;
    counts.ready = i64::try_from(queued.rows_affected()).unwrap_or(i64::MAX);
    if counts.ready > 0 {
        let job = Job::new(jobs::SYNC, json!({ "connection_id": connection.id }));
        queue::enqueue(&mut tx, job).await?;
    }
    tx.commit().await?;
    Ok(Some(counts))
}

/// One calendar of the connected Google account.
pub(crate) struct Calendar {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) primary: bool,
    pub(crate) writable: bool,
}

/// The permissions that let Aquamarine list the account's calendars.
const LIST_SCOPES: [&str; 4] = [
    "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
    "https://www.googleapis.com/auth/calendar.calendarlist",
    "https://www.googleapis.com/auth/calendar.readonly",
    "https://www.googleapis.com/auth/calendar",
];

/// The account's calendars, or `None` when the connection has to sign in
/// again to read them.
pub(crate) async fn calendars(
    pool: &PgPool,
    connection: Connection,
) -> Result<Option<Vec<Calendar>>, Error> {
    let granted = connection
        .scopes
        .as_deref()
        .is_some_and(|s| s.split_whitespace().any(|s| LIST_SCOPES.contains(&s)));
    if !granted || connection.status == "expired" {
        return Ok(None);
    }
    let connection = connection.ensure_fresh(pool).await?;
    let mut out = Vec::new();
    let mut page: Option<String> = None;
    loop {
        let mut url = Url::parse(&format!("{}/users/me/calendarList", super::api()))
            .map_err(|_| Error::Provider(super::UNREACHABLE.into()))?;
        url.query_pairs_mut().append_pair("maxResults", "250");
        if let Some(page) = &page {
            url.query_pairs_mut().append_pair("pageToken", page);
        }
        let answer = send_if_match(&connection, "GET", url.into(), Body::Empty, None).await?;
        match reply(&answer) {
            Reply::Done => {}
            Reply::SignIn => return Ok(None),
            Reply::Token => return Err(super::renew_token(pool, &connection).await?),
            _ => return Err(failure(&answer)),
        }
        for item in answer.body["items"].as_array().into_iter().flatten() {
            let Some(id) = item["id"].as_str() else {
                continue;
            };
            let primary = item["primary"] == true;
            let name = item["summaryOverride"]
                .as_str()
                .or_else(|| item["summary"].as_str());
            out.push(Calendar {
                id: if primary { "primary" } else { id }.into(),
                name: name.unwrap_or(id).into(),
                primary,
                writable: matches!(item["accessRole"].as_str(), Some("owner" | "writer")),
            });
        }
        page = text(answer.body.get("nextPageToken"));
        if page.is_none() {
            return Ok(Some(out));
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use std::collections::BTreeMap;
    use std::str::FromStr;
    use std::sync::{Arc, Mutex, OnceLock};

    use aquamarine_core::api::tasks::Status;
    use axum::Json;
    use axum::body::Bytes;
    use axum::extract::State;
    use axum::http::{HeaderMap, Method, StatusCode, Uri};
    use chrono::Utc;
    use sqlx::postgres::{PgConnectOptions, PgPoolOptions};

    use super::*;
    use crate::changes::Changes;
    use crate::integrations::{slack, todoist};
    use crate::params::Params;
    use crate::routes::{calendar, tasks};

    /// Where the flow test's Google is.
    pub(in crate::integrations::google) static API_BASE: OnceLock<String> = OnceLock::new();

    fn at(text: &str) -> NaiveDateTime {
        text.parse().unwrap()
    }

    fn event() -> Event {
        Event {
            title: "Dentist".into(),
            location: Some(" ".into()),
            description: Some("Bring the form".into()),
            starts_at: at("2026-12-22T23:00:00"),
            ends_at: at("2026-12-23T00:30:00"),
            all_day: false,
            timezone: None,
            sealed: false,
            repeating: false,
            foreign: false,
            from_google: false,
        }
    }

    #[test]
    fn an_encrypted_event_sends_only_its_time() {
        let names = |list: &[&str]| list.iter().map(|n| n.to_string()).collect::<Vec<_>>();
        type Names = &'static [&'static str];
        let cases: [(Names, bool, Names, Names); 5] = [
            (&["title", "time"], false, &["title", "time"], &[]),
            (&["title", "time"], true, &["time"], &["title"]),
            (
                &["encrypted_text"],
                true,
                &[],
                &["title", "location", "description"],
            ),
            // Decrypted since: which text changed is not known.
            (
                &["encrypted_text"],
                false,
                &["title", "location", "description"],
                &[],
            ),
            (&["recurrence"], false, &[], &[]),
        ];
        for (changed, sealed, sent, kept) in cases {
            assert_eq!(
                sendable(&names(changed), sealed),
                (sent.to_vec(), kept.to_vec()),
                "{changed:?}, sealed: {sealed}"
            );
        }
    }

    #[test]
    fn an_id_made_here_names_its_event_in_its_own_workspace_only() {
        let (account, event) = (Uuid::new_v4(), Uuid::new_v4());
        for copy in [0, 1, 12] {
            let id = own_id(EVENT, account, event, copy);
            // The characters and lengths Google takes.
            assert!(id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'v')));
            assert!((5..=1024).contains(&id.len()));
            assert_eq!(own_event(account, &id), Some(event));
            assert_eq!(own_event(Uuid::new_v4(), &id), None);
            assert_eq!(
                own_event(account, &own_id(TASK, account, event, copy)),
                None
            );
        }
        assert_ne!(
            own_id(EVENT, account, event, 0),
            own_id(EVENT, account, event, 1)
        );
        // One occurrence of an event made to repeat in Google.
        let occurrence = format!("{}_20261222t090000z", own_id(EVENT, account, event, 0));
        assert_eq!(own_event(account, &occurrence), None);
        assert_eq!(own_event(account, "7kukuqrfedlm2f9t"), None);
    }

    #[test]
    fn google_answers_are_told_apart() {
        let because = |reason: &str| json!({ "error": { "errors": [{ "reason": reason }] } });
        let cases = [
            (200, Value::Null, Reply::Done),
            (204, Value::Null, Reply::Done),
            (400, because("invalid"), Reply::Refused),
            (401, because("authError"), Reply::Token),
            (403, because("insufficientPermissions"), Reply::SignIn),
            (
                403,
                json!({ "error": { "details": [{ "reason": "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }] } }),
                Reply::SignIn,
            ),
            (403, because("rateLimitExceeded"), Reply::Wait),
            (403, because("forbiddenForNonOrganizer"), Reply::Refused),
            (404, because("notFound"), Reply::Gone),
            (409, because("duplicate"), Reply::Exists),
            (410, because("deleted"), Reply::Gone),
            (412, because("conditionNotMet"), Reply::Changed),
            (429, because("rateLimitExceeded"), Reply::Wait),
            (503, Value::Null, Reply::Later),
        ];
        for (status, body, expected) in cases {
            let answer = Answer {
                status,
                body,
                wait: None,
            };
            assert_eq!(reply(&answer), expected, "{status} {}", answer.body);
        }
    }

    #[test]
    fn an_event_is_written_as_google_holds_it() {
        let sydney: Tz = "Australia/Sydney".parse().unwrap();
        assert_eq!(
            Value::Object(body(&event(), &FIELDS, sydney, false)),
            json!({
                "summary": "Dentist",
                "description": "Bring the form",
                "start": { "dateTime": "2026-12-22T23:00:00Z", "timeZone": "Australia/Sydney" },
                "end": { "dateTime": "2026-12-23T00:30:00Z", "timeZone": "Australia/Sydney" },
            })
        );
        // A patch clears what the event no longer has.
        assert_eq!(
            Value::Object(body(&event(), &[LOCATION], sydney, true)),
            json!({ "location": null })
        );
        // 23 and 24 December in Sydney, whatever the workspace's zone.
        let days = Event {
            starts_at: at("2026-12-22T13:00:00"),
            ends_at: at("2026-12-24T13:00:00"),
            all_day: true,
            timezone: Some("Australia/Sydney".into()),
            ..event()
        };
        assert_eq!(
            Value::Object(body(&days, &[TIME], Tz::UTC, true)),
            json!({
                "start": { "date": "2026-12-23", "dateTime": null, "timeZone": null },
                "end": { "date": "2026-12-25", "dateTime": null, "timeZone": null },
            })
        );
    }

    #[test]
    fn google_sync_says_why_an_event_is_not_in_google() {
        let cases = [
            (true, None, false, false, "synced"),
            (true, Some(None), false, false, "pending"),
            (true, Some(Some("refused")), false, false, "refused"),
            (true, Some(Some("encrypted")), true, false, "encrypted"),
            // Decrypted since, so the next sync sends it.
            (true, Some(Some("encrypted")), false, false, "pending"),
            (false, None, true, false, "encrypted"),
            (false, None, false, true, "repeating"),
            (false, None, false, false, "not_sent"),
        ];
        for (linked, push, sealed, repeating, expected) in cases {
            assert_eq!(state(linked, push, sealed, repeating), expected);
        }
    }

    /// Google Calendar with one calendar, `primary`.
    #[derive(Default)]
    struct Google {
        events: BTreeMap<String, Value>,
        edits: u32,
        /// Every write as it was sent.
        writes: Vec<(Method, Value)>,
        /// Makes or deletes the next event, but answers 503.
        lose_answer: bool,
        read_only: bool,
    }

    impl Google {
        /// Merges `fields` into an event, which gets a new version.
        fn edit(&mut self, id: &str, fields: &Value) -> Value {
            self.edits += 1;
            let event = self
                .events
                .entry(id.into())
                .or_insert_with(|| json!({ "id": id, "status": "confirmed" }));
            for (name, value) in fields.as_object().unwrap() {
                event[name] = value.clone();
            }
            event["etag"] = json!(format!("\"{}\"", self.edits));
            event["updated"] = json!(chrono::Utc::now().to_rfc3339());
            event.clone()
        }

        fn live(&self) -> Vec<&Value> {
            self.events
                .values()
                .filter(|e| e["status"] != "cancelled")
                .collect()
        }

        /// The only event that is not deleted, and its id.
        fn only(&self) -> (String, Value) {
            let live = self.live();
            assert_eq!(live.len(), 1, "{live:?}");
            (live[0]["id"].as_str().unwrap().into(), live[0].clone())
        }

        fn posts(&self) -> usize {
            self.writes.iter().filter(|w| w.0 == Method::POST).count()
        }
    }

    type Shared = Arc<Mutex<Google>>;

    async fn answer(
        State(google): State<Shared>,
        method: Method,
        uri: Uri,
        headers: HeaderMap,
        sent: Bytes,
    ) -> (StatusCode, Json<Value>) {
        let mut google = google.lock().unwrap();
        let error = |status: StatusCode, reason: &str| {
            let body = json!({ "error": { "message": reason, "errors": [{ "reason": reason }] } });
            (status, Json(body))
        };
        let id = uri
            .path()
            .strip_prefix("/calendars/primary/events")
            .expect("only events are asked for")
            .trim_start_matches('/')
            .to_string();
        if method == Method::GET {
            if id.is_empty() {
                let items: Vec<Value> = google.events.values().cloned().collect();
                let list = json!({ "items": items, "nextSyncToken": "token" });
                return (StatusCode::OK, Json(list));
            }
            return match google.events.get(&id) {
                Some(event) => (StatusCode::OK, Json(event.clone())),
                None => error(StatusCode::NOT_FOUND, "notFound"),
            };
        }
        let body: Value = serde_json::from_slice(&sent).unwrap_or(Value::Null);
        google.writes.push((method.clone(), body.clone()));
        if google.read_only {
            return error(StatusCode::FORBIDDEN, "insufficientPermissions");
        }
        if method == Method::POST {
            let id = body["id"].as_str().expect("an id made here").to_string();
            if google.events.contains_key(&id) {
                return error(StatusCode::CONFLICT, "duplicate");
            }
            let made = google.edit(&id, &body);
            if std::mem::take(&mut google.lose_answer) {
                return error(StatusCode::SERVICE_UNAVAILABLE, "backendError");
            }
            return (StatusCode::OK, Json(made));
        }
        let version = headers
            .get("if-match")
            .expect("a version")
            .to_str()
            .unwrap();
        if google.events[&id]["etag"] != version {
            return error(StatusCode::PRECONDITION_FAILED, "conditionNotMet");
        }
        if method == Method::DELETE {
            google.edit(&id, &json!({ "status": "cancelled" }));
            if std::mem::take(&mut google.lose_answer) {
                return error(StatusCode::SERVICE_UNAVAILABLE, "backendError");
            }
            return (StatusCode::NO_CONTENT, Json(Value::Null));
        }
        (StatusCode::OK, Json(google.edit(&id, &body)))
    }

    /// A workspace connected to the fake Google.
    struct Flow {
        pool: PgPool,
        ws: Ws,
        connection: Uuid,
    }

    impl Flow {
        async fn connect(&mut self, settings: Value) {
            self.connection = sqlx::query_scalar(
                "INSERT INTO connections (account_id, provider, settings, created_at, updated_at) \
                 VALUES ($1, 'google_calendar', $2, now(), now()) RETURNING id",
            )
            .bind(self.ws.account_id)
            .bind(settings)
            .fetch_one(&self.pool)
            .await
            .unwrap();
        }

        async fn run(&self, sql: &str, id: Uuid) {
            sqlx::query(sql).bind(id).execute(&self.pool).await.unwrap();
        }

        async fn load(&self) -> Connection {
            Connection::load(&self.pool, self.connection)
                .await
                .unwrap()
                .unwrap()
        }

        /// Sends and reads changes as the sync job does.
        async fn sync(&self) -> Result<(), String> {
            let connection = self.load().await;
            match super::super::pull(&self.pool, &self.ws, connection).await {
                Ok(()) => Ok(()),
                Err(Error::Provider(message) | Error::Wait(message, _)) => Err(message),
                Err(Error::Database(error)) => panic!("{error}"),
                Err(Error::Api(error)) => panic!("{}", error.body()),
            }
        }

        async fn create(&self, fields: Value) -> Uuid {
            let mut tx = self.pool.begin().await.unwrap();
            let mut changes = Changes::new(self.ws.account_id);
            let Value::Object(fields) = fields else {
                panic!("an object");
            };
            let made = calendar::create_event(
                &mut tx,
                &mut changes,
                self.ws.account_id,
                self.ws.zone,
                &Params(fields),
                None,
                None,
            )
            .await
            .unwrap_or_else(|error| panic!("{}", error.body()));
            let _ = changes.save(&mut tx).await.unwrap();
            tx.commit().await.unwrap();
            made["id"].as_str().unwrap().parse().unwrap()
        }

        async fn rename(&self, event: Uuid, title: &str) {
            let mut tx = self.pool.begin().await.unwrap();
            let mut changes = Changes::new(self.ws.account_id);
            calendar::update_event(
                &mut tx,
                &mut changes,
                self.ws.account_id,
                self.ws.zone,
                &event.to_string(),
                &Params(Map::from_iter([("title".to_string(), json!(title))])),
                None,
            )
            .await
            .unwrap_or_else(|error| panic!("{}", error.body()));
            let _ = changes.save(&mut tx).await.unwrap();
            tx.commit().await.unwrap();
        }

        async fn delete(&self, event: Uuid) {
            let mut tx = self.pool.begin().await.unwrap();
            let mut changes = Changes::new(self.ws.account_id);
            calendar::destroy_event(
                &mut tx,
                &mut changes,
                self.ws.account_id,
                self.ws.zone,
                &event.to_string(),
                None,
            )
            .await
            .unwrap_or_else(|error| panic!("{}", error.body()));
            let _ = changes.save(&mut tx).await.unwrap();
            tx.commit().await.unwrap();
        }

        async fn settings(&self, settings: Value) {
            sqlx::query("UPDATE connections SET settings = $2 WHERE id = $1")
                .bind(self.connection)
                .bind(settings)
                .execute(&self.pool)
                .await
                .unwrap();
        }

        async fn logged(&self) -> i64 {
            sqlx::query_scalar("SELECT count(*) FROM changes")
                .fetch_one(&self.pool)
                .await
                .unwrap()
        }

        /// A task at nine for the default half an hour.
        async fn schedule(&self, title: &str) -> Uuid {
            let mut tx = self.pool.begin().await.unwrap();
            let mut changes = Changes::new(self.ws.account_id);
            let mut task = tasks::Stored::new();
            task.f.title = Some(title.into());
            task.f.scheduled_at = Some(at("2030-01-08T09:00:00"));
            let made = tasks::insert(&mut tx, &mut changes, &self.ws, task, None)
                .await
                .unwrap_or_else(|error| panic!("{}", error.body()));
            let _ = changes.save(&mut tx).await.unwrap();
            tx.commit().await.unwrap();
            made.id
        }

        async fn task(&self, id: Uuid) -> tasks::Fields {
            let mut conn = self.pool.acquire().await.unwrap();
            tasks::find(&mut conn, &self.ws, &id.to_string())
                .await
                .unwrap_or_else(|error| panic!("{}", error.body()))
                .f
        }

        /// Changes a task as a request does, or as a pull from `provider`.
        async fn change(
            &self,
            id: Uuid,
            provider: Option<&str>,
            edit: impl FnOnce(&mut tasks::Fields),
        ) {
            let mut tx = self.pool.begin().await.unwrap();
            let mut changes = Changes::new(self.ws.account_id);
            if let Some(provider) = provider {
                changes.skip_sync(provider);
            }
            let before = tasks::find_for_update(&mut tx, &self.ws, &id.to_string())
                .await
                .unwrap_or_else(|error| panic!("{}", error.body()));
            let mut task = before.clone();
            edit(&mut task.f);
            tasks::save(&mut tx, &mut changes, &self.ws, &before, task, None)
                .await
                .unwrap_or_else(|error| panic!("{}", error.body()));
            let _ = changes.save(&mut tx).await.unwrap();
            tx.commit().await.unwrap();
        }

        async fn remove(&self, task: Uuid) {
            let mut tx = self.pool.begin().await.unwrap();
            let mut changes = Changes::new(self.ws.account_id);
            tasks::destroy_task(&mut tx, &mut changes, task)
                .await
                .unwrap_or_else(|error| panic!("{}", error.body()));
            let _ = changes.save(&mut tx).await.unwrap();
            tx.commit().await.unwrap();
        }

        /// The connection that an AI run counts the record's text as from.
        async fn outside(&self, table: &str, id: Uuid) -> Option<Uuid> {
            sqlx::query_scalar(&format!("SELECT outside_from FROM {table} WHERE id = $1"))
                .bind(id)
                .fetch_one(&self.pool)
                .await
                .unwrap()
        }

        /// The title and location of every event here.
        async fn here(&self) -> Vec<(String, Option<String>)> {
            sqlx::query_as("SELECT title, location FROM calendar_events ORDER BY created_at")
                .fetch_all(&self.pool)
                .await
                .unwrap()
        }

        async fn state(&self, event: Uuid) -> Option<&'static str> {
            let mut conn = self.pool.acquire().await.unwrap();
            states(&mut conn, &[event])
                .await
                .unwrap()
                .get(&event)
                .copied()
        }
    }

    /// Runs in a database it makes and drops. `DATABASE_URL` names a
    /// Postgres server whose user may do that, and the fake Google on
    /// 127.0.0.1 needs `AQUAMARINE_AI_ALLOW_PRIVATE_HOSTS=true`.
    #[tokio::test]
    #[ignore = "needs Postgres"]
    async fn events_reach_google_once_and_nothing_is_lost() {
        let url = std::env::var("DATABASE_URL").expect("DATABASE_URL");
        let server = PgConnectOptions::from_str(&url).unwrap();
        let admin = PgPool::connect_with(server.clone()).await.unwrap();
        let name = format!("aquamarine_calendar_{}", Uuid::new_v4().simple());
        sqlx::query(&format!("CREATE DATABASE {name}"))
            .execute(&admin)
            .await
            .unwrap();
        let pool = PgPoolOptions::new()
            .max_connections(4)
            .connect_with(server.database(&name))
            .await
            .unwrap();
        // Its own task, so a failed assertion still drops the database.
        let ran = tokio::task::LocalSet::new()
            .run_until(async { tokio::task::spawn_local(flow(pool.clone())).await })
            .await;
        pool.close().await;
        sqlx::query(&format!("DROP DATABASE {name} WITH (FORCE)"))
            .execute(&admin)
            .await
            .unwrap();
        ran.unwrap();
    }

    async fn flow(pool: PgPool) {
        crate::migrate::run(&pool).await.unwrap();
        let google = Shared::default();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        API_BASE.set(base).unwrap();
        let app = axum::Router::new()
            .fallback(answer)
            .with_state(google.clone());
        tokio::spawn(async move { axum::serve(listener, app).await });
        let account: Uuid = sqlx::query_scalar(
            "INSERT INTO accounts (name, created_at, updated_at) VALUES ('Kim', now(), now()) \
             RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        let (_, ws) = crate::integrations::workspace(&mut pool.acquire().await.unwrap(), account)
            .await
            .unwrap()
            .unwrap();
        let mut flow = Flow {
            pool,
            ws,
            connection: Uuid::nil(),
        };
        let times = |title: &str| json!({ "title": title, "starts_at": "2030-01-08T09:00:00Z", "ends_at": "2030-01-08T10:00:00Z" });

        // Off by default: nothing is written to Google.
        flow.connect(json!({})).await;
        let dentist = flow.create(times("Dentist")).await;
        flow.rename(dentist, "Dentist at nine").await;
        flow.sync().await.unwrap();
        assert!(google.lock().unwrap().writes.is_empty());
        assert_eq!(flow.state(dentist).await, None);
        assert!(
            send_earlier(&flow.pool, &flow.load().await)
                .await
                .unwrap()
                .is_none()
        );

        // Turned on: earlier events go when asked for. An answer that gets
        // lost does not make a second copy.
        flow.run(
            "UPDATE connections SET settings = '{\"push_events\": true}' WHERE id = $1",
            flow.connection,
        )
        .await;
        flow.sync().await.unwrap();
        assert!(google.lock().unwrap().writes.is_empty());
        let sent = send_earlier(&flow.pool, &flow.load().await)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(sent.ready, 1);
        google.lock().unwrap().lose_answer = true;
        assert!(flow.sync().await.is_err());
        assert_eq!(flow.state(dentist).await, Some("pending"));
        flow.sync().await.unwrap();
        assert_eq!(flow.state(dentist).await, Some("synced"));
        let id = {
            let google = google.lock().unwrap();
            assert_eq!(google.posts(), 1);
            assert_eq!(google.live().len(), 1);
            assert_eq!(google.live()[0]["summary"], "Dentist at nine");
            google.live()[0]["id"].as_str().unwrap().to_string()
        };

        // Our own change comes back in the next listing and is not applied.
        let before = flow.logged().await;
        flow.sync().await.unwrap();
        assert_eq!(flow.logged().await, before);
        // Nor does it, or a time moved in Google, make the event's text
        // Google's.
        google.lock().unwrap().edit(&id, &time(30, 90));
        flow.sync().await.unwrap();
        assert_eq!(flow.outside("calendar_events", dentist).await, None);

        // Both sides changed: the write is refused once (412), then only the
        // title edited here goes out, and what changed in Google is kept.
        for (theirs, title, place) in [
            (json!({ "location": "12 High St" }), "Ours", "12 High St"),
            (
                json!({ "summary": "Theirs", "location": "3 Low St" }),
                "Still ours",
                "3 Low St",
            ),
        ] {
            let writes = google.lock().unwrap().writes.len();
            google.lock().unwrap().edit(&id, &theirs);
            flow.rename(dentist, title).await;
            flow.sync().await.unwrap();
            {
                let google = google.lock().unwrap();
                assert_eq!(google.events[&id]["summary"], title);
                assert_eq!(google.events[&id]["location"], place);
                let patch = (Method::PATCH, json!({ "summary": title }));
                assert_eq!(google.writes[writes..], [patch.clone(), patch]);
            }
            let both = vec![(title.to_string(), Some(place.to_string()))];
            assert_eq!(flow.here().await, both);
            let from = flow.outside("calendar_events", dentist).await;
            assert_eq!(from, Some(flow.connection), "{title}");
        }

        // Permissions that do not cover writing ask for a sign-in, and the
        // edit waits for it.
        google.lock().unwrap().read_only = true;
        flow.rename(dentist, "Checkup").await;
        assert!(flow.sync().await.is_err());
        assert_eq!(flow.load().await.status, "expired");
        // Neither the sync job nor a notification from Google tries again.
        let writes = google.lock().unwrap().writes.len();
        flow.run(
            "UPDATE connections SET settings = settings || '{\"channel_id\": \"c\"}' WHERE id = $1",
            flow.connection,
        )
        .await;
        let job = json!({ "connection_id": flow.connection });
        assert!(crate::integrations::sync(&flow.pool, &job).await.is_ok());
        let notified = crate::integrations::provider(KEY)
            .unwrap()
            .recipients(&flow.pool, &json!({ "channel_id": "c" }))
            .await
            .unwrap();
        assert!(notified.is_empty());
        assert_eq!(google.lock().unwrap().writes.len(), writes);
        google.lock().unwrap().read_only = false;
        flow.sync().await.unwrap();
        assert_eq!(google.lock().unwrap().events[&id]["summary"], "Checkup");

        // Disconnecting deletes nothing, and connecting again finds the same
        // event.
        flow.run("DELETE FROM connections WHERE id = $1", flow.connection)
            .await;
        flow.connect(json!({ "push_events": true })).await;
        flow.sync().await.unwrap();
        assert_eq!(flow.here().await.len(), 1);
        assert_eq!(google.lock().unwrap().live().len(), 1);
        assert_eq!(flow.state(dentist).await, Some("synced"));

        // Events Google is not given.
        let writes = google.lock().unwrap().writes.len();
        let mut weekly = times("Choir");
        weekly["recurrence"] = json!("weekly");
        let weekly = flow.create(weekly).await;
        let secret = flow.create(times("Event")).await;
        flow.run(
            "UPDATE calendar_events SET ciphertext = 'sealed', key_version = 1 WHERE id = $1",
            secret,
        )
        .await;
        flow.sync().await.unwrap();
        assert_eq!(flow.state(weekly).await, Some("repeating"));
        assert_eq!(flow.state(secret).await, Some("encrypted"));
        assert_eq!(google.lock().unwrap().writes.len(), writes);

        // A delete while an edit still waits sends the delete only, and the
        // event does not come back.
        flow.rename(dentist, "Never sent").await;
        flow.delete(dentist).await;
        flow.sync().await.unwrap();
        flow.sync().await.unwrap();
        {
            let google = google.lock().unwrap();
            assert!(google.live().is_empty());
            assert_eq!(google.writes[writes..], [(Method::DELETE, Value::Null)]);
        }
        assert_eq!(flow.here().await.len(), 2);

        // An event whose first send lost its answer: an edit made since goes
        // to the copy Google has, and a delete removes that copy.
        google.lock().unwrap().lose_answer = true;
        let picnic = flow.create(times("Picnic")).await;
        assert!(flow.sync().await.is_err());
        flow.rename(picnic, "Picnic at noon").await;
        flow.sync().await.unwrap();
        {
            let google = google.lock().unwrap();
            assert_eq!(google.live().len(), 1);
            assert_eq!(google.live()[0]["summary"], "Picnic at noon");
        }
        flow.delete(picnic).await;
        google.lock().unwrap().lose_answer = true;
        let concert = flow.create(times("Concert")).await;
        assert!(flow.sync().await.is_err());
        flow.delete(concert).await;
        flow.sync().await.unwrap();
        flow.sync().await.unwrap();
        assert!(google.lock().unwrap().live().is_empty());
        assert_eq!(flow.here().await.len(), 2);

        // A new event deleted in Google is deleted here.
        flow.create(times("Lunch")).await;
        flow.sync().await.unwrap();
        {
            let mut google = google.lock().unwrap();
            let lunch = google.live()[0]["id"].as_str().unwrap().to_string();
            google.edit(&lunch, &json!({ "status": "cancelled" }));
        }
        flow.sync().await.unwrap();
        assert_eq!(flow.here().await.len(), 2);

        off_flow(&flow, &google).await;

        flow.run("DELETE FROM connections WHERE id = $1", flow.connection)
            .await;
        *google.lock().unwrap() = Google::default();
        tasks_flow(flow, &google).await;
    }

    /// Changes made while sending is off, to events Google has.
    async fn off_flow(flow: &Flow, google: &Shared) {
        let on = || flow.settings(json!({ "push_events": true }));
        let off = || flow.settings(json!({ "push_events": false }));
        let times = |title: &str| json!({ "title": title, "starts_at": "2030-01-08T09:00:00Z", "ends_at": "2030-01-08T10:00:00Z" });
        let google_id = |event: Uuid| own_id(EVENT, flow.ws.account_id, event, 0);
        // Google's time and ours are compared in milliseconds.
        let pause = || tokio::time::sleep(Duration::from_millis(5));
        let place = || async {
            sqlx::query_as::<_, (String, Option<String>)>(
                "SELECT title, location FROM calendar_events WHERE title IN ('Ours', 'Theirs')",
            )
            .fetch_one(&flow.pool)
            .await
            .unwrap()
        };

        let brunch = flow.create(times("Brunch")).await;
        flow.sync().await.unwrap();
        let id = google_id(brunch);

        // What Google changes, before or after the last edit here, and whose
        // title stays.
        let cases = [
            (json!({}), false, "Ours"),
            (json!({ "location": "Later" }), false, "Ours"),
            (
                json!({ "summary": "Theirs", "location": "Both" }),
                false,
                "Theirs",
            ),
            (
                json!({ "summary": "Theirs", "location": "Before" }),
                true,
                "Ours",
            ),
        ];
        for (theirs, before, title) in cases {
            // What reads Google's change: a sync while sending is still off,
            // the first sync after, or a push refused with 412.
            for reads in ["sync while off", "sync", "push"] {
                let case = format!("{theirs}, before: {before}, reads: {reads}");
                let read = reads == "sync while off";
                flow.rename(brunch, "Brunch").await;
                flow.sync().await.unwrap();
                off().await;
                let writes = google.lock().unwrap().writes.len();
                flow.rename(brunch, "First").await;
                pause().await;
                if !before {
                    flow.rename(brunch, "Ours").await;
                    pause().await;
                }
                if theirs != json!({}) {
                    google.lock().unwrap().edit(&id, &theirs);
                }
                if before {
                    pause().await;
                    flow.rename(brunch, "Ours").await;
                }
                if read {
                    flow.sync().await.unwrap();
                }
                assert_eq!(google.lock().unwrap().writes.len(), writes, "{case}");
                assert_eq!(flow.state(brunch).await, None, "{case}");
                on().await;
                let waits = !read || title == "Ours";
                let state = if waits { "pending" } else { "synced" };
                assert_eq!(flow.state(brunch).await, Some(state), "{case}");
                if reads == "push" {
                    let connection = flow.load().await;
                    let pushed = super::push(&flow.pool, &flow.ws, connection, EVENT, brunch).await;
                    assert!(pushed.is_ok(), "{case}");
                } else {
                    flow.sync().await.unwrap();
                }
                assert_eq!(flow.state(brunch).await, Some("synced"), "{case}");
                let copy = google.lock().unwrap().events[&id].clone();
                assert_eq!(copy["summary"], title, "{case}");
                let location = copy["location"].as_str().map(String::from);
                assert_eq!(place().await, (title.to_string(), location), "{case}");
                if let Some(theirs) = theirs.get("location") {
                    assert_eq!(copy["location"], *theirs, "{case}");
                }
                for write in &google.lock().unwrap().writes[writes..] {
                    assert_eq!(
                        *write,
                        (Method::PATCH, json!({ "summary": "Ours" })),
                        "{case}"
                    );
                }
            }
        }

        // An event Google made and nothing was sent for yet: its import is
        // enough to tell which field Google changed later.
        let theirs = "made0by0google";
        google.lock().unwrap().edit(
            theirs,
            &json!({
                "summary": "Lunch",
                "start": { "dateTime": "2030-01-09T09:00:00Z" },
                "end": { "dateTime": "2030-01-09T10:00:00Z" },
            }),
        );
        flow.sync().await.unwrap();
        let lunch: Uuid =
            sqlx::query_scalar("SELECT id FROM calendar_events WHERE title = 'Lunch'")
                .fetch_one(&flow.pool)
                .await
                .unwrap();
        let from = flow.outside("calendar_events", lunch).await;
        assert_eq!(from, Some(flow.connection));
        off().await;
        flow.rename(lunch, "Our lunch").await;
        pause().await;
        google
            .lock()
            .unwrap()
            .edit(theirs, &json!({ "location": "Later" }));
        on().await;
        flow.sync().await.unwrap();
        let copy = google.lock().unwrap().events[theirs].clone();
        assert_eq!(
            (&copy["summary"], &copy["location"]),
            (&json!("Our lunch"), &json!("Later"))
        );
        google
            .lock()
            .unwrap()
            .edit(theirs, &json!({ "status": "cancelled" }));
        flow.sync().await.unwrap();

        // Two fields changed here, one of them later in Google: the other is
        // still sent.
        off().await;
        flow.run(
            "UPDATE calendar_events SET title = 'Ours', location = 'Ours' WHERE id = $1",
            brunch,
        )
        .await;
        let mut conn = flow.pool.acquire().await.unwrap();
        record(
            &mut conn,
            flow.ws.account_id,
            brunch,
            "updated",
            &[TITLE, LOCATION],
        )
        .await
        .unwrap();
        pause().await;
        google
            .lock()
            .unwrap()
            .edit(&id, &json!({ "summary": "Theirs" }));
        on().await;
        flow.sync().await.unwrap();
        assert_eq!(place().await, ("Theirs".into(), Some("Ours".into())));
        assert_eq!(google.lock().unwrap().events[&id]["summary"], "Theirs");
        assert_eq!(google.lock().unwrap().events[&id]["location"], "Ours");

        // An edit made while sending is on keeps winning over a later change
        // in Google, also when sending is off before it was sent.
        flow.rename(brunch, "Ours").await;
        pause().await;
        google
            .lock()
            .unwrap()
            .edit(&id, &json!({ "summary": "Theirs" }));
        off().await;
        flow.sync().await.unwrap();
        on().await;
        flow.sync().await.unwrap();
        assert_eq!(google.lock().unwrap().events[&id]["summary"], "Ours");

        // A delete that waited when sending went off and was undone since:
        // the edit made after that is sent, and nothing is deleted.
        let writes = google.lock().unwrap().writes.len();
        sqlx::query("CREATE TABLE undone AS SELECT * FROM calendar_events")
            .execute(&flow.pool)
            .await
            .unwrap();
        flow.delete(brunch).await;
        off().await;
        flow.run(
            "INSERT INTO calendar_events SELECT * FROM undone WHERE id = $1",
            brunch,
        )
        .await;
        record(&mut conn, flow.ws.account_id, brunch, "created", &[])
            .await
            .unwrap();
        flow.rename(brunch, "Back").await;
        on().await;
        flow.sync().await.unwrap();
        assert_eq!(
            google.lock().unwrap().writes[writes..],
            [(Method::PATCH, json!({ "summary": "Back" }))]
        );

        // Deleted in Google while an edit waits: the event stays here and is
        // not made in Google again.
        let writes = google.lock().unwrap().writes.len();
        off().await;
        flow.rename(brunch, "Kept").await;
        google
            .lock()
            .unwrap()
            .edit(&id, &json!({ "status": "cancelled" }));
        flow.sync().await.unwrap();
        on().await;
        flow.sync().await.unwrap();
        assert!(flow.here().await.iter().any(|(title, _)| title == "Kept"));
        assert_eq!(flow.state(brunch).await, Some("not_sent"));

        // An event Google never had is not sent, nor is a delete, not even of
        // an event with an edit that waits.
        let trip = flow.create(times("Trip")).await;
        flow.sync().await.unwrap();
        assert_eq!(google.lock().unwrap().writes.len(), writes + 1);
        off().await;
        let quiet = flow.create(times("Quiet")).await;
        flow.rename(quiet, "Still quiet").await;
        flow.rename(trip, "Long trip").await;
        flow.delete(trip).await;
        on().await;
        flow.sync().await.unwrap();
        flow.sync().await.unwrap();
        assert_eq!(flow.state(quiet).await, Some("not_sent"));
        assert_eq!(google.lock().unwrap().writes.len(), writes + 1);
        assert_eq!(google.lock().unwrap().only().1["summary"], "Trip");
    }

    /// `minutes` from nine, as Google is sent it.
    fn time(from: u32, to: u32) -> Value {
        let part = |minutes: u32| {
            let at = at("2030-01-08T09:00:00") + TimeDelta::minutes(minutes.into());
            json!({ "dateTime": time::utc_text(at), "timeZone": "Etc/UTC", "date": null })
        };
        json!({ "start": part(from), "end": part(to) })
    }

    async fn tasks_flow(mut flow: Flow, google: &Shared) {
        let nine = at("2030-01-08T09:00:00");
        let ten = at("2030-01-08T10:00:00");
        let sent = |from: usize| google.lock().unwrap().writes[from..].to_vec();
        let written = || google.lock().unwrap().writes.len();
        let patch = |fields: Value| (Method::PATCH, fields);

        // Tasks go by default, events do not. A lost answer makes no second
        // event, and an edit made since goes to the copy Google has.
        flow.connect(json!({})).await;
        flow.create(json!({ "title": "Private", "starts_at": "2030-01-08T09:00:00Z", "ends_at": "2030-01-08T10:00:00Z" }))
            .await;
        let events = flow.here().await;
        let report = flow.schedule("Report").await;
        google.lock().unwrap().lose_answer = true;
        assert!(flow.sync().await.is_err());
        flow.change(report, None, |f| f.notes = Some("Two pages".into()))
            .await;
        flow.sync().await.unwrap();
        let (id, copy) = google.lock().unwrap().only();
        assert_eq!(google.lock().unwrap().posts(), 1);
        assert_eq!(copy["summary"], "Report");
        assert_eq!(copy["description"], "Two pages");
        assert_eq!(copy["end"]["dateTime"], "2030-01-08T09:30:00Z");
        assert_eq!(
            copy["extendedProperties"]["private"][TASK_PROPERTY],
            json!(report)
        );

        // Our own writes come back and change nothing.
        let (before, writes) = (flow.logged().await, written());
        flow.sync().await.unwrap();
        assert_eq!((flow.logged().await, written()), (before, writes));

        // Different fields changed on each side: both stay.
        google.lock().unwrap().edit(&id, &time(60, 105));
        flow.change(report, None, |f| f.title = Some("Our report".into()))
            .await;
        flow.sync().await.unwrap();
        let title = patch(json!({ "summary": "Our report" }));
        assert_eq!(sent(writes), [title.clone(), title]);
        let task = flow.task(report).await;
        assert_eq!(task.title.as_deref(), Some("Our report"));
        assert_eq!(task.scheduled_at, Some(ten));
        assert_eq!(task.duration_minutes, Some(45));
        assert_eq!(
            google.lock().unwrap().only().1["start"],
            time(60, 105)["start"]
        );
        assert_eq!(flow.outside("tasks", report).await, None);

        // The same field changed on both sides takes the value from here,
        // and a change from Todoist counts as one made here.
        for provider in [None, Some("todoist")] {
            let theirs = json!({ "summary": "Theirs", "description": "<b>One</b><br>page" });
            google.lock().unwrap().edit(&id, &theirs);
            let title = format!("Ours {provider:?}");
            flow.change(report, provider, |f| f.title = Some(title.clone()))
                .await;
            flow.sync().await.unwrap();
            let task = flow.task(report).await;
            assert_eq!(task.title.as_ref(), Some(&title));
            assert_eq!(task.notes.as_deref(), Some("One\npage"));
            assert_eq!(google.lock().unwrap().only().1["summary"], json!(title));
        }
        assert_eq!(
            flow.outside("tasks", report).await,
            Some(flow.connection),
            "the notes came from Google"
        );

        // Text from elsewhere, as after a merge, stays marked beside Google's.
        sqlx::query("UPDATE tasks SET outside_from = $2 WHERE id = $1")
            .bind(report)
            .bind(Uuid::nil())
            .execute(&flow.pool)
            .await
            .unwrap();
        let theirs = json!({ "description": "Two pages" });
        google.lock().unwrap().edit(&id, &theirs);
        flow.sync().await.unwrap();
        assert_eq!(flow.task(report).await.notes.as_deref(), Some("Two pages"));
        assert_eq!(flow.outside("tasks", report).await, Some(Uuid::max()));

        // A pull that read Google before an edit was made here.
        let mut theirs = time(0, 30);
        theirs["summary"] = json!("Theirs");
        let listed = google.lock().unwrap().edit(&id, &theirs);
        flow.change(report, None, |f| {
            f.scheduled_at = Some(ten + TimeDelta::hours(1))
        })
        .await;
        let connection = flow.load().await;
        apply_remote(&flow.pool, &flow.ws, &connection, "primary", &listed)
            .await
            .unwrap_or_else(|_| panic!("applied"));
        let task = flow.task(report).await;
        assert_eq!(task.title.as_deref(), Some("Theirs"));
        assert_eq!(task.scheduled_at, Some(ten + TimeDelta::hours(1)));
        let writes = written();
        flow.sync().await.unwrap();
        assert_eq!(sent(writes), [patch(time(120, 165))]);

        // Cancelled in Google with a time change here that was not sent: the
        // event is made again. Without one the task is unscheduled.
        let cancel = json!({ "status": "cancelled" });
        google.lock().unwrap().edit(&id, &cancel);
        flow.change(report, None, |f| f.scheduled_at = Some(nine))
            .await;
        flow.sync().await.unwrap();
        assert_eq!(flow.task(report).await.scheduled_at, Some(nine));
        let (id, copy) = google.lock().unwrap().only();
        assert_eq!(copy["start"]["dateTime"], "2030-01-08T09:00:00Z");
        google.lock().unwrap().edit(&id, &cancel);
        let writes = written();
        flow.sync().await.unwrap();
        flow.sync().await.unwrap();
        assert_eq!(flow.task(report).await.scheduled_at, None);
        assert_eq!(written(), writes);

        // Cancelling the event of one time leaves the task's other one, which
        // gets an event of its own.
        let other = json!([{ "id": Uuid::new_v4(), "starts_at": "2030-01-09T09:00:00Z", "minutes": 45, "done": false }]);
        flow.change(report, None, |f| {
            f.scheduled_at = Some(nine);
            f.other_times = serde_json::from_value(other).unwrap();
        })
        .await;
        flow.sync().await.unwrap();
        let (id, _) = google.lock().unwrap().only();
        google.lock().unwrap().edit(&id, &cancel);
        flow.sync().await.unwrap();
        flow.run(
            "UPDATE tasks SET updated_at = updated_at - interval '6 minutes' WHERE id = $1",
            report,
        )
        .await;
        tasks::times::settle_due(&flow.pool).await.unwrap();
        flow.sync().await.unwrap();
        let (_, copy) = google.lock().unwrap().only();
        assert_eq!(copy["start"]["dateTime"], "2030-01-09T09:00:00Z");
        flow.change(report, None, |f| f.scheduled_at = None).await;
        flow.sync().await.unwrap();

        // Unscheduling and finishing remove the event, also when the answer
        // to that is lost, and undoing them makes one event.
        type Edit = fn(&mut tasks::Fields);
        let undo: [(Edit, Edit); 2] = [
            (
                |f| f.scheduled_at = None,
                |f| f.scheduled_at = Some(at("2030-01-08T09:00:00")),
            ),
            (|f| f.status = Status::Done, |f| f.status = Status::Planned),
        ];
        flow.change(report, None, undo[0].1).await;
        flow.sync().await.unwrap();
        for (gone, back) in undo {
            for lose_answer in [false, true] {
                let (id, _) = google.lock().unwrap().only();
                // An edit in Google that was not read yet is not lost.
                let title = format!("Edited {lose_answer}");
                google
                    .lock()
                    .unwrap()
                    .edit(&id, &json!({ "summary": title }));
                flow.change(report, None, gone).await;
                google.lock().unwrap().lose_answer = lose_answer;
                assert_eq!(flow.sync().await.is_err(), lose_answer);
                assert!(google.lock().unwrap().live().is_empty());
                assert_eq!(flow.task(report).await.title, Some(title));
                flow.change(report, None, back).await;
                flow.sync().await.unwrap();
                google.lock().unwrap().only();
            }
        }

        // Interrupted while trying the id of an event deleted long ago: that
        // is not a delete in Google, so the task stays scheduled.
        flow.change(report, None, undo[1].0).await;
        flow.sync().await.unwrap();
        flow.change(report, None, undo[1].1).await;
        let used = own_id(TASK, flow.ws.account_id, report, 0);
        flow.run(
            &format!("UPDATE calendar_pushes SET external_id = '{used}' WHERE event_id = $1"),
            report,
        )
        .await;
        flow.sync().await.unwrap();
        assert_eq!(flow.task(report).await.scheduled_at, Some(nine));
        google.lock().unwrap().only();

        // A link made before versions were stored: Google's copy is read
        // before the first write, which sends only what changed here.
        let mut old = time(0, 30);
        old["summary"] = json!("Renamed in Google");
        {
            let mut google = google.lock().unwrap();
            let (id, _) = google.only();
            google.events.remove(&id);
            google.edit("made0by0google", &old);
        }
        flow.run(
            "UPDATE sync_links SET external_id = 'made0by0google', external_version = NULL \
             WHERE record_id = $1",
            report,
        )
        .await;
        flow.change(report, None, |f| f.scheduled_at = Some(ten))
            .await;
        let writes = written();
        flow.sync().await.unwrap();
        assert_eq!(sent(writes), [patch(time(60, 105))]);
        assert_eq!(
            flow.task(report).await.title.as_deref(),
            Some("Renamed in Google")
        );

        // Off: nothing about tasks is written, what changed here stays, and
        // events are sent on their own setting. It goes once it is on again.
        flow.settings(json!({ "push_tasks": false, "push_events": true }))
            .await;
        let writes = written();
        flow.change(report, None, |f| f.title = Some("Offline".into()))
            .await;
        flow.schedule("Never linked").await;
        google.lock().unwrap().edit(
            "made0by0google",
            &json!({ "summary": "Theirs", "description": "Read" }),
        );
        flow.create(json!({ "title": "Shared", "starts_at": "2030-01-08T09:00:00Z", "ends_at": "2030-01-08T10:00:00Z" }))
            .await;
        flow.sync().await.unwrap();
        let task = flow.task(report).await;
        assert_eq!(task.title.as_deref(), Some("Offline"));
        assert_eq!(task.notes.as_deref(), Some("Read"));
        let made = sent(writes);
        assert_eq!(made.len(), 1);
        assert_eq!(made[0].1["summary"], "Shared");
        flow.settings(json!({})).await;
        flow.sync().await.unwrap();
        assert_eq!(sent(writes + 1), [patch(json!({ "summary": "Offline" }))]);

        // Deleting the task removes the event, also when Google changed it.
        google
            .lock()
            .unwrap()
            .edit("made0by0google", &json!({ "summary": "Theirs" }));
        flow.remove(report).await;
        flow.sync().await.unwrap();
        flow.sync().await.unwrap();
        assert_eq!(google.lock().unwrap().only().1["summary"], "Shared");

        // No task's event became an event here.
        assert_eq!(flow.here().await.len(), events.len() + 1);

        // A task sent to Todoist is the member's until its text changes
        // there; one that Todoist made never is.
        let paint = flow.schedule("Buy paint").await;
        flow.run(
            "UPDATE connections SET provider = 'todoist' WHERE id = $1",
            flow.connection,
        )
        .await;
        let todoist = flow.load().await;
        flow.run(
            "INSERT INTO sync_links (account_id, connection_id, record_type, record_id, external_id, created_at, updated_at) \
             SELECT account_id, (SELECT id FROM connections), 'Task', id, 'item:1', now(), now() \
             FROM tasks WHERE id = $1",
            paint,
        )
        .await;
        for (item, from) in [
            (
                json!({ "id": "1", "content": "Buy paint", "description": "", "priority": 4 }),
                None,
            ),
            (
                json!({ "id": "1", "content": "Buy paint", "description": "Ask Lee" }),
                Some(todoist.id),
            ),
        ] {
            let reading = todoist::Reading::new(Utc::now());
            todoist::apply_item(&flow.pool, &flow.ws, &todoist, &item, &reading)
                .await
                .unwrap_or_else(|_| panic!("applied"));
            assert_eq!(flow.outside("tasks", paint).await, from, "{item}");
        }
        let item = json!({ "id": "2", "content": "Call Lee" });
        let reading = todoist::Reading::new(Utc::now());
        todoist::apply_item(&flow.pool, &flow.ws, &todoist, &item, &reading)
            .await
            .unwrap_or_else(|_| panic!("applied"));
        let made: Option<Uuid> =
            sqlx::query_scalar("SELECT outside_from FROM tasks WHERE title = 'Call Lee'")
                .fetch_one(&flow.pool)
                .await
                .unwrap();
        assert_eq!(made, Some(todoist.id));

        // So does a task captured from a Slack message.
        flow.run(
            "UPDATE connections SET provider = 'slack' WHERE id = $1",
            flow.connection,
        )
        .await;
        let slack = flow.load().await;
        let text = "Send Lee the plan";
        slack::save_capture(&flow.pool, &flow.ws, &slack, "C1:1.0", text, text.into())
            .await
            .unwrap_or_else(|_| panic!("captured"));
        let made: Option<Uuid> =
            sqlx::query_scalar("SELECT outside_from FROM tasks WHERE title = $1")
                .bind(text)
                .fetch_one(&flow.pool)
                .await
                .unwrap();
        assert_eq!(made, Some(slack.id));
    }
}
