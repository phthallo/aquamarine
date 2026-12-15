//! Browser sign-in (`SessionsController`, `Sessions::MagicLinksController`,
//! `Sessions::GithubsController`, `Sessions::PasskeysController`,
//! `ProfilesController` and the public `AccountsController` pages): the
//! HTML pages and redirects that end in the signed `session_token` cookie.
//! The emailed code is made but not sent: `MagicLinkMailer` is not ported.
use std::time::Duration;

use axum::Json;
use axum::Router;
use axum::extract::{Path, RawQuery, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::accounts;
use super::sessions::{self, github};
use crate::browser::{self, Browser, esc, html, redirect};
use crate::params::{self, Params};
use crate::webauthn::{self, Refusal, RelyingParty};
use crate::{ApiError, AppState, auth, time, zones};

type Answer = Result<Response, ApiError>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/session", post(create).delete(destroy))
        .route("/session/new", get(new))
        .route("/session/magic_link", post(magic_link_create))
        .route("/session/magic_link/new", get(magic_link_new))
        .route("/session/magic_link/{code}", get(magic_link_show))
        .route(
            "/session/github",
            post(github_create).get(github_show).delete(github_destroy),
        )
        .route("/session/github/start", get(github_start))
        .route("/session/github/confirm", post(github_confirm))
        .route("/session/passkey/options", post(passkey_options))
        .route("/session/passkey", post(passkey_create))
        .route("/profile/new", get(profile_new))
        .route("/profile", post(profile_create))
        .route("/accounts", get(accounts_index).post(accounts_create))
        .route("/accounts/new", get(accounts_new))
        // Rails routes by method and path together, so a known path with
        // another method is a 404 too.
        .method_not_allowed_fallback(super::not_found)
}

const SESSIONS: &str = "web/sessions";
const MAGIC_LINKS: &str = "web/sessions/magic_links";
const GITHUBS: &str = "web/sessions/githubs";
const PASSKEYS: &str = "web/sessions/passkeys";
const DID_NOT_VERIFY: &str = "That passkey did not verify.";

/// `rate_limit to: 10, within: 3.minutes`, counted per controller.
fn limited(state: &AppState, browser: &Browser, controller: &'static str) -> Option<Response> {
    state
        .rate_limits
        .exceeded(controller, browser.ip, 10, Duration::from_secs(180))
        .then(|| StatusCode::TOO_MANY_REQUESTS.into_response())
}

/// `require_authentication`: the signed-in identity, or the answer that
/// asks for a sign-in.
fn identity(browser: &mut Browser) -> Result<Uuid, Box<Response>> {
    match &browser.signed_in {
        Some(session) => Ok(session.identity_id),
        None => Err(Box::new(browser.request_authentication())),
    }
}

/// `require_profile`: the identity's user, or the redirect to make one.
async fn user(state: &AppState, identity: Uuid) -> Result<Result<auth::User, Response>, ApiError> {
    let (_, user) = auth::identity_user(&state.pool, identity).await?;
    Ok(user.ok_or_else(|| redirect("/profile/new")))
}

/// What Rails answers when a parameter has a shape the controller calls a
/// missing method on.
fn crash(why: &str) -> ApiError {
    tracing::error!("browser sign-in raised: {why}");
    ApiError::internal()
}

fn local_path(path: &str) -> bool {
    !params::blank(path) && path.starts_with('/') && !path.starts_with("//")
}

fn query(key: &str, value: &str) -> String {
    form_urlencoded::Serializer::new(String::new())
        .append_pair(key, value)
        .finish()
}

/// `SessionsController::WEB_APP_PATH`: a path inside some workspace's web
/// app on this server.
fn web_app_path(path: &str) -> bool {
    static PATTERN: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let pattern = PATTERN.get_or_init(|| {
        regex::Regex::new(r"\A/[A-Za-z0-9_-]+/app(?:/[A-Za-z0-9\-_.!~*'()%/]*)?\z")
            .expect("a valid pattern")
    });
    // No dot segment, encoded or not, that would resolve outside it.
    pattern.is_match(path)
        && path
            .split('/')
            .all(|segment| !matches!(&browser::unescape(segment)[..], b"." | b".."))
}

