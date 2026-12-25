//! Outgoing webhooks (Rails' `WebhookDispatcher` and `DeliverWebhookJob`):
//! once a transaction commits, each enabled webhook subscribed to an event
//! it caused gets a signed POST, sent from the job queue and retried on
//! transport errors.
use std::net::IpAddr;
use std::time::Duration;

use hmac::{Hmac, Mac};
use serde_json::{Value, json};
use sha2::Sha256;
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use crate::outbound::{self, Refused};
use crate::queue::{self, Failure, Job};
use crate::routes::{calendar, focus, pages, routines, tasks};
use crate::{ApiError, encryption, jobs, time};

pub const EVENTS: &[&str] = &[
    "task.created",
    "task.updated",
    "task.completed",
    "task.deleted",
    "page.created",
    "page.updated",
    "page.deleted",
    "calendar_event.created",
    "calendar_event.updated",
    "calendar_event.deleted",
    "routine_run.finished",
    "focus_session.finished",
];

/// `retry_on Faraday::Error, attempts: 4`.
const ATTEMPTS: i32 = 4;
/// Net::HTTP's open, read and write timeouts.
const TIMEOUT: Duration = Duration::from_secs(60);

/// `WebhookDispatcher.event_name` for a change row. `finished` is whether
/// the last save in the transaction finished the record: a task's status
/// moving to done, a routine run finishing, a focus session ending.
pub fn event_name(record_type: &str, action: &str, finished: bool) -> Option<&'static str> {
    match (record_type, action) {
        ("Task", "created") => Some("task.created"),
        ("Task", "updated") if finished => Some("task.completed"),
        ("Task", "updated") => Some("task.updated"),
        ("Task", "deleted") => Some("task.deleted"),
        ("Page", "created") => Some("page.created"),
        ("Page", "updated") => Some("page.updated"),
        ("Page", "deleted") => Some("page.deleted"),
        ("CalendarEvent", "created") => Some("calendar_event.created"),
        ("CalendarEvent", "updated") => Some("calendar_event.updated"),
        ("CalendarEvent", "deleted") => Some("calendar_event.deleted"),
        ("RoutineRun", "updated") if finished => Some("routine_run.finished"),
        ("FocusSession", "updated") if finished => Some("focus_session.finished"),
        _ => None,
    }
}

/// A change Rails' `Synced` concern pushes to the connected providers.
pub(crate) struct Push {
    pub record_type: &'static str,
    pub id: Uuid,
    pub action: &'static str,
    pub status_changed: bool,
}

/// The events and provider pushes a saved transaction caused, to send once
/// it commits.
#[must_use = "send the events after the transaction commits"]
pub struct Events {
    account_id: Uuid,
    items: Vec<(&'static str, &'static str, Uuid)>,
    pushes: Vec<Push>,
    /// The record type, action and record of every change row saved.
    changed: Vec<(&'static str, &'static str, Uuid)>,
}

impl Events {
    pub(crate) fn new(account_id: Uuid) -> Self {
        Self {
            account_id,
            items: Vec::new(),
            pushes: Vec::new(),
            changed: Vec::new(),
        }
    }

    pub(crate) fn push_changed(
        &mut self,
        record_type: &'static str,
        action: &'static str,
        id: Uuid,
    ) {
        self.changed.push((record_type, action, id));
    }

    pub(crate) fn changed(&self) -> &[(&'static str, &'static str, Uuid)] {
        &self.changed
    }

    pub(crate) fn push(&mut self, event: &'static str, record_type: &'static str, id: Uuid) {
        self.items.push((event, record_type, id));
    }

    pub(crate) fn push_sync(
        &mut self,
        record_type: &'static str,
        id: Uuid,
        action: &'static str,
        status_changed: bool,
    ) {
        self.pushes.push(Push {
            record_type,
            id,
            action,
            status_changed,
        });
    }

    /// The events of a later commit in the same request, sent after these.
    pub fn extend(&mut self, other: Events) {
        self.items.extend(other.items);
        self.pushes.extend(other.pushes);
        self.changed.extend(other.changed);
    }

    /// Enqueues a delivery for each subscribed webhook and a push for each
    /// synced record, off the request (Rails' `after_commit` enqueues).
    pub fn send(self, pool: &PgPool) {
        if self.items.is_empty() && self.pushes.is_empty() {
            return;
        }
        let pool = pool.clone();
        tokio::spawn(async move {
            if let Err(error) = self.enqueue(&pool).await {
                tracing::error!(%error, "webhook deliveries and pushes were not enqueued");
            }
        });
    }

