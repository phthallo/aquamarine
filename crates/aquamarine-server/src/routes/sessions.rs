//! `/session` (`Api::V1::SessionsController`): native clients sign in with
//! an emailed code, GitHub's device flow, or GitHub or Google in the system
//! browser, and get a device token.
use std::sync::LazyLock;
use std::time::Duration;

use aquamarine_core::api::AccountRef;
use aquamarine_core::api::session::{
    GithubWebStarted, Server, SignInMethods, SignInPending, SignedIn, UserRef,
};
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chrono::TimeDelta;
use regex::Regex;
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::ai::actions;
use crate::auth::{self, Controller, Rule, Signed, Visitor};
use crate::params::{self, Params};
use crate::queue::{self, Job};
use crate::{ApiError, AppState, encryption, jobs, time, token};

pub struct SessionsController;

impl Controller for SessionsController {
    const PATH: &'static str = "sessions";
    const READ: Rule = Rule::All(&[]);
    const WRITE: Rule = Rule::All(&[]);
}

/// `PUT /session/capabilities`, which a self-hosted runner reaches too.
pub struct CapabilitiesController;

impl Controller for CapabilitiesController {
    const PATH: &'static str = SessionsController::PATH;
    const READ: Rule = SessionsController::READ;
    const WRITE: Rule = SessionsController::WRITE;
    const RUNNER_WRITE: Rule = Rule::Own;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/server", get(server))
        .route("/session", post(create).delete(destroy))
        .route("/session/capabilities", put(capabilities))
        .route("/session/code", post(code))
        .route("/session/github/device", post(github_device))
        .route("/session/github/token", post(github_token))
        .route("/session/github/web", post(github_web))
        .route("/session/github/web/token", post(web_token))
        .route("/session/google/web", post(google_web))
        .route("/session/google/web/token", post(web_token))
}

/// A sign-in provider the browser goes to.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Provider {
    Github,
    Google,
}

impl Provider {
    /// Its part of the route paths.
    pub(crate) fn path(self) -> &'static str {
        match self {
            Provider::Github => "github",
            Provider::Google => "google",
        }
    }

    pub(crate) fn name(self) -> &'static str {
        match self {
            Provider::Github => "GitHub",
            Provider::Google => "Google",
        }
    }

    /// Whether this server has the provider's credentials.
    pub(crate) fn offered(self) -> bool {
        match self {
            Provider::Github => github::credentials().is_some(),
            Provider::Google => crate::google_sign_in::credentials().is_some(),
        }
    }

    pub(crate) fn not_set_up(self) -> &'static str {
        match self {
            Provider::Github => github::NOT_SET_UP,
            Provider::Google => crate::google_sign_in::NOT_SET_UP,
        }
    }
}

const MAGIC_LINK_LIFETIME: TimeDelta = TimeDelta::minutes(15);
const PENDING_LIFETIME: TimeDelta = TimeDelta::minutes(10);
/// Wrong guesses a code takes before it stops working, counted apart for
/// guesses with `pending` and with the link's proof (`redeem_magic_link`).
const CODE_ATTEMPTS: i32 = 10;
/// Codes sent to one address: at most one a minute and five an hour,
/// counted from `magic_links`, so the limits hold across restarts and
/// processes.
const CODE_SENDS_PER_HOUR: i64 = 5;
const CODE_SEND_GAP: TimeDelta = TimeDelta::minutes(1);
pub(crate) const CODE_TOO_SOON: &str =
    "A code was sent to this address less than a minute ago. Wait a minute, then request another.";
pub(crate) const CODE_TOO_MANY: &str = "Too many codes were sent to this address in the last hour. Use the last one sent, or try again later.";

/// The controller's two `rate_limit`s, each with its own counter.
enum Limit {
    SignIn,
    /// Polls for GitHub's device flow and for a browser sign-in.
    Poll,
}

/// `head :too_many_requests` when the request is over its limit.
fn limited(state: &AppState, visitor: &Visitor, limit: Limit) -> Option<Response> {
    let (name, to, within) = match limit {
        Limit::SignIn => ("sign_in", 10, Duration::from_secs(180)),
        Limit::Poll => ("sign_in_poll", 30, Duration::from_secs(60)),
    };
    state
        .rate_limits
        .exceeded(name, visitor.ip, to, within)
        .then(|| StatusCode::TOO_MANY_REQUESTS.into_response())
}

/// `URI::MailTo::EMAIL_REGEXP`.
pub(crate) fn valid_email(email: &str) -> bool {
    static PATTERN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$",
        )
        .expect("a valid pattern")
    });
    PATTERN.is_match(email)
}

/// `Identity`'s `normalizes :email_address`.
pub(crate) fn normalize_email(email: &str) -> String {
    params::strip(email).to_lowercase()
}

/// `Aquamarine.mail_configured?`: production needs
/// `AQUAMARINE_SMTP_ADDRESS`; elsewhere mail goes to a file or the log.
pub(crate) fn mail_configured() -> bool {
    !crate::site::production() || crate::mailer::smtp_configured()
}

pub(crate) const MAIL_NOT_SET_UP: &str = "Emailed codes are not set up on this server.";
pub(crate) const EMAIL_INVALID: &str = "That email address does not look right.";

/// `GET /server` (`Api::V1::ServersController`), which needs no token: the
/// sign-in methods this deployment offers, and whether new people can make
/// an account.
async fn server(State(state): State<AppState>) -> Result<Json<Server>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let open = crate::signups::open(&mut conn).await?;
    Ok(Json(Server {
        name: "Aquamarine".into(),
        origin: crate::site::origin(),
        sign_in: SignInMethods {
            github: Provider::Github.offered(),
            email: mail_configured(),
            google: Provider::Google.offered(),
        },
        sign_up: if open { "open" } else { "closed" }.into(),
        hosted: crate::signups::hosted(),
    }))
}

/// `POST /session/code`: emails a sign-in code, making the identity for a
/// new address, and answers `pending`, which `POST /session` must send with
/// the code. Every valid address gets the same answer.
async fn code(
    visitor: Visitor,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Result<Response, ApiError> {
    if let Some(refused) = limited(&state, &visitor, Limit::SignIn) {
        return Ok(refused);
    }
    let params = params?;
    if !mail_configured() {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            MAIL_NOT_SET_UP,
        ));
    }
    let email = params::to_s(params.require("email_address")?);
    let mut tx = state.pool.begin().await?;
    let pending = match send_magic_link(&mut tx, &email).await? {
        Sent::Mailed { pending, .. } => pending,
        Sent::Invalid => {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                EMAIL_INVALID,
            ));
        }
        Sent::Limited(message) => {
            return Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, message));
        }
    };
    tx.commit().await?;
    Ok((StatusCode::ACCEPTED, Json(json!({ "pending": pending }))).into_response())
}

