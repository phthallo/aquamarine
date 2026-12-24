//! How often the note searches find the right note, over the made-up
//! workspace and questions in `note_search.json`, and how long one takes.
use std::fmt::Write as _;
use std::str::FromStr;
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::{Writes, result, search};
use crate::changes::Changes;
use crate::routes::ai::ask;
use crate::routes::tasks::Ws;

const FIXTURE: &str =
    include_str!("../../../../../aquamarine-core/tests/fixtures/note_search.json");
const MANY: usize = 2_000;

/// Runs in a database it makes and drops. `DATABASE_URL` names a Postgres
/// server whose user may do that.
#[tokio::test]
#[ignore = "needs Postgres"]
async fn searches_find_the_right_note() {
    let url = std::env::var("DATABASE_URL").expect("DATABASE_URL");
    let server = PgConnectOptions::from_str(&url).unwrap();
    let admin = PgPool::connect_with(server.clone()).await.unwrap();
    let name = format!("aquamarine_search_{}", Uuid::new_v4().simple());
    sqlx::query(&format!("CREATE DATABASE {name}"))
        .execute(&admin)
        .await
        .unwrap();
    let pool = PgPoolOptions::new()
        .max_connections(5)
        .connect_with(server.database(&name))
        .await
        .unwrap();
    // Its own task, so a failed assertion still drops the database.
    let ran = tokio::task::LocalSet::new()
        .run_until(async { tokio::task::spawn_local(measure(pool.clone())).await })
        .await;
    pool.close().await;
    sqlx::query(&format!("DROP DATABASE {name} WITH (FORCE)"))
        .execute(&admin)
        .await
        .unwrap();
    ran.unwrap();
}

async fn workspace(conn: &mut PgConnection) -> Ws {
    let account: Uuid = sqlx::query_scalar(
        "INSERT INTO accounts (name, created_at, updated_at) VALUES ('Kim', now(), now()) \
         RETURNING id",
    )
    .fetch_one(&mut *conn)
    .await
    .unwrap();
    let (_, ws) = crate::integrations::workspace(conn, account)
        .await
        .unwrap()
        .unwrap();
    ws
}

async fn note(
    conn: &mut PgConnection,
    ws: &Ws,
    title: &str,
    body: &str,
    kind: &str,
    minute: i32,
) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO pages (account_id, title, body, kind, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, timestamp '2026-12-01', \
                 timestamp '2026-12-01' + $5 * interval '1 minute') RETURNING id",
    )
    .bind(ws.account_id)
    .bind(title)
    .bind(body)
    .bind(kind)
    .bind(minute)
    .fetch_one(conn)
    .await
    .unwrap()
}

/// `count` records of every family but notes that mention a plumber, and an
/// older one in each that names the sink too.
async fn other_families(conn: &mut PgConnection, ws: &Ws, count: usize) {
    sqlx::query(
        "INSERT INTO extension_installs \
         (account_id, extension_id, name, version, declaration, created_at, updated_at) \
         VALUES ($1, 'trades', 'Trades', '1.0.0', $2, now(), now())",
    )
    .bind(ws.account_id)
    .bind(json!({
        "collections": { "jobs": { "schema": { "type": "object" } } },
        "references": [{ "collection": "jobs", "title": "name", "prefix": "job" }]
    }))
    .execute(&mut *conn)
    .await
    .unwrap();
    for n in 0..=count {
        let title = if n == count {
            "Sink, and the plumber".to_string()
        } else {
            format!("Ring a plumber about pipe {n}")
        };
        for sql in [
            "INSERT INTO tasks (account_id, title, created_at, updated_at) \
             VALUES ($1, $2, $3, $3)",
            "INSERT INTO projects (account_id, name, created_at, updated_at) \
             VALUES ($1, $2, $3, $3)",
            "INSERT INTO routines (account_id, name, created_at, updated_at) \
             VALUES ($1, $2, $3, $3)",
            "INSERT INTO calendar_events (account_id, title, starts_at, ends_at, created_at, updated_at) \
             VALUES ($1, $2, $3, $3, $3, $3)",
        ] {
            let at = chrono::NaiveDate::from_ymd_opt(2026, 12, 1)
                .unwrap()
                .and_hms_opt(0, 0, 0)
                .unwrap()
                - chrono::TimeDelta::minutes(n as i64);
            sqlx::query(sql)
                .bind(ws.account_id)
                .bind(&title)
                .bind(at)
                .execute(&mut *conn)
                .await
                .unwrap();
        }
        let data = crate::encryption::encrypt(&json!({ "name": title }).to_string()).unwrap();
        sqlx::query(
            "INSERT INTO extension_records \
             (account_id, extension_id, collection, data, created_at, updated_at) \
             VALUES ($1, 'trades', 'jobs', $2, now(), now())",
        )
        .bind(ws.account_id)
        .bind(data)
        .execute(&mut *conn)
        .await
        .unwrap();
    }
}

