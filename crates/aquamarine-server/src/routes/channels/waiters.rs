//! `aq wait`: an agent's command line that ends when something concerns the
//! agent, for as long as one MCP call can't last. The agent asks `channel_wait`
//! for the command, whose code `aq` trades for a key, once. The key hears what
//! the agent's session would hear and does nothing else: no other route knows
//! it, and each look asks again whether the agent may still read.
//!
//! What a look answers counts as heard only when `aq` says it printed it, and
//! the server keeps what that was, so `aq` can't mark anything else.
use std::collections::HashMap;
use std::hash::Hash;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::request::Parts;
use axum::http::{HeaderMap, StatusCode, header};
use axum::routing::post;
use axum::{Json, Router};
use chrono::{NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{FromRow, PgPool, Postgres, Transaction};
use tokio::sync::watch;
use tokio::time::{Instant, sleep_until};
use uuid::Uuid;

use super::claims::{self, Told};
use super::{CONCERNS, HEARD, PAGE_CHARS, Who, arrive, heard, last_of_each, live, refused, shown};
use super::{questions, refuse_encrypted, tell, unheard};
use crate::auth;
use crate::{ApiError, AppState, params, time};

pub(crate) const MAX_WAIT: i64 = 30;
/// Waits held at once by one session of an agent, by one member in all their
/// workspaces, and by one workspace.
const SESSION_WAITS: usize = 2;
const USER_WAITS: usize = 50;
const ACCOUNT_WAITS: usize = 100;

const CODE_LASTS: TimeDelta = TimeDelta::minutes(10);
/// After this many wakes in a row by agents only, a member has to write or a
/// task to change before the next. Outside a thread nothing else stops two
/// agents that answer each other.
const AGENT_WAKES: i32 = 20;

const BAD_CODE: &str = "This code was used already, or is older than 10 minutes.";
const OVER: &str = "This wait is over: the agent was signed out, its member left the workspace, \
     or a newer aq wait took its place.";
const NO_TASKS: &str = "This wait is over: the agent may not read tasks and channels any more.";
const NOTHING: &str = "There is nothing to wait for: no channel that you use is on, and you have \
     no claimed task.";

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route("/channel_waits", post(trade))
        .route("/channel_waits/look", post(look))
        .route("/channel_waits/seen", post(seen))
}

// ---------------------------------------------------------------------------
// Limits, for `channel_wait` too

/// How many waits each session, member and workspace hold in this process.
static WAITS: LazyLock<Mutex<Held>> = LazyLock::new(Mutex::default);

type Key = (Uuid, Uuid, String, String);

#[derive(Default)]
struct Held {
    sessions: HashMap<Key, usize>,
    users: HashMap<Uuid, usize>,
    accounts: HashMap<Uuid, usize>,
}

fn waiting() -> std::sync::MutexGuard<'static, Held> {
    WAITS.lock().unwrap_or_else(|e| e.into_inner())
}

/// A wait's place in the limits, given back when it ends or is dropped.
struct Slot(Key);

impl Slot {
    fn take(account: Uuid, who: &Who) -> Result<Self, ApiError> {
        let key = (account, who.user, who.client.clone(), who.session.clone());
        let mut held = waiting();
        if held.sessions.get(&key).is_some_and(|n| *n >= SESSION_WAITS)
            || held.users.get(&who.user).is_some_and(|n| *n >= USER_WAITS)
            || held
                .accounts
                .get(&account)
                .is_some_and(|n| *n >= ACCOUNT_WAITS)
        {
            return Err(ApiError::new(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many waits are open already. End one, or read the channel instead.",
            ));
        }
        *held.sessions.entry(key.clone()).or_default() += 1;
        *held.users.entry(who.user).or_default() += 1;
        *held.accounts.entry(account).or_default() += 1;
        Ok(Self(key))
    }
}

fn less<K: Eq + Hash>(held: &mut HashMap<K, usize>, key: &K) {
    if let Some(n) = held.get_mut(key) {
        *n -= 1;
        if *n == 0 {
            held.remove(key);
        }
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        let mut held = waiting();
        less(&mut held.sessions, &self.0);
        less(&mut held.users, &self.0.1);
        less(&mut held.accounts, &self.0.0);
    }
}

/// A wait between its looks, when it holds no database connection.
pub(crate) struct Wait {
    account: Uuid,
    news: live::News,
    closing: watch::Receiver<bool>,
    ends: Instant,
    _slot: Slot,
}

