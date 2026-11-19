//! `/publishing_domains` (`Api::V1::PublishingDomainsController` and
//! `PublishingDomain`): hosts a workspace serves its published pages on,
//! verified by a TXT record at `_aquamarine.<host>` holding the token.
//!
//! `CheckPublishingDomainJob` runs as a task in this process: every 10
//! minutes for a day after the domain is added, then hourly up to a week,
//! until it is verified. A restart drops the schedule; `POST .../check`
//! still looks the record up.
use std::sync::LazyLock;
use std::time::Duration;

use axum::Router;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::{get, post};
use chrono::{NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use regex::Regex;
use serde_json::{Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use super::pages::publications::{self, Publication};
use super::pages::{json_response, live};
use crate::auth::{Controller, Ctx, Rule};
use crate::params::{self, Params, boolean};
use crate::{ApiError, AppState, dns, time};

pub struct PublishingDomainsController;

impl Controller for PublishingDomainsController {
    const PATH: &'static str = "publishing_domains";
    const READ: Rule = Rule::All(&["read:notes"]);
    const WRITE: Rule = Rule::All(&["publish:notes"]);
}

type DomainCtx = Ctx<PublishingDomainsController>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/publishing_domains", get(index).post(create))
        .route("/publishing_domains/{id}", get(show).delete(destroy))
        .route("/publishing_domains/{id}/check", post(check))
}

/// `PublishingDomain::HOST` without its length lookahead, which
/// [`valid_host`] checks.
static HOST: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$").unwrap()
});
const FAST_CHECKS_FOR: TimeDelta = TimeDelta::hours(24);
const CHECKS_FOR: TimeDelta = TimeDelta::days(7);
const TAKEN: &str = "Another workspace already uses this domain.";

const COLUMNS: &str = "id, host, token, status, failure, checked_at, verified_at, created_at";

struct Domain {
    id: Uuid,
    host: String,
    token: String,
    status: String,
    failure: Option<String>,
    checked_at: Option<NaiveDateTime>,
    verified_at: Option<NaiveDateTime>,
    created_at: NaiveDateTime,
}

impl Domain {
    fn from_row(row: &PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            host: row.try_get("host")?,
            token: row.try_get("token")?,
            status: row.try_get("status")?,
            failure: row.try_get("failure")?,
            checked_at: row.try_get("checked_at")?,
            verified_at: row.try_get("verified_at")?,
            created_at: row.try_get("created_at")?,
        })
    }

    fn record_name(&self) -> String {
        format!("_aquamarine.{}", self.host)
    }

    fn verified(&self) -> bool {
        self.status == "verified"
    }

    async fn serialize(&self, conn: &mut PgConnection, zone: Tz) -> Result<Value, ApiError> {
        let rows = sqlx::query(
            "SELECT title, slug, taken_down_at, expires_at FROM publications WHERE domain_id = $1",
        )
        .bind(self.id)
        .fetch_all(&mut *conn)
        .await?;
        let mut listed = Vec::with_capacity(rows.len());
        for row in rows {
            let slug: String = row.try_get("slug")?;
            listed.push(json!({
                "title": row.try_get::<String, _>("title")?,
                "path": format!("/{slug}"),
                "live": live(row.try_get("taken_down_at")?, row.try_get("expires_at")?),
            }));
        }
        let at = |at: Option<NaiveDateTime>| at.map(|at| time::json(at, zone));
        Ok(json!({
            "id": self.id.to_string(),
            "host": self.host,
            "status": self.status,
            "failure": self.failure,
            "checked_at": at(self.checked_at),
            "verified_at": at(self.verified_at),
            "created_at": time::json(self.created_at, zone),
            "records": [
                { "type": "CNAME", "name": self.host, "value": app_host() },
                { "type": "TXT", "name": self.record_name(), "value": self.token },
            ],
            "publications": listed,
        }))
    }
}

/// `Aquamarine.host`.
fn app_host() -> String {
    std::env::var("AQUAMARINE_HOST").unwrap_or_else(|_| "localhost".into())
}

fn valid_host(host: &str) -> bool {
    (4..=253).contains(&host.chars().count()) && HOST.is_match(host)
}

async fn find(conn: &mut PgConnection, account: Uuid, id: &str) -> Result<Domain, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM publishing_domains WHERE account_id = $1 AND id = $2"
    ))
    .bind(account)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    Ok(Domain::from_row(&row)?)
}

