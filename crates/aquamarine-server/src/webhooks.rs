//! Outgoing webhooks (Rails' `WebhookDispatcher` and `DeliverWebhookJob`):
//! once a transaction commits, each enabled webhook subscribed to an event
//! it caused gets a signed POST, sent off the request and retried on
//! transport errors.
use std::net::IpAddr;
use std::time::Duration;

use hmac::{Hmac, Mac};
use serde_json::Value;
use sha2::Sha256;
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use crate::outbound::{self, Refused};
use crate::routes::{focus, pages, routines, tasks};
use crate::{ApiError, time};

pub const EVENTS: &[&str] = &[
    "task.created",
    "task.updated",
    "task.completed",
    "page.updated",
    "routine_run.finished",
    "focus_session.finished",
];

/// `retry_on Faraday::Error, attempts: 4`.
const ATTEMPTS: u32 = 4;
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
        ("Page", "updated") => Some("page.updated"),
        ("RoutineRun", "updated") if finished => Some("routine_run.finished"),
        ("FocusSession", "updated") if finished => Some("focus_session.finished"),
        _ => None,
    }
}

/// The events a saved transaction caused, to send once it commits.
#[must_use = "send the events after the transaction commits"]
pub struct Events {
    account_id: Uuid,
    items: Vec<(&'static str, &'static str, Uuid)>,
}

impl Events {
    pub(crate) fn new(account_id: Uuid) -> Self {
        Self {
            account_id,
            items: Vec::new(),
        }
    }

    pub(crate) fn push(&mut self, event: &'static str, record_type: &'static str, id: Uuid) {
        self.items.push((event, record_type, id));
    }

    /// The events of a later commit in the same request, sent after these.
    pub fn extend(&mut self, other: Events) {
        self.items.extend(other.items);
    }

    /// Finds the subscribed webhooks and starts a delivery for each, off
    /// the request.
    pub fn send(self, pool: &PgPool) {
        if self.items.is_empty() {
            return;
        }
        let pool = pool.clone();
        tokio::spawn(async move {
            if let Err(error) = self.dispatch(&pool).await {
                tracing::error!(%error, "webhooks were not dispatched");
            }
        });
    }

    async fn dispatch(self, pool: &PgPool) -> Result<(), sqlx::Error> {
        let hooks: Vec<(Uuid, Vec<String>)> = sqlx::query_as(
            "SELECT id, events FROM webhooks WHERE account_id = $1 AND enabled = true",
        )
        .bind(self.account_id)
        .fetch_all(pool)
        .await?;
        for (event, record_type, record_id) in self.items {
            for (webhook_id, events) in &hooks {
                if events.iter().any(|e| e == event) {
                    let pool = pool.clone();
                    let webhook_id = *webhook_id;
                    tokio::spawn(async move {
                        deliver(&pool, webhook_id, event, record_type, record_id).await
                    });
                }
            }
        }
        Ok(())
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

async fn deliver(
    pool: &PgPool,
    webhook_id: Uuid,
    event: &'static str,
    record_type: &'static str,
    record_id: Uuid,
) {
    for attempt in 1..=ATTEMPTS {
        match attempt_once(pool, webhook_id, event, record_type, record_id).await {
            Ok(None) => return,
            Ok(Some(Sent::Status(status))) => {
                tracing::info!(%webhook_id, event, status, "webhook delivered");
                return;
            }
            Ok(Some(Sent::Fail(reason))) => {
                tracing::warn!(%webhook_id, event, reason, "webhook not delivered");
                return;
            }
            Ok(Some(Sent::Retry(reason))) if attempt < ATTEMPTS => {
                tracing::info!(%webhook_id, event, reason, attempt, "webhook delivery will retry");
                tokio::time::sleep(retry_delay(attempt)).await;
            }
            Ok(Some(Sent::Retry(reason))) => {
                tracing::warn!(%webhook_id, event, reason, "webhook not delivered; out of attempts");
                return;
            }
            Err(error) => {
                tracing::error!(%webhook_id, event, ?error, "webhook delivery failed");
                return;
            }
        }
    }
}

/// `wait: :polynomially_longer`: executions⁴ + 2 seconds, plus up to 15%
/// jitter.
fn retry_delay(executions: u32) -> Duration {
    let base = f64::from(executions.pow(4));
    let mut byte = [0u8; 1];
    let fraction = match getrandom::getrandom(&mut byte) {
        Ok(()) => f64::from(byte[0]) / 255.0,
        Err(_) => 0.0,
    };
    Duration::from_secs_f64(base + base * 0.15 * fraction + 2.0)
}

/// One run of the job: `None` when the webhook is gone, as the job's
/// argument then fails to load.
async fn attempt_once(
    pool: &PgPool,
    webhook_id: Uuid,
    event: &'static str,
    record_type: &'static str,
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
    let secret: String = row.try_get("secret")?;
    let record = record_json(&mut conn, account_id, record_type, record_id).await?;
    drop(conn);
    let body = payload(event, account_id, record_type, record_id, &record);
    let signature = format!("sha256={}", sign(&secret, &body));
    let sent = tokio::task::spawn_blocking(move || post(&url, event, &signature, body))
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
        "RoutineRun" => routines::webhook_record(conn, id).await?,
        "FocusSession" => focus::webhook_record(conn, account_id, id).await?,
        _ => None,
    };
    Ok(json.unwrap_or_else(|| "null".into()))
}

/// The body, keyed in the order Rails writes it.
fn payload(
    event: &str,
    account_id: Uuid,
    record_type: &str,
    record_id: Uuid,
    record: &str,
) -> String {
    let text = |s: &str| Value::String(s.into()).to_string();
    let sent_at = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    format!(
        r#"{{"event":{},"account_id":{},"record_type":{},"record_id":{},"record":{record},"sent_at":{}}}"#,
        text(event),
        text(&account_id.to_string()),
        text(record_type),
        text(&record_id.to_string()),
        text(&sent_at),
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
fn post(url: &str, event: &str, signature: &str, body: String) -> Sent {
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
    let agent = if outbound::private_hosts_allowed() {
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
            ("Task", "deleted", false, None),
            ("Page", "created", false, None),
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
