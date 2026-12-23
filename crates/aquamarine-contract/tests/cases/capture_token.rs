//! `POST /settings/capture_token`: the token that the phone's capture box
//! sends entries with while the app is closed.
use aquamarine_contract::{Body, Env, Outcome, Resp, Workspace, token_digest};
use chrono::Utc;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case, meanwhile};

pub const CASES: &[Case] = &[
    case("capture_token/sends-entries", sends_entries),
    case("capture_token/reaches-nothing-else", reaches_nothing_else),
    case("capture_token/made-by-the-app-only", made_by_the_app_only),
    case("capture_token/ends", ends),
    case(
        "capture_token/not-made-after-the-end",
        not_made_after_the_end,
    ),
];

const MAKE: &str = "/settings/capture_token";

fn made(ws: &Workspace, session: &str, account: Uuid) -> Result<String, String> {
    let account = account.to_string();
    let resp = ws
        .env
        .call("POST", MAKE, Some(session), Some(&account), Body::None)?;
    resp.status(201)?;
    Ok(resp.at("/token").as_str().unwrap_or_default().to_string())
}

fn send(env: &Env, token: &str, account: Option<&str>) -> Result<Resp, String> {
    let entry = json!({ "id": Uuid::new_v4().to_string(), "text": "walk",
        "written_at": Utc::now().to_rfc3339(), "read": true });
    env.call("POST", "/journal", Some(token), account, Body::Json(&entry))
}

/// The entry goes to the token's workspace, may be read by the AI and counts
/// as the member's own: a workflow it starts isn't a limited one. The token
/// also asks whether the AI would read an entry.
fn sends_entries(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let second = env.account("Second", ws.user_id)?;
    let token = made(&ws, &ws.token, second)?;
    let asked = json!({ "host": "api.anthropic.com", "terms": 3 });
    let asked = Body::Json(&asked);
    env.call("POST", "/journal/check", Some(&token), None, asked)?
        .same("/reads", json!(false))?;
    send(env, &token, None)?.status(201)?;
    send(env, &token, Some(&ws.account()))?.status(404)?;
    let own: Option<bool> = env.scalar(
        sqlx::query_scalar(
            "SELECT bool_and(writer_scopes IS NULL AND writer_identity_id = $2) \
             FROM changes WHERE account_id = $1",
        )
        .bind(second)
        .bind(ws.identity_id),
    )?;
    if own != Some(true) {
        return Err(format!("the entry is the member's own: {own:?}"));
    }
    Ok(())
}

