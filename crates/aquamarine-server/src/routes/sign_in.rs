//! Browser sign-in (`SessionsController`, `Sessions::MagicLinksController`,
//! `Sessions::GithubsController`, `Sessions::PasskeysController`,
//! `ProfilesController` and the public `AccountsController` pages, and
//! Google sign-in, which follows GitHub's): the HTML pages and redirects
//! that end in the signed `session_token` cookie.
//! The emailed code is made but not sent: `MagicLinkMailer` is not ported.
use axum::Json;
use axum::Router;
use axum::extract::{Path, RawQuery, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::home::{NoticeKind, notice};
use super::sessions::{self, Provider, github};
use super::{accounts, workspace_picker};
use crate::browser::{self, Browser, esc, html, redirect};
use crate::params::{self, Params};
use crate::webauthn::{self, Refusal, RelyingParty};
use crate::{
    ApiError, AppState, auth, google_sign_in as google, public_form, signups, time, zones,
};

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
        .route(
            "/session/google",
            post(google_create).get(google_show).delete(google_destroy),
        )
        .route("/session/google/start", get(google_start))
        .route("/session/google/confirm", post(google_confirm))
        .route("/session/passkey/options", post(passkey_options))
        .route("/session/passkey", post(passkey_create))
        .route("/session/sign_out", post(destroy))
        .route("/session/request", get(request_new).post(request_create))
        .route("/profile/new", get(profile_new))
        .route("/profile", post(profile_create))
        .route("/profile/request", post(profile_request))
        .route(
            "/accounts",
            get(workspace_picker::index).post(accounts_create),
        )
        .route("/accounts/new", get(accounts_new))
        .route(
            "/accounts/invitations/{id}/accept",
            post(workspace_picker::accept),
        )
        .route(
            "/accounts/invitations/{id}/decline",
            post(workspace_picker::decline),
        )
        // Rails routes by method and path together, so a known path with
        // another method is a 404 too.
        .method_not_allowed_fallback(super::not_found)
}

const SESSIONS: &str = "web/sessions";
const MAGIC_LINKS: &str = "web/sessions/magic_links";
const GITHUBS: &str = "web/sessions/githubs";
const GOOGLES: &str = "web/sessions/googles";
const PASSKEYS: &str = "web/sessions/passkeys";
const ACCESS_REQUESTS: &str = "web/access_requests";
const DID_NOT_VERIFY: &str = "That passkey did not verify.";

/// `rate_limit to: 10, within: 3.minutes`, counted per controller.
fn limited(state: &AppState, browser: &Browser, controller: &'static str) -> Option<Response> {
    public_form::limited(state, controller, browser.ip)
}

/// `require_authentication`: the signed-in identity, or the answer that
/// asks for a sign-in.
pub(super) fn identity(browser: &mut Browser) -> Result<Uuid, Box<Response>> {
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
async fn new(mut b: Browser, State(state): State<AppState>, RawQuery(raw): RawQuery) -> Response {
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
        if b.signed_in
            .as_ref()
            .is_some_and(auth::Session::unrestricted)
        {
            return Ok(redirect(&b.after_sign_in_path()));
        }
        let ways = Offered {
            google: google::credentials().is_some(),
            github: github::credentials().is_some(),
            email: sessions::mail_configured(),
            open: signups::open(&mut *state.pool.acquire().await?).await?,
        };
        let body = sign_in_body(ways, &b.csrf_field(), &invited);
        Ok(html(b.page("Sign in", None, &body)))
    }
    .await;
    b.finish(r)
}

/// The ways in this server offers on its sign-in page, and whether a new
/// address can make an account (`open`) or must request access.
#[derive(Clone, Copy)]
struct Offered {
    google: bool,
    github: bool,
    email: bool,
    open: bool,
}

/// Google's standard colour G, unchanged as its branding guidelines require.
/// The same paths are in `GoogleG` (clients/app/src/ui/brand-marks.tsx).
const GOOGLE_G: &str = r##"<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>"##;

/// GitHub's mark in black or white only, as GitHub's logo guidelines allow;
/// `.gh-mark` in clients/app/src/styles/brand-buttons.css picks which. The same path is in
/// `GithubMark` (clients/app/src/ui/brand-marks.tsx).
const GITHUB_MARK: &str = r#"<svg class="gh-mark" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"{style}><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>"#;

