//! `/integrations` outside the API: the browser half of provider OAuth and
//! the providers' webhook deliveries. The server must run with the Slack
//! credentials below and without Todoist's (docs/server-routes.md, unit 17).
//! No case reaches a provider: the callback is only answered with a
//! mismatch or the provider's refusal.
use std::collections::BTreeMap;

use aquamarine_contract::{Env, Outcome, Resp, Workspace};
use hmac::{Hmac, Mac};
use serde_json::{Value, json};
use sha2::Sha256;
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("integrations/oauth-start-and-callback", oauth),
    case("integrations/slack-events", slack_events),
    case("integrations/slack-commands", slack_commands),
    case("integrations/google-notifications", google_notifications),
    case(
        "integrations/todoist-webhooks-need-the-client-secret",
        todoist_unconfigured,
    ),
];

/// `AQUAMARINE_SLACK_SIGNING_SECRET` on the server under test.
const SLACK_SIGNING_SECRET: &str = "contract-slack-signing-secret";
/// `AQUAMARINE_SLACK_CLIENT_ID` on the server under test.
const SLACK_CLIENT_ID: &str = "contract-slack-id";

/// The cookies a browser keeps between responses.
#[derive(Default)]
pub(super) struct Jar(BTreeMap<String, String>);

impl Jar {
    pub(super) fn keep(&mut self, resp: &Resp) {
        for (name, value) in &resp.headers {
            if name != "set-cookie" {
                continue;
            }
            let mut attributes = value.split(';');
            let Some((key, value)) = attributes.next().and_then(|p| p.trim().split_once('='))
            else {
                continue;
            };
            let expired = attributes.any(|a| a.trim().eq_ignore_ascii_case("max-age=0"));
            if expired || value.is_empty() {
                self.0.remove(key);
            } else {
                self.0.insert(key.to_string(), value.to_string());
            }
        }
    }

    pub(super) fn header(&self) -> String {
        self.0
            .iter()
            .map(|(k, v)| format!("{k}={v}"))
            .collect::<Vec<_>>()
            .join("; ")
    }
}

/// A browser request with the workspace's token, as JSON so Rails'
/// `allow_browser` lets a non-browser client through.
pub(super) fn browse(ws: &Workspace, jar: &mut Jar, path: &str) -> Result<Resp, String> {
    let bearer = format!("Bearer {}", ws.token);
    let cookies = jar.header();
    let resp = ws.env.call_out(
        "GET",
        path,
        &[
            ("Accept", "application/json"),
            ("Authorization", &bearer),
            ("Cookie", &cookies),
        ],
        None,
    )?;
    jar.keep(&resp);
    Ok(resp)
}

/// The redirect target, checked without printing it: it can hold a state.
pub(super) fn location(resp: &Resp) -> Result<&str, String> {
    if resp.status != 302 {
        return Err(format!(
            "{}: expected a redirect, got {}",
            resp.path, resp.status
        ));
    }
    resp.header("location")
        .ok_or_else(|| format!("{}: a redirect without a location", resp.path))
}

pub(super) fn redirects_to_path(resp: &Resp, path: &str) -> Outcome {
    let target = location(resp)?;
    let without_origin = target
        .split_once("://")
        .and_then(|(_, rest)| rest.find('/').map(|i| &rest[i..]))
        .unwrap_or(target);
    if without_origin == path {
        Ok(())
    } else {
        Err(format!("{}: expected a redirect to {path}", resp.path))
    }
}

pub(super) fn query_param(url: &str, key: &str) -> Option<String> {
    let query = url.split_once('?')?.1;
    query
        .split('&')
        .filter_map(|pair| pair.split_once('='))
        .find(|(k, _)| *k == key)
        .map(|(_, v)| v.to_string())
}

