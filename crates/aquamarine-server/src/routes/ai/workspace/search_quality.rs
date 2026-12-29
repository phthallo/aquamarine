//! How often the note searches find the right note, over the made-up
//! workspace and questions in `note_search.json`, and how long one takes.
use std::collections::HashMap;
use std::fmt::Write as _;
use std::str::FromStr;
use std::time::{Duration, Instant};

use aquamarine_core::note_search;
use serde_json::{Map, Value, json};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::{Writes, result, search};
use crate::meaning::Asked;
use crate::routes::about;
use crate::routes::ai::ask;
use crate::routes::tasks::Ws;

const FIXTURE: &str =
    include_str!("../../../../../aquamarine-core/tests/fixtures/note_search.json");
const ASK_FIXTURE: &str =
    include_str!("../../../../../aquamarine-core/tests/fixtures/ask_sources.json");
const MANY: usize = 2_000;
const ASK_MANY: usize = 5_000;

#[tokio::test]
#[ignore = "needs Postgres"]
async fn searches_find_the_right_note() {
    in_its_own_database(measure).await;
}

/// Questions about what is connected to a record, which the words of the
/// connected records don't answer, and how long `about` takes over 10,000
/// notes, tasks, events and encrypted records.
#[tokio::test]
#[ignore = "needs Postgres"]
async fn about_finds_the_connections_that_search_misses() {
    in_its_own_database(measure_about).await;
}

/// Which records, and how much of each, Ask gives the model for the questions
/// in `ask_sources.json`, and how long the choice takes over 5,000 notes.
#[tokio::test]
#[ignore = "needs Postgres"]
async fn ask_gives_the_model_what_answers_each_part() {
    in_its_own_database(measure_ask).await;
}

/// Runs `measure` in a database it makes and drops. `DATABASE_URL` names a
/// Postgres server whose user may do that.
async fn in_its_own_database<R: Future<Output = ()> + 'static>(measure: impl FnOnce(PgPool) -> R) {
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
    let mut writes = Writes::new(ws.account_id);
    let mut listed = result(
        conn,
        ws,
        None,
        &mut writes,
        "notes_list",
        &args,
        &Asked::Off,
    )
    .await
    .unwrap();
    // A list with words that matched nothing is beside them.
    match listed.get_mut("items") {
        Some(items) => items.take(),
        None => listed,
    }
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
                    "search" => ids(&search(&mut conn, &ws, ask, |_| true, &Asked::Off)
                        .await
                        .unwrap()["pages"]),
                    "notes_list" => ids(&notes_list(&mut conn, &ws, ask).await),
                    "found" => ask::found(&mut conn, ws.account_id, ask)
                        .await
                        .unwrap()
                        .iter()
                        .map(|n| n.id)
                        .collect(),
                    _ => ask::pick(&mut conn, &ws, ask, |_| true)
                        .await
                        .unwrap()
                        .sources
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
        let found = search(&mut conn, &ws, query, |_| true, &Asked::Off)
            .await
            .unwrap();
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
            search(&mut conn, &many, ask, |_| true, &Asked::Off)
                .await
                .unwrap();
            taken[0].push(from.elapsed());
            let from = Instant::now();
            ask::found(&mut conn, many.account_id, ask).await.unwrap();
            taken[1].push(from.elapsed());
            let from = Instant::now();
            ask::pick(&mut conn, &many, ask, |_| true).await.unwrap();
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
        search(&mut conn, &many, ask, |_| true, &Asked::Off)
            .await
            .unwrap();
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
    let found = search(&mut conn, &few, "plumber sink", |_| true, &Asked::Off)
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
    let found = search(&mut conn, &many, "plumber sink", |_| true, &Asked::Off)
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
    search(&mut conn, &many, "plumber sink", |_| true, &Asked::Off)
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

async fn connections(conn: &mut PgConnection, ws: &Ws, record: &str) -> Value {
    let args = json!({ "record": record }).as_object().unwrap().clone();
    let reader = about::Reader {
        user: Uuid::nil(),
        preferences: &Value::Null,
        allows: &|_| true,
    };
    about::answer(conn, ws, &reader, &args).await.unwrap()
}

async fn record(conn: &mut PgConnection, ws: &Ws, collection: &str, data: Value) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO extension_records \
         (account_id, extension_id, collection, data, created_at, updated_at) \
         VALUES ($1, 'people', $2, $3, now(), now()) RETURNING id",
    )
    .bind(ws.account_id)
    .bind(collection)
    .bind(crate::encryption::encrypt(&data.to_string()).unwrap())
    .fetch_one(conn)
    .await
    .unwrap()
}

