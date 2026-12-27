//! Health, sign-in, tokens and how a request finds its workspace.
use aquamarine_contract::{Body, Env, Outcome, Resp, id_of, mail};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::{Case, case, run_job};

pub const CASES: &[Case] = &[
    case("auth/health", health),
    case("auth/version", version),
    case("auth/request-id", request_id),
    case("auth/cors", cors),
    case("auth/server", server),
    case("auth/refuses-missing-and-unknown-tokens", unknown_tokens),
    case("auth/refuses-expired-tokens", expired),
    case("auth/refuses-key-tokens-in-the-query", token_in_query),
    case("auth/profile-incomplete", profile_incomplete),
    case("auth/no-workspace", no_workspace),
    case("auth/one-workspace-needs-no-header", default_workspace),
    case("auth/refuses-other-workspaces", other_workspace),
    case("auth/read-scopes", scopes),
    case("auth/write-scopes", write_scopes),
    case("auth/scoped-token-stays-in-its-workspace", bound_token),
    case("auth/key-token-reaches-only-records", key_token),
    case("auth/session-code", session_code),
    case("auth/session-code-mails-the-code", session_code_mail),
    case("auth/session-code-link-lockout", session_code_link_lockout),
    case("auth/session-create", session_create),
    case("auth/session-create-scoped", session_create_scoped),
    case("auth/session-github-web", github_web),
    case("auth/session-github-web-token", github_web_token),
    case("auth/session-destroy", session_destroy),
    case("auth/profile-create", profile_create),
    case("auth/accounts-create-and-destroy", accounts),
    case(
        "auth/session-code-refuses-bad-addresses",
        session_code_invalid,
    ),
    case("auth/session-github-device-not-set-up", github_device),
    case(
        "auth/session-github-web-token-hands-over-once",
        github_web_handover,
    ),
    case("auth/profile-checks-and-invitations", profile_rules),
    case("auth/accounts-guard-live-publications", accounts_guard),
    case("auth/accounts-rename-managers-only", accounts_rename),
    case("auth/clean-up-keeps-addresses", clean_up),
];

/// The daily clean-up keeps an address that signed in without making an
/// account, and one on the launch list, however old they are.
fn clean_up(env: &Env) -> Outcome {
    let email = format!("old-{}@contract.test", Uuid::new_v4().simple());
    env.exec(
        sqlx::query(
            "INSERT INTO identities (email_address, created_at, updated_at) \
             VALUES ($1, now() - interval '800 days', now())",
        )
        .bind(&email),
    )?;
    env.exec(
        sqlx::query(
            "INSERT INTO launch_signups (email_address, created_at) \
             VALUES ($1, now() - interval '800 days')",
        )
        .bind(&email),
    )?;
    run_job(env, "SessionCleanupJob", json!({}))?;
    let kept: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT (SELECT count(*) FROM identities WHERE email_address = $1) \
             + (SELECT count(*) FROM launch_signups WHERE email_address = $1)",
        )
        .bind(&email),
    )?;
    env.exec(sqlx::query("DELETE FROM launch_signups WHERE email_address = $1").bind(&email))?;
    if kept != 2 {
        return Err(format!("{kept} of the 2 addresses were kept"));
    }
    Ok(())
}

fn health(env: &Env) -> Outcome {
    env.call_raw("GET", "/up")?.status(200)
}

/// No token needed: a bug report reads it from a signed-out page too.
fn version(env: &Env) -> Outcome {
    let resp = env.call_raw("GET", "/version")?;
    resp.status(200)?;
    let text = |key: &str| {
        resp.at(&format!("/{key}"))
            .as_str()
            .is_some_and(|s| !s.is_empty())
    };
    if !text("version") || !text("commit") {
        return Err(format!("version and commit missing: {:?}", resp.body));
    }
    for key in ["built_at", "web_commit"] {
        let value = resp.at(&format!("/{key}"));
        if !(value.is_null() || value.is_string()) {
            return Err(format!("{key} is neither null nor text: {value}"));
        }
    }
    if resp.header("cache-control") != Some("no-store") {
        return Err("/version may be cached".into());
    }
    let header = format!(
        "{}+{}",
        resp.body["version"].as_str().unwrap_or_default(),
        resp.body["commit"].as_str().unwrap_or_default()
    );
    if resp.header("x-aquamarine-version") != Some(header.as_str()) {
        return Err(format!(
            "x-aquamarine-version is {:?}, not {header}",
            resp.header("x-aquamarine-version")
        ));
    }
    Ok(())
}

/// A plain caller id comes back as sent; anything else is replaced, so a
/// header or log line cannot be forged through it.
fn request_id(env: &Env) -> Outcome {
    let id_of = |sent: &[(&str, &str)]| -> Result<String, String> {
        let resp = env.call_out("GET", "/up", sent, None)?;
        resp.header("x-request-id")
            .map(str::to_string)
            .ok_or_else(|| "no x-request-id".to_string())
    };
    let echoed = id_of(&[("X-Request-Id", "contract-1a2b:3c")])?;
    if echoed != "contract-1a2b:3c" {
        return Err(format!("x-request-id is {echoed}, not the caller's"));
    }
    let made = id_of(&[])?;
    if Uuid::parse_str(&made).is_err() {
        return Err(format!("made x-request-id {made} is not a uuid"));
    }
    if made == id_of(&[])? {
        return Err("two requests got the same x-request-id".into());
    }
    let replaced = id_of(&[("X-Request-Id", "two words")])?;
    if replaced == "two words" || Uuid::parse_str(&replaced).is_err() {
        return Err(format!("unsafe x-request-id was kept: {replaced}"));
    }
    // API errors answer with one too.
    let refused = env.call("GET", "/tasks", None, None, Body::None)?;
    refused.status(401)?;
    let missing = env.call("GET", "/no-such-route", None, None, Body::None)?;
    missing.status(404)?;
    for resp in [&refused, &missing] {
        if resp.header("x-request-id").is_none() || resp.header("x-aquamarine-version").is_none() {
            return Err(format!(
                "{} has no x-request-id or x-aquamarine-version",
                resp.path
            ));
        }
    }
    Ok(())
}