/// `count` of the fixture's filler lines, starting further along for each `from`.
fn filler(fixture: &Value, from: usize, count: usize) -> String {
    let lines = fixture["filler"].as_array().unwrap();
    (from..from + count)
        .map(|n| format!("{}\n", lines[n % lines.len()].as_str().unwrap()))
        .collect()
}

fn ids(found: &Value) -> Vec<Uuid> {
    found
        .as_array()
        .unwrap()
        .iter()
        .map(|p| Uuid::parse_str(p["id"].as_str().unwrap()).unwrap())
        .collect()
}

async fn notes_list(conn: &mut PgConnection, ws: &Ws, query: &str) -> Value {
    let args: Map<String, Value> = json!({ "query": query }).as_object().unwrap().clone();
    let mut writes = Writes {
        changes: Changes::new(ws.account_id),
        announce: Vec::new(),
        author: None,
        user: None,
        undo: None,
        run: None,
    };
    result(conn, ws, None, &mut writes, "notes_list", &args)
        .await
        .unwrap()
}

#[derive(Default)]
struct Tally {
    first: usize,
    first_five: usize,
    asked: usize,
    empty: usize,
    unanswerable: usize,
    missed: String,
}

impl Tally {
    fn add(&mut self, question: &Value, expected: &[Uuid], found: &[Uuid]) {
        if expected.is_empty() {
            self.unanswerable += 1;
            self.empty += usize::from(found.is_empty());
            if !found.is_empty() {
                let ask = question["ask"].as_str().unwrap();
                let _ = writeln!(self.missed, "    no answer: {ask:?} found {}", found.len());
            }
            return;
        }
        self.asked += 1;
        let at = found.iter().position(|id| expected.contains(id));
        self.first += usize::from(at == Some(0));
        self.first_five += usize::from(at.is_some_and(|at| at < 5));
        if at != Some(0) {
            let _ = writeln!(
                self.missed,
                "    {:<14} {:?}: {}",
                question["kind"].as_str().unwrap(),
                question["ask"].as_str().unwrap(),
                at.map_or("not found".into(), |at| format!("at {}", at + 1)),
            );
        }
    }
}

