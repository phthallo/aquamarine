//! Keeps `page_passages`, the vectors of notes and canvases for search by
//! meaning, up to date in the workspaces that the operator lists, and compares
//! questions with them ([`ask`], [`nearest`]). The service that makes vectors is
//! crates/aquamarine-meaning.
//!
//! The indexer is one task in one server process: it works on a connection of
//! its own, whose advisory lock keeps other processes out, and it ends and
//! starts again with that connection. It asks for one passage at a time, then
//! rests as long as that took, and holds no transaction and no other lock
//! while it waits. Vectors are private content: they are only in the database
//! and, until their note is saved, in the indexer's memory, and no log line has
//! text, titles or ids of notes.
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use aquamarine_core::note_write::passages::{MOST_PASSAGES, Passage, passages};
use chrono::{NaiveDateTime, TimeDelta};
use futures_util::TryStreamExt;
use hmac::{Hmac, Mac};
use serde::Deserialize;
use serde_json::json;
use sha2::Sha256;
use sqlx::{Connection, PgConnection, PgExecutor, PgPool, Row};
use uuid::Uuid;

use crate::routes::pages::canvas;
use crate::{time, verifier};

/// How long a note must be left alone before it is indexed again.
const QUIET: TimeDelta = TimeDelta::minutes(2);
/// How often to look for changed notes when there is nothing to do.
const LOOK: Duration = Duration::from_secs(30);
/// How often to compare every note with the table, for what [`LOOK`] missed:
/// a change that was committed long after its time, or another model.
const COMPARE: Duration = Duration::from_secs(60 * 60);
/// How often a process that isn't the indexer tries to become it.
const TAKE_OVER: Duration = Duration::from_secs(60);
/// How long the service may take for one passage. It should take a second.
const ANSWER: Duration = Duration::from_secs(30);
/// How long a search waits for the vector of its question.
const QUESTION: Duration = Duration::from_secs(1);
const FIRST_WAIT: Duration = Duration::from_secs(5);
const LONGEST_WAIT: Duration = Duration::from_secs(10 * 60);
/// The most vectors kept in memory of notes that aren't finished: 20 of the
/// longest notes, about 2 MB.
const MOST_KEPT: usize = 20 * MOST_PASSAGES;
/// The numbers in a vector, and the most bytes in an answer with one.
const WIDTH: usize = 384;
const ANSWER_BYTES: usize = 64 * 1024;
/// Any key for `pg_try_advisory_lock`.
const LOCK: i64 = 0x6171_6d5f_6d65_616e;

/// SQL that holds for the pages in `p` that have vectors: plain notes and
/// canvases, archived ones too, where notes are not end-to-end encrypted.
const INDEXED: &str = "p.kind IN ('page', 'canvas') AND COALESCE(p.ciphertext, '') = '' \
     AND NOT EXISTS (SELECT 1 FROM extension_installs i WHERE i.account_id = p.account_id \
     AND i.extension_id = 'aquamarine' \
     AND COALESCE(i.encrypted_collections -> 'pages', 'null'::jsonb) <> 'null'::jsonb)";
/// SQL that holds when the page in `p` has the vectors of its present text by
/// the model `$1`.
const DONE: &str = "EXISTS (SELECT 1 FROM page_passages x WHERE x.page_id = p.id \
     AND x.place = 0 AND x.edited_at = p.edited_at AND x.model = $1)";

/// `AQUAMARINE_MEANING_URL`, the service's address, and
/// `AQUAMARINE_MEANING_WORKSPACES`, the ids of the workspaces whose notes are
/// indexed. Without a workspace nothing is.
pub struct Settings {
    url: String,
    workspaces: Vec<Uuid>,
}