/// rack-cors as config/initializers/cors.rb set it up: the desktop app and
/// the browser extension call the API from their own origins.
fn cors(env: &Env) -> Outcome {
    const ORIGIN: (&str, &str) = ("Origin", "tauri://localhost");
    const EXPOSE: &str = "X-Aquamarine-Cursor, Content-Disposition, x-request-id, x-aquamarine-version, WWW-Authenticate";
    let expect = |resp: &Resp, pairs: &[(&str, Option<&str>)]| -> Outcome {
        for (name, value) in pairs {
            if resp.header(name) != *value {
                return Err(format!(
                    "{}: {name} is {:?}, not {value:?}",
                    resp.path,
                    resp.header(name)
                ));
            }
        }
        Ok(())
    };
    let preflight = env.call_out(
        "OPTIONS",
        "/api/v1/tasks",
        &[
            ORIGIN,
            ("Access-Control-Request-Method", "PATCH"),
            (
                "Access-Control-Request-Headers",
                "authorization, content-type, x-aquamarine-account",
            ),
        ],
        None,
    )?;
    preflight.status(200)?;
    expect(
        &preflight,
        &[
            ("access-control-allow-origin", Some("*")),
            (
                "access-control-allow-methods",
                Some("GET, POST, PATCH, PUT, DELETE, OPTIONS"),
            ),
            (
                "access-control-allow-headers",
                Some("authorization, content-type, x-aquamarine-account"),
            ),
            ("access-control-max-age", Some("7200")),
            ("access-control-allow-credentials", None),
        ],
    )?;
    // A method the path does not allow gets no CORS headers.
    let refused = env.call_out(
        "OPTIONS",
        "/version",
        &[ORIGIN, ("Access-Control-Request-Method", "POST")],
        None,
    )?;
    expect(&refused, &[("access-control-allow-origin", None)])?;

    let api = env.call_out("GET", "/api/v1/tasks", &[ORIGIN], None)?;
    api.status(401)?;
    let version = env.call_out("GET", "/version", &[ORIGIN], None)?;
    version.status(200)?;
    for resp in [&api, &version] {
        expect(
            resp,
            &[
                ("access-control-allow-origin", Some("*")),
                ("access-control-expose-headers", Some(EXPOSE)),
            ],
        )?;
    }
    // Without an Origin, no CORS headers.
    let plain = env.call_out("GET", "/version", &[], None)?;
    expect(&plain, &[("access-control-allow-origin", None)])?;

    for path in ["/session/new", "/up"] {
        let resp = env.call_out("GET", path, &[ORIGIN], None)?;
        expect(
            &resp,
            &[
                ("access-control-allow-origin", None),
                ("access-control-expose-headers", None),
            ],
        )?;
    }
    Ok(())
}

fn server(env: &Env) -> Outcome {
    let resp = env.call("GET", "/server", None, None, Body::None)?;
    env.expect(&resp, "server_show")?;
    resp.same("/name", json!("Aquamarine"))
}

fn unknown_tokens(env: &Env) -> Outcome {
    env.call("GET", "/me", None, None, Body::None)?
        .refused(401, "unauthenticated")?;
    env.call("GET", "/me", Some("nope"), None, Body::None)?
        .refused(401, "unauthenticated")?;
    let resp = env.call("GET", "/me", Some("aqm_nope"), None, Body::None)?;
    env.expect(&resp, "unauthenticated")?;
    resp.refused(401, "unauthenticated")
}

fn expired(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let token = format!("{}", Uuid::new_v4().simple());
    env.exec(
        sqlx::query("INSERT INTO sessions (identity_id, token, kind, expires_at, created_at, updated_at) VALUES ($1, $2, 'device', now() - interval '1 minute', now(), now())")
            .bind(ws.identity_id)
            .bind(aquamarine_contract::token_digest(&token)),
    )?;
    env.call("GET", "/me", Some(&token), None, Body::None)?
        .refused(401, "unauthenticated")?;
    // A browser session lapses after 30 days even without an expiry.
    let browser = format!("{}", Uuid::new_v4().simple());
    env.exec(
        sqlx::query("INSERT INTO sessions (identity_id, token, kind, created_at, updated_at) VALUES ($1, $2, 'browser', now() - interval '31 days', now())")
            .bind(ws.identity_id)
            .bind(aquamarine_contract::token_digest(&browser)),
    )?;
    env.call("GET", "/me", Some(&browser), None, Body::None)?
        .refused(401, "unauthenticated")
}

