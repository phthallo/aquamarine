//! `GET /live`: a server-sent event stream of the workspace's changes and
//! of the member's AI runs as they are written, so the app need not ask
//! every few seconds. Asking still works, and the app falls back to it
//! when this stream is unavailable or drops.
//!
//! Triggers (migration `create_live_notify_triggers`) notify on every
//! `changes` insert and `ai_runs` write. One listener per process, on a
//! connection of its own, hands them to the open streams. A change notice
//! holds the newest change id and the record types only; a run's text goes
//! only to its own member's full sessions with AI on, as
//! `GET /ai/runs/:id` would answer it. Those of
//! `create_live_notify_working_triggers` say that what `GET /working`
//! answers a member may have changed, to their full sessions with AI on or
//! off: a workflow that asks no model runs with AI off too. So does `needs`,
//! that the member put a card of Needs you off, or took that back. `channel`
//! names a channel that has something new, without its text.
use std::collections::{BTreeSet, HashMap, HashSet};
use std::convert::Infallible;
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::Duration;

use axum::Router;
use axum::extract::State;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use futures_util::stream::{self, Stream};
use serde::Deserialize;
use serde_json::json;
use sqlx::PgPool;
use sqlx::postgres::{PgListener, PgPoolOptions};
use tokio::sync::{broadcast, watch};
use tokio::time::Instant;
use uuid::Uuid;

use super::views;
use crate::auth::{Controller, Ctx, Rule, Session};
use crate::{ApiError, AppState};

pub struct LiveController;

impl Controller for LiveController {
    const PATH: &'static str = "live";
    const READ: Rule = Rule::AnyRead;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new().route("/live", get(live))
}

/// The `pg_notify` channel the triggers write to, `dismiss_question`
/// (routes/ai/runs.rs), Tomorrow in Needs you (routes/needs.rs) and channels
/// (routes/channels.rs).
pub(super) const CHANNEL: &str = "aquamarine_live";
/// Open streams per server process. A tab holds one.
const MAX_STREAMS: usize = 200;
/// Open streams per session: a few tabs of one browser or app.
const MAX_PER_SESSION: usize = 4;
/// A comment line this often keeps proxies from closing a quiet stream.
const HEARTBEAT: Duration = Duration::from_secs(15);
/// A stream ends after this long and the app opens a new one, so a revoked
/// session, a removed member or AI turned off holds a stream no longer.
const LIFETIME: Duration = Duration::from_secs(5 * 60);
/// Notices kept for a stream that has not read them; one that falls
/// further behind is told it missed some.
const BACKLOG: usize = 256;
/// How long the listener waits before connecting again after a failure.
const RECONNECT: Duration = Duration::from_secs(5);

#[derive(Clone)]
enum Notice {
    Changes {
        account: Uuid,
        cursor: i64,
        types: Arc<[String]>,
    },
    Run(Arc<RunText>),
    Working {
        account: Uuid,
        user: Uuid,
    },
    Needs {
        account: Uuid,
        user: Uuid,
    },
    /// Something in a project's channel or, with no project, in General.
    Channel {
        account: Uuid,
        project: Option<Uuid>,
    },
    /// The listener lost its connection, so notices may have been missed.
    Missed,
}

#[derive(sqlx::FromRow)]
struct RunText {
    id: Uuid,
    user: Uuid,
    account: Uuid,
    status: String,
    reply: String,
    error: Option<String>,
    actions: i64,
    /// What the run is doing now (`ai/step.rs`).
    step: Option<String>,
}

/// What a trigger sends: never a record's text.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Raw {
    Changes {
        account: Uuid,
        cursor: i64,
        types: Vec<String>,
    },
    Run {
        id: Uuid,
        user: Uuid,
    },
    Working {
        account: Uuid,
        user: Uuid,
    },
    Needs {
        account: Uuid,
        user: Uuid,
    },
    Channel {
        account: Uuid,
        project: Option<Uuid>,
    },
}

#[derive(Default)]
struct Counts {
    total: usize,
    sessions: HashMap<Uuid, usize>,
    /// Members with a stream that takes run text: the listener reads a
    /// run's text only for them.
    readers: HashMap<Uuid, usize>,
}

struct Hub {
    sender: broadcast::Sender<Notice>,
    counts: Mutex<Counts>,
    listening: OnceLock<()>,
    /// Whether the listener is connected and listening now.
    heard: watch::Sender<bool>,
    closing: watch::Sender<bool>,
}

static HUB: LazyLock<Hub> = LazyLock::new(|| Hub {
    sender: broadcast::channel(BACKLOG).0,
    counts: Mutex::default(),
    listening: OnceLock::new(),
    heard: watch::channel(false).0,
    closing: watch::channel(false).0,
});