/// The line between two ways in.
const OR: &str = "<p class=\"hint or-row\">or</p>\n";

/// The sign-in page's body: only the ways this server offers. Google's
/// button keeps Google's own colours, so when Google is offered it leads by
/// coming first and no other button is filled. Otherwise the first way
/// offered has the one filled button: email, because the same form makes an
/// account, then GitHub, then a passkey.
fn sign_in_body(ways: Offered, csrf: &str, invited: &str) -> String {
    let filled = |first: bool| {
        if first && !ways.google {
            "btn-primary"
        } else {
            "btn"
        }
    };
    let mut body = format!(
        "<h1>{}</h1>\n<div class=\"stack\" style=\"margin-top:16px\">\n",
        if ways.open {
            r#"Sign in or <span class="mark">create an account</span>"#
        } else {
            "Sign in"
        }
    );
    let (email_hint, hint) = if ways.open {
        (
            r#" aria-describedby="email_hint""#,
            r#"<p class="hint" id="email_hint">A new address gets a new account.</p>"#,
        )
    } else {
        ("", "")
    };
    if ways.google {
        body.push_str(&format!(
            r#"<form class="stack tight" method="post" action="/session/google"><button class="btn gsi-btn" type="submit"><span class="gsi-logo">{GOOGLE_G}</span><span>Continue with Google</span></button>{csrf}</form>
"#
        ));
    }
    if ways.email {
        if ways.google {
            body.push_str(OR);
        }
        body.push_str(&format!(
            r#"<form class="stack tight" action="/session" accept-charset="UTF-8" method="post">{csrf}
      <div class="field">
        <label for="email_address">Email</label>
        <input required="required" autocomplete="username webauthn" autofocus="autofocus" type="email" name="email_address" id="email_address"{email_hint}{invited} />
        {hint}
      </div>
      <button name="button" type="submit" class="{}">Email me a code</button>
</form>
"#,
            filled(true)
        ));
        if !ways.google {
            body.push_str(OR);
        }
    }
    if ways.github {
        let class = filled(!ways.email);
        let mark = GITHUB_MARK.replace(
            "{style}",
            if class == "btn-primary" {
                r#" style="fill:#ffffff""#
            } else {
                ""
            },
        );
        body.push_str(&format!(
            r#"<form class="stack tight" method="post" action="/session/github"><button class="{class}" type="submit">{mark}Sign in with GitHub</button>{csrf}</form>
"#
        ));
    }
    body.push_str(&format!(
        r#"<div class="stack tight" data-passkey data-passkey-options-url="/session/passkey/options" data-passkey-submit-url="/session/passkey">
    <button class="{}">Use a passkey</button>
    <p class="hint" data-passkey-status aria-live="polite"></p>
    <div class="note"><p>Face, fingerprint or a security key</p><svg viewBox="0 0 90 30" aria-hidden="true"><path d="M2 18.5c16.4-7.2 34.6-10.4 52.8-8.2 9.4 1.2 17.6 3.6 25.6 7.2"/><path d="M71.4 7.6c3.7 3 6.6 6.5 9.6 10.2-4.4 1.6-8.7 3.9-12.5 6.8"/></svg></div>
  </div>
"#,
        filled(!ways.email && !ways.github)
    ));
    if !ways.open {
        body.push_str(r#"<p class="hint" style="text-align:center;margin-top:8px">New here? <a href="/session/request">Request access</a></p>"#);
    } else if !ways.email && !ways.github && !ways.google {
        body.push_str(r#"<p class="muted">New accounts need Google, GitHub or outgoing email set up on this server. See <code>.env.example</code>.</p>"#);
    }
    body.push_str("\n</div>");
    body
}

/// The line under "Request access". The hosted server points at hosting
/// one's own, which would be wrong on any other server.
fn request_lead() -> &'static str {
    if signups::hosted() {
        r#"Request access to the hosted version of Aquamarine. (Hey, did you know this is open source and you can <a href="/docs/self-hosting">host the server yourself</a>?)"#
    } else {
        "Sign-ups on this server are closed."
    }
}

/// The ways an approved address can sign in here, for the line after a
/// request: "Google or GitHub".
fn sign_in_ways() -> Option<String> {
    let mut ways: Vec<&str> = Vec::new();
    if sessions::Provider::Google.offered() {
        ways.push("Google");
    }
    if sessions::Provider::Github.offered() {
        ways.push("GitHub");
    }
    if sessions::mail_configured() {
        ways.push("an email code");
    }
    let last = ways.pop()?;
    Some(if ways.is_empty() {
        last.to_string()
    } else {
        format!("{} or {last}", ways.join(", "))
    })
}

/// The note field of both request forms.
fn note_field(note: &str) -> String {
    format!(
        r#"<div class="field">
    <label for="note">Note (optional)</label>
    <textarea name="note" id="note" rows="3" maxlength="{max}">{note}</textarea>
  </div>"#,
        max = signups::NOTE_MAX,
        note = esc(note),
    )
}

fn error_line(error: Option<&str>) -> String {
    error
        .map(|e| notice(NoticeKind::Failed, &esc(e)))
        .unwrap_or_default()
}

/// The 1B request step, for someone not signed in.
fn request_page(b: &mut Browser, email: &str, note: &str, error: Option<&str>) -> String {
    let body = format!(
        r#"<h1>Request access</h1>
<p class="muted">{lead}</p>
<form class="stack" style="margin-top:16px" action="/session/request" accept-charset="UTF-8" method="post">{csrf}{honeypot}
  {error}
  <div class="field">
    <label for="email_address">Email</label>
    <input required="required" autofocus="autofocus" autocomplete="email" type="email" maxlength="254" name="email_address" id="email_address" value="{email}" />
  </div>
  {note}
  <button name="button" type="submit" class="btn-primary">Request access</button>
  <p style="text-align:center"><a href="/session/new">Back to sign in</a></p>
</form>"#,
        lead = request_lead(),
        csrf = b.csrf_field(),
        honeypot = public_form::HONEYPOT_FIELD,
        error = error_line(error),
        email = esc(email),
        note = note_field(note),
    );
    b.page("Request access", None, &body)
}

/// The answer to a typed request, the same for every address.
fn request_sent_page(b: &mut Browser, email: &str) -> String {
    let line = match sign_in_ways() {
        Some(ways) => format!("Once it's approved, sign in with {ways} as {}.", esc(email)),
        None => format!("Once it's approved, sign in as {}.", esc(email)),
    };
    let body = format!(
        r#"<h1>Request sent</h1>
<p class="muted">{line}</p>
<p style="margin-top:16px"><a href="/session/new">Back to sign in</a></p>"#
    );
    b.page("Request sent", None, &body)
}

/// `GET /session/request`: asking for an account while sign-ups are closed.
async fn request_new(mut b: Browser, State(state): State<AppState>) -> Response {
    let r = async {
        if signups::open(&mut *state.pool.acquire().await?).await? {
            return Ok(redirect("/session/new"));
        }
        Ok(html(request_page(&mut b, "", "", None)))
    }
    .await;
    b.finish(r)
}

/// `POST /session/request`: a typed address, unverified until it signs in.
async fn request_create(
    mut b: Browser,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    let r = async {
        let params = params?;
        if let Some(refused) = b.csrf_refusal(Some(&params)) {
            return Ok(refused);
        }
        if let Some(refused) = limited(&state, &b, ACCESS_REQUESTS) {
            return Ok(refused);
        }
        let (email, note) = (params.text("email_address"), params.text("note"));
        if public_form::caught(&params) {
            return Ok(html(request_sent_page(&mut b, &signups::normalize(&email))));
        }
        let mut tx = state.pool.begin().await?;
        match signups::request(&mut tx, &email, &note, false).await? {
            Ok(()) => {
                tx.commit().await?;
                Ok(html(request_sent_page(&mut b, &signups::normalize(&email))))
            }
            Err(why) => {
                drop(tx);
                let page = request_page(&mut b, &email, &note, Some(refusal(&why)));
                Ok((StatusCode::UNPROCESSABLE_ENTITY, html(page)).into_response())
            }
        }
    }
    .await;
    b.finish(r)
}

fn refusal(why: &signups::Refused) -> &'static str {
    match why {
        signups::Refused::Invalid => sessions::EMAIL_INVALID,
        signups::Refused::NoteTooLong => "That note is too long. Keep it under 500 characters.",
    }
}