/// The workspace as the web app reaches it: with the "Web app" device token
/// `/:account_id/app` hands out.
pub(super) fn web_app_device<'e>(ws: &Workspace<'e>) -> Result<Workspace<'e>, String> {
    let token = format!("web{}", Uuid::new_v4().simple());
    ws.env.exec(
        sqlx::query(
            "INSERT INTO sessions (identity_id, token, kind, name, created_at, updated_at) \
             VALUES ($1, $2, 'device', 'Web app', now(), now())",
        )
        .bind(ws.identity_id)
        .bind(aquamarine_contract::token_digest(&token)),
    )?;
    Ok(Workspace {
        env: ws.env,
        account_id: ws.account_id,
        identity_id: ws.identity_id,
        user_id: ws.user_id,
        email: ws.email.clone(),
        token,
    })
}

/// Starts connecting Slack: the path of the start URL the API answers,
/// then the browser's redirect to Slack.
pub(super) fn start(ws: &Workspace, jar: &mut Jar) -> Result<String, String> {
    let created = ws.post("/settings/connections", json!({ "provider": "slack" }))?;
    if created.status == 422 {
        return Err(
            "start the server with the AQUAMARINE_SLACK_* credentials of docs/server-routes.md"
                .into(),
        );
    }
    created.status(200)?;
    let url = created.at("/url").as_str().ok_or("no url")?;
    let path = url
        .split_once("://")
        .and_then(|(_, rest)| rest.find('/').map(|i| rest[i..].to_string()))
        .ok_or("the start URL has no path")?;
    if !path.starts_with("/integrations/slack/start?token=") {
        return Err("the start URL is not /integrations/slack/start?token=".into());
    }
    let redirect = browse(ws, jar, &path)?;
    let target = location(&redirect)?;
    if !target.starts_with("https://slack.com/oauth/v2/authorize?") {
        return Err("start should send the browser to Slack's authorize page".into());
    }
    let expected = [
        ("client_id", SLACK_CLIENT_ID),
        (
            "scope",
            "chat%3Awrite%2Cchat%3Awrite.public%2Ccommands%2Creactions%3Aread%2Cchannels%3Ahistory%2Cchannels%3Aread%2Cim%3Ahistory",
        ),
        ("user_scope", "reactions%3Aread"),
    ];
    for (key, value) in expected {
        if query_param(target, key).as_deref() != Some(value) {
            return Err(format!("the authorize URL's {key} is wrong"));
        }
    }
    if !query_param(target, "redirect_uri")
        .is_some_and(|r| r.ends_with("%2Fintegrations%2Fslack%2Fcallback"))
    {
        return Err("the authorize URL's redirect_uri is not the callback".into());
    }
    let state = query_param(target, "state").ok_or("no state")?;
    if state.len() != 32 || !state.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("the state should be 16 random bytes in hex".into());
    }
    Ok(state)
}

