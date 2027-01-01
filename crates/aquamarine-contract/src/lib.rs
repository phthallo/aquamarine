//! HTTP-level contract tests for `/api/v1`, run against the
//! `aquamarine-server` at `CONTRACT_BASE_URL`. Each case seeds its own
//! workspace straight into the database at `CONTRACT_DATABASE_URL`, so a
//! case passes or fails on the routes it calls and not on what other cases
//! left behind.
//!
//! Responses are checked against the fixtures recorded from Rails in
//! `crates/aquamarine-core/tests/api/` (see [`shape`]): the same status, the
//! same keys and the same JSON types. Ids, timestamps and scrubbed secrets
//! differ between runs, so values are compared only where a case asserts
//! them.
//!
//! The database must be a throwaway one whose name contains "contract"; the
//! runner refuses any other. See `docs/server-routes.md` for setting it up.
pub mod mail;
pub mod runs;
pub mod scenarios;
pub mod shape;

use std::path::PathBuf;
use std::time::Duration;

use serde_json::{Value, json};
use sqlx::postgres::{PgArguments, PgPool, PgPoolOptions};
use sqlx::query::Query;
use sqlx::{Postgres, Row};
use uuid::Uuid;

pub type Outcome = Result<(), String>;

/// What `sessions.token` holds for a plain token: its SHA-256 in hex.
pub fn token_digest(token: &str) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(token.as_bytes()))
}

/// Response keys whose values are never printed, even from a throwaway
/// database.
const SECRET_KEYS: &[&str] = &[
    "token",
    "challenge",
    "challenge_token",
    "secret",
    "code",
    "device_code",
    "user_code",
    "api_key",
    "header_value",
    "oauth_client_secret",
    "access_token",
    "refresh_token",
    "url",
    "wrapped_key",
    "wrapped_signing_key",
    "recovery_check",
    "secondary_token",
    "channel_token",
    "client_secret",
    "signing_secret",
    "verifier",
    "ciphertext",
    "encrypted_private_key",
    "secret_digest",
];

pub struct Env {
    base: String,
    pool: PgPool,
    rt: tokio::runtime::Runtime,
    agent: ureq::Agent,
    fixtures: PathBuf,
}

/// One answer from the server. `body` is `Null` for an empty body and a
/// string for a body that is not JSON.
#[derive(Debug)]
pub struct Resp {
    pub status: u16,
    pub body: Value,
    /// The body as sent, for a download that is not text.
    pub bytes: Vec<u8>,
    /// Header names in lowercase.
    pub headers: Vec<(String, String)>,
    pub method: String,
    pub path: String,
}

/// A workspace seeded for one case: an identity with a user, a workspace it
/// owns and a full device token.
pub struct Workspace<'e> {
    pub env: &'e Env,
    pub account_id: Uuid,
    pub identity_id: Uuid,
    pub user_id: Uuid,
    pub email: String,
    pub token: String,
}

pub enum Body<'a> {
    None,
    Json(&'a Value),
    /// Multipart parts as (field name, file name, contents).
    Multipart(&'a [(&'a str, &'a str, &'a str)]),
    /// Multipart parts whose contents are bytes, such as a zip.
    Files(&'a [(&'a str, &'a str, &'a [u8])]),
    /// Bytes sent as they are, with this `Content-Type`.
    Raw(&'a str, &'a [u8]),
}