fn token_in_query(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.get("/me?token=aqm_anything")?.refused(
        400,
        "send the token in the Authorization header, not the URL",
    )
}

fn profile_incomplete(env: &Env) -> Outcome {
    let (_, _, _, token) = env.identity("noprofile", None)?;
    env.call("GET", "/me", Some(&token), None, Body::None)?
        .refused(403, "profile incomplete")
}

fn no_workspace(env: &Env) -> Outcome {
    let (_, _, _, token) = env.identity("homeless", Some("Hal"))?;
    env.call("GET", "/projects", Some(&token), None, Body::None)?
        .refused(403, "no workspace")
}

fn default_workspace(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let resp = env.call("GET", "/me", Some(&ws.token), None, Body::None)?;
    resp.status(200)?;
    resp.same("/account/id", json!(ws.account()))?;
    // With two, the oldest is the default.
    env.exec(
        sqlx::query("UPDATE accounts SET created_at = now() - interval '1 day' WHERE id = $1")
            .bind(ws.account_id),
    )?;
    env.account("Second", ws.user_id)?;
    env.call("GET", "/me", Some(&ws.token), None, Body::None)?
        .same("/account/id", json!(ws.account()))
}

fn other_workspace(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let other = env.workspace()?;
    env.call(
        "GET",
        "/me",
        Some(&ws.token),
        Some(&other.account()),
        Body::None,
    )?
    .refused(404, "not found")?;
    env.call(
        "GET",
        "/projects",
        Some(&ws.token),
        Some("not-a-uuid"),
        Body::None,
    )?
    .refused(404, "not found")
}

fn scopes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let account = ws.account();
    let tasks = ws.scoped(&["read:tasks"])?;
    let resp = env.call("GET", "/me", Some(&tasks), Some(&account), Body::None)?;
    resp.refused(403, "scope read:workspace required")?;
    resp.same("/scopes", json!(["read:workspace"]))?;
    env.call("GET", "/projects", Some(&tasks), Some(&account), Body::None)?
        .same("/scopes", json!(["read:projects"]))?;

    let projects = ws.scoped(&["read:projects"])?;
    env.call(
        "GET",
        "/projects",
        Some(&projects),
        Some(&account),
        Body::None,
    )?
    .status(200)?;
    let none = ws.scoped(&[])?;
    env.call("GET", "/projects", Some(&none), Some(&account), Body::None)?
        .status(403)
}

fn write_scopes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let account = ws.account();
    let projects = ws.scoped(&["read:projects"])?;
    let body = json!({ "name": "No" });
    env.call(
        "POST",
        "/projects",
        Some(&projects),
        Some(&account),
        Body::Json(&body),
    )?
    .refused(403, "scope write:projects required")?;
    let writer = ws.scoped(&["write:projects"])?;
    env.call(
        "POST",
        "/projects",
        Some(&writer),
        Some(&account),
        Body::Json(&body),
    )?
    .status(201)?;
    env.call(
        "GET",
        "/projects",
        Some(&writer),
        Some(&account),
        Body::None,
    )?
    .status(403)
}

fn bound_token(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let second = env.account("Second", ws.user_id)?;
    let bound = env.session(
        ws.identity_id,
        Some(&["read:projects"]),
        Some(ws.account_id),
    )?;
    env.call("GET", "/projects", Some(&bound), None, Body::None)?
        .status(200)?;
    env.call(
        "GET",
        "/projects",
        Some(&bound),
        Some(&second.to_string()),
        Body::None,
    )?
    .refused(404, "not found")?;
    env.call(
        "GET",
        "/projects",
        Some(&ws.token),
        Some(&second.to_string()),
        Body::None,
    )?
    .status(200)
}

fn key_token(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let secret = Uuid::new_v4().as_bytes().repeat(2);
    let digest: String = Sha256::digest(&secret)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let id = env.insert(
        sqlx::query("INSERT INTO sessions (identity_id, token, kind, scopes, account_id, secret_digest, expires_at, created_at, updated_at) VALUES ($1, $2, 'device', $3, $4, $5, now() + interval '30 days', now(), now()) RETURNING id")
            .bind(ws.identity_id)
            .bind(Uuid::new_v4().simple().to_string())
            .bind(vec!["read:notes".to_string()])
            .bind(ws.account_id)
            .bind(digest),
    )?;
    let token = format!("aqm_{id}.{}", URL_SAFE_NO_PAD.encode(&secret));
    env.call("GET", "/me", Some(&token), None, Body::None)?
        .refused(
            403,
            "a token that carries keys reaches only pages, calendar events and extension records",
        )?;
    // The same session's plain token column is not a way in.
    let wrong = format!("aqm_{id}.{}", URL_SAFE_NO_PAD.encode([7u8; 32]));
    env.call("GET", "/me", Some(&wrong), None, Body::None)?
        .refused(401, "unauthenticated")
}

fn session_code(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let body = json!({ "email_address": ws.email });
    let resp = env.call("POST", "/session/code", None, None, Body::Json(&body))?;
    env.expect(&resp, "session_code")
}

