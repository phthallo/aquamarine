//! `aq wait`: an agent's command line that ends when something concerns the
//! agent, for as long as one MCP call can't last. The agent asks `channel_wait`
//! for the command, whose code `aq` trades for a key, once. The key hears what
//! the agent's session would hear, says which subagents it runs, and does nothing
//! else: no other route knows it, and each look asks again whether the agent may
//! still read.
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
use sqlx::{FromRow, PgConnection, PgPool, Postgres, Transaction};
use tokio::sync::watch;
use tokio::time::{Instant, sleep_until};
use uuid::Uuid;

use aquamarine_core::untrusted::invisible;

use super::claims::{self, Told};
use super::subagents::KEY;
use super::{
    CONCERNS, HEARD, PAGE_CHARS, PLACE_LASTS, Who, arrive, heard, last_of_each, live, refused,
    shown,
};
use super::{checks, given, questions, refuse_encrypted, subagents as to_subagents, tell, unheard};
use crate::auth;
use crate::{ApiError, AppState, params, time};

pub(crate) const MAX_WAIT: i64 = 30;
/// Waits held at once by one session of an agent, by one member in all their
/// workspaces, and by one workspace.
const SESSION_WAITS: usize = 2;
const USER_WAITS: usize = 50;
const ACCOUNT_WAITS: usize = 100;

/// After its last look an agent still counts as waiting for this long, as `aq`
/// looks again at once and an agent that waits over MCP soon does.
const LOOKS_AGAIN: TimeDelta = TimeDelta::seconds(30);

const MAX_SUBAGENTS: usize = 20;
const MAX_KIND: usize = 60;
const MAX_DESCRIPTION: usize = 100;
const MAX_AGENT_ID: usize = 100;
/// Subagents are gone this long after the last sign of their session, which
/// then ended without a word.
pub(super) const SUBAGENTS_LAST: TimeDelta = TimeDelta::minutes(30);
/// The most agents that a channel says are waiting.
const MAX_WAITING: i64 = 20;

const CODE_LASTS: TimeDelta = TimeDelta::minutes(10);
/// After this many wakes in a row by agents only, a member has to write or a
/// task to change before the next. Outside a thread nothing else stops two
/// agents that answer each other.
const AGENT_WAKES: i32 = 20;

const BAD_CODE: &str = "This code was used already, or is older than 10 minutes.";
const OVER: &str = "This wait is over: the agent was signed out, its member left the workspace, \
     or a newer aq wait took its place.";
const NO_TASKS: &str = "This wait is over: the agent may not read tasks and channels any more.";
const NO_REPORT: &str = "The agent may not change tasks, so it can't say which subagents it runs.";
const NOTHING: &str = "There is nothing to wait for: no channel that you use is on, and you have \
     no claimed task.";

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route("/channel_waits", post(trade))
        .route("/channel_waits/look", post(look))
        .route("/channel_waits/seen", post(seen))
        .route("/channel_waits/subagents", post(subagents))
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
    /// When its agent no longer counts as waiting, unless it looks again.
    pub(crate) until: NaiveDateTime,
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
            until: time::now() + TimeDelta::seconds(seconds) + LOOKS_AGAIN,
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
    given::arrives(&mut tx, account, who).await?;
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
    // Of the agent session that had the key before.
    sqlx::query("DELETE FROM channel_subagents WHERE waiter_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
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
    /// Whether its agent may change tasks.
    writes: bool,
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
        member: row.user_id,
        name: row.name.clone(),
        client: session.client().to_string(),
        session: row.session.clone(),
        reads_tasks: true,
    };
    let zone = time::zone_of(&row.preferences);
    let writes = session.allows("write:tasks");
    let waiter = Waiter {
        row,
        who,
        zone,
        writes,
    };
    Ok((tx, waiter))
}

// ---------------------------------------------------------------------------
// Looking

/// What a look answered, for `seen`.
#[derive(Serialize, Deserialize)]
struct Shown {
    id: Uuid,
    messages: Vec<(Uuid, i64)>,
    claims: Vec<Told>,
    #[serde(default)]
    checks: Vec<checks::Told>,
    /// `agent_wakes` once it is heard.
    wakes: i32,
}

/// The `woke` of an answer, which `aq hook` sends with its next look. It wakes an
/// agent that may then read over MCP, and no `seen` counts that.
#[derive(Clone, Copy, Serialize, Deserialize)]
struct Woke {
    times: i32,
    at: NaiveDateTime,
}