/// `GET /publishing_domains`.
async fn index(ctx: DomainCtx, State(state): State<AppState>) -> Result<Response, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM publishing_domains WHERE account_id = $1 ORDER BY created_at"
    ))
    .bind(ctx.account.id)
    .fetch_all(&mut *conn)
    .await?;
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(
            Domain::from_row(&row)?
                .serialize(&mut conn, ctx.zone)
                .await?,
        );
    }
    Ok(json_response(StatusCode::OK, Value::Array(out)))
}

/// `GET /publishing_domains/:id`.
async fn show(
    ctx: DomainCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let domain = find(&mut conn, ctx.account.id, &id).await?;
    Ok(json_response(
        StatusCode::OK,
        domain.serialize(&mut conn, ctx.zone).await?,
    ))
}

/// `POST /publishing_domains`: the host is normalized, validated and
/// checked in the background from now on.
async fn create(
    ctx: DomainCtx,
    State(state): State<AppState>,
    params: Params,
) -> Result<Response, ApiError> {
    // `params.require(:host)`.
    let Some(sent) = params.get("host").filter(|v| params::present(v)) else {
        return Err(ApiError::with(
            StatusCode::BAD_REQUEST,
            json!({ "status": 400, "error": "Bad Request" }),
        ));
    };
    let host = params::strip(&params::to_s(sent)).to_lowercase();
    let host = host.strip_suffix('.').unwrap_or(&host).to_string();
    let mut conn = state.pool.acquire().await?;
    let mut errors = Vec::new();
    if !valid_host(&host) {
        errors.push("Host is not a domain name".to_string());
    }
    let added: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM publishing_domains WHERE account_id = $1 AND host = $2)",
    )
    .bind(ctx.account.id)
    .bind(&host)
    .fetch_one(&mut *conn)
    .await?;
    if added {
        errors.push("Host is already added".into());
    }
    let app = app_host();
    if !params::blank(&host) && (host == app || host.ends_with(&format!(".{app}"))) {
        errors.push("Host is this app's own address".into());
    }
    if !errors.is_empty() {
        return Err(params::invalid(&errors));
    }
    let token = format!("aquamarine-verify={}", crate::token::alphanumeric(32)?);
    let now = time::now();
    let row = sqlx::query(&format!(
        "INSERT INTO publishing_domains (account_id, host, token, status, created_at, updated_at) \
         VALUES ($1, $2, $3, 'pending', $4, $4) RETURNING {COLUMNS}"
    ))
    .bind(ctx.account.id)
    .bind(&host)
    .bind(&token)
    .bind(now)
    .fetch_one(&mut *conn)
    .await?;
    let domain = Domain::from_row(&row)?;
    let body = domain.serialize(&mut conn, ctx.zone).await?;
    drop(conn);
    keep_checking(state.pool.clone(), domain.id);
    Ok(json_response(StatusCode::CREATED, body))
}

/// `CheckPublishingDomainJob`: checks now and again until a check says to
/// stop or the domain is gone.
fn keep_checking(pool: PgPool, id: Uuid) {
    tokio::spawn(async move {
        loop {
            let domain = match load(&pool, id).await {
                Ok(Some(domain)) => domain,
                Ok(None) => return,
                Err(error) => {
                    tracing::error!(%error, "a publishing domain check could not load it");
                    return;
                }
            };
            match check_now(&pool, &domain).await {
                Ok(true) => {}
                Ok(false) => return,
                Err(error) => {
                    tracing::error!(%error, "a publishing domain check failed");
                    return;
                }
            }
            let wait = if domain.created_at > time::now() - FAST_CHECKS_FOR {
                Duration::from_secs(10 * 60)
            } else {
                Duration::from_secs(60 * 60)
            };
            tokio::time::sleep(wait).await;
        }
    });
}

async fn load(pool: &PgPool, id: Uuid) -> Result<Option<Domain>, sqlx::Error> {
    sqlx::query(&format!(
        "SELECT {COLUMNS} FROM publishing_domains WHERE id = $1"
    ))
    .bind(id)
    .fetch_optional(pool)
    .await?
    .map(|row| Domain::from_row(&row))
    .transpose()
}