impl Settings {
    pub(crate) fn from_env() -> Result<Self, String> {
        let var = |name| std::env::var(name).unwrap_or_default();
        let url = var("AQUAMARINE_MEANING_URL").trim().to_string();
        let workspaces = var("AQUAMARINE_MEANING_WORKSPACES")
            .split(',')
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(|id| {
                Uuid::parse_str(id).map_err(|_| {
                    format!(
                        "AQUAMARINE_MEANING_WORKSPACES must be workspace ids separated by commas; \
                         this is not an id: {id}"
                    )
                })
            })
            .collect::<Result<Vec<_>, _>>()?;
        if url.is_empty() {
            return if workspaces.is_empty() {
                Ok(Self { url, workspaces })
            } else {
                Err("AQUAMARINE_MEANING_WORKSPACES needs AQUAMARINE_MEANING_URL too".into())
            };
        }
        // The value isn't repeated: a wrong one may hold a password.
        let base = url::Url::parse(&url)
            .ok()
            .filter(|url| {
                matches!(url.scheme(), "http" | "https")
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.query().is_none()
                    && url.fragment().is_none()
            })
            .ok_or(
                "AQUAMARINE_MEANING_URL must be an http or https address without a user name, \
                 a password or a query, such as http://meaning",
            )?;
        Ok(Self {
            url: format!("{}/vectors", base.as_str().trim_end_matches('/')),
            workspaces,
        })
    }
}

/// Starts the indexer. Without a listed workspace it only deletes the vectors
/// that are left, and ends.
pub fn start(pool: PgPool, settings: Settings) {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let client = reqwest::Client::builder()
        // The text of notes goes to the service and nowhere else.
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(ANSWER)
        .build()
        .ok();
    let service = Arc::new(Service { client, settings });
    let _ = SERVICE.set(service.clone());
    tokio::spawn(run(pool, service));
}

async fn forget_others(conn: &mut PgConnection, settings: &Settings) -> Result<bool, sqlx::Error> {
    let deleted = sqlx::query("DELETE FROM page_passages WHERE account_id <> ALL($1)")
        .bind(&settings.workspaces)
        .execute(conn)
        .await?;
    Ok(deleted.rows_affected() > 0)
}

/// Deletes the vectors of a workspace whose notes are being encrypted, and
/// says whether there were any. The caller has locked its pages, and
/// [`Indexer::save`] saves only under such a lock, on a page that is plain.
pub(crate) async fn forget_workspace(
    conn: &mut PgConnection,
    account: Uuid,
) -> Result<bool, sqlx::Error> {
    let deleted = sqlx::query("DELETE FROM page_passages WHERE account_id = $1")
        .bind(account)
        .execute(conn)
        .await?;
    Ok(deleted.rows_affected() > 0)
}

/// Frees the space of deleted vectors for new rows. It doesn't erase them: no
/// query finds them, but the table's file can have them until that space is
/// used again.
pub(crate) async fn vacuum(db: impl PgExecutor<'_>) {
    if let Err(error) = sqlx::query("VACUUM page_passages").execute(db).await {
        tracing::warn!(%error, "the space of deleted vectors isn't free until the database's own vacuum");
    }
}

/// How long to wait after a failure: longer each time, and logged once.
#[derive(Default)]
struct Trouble {
    wait: Option<Duration>,
}

impl Trouble {
    fn next(&mut self, reason: &dyn std::fmt::Display) -> Duration {
        let wait = match self.wait {
            Some(last) => (last * 2).min(LONGEST_WAIT),
            None => {
                tracing::warn!(%reason, "search by meaning: waiting to try again");
                FIRST_WAIT
            }
        };
        self.wait = Some(wait);
        wait
    }

    fn over(&mut self) {
        if self.wait.take().is_some() {
            tracing::info!("search by meaning: indexing goes on");
        }
    }
}

struct Service {
    /// None when it can't be made, which must not stop the server.
    client: Option<reqwest::Client>,
    settings: Settings,
}

/// What [`ask`] uses, from [`start`] on.
static SERVICE: OnceLock<Arc<Service>> = OnceLock::new();

struct Failure {
    /// Never says what was sent or answered.
    reason: &'static str,
    /// The service is busy or gone. Otherwise it answered, but wrongly, and
    /// may do so for this text only.
    away: bool,
}