/// How long a new stream waits for the listener before saying it is ready.
const LISTEN_WAIT: Duration = Duration::from_secs(5);

/// A stream's place in the limits, given back when the stream ends.
struct Slot {
    session: Uuid,
    reader: Option<Uuid>,
}

impl Hub {
    fn counts(&self) -> std::sync::MutexGuard<'_, Counts> {
        self.counts.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn take(&self, session: Uuid, reader: Option<Uuid>) -> Result<Slot, ApiError> {
        let mut counts = self.counts();
        if counts.total >= MAX_STREAMS {
            return Err(ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "Too many open streams. Try again later.",
            ));
        }
        let mine = counts.sessions.entry(session).or_default();
        if *mine >= MAX_PER_SESSION {
            return Err(ApiError::new(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many open streams for this session.",
            ));
        }
        *mine += 1;
        counts.total += 1;
        if let Some(user) = reader {
            *counts.readers.entry(user).or_default() += 1;
        }
        Ok(Slot { session, reader })
    }

    fn reads(&self, user: Uuid) -> bool {
        self.counts().readers.contains_key(&user)
    }

    /// Starts the listener once per process.
    fn start(&self, pool: &PgPool) {
        self.listening.get_or_init(|| {
            tokio::spawn(listen(pool.clone()));
        });
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        let mut counts = HUB.counts();
        counts.total = counts.total.saturating_sub(1);
        if let Some(n) = counts.sessions.get_mut(&self.session) {
            *n -= 1;
            if *n == 0 {
                counts.sessions.remove(&self.session);
            }
        }
        if let Some(user) = self.reader
            && let Some(n) = counts.readers.get_mut(&user)
        {
            *n -= 1;
            if *n == 0 {
                counts.readers.remove(&user);
            }
        }
    }
}

/// Turns true when the server shuts down, for a stream outside this module.
pub(crate) fn closing(pool: &PgPool) -> watch::Receiver<bool> {
    HUB.start(pool);
    HUB.closing.subscribe()
}

/// The notices an agent's wait looks at (`routes/channels.rs`).
pub(crate) struct News(broadcast::Receiver<Notice>);

impl News {
    pub(crate) fn listen(pool: &PgPool) -> Self {
        HUB.start(pool);
        Self(HUB.sender.subscribe())
    }

    /// Ends when a channel or a task of `account` may have changed.
    pub(crate) async fn of(&mut self, account: Uuid) {
        loop {
            let about = match self.0.recv().await {
                Ok(Notice::Channel { account, .. }) => account,
                Ok(Notice::Changes { account, types, .. }) if types.iter().any(|t| t == "Task") => {
                    account
                }
                Ok(Notice::Missed) | Err(broadcast::error::RecvError::Lagged(_)) => return,
                Ok(_) => continue,
                Err(broadcast::error::RecvError::Closed) => std::future::pending().await,
            };
            if about == account {
                return;
            }
        }
    }
}

/// Ends the open streams when the server stops: they would hold the graceful
/// shutdown until they end.
pub fn close_streams() {
    HUB.closing.send_replace(true);
}

/// Whether the server is stopping.
pub(crate) fn stopping() -> bool {
    *HUB.closing.borrow()
}

async fn listen(pool: PgPool) {
    // A pool of its own, so the listener never takes one of the
    // connections requests use.
    let own = PgPoolOptions::new()
        .max_connections(1)
        .connect_lazy_with((*pool.connect_options()).clone());
    loop {
        let mut listener = match PgListener::connect_with(&own).await {
            Ok(listener) => listener,
            Err(error) => {
                tracing::warn!(%error, "live: cannot listen");
                tokio::time::sleep(RECONNECT).await;
                continue;
            }
        };
        if let Err(error) = listener.listen(CHANNEL).await {
            tracing::warn!(%error, "live: cannot listen");
            tokio::time::sleep(RECONNECT).await;
            continue;
        }
        // Whatever was written while nothing listened reaches no stream, so
        // the open ones sync once. Sent before `heard`, so a stream waiting
        // to say `ready` does not also get it.
        let _ = HUB.sender.send(Notice::Missed);
        HUB.heard.send_replace(true);
        loop {
            match listener.try_recv().await {
                Ok(Some(first)) => {
                    let mut payloads = vec![first.payload().to_owned()];
                    while let Some(next) = listener.next_buffered() {
                        payloads.push(next.payload().to_owned());
                    }
                    pass_on(&pool, &payloads).await;
                }
                // The connection dropped: listen again on a new one.
                Ok(None) => break,
                Err(error) => {
                    tracing::warn!(%error, "live: listener failed");
                    break;
                }
            }
        }
        HUB.heard.send_replace(false);
        tokio::time::sleep(RECONNECT).await;
    }
}