/// What [`send_magic_link`] did.
pub(crate) enum Sent {
    /// A code went to this normalized address. `pending` is the requester's
    /// proof for it, stored only as its digest.
    Mailed { email: String, pending: String },
    /// The address does not validate.
    Invalid,
    /// The address had a code too recently or too often; the message says
    /// which. Every valid address has an identity, so this answer says
    /// nothing about whether the address has an account.
    Limited(&'static str),
}

/// `Identity.find_or_create_by!(email_address:).send_magic_link`, within
/// the per-address send limits. Earlier codes stay live until they expire,
/// so someone asking for codes to another person's address does not end
/// the code that person holds.
pub(crate) async fn send_magic_link(
    conn: &mut PgConnection,
    email: &str,
) -> Result<Sent, ApiError> {
    let email = normalize_email(email);
    let found: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM identities WHERE email_address = $1")
            .bind(&email)
            .fetch_optional(&mut *conn)
            .await?;
    let identity = match found {
        Some(id) => id,
        None => {
            let taken: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM identities WHERE lower(email_address) = lower($1))",
            )
            .bind(&email)
            .fetch_one(&mut *conn)
            .await?;
            if taken || !valid_email(&email) {
                return Ok(Sent::Invalid);
            }
            create_identity(conn, &email, Linked::default()).await?
        }
    };
    let now = time::now();
    // Two requests for one address wait for each other here, so both see
    // the other's code when counting.
    sqlx::query("SELECT 1 FROM identities WHERE id = $1 FOR UPDATE")
        .bind(identity)
        .execute(&mut *conn)
        .await?;
    if let Some((message, _)) = send_wait(conn, identity, now).await? {
        return Ok(Sent::Limited(message));
    }
    let pending = token::secure_token(32)?;
    let magic_link: Uuid = sqlx::query_scalar(
        "INSERT INTO magic_links (identity_id, code, purpose, expires_at, created_at, updated_at, pending_digest) \
         VALUES ($1, $2, 'sign_in', $3, $4, $4, $5) RETURNING id",
    )
    .bind(identity)
    .bind(encryption::encrypt(&token::sign_in_code(8)?)?)
    .bind(now + MAGIC_LINK_LIFETIME)
    .bind(now)
    .bind(pending_digest(&pending))
    .fetch_one(&mut *conn)
    .await?;
    // The job reads the code from the row, so it never sits in the queue.
    let job = Job::new(
        jobs::MAGIC_LINK_MAIL,
        json!({ "magic_link_id": magic_link }),
    )
    .attempts(3);
    queue::enqueue(conn, job).await?;
    Ok(Sent::Mailed { email, pending })
}

/// Whether the send limits refuse the identity another code now: the
/// message that says which, and how long until it lifts.
async fn send_wait(
    conn: &mut PgConnection,
    identity: Uuid,
    now: chrono::NaiveDateTime,
) -> Result<Option<(&'static str, TimeDelta)>, ApiError> {
    let hour = TimeDelta::hours(1);
    let (sent, first, last): (
        i64,
        Option<chrono::NaiveDateTime>,
        Option<chrono::NaiveDateTime>,
    ) = sqlx::query_as(
        "SELECT count(*), min(created_at), max(created_at) FROM magic_links \
             WHERE identity_id = $1 AND purpose = 'sign_in' AND created_at > $2",
    )
    .bind(identity)
    .bind(now - hour)
    .fetch_one(&mut *conn)
    .await?;
    if let Some(last) = last.filter(|last| *last > now - CODE_SEND_GAP) {
        return Ok(Some((CODE_TOO_SOON, last + CODE_SEND_GAP - now)));
    }
    if sent >= CODE_SENDS_PER_HOUR {
        let lifts = first.map_or(hour, |first| first + hour - now);
        return Ok(Some((CODE_TOO_MANY, lifts)));
    }
    Ok(None)
}

/// The newest unused, unexpired sign-in code of an address, as a browser
/// that was refused another one sees it.
pub(crate) struct LiveCode {
    /// The browser's pending token belongs to one of the address's live
    /// codes, so the code it typed works there.
    pub(crate) held: bool,
    pub(crate) sent_ago: TimeDelta,
    /// Until the address may ask for another code.
    pub(crate) next_in: TimeDelta,
}

pub(crate) async fn live_code(
    conn: &mut PgConnection,
    email: &str,
    pending: &str,
) -> Result<Option<LiveCode>, ApiError> {
    let now = time::now();
    let rows: Vec<(Uuid, Option<String>, chrono::NaiveDateTime)> = sqlx::query_as(
        "SELECT magic_links.identity_id, magic_links.pending_digest, magic_links.created_at \
         FROM magic_links JOIN identities ON identities.id = magic_links.identity_id \
         WHERE identities.email_address = $1 AND magic_links.purpose = 'sign_in' \
         AND magic_links.used_at IS NULL AND magic_links.expires_at > $2 \
         ORDER BY magic_links.created_at DESC",
    )
    .bind(normalize_email(email))
    .bind(now)
    .fetch_all(&mut *conn)
    .await?;
    let Some(&(identity, _, newest)) = rows.first() else {
        return Ok(None);
    };
    let digest = pending_digest(pending);
    let held = !params::blank(pending)
        && rows.iter().any(|(_, stored, _)| {
            stored
                .as_deref()
                .is_some_and(|s| auth::constant_time_eq(s.as_bytes(), digest.as_bytes()))
        });
    let next_in = send_wait(conn, identity, now)
        .await?
        .map_or(TimeDelta::zero(), |(_, wait)| wait);
    Ok(Some(LiveCode {
        held,
        sent_ago: now - newest,
        next_in,
    }))
}

/// What to do in a browser that was refused a code while the address
/// still has a live one it can't use: "We sent a code to this address 2
/// minutes ago. Open the link in that email to sign in here, or ask for a
/// new code in 40 seconds." Relative times, because the sign-in pages
/// don't know the visitor's timezone.
pub(crate) fn code_elsewhere(code: &LiveCode) -> String {
    let ago = match code.sent_ago.num_minutes() {
        0 => "less than a minute ago".to_string(),
        1 => "a minute ago".to_string(),
        n => format!("{n} minutes ago"),
    };
    let seconds = code.next_in.num_seconds().max(1);
    let when = if seconds == 1 {
        "in a second".to_string()
    } else if seconds < 60 {
        format!("in {seconds} seconds")
    } else {
        match (seconds + 59) / 60 {
            1 => "in a minute".to_string(),
            n => format!("in {n} minutes"),
        }
    };
    format!(
        "We sent a code to this address {ago}. Open the link in that email to sign in here, or ask for a new code {when}."
    )
}