async fn measure_about(pool: PgPool) {
    crate::migrate::run(&pool).await.unwrap();
    let mut conn = pool.acquire().await.unwrap();
    let ws = workspace(&mut conn).await;
    let of = |target: &str| json!({ "type": "string", "x-ref": target });
    let schema = |fields: Value| json!({ "schema": { "type": "object", "properties": fields } });
    sqlx::query(
        "INSERT INTO extension_installs \
         (account_id, extension_id, name, version, declaration, created_at, updated_at) \
         VALUES ($1, 'people', 'People', '1.0.0', $2, now(), now())",
    )
    .bind(ws.account_id)
    .bind(json!({
        "collections": {
            "people": schema(json!({ "name": { "type": "string" } })),
            "gifts": schema(json!({ "person_id": of("people/people") })),
            "talks": schema(json!({ "person_id": of("people/people"), "about": of("any") })),
        },
        "references": [{ "collection": "people", "title": "name", "prefix": "@" }]
    }))
    .execute(&mut *conn)
    .await
    .unwrap();
    let lee = record(&mut conn, &ws, "people", json!({ "name": "Lee Park" })).await;
    let gift = json!({ "person_id": lee, "title": "Loose leaf tea" });
    let gift = record(&mut conn, &ws, "gifts", gift).await;
    let to_lee = format!("people/{lee}");
    let plan = note(&mut conn, &ws, "Stalls", "Six of them.", "page", 1).await;
    let trip = note(&mut conn, &ws, "Harbour", "By ferry.", "page", 2).await;
    sqlx::query("UPDATE pages SET record_refs = ARRAY[$2] WHERE id = $1")
        .bind(trip)
        .bind(&to_lee)
        .execute(&mut *conn)
        .await
        .unwrap();
    let project: Uuid = sqlx::query_scalar(
        "INSERT INTO projects (account_id, name, page_id, created_at, updated_at) \
         VALUES ($1, 'Fair', $2, now(), now()) RETURNING id",
    )
    .bind(ws.account_id)
    .bind(plan)
    .fetch_one(&mut *conn)
    .await
    .unwrap();
    let task: Uuid = sqlx::query_scalar(
        "INSERT INTO tasks (account_id, title, project_id, created_at, updated_at) \
         VALUES ($1, 'Rent tables', $2, now(), now()) RETURNING id",
    )
    .bind(ws.account_id)
    .bind(project)
    .fetch_one(&mut *conn)
    .await
    .unwrap();
    let event: Uuid = sqlx::query_scalar(
        "INSERT INTO calendar_events \
         (account_id, title, starts_at, ends_at, record_refs, created_at, updated_at) \
         VALUES ($1, 'Lunch', now(), now(), $2, now(), now()) RETURNING id",
    )
    .bind(ws.account_id)
    .bind(&to_lee)
    .fetch_one(&mut *conn)
    .await
    .unwrap();
    let questions = [
        ("What is planned with Lee Park?", "Lee Park", event),
        ("Which notes are about Lee Park?", "Lee Park", trip),
        ("What could I give Lee Park?", "Lee Park", gift),
        ("What is left to do for the Fair?", "Fair", task),
        ("What is the Stalls note for?", "Stalls", project),
    ];
    let mut before = 0;
    for (ask, subject, expected) in &questions {
        let found = search(&mut conn, &ws, ask, |_| true, &Asked::Off)
            .await
            .unwrap();
        before += usize::from(found.to_string().contains(&expected.to_string()));
        let found = connections(&mut conn, &ws, subject).await;
        let ids = ids(&found["connections"]);
        assert!(ids.contains(expected), "{ask} {found}");
    }
    let asked = questions.len();
    println!("connections found: search {before}/{asked}, about {asked}/{asked}");

    for sql in [
        "INSERT INTO pages (account_id, title, body, record_refs, created_at, updated_at) \
         SELECT $1, 'Note ' || n, repeat('Some words about the week. ', 80), \
                CASE WHEN n % 100 = 0 THEN ARRAY[$2] ELSE '{}' END, now(), now() \
         FROM generate_series(1, 10000) n",
        "INSERT INTO tasks (account_id, title, record_refs, created_at, updated_at) \
         SELECT $1, 'Task ' || n, CASE WHEN n % 100 = 0 THEN ARRAY[$2] ELSE '{}' END, now(), now() \
         FROM generate_series(1, 10000) n",
        "INSERT INTO calendar_events \
         (account_id, title, starts_at, ends_at, record_refs, created_at, updated_at) \
         SELECT $1, 'Event ' || n, now(), now(), CASE WHEN n % 100 = 0 THEN $2 ELSE 'people/x' END, \
                now(), now() FROM generate_series(1, 10000) n",
    ] {
        sqlx::query(sql)
            .bind(ws.account_id)
            .bind(&to_lee)
            .execute(&mut *conn)
            .await
            .unwrap();
    }
    let sealed: Vec<String> = (0..10_000)
        .map(|n| {
            let who = if n % 100 == 0 { lee } else { Uuid::new_v4() };
            let words = "What we talked about that day. ".repeat(10);
            let data = json!({ "person_id": who, "summary": format!("Talk {n}"), "notes": words });
            crate::encryption::encrypt(&data.to_string()).unwrap()
        })
        .collect();
    sqlx::query(
        "INSERT INTO extension_records \
         (account_id, extension_id, collection, data, created_at, updated_at) \
         SELECT $1, 'people', 'talks', data, now(), now() FROM unnest($2::text[]) data",
    )
    .bind(ws.account_id)
    .bind(&sealed)
    .execute(&mut *conn)
    .await
    .unwrap();
    for sql in [
        "UPDATE pages SET body = body || E'\\nSee [[Stalls]].' \
         WHERE account_id = $1 AND title LIKE 'Note %01' AND id <> $2",
        "INSERT INTO page_links (account_id, source_page_id, target_page_id, created_at, updated_at) \
         SELECT $1, id, $2, now(), now() FROM pages WHERE account_id = $1 AND title LIKE 'Note %01'",
        "UPDATE tasks SET record_refs = ARRAY['aquamarine/note-' || $2::text] \
         WHERE account_id = $1 AND title LIKE 'Task %01'",
    ] {
        sqlx::query(sql)
            .bind(ws.account_id)
            .bind(plan)
            .execute(&mut *conn)
            .await
            .unwrap();
    }
    sqlx::query("ANALYZE").execute(&mut *conn).await.unwrap();
    let project = format!("project:{project}");
    let plan = format!("note:{plan}");
    for (record, more) in [
        (plan.as_str(), json!({ "note": 79, "task": 79 })),
        ("Stalls", json!({ "note": 79, "task": 79 })),
        (
            to_lee.as_str(),
            json!({ "note": 81, "task": 80, "event": 81, "people/talks": 80 }),
        ),
        (
            "Lee Park",
            json!({ "note": 81, "task": 80, "event": 81, "people/talks": 80 }),
        ),
        (project.as_str(), Value::Null),
    ] {
        let mut taken = Vec::new();
        for _ in 0..7 {
            let from = Instant::now();
            let found = connections(&mut conn, &ws, record).await;
            taken.push(from.elapsed());
            assert_eq!(found["more"], more, "{record}");
        }
        taken.sort();
        println!(
            "about {record}: middle {:?}, slowest {:?}",
            taken[3], taken[6]
        );
    }
    let reader = about::Reader {
        user: Uuid::nil(),
        preferences: &Value::Null,
        allows: &|_| true,
    };
    // The project has the note as its own; a gift belongs to the person.
    for (record, linking) in [(&plan, 199), (&to_lee, 302)] {
        let mut taken = Vec::new();
        for _ in 0..7 {
            let from = Instant::now();
            let found = about::linking(&mut conn, &ws, &reader, record)
                .await
                .unwrap();
            taken.push(from.elapsed());
            assert_eq!(ids(&found["connections"]).len(), linking, "{record}");
        }
        taken.sort();
        println!(
            "links to {record}: middle {:?}, slowest {:?}",
            taken[3], taken[6]
        );
    }
}