/// Someone who asks for a code for another person's address and burns it
/// with ten wrong guesses through their own `pending` locks only that way
/// in: the link the person was sent still signs in with the code. Ten wrong
/// guesses with the link's proof lock only the link, and the requester's
/// `pending` still works.
fn session_code_link_lockout(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    // Each request names its own client address, so that only the limits
    // counted by email address, code and token apply.
    let post = |path: &str, body: Value, n: u8| {
        env.call_out(
            "POST",
            path,
            &[
                ("Accept", "application/json"),
                ("Content-Type", "application/json"),
                ("X-Forwarded-For", &format!("198.51.100.{n}")),
            ],
            Some(body.to_string().as_bytes()),
        )
    };
    // A code for the address: the requester's `pending`, and the code and
    // the link's proof from the message.
    let request = |n: u8| -> Result<(String, String, String), String> {
        mail::forget(&ws.email);
        env.exec(
            sqlx::query(
                "UPDATE magic_links SET created_at = created_at - interval '2 minutes' \
                 WHERE identity_id = $1",
            )
            .bind(ws.identity_id),
        )?;
        let asked = post(
            "/api/v1/session/code",
            json!({ "email_address": ws.email }),
            n,
        )?;
        asked.status(202)?;
        let pending = asked
            .at("/pending")
            .as_str()
            .ok_or("no pending token")?
            .to_string();
        let sent = mail::to(&ws.email)?;
        let code = sent
            .subject
            .rsplit(' ')
            .next()
            .unwrap_or_default()
            .to_string();
        let proof = sent
            .text
            .split("&proof=")
            .nth(1)
            .and_then(|rest| rest.split_whitespace().next())
            .ok_or("the message has no link proof")?
            .to_string();
        Ok((pending, code, proof))
    };
    let guess = |code: &str, pending: &str, n: u8| {
        post(
            "/api/v1/session",
            json!({ "code": code, "email_address": ws.email, "device_name": "Phone", "pending": pending }),
            n,
        )
    };
    let wrong = "That code is not right. Check it and try again.";
    let locked = "Too many wrong codes. Request a new code.";

    let (pending, code, proof) = request(1)?;
    for n in 10..20 {
        guess("ZZZZZZZZ", &pending, n)?.refused(401, wrong)?;
    }
    guess(&code, &pending, 20)?.refused(401, locked)?;
    guess(&code, &proof, 21)?.status(201)?;

    let (pending, code, proof) = request(2)?;
    for n in 30..40 {
        guess("ZZZZZZZZ", &proof, n)?.refused(401, wrong)?;
    }
    guess(&code, &proof, 40)?.refused(401, locked)?;
    guess(&code, &pending, 41)?.status(201)?;
    Ok(())
}

