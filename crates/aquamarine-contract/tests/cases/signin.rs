//! Browser sign-in outside the API: /session, its magic link, GitHub and
//! passkey routes, /profile and /accounts. The server runs without GitHub
//! credentials, so no case reaches GitHub. Pages are compared by status,
//! redirect, cookie names and flags, and headers, not by markup.
//!
//! Rails' test environment turns CSRF checks off and renders no token, so a
//! token is sent only when the page carried one.
use aquamarine_contract::{Env, Outcome, Resp, mail};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Value, json};
use std::sync::atomic::{AtomicU32, Ordering};
use uuid::Uuid;

use super::authenticator::Authenticator;
use super::integrations::{Jar, redirects_to_path};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("signin/pages-and-redirects", pages),
    case("signin/magic-link-profile-and-workspaces", magic_link),
    case("signin/magic-link-other-browser", magic_link_other_browser),
    case("signin/github-without-credentials", github),
    case("signin/google-without-credentials", google),
    case("signin/passkey", passkey),
    case("signin/return-to-the-web-app", return_to_web_app),
    case(
        "signin/restricted-session-gets-the-form",
        restricted_session_gets_the_form,
    ),
    case("signin/csrf-is-checked", csrf),
    case(
        "signin/invited-newcomer-opens-the-invited-workspace",
        invited_newcomer,
    ),
    case(
        "signin/workspace-picker-answers-invitations",
        picker_invitations,
    ),
];

/// A pending invitation keeps a lone workspace from opening at once, so the
/// picker can show it. Decline drops it and Join opens the workspace; neither
/// answers another address's invitation or a form without the page's token.
fn picker_invitations(env: &Env) -> Outcome {
    let (_, user, email, _) = env.identity("picker", Some("Ola"))?;
    let own = env.account("Ola's workspace", user.ok_or("no user")?)?;
    let (_, host, _, _) = env.identity("host", Some("Tunde"))?;
    let host = host.ok_or("no host")?;
    let (book, film) = (
        env.account("Book club", host)?,
        env.account("Film club", host)?,
    );
    let invite = |account: Uuid, to: &str| {
        env.insert(
            sqlx::query(
                "INSERT INTO invitations (account_id, email_address, token, created_at, updated_at) \
                 VALUES ($1, $2, $3, now(), now()) RETURNING id",
            )
            .bind(account)
            .bind(to.to_string())
            .bind(Uuid::new_v4().simple().to_string()),
        )
    };
    let mut browser = Browser::new(env);
    page(&browser.get("/session/new")?)?;
    browser.form("POST", "/session", &format!("email_address={email}"))?;
    let code = subject_code(&email)?;
    let signed_in = browser.form(
        "POST",
        "/session/magic_link",
        &format!("code={code}&email={email}"),
    )?;
    redirect_to(&signed_in, "/accounts")?;
    redirect_to(&browser.get("/accounts")?, &format!("/{own}/start"))?;

    let declined = invite(book, &email)?;
    let joined = invite(film, &email)?;
    let (_, _, stranger, _) = env.identity("stranger", None)?;
    let theirs = invite(book, &stranger)?;
    shows(
        &browser.get("/accounts")?,
        &format!("/accounts/invitations/{joined}/accept"),
    )?;
    let path = |id: Uuid, answer: &str| format!("/accounts/invitations/{id}/{answer}");
    redirect_to(
        &browser.form("POST", &path(theirs, "accept"), "")?,
        "/accounts",
    )?;
    redirect_to(
        &browser.form("POST", &path(theirs, "decline"), "")?,
        "/accounts",
    )?;
    let token = browser.csrf.take();
    status(&browser.form("POST", &path(declined, "decline"), "")?, 422)?;
    status(&browser.form("POST", &path(joined, "accept"), "")?, 422)?;
    browser.csrf = token;
    redirect_to(
        &browser.form("POST", &path(declined, "decline"), "")?,
        "/accounts",
    )?;
    redirect_to(
        &browser.form("POST", &path(joined, "accept"), "")?,
        &format!("/{film}/app"),
    )?;
    redirect_to(
        &browser.form("POST", &path(joined, "accept"), "")?,
        "/accounts",
    )?;

    let member = |account: Uuid| {
        env.scalar(
            sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS (SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id \
                 JOIN identities i ON i.id = u.identity_id \
                 WHERE i.email_address = $1 AND m.account_id = $2)",
            )
            .bind(email.clone())
            .bind(account),
        )
    };
    let open = |id: Uuid| {
        env.scalar(
            sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS (SELECT 1 FROM invitations WHERE id = $1 AND accepted_at IS NULL)",
            )
            .bind(id),
        )
    };
    let state = (member(book)?, member(film)?, open(declined)?, open(theirs)?);
    if state != (false, true, false, true) {
        return Err(format!(
            "(in Book club, in Film club, declined open, theirs open) = {state:?}"
        ));
    }
    Ok(())
}