#[derive(Deserialize)]
struct Answer {
    model: String,
    vectors: Vec<Vec<f32>>,
}

impl Service {
    /// The model's name and the vector of `text`, a "passage" or a "question".
    async fn vector(&self, kind: &str, text: &str) -> Result<(String, Vec<u8>), Failure> {
        let away = |reason| Failure { reason, away: true };
        let wrong = |reason| Failure {
            reason,
            away: false,
        };
        let lost = |error: reqwest::Error| {
            away(if error.is_timeout() {
                "the service took too long"
            } else {
                "the service can't be reached"
            })
        };
        let client = self.client.as_ref();
        let mut response = client
            .ok_or(away("cannot make the client for AQUAMARINE_MEANING_URL"))?
            .post(&self.settings.url)
            .header("content-type", "application/json")
            .body(json!({ "kind": kind, "texts": [text] }).to_string())
            .send()
            .await
            .map_err(lost)?;
        match response.status().as_u16() {
            200 => {}
            503 => return Err(away("the service is busy")),
            _ => return Err(wrong("the service refused a passage or failed at it")),
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(lost)? {
            if body.len() + chunk.len() > ANSWER_BYTES {
                return Err(wrong("the service's answer is too long"));
            }
            body.extend_from_slice(&chunk);
        }
        serde_json::from_slice::<Answer>(&body)
            .ok()
            .filter(|answer| {
                // Postgres has no text with NUL.
                let named = !answer.model.is_empty() && !answer.model.contains('\0');
                named && answer.vectors.len() == 1
            })
            .and_then(|answer| Some((answer.model, small(&answer.vectors[0])?)))
            .ok_or(wrong(
                "the service's answer is not a model and one vector of 384 numbers",
            ))
    }
}

/// `vector` as signed bytes, scaled so that the largest is 127: most of its
/// numbers are far below 1. The angle to other vectors stays the same.
fn small(vector: &[f32]) -> Option<Vec<u8>> {
    let largest = vector.iter().fold(0.0_f32, |most, n| most.max(n.abs()));
    if vector.len() != WIDTH || !largest.is_normal() || vector.iter().any(|n| !n.is_finite()) {
        return None;
    }
    let bytes = vector.iter().map(|n| (n / largest * 127.0).round() as i8);
    Some(bytes.map(i8::cast_unsigned).collect())
}

async fn run(pool: PgPool, service: Arc<Service>) {
    let (mut trouble, mut database) = (Trouble::default(), Trouble::default());
    loop {
        let wait = match work(&pool, &service, &mut trouble, &mut database).await {
            Ok(true) => return,
            Ok(false) => TAKE_OVER,
            Err(error) => database.next(&error),
        };
        tokio::time::sleep(wait).await;
    }
}

/// Indexes until the connection breaks. Answers whether nothing is left to do,
/// as no workspace is listed; if not, another process is the indexer.
async fn work(
    pool: &PgPool,
    service: &Service,
    trouble: &mut Trouble,
    database: &mut Trouble,
) -> Result<bool, sqlx::Error> {
    // Not one of the pool's, which are few and serve the requests.
    let mut conn = PgConnection::connect_with(&pool.connect_options()).await?;
    let locked: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock($1)")
        .bind(LOCK)
        .fetch_one(&mut conn)
        .await?;
    if !locked {
        return conn.close().await.map(|()| false);
    }
    // Only now: the process that had the lock may have had another list.
    if forget_others(&mut conn, &service.settings).await? {
        vacuum(&mut conn).await;
    }
    if service.settings.workspaces.is_empty() {
        return conn.close().await.map(|()| true);
    }
    let Some(key) = key().await else {
        tracing::warn!("search by meaning: indexing stops, as its signing key can't be made");
        return Ok(true);
    };
    let mut indexer = Indexer {
        conn,
        service,
        trouble,
        key,
        model: String::new(),
        changed: false,
        looked: None,
        compared: None,
        waiting: VecDeque::new(),
        kept: HashMap::new(),
    };
    loop {
        indexer.step().await?;
        database.over();
    }
}

struct Note {
    id: Uuid,
    edited_at: NaiveDateTime,
    account: Uuid,
    passages: Vec<Passage>,
}

enum End {
    /// Saved, or the note was changed, encrypted or deleted meanwhile.
    Settled,
    Failed(Failure),
    /// The service has another model now.
    Model(String),
}

struct Indexer<'a> {
    conn: PgConnection,
    service: &'a Service,
    trouble: &'a mut Trouble,
    key: [u8; 32],
    /// The service's present model.
    model: String,
    /// Whether no note was saved since the model changed. Then another change is
    /// a failure: two models that answer in turn would go on without an end.
    changed: bool,
    /// Notes changed up to this time are in `waiting` or done.
    looked: Option<NaiveDateTime>,
    compared: Option<Instant>,
    /// The next note is the last.
    waiting: VecDeque<Uuid>,
    /// Vectors by the present model, by their hash, of notes that weren't saved
    /// yet because the service failed or the note was changed.
    kept: HashMap<Uuid, HashMap<Vec<u8>, Vec<u8>>>,
}