async fn measure_ask(pool: PgPool) {
    crate::migrate::run(&pool).await.unwrap();
    let mut conn = pool.acquire().await.unwrap();
    let fixture: Value = serde_json::from_str(ASK_FIXTURE).unwrap();
    let ws = workspace(&mut conn).await;
    let mut keys: HashMap<Uuid, &str> = HashMap::new();
    let mut bodies: HashMap<&str, String> = HashMap::new();
    let list = |of: &str| fixture[of].as_array().unwrap().iter().enumerate();
    fn text<'v>(of: &'v Value, key: &str) -> &'v str {
        of[key].as_str().unwrap_or_default()
    }
    for (n, sent) in list("notes") {
        let before = sent["after"].as_u64().unwrap_or(0) as usize;
        let body = format!("{}{}", filler(&fixture, n, before), text(sent, "body"));
        let id = note(&mut conn, &ws, text(sent, "title"), &body, "page", n as i32).await;
        keys.insert(id, text(sent, "key"));
        bodies.insert(text(sent, "key"), body);
    }
    for (_, sent) in list("events") {
        let id = sqlx::query_scalar(
            "INSERT INTO calendar_events \
             (account_id, title, location, starts_at, ends_at, created_at, updated_at) \
             SELECT $1, $2, $3, at, at + interval '1 hour', now(), now() \
             FROM (SELECT (now() AT TIME ZONE $6)::date + $4::int + make_time($5, 0, 0) AS at) d \
             RETURNING id",
        )
        .bind(ws.account_id)
        .bind(text(sent, "title"))
        .bind(sent["location"].as_str())
        .bind(sent["days"].as_i64().unwrap() as i32)
        .bind(sent["hour"].as_i64().unwrap() as i32)
        .bind(ws.home.name())
        .fetch_one(&mut *conn)
        .await
        .unwrap();
        keys.insert(id, text(sent, "key"));
    }
    for (_, sent) in list("tasks") {
        let id = sqlx::query_scalar(
            "INSERT INTO tasks (account_id, title, notes, due_on, created_at, updated_at) \
             VALUES ($1, $2, $3, (now() AT TIME ZONE $5)::date + $4::int, now(), now()) \
             RETURNING id",
        )
        .bind(ws.account_id)
        .bind(text(sent, "title"))
        .bind(text(sent, "notes"))
        .bind(sent["due"].as_i64().map(|days| days as i32))
        .bind(ws.home.name())
        .fetch_one(&mut *conn)
        .await
        .unwrap();
        keys.insert(id, text(sent, "key"));
    }

    let (mut wanted, mut given, mut characters) = (0, 0, 0);
    let mut wrong = String::new();
    for (_, question) in list("questions") {
        let ask = text(question, "ask");
        let one_part = note_search::parts(ask).len() == 1;
        let picked = ask::pick(&mut conn, &ws, ask, |_| true).await.unwrap();
        let seen: Vec<&str> = picked.sources.iter().map(|s| keys[&s.id]).collect();
        let sent: usize = picked
            .sources
            .iter()
            .map(|s| s.text().chars().count())
            .sum();
        characters += sent;
        let start: String = ask
            .chars()
            .rev()
            .take(70)
            .collect::<Vec<_>>()
            .iter()
            .rev()
            .collect();
        println!("{start:?}: {sent} characters, {}", seen.join(" "));
        let mut say = |what: String| {
            let _ = writeln!(
                wrong,
                "    {:<20} {start:?}: {what}",
                text(question, "kind")
            );
        };
        for says in question["says"].as_array().unwrap() {
            let (key, part) = (says[0].as_str().unwrap(), says[1].as_str().unwrap());
            let source = picked.sources.iter().find(|s| keys[&s.id] == key);
            wanted += 1;
            if source.is_some_and(|s| s.text().contains(part)) {
                given += 1;
            } else if one_part {
                // Not wrong: a question of one part gets what `gives` says.
                println!("    not sent: {key} {part:?}");
            } else {
                say(format!("{key} {part:?}, given {}", source.is_some()));
            }
        }
        let copies = question["one_of"].as_array();
        if let Some(copies) = copies.filter(|_| !one_part) {
            let count = seen
                .iter()
                .filter(|key| copies.contains(&json!(key)))
                .count();
            if count != 1 {
                say(format!("{count} copies of one text"));
            }
        }
        if one_part || question["gives"].is_array() {
            if question["gives"] != json!(seen) {
                say(format!("gave {seen:?}"));
            }
            for source in &picked.sources {
                let key = keys[&source.id];
                if bodies.get(key).is_some_and(|body| body != source.text()) {
                    say(format!("{key} is not whole"));
                }
            }
        }
    }
    for (_, case) in list("whole") {
        let ws = workspace(&mut conn).await;
        for n in 1..=60 {
            let title = format!("Errand {n}");
            note(&mut conn, &ws, &title, "Bread and stamps.", "page", n).await;
        }
        let notes = case["notes"].as_array().unwrap();
        for (n, sent) in notes.iter().enumerate() {
            let (title, body) = (sent[0].as_str().unwrap(), sent[1].as_str().unwrap());
            note(&mut conn, &ws, title, body, "page", 100 + n as i32).await;
        }
        let ask = text(case, "ask");
        let picked = ask::pick(&mut conn, &ws, ask, |_| true).await.unwrap();
        let gave = picked.sources.iter().map(ask::Source::sent);
        let gave: Vec<Value> = gave.map(|(title, text)| json!([title, text])).collect();
        let whole = case["gives"].as_array().unwrap().iter();
        let whole: Vec<&Value> = whole
            .map(|n| &notes[n.as_u64().unwrap() as usize])
            .collect();
        if note_search::parts(ask).len() != 1 || gave.iter().ne(whole) {
            let _ = writeln!(wrong, "    {ask:?} gave {gave:?}");
        }
    }
    // A copy is left out only when the other one is sent with all its lines.
    let loans = workspace(&mut conn).await;
    let old = format!(
        "Oswin asks for the loan.\n{}first payment: in march, by standing order.",
        "He wrote twice about it.\n".repeat(15)
    );
    let new = format!("{old}\n{}", "- more small talk\n".repeat(60));
    for (n, body) in [&old, &new].into_iter().enumerate() {
        note(&mut conn, &loans, "Money", body, "page", n as i32).await;
    }
    let hangs = "The boiler key hangs by the meter.";
    note(&mut conn, &loans, "Boiler", hangs, "page", 9).await;
    for name in ["Ada", "Ben", "Cy", "Di", "Ed"] {
        let title = format!("Oswin loan boiler {name}");
        note(&mut conn, &loans, &title, "They say so.", "page", 10).await;
    }
    let ask = "What did Oswin say about the loan, and where is the boiler key?";
    let picked = ask::pick(&mut conn, &loans, ask, |_| true).await.unwrap();
    let gave = picked.sources.iter().map(ask::Source::sent);
    let money: Vec<&str> = gave.filter(|s| s.0 == "Money").map(|s| s.1).collect();
    if money != [&new] {
        let _ = writeln!(wrong, "    {ask:?} gave {money:?}");
    }
    let busy = workspace(&mut conn).await;
    sqlx::query(
        "INSERT INTO tasks (account_id, title, notes, created_at, updated_at) \
         SELECT $1, 'Errand ' || n, 'Bread and stamps.', now(), now() \
         FROM generate_series(1, $2) n",
    )
    .bind(busy.account_id)
    .bind(ASK_MANY as i32)
    .execute(&mut *conn)
    .await
    .unwrap();
    note(&mut conn, &busy, "Boiler", hangs, "page", 1).await;
    for ask in [
        "What are my open tasks?",
        "What are my open tasks, where is the boiler key, and when is the dentist appointment for Ilse?",
        "What are my open tasks, and where is the boiler key? When is the dentist appointment for Ilse?",
    ] {
        let mut taken = Vec::new();
        for _ in 0..3 {
            let from = Instant::now();
            ask::pick(&mut conn, &busy, ask, |_| true).await.unwrap();
            taken.push(from.elapsed());
        }
        taken.sort();
        println!("{ASK_MANY} open tasks, {ask:?}: middle {:?}", taken[1]);
        if taken[1] > Duration::from_secs(5) {
            let _ = writeln!(wrong, "    {ask:?} took {:?}", taken[1]);
        }
    }
    let many = workspace(&mut conn).await;
    let notes = fixture["notes"].as_array().unwrap();
    for n in 0..ASK_MANY {
        let (sent, other) = (&notes[n % notes.len()], &notes[n * 7 % notes.len()]);
        let (title, before) = (format!("{} {n}", text(sent, "title")), 5 + n % 30);
        let body = format!(
            "{}{}\n{}",
            filler(&fixture, n, before),
            text(sent, "body"),
            text(other, "body")
        );
        note(&mut conn, &many, &title, &body, "page", n as i32).await;
    }
    for ask in [
        "wifi",
        "How is the allotment soil?",
        "When is the dentist appointment for Ilse?",
        "When is the dentist appointment for Ilse, and where is the boiler key?",
        "Who fixes the roof? Where is the boiler key? What is the wifi password? Who tunes the piano?",
    ] {
        let mut taken = Vec::new();
        for _ in 0..7 {
            let from = Instant::now();
            ask::pick(&mut conn, &many, ask, |_| true).await.unwrap();
            taken.push(from.elapsed());
        }
        taken.sort();
        println!(
            "{ASK_MANY} notes, {ask:?}: middle {:?}, slowest {:?}",
            taken[3], taken[6]
        );
    }

    println!("{given} of {wanted} answers reach the model, {characters} characters\n{wrong}");
    assert!(wrong.is_empty(), "{wrong}");
}