impl Env {
    /// `None` when `CONTRACT_BASE_URL` is unset, so a plain `cargo test`
    /// without a server skips the suite.
    pub fn from_env() -> Result<Option<Env>, String> {
        let Ok(base) = std::env::var("CONTRACT_BASE_URL") else {
            return Ok(None);
        };
        let database = std::env::var("CONTRACT_DATABASE_URL")
            .map_err(|_| "CONTRACT_DATABASE_URL is not set".to_string())?;
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| e.to_string())?;
        let pool = rt
            .block_on(PgPoolOptions::new().max_connections(2).connect(&database))
            .map_err(|e| format!("cannot connect to CONTRACT_DATABASE_URL: {e}"))?;
        let name: String = rt
            .block_on(sqlx::query_scalar("SELECT current_database()").fetch_one(&pool))
            .map_err(|e| e.to_string())?;
        if !name.contains("contract") {
            return Err(format!(
                "refusing to seed {name}: the contract database's name must contain \"contract\""
            ));
        }
        let agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(60)))
            // The server closes a connection whose request body it refused
            // unread, and a request that reuses it fails with "Broken pipe".
            .max_idle_connections(0)
            .build()
            .into();
        Ok(Some(Env {
            base: base.trim_end_matches('/').to_string(),
            pool,
            rt,
            agent,
            fixtures: PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../aquamarine-core/tests/api"),
        }))
    }

    /// The server at `base` with its own database `name` on this one's
    /// Postgres, for a case that starts servers itself.
    pub fn beside(&self, base: &str, name: &str) -> Result<Env, String> {
        let options = (*self.pool.connect_options()).clone().database(name);
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| e.to_string())?;
        let pool = rt
            .block_on(
                PgPoolOptions::new()
                    .max_connections(2)
                    .connect_with(options),
            )
            .map_err(|e| e.to_string())?;
        Ok(Env {
            base: base.to_string(),
            pool,
            rt,
            agent: self.agent.clone(),
            fixtures: self.fixtures.clone(),
        })
    }

    pub fn exec(&self, query: Query<'_, Postgres, PgArguments>) -> Result<u64, String> {
        self.rt
            .block_on(query.execute(&self.pool))
            .map(|r| r.rows_affected())
            .map_err(|e| format!("seed SQL failed: {e}"))
    }

    /// Runs a script of several statements in one transaction, the way the
    /// server runs a migration.
    pub fn exec_script(&self, sql: &str) -> Result<(), String> {
        self.rt
            .block_on(async {
                let mut tx = self.pool.begin().await?;
                sqlx::raw_sql(sql).execute(&mut *tx).await?;
                tx.commit().await
            })
            .map_err(|e| format!("seed SQL failed: {e}"))
    }

    /// A transaction on its own connection, for holding a lock while a
    /// request runs, so that a case can change a row between a route's
    /// read and its write.
    pub fn begin(&self) -> Result<sqlx::Transaction<'static, Postgres>, String> {
        self.rt
            .block_on(self.pool.begin())
            .map_err(|e| e.to_string())
    }

    pub fn exec_in(
        &self,
        tx: &mut sqlx::Transaction<'static, Postgres>,
        query: Query<'_, Postgres, PgArguments>,
    ) -> Result<u64, String> {
        self.rt
            .block_on(query.execute(&mut **tx))
            .map(|r| r.rows_affected())
            .map_err(|e| format!("seed SQL failed: {e}"))
    }

    pub fn commit(&self, tx: sqlx::Transaction<'static, Postgres>) -> Outcome {
        self.rt.block_on(tx.commit()).map_err(|e| e.to_string())
    }

    /// Waits up to 10 seconds for a statement starting with `prefix` to be
    /// waiting on a lock.
    pub fn wait_for_lock(&self, prefix: &str) -> Outcome {
        for _ in 0..200 {
            let waiting: i64 = self.scalar(
                sqlx::query_scalar(
                    "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' \
                     AND datname = current_database() AND starts_with(query, $1)",
                )
                .bind(prefix.to_string()),
            )?;
            if waiting > 0 {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        Err(format!("no `{prefix}` waited on a lock"))
    }

    /// Waits up to 10 seconds for a statement to be waiting on a lock that
    /// `tx` holds. Unrelated waits are common: Postgres runs the commits
    /// that send a NOTIFY one at a time, across all its databases.
    pub fn wait_for_lock_of(&self, tx: &mut sqlx::Transaction<'static, Postgres>) -> Outcome {
        for _ in 0..200 {
            if self.waiting_behind(tx)? > 0 {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        Err("nothing waited on the transaction's locks".into())
    }

    /// How many connections wait for a lock that `tx` holds, or for one that
    /// waits for it.
    pub fn waiting_behind(
        &self,
        tx: &mut sqlx::Transaction<'static, Postgres>,
    ) -> Result<i64, String> {
        let holder: i32 = self
            .rt
            .block_on(sqlx::query_scalar("SELECT pg_backend_pid()").fetch_one(&mut **tx))
            .map_err(|e| e.to_string())?;
        self.scalar(
            sqlx::query_scalar(
                "WITH RECURSIVE behind(pid) AS (SELECT $1 UNION \
                   SELECT a.pid FROM behind b JOIN pg_stat_activity a \
                   ON a.wait_event_type = 'Lock' AND a.datname = current_database() \
                     AND b.pid = ANY(pg_blocking_pids(a.pid))) \
                 SELECT count(*) - 1 FROM behind",
            )
            .bind(holder),
        )
    }

    /// Runs `query`, which must return one row with a uuid `id`.
    pub fn insert(&self, query: Query<'_, Postgres, PgArguments>) -> Result<Uuid, String> {
        let row = self
            .rt
            .block_on(query.fetch_one(&self.pool))
            .map_err(|e| format!("seed SQL failed: {e}"))?;
        row.try_get("id").map_err(|e| e.to_string())
    }

    /// Runs `query`, which must return one row of one column.
    pub fn scalar<T>(
        &self,
        query: sqlx::query::QueryScalar<'_, Postgres, T, PgArguments>,
    ) -> Result<T, String>
    where
        T: Send + Unpin,
        (T,): for<'r> sqlx::FromRow<'r, sqlx::postgres::PgRow>,
    {
        self.rt
            .block_on(query.fetch_one(&self.pool))
            .map_err(|e| format!("seed SQL failed: {e}"))
    }

    /// An identity with a user (when `name` is given) and a device token.
    pub fn identity(
        &self,
        label: &str,
        name: Option<&str>,
    ) -> Result<(Uuid, Option<Uuid>, String, String), String> {
        let email = format!(
            "{label}-{}@contract.test",
            &Uuid::new_v4().simple().to_string()[..12]
        );
        let identity = self.insert(
            sqlx::query("INSERT INTO identities (email_address, created_at, updated_at) VALUES ($1, now(), now()) RETURNING id")
                .bind(email.clone()),
        )?;
        let user = match name {
            Some(name) => Some(self.insert(
                sqlx::query("INSERT INTO users (identity_id, name, timezone, created_at, updated_at) VALUES ($1, $2, 'UTC', now(), now()) RETURNING id")
                    .bind(identity)
                    .bind(name.to_string()),
            )?),
            None => None,
        };
        let token = self.session(identity, None, None)?;
        Ok((identity, user, email, token))
    }

    /// A device token for `identity`, optionally scoped and bound to a
    /// workspace, as Settings > Account makes them. Without either it stands
    /// for the app's own session, as signing in makes it.
    pub fn session(
        &self,
        identity: Uuid,
        scopes: Option<&[&str]>,
        account: Option<Uuid>,
    ) -> Result<String, String> {
        let token =
            format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())[..36].to_string();
        let interactive = scopes.is_none() && account.is_none();
        let scopes: Option<Vec<String>> = scopes.map(|s| s.iter().map(|x| x.to_string()).collect());
        self.exec(
            sqlx::query("INSERT INTO sessions (identity_id, token, kind, name, scopes, account_id, interactive, created_at, updated_at) VALUES ($1, $2, 'device', 'Contract', $3, $4, $5, now(), now())")
                .bind(identity)
                .bind(token_digest(&token))
                .bind(scopes)
                .bind(account)
                .bind(interactive),
        )?;
        Ok(token)
    }

    /// A workspace named `name`, owned by `user`.
    pub fn account(&self, name: &str, user: Uuid) -> Result<Uuid, String> {
        let account = self.insert(
            sqlx::query("INSERT INTO accounts (name, preferences, onboarded_at, created_at, updated_at) VALUES ($1, $2, now(), now(), now()) RETURNING id")
                .bind(name.to_string())
                .bind(json!({ "timezone": "UTC" })),
        )?;
        self.member(account, user, 2)?;
        Ok(account)
    }

    /// Adds `user` to `account`; role 0 is a member, 1 an admin, 2 the owner.
    pub fn member(&self, account: Uuid, user: Uuid, role: i32) -> Result<Uuid, String> {
        self.insert(
            sqlx::query("INSERT INTO memberships (user_id, account_id, role, created_at, updated_at) VALUES ($1, $2, $3, now(), now()) RETURNING id")
                .bind(user)
                .bind(account)
                .bind(role),
        )
    }

    /// A fresh owner, Kim, with a workspace of her own.
    pub fn workspace(&self) -> Result<Workspace<'_>, String> {
        let (identity_id, user, email, token) = self.identity("kim", Some("Kim"))?;
        let user_id = user.expect("a user");
        let account_id = self.account("Kim's workspace", user_id)?;
        Ok(Workspace {
            env: self,
            account_id,
            identity_id,
            user_id,
            email,
            token,
        })
    }

    pub fn call(
        &self,
        method: &str,
        path: &str,
        token: Option<&str>,
        account: Option<&str>,
        body: Body,
    ) -> Result<Resp, String> {
        let url = format!("{}/api/v1{path}", self.base);
        self.request(method, &url, path, token, account, body)
    }

    /// A request outside `/api/v1`, such as the health check.
    pub fn call_raw(&self, method: &str, path: &str) -> Result<Resp, String> {
        let url = format!("{}{path}", self.base);
        self.request(method, &url, path, None, None, Body::None)
    }

    fn request(
        &self,
        method: &str,
        url: &str,
        path: &str,
        token: Option<&str>,
        account: Option<&str>,
        body: Body,
    ) -> Result<Resp, String> {
        let mut headers = vec![("Accept".to_string(), "application/json".to_string())];
        if let Some(token) = token {
            headers.push(("Authorization".into(), format!("Bearer {token}")));
        }
        if let Some(account) = account {
            headers.push(("X-Aquamarine-Account".into(), account.to_string()));
        }
        let payload: Option<Vec<u8>> = match body {
            Body::None => None,
            Body::Json(value) => {
                headers.push(("Content-Type".into(), "application/json".into()));
                Some(serde_json::to_vec(value).map_err(|e| e.to_string())?)
            }
            Body::Multipart(parts) => {
                let parts: Vec<_> = parts
                    .iter()
                    .map(|&(field, file, contents)| (field, file, contents.as_bytes()))
                    .collect();
                Some(multipart(&parts, &mut headers))
            }
            Body::Files(parts) => Some(multipart(parts, &mut headers)),
            Body::Raw(content_type, bytes) => {
                headers.push(("Content-Type".into(), content_type.to_string()));
                Some(bytes.to_vec())
            }
        };
        let result = match (method, payload) {
            ("GET", _) => with_headers(self.agent.get(url), &headers).call(),
            ("DELETE", None) => with_headers(self.agent.delete(url), &headers).call(),
            ("DELETE", Some(bytes)) => with_headers(self.agent.delete(url), &headers)
                .force_send_body()
                .send(&bytes[..]),
            (m, payload) => {
                let builder = match m {
                    "POST" => self.agent.post(url),
                    "PUT" => self.agent.put(url),
                    "PATCH" => self.agent.patch(url),
                    other => return Err(format!("unknown method {other}")),
                };
                with_headers(builder, &headers).send(&payload.unwrap_or_default()[..])
            }
        };
        Self::answer(method, path, result)
    }

    /// A request outside `/api/v1` with only the given headers and a raw
    /// body, as a browser or a provider sends it. Redirects are answered,
    /// not followed.
    pub fn call_out(
        &self,
        method: &str,
        path: &str,
        headers: &[(&str, &str)],
        body: Option<&[u8]>,
    ) -> Result<Resp, String> {
        let url = format!("{}{path}", self.base);
        let headers: Vec<(String, String)> = headers
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        let result = match (method, body) {
            ("GET", _) => with_headers(self.agent.get(&url), &headers)
                .config()
                .max_redirects(0)
                .max_redirects_will_error(false)
                .build()
                .call(),
            ("POST", body) => with_headers(self.agent.post(&url), &headers)
                .config()
                .max_redirects(0)
                .max_redirects_will_error(false)
                .build()
                .send(body.unwrap_or_default()),
            ("DELETE", body) => with_headers(self.agent.delete(&url), &headers)
                .config()
                .max_redirects(0)
                .max_redirects_will_error(false)
                .build()
                .force_send_body()
                .send(body.unwrap_or_default()),
            ("OPTIONS", _) => with_headers(self.agent.options(&url), &headers)
                .config()
                .max_redirects(0)
                .max_redirects_will_error(false)
                .build()
                .call(),
            (other, _) => return Err(format!("call_out does not send {other}")),
        };
        // The query can hold a token or an OAuth state.
        Self::answer(method, path.split('?').next().unwrap_or(path), result)
    }

    fn answer(
        method: &str,
        path: &str,
        result: Result<ureq::http::Response<ureq::Body>, ureq::Error>,
    ) -> Result<Resp, String> {
        let mut response = result.map_err(|e| format!("{method} {path}: {e}"))?;
        let status = response.status().as_u16();
        let headers = response
            .headers()
            .iter()
            .map(|(name, value)| {
                let value = String::from_utf8_lossy(value.as_bytes()).into_owned();
                (name.as_str().to_string(), value)
            })
            .collect();
        let bytes = response
            .body_mut()
            .with_config()
            .limit(64 * 1024 * 1024)
            .read_to_vec()
            .map_err(|e| format!("{method} {path}: {e}"))?;
        let text = String::from_utf8_lossy(&bytes);
        let body = if text.trim().is_empty() {
            Value::Null
        } else {
            serde_json::from_str(&text).unwrap_or_else(|_| Value::String(text.into_owned()))
        };
        Ok(Resp {
            status,
            body,
            bytes,
            headers,
            method: method.to_string(),
            path: path.to_string(),
        })
    }

    pub fn fixture(&self, name: &str) -> Result<Value, String> {
        let path = self.fixtures.join(format!("{name}.json"));
        let text = std::fs::read_to_string(&path).map_err(|e| format!("fixture {name}: {e}"))?;
        serde_json::from_str(&text).map_err(|e| format!("fixture {name}: {e}"))
    }

    /// A fixture recorded from a workspace with end-to-end encryption, less
    /// the fields only sealed records carry, for checking the same route on
    /// plain records.
    pub fn unsealed(&self, fixture: &str) -> Result<Value, String> {
        fn strip(value: &mut Value) {
            match value {
                Value::Object(map) => {
                    map.remove("ciphertext");
                    map.remove("key_version");
                    map.values_mut().for_each(strip);
                }
                Value::Array(items) => items.iter_mut().for_each(strip),
                _ => {}
            }
        }
        let mut recorded = self.fixture(fixture)?;
        strip(&mut recorded["response"]);
        Ok(recorded)
    }

    pub fn expect_unsealed(&self, resp: &Resp, fixture: &str) -> Outcome {
        self.expect_recorded(resp, fixture, &self.unsealed(fixture)?, &[])
    }

    /// The fixture's status and the shape of its response, with `free`
    /// paths (see [`shape::check`]) allowed any contents.
    pub fn expect_free(&self, resp: &Resp, fixture: &str, free: &[&str]) -> Outcome {
        self.expect_recorded(resp, fixture, &self.fixture(fixture)?, free)
    }

    /// [`Env::expect_free`] against a fixture the case has already loaded,
    /// and perhaps narrowed.
    pub fn expect_recorded(
        &self,
        resp: &Resp,
        fixture: &str,
        recorded: &Value,
        free: &[&str],
    ) -> Outcome {
        let status = recorded["status"].as_u64().unwrap_or(0) as u16;
        if resp.status != status {
            return Err(format!(
                "{} {}: expected {status} as in {fixture}, got {}: {}",
                resp.method,
                resp.path,
                resp.status,
                excerpt(&resp.body)
            ));
        }
        shape::check(&recorded["response"], &resp.body, free)
            .map_err(|e| format!("{} {} against {fixture}: {e}", resp.method, resp.path))
    }

    pub fn expect(&self, resp: &Resp, fixture: &str) -> Outcome {
        self.expect_free(resp, fixture, &[])
    }
}

fn with_headers<B>(
    mut builder: ureq::RequestBuilder<B>,
    headers: &[(String, String)],
) -> ureq::RequestBuilder<B> {
    for (name, value) in headers {
        builder = builder.header(name, value);
    }
    builder
}

impl Workspace<'_> {
    pub fn account(&self) -> String {
        self.account_id.to_string()
    }

    pub fn call(&self, method: &str, path: &str, body: Body) -> Result<Resp, String> {
        self.env
            .call(method, path, Some(&self.token), Some(&self.account()), body)
    }

    pub fn get(&self, path: &str) -> Result<Resp, String> {
        self.call("GET", path, Body::None)
    }

    pub fn post(&self, path: &str, body: Value) -> Result<Resp, String> {
        self.call("POST", path, Body::Json(&body))
    }

    pub fn patch(&self, path: &str, body: Value) -> Result<Resp, String> {
        self.call("PATCH", path, Body::Json(&body))
    }

    pub fn put(&self, path: &str, body: Value) -> Result<Resp, String> {
        self.call("PUT", path, Body::Json(&body))
    }

    pub fn delete(&self, path: &str) -> Result<Resp, String> {
        self.call("DELETE", path, Body::None)
    }

    pub fn delete_with(&self, path: &str, body: Value) -> Result<Resp, String> {
        self.call("DELETE", path, Body::Json(&body))
    }

    /// A setup call that must succeed; answers its JSON.
    pub fn made(&self, method: &str, path: &str, body: Value) -> Result<Value, String> {
        let resp = self.call(method, path, Body::Json(&body))?;
        resp.ok()?;
        Ok(resp.body)
    }

    /// The id of a record a setup POST made.
    pub fn create(&self, path: &str, body: Value) -> Result<String, String> {
        let made = self.made("POST", path, body)?;
        id_of(&made)
    }

    /// A token for this workspace with only `scopes`.
    pub fn scoped(&self, scopes: &[&str]) -> Result<String, String> {
        self.env.session(self.identity_id, Some(scopes), None)
    }

    /// The token that `POST /settings/devices` makes from `body`.
    pub fn create_token(&self, body: Value) -> Result<String, String> {
        let made = self.made("POST", "/settings/devices", body)?;
        let token = made["token"].as_str().map(str::to_string);
        token.ok_or_else(|| "no token".into())
    }
}