/// `PublishingDomain#check!`: looks the TXT record up now. Whether more
/// checks should follow.
async fn check_now(pool: &PgPool, domain: &Domain) -> Result<bool, sqlx::Error> {
    if domain.verified() {
        return Ok(false);
    }
    let name = domain.record_name();
    let lookup = name.clone();
    let found = tokio::task::spawn_blocking(move || dns::txt_records(&lookup))
        .await
        .unwrap_or_default();
    let now = time::now();
    if found.iter().any(|s| s == domain.token.as_bytes()) {
        let taken: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM publishing_domains \
             WHERE status = 'verified' AND host = $1 AND id <> $2)",
        )
        .bind(&domain.host)
        .bind(domain.id)
        .fetch_one(pool)
        .await?;
        if taken {
            record(pool, domain, "failed", Some(TAKEN), domain.verified_at, now).await?;
            return Ok(false);
        }
        let verified = record(pool, domain, "verified", None, Some(now), now).await;
        match verified {
            Err(sqlx::Error::Database(e)) if e.is_unique_violation() => {
                // `update_columns`: updated_at stays.
                sqlx::query(
                    "UPDATE publishing_domains SET status = 'failed', failure = $1, checked_at = $2 \
                     WHERE id = $3",
                )
                .bind(TAKEN)
                .bind(time::now())
                .bind(domain.id)
                .execute(pool)
                .await?;
            }
            other => other?,
        }
        return Ok(false);
    }
    let giving_up = domain.created_at < now - CHECKS_FOR;
    let failure = if found.is_empty() {
        format!("No TXT record found at {name}.")
    } else {
        let quoted: Vec<String> = found.iter().map(|s| dns::inspect(s)).collect();
        format!("{name} has {}, not the token.", quoted.join(", "))
    };
    let status = if found.is_empty() && !giving_up {
        "pending"
    } else {
        "failed"
    };
    record(
        pool,
        domain,
        status,
        Some(&failure),
        domain.verified_at,
        now,
    )
    .await?;
    Ok(!giving_up)
}

/// `update!` of the check's columns; updated_at moves only when one of
/// them changed.
async fn record(
    pool: &PgPool,
    domain: &Domain,
    status: &str,
    failure: Option<&str>,
    verified_at: Option<NaiveDateTime>,
    checked_at: NaiveDateTime,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE publishing_domains SET status = $1, failure = $2, verified_at = $3, \
         checked_at = $4, updated_at = CASE WHEN status IS DISTINCT FROM $1 \
         OR failure IS DISTINCT FROM $2 OR verified_at IS DISTINCT FROM $3 \
         OR checked_at IS DISTINCT FROM $4 THEN $4 ELSE updated_at END WHERE id = $5",
    )
    .bind(status)
    .bind(failure)
    .bind(verified_at)
    .bind(checked_at)
    .bind(domain.id)
    .execute(pool)
    .await?;
    Ok(())
}

/// `POST /publishing_domains/:id/check`.
async fn check(
    ctx: DomainCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let domain = find(&mut conn, ctx.account.id, &id).await?;
    drop(conn);
    check_now(&state.pool, &domain).await?;
    let mut conn = state.pool.acquire().await?;
    let domain = find(&mut conn, ctx.account.id, &id).await?;
    Ok(json_response(
        StatusCode::OK,
        domain.serialize(&mut conn, ctx.zone).await?,
    ))
}

/// `DELETE /publishing_domains/:id` (`remove!`): the domain's pages move to
/// the main address; live ones need `confirm`.
async fn destroy(
    ctx: DomainCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Response, ApiError> {
    let mut tx = state.pool.begin().await?;
    let domain = find(&mut tx, ctx.account.id, &id).await?;
    let mut moved = publications::on_domain(&mut tx, domain.id).await?;
    let live: Vec<&Publication> = moved.iter().filter(|p| p.live()).collect();
    let confirmed = params.get("confirm").and_then(boolean) == Some(true);
    if !live.is_empty() && !confirmed {
        let pages = match live.len() {
            1 => "a published page".to_string(),
            n => format!("{n} published pages"),
        };
        let linked_from = publications::linking_to(&mut tx, &live).await?;
        return Err(ApiError::with(
            StatusCode::CONFLICT,
            json!({
                "error": format!("This moves {pages} to the main address."),
                "publications": live.iter().map(|p| p.link()).collect::<Vec<_>>(),
                "linked_from": linked_from,
            }),
        ));
    }
    let mut events = crate::webhooks::Events::new(ctx.account.id);
    for publication in &mut moved {
        events.extend(publication.move_to_main_host(&mut tx).await?);
    }
    // Whoever verifies the host next decides what its addresses show. A
    // pending copy of a host another workspace verified owns none of them.
    if domain.verified() {
        sqlx::query("DELETE FROM published_slugs WHERE host = $1")
            .bind(&domain.host)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("DELETE FROM publishing_domains WHERE id = $1")
        .bind(domain.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    events.send(&state.pool);
    let moved: Vec<Value> = moved.iter().map(Publication::link).collect();
    Ok(json_response(StatusCode::OK, json!({ "moved": moved })))
}