/// A newcomer who was invited gets a workspace of their own too, but their
/// first sign-in opens the one they were invited to: the browser goes there
/// after the profile, and `POST /profile` lists it first for the app. The
/// invited workspace's id sorts after any other, so ordering by id shows.
fn invited_newcomer(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let tail = &Uuid::new_v4().simple().to_string()[..12];
    let invited: Uuid = format!("ffffffff-ffff-4fff-bfff-{tail}")
        .parse()
        .map_err(|e| format!("{e}"))?;
    env.exec(
        sqlx::query(
            "INSERT INTO accounts (id, name, preferences, onboarded_at, created_at, updated_at) \
             VALUES ($1, 'Team', '{\"timezone\": \"UTC\"}', now(), now(), now())",
        )
        .bind(invited),
    )?;
    env.member(invited, ws.user_id, 2)?;
    let account = invited.to_string();
    let invite = |email: &str| {
        env.call(
            "POST",
            "/settings/invitations",
            Some(&ws.token),
            Some(&account),
            aquamarine_contract::Body::Json(&json!({ "email_address": email })),
        )?
        .status(201)
    };

    let (_, _, email, token) = env.identity("app", None)?;
    invite(&email)?;
    let made = env.call(
        "POST",
        "/profile",
        Some(&token),
        None,
        aquamarine_contract::Body::Json(&json!({ "name": "Ben", "timezone": "UTC" })),
    )?;
    made.status(201)?;
    let ids = made.pluck("/accounts", "id");
    if ids.len() != 2 || ids[0] != json!(account) {
        return Err(format!(
            "POST /profile listed {ids:?}, invited to {account}"
        ));
    }

    let (_, _, email, _) = env.identity("web", None)?;
    let mut browser = Browser::new(env);
    page(&browser.get("/session/new")?)?;
    browser.form("POST", "/session", &format!("email_address={email}"))?;
    // Read before the invitation is mailed to the same address.
    let code = subject_code(&email)?;
    let signed_in = browser.form(
        "POST",
        "/session/magic_link",
        &format!("code={code}&email={email}"),
    )?;
    redirect_to(&signed_in, "/accounts")?;
    invite(&email)?;
    page(&browser.get("/profile/new")?)?;
    let made = browser.form(
        "POST",
        "/profile",
        "user%5Bname%5D=Ben&user%5Btimezone%5D=UTC",
    )?;
    redirect_to(&made, &format!("/{account}/app"))
}

/// A browser `allow_browser versions: :modern` lets through.
pub(super) const USER_AGENT: &str =
    "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";

const SECURITY_HEADERS: &[(&str, &str)] = &[
    ("x-frame-options", "SAMEORIGIN"),
    ("x-xss-protection", "0"),
    ("x-content-type-options", "nosniff"),
    ("x-permitted-cross-domain-policies", "none"),
    ("referrer-policy", "strict-origin-when-cross-origin"),
];

/// One browser: its cookies, the CSRF token of the last page and, when
/// set, a device token sent as a bearer. Each browser has its own address,
/// sent as `X-Forwarded-For` (the server trusts it from loopback), so the
/// sign-in rate limits, 10 per address in 3 minutes, count each browser
/// apart and not the whole suite as one client.
pub(super) struct Browser<'e> {
    env: &'e Env,
    jar: Jar,
    csrf: Option<String>,
    pub(super) bearer: Option<String>,
    address: String,
}

static BROWSERS: AtomicU32 = AtomicU32::new(0);

impl<'e> Browser<'e> {
    pub(super) fn new(env: &'e Env) -> Self {
        let n = BROWSERS.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        Self {
            env,
            jar: Jar::default(),
            csrf: None,
            bearer: None,
            // The IPv6 documentation range, apart from the IPv4 addresses
            // that cases set by hand. The process id keeps a rerun against
            // the same server within the window from reusing addresses.
            address: format!(
                "2001:db8:{:x}:{:x}::{:x}:{:x}",
                pid >> 16,
                pid & 0xffff,
                n >> 16,
                n & 0xffff
            ),
        }
    }