/// The emailed code is the one the server stored, in the subject, the text
/// and the HTML, with a link that opens it. Mismatches name the part only:
/// the message carries a live code.
fn session_code_mail(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let body = json!({ "email_address": ws.email });
    let asked = env.call("POST", "/session/code", None, None, Body::Json(&body))?;
    asked.status(202)?;
    let first_pending = asked
        .at("/pending")
        .as_str()
        .ok_or("no pending token")?
        .to_string();
    let stored: String = env.scalar(
        sqlx::query_scalar(
            "SELECT code FROM magic_links WHERE identity_id = $1 ORDER BY created_at DESC LIMIT 1",
        )
        .bind(ws.identity_id),
    )?;
    let sent = mail::to(&ws.email)?;
    let code = sent
        .subject
        .rsplit(' ')
        .next()
        .unwrap_or_default()
        .to_string();
    if code.len() != 8 || stored.contains(&code) {
        return Err("the code should be 8 characters and stored encrypted".into());
    }
    // The origin comes from AQUAMARINE_HOST and friends, which differ by
    // setup, and the proof from the at-rest key.
    let link = format!(
        "/session/magic_link/{code}?email={}&proof=",
        ws.email.replace('@', "%40")
    );
    let html_link = link.replace('&', "&amp;");
    let checks = [
        ("recipient", sent.to.contains(&ws.email)),
        (
            "subject",
            sent.subject == format!("Your Aquamarine sign-in code: {code}"),
        ),
        (
            "text",
            sent.text.contains(&format!("Your sign-in code is {code}."))
                && sent.text.contains("Open Aquamarine: http")
                && sent.text.contains(&link)
                && sent.text.contains("expires in 15 minutes"),
        ),
        (
            "html",
            sent.html.contains(&format!("<strong>{code}</strong>"))
                && sent.html.contains(&html_link)
                && sent.html.contains("\">Open Aquamarine</a>"),
        ),
    ];
    if let Some((part, _)) = checks.iter().find(|(_, ok)| !ok) {
        return Err(format!(
            "the sign-in message's {part} is not as Rails writes it"
        ));
    }
    // Each request names its own client address, as a proxy would, so the
    // per-network sign-in limit stays out of the way: the limits here are
    // counted by email address.
    let send = |email: &str, n: u8| {
        let sent = json!({ "email_address": email });
        env.call_out(
            "POST",
            "/api/v1/session/code",
            &[
                ("Accept", "application/json"),
                ("Content-Type", "application/json"),
                ("X-Forwarded-For", &format!("203.0.113.{}", 30 + n)),
            ],
            Some(sent.to_string().as_bytes()),
        )
    };
    // Moves this address's codes back in time, as if the wait had passed.
    let wait = |email: &str| {
        env.exec(
            sqlx::query(
                "UPDATE magic_links SET created_at = magic_links.created_at - interval '2 minutes' \
                 FROM identities WHERE identities.id = magic_links.identity_id \
                 AND identities.email_address = $1",
            )
            .bind(email.to_string()),
        )
    };
    let too_soon = "A code was sent to this address less than a minute ago. Wait a minute, then request another.";
    let too_many = "Too many codes were sent to this address in the last hour. Use the last one sent, or try again later.";
    mail::forget(&ws.email);
    send(&ws.email, 0)?.refused(429, too_soon)?;
    // An address with no account gets the same answers.
    let nobody = format!("nobody-{}@contract.test", Uuid::new_v4().simple());
    send(&nobody, 1)?.status(202)?;
    send(&nobody, 2)?.refused(429, too_soon)?;
    wait(&ws.email)?;
    let pending = |resp: Resp| -> Result<String, String> {
        resp.status(202)?;
        Ok(resp
            .at("/pending")
            .as_str()
            .ok_or("no pending token")?
            .to_string())
    };
    let second_pending = pending(send(&ws.email, 3)?)?;
    // Each guess comes from its own client address: wrong guesses are
    // counted by email address and pending token, not by network.
    let guess = |code: &str, pending: &str, n: u8| {
        let sent = json!({ "code": code, "email_address": ws.email, "device_name": "Phone", "pending": pending });
        env.call_out(
            "POST",
            "/api/v1/session",
            &[
                ("Accept", "application/json"),
                ("Content-Type", "application/json"),
                ("X-Forwarded-For", &format!("203.0.113.{}", 100 + n)),
            ],
            Some(sent.to_string().as_bytes()),
        )
    };
    let latest = || -> Result<String, String> {
        Ok(mail::to(&ws.email)?
            .subject
            .rsplit(' ')
            .next()
            .unwrap_or_default()
            .to_string())
    };
    let second = latest()?;
    if second == code {
        return Err("the second sign-in message carries the first code".into());
    }
    // The address has live codes, so a guess without their token is sent
    // to the emailed link rather than told the code expired.
    let elsewhere = "Open the link in the email to sign in on this device, or ask for a new code.";
    let wrong = "That code is not right. Check it and try again.";
    // A request without `pending` at all, as an app from before it sends,
    // is refused and counts against no code (checked below).
    for code in ["ZZZZZZZZ", second.as_str()] {
        let sent = json!({ "code": code, "email_address": ws.email, "device_name": "Phone" });
        env.call_out(
            "POST",
            "/api/v1/session",
            &[
                ("Accept", "application/json"),
                ("Content-Type", "application/json"),
                ("X-Forwarded-For", "203.0.113.90"),
            ],
            Some(sent.to_string().as_bytes()),
        )?
        .refused(401, elsewhere)?;
    }
    // The right code is refused without its own token: with none, with a
    // made-up one, or with the other code's token, which it counts against.
    guess(&second, "", 0)?.refused(401, elsewhere)?;
    guess(&second, "made-up", 1)?.refused(401, elsewhere)?;
    guess(&second, &first_pending, 2)?.refused(401, wrong)?;
    // A new code leaves the one the person already holds working.
    guess(&code, &first_pending, 3)?.status(201)?;

    // Someone who knows the address but holds no token guesses as often as
    // they like and ends nothing.
    for n in 4..=14 {
        guess("ZZZZZZZZ", "", n)?.refused(401, elsewhere)?;
    }
    // Someone who asks for a code of their own ends only that one: ten
    // wrong guesses with its token, and its right value is refused too.
    mail::forget(&ws.email);
    wait(&ws.email)?;
    let third_pending = pending(send(&ws.email, 4)?)?;
    let third = latest()?;
    for n in 15..=24 {
        guess("ZZZZZZZZ", &third_pending, n)?.refused(401, wrong)?;
    }
    guess(&third, &third_pending, 25)?.refused(401, "Too many wrong codes. Request a new code.")?;
    let counted: i32 = env.scalar(
        sqlx::query_scalar(
            "SELECT wrong_guesses FROM magic_links \
             WHERE pending_digest = encode(sha256(convert_to($1, 'UTF8')), 'hex')",
        )
        .bind(second_pending.clone()),
    )?;
    if counted != 0 {
        return Err(format!(
            "the person's code took {counted} wrong guesses made with no token or another's"
        ));
    }
    guess(&second, &second_pending, 26)?.status(201)?;

    // Five codes an hour: the first three and two more.
    let mut fifth = (String::new(), String::new());
    for n in 5..=6 {
        mail::forget(&ws.email);
        wait(&ws.email)?;
        let token = pending(send(&ws.email, n)?)?;
        fifth = (latest()?, token);
    }
    wait(&ws.email)?;
    send(&ws.email, 7)?.refused(429, too_many)?;
    guess(&third, &third_pending, 27)?.status(401)?;
    guess(&fifth.0, &fifth.1, 28)?.status(201)
}