/// Folds a burst of notices into one per workspace, one per run and one per
/// member's work, and sends them to the streams.
async fn pass_on(pool: &PgPool, payloads: &[String]) {
    let mut changes: HashMap<Uuid, (i64, BTreeSet<String>)> = HashMap::new();
    let mut runs: Vec<Uuid> = Vec::new();
    let mut working: HashSet<(Uuid, Uuid)> = HashSet::new();
    let mut needs: HashSet<(Uuid, Uuid)> = HashSet::new();
    let mut channels: HashSet<(Uuid, Option<Uuid>)> = HashSet::new();
    for payload in payloads {
        match serde_json::from_str::<Raw>(payload) {
            Ok(Raw::Changes {
                account,
                cursor,
                types,
            }) => {
                let entry = changes.entry(account).or_default();
                entry.0 = entry.0.max(cursor);
                entry.1.extend(types);
            }
            Ok(Raw::Run { id, user }) => {
                if HUB.reads(user) && !runs.contains(&id) {
                    runs.push(id);
                }
            }
            Ok(Raw::Working { account, user }) => {
                working.insert((account, user));
            }
            Ok(Raw::Needs { account, user }) => {
                needs.insert((account, user));
            }
            Ok(Raw::Channel { account, project }) => {
                channels.insert((account, project));
            }
            Err(error) => tracing::warn!(%error, "live: unreadable notice"),
        }
    }
    for (account, user) in working {
        let _ = HUB.sender.send(Notice::Working { account, user });
    }
    for (account, user) in needs {
        let _ = HUB.sender.send(Notice::Needs { account, user });
    }
    for (account, project) in channels {
        let _ = HUB.sender.send(Notice::Channel { account, project });
    }
    for (account, (cursor, types)) in changes {
        let _ = HUB.sender.send(Notice::Changes {
            account,
            cursor,
            types: types.into_iter().collect(),
        });
    }
    for id in runs {
        match run_text(pool, id).await {
            Ok(Some(run)) => {
                if !run.reply.is_empty() {
                    crate::measure::mark("live_read");
                }
                let _ = HUB.sender.send(Notice::Run(Arc::new(run)));
            }
            Ok(None) => {}
            Err(error) => tracing::warn!(%error, "live: cannot read a run"),
        }
    }
}

async fn run_text(pool: &PgPool, id: Uuid) -> Result<Option<RunText>, sqlx::Error> {
    sqlx::query_as(
        "SELECT r.id, r.user_id AS \"user\", r.account_id AS account, r.status, \
         coalesce(r.reply, '') AS reply, r.error, \
         (SELECT count(*) FROM ai_actions a WHERE a.ai_run_id = r.id) AS actions, \
         CASE WHEN r.status = 'running' THEN r.step END AS step \
         FROM ai_runs r WHERE r.id = $1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await
}

/// Who a stream is for, and what of a notice it may pass on.
struct Reader {
    session: Session,
    account: Uuid,
    /// The member, when the session is a full one, as `/working` asks for.
    member: Option<Uuid>,
    /// The member, when the stream takes their runs' text.
    runs: Option<Uuid>,
}

impl Reader {
    /// The record types of a change notice this session can read, as
    /// `GET /changes` filters them.
    fn readable(&self, types: &[String]) -> Vec<String> {
        types
            .iter()
            .filter(|t| match views::family(t) {
                Some(family) => self.session.allows(&format!("read:{family}")),
                None => self.session.full(),
            })
            .cloned()
            .collect()
    }
}

struct Live {
    receiver: broadcast::Receiver<Notice>,
    closing: watch::Receiver<bool>,
    reader: Reader,
    ends: Instant,
    ready: bool,
    /// Per run, how much of the reply this stream has sent, so each event
    /// carries only the new text.
    sent: HashMap<Uuid, Sent>,
    _slot: Slot,
}

/// `GET /live`: `ready` first, then `changes`, `run`, `working`, `needs`,
/// `channel` and `missed` events.
async fn live(
    ctx: Ctx<LiveController>,
    State(state): State<AppState>,
) -> Result<Response, ApiError> {
    let member = ctx.session.full().then_some(ctx.user.id);
    let runs = member.filter(|_| ctx.user.ai_enabled);
    // The app waits a moment and then finds the new server, where a stream
    // that ends at once would have it ask again at once.
    if stopping() {
        return Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "the server is stopping",
        ));
    }
    let slot = HUB.take(ctx.session.id, runs)?;
    HUB.start(&state.pool);
    let live = Live {
        receiver: HUB.sender.subscribe(),
        closing: HUB.closing.subscribe(),
        reader: Reader {
            session: ctx.session,
            account: ctx.account.id,
            member,
            runs,
        },
        ends: Instant::now() + LIFETIME,
        ready: false,
        sent: HashMap::new(),
        _slot: slot,
    };
    let mut response = Sse::new(events(live))
        .keep_alive(KeepAlive::new().interval(HEARTBEAT))
        .into_response();
    // Proxies such as nginx would otherwise hold the events back.
    response
        .headers_mut()
        .insert("x-accel-buffering", HeaderValue::from_static("no"));
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