impl Indexer<'_> {
    async fn step(&mut self) -> Result<(), sqlx::Error> {
        if self.compared.is_none_or(|at| at.elapsed() >= COMPARE) {
            self.kept.clear();
            self.waiting.clear();
            self.looked = None;
            // A text of nobody's, to learn the model's name.
            match self.service.vector("passage", "note").await {
                Ok((model, _)) => {
                    self.model = model;
                    self.trouble.over();
                }
                Err(failure) => {
                    let wait = self.trouble.next(&failure.reason);
                    return self.rest(wait).await;
                }
            }
            self.compared = Some(Instant::now());
        }
        self.look().await?;
        let Some(id) = self.waiting.pop_back() else {
            return self.rest(LOOK).await;
        };
        let Some(note) = self.read(id).await? else {
            return Ok(());
        };
        match self.index(&note).await? {
            End::Settled => {}
            End::Failed(failure) => {
                // Again after all others, in case this note is the reason. A
                // note that gets a wrong answer waits for the next comparison.
                if failure.away {
                    self.waiting.push_front(id);
                }
                let wait = self.trouble.next(&failure.reason);
                self.rest(wait).await?;
            }
            End::Model(model) => {
                self.model = model;
                self.kept.clear();
                self.waiting.clear();
                self.looked = None;
                if std::mem::replace(&mut self.changed, true) {
                    let reason = "the service's model changes before a note is done";
                    let wait = self.trouble.next(&reason);
                    self.rest(wait).await?;
                }
            }
        }
        Ok(())
    }

    /// Waits, and meanwhile keeps no vectors of notes that were encrypted.
    async fn rest(&mut self, time: Duration) -> Result<(), sqlx::Error> {
        let from = Instant::now();
        loop {
            self.forget_kept().await?;
            let left = time.saturating_sub(from.elapsed());
            if left.is_zero() {
                return Ok(());
            }
            tokio::time::sleep(left.min(LOOK)).await;
        }
    }

    /// Drops the kept vectors of notes that were encrypted or deleted.
    async fn forget_kept(&mut self) -> Result<(), sqlx::Error> {
        if self.kept.is_empty() {
            return Ok(());
        }
        let ids: Vec<Uuid> = self.kept.keys().copied().collect();
        let plain: Vec<Uuid> = sqlx::query_scalar(&format!(
            "SELECT p.id FROM pages p WHERE p.id = ANY($1) AND {INDEXED}"
        ))
        .bind(ids)
        .fetch_all(&mut self.conn)
        .await?;
        self.kept.retain(|id, _| plain.contains(id));
        Ok(())
    }

    /// Keeps a vector of the note until it is saved. When there are too many,
    /// the other note with the fewest loses its own.
    fn keep(&mut self, note: Uuid, hash: Vec<u8>, vector: Vec<u8>) {
        self.kept.entry(note).or_default().insert(hash, vector);
        if self.kept.values().map(HashMap::len).sum::<usize>() > MOST_KEPT {
            let others = self.kept.iter().filter(|(id, _)| **id != note);
            if let Some(id) = others.min_by_key(|(_, own)| own.len()).map(|(id, _)| *id) {
                self.kept.remove(&id);
            }
        }
    }

    /// Adds the notes that changed since the last look and are quiet now, the
    /// newest last. The first look compares every note with the table; the
    /// next ones read only the end of the index on `updated_at`.
    async fn look(&mut self) -> Result<(), sqlx::Error> {
        let until = time::now() - QUIET;
        let changed: Vec<Uuid> = sqlx::query_scalar(&format!(
            "SELECT p.id FROM pages p WHERE p.account_id = ANY($2) AND p.updated_at > $3 \
             AND p.updated_at <= $4 AND {INDEXED} AND NOT {DONE} ORDER BY p.edited_at, p.id"
        ))
        .bind(&self.model)
        .bind(&self.service.settings.workspaces)
        .bind(self.looked.unwrap_or_default())
        .bind(until)
        .fetch_all(&mut self.conn)
        .await?;
        self.waiting.extend(changed);
        self.looked = Some(until);
        Ok(())
    }

    /// The note cut into passages, unless it is done, or changed so lately
    /// that a later look finds it.
    async fn read(&mut self, id: Uuid) -> Result<Option<Note>, sqlx::Error> {
        let row = sqlx::query(&format!(
            "SELECT p.account_id, p.kind, p.title, p.body, p.edited_at FROM pages p \
             WHERE p.id = $2 AND p.updated_at <= $3 AND {INDEXED} AND NOT {DONE}"
        ))
        .bind(&self.model)
        .bind(id)
        .bind(time::now() - QUIET)
        .fetch_optional(&mut self.conn)
        .await?;
        let Some(row) = row else { return Ok(None) };
        let is_canvas = row.try_get::<&str, _>("kind")? == canvas::KIND;
        let passages = cut(row.try_get("title")?, row.try_get("body")?, is_canvas);
        Ok(Some(Note {
            id,
            edited_at: row.try_get("edited_at")?,
            account: row.try_get("account_id")?,
            passages,
        }))
    }

    /// Makes the vectors that the note doesn't have yet, and saves them all.
    async fn index(&mut self, note: &Note) -> Result<End, sqlx::Error> {
        let mut vectors: HashMap<Vec<u8>, Vec<u8>> = sqlx::query_as(
            "SELECT hash, vector FROM page_passages WHERE page_id = $1 AND model = $2",
        )
        .bind(note.id)
        .bind(&self.model)
        .fetch_all(&mut self.conn)
        .await?
        .into_iter()
        .collect();
        vectors.extend(self.kept.get(&note.id).cloned().unwrap_or_default());
        let mut hashes = Vec::with_capacity(note.passages.len());
        for passage in &note.passages {
            let hash = hash(&self.key, note.id, &passage.text);
            if !vectors.contains_key(&hash) {
                self.forget_kept().await?;
                // No text of a note that was encrypted meanwhile is sent.
                if !present(&mut self.conn, note, "").await? {
                    return Ok(End::Settled);
                }
                let from = Instant::now();
                let (model, vector) = match self.service.vector("passage", &passage.text).await {
                    Ok(answer) => answer,
                    Err(failure) => return Ok(End::Failed(failure)),
                };
                tokio::time::sleep(from.elapsed()).await;
                if model != self.model {
                    return Ok(End::Model(model));
                }
                if !self.changed {
                    self.trouble.over();
                }
                self.keep(note.id, hash.clone(), vector.clone());
                vectors.insert(hash.clone(), vector);
            }
            hashes.push(hash);
        }
        let rows: Vec<&[u8]> = hashes.iter().map(|hash| vectors[hash].as_slice()).collect();
        self.save(note, &hashes, &rows).await?;
        Ok(End::Settled)
    }

    /// Replaces the note's rows, also those of an earlier model, unless the
    /// note is no longer the one that was read.
    async fn save(
        &mut self,
        note: &Note,
        hashes: &[Vec<u8>],
        vectors: &[&[u8]],
    ) -> Result<(), sqlx::Error> {
        let mut tx = self.conn.begin().await?;
        if !present(&mut tx, note, "FOR SHARE OF p").await? {
            return Ok(());
        }
        sqlx::query("DELETE FROM page_passages WHERE page_id = $1")
            .bind(note.id)
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "INSERT INTO page_passages (page_id, account_id, place, edited_at, model, hash, vector) \
             SELECT $1, $2, n - 1, $3, $4, hash, vector \
             FROM unnest($5::bytea[], $6::bytea[]) WITH ORDINALITY t(hash, vector, n)",
        )
        .bind(note.id)
        .bind(note.account)
        .bind(note.edited_at)
        .bind(&self.model)
        .bind(hashes)
        .bind(vectors)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        self.kept.remove(&note.id);
        // Nothing was asked about a note without text.
        if !vectors.is_empty() {
            self.changed = false;
            self.trouble.over();
        }
        Ok(())
    }
}