/// A server-sent event stream left open while a case makes other calls.
/// `Env::answer` reads a body to its end, which such a stream never has.
pub struct Events {
    lines: std::io::BufReader<ureq::BodyReader<'static>>,
}

/// How long a case may hold a stream open, reads included.
const STREAM_LIMIT: Duration = Duration::from_secs(20);

impl Env {
    /// Opens the event stream at `path` under `/api/v1`; fails on any
    /// status but 200.
    pub fn events(&self, path: &str, token: &str, account: &str) -> Result<Events, String> {
        self.events_with(path, token, account, &[])
    }

    /// [`Env::events`] with more headers.
    pub fn events_with(
        &self,
        path: &str,
        token: &str,
        account: &str,
        headers: &[(&str, &str)],
    ) -> Result<Events, String> {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(STREAM_LIMIT))
            .build()
            .into();
        let mut request = agent
            .get(format!("{}/api/v1{path}", self.base))
            .header("Accept", "text/event-stream")
            .header("Authorization", format!("Bearer {token}"))
            .header("X-Aquamarine-Account", account);
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let response = request.call().map_err(|e| format!("GET {path}: {e}"))?;
        if response.status() != 200 {
            return Err(format!("GET {path}: answered {}", response.status()));
        }
        Ok(Events {
            lines: std::io::BufReader::new(response.into_body().into_reader()),
        })
    }
}