fn oauth(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let mut jar = Jar::default();

    // A forged state ends the attempt, so the real one no longer matches.
    let state = start(&ws, &mut jar)?;
    let forged = browse(
        &ws,
        &mut jar,
        "/integrations/slack/callback?code=x&state=forged",
    )?;
    redirects_to_path(&forged, "/accounts")?;
    let late = browse(
        &ws,
        &mut jar,
        &format!("/integrations/slack/callback?code=x&state={state}"),
    )?;
    redirects_to_path(&late, "/accounts")?;

    // The matching state with the provider's refusal lands in the app.
    let state = start(&ws, &mut jar)?;
    let other = browse(
        &ws,
        &mut jar,
        &format!("/integrations/todoist/callback?error=access_denied&state={state}"),
    )?;
    redirects_to_path(&other, "/accounts")?;
    let state = start(&ws, &mut jar)?;
    let declined = browse(
        &ws,
        &mut jar,
        &format!("/integrations/slack/callback?error=access_denied&state={state}"),
    )?;
    redirects_to_path(&declined, &format!("/{}/app", ws.account_id))?;
    let none = env
        .exec(sqlx::query("SELECT 1 FROM connections WHERE account_id = $1").bind(ws.account_id))?;
    if none != 0 {
        return Err("a declined connection should store nothing".into());
    }

    // A flow the web app started lands on its Integrations settings.
    let web = web_app_device(&ws)?;
    let state = start(&web, &mut jar)?;
    let declined = browse(
        &web,
        &mut jar,
        &format!("/integrations/slack/callback?error=access_denied&state={state}"),
    )?;
    redirects_to_path(
        &declined,
        &format!("/{}/app/settings/integrations", ws.account_id),
    )?;

    // A start token is bound to its provider and user, and signed.
    let created = ws.post("/settings/connections", json!({ "provider": "slack" }))?;
    let url = created.at("/url").as_str().ok_or("no url")?.to_string();
    let token = query_param(&url, "token").ok_or("no token")?;
    let wrong_provider = browse(
        &ws,
        &mut jar,
        &format!("/integrations/todoist/start?token={token}"),
    )?;
    redirects_to_path(&wrong_provider, "/accounts")?;
    let tampered = browse(
        &ws,
        &mut jar,
        &format!("/integrations/slack/start?token={token}x"),
    )?;
    redirects_to_path(&tampered, "/accounts")?;
    let other = env.workspace()?;
    let someone_else = browse(
        &other,
        &mut Jar::default(),
        &format!("/integrations/slack/start?token={token}"),
    )?;
    redirects_to_path(&someone_else, "/accounts")?;

    // Signing in comes first.
    let anonymous = env.call_out(
        "GET",
        &format!("/integrations/slack/start?token={token}"),
        &[("Accept", "application/json")],
        None,
    )?;
    anonymous.refused(401, "unauthenticated")?;
    let key_token = env.call_out(
        "GET",
        "/integrations/slack/start",
        &[
            ("Accept", "application/json"),
            (
                "Authorization",
                "Bearer aqm_00000000-0000-0000-0000-000000000000.x",
            ),
        ],
        None,
    )?;
    key_token.refused(401, "unauthenticated")
}

fn slack_signature(timestamp: &str, body: &[u8]) -> String {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(SLACK_SIGNING_SECRET.as_bytes())
        .expect("any key length");
    mac.update(format!("v0:{timestamp}:").as_bytes());
    mac.update(body);
    let digest = mac.finalize().into_bytes();
    format!(
        "v0={}",
        digest
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    )
}

fn slack_post(
    env: &Env,
    path: &str,
    content_type: &str,
    body: &[u8],
    age: i64,
    signature: Option<&str>,
) -> Result<Resp, String> {
    let timestamp = (chrono::Utc::now().timestamp() - age).to_string();
    let signed = signature.map_or_else(|| slack_signature(&timestamp, body), str::to_string);
    env.call_out(
        "POST",
        path,
        &[
            ("Content-Type", content_type),
            ("X-Slack-Request-Timestamp", &timestamp),
            ("X-Slack-Signature", &signed),
        ],
        Some(body),
    )
}

fn inbound(env: &Env, provider: &str, external_id: &str, condition: &str) -> Result<u64, String> {
    env.exec(
        sqlx::query(&format!(
            "SELECT 1 FROM inbound_events WHERE provider = $1 AND external_id = $2 \
             AND processed_at IS NULL AND {condition}"
        ))
        .bind(provider.to_string())
        .bind(external_id.to_string()),
    )
}

fn slack_events(env: &Env) -> Outcome {
    let path = "/integrations/slack/events";
    let challenge = br#"{"type":"url_verification","challenge":"contract-challenge"}"#;
    let answered = slack_post(env, path, "application/json", challenge, 0, None)?;
    answered.status(200)?;
    if answered.body != json!("contract-challenge") {
        return Err("the URL check should answer the challenge as text".into());
    }

    let event_id = format!("Ev{}", Uuid::new_v4().simple());
    let event = json!({ "type": "event_callback", "team_id": "T0CONTRACT", "event_id": event_id,
        "event": { "type": "reaction_added", "reaction": "white_check_mark" } });
    let body = serde_json::to_vec(&event).map_err(|e| e.to_string())?;
    slack_post(env, path, "application/json", &body, 0, None)?.status(200)?;
    slack_post(env, path, "application/json", &body, 0, None)?.status(200)?;
    let stored = inbound(
        env,
        "slack",
        &event_id,
        "payload->>'team_id' = 'T0CONTRACT'",
    )?;
    if stored != 1 {
        return Err(format!("the event should be stored once, found {stored}"));
    }

    slack_post(env, path, "application/json", &body, 0, Some("v0=bad"))?.status(401)?;
    slack_post(env, path, "application/json", &body, 400, None)?.status(401)?;
    env.call_out(
        "POST",
        path,
        &[("Content-Type", "application/json")],
        Some(&body),
    )?
    .status(401)?;
    slack_post(env, path, "application/json", b"not json", 0, None)?.status(400)
}