/// The key of the hashes in `page_passages`, or None when it can't be made.
async fn key() -> Option<[u8; 32]> {
    static KEY: OnceLock<[u8; 32]> = OnceLock::new();
    let make = || *KEY.get_or_init(|| verifier::signing_key("page_passages"));
    tokio::task::spawn_blocking(make).await.ok()
}

fn hash(key: &[u8; 32], page: Uuid, passage: &str) -> Vec<u8> {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("any key length");
    mac.update(page.as_bytes());
    mac.update(passage.as_bytes());
    mac.finalize().into_bytes().to_vec()
}

fn cut(title: &str, body: &str, is_canvas: bool) -> Vec<Passage> {
    if is_canvas {
        passages(title, &canvas::search_text(body), false)
    } else {
        passages(title, body, true)
    }
}

/// Whether the note still has the text that was read, unencrypted.
async fn present(conn: &mut PgConnection, note: &Note, lock: &str) -> Result<bool, sqlx::Error> {
    let found = sqlx::query(&format!(
        "SELECT 1 FROM pages p WHERE p.id = $1 AND p.edited_at = $2 AND {INDEXED} {lock}"
    ))
    .bind(note.id)
    .bind(note.edited_at)
    .fetch_optional(conn)
    .await?;
    Ok(found.is_some())
}