impl Events {
    /// The next event as (name, data), skipping comment lines.
    pub fn event(&mut self) -> Result<(String, String), String> {
        use std::io::BufRead;
        let (mut name, mut data) = (String::from("message"), String::new());
        loop {
            let mut line = String::new();
            let read = self
                .lines
                .read_line(&mut line)
                .map_err(|e| format!("event stream: {e}"))?;
            if read == 0 {
                return Err("event stream ended".into());
            }
            let line = line.trim_end_matches(['\r', '\n']);
            if line.is_empty() {
                if !data.is_empty() {
                    return Ok((name, data));
                }
            } else if let Some(rest) = line.strip_prefix("event:") {
                name = rest.trim().to_string();
            } else if let Some(rest) = line.strip_prefix("data:") {
                data.push_str(rest.strip_prefix(' ').unwrap_or(rest));
            }
        }
    }

    /// The next event named `name`, skipping others; its data as JSON.
    pub fn next_named(&mut self, name: &str) -> Result<Value, String> {
        loop {
            let (event, data) = self.event()?;
            if event == name {
                return serde_json::from_str(&data).map_err(|e| format!("{name} event: {e}"));
            }
        }
    }
}

impl Resp {
    /// Fails unless the status is 2xx.
    pub fn ok(&self) -> Outcome {
        if (200..300).contains(&self.status) {
            Ok(())
        } else {
            Err(format!(
                "setup {} {} answered {}: {}",
                self.method,
                self.path,
                self.status,
                excerpt(&self.body)
            ))
        }
    }