fn slack_commands(env: &Env) -> Outcome {
    let path = "/integrations/slack/commands";
    let trigger = format!("trigger-{}", Uuid::new_v4().simple());
    let body = format!(
        "token=ignored&team_id=T0CONTRACT&user_id=U1&command=%2Faq&text=buy+milk&channel_id=C1&trigger_id={trigger}"
    );
    let form = "application/x-www-form-urlencoded";
    let answered = slack_post(env, path, form, body.as_bytes(), 0, None)?;
    answered.status(200)?;
    answered.same(
        "",
        json!({ "response_type": "ephemeral", "text": "Added to your Aquamarine inbox." }),
    )?;
    let stored = inbound(
        env,
        "slack",
        &trigger,
        "payload = jsonb_build_object('type', 'slash_command', 'command', jsonb_build_object(\
         'team_id', 'T0CONTRACT', 'user_id', 'U1', 'text', 'buy milk', 'channel_id', 'C1', \
         'trigger_id', external_id))",
    )?;
    if stored != 1 {
        return Err("the command should be stored with only Slack's fields".into());
    }
    slack_post(env, path, form, body.as_bytes(), 0, Some("v0=bad"))?.status(401)
}

fn google_notifications(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let channel = Uuid::new_v4().to_string();
    env.exec(
        sqlx::query("INSERT INTO connections (account_id, provider, settings, created_at, updated_at) VALUES ($1, 'google_calendar', $2, now(), now())")
            .bind(ws.account_id)
            .bind(json!({ "channel_id": channel, "channel_token": "contract-channel-token" })),
    )?;
    let path = "/integrations/google_calendar/notifications";
    let notify = |token: &str, state: &str, message: &str| {
        env.call_out(
            "POST",
            path,
            &[
                ("X-Goog-Channel-ID", &channel),
                ("X-Goog-Channel-Token", token),
                ("X-Goog-Resource-ID", "resource-1"),
                ("X-Goog-Resource-State", state),
                ("X-Goog-Message-Number", message),
            ],
            None,
        )
    };
    notify("wrong", "exists", "1")?.status(401)?;
    notify("", "exists", "1")?.status(401)?;
    notify("contract-channel-token", "sync", "1")?.status(200)?;
    let synced = inbound(env, "google_calendar", &format!("{channel}:1"), "true")?;
    if synced != 0 {
        return Err("the sync message should not be stored".into());
    }
    notify("contract-channel-token", "exists", "2")?.status(200)?;
    let expected = json!({ "channel_id": channel, "resource_id": "resource-1", "state": "exists" });
    let stored = env.exec(
        sqlx::query("SELECT 1 FROM inbound_events WHERE provider = 'google_calendar' AND external_id = $1 AND payload = $2")
            .bind(format!("{channel}:2"))
            .bind(expected),
    )?;
    if stored != 1 {
        return Err("the change message should be stored with its channel".into());
    }
    let unknown = Uuid::new_v4().to_string();
    env.call_out(
        "POST",
        path,
        &[
            ("X-Goog-Channel-ID", &unknown),
            ("X-Goog-Channel-Token", "contract-channel-token"),
        ],
        None,
    )?
    .status(401)
}

fn todoist_unconfigured(env: &Env) -> Outcome {
    let body = br#"{"event_name":"item:added","user_id":"7"}"#;
    let refused = env.call_out(
        "POST",
        "/integrations/todoist/webhooks",
        &[
            ("Content-Type", "application/json"),
            ("X-Todoist-Hmac-SHA256", "anything"),
        ],
        Some(body),
    )?;
    refused.status(401)?;
    if refused.body != Value::Null {
        return Err("a refused delivery should have an empty body".into());
    }
    Ok(())
}
