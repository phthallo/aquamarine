//! The provider integrations (Rails' `Integrations` module and its
//! `Sync` and `Client` classes) and the jobs that run them:
//! `Integrations::PushJob`, `SyncJob`, `SyncAllJob` and
//! `ProcessInboundEventJob`. Each provider is a [`Provider`] in its own
//! module; the jobs and routes reach it through [`provider`].
//!
//! Records a pull writes go through the route helpers with
//! `Changes::skip_sync`, so they get change rows and webhook events but are
//! not pushed back. A record a pull deletes is not pushed either (Rails
//! pushes a pulled Todoist project delete back to Todoist), and its sync
//! links go with it.
use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

use axum::http::{HeaderMap, HeaderValue};
use chrono::{NaiveDate, NaiveDateTime, TimeDelta};
use hmac::{Hmac, Mac};
use serde_json::{Value, json};
use sha2::Sha256;
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use crate::auth::Account;
use crate::queue::{self, Failure, Job};
use crate::routes::connections;
use crate::routes::integrations::oauth;
use crate::routes::tasks::Ws;
use crate::{ApiError, jobs, outbound, params, preferences, time};

pub(crate) mod feeds;
pub(crate) mod google;
mod slack;
mod todoist;

/// Ruby truthiness: anything but nil and false.
pub(crate) fn truthy(value: Option<&Value>) -> bool {
    !matches!(value, None | Some(Value::Null) | Some(Value::Bool(false)))
}

/// Why a provider call failed: Rails' `Integrations::Error`,
/// `Faraday::Error`, `Google::Apis::Error` and `SlackError`, which the jobs
/// rescue, or anything else, which fails the job. The provider message is
/// stored as `last_error`, so it never quotes a token.
pub(crate) enum Error {
    Provider(String),
    /// The same, when the provider said how long to wait.
    Wait(String, Duration),
    Database(sqlx::Error),
    Api(ApiError),
}

impl From<sqlx::Error> for Error {
    fn from(error: sqlx::Error) -> Self {
        Error::Database(error)
    }
}

impl From<ApiError> for Error {
    fn from(error: ApiError) -> Self {
        Error::Api(error)
    }
}

impl From<Error> for Failure {
    fn from(error: Error) -> Self {
        match error {
            Error::Provider(message) | Error::Wait(message, _) => Failure::Fail(message),
            Error::Database(error) => error.into(),
            Error::Api(error) => error.into(),
        }
    }
}

/// ActiveSupport's `String#truncate(length)`: "..." included in the length.
pub(crate) fn truncate(text: &str, length: usize) -> String {
    if text.chars().count() <= length {
        return text.to_string();
    }
    let kept: String = text.chars().take(length.saturating_sub(3)).collect();
    format!("{kept}...")
}

/// A connection with its tokens in clear text. No `Debug`.
#[derive(Clone)]
pub(crate) struct Connection {
    pub id: Uuid,
    pub account_id: Uuid,
    pub provider: String,
    pub status: String,
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub secondary_token: Option<String>,
    pub expires_at: Option<NaiveDateTime>,
    pub settings: Value,
    pub sync_cursor: Option<String>,
    /// The Google calendar `sync_cursor` reads.
    pub cursor_calendar_id: Option<String>,
    /// The permissions the provider granted, as it wrote them.
    pub scopes: Option<String>,
}

const CONNECTION_COLUMNS: &str = "id, account_id, provider, status, access_token, refresh_token, \
     secondary_token, expires_at, settings, sync_cursor, cursor_calendar_id, scopes";