    /// The status and `{"error": message}` body of a refusal.
    pub fn refused(&self, status: u16, message: &str) -> Outcome {
        let got = self.body.get("error").and_then(Value::as_str);
        if self.status == status && got == Some(message) {
            Ok(())
        } else {
            Err(format!(
                "{} {}: expected {status} {message:?}, got {}: {}",
                self.method,
                self.path,
                self.status,
                excerpt(&self.body)
            ))
        }
    }

    pub fn status(&self, status: u16) -> Outcome {
        if self.status == status {
            Ok(())
        } else {
            Err(format!(
                "{} {}: expected {status}, got {}: {}",
                self.method,
                self.path,
                self.status,
                excerpt(&self.body)
            ))
        }
    }

    /// The value at a JSON pointer.
    pub fn at(&self, pointer: &str) -> &Value {
        self.body.pointer(pointer).unwrap_or(&Value::Null)
    }

    pub fn same(&self, pointer: &str, expected: Value) -> Outcome {
        let got = self.at(pointer);
        if *got == expected {
            Ok(())
        } else {
            Err(format!(
                "{} {}: {pointer} is {}, expected {}",
                self.method,
                self.path,
                excerpt(got),
                excerpt(&expected)
            ))
        }
    }

    /// The `field` of each element of the array at `pointer`.
    pub fn pluck(&self, pointer: &str, field: &str) -> Vec<Value> {
        self.at(pointer)
            .as_array()
            .map(|items| items.iter().map(|i| i[field].clone()).collect())
            .unwrap_or_default()
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }
}