/// Every kind of rule: scopes, any read scope, none, the controllers that
/// check the token themselves, those without a workspace, streams, uploads,
/// MCP and the browser's pages.
fn reaches_nothing_else(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    super::extensions::install(&ws, "people")?;
    let token = made(&ws, &ws.token, ws.account_id)?;
    let account = ws.account();
    let id = Uuid::new_v4();
    let refusals = [
        ("GET", "/pages".to_string(), "pages"),
        ("POST", "/pages".to_string(), "pages"),
        ("POST", "/tasks".to_string(), "tasks"),
        ("GET", "/changes".to_string(), "changes"),
        ("PUT", format!("/journal/{id}/taken"), "journal"),
        ("DELETE", format!("/journal/{id}/workflow"), "journal"),
        ("POST", "/ai/runs".to_string(), "ai/runs"),
        ("GET", "/ink".to_string(), "ink"),
        ("GET", "/live".to_string(), "live"),
        (
            "GET",
            format!("/browser/tasks/{id}/events"),
            "browser/tasks",
        ),
        ("POST", "/attachments".to_string(), "attachments"),
        ("GET", format!("/attachments/{id}"), "attachments"),
        (
            "GET",
            "/extensions/people/records/people".to_string(),
            "extension_records",
        ),
        ("GET", "/settings/devices".to_string(), "settings/devices"),
        ("POST", "/settings/devices".to_string(), "settings/devices"),
        ("POST", MAKE.to_string(), "settings/capture_token"),
        ("POST", "/accounts".to_string(), "accounts"),
        ("DELETE", "/session".to_string(), "sessions"),
    ];
    for (method, path, controller) in refusals {
        env.call(
            method,
            &path,
            Some(&token),
            Some(&account),
            Body::Json(&json!({})),
        )?
        .refused(403, &format!("the capture box cannot use {controller}"))
        .map_err(|e| format!("{method} {path}: {e}"))?;
    }
    env.call_out(
        "POST",
        "/mcp",
        &[
            ("Authorization", &format!("Bearer {token}")),
            ("Content-Type", "application/json"),
            ("Accept", "application/json, text/event-stream"),
        ],
        Some(br#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#),
    )?
    .refused(403, "the capture box cannot use mcp")?;
    // The browser's pages sign in with a bearer token too.
    let page = |token: &str| {
        let bearer = format!("Bearer {token}");
        env.call_out(
            "GET",
            "/integrations/google/start",
            &[("Authorization", &bearer)],
            None,
        )
    };
    page(&ws.token)?.status(302)?;
    page(&token)?.status(401)
}

fn made_by_the_app_only(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let device = |body: Value| -> Result<String, String> {
        let made = ws.made("POST", "/settings/devices", body)?;
        Ok(made["token"].as_str().unwrap_or_default().to_string())
    };
    let account = ws.account();
    for body in [
        json!({ "name": "Script" }),
        json!({ "name": "Script", "scopes": ["write:notes", "write:settings"] }),
    ] {
        env.call(
            "POST",
            MAKE,
            Some(&device(body)?),
            Some(&account),
            Body::None,
        )?
        .status(403)?;
    }
    ws.post(
        "/settings/devices",
        json!({ "name": "Script", "kind": "capture" }),
    )?
    .same("/kind", json!("device"))
}

/// It ends with the app's session that made it, when that session makes
/// another one for the workspace, and when the member leaves the workspace.
fn ends(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let works = |token: &str| send(env, token, None)?.status(201);
    let ended = |token: &str| send(env, token, None)?.status(401);
    let phone = |identity| -> Result<(String, Uuid), String> {
        let session = env.session(identity, None, None)?;
        let id = env.scalar(
            sqlx::query_scalar("SELECT id FROM sessions WHERE token = $1")
                .bind(token_digest(&session)),
        )?;
        Ok((session, id))
    };

    let first = made(&ws, &ws.token, ws.account_id)?;
    let elsewhere = made(&ws, &ws.token, env.account("Second", ws.user_id)?)?;
    let token = made(&ws, &ws.token, ws.account_id)?;
    ended(&first)?;
    works(&elsewhere)?;
    works(&token)?;

    let (session, _) = phone(ws.identity_id)?;
    let signed_out = made(&ws, &session, ws.account_id)?;
    works(&signed_out)?;
    env.call("DELETE", "/session", Some(&session), None, Body::None)?
        .status(204)?;
    ended(&signed_out)?;

    let (session, id) = phone(ws.identity_id)?;
    let removed = made(&ws, &session, ws.account_id)?;
    let listed = ws.get("/settings/devices")?;
    if listed.pluck("", "kind").contains(&json!("capture")) {
        return Err("the token is listed apart from its phone".into());
    }
    ws.delete(&format!("/settings/devices/{id}"))?.status(204)?;
    ended(&removed)?;

    let (session, id) = phone(ws.identity_id)?;
    made(&ws, &session, ws.account_id)?;
    env.exec(
        sqlx::query("UPDATE sessions SET expires_at = now() + interval '1 day' WHERE id = $1")
            .bind(id),
    )?;
    made(&ws, &session, ws.account_id)?;
    let together: bool = env.scalar(
        sqlx::query_scalar(
            "SELECT c.expires_at = p.expires_at FROM sessions c \
             JOIN sessions p ON p.id = c.parent_session_id WHERE p.id = $1",
        )
        .bind(id),
    )?;
    if !together {
        return Err("the token outlives the phone's session".into());
    }

    let (sam, user, _, session) = env.identity("sam", Some("Sam"))?;
    let membership = env.member(ws.account_id, user.expect("a user"), 0)?;
    let token = made(&ws, &session, ws.account_id)?;
    works(&token)?;
    ws.delete(&format!("/settings/members/{membership}"))?
        .ok()?;
    ended(&token)?;
    let left: i64 = env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM sessions WHERE identity_id = $1").bind(sam),
    )?;
    if left != 1 {
        return Err("Sam stays signed in elsewhere".into());
    }

    works(&made(&ws, &ws.token, ws.account_id)?)
}

/// A request that passed its checks before the member was removed, or before
/// the app signed out, makes no token.
fn not_made_after_the_end(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let account = ws.account();
    let ask = |session: &str| env.call("POST", MAKE, Some(session), Some(&account), Body::None);

    let (sam, user, _, session) = env.identity("sam", Some("Sam"))?;
    env.member(ws.account_id, user.expect("a user"), 0)?;
    let remove = format!(
        "DELETE FROM memberships WHERE account_id = $1 AND user_id = '{}'",
        user.expect("a user")
    );
    meanwhile(env, "accounts", &account, &remove, || ask(&session))?.status(404)?;
    let left: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM sessions WHERE identity_id = $1 AND kind = 'capture'",
        )
        .bind(sam),
    )?;
    if left != 0 {
        return Err("a removed member has a token".into());
    }

    let session = env.session(ws.identity_id, None, None)?;
    let sign_out = format!(
        "DELETE FROM sessions WHERE token = '{}' AND $1::uuid IS NOT NULL",
        token_digest(&session)
    );
    meanwhile(env, "accounts", &account, &sign_out, || ask(&session))?.status(401)
}
