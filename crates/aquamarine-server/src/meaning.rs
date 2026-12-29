//! Keeps `page_passages`, the vectors of notes and canvases for search by
//! meaning, up to date in the workspaces that the operator lists. The service
//! that makes them is crates/aquamarine-meaning. Nothing reads them yet.
//!
//! The indexer is one task in one server process: it works on a connection of
//! its own, whose advisory lock keeps other processes out, and it ends and
//! starts again with that connection. It asks for one passage at a time, then
//! rests as long as that took, and holds no transaction and no other lock
//! while it waits. Vectors are private content: none leaves the database, and
//! no log line has text, titles or ids of notes.
use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};

use aquamarine_core::note_write::passages::passages;
use chrono::{NaiveDateTime, TimeDelta};
use hmac::{Hmac, Mac};
use serde::Deserialize;
use serde_json::json;
use sha2::Sha256;
use sqlx::{Connection, PgConnection, PgPool, Row};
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
const FIRST_WAIT: Duration = Duration::from_secs(5);
const LONGEST_WAIT: Duration = Duration::from_secs(10 * 60);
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

/// Deletes the vectors of workspaces that are not listed, then starts the
/// indexer if any is.
pub async fn start(pool: &PgPool, settings: Settings) -> Result<(), String> {
    let gone = forget_others(&mut *pool.acquire().await.map_err(error)?, &settings).await;
    if gone.map_err(error)? {
        vacuum(pool).await;
    }
    if settings.workspaces.is_empty() {
        return Ok(());
    }
    let _ = rustls::crypto::ring::default_provider().install_default();
    let client = reqwest::Client::builder()
        // The text of notes goes to the service and nowhere else.
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(ANSWER)
        .build()
        .map_err(|_| "cannot make the client for AQUAMARINE_MEANING_URL")?;
    let service = Service {
        client,
        settings,
        trouble: Trouble::default(),
    };
    tokio::spawn(run(pool.clone(), service));
    Ok(())
}