/// What search by meaning has to go on with for one question.
pub(crate) enum Asked {
    /// The workspace doesn't have it, or nothing was asked.
    Off,
    /// The service gave no vector in time.
    Away,
    Vector(Question),
}

pub(crate) struct Question {
    model: String,
    vector: Vec<u8>,
    key: [u8; 32],
}

/// The vector of `text`, a question about the notes of `account`. The caller
/// holds no connection, as the service can take [`QUESTION`].
pub(crate) async fn ask(pool: &PgPool, account: Uuid, text: &str) -> Result<Asked, sqlx::Error> {
    let Some(service) = SERVICE.get() else {
        return Ok(Asked::Off);
    };
    if text.is_empty() || !service.settings.workspaces.contains(&account) {
        return Ok(Asked::Off);
    }
    // Whether a plain note of the workspace would be indexed: it isn't encrypted.
    let indexed: bool = sqlx::query_scalar(&format!(
        "SELECT {INDEXED} FROM (SELECT $1::uuid AS account_id, 'page' AS kind, '' AS ciphertext) p"
    ))
    .bind(account)
    .fetch_one(pool)
    .await?;
    if !indexed {
        return Ok(Asked::Off);
    }
    let answer = tokio::time::timeout(QUESTION, service.vector("question", text));
    let (Ok(Ok((model, vector))), Some(key)) = (answer.await, key().await) else {
        return Ok(Asked::Away);
    };
    Ok(Asked::Vector(Question { model, vector, key }))
}

/// A passage in `page_passages`.
#[derive(Clone)]
pub(crate) struct Part {
    pub(crate) near: f32,
    place: usize,
    hash: Vec<u8>,
}