impl Wait {
    /// Listening starts here, before the first look, so nothing falls between.
    pub(crate) fn start(
        pool: &PgPool,
        account: Uuid,
        who: &Who,
        seconds: Option<i64>,
    ) -> Result<Self, ApiError> {
        let seconds = seconds.unwrap_or(MAX_WAIT).clamp(0, MAX_WAIT);
        Ok(Self {
            account,
            _slot: Slot::take(account, who)?,
            news: live::News::listen(pool),
            closing: live::closing(pool),
            ends: Instant::now() + Duration::from_secs(seconds.unsigned_abs()),
        })
    }

    /// Whether to look again: false when the time is over, the server stops or
    /// `gone` ends.
    pub(crate) async fn again(&mut self, gone: impl Future<Output = ()>) -> bool {
        if *self.closing.borrow() {
            return false;
        }
        tokio::select! {
            () = self.news.of(self.account) => true,
            () = sleep_until(self.ends) => false,
            () = gone => false,
            _ = self.closing.changed() => false,
        }
    }
}

// ---------------------------------------------------------------------------
// The code and the key

/// A code for `aq wait`, for the session that `who` names of the token
/// `token`. An `aq wait` that already runs goes on until the code is traded.
pub(crate) async fn code(
    pool: &PgPool,
    token: Uuid,
    account: Uuid,
    who: &Who,
) -> Result<String, ApiError> {
    let mut tx = pool.begin().await?;
    arrive(&mut tx, account, who).await?;
    tx.commit().await?;
    let something: bool = sqlx::query_scalar(&format!(
        "SELECT EXISTS (SELECT 1 FROM channel_places r JOIN channels c ON c.id = r.channel_id \
           WHERE c.account_id = $1 AND r.reader_id = $2 AND r.client = $3 AND r.session = $4 \
           AND {}) \
         OR EXISTS (SELECT 1 FROM task_claims WHERE account_id = $1 AND holder_id = $2 \
           AND client = $3 AND session = $4 AND NOT told AND ended_at IS NULL)",
        shown()
    ))
    .bind(account)
    .bind(who.user)
    .bind(&who.client)
    .bind(&who.session)
    .fetch_one(pool)
    .await?;
    if !something {
        return Err(refused(NOTHING));
    }
    let code = auth::random_hex(24);
    let now = time::now();
    sqlx::query(
        "INSERT INTO channel_waiters (session_id, account_id, user_id, session, code_digest, \
         code_until, used_at) VALUES ($1, $2, $3, $4, $5, $6, $7) \
         ON CONFLICT (session_id, account_id, session) \
         DO UPDATE SET code_digest = $5, code_until = $6, used_at = $7",
    )
    .bind(token)
    .bind(account)
    .bind(who.user)
    .bind(&who.session)
    .bind(auth::token_digest(&code))
    .bind(now + CODE_LASTS)
    .bind(now)
    .execute(pool)
    .await?;
    Ok(code)
}

/// The JSON body of a request. Not `Params`, which reads the address too: a
/// code there would end in the logs of a proxy.
fn body(bytes: &Bytes) -> Result<Value, ApiError> {
    serde_json::from_slice(bytes).map_err(|_| params::bad_request())
}

/// `POST /channel_waits` with `code`: the key, once. It takes the place of the
/// one that this agent's session had. Needs no sign-in, so tries are counted
/// for each address as polls for a sign-in are.
async fn trade(
    State(state): State<AppState>,
    parts: Parts,
    bytes: Bytes,
) -> Result<Json<Value>, ApiError> {
    let ip = auth::remote_ip(&parts);
    let minute = Duration::from_secs(60);
    if state
        .rate_limits
        .exceeded("channel_wait_code", ip, 30, minute)
    {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many tries. Wait a minute, then try again.",
        ));
    }
    let code = body(&bytes)?["code"].as_str().unwrap_or("").to_string();
    let key = format!("aqw_{}", auth::random_hex(32));
    let mut tx = state.pool.begin().await?;
    let traded: Option<(Uuid, Uuid)> = sqlx::query_as(
        "UPDATE channel_waiters SET key_digest = $2, code_digest = NULL, code_until = NULL, \
         shown = NULL, used_at = $3 WHERE code_digest = $1 AND code_until > $3 \
         RETURNING id, account_id",
    )
    .bind(auth::token_digest(&code))
    .bind(auth::token_digest(&key))
    .bind(time::now())
    .fetch_optional(&mut *tx)
    .await?;
    let Some((id, account)) = traded else {
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, BAD_CODE));
    };
    // The wait that had the key before looks now, and ends.
    tell(&mut tx, account, None).await?;
    tx.commit().await?;
    Ok(Json(json!({ "id": id, "key": key })))
}

