//! /settings: devices, webhooks, members, invitations, passkeys, Ask, tags,
//! import and connections.
use aquamarine_contract::{Body, Env, Outcome, Resp, Workspace, id_of, mail};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Value, json};
use uuid::Uuid;

use super::authenticator::{Authenticator, Ceremony};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("settings/devices", devices),
    case("settings/webhooks", webhooks),
    case("settings/members-and-invitations", members),
    case("settings/members-managed-by-admins-only", members_managers),
    case("settings/members-owner-stays", members_owner),
    case("settings/members-leave", members_leave),
    case("settings/profile-delete", profile_delete),
    case(
        "settings/members-removed-tokens-signed-out",
        members_removed_tokens,
    ),
    case("settings/members-roles-set-by-the-owner", members_roles),
    case(
        "settings/workspace-settings-managed-by-admins-only",
        settings_managers,
    ),
    case("settings/preferences-per-member", preferences_per_member),
    case(
        "settings/scoped-tokens-cannot-manage-devices",
        settings_scoped_devices,
    ),
    case("settings/invitations-check-the-address", invitations),
    case("settings/invitations-mail-the-address", invitation_mail),
    case(
        "settings/invitee-joining-tells-the-managers",
        invitee_joining,
    ),
    case("settings/invitations-are-limited", invitations_limited),
    case(
        "settings/invitations-limited-after-delete",
        invitations_limited_after_delete,
    ),
    case("settings/passkeys", passkeys),
    case("settings/sign-in-methods", sign_in_methods),
    case("settings/passkeys-registration", passkey_registration),
    case("settings/passkeys-refusals", passkey_refusals),
    case("settings/passkeys-other-identity", passkey_other_identity),
    case("settings/devices-refusals", device_refusals),
    case(
        "settings/devices-old-extension-token-reaches-its-own-only",
        old_extension_token,
    ),
    case("settings/webhooks-refusals", webhook_refusals),
    case("settings/webhooks-delivery", webhook_delivery),
    case("settings/tags", tags),
    case("settings/tags-rename-and-refusals", tag_rename),
    case("settings/tags-changed-meanwhile", tags_changed_meanwhile),
    case("settings/import", import),
    case("settings/import-vault-zip", import_vault),
    case(
        "settings/import-refuses-no-files-and-bad-zips",
        import_refused,
    ),
    case(
        "settings/import-refuses-an-upload-over-100-mb",
        import_too_large,
    ),
    case("settings/import-one-at-a-time", import_one_at_a_time),
    case("settings/export", export),
    case("settings/export-vault-zip", export_zip),
    case("settings/export-zip-refuses-sealed-pages", export_sealed),
    case("settings/connections", connections),
    case(
        "settings/connections-update-sync-and-destroy",
        connection_lifecycle,
    ),
    case("settings/connections-create-refusals", connection_refusals),
    case(
        "settings/connections-settings-must-be-an-object",
        connection_settings_object,
    ),
    case("settings/connections-google-calendar", google_calendar),
];

fn devices(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let resp = ws.post(
        "/settings/devices",
        json!({ "name": "Raycast", "scopes": ["read:tasks", "write:tasks"] }),
    )?;
    env.expect(&resp, "settings_devices_create")?;
    resp.same("/scopes", json!(["read:tasks", "write:tasks"]))?;
    let token = resp.at("/token").as_str().ok_or("no token")?.to_string();
    env.call(
        "GET",
        "/tasks",
        Some(&token),
        Some(&ws.account()),
        Body::None,
    )?
    .status(200)?;
    let spare = ws.create("/settings/devices", json!({ "name": "Old phone" }))?;
    ws.delete(&format!("/settings/devices/{spare}"))?
        .status(204)?;
    let index = ws.get("/settings/devices")?;
    env.expect(&index, "settings_devices_index")?;
    let names = index.pluck("", "name");
    if names.contains(&json!("Old phone")) || !names.contains(&json!("Raycast")) {
        return Err(format!("devices: {names:?}"));
    }
    Ok(())
}

fn webhooks(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let created = ws.post(
        "/settings/webhooks",
        json!({ "url": "https://hooks.example.com/aq", "events": ["task.created", "page.updated"] }),
    )?;
    env.expect(&created, "settings_webhooks_create")?;
    let id = aquamarine_contract::id_of(&created.body)?;
    let updated = ws.patch(
        &format!("/settings/webhooks/{id}"),
        json!({ "enabled": false }),
    )?;
    env.expect(&updated, "settings_webhooks_update")?;
    updated.same("/enabled", json!(false))?;
    let spare = ws.create(
        "/settings/webhooks",
        json!({ "url": "https://hooks.example.com/old", "events": [] }),
    )?;
    ws.delete(&format!("/settings/webhooks/{spare}"))?
        .status(204)?;
    let index = ws.get("/settings/webhooks")?;
    env.expect(&index, "settings_webhooks_index")?;
    if index.pluck("", "id") != vec![json!(id)] {
        return Err(format!("webhooks: {:?}", index.pluck("", "url")));
    }
    Ok(())
}

fn webhook_refusals(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.post(
        "/settings/webhooks",
        json!({ "url": "ftp://hooks.example.com", "events": ["task.archived"] }),
    )?
    .refused(
        422,
        "Url must start with http:// or https:// and Events contains an unknown event",
    )?;
    ws.post(
        "/settings/webhooks",
        json!({ "url": "http://hooks example.com" }),
    )?
    .refused(422, "Url is not a valid address")?;
    ws.post("/settings/webhooks", json!({}))?.refused(
        422,
        "Url can't be blank and Url must start with http:// or https://",
    )?;
    let loopback = ws.post(
        "/settings/webhooks",
        json!({ "url": "http://127.0.0.1/hook" }),
    )?;
    let allowed = std::env::var("AQUAMARINE_WEBHOOKS_ALLOW_PRIVATE_HOSTS")
        .is_ok_and(|v| matches!(v.as_str(), "1" | "true" | "t" | "yes" | "on"));
    if allowed {
        loopback.status(201)?;
        let id = aquamarine_contract::id_of(&loopback.body)?;
        ws.delete(&format!("/settings/webhooks/{id}"))?
            .status(204)?;
    } else {
        loopback.refused(422, "Url points at a private or local address")?;
    }
    let id = ws.create(
        "/settings/webhooks",
        json!({ "url": "https://hooks.example.com/aq" }),
    )?;
    let put = ws.put(
        &format!("/settings/webhooks/{id}"),
        json!({ "events": ["routine_run.finished", "focus_session.finished"] }),
    )?;
    put.status(200)?;
    put.same(
        "/events",
        json!(["routine_run.finished", "focus_session.finished"]),
    )?;
    if put.body.get("secret").is_some() {
        return Err("the secret came back after create".into());
    }
    ws.patch(&format!("/settings/webhooks/{}", Uuid::new_v4()), json!({}))?
        .refused(404, "not found")
}

/// One request a delivery case's listener took.
pub(super) struct Delivery {
    pub(super) head: String,
    pub(super) body: String,
}

impl Delivery {
    pub(super) fn header(&self, name: &str) -> Option<&str> {
        self.head.lines().skip(1).find_map(|line| {
            let (key, value) = line.split_once(':')?;
            key.trim()
                .eq_ignore_ascii_case(name)
                .then_some(value.trim())
        })
    }

    /// Whether `X-Aquamarine-Signature` is the body's HMAC-SHA256 under
    /// the webhook's secret.
    pub(super) fn signed_with(&self, secret: &str) -> bool {
        use hmac::{Hmac, Mac};

        let Ok(mut mac) = Hmac::<sha2::Sha256>::new_from_slice(secret.as_bytes()) else {
            return false;
        };
        mac.update(self.body.as_bytes());
        let expected: String = mac
            .finalize()
            .into_bytes()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        self.header("x-aquamarine-signature") == Some(&format!("sha256={expected}"))
    }
}

/// `port` on loopback, taking requests until `stop` is set and answering
/// each with an empty 200.
pub(super) fn listen(
    port: u16,
    deliveries: std::sync::Arc<std::sync::Mutex<Vec<Delivery>>>,
    stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
) -> Result<std::thread::JoinHandle<()>, String> {
    listen_answering(port, deliveries, stop, "")
}

/// [`listen`], answering each request with a 200 carrying `json`.
pub(super) fn listen_answering(
    port: u16,
    deliveries: std::sync::Arc<std::sync::Mutex<Vec<Delivery>>>,
    stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
    json: &'static str,
) -> Result<std::thread::JoinHandle<()>, String> {
    use std::io::{Read, Write};
    use std::sync::atomic::Ordering;

    let listener = std::net::TcpListener::bind(("127.0.0.1", port))
        .map_err(|e| format!("cannot listen on 127.0.0.1:{port}: {e}"))?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    Ok(std::thread::spawn(move || {
        while !stop.load(Ordering::Relaxed) {
            let Ok((mut stream, _)) = listener.accept() else {
                std::thread::sleep(std::time::Duration::from_millis(50));
                continue;
            };
            let _ = stream.set_nonblocking(false);
            let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(10)));
            let mut data = Vec::new();
            let mut buf = [0u8; 8192];
            let complete = loop {
                let Ok(n) = stream.read(&mut buf) else {
                    break None;
                };
                if n == 0 {
                    break None;
                }
                data.extend_from_slice(&buf[..n]);
                let Some(end) = data.windows(4).position(|w| w == b"\r\n\r\n") else {
                    continue;
                };
                let head = String::from_utf8_lossy(&data[..end]).to_string();
                let length = Delivery {
                    head: head.clone(),
                    body: String::new(),
                }
                .header("content-length")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(0);
                if data.len() >= end + 4 + length {
                    let body = String::from_utf8_lossy(&data[end + 4..end + 4 + length]);
                    break Some(Delivery {
                        head,
                        body: body.to_string(),
                    });
                }
            };
            let kind = if json.is_empty() {
                ""
            } else {
                "Content-Type: application/json\r\n"
            };
            let _ = stream.write_all(
                format!(
                    "HTTP/1.1 200 OK\r\n{kind}Content-Length: {}\r\nConnection: close\r\n\r\n{json}",
                    json.len()
                )
                .as_bytes(),
            );
            if let Some(delivery) = complete {
                deliveries.lock().unwrap().push(delivery);
            }
        }
    }))
}