impl Connection {
    fn from(row: &PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            account_id: row.try_get("account_id")?,
            provider: row.try_get("provider")?,
            status: row.try_get("status")?,
            access_token: connections::decrypt(row.try_get("access_token")?),
            refresh_token: connections::decrypt(row.try_get("refresh_token")?),
            secondary_token: connections::decrypt(row.try_get("secondary_token")?),
            expires_at: row.try_get("expires_at")?,
            settings: row.try_get("settings")?,
            sync_cursor: row.try_get("sync_cursor")?,
            cursor_calendar_id: row.try_get("cursor_calendar_id")?,
            scopes: row.try_get("scopes")?,
        })
    }

    pub(crate) async fn load(pool: &PgPool, id: Uuid) -> Result<Option<Self>, sqlx::Error> {
        let row = sqlx::query(&format!(
            "SELECT {CONNECTION_COLUMNS} FROM connections WHERE id = $1"
        ))
        .bind(id)
        .fetch_optional(pool)
        .await?;
        row.as_ref().map(Self::from).transpose()
    }

    /// The connections matching `condition`, whose `$n` placeholders take
    /// `binds` in order.
    async fn all(
        pool: &PgPool,
        condition: &str,
        binds: &[Option<String>],
    ) -> Result<Vec<Self>, sqlx::Error> {
        let sql =
            format!("SELECT {CONNECTION_COLUMNS} FROM connections WHERE {condition} ORDER BY id");
        let mut query = sqlx::query(&sql);
        for bind in binds {
            query = query.bind(bind.clone());
        }
        let rows = query.fetch_all(pool).await?;
        rows.iter().map(Self::from).collect()
    }

    /// `Integrations.setting`.
    pub(crate) fn setting(&self, key: &str) -> Value {
        connections::setting_of(&self.provider, &self.settings, key)
    }

    /// `Connection#expired?`.
    fn expired(&self) -> bool {
        self.expires_at
            .is_some_and(|at| at < time::now() + TimeDelta::minutes(1))
    }

    /// `sync_cursor.presence`.
    pub(crate) fn cursor(&self) -> Option<&str> {
        self.sync_cursor.as_deref().filter(|c| !params::blank(c))
    }

    /// The bot token, or an empty one, as Ruby sends a nil token.
    pub(crate) fn access(&self) -> String {
        self.access_token.clone().unwrap_or_default()
    }

    /// `OAuthBase#ensure_fresh`: refreshes when the provider gave a refresh
    /// token and the access token is about to expire.
    pub(crate) async fn ensure_fresh(self, pool: &PgPool) -> Result<Self, Error> {
        let Some(refresh) = self.refresh_token.clone().filter(|t| !params::blank(t)) else {
            return Ok(self);
        };
        if !self.expired() {
            return Ok(self);
        }
        oauth::refresh(pool, &self.provider, self.id, self.account_id, &refresh).await?;
        Connection::load(pool, self.id)
            .await?
            .ok_or_else(|| Error::Provider("The connection is gone.".into()))
    }

    /// `mark_error!`.
    pub(crate) async fn mark_error(&self, pool: &PgPool, message: &str) -> Result<(), sqlx::Error> {
        sqlx::query(
            "UPDATE connections SET status = CASE WHEN status = 'expired' THEN status ELSE 'error' END, \
             last_error = $2, updated_at = $3 WHERE id = $1",
        )
        .bind(self.id)
        .bind(truncate(message, 500))
        .bind(time::now())
        .execute(pool)
        .await?;
        Ok(())
    }

    /// `mark_synced!(cursor:)`.
    pub(crate) async fn mark_synced(
        &self,
        pool: &PgPool,
        cursor: Option<&str>,
    ) -> Result<(), sqlx::Error> {
        let now = time::now();
        sqlx::query(
            "UPDATE connections SET status = 'connected', last_error = NULL, last_synced_at = $2, \
             sync_cursor = $3, updated_at = $2 WHERE id = $1",
        )
        .bind(self.id)
        .bind(now)
        .bind(cursor)
        .execute(pool)
        .await?;
        Ok(())
    }

    /// Sets the keys of `settings` and leaves the others, which a member may
    /// be changing. False when the connection is gone.
    pub(crate) async fn merge_settings(
        &self,
        pool: &PgPool,
        settings: &Value,
    ) -> Result<bool, sqlx::Error> {
        let saved = sqlx::query(
            "UPDATE connections SET settings = settings || $2, updated_at = $3 WHERE id = $1",
        )
        .bind(self.id)
        .bind(settings)
        .bind(time::now())
        .execute(pool)
        .await?;
        Ok(saved.rows_affected() > 0)
    }
}

/// A `sync_links` row.
pub(crate) struct Link {
    pub id: Uuid,
    pub record_type: String,
    pub record_id: Uuid,
    pub external_id: String,
    pub external_version: Option<String>,
    pub external_fields: Option<Value>,
}

const LINK_COLUMNS: &str =
    "id, record_type, record_id, external_id, external_version, external_fields";