/// SHA-256 of a pending token, in hex, as `magic_links.pending_digest`
/// stores it.
fn pending_digest(pending: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(pending.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// The proof the emailed link carries for one code, so that the link works
/// in a browser that did not ask for the code. It is derived from the code's
/// id with the at-rest key, so it is never stored.
pub(crate) fn link_proof(magic_link: Uuid) -> Result<String, ApiError> {
    crate::key_ring::seal(&["sign-in link", &magic_link.to_string()])
}

/// `MagicLink.authenticate`: the identity of an unused, unexpired code,
/// which is used up. A code only works with the address it was sent to and
/// with `pending`, the token `POST /session/code` answered to whoever asked
/// for it or the proof in its email. A guess without either counts against
/// nothing: it is refused as a code for another browser while the address
/// has a live code, else as an expired one. A wrong guess counts only
/// against the code whose proof it carries, and the caller commits that even
/// though sign-in fails. Guesses with `pending` and with the link's proof
/// are counted apart: whoever asked for a code for someone else's address
/// can lock only their own way in, never the link its owner was sent.
pub(crate) async fn redeem_magic_link(
    conn: &mut PgConnection,
    code: &str,
    email: &str,
    pending: &str,
) -> Result<Redeemed, ApiError> {
    if params::blank(code) || params::blank(email) {
        return Ok(Redeemed::Expired);
    }
    let now = time::now();
    let found: Vec<(Uuid, Uuid, String, i32, Option<String>, i32)> = sqlx::query_as(
        "SELECT magic_links.id, magic_links.identity_id, magic_links.code, \
         magic_links.wrong_guesses, magic_links.pending_digest, \
         magic_links.link_wrong_guesses FROM magic_links \
         JOIN identities ON identities.id = magic_links.identity_id \
         WHERE identities.email_address = $1 AND magic_links.used_at IS NULL \
         AND magic_links.expires_at > $2 FOR UPDATE OF magic_links",
    )
    .bind(normalize_email(email))
    .bind(now)
    .fetch_all(&mut *conn)
    .await?;
    let live = !found.is_empty();
    let digest = pending_digest(pending);
    let mut held = None;
    for row in found.into_iter().filter(|_| !params::blank(pending)) {
        let by_token = row
            .4
            .as_deref()
            .is_some_and(|stored| auth::constant_time_eq(stored.as_bytes(), digest.as_bytes()));
        if by_token {
            held = Some((row, "wrong_guesses"));
            break;
        }
        if crate::key_ring::sealed(pending, &["sign-in link", &row.0.to_string()])? {
            held = Some((row, "link_wrong_guesses"));
            break;
        }
    }
    let Some(((id, identity, stored, by_pending, _, by_link), counter)) = held else {
        return Ok(if live {
            Redeemed::Elsewhere
        } else {
            Redeemed::Expired
        });
    };
    let wrong = if counter == "wrong_guesses" {
        by_pending
    } else {
        by_link
    };
    if wrong >= CODE_ATTEMPTS {
        return Ok(Redeemed::TooManyAttempts);
    }
    let given = params::strip(code).to_uppercase();
    // A code that does not decrypt matches nothing.
    let stored = match encryption::decrypt_or_plain(&stored) {
        Err(encryption::Error::Decryption) => {
            tracing::error!(%id, "a magic link code did not decrypt");
            None
        }
        other => Some(other?),
    };
    if stored.is_some_and(|stored| auth::constant_time_eq(stored.as_bytes(), given.as_bytes())) {
        sqlx::query("UPDATE magic_links SET used_at = $2, updated_at = $2 WHERE id = $1")
            .bind(id)
            .bind(now)
            .execute(&mut *conn)
            .await?;
        return Ok(Redeemed::Identity(identity));
    }
    sqlx::query(&format!(
        "UPDATE magic_links SET {counter} = {counter} + 1 WHERE id = $1"
    ))
    .bind(id)
    .execute(&mut *conn)
    .await?;
    Ok(Redeemed::Wrong)
}

/// What [`redeem_magic_link`] found for a code and an address.
pub(crate) enum Redeemed {
    Identity(Uuid),
    /// The proof names an unused code of the address, and this is not it.
    Wrong,
    /// The address has an unused, unexpired code, but the proof is none of
    /// theirs: the code was asked for in another browser.
    Elsewhere,
    /// The address has no unused, unexpired code.
    Expired,
    /// The code the proof names took too many wrong guesses.
    TooManyAttempts,
}

impl Redeemed {
    /// The identity, or the message that says why there is none.
    pub(crate) fn identity(self) -> Result<Uuid, &'static str> {
        match self {
            Redeemed::Identity(id) => Ok(id),
            Redeemed::Wrong => Err("That code is not right. Check it and try again."),
            Redeemed::Elsewhere => {
                Err("Open the link in the email to sign in on this device, or ask for a new code.")
            }
            Redeemed::Expired => Err(EXPIRED_CODE),
            Redeemed::TooManyAttempts => Err("Too many wrong codes. Request a new code."),
        }
    }
}

const EXPIRED_CODE: &str = "That code has expired. Request a new one.";

/// `POST /session`: an emailed code, once and before it expires, becomes a
/// device token.
async fn create(
    visitor: Visitor,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Result<Response, ApiError> {
    if let Some(refused) = limited(&state, &visitor, Limit::SignIn) {
        return Ok(refused);
    }
    let params = params?;
    let refused = |message: &str| ApiError::new(StatusCode::UNAUTHORIZED, message);
    let code = params
        .get("code")
        .filter(|v| params::present(v))
        .ok_or_else(|| refused(EXPIRED_CODE))?;
    let requested = requested(&params)?;
    let mut tx = state.pool.begin().await?;
    let redeemed = redeem_magic_link(
        &mut tx,
        &params::to_s(code),
        &params.text("email_address"),
        &params.text("pending"),
    )
    .await?;
    let identity = match redeemed.identity() {
        Ok(identity) => identity,
        Err(message) => {
            // Keeps the wrong guess counted.
            tx.commit().await?;
            return Err(refused(message));
        }
    };
    let response = issue_device_token(&mut tx, identity, requested, &visitor).await?;
    tx.commit().await?;
    Ok(response)
}

/// `identity.sessions.create!(kind: "device", ...)` named after
/// `device_name`, answered as the new token.
async fn issue_device_token(
    conn: &mut PgConnection,
    identity: Uuid,
    requested: Requested,
    visitor: &Visitor,
) -> Result<Response, ApiError> {
    let name = requested.name.unwrap_or_else(|| "Device".into());
    let limits = if requested.scopes.is_some() || requested.account.is_some() {
        Some(Limits {
            account: bound_account(conn, identity, requested.account).await?,
            scopes: requested.scopes,
        })
    } else {
        None
    };
    device_token(conn, identity, &name, limits.as_ref(), visitor).await
}

/// The `scopes`, `account_id` and `device_name` a sign-in asked for,
/// checked before its code is spent.
struct Requested {
    scopes: Option<Vec<String>>,
    account: Option<Uuid>,
    name: Option<String>,
}

fn requested(params: &Params) -> Result<Requested, ApiError> {
    let account = match params.get("account_id").filter(|v| params::present(v)) {
        Some(value) => {
            Some(Uuid::parse_str(&params::to_s(value)).map_err(|_| ApiError::not_found())?)
        }
        None => None,
    };
    Ok(Requested {
        scopes: requested_scopes(params)?,
        account,
        name: device_name(params)?,
    })
}

/// What a device token asked for with `scopes` or `account_id` may do:
/// those scopes (every scope without them), in one workspace.
struct Limits {
    scopes: Option<Vec<String>>,
    account: Uuid,
}

/// The `scopes` parameter, when given: a non-empty list of known scopes.
fn requested_scopes(params: &Params) -> Result<Option<Vec<String>>, ApiError> {
    let Some(value) = params.get("scopes") else {
        return Ok(None);
    };
    let scopes = super::settings_devices::scope_list(value);
    if scopes.is_empty() || !scopes.iter().all(|s| auth::known_scope(s)) {
        return Err(params::invalid(&[auth::scopes_message()]));
    }
    Ok(Some(scopes))
}

/// The workspace `account_id` names, which must be one of the person's,
/// else their oldest.
async fn bound_account(
    conn: &mut PgConnection,
    identity: Uuid,
    requested: Option<Uuid>,
) -> Result<Uuid, ApiError> {
    let account: Option<Uuid> = sqlx::query_scalar(
        "SELECT a.id FROM accounts a JOIN memberships m ON m.account_id = a.id \
         JOIN users u ON u.id = m.user_id \
         WHERE u.identity_id = $1 AND ($2::uuid IS NULL OR a.id = $2) \
         ORDER BY a.created_at LIMIT 1",
    )
    .bind(identity)
    .bind(requested)
    .fetch_optional(&mut *conn)
    .await?;
    match (account, requested) {
        (Some(account), _) => Ok(account),
        (None, Some(_)) => Err(ApiError::not_found()),
        (None, None) => Err(params::invalid(&[
            "Create a workspace before signing in here".to_string(),
        ])),
    }
}

/// A new device session named `name`, answered as its token.
async fn device_token(
    conn: &mut PgConnection,
    identity: Uuid,
    name: &str,
    limits: Option<&Limits>,
    visitor: &Visitor,
) -> Result<Response, ApiError> {
    let token = token::secure_token(36)?;
    let now = time::now();
    // Only a sign-in that asked for no limits is the app's own session; one
    // limited to scopes or a workspace was asked for by something else.
    sqlx::query(
        "INSERT INTO sessions (identity_id, token, kind, name, user_agent, ip_address, scopes, \
         account_id, interactive, created_at, updated_at) \
         VALUES ($1, $2, 'device', $3, $4, $5, $6, $7, $8, $9, $9)",
    )
    .bind(identity)
    .bind(auth::token_digest(&token))
    .bind(name)
    .bind(&visitor.user_agent)
    .bind(visitor.ip.map(|ip| ip.to_string()))
    .bind(limits.and_then(|l| l.scopes.as_ref()))
    .bind(limits.map(|l| l.account))
    .bind(limits.is_none())
    .bind(now)
    .execute(&mut *conn)
    .await?;
    render_device_token(conn, identity, token).await
}

/// `params[:device_name].presence`, cleaned by [`auth::token_name`]; a name
/// it refuses answers 422.
fn device_name(params: &Params) -> Result<Option<String>, ApiError> {
    let Some(raw) = params
        .get("device_name")
        .filter(|v| params::present(v))
        .and_then(params::string)
    else {
        return Ok(None);
    };
    auth::new_token_name(&raw)
        .map(Some)
        .map_err(|message| params::invalid(&[message.to_string()]))
}

/// The device token with the person's user and workspaces, oldest first.
async fn render_device_token(
    conn: &mut PgConnection,
    identity: Uuid,
    token: String,
) -> Result<Response, ApiError> {
    let user =
        sqlx::query_as::<_, (Uuid, String)>("SELECT id, name FROM users WHERE identity_id = $1")
            .bind(identity)
            .fetch_optional(&mut *conn)
            .await?
            .map(|(id, name)| UserRef {
                id: id.to_string(),
                name,
            });
    let accounts = match &user {
        Some(user) => accounts_of(conn, &user.id).await?,
        None => Vec::new(),
    };
    let body = SignedIn {
        token,
        user,
        accounts,
    };
    Ok((StatusCode::CREATED, Json(body)).into_response())
}

/// `user.accounts.order(:created_at)`.
pub(crate) async fn accounts_of(
    conn: &mut PgConnection,
    user: &str,
) -> Result<Vec<AccountRef>, ApiError> {
    let user = Uuid::parse_str(user).map_err(|_| ApiError::not_found())?;
    let rows: Vec<(Uuid, String, bool, bool)> = sqlx::query_as(
        "SELECT a.id, a.name, a.onboarded_at IS NOT NULL AS onboarded, \
         a.onboarded_at IS NOT NULL AND coalesce(m.setup->'done' = 'false'::jsonb, false) \
         FROM accounts a JOIN memberships m ON m.account_id = a.id \
         WHERE m.user_id = $1 ORDER BY a.created_at",
    )
    .bind(user)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(id, name, onboarded, setup_pending)| AccountRef {
            id: id.to_string(),
            name,
            onboarded,
            setup_pending,
        })
        .collect())
}