fn session_create(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (code, pending) = super::signin::known_code(env, ws.identity_id)?;
    // A code only works with the address it was sent to.
    for email in [None, Some("someone-else@contract.test")] {
        let body = json!({ "code": code, "email_address": email, "device_name": "Phone", "pending": pending });
        env.call("POST", "/session", None, None, Body::Json(&body))?
            .refused(401, "That code has expired. Request a new one.")?;
    }
    // A name that would pass for a workflow's is refused before the code
    // is spent. It comes from its own client address so that the other
    // cases' sign-ins stay under this address's limit.
    let workflow = json!({ "code": code, "email_address": ws.email, "device_name": "Workflow: Tidy", "scopes": ["read:tasks"], "pending": pending });
    env.call_out(
        "POST",
        "/api/v1/session",
        &[
            ("Accept", "application/json"),
            ("Content-Type", "application/json"),
            ("X-Forwarded-For", "203.0.113.70"),
        ],
        Some(workflow.to_string().as_bytes()),
    )?
    .refused(422, "A token's name can't start with \"Workflow:\"")?;
    let body = json!({ "code": code.to_lowercase(), "email_address": ws.email.to_uppercase(), "device_name": "Phone", "pending": pending });
    let resp = env.call("POST", "/session", None, None, Body::Json(&body))?;
    env.expect(&resp, "session_create")?;
    resp.same("/user/name", json!("Kim"))?;
    resp.same("/accounts/0/id", json!(ws.account()))?;
    let token = resp.at("/token").as_str().ok_or("no token")?.to_string();
    env.call("GET", "/me", Some(&token), None, Body::None)?
        .status(200)?;
    // A code works once.
    env.call("POST", "/session", None, None, Body::Json(&body))?
        .refused(401, "That code has expired. Request a new one.")
}

/// A sign-in that names scopes gets a token limited to them, in the
/// workspace it names.
fn session_create_scoped(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let second = env.account("Second", ws.user_id)?.to_string();
    let other = env.workspace()?.account();
    let sign_in = |scopes: Value, account: &str| -> Result<Resp, String> {
        let (code, pending) = super::signin::known_code(env, ws.identity_id)?;
        let body = json!({ "code": code, "email_address": ws.email, "scopes": scopes, "account_id": account, "pending": pending });
        // A client address of its own keeps these sign-ins out of the other
        // cases' sign-in limit.
        env.call_out(
            "POST",
            "/api/v1/session",
            &[
                ("Accept", "application/json"),
                ("Content-Type", "application/json"),
                ("X-Forwarded-For", "203.0.113.60"),
            ],
            Some(body.to_string().as_bytes()),
        )
    };
    sign_in(json!(["read:tasks", "read:everything"]), &second)?.status(422)?;
    sign_in(json!(["read:tasks"]), &other)?.refused(404, "not found")?;

    let resp = sign_in(json!(["read:tasks", "write:tasks"]), &second)?;
    resp.status(201)?;
    let token = resp.at("/token").as_str().ok_or("no token")?.to_string();
    env.call("GET", "/tasks", Some(&token), None, Body::None)?
        .status(200)?;
    env.call("GET", "/projects", Some(&token), Some(&second), Body::None)?
        .refused(403, "scope read:projects required")?;
    env.call(
        "GET",
        "/tasks",
        Some(&token),
        Some(&ws.account()),
        Body::None,
    )?
    .refused(404, "not found")
}

fn session_code_invalid(env: &Env) -> Outcome {
    let body = json!({ "email_address": "not an address" });
    env.call("POST", "/session/code", None, None, Body::Json(&body))?
        .refused(422, "That email address does not look right.")?;
    // Rails' test environment renders the 400 as its debug page, so only
    // the status is compared.
    env.call("POST", "/session/code", None, None, Body::Json(&json!({})))?
        .status(400)
}

fn github_device(env: &Env) -> Outcome {
    env.call("POST", "/session/github/device", None, None, Body::None)?
        .refused(422, "GitHub sign-in is not set up on this server.")?;
    env.call(
        "POST",
        "/session/github/token",
        None,
        None,
        Body::Json(&json!({})),
    )?
    .status(400)?;
    let body = json!({ "device_code": "abc" });
    env.call(
        "POST",
        "/session/github/token",
        None,
        None,
        Body::Json(&body),
    )?
    .refused(401, "GitHub sign-in is not set up on this server.")
}