impl Link {
    fn from(row: &PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            record_type: row.try_get("record_type")?,
            record_id: row.try_get("record_id")?,
            external_id: row.try_get("external_id")?,
            external_version: row.try_get("external_version")?,
            external_fields: row.try_get("external_fields")?,
        })
    }

    /// `sync_links.find_by(external_id:)`.
    pub(crate) async fn by_external(
        conn: &mut PgConnection,
        connection: Uuid,
        external_id: &str,
    ) -> Result<Option<Self>, sqlx::Error> {
        let row = sqlx::query(&format!(
            "SELECT {LINK_COLUMNS} FROM sync_links WHERE connection_id = $1 AND external_id = $2"
        ))
        .bind(connection)
        .bind(external_id)
        .fetch_optional(&mut *conn)
        .await?;
        row.as_ref().map(Self::from).transpose()
    }

    /// Links a record again that had `external_id` when the service was last
    /// disconnected ([`keep_links`]), and says when that was. `None` when there
    /// is no such record, or it has another link by now. The next disconnect
    /// notes the link anew.
    pub(crate) async fn again(
        conn: &mut PgConnection,
        connection: &Connection,
        external_id: &str,
    ) -> Result<Option<(Self, NaiveDateTime)>, sqlx::Error> {
        let row = sqlx::query(&format!(
            "WITH past AS (DELETE FROM past_sync_links WHERE account_id = $1 AND provider = $3 \
             AND external_id = $4 RETURNING *), \
             made AS (INSERT INTO sync_links (account_id, connection_id, record_type, record_id, \
             external_id, external_version, external_calendar_id, external_fields, pushed_at, \
             pulled_at, created_at, updated_at) \
             SELECT $1, $2, record_type, record_id, external_id, external_version, \
             external_calendar_id, external_fields, pushed_at, pulled_at, created_at, $5 FROM past \
             WHERE CASE record_type \
             WHEN 'Task' THEN EXISTS (SELECT 1 FROM tasks WHERE id = past.record_id) \
             WHEN 'Project' THEN EXISTS (SELECT 1 FROM projects WHERE id = past.record_id) \
             ELSE EXISTS (SELECT 1 FROM calendar_events WHERE id = past.record_id) END \
             ON CONFLICT DO NOTHING RETURNING {LINK_COLUMNS}) \
             SELECT made.*, past.ended_at FROM made, past",
        ))
        .bind(connection.account_id)
        .bind(connection.id)
        .bind(&connection.provider)
        .bind(external_id)
        .bind(time::now())
        .fetch_optional(&mut *conn)
        .await?;
        row.as_ref()
            .map(|row| Ok((Self::from(row)?, row.try_get("ended_at")?)))
            .transpose()
    }

    /// `link_for(record)`.
    pub(crate) async fn for_record(
        conn: &mut PgConnection,
        connection: Uuid,
        record_type: &str,
        record_id: Uuid,
    ) -> Result<Option<Self>, sqlx::Error> {
        let row = sqlx::query(&format!(
            "SELECT {LINK_COLUMNS} FROM sync_links WHERE connection_id = $1 \
             AND record_type = $2 AND record_id = $3"
        ))
        .bind(connection)
        .bind(record_type)
        .bind(record_id)
        .fetch_optional(&mut *conn)
        .await?;
        row.as_ref().map(Self::from).transpose()
    }

    /// `link.record`: the linked record's type and id while it exists.
    pub(crate) async fn record(
        &self,
        conn: &mut PgConnection,
    ) -> Result<Option<(&str, Uuid)>, sqlx::Error> {
        Ok(record_exists(conn, &self.record_type, self.record_id)
            .await?
            .then_some((self.record_type.as_str(), self.record_id)))
    }

    /// `sync_links.create!`, stamped as pulled or pushed now.
    pub(crate) async fn create(
        conn: &mut PgConnection,
        connection: &Connection,
        record_type: &str,
        record_id: Uuid,
        external_id: &str,
        pulled: bool,
    ) -> Result<Uuid, sqlx::Error> {
        let now = time::now();
        let column = if pulled { "pulled_at" } else { "pushed_at" };
        sqlx::query_scalar(&format!(
            "INSERT INTO sync_links (account_id, connection_id, record_type, record_id, external_id, \
             {column}, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6, $6) RETURNING id"
        ))
        .bind(connection.account_id)
        .bind(connection.id)
        .bind(record_type)
        .bind(record_id)
        .bind(external_id)
        .bind(now)
        .fetch_one(&mut *conn)
        .await
    }

    /// `link.update!(pulled_at:)` or `(pushed_at:)`, and the
    /// `external_version` when one is given.
    pub(crate) async fn touch(
        conn: &mut PgConnection,
        id: Uuid,
        pulled: bool,
        external_version: Option<&str>,
    ) -> Result<(), sqlx::Error> {
        let column = if pulled { "pulled_at" } else { "pushed_at" };
        let now = time::now();
        sqlx::query(&format!(
            "UPDATE sync_links SET {column} = $2, \
             external_version = COALESCE($3, external_version), updated_at = $2 WHERE id = $1"
        ))
        .bind(id)
        .bind(now)
        .bind(external_version)
        .execute(&mut *conn)
        .await?;
        Ok(())
    }

    pub(crate) async fn destroy(conn: &mut PgConnection, id: Uuid) -> Result<(), sqlx::Error> {
        sqlx::query("DELETE FROM sync_links WHERE id = $1")
            .bind(id)
            .execute(&mut *conn)
            .await?;
        Ok(())
    }

    /// The links of a record a pull deleted.
    pub(crate) async fn destroy_for(
        conn: &mut PgConnection,
        record_type: &str,
        record_id: Uuid,
    ) -> Result<(), sqlx::Error> {
        sqlx::query("DELETE FROM sync_links WHERE record_type = $1 AND record_id = $2")
            .bind(record_type)
            .bind(record_id)
            .execute(&mut *conn)
            .await?;
        Ok(())
    }
}

/// Ends the links of a connection that is being removed. Those that a pull would
/// else take for new, once the service is connected again, are kept aside for
/// [`Link::again`]. A scheduled task's event names its task.
pub(crate) async fn keep_links(
    conn: &mut PgConnection,
    connection: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "WITH ended AS (DELETE FROM sync_links WHERE connection_id = $1 RETURNING *) \
         INSERT INTO past_sync_links (account_id, provider, external_id, record_type, record_id, \
         external_version, external_calendar_id, external_fields, pushed_at, pulled_at, \
         created_at, ended_at) \
         SELECT l.account_id, c.provider, l.external_id, l.record_type, l.record_id, \
         l.external_version, l.external_calendar_id, l.external_fields, l.pushed_at, l.pulled_at, \
         l.created_at, $2 FROM ended l JOIN connections c ON c.id = l.connection_id \
         WHERE l.record_id <> l.id AND (c.provider = 'todoist' \
         OR (c.provider = 'google_calendar' AND l.record_type = 'CalendarEvent')) \
         ON CONFLICT (account_id, provider, external_id) DO UPDATE SET \
         record_type = EXCLUDED.record_type, record_id = EXCLUDED.record_id, \
         external_version = EXCLUDED.external_version, \
         external_calendar_id = EXCLUDED.external_calendar_id, \
         external_fields = EXCLUDED.external_fields, pushed_at = EXCLUDED.pushed_at, \
         pulled_at = EXCLUDED.pulled_at, created_at = EXCLUDED.created_at, \
         ended_at = EXCLUDED.ended_at",
    )
    .bind(connection)
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Whether a service's `theirs` has other words than the stored `ours`.
/// Spaces and line ends don't count, as a service may write those its own
/// way, and neither does a text the service emptied.
fn wrote(theirs: Option<&str>, ours: Option<&str>) -> bool {
    let theirs = theirs.unwrap_or_default().split_whitespace();
    theirs.clone().next().is_some() && theirs.ne(ours.unwrap_or_default().split_whitespace())
}

