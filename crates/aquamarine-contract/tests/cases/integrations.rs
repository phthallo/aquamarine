//! `/integrations` outside the API: the browser half of provider OAuth and
//! the providers' webhook deliveries. The server must run with the Slack
//! credentials below and without Todoist's (docs/server-routes.md, unit 17).
//! No case reaches a provider: the callback is only answered with a
//! mismatch or the provider's refusal, and GitHub's tool server is a
//! stand-in on this machine.
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use aquamarine_contract::{Env, Outcome, Resp, Workspace};
use hmac::{Hmac, Mac};
use serde_json::{Value, json};
use sha2::Sha256;
use uuid::Uuid;

use super::ai::{enabled, finished, free_port, listen_raw};
use super::settings::{Delivery, raw_post};
use super::slack::http;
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
    case("integrations/github-tool-server", github),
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

/// The tokens `ghu_{number}` and `ghr_{number}` that GitHub gave out.
struct Grant {
    number: usize,
    expired: bool,
    /// The refresh token was used, or taken back.
    used: bool,
}

/// GitHub's tool server and sign-in, answering as GitHub does.
struct Github {
    port: u16,
    requests: Arc<Mutex<Vec<Delivery>>>,
    grants: Arc<Mutex<Vec<Grant>>>,
    /// While set, a request with a token that works gets no answer.
    held: Arc<AtomicBool>,
    /// How many times it gave tokens for a refresh token.
    renewals: Arc<AtomicUsize>,
    stop: Arc<AtomicBool>,
    listener: Option<std::thread::JoinHandle<()>>,
}

impl Drop for Github {
    fn drop(&mut self) {
        self.held.store(false, Ordering::Relaxed);
        self.stop.store(true, Ordering::Relaxed);
        if let Some(listener) = self.listener.take() {
            let _ = listener.join();
        }
    }
}

impl Github {
    fn start() -> Result<Self, String> {
        let port = free_port()?;
        let requests: Arc<Mutex<Vec<Delivery>>> = Arc::default();
        let grants: Arc<Mutex<Vec<Grant>>> = Arc::default();
        let stop = Arc::new(AtomicBool::new(false));
        let held = Arc::new(AtomicBool::new(false));
        let renewals = Arc::new(AtomicUsize::new(0));
        let (given, holds, renewed) = (grants.clone(), held.clone(), renewals.clone());
        let base = format!("http://127.0.0.1:{port}");
        let listener = listen_raw(
            port,
            requests.clone(),
            stop.clone(),
            move |request, seen| {
                let mut given = given.lock().unwrap();
                let bearer = request.header("Authorization").unwrap_or("");
                let signed_in = given
                    .iter()
                    .any(|g| !g.expired && bearer == format!("Bearer ghu_{}", g.number));
                let line = request.head.lines().next().unwrap_or("");
                let mut words = line.split(' ');
                let (method, path) = (words.next().unwrap_or(""), words.next().unwrap_or(""));
                let status = |status: &str, body: Value| http(&body).replacen("200 OK", status, 1);
                match (method, path) {
                    (_, "/.well-known/oauth-protected-resource/mcp/") => http(&json!({
                        "resource": format!("{base}/mcp/"),
                        "authorization_servers": [format!("{base}/login/oauth")],
                        "scopes_supported": ["repo", "workflow", "delete_repo"],
                    })),
                    (_, "/.well-known/oauth-authorization-server/login/oauth") => http(&json!({
                        "issuer": format!("{base}/login/oauth"),
                        "authorization_endpoint": format!("{base}/login/oauth/authorize"),
                        "token_endpoint": format!("{base}/login/oauth/access_token"),
                        "code_challenge_methods_supported": ["S256"],
                        "authorization_response_iss_parameter_supported": true,
                    })),
                    ("POST", "/login/oauth/access_token") => {
                        let field = |name: &str| {
                            let mut fields = request.body.split('&');
                            fields.find_map(|f| f.strip_prefix(name)?.strip_prefix('='))
                        };
                        if let Some(token) = field("refresh_token") {
                            let grant = given
                                .iter_mut()
                                .find(|g| !g.used && token == format!("ghr_{}", g.number));
                            let Some(grant) = grant else {
                                // GitHub refuses with a 200.
                                return http(&json!({
                                    "error": "bad_refresh_token",
                                    "error_description":
                                        "The refresh token passed is incorrect or expired.",
                                }));
                            };
                            (grant.expired, grant.used) = (true, true);
                            renewed.fetch_add(1, Ordering::Relaxed);
                        }
                        given.push(Grant {
                            number: seen,
                            expired: false,
                            used: false,
                        });
                        http(&json!({
                            "access_token": format!("ghu_{seen}"), "expires_in": 28800,
                            "refresh_token": format!("ghr_{seen}"),
                            "refresh_token_expires_in": 15897600,
                            "token_type": "bearer", "scope": "",
                        }))
                    }
                    ("POST", "/mcp/") if !signed_in => {
                        status("401 Unauthorized", json!({ "error": "invalid_token" }))
                    }
                    ("POST", "/mcp/") => {
                        while holds.load(Ordering::Relaxed) {
                            std::thread::sleep(std::time::Duration::from_millis(20));
                        }
                        let body: Value = serde_json::from_str(&request.body).unwrap_or_default();
                        let tools = [
                            "search_issues",
                            "issue_read",
                            "add_issue_comment",
                            "issue_write",
                            "merge_pull_request",
                            "push_files",
                        ]
                        .map(|name| json!({ "name": name, "inputSchema": { "type": "object" } }));
                        http(&json!({ "jsonrpc": "2.0", "id": body["id"], "result": {
                        "protocolVersion": "2025-06-18",
                        "capabilities": { "tools": {} },
                        "serverInfo": { "name": "contract", "version": "1" },
                        "tools": tools,
                    } }))
                    }
                    _ => status("404 Not Found", json!({})),
                }
            },
        )?;
        Ok(Self {
            port,
            requests,
            grants,
            held,
            renewals,
            stop,
            listener: Some(listener),
        })
    }