/// `DELETE /session`: signs this token out. Any scope may. The web app's
/// token also ends the session that loaded the page.
async fn destroy(
    ctx: Signed<SessionsController>,
    State(state): State<AppState>,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    actions::lock_of_session(&mut tx, ctx.session.id).await?;
    sqlx::query(
        "DELETE FROM sessions WHERE id = $1 \
         OR id = (SELECT browser_session_id FROM sessions WHERE id = $1)",
    )
    .bind(ctx.session.id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `PUT /session/capabilities`: what the device signed in with this token
/// can do, `{ runs_workflows, background, platform }`, each required. Only
/// the app's own sessions and runners report it, since the workflows job
/// reads `runs_workflows` with `last_used_at` to tell whether a device may
/// still claim a due workflow.
async fn capabilities(
    ctx: Signed<CapabilitiesController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<StatusCode, ApiError> {
    if !ctx.session.app() && !ctx.session.runner() {
        return Err(ApiError::forbidden(
            "only the app's own sessions and runners report capabilities",
        ));
    }
    let mut errors = Vec::new();
    if ctx.session.runner() && params.get("platform").and_then(Value::as_str) != Some("runner") {
        errors.push("a runner's platform is runner".to_string());
    }
    for key in params.0.keys() {
        if !matches!(key.as_str(), "runs_workflows" | "background" | "platform") {
            errors.push(format!("{key} is not a capability"));
        }
    }
    for key in ["runs_workflows", "background"] {
        if !params.get(key).is_some_and(Value::is_boolean) {
            errors.push(format!("{key} must be true or false"));
        }
    }
    let platform = params.get("platform").and_then(Value::as_str);
    if !matches!(platform, Some("desktop" | "browser" | "runner")) {
        errors.push("platform must be desktop, browser or runner".to_string());
    }
    if !errors.is_empty() {
        return Err(params::invalid(&errors));
    }
    sqlx::query("UPDATE sessions SET capabilities = $2 WHERE id = $1")
        .bind(ctx.session.id)
        .bind(Value::Object(params.0))
        .execute(&state.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /session/github/web`: the client opens `url`, the browser signs
/// in with GitHub, and the client polls `/session/github/web/token` with
/// `code`.
async fn github_web(
    visitor: Visitor,
    state: State<AppState>,
    params: Result<Params, ApiError>,
) -> Result<Response, ApiError> {
    web_start(visitor, state, params, Provider::Github).await
}

/// `POST /session/google/web`, as [`github_web`] with Google.
async fn google_web(
    visitor: Visitor,
    state: State<AppState>,
    params: Result<Params, ApiError>,
) -> Result<Response, ApiError> {
    web_start(visitor, state, params, Provider::Google).await
}

/// A pending sign-in the browser finishes at the provider's start route.
async fn web_start(
    visitor: Visitor,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
    provider: Provider,
) -> Result<Response, ApiError> {
    if let Some(refused) = limited(&state, &visitor, Limit::SignIn) {
        return Ok(refused);
    }
    let params = params?;
    if !provider.offered() {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            provider.not_set_up(),
        ));
    }
    let code = auth::random_urlsafe(32);
    let now = time::now();
    sqlx::query(
        "INSERT INTO pending_sign_ins (code, device_name, ip_address, expires_at, created_at, \
         updated_at, return_to_app) VALUES ($1, $2, $3, $4, $5, $5, $6)",
    )
    .bind(&code)
    .bind(device_name(&params)?)
    .bind(visitor.ip.map(|ip| ip.to_string()))
    .bind(now + PENDING_LIFETIME)
    .bind(now)
    .bind(params.get("return_to_app").and_then(params::boolean) == Some(true))
    .execute(&state.pool)
    .await?;
    let url = format!(
        "{}/session/{}/start?code={code}",
        crate::site::origin(),
        provider.path()
    );
    Ok((StatusCode::CREATED, Json(GithubWebStarted { code, url })).into_response())
}

/// `POST /session/github/web/token` and `/session/google/web/token`: 202
/// until the browser has finished; the token, or what went wrong, is handed
/// over once.
async fn web_token(
    visitor: Visitor,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Result<Response, ApiError> {
    if let Some(refused) = limited(&state, &visitor, Limit::Poll) {
        return Ok(refused);
    }
    let params = params?;
    let code = params::to_s(params.require("code")?);
    let mut tx = state.pool.begin().await?;
    type Pending = (Uuid, Option<Uuid>, Option<String>, Option<String>);
    let (id, identity, name, error): Pending = sqlx::query_as(
        "SELECT id, identity_id, device_name, error FROM pending_sign_ins \
         WHERE code = $1 AND expires_at > $2 FOR UPDATE",
    )
    .bind(&code)
    .bind(time::now())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| {
        ApiError::new(
            StatusCode::UNAUTHORIZED,
            "That sign-in has expired. Try again.",
        )
    })?;
    let finished = error.as_deref().is_some_and(|e| !params::blank(e)) || identity.is_some();
    if finished {
        sqlx::query("DELETE FROM pending_sign_ins WHERE id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    let response = match (error, identity) {
        (Some(error), _) if !params::blank(&error) => {
            tx.commit().await?;
            return Err(ApiError::new(StatusCode::UNAUTHORIZED, error));
        }
        (_, None) => pending("pending"),
        (_, Some(identity)) => {
            // Cleaned again: a sign-in started before names were checked
            // holds its name as sent.
            let name = name
                .and_then(|n| auth::token_name(&n).ok())
                .unwrap_or_else(|| "Device".into());
            device_token(&mut tx, identity, &name, None, &visitor).await?
        }
    };
    tx.commit().await?;
    Ok(response)
}

fn pending(status: &str) -> Response {
    let body = SignInPending {
        status: status.into(),
    };
    (StatusCode::ACCEPTED, Json(body)).into_response()
}

/// `POST /session/github/device`: GitHub's device flow, step one.
async fn github_device(
    visitor: Visitor,
    State(state): State<AppState>,
) -> Result<Response, ApiError> {
    if let Some(refused) = limited(&state, &visitor, Limit::SignIn) {
        return Ok(refused);
    }
    let code = github::device_code()
        .await
        .map_err(|e| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, e))?;
    Ok(Json(Value::Object(code)).into_response())
}

/// `POST /session/github/token`: polled until the person approves on
/// GitHub (202), then the device token.
async fn github_token(
    visitor: Visitor,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Result<Response, ApiError> {
    if let Some(refused) = limited(&state, &visitor, Limit::Poll) {
        return Ok(refused);
    }
    let params = params?;
    let device_code = params::to_s(params.require("device_code")?);
    let requested = requested(&params)?;
    let unauthorized = |e: String| ApiError::new(StatusCode::UNAUTHORIZED, e);
    let token = match github::device_token(device_code)
        .await
        .map_err(unauthorized)?
    {
        github::DeviceToken::Pending => return Ok(pending("pending")),
        github::DeviceToken::SlowDown => return Ok(pending("slow_down")),
        github::DeviceToken::Token(token) => token,
    };
    let account = github::account(token).await.map_err(unauthorized)?;
    let mut tx = state.pool.begin().await?;
    let identity = identity_for(&mut tx, &account)
        .await?
        .map_err(unauthorized)?;
    let response = issue_device_token(&mut tx, identity, requested, &visitor).await?;
    tx.commit().await?;
    Ok(response)
}

/// `GithubSignIn.identity_for`: the identity already linked to this GitHub
/// account, else the one with its primary verified email, else a new one.
/// The inner error is a `GithubSignIn::Error` message.
pub(crate) async fn identity_for(
    conn: &mut PgConnection,
    account: &github::Account,
) -> Result<Result<Uuid, String>, ApiError> {
    type Found = (Uuid, String, Option<String>, Option<String>);
    let linked: Option<Found> = sqlx::query_as(
        "SELECT id, email_address, github_id, github_login FROM identities WHERE github_id = $1",
    )
    .bind(&account.id)
    .fetch_optional(&mut *conn)
    .await?;
    let email = normalize_email(&account.email);
    let row = match linked {
        Some(row) => Some(row),
        None => {
            sqlx::query_as("SELECT id, email_address, github_id, github_login FROM identities WHERE email_address = $1")
                .bind(&email)
                .fetch_optional(&mut *conn)
                .await?
        }
    };
    let now = time::now();
    let Some((id, address, github_id, github_login)) = row else {
        let mut errors = Vec::new();
        if params::blank(&email) {
            errors.push("Email address can't be blank".to_string());
        }
        let taken: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM identities WHERE lower(email_address) = lower($1))",
        )
        .bind(&email)
        .fetch_one(&mut *conn)
        .await?;
        if taken {
            errors.push("Email address has already been taken".to_string());
        }
        if !valid_email(&email) {
            errors.push("Email address is invalid".to_string());
        }
        if !errors.is_empty() {
            return Err(params::invalid(&errors));
        }
        let linked = Linked {
            github_id: Some(&account.id),
            github_login: account.login.as_deref(),
            google_sub: None,
        };
        return Ok(Ok(create_identity(conn, &email, linked).await?));
    };
    if let Some(linked) = github_id.as_deref().filter(|g| !params::blank(g))
        && linked != account.id
    {
        return Ok(Err(format!(
            "{address} is already linked to another GitHub account. Disconnect it in Settings > Profile first."
        )));
    }
    if github_id.as_deref() != Some(account.id.as_str()) || github_login != account.login {
        if !valid_email(&address) {
            return Err(params::invalid(&["Email address is invalid".to_string()]));
        }
        sqlx::query(
            "UPDATE identities SET github_id = $2, github_login = $3, updated_at = $4 WHERE id = $1",
        )
        .bind(id)
        .bind(&account.id)
        .bind(&account.login)
        .bind(now)
        .execute(&mut *conn)
        .await?;
    }
    Ok(Ok(id))
}

/// `GithubSignIn.link!`: connects the GitHub account to a signed-in
/// identity unless it signs in to another one. The error is a
/// `GithubSignIn::Error` message.
pub(crate) async fn link_github(
    conn: &mut PgConnection,
    identity: Uuid,
    account: &github::Account,
) -> Result<Result<(), String>, ApiError> {
    let taken: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM identities WHERE github_id = $1 AND id <> $2)",
    )
    .bind(&account.id)
    .bind(identity)
    .fetch_one(&mut *conn)
    .await?;
    if taken {
        return Ok(Err(
            "That GitHub account already signs in to a different Aquamarine account.".into(),
        ));
    }
    set_github(conn, identity, Some(&account.id), account.login.as_deref()).await?;
    Ok(Ok(()))
}

/// `identity.update!(github_id:, github_login:)`; `GithubSignIn.unlink!`
/// with `None`.
pub(crate) async fn set_github(
    conn: &mut PgConnection,
    identity: Uuid,
    id: Option<&str>,
    login: Option<&str>,
) -> Result<(), ApiError> {
    sqlx::query(
        "UPDATE identities SET github_id = $2, github_login = $3, updated_at = $4 \
         WHERE id = $1 AND (github_id IS DISTINCT FROM $2 OR github_login IS DISTINCT FROM $3)",
    )
    .bind(identity)
    .bind(id)
    .bind(login)
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    Ok(())
}

pub(crate) const EMAIL_CODE_FIRST: &str =
    "Sign in with an email code first, then connect Google in Settings.";
/// [`EMAIL_CODE_FIRST`] on a server that sends no emailed codes.
const NO_EMAIL_CODES: &str = "Google can't confirm that this address is yours. Sign in another way, such as with a passkey or GitHub, then connect Google in Settings. If you have no other way in, ask whoever runs this server.";

/// What a Google sign-in does, from the identity already linked to its
/// `sub` and the identity with its address (and the `sub` that one has
/// linked, if any).
#[derive(Debug, PartialEq)]
pub(crate) enum GoogleMatch {
    SignIn(Uuid),
    /// Links Google to the identity with the same address, then signs in.
    Link(Uuid),
    Create,
    Refused(&'static str),
}

/// Only an address Google is authoritative for may stand for an existing
/// identity, or make a new one the address grants something to (`claims`:
/// it runs the server or has a waiting invitation): for any other, someone
/// else may own the address now.
pub(crate) fn google_match(
    by_sub: Option<Uuid>,
    by_email: Option<(Uuid, Option<&str>)>,
    authoritative: bool,
    claims: bool,
) -> GoogleMatch {
    if let Some(identity) = by_sub {
        return GoogleMatch::SignIn(identity);
    }
    match by_email {
        Some(_) if !authoritative => GoogleMatch::Refused(EMAIL_CODE_FIRST),
        Some((_, Some(_))) => GoogleMatch::Refused(
            "That address is already linked to another Google account. Disconnect it in Settings first.",
        ),
        Some((identity, None)) => GoogleMatch::Link(identity),
        None if claims && !authoritative => GoogleMatch::Refused(EMAIL_CODE_FIRST),
        None => GoogleMatch::Create,
    }
}

/// The identity a Google account signs in to, per [`google_match`]. The
/// inner error is the message the person sees.
pub(crate) async fn google_identity_for(
    conn: &mut PgConnection,
    account: &crate::google_sign_in::Account,
) -> Result<Result<Uuid, String>, ApiError> {
    let by_sub: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM identities WHERE google_sub = $1")
            .bind(&account.sub)
            .fetch_optional(&mut *conn)
            .await?;
    let email = normalize_email(&account.email);
    let by_email: Option<(Uuid, Option<String>)> = sqlx::query_as(
        "SELECT id, google_sub FROM identities WHERE lower(email_address) = lower($1) \
         ORDER BY email_address = $1 DESC LIMIT 1",
    )
    .bind(&email)
    .fetch_optional(&mut *conn)
    .await?;
    // `accounts::set_up` joins the invitations waiting for the address.
    let invited: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM invitations WHERE accepted_at IS NULL AND email_address = $1)",
    )
    .bind(&email)
    .fetch_one(&mut *conn)
    .await?;
    let found = google_match(
        by_sub,
        by_email.as_ref().map(|(id, sub)| (*id, sub.as_deref())),
        account.authoritative,
        auth::operator(&email) || invited,
    );
    match found {
        GoogleMatch::SignIn(identity) | GoogleMatch::Link(identity) => {
            set_google(conn, identity, Some(&account.sub), Some(&email)).await?;
            Ok(Ok(identity))
        }
        GoogleMatch::Refused(EMAIL_CODE_FIRST) if !mail_configured() => {
            Ok(Err(NO_EMAIL_CODES.into()))
        }
        GoogleMatch::Refused(message) => Ok(Err(message.into())),
        GoogleMatch::Create if !valid_email(&email) => Ok(Err(
            "Your Google account's email address does not look right.".into(),
        )),
        GoogleMatch::Create => {
            let linked = Linked {
                google_sub: Some(&account.sub),
                ..Linked::default()
            };
            Ok(Ok(create_identity(conn, &email, linked).await?))
        }
    }
}

/// The providers a new identity starts linked to.
#[derive(Default)]
pub(crate) struct Linked<'a> {
    pub(crate) github_id: Option<&'a str>,
    pub(crate) github_login: Option<&'a str>,
    /// Its `google_email` is the identity's address.
    pub(crate) google_sub: Option<&'a str>,
}

/// Every new identity, whatever the sign-in method, is made here. The
/// caller has checked the address.
pub(crate) async fn create_identity(
    conn: &mut PgConnection,
    email: &str,
    linked: Linked<'_>,
) -> Result<Uuid, ApiError> {
    Ok(sqlx::query_scalar(
        "INSERT INTO identities (email_address, github_id, github_login, google_sub, \
         google_email, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, CASE WHEN $4::varchar IS NULL THEN NULL ELSE $1 END, $5, $5) \
         RETURNING id",
    )
    .bind(email)
    .bind(linked.github_id)
    .bind(linked.github_login)
    .bind(linked.google_sub)
    .bind(time::now())
    .fetch_one(&mut *conn)
    .await?)
}

/// Connects the Google account to a signed-in identity unless it signs in
/// to another one.
pub(crate) async fn link_google(
    conn: &mut PgConnection,
    identity: Uuid,
    account: &crate::google_sign_in::Account,
) -> Result<Result<(), String>, ApiError> {
    let taken: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM identities WHERE google_sub = $1 AND id <> $2)",
    )
    .bind(&account.sub)
    .bind(identity)
    .fetch_one(&mut *conn)
    .await?;
    if taken {
        return Ok(Err(
            "That Google account already signs in to a different Aquamarine account.".into(),
        ));
    }
    let email = normalize_email(&account.email);
    set_google(conn, identity, Some(&account.sub), Some(&email)).await?;
    Ok(Ok(()))
}

/// Links Google, or with `None` unlinks it. `email_address` stays as it is.
pub(crate) async fn set_google(
    conn: &mut PgConnection,
    identity: Uuid,
    sub: Option<&str>,
    email: Option<&str>,
) -> Result<(), ApiError> {
    sqlx::query(
        "UPDATE identities SET google_sub = $2, google_email = $3, updated_at = $4 \
         WHERE id = $1 AND (google_sub IS DISTINCT FROM $2 OR google_email IS DISTINCT FROM $3)",
    )
    .bind(identity)
    .bind(sub)
    .bind(email)
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// The ways an identity can sign in on this server. A linked provider
/// counts only while the server has its credentials.
pub(crate) struct WaysIn {
    pub(crate) passkey: bool,
    pub(crate) email_codes: bool,
    pub(crate) github: bool,
    pub(crate) google: bool,
}

impl WaysIn {
    pub(crate) async fn of(conn: &mut PgConnection, identity: Uuid) -> Result<Self, ApiError> {
        let (passkey, github, google): (bool, bool, bool) = sqlx::query_as(
            "SELECT EXISTS (SELECT 1 FROM passkeys WHERE identity_id = $1), \
             github_id IS NOT NULL, google_sub IS NOT NULL FROM identities WHERE id = $1",
        )
        .bind(identity)
        .fetch_one(&mut *conn)
        .await?;
        Ok(WaysIn {
            passkey,
            email_codes: mail_configured(),
            github: github && Provider::Github.offered(),
            google: google && Provider::Google.offered(),
        })
    }

    /// Whether a way in remains once `provider` is disconnected.
    pub(crate) fn without(&self, provider: Provider) -> bool {
        self.passkey
            || self.email_codes
            || match provider {
                Provider::Github => self.google,
                Provider::Google => self.github,
            }
    }
}

/// The GitHub calls `GithubSignIn` makes, with the credentials from
/// `AQUAMARINE_GITHUB_CLIENT_ID` and `_CLIENT_SECRET`. Errors are the
/// messages Rails answers with.
pub(crate) mod github {
    use std::time::Duration;

    use serde_json::{Map, Value};

    use super::params::present;
    use crate::integrations::truthy;

    pub const NOT_SET_UP: &str = "GitHub sign-in is not set up on this server.";
    const SCOPE: &str = "read:user user:email";
    const DEVICE_GRANT: &str = "urn:ietf:params:oauth:grant-type:device_code";

    /// No `Debug`: it holds the client secret.
    pub struct Credentials {
        client_id: String,
        client_secret: String,
    }

    /// `Aquamarine.provider(:github)`: both values set and not blank.
    pub fn credentials() -> Option<Credentials> {
        let get = |key: &str| std::env::var(key).ok().filter(|v| !super::params::blank(v));
        Some(Credentials {
            client_id: get("AQUAMARINE_GITHUB_CLIENT_ID")?,
            client_secret: get("AQUAMARINE_GITHUB_CLIENT_SECRET")?,
        })
    }

    /// `GithubSignIn.authorize_url`, its query in `to_query`'s sorted order.
    pub fn authorize_url(credentials: &Credentials, state: &str, redirect_uri: &str) -> String {
        let query: String = form_urlencoded::Serializer::new(String::new())
            .append_pair("client_id", &credentials.client_id)
            .append_pair("redirect_uri", redirect_uri)
            .append_pair("scope", SCOPE)
            .append_pair("state", state)
            .finish();
        format!("https://github.com/login/oauth/authorize?{query}")
    }

    /// `GithubSignIn.exchange`: the access token for a callback's code.
    pub async fn exchange(code: String, redirect_uri: String) -> Result<String, String> {
        let credentials = credentials().ok_or(NOT_SET_UP)?;
        let body = post(
            "https://github.com/login/oauth/access_token",
            vec![
                ("client_id", credentials.client_id),
                ("client_secret", credentials.client_secret),
                ("code", code),
                ("redirect_uri", redirect_uri),
            ],
        )
        .await?;
        body.get("access_token")
            .filter(|v| present(v))
            .map(super::params::to_s)
            .ok_or_else(|| failure(&body))
    }

    pub enum DeviceToken {
        Token(String),
        Pending,
        SlowDown,
    }

    pub struct Account {
        pub id: String,
        pub login: Option<String>,
        pub email: String,
    }

    /// Device flow, step one: what the person types in at
    /// github.com/login/device.
    pub async fn device_code() -> Result<Map<String, Value>, String> {
        let credentials = credentials().ok_or(NOT_SET_UP)?;
        let body = post(
            "https://github.com/login/device/code",
            vec![
                ("client_id", credentials.client_id),
                ("scope", SCOPE.into()),
            ],
        )
        .await?;
        if body.get("device_code").is_none_or(Value::is_null) {
            return Err(failure(&body));
        }
        Ok([
            "device_code",
            "user_code",
            "verification_uri",
            "expires_in",
            "interval",
        ]
        .iter()
        .filter_map(|key| body.get(*key).map(|v| (key.to_string(), v.clone())))
        .collect())
    }

    /// Device flow, step two, polled until the person has approved.
    pub async fn device_token(device_code: String) -> Result<DeviceToken, String> {
        let credentials = credentials().ok_or(NOT_SET_UP)?;
        let body = post(
            "https://github.com/login/oauth/access_token",
            vec![
                ("client_id", credentials.client_id),
                ("device_code", device_code),
                ("grant_type", DEVICE_GRANT.into()),
            ],
        )
        .await?;
        if let Some(token) = body.get("access_token").filter(|v| present(v)) {
            return Ok(DeviceToken::Token(super::params::to_s(token)));
        }
        match body.get("error").and_then(Value::as_str) {
            Some("authorization_pending") => Ok(DeviceToken::Pending),
            Some("slow_down") => Ok(DeviceToken::SlowDown),
            _ => Err(failure(&body)),
        }
    }

    /// The GitHub user and its primary verified email address.
    pub async fn account(access_token: String) -> Result<Account, String> {
        let user = get("https://api.github.com/user", access_token.clone()).await?;
        let emails = get("https://api.github.com/user/emails", access_token).await?;
        let email = emails
            .as_array()
            .into_iter()
            .flatten()
            .find(|e| truthy(e.get("primary")) && truthy(e.get("verified")))
            .and_then(|e| e.get("email"))
            .filter(|v| present(v))
            .map(super::params::to_s)
            .ok_or("Your GitHub account needs a verified primary email address.")?;
        Ok(Account {
            id: user.get("id").map(super::params::to_s).unwrap_or_default(),
            login: user
                .get("login")
                .filter(|v| !v.is_null())
                .map(super::params::to_s),
            email,
        })
    }

    fn failure(body: &Map<String, Value>) -> String {
        let field = |key: &str| {
            body.get(key)
                .filter(|v| present(v))
                .map(super::params::to_s)
        };
        let reason = field("error_description")
            .or_else(|| field("error"))
            .unwrap_or_else(|| "no response".into());
        format!("GitHub sign-in failed: {reason}.")
    }

    fn agent() -> ureq::Agent {
        ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_connect(Some(Duration::from_secs(5)))
            .timeout_global(Some(Duration::from_secs(15)))
            .build()
            .into()
    }

    /// A form POST answered with JSON; a body that is not a JSON object
    /// reads as empty.
    async fn post(
        url: &'static str,
        form: Vec<(&'static str, String)>,
    ) -> Result<Map<String, Value>, String> {
        let text = tokio::task::spawn_blocking(move || {
            let mut response = agent()
                .post(url)
                .header("Accept", "application/json")
                .send_form(form.iter().map(|(k, v)| (*k, v.as_str())))?;
            response.body_mut().read_to_string()
        })
        .await
        .map_err(|e| unreachable_github(&e))?
        .map_err(|e| unreachable_github(&e))?;
        match serde_json::from_str(&text) {
            Ok(Value::Object(map)) => Ok(map),
            _ => Ok(Map::new()),
        }
    }

    async fn get(url: &'static str, access_token: String) -> Result<Value, String> {
        let (ok, text) = tokio::task::spawn_blocking(move || {
            let mut response = agent()
                .get(url)
                .header("Accept", "application/vnd.github+json")
                .header("Authorization", &format!("Bearer {access_token}"))
                .call()?;
            let ok = response.status().is_success();
            response.body_mut().read_to_string().map(|text| (ok, text))
        })
        .await
        .map_err(|e| unreachable_github(&e))?
        .map_err(|e| unreachable_github(&e))?;
        if !ok {
            return Err("GitHub did not accept the sign-in.".into());
        }
        Ok(serde_json::from_str(&text).unwrap_or(Value::Null))
    }

    fn unreachable_github(error: &dyn std::fmt::Display) -> String {
        format!("Could not reach GitHub: {error}")
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Map, json};

    use super::*;

    #[test]
    fn email_addresses_follow_uri_mailto() {
        assert!(valid_email("kim@example.com"));
        assert!(valid_email("k.i+m@sub.example-site.org"));
        assert!(!valid_email("kim"));
        assert!(!valid_email("kim@"));
        assert!(!valid_email("kim@-example.com"));
        assert!(!valid_email("kim @example.com"));
        assert_eq!(normalize_email("  Kim@Example.COM \n"), "kim@example.com");
    }

    #[test]
    fn device_names_need_to_be_present() {
        let params = |v: Value| Params(Map::from_iter([("device_name".to_string(), v)]));
        let name = |v: Value| device_name(&params(v)).ok().flatten();
        assert_eq!(name(json!("Phone")), Some("Phone".into()));
        assert_eq!(name(json!("  ")), None);
        assert_eq!(name(json!(7)), Some("7".into()));
        assert!(device_name(&params(json!("Workflow: Tidy"))).is_err());
        assert!(device_name(&params(json!(" web app\u{200b}"))).is_err());
    }

    #[test]
    fn google_links_by_address_only_where_google_is_authoritative() {
        let (kim, lee) = (Uuid::new_v4(), Uuid::new_v4());
        let linked_elsewhere = GoogleMatch::Refused(
            "That address is already linked to another Google account. Disconnect it in Settings first.",
        );
        // (by sub, by email, authoritative, operator or invited) => what happens
        let cases = [
            (
                (Some(kim), Some((lee, None)), false, false),
                GoogleMatch::SignIn(kim),
            ),
            (
                (None, Some((lee, None)), true, false),
                GoogleMatch::Link(lee),
            ),
            (
                (None, Some((lee, None)), false, false),
                GoogleMatch::Refused(EMAIL_CODE_FIRST),
            ),
            (
                (None, Some((lee, Some("2"))), true, false),
                linked_elsewhere,
            ),
            (
                (None, Some((lee, Some("2"))), false, false),
                GoogleMatch::Refused(EMAIL_CODE_FIRST),
            ),
            ((None, None, false, false), GoogleMatch::Create),
            ((None, None, true, true), GoogleMatch::Create),
            (
                (None, None, false, true),
                GoogleMatch::Refused(EMAIL_CODE_FIRST),
            ),
        ];
        for ((sub, email, authoritative, claims), expected) in cases {
            assert_eq!(
                google_match(sub, email, authoritative, claims),
                expected,
                "{sub:?} {email:?} {authoritative} {claims}"
            );
        }
    }

    #[test]
    fn a_provider_disconnects_only_while_another_way_in_remains() {
        let ways = |passkey, email_codes, github, google| WaysIn {
            passkey,
            email_codes,
            github,
            google,
        };
        let only_providers = ways(false, false, true, true);
        assert!(only_providers.without(Provider::Github));
        assert!(only_providers.without(Provider::Google));
        assert!(!ways(false, false, true, false).without(Provider::Github));
        assert!(!ways(false, false, false, true).without(Provider::Google));
        assert!(ways(true, false, false, true).without(Provider::Google));
        assert!(ways(false, true, true, false).without(Provider::Github));
    }
}