/// Notes that a pull of `connection` wrote text of the record, so that an AI
/// run that reads it counts as having read outside text. A mark from
/// elsewhere stays beside this one (`both_outside` in the migrations).
async fn mark_outside(
    conn: &mut PgConnection,
    connection: &Connection,
    record_type: &str,
    id: Uuid,
) -> Result<(), sqlx::Error> {
    let table = match record_type {
        "Task" => "tasks",
        _ => "calendar_events",
    };
    sqlx::query(&format!(
        "UPDATE {table} SET outside_from = both_outside(outside_from, $2) WHERE id = $1"
    ))
    .bind(id)
    .bind(connection.id)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Whether a synced record still exists.
async fn record_exists(
    conn: &mut PgConnection,
    record_type: &str,
    id: Uuid,
) -> Result<bool, sqlx::Error> {
    let table = match record_type {
        "Task" => "tasks",
        "Project" => "projects",
        "CalendarEvent" => "calendar_events",
        _ => return Ok(false),
    };
    sqlx::query_scalar(&format!(
        "SELECT EXISTS (SELECT 1 FROM {table} WHERE id = $1)"
    ))
    .bind(id)
    .fetch_one(&mut *conn)
    .await
}

/// The workspace a job writes in, as `Current.account=` sets it up.
pub(crate) async fn workspace(
    conn: &mut PgConnection,
    account_id: Uuid,
) -> Result<Option<(Account, Ws)>, sqlx::Error> {
    let Some(row) =
        sqlx::query("SELECT id, name, preferences, onboarded_at FROM accounts WHERE id = $1")
            .bind(account_id)
            .fetch_optional(&mut *conn)
            .await?
    else {
        return Ok(None);
    };
    let account = Account {
        id: row.try_get("id")?,
        name: row.try_get("name")?,
        preferences: row.try_get("preferences")?,
        onboarded_at: row.try_get("onboarded_at")?,
    };
    let ws = Ws::new(&account, time::zone_of(&account.preferences));
    Ok(Some((account, ws)))
}

/// A request body for [`request`].
pub(crate) enum Body {
    Empty,
    Form(Vec<(String, String)>),
    Json(Value),
}

/// A provider's answer: the status and the parsed body when it is JSON
/// (`Integrations.http` parses `\bjson$` bodies only), else null.
pub(crate) struct Answer {
    pub status: u16,
    pub body: Value,
    /// How long an error answer asks to wait.
    pub wait: Option<Duration>,
}

impl Answer {
    pub(crate) fn success(&self) -> bool {
        (200..300).contains(&self.status)
    }
}

fn authorize<B>(
    mut request: ureq::RequestBuilder<B>,
    bearer: &Option<String>,
    if_match: &Option<String>,
) -> ureq::RequestBuilder<B> {
    if let Some(token) = bearer {
        request = request.header("Authorization", &format!("Bearer {token}"));
    }
    if let Some(version) = if_match {
        request = request.header("If-Match", version);
    }
    request
}

/// One call to a provider, as `Integrations.http` makes it: 5 second
/// connect and 15 second overall timeouts, no redirects followed. A
/// transport error is reported as `unreachable`, since ureq's text can
/// quote the request.
pub(crate) async fn request(
    method: &'static str,
    url: String,
    bearer: Option<String>,
    body: Body,
    unreachable: &'static str,
) -> Result<Answer, Error> {
    request_if_match(method, url, bearer, body, unreachable, None).await
}

/// [`request`], refused with 412 when the provider's copy is no longer the
/// version `if_match`.
pub(crate) async fn request_if_match(
    method: &'static str,
    url: String,
    bearer: Option<String>,
    body: Body,
    unreachable: &'static str,
    if_match: Option<String>,
) -> Result<Answer, Error> {
    let answer = tokio::task::spawn_blocking(move || {
        let config = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .max_redirects(0)
            .max_redirects_will_error(false)
            .proxy(None)
            .timeout_connect(Some(Duration::from_secs(5)))
            .timeout_global(Some(Duration::from_secs(15)))
            .build();
        let agent = outbound::agent(&url, config).ok()?;
        let sent = match (method, body) {
            ("GET", _) => authorize(agent.get(&url), &bearer, &if_match).call(),
            ("DELETE", _) => authorize(agent.delete(&url), &bearer, &if_match).call(),
            (method, body) => {
                let request = if method == "PATCH" {
                    agent.patch(&url)
                } else {
                    agent.post(&url)
                };
                let request = authorize(request, &bearer, &if_match);
                match body {
                    Body::Empty => request.send_empty(),
                    Body::Form(form) => {
                        request.send_form(form.iter().map(|(k, v)| (k.as_str(), v.as_str())))
                    }
                    Body::Json(value) => request
                        .header("Content-Type", "application/json")
                        .send(value.to_string()),
                }
            }
        };
        let mut response = sent.ok()?;
        let status = response.status().as_u16();
        let wait = (status >= 400)
            .then(|| outbound::asked_wait(response.headers()))
            .flatten();
        let json = response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(';').next())
            .is_some_and(|mime| mime.trim().ends_with("json"));
        let text = response.body_mut().read_to_string().ok()?;
        let body = if json {
            serde_json::from_str(&text).unwrap_or(Value::Null)
        } else {
            Value::Null
        };
        Some(Answer { status, body, wait })
    })
    .await
    .ok()
    .flatten();
    answer.ok_or_else(|| Error::Provider(unreachable.into()))
}