    /// Ends the last `count` access tokens, and their refresh tokens when
    /// `used`.
    fn expire(&self, count: usize, used: bool) {
        for grant in self.grants.lock().unwrap().iter_mut().rev().take(count) {
            grant.expired = true;
            grant.used |= used;
        }
    }
}

/// GitHub signs in with the server's own GitHub App, asks for no scopes and
/// names no resource. Of its tools only the listed ones are kept, and those
/// that change something always ask, also as the step of a workflow that
/// saves at once. A refresh token works once: of requests that meet, each
/// goes on with the new tokens, which are saved also when the member has left
/// the page or the first save fails, and never give way to older ones.
/// Refused with none newer, the member is signed out, until another server
/// process saves what the same refresh token brought it. A sign-in that the
/// member reset or disconnected meanwhile stays gone.
///
/// The row is pointed at a stand-in on this machine before anything is sent.
fn github(env: &Env) -> Outcome {
    let github = Github::start()?;
    let base = format!("http://127.0.0.1:{}", github.port);
    let ws = enabled(env)?;
    let web = web_app_device(&ws)?;
    let id = web.create("/ai/servers", json!({ "preset": "github" }))?;
    let row: Uuid = id.parse().map_err(|_| "the id is not a UUID")?;
    env.exec(
        sqlx::query("UPDATE remote_mcp_servers SET url = $2 WHERE id = $1")
            .bind(row)
            .bind(format!("{base}/mcp/")),
    )?;
    let sign_in = || -> Result<String, String> {
        let url = web.post(&format!("/ai/servers/{id}/sign_in"), json!({}))?;
        let url = url.at("/url").as_str().ok_or("no sign-in url")?.to_string();
        let start = url
            .find("/integrations/mcp/start?")
            .ok_or("not the start route")?;
        let mut jar = Jar::default();
        let started = browse(&web, &mut jar, &url[start..])?;
        let target = location(&started)?.to_string();
        for (key, expected) in [
            ("client_id", Some("contract-github-app-id")),
            ("code_challenge_method", Some("S256")),
            ("scope", None),
            ("resource", None),
        ] {
            if query_param(&target, key).as_deref() != expected {
                return Err(format!("the sign-in's {key} is not {expected:?}: {target}"));
            }
        }
        let state = query_param(&target, "state").ok_or("no state")?;
        let issuer = format!("{base}/login/oauth");
        let issuer = issuer.replace(':', "%3A").replace('/', "%2F");
        browse(
            &web,
            &mut jar,
            &format!("/integrations/mcp/callback?code=contract-code&iss={issuer}&state={state}"),
        )?;
        ws.get("/ai/servers")?.same("/0/status", json!("ready"))?;
        tokens(env, row)?.ok_or_else(|| "no tokens were saved".into())
    };
    let first = sign_in()?;
    let named = |r: &Delivery| r.body.contains("resource=");
    if github.requests.lock().unwrap().iter().any(named) {
        return Err("the token request names a resource".into());
    }

    let refresh = || web.post(&format!("/ai/servers/{id}/refresh"), json!({}));
    let names = refresh()?.pluck("/tools", "name");
    if names
        != [
            "github_search_issues",
            "github_read_issue",
            "github_read_issue_comments",
            "github_comment",
            "github_open_issue",
            "github_edit_issue",
        ]
    {
        return Err(format!("the connection offers {names:?}"));
    }
    let allow = |tool: &str| {
        ws.patch(
            &format!("/ai/servers/{id}"),
            json!({ "allowed_tools": [tool] }),
        )
    };
    allow("github_read_issue")?.ok()?;
    allow("github_comment")?.refused(422, "Allowed tools can only name tools that read")?;

    let short: String = row.simple().to_string().chars().take(4).collect();
    let workflow = ws.create(
        "/workflows",
        json!({
            "name": "Comment", "instructions": null, "level": "auto",
            "tool": format!("github_{short}__github_comment"),
            "tool_arguments": {
                "owner": "mona", "repo": "notes", "issue_number": 12, "body": "Fixed in 1.4."
            },
            "remote_server_ids": [id],
        }),
    )?;
    let started = ws.post(&format!("/workflows/{workflow}/run"), json!({}))?;
    let run = started.at("/run_id").as_str().ok_or("no run_id")?;
    let proposed = finished(&ws, run)?;
    proposed.same("/actions/0/status", json!("proposed"))?;
    let action = proposed.at("/actions/0/id").as_str().ok_or("no action")?;
    let called = |r: &Delivery| r.body.contains("tools/call");
    if github.requests.lock().unwrap().iter().any(called) {
        return Err("the workflow commented without asking".into());
    }

    env.exec(
        sqlx::query("UPDATE remote_mcp_servers SET account = $2 WHERE id = $1")
            .bind(row)
            .bind(json!({ "name": "mona", "installed": false })),
    )?;
    let services = ws.get("/ai/services")?;
    let listed = services.body.as_array().into_iter().flatten();
    let service = listed
        .into_iter()
        .find(|s| s["key"] == "github")
        .ok_or("GitHub is not listed")?;
    for (key, expected) in [
        ("needs_app", json!(false)),
        ("account", json!("mona")),
        ("installed", json!(false)),
        (
            "install_url",
            json!("https://github.com/apps/contract-aquamarine/installations/new"),
        ),
    ] {
        if service[key] != expected {
            return Err(format!("{key} is {}, not {expected}", service[key]));
        }
    }

    // The sign-in after `first` ends, and `first` is saved again while the
    // request that was refused waits to save.
    sign_in()?;
    github.expire(1, true);
    let replaced = format!(
        "UPDATE remote_mcp_servers SET oauth_tokens = '{}' WHERE id = $1",
        first.replace('\'', "''")
    );
    super::meanwhile(env, "remote_mcp_servers", &id, &replaced, refresh)?.ok()?;
    if tokens(env, row)?.as_ref() != Some(&first) {
        return Err("a refused refresh replaced the tokens another request saved".into());
    }

    github.expire(2, false);
    let answers = std::thread::scope(|scope| {
        let both = [scope.spawn(refresh), scope.spawn(refresh)];
        both.map(|sent| sent.join().map_err(|_| "a refresh panicked".to_string())?)
    });
    for answer in answers {
        answer?.ok()?;
    }

    // The member stops allowing a tool while GitHub lists them.
    github.expire(1, false);
    let withdrawn = "UPDATE remote_mcp_servers SET allowed_tools = '[]' WHERE id = $1";
    super::meanwhile(env, "remote_mcp_servers", &id, withdrawn, refresh)?
        .same("/tools/1/allowed", json!(false))?;
    // And allows it.
    github.expire(1, false);
    let allowed =
        "UPDATE remote_mcp_servers SET allowed_tools = '[\"github_read_issue\"]' WHERE id = $1";
    super::meanwhile(env, "remote_mcp_servers", &id, allowed, refresh)?
        .same("/tools/1/allowed", json!(true))?;
    // The inputs in question are those the row has when the member allows it.
    let listed: Value = env.scalar(
        sqlx::query_scalar("SELECT tools FROM remote_mcp_servers WHERE id = $1").bind(row),
    )?;
    let mut other = listed.clone();
    other[1]["input_schema"] = json!({ "type": "object" });
    for (before, after, stays) in [(&other, &listed, true), (&listed, &other, false)] {
        github.expire(1, false);
        env.exec(
            sqlx::query("UPDATE remote_mcp_servers SET tools = $2 WHERE id = $1")
                .bind(row)
                .bind(before),
        )?;
        let after = after.to_string().replace('\'', "''");
        let changed = allowed.replace("SET", &format!("SET tools = '{after}',"));
        super::meanwhile(env, "remote_mcp_servers", &id, &changed, refresh)?
            .same("/tools/1/allowed", json!(stays))?;
    }
    // A refresh takes a tool away while the member changes something else.
    let turn = |on: bool| ws.patch(&format!("/ai/servers/{id}"), json!({ "enabled": on }));
    super::meanwhile(env, "remote_mcp_servers", &id, withdrawn, || turn(false))?
        .same("/tools/1/allowed", json!(false))?;
    turn(true)?.ok()?;

    // The new tokens can't be saved at first. They are kept until they are,
    // and requests go on with them meanwhile.
    let unsaved_while = |condition: &str| {
        github.expire(1, false);
        super::trigger(
            env,
            ("contract_unsaved", "remote_mcp_servers"),
            "BEFORE UPDATE OF oauth_tokens",
            &format!(
                "IF NEW.id = '{id}' THEN IF {condition} THEN RAISE EXCEPTION 'not saved'; \
                 END IF; END IF;"
            ),
        )
    };
    let unsaved = || unsaved_while("true");
    let before = tokens(env, row)?;
    let failing = unsaved()?;
    refresh()?.ok()?;
    refresh()?.ok()?;
    drop(failing);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    while tokens(env, row)? == before {
        if std::time::Instant::now() > deadline {
            return Err("the new tokens were never saved".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    refresh()?.ok()?;
    // They don't replace those of a sign-in that came first.
    let failing = unsaved()?;
    refresh()?.ok()?;
    env.exec_script(&format!(
        "{} {}",
        failing.drop,
        replaced.replace("$1", &format!("'{id}'"))
    ))?;
    std::thread::sleep(std::time::Duration::from_secs(5));
    if tokens(env, row)?.as_ref() != Some(&first) {
        return Err("tokens saved late replaced those of a later sign-in".into());
    }
    sign_in()?;
    // Two sets wait to be saved, each renewed from the one before. The first
    // is tried 1st and 3rd, the second 2nd and 4th, so with 2 failures the
    // first is saved first, and with 3 the second.
    for failures in [2, 3] {
        env.exec_script("CREATE SEQUENCE contract_saves")?;
        let failing = unsaved_while(&format!("nextval('contract_saves') <= {failures}"))?;
        refresh()?.ok()?;
        github.expire(1, false);
        refresh()?.ok()?;
        std::thread::sleep(std::time::Duration::from_secs(5));
        drop(failing);
        env.exec_script("DROP SEQUENCE contract_saves")?;
        github.expire(1, false);
        let signed_in = refresh()?.ok();
        signed_in
            .map_err(|e| format!("after {failures} failures the last tokens are lost: {e}"))?;
    }

    // Another server process refreshes with the same token. `emptied` is what
    // the one that GitHub refuses leaves in the row.
    let status = |status: &str, error: Value| -> Outcome {
        let listed = ws.get("/ai/servers")?;
        listed.same("/0/status", json!(status))?;
        listed.same("/0/last_error", error)
    };
    let put = |tokens: &Option<String>| match tokens {
        Some(tokens) => format!("oauth_tokens = '{}'", tokens.replace('\'', "''")),
        None => "oauth_tokens = NULL".into(),
    };
    let set = |tokens: &Option<String>| {
        env.exec_script(&format!(
            "UPDATE remote_mcp_servers SET {} WHERE id = '{id}'",
            put(tokens)
        ))
    };
    sign_in()?;
    let spent = tokens(env, row)?;
    github.expire(1, true);
    refresh()?.refused(422, "GitHub needs you to sign in again.")?;
    let signed_out = json!("GitHub needs you to sign in again.");
    status("needs_sign_in", signed_out.clone())?;
    let emptied = tokens(env, row)?;
    let empty = format!(
        "UPDATE remote_mcp_servers SET {} WHERE id = $1",
        put(&emptied)
    );
    // Both are refused.
    set(&spent)?;
    super::meanwhile(env, "remote_mcp_servers", &id, &empty, refresh)?
        .refused(422, "GitHub needs you to sign in again.")?;
    status("needs_sign_in", signed_out.clone())?;
    // The refused one ends first.
    github.grants.lock().unwrap().last_mut().unwrap().used = false;
    set(&spent)?;
    let apply = format!("/ai/actions/{action}/apply");
    super::meanwhile(env, "remote_mcp_servers", &id, &empty, || {
        ws.post(&apply, json!({}))
    })?
    .same("/status", json!("applied"))?;
    status("ready", Value::Null)?;
    refresh()?.ok()?;
    // The other one's tokens are saved right after it ends.
    let renewed = tokens(env, row)?;
    set(&spent)?;
    let saved = super::trigger(
        env,
        ("contract_renewed", "remote_mcp_servers"),
        "BEFORE UPDATE OF oauth_tokens",
        &format!(
            "IF NEW.id = '{id}' THEN NEW.{}; END IF;",
            put(&renewed).replacen('=', ":=", 1)
        ),
    )?;
    refresh()?.refused(422, "GitHub needs you to sign in again.")?;
    drop(saved);
    status("ready", Value::Null)?;

    // The member resets the sign-in between the refresh and its save, here by
    // changing the app and changing it back.
    let renewing = |change: &dyn Fn() -> Outcome| -> Result<Resp, String> {
        github.expire(1, false);
        github.held.store(true, Ordering::Relaxed);
        let before = github.renewals.load(Ordering::Relaxed);
        std::thread::scope(|scope| {
            let sent = scope.spawn(refresh);
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
            while github.renewals.load(Ordering::Relaxed) == before
                && std::time::Instant::now() < deadline
            {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            let changed = change();
            github.held.store(false, Ordering::Relaxed);
            let answer = sent
                .join()
                .map_err(|_| "the refresh panicked".to_string())?;
            changed.and(answer)
        })
    };
    let app = |client: Value| {
        ws.patch(&format!("/ai/servers/{id}"), client)?
            .same("/status", json!("needs_sign_in"))
    };
    let reset = || {
        app(json!({ "oauth_client_id": "mine", "oauth_client_secret": "mine-value" }))?;
        app(json!({ "oauth_client_id": "" }))
    };
    renewing(&reset)?;
    ws.get("/ai/servers")?
        .same("/0/status", json!("needs_sign_in"))?;
    sign_in()?;

    // The member leaves the page before the new tokens are saved, and
    // `meanwhile` runs before they are.
    let leave = |path: &str, meanwhile: &dyn Fn() -> Outcome| -> Outcome {
        github.expire(1, false);
        let mut tx = env.begin()?;
        let lock = "SELECT 1 FROM remote_mcp_servers WHERE id = $1 FOR UPDATE";
        let held = env
            .exec_in(&mut tx, sqlx::query(lock).bind(row))
            .and_then(|_| {
                let left = raw_post(&web, path, b"Content-Length: 0\r\n\r\n")?;
                env.wait_for_lock("SELECT oauth_tokens FROM remote_mcp_servers")?;
                drop(left);
                // Time for the server to see that the connection closed.
                std::thread::sleep(std::time::Duration::from_millis(500));
                meanwhile()
            });
        // Dropping an open transaction here panics, and the error is lost.
        env.commit(tx)?;
        held?;
        refresh()?.ok()
    };
    leave(&format!("/ai/servers/{id}/refresh"), &|| Ok(()))?;
    env.exec(
        sqlx::query("UPDATE ai_actions SET status = 'proposed' WHERE id::text = $1")
            .bind(action.to_string()),
    )?;
    leave(&apply, &|| {
        let again = ws.post(&apply, json!({}))?;
        again.refused(409, "This change is being saved.")
    })?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    loop {
        let saved = finished(&ws, run)?.same("/actions/0/status", json!("applied"));
        if saved.is_ok() || std::time::Instant::now() > deadline {
            saved?;
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    let sent = github.requests.lock().unwrap();
    let comments = sent.iter().filter(|r| called(r)).count();
    drop(sent);
    if comments != 2 {
        return Err(format!(
            "GitHub was asked for the two comments {comments} times"
        ));
    }

    // Meanwhile the row was emptied for an older token.
    github.expire(1, true);
    super::meanwhile(env, "remote_mcp_servers", &id, &empty, refresh)?
        .refused(422, "GitHub needs you to sign in again.")?;
    status("needs_sign_in", signed_out)?;

    sign_in()?;
    renewing(&|| ws.delete(&format!("/ai/servers/{id}"))?.status(204))?;
    ws.get("/ai/servers")?.same("", json!([]))
}

fn tokens(env: &Env, row: Uuid) -> Result<Option<String>, String> {
    env.scalar(
        sqlx::query_scalar("SELECT oauth_tokens FROM remote_mcp_servers WHERE id = $1").bind(row),
    )
}