/// `GET /session/new`. The web app sends its address along when its
/// session ends, so signing in goes back to the same screen. An invitation
/// email links here with `email`, which fills in the address.
async fn new(mut b: Browser, RawQuery(raw): RawQuery) -> Response {
    let raw = raw.unwrap_or_default();
    let param = |name: &str| {
        form_urlencoded::parse(raw.as_bytes())
            .filter(|(key, _)| key == name)
            .last()
            .map(|(_, value)| value.into_owned())
    };
    let return_to = param("return_to");
    let invited = param("email").filter(|e| e.contains('@') && e.chars().count() <= 254);
    let invited = invited
        .map(|e| format!(r#" value="{}""#, esc(&e)))
        .unwrap_or_default();
    if let Some(path) = return_to.filter(|p| web_app_path(p)) {
        b.set("return_to", path);
    }
    let r = async {
        // A restricted session gets the form: the web app turns it away, so
        // sending it back would loop between the two.
        if b.signed_in.as_ref().is_some_and(auth::Session::unrestricted) {
            return Ok(redirect(&b.after_sign_in_path()));
        }
        let github = github::credentials().is_some();
        let email = sessions::mail_configured();
        // Email comes first because it is the only way a new visitor has:
        // the same form makes an account. One filled button: the first way
        // the server offers.
        let mut body = String::from(
            "<h1>Sign in or create an account</h1>\n<div class=\"stack\" style=\"margin-top:16px\">\n",
        );
        if email {
            body.push_str(&format!(
                r#"<form class="stack tight" action="/session" accept-charset="UTF-8" method="post">{}
      <div class="field">
        <label for="email_address">Email</label>
        <input required="required" autocomplete="username webauthn" autofocus="autofocus" type="email" name="email_address" id="email_address" aria-describedby="email_hint"{invited} />
        <p class="hint" id="email_hint">A new address gets a new account.</p>
      </div>
      <button name="button" type="submit" class="btn-primary">Email me a code</button>
</form>
<p class="hint" style="text-align:center">or</p>
"#,
                b.csrf_field()
            ));
        }
        if github {
            body.push_str(&format!(
                r#"<form class="stack tight" method="post" action="/session/github"><button class="{}" type="submit">Sign in with GitHub</button>{}</form>"#,
                if email { "btn" } else { "btn-primary" },
                b.csrf_field()
            ));
        }
        body.push_str(&format!(
            r#"<div class="stack tight" data-passkey data-passkey-options-url="/session/passkey/options" data-passkey-submit-url="/session/passkey">
    <button class="{}">Use a passkey</button>
    <p class="hint" data-passkey-status aria-live="polite"></p>
  </div>
"#,
            if email || github { "btn" } else { "btn-primary" }
        ));
        if !email && !github {
            body.push_str(r#"<p class="muted">New accounts need GitHub or outgoing email set up on this server. See <code>.env.example</code>.</p>"#);
        }
        body.push_str("\n</div>");
        Ok(html(b.page("Sign in", None, &body)))
    }
    .await;
    b.finish(r)
}

/// `POST /session`: emails a code to any address; a new address becomes a
/// new identity, so sign-up and sign-in are the same screen.
async fn create(
    mut b: Browser,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    let r = async {
        let params = params?;
        if let Some(refused) = b.csrf_refusal(Some(&params)) {
            return Ok(refused);
        }
        if let Some(refused) = limited(&state, &b, SESSIONS) {
            return Ok(refused);
        }
        if !sessions::mail_configured() {
            b.flash("alert", sessions::MAIL_NOT_SET_UP);
            return Ok(redirect("/session/new"));
        }
        let mut tx = state.pool.begin().await?;
        let typed = params.text("email_address");
        let email = match sessions::send_magic_link(&mut tx, &typed).await? {
            sessions::Sent::Mailed { email, pending } => {
                b.set(PENDING, pending);
                email
            }
            sessions::Sent::Invalid => {
                b.flash("alert", sessions::EMAIL_INVALID);
                return Ok(redirect("/session/new"));
            }
            // A code sent earlier still works with the token this browser
            // kept for it, so the code form stays open. A browser without
            // that token is told to use the emailed link instead.
            sessions::Sent::Limited(message) => {
                let email = sessions::normalize_email(&typed);
                let pending = b.get(PENDING).unwrap_or_default().to_string();
                match sessions::live_code(&mut tx, &email, &pending).await? {
                    Some(code) if !code.held => {
                        b.flash("alert", &sessions::code_elsewhere(&code));
                    }
                    _ => b.flash("alert", message),
                }
                email
            }
        };
        tx.commit().await?;
        Ok(redirect(&format!(
            "/session/magic_link/new?{}",
            query("email", &email)
        )))
    }
    .await;
    b.finish(r)
}

/// `DELETE /session`.
async fn destroy(
    mut b: Browser,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    let r = async {
        let params = params?;
        if let Some(refused) = b.csrf_refusal(Some(&params)) {
            return Ok(refused);
        }
        if let Err(asked) = identity(&mut b) {
            return Ok(*asked);
        }
        b.terminate(&state.pool).await?;
        Ok(redirect("/session/new"))
    }
    .await;
    b.finish(r)
}

/// `GET /session/magic_link/new`.
async fn magic_link_new(mut b: Browser, params: Result<Params, ApiError>) -> Response {
    let r = async { Ok(code_form(&mut b, &params?.text("email"), "", "")) }.await;
    b.finish(r)
}

/// The browser session key that keeps the token `POST /session` got with
/// the code it asked for.
const PENDING: &str = "sign_in_pending";

/// `GET /session/magic_link/{code}`, the link in the email. It fills in the
/// form instead of signing in, so a mail scanner opening the link does not
/// use up the code and a link from someone else cannot sign this browser
/// into their account. The link's `proof` goes into the form, so it works
/// in a browser that did not ask for the code.
async fn magic_link_show(
    mut b: Browser,
    Path(code): Path<String>,
    params: Result<Params, ApiError>,
) -> Response {
    let r = async {
        let params = params?;
        Ok(code_form(
            &mut b,
            &params.text("email"),
            &code,
            &params.text("proof"),
        ))
    }
    .await;
    b.finish(r)
}

/// sessions/magic_links/new.html.erb.
fn code_form(b: &mut Browser, email: &str, code: &str, proof: &str) -> Response {
    let body = format!(
        r#"<h1>Check your email</h1>
<p class="muted" style="margin-top:4px">The code sent to {email} works for 15 minutes.</p>
<form class="stack tight" style="margin-top:16px" action="/session/magic_link" accept-charset="UTF-8" method="post">{csrf}
  <input value="{email}" autocomplete="off" type="hidden" name="email" id="email" />{proof}
  <div class="field">
    <label for="code">Code</label>
    <input{value} required="required" autofocus="autofocus" autocomplete="one-time-code" inputmode="text" pattern="[A-Za-z0-9]{{8}}" style="font-family:var(--font-mono);font-size:20px;letter-spacing:0.2em;text-transform:uppercase" type="text" name="code" id="code" />
  </div>
  <button name="button" type="submit" class="btn-primary">Sign in</button>
</form>{resend}
<p style="margin-top:16px"><a href="/session/new">Use a different email</a></p>"#,
        resend = if email.is_empty() {
            String::new()
        } else {
            format!(
                r#"
<form style="margin-top:8px" action="/session" accept-charset="UTF-8" method="post">{}
  <input value="{}" autocomplete="off" type="hidden" name="email_address" />
  <button type="submit" class="btn-quiet">Send a new code</button>
</form>"#,
                b.csrf_field(),
                esc(email)
            )
        },
        email = esc(email),
        value = if code.is_empty() {
            String::new()
        } else {
            format!(r#" value="{}""#, esc(code))
        },
        proof = if proof.is_empty() {
            String::new()
        } else {
            format!(
                r#"
  <input value="{}" autocomplete="off" type="hidden" name="proof" id="proof" />"#,
                esc(proof)
            )
        },
        csrf = b.csrf_field(),
    );
    html(b.page("Enter the code", None, &body))
}

/// `POST /session/magic_link` with a typed code.
async fn magic_link_create(
    mut b: Browser,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    let r = async {
        let params = params?;
        if let Some(refused) = b.csrf_refusal(Some(&params)) {
            return Ok(refused);
        }
        if let Some(refused) = limited(&state, &b, MAGIC_LINKS) {
            return Ok(refused);
        }
        redeem(&mut b, &state, &params).await
    }
    .await;
    b.finish(r)
}

/// `MagicLinksController#create`.
async fn redeem(b: &mut Browser, state: &AppState, params: &Params) -> Answer {
    let mut tx = state.pool.begin().await?;
    let (code, email) = (params.text("code"), params.text("email"));
    let proof = params.text("proof");
    let pending = if proof.is_empty() {
        b.get(PENDING).unwrap_or_default().to_string()
    } else {
        proof
    };
    let refusal = match sessions::redeem_magic_link(&mut tx, &code, &email, &pending)
        .await?
        .identity()
    {
        Ok(identity) => {
            b.start_session(&mut tx, identity).await?;
            tx.commit().await?;
            return Ok(redirect(&b.after_sign_in_path()));
        }
        Err(message) => message,
    };
    // Keeps the wrong guess counted.
    tx.commit().await?;
    b.flash("alert", refusal);
    let back = match params.scalar("email").filter(|v| !v.is_null()) {
        Some(email) => format!(
            "/session/magic_link/new?{}",
            query("email", &params::to_s(email))
        ),
        None => "/session/magic_link/new".into(),
    };
    Ok(redirect(&back))
}

/// `POST /session/github`: off to GitHub.
async fn github_create(
    mut b: Browser,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    let r = async {
        let params = params?;
        if let Some(refused) = b.csrf_refusal(Some(&params)) {
            return Ok(refused);
        }
        if let Some(refused) = limited(&state, &b, GITHUBS) {
            return Ok(refused);
        }
        let Some(credentials) = github::credentials() else {
            b.flash("alert", github::NOT_SET_UP);
            return Ok(redirect("/session/new"));
        };
        let return_to = params.scalar("return_to").map(params::to_s);
        if let Some(path) = return_to.filter(|p| local_path(p)) {
            b.set("return_to", path);
        }
        Ok(send_to_github(&mut b, &credentials))
    }
    .await;
    b.finish(r)
}

/// `GET /session/github/start?code=`: what a native client opens in the
/// browser; the callback then completes that client's pending sign-in.
async fn github_start(
    mut b: Browser,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    let r = async {
        let params = params?;
        if let Some(refused) = limited(&state, &b, GITHUBS) {
            return Ok(refused);
        }
        let code = params.text("code");
        if find_pending(&state, &code).await?.is_none() {
            b.flash("alert", PENDING_EXPIRED);
            return Ok(redirect("/session/new"));
        }
        let Some(credentials) = github::credentials() else {
            b.flash("alert", github::NOT_SET_UP);
            return Ok(redirect("/session/new"));
        };
        b.set("github_pending", code);
        Ok(send_to_github(&mut b, &credentials))
    }
    .await;
    b.finish(r)
}

fn send_to_github(b: &mut Browser, credentials: &github::Credentials) -> Response {
    let state = auth::random_hex(16);
    let url = github::authorize_url(credentials, &state, &callback_url(b));
    b.set("github_state", state);
    redirect(&url)
}

/// `session_github_url`.
fn callback_url(b: &Browser) -> String {
    format!("{}/session/github", b.base_url())
}

/// `PendingSignIn.find_active`: the id and device name.
async fn find_pending(
    state: &AppState,
    code: &str,
) -> Result<Option<(Uuid, Option<String>)>, ApiError> {
    if params::blank(code) {
        return Ok(None);
    }
    Ok(sqlx::query_as(
        "SELECT id, device_name FROM pending_sign_ins WHERE code = $1 AND expires_at > $2",
    )
    .bind(code)
    .bind(time::now())
    .fetch_optional(&state.pool)
    .await?)
}

/// `GET /session/github`, the callback GitHub sends the browser back to.
async fn github_show(
    mut b: Browser,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    let r = async {
        let params = params?;
        if let Some(refused) = limited(&state, &b, GITHUBS) {
            return Ok(refused);
        }
        let sent_state = b.take("github_state").unwrap_or_default();
        let pending = match b.take("github_pending") {
            Some(code) => find_pending(&state, &code).await?,
            None => None,
        };
        match github_callback(&mut b, &state, &params, &sent_state, pending.as_ref()).await? {
            Ok(response) => Ok(response),
            Err(message) => {
                if let Some((pending, _)) = pending {
                    sqlx::query(
                        "UPDATE pending_sign_ins SET error = $2, updated_at = $3 WHERE id = $1",
                    )
                    .bind(pending)
                    .bind(&message)
                    .bind(time::now())
                    .execute(&state.pool)
                    .await?;
                    let page = handoff(&mut b, Some(&message));
                    return Ok((StatusCode::UNPROCESSABLE_ENTITY, html(page)).into_response());
                }
                let back = if b
                    .signed_in
                    .as_ref()
                    .is_some_and(auth::Session::unrestricted)
                {
                    b.after_sign_in_path()
                } else {
                    "/session/new".into()
                };
                b.flash("alert", &message);
                Ok(redirect(&back))
            }
        }
    }
    .await;
    b.finish(r)
}

/// The callback up to its `rescue GithubSignIn::Error`, whose message is
/// the inner error.
async fn github_callback(
    b: &mut Browser,
    state: &AppState,
    params: &Params,
    sent_state: &str,
    pending: Option<&(Uuid, Option<String>)>,
) -> Result<Result<Response, String>, ApiError> {
    let matched = params.present("code")
        && !params::blank(sent_state)
        && auth::constant_time_eq(sent_state.as_bytes(), params.text("state").as_bytes());
    if !matched {
        return Ok(Err("GitHub sign-in did not complete. Try again.".into()));
    }
    let token = match github::exchange(params.text("code"), callback_url(b)).await {
        Ok(token) => token,
        Err(message) => return Ok(Err(message)),
    };
    let account = match github::account(token).await {
        Ok(account) => account,
        Err(message) => return Ok(Err(message)),
    };
    let mut tx = state.pool.begin().await?;
    if let Some((pending, _)) = pending {
        let identity = match sessions::identity_for(&mut tx, &account).await? {
            Ok(identity) => identity,
            Err(message) => return Ok(Err(message)),
        };
        tx.commit().await?;
        // Anyone can start a pending sign-in and send its link to someone
        // else, so the person approves the named device before it gets a
        // token.
        let Some(page) = confirm_page(b, state, *pending).await? else {
            return Ok(Err(PENDING_EXPIRED.into()));
        };
        b.set("github_confirm_pending", pending.to_string());
        b.set("github_confirm_identity", identity.to_string());
        return Ok(Ok(html(page)));
    }
    // A restricted session signs in afresh, as /session/new offers it.
    if let Some(session) = b.signed_in.as_ref().filter(|s| s.unrestricted()) {
        let identity = session.identity_id;
        if let Err(message) = sessions::link_github(&mut tx, identity, &account).await? {
            return Ok(Err(message));
        }
        tx.commit().await?;
        let back = b.after_sign_in_path();
        b.flash("notice", "GitHub connected.");
        return Ok(Ok(redirect(&back)));
    }
    let identity = match sessions::identity_for(&mut tx, &account).await? {
        Ok(identity) => identity,
        Err(message) => return Ok(Err(message)),
    };
    b.start_session(&mut tx, identity).await?;
    tx.commit().await?;
    Ok(Ok(redirect(&b.after_sign_in_path())))
}

/// sessions/githubs/confirm.html.erb, for a pending sign-in nobody has
/// approved yet.
async fn confirm_page(
    b: &mut Browser,
    state: &AppState,
    pending: Uuid,
) -> Result<Option<String>, ApiError> {
    let row: Option<(Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT device_name, ip_address FROM pending_sign_ins \
         WHERE id = $1 AND expires_at > $2 AND identity_id IS NULL",
    )
    .bind(pending)
    .bind(time::now())
    .fetch_optional(&state.pool)
    .await?;
    let Some((device, ip)) = row else {
        return Ok(None);
    };
    let device = device.filter(|d| !params::blank(d));
    let from = ip
        .filter(|ip| !params::blank(ip))
        .map(|ip| format!(" from {}", esc(&ip)))
        .unwrap_or_default();
    let button = |label: &str, class: &str, approve: bool, csrf: &str| {
        format!(
            r#"<form method="post" action="/session/github/confirm">{}<button class="{class}" type="submit">{label}</button>{csrf}</form>"#,
            if approve {
                r#"<input type="hidden" name="approve" value="1">"#
            } else {
                ""
            }
        )
    };
    let csrf = b.csrf_field();
    let body = format!(
        r#"<h1>Sign in {}?</h1>
<p class="muted">A device asked to sign in to Aquamarine as you{from}. Only continue if you started this sign-in yourself.</p>
<div class="stack tight" style="margin-top:16px">
{}
{}
</div>"#,
        device.as_deref().map_or_else(|| "a device".into(), esc),
        button("Sign in this device", "btn-primary", true, &csrf),
        button("Cancel", "btn", false, &csrf),
    );
    Ok(Some(b.page("Sign in", None, &body)))
}

const PENDING_EXPIRED: &str = "That sign-in has expired. Start again from the app.";

/// `POST /session/github/confirm`: approves or cancels the device sign-in
/// the callback showed.
async fn github_confirm(
    mut b: Browser,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    let r = async {
        let params = params?;
        if let Some(refused) = b.csrf_refusal(Some(&params)) {
            return Ok(refused);
        }
        if let Some(refused) = limited(&state, &b, GITHUBS) {
            return Ok(refused);
        }
        let parse = |value: Option<String>| value.and_then(|v| Uuid::parse_str(&v).ok());
        let pending = parse(b.take("github_confirm_pending"));
        let identity = parse(b.take("github_confirm_identity"));
        let mut tx = state.pool.begin().await?;
        let found: Option<Uuid> = match (pending, identity) {
            (Some(pending), Some(identity)) => {
                sqlx::query_scalar(
                    "SELECT p.id FROM pending_sign_ins p JOIN identities i ON i.id = $2 \
                     WHERE p.id = $1 AND p.expires_at > $3 AND p.identity_id IS NULL FOR UPDATE OF p",
                )
                .bind(pending)
                .bind(identity)
                .bind(time::now())
                .fetch_optional(&mut *tx)
                .await?
            }
            _ => None,
        };
        let (Some(pending), Some(identity)) = (found, identity) else {
            b.flash("alert", PENDING_EXPIRED);
            return Ok(redirect("/session/new"));
        };
        if params.text("approve") == "1" {
            complete_pending(&mut tx, pending, identity).await?;
            tx.commit().await?;
            return Ok(html(handoff(&mut b, None)));
        }
        let cancelled = "The sign-in was cancelled in the browser.";
        sqlx::query("UPDATE pending_sign_ins SET error = $2, updated_at = $3 WHERE id = $1")
            .bind(pending)
            .bind(cancelled)
            .bind(time::now())
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(html(handoff(&mut b, Some(cancelled))))
    }
    .await;
    b.finish(r)
}

/// `PendingSignIn#complete!`: the identity the polling client gets a
/// device session for.
async fn complete_pending(
    conn: &mut PgConnection,
    pending: Uuid,
    identity: Uuid,
) -> Result<(), ApiError> {
    sqlx::query("UPDATE pending_sign_ins SET identity_id = $2, updated_at = $3 WHERE id = $1")
        .bind(pending)
        .bind(identity)
        .bind(time::now())
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// sessions/githubs/handoff.html.erb.
fn handoff(b: &mut Browser, error: Option<&str>) -> String {
    let body = match error.filter(|e| !params::blank(e)) {
        Some(error) => format!(
            r#"<h1>Sign-in failed</h1>
<p class="flash alert">{}</p>
<p class="muted">Go back to Aquamarine and try again. You can close this tab.</p>"#,
            esc(error)
        ),
        None => "<h1>You're signed in</h1>\n<p class=\"muted\">Go back to Aquamarine; it picks the sign-in up on its own. You can close this tab.</p>".into(),
    };
    b.page("Sign in", None, &body)
}

/// `DELETE /session/github`: disconnects GitHub. Email codes are always
/// set up here, so another way in always remains.
async fn github_destroy(
    mut b: Browser,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    let r = async {
        let params = params?;
        if let Some(refused) = b.csrf_refusal(Some(&params)) {
            return Ok(refused);
        }
        let identity = match identity(&mut b) {
            Ok(identity) => identity,
            Err(asked) => return Ok(*asked),
        };
        if let Some(refused) = limited(&state, &b, GITHUBS) {
            return Ok(refused);
        }
        let back = params
            .scalar("return_to")
            .map(params::to_s)
            .filter(|p| local_path(p))
            .unwrap_or_else(|| "/accounts".into());
        let mut conn = state.pool.acquire().await?;
        sessions::set_github(&mut conn, identity, None, None).await?;
        b.flash("notice", "GitHub disconnected.");
        Ok(redirect(&back))
    }
    .await;
    b.finish(r)
}

/// `POST /session/passkey/options`: the challenge waits in the session.
async fn passkey_options(mut b: Browser, params: Result<Params, ApiError>) -> Response {
    let r = async {
        let params = params?;
        if let Some(refused) = b.csrf_refusal(Some(&params)) {
            return Ok(refused);
        }
        let challenge = webauthn::new_challenge().map_err(|_| crash("no system randomness"))?;
        b.set("webauthn_challenge", challenge.clone());
        Ok(Json(json!({
            "challenge": challenge,
            "timeout": webauthn::TIMEOUT_MS,
            "extensions": {},
            "allowCredentials": [],
            "userVerification": "required",
            "rpId": RelyingParty::current().id,
        }))
        .into_response())
    }
    .await;
    b.finish(r)
}

/// `POST /session/passkey`: `Passkey.authenticate`, then a browser session.
async fn passkey_create(
    mut b: Browser,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    let r = async {
        let params = params?;
        if let Some(refused) = b.csrf_refusal(Some(&params)) {
            return Ok(refused);
        }
        if let Some(refused) = limited(&state, &b, PASSKEYS) {
            return Ok(refused);
        }
        let credential = params.require("credential")?;
        if !credential.is_object() {
            return Err(crash("a passkey credential is not an object"));
        }
        let challenge = b.take("webauthn_challenge").unwrap_or_default();
        let refused = || {
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({ "error": DID_NOT_VERIFY })),
            )
                .into_response()
        };
        let mut tx = state.pool.begin().await?;
        let Some((id, identity, public_key, stored_count)) =
            sqlx::query_as::<_, (Uuid, Uuid, String, i64)>(
                "SELECT id, identity_id, public_key, sign_count FROM passkeys \
                     WHERE external_id = $1",
            )
            .bind(
                credential
                    .get("id")
                    .filter(|v| !v.is_null())
                    .map(params::to_s),
            )
            .fetch_optional(&mut *tx)
            .await?
        else {
            return Ok(refused());
        };
        let sign_count = match webauthn::authenticate(
            &RelyingParty::current(),
            credential,
            &challenge,
            &public_key,
            stored_count,
        ) {
            Ok(count) => count,
            Err(Refusal::Error(_)) => return Ok(refused()),
            Err(Refusal::Crash(why)) => return Err(crash(why)),
        };
        sqlx::query(
            "UPDATE passkeys SET sign_count = $2, updated_at = $3 \
             WHERE id = $1 AND sign_count IS DISTINCT FROM $2",
        )
        .bind(id)
        .bind(sign_count)
        .bind(time::now())
        .execute(&mut *tx)
        .await?;
        b.start_session(&mut tx, identity).await?;
        tx.commit().await?;
        Ok(Json(json!({ "redirect": b.after_sign_in_path() })).into_response())
    }
    .await;
    b.finish(r)
}

/// profiles/new.html.erb.
fn profile_page(b: &mut Browser, name: &str, timezone: &str, errors: &[String]) -> String {
    let errors = if errors.is_empty() {
        String::new()
    } else {
        format!(
            r#"<p class="flash alert">{}</p>"#,
            esc(&params::sentence(errors))
        )
    };
    let options: String = zones::options()
        .iter()
        .map(|(label, iana)| {
            let selected = if *iana == timezone {
                r#" selected="selected""#
            } else {
                ""
            };
            format!(
                r#"<option{selected} value="{}">{}</option>"#,
                esc(iana),
                esc(label)
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    let body = format!(
        r#"<h1>Your name</h1>
<form class="stack tight" style="margin-top:16px" action="/profile" accept-charset="UTF-8" method="post">{csrf}
  {errors}
  <div class="field">
    <label for="user_name">Name</label>
    <input required="required" autofocus="autofocus" autocomplete="name" maxlength="80" type="text" value="{name}" name="user[name]" id="user_name" />
  </div>
  <div class="field">
    <label for="user_timezone">Timezone</label>
    <select data-timezone="true" name="user[timezone]" id="user_timezone">{options}</select>
  </div>
  <button name="button" type="submit" class="btn-primary">Continue</button>
</form>"#,
        csrf = b.csrf_field(),
        name = esc(name),
    );
    b.page("Your name", None, &body)
}

/// `GET /profile/new`: the first sign-in asks for a name and timezone.
async fn profile_new(
    mut b: Browser,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    let r = async {
        let params = params?;
        let identity = match identity(&mut b) {
            Ok(identity) => identity,
            Err(asked) => return Ok(*asked),
        };
        if user(&state, identity).await?.is_ok() {
            return Ok(redirect("/accounts"));
        }
        let tz = params.text("tz");
        let timezone = if !params::blank(&tz) && zones::known(&tz) {
            tz.as_str()
        } else {
            // public.js swaps this for the browser's zone; it must be an
            // option's value or the select falls back to its first option.
            "Etc/UTC"
        };
        Ok(html(profile_page(&mut b, "", timezone, &[])))
    }
    .await;
    b.finish(r)
}

/// `POST /profile`: `User.set_up!`, then the personal workspace.
async fn profile_create(
    mut b: Browser,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    let r = async {
        let params = params?;
        if let Some(refused) = b.csrf_refusal(Some(&params)) {
            return Ok(refused);
        }
        let identity = match identity(&mut b) {
            Ok(identity) => identity,
            Err(asked) => return Ok(*asked),
        };
        let (email, user) = auth::identity_user(&state.pool, identity).await?;
        if user.is_some() {
            return Ok(redirect("/accounts"));
        }
        let Value::Object(fields) = params.require("user")? else {
            return Err(crash("user is not a hash"));
        };
        let field = |key: &str| {
            fields
                .get(key)
                .filter(|v| !matches!(v, Value::Array(_) | Value::Object(_)))
                .map(params::to_s)
                .unwrap_or_default()
        };
        let (name, timezone) = (field("name"), field("timezone"));
        let mut tx = state.pool.begin().await?;
        let user = match accounts::set_up(&mut tx, identity, &email, &name, &timezone, "").await? {
            Ok(user) => user,
            Err(errors) => {
                drop(tx);
                let page = profile_page(&mut b, &name, &timezone, &errors);
                return Ok((StatusCode::UNPROCESSABLE_ENTITY, html(page)).into_response());
            }
        };
        // The oldest, as `POST /profile` lists them: a workspace the person
        // was invited to comes before the one just made for them.
        let first: Uuid = sqlx::query_scalar(
            "SELECT a.id FROM accounts a JOIN memberships m ON m.account_id = a.id \
             WHERE m.user_id = $1 ORDER BY a.created_at, a.id LIMIT 1",
        )
        .bind(user)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(redirect(&format!("/{first}/app")))
    }
    .await;
    b.finish(r)
}

/// `GET /accounts`: one workspace opens; more are listed.
async fn accounts_index(mut b: Browser, State(state): State<AppState>) -> Response {
    let r = async {
        let identity = match identity(&mut b) {
            Ok(identity) => identity,
            Err(asked) => return Ok(*asked),
        };
        let user = match user(&state, identity).await? {
            Ok(user) => user,
            Err(redirected) => return Ok(redirected),
        };
        let mut conn = state.pool.acquire().await?;
        let accounts = sessions::accounts_of(&mut conn, &user.id.to_string()).await?;
        if let [account] = accounts.as_slice() {
            return Ok(redirect(&format!("/{}/start", account.id)));
        }
        let items: String = accounts
            .iter()
            .map(|account| {
                format!(
                    r#"<li><a class="btn" style="width:100%;justify-content:flex-start" href="/{}/start">{}</a></li>"#,
                    esc(&account.id),
                    esc(&account.name)
                )
            })
            .collect::<Vec<_>>()
            .join("\n");
        let body = format!(
            r#"<h1>Workspaces</h1>
<ul class="stack tight" style="margin-top:16px">
{items}
</ul>
<p style="margin-top:16px"><a href="/accounts/new">New workspace</a></p>"#
        );
        Ok(html(b.page("Workspaces", None, &body)))
    }
    .await;
    b.finish(r)
}

/// accounts/new.html.erb.
fn account_page(b: &mut Browser, name: Option<&str>, errors: &[String]) -> String {
    let errors = if errors.is_empty() {
        String::new()
    } else {
        format!(
            r#"<p class="flash alert">{}</p>"#,
            esc(&params::sentence(errors))
        )
    };
    let value = name
        .map(|name| format!(r#" value="{}""#, esc(name)))
        .unwrap_or_default();
    let body = format!(
        r#"<h1>New workspace</h1>
<form class="stack tight" style="margin-top:16px" action="/accounts" accept-charset="UTF-8" method="post">{csrf}
  {errors}
  <div class="field">
    <label for="account_name">Name</label>
    <input required="required" autofocus="autofocus" maxlength="100" type="text"{value} name="account[name]" id="account_name" />
  </div>
  <div class="form-actions">
    <button name="button" type="submit" class="btn-primary">Create</button>
    <a class="btn-quiet" href="/accounts">Back</a>
  </div>
</form>"#,
        csrf = b.csrf_field(),
    );
    b.page("New workspace", None, &body)
}

/// `GET /accounts/new`.
async fn accounts_new(mut b: Browser, State(state): State<AppState>) -> Response {
    let r = async {
        let identity = match identity(&mut b) {
            Ok(identity) => identity,
            Err(asked) => return Ok(*asked),
        };
        if let Err(redirected) = user(&state, identity).await? {
            return Ok(redirected);
        }
        Ok(html(account_page(&mut b, None, &[])))
    }
    .await;
    b.finish(r)
}

/// `POST /accounts`: a workspace in the user's timezone, owned by them.
async fn accounts_create(
    mut b: Browser,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    let r = async {
        let params = params?;
        if let Some(refused) = b.csrf_refusal(Some(&params)) {
            return Ok(refused);
        }
        let identity = match identity(&mut b) {
            Ok(identity) => identity,
            Err(asked) => return Ok(*asked),
        };
        let user = match user(&state, identity).await? {
            Ok(user) => user,
            Err(redirected) => return Ok(redirected),
        };
        let name = match params.get("account") {
            None | Some(Value::Null) => None,
            Some(Value::Object(fields)) => fields.get("name").and_then(params::string),
            Some(_) => return Err(crash("account does not respond to dig")),
        };
        let mut tx = state.pool.begin().await?;
        let timezone: String = sqlx::query_scalar("SELECT timezone FROM users WHERE id = $1")
            .bind(user.id)
            .fetch_one(&mut *tx)
            .await?;
        let created = accounts::create_account(
            &mut tx,
            name.as_deref().unwrap_or_default(),
            &timezone,
            user.id,
        )
        .await?;
        match created {
            Ok(account) => {
                tx.commit().await?;
                Ok(redirect(&format!("/{}/app", account.id)))
            }
            Err(errors) => {
                drop(tx);
                let page = account_page(&mut b, name.as_deref(), &errors);
                Ok((StatusCode::UNPROCESSABLE_ENTITY, html(page)).into_response())
            }
        }
    }
    .await;
    b.finish(r)
}