/// The notes in `p` for which the SQL `readable` holds, each with its passages,
/// both nearest first. Every vector is compared, so a note that is left out
/// takes no place.
pub(crate) async fn nearest(
    conn: &mut PgConnection,
    account: Uuid,
    question: &Question,
    readable: &str,
) -> Result<Vec<(Uuid, Vec<Part>)>, sqlx::Error> {
    let sql = format!(
        "SELECT x.page_id, x.place, x.hash, x.vector FROM page_passages x \
         JOIN pages p ON p.id = x.page_id \
         WHERE x.account_id = $1 AND x.model = $2 AND {readable}"
    );
    let mut rows = sqlx::query(&sql)
        .bind(account)
        .bind(&question.model)
        .fetch(conn);
    let mut found: HashMap<Uuid, Vec<Part>> = HashMap::new();
    while let Some(row) = rows.try_next().await? {
        let part = Part {
            near: closeness(&question.vector, row.try_get("vector")?),
            place: usize::try_from(row.try_get::<i32, _>("place")?).unwrap_or_default(),
            hash: row.try_get("hash")?,
        };
        found.entry(row.try_get("page_id")?).or_default().push(part);
    }
    let mut found: Vec<(Uuid, Vec<Part>)> = found.into_iter().collect();
    for (_, parts) in &mut found {
        parts.sort_by(|a, b| b.near.total_cmp(&a.near).then(a.place.cmp(&b.place)));
    }
    found.sort_by(|(a, of_a), (b, of_b)| of_b[0].near.total_cmp(&of_a[0].near).then(a.cmp(b)));
    Ok(found)
}

/// The cosine of the angle between two vectors of signed bytes.
fn closeness(a: &[u8], b: &[u8]) -> f32 {
    let (mut both, mut of_a, mut of_b) = (0_i32, 0_i32, 0_i32);
    for (a, b) in a.iter().zip(b) {
        let (a, b) = (i32::from(a.cast_signed()), i32::from(b.cast_signed()));
        both += a * b;
        of_a += a * a;
        of_b += b * b;
    }
    both as f32 / (of_a as f32 * of_b as f32).sqrt()
}

/// How many of the notes in `p` for which the SQL `readable` holds have
/// vectors, and of how many. A blank note has none and isn't counted.
pub(crate) async fn ready(
    conn: &mut PgConnection,
    account: Uuid,
    question: &Question,
    readable: &str,
) -> Result<(i64, i64), sqlx::Error> {
    sqlx::query_as(&format!(
        "SELECT count(x.page_id), count(*) FROM pages p LEFT JOIN page_passages x \
         ON x.page_id = p.id AND x.place = 0 AND x.model = $2 \
         WHERE {readable} AND {INDEXED} AND CASE WHEN x.page_id IS NULL \
         THEN concat(p.title, {}) ~ '\\S' ELSE true END",
        canvas::SEARCHED_BODY
    ))
    .bind(account)
    .bind(&question.model)
    .fetch_one(conn)
    .await
}

impl Question {
    /// The first of `parts` that the note still has, with its text. The others
    /// are of an earlier text.
    pub(crate) fn present<'p>(
        &self,
        page: Uuid,
        parts: &'p [Part],
        title: &str,
        body: &str,
        is_canvas: bool,
    ) -> Option<(&'p Part, Passage)> {
        let mut passages = cut(title, body, is_canvas);
        let hash = |passage: &Passage| hash(&self.key, page, &passage.text);
        let mut places: Option<HashMap<Vec<u8>, usize>> = None;
        for part in parts {
            let mut place = Some(part.place);
            if passages
                .get(part.place)
                .is_none_or(|p| hash(p) != part.hash)
            {
                // Text above it may have come or gone.
                let places =
                    places.get_or_insert_with(|| passages.iter().map(hash).zip(0..).collect());
                place = places.get(&part.hash).copied();
            }
            if let Some(place) = place {
                return Some((part, passages.swap_remove(place)));
            }
        }
        None
    }
}
