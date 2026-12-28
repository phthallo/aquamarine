//! Where the vectors could be kept: an ordinary column that the server reads
//! and compares itself, or pgvector. The vectors are made up, as time and
//! memory don't depend on what they mean.
use std::time::Instant;

use futures_util::TryStreamExt;
use sqlx::{Connection, PgConnection, Row};

use crate::{kb, middle, peak_mb};

/// The numbers in one vector of multilingual-e5-small.
const WIDTH: usize = 384;
const BEST: usize = 50;
const RUNS: usize = 15;

pub fn dot(a: &[f32], b: &[f32]) -> f32 {
    // Eight sums side by side, which the compiler turns into vector code.
    let mut sums = [0.0_f32; 8];
    for (a, b) in a.chunks_exact(8).zip(b.chunks_exact(8)) {
        for n in 0..8 {
            sums[n] += a[n] * b[n];
        }
    }
    sums.iter().sum()
}

/// A made-up vector of length 1 near one of 200 centres, as texts lie in
/// groups by subject.
fn vector(seed: u64) -> Vec<f32> {
    let line = |mut state: u64| {
        state = state.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
        move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 40) as f32 / (1 << 23) as f32 - 1.0
        }
    };
    let (mut centre, mut own) = (line(seed % 200 + 1), line(seed + 1_000));
    let mut out: Vec<f32> = (0..WIDTH).map(|_| centre() + 0.7 * own()).collect();
    let length = out.iter().map(|v| v * v).sum::<f32>().sqrt();
    out.iter_mut().for_each(|v| *v /= length);
    out
}

fn written(vector: &[f32]) -> String {
    let all: Vec<String> = vector.iter().map(f32::to_string).collect();
    format!("[{}]", all.join(","))
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
}

async fn connect() -> PgConnection {
    let url = std::env::var("DATABASE_URL").expect("DATABASE_URL");
    PgConnection::connect(&url).await.unwrap()
}

/// Makes the table `trial_COUNT`, with the vector as 4-byte numbers, as
/// 1-byte ones, and as pgvector's type.
pub fn fill(count: usize) {
    runtime().block_on(async {
        let mut conn = connect().await;
        let table = format!("trial_{count}");
        for sql in [
            "CREATE EXTENSION IF NOT EXISTS vector".to_string(),
            format!("DROP TABLE IF EXISTS {table}_bytes, {table}_small, {table}_vector"),
            format!("CREATE TABLE {table}_bytes (id bigint PRIMARY KEY, workspace int NOT NULL, v bytea NOT NULL)"),
            format!("CREATE TABLE {table}_small (id bigint PRIMARY KEY, workspace int NOT NULL, v bytea NOT NULL)"),
            format!("CREATE TABLE {table}_vector (id bigint PRIMARY KEY, workspace int NOT NULL, v vector({WIDTH}) NOT NULL)"),
        ] {
            sqlx::query(&sql).execute(&mut conn).await.unwrap();
        }
        let ids: Vec<i64> = (0..count as i64).collect();
        for ids in ids.chunks(1_000) {
            let vectors: Vec<Vec<f32>> = ids.iter().map(|id| vector(*id as u64)).collect();
            let bytes: Vec<Vec<u8>> = vectors.iter().map(|v| v.iter().flat_map(|n| n.to_le_bytes()).collect()).collect();
            let small: Vec<Vec<u8>> = vectors.iter().map(|v| v.iter().map(|n| (n * 400.0).clamp(-127.0, 127.0) as i8 as u8).collect()).collect();
            let text: Vec<String> = vectors.iter().map(|v| written(v)).collect();
            for (name, column) in [("bytes", &bytes), ("small", &small)] {
                let sql = format!("INSERT INTO {table}_{name} SELECT id, 1, v FROM unnest($1::bigint[], $2::bytea[]) t(id, v)");
                sqlx::query(&sql).bind(ids).bind(column).execute(&mut conn).await.unwrap();
            }
            let sql = format!("INSERT INTO {table}_vector SELECT id, 1, v::vector FROM unnest($1::bigint[], $2::text[]) t(id, v)");
            sqlx::query(&sql).bind(ids).bind(&text).execute(&mut conn).await.unwrap();
        }
        for name in ["bytes", "small", "vector"] {
            sqlx::query(&format!("VACUUM ANALYZE {table}_{name}")).execute(&mut conn).await.unwrap();
            let size: i64 = sqlx::query_scalar(&format!("SELECT pg_table_size('{table}_{name}')")).fetch_one(&mut conn).await.unwrap();
            println!("{table}_{name}: {:.1} MB", size as f64 / 1e6);
        }
    });
}