/// `Integrations.describe(provider)[:name]`.
fn name(provider: &str) -> &'static str {
    connections::provider(provider).map_or("Integration", |p| p.name)
}

/// A pushed record's details from `Integrations::PushJob`'s arguments.
pub(crate) struct Pushed {
    pub record_type: String,
    pub record_id: Uuid,
    pub action: String,
    /// `saved_change_to_status?`.
    pub status_changed: bool,
    /// Names this change to one connection, the same in every retry. A later
    /// change has a greater one.
    pub change_id: Uuid,
}

/// A boxed future, so [`Provider`] can be used as `dyn`.
pub(crate) type BoxFut<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// One provider: its OAuth endpoints, how it checks webhook deliveries,
/// and how it syncs.
pub(crate) trait Provider: Sync {
    /// The `connections.provider` value.
    fn key(&self) -> &'static str;

    /// The OAuth endpoints and how the provider answers them.
    fn oauth(&self) -> &'static OAuth;

    /// Whether a webhook delivery really came from the provider.
    fn verify<'a>(
        &'a self,
        pool: &'a PgPool,
        headers: &'a HeaderMap,
        body: &'a [u8],
    ) -> BoxFut<'a, Result<bool, sqlx::Error>>;

    /// Reads the provider's changes into the workspace.
    fn pull<'a>(
        &'a self,
        pool: &'a PgPool,
        ws: &'a Ws,
        connection: Connection,
    ) -> BoxFut<'a, Result<(), Error>>;

    /// Sends a local write to the provider.
    fn push<'a>(
        &'a self,
        pool: &'a PgPool,
        ws: &'a Ws,
        connection: Connection,
        pushed: &'a Pushed,
    ) -> BoxFut<'a, Result<(), Error>>;

    /// The connections a stored delivery is for
    /// (`ProcessInboundEventJob#connections_for`).
    fn recipients<'a>(
        &'a self,
        pool: &'a PgPool,
        payload: &'a Value,
    ) -> BoxFut<'a, Result<Vec<Connection>, sqlx::Error>>;

    /// Applies a stored delivery. By default the delivery only says
    /// something changed, so this pulls.
    fn handle_event<'a>(
        &'a self,
        pool: &'a PgPool,
        ws: &'a Ws,
        connection: Connection,
        _payload: &'a Value,
    ) -> BoxFut<'a, Result<(), Error>> {
        self.pull(pool, ws, connection)
    }
}

pub(crate) use google::Google;
pub(crate) use slack::Slack;
pub(crate) use todoist::Todoist;

const PROVIDERS: &[&dyn Provider] = &[&Google, &Slack, &Todoist];

/// The provider behind a `connections.provider` value.
pub(crate) fn provider(key: &str) -> Option<&'static dyn Provider> {
    PROVIDERS.iter().copied().find(|p| p.key() == key)
}

/// How a provider's OAuth endpoints are called.
pub(crate) struct OAuth {
    pub authorize: &'static str,
    pub token: &'static str,
    pub revoke: Revoke,
    /// Authorize URL pairs besides the client id, state, redirect URI and
    /// PKCE challenge.
    pub authorize_params: &'static [(&'static str, &'static str)],
    /// Sends `redirect_uri` with the authorize URL and the code exchange.
    pub redirect: bool,
    /// Sends a PKCE challenge, and its verifier with the code exchange.
    pub pkce: bool,
    /// Sends `grant_type=authorization_code` with the code exchange.
    pub grant_type: bool,
    /// The provider answers 200 with `ok` instead of an error status, and a
    /// refused refresh leaves the connection as it was.
    pub ok_field: bool,
    /// Stores the team, the user token and their ids from a code exchange.
    pub team: bool,
    /// What a failed refresh calls the provider.
    pub label: &'static str,
}

