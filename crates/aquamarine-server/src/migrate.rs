//! The server's own tables, applied at start the way `bin/rails db:prepare`
//! applies Rails' migrations: each file's version goes into Rails'
//! `schema_migrations` once it has run, so it runs once per database.
//! The tables Rails made (db/schema.rb) are not touched here.
use sqlx::PgPool;

/// Versioned SQL files in `migrations/`, oldest first.
const MIGRATIONS: &[(&str, &str)] = &[(
    "20261114120000",
    include_str!("../migrations/20261114120000_create_queue_jobs.sql"),
)];

/// Any key for `pg_advisory_xact_lock`, so two processes starting together
/// apply a migration once.
const LOCK: i64 = 0x6171_6d5f_6d69_6772;

/// Applies the migrations this database has not run, each in its own
/// transaction. Answers how many ran.
pub async fn run(pool: &PgPool) -> Result<usize, sqlx::Error> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS schema_migrations (version character varying NOT NULL PRIMARY KEY)",
    )
    .execute(pool)
    .await?;
    let mut applied = 0;
    for (version, sql) in MIGRATIONS {
        let mut tx = pool.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock($1)")
            .bind(LOCK)
            .execute(&mut *tx)
            .await?;
        let done: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE version = $1)",
        )
        .bind(version)
        .fetch_one(&mut *tx)
        .await?;
        if done {
            continue;
        }
        sqlx::raw_sql(sql).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO schema_migrations (version) VALUES ($1)")
            .bind(version)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        applied += 1;
    }
    Ok(applied)
}