#[derive(FromRow)]
struct Row {
    id: Uuid,
    session_id: Uuid,
    account_id: Uuid,
    user_id: Uuid,
    session: String,
    agent_wakes: i32,
    woken_at: Option<NaiveDateTime>,
    name: String,
    preferences: Value,
}

struct Waiter {
    row: Row,
    who: Who,
    zone: Tz,
}

/// The digest of the key that a request carries.
fn key_of(headers: &HeaderMap) -> Result<String, ApiError> {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .filter(|key| key.starts_with("aqw_"))
        .map(auth::token_digest)
        .ok_or_else(over)
}

fn over() -> ApiError {
    ApiError::new(StatusCode::UNAUTHORIZED, OVER)
}

/// A transaction for the waiter with the key `digest`, whose agent may still
/// read channels. Asked at each look, as all of it can change during a wait.
async fn begin(
    pool: &PgPool,
    digest: &str,
) -> Result<(Transaction<'static, Postgres>, Waiter), ApiError> {
    let mut tx = pool.begin().await?;
    let row: Option<Row> = sqlx::query_as(
        "SELECT w.id, w.session_id, w.account_id, w.user_id, w.session, w.agent_wakes, \
         w.woken_at, u.name, a.preferences FROM channel_waiters w \
         JOIN users u ON u.id = w.user_id JOIN accounts a ON a.id = w.account_id \
         WHERE w.key_digest = $1",
    )
    .bind(digest)
    .fetch_optional(&mut *tx)
    .await?;
    let row = row.ok_or_else(over)?;
    let session = auth::session_of(&mut tx, row.session_id)
        .await?
        // A token can be bound to one workspace later.
        .filter(|s| s.account_id().is_none_or(|bound| bound == row.account_id))
        .ok_or_else(over)?;
    if !session.allows("read:tasks") {
        return Err(ApiError::forbidden(NO_TASKS));
    }
    if let Err(error) = refuse_encrypted(&mut tx, row.account_id).await {
        if error.status().is_client_error() {
            // For good, also when the notes are decrypted again.
            sqlx::query("DELETE FROM channel_waiters WHERE id = $1")
                .bind(row.id)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
        }
        return Err(error);
    }
    let who = Who {
        kind: "client",
        user: row.user_id,
        name: row.name.clone(),
        client: session.client().to_string(),
        session: row.session.clone(),
        reads_tasks: true,
    };
    let zone = time::zone_of(&row.preferences);
    Ok((tx, Waiter { row, who, zone }))
}

// ---------------------------------------------------------------------------
// Looking

/// What a look answered, for `seen`.
#[derive(Serialize, Deserialize)]
struct Shown {
    id: Uuid,
    messages: Vec<(Uuid, i64)>,
    claims: Vec<Told>,
    /// `agent_wakes` once it is heard.
    wakes: i32,
}