    async fn enqueue(self, pool: &PgPool) -> Result<(), sqlx::Error> {
        let mut tx = pool.begin().await?;
        if !self.items.is_empty() {
            let hooks: Vec<(Uuid, Vec<String>)> = sqlx::query_as(
                "SELECT id, events FROM webhooks WHERE account_id = $1 AND enabled = true",
            )
            .bind(self.account_id)
            .fetch_all(&mut *tx)
            .await?;
            for (event, record_type, record_id) in &self.items {
                for (webhook_id, events) in &hooks {
                    if events.iter().any(|e| e == event) {
                        // Chosen here, so that every retry of the job sends
                        // the same `X-Aquamarine-Delivery`.
                        let args = json!({
                            "delivery_id": Uuid::new_v4(),
                            "webhook_id": webhook_id,
                            "event": event,
                            "record_type": record_type,
                            "record_id": record_id,
                        });
                        let job = Job::new(jobs::DELIVER_WEBHOOK, args).attempts(ATTEMPTS);
                        queue::enqueue(&mut tx, job).await?;
                    }
                }
            }
        }
        if !self.pushes.is_empty() {
            // A failed push marks its connection `error`; later ones still
            // go to it.
            let connections: Vec<(Uuid, bool)> = sqlx::query_as(
                "SELECT id, status IN ('connected', 'error') FROM connections \
                 WHERE account_id = $1 ORDER BY id",
            )
            .bind(self.account_id)
            .fetch_all(&mut *tx)
            .await?;
            for push in &self.pushes {
                let changed: &[&str] = if push.status_changed {
                    &["status"]
                } else {
                    &[]
                };
                // One job each, so that a retry reaches only the service
                // that failed. A delete also ends the link of a connection
                // that is signed out.
                for (connection, connected) in &connections {
                    if !connected && push.action != "deleted" {
                        continue;
                    }
                    let args = json!({
                        // Chosen here, so that every retry has the same one.
                        "change_id": Uuid::new_v4(),
                        "connection_id": connection,
                        "record_type": push.record_type,
                        "record_id": push.id,
                        "action": push.action,
                        "changed": changed,
                    });
                    queue::enqueue(&mut tx, Job::new(jobs::PUSH, args).attempts(5)).await?;
                }
            }
        }
        tx.commit().await
    }
}