/// How a provider revokes a token.
pub(crate) enum Revoke {
    /// Posts the refresh token, else the access token.
    Token(&'static str),
    /// Sends the access token as the bearer.
    Bearer(&'static str),
    /// Posts the access token with the client id and secret.
    WithClient(&'static str),
}

/// A request header's bytes, empty when it is missing.
pub(crate) fn header_text<'h>(headers: &'h HeaderMap, name: &str) -> &'h [u8] {
    headers.get(name).map_or(&[], HeaderValue::as_bytes)
}

pub(crate) fn hmac_sha256(secret: &str, parts: &[&[u8]]) -> [u8; 32] {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(secret.as_bytes()).expect("any key length");
    for part in parts {
        mac.update(part);
    }
    mac.finalize().into_bytes().into()
}

/// A payload value as Ruby's `to_s` reads it, `None` when null or missing.
fn payload_text(value: Option<&Value>) -> Option<String> {
    value.filter(|v| !v.is_null()).map(params::to_s)
}

/// The address of a provider's API. `variable` replaces it, so the contract
/// suite can run its own.
fn api(variable: &str, address: &str) -> String {
    std::env::var(variable).unwrap_or_else(|_| address.into())
}

/// Queues a push of each change to each connection of the account. A change is
/// the `record_type`, `record_id`, `action` and `changed` of the job.
pub(crate) async fn queue_pushes(
    conn: &mut PgConnection,
    account_id: Uuid,
    changes: &[Value],
) -> Result<(), sqlx::Error> {
    // A failed push marks its connection `error`; later ones still go to it.
    let connections: Vec<(Uuid, String, bool)> = sqlx::query_as(
        "SELECT id, provider, status IN ('connected', 'error') FROM connections \
         WHERE account_id = $1 ORDER BY id",
    )
    .bind(account_id)
    .fetch_all(&mut *conn)
    .await?;
    for change in changes {
        // One job each, so that a retry reaches only the service that failed.
        // A delete also ends the link of a connection that is signed out.
        for (connection, provider, connected) in &connections {
            if !connected && change["action"] != "deleted" {
                continue;
            }
            // Slack hears only of a task's new status.
            if provider == slack::KEY
                && change["action"] != "deleted"
                && !(change["record_type"] == "Task" && status_changed(change))
            {
                continue;
            }
            let mut args = change.clone();
            args["connection_id"] = json!(connection);
            // Chosen here, so that every retry has the same one.
            args["change_id"] = json!(Uuid::now_v7());
            queue::enqueue(&mut *conn, Job::new(jobs::PUSH, args).attempts(5)).await?;
        }
    }
    Ok(())
}

fn status_changed(change: &Value) -> bool {
    change["changed"]
        .as_array()
        .is_some_and(|keys| keys.iter().any(|k| k == "status"))
}

/// `Integrations::PushJob#perform`, for one connection.
pub(crate) async fn push(pool: &PgPool, args: &Value) -> Result<(), Failure> {
    let uuid = |key: &str| args[key].as_str().and_then(|s| Uuid::parse_str(s).ok());
    // Queued by a version that had one job for all connections.
    if args["connection_id"].is_null()
        && let Some(account_id) = uuid("account_id")
    {
        let mut tx = pool.begin().await?;
        queue_pushes(&mut tx, account_id, std::slice::from_ref(args)).await?;
        tx.commit().await?;
        return Ok(());
    }
    let (Some(connection_id), Some(record_id), Some(change_id)) =
        (uuid("connection_id"), uuid("record_id"), uuid("change_id"))
    else {
        return Err(Failure::Fail("bad arguments".into()));
    };
    let pushed = Pushed {
        record_type: args["record_type"].as_str().unwrap_or_default().to_string(),
        record_id,
        action: args["action"].as_str().unwrap_or_default().to_string(),
        status_changed: status_changed(args),
        change_id,
    };
    let Some(connection) = Connection::load(pool, connection_id).await? else {
        return Ok(());
    };
    // A failed push marks the connection `error`; the retry must still reach it.
    let handler = provider(&connection.provider)
        .filter(|_| connection.status == "connected" || connection.status == "error");
    let mut conn = pool.acquire().await?;
    let Some((_, ws)) = workspace(&mut conn, connection.account_id).await? else {
        return Ok(());
    };
    if pushed.action != "deleted"
        && !record_exists(&mut conn, &pushed.record_type, record_id).await?
    {
        return Ok(());
    }
    drop(conn);
    if let Some(handler) = handler {
        if let Some(wait) = waits(&connection.settings) {
            return Err(Failure::Wait(asked_to_wait(&connection.provider), wait));
        }
        match handler.push(pool, &ws, connection.clone(), &pushed).await {
            Ok(()) => {}
            Err(Error::Provider(message)) => {
                connection.mark_error(pool, &message).await?;
                if connection.status == "connected" {
                    notify_failure(pool, connection.account_id, &connection.provider, &message)
                        .await?;
                }
                return Err(Failure::Retry(message));
            }
            Err(Error::Wait(message, wait)) => {
                put_off(pool, &connection, &message, wait).await?;
                return Err(Failure::Wait(message, wait));
            }
            Err(other) => return Err(other.into()),
        }
    }
    // A link outlives its record so the delete can be pushed; it goes once
    // the provider has been told.
    if pushed.action == "deleted" {
        sqlx::query(
            "DELETE FROM sync_links WHERE connection_id = $1 AND record_type = $2 AND record_id = $3",
        )
        .bind(connection.id)
        .bind(&pushed.record_type)
        .bind(record_id)
        .execute(pool)
        .await?;
        // One that may still be matched stays, to be deleted there.
        sqlx::query(
            "DELETE FROM sync_adds WHERE connection_id = $1 AND record_type = $2 \
             AND record_id = $3 AND unmatched",
        )
        .bind(connection.id)
        .bind(&pushed.record_type)
        .bind(record_id)
        .execute(pool)
        .await?;
    }
    Ok(())
}

/// The key in a connection's settings that holds until when its provider asked
/// to be left alone.
const WAIT_UNTIL: &str = "wait_until";

/// How much longer the provider of a connection with these settings asked to be
/// left alone ([`put_off`]).
pub(crate) fn waits(settings: &Value) -> Option<Duration> {
    let until = settings[WAIT_UNTIL].as_str()?;
    let until = time::parse_time(until, chrono_tz::Tz::UTC)?;
    let left = (until - time::now()).to_std().ok()?;
    (!left.is_zero()).then_some(left)
}

/// A longer wait than this is shown as an error.
const QUIET_WAIT: Duration = Duration::from_secs(60 * 60);

/// Why nothing is sent to the provider now, for a job's last error.
fn asked_to_wait(provider: &str) -> String {
    format!("{} asked to wait.", name(provider))
}

/// Leaves the provider alone for as long as it asked, and syncs then. Nobody
/// has to do anything about that, so a short wait shows nowhere.
async fn put_off(
    pool: &PgPool,
    connection: &Connection,
    message: &str,
    wait: Duration,
) -> Result<(), sqlx::Error> {
    let wait = TimeDelta::from_std(wait).unwrap_or(TimeDelta::days(1));
    let until = time::utc_micros_text(time::now() + wait);
    if !connection
        .merge_settings(pool, &json!({ WAIT_UNTIL: until }))
        .await?
    {
        return Ok(());
    }
    sync_later(pool, connection.id, wait).await?;
    if wait.to_std().is_ok_and(|wait| wait > QUIET_WAIT) {
        connection.mark_error(pool, message).await?;
        if connection.status == "connected" {
            notify_failure(pool, connection.account_id, &connection.provider, message).await?;
        }
    }
    Ok(())
}

/// Syncs the connection again after `wait`, unless a sync already waits.
async fn sync_later(pool: &PgPool, connection: Uuid, wait: TimeDelta) -> Result<(), sqlx::Error> {
    let waiting: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM queue_jobs WHERE kind = $1 \
         AND args->>'connection_id' = $2 AND claimed_at IS NULL AND failed_at IS NULL)",
    )
    .bind(jobs::SYNC)
    .bind(connection.to_string())
    .fetch_one(pool)
    .await?;
    if waiting {
        return Ok(());
    }
    let job = Job::new(jobs::SYNC, json!({ "connection_id": connection })).at(time::now() + wait);
    queue::enqueue_now(pool, job).await
}