/// Pending sign-ins as the browser leaves them: unfinished, failed, or
/// finished with a device session.
fn github_web_handover(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let pending = |code: &str, error: Option<&str>, identity: Option<Uuid>| {
        env.exec(
            sqlx::query("INSERT INTO pending_sign_ins (code, device_name, error, identity_id, expires_at, created_at, updated_at) VALUES ($1, 'Laptop', $2, $3, now() + interval '10 minutes', now(), now())")
                .bind(code.to_string())
                .bind(error.map(str::to_string))
                .bind(identity),
        )
    };
    let poll = |code: &str| {
        let body = json!({ "code": code });
        env.call(
            "POST",
            "/session/github/web/token",
            None,
            None,
            Body::Json(&body),
        )
    };
    let expired = "That sign-in has expired. Try again.";
    let tag = Uuid::new_v4().simple().to_string();

    let waiting = format!("wait-{tag}");
    pending(&waiting, None, None)?;
    let resp = poll(&waiting)?;
    resp.status(202)?;
    resp.same("", json!({ "status": "pending" }))?;
    poll(&waiting)?.status(202)?;

    let failed = format!("fail-{tag}");
    pending(&failed, Some("GitHub did not accept the sign-in."), None)?;
    poll(&failed)?.refused(401, "GitHub did not accept the sign-in.")?;
    poll(&failed)?.refused(401, expired)?;

    let done = format!("done-{tag}");
    pending(&done, None, Some(ws.identity_id))?;
    let resp = poll(&done)?;
    resp.status(201)?;
    resp.same(
        "/user",
        json!({ "id": ws.user_id.to_string(), "name": "Kim" }),
    )?;
    resp.same(
        "/accounts",
        json!([{ "id": ws.account(), "name": "Kim's workspace", "onboarded": true }]),
    )?;
    let token = resp.body["token"].as_str().unwrap_or_default().to_string();
    let named: Option<String> = env.scalar(
        sqlx::query_scalar("SELECT max(name) FROM sessions WHERE token = $1")
            .bind(aquamarine_contract::token_digest(&token)),
    )?;
    if named.as_deref() != Some("Laptop") {
        return Err(format!("the handed-over token signs in as {named:?}"));
    }
    env.call("GET", "/me", Some(&token), None, Body::None)?
        .status(200)?;
    poll(&done)?.refused(401, expired)?;
    // A sign-in stored before names were checked hands over a token that
    // does not pass for a workflow's.
    let old = format!("old-{tag}");
    env.exec(
        sqlx::query("INSERT INTO pending_sign_ins (code, device_name, identity_id, expires_at, created_at, updated_at) VALUES ($1, 'Workflow: Tidy', $2, now() + interval '10 minutes', now(), now())")
            .bind(&old)
            .bind(ws.identity_id),
    )?;
    let token = poll(&old)?.body["token"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let named: Option<String> = env.scalar(
        sqlx::query_scalar("SELECT max(name) FROM sessions WHERE token = $1")
            .bind(aquamarine_contract::token_digest(&token)),
    )?;
    if named.as_deref() != Some("Device") {
        return Err(format!("an old pending sign-in's token is named {named:?}"));
    }
    poll("")?.status(400)
}

fn github_web(env: &Env) -> Outcome {
    let body = json!({ "device_name": "Phone" });
    let resp = env.call("POST", "/session/github/web", None, None, Body::Json(&body))?;
    env.expect(&resp, "session_github_web")
}

fn github_web_token(env: &Env) -> Outcome {
    let body = json!({ "code": "NOPE" });
    let resp = env.call(
        "POST",
        "/session/github/web/token",
        None,
        None,
        Body::Json(&body),
    )?;
    env.expect(&resp, "session_github_web_token")
}

fn session_destroy(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    env.call("DELETE", "/session", Some(&ws.token), None, Body::None)?
        .status(204)?;
    ws.get("/me")?.refused(401, "unauthenticated")?;
    // Signing out needs no scope.
    let scoped = ws.scoped(&[])?;
    env.call("DELETE", "/session", Some(&scoped), None, Body::None)?
        .status(204)
}

fn profile_create(env: &Env) -> Outcome {
    let (_, _, _, token) = env.identity("newcomer", None)?;
    let body = json!({ "name": "Noor", "timezone": "Europe/London", "workspace": " Studio " });
    let resp = env.call("POST", "/profile", Some(&token), None, Body::Json(&body))?;
    env.expect(&resp, "profile_create")?;
    resp.same("/user/name", json!("Noor"))?;
    let me = env.call("GET", "/me", Some(&token), None, Body::None)?;
    me.status(200)?;
    me.same("/account/preferences/timezone", json!("Europe/London"))?;
    me.same("/account/name", json!("Studio"))?;
    env.call("POST", "/profile", Some(&token), None, Body::Json(&body))?
        .refused(409, "profile already set up")
}

fn profile_rules(env: &Env) -> Outcome {
    let (identity, _, email, token) = env.identity("invitee", None)?;
    let scoped = env.session(identity, Some(&["write:workspace"]), None)?;
    let body = json!({ "name": "Ines", "timezone": "Europe/Paris" });
    env.call("POST", "/profile", Some(&scoped), None, Body::Json(&body))?
        .refused(403, "this token cannot use profiles")?;
    let blank = json!({ "name": " ", "timezone": "UTC" });
    env.call("POST", "/profile", Some(&token), None, Body::Json(&blank))?
        .refused(422, "Name can't be blank")?;

    // An invitation waiting for the address is accepted with the profile.
    let host = env.workspace()?;
    env.exec(
        sqlx::query("INSERT INTO invitations (account_id, email_address, token, created_at, updated_at) VALUES ($1, $2, $3, now(), now())")
            .bind(host.account_id)
            .bind(email)
            .bind(Uuid::new_v4().simple().to_string()),
    )?;
    let body = json!({ "name": "Ines", "timezone": "CEST" });
    let resp = env.call("POST", "/profile", Some(&token), None, Body::Json(&body))?;
    resp.status(201)?;
    let mut names = resp.pluck("/accounts", "name");
    names.sort_by_key(|v| v.to_string());
    if names != vec![json!("Ines's workspace"), json!("Kim's workspace")] {
        return Err(format!("profile accounts: {names:?}"));
    }
    // A timezone ActiveSupport does not know becomes UTC.
    let own = resp
        .pluck("/accounts", "id")
        .into_iter()
        .find(|id| *id != json!(host.account()))
        .ok_or("no own workspace")?;
    let me = env.call("GET", "/me", Some(&token), own.as_str(), Body::None)?;
    me.same("/account/preferences/timezone", json!("UTC"))
}

fn accounts_guard(env: &Env) -> Outcome {
    let (_, _, _, newcomer) = env.identity("noprofile", None)?;
    let body = json!({ "name": "Side" });
    env.call(
        "POST",
        "/accounts",
        Some(&newcomer),
        None,
        Body::Json(&body),
    )?
    .refused(403, "profile incomplete")?;
    let ws = env.workspace()?;
    ws.post("/accounts", json!({ "name": "" }))?
        .refused(422, "Name can't be blank")?;
    let side = ws.create("/accounts", json!({ "name": "Side" }))?;
    ws.delete(&format!("/accounts/{}", Uuid::new_v4()))?
        .refused(404, "not found")?;

    let side_id: Uuid = side.parse().map_err(|_| "bad id")?;
    let page = env.insert(
        sqlx::query("INSERT INTO pages (account_id, title, body, created_at, updated_at) VALUES ($1, 'Garden', '', now(), now()) RETURNING id")
            .bind(side_id),
    )?;
    let slug = format!("garden-{}", &Uuid::new_v4().simple().to_string()[..8]);
    env.exec(
        sqlx::query("INSERT INTO publications (account_id, page_id, slug, author_name, title, edited_at, published_at, created_at, updated_at) VALUES ($1, $2, $3, 'Kim', 'Garden', now(), now(), now(), now())")
            .bind(side_id)
            .bind(page)
            .bind(slug.clone()),
    )?;
    let resp = ws.delete(&format!("/accounts/{side}"))?;
    resp.refused(409, "This takes a published page offline.")?;
    resp.same("/publications/0/path", json!(format!("/p/{slug}")))?;
    resp.same("/linked_from", json!([]))?;
    ws.delete_with(
        &format!("/accounts/{side}"),
        json!({ "confirm_takedown": "1" }),
    )?
    .status(204)?;
    ws.get("/me")?.same(
        "/accounts",
        json!([{ "id": ws.account(), "name": "Kim's workspace", "onboarded": true }]),
    )
}

fn accounts_rename(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let path = format!("/accounts/{}", ws.account());
    let resp = ws.patch(&path, json!({ "name": "  Home  " }))?;
    resp.status(200)?;
    resp.same("/name", json!("Home"))?;
    resp.same("/onboarded", json!(true))?;
    ws.get("/me")?.same("/account/name", json!("Home"))?;
    ws.patch(&path, json!({ "name": " " }))?
        .refused(422, "Name can't be blank")?;
    ws.patch(
        &format!("/accounts/{}", Uuid::new_v4()),
        json!({ "name": "X" }),
    )?
    .refused(404, "not found")?;
    let id = ws.account();
    let account: Uuid = id.parse().map_err(|_| "bad id")?;
    let (_, ana, _, ana_token) = env.identity("ana", Some("Ana"))?;
    env.member(account, ana.expect("a user"), 0)?;
    let rename = json!({ "name": "Ana's" });
    env.call(
        "PATCH",
        &path,
        Some(&ana_token),
        Some(&id),
        Body::Json(&rename),
    )?
    .refused(403, "Only workspace admins can do that.")?;
    let (_, bo, _, bo_token) = env.identity("bo", Some("Bo"))?;
    env.member(account, bo.expect("a user"), 1)?;
    env.call(
        "PATCH",
        &path,
        Some(&bo_token),
        Some(&id),
        Body::Json(&rename),
    )?
    .status(200)?;
    ws.get("/me")?.same("/account/name", json!("Ana's"))
}

fn accounts(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let resp = ws.post("/accounts", json!({ "name": "Side project" }))?;
    env.expect(&resp, "accounts_create")?;
    resp.same("/name", json!("Side project"))?;
    let id = id_of(&resp.body)?;
    // A new workspace isn't set up until someone goes through onboarding.
    resp.same("/onboarded", json!(false))?;
    ws.get("/me")?.same(
        "/accounts/1",
        json!({ "id": id, "name": "Side project", "onboarded": false }),
    )?;
    // Only the owner deletes it.
    let (_, ana, _, ana_token) = env.identity("ana", Some("Ana"))?;
    env.member(id.parse().map_err(|_| "bad id")?, ana.expect("a user"), 0)?;
    env.call(
        "DELETE",
        &format!("/accounts/{id}"),
        Some(&ana_token),
        Some(&id),
        Body::None,
    )?
    .refused(403, "Only the owner can delete a workspace.")?;
    ws.delete(&format!("/accounts/{id}"))?.status(204)?;
    env.call("GET", "/me", Some(&ws.token), Some(&id), Body::None)?
        .refused(404, "not found")?;

    // The app sends the device's time zone. Without one, or with one it
    // does not know, the workspace takes the user's.
    for (sent, kept) in [
        (json!("Australia/Sydney"), "Australia/Sydney"),
        (json!("Mars/Olympus"), "UTC"),
        (Value::Null, "UTC"),
    ] {
        let resp = ws.post("/accounts", json!({ "name": "Zoned", "timezone": sent }))?;
        resp.status(201)?;
        let zoned = Uuid::parse_str(&id_of(&resp.body)?).map_err(|e| e.to_string())?;
        let zone: String = env.scalar(
            sqlx::query_scalar("SELECT preferences->>'timezone' FROM accounts WHERE id = $1")
                .bind(zoned),
        )?;
        if zone != kept {
            return Err(format!(
                "timezone {sent} made a workspace in {zone}, not {kept}"
            ));
        }
        ws.delete(&format!("/accounts/{zoned}"))?.status(204)?;
    }
    Ok(())
}