/// What someone signed in without an account sees while sign-ups are
/// closed: a request from their proven address, or that it is waiting.
fn no_account_page(
    b: &mut Browser,
    email: &str,
    access: signups::Access,
    error: Option<&str>,
) -> String {
    let sign_out = format!(
        r#"<form action="/session/sign_out" method="post" style="text-align:center">{}<button type="submit" class="btn-quiet">Sign out</button></form>"#,
        b.csrf_field()
    );
    let (title, body) = if access == signups::Access::Pending {
        let body = format!(
            r#"<h1>Waiting for approval</h1>
<p class="muted">Your request from <strong>{email}</strong> has not been approved yet. Reload this page to check again.</p>
<div class="stack" style="margin-top:16px">{sign_out}</div>"#,
            email = esc(email),
        );
        ("Waiting for approval", body)
    } else {
        let body = format!(
            r#"<h1>No account yet</h1>
<p class="muted">{lead} Send a request as <strong>{email}</strong>.</p>
<form class="stack" style="margin-top:16px" action="/profile/request" accept-charset="UTF-8" method="post">{csrf}
  {error}
  {note}
  <button name="button" type="submit" class="btn-primary">Request access</button>
</form>
<div class="stack" style="margin-top:8px">{sign_out}</div>"#,
            lead = request_lead(),
            email = esc(email),
            csrf = b.csrf_field(),
            error = error_line(error),
            note = note_field(""),
        );
        ("No account yet", body)
    };
    b.page(title, None, &body)
}