fn events(live: Live) -> impl Stream<Item = Result<Event, Infallible>> {
    stream::unfold(live, |mut live| async move {
        if !live.ready {
            live.ready = true;
            // Ready only once notices can reach the stream, so that a sync
            // on `ready` misses nothing; a stream that waits longer gets a
            // `missed` event when the listener starts.
            let mut heard = HUB.heard.subscribe();
            let up = tokio::time::timeout(LISTEN_WAIT, heard.wait_for(|up| *up))
                .await
                .is_ok_and(|waited| waited.is_ok());
            // The sync on `ready` covers what was queued before it, such as
            // the `missed` the listener sent when it started.
            if up {
                live.receiver = HUB.sender.subscribe();
            }
            // An app that is not told `working` comes keeps polling.
            let data = json!({ "working": live.reader.member.is_some() });
            let event = Event::default().event("ready").data(data.to_string());
            return Some((Ok(event), live));
        }
        loop {
            if *live.closing.borrow() {
                return None;
            }
            let notice = tokio::select! {
                _ = tokio::time::sleep_until(live.ends) => return None,
                _ = live.closing.changed() => return None,
                notice = live.receiver.recv() => notice,
            };
            let event = match notice {
                Ok(notice) => live.event(&notice),
                Err(broadcast::error::RecvError::Lagged(_)) => Some(missed()),
                Err(broadcast::error::RecvError::Closed) => return None,
            };
            if let Some(event) = event {
                return Some((Ok(event), live));
            }
        }
    })
}

fn missed() -> Event {
    Event::default().event("missed").data("{}")
}

impl Live {
    fn event(&mut self, notice: &Notice) -> Option<Event> {
        match notice {
            Notice::Missed => Some(missed()),
            Notice::Working { account, user } => (*account == self.reader.account
                && self.reader.member == Some(*user))
            .then(|| Event::default().event("working").data("{}")),
            Notice::Needs { account, user } => (*account == self.reader.account
                && self.reader.member == Some(*user))
            .then(|| Event::default().event("needs").data("{}")),
            Notice::Channel { account, project } => {
                if *account != self.reader.account {
                    return None;
                }
                self.reader.member?;
                let data = json!({ "id": super::channels::key(*project) });
                Some(Event::default().event("channel").data(data.to_string()))
            }
            Notice::Changes {
                account,
                cursor,
                types,
            } => {
                if *account != self.reader.account {
                    return None;
                }
                let types = self.reader.readable(types);
                if types.is_empty() {
                    return None;
                }
                let data = json!({ "cursor": cursor, "types": types });
                Some(Event::default().event("changes").data(data.to_string()))
            }
            Notice::Run(run) => {
                if self.reader.runs != Some(run.user) || run.account != self.reader.account {
                    return None;
                }
                let (at, text) = self.piece(run);
                let data = json!({
                    "id": run.id,
                    "status": run.status,
                    "error": run.error,
                    "actions": run.actions,
                    "step": run.step,
                    "at": at,
                    "text": text,
                });
                if run.status != "running" {
                    self.sent.remove(&run.id);
                }
                Some(Event::default().event("run").data(data.to_string()))
            }
        }
    }

    /// The reply from where this stream last left it, with that place in
    /// UTF-16 units; all of it when it no longer starts with what was sent.
    /// A failed turn puts the reply back to what it was before the turn,
    /// and the next one can grow it past the old length with other text,
    /// so the place counts only while the text before it is unchanged.
    fn piece<'a>(&mut self, run: &'a RunText) -> (usize, &'a str) {
        let reply = run.reply.as_str();
        let (from, at) = match self.sent.get(&run.id) {
            Some(sent)
                if reply
                    .get(..sent.bytes)
                    .is_some_and(|before| digest(before) == sent.digest) =>
            {
                (sent.bytes, sent.units)
            }
            _ => (0, 0),
        };
        // A few runs at once at most; a stream that saw many forgets its
        // places and sends each reply whole next time.
        if self.sent.len() >= 8 && !self.sent.contains_key(&run.id) {
            self.sent.clear();
        }
        self.sent.insert(
            run.id,
            Sent {
                bytes: reply.len(),
                units: at + reply[from..].encode_utf16().count(),
                digest: digest(reply),
            },
        );
        (at, &reply[from..])
    }
}

/// How much of a run's reply a stream has sent.
struct Sent {
    bytes: usize,
    /// The same length in UTF-16 units, as the app's strings count it.
    units: usize,
    digest: u64,
}

fn digest(text: &str) -> u64 {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    hasher.finish()
}