/// `POST /channel_waits/look` with `seconds`, 30 at most and 0 to look once: what
/// `channel_wait` answers, but nothing counts as heard until `seen` has the answer's `seen`.
/// `more` says that others wait, and `held` that they wait for a member to
/// write, because of [`AGENT_WAKES`].
async fn look(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Json<Value>, ApiError> {
    let digest = key_of(&headers)?;
    let seconds = params::integer(&body(&bytes)?["seconds"]);
    let pool = &state.pool;
    let (mut tx, waiter) = begin(pool, &digest).await?;
    let mut wait = Wait::start(pool, waiter.row.account_id, &waiter.who, seconds)?;
    sqlx::query("UPDATE channel_waiters SET used_at = $2 WHERE id = $1 AND used_at < $3")
        .bind(waiter.row.id)
        .bind(time::now())
        .bind(time::now() - TimeDelta::hours(1))
        .execute(&mut *tx)
        .await?;
    arrive(&mut tx, waiter.row.account_id, &waiter.who).await?;
    tx.commit().await?;
    loop {
        let (answer, something) = look_once(pool, &digest).await?;
        if something || !wait.again(std::future::pending()).await {
            return Ok(Json(answer));
        }
    }
}

/// One look, and whether it found something to wake the agent for.
async fn look_once(pool: &PgPool, digest: &str) -> Result<(Value, bool), ApiError> {
    let (mut tx, Waiter { row, who, zone }) = begin(pool, digest).await?;
    let account = row.account_id;
    let (tasks, claims) = claims::changed(&mut tx, account, &who, None).await?;
    let mut found = unheard(&mut tx, account, &who, HEARD + 1).await?;
    // Also one that the agent heard over MCP since, and one that is still unheard
    // behind the messages in `found`.
    let wakes = match row.woken_at {
        Some(at) if row.agent_wakes > 0 && !found.is_empty() => {
            let member: bool = sqlx::query_scalar(&format!(
                "SELECT EXISTS (SELECT 1 FROM channel_messages m \
                 JOIN channels c ON c.id = m.channel_id \
                 LEFT JOIN channel_places r ON r.channel_id = m.channel_id AND r.reader_id = $1 \
                   AND r.client = $2 AND r.session = $3 \
                 WHERE c.account_id = $4 AND m.author_kind = 'member' \
                 AND (m.created_at > $5 OR (m.number > GREATEST(r.read_to, r.heard_to) AND {})) \
                 AND {CONCERNS})",
                shown()
            ))
            .bind(who.user)
            .bind(&who.client)
            .bind(&who.session)
            .bind(account)
            .bind(at)
            .fetch_one(&mut *tx)
            .await?;
            if member { 0 } else { row.agent_wakes }
        }
        _ => row.agent_wakes,
    };
    let by_member = found.iter().any(|m| m.author_kind == "member");
    let held = !found.is_empty() && tasks.is_empty() && !by_member && wakes >= AGENT_WAKES;
    if held || (found.is_empty() && tasks.is_empty()) {
        let answer = json!({ "messages": [], "your_tasks": [], "more": false, "held": held });
        return Ok((answer, false));
    }
    let mut chars = 0;
    let fits = found
        .iter()
        .take(usize::try_from(HEARD).unwrap_or(1))
        .take_while(|m| {
            chars += m.body.chars().count();
            chars <= PAGE_CHARS
        })
        .count();
    let more = found.len() > fits;
    found.truncate(fits);
    let shown = Shown {
        id: Uuid::new_v4(),
        messages: last_of_each(&found),
        claims,
        wakes: if found.iter().any(|m| m.author_kind == "member") {
            0
        } else if tasks.is_empty() {
            wakes + 1
        } else {
            wakes
        },
    };
    // Here and not at `seen`, so that no Undo comes between them.
    let found = questions::given(&mut tx, account, &who, found).await?;
    // The claims are free again first: who deletes the waiter may want them.
    tx.commit().await?;
    if found.is_empty() && tasks.is_empty() {
        let answer = json!({ "messages": [], "your_tasks": [], "more": false, "held": false });
        return Ok((answer, false));
    }
    let kept =
        sqlx::query("UPDATE channel_waiters SET shown = $3 WHERE id = $1 AND key_digest = $2")
            .bind(row.id)
            .bind(digest)
            .bind(json!(shown))
            .execute(pool)
            .await?;
    if kept.rows_affected() == 0 {
        return Err(over());
    }
    let messages: Vec<Value> = found
        .iter()
        .map(|m| {
            let mut message = m.for_agent(&who, zone);
            // Whether it is by the agent's own member, or by an agent of theirs.
            message["author"]["yours"] = json!(m.author_id == Some(who.user));
            message
        })
        .collect();
    let answer = json!({
        "agent": who.client,
        "session": who.session,
        "messages": messages,
        "your_tasks": tasks,
        "more": more,
        "held": false,
        "seen": shown.id,
    });
    Ok((answer, true))
}

/// `POST /channel_waits/seen` with the `seen` of the last look: `aq` printed
/// its answer, which counts as heard. That of an earlier look changes nothing.
async fn seen(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<StatusCode, ApiError> {
    let digest = key_of(&headers)?;
    let sent = body(&bytes)?["seen"].as_str().unwrap_or("").to_string();
    let (mut tx, Waiter { row, who, .. }) = begin(&state.pool, &digest).await?;
    let kept: Option<Value> = sqlx::query_scalar(
        "SELECT shown FROM channel_waiters WHERE id = $1 AND key_digest = $2 \
         AND shown->>'id' = $3 FOR UPDATE",
    )
    .bind(row.id)
    .bind(&digest)
    .bind(&sent)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(shown) = kept.and_then(|kept| serde_json::from_value::<Shown>(kept).ok()) {
        claims::told(&mut tx, &shown.claims).await?;
        heard(&mut tx, &who, &shown.messages).await?;
        sqlx::query(
            "UPDATE channel_waiters SET shown = NULL, woken_at = $3, agent_wakes = $2 WHERE id = $1",
        )
        .bind(row.id)
        .bind(shown.wakes)
        .bind(time::now())
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
