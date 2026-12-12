//! `/publishing_domains` (`Api::V1::PublishingDomainsController` and
//! `PublishingDomain`): hosts a workspace serves its published pages on,
//! verified by a TXT record at `_aquamarine.<host>` holding the token.
//!
//! `CheckPublishingDomainJob` is a queue job that enqueues its next run:
//! every 10 minutes for a day after the domain is added, then hourly up to
//! a week, until it is verified. `POST .../check` looks the record up at
//! once.
use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::LazyLock;

use axum::Router;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::{get, post};
use chrono::{NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use regex::Regex;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::error::BoxDynError;
use sqlx::postgres::{PgTypeInfo, PgValueRef};
use sqlx::{PgConnection, PgPool, Postgres, Row};
use uuid::Uuid;

use super::pages::publications::{self, Publication};
use super::pages::{json_response, live};
use crate::auth::{Controller, Ctx, Rule};
use crate::params::{self, Params, boolean};
use crate::queue::{self, Failure, Job};
use crate::{ApiError, AppState, dns, jobs, site, time};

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
const MAX_PENDING: i64 = 5;
const TAKEN: &str = "Another workspace already uses this domain.";

const COLUMNS: &str = "id, host, token, status, failure, checked_at, verified_at, created_at";

/// Where a domain's TXT record check stands.
#[derive(Clone, Copy, PartialEq)]
enum DomainStatus {
    Pending,
    Verified,
    Failed,
}

impl DomainStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Verified => "verified",
            Self::Failed => "failed",
        }
    }

    fn parse(text: &str) -> Option<Self> {
        match text {
            "pending" => Some(Self::Pending),
            "verified" => Some(Self::Verified),
            "failed" => Some(Self::Failed),
            _ => None,
        }
    }
}

impl sqlx::Type<Postgres> for DomainStatus {
    fn type_info() -> PgTypeInfo {
        <&str as sqlx::Type<Postgres>>::type_info()
    }

    fn compatible(ty: &PgTypeInfo) -> bool {
        <&str as sqlx::Type<Postgres>>::compatible(ty)
    }
}

impl<'r> sqlx::Decode<'r, Postgres> for DomainStatus {
    fn decode(value: PgValueRef<'r>) -> Result<Self, BoxDynError> {
        let text = <&str as sqlx::Decode<Postgres>>::decode(value)?;
        Ok(Self::parse(text).ok_or("not a domain status")?)
    }
}

#[derive(sqlx::FromRow)]
struct Domain {
    id: Uuid,
    host: String,
    token: String,
    status: DomainStatus,
    failure: Option<String>,
    checked_at: Option<NaiveDateTime>,
    verified_at: Option<NaiveDateTime>,
    created_at: NaiveDateTime,
}

impl Domain {
    fn record_name(&self) -> String {
        format!("_aquamarine.{}", self.host)
    }

    fn verified(&self) -> bool {
        self.status == DomainStatus::Verified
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
        let mut records = address_records(
            &self.host,
            &app_host(),
            site::public_ipv4(),
            site::public_ipv6(),
        );
        records.push(json!({ "type": "TXT", "name": self.record_name(), "value": self.token }));
        Ok(json!({
            "id": self.id.to_string(),
            "host": self.host,
            "status": self.status.as_str(),
            "failure": self.failure,
            "checked_at": at(self.checked_at),
            "verified_at": at(self.verified_at),
            "created_at": time::json(self.created_at, zone),
            "records": records,
            "publications": listed,
        }))
    }
}

/// `Aquamarine.host`.
fn app_host() -> String {
    std::env::var("AQUAMARINE_HOST").unwrap_or_else(|_| "localhost".into())
}

/// Second-level names that registries sell domains under, as in
/// `example.co.uk`. There is no public suffix list here, so a bare domain
/// under a suffix not listed reads as a subdomain.
const SECOND_LEVEL: &[&str] = &["ac", "co", "com", "edu", "gov", "net", "org"];

/// Whether `host` is a registered domain itself, which DNS does not let
/// hold a CNAME.
fn bare(host: &str) -> bool {
    let labels: Vec<&str> = host.split('.').collect();
    match labels.as_slice() {
        [_, _] => true,
        [_, second, tld] => tld.len() == 2 && SECOND_LEVEL.contains(second),
        _ => false,
    }
}

/// The records that send `host` to this server. A bare domain gets `A` and
/// `AAAA` records for the addresses the server is configured with, or,
/// with none, an `ALIAS` row: the provider's ALIAS, ANAME or flattened
/// CNAME.
fn address_records(
    host: &str,
    app: &str,
    v4: Option<Ipv4Addr>,
    v6: Option<Ipv6Addr>,
) -> Vec<Value> {
    if !bare(host) {
        return vec![json!({ "type": "CNAME", "name": host, "value": app })];
    }
    let mut out = Vec::new();
    if let Some(ip) = v4 {
        out.push(json!({ "type": "A", "name": host, "value": ip.to_string() }));
    }
    if let Some(ip) = v6 {
        out.push(json!({ "type": "AAAA", "name": host, "value": ip.to_string() }));
    }
    if out.is_empty() {
        out.push(json!({ "type": "ALIAS", "name": host, "value": app }));
    }
    out
}

fn valid_host(host: &str) -> bool {
    (4..=253).contains(&host.chars().count()) && HOST.is_match(host)
}

async fn find(conn: &mut PgConnection, account: Uuid, id: &str) -> Result<Domain, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM publishing_domains WHERE account_id = $1 AND id = $2"
    ))
    .bind(account)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)
}