/// A task created and then completed reaches a local webhook as
/// task.created and task.completed, signed with the webhook's secret.
fn webhook_delivery(env: &Env) -> Outcome {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    let deliveries = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let mut listener = None;
    // Fixed for the case: the retried delivery goes to the same address.
    let port = super::ai::free_port()?;
    let result = (|| {
        let ws = env.workspace()?;
        let hook = ws.made(
            "POST",
            "/settings/webhooks",
            json!({
                "url": format!("http://127.0.0.1:{port}/hook"),
                "events": ["task.created", "task.completed", "page.updated"],
            }),
        )?;
        let hook_id = aquamarine_contract::id_of(&hook)?;
        let secret = hook["secret"].as_str().ok_or("no secret")?.to_string();
        // Nothing listens yet, so the first attempt of task.created fails
        // to connect and is retried.
        let task = ws.create("/tasks", json!({ "title": "Water the beans" }))?;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        let retried = loop {
            let waiting = sqlx::query_scalar(
                "SELECT args ->> 'delivery_id' FROM queue_jobs \
                 WHERE kind = 'DeliverWebhookJob' AND args ->> 'webhook_id' = $1 \
                 AND attempts >= 1 AND claimed_at IS NULL AND failed_at IS NULL",
            )
            .bind(&hook_id);
            let id: Option<String> = env.scalar(waiting).ok().flatten();
            if let Some(id) = id {
                break id;
            }
            if std::time::Instant::now() > deadline {
                return Err("the first delivery was not retried".into());
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        };
        listener = Some(listen(port, deliveries.clone(), stop.clone())?);
        ws.post(&format!("/tasks/{task}/complete"), json!({}))?
            .ok()?;
        while deliveries.lock().unwrap().len() < 2 && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        let mut events = Vec::new();
        for delivery in deliveries.lock().unwrap().iter() {
            let event = check_delivery(delivery, &secret, &ws.account(), &task)?;
            let id = delivery.header("x-aquamarine-delivery").unwrap_or_default();
            // The retry sends the id its job was queued with; the other
            // delivery has its own.
            if (event == "task.created") != (id == retried) || Uuid::parse_str(id).is_err() {
                return Err(format!("{event} delivery id {id:?}, retried {retried}"));
            }
            events.push(event);
        }
        events.sort();
        if events != ["task.completed", "task.created"] {
            return Err(format!("webhook events: {events:?}"));
        }
        while std::time::Instant::now() < deadline {
            let index = ws.get("/settings/webhooks")?;
            let hooks = index.at("").as_array().cloned().unwrap_or_default();
            let hook = hooks
                .iter()
                .find(|h| h["id"] == json!(hook_id))
                .ok_or("the webhook is gone")?;
            if hook["last_status"] == json!(200) && hook["last_delivered_at"].is_string() {
                return Ok(());
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        Err("last_status never became 200".into())
    })();
    stop.store(true, Ordering::Relaxed);
    if let Some(listener) = listener {
        let _ = listener.join();
    }
    result
}

/// Checks one delivery against Rails' payload, headers and signature, and
/// answers its event.
fn check_delivery(
    delivery: &Delivery,
    secret: &str,
    account: &str,
    task: &str,
) -> Result<String, String> {
    if !delivery.head.starts_with("POST /hook HTTP/1.1") {
        return Err(format!("request line: {:?}", delivery.head.lines().next()));
    }
    if delivery.header("content-type") != Some("application/json") {
        return Err(format!(
            "content type: {:?}",
            delivery.header("content-type")
        ));
    }
    if !delivery.signed_with(secret) {
        return Err("the signature does not match the body".into());
    }
    let payload: Value =
        serde_json::from_str(&delivery.body).map_err(|e| format!("payload: {e}"))?;
    let keys: Vec<&String> = payload
        .as_object()
        .map(|o| o.keys().collect())
        .unwrap_or_default();
    let mut expected_keys = [
        "account_id",
        "delivery_id",
        "event",
        "record",
        "record_id",
        "record_type",
        "sent_at",
    ];
    expected_keys.sort();
    if keys != expected_keys {
        return Err(format!("payload keys: {keys:?}"));
    }
    // The signed body carries the header's delivery id.
    if payload["delivery_id"].as_str() != delivery.header("x-aquamarine-delivery") {
        return Err(format!("delivery_id {}", payload["delivery_id"]));
    }
    let event = payload["event"].as_str().unwrap_or_default().to_string();
    if delivery.header("x-aquamarine-event") != Some(event.as_str()) {
        return Err(format!(
            "event header {:?} for {event}",
            delivery.header("x-aquamarine-event")
        ));
    }
    let sent_at = payload["sent_at"].as_str().unwrap_or_default();
    if chrono::NaiveDateTime::parse_from_str(sent_at, "%Y-%m-%dT%H:%M:%SZ").is_err() {
        return Err(format!("sent_at: {sent_at}"));
    }
    let record = &payload["record"];
    let pairs = [
        (&payload["account_id"], account),
        (&payload["record_type"], "Task"),
        (&payload["record_id"], task),
        (&record["id"], task),
        (&record["title"], "Water the beans"),
    ];
    for (got, want) in pairs {
        if got != want {
            return Err(format!("{event}: {got} is not {want}"));
        }
    }
    if event == "task.completed" && record["status"] != "done" {
        return Err(format!("task.completed status: {}", record["status"]));
    }
    Ok(event)
}

fn members(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (_, ana, _, _) = env.identity("ana", Some("Ana"))?;
    let (_, cy, _, _) = env.identity("cy", Some("Cy"))?;
    env.member(ws.account_id, ana.expect("a user"), 0)?;
    let cy_membership = env.member(ws.account_id, cy.expect("a user"), 0)?;
    ws.delete(&format!("/settings/members/{cy_membership}"))?
        .status(204)?;
    let invited = ws.post(
        "/settings/invitations",
        json!({ "email_address": format!("zoe-{}@contract.test", Uuid::new_v4().simple()) }),
    )?;
    env.expect(&invited, "settings_invitations_create")?;
    let index = ws.get("/settings/members")?;
    env.expect(&index, "settings_members_index")?;
    let names = index.pluck("/members", "name");
    if names != vec![json!("Kim"), json!("Ana")] {
        return Err(format!("members: {names:?}"));
    }
    let invitation = index
        .at("/invitations/0/id")
        .as_str()
        .ok_or("no pending invitation")?
        .to_string();
    ws.delete(&format!("/settings/invitations/{invitation}"))?
        .status(204)?;
    ws.get("/settings/members")?.same("/invitations", json!([]))
}

/// Removing a member signs out their tokens bound to the workspace, so
/// inviting them back does not bring those tokens back.
fn members_removed_tokens(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (ana_identity, ana, ana_email, ana_token) = env.identity("ana", Some("Ana"))?;
    let ana = ana.ok_or("a user")?;
    let ana_account = env.account("Ana's workspace", ana)?.to_string();
    let membership = env.member(ws.account_id, ana, 0)?;
    let bound = env.session(ana_identity, Some(&["read:tasks"]), Some(ws.account_id))?;
    let account = ws.account();
    let tasks = || env.call("GET", "/tasks", Some(&bound), Some(&account), Body::None);
    tasks()?.status(200)?;
    ws.delete(&format!("/settings/members/{membership}"))?
        .status(204)?;
    ws.post(
        "/settings/invitations",
        json!({ "email_address": ana_email }),
    )?
    .status(201)?;
    let me = env.call(
        "GET",
        "/me",
        Some(&ana_token),
        Some(&ana_account),
        Body::None,
    )?;
    let invitation = me
        .at("/invitations/0/id")
        .as_str()
        .ok_or("no invitation in /me")?
        .to_string();
    env.call(
        "POST",
        &format!("/invitations/{invitation}/accept"),
        Some(&ana_token),
        None,
        Body::Json(&json!({})),
    )?
    .status(200)?;
    tasks()?.status(401)
}

const ADMINS_ONLY: &str = "Only workspace admins can do that.";

/// A plain member may list the members but not remove one or invite; an
/// admin may invite.
fn members_managers(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (_, ana, _, ana_token) = env.identity("ana", Some("Ana"))?;
    let (_, cy, _, cy_token) = env.identity("cy", Some("Cy"))?;
    let ana_membership = env.member(ws.account_id, ana.expect("a user"), 0)?;
    env.member(ws.account_id, cy.expect("a user"), 1)?;
    let account = ws.account();
    let as_ana = |method: &str, path: &str, body: Body| {
        env.call(method, path, Some(&ana_token), Some(&account), body)
    };
    let index = as_ana("GET", "/settings/members", Body::None)?;
    index.status(200)?;
    index.same("/members/0/you", json!(false))?;
    as_ana(
        "DELETE",
        &format!("/settings/members/{ana_membership}"),
        Body::None,
    )?
    .refused(403, ADMINS_ONLY)?;
    let invite = json!({ "email_address": "x@contract.test" });
    as_ana("POST", "/settings/invitations", Body::Json(&invite))?.refused(403, ADMINS_ONLY)?;
    let invited = ws.post("/settings/invitations", invite.clone())?;
    let invitation = invited.at("/invitations/0/id").as_str().unwrap_or_default();
    as_ana(
        "DELETE",
        &format!("/settings/invitations/{invitation}"),
        Body::None,
    )?
    .refused(403, ADMINS_ONLY)?;
    let invite = json!({ "email_address": "y@contract.test" });
    env.call(
        "POST",
        "/settings/invitations",
        Some(&cy_token),
        Some(&account),
        Body::Json(&invite),
    )?
    .status(201)
}

fn settings_managers(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (ana_identity, ana, _, ana_token) = env.identity("ana", Some("Ana"))?;
    env.member(ws.account_id, ana.expect("a user"), 0)?;
    let account = ws.account();
    let as_ana = |method: &str, path: &str, body: Value| {
        env.call(
            method,
            path,
            Some(&ana_token),
            Some(&account),
            Body::Json(&body),
        )
    };
    let hook = json!({ "url": "https://hooks.example.test/x", "events": ["task.created"] });
    as_ana("POST", "/settings/webhooks", hook.clone())?.refused(403, ADMINS_ONLY)?;
    let extension = json!({ "name": "Recipes", "version": "1", "tools": [] });
    as_ana("PUT", "/extensions/recipes", extension)?.refused(403, ADMINS_ONLY)?;
    as_ana(
        "POST",
        "/settings/connections",
        json!({ "provider": "slack" }),
    )?
    .refused(403, ADMINS_ONLY)?;
    let workday = json!({ "preferences": { "timezone": "Europe/London", "theme": "dark" } });
    as_ana("PATCH", "/me", workday)?.refused(403, ADMINS_ONLY)?;
    let step = json!({ "step": "workday", "preferences": { "work_start": "07:00" } });
    as_ana("PATCH", "/onboarding", step)?.refused(403, ADMINS_ONLY)?;
    // Sending a workspace preference unchanged is not a change.
    as_ana(
        "PATCH",
        "/me",
        json!({ "preferences": { "timezone": "UTC" } }),
    )?
    .status(200)?;
    // A token acts as its user, so Ana's scoped token has her role.
    let scoped = env.session(
        ana_identity,
        Some(&["write:settings", "read:settings"]),
        Some(ws.account_id),
    )?;
    env.call(
        "POST",
        "/settings/webhooks",
        Some(&scoped),
        Some(&account),
        Body::Json(&hook),
    )?
    .refused(403, ADMINS_ONLY)?;
    let me = ws.get("/me")?;
    me.same("/account/preferences/timezone", json!("UTC"))?;
    me.same("/account/preferences/work_start", json!("09:00"))?;
    ws.get("/settings/webhooks")?.same("", json!([]))?;
    ws.get("/extensions")?.same("", json!([]))
}

/// Only the owner gives or takes the admin role.
fn members_roles(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (_, ana, _, ana_token) = env.identity("ana", Some("Ana"))?;
    let ana_membership = env.member(ws.account_id, ana.expect("a user"), 0)?;
    let account = ws.account();
    let as_ana = |method: &str, path: &str, body: Value| {
        env.call(
            method,
            path,
            Some(&ana_token),
            Some(&account),
            Body::Json(&body),
        )
    };
    let path = format!("/settings/members/{ana_membership}");
    let owners_only = "Only the workspace owner can change roles.";
    as_ana("PATCH", &path, json!({ "role": "admin" }))?.refused(403, owners_only)?;
    ws.patch(&path, json!({ "role": "owner" }))?
        .refused(422, "Role must be admin or member.")?;
    let made = ws.patch(&path, json!({ "role": "admin" }))?;
    made.status(200)?;
    let roles = made.pluck("/members", "role");
    if roles != vec![json!("owner"), json!("admin")] {
        return Err(format!("roles: {roles:?}"));
    }
    env.call("GET", "/me", Some(&ana_token), Some(&account), Body::None)?
        .same("/account/role", json!("admin"))?;
    let hook = json!({ "url": "https://hooks.example.com/aq", "events": ["task.created"] });
    as_ana("POST", "/settings/webhooks", hook)?.status(201)?;
    as_ana("PATCH", &path, json!({ "role": "member" }))?.refused(403, owners_only)?;
    let owner = ws.get("/settings/members")?;
    let owner_id = owner
        .at("/members/0/id")
        .as_str()
        .unwrap_or_default()
        .to_string();
    ws.patch(
        &format!("/settings/members/{owner_id}"),
        json!({ "role": "member" }),
    )?
    .refused(422, "The owner's role cannot be changed.")?;
    ws.patch(&path, json!({ "role": "member" }))?.status(200)?;
    env.call("GET", "/me", Some(&ana_token), Some(&account), Body::None)?
        .same("/account/role", json!("member"))
}

/// Look, layout, click and report email preferences are each member's own;
/// workday ones are the workspace's.
fn preferences_per_member(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (_, ana, _, ana_token) = env.identity("ana", Some("Ana"))?;
    env.member(ws.account_id, ana.expect("a user"), 0)?;
    let account = ws.account();
    let as_ana = |body: Body| env.call("PATCH", "/me", Some(&ana_token), Some(&account), body);
    let theme = json!({ "look": { "theme": "dark" }, "tokens": {}, "css": "body{}", "style": "" });
    let prefs = json!({ "preferences": { "custom_css": "body{}", "theme": "dark",
        "double_click_ms": 400, "layout": { "panes": [["tasks"]] }, "themes": { "Mine": theme },
        "weekly_report_email": true, "sidebar": { "hidden": ["/routines"], "width": 260 },
        "extension_state": { "personal": { "state": { "questions": { "answered": ["home"] } } } } } });
    let mine = as_ana(Body::Json(&prefs))?;
    mine.same(
        "/account/preferences/extension_state/personal/state/questions/answered",
        json!(["home"]),
    )?;
    mine.same("/account/preferences/custom_css", json!("body{}"))?;
    mine.same("/account/preferences/themes/Mine/css", json!("body{}"))?;
    mine.same("/account/preferences/weekly_report_email", json!(true))?;
    mine.same("/account/preferences/sidebar/width", json!(260))?;
    let owner = ws.get("/me")?;
    owner.same("/account/preferences/weekly_report_email", json!(false))?;
    owner.same("/account/preferences/sidebar", json!({}))?;
    owner.same("/account/preferences/extension_state", json!({}))?;
    owner.same("/account/preferences/custom_css", json!(""))?;
    owner.same("/account/preferences/theme", json!("system"))?;
    owner.same("/account/preferences/double_click_ms", json!(225))?;
    owner.same("/account/preferences/layout", json!({}))?;
    owner.same("/account/preferences/themes", json!({}))?;
    ws.patch(
        "/me",
        json!({ "preferences": { "work_start": "08:00", "font": "mono" } }),
    )?
    .status(200)?;
    let ana_me = env.call("GET", "/me", Some(&ana_token), Some(&account), Body::None)?;
    ana_me.same("/account/preferences/work_start", json!("08:00"))?;
    ana_me.same("/account/preferences/font", json!("sans"))?;
    // The hours without AI: each member's own, saved a field at a time.
    let hours = |key: &str, at: &str| ws.patch("/me", json!({ "preferences": { key: at } }));
    hours("ai_off_start", "21:00")?.status(200)?;
    hours("ai_off_end", "21:00")?.refused(422, "Choose two different times")?;
    hours("ai_off_end", "9 am")?.refused(422, "Ai off end is invalid")?;
    hours("ai_off_end", "09:00")?.same("/account/preferences/ai_off_end", json!("09:00"))?;
    let ana_me = env.call("GET", "/me", Some(&ana_token), Some(&account), Body::None)?;
    ana_me.same("/account/preferences/ai_off_start", json!(""))?;
    ana_me.same("/account/preferences/theme", json!("dark"))
}

fn settings_scoped_devices(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let scoped = ws.scoped(&["read:settings", "write:settings"])?;
    let account = ws.account();
    let as_scoped = |method: &str, path: &str| {
        env.call(method, path, Some(&scoped), Some(&account), Body::None)
    };
    as_scoped("GET", "/settings/passkeys")?
        .refused(403, "this token cannot use settings/passkeys")?;
    as_scoped("GET", "/settings/devices")?
        .refused(403, "this token cannot use settings/devices")?;
    let spare = ws.create("/settings/devices", json!({ "name": "Old phone" }))?;
    as_scoped("DELETE", &format!("/settings/devices/{spare}"))?
        .refused(403, "this needs a signed-in device, not a scoped token")?;
    ws.delete(&format!("/settings/devices/{spare}"))?
        .status(204)
}

fn members_owner(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let owner = ws.get("/settings/members")?;
    let id = owner.at("/members/0/id").as_str().unwrap_or_default();
    ws.delete(&format!("/settings/members/{id}"))?
        .refused(422, "The owner cannot be removed.")?;
    ws.delete(&format!("/settings/members/{}", Uuid::new_v4()))?
        .status(404)
}

/// A member leaves with the clean-up of being removed: their tokens bound
/// to the workspace stop working. The owner cannot leave.
fn members_leave(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (ana_identity, ana, _, ana_token) = env.identity("ana", Some("Ana"))?;
    env.member(ws.account_id, ana.ok_or("a user")?, 0)?;
    let bound = env.session(ana_identity, Some(&["read:tasks"]), Some(ws.account_id))?;
    let account = ws.account();
    let tasks = || env.call("GET", "/tasks", Some(&bound), Some(&account), Body::None);
    tasks()?.status(200)?;
    let leave = |token: &str| {
        env.call(
            "DELETE",
            "/settings/membership",
            Some(token),
            Some(&account),
            Body::None,
        )
    };
    let settings = env.session(ana_identity, Some(&["write:settings"]), Some(ws.account_id))?;
    leave(&settings)?.refused(403, "Only a full sign-in can leave a workspace.")?;
    leave(&ws.token)?.refused(
        422,
        "The owner cannot leave the workspace. Delete it instead, once it has no other members.",
    )?;
    leave(&ana_token)?.status(204)?;
    tasks()?.status(401)?;
    let names = ws.get("/settings/members")?.pluck("/members", "name");
    if names != vec![json!("Kim")] {
        return Err(format!("members after leaving: {names:?}"));
    }
    Ok(())
}

/// Deleting one's account takes a fresh sign-in code, and is refused while
/// the person owns a workspace with other members. Then the workspace they
/// own alone goes, they leave the others, and their token stops working.
fn profile_delete(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (_, ana, ana_email, ana_token) = env.identity("ana", Some("Ana"))?;
    let ana = ana.ok_or("a user")?;
    let own = env.account("Ana's workspace", ana)?;
    let shared = env.account("Ana's club", ana)?;
    let (_, cy, _, _) = env.identity("cy", Some("Cy"))?;
    env.member(shared, cy.ok_or("a user")?, 0)?;
    env.member(ws.account_id, ana, 0)?;
    let code = || -> Result<(String, String), String> {
        let asked = env.call_out(
            "POST",
            "/api/v1/session/code",
            &[
                ("Accept", "application/json"),
                ("Content-Type", "application/json"),
                ("X-Forwarded-For", "203.0.113.200"),
            ],
            Some(json!({ "email_address": ana_email }).to_string().as_bytes()),
        )?;
        asked.status(202)?;
        let pending = asked.at("/pending").as_str().ok_or("no pending token")?;
        let sent = mail::to(&ana_email)?;
        Ok((
            sent.subject
                .rsplit(' ')
                .next()
                .unwrap_or_default()
                .to_string(),
            pending.to_string(),
        ))
    };
    let delete = |body: Value| {
        env.call(
            "DELETE",
            "/profile",
            Some(&ana_token),
            None,
            Body::Json(&body),
        )
    };
    delete(json!({}))?.refused(422, "That code has expired. Request a new one.")?;
    let (first, pending) = code()?;
    delete(json!({ "code": first }))?.refused(422, "That code has expired. Request a new one.")?;
    delete(json!({ "code": "WRONG123", "pending": pending }))?
        .refused(422, "That code is not right. Check it and try again.")?;
    delete(json!({ "code": first, "pending": pending }))?.refused(
        422,
        "You own Ana's club, which has other members. Remove them or delete that workspace first.",
    )?;
    // The refused delete used nothing up: the same code still confirms.
    env.exec(
        sqlx::query("DELETE FROM memberships WHERE account_id = $1 AND user_id <> $2")
            .bind(shared)
            .bind(ana),
    )?;
    delete(json!({ "code": first, "pending": pending }))?.status(204)?;
    let left: i64 = env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM accounts WHERE id = ANY($1)")
            .bind(vec![own, shared]),
    )?;
    if left != 0 {
        return Err(format!("{left} of Ana's own workspaces are left"));
    }
    let names = ws.get("/settings/members")?.pluck("/members", "name");
    if names != vec![json!("Kim")] {
        return Err(format!("members after deleting Ana: {names:?}"));
    }
    env.call(
        "GET",
        "/me",
        Some(&ana_token),
        Some(&ws.account()),
        Body::None,
    )?
    .status(401)
}

/// The invited address gets a message naming the workspace, escaped in the
/// HTML part, with a sign-in link that fills in the address.
/// Accepting an invitation tells the owner and admins who joined, and
/// nobody else.
fn invitee_joining(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (_, cy, _, cy_token) = env.identity("cy", Some("Cy"))?;
    let (_, dee, _, dee_token) = env.identity("dee", Some("Dee"))?;
    let (_, ana, ana_email, ana_token) = env.identity("ana", Some("Ana"))?;
    env.member(ws.account_id, cy.ok_or("a user")?, 1)?;
    env.member(ws.account_id, dee.ok_or("a user")?, 0)?;
    let ana_account = env.account("Ana's workspace", ana.ok_or("a user")?)?;
    ws.post(
        "/settings/invitations",
        json!({ "email_address": ana_email }),
    )?
    .status(201)?;
    let me = env.call(
        "GET",
        "/me",
        Some(&ana_token),
        Some(&ana_account.to_string()),
        Body::None,
    )?;
    let invitation = me
        .at("/invitations/0/id")
        .as_str()
        .ok_or("no invitation in /me")?
        .to_string();
    env.call(
        "POST",
        &format!("/invitations/{invitation}/accept"),
        Some(&ana_token),
        None,
        Body::Json(&json!({})),
    )?
    .status(200)?;
    let account = ws.account();
    let joined = |token: &str| -> Result<Vec<Value>, String> {
        let list = env.call(
            "GET",
            "/notifications",
            Some(token),
            Some(&account),
            Body::None,
        )?;
        list.status(200)?;
        Ok(list
            .body
            .as_array()
            .map(|all| {
                all.iter()
                    .filter(|n| n["kind"] == json!("member_joined"))
                    .map(|n| json!([n["title"], n["path"]]))
                    .collect()
            })
            .unwrap_or_default())
    };
    let told = vec![json!([
        "Ana joined Kim's workspace",
        format!("/{account}/settings/workspace")
    ])];
    for (who, token, expected) in [
        ("the owner", ws.token.as_str(), told.clone()),
        ("an admin", cy_token.as_str(), told),
        ("a member", dee_token.as_str(), vec![]),
        ("Ana", ana_token.as_str(), vec![]),
    ] {
        let got = joined(token)?;
        if got != expected {
            return Err(format!("{who} was told {got:?}, expected {expected:?}"));
        }
    }

    // In a sealed workspace the notification opens Encryption, where the
    // newcomer is verified.
    let sealed = env.workspace()?;
    super::keys::install(env, sealed.account_id, json!({ "pages": 1 }))?;
    let (_, bo, bo_email, bo_token) = env.identity("bo", Some("Bo"))?;
    let bo_account = env.account("Bo's workspace", bo.ok_or("a user")?)?;
    sealed
        .post(
            "/settings/invitations",
            json!({ "email_address": bo_email }),
        )?
        .status(201)?;
    let invitation = env
        .call(
            "GET",
            "/me",
            Some(&bo_token),
            Some(&bo_account.to_string()),
            Body::None,
        )?
        .at("/invitations/0/id")
        .as_str()
        .ok_or("no invitation in /me")?
        .to_string();
    env.call(
        "POST",
        &format!("/invitations/{invitation}/accept"),
        Some(&bo_token),
        None,
        Body::Json(&json!({})),
    )?
    .status(200)?;
    let list = sealed.get("/notifications")?;
    let told = list
        .body
        .as_array()
        .and_then(|all| all.iter().find(|n| n["kind"] == json!("member_joined")))
        .ok_or("the sealed workspace's owner was not told")?;
    let expected = json!([
        "Bo joined Kim's workspace",
        "Verify Bo so they can read encrypted notes.",
        format!("/{}/settings/encryption", sealed.account_id)
    ]);
    if json!([told["title"], told["body"], told["path"]]) != expected {
        return Err(format!("the sealed workspace's owner was told {told}"));
    }
    Ok(())
}

fn invitation_mail(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let address = format!("zoe-{}@contract.test", Uuid::new_v4().simple());
    ws.post("/settings/invitations", json!({ "email_address": address }))?
        .status(201)?;
    let sent = mail::to(&address)?;
    let link = format!("/session/new?email={}", address.replace('@', "%40"));
    let checks = [
        ("recipient", sent.to.contains(&address)),
        (
            "subject",
            sent.subject == "You're invited to Kim's workspace on Aquamarine",
        ),
        (
            "text",
            sent.text
                .contains("You were invited to the workspace Kim's workspace.")
                && sent.text.contains(&format!("{link}\n"))
                && sent.text.contains("choose Join under Workspaces."),
        ),
        (
            "html",
            sent.html.contains("<strong>Kim&#39;s workspace</strong>")
                && sent
                    .html
                    .contains(&format!("{link}\">Sign in to Aquamarine</a>")),
        ),
    ];
    match checks.iter().find(|(_, ok)| !ok) {
        Some((part, _)) => Err(format!("the invitation's {part} is not as Rails writes it")),
        None => Ok(()),
    }
}

/// An address is stripped and lowercased. Someone who already has a
/// profile is invited too, and joins only by accepting with a full session;
/// a scoped token or another person cannot accept for them.
fn invitations(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let address = format!("Zoe-{}@Contract.TEST", Uuid::new_v4().simple());
    let invited = ws.post(
        "/settings/invitations",
        json!({ "email_address": format!("  {address} ") }),
    )?;
    invited.status(201)?;
    invited.same(
        "/invitations/0/email_address",
        json!(address.to_lowercase()),
    )?;
    ws.post("/settings/invitations", json!({ "email_address": "nope" }))?
        .refused(422, "That email address does not look right.")?;
    ws.post("/settings/invitations", json!({}))?.status(400)?;
    let (_, ana, ana_email, ana_token) = env.identity("ana", Some("Ana"))?;
    let ana_account = env
        .account("Ana's workspace", ana.ok_or("a user")?)?
        .to_string();
    let invited = ws.post(
        "/settings/invitations",
        json!({ "email_address": ana_email.to_uppercase() }),
    )?;
    invited.status(201)?;
    if invited.pluck("/members", "role") != vec![json!("owner")] {
        return Err(format!("members: {:?}", invited.pluck("/members", "role")));
    }
    let pending = invited.pluck("/invitations", "email_address");
    if pending != vec![json!(address.to_lowercase()), json!(ana_email)] {
        return Err(format!("invitations: {pending:?}"));
    }
    let me = env.call(
        "GET",
        "/me",
        Some(&ana_token),
        Some(&ana_account),
        Body::None,
    )?;
    me.same("/invitations/0/account_name", json!("Kim's workspace"))?;
    let invitation = me
        .at("/invitations/0/id")
        .as_str()
        .ok_or("no invitation in /me")?
        .to_string();
    let accept = format!("/invitations/{invitation}/accept");
    let scoped = ws.scoped(&["write:workspace"])?;
    env.call("POST", &accept, Some(&scoped), None, Body::Json(&json!({})))?
        .refused(403, "this token cannot use invitations")?;
    env.call(
        "POST",
        &accept,
        Some(&ws.token),
        None,
        Body::Json(&json!({})),
    )?
    .status(404)?;
    let joined = env.call(
        "POST",
        &accept,
        Some(&ana_token),
        None,
        Body::Json(&json!({})),
    )?;
    joined.same(
        "",
        json!({ "id": ws.account(), "name": "Kim's workspace", "onboarded": true,
            "setup_pending": true }),
    )?;
    env.call(
        "POST",
        &accept,
        Some(&ana_token),
        None,
        Body::Json(&json!({})),
    )?
    .status(404)?;
    let members = ws.get("/settings/members")?;
    members.same("/members/1/email_address", json!(ana_email))?;
    env.call(
        "GET",
        "/me",
        Some(&ana_token),
        Some(&ana_account),
        Body::None,
    )?
    .same("/invitations", json!([]))?;
    // Inviting a member again sends nothing new.
    ws.post(
        "/settings/invitations",
        json!({ "email_address": ana_email }),
    )?
    .same("/invitations/1", Value::Null)?;

    let (_, cy, cy_email, cy_token) = env.identity("cy", Some("Cy"))?;
    let cy_account = env
        .account("Cy's workspace", cy.ok_or("a user")?)?
        .to_string();
    ws.post(
        "/settings/invitations",
        json!({ "email_address": cy_email }),
    )?
    .status(201)?;
    let me = env.call("GET", "/me", Some(&cy_token), Some(&cy_account), Body::None)?;
    let invitation = me
        .at("/invitations/0/id")
        .as_str()
        .unwrap_or_default()
        .to_string();
    env.call(
        "DELETE",
        &format!("/invitations/{invitation}"),
        Some(&cy_token),
        None,
        Body::None,
    )?
    .status(204)?;
    ws.get("/settings/members")?
        .same("/invitations/1", Value::Null)
}

/// Inviting a pending address again within 10 minutes mails it nothing new
/// and counts nothing; after that it is mailed again. A member creates or
/// mails at most 20 invitations an hour, each counted once.
fn invitations_limited(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let address = format!("zoe-{}@contract.test", Uuid::new_v4().simple());
    let invite =
        |address: &str| ws.post("/settings/invitations", json!({ "email_address": address }));
    let invitation = id_of(invite(&address)?.at("/invitations/0"))?;
    mail::to(&address)?;
    mail::forget(&address);
    invite(&address)?.same("/invitations/0/id", json!(invitation))?;
    // A job queued with the answer is either still queued or has already
    // written its message.
    let queued: i64 = env.scalar(
        sqlx::query_scalar("SELECT COUNT(*) FROM queue_jobs WHERE args ->> 'invitation_id' = $1")
            .bind(invitation.clone()),
    )?;
    let dir = std::env::var("CONTRACT_MAIL_DIR").map_err(|e| e.to_string())?;
    if queued != 0 || std::path::Path::new(&dir).join(&address).exists() {
        return Err("inviting the address again mailed it again".into());
    }
    env.exec(
        sqlx::query(
            "UPDATE invitations SET mailed_at = mailed_at - interval '11 minutes' WHERE id = $1",
        )
        .bind(Uuid::parse_str(&invitation).map_err(|e| e.to_string())?),
    )?;
    invite(&address)?.same("/invitations/0/id", json!(invitation))?;
    mail::to(&address)?;
    // Each mail counts, the one sent again too: 2 so far.
    for _ in 2..20 {
        invite(&format!("cy-{}@contract.test", Uuid::new_v4().simple()))?.status(201)?;
    }
    invite(&format!("dee-{}@contract.test", Uuid::new_v4().simple()))?
        .refused(429, "You can send 20 invitations an hour. Try again later.")
}

/// Deleting an invitation, or the account of the admin who sent it, does
/// not give its mail back: an admin invites and deletes one address 20
/// times, and their next invite is refused. Once they delete their account,
/// the owner, who has sent none, is refused too.
fn invitations_limited_after_delete(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (_, ana, ana_email, ana_token) = env.identity("ana", Some("Ana"))?;
    let membership = env.member(ws.account_id, ana.expect("a user"), 0)?;
    ws.patch(
        &format!("/settings/members/{membership}"),
        json!({ "role": "admin" }),
    )?
    .status(200)?;
    let address = format!("zed-{}@contract.test", Uuid::new_v4().simple());
    let as_ana = |method: &str, path: &str, body: Value| {
        env.call(
            method,
            path,
            Some(&ana_token),
            Some(&ws.account()),
            Body::Json(&body),
        )
    };
    let invite = || {
        as_ana(
            "POST",
            "/settings/invitations",
            json!({ "email_address": address }),
        )
    };
    for _ in 0..20 {
        let id = id_of(invite()?.at("/invitations/0"))?;
        as_ana("DELETE", &format!("/settings/invitations/{id}"), json!({}))?.status(204)?;
    }
    invite()?.refused(429, "You can send 20 invitations an hour. Try again later.")?;

    let asked = env.call_out(
        "POST",
        "/api/v1/session/code",
        &[
            ("Accept", "application/json"),
            ("Content-Type", "application/json"),
            ("X-Forwarded-For", "203.0.113.211"),
        ],
        Some(json!({ "email_address": ana_email }).to_string().as_bytes()),
    )?;
    asked.status(202)?;
    let pending = asked.at("/pending").clone();
    let code = mail::to(&ana_email)?
        .subject
        .rsplit(' ')
        .next()
        .unwrap_or_default()
        .to_string();
    env.call(
        "DELETE",
        "/profile",
        Some(&ana_token),
        None,
        Body::Json(&json!({ "code": code, "pending": pending })),
    )?
    .status(204)?;
    ws.post(
        "/settings/invitations",
        json!({ "email_address": format!("eve-{}@contract.test", Uuid::new_v4().simple()) }),
    )?
    .refused(
        429,
        "This workspace can send 20 invitations an hour. Try again later.",
    )
}

/// Asks for creation options and answers them with `ceremony` changed by
/// `change`, the way a browser posts `navigator.credentials.create`.
fn register(
    ws: &Workspace,
    key: &Authenticator,
    name: &str,
    change: impl FnOnce(&mut Ceremony),
) -> Result<(Resp, Value), String> {
    let options = ws.post("/settings/passkeys/options", json!({}))?;
    options.ok()?;
    let challenge = options.at("/challenge").as_str().ok_or("no challenge")?;
    let mut ceremony = Ceremony::new(challenge);
    change(&mut ceremony);
    let body = json!({
        "challenge_token": options.at("/challenge_token"),
        "credential": key.create(&ceremony),
        "name": name,
    });
    Ok((ws.post("/settings/passkeys", body.clone())?, body))
}

fn passkey(ws: &Workspace, name: &str) -> Result<Uuid, String> {
    let key = Authenticator::new(0)?;
    let (resp, _) = register(ws, &key, name, |_| {})?;
    resp.status(201)?;
    Uuid::parse_str(&id_of(&resp.body)?).map_err(|e| e.to_string())
}

fn passkeys(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = passkey(&ws, "YubiKey")?;
    let options = ws.post("/settings/passkeys/options", json!({}))?;
    env.expect(&options, "settings_passkeys_options")?;
    options.same("/user/displayName", json!("Kim"))?;
    let renamed = ws.patch(
        &format!("/settings/passkeys/{id}"),
        json!({ "name": "Blue key" }),
    )?;
    env.expect(&renamed, "settings_passkeys_update")?;
    let index = ws.get("/settings/passkeys")?;
    env.expect(&index, "settings_passkeys_index")?;
    index.same("/0/name", json!("Blue key"))?;
    ws.delete(&format!("/settings/passkeys/{id}"))?
        .status(204)?;
    ws.get("/settings/passkeys")?.same("", json!([]))
}

/// The server runs with emailed codes and without GitHub or Google
/// credentials, so a linked provider can always be disconnected and is
/// reported as not offered.
fn sign_in_methods(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    env.exec(
        sqlx::query("UPDATE identities SET github_id = $2, github_login = 'kim' WHERE id = $1")
            .bind(ws.identity_id)
            .bind(Uuid::new_v4().simple().to_string()),
    )?;
    let shown = ws.get("/settings/sign_in_methods")?;
    env.expect(&shown, "settings_sign_in_methods_show")?;
    shown.same("/email_codes", json!(true))?;
    shown.same("/passkeys", json!(0))?;
    shown.same(
        "/github",
        json!({ "offered": false, "linked": true, "account": "kim", "can_disconnect": true }),
    )?;
    shown.same(
        "/google",
        json!({ "offered": false, "linked": false, "account": null, "can_disconnect": false }),
    )?;

    passkey(&ws, "YubiKey")?;
    env.exec(
        sqlx::query(
            "UPDATE identities SET google_sub = $2, google_email = 'kim@gmail.com' WHERE id = $1",
        )
        .bind(ws.identity_id)
        .bind(Uuid::new_v4().simple().to_string()),
    )?;
    let shown = ws.get("/settings/sign_in_methods")?;
    shown.same("/passkeys", json!(1))?;
    shown.same("/google/account", json!("kim@gmail.com"))?;
    shown.same("/google/can_disconnect", json!(true))
}

/// The stored row is what webauthn-ruby stores: the credential id, the
/// COSE key in base64url and the authenticator's sign count.
fn passkey_registration(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let key = Authenticator::new(41)?;
    let (resp, _) = register(&ws, &key, "", |_| {})?;
    resp.status(201)?;
    resp.same("/name", json!("Passkey"))?;
    env.insert(
        sqlx::query("SELECT id FROM passkeys WHERE identity_id = $1 AND external_id = $2 AND public_key = $3 AND sign_count = 41")
            .bind(ws.identity_id)
            .bind(key.credential_id())
            .bind(URL_SAFE_NO_PAD.encode(key.cose_key())),
    )
    .map_err(|e| format!("stored passkey: {e}"))?;
    let none = Authenticator::new(0)?;
    register(&ws, &none, "Phone", |c| c.format = "none")?
        .0
        .status(201)?;
    let options = ws.post("/settings/passkeys/options", json!({}))?;
    let mut excluded: Vec<Value> = options.pluck("/excludeCredentials", "id");
    excluded.sort_by_key(Value::to_string);
    let mut expected = vec![json!(key.credential_id()), json!(none.credential_id())];
    expected.sort_by_key(Value::to_string);
    if excluded != expected {
        return Err(format!("excludeCredentials: {excluded:?}"));
    }
    Ok(())
}

fn passkey_refusals(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let key = Authenticator::new(0)?;
    let failed = |change: fn(&mut Ceremony), error: &str| -> Outcome {
        register(&ws, &key, "Bad", change)?
            .0
            .refused(422, &format!("Registration failed: WebAuthn::{error}"))
    };
    failed(
        |c| c.challenge = "c3RhbGUtY2hhbGxlbmdl",
        "ChallengeVerificationError",
    )?;
    failed(
        |c| c.origin = "https://evil.example",
        "OriginVerificationError",
    )?;
    failed(|c| c.rp_id = "evil.example", "RpIdVerificationError")?;
    failed(|c| c.without_user(), "UserPresenceVerificationError")?;
    failed(
        |c| c.without_verification(),
        "UserVerifiedVerificationError",
    )?;
    failed(
        |c| c.bad_signature = true,
        "AttestationStatementVerificationError",
    )?;

    let (_, body) = register(&ws, &key, "Bad", |c| c.origin = "https://evil.example")?;
    let mut tampered = body.clone();
    let token = body["challenge_token"].as_str().unwrap_or_default();
    tampered["challenge_token"] = json!(format!("{token}0"));
    ws.post("/settings/passkeys", tampered)?
        .refused(422, "The registration request expired. Start again.")?;
    let mut missing = body.clone();
    missing["challenge_token"] = Value::Null;
    ws.post("/settings/passkeys", missing)?
        .refused(422, "The registration request expired. Start again.")?;
    let mut no_credential = body;
    no_credential["credential"] = Value::Null;
    ws.post("/settings/passkeys", no_credential)?.status(400)?;

    let long = "k".repeat(81);
    register(&ws, &key, &long, |_| {})?
        .0
        .refused(422, "Name is too long (maximum is 80 characters)")?;
    ws.get("/settings/passkeys")?.same("", json!([]))?;

    let (stored, replay) = register(&ws, &key, "Key", |_| {})?;
    stored.status(201)?;
    ws.post("/settings/passkeys", replay)?.status(500)?;
    let names = ws.get("/settings/passkeys")?.pluck("", "name");
    if names != [json!("Key")] {
        return Err(format!("passkeys after a replay: {names:?}"));
    }
    Ok(())
}

fn passkey_other_identity(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let other = env.workspace()?;
    let id = passkey(&other, "Theirs")?;
    ws.patch(
        &format!("/settings/passkeys/{id}"),
        json!({ "name": "Mine now" }),
    )?
    .status(404)?;
    ws.delete(&format!("/settings/passkeys/{id}"))?
        .status(404)?;
    other
        .get("/settings/passkeys")?
        .same("/0/name", json!("Theirs"))
}

/// An extension's token stored without scopes, as tokens were made before
/// scopes were required, reaches nothing beyond its own records.
fn old_extension_token(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    super::extensions::install(&ws, "people")?;
    let person = ws.create(
        "/extensions/people/records/people",
        json!({ "data": { "name": "Lee" } }),
    )?;
    let token = Uuid::new_v4().simple().to_string();
    env.exec(
        sqlx::query("INSERT INTO sessions (identity_id, token, kind, name, account_id, extension_id, created_at, updated_at) VALUES ($1, $2, 'extension', 'People (extension)', $3, 'people', now(), now())")
            .bind(ws.identity_id)
            .bind(aquamarine_contract::token_digest(&token))
            .bind(ws.account_id),
    )?;
    let (token, account) = (Some(token.as_str()), Some(ws.account()));
    env.call("GET", "/tasks", token, account.as_deref(), Body::None)?
        .status(403)?;
    // Its own extension's records it still reaches.
    let own = env.call(
        "GET",
        "/extensions/people/records/people",
        token,
        account.as_deref(),
        Body::None,
    )?;
    own.status(200)?;
    if own.pluck("", "id") != vec![json!(person)] {
        return Err(format!("own records: {:?}", own.pluck("", "id")));
    }
    // Nor can it make a token with more than it has.
    for child in [
        json!({ "name": "Child" }),
        json!({ "name": "Child", "scopes": ["read:tasks"] }),
    ] {
        env.call(
            "POST",
            "/settings/devices",
            token,
            account.as_deref(),
            Body::Json(&child),
        )?
        .status(403)?;
    }
    Ok(())
}

fn device_refusals(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let other = env.workspace()?;
    let theirs = other.create("/settings/devices", json!({ "name": "Their phone" }))?;
    ws.delete(&format!("/settings/devices/{theirs}"))?
        .status(404)?;
    ws.delete("/settings/devices/not-a-uuid")?.status(404)?;
    let index = ws.get("/settings/devices")?;
    let current = index
        .at("")
        .as_array()
        .and_then(|all| all.iter().find(|d| d["current"] == json!(true)))
        .ok_or("no current device")?;
    ws.delete(&format!("/settings/devices/{}", id_of(current)?))?
        .refused(
            422,
            "This device is the one you are using. Sign out instead.",
        )?;

    let unknown = ws.post(
        "/settings/devices",
        json!({ "name": "Odd", "scopes": ["read:everything"] }),
    )?;
    let error = unknown.at("/error").as_str().unwrap_or_default();
    if unknown.status != 422 || !error.starts_with("Scopes must be from read:") {
        return Err(format!("unknown scope: {} {error:?}", unknown.status));
    }

    let scoped = ws.scoped(&["write:settings", "read:tasks"])?;
    let as_scoped = |body: Value| {
        env.call(
            "POST",
            "/settings/devices",
            Some(&scoped),
            Some(&ws.account()),
            Body::Json(&body),
        )
    };
    as_scoped(json!({ "scopes": ["read:tasks"], "extension_id": "com.example.notes" }))?.refused(
        403,
        "this token cannot grant access to com.example.notes's records",
    )?;
    as_scoped(json!({ "scopes": ["read:tasks", "read:notes"] }))?
        .refused(403, "this token cannot grant read:notes")?;
    as_scoped(json!({ "key_token": "x" }))?.refused(
        403,
        "only the app's own sessions can make a token that carries keys",
    )?;
    // A name is cut to 60 characters, and a name that would make its
    // tasks look like a workflow's is refused.
    ws.post("/settings/devices", json!({ "name": "x".repeat(70) }))?
        .same("/name", json!("x".repeat(60)))?;
    ws.post("/settings/devices", json!({ "name": "Workflow: Tidy" }))?
        .refused(422, "A token's name can't start with \"Workflow:\"")?;
    ws.post("/settings/devices", json!({ "name": " web App\u{200b}" }))?
        .refused(422, "A token's name can't be \"Web app\"")?;
    ws.post("/settings/devices", json!({ "name": "\u{1}" }))?
        .refused(422, "Name can't be blank")?;
    // Without scopes an extension's token would reach everything.
    let unscoped = "An extension's token needs its scopes and extension_id";
    ws.post(
        "/settings/devices",
        json!({ "kind": "extension", "extension_id": "people" }),
    )?
    .refused(422, unscoped)?;
    ws.post("/settings/devices", json!({ "extension_id": "people" }))?
        .refused(422, unscoped)?;
    ws.post(
        "/settings/devices",
        json!({ "kind": "extension", "scopes": ["read:notes"] }),
    )?
    .refused(422, unscoped)?;
    ws.post(
        "/settings/devices",
        json!({ "kind": "extension", "extension_id": "people", "scopes": [] }),
    )?
    .same("/kind", json!("extension"))?;
    ws.post(
        "/settings/devices",
        json!({ "kind": "extension", "extension_id": "people", "scopes": ["read:tasks", "run:workflows"] }),
    )?
    .refused(
        422,
        "An extension's token cannot run or propose workflows, or suggest changes",
    )?;
    ws.post("/settings/devices", json!({ "key_token": "x" }))?
        .refused(
            403,
            "only a desktop device that holds the whole account key can make a token that carries keys",
        )
}

fn tags(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create(
        "/tasks",
        json!({ "title": "Plant tomatoes", "tags": ["garden", "outside"] }),
    )?;
    let index = ws.get("/settings/tags")?;
    env.expect(&index, "settings_tags_index")?;
    let garden = index
        .at("")
        .as_array()
        .and_then(|tags| tags.iter().find(|t| t["name"] == "garden"))
        .cloned()
        .ok_or("no garden tag")?;
    if garden["uses"] != json!(1) {
        return Err(format!("garden: {garden}"));
    }
    let id = garden["id"].as_str().unwrap_or_default();
    let updated = ws.patch(&format!("/settings/tags/{id}"), json!({ "color": "green" }))?;
    env.expect(&updated, "settings_tags_update")?;
    updated.same("/color", json!("green"))?;
    let outside = index
        .at("")
        .as_array()
        .and_then(|tags| tags.iter().find(|t| t["name"] == "outside"))
        .and_then(|t| t["id"].as_str())
        .ok_or("no outside tag")?
        .to_string();
    let task = ws.create("/tasks", json!({ "title": "Weed #outside beds" }))?;
    let page = ws.create(
        "/pages",
        json!({ "title": "Beds", "body": "#outside work" }),
    )?;
    ws.delete(&format!("/settings/tags/{outside}"))?
        .status(204)?;
    let names = ws.get("/settings/tags")?.pluck("", "name");
    if names != vec![json!("garden")] {
        return Err(format!("tags: {names:?}"));
    }
    // Left as `#outside`, the next save would make the tag again.
    ws.get(&format!("/tasks/{task}"))?
        .same("/title", json!("Weed outside beds"))?;
    ws.get(&format!("/pages/{page}"))?
        .same("/body", json!("outside work"))
}

fn tag_rename(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create(
        "/tasks",
        json!({ "title": "Sow seeds", "tags": ["garden", "beans"] }),
    )?;
    let index = ws.get("/settings/tags")?;
    let id = |name: &str| {
        index
            .at("")
            .as_array()
            .and_then(|tags| tags.iter().find(|t| t["name"] == name))
            .and_then(|t| t["id"].as_str())
            .map(str::to_string)
            .ok_or(format!("no {name} tag"))
    };
    let (garden, beans) = (id("garden")?, id("beans")?);
    let task = ws.create("/tasks", json!({ "title": "Water #garden" }))?;
    let page = ws.create(
        "/pages",
        json!({ "title": "Plot", "body": "---\ntags: [garden]\n---\nSee #Garden, not `#garden`" }),
    )?;
    let renamed = ws.put(
        &format!("/settings/tags/{garden}"),
        json!({ "name": "  Herb Garden " }),
    )?;
    renamed.status(200)?;
    renamed.same("/name", json!("herb-garden"))?;
    renamed.same("/uses", json!(2))?;
    ws.get(&format!("/tasks/{task}"))?
        .same("/title", json!("Water #herb-garden"))?;
    ws.get(&format!("/pages/{page}"))?.same(
        "/body",
        json!("---\ntags: [herb-garden]\n---\nSee #herb-garden, not `#garden`"),
    )?;
    let beans_path = format!("/settings/tags/{beans}");
    ws.patch(&beans_path, json!({ "name": "HERB garden" }))?
        .refused(422, "Name has already been taken")?;
    ws.patch(&beans_path, json!({ "name": " " }))?
        .refused(422, "Name can't be blank")?;
    ws.patch(&beans_path, json!({ "name": "b".repeat(41) }))?
        .refused(422, "Name is too long (maximum is 40 characters)")?;
    ws.patch(&beans_path, json!({ "color": "orange" }))?
        .refused(422, "Color is not included in the list")?;
    ws.patch(
        &format!("/settings/tags/{}", Uuid::new_v4()),
        json!({ "color": "blue" }),
    )?
    .refused(404, "not found")
}

/// A tag renamed while a delete runs stays, under its new name, and the
/// delete answers 409. A name another save takes while a rename runs
/// answers 422.
fn tags_changed_meanwhile(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create(
        "/tasks",
        json!({ "title": "Sow", "tags": ["garden", "beans"] }),
    )?;
    let index = ws.get("/settings/tags")?;
    let id = |name: &str| {
        index
            .at("")
            .as_array()
            .and_then(|tags| tags.iter().find(|t| t["name"] == name))
            .and_then(|t| t["id"].as_str())
            .and_then(|id| Uuid::parse_str(id).ok())
            .ok_or(format!("no {name} tag"))
    };
    let (garden, beans) = (id("garden")?, id("beans")?);

    let mut tx = env.begin()?;
    env.exec_in(
        &mut tx,
        sqlx::query("SELECT id FROM tags WHERE id = $1 FOR UPDATE").bind(garden),
    )?;
    let deleted = std::thread::scope(|scope| {
        let request = scope.spawn(|| ws.delete(&format!("/settings/tags/{garden}")));
        env.wait_for_lock("DELETE FROM tags")?;
        env.exec_in(
            &mut tx,
            sqlx::query("UPDATE tags SET name = 'orchard' WHERE id = $1").bind(garden),
        )?;
        env.commit(tx)?;
        request
            .join()
            .map_err(|_| "the request panicked".to_string())?
    })?;
    deleted.refused(
        409,
        "The tag or a record that uses it changed meanwhile. Try again.",
    )?;
    let names = ws.get("/settings/tags")?.pluck("", "name");
    if !names.contains(&json!("orchard")) {
        return Err(format!("tags after the refused delete: {names:?}"));
    }

    let mut tx = env.begin()?;
    env.exec_in(
        &mut tx,
        sqlx::query(
            "INSERT INTO tags (account_id, name, color, created_at, updated_at) \
             VALUES ($1, 'peas', 'blue', now(), now())",
        )
        .bind(ws.account_id),
    )?;
    let renamed = std::thread::scope(|scope| {
        let request = scope.spawn(|| {
            ws.patch(
                &format!("/settings/tags/{beans}"),
                json!({ "name": "peas" }),
            )
        });
        env.wait_for_lock("UPDATE tags")?;
        env.commit(tx)?;
        request
            .join()
            .map_err(|_| "the request panicked".to_string())?
    })?;
    renamed.refused(422, "Name has already been taken")?;

    // A colour another request set while a rename runs is not overwritten
    // with the colour the rename read: the rename answers 409.
    let mut tx = env.begin()?;
    env.exec_in(
        &mut tx,
        sqlx::query("SELECT id FROM tags WHERE id = $1 FOR UPDATE").bind(beans),
    )?;
    let recoloured = std::thread::scope(|scope| {
        let request = scope.spawn(|| {
            ws.patch(
                &format!("/settings/tags/{beans}"),
                json!({ "name": "runner beans" }),
            )
        });
        env.wait_for_lock("UPDATE tags")?;
        env.exec_in(
            &mut tx,
            sqlx::query("UPDATE tags SET color = 'red' WHERE id = $1").bind(beans),
        )?;
        env.commit(tx)?;
        request
            .join()
            .map_err(|_| "the request panicked".to_string())?
    })?;
    recoloured.refused(
        409,
        "The tag or a record that uses it changed meanwhile. Try again.",
    )?;
    let colour: String = env.scalar(
        sqlx::query_scalar("SELECT name || ' ' || color FROM tags WHERE id = $1").bind(beans),
    )?;
    if colour != "beans red" {
        return Err(format!("the tag after the refused rename: {colour}"));
    }
    Ok(())
}

fn import(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let parts = [(
        "notes[]",
        "Imported.md",
        "# Imported\n\nA note from elsewhere.\n",
    )];
    let resp = ws.call("POST", "/settings/import", Body::Multipart(&parts))?;
    env.expect(&resp, "settings_import")?;
    resp.same("/created", json!(1))?;
    let titles = ws.get("/pages")?.pluck("", "title");
    if titles != vec![json!("Imported")] {
        return Err(format!("pages after import: {titles:?}"));
    }
    Ok(())
}

fn zip_of(entries: &[(&str, &[u8])]) -> Vec<u8> {
    use std::io::Write;
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for (name, contents) in entries {
        zip.start_file(*name, options).expect("a zip entry");
        zip.write_all(contents).expect("zip contents");
    }
    zip.finish().expect("a zip").into_inner()
}

/// Folders become folder pages; hidden files are passed over, a note over
/// 2 MB is skipped, and a note imported again with other text is kept
/// beside the existing one as a copy, once per text.
fn import_vault(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let big = vec![b'a'; 2 * 1024 * 1024 + 1];
    let vault = zip_of(&[
        ("Folder/Hello.md", b"# Hello"),
        (".obsidian/Hidden.md", b"x"),
        ("Big.md", &big),
    ]);
    let resp = ws.call(
        "POST",
        "/settings/import",
        Body::Files(&[("vault", "vault.zip", &vault)]),
    )?;
    resp.status(200)?;
    resp.same("", json!({ "created": 1, "updated": 0, "skipped": 1 }))?;
    let again = zip_of(&[("folder/hello.md", b"# Hello again")]);
    let resp = ws.call(
        "POST",
        "/settings/import",
        Body::Files(&[("vault", "vault.zip", &again)]),
    )?;
    resp.same("", json!({ "created": 1, "updated": 0, "skipped": 0 }))?;
    let resp = ws.call(
        "POST",
        "/settings/import",
        Body::Files(&[("vault", "vault.zip", &again)]),
    )?;
    resp.same("", json!({ "created": 0, "updated": 0, "skipped": 0 }))?;
    let third = zip_of(&[("Folder/Hello.md", b"# Hello a third time")]);
    let resp = ws.call(
        "POST",
        "/settings/import",
        Body::Files(&[("vault", "vault.zip", &third)]),
    )?;
    resp.same("", json!({ "created": 1, "updated": 0, "skipped": 0 }))?;
    let pages = ws.get("/pages")?;
    let all = pages.at("").as_array().cloned().unwrap_or_default();
    let folder = all
        .iter()
        .find(|p| p["kind"] == "folder")
        .map(|p| p["id"].clone())
        .unwrap_or_default();
    let mut shape = Vec::new();
    for p in &all {
        let body = if p["kind"] == "page" {
            ws.get(&format!("/pages/{}", aquamarine_contract::id_of(p)?))?
                .at("/body")
                .clone()
        } else {
            Value::Null
        };
        shape.push(json!([
            p["kind"],
            p["title"],
            p["parent_id"] == folder,
            body
        ]));
    }
    shape.sort_by_key(|s| s[1].as_str().unwrap_or_default().to_string());
    let expected = vec![
        json!(["folder", "Folder", false, null]),
        json!(["page", "Hello", true, "# Hello"]),
        json!(["page", "Hello (imported 2)", true, "# Hello a third time"]),
        json!(["page", "Hello (imported)", true, "# Hello again"]),
    ];
    if shape != expected {
        return Err(format!("pages after import: {shape:?}"));
    }
    Ok(())
}

fn import_refused(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.call("POST", "/settings/import", Body::None)?
        .refused(422, "Choose a vault zip or some .md files.")?;
    ws.call(
        "POST",
        "/settings/import",
        Body::Files(&[("vault", "bad.zip", b"nope")]),
    )?
    .refused(422, "That file is not a zip archive.")
}

/// An import request sent over a raw connection: the headers say
/// `length` bytes of body and only `sent` follow, so the server waits for
/// the rest until the stream is dropped.
fn partial_import(
    ws: &Workspace,
    length: usize,
    sent: &[u8],
) -> Result<std::net::TcpStream, String> {
    let head = format!(
        "Content-Type: multipart/form-data; boundary=contract\r\nContent-Length: {length}\r\n\r\n"
    );
    raw_post(ws, "/settings/import", &[head.as_bytes(), sent].concat())
}

/// A POST over a connection of its own, which the caller can drop. `rest` is
/// what follows the headers every request has.
pub(super) fn raw_post(
    ws: &Workspace,
    path: &str,
    rest: &[u8],
) -> Result<std::net::TcpStream, String> {
    use std::io::Write;
    let base = std::env::var("CONTRACT_BASE_URL").map_err(|e| e.to_string())?;
    let host = base
        .trim_end_matches('/')
        .strip_prefix("http://")
        .ok_or("CONTRACT_BASE_URL is not http://")?
        .to_string();
    let mut stream = std::net::TcpStream::connect(&host).map_err(|e| e.to_string())?;
    let head = format!(
        "POST /api/v1{path} HTTP/1.1\r\nHost: {host}\r\nAccept: application/json\r\n\
         Authorization: Bearer {}\r\nX-Aquamarine-Account: {}\r\n",
        ws.token,
        ws.account(),
    );
    stream
        .write_all(head.as_bytes())
        .and_then(|()| stream.write_all(rest))
        .map_err(|e| e.to_string())?;
    Ok(stream)
}

/// An upload that says it is over 100 MB is refused before its body is read.
fn import_too_large(env: &Env) -> Outcome {
    use std::io::Read;
    let ws = env.workspace()?;
    let mut stream = partial_import(&ws, 100 * 1024 * 1024 + 1, b"")?;
    stream
        .set_read_timeout(Some(std::time::Duration::from_secs(5)))
        .map_err(|e| e.to_string())?;
    let mut answer = vec![0u8; 4096];
    let n = stream
        .read(&mut answer)
        .map_err(|e| format!("no answer before the body was sent: {e}"))?;
    let answer = String::from_utf8_lossy(&answer[..n]);
    if !answer.starts_with("HTTP/1.1 413") || !answer.contains("The upload is larger than 100 MB.")
    {
        return Err(format!("answer: {answer}"));
    }
    Ok(())
}

/// While one import of a workspace is still uploading, another is refused;
/// once the first connection goes, imports run again.
/// Whether the server already answered this upload 409, read without
/// taking the answer off the stream.
fn refused_busy(stream: &mut std::net::TcpStream) -> bool {
    if stream
        .set_read_timeout(Some(std::time::Duration::from_secs(1)))
        .is_err()
    {
        return false;
    }
    let mut head = [0u8; 16];
    matches!(stream.peek(&mut head), Ok(n) if head[..n].starts_with(b"HTTP/1.1 409"))
}

fn import_one_at_a_time(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let other = env.workspace()?;
    let wait_for = |status: u16| -> Result<Resp, String> {
        // A slow CI runner has taken over 3 s to start the first import.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
        loop {
            let resp = ws.call("POST", "/settings/import", Body::None)?;
            if resp.status == status || std::time::Instant::now() > deadline {
                return Ok(resp);
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    };
    // Each probe takes the import lock for a moment before its empty body
    // is refused, so the held upload can arrive during one and be refused
    // itself. Start it again when that happened.
    let mut attempts = 0;
    let (mut first, held) = loop {
        attempts += 1;
        let mut first = partial_import(&ws, 1_000, b"--contract\r\n")?;
        let held = wait_for(409)?;
        if held.status == 409 || attempts == 3 || !refused_busy(&mut first) {
            break (first, held);
        }
    };
    if held.status != 409 {
        // The held upload never took the lock: say what became of it, which
        // CI has otherwise only shown as the next request's 422.
        use std::io::Read;
        first
            .set_read_timeout(Some(std::time::Duration::from_secs(2)))
            .map_err(|e| e.to_string())?;
        let mut answer = vec![0u8; 512];
        let fate = match first.read(&mut answer) {
            Ok(0) => "was closed without an answer".to_string(),
            Ok(n) => format!("was answered {}", String::from_utf8_lossy(&answer[..n])),
            Err(e) => format!("got no answer ({e})"),
        };
        return Err(format!("no 409 in 15 s; the held upload {fate}"));
    }
    held.refused(
        409,
        "An import is already running in this workspace. Try again when it finishes.",
    )?;
    other
        .call("POST", "/settings/import", Body::None)?
        .refused(422, "Choose a vault zip or some .md files.")?;
    drop(first);
    wait_for(422)?.refused(422, "Choose a vault zip or some .md files.")
}

fn export(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create("/pages", json!({ "title": "Ideas", "body": "Grow #beans" }))?;
    let task = ws.create(
        "/tasks",
        json!({ "title": "Write the report", "duration_minutes": 60 }),
    )?;
    ws.patch(&format!("/tasks/{task}"), json!({ "actual_minutes": 90 }))?
        .ok()?;
    let resp = ws.get("/settings/export")?;
    resp.status(200)?;
    let disposition = resp.header("content-disposition").unwrap_or_default();
    if !disposition.starts_with("attachment; filename=\"aquamarine-kim-s-workspace-") {
        return Err(format!("disposition: {disposition}"));
    }
    resp.same("/workspace/name", json!("Kim's workspace"))?;
    resp.same("/pages/0/title", json!("Ideas"))?;
    resp.same("/pages/0/tags", json!(["beans"]))?;
    resp.same("/tasks/0/estimated_minutes", json!(60))?;
    resp.same("/tasks/0/actual_minutes", json!(90))
}

/// A note without frontmatter gets one with its tags and dates.
fn export_zip(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create("/pages", json!({ "title": "Ideas", "body": "Grow #beans" }))?;
    ws.create(
        "/pages",
        json!({ "title": "Plan: 2026", "body": "---\ntags: [x]\n---\nKept" }),
    )?;
    let today = chrono::Utc::now().date_naive();
    for path in ["/settings/export.zip", "/settings/export?format=zip"] {
        let resp = ws.get(path)?;
        resp.status(200)?;
        if resp.header("content-type") != Some("application/zip") {
            return Err(format!("{path}: {:?}", resp.header("content-type")));
        }
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(&resp.bytes[..]))
            .map_err(|e| format!("{path}: {e}"))?;
        let mut files = Vec::new();
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
            let mut text = String::new();
            std::io::Read::read_to_string(&mut entry, &mut text).map_err(|e| e.to_string())?;
            let name = String::from_utf8_lossy(entry.name_raw()).into_owned();
            files.push((name, text));
        }
        files.sort();
        let expected = vec![
            (
                "Ideas.md".to_string(),
                format!(
                    "---\ntags:\n- beans\ncreated: '{today}'\nupdated: '{today}'\n---\nGrow #beans"
                ),
            ),
            (
                "Plan- 2026.md".to_string(),
                "---\ntags: [x]\n---\nKept".to_string(),
            ),
        ];
        if files != expected {
            return Err(format!("{path}: {files:?}"));
        }
    }
    Ok(())
}

fn export_sealed(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    env.exec(
        sqlx::query("INSERT INTO pages (account_id, title, body, ciphertext, key_version, created_at, updated_at) VALUES ($1, '', '', 'sealed', 1, now(), now())")
            .bind(ws.account_id),
    )?;
    ws.get("/settings/export.zip")?.refused(
        403,
        "pages are end-to-end encrypted; the desktop app's workspace folder holds them as Markdown",
    )
}

fn connections(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let refused = ws.post("/settings/connections", json!({ "provider": "todoist" }))?;
    env.expect(&refused, "settings_connections_create")?;
    env.exec(
        sqlx::query("INSERT INTO connections (account_id, provider, external_account_name, created_at, updated_at) VALUES ($1, 'todoist', 'Kim', now(), now())")
            .bind(ws.account_id),
    )?;
    let updated = ws.patch("/settings/connections/todoist", json!({ "settings": {} }))?;
    env.expect(&updated, "settings_connections_update")?;
    updated.same("/connection/connected", json!(true))?;
    let index = ws.get("/settings/connections")?;
    env.expect(&index, "settings_connections_index")?;
    let todoist: Vec<Value> = index
        .at("")
        .as_array()
        .map(|all| {
            all.iter()
                .filter(|c| c["provider"] == "todoist")
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    if todoist.len() != 1 || todoist[0]["connection"].is_null() {
        return Err(format!("todoist: {todoist:?}"));
    }
    Ok(())
}

fn connection_lifecycle(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    // Deleting a connection to a configured Todoist revokes its token at
    // Todoist, so the case runs only without Todoist credentials.
    let index = ws.get("/settings/connections")?;
    if index.pluck("", "configured")[2] != json!(false) {
        return Err("start the server without AQUAMARINE_TODOIST_* credentials".into());
    }
    let connection = env.insert(
        sqlx::query("INSERT INTO connections (account_id, provider, settings, created_at, updated_at) VALUES ($1, 'todoist', '{\"team_name\": \"Kim\"}', now(), now()) RETURNING id")
            .bind(ws.account_id),
    )?;
    env.exec(
        sqlx::query("INSERT INTO sync_links (account_id, connection_id, record_type, record_id, external_id, created_at, updated_at) VALUES ($1, $2, 'Task', $3, 'todoist-1', now(), now())")
            .bind(ws.account_id)
            .bind(connection)
            .bind(Uuid::new_v4()),
    )?;
    let updated = ws.put(
        "/settings/connections/todoist",
        json!({ "settings": { "push_tasks": "0", "calendar_id": "work", "team_name": "Bo" } }),
    )?;
    env.expect(&updated, "settings_connections_update")?;
    updated.same("/connection/settings", json!({ "push_tasks": false }))?;
    updated.same("/connection/team_name", json!("Kim"))?;
    let stored = env.exec(
        sqlx::query("SELECT 1 FROM connections WHERE id = $1 AND settings = '{\"team_name\": \"Kim\", \"push_tasks\": \"0\"}'::jsonb")
            .bind(connection),
    )?;
    if stored != 1 {
        return Err("only push_tasks should be merged into the stored settings".into());
    }
    ws.post("/settings/connections/todoist/sync", json!({}))?
        .status(202)?;
    ws.post("/settings/connections/slack/sync", json!({}))?
        .status(404)?;
    ws.delete("/settings/connections/todoist")?.status(204)?;
    let left = env.exec(
        sqlx::query("SELECT 1 FROM connections WHERE id = $1 UNION ALL SELECT 1 FROM sync_links WHERE connection_id = $1")
            .bind(connection),
    )?;
    if left != 0 {
        return Err("the connection and its sync links should be gone".into());
    }
    ws.delete("/settings/connections/todoist")?.status(404)
}

/// `push_events` stays off throughout, so nothing here calls Google.
fn google_calendar(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let base = "/settings/connections/google_calendar";
    ws.get(&format!("{base}/calendars"))?.status(404)?;
    ws.post(
        "/calendar_events",
        json!({ "title": "Dentist", "starts_at": "2030-01-08T09:00:00Z", "ends_at": "2030-01-08T10:00:00Z" }),
    )?
    .status(201)?;
    env.exec(
        sqlx::query("INSERT INTO connections (account_id, provider, created_at, updated_at) VALUES ($1, 'google_calendar', now(), now()), ($1, 'todoist', now(), now())")
            .bind(ws.account_id),
    )?;
    let updated = ws.patch(base, json!({ "settings": { "push_tasks": "0" } }))?;
    updated.same("/connection/settings/push_events", json!(false))?;
    let calendars = ws.get(&format!("{base}/calendars"))?;
    calendars.status(200)?;
    calendars.same("", json!({ "calendars": [], "sign_in_again": true }))?;
    let events = ws.get(&format!("{base}/events"))?;
    events.status(200)?;
    events.same("", json!({ "ready": 1, "repeating": 0, "encrypted": 0 }))?;
    ws.post(&format!("{base}/events"), json!({}))?
        .refused(422, "Turn on sending calendar events to Google first.")?;
    ws.get("/settings/connections/todoist/calendars")?
        .status(404)?;
    let reader = ws.scoped(&["read:settings"])?;
    env.call(
        "POST",
        &format!("{base}/events"),
        Some(&reader),
        Some(&ws.account()),
        Body::Json(&json!({})),
    )?
    .status(403)
}

fn connection_refusals(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.post("/settings/connections", json!({}))?.status(400)?;
    ws.post("/settings/connections", json!({ "provider": "github" }))?
        .refused(422, "Unknown provider.")?;
    ws.patch("/settings/connections/slack", json!({ "settings": {} }))?
        .status(404)?;
    let reader = ws.scoped(&["read:settings"])?;
    env.call(
        "POST",
        "/settings/connections",
        Some(&reader),
        Some(&ws.account()),
        Body::Json(&json!({ "provider": "slack" })),
    )?
    .status(403)
}

/// Rails calls `permit` on a string and answers 500.
fn connection_settings_object(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    env.exec(
        sqlx::query("INSERT INTO connections (account_id, provider, created_at, updated_at) VALUES ($1, 'todoist', now(), now())")
            .bind(ws.account_id),
    )?;
    ws.patch(
        "/settings/connections/todoist",
        json!({ "settings": "push_tasks" }),
    )?
    .status(400)
}