/// The best of `scores`, as places, best first.
fn best(mut scores: Vec<(f32, i64)>) -> Vec<i64> {
    scores.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
    scores.into_iter().take(BEST).map(|(_, id)| id).collect()
}

pub fn measure(way: &str, count: usize) {
    runtime().block_on(async {
        let mut conn = connect().await;
        let table = format!("trial_{count}");
        let backend: i32 = sqlx::query_scalar("SELECT pg_backend_pid()").fetch_one(&mut conn).await.unwrap();
        let mut note = String::new();
        if way == "hnsw" {
            let from = Instant::now();
            sqlx::query(&format!("CREATE INDEX IF NOT EXISTS {table}_hnsw ON {table}_vector USING hnsw (v vector_ip_ops)"))
                .execute(&mut conn)
                .await
                .unwrap();
            let size: i64 = sqlx::query_scalar(&format!("SELECT pg_relation_size('{table}_hnsw')")).fetch_one(&mut conn).await.unwrap();
            note = format!(", index made in {:.1} s, {:.1} MB", from.elapsed().as_secs_f64(), size as f64 / 1e6);
            sqlx::query("SET enable_seqscan = off").execute(&mut conn).await.unwrap();
            sqlx::query(&format!("SET hnsw.ef_search = {}", BEST.max(100))).execute(&mut conn).await.unwrap();
        } else if way == "pgvector" {
            for sql in ["SET enable_indexscan = off", "SET max_parallel_workers_per_gather = 0"] {
                sqlx::query(sql).execute(&mut conn).await.unwrap();
            }
        }
        let start = peak_mb();
        let (mut taken, mut same) = (Vec::new(), 0);
        for run in 0..=RUNS {
            let asked = vector(9_000_000 + run as u64);
            let from = Instant::now();
            let found = match way {
                "bytes" | "small" => {
                    let sql = format!("SELECT id, v FROM {table}_{way} WHERE workspace = 1");
                    let mut rows = sqlx::query(&sql).fetch(&mut conn);
                    let mut scores = Vec::new();
                    let mut read = vec![0.0_f32; WIDTH];
                    while let Some(row) = rows.try_next().await.unwrap() {
                        let v: &[u8] = row.get("v");
                        if way == "bytes" {
                            for (to, from) in read.iter_mut().zip(v.chunks_exact(4)) {
                                *to = f32::from_le_bytes(from.try_into().unwrap());
                            }
                        } else {
                            for (to, from) in read.iter_mut().zip(v) {
                                *to = f32::from(*from as i8);
                            }
                        }
                        scores.push((dot(&asked, &read), row.get::<i64, _>("id")));
                    }
                    best(scores)
                }
                "pgvector" | "hnsw" => {
                    let sql = format!("SELECT id FROM {table}_vector WHERE workspace = 1 ORDER BY v <#> $1::vector LIMIT {BEST}");
                    sqlx::query_scalar(&sql).bind(written(&asked)).fetch_all(&mut conn).await.unwrap()
                }
                other => panic!("no way {other}"),
            };
            // The first only warms up.
            if run > 0 {
                taken.push(from.elapsed().as_secs_f64() * 1e3);
            }
            let truth = best((0..count as u64).map(|id| (dot(&asked, &vector(id)), id as i64)).collect());
            same += found.iter().filter(|id| truth.contains(id)).count();
        }
        let slowest = taken.iter().copied().fold(0.0, f64::max);
        println!(
            "{way:<9} {count:>6}: middle {:.1} ms, slowest {slowest:.1} ms, {:.1}% of the true best {BEST}, \
             this process {start:.0} -> {:.0} MB, its Postgres backend {:.0} MB of its own{note}",
            middle(taken),
            same as f64 * 100.0 / (BEST * (RUNS + 1)) as f64,
            peak_mb(),
            kb(&backend.to_string(), "RssAnon:") / 1024.0,
        );
    });
}