async fn notify_failure(
    pool: &PgPool,
    account_id: Uuid,
    provider: &str,
    message: &str,
) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO notifications (account_id, kind, title, body, path, created_at, updated_at) \
         VALUES ($1, 'sync_error', $2, $3, $4, $5, $5) RETURNING id",
    )
    .bind(account_id)
    .bind(format!("{} sync failed", name(provider)))
    .bind(truncate(message, 200))
    .bind(format!("/{account_id}/settings/connections"))
    .bind(time::now())
    .fetch_one(&mut *tx)
    .await?;
    crate::routes::notifications::logged(&mut tx, account_id, id).await?;
    tx.commit().await
}

/// `Integrations::SyncJob#perform`, with `connection_id` in `args`.
pub(crate) async fn sync(pool: &PgPool, args: &Value) -> Result<(), Failure> {
    let Some(id) = args["connection_id"]
        .as_str()
        .and_then(|s| Uuid::parse_str(s).ok())
    else {
        return Err(Failure::Fail("bad arguments".into()));
    };
    let Some(connection) = Connection::load(pool, id).await? else {
        return Ok(());
    };
    if connection.status != "connected" && connection.status != "error" {
        return Ok(());
    }
    if let Some(wait) = waits(&connection.settings) {
        let wait = TimeDelta::from_std(wait).unwrap_or(TimeDelta::days(1));
        return Ok(sync_later(pool, id, wait).await?);
    }
    let mut conn = pool.acquire().await?;
    let Some((_, ws)) = workspace(&mut conn, connection.account_id).await? else {
        return Ok(());
    };
    drop(conn);
    let Some(handler) = provider(&connection.provider) else {
        return Ok(());
    };
    match handler.pull(pool, &ws, connection.clone()).await {
        Ok(()) => Ok(()),
        Err(Error::Provider(message)) => {
            // A refused token refresh has set `expired`, which stops the
            // polling until the user connects again.
            connection.mark_error(pool, &message).await?;
            // One notification when the sync starts failing, not one per poll.
            if connection.status == "connected" {
                notify_failure(pool, connection.account_id, &connection.provider, &message).await?;
            }
            Ok(())
        }
        Err(Error::Wait(message, wait)) => Ok(put_off(pool, &connection, &message, wait).await?),
        Err(other) => Err(other.into()),
    }
}