/// `GET /publishing_domains`.
async fn index(ctx: DomainCtx, State(state): State<AppState>) -> Result<Response, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let domains: Vec<Domain> = sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM publishing_domains WHERE account_id = $1 ORDER BY created_at"
    ))
    .bind(ctx.account.id)
    .fetch_all(&mut *conn)
    .await?;
    let mut out = Vec::with_capacity(domains.len());
    for domain in domains {
        out.push(domain.serialize(&mut conn, ctx.zone).await?);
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
    #[derive(Deserialize, Default)]
    #[serde(default)]
    struct NewDomain {
        host: Option<String>,
    }
    let p: NewDomain = params.parse()?;
    // `params.require(:host)`.
    let sent = params::filled(p.host).ok_or_else(params::bad_request)?;
    let host = params::strip(&sent).to_lowercase();
    let host = host.strip_suffix('.').unwrap_or(&host).to_string();
    let mut tx = state.pool.begin().await?;
    // Serializes creates in one workspace, so two cannot both pass the cap.
    sqlx::query("SELECT id FROM accounts WHERE id = $1 FOR UPDATE")
        .bind(ctx.account.id)
        .execute(&mut *tx)
        .await?;
    let mut errors = Vec::new();
    if !valid_host(&host) {
        errors.push("Host is not a domain name".to_string());
    }
    let added: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM publishing_domains WHERE account_id = $1 AND host = $2)",
    )
    .bind(ctx.account.id)
    .bind(&host)
    .fetch_one(&mut *tx)
    .await?;
    if added {
        errors.push("Host is already added".into());
    }
    // A 'failed' domain keeps being checked until CHECKS_FOR runs out.
    let pending: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM publishing_domains \
         WHERE account_id = $1 AND status <> 'verified' AND created_at > $2",
    )
    .bind(ctx.account.id)
    .bind(time::now() - CHECKS_FOR)
    .fetch_one(&mut *tx)
    .await?;
    if pending >= MAX_PENDING {
        errors.push(format!(
            "This workspace already has {MAX_PENDING} unverified domains added in the last \
             7 days. Verify or remove one first."
        ));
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
    let domain: Domain = sqlx::query_as(&format!(
        "INSERT INTO publishing_domains (account_id, host, token, status, created_at, updated_at) \
         VALUES ($1, $2, $3, 'pending', $4, $4) RETURNING {COLUMNS}"
    ))
    .bind(ctx.account.id)
    .bind(&host)
    .bind(&token)
    .bind(now)
    .fetch_one(&mut *tx)
    .await?;
    let body = domain.serialize(&mut tx, ctx.zone).await?;
    queue::enqueue(&mut tx, check_job(domain.id, now)).await?;
    tx.commit().await?;
    Ok(json_response(StatusCode::CREATED, body))
}

fn check_job(id: Uuid, at: NaiveDateTime) -> Job {
    Job::new(jobs::CHECK_PUBLISHING_DOMAIN, json!({ "domain_id": id })).at(at)
}

/// `CheckPublishingDomainJob`: checks once, and enqueues the next check
/// unless this one says to stop or the domain is gone.
pub(crate) async fn perform_check(pool: &PgPool, args: &Value) -> Result<(), Failure> {
    let id = args["domain_id"]
        .as_str()
        .and_then(|s| Uuid::parse_str(s).ok())
        .ok_or_else(|| Failure::Fail("no domain_id".into()))?;
    let Some(domain) = load(pool, id).await? else {
        return Ok(());
    };
    if !check_now(pool, &domain).await? {
        return Ok(());
    }
    let now = time::now();
    let wait = if domain.created_at > now - FAST_CHECKS_FOR {
        TimeDelta::minutes(10)
    } else {
        TimeDelta::hours(1)
    };
    queue::enqueue_now(pool, check_job(id, now + wait)).await?;
    Ok(())
}

async fn load(pool: &PgPool, id: Uuid) -> Result<Option<Domain>, sqlx::Error> {
    sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM publishing_domains WHERE id = $1"
    ))
    .bind(id)
    .fetch_optional(pool)
    .await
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
            let failed = DomainStatus::Failed;
            record(pool, domain, failed, Some(TAKEN), domain.verified_at, now).await?;
            return Ok(false);
        }
        let verified = record(pool, domain, DomainStatus::Verified, None, Some(now), now).await;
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
        DomainStatus::Pending
    } else {
        DomainStatus::Failed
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
    status: DomainStatus,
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
    .bind(status.as_str())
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

#[cfg(test)]
mod tests {
    use super::*;

    fn types(records: &[Value]) -> Vec<&str> {
        records
            .iter()
            .map(|r| r["type"].as_str().unwrap())
            .collect()
    }

    /// A host, the server's IPv4 and IPv6 addresses, and the record types.
    type Case<'a> = (&'a str, Option<Ipv4Addr>, Option<Ipv6Addr>, &'a [&'a str]);

    #[test]
    fn a_bare_domain_never_gets_a_cname() {
        let v4: Ipv4Addr = "203.0.113.7".parse().unwrap();
        let v6: Ipv6Addr = "2001:db8::7".parse().unwrap();
        let cases: &[Case] = &[
            ("notes.example.com", Some(v4), Some(v6), &["CNAME"]),
            ("a.b.example.co.uk", Some(v4), None, &["CNAME"]),
            ("example.com", Some(v4), Some(v6), &["A", "AAAA"]),
            ("example.co.uk", None, Some(v6), &["AAAA"]),
            ("example.com", None, None, &["ALIAS"]),
        ];
        for (host, a, aaaa, want) in cases {
            let got = address_records(host, "app.example.net", *a, *aaaa);
            assert_eq!(types(&got), *want, "{host}");
        }
        let got = address_records("example.com", "app.example.net", Some(v4), None);
        assert_eq!(got[0]["value"], json!("203.0.113.7"));
    }
}