    pub(super) fn send(
        &mut self,
        method: &str,
        path: &str,
        accept: &str,
        body: Option<(&str, Vec<u8>)>,
    ) -> Result<Resp, String> {
        let cookies = self.jar.header();
        let bearer = self.bearer.as_ref().map(|t| format!("Bearer {t}"));
        let mut headers = vec![
            ("User-Agent", USER_AGENT),
            ("Accept", accept),
            ("Cookie", cookies.as_str()),
            ("X-Forwarded-For", self.address.as_str()),
        ];
        if let Some(bearer) = &bearer {
            headers.push(("Authorization", bearer));
        }
        if method != "GET"
            && let Some(token) = &self.csrf
        {
            headers.push(("X-CSRF-Token", token));
        }
        if let Some((content_type, _)) = &body {
            headers.push(("Content-Type", content_type));
        }
        let resp = self.env.call_out(
            method,
            path,
            &headers,
            body.as_ref().map(|(_, b)| b.as_slice()),
        )?;
        self.jar.keep(&resp);
        if let Some(token) = csrf_meta(&resp) {
            self.csrf = Some(token);
        }
        Ok(resp)
    }

    pub(super) fn get(&mut self, path: &str) -> Result<Resp, String> {
        self.send("GET", path, "text/html", None)
    }

    pub(super) fn form(&mut self, method: &str, path: &str, form: &str) -> Result<Resp, String> {
        let body = (
            "application/x-www-form-urlencoded",
            form.as_bytes().to_vec(),
        );
        self.send(method, path, "text/html", Some(body))
    }

    fn json(&mut self, path: &str, body: Value) -> Result<Resp, String> {
        let body = ("application/json", body.to_string().into_bytes());
        self.send("POST", path, "application/json", Some(body))
    }
}