fn error(error: sqlx::Error) -> String {
    format!(
        "cannot delete the vectors of workspaces that are not in AQUAMARINE_MEANING_WORKSPACES: {error}"
    )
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

/// Takes deleted vectors out of the table's file.
pub(crate) async fn vacuum(pool: &PgPool) {
    if let Err(error) = sqlx::query("VACUUM page_passages").execute(pool).await {
        tracing::warn!(%error, "deleted vectors stay in the database's files until its own vacuum");
    }
}

/// How long to wait after a failure: longer each time, and logged once.
#[derive(Default)]
struct Trouble {
    wait: Option<Duration>,
}

impl Trouble {
    async fn wait(&mut self, reason: &(dyn std::fmt::Display + Sync)) {
        let wait = match self.wait {
            Some(last) => (last * 2).min(LONGEST_WAIT),
            None => {
                tracing::warn!(%reason, "search by meaning: indexing waits and tries again");
                FIRST_WAIT
            }
        };
        self.wait = Some(wait);
        tokio::time::sleep(wait).await;
    }

    fn over(&mut self) {
        if self.wait.take().is_some() {
            tracing::info!("search by meaning: indexing goes on");
        }
    }
}

struct Service {
    client: reqwest::Client,
    settings: Settings,
    trouble: Trouble,
}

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
    /// The model's name and the vector of one passage.
    async fn vector(&self, text: &str) -> Result<(String, Vec<u8>), Failure> {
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
        let mut response = self
            .client
            .post(&self.settings.url)
            .header("content-type", "application/json")
            .body(json!({ "kind": "passage", "texts": [text] }).to_string())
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
            .filter(|answer| answer.vectors.len() == 1 && !answer.model.is_empty())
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

async fn run(pool: PgPool, mut service: Service) {
    let key = tokio::task::spawn_blocking(|| verifier::signing_key("page_passages"));
    let Ok(key) = key.await else { return };
    let mut database = Trouble::default();
    loop {
        match work(&pool, &mut service, key, &mut database).await {
            Ok(()) => tokio::time::sleep(TAKE_OVER).await,
            Err(error) => database.wait(&error).await,
        }
    }
}

/// Indexes until the connection breaks, or answers at once when another
/// process is the indexer.
async fn work(
    pool: &PgPool,
    service: &mut Service,
    key: [u8; 32],
    database: &mut Trouble,
) -> Result<(), sqlx::Error> {
    // Not one of the pool's, which are few and serve the requests.
    let mut conn = PgConnection::connect_with(&pool.connect_options()).await?;
    let locked: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock($1)")
        .bind(LOCK)
        .fetch_one(&mut conn)
        .await?;
    if !locked {
        return conn.close().await;
    }
    // Again: the process that had the lock may have had another list.
    forget_others(&mut conn, &service.settings).await?;
    let mut indexer = Indexer {
        conn,
        service,
        key,
        model: String::new(),
        looked: None,
        compared: None,
        waiting: VecDeque::new(),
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
    passages: Vec<String>,
}

enum End {
    /// With new vectors from the service.
    Indexed,
    /// Without: no passage is new, or the note was changed, encrypted or
    /// deleted meanwhile.
    Settled,
    Failed(Failure),
    /// The service has another model now.
    Model(String),
}

struct Indexer<'a> {
    conn: PgConnection,
    service: &'a mut Service,
    key: [u8; 32],
    /// The service's present model.
    model: String,
    /// Notes changed up to this time are in `waiting` or done.
    looked: Option<NaiveDateTime>,
    compared: Option<Instant>,
    /// The next note is the last.
    waiting: VecDeque<Uuid>,
}

impl Indexer<'_> {
    async fn step(&mut self) -> Result<(), sqlx::Error> {
        if self.waiting.is_empty() && self.compared.is_none_or(|at| at.elapsed() >= COMPARE) {
            // A text of nobody's, to learn the model's name.
            match self.service.vector("note").await {
                Ok((model, _)) => {
                    self.model = model;
                    self.service.trouble.over();
                }
                Err(failure) => {
                    self.service.trouble.wait(&failure.reason).await;
                    return Ok(());
                }
            }
            self.looked = None;
            self.compared = Some(Instant::now());
        }
        self.look().await?;
        let Some(id) = self.waiting.pop_back() else {
            tokio::time::sleep(LOOK).await;
            return Ok(());
        };
        let Some(note) = self.read(id).await? else {
            return Ok(());
        };
        match self.index(&note).await? {
            End::Indexed => self.service.trouble.over(),
            End::Settled => {}
            End::Failed(failure) => {
                // Again after all others, in case this note is the reason. A
                // note that gets a wrong answer waits for the next comparison.
                if failure.away {
                    self.waiting.push_front(id);
                }
                self.service.trouble.wait(&failure.reason).await;
            }
            End::Model(model) => {
                self.model = model;
                self.waiting.clear();
                self.looked = None;
            }
        }
        Ok(())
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
        let (title, body): (&str, &str) = (row.try_get("title")?, row.try_get("body")?);
        let passages = if row.try_get::<&str, _>("kind")? == canvas::KIND {
            passages(title, &canvas::search_text(body), false)
        } else {
            passages(title, body, true)
        };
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
        let known = vectors.len();
        let mut hashes = Vec::with_capacity(note.passages.len());
        for passage in &note.passages {
            let hash = self.hash(note.id, passage);
            if !vectors.contains_key(&hash) {
                // No text of a note that was encrypted meanwhile is sent.
                if !present(&mut self.conn, note, "").await? {
                    return Ok(End::Settled);
                }
                let from = Instant::now();
                let (model, vector) = match self.service.vector(passage).await {
                    Ok(answer) => answer,
                    Err(failure) => return Ok(End::Failed(failure)),
                };
                tokio::time::sleep(from.elapsed()).await;
                if model != self.model {
                    return Ok(End::Model(model));
                }
                vectors.insert(hash.clone(), vector);
            }
            hashes.push(hash);
        }
        let rows: Vec<&[u8]> = hashes.iter().map(|hash| vectors[hash].as_slice()).collect();
        self.save(note, &hashes, &rows).await?;
        Ok(if vectors.len() > known {
            End::Indexed
        } else {
            End::Settled
        })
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
        tx.commit().await
    }

    fn hash(&self, page: Uuid, passage: &str) -> Vec<u8> {
        let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(&self.key).expect("any key length");
        mac.update(page.as_bytes());
        mac.update(passage.as_bytes());
        mac.finalize().into_bytes().to_vec()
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