/// `Integrations::SyncAllJob#perform`: the polling fallback for each
/// connection whose sync interval has passed, and the calendar feeds due.
pub(crate) async fn sync_all(pool: &PgPool) -> Result<(), Failure> {
    let rows = sqlx::query(
        "SELECT connections.id, connections.last_synced_at, accounts.preferences \
         FROM connections JOIN accounts ON accounts.id = connections.account_id \
         WHERE connections.status IN ('connected', 'error') ORDER BY connections.id",
    )
    .fetch_all(pool)
    .await?;
    let now = time::now();
    for row in rows {
        let id: Uuid = row.try_get("id")?;
        let last: Option<NaiveDateTime> = row.try_get("last_synced_at")?;
        let preferences: Value = row.try_get("preferences")?;
        let minutes =
            preferences::integer(&preferences::get(&preferences, "sync_interval_minutes"));
        if last.is_some_and(|at| at > now - TimeDelta::minutes(minutes)) {
            continue;
        }
        queue::enqueue_now(pool, Job::new(jobs::SYNC, json!({ "connection_id": id }))).await?;
    }
    feeds::queue_due(pool).await
}

/// `Integrations::ProcessInboundEventJob#perform`, with `inbound_event_id`
/// in `args`.
pub(crate) async fn process_inbound(pool: &PgPool, args: &Value) -> Result<(), Failure> {
    let Some(id) = args["inbound_event_id"]
        .as_str()
        .and_then(|s| Uuid::parse_str(s).ok())
    else {
        return Err(Failure::Fail("bad arguments".into()));
    };
    let Some(row) =
        sqlx::query("SELECT provider, payload, processed_at FROM inbound_events WHERE id = $1")
            .bind(id)
            .fetch_optional(pool)
            .await?
    else {
        return Ok(());
    };
    let processed: Option<NaiveDateTime> = row.try_get("processed_at")?;
    if processed.is_some() {
        return Ok(());
    }
    let key: String = row.try_get("provider")?;
    let payload: Value = row.try_get("payload")?;
    if let Some(handler) = provider(&key) {
        for connection in handler.recipients(pool, &payload).await? {
            let mut conn = pool.acquire().await?;
            let Some((_, ws)) = workspace(&mut conn, connection.account_id).await? else {
                continue;
            };
            drop(conn);
            // The sync after the wait reads what the delivery is about. A slash
            // command is all there is of it, and asks the provider nothing.
            if let Some(wait) =
                waits(&connection.settings).filter(|_| payload["type"] != "slash_command")
            {
                let wait = TimeDelta::from_std(wait).unwrap_or(TimeDelta::days(1));
                sync_later(pool, connection.id, wait).await?;
                continue;
            }
            match handler
                .handle_event(pool, &ws, connection.clone(), &payload)
                .await
            {
                Ok(()) => {}
                Err(Error::Provider(message)) => {
                    connection.mark_error(pool, &message).await?;
                    sqlx::query(
                        "UPDATE inbound_events SET error = $2, updated_at = $3 WHERE id = $1",
                    )
                    .bind(id)
                    .bind(truncate(&message, 500))
                    .bind(time::now())
                    .execute(pool)
                    .await?;
                }
                // The sync after the wait reads what this was about.
                Err(Error::Wait(message, wait)) => {
                    put_off(pool, &connection, &message, wait).await?;
                }
                Err(other) => return Err(other.into()),
            }
        }
    }
    let now = time::now();
    sqlx::query("UPDATE inbound_events SET processed_at = $2, updated_at = $2 WHERE id = $1")
        .bind(id)
        .bind(now)
        .execute(pool)
        .await?;
    Ok(())
}

/// `Integrations::Slack::Sync#post_daily_plan(Day.new(account, date))`,
/// when the workspace's Slack connection is connected.
pub(crate) async fn post_daily_plan(
    pool: &PgPool,
    account_id: Uuid,
    date: NaiveDate,
) -> Result<(), Failure> {
    let slack = Connection::all(
        pool,
        "account_id = $1::uuid AND provider = 'slack' AND status = 'connected'",
        &[Some(account_id.to_string())],
    )
    .await?;
    let Some(connection) = slack.into_iter().next() else {
        return Ok(());
    };
    let mut conn = pool.acquire().await?;
    let Some((_, ws)) = workspace(&mut conn, account_id).await? else {
        return Ok(());
    };
    drop(conn);
    slack::post_daily_plan(pool, &ws, &connection, date)
        .await
        .map_err(Failure::from)
}

#[cfg(test)]
mod tests {
    use super::wrote;

    #[test]
    fn a_service_wrote_text_only_when_its_words_differ() {
        let ours = Some("Buy paint & tape\n\n- 2 < 3 tins\n");
        for (theirs, expected) in [
            (ours, false),
            (Some("Buy paint & tape\r\n\r\n- 2 < 3 tins"), false),
            (Some(" Buy paint & tape\n- 2 < 3  tins "), false),
            (Some("Buy paint &amp; tape\n\n- 2 &lt; 3 tins"), true),
            (Some("Buy paint & tape\n\n- 2 < 3 tins\nCall me"), true),
            (Some("Buy paint"), true),
            (Some(" \n"), false),
            (None, false),
        ] {
            assert_eq!(wrote(theirs, ours), expected, "{theirs:?}");
        }
        assert!(wrote(Some("Buy paint"), None));
    }
}