/// `POST /profile/request`: a request from the signed-in identity, whose
/// address sign-in proved.
async fn profile_request(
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
        let mut tx = state.pool.begin().await?;
        if let Err(why) = signups::request(&mut tx, &email, &params.text("note"), true).await? {
            drop(tx);
            let access = signups::access(&mut *state.pool.acquire().await?, &email).await?;
            let page = no_account_page(&mut b, &email, access, Some(refusal(&why)));
            return Ok((StatusCode::UNPROCESSABLE_ENTITY, html(page)).into_response());
        }
        tx.commit().await?;
        Ok(redirect("/profile/new"))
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
            return pending_expired(&mut b, &state.pool, &code, None).await;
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

/// `POST /session/google`: off to Google. Google sends the browser back
/// only to the configured origin, where the cookie with the request's
/// state must be, so another host first sends the browser there.
async fn google_create(
    mut b: Browser,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    let r = async {
        let params = params?;
        if let Some(refused) = b.csrf_refusal(Some(&params)) {
            return Ok(refused);
        }
        if let Some(refused) = limited(&state, &b, GOOGLES) {
            return Ok(refused);
        }
        let Some(credentials) = google::credentials() else {
            b.flash("alert", google::NOT_SET_UP);
            return Ok(redirect("/session/new"));
        };
        let origin = crate::site::origin();
        if host_of(&b.base_url()) != host_of(&origin) {
            return Ok(redirect(&format!("{origin}/session/new")));
        }
        let return_to = params.scalar("return_to").map(params::to_s);
        if let Some(path) = return_to.filter(|p| local_path(p)) {
            b.set("return_to", path);
        }
        Ok(send_to_google(&mut b, &credentials))
    }
    .await;
    b.finish(r)
}

/// The host and port of an origin, without its scheme, which a proxy in
/// front of the server may report differently.
fn host_of(origin: &str) -> &str {
    origin.split_once("://").map_or(origin, |(_, host)| host)
}

/// `GET /session/google/start?code=`: what a native client opens in the
/// browser, as [`github_start`].
async fn google_start(
    mut b: Browser,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    let r = async {
        let params = params?;
        if let Some(refused) = limited(&state, &b, GOOGLES) {
            return Ok(refused);
        }
        let code = params.text("code");
        if find_pending(&state, &code).await?.is_none() {
            return pending_expired(&mut b, &state.pool, &code, None).await;
        }
        let Some(credentials) = google::credentials() else {
            b.flash("alert", google::NOT_SET_UP);
            return Ok(redirect("/session/new"));
        };
        b.set("google_pending", code);
        Ok(send_to_google(&mut b, &credentials))
    }
    .await;
    b.finish(r)
}

fn send_to_google(b: &mut Browser, credentials: &google::Credentials) -> Response {
    let request = google::Request::new();
    let url = google::authorize_url(credentials, &request);
    b.set("google_state", request.state);
    b.set("google_nonce", request.nonce);
    b.set("google_verifier", request.verifier);
    redirect(&url)
}

/// `GET /session/google`, the callback Google sends the browser back to.
async fn google_show(
    mut b: Browser,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    let r = async {
        let params = params?;
        if let Some(refused) = limited(&state, &b, GOOGLES) {
            return Ok(refused);
        }
        let sent = google::Request {
            state: b.take("google_state").unwrap_or_default(),
            nonce: b.take("google_nonce").unwrap_or_default(),
            verifier: b.take("google_verifier").unwrap_or_default(),
        };
        let pending = match b.take("google_pending") {
            Some(code) => find_pending(&state, &code).await?,
            None => None,
        };
        match google_callback(&mut b, &state, &params, sent, pending.as_ref()).await? {
            Ok(response) => Ok(response),
            Err(message) => callback_failed(&mut b, &state, pending, &message).await,
        }
    }
    .await;
    b.finish(r)
}

/// The callback, as [`github_callback`]: a pending device sign-in, then
/// linking to a signed-in identity, then signing in. The inner error is
/// the message the person sees.
async fn google_callback(
    b: &mut Browser,
    state: &AppState,
    params: &Params,
    sent: google::Request,
    pending: Option<&(Uuid, Option<String>)>,
) -> Result<Result<Response, String>, ApiError> {
    let matched = params.present("code")
        && !params::blank(&sent.state)
        && auth::constant_time_eq(sent.state.as_bytes(), params.text("state").as_bytes());
    if !matched {
        return Ok(Err("Google sign-in did not complete. Try again.".into()));
    }
    let account = match google::account(params.text("code"), &sent.nonce, sent.verifier).await {
        Ok(account) => account,
        Err(message) => return Ok(Err(message)),
    };
    let mut tx = state.pool.begin().await?;
    if let Some((pending, _)) = pending {
        let identity = match sessions::google_identity_for(&mut tx, &account).await? {
            Ok(identity) => identity,
            Err(message) => return Ok(Err(message)),
        };
        tx.commit().await?;
        return confirm_device(b, state, *pending, identity, Provider::Google).await;
    }
    // A restricted session signs in afresh, as /session/new offers it.
    if let Some(session) = b.signed_in.as_ref().filter(|s| s.unrestricted()) {
        let identity = session.identity_id;
        if let Err(message) = sessions::link_google(&mut tx, identity, &account).await? {
            return Ok(Err(message));
        }
        tx.commit().await?;
        let back = b.after_sign_in_path();
        b.flash("notice", "Google connected.");
        return Ok(Ok(redirect(&back)));
    }
    let identity = match sessions::google_identity_for(&mut tx, &account).await? {
        Ok(identity) => identity,
        Err(message) => return Ok(Err(message)),
    };
    b.start_session(&mut tx, identity).await?;
    tx.commit().await?;
    // The profile step's name field starts with it.
    if let Some(name) = account.name
        && auth::identity_user(&state.pool, identity)
            .await?
            .1
            .is_none()
    {
        b.set(PROFILE_NAME, name);
    }
    Ok(Ok(redirect(&b.after_sign_in_path())))
}

/// The browser session key for the name a provider gave, which the profile
/// step offers.
const PROFILE_NAME: &str = "profile_name";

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
            Err(message) => callback_failed(&mut b, &state, pending, &message).await,
        }
    }
    .await;
    b.finish(r)
}

