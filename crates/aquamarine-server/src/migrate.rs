//! The server's schema, applied at start. Each file's version goes into
//! `schema_migrations` once it has run, so it runs once per database.
//!
//! The first file is the baseline: the schema Rails made (db/schema.rb).
//! A database Rails already built gets only the baseline's version record,
//! never its DDL; see [`baseline`].
use sqlx::{PgPool, Postgres, Transaction};

/// The baseline: every table Rails made in the primary database.
const BASELINE: (&str, &str) = (
    "20261114110000",
    include_str!("../migrations/20261114110000_create_baseline.sql"),
);

/// Versioned SQL files in `migrations/` after the baseline, oldest first.
const MIGRATIONS: &[(&str, &str)] = &[
    (
        "20261114120000",
        include_str!("../migrations/20261114120000_create_queue_jobs.sql"),
    ),
    (
        "20261115100000",
        include_str!("../migrations/20261115100000_add_ai_instructions_to_users.sql"),
    ),
    (
        "20261115110000",
        include_str!("../migrations/20261115110000_add_loaded_tools_to_ai_runs.sql"),
    ),
    (
        "20261115120000",
        include_str!("../migrations/20261115120000_add_onboarding_answers_to_accounts.sql"),
    ),
    (
        "20261115130000",
        include_str!("../migrations/20261115130000_add_jev_api_key_to_users.sql"),
    ),
    (
        "20261115140000",
        include_str!("../migrations/20261115140000_add_decision_model_to_users.sql"),
    ),
    (
        "20261116153000",
        include_str!("../migrations/20261116153000_add_blocks_to_ai_runs.sql"),
    ),
    (
        "20261116170000",
        include_str!("../migrations/20261116170000_create_suggestion_decisions.sql"),
    ),
    (
        "20261116190000",
        include_str!("../migrations/20261116190000_create_page_ai_comments.sql"),
    ),
    (
        "20261117070000",
        include_str!("../migrations/20261117070000_allow_check_suggestion_decisions.sql"),
    ),
    (
        "20261117150000",
        include_str!("../migrations/20261117150000_digest_session_tokens.sql"),
    ),
    (
        "20261117160000",
        include_str!("../migrations/20261117160000_add_ip_address_to_pending_sign_ins.sql"),
    ),
    (
        "20261118120000",
        include_str!("../migrations/20261118120000_add_timezone_to_calendar_events.sql"),
    ),
    (
        "20261118230000",
        include_str!("../migrations/20261118230000_add_description_to_calendar_events.sql"),
    ),
    (
        "20261127100000",
        include_str!("../migrations/20261127100000_add_source_anchor_to_tasks.sql"),
    ),
    (
        "20261127110000",
        include_str!("../migrations/20261127110000_add_created_by_to_tasks.sql"),
    ),
];

/// Rails' last migration, the schema the baseline equals.
const RAILS_LAST: &str = "20261111210000";

/// Any key for `pg_advisory_xact_lock`, so two processes starting together
/// apply a migration once.
const LOCK: i64 = 0x6171_6d5f_6d69_6772;

/// Applies the migrations this database has not run, each in its own
/// transaction. Answers how many ran; a baseline only recorded is not
/// counted.
pub async fn run(pool: &PgPool) -> Result<usize, sqlx::Error> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS schema_migrations (version character varying NOT NULL PRIMARY KEY)",
    )
    .execute(pool)
    .await?;
    let mut applied = usize::from(baseline(pool).await?);
    for (version, sql) in MIGRATIONS {
        let Some(mut tx) = begin_unless_recorded(pool, version).await? else {
            continue;
        };
        sqlx::raw_sql(sql).execute(&mut *tx).await?;
        record(&mut tx, version).await?;
        tx.commit().await?;
        applied += 1;
    }
    Ok(applied)
}

/// Creates the baseline schema on an empty database. Answers whether it ran.
///
/// A database that already has the `accounts` table was built by Rails
/// (production, or a database `bin/rails db:prepare` made). There the
/// baseline's version is recorded and no DDL runs: nothing is created,
/// altered or dropped. If such a database lacks Rails' last migration its
/// schema is older than the baseline, and the server refuses to start
/// rather than record a baseline that does not match.
async fn baseline(pool: &PgPool) -> Result<bool, sqlx::Error> {
    let (version, sql) = BASELINE;
    let Some(mut tx) = begin_unless_recorded(pool, version).await? else {
        return Ok(false);
    };
    let built_by_rails: bool =
        sqlx::query_scalar("SELECT to_regclass('public.accounts') IS NOT NULL")
            .fetch_one(&mut *tx)
            .await?;
    if built_by_rails {
        if !recorded(&mut tx, RAILS_LAST).await? {
            return Err(sqlx::Error::Configuration(
                format!(
                    "the database has Rails' tables but not Rails' last migration \
                     {RAILS_LAST}; run Rails' migrations before starting this server"
                )
                .into(),
            ));
        }
    } else {
        sqlx::raw_sql(sql).execute(&mut *tx).await?;
    }
    record(&mut tx, version).await?;
    tx.commit().await?;
    if built_by_rails {
        tracing::info!(
            version,
            "schema exists; recorded the baseline without running it"
        );
    } else {
        tracing::info!(version, "created the schema from the baseline");
    }
    Ok(!built_by_rails)
}

/// Takes the migration lock in a new transaction, or answers `None` when
/// `version` has already run.
async fn begin_unless_recorded(
    pool: &PgPool,
    version: &str,
) -> Result<Option<Transaction<'static, Postgres>>, sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(LOCK)
        .execute(&mut *tx)
        .await?;
    Ok((!recorded(&mut tx, version).await?).then_some(tx))
}

async fn recorded(
    tx: &mut Transaction<'static, Postgres>,
    version: &str,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE version = $1)")
        .bind(version)
        .fetch_one(&mut **tx)
        .await
}

async fn record(tx: &mut Transaction<'static, Postgres>, version: &str) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO schema_migrations (version) VALUES ($1)")
        .bind(version)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    // A file left out of the list never runs in production.
    #[test]
    fn every_migration_file_is_applied_in_order() {
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/migrations");
        let mut files: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .filter(|name| name.ends_with(".sql"))
            .map(|name| name.split('_').next().unwrap().to_owned())
            .collect();
        files.sort();
        let listed: Vec<String> = std::iter::once(BASELINE.0)
            .chain(MIGRATIONS.iter().map(|(version, _)| *version))
            .map(str::to_owned)
            .collect();
        assert_eq!(listed, files);
    }
}