/// How one attempt ended.
enum Sent {
    Status(u16),
    /// A Faraday::Error in Rails, which the job retries.
    Retry(&'static str),
    /// Not retried: the URL does not parse, or points somewhere refused.
    Fail(&'static str),
}

/// `DeliverWebhookJob#perform`, one attempt; the queue retries.
pub(crate) async fn deliver(pool: &PgPool, args: &Value) -> Result<(), Failure> {
    let uuid = |key: &str| args[key].as_str().and_then(|s| Uuid::parse_str(s).ok());
    let (Some(webhook_id), Some(record_id)) = (uuid("webhook_id"), uuid("record_id")) else {
        return Err(Failure::Fail("bad arguments".into()));
    };
    // A job queued before deliveries had ids gets one per attempt.
    let delivery = uuid("delivery_id").unwrap_or_else(Uuid::new_v4);
    let event = args["event"].as_str().unwrap_or_default();
    let record_type = args["record_type"].as_str().unwrap_or_default();
    match attempt_once(pool, webhook_id, delivery, event, record_type, record_id).await? {
        None => Ok(()),
        Some(Sent::Status(status)) => {
            tracing::info!(%webhook_id, event, status, "webhook delivered");
            Ok(())
        }
        Some(Sent::Retry(reason)) => Err(Failure::Retry(reason.into())),
        Some(Sent::Fail(reason)) => Err(Failure::Fail(reason.into())),
    }
}

/// One run of the job: `None` when the webhook is gone, as the job's
/// argument then fails to load.
async fn attempt_once(
    pool: &PgPool,
    webhook_id: Uuid,
    delivery: Uuid,
    event: &str,
    record_type: &str,
    record_id: Uuid,
) -> Result<Option<Sent>, ApiError> {
    let mut conn = pool.acquire().await?;
    let Some(row) = sqlx::query("SELECT account_id, url, secret FROM webhooks WHERE id = $1")
        .bind(webhook_id)
        .fetch_optional(&mut *conn)
        .await?
    else {
        return Ok(None);
    };
    let account_id: Uuid = row.try_get("account_id")?;
    let url: String = row.try_get("url")?;
    let secret = encryption::decrypt_or_plain(&row.try_get::<String, _>("secret")?)?;
    let record = record_json(&mut conn, account_id, record_type, record_id).await?;
    drop(conn);
    let body = payload(event, account_id, record_type, record_id, &record, delivery);
    let signature = format!("sha256={}", sign(&secret, &body));
    let event = event.to_string();
    let sent = tokio::task::spawn_blocking(move || post(&url, delivery, &event, &signature, body))
        .await
        .unwrap_or(Sent::Fail("sender panicked"));
    if let Sent::Status(status) = sent {
        let now = time::now();
        sqlx::query(
            "UPDATE webhooks SET last_delivered_at = $2, last_status = $3, updated_at = $2 \
             WHERE id = $1",
        )
        .bind(webhook_id)
        .bind(now)
        .bind(i32::from(status))
        .execute(pool)
        .await?;
    }
    Ok(Some(sent))
}

/// `Api::V1::Serializer.serialize(record)` as JSON, read when the job runs
/// (so `null` once the record is gone), with times in UTC as the job sees
/// them.
async fn record_json(
    conn: &mut PgConnection,
    account_id: Uuid,
    record_type: &str,
    id: Uuid,
) -> Result<String, ApiError> {
    let json = match record_type {
        "Task" => tasks::webhook_record(conn, account_id, id).await?,
        "Page" => pages::webhook_record(conn, id).await?,
        "CalendarEvent" => calendar::webhook_record(conn, account_id, id).await?,
        "RoutineRun" => routines::webhook_record(conn, id).await?,
        "FocusSession" => focus::webhook_record(conn, account_id, id).await?,
        _ => None,
    };
    Ok(json.unwrap_or_else(|| "null".into()))
}

/// The body, keyed in the order Rails writes it, then `delivery_id`, the
/// `X-Aquamarine-Delivery` header's id, which the signature covers.
fn payload(
    event: &str,
    account_id: Uuid,
    record_type: &str,
    record_id: Uuid,
    record: &str,
    delivery: Uuid,
) -> String {
    let text = |s: &str| Value::String(s.into()).to_string();
    let sent_at = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    format!(
        r#"{{"event":{},"account_id":{},"record_type":{},"record_id":{},"record":{record},"sent_at":{},"delivery_id":{}}}"#,
        text(event),
        text(&account_id.to_string()),
        text(record_type),
        text(&record_id.to_string()),
        text(&sent_at),
        text(&delivery.to_string()),
    )
}

/// `Webhook#signature_for`: hex HMAC-SHA256 of the body, keyed with the
/// webhook's secret.
fn sign(secret: &str, body: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("any key length");
    mac.update(body.as_bytes());
    mac.finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// `Faraday.post` with Net::HTTP: no redirects followed, any status
/// accepted.
fn post(url: &str, delivery: Uuid, event: &str, signature: &str, body: String) -> Sent {
    let config = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .max_redirects(0)
        .max_redirects_will_error(false)
        .proxy(None)
        .user_agent("Aquamarine")
        .timeout_connect(Some(TIMEOUT))
        .timeout_send_request(Some(TIMEOUT))
        .timeout_send_body(Some(TIMEOUT))
        .timeout_recv_response(Some(TIMEOUT))
        .timeout_recv_body(Some(TIMEOUT))
        .build();
    let agent = if outbound::webhook_private_hosts_allowed() {
        ureq::Agent::new_with_config(config)
    } else {
        match pinned(url) {
            Ok(addresses) => outbound::pinned(config, addresses),
            Err(sent) => return sent,
        }
    };
    let result = agent
        .post(url)
        .header("Content-Type", "application/json")
        .header("X-Aquamarine-Delivery", delivery.to_string())
        .header("X-Aquamarine-Event", event)
        .header("X-Aquamarine-Signature", signature)
        .send(body);
    match result {
        Ok(response) => Sent::Status(response.status().as_u16()),
        Err(ureq::Error::BadUri(_) | ureq::Error::Http(_)) => Sent::Fail("bad url"),
        Err(ureq::Error::Timeout(_)) => Sent::Retry("timeout"),
        Err(ureq::Error::HostNotFound) => Sent::Retry("host not found"),
        Err(_) => Sent::Retry("connection failed"),
    }
}

/// `OutboundUrl.pin!`: the host's addresses, refused when any is private,
/// for the connection to use so the name cannot resolve elsewhere later.
fn pinned(url: &str) -> Result<Vec<IpAddr>, Sent> {
    let uri: ureq::http::Uri = url.parse().map_err(|_| Sent::Fail("bad url"))?;
    let host = uri.host().ok_or(Sent::Fail("bad url"))?;
    outbound::resolve(host).map_err(|refused| match refused {
        Refused::NoAddress => Sent::Retry("host not found"),
        Refused::Private => Sent::Fail("private or local address"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    // The contract suite covers task.created and task.completed against
    // Rails; Rails never sent the finished events, so they are owned here.
    #[test]
    fn events_follow_the_dispatcher() {
        let cases = [
            ("Task", "deleted", false, Some("task.deleted")),
            ("Page", "created", false, Some("page.created")),
            ("Page", "deleted", false, Some("page.deleted")),
            (
                "CalendarEvent",
                "created",
                false,
                Some("calendar_event.created"),
            ),
            (
                "CalendarEvent",
                "updated",
                false,
                Some("calendar_event.updated"),
            ),
            (
                "CalendarEvent",
                "deleted",
                false,
                Some("calendar_event.deleted"),
            ),
            ("RoutineRun", "updated", false, None),
            ("RoutineRun", "updated", true, Some("routine_run.finished")),
            ("FocusSession", "updated", false, None),
            (
                "FocusSession",
                "updated",
                true,
                Some("focus_session.finished"),
            ),
            ("Project", "updated", false, None),
        ];
        for (record_type, action, finished, event) in cases {
            assert_eq!(
                event_name(record_type, action, finished),
                event,
                "{record_type} {action} {finished}"
            );
        }
    }
}