async fn measure(pool: PgPool) {
    crate::migrate::run(&pool).await.unwrap();
    let mut conn = pool.acquire().await.unwrap();
    let fixture: Value = serde_json::from_str(FIXTURE).unwrap();
    let ws = workspace(&mut conn).await;
    let mut keys: Map<String, Value> = Map::new();
    for (n, sent) in fixture["notes"].as_array().unwrap().iter().enumerate() {
        let text = |key: &str| sent[key].as_str().unwrap_or_default();
        let before = sent["after"].as_u64().unwrap_or(0) as usize;
        let body = format!("{}{}", filler(&fixture, n, before), text("body"));
        let kind = sent["kind"].as_str().unwrap_or("page");
        let id = note(&mut conn, &ws, text("title"), &body, kind, n as i32).await;
        keys.insert(text("key").into(), json!(id));
    }

    let mut tallies: Vec<(String, Tally)> = Vec::new();
    for meaning in [false, true] {
        for entry in ["search", "notes_list", "found", "pick"] {
            let mut tally = Tally::default();
            for question in fixture["questions"].as_array().unwrap() {
                if (question["meaning"] == json!(true)) != meaning {
                    continue;
                }
                let ask = question["ask"].as_str().unwrap();
                let expected: Vec<Uuid> = question["notes"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|key| Uuid::parse_str(keys[key.as_str().unwrap()].as_str().unwrap()))
                    .collect::<Result<_, _>>()
                    .unwrap();
                let found = match entry {
                    "search" => ids(&search(&mut conn, &ws, ask, |_| true).await.unwrap()["pages"]),
                    "notes_list" => ids(&notes_list(&mut conn, &ws, ask).await),
                    "found" => ask::found(&mut conn, ws.account_id, ask)
                        .await
                        .unwrap()
                        .iter()
                        .map(|n| n.id)
                        .collect(),
                    _ => ask::pick(&mut conn, ws.account_id, ask)
                        .await
                        .unwrap()
                        .iter()
                        .map(|n| n.id)
                        .collect(),
                };
                tally.add(question, &expected, &found);
            }
            let kind = if meaning { " (meaning only)" } else { "" };
            tallies.push((format!("{entry}{kind}"), tally));
        }
    }
    for (name, t) in &tallies {
        println!(
            "{name}: first {}/{}, first five {}/{}, nothing for {} of {} with no answer\n{}",
            t.first, t.asked, t.first_five, t.asked, t.empty, t.unanswerable, t.missed
        );
    }
    for (name, t) in tallies.iter().filter(|(name, _)| !name.contains("meaning")) {
        assert_eq!(t.first_five, t.asked, "{name} missed\n{}", t.missed);
    }

    for query in [
        "offsite budget",
        "What is the budget for the offsite in Lisbon?",
    ] {
        let found = search(&mut conn, &ws, query, |_| true).await.unwrap();
        println!(
            "search {query:?}: {} notes, {} characters",
            found["pages"].as_array().unwrap().len(),
            super::compact(&found).chars().count()
        );
        let listed = notes_list(&mut conn, &ws, query).await;
        println!(
            "notes_list {query:?}: {} notes, {} characters",
            listed.as_array().unwrap().len(),
            super::compact(&listed).chars().count()
        );
    }

    let many = workspace(&mut conn).await;
    let notes = fixture["notes"].as_array().unwrap();
    for n in 0..MANY {
        let sent = &notes[n * 7 % notes.len()];
        let body = format!(
            "{}{}\n{}",
            filler(&fixture, n, 12 + n % 30),
            notes[n % notes.len()]["body"].as_str().unwrap(),
            sent["body"].as_str().unwrap(),
        );
        let title = format!("{} {n}", sent["title"].as_str().unwrap());
        note(&mut conn, &many, &title, &body, "page", n as i32).await;
    }
    let characters: i64 =
        sqlx::query_scalar("SELECT sum(length(body))::bigint FROM pages WHERE account_id = $1")
            .bind(many.account_id)
            .fetch_one(&mut *conn)
            .await
            .unwrap();
    println!("{MANY} notes, {characters} characters");
    for ask in ["Tobiah", "how much did the plumber quote to move the sink?"] {
        let mut taken: [Vec<Duration>; 3] = Default::default();
        for _ in 0..7 {
            let from = Instant::now();
            search(&mut conn, &many, ask, |_| true).await.unwrap();
            taken[0].push(from.elapsed());
            let from = Instant::now();
            ask::found(&mut conn, many.account_id, ask).await.unwrap();
            taken[1].push(from.elapsed());
            let from = Instant::now();
            ask::pick(&mut conn, many.account_id, ask).await.unwrap();
            taken[2].push(from.elapsed());
        }
        let middle = taken.map(|mut t| {
            t.sort();
            t[3]
        });
        println!(
            "{ask:?}: search {:?}, found {:?}, pick {:?}",
            middle[0], middle[1], middle[2]
        );
    }

    // As five requests at once, on a server with five connections.
    drop(conn);
    let request = async |ask: &str| {
        let _turn = super::found::turn().await;
        let mut conn = pool.acquire().await.unwrap();
        search(&mut conn, &many, ask, |_| true).await.unwrap();
    };
    let plain = async || {
        let mut slowest = Duration::ZERO;
        for _ in 0..20 {
            let from = Instant::now();
            sqlx::query("SELECT 1").execute(&pool).await.unwrap();
            slowest = slowest.max(from.elapsed());
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        slowest
    };
    let ask = "how much did the plumber quote to move the sink?";
    let from = Instant::now();
    let searches = async {
        tokio::join!(
            request(ask),
            request(ask),
            request(ask),
            request(ask),
            request(ask)
        );
        from.elapsed()
    };
    let (searched, slowest) = tokio::join!(searches, plain());
    println!("five searches at once: {searched:?}, slowest plain query meanwhile {slowest:?}");
    let mut conn = pool.acquire().await.unwrap();

    let listed = notes_list(&mut conn, &many, "plumber sink").await;
    let characters = super::compact(&listed).chars().count();
    println!(
        "the longest notes_list: {} notes, {characters} characters",
        listed.as_array().unwrap().len()
    );
    assert!(characters < super::RESULT_LIMIT, "the answer would be cut");

    // Each family matches separate words, the record with both first, and a
    // full answer drops whole records in place of being cut.
    let few = workspace(&mut conn).await;
    other_families(&mut conn, &few, 2).await;
    let found = search(&mut conn, &few, "plumber sink", |_| true)
        .await
        .unwrap();
    for (family, name) in [
        ("tasks", "title"),
        ("projects", "name"),
        ("routines", "name"),
        ("events", "title"),
        ("records", "title"),
    ] {
        assert_eq!(found[family].as_array().unwrap().len(), 3, "{family}");
        assert_eq!(found[family][0][name], "Sink, and the plumber", "{family}");
    }
    other_families(&mut conn, &many, 30).await;
    let found = search(&mut conn, &many, "plumber sink", |_| true)
        .await
        .unwrap();
    let characters = super::compact(&found).chars().count();
    let counts: Vec<String> = found
        .as_object()
        .unwrap()
        .iter()
        .filter_map(|(family, records)| Some(format!("{family} {}", records.as_array()?.len())))
        .collect();
    println!(
        "a full search: {}, {characters} characters, {}",
        counts.join(", "),
        found["cut"]
    );
    assert!(characters < super::RESULT_LIMIT, "the answer would be cut");

    let long = "The plumber came about the sink.\n".repeat(45_000);
    note(&mut conn, &many, "Sink diary", &long, "page", 0).await;
    let from = Instant::now();
    search(&mut conn, &many, "plumber sink", |_| true)
        .await
        .unwrap();
    let searched = from.elapsed();
    let from = Instant::now();
    ask::found(&mut conn, many.account_id, "plumber sink")
        .await
        .unwrap();
    println!(
        "with a note of {} characters: search {searched:?}, found {:?}",
        long.len(),
        from.elapsed()
    );
}