/// `POST /channel_waits/look` with `seconds`, 30 at most and 0 to look once: what
/// `channel_wait` answers, but nothing counts as heard until `seen` has the answer's `seen`.
/// `more` says that others wait, and `held` that they wait for a member to
/// write, because of [`AGENT_WAKES`]. With `woke` the answer has it too.
async fn look(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<Json<Value>, ApiError> {
    let digest = key_of(&headers)?;
    let body = body(&bytes)?;
    let seconds = params::integer(&body["seconds"]);
    let woke = body.get("woke");
    let counts = woke.is_some();
    let woke = woke.and_then(|woke| Woke::deserialize(woke).ok());
    let pool = &state.pool;
    let (mut tx, waiter) = begin(pool, &digest).await?;
    let mut wait = Wait::start(pool, waiter.row.account_id, &waiter.who, seconds)?;
    sqlx::query("UPDATE channel_waiters SET used_at = $2 WHERE id = $1 AND used_at < $3")
        .bind(waiter.row.id)
        .bind(time::now())
        .bind(time::now() - TimeDelta::hours(1))
        .execute(&mut *tx)
        .await?;
    let Waiter { row, who, .. } = waiter;
    sqlx::query(&format!("{} AND w.id = $2", stale()))
        .bind(time::now() - SUBAGENTS_LAST)
        .bind(row.id)
        .execute(&mut *tx)
        .await?;
    arrive(&mut tx, row.account_id, &who).await?;
    // One that looks once doesn't wait.
    let waits = seconds != Some(0);
    if waits {
        super::waits(&mut tx, row.account_id, &who, Some(wait.until)).await?;
    }
    tx.commit().await?;
    loop {
        let (mut answer, something) = look_once(pool, &digest, woke).await?;
        if !counts && let Some(answer) = answer.as_object_mut() {
            answer.remove("woke");
        }
        if something && waits {
            let mut tx = pool.begin().await?;
            super::waits(&mut tx, row.account_id, &who, None).await?;
            tx.commit().await?;
        }
        if something || !wait.again(std::future::pending()).await {
            return Ok(Json(answer));
        }
    }
}

/// One look, and whether it found something to wake the agent for.
async fn look_once(
    pool: &PgPool,
    digest: &str,
    woke: Option<Woke>,
) -> Result<(Value, bool), ApiError> {
    let (
        mut tx,
        Waiter {
            mut row, who, zone, ..
        },
    ) = begin(pool, digest).await?;
    if let Some(woke) = woke.filter(|woke| woke.times > row.agent_wakes) {
        (row.agent_wakes, row.woken_at) = (woke.times, Some(woke.at));
    }
    let account = row.account_id;
    let (mut tasks, claims) = claims::changed(&mut tx, account, &who, None).await?;
    let (work, checks) = checks::changed(&mut tx, account, &who, false).await?;
    tasks.extend(work);
    given::arrives(&mut tx, account, &who).await?;
    let mut found = unheard(&mut tx, account, &who, HEARD + 1).await?;
    // Also one that the agent heard over MCP since, and one that is still unheard
    // behind the messages in `found`. A task that it was given and an answer to its
    // question count as a member's: there is one of each task and question.
    let wakes = match row.woken_at {
        Some(at) if row.agent_wakes > 0 && !found.is_empty() => {
            let waited_for: bool = sqlx::query_scalar(&format!(
                "SELECT EXISTS (SELECT 1 FROM channel_messages m \
                 JOIN channels c ON c.id = m.channel_id \
                 LEFT JOIN channel_places r ON r.channel_id = m.channel_id AND r.reader_id = $1 \
                   AND r.client = $2 AND r.session = $3 \
                 WHERE c.account_id = $4 AND (m.author_kind = 'member' \
                   OR EXISTS (SELECT 1 FROM task_briefs b WHERE b.message_id = m.id \
                     AND b.state = 'given' AND b.by_user = $1 AND b.to_client = $2 \
                     AND COALESCE(b.to_session, $3) = $3) \
                   OR EXISTS (SELECT 1 FROM channel_questions q JOIN channel_messages o \
                     ON o.id = q.message_id WHERE q.answer_id = m.id \
                     AND (o.author_id, o.client, o.session) = ($1, $2, $3))) \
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
            if waited_for { 0 } else { row.agent_wakes }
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
        checks,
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
    to_subagents::handed(&mut tx, &who, &found).await?;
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
            // One for a subagent of it. A newer `aq` quotes only the words.
            if message["subagent"]["id"].is_string() {
                message["subagent"]["words"] = json!(m.body);
            }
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
        "woke": Woke { times: shown.wakes, at: time::now() },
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
        checks::told(&mut tx, &shown.checks).await?;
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

// ---------------------------------------------------------------------------
// Who waits, and with which subagents

/// That the session of subagent `s` gave a sign since `$1`: a report, a call or a
/// look.
pub(super) const FRESH: &str = "(s.seen_at >= $1 OR EXISTS (SELECT 1 FROM channel_places p \
       JOIN channels c ON c.id = p.channel_id WHERE c.account_id = w.account_id \
       AND p.reader_id = w.user_id AND p.client = w.client AND p.session = w.session \
       AND p.used_at > $1))";

/// Deletes the subagents of the other sessions.
fn stale() -> String {
    format!(
        "DELETE FROM channel_subagents s USING channel_waiters w \
         WHERE w.id = s.waiter_id AND NOT {FRESH}"
    )
}

pub(crate) async fn clear_subagents(pool: &PgPool) -> Result<(), sqlx::Error> {
    sqlx::query(&stale())
        .bind(time::now() - SUBAGENTS_LAST)
        .execute(pool)
        .await?;
    Ok(())
}

/// How many subagents of `who` still work, as its `aq hook` said.
pub(super) async fn subagents_of(
    conn: &mut PgConnection,
    account: Uuid,
    who: &Who,
) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT count(*) FROM channel_subagents s JOIN channel_waiters w ON w.id = s.waiter_id \
         WHERE w.account_id = $1 AND w.user_id = $2 AND w.client = $3 AND w.session = $4 \
         AND s.seen_at > $5",
    )
    .bind(account)
    .bind(who.user)
    .bind(&who.client)
    .bind(&who.session)
    .bind(time::now() - SUBAGENTS_LAST)
    .fetch_one(conn)
    .await
}

/// Words that others wrote, on one line, without what shows nothing.
pub(super) fn cleaned(text: &str, most: usize) -> String {
    let shows: String = text
        .chars()
        .map(|c| if c.is_whitespace() { ' ' } else { c })
        .filter(|c| !invisible(*c))
        .collect();
    let words: Vec<&str> = shows.split_whitespace().collect();
    words.join(" ").chars().take(most).collect()
}

/// `POST /channel_waits/subagents` with `subagents`, all that run now, each with
/// `id`, `kind` and, from a newer `aq`, `description`: they take the place of those reported before. All of them,
/// because only one report is kept each second and several start at once.
async fn subagents(
    State(state): State<AppState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Result<StatusCode, ApiError> {
    let digest = key_of(&headers)?;
    let sent = body(&bytes)?;
    let sent = sent["subagents"]
        .as_array()
        .ok_or_else(params::bad_request)?;
    let text = |one: &Value, key: &str| one[key].as_str().unwrap_or_default().replace('\0', "");
    let running: HashMap<String, (String, String)> = sent
        .iter()
        .map(|one| {
            let kind = cleaned(&text(one, "kind"), MAX_KIND);
            let description = cleaned(&text(one, "description"), MAX_DESCRIPTION);
            (text(one, "id"), (kind, description))
        })
        .filter(|(id, _)| !id.is_empty() && id.chars().count() <= MAX_AGENT_ID)
        .take(MAX_SUBAGENTS)
        .collect();
    let (ids, told): (Vec<String>, Vec<(String, String)>) = running.into_iter().unzip();
    let (kinds, descriptions): (Vec<String>, Vec<String>) = told.into_iter().unzip();
    let (mut tx, waiter) = begin(&state.pool, &digest).await?;
    if !waiter.writes {
        return Err(ApiError::forbidden(NO_REPORT));
    }
    let Waiter { row, who, .. } = waiter;
    let now = time::now();
    let kept = sqlx::query(
        "UPDATE channel_waiters SET reported_at = $3, client = $4 WHERE id = $1 \
         AND key_digest = $2 AND (reported_at IS NULL OR reported_at <= $3 - interval '1 second')",
    )
    .bind(row.id)
    .bind(&digest)
    .bind(now)
    .bind(&who.client)
    .execute(&mut *tx)
    .await?;
    if kept.rows_affected() == 0 {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Report subagents at most once a second.",
        ));
    }
    sqlx::query("DELETE FROM channel_subagents WHERE waiter_id = $1")
        .bind(row.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO channel_subagents (waiter_id, agent_id, kind, description, seen_at) \
         SELECT $1, n.*, $5 FROM unnest($2::text[], $3::text[], $4::text[]) AS n",
    )
    .bind(row.id)
    .bind(&ids)
    .bind(&kinds)
    .bind(&descriptions)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    let shown: Vec<Option<Uuid>> = sqlx::query_scalar(
        "SELECT c.project_id FROM channel_places r JOIN channels c ON c.id = r.channel_id \
         WHERE c.account_id = $1 AND r.reader_id = $2 AND r.client = $3 AND r.session = $4 \
         AND r.used_at > $5",
    )
    .bind(row.account_id)
    .bind(who.user)
    .bind(&who.client)
    .bind(&who.session)
    .bind(now - PLACE_LASTS)
    .fetch_all(&mut *tx)
    .await?;
    for project in shown {
        tell(&mut tx, row.account_id, project).await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The agents that wait now and use `channel`, each app of a member once, with
/// the kinds of the subagents it runs.
pub(super) async fn waiting_in(
    conn: &mut PgConnection,
    account: Uuid,
    channel: Uuid,
) -> Result<Vec<Value>, sqlx::Error> {
    let found: Vec<(Uuid, String, String, Vec<String>)> = sqlx::query_as(
        "SELECT r.reader_id, r.client, u.name, \
         COALESCE(array_agg(s.kind ORDER BY s.kind) FILTER (WHERE s.kind IS NOT NULL), '{}') \
         FROM channel_places r JOIN users u ON u.id = r.reader_id \
         LEFT JOIN channel_waiters w ON w.account_id = $1 AND w.user_id = r.reader_id \
           AND w.client = r.client AND w.session = r.session \
         LEFT JOIN channel_subagents s ON s.waiter_id = w.id \
         WHERE r.channel_id = $2 AND r.client <> '' AND r.waits_until > $3 \
         GROUP BY 1, 2, 3 ORDER BY 2, 3, 1 LIMIT $4",
    )
    .bind(account)
    .bind(channel)
    .bind(time::now())
    .bind(MAX_WAITING)
    .fetch_all(conn)
    .await?;
    Ok(found
        .into_iter()
        .map(|(user, client, member, subagents)| {
            json!({ "name": client, "member": member, "user_id": user, "subagents": subagents })
        })
        .collect())
}

/// A subagent that runs now. `waits` and `at` are of the session that runs it:
/// whether it waits, and when it last used the channel.
#[derive(Deserialize)]
struct Running {
    id: Option<String>,
    kind: String,
    description: String,
    waits: bool,
    at: NaiveDateTime,
}

/// The subagents that the agents of `channel` run now, whether these wait or not,
/// for each app of a member that has any.
pub(super) async fn running_in(
    conn: &mut PgConnection,
    channel: Uuid,
    zone: Tz,
) -> Result<Vec<Value>, sqlx::Error> {
    let found: Vec<(Uuid, String, sqlx::types::Json<Vec<Running>>)> = sqlx::query_as(&format!(
        "SELECT r.reader_id, r.client, jsonb_agg(jsonb_build_object('id', {KEY}, 'kind', s.kind, \
           'description', s.description, 'waits', COALESCE(r.waits_until > $4, false), \
           'at', r.used_at) ORDER BY s.waiter_id, s.agent_id) \
         FROM channel_places r JOIN channels o ON o.id = r.channel_id \
         JOIN channel_waiters w ON w.account_id = o.account_id AND w.user_id = r.reader_id \
           AND w.client = r.client AND w.session = r.session \
         JOIN channel_subagents s ON s.waiter_id = w.id \
         WHERE r.channel_id = $2 AND r.client <> '' AND {FRESH} \
         GROUP BY 1, 2 ORDER BY 2, 1 LIMIT $3"
    ))
    .bind(time::now() - SUBAGENTS_LAST)
    .bind(channel)
    .bind(MAX_WAITING)
    .bind(time::now())
    .fetch_all(conn)
    .await?;
    Ok(found
        .into_iter()
        .map(|(user, client, subagents)| {
            let subagents: Vec<Value> = subagents
                .iter()
                .map(|s| {
                    json!({
                        "id": s.id, "kind": s.kind, "description": s.description,
                        "waits": s.waits, "at": time::json(s.at, zone),
                    })
                })
                .collect();
            json!({ "name": client, "user_id": user, "subagents": subagents })
        })
        .collect())
}