/// A callback that failed: a pending device sign-in hands the message to
/// the polling app; otherwise it is flashed.
async fn callback_failed(
    b: &mut Browser,
    state: &AppState,
    pending: Option<(Uuid, Option<String>)>,
    message: &str,
) -> Answer {
    if let Some((pending, _)) = pending {
        let to_app = fail_pending(&mut *state.pool.acquire().await?, pending, message).await?;
        let page = handoff(b, Some(message));
        return Ok(finished(to_app, StatusCode::UNPROCESSABLE_ENTITY, page));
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
    b.flash("alert", message);
    Ok(redirect(&back))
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
        return confirm_device(b, state, *pending, identity, Provider::Github).await;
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

/// The browser session keys that hold the device sign-in the confirm page
/// asks about, for `POST /session/<provider>/confirm`.
const CONFIRM_PENDING: &str = "sign_in_confirm_pending";
const CONFIRM_IDENTITY: &str = "sign_in_confirm_identity";

/// Anyone can start a pending sign-in and send its link to someone else, so
/// the person approves the named device before it gets a token.
async fn confirm_device(
    b: &mut Browser,
    state: &AppState,
    pending: Uuid,
    identity: Uuid,
    provider: Provider,
) -> Result<Result<Response, String>, ApiError> {
    let Some(page) = confirm_page(b, state, pending, provider).await? else {
        return Ok(Err(PENDING_EXPIRED.into()));
    };
    b.set(CONFIRM_PENDING, pending.to_string());
    b.set(CONFIRM_IDENTITY, identity.to_string());
    Ok(Ok(html(page)))
}

/// sessions/githubs/confirm.html.erb, for a pending sign-in nobody has
/// approved yet.
async fn confirm_page(
    b: &mut Browser,
    state: &AppState,
    pending: Uuid,
    provider: Provider,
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
            r#"<form method="post" action="/session/{}/confirm">{}<button class="{class}" type="submit">{label}</button>{csrf}</form>"#,
            provider.path(),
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
    b: Browser,
    state: State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    confirm(b, state, params, GITHUBS).await
}

/// `POST /session/google/confirm`, as [`github_confirm`].
async fn google_confirm(
    b: Browser,
    state: State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    confirm(b, state, params, GOOGLES).await
}

async fn confirm(
    mut b: Browser,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
    controller: &'static str,
) -> Response {
    let r = async {
        let params = params?;
        if let Some(refused) = b.csrf_refusal(Some(&params)) {
            return Ok(refused);
        }
        if let Some(refused) = limited(&state, &b, controller) {
            return Ok(refused);
        }
        let parse = |value: Option<String>| value.and_then(|v| Uuid::parse_str(&v).ok());
        let pending = parse(b.take(CONFIRM_PENDING));
        let identity = parse(b.take(CONFIRM_IDENTITY));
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
            return pending_expired(&mut b, &mut *tx, "", pending).await;
        };
        if params.text("approve") == "1" {
            let to_app = complete_pending(&mut tx, pending, identity).await?;
            tx.commit().await?;
            return Ok(finished(to_app, StatusCode::OK, handoff(&mut b, None)));
        }
        let cancelled = "The sign-in was cancelled in the browser.";
        let to_app = fail_pending(&mut tx, pending, cancelled).await?;
        tx.commit().await?;
        let page = handoff(&mut b, Some(cancelled));
        Ok(finished(to_app, StatusCode::OK, page))
    }
    .await;
    b.finish(r)
}

/// `PendingSignIn#complete!`: the identity the polling client gets a
/// device session for. Answers whether the browser returns to the app.
async fn complete_pending(
    conn: &mut PgConnection,
    pending: Uuid,
    identity: Uuid,
) -> Result<bool, ApiError> {
    let to_app = sqlx::query_scalar(
        "UPDATE pending_sign_ins SET identity_id = $2, updated_at = $3 WHERE id = $1 \
         RETURNING return_to_app",
    )
    .bind(pending)
    .bind(identity)
    .bind(time::now())
    .fetch_optional(&mut *conn)
    .await?;
    Ok(to_app.unwrap_or(false))
}

/// Keeps what went wrong for the polling client. Answers whether the browser
/// returns to the app.
async fn fail_pending(
    conn: &mut PgConnection,
    pending: Uuid,
    message: &str,
) -> Result<bool, ApiError> {
    let to_app = sqlx::query_scalar(
        "UPDATE pending_sign_ins SET error = $2, updated_at = $3 WHERE id = $1 \
         RETURNING return_to_app",
    )
    .bind(pending)
    .bind(message)
    .bind(time::now())
    .fetch_optional(&mut *conn)
    .await?;
    Ok(to_app.unwrap_or(false))
}

/// Where the browser goes when a sign-in that the Android app started has
/// ended, so that Android closes it: SignInTab.kt `SIGNED_IN`. Any app can
/// register this address, so it never carries a token, a code or a result.
const APP_ADDRESS: &str = "aquamarine://signed-in";

/// The answer for a sign-in, by its code or its id, that has expired: the
/// app that started it says so itself, else the sign-in page does.
async fn pending_expired(
    b: &mut Browser,
    db: impl sqlx::PgExecutor<'_>,
    code: &str,
    id: Option<Uuid>,
) -> Result<Response, ApiError> {
    let to_app: Option<bool> =
        sqlx::query_scalar("SELECT return_to_app FROM pending_sign_ins WHERE code = $1 OR id = $2")
            .bind(code)
            .bind(id)
            .fetch_optional(db)
            .await?;
    if to_app == Some(true) {
        return Ok(redirect(APP_ADDRESS));
    }
    b.flash("alert", PENDING_EXPIRED);
    Ok(redirect("/session/new"))
}

/// The browser's last answer: the way back to the app, or `page`.
fn finished(to_app: bool, status: StatusCode, page: String) -> Response {
    if to_app {
        redirect(APP_ADDRESS)
    } else {
        (status, html(page)).into_response()
    }
}

/// sessions/githubs/handoff.html.erb.
fn handoff(b: &mut Browser, error: Option<&str>) -> String {
    let body = match error.filter(|e| !params::blank(e)) {
        Some(error) => format!(
            r#"<h1>Sign-in failed</h1>
{}
<p class="muted">Go back to Aquamarine and try again. You can close this tab.</p>"#,
            notice(NoticeKind::Failed, &esc(error))
        ),
        None => "<h1>You're signed in</h1>\n<p class=\"muted\">Go back to Aquamarine; it picks the sign-in up on its own. You can close this tab.</p>".into(),
    };
    b.page("Sign in", None, &body)
}

/// `DELETE /session/github`: disconnects GitHub.
async fn github_destroy(
    b: Browser,
    state: State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    unlink(b, state, params, Provider::Github).await
}

/// `DELETE /session/google`: disconnects Google.
async fn google_destroy(
    b: Browser,
    state: State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    unlink(b, state, params, Provider::Google).await
}

/// Disconnects a provider unless it is the identity's last way in: no
/// passkey, no email codes on this server, and no other provider.
async fn unlink(
    mut b: Browser,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
    provider: Provider,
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
        let controller = match provider {
            Provider::Github => GITHUBS,
            Provider::Google => GOOGLES,
        };
        if let Some(refused) = limited(&state, &b, controller) {
            return Ok(refused);
        }
        let back = params
            .scalar("return_to")
            .map(params::to_s)
            .filter(|p| local_path(p))
            .unwrap_or_else(|| "/accounts".into());
        let mut tx = state.pool.begin().await?;
        // Two unlinks at once each see the other's provider still linked.
        sqlx::query("SELECT 1 FROM identities WHERE id = $1 FOR UPDATE")
            .bind(identity)
            .execute(&mut *tx)
            .await?;
        if !sessions::WaysIn::of(&mut tx, identity)
            .await?
            .without(provider)
        {
            b.flash(
                "alert",
                &format!(
                    "{} is your only way to sign in here. Add a passkey before disconnecting it.",
                    provider.name()
                ),
            );
            return Ok(redirect(&back));
        }
        match provider {
            Provider::Github => sessions::set_github(&mut tx, identity, None, None).await?,
            Provider::Google => sessions::set_google(&mut tx, identity, None, None).await?,
        }
        tx.commit().await?;
        b.flash("notice", &format!("{} disconnected.", provider.name()));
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
        notice(NoticeKind::Failed, &esc(&params::sentence(errors)))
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
        let (email, _) = auth::identity_user(&state.pool, identity).await?;
        let access = signups::access(&mut *state.pool.acquire().await?, &email).await?;
        if access != signups::Access::Admitted {
            return Ok(html(no_account_page(&mut b, &email, access, None)));
        }
        let tz = params.text("tz");
        let timezone = if !params::blank(&tz) && zones::known(&tz) {
            tz.as_str()
        } else {
            // public.js swaps this for the browser's zone; it must be an
            // option's value or the select falls back to its first option.
            "Etc/UTC"
        };
        let name = b.take(PROFILE_NAME).unwrap_or_default();
        Ok(html(profile_page(&mut b, &name, timezone, &[])))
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
        if signups::access(&mut *state.pool.acquire().await?, &email).await?
            != signups::Access::Admitted
        {
            return Ok(redirect("/profile/new"));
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

/// accounts/new.html.erb.
fn account_page(b: &mut Browser, name: Option<&str>, errors: &[String]) -> String {
    let errors = if errors.is_empty() {
        String::new()
    } else {
        notice(NoticeKind::Failed, &esc(&params::sentence(errors)))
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

#[cfg(test)]
mod tests {
    use super::*;

    /// The page's ways in, in order, as "label:class", and whether an "or"
    /// line is on it.
    fn layout(ways: Offered) -> (Vec<String>, bool) {
        let body = sign_in_body(ways, "", "");
        let pattern = regex::Regex::new(
            r#"<button[^>]*class="([^"]+)"[^>]*>(?:<span class="gsi-logo">.*?</span><span>|<svg.*?</svg>)?([^<]+)<"#,
        )
        .expect("a valid pattern");
        let buttons = pattern
            .captures_iter(&body)
            .map(|c| format!("{}:{}", &c[2], &c[1]))
            .collect();
        (buttons, body.contains(">or</p>"))
    }

    #[test]
    fn sign_in_page_shows_only_the_ways_offered_with_google_first_and_none_filled_beside_it() {
        let ways = |google, github, email| Offered {
            google,
            github,
            email,
            open: true,
        };
        let cases = [
            // Production: no emailed codes, so no "or" line.
            (
                ways(true, true, false),
                vec![
                    "Continue with Google:btn gsi-btn",
                    "Sign in with GitHub:btn",
                    "Use a passkey:btn",
                ],
                false,
            ),
            (
                ways(true, true, true),
                vec![
                    "Continue with Google:btn gsi-btn",
                    "Email me a code:btn",
                    "Sign in with GitHub:btn",
                    "Use a passkey:btn",
                ],
                true,
            ),
            (
                ways(false, true, true),
                vec![
                    "Email me a code:btn-primary",
                    "Sign in with GitHub:btn",
                    "Use a passkey:btn",
                ],
                true,
            ),
            (
                ways(false, true, false),
                vec!["Sign in with GitHub:btn-primary", "Use a passkey:btn"],
                false,
            ),
        ];
        for (offered, buttons, or) in cases {
            let expected: Vec<String> = buttons.iter().map(|b| b.to_string()).collect();
            assert_eq!(layout(offered), (expected, or));
        }
    }

    #[test]
    fn closed_sign_ups_keep_the_ways_in_and_offer_a_request_for_access_instead_of_a_new_account() {
        for (google, github, email) in [
            (true, true, false),
            (true, true, true),
            (false, true, true),
            (false, true, false),
            (false, false, false),
        ] {
            let open = Offered {
                google,
                github,
                email,
                open: true,
            };
            let closed = Offered {
                open: false,
                ..open
            };
            let body = sign_in_body(closed, "", "");
            assert_eq!(layout(closed), layout(open), "{google} {github} {email}");
            assert!(body.contains("<h1>Sign in</h1>"));
            assert!(body.contains(r#"New here? <a href="/session/request">Request access</a>"#));
            assert!(!body.contains("A new address gets a new account."));
            assert!(!body.contains("New accounts need"));
            assert!(!body.contains("email_hint"));
        }
    }

    #[test]
    fn only_a_sign_in_the_android_app_started_ends_at_its_address_with_nothing_added() {
        let refused = StatusCode::UNPROCESSABLE_ENTITY;
        for (to_app, status, answered, address) in [
            (
                true,
                StatusCode::OK,
                StatusCode::FOUND,
                Some("aquamarine://signed-in"),
            ),
            (
                true,
                refused,
                StatusCode::FOUND,
                Some("aquamarine://signed-in"),
            ),
            (false, StatusCode::OK, StatusCode::OK, None),
            (false, refused, refused, None),
        ] {
            let response = finished(to_app, status, "page".into());
            assert_eq!(response.status(), answered);
            let location = response.headers().get("location");
            assert_eq!(location.map(|l| l.to_str().unwrap()), address);
        }
    }
}