/// A `multipart/form-data` body of (field name, file name, contents) parts;
/// adds its content type to `headers`.
fn multipart(parts: &[(&str, &str, &[u8])], headers: &mut Vec<(String, String)>) -> Vec<u8> {
    let boundary = format!("contract{}", Uuid::new_v4().simple());
    let mut out = Vec::new();
    for (field, file, contents) in parts {
        out.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"{field}\"; filename=\"{file}\"\r\nContent-Type: application/octet-stream\r\n\r\n"
            )
            .as_bytes(),
        );
        out.extend_from_slice(contents);
        out.extend_from_slice(b"\r\n");
    }
    out.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    headers.push((
        "Content-Type".into(),
        format!("multipart/form-data; boundary={boundary}"),
    ));
    out
}

pub fn id_of(value: &Value) -> Result<String, String> {
    value["id"]
        .as_str()
        .map(str::to_string)
        .ok_or_else(|| format!("no id in {}", excerpt(value)))
}

/// A short, printable form of a body with secret values hidden.
pub fn excerpt(value: &Value) -> String {
    let text = redact(value).to_string();
    if text.chars().count() > 400 {
        format!("{}...", text.chars().take(400).collect::<String>())
    } else {
        text
    }
}

fn redact(value: &Value) -> Value {
    match value {
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(k, v)| {
                    // A publishing domain's token is under `value`.
                    let hidden = (SECRET_KEYS.contains(&k.as_str()) && v.is_string())
                        || v.as_str()
                            .is_some_and(|s| s.starts_with("aquamarine-verify="));
                    (
                        k.clone(),
                        if hidden { json!("[hidden]") } else { redact(v) },
                    )
                })
                .collect(),
        ),
        Value::Array(items) => Value::Array(items.iter().map(redact).collect()),
        other => other.clone(),
    }
}