/// The token of `<meta name="csrf-token" content="...">`.
fn csrf_meta(resp: &Resp) -> Option<String> {
    let html = resp.body.as_str()?;
    let start = html.find(r#"<meta name="csrf-token" content=""#)? + 33;
    let len = html[start..].find('"')?;
    Some(html[start..start + len].to_string())
}

/// The attributes of the `Set-Cookie` for `name`, lowercased and sorted,
/// with `expires` and `max-age` reduced to their names. The value is not
/// read: it is a session.
fn cookie_flags(resp: &Resp, name: &str) -> Result<Vec<String>, String> {
    let prefix = format!("{name}=");
    let header = resp
        .headers
        .iter()
        .filter(|(key, _)| key == "set-cookie")
        .map(|(_, value)| value)
        .find(|value| value.starts_with(&prefix))
        .ok_or_else(|| format!("{}: no {name} cookie set", resp.path))?;
    let mut flags: Vec<String> = header
        .split(';')
        .skip(1)
        .map(|a| a.trim().to_ascii_lowercase())
        .map(|a| match a.split_once('=') {
            Some((key @ ("expires" | "max-age"), _)) => key.to_string(),
            _ => a,
        })
        .collect();
    flags.sort();
    Ok(flags)
}

pub(super) fn flags_are(resp: &Resp, name: &str, expected: &[&str]) -> Outcome {
    let flags = cookie_flags(resp, name)?;
    if flags == expected {
        Ok(())
    } else {
        Err(format!(
            "{}: the {name} cookie has {flags:?}, expected {expected:?}",
            resp.path
        ))
    }
}

/// A page: 200, HTML and Rails' default headers.
/// A 200 page whose HTML holds `text`.
fn shows(resp: &Resp, text: &str) -> Outcome {
    page(resp)?;
    if resp.body.as_str().is_some_and(|b| b.contains(text)) {
        Ok(())
    } else {
        Err(format!("{} does not show {text:?}", resp.path))
    }
}

pub(super) fn page(resp: &Resp) -> Outcome {
    resp.status(200).map_err(|_| {
        format!(
            "{} {}: expected a 200 page, got {}",
            resp.method, resp.path, resp.status
        )
    })?;
    if !resp
        .header("content-type")
        .is_some_and(|t| t.starts_with("text/html"))
    {
        return Err(format!("{}: not HTML", resp.path));
    }
    security_headers(resp)
}

fn security_headers(resp: &Resp) -> Outcome {
    for (name, value) in SECURITY_HEADERS {
        if resp.header(name) != Some(value) {
            return Err(format!("{}: {name} is {:?}", resp.path, resp.header(name)));
        }
    }
    Ok(())
}

pub(super) fn status(resp: &Resp, expected: u16) -> Outcome {
    if resp.status == expected {
        Ok(())
    } else {
        Err(format!(
            "{} {}: expected {expected}, got {}",
            resp.method, resp.path, resp.status
        ))
    }
}

pub(super) fn redirect_to(resp: &Resp, path: &str) -> Outcome {
    redirects_to_path(resp, path)?;
    security_headers(resp)
}

/// Runs `sql`, which must return one uuid `id`.
fn id(env: &Env, sql: &'static str, bind: Uuid) -> Result<Uuid, String> {
    env.insert(sqlx::query(sql).bind(bind))
}

fn pages(env: &Env) -> Outcome {
    let mut browser = Browser::new(env);
    let sign_in = browser.get("/session/new")?;
    page(&sign_in)?;
    let policy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; \
                  img-src 'self' data: https:; font-src 'self' data:; connect-src 'self'; \
                  object-src 'none'; base-uri 'self'; frame-ancestors 'none'";
    if sign_in.header("content-security-policy") != Some(policy) {
        return Err(format!(
            "/session/new policy: {:?}",
            sign_in.header("content-security-policy")
        ));
    }
    page(&browser.get("/session/magic_link/new?email=kim%40contract.test")?)?;
    // An invitation's link fills in the invited address, escaped.
    for (query, value) in [
        ("zoe%40contract.test", r#"value="zoe@contract.test""#),
        (
            "a%22%3E%3Cb%3E%40contract.test",
            r#"value="a&quot;&gt;&lt;b&gt;@contract.test""#,
        ),
    ] {
        shows(
            &Browser::new(env).get(&format!("/session/new?email={query}"))?,
            value,
        )?;
    }
    shows(&sign_in, r#"aria-describedby="email_hint" />"#)
        .map_err(|_| "/session/new fills in an address it was not given".to_string())?;

    let mut stranger = Browser::new(env);
    let asked = stranger.get("/accounts")?;
    redirect_to(&asked, "/session/new")?;
    flags_are(
        &asked,
        "_aquamarine_session",
        &["httponly", "path=/", "samesite=lax"],
    )?;
    redirect_to(&stranger.get("/profile/new")?, "/session/new")?;
    redirect_to(&stranger.get("/accounts/new")?, "/session/new")?;
    stranger
        .send("GET", "/accounts", "application/json", None)?
        .refused(401, "unauthenticated")?;
    let unknown = stranger.get("/session/nope")?;
    status(&unknown, 404)
}

/// A live sign-in code for `identity` and the pending token it goes with,
/// as `POST /session/code` would leave them.
pub(super) fn known_code(env: &Env, identity: Uuid) -> Result<(String, String), String> {
    let code = Uuid::new_v4().simple().to_string()[..8].to_uppercase();
    let pending = Uuid::new_v4().simple().to_string();
    env.exec(
        sqlx::query(
            "INSERT INTO magic_links (identity_id, code, purpose, expires_at, created_at, updated_at, pending_digest) \
             VALUES ($1, $2, 'sign_in', now() + interval '10 minutes', now(), now(), \
             encode(sha256(convert_to($3, 'UTF8')), 'hex'))",
        )
        .bind(identity)
        .bind(code.clone())
        .bind(pending.clone()),
    )?;
    Ok((code, pending))
}

/// The code in the last sign-in mail to `email`.
fn subject_code(email: &str) -> Result<String, String> {
    Ok(mail::to(email)?
        .subject
        .rsplit(' ')
        .next()
        .unwrap_or_default()
        .to_string())
}

/// A code works only in the browser that asked for it, or through the link
/// in its email, which carries a proof for that code alone.
fn magic_link_other_browser(env: &Env) -> Outcome {
    let (_, _, email, _) = env.identity("signin", None)?;
    let mut asking = Browser::new(env);
    page(&asking.get("/session/new")?)?;
    asking.form("POST", "/session", &format!("email_address={email}"))?;
    let sent = mail::to(&email)?;
    let code = subject_code(&email)?;
    let start = sent
        .text
        .find("/session/magic_link/")
        .ok_or("the mail has no link")?;
    let link = sent.text[start..]
        .lines()
        .next()
        .unwrap_or_default()
        .to_string();
    if !link.contains("&proof=") {
        return Err("the emailed link carries no proof".into());
    }

    // A second browser asking within the minute is told to use the link,
    // and offered a new code.
    let form = format!("/session/magic_link/new?email={}", encode(&email));
    let mut typing = Browser::new(env);
    page(&typing.get("/session/new")?)?;
    redirect_to(
        &typing.form("POST", "/session", &format!("email_address={email}"))?,
        &form,
    )?;
    let told = typing.get(&form)?;
    shows(
        &told,
        "We sent a code to this address less than a minute ago. Open the link in that email to sign in here, or ask for a new code in ",
    )?;
    shows(&told, ">Send a new code</button>")?;
    // The code it types is refused with the same advice, not as expired.
    let refused = typing.form(
        "POST",
        "/session/magic_link",
        &format!("code={code}&email={}", encode(&email)),
    )?;
    redirect_to(&refused, &form)?;
    shows(
        &typing.get(&form)?,
        "Open the link in the email to sign in on this device, or ask for a new code.",
    )?;

    let mut opening = Browser::new(env);
    let opened = opening.get(&link)?;
    page(&opened)?;
    if !opened
        .body
        .as_str()
        .is_some_and(|b| b.contains(r#"type="hidden" name="proof""#))
    {
        return Err("the emailed link does not put its proof in the form".into());
    }
    let proof = link.rsplit("&proof=").next().unwrap_or_default();
    let signed_in = opening.form(
        "POST",
        "/session/magic_link",
        &format!("code={code}&email={}&proof={proof}", encode(&email)),
    )?;
    redirect_to(&signed_in, "/accounts")
}

fn magic_link(env: &Env) -> Outcome {
    let (identity, _, email, _) = env.identity("signin", None)?;
    let mut browser = Browser::new(env);
    page(&browser.get("/session/new")?)?;
    let sent = browser.form("POST", "/session", &format!("email_address={email}"))?;
    redirect_to(
        &sent,
        &format!(
            "/session/magic_link/new?email={}",
            email.replace('@', "%40")
        ),
    )?;
    // The code mailed for the request above, which this browser kept the
    // pending token for.
    let code = subject_code(&email)?;
    let invalid = browser.form("POST", "/session", "email_address=not-an-address")?;
    redirect_to(&invalid, "/session/new")?;
    let wrong = browser.form("POST", "/session/magic_link", "code=NOTACODE&email=x")?;
    redirect_to(&wrong, "/session/magic_link/new?email=x")?;

    // Opening the emailed link fills in the form and leaves the code unused,
    // and the code only works with the address it was sent to.
    let opened = browser.get(&format!("/session/magic_link/{code}?email=x"))?;
    page(&opened)?;
    if !opened
        .body
        .as_str()
        .is_some_and(|b| b.contains(&format!("value=\"{code}\"")))
    {
        return Err("the emailed link does not fill in its code".into());
    }
    let elsewhere = browser.form(
        "POST",
        "/session/magic_link",
        &format!("code={code}&email=someone-else%40contract.test"),
    )?;
    redirect_to(
        &elsewhere,
        "/session/magic_link/new?email=someone-else%40contract.test",
    )?;
    let signed_in = browser.form(
        "POST",
        "/session/magic_link",
        &format!("code={}&email={email}", code.to_lowercase()),
    )?;
    redirect_to(&signed_in, "/accounts")?;
    flags_are(
        &signed_in,
        "session_token",
        &["expires", "httponly", "path=/", "samesite=lax"],
    )?;
    // Signing in starts a new cookie session, so the form needs a new token.
    page(&browser.get("/session/magic_link/new")?)?;
    let reused = browser.form(
        "POST",
        "/session/magic_link",
        &format!("code={code}&email={email}"),
    )?;
    let again = format!(
        "/session/magic_link/new?email={}",
        email.replace('@', "%40")
    );
    redirect_to(&reused, &again)?;
    // The address has no live code left, so this one has expired.
    shows(
        &browser.get(&again)?,
        "That code has expired. Request a new one.",
    )?;

    redirect_to(&browser.get("/accounts")?, "/profile/new")?;
    page(&browser.get("/profile/new?tz=Europe/London")?)?;
    let blank = browser.form("POST", "/profile", "user[name]=&user[timezone]=UTC")?;
    status(&blank, 422)?;
    let made = browser.form(
        "POST",
        "/profile",
        "user%5Bname%5D=Sam&user%5Btimezone%5D=Europe%2FLondon",
    )?;
    let first = id(
        env,
        "SELECT a.id FROM accounts a JOIN memberships m ON m.account_id = a.id \
         JOIN users u ON u.id = m.user_id WHERE u.identity_id = $1 ORDER BY a.id LIMIT 1",
        identity,
    )?;
    redirect_to(&made, &format!("/{first}/app"))?;
    redirect_to(&browser.get("/app")?, &format!("/{first}/app"))?;
    redirect_to(&browser.get("/profile/new")?, "/accounts")?;
    redirect_to(&browser.get("/accounts")?, &format!("/{first}/start"))?;

    page(&browser.get("/accounts/new")?)?;
    status(&browser.form("POST", "/accounts", "account[name]=")?, 422)?;
    let second = browser.form("POST", "/accounts", "account[name]=Side+project")?;
    let second_id = id(
        env,
        "SELECT a.id FROM accounts a JOIN memberships m ON m.account_id = a.id \
         JOIN users u ON u.id = m.user_id WHERE u.identity_id = $1 AND a.name = 'Side project'",
        identity,
    )?;
    redirect_to(&second, &format!("/{second_id}/app"))?;
    page(&browser.get("/accounts")?)?;
    // A bare /app names no workspace: with two and neither opened here it
    // lists them, with no error, and after one is opened it opens that one.
    redirect_to(&browser.get("/app")?, "/accounts")?;
    let list = browser.get("/accounts")?;
    page(&list)?;
    if list
        .body
        .as_str()
        .is_some_and(|b| b.contains("not available"))
    {
        return Err("a bare /app said the workspace is not available".into());
    }
    browser.get(&format!("/{first}/app"))?;
    redirect_to(&browser.get("/app")?, &format!("/{first}/app"))?;

    let out = browser.form("DELETE", "/session", "")?;
    redirect_to(&out, "/session/new")?;
    flags_are(
        &out,
        "session_token",
        &["expires", "max-age", "path=/", "samesite=lax"],
    )?;
    redirect_to(&browser.get("/accounts")?, "/session/new")
}

fn github(env: &Env) -> Outcome {
    let mut browser = Browser::new(env);
    page(&browser.get("/session/new")?)?;
    redirect_to(
        &browser.form("POST", "/session/github", "")?,
        "/session/new",
    )?;
    redirect_to(
        &browser.get("/session/github/start?code=not-pending")?,
        "/session/new",
    )?;
    redirect_to(
        &browser.get("/session/github?code=x&state=y")?,
        "/session/new",
    )?;

    let ws = env.workspace()?;
    // Approving needs the identity the callback stored in this browser.
    let code = Uuid::new_v4().simple().to_string();
    env.exec(
        sqlx::query("INSERT INTO pending_sign_ins (code, device_name, expires_at, created_at, updated_at) VALUES ($1, 'Laptop', now() + interval '10 minutes', now(), now())")
            .bind(&code),
    )?;
    redirect_to(
        &browser.form("POST", "/session/github/confirm", "approve=1")?,
        "/session/new",
    )?;
    let completed = env.exec(
        sqlx::query("SELECT 1 FROM pending_sign_ins WHERE code = $1 AND identity_id IS NULL AND error IS NULL")
            .bind(&code),
    )?;
    if completed != 1 {
        return Err("a confirm with no callback should leave the pending sign-in alone".into());
    }

    let github_id = Uuid::new_v4().simple().to_string();
    env.exec(
        sqlx::query("UPDATE identities SET github_id = $2, github_login = 'kim' WHERE id = $1")
            .bind(ws.identity_id)
            .bind(github_id),
    )?;
    let mut kim = Browser::new(env);
    kim.bearer = Some(ws.token.clone());
    page(&kim.get("/accounts/new")?)?;
    let away = kim.form("DELETE", "/session/github", "return_to=%2F%2Fevil.example")?;
    redirect_to(&away, "/accounts")?;
    let back = kim.form("DELETE", "/session/github", "return_to=%2Fsettings")?;
    redirect_to(&back, "/settings")?;
    let linked = env.exec(
        sqlx::query(
            "SELECT 1 FROM identities WHERE id = $1 AND github_id IS NULL AND github_login IS NULL",
        )
        .bind(ws.identity_id),
    )?;
    if linked != 1 {
        return Err("DELETE /session/github should clear github_id and github_login".into());
    }
    Ok(())
}

/// Without Google credentials every Google route turns the browser back,
/// and a callback with no request of this browser's links nothing.
fn google(env: &Env) -> Outcome {
    let mut browser = Browser::new(env);
    page(&browser.get("/session/new")?)?;
    redirect_to(
        &browser.form("POST", "/session/google", "")?,
        "/session/new",
    )?;
    redirect_to(
        &browser.get("/session/google/start?code=not-pending")?,
        "/session/new",
    )?;
    redirect_to(
        &browser.get("/session/google?code=x&state=y")?,
        "/session/new",
    )?;
    redirect_to(
        &browser.form("POST", "/session/google/confirm", "approve=1")?,
        "/session/new",
    )?;
    let ws = env.workspace()?;
    env.exec(
        sqlx::query(
            "UPDATE identities SET google_sub = $2, google_email = 'kim@gmail.com' WHERE id = $1",
        )
        .bind(ws.identity_id)
        .bind(Uuid::new_v4().simple().to_string()),
    )?;
    let mut kim = Browser::new(env);
    kim.bearer = Some(ws.token.clone());
    page(&kim.get("/accounts/new")?)?;
    let back = kim.form("DELETE", "/session/google", "return_to=%2Fsettings")?;
    redirect_to(&back, "/settings")?;
    let unlinked = env.exec(
        sqlx::query(
            "SELECT 1 FROM identities WHERE id = $1 AND google_sub IS NULL AND google_email IS NULL",
        )
        .bind(ws.identity_id),
    )?;
    if unlinked != 1 {
        return Err("DELETE /session/google should clear google_sub and google_email".into());
    }
    Ok(())
}

fn passkey(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let mut key = Authenticator::new(0)?;
    env.exec(
        sqlx::query(
            "INSERT INTO passkeys (identity_id, external_id, public_key, sign_count, name, created_at, updated_at) \
             VALUES ($1, $2, $3, 0, 'Contract key', now(), now())",
        )
        .bind(ws.identity_id)
        .bind(key.credential_id())
        .bind(URL_SAFE_NO_PAD.encode(key.cose_key())),
    )?;
    let mut browser = Browser::new(env);
    page(&browser.get("/session/new")?)?;
    let options = browser.json("/session/passkey/options", json!({}))?;
    status(&options, 200)?;
    options.same("/userVerification", json!("required"))?;
    options.same("/rpId", json!(super::authenticator::RP_ID))?;
    options.same("/timeout", json!(300000))?;
    options.same("/allowCredentials", json!([]))?;
    let challenge = options
        .at("/challenge")
        .as_str()
        .ok_or("the options carry no challenge")?
        .to_string();
    let signed_in = browser.json(
        "/session/passkey",
        json!({ "credential": key.get(&challenge) }),
    )?;
    status(&signed_in, 200)?;
    signed_in.same("/redirect", json!("/accounts"))?;
    flags_are(
        &signed_in,
        "session_token",
        &["expires", "httponly", "path=/", "samesite=lax"],
    )?;
    let counted = env.exec(
        sqlx::query("SELECT 1 FROM passkeys WHERE external_id = $1 AND sign_count = 1")
            .bind(key.credential_id()),
    )?;
    if counted != 1 {
        return Err("a passkey sign-in should store the new sign count".into());
    }
    redirect_to(
        &browser.get("/accounts")?,
        &format!("/{}/start", ws.account_id),
    )?;

    let mut stranger = Browser::new(env);
    page(&stranger.get("/session/new")?)?;
    let options = stranger.json("/session/passkey/options", json!({}))?;
    let challenge = options.at("/challenge").as_str().unwrap_or_default();
    let unknown = Authenticator::new(0)?.get(challenge);
    stranger
        .json("/session/passkey", json!({ "credential": unknown }))?
        .refused(422, "That passkey did not verify.")
}

/// Rails checks these too outside its test environment.
/// `GET /session/new?return_to=` keeps a path inside a workspace's web app,
/// so signing in goes back to it; anything else signs in to the workspace
/// list. A bearer token is checked before the session cookie.
fn return_to_web_app(env: &Env) -> Outcome {
    let (identity, user, email, _) = env.identity("signin", Some("Ana"))?;
    let account = env.account("Ana's workspace", user.ok_or("a user")?)?;
    let (code, proof) = known_code(env, identity)?;
    let settings = format!("/{account}/app/settings/ai");
    let mut browser = Browser::new(env);
    page(&browser.get(&format!("/session/new?return_to={}", encode(&settings)))?)?;
    let signed_in = browser.form(
        "POST",
        "/session/magic_link",
        &format!("code={code}&email={}&proof={proof}", encode(&email)),
    )?;
    redirect_to(&signed_in, &settings)?;

    // Signed in already, the page goes straight to a path it keeps.
    for kept in [
        format!("/{account}/app"),
        format!("/{account}/app/today/a%20b"),
    ] {
        let resp = browser.get(&format!("/session/new?return_to={}", encode(&kept)))?;
        redirect_to(&resp, &kept)?;
    }
    for refused in [
        "//evil.example/x/app".to_string(),
        "https://evil.example/x/app".to_string(),
        format!("/{account}/apps"),
        format!("/{account}/app?x=1"),
        format!("/{account}/app/../accounts/new"),
        format!("/{account}/app/%2e%2E/accounts/new"),
        format!("/{account}/app/.%2e"),
        format!("/{account}/app/today\nx"),
    ] {
        let resp = browser.get(&format!("/session/new?return_to={}", encode(&refused)))?;
        redirect_to(&resp, "/accounts")
            .map_err(|e| format!("return_to {refused:?} was kept: {e}"))?;
    }

    // A bearer token wins over the cookie, and a bad one never falls back
    // to it.
    let start = format!("/{account}/start");
    let app = format!("/{account}/app");
    redirect_to(&browser.get(&start)?, &app)?;
    let stranger = env.workspace()?;
    browser.bearer = Some(stranger.token.clone());
    redirect_to(&browser.get(&start)?, "/accounts")?;
    browser.bearer = Some("not-a-token".into());
    status(&browser.get(&start)?, 401)
}

/// The web app needs an unrestricted session, so a cookie whose session is
/// limited to a workspace gets the sign-in form at /session/new, not a
/// redirect back to the app that sent it there.
fn restricted_session_gets_the_form(env: &Env) -> Outcome {
    let (identity, user, email, _) = env.identity("signin", Some("Ana"))?;
    let account = env.account("Ana's workspace", user.ok_or("a user")?)?;
    let (code, proof) = known_code(env, identity)?;
    let app = format!("/{account}/app");
    let mut browser = Browser::new(env);
    page(&browser.get("/session/new")?)?;
    browser.form(
        "POST",
        "/session/magic_link",
        &format!("code={code}&email={}&proof={proof}", encode(&email)),
    )?;
    status(&browser.get(&app)?, 200)?;
    env.exec(
        sqlx::query(
            "UPDATE sessions SET account_id = $2 WHERE identity_id = $1 AND kind = 'browser'",
        )
        .bind(identity)
        .bind(account),
    )?;
    redirect_to(&browser.get(&app)?, "/session/new")?;
    page(&browser.get("/session/new")?)
        .map_err(|e| format!("a restricted session was sent back to the app: {e}"))
}

/// A query value, percent-encoded.
pub(super) fn encode(value: &str) -> String {
    value
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn csrf(env: &Env) -> Outcome {
    let mut browser = Browser::new(env);
    page(&browser.get("/session/new")?)?;
    let token = browser
        .csrf
        .take()
        .ok_or("the page carries no CSRF token")?;
    status(
        &browser.form("POST", "/session", "email_address=not-an-address")?,
        422,
    )?;
    let form = format!("authenticity_token={token}&email_address=not-an-address");
    redirect_to(&browser.form("POST", "/session", &form)?, "/session/new")?;
    let cookies = browser.jar.header();
    let foreign = env.call_out(
        "POST",
        "/session",
        &[
            ("User-Agent", USER_AGENT),
            ("Cookie", &cookies),
            ("Origin", "http://evil.example"),
            ("X-CSRF-Token", &token),
        ],
        None,
    )?;
    status(&foreign, 422)?;
    let refused = browser.json("/session/passkey/options", json!({}))?;
    status(&refused, 422)?;
    refused.same("/error", json!("Unprocessable Content"))
}
