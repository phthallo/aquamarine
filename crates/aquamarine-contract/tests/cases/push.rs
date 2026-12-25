//! Web push (`src/push.rs`, `src/routes/push_subscriptions.rs`), against a
//! push service that listens on this machine. The server takes a loopback
//! address only with `AQUAMARINE_ENV=test`.
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use aes_gcm::aead::Aead;
use aes_gcm::{Aes128Gcm, KeyInit, Nonce};
use aquamarine_contract::{Body, Env, Outcome, Workspace};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::{TimeDelta, Utc};
use hkdf::Hkdf;
use p256::ecdsa::signature::Verifier;
use p256::ecdsa::{Signature, VerifyingKey};
use p256::elliptic_curve::Generate;
use p256::elliptic_curve::sec1::ToSec1Point;
use p256::{PublicKey, SecretKey};
use serde_json::{Value, json};
use sha2::Sha256;

use super::notifications::{REMINDERS, clock, event, held, now, second_member};
use super::reviewer::{run, with_model};
use super::workflow_notices::{asking, decide, proposes, quiet};
use super::{Case, case, run_job};

pub const CASES: &[Case] = &[
    case("push/reminder-reaches-its-members-device-once", reminder),
    case("push/held-one-is-sent-at-its-release", held_back),
    case("push/digest-sends-one", digest),
    case("push/quietened-and-other-kinds-send-none", quietened),
    case("push/decided-changes-send-none", decided),
    case("push/more-reaches-every-device", more),
    case("push/ends-with-the-session-or-the-device", ends),
    case("push/moves-with-the-device", moves),
    case("push/refused", refused),
];

struct Request {
    path: String,
    /// Names in lowercase.
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl Request {
    fn header(&self, name: &str) -> &str {
        self.headers
            .iter()
            .find(|(n, _)| n == name)
            .map_or("", |(_, value)| value)
    }
}

/// A push service with one device subscribed to it.
struct Device {
    key: SecretKey,
    auth: [u8; 16],
    origin: String,
    path: String,
    /// What it answers a push with.
    status: Arc<AtomicU16>,
    received: Arc<Mutex<Vec<Request>>>,
    stop: Arc<AtomicBool>,
}

impl Drop for Device {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

impl Device {
    fn new() -> Result<Self, String> {
        let error = |e: std::io::Error| format!("fake push service: {e}");
        let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(error)?;
        listener.set_nonblocking(true).map_err(error)?;
        let mut auth = [0u8; 16];
        getrandom::getrandom(&mut auth).map_err(|e| e.to_string())?;
        let device = Self {
            key: SecretKey::generate(),
            auth,
            origin: format!("http://{}", listener.local_addr().map_err(error)?),
            path: format!("/device/{}", uuid::Uuid::new_v4()),
            status: Arc::new(AtomicU16::new(201)),
            received: Arc::default(),
            stop: Arc::default(),
        };
        let (status, received, stop) = (
            device.status.clone(),
            device.received.clone(),
            device.stop.clone(),
        );
        std::thread::spawn(move || {
            while !stop.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        if let Some(request) = answer(stream, status.load(Ordering::Relaxed)) {
                            received.lock().unwrap().push(request);
                        }
                    }
                    Err(_) => std::thread::sleep(Duration::from_millis(20)),
                }
            }
        });
        Ok(device)
    }

    fn subscription(&self) -> Value {
        json!({
            "endpoint": format!("{}{}", self.origin, self.path),
            "expirationTime": null,
            "keys": {
                "p256dh": URL_SAFE_NO_PAD.encode(public(&self.key)),
                "auth": URL_SAFE_NO_PAD.encode(self.auth),
            },
        })
    }

    /// Subscribes `ws`'s session.
    fn subscribe(&self, ws: &Workspace) -> Outcome {
        ws.put("/push/subscription", self.subscription())?
            .status(204)
    }

    /// Waits for the workspace's queued pushes to end, then answers what
    /// each one received here said, in the order they came.
    fn messages(&self, ws: &Workspace) -> Result<Vec<Value>, String> {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let waiting: i64 = ws.env.scalar(
                sqlx::query_scalar(
                    "SELECT count(*) FROM queue_jobs WHERE kind = 'PushDeliveryJob' \
                     AND failed_at IS NULL AND args->>'notification_id' IN \
                     (SELECT id::text FROM notifications WHERE account_id = $1)",
                )
                .bind(ws.account_id),
            )?;
            if waiting == 0 {
                break;
            }
            if Instant::now() > deadline {
                return Err(format!("{waiting} pushes did not end"));
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let received = self.received.lock().unwrap();
        received.iter().map(|r| self.open(&r.body)).collect()
    }

    /// Opens a body as a browser does (RFC 8291).
    fn open(&self, body: &[u8]) -> Result<Value, String> {
        if body.len() < 86 || body[16..20] != 4096u32.to_be_bytes() || body[20] != 65 {
            return Err(format!("not an aes128gcm body: {} bytes", body.len()));
        }
        let (salt, sender, sealed) = (&body[..16], &body[21..86], &body[86..]);
        let sender_key = PublicKey::from_sec1_bytes(sender).map_err(|e| e.to_string())?;
        let shared =
            p256::ecdh::diffie_hellman(self.key.to_nonzero_scalar(), sender_key.as_affine());
        let expand = |salt: &[u8], input: &[u8], info: &[u8], length: usize| {
            let mut out = vec![0u8; length];
            Hkdf::<Sha256>::new(Some(salt), input)
                .expand(info, &mut out)
                .map(|()| out)
                .map_err(|e| e.to_string())
        };
        let info = [b"WebPush: info\0".as_slice(), &public(&self.key), sender].concat();
        let input = expand(&self.auth, shared.raw_secret_bytes(), &info, 32)?;
        let key = expand(salt, &input, b"Content-Encoding: aes128gcm\0", 16)?;
        let nonce = expand(salt, &input, b"Content-Encoding: nonce\0", 12)?;
        let mut clear = Aes128Gcm::new_from_slice(&key)
            .map_err(|e| e.to_string())?
            .decrypt(Nonce::from_slice(&nonce), sealed)
            .map_err(|_| "the push does not open with the device's keys")?;
        if clear.pop() != Some(2) {
            return Err("the last record has no delimiter".into());
        }
        serde_json::from_slice(&clear).map_err(|e| e.to_string())
    }
}

fn public(key: &SecretKey) -> Vec<u8> {
    key.public_key().to_sec1_point(false).as_bytes().to_vec()
}

/// Reads one request and answers it with `status`.
fn answer(mut stream: TcpStream, status: u16) -> Option<Request> {
    stream.set_nonblocking(false).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut read = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut more = |read: &mut Vec<u8>| -> Option<()> {
        let count = stream.read(&mut chunk).ok().filter(|n| *n > 0)?;
        read.extend(&chunk[..count]);
        Some(())
    };
    let head_end = loop {
        if let Some(at) = read.windows(4).position(|w| w == b"\r\n\r\n") {
            break at;
        }
        more(&mut read)?;
    };
    let head = String::from_utf8(read[..head_end].to_vec()).ok()?;
    let mut lines = head.split("\r\n");
    let path = lines.next()?.strip_prefix("POST ")?.split(' ').next()?;
    let headers: Vec<(String, String)> = lines
        .filter_map(|line| line.split_once(':'))
        .map(|(name, value)| (name.to_lowercase(), value.trim().to_string()))
        .collect();
    let length: usize = headers
        .iter()
        .find(|(name, _)| name == "content-length")?
        .1
        .parse()
        .ok()?;
    while read.len() < head_end + 4 + length {
        more(&mut read)?;
    }
    let request = Request {
        path: path.to_string(),
        body: read[head_end + 4..].to_vec(),
        headers,
    };
    write!(
        stream,
        "HTTP/1.1 {status} Answer\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    )
    .ok()?;
    Some(request)
}

fn titles(messages: &[Value]) -> Vec<&str> {
    messages
        .iter()
        .filter_map(|m| m["title"].as_str())
        .collect()
}

fn expect_titles(messages: &[Value], expected: &[&str]) -> Outcome {
    if titles(messages) == expected {
        Ok(())
    } else {
        Err(format!("pushed {messages:?}, not {expected:?}"))
    }
}

fn subscriptions(ws: &Workspace) -> Result<i64, String> {
    ws.env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM push_subscriptions WHERE account_id = $1")
            .bind(ws.account_id),
    )
}

fn prefer(ws: &Workspace, preferences: Value) -> Outcome {
    ws.patch("/me", json!({ "preferences": preferences }))?.ok()
}

/// Kim's reminder is pushed to her device once, however often the job runs,
/// and never to Lee's. The device can open it, and the push service can
/// check who sent it with the key that `GET /push/key` gives.
fn reminder(env: &Env) -> Outcome {
    let kim = env.workspace()?;
    let lee = second_member(env, &kim)?;
    prefer(&lee, json!({ "event_reminder": "off" }))?;
    let (device, other) = (Device::new()?, Device::new()?);
    device.subscribe(&kim)?;
    other.subscribe(&lee)?;
    let starts = now() + TimeDelta::minutes(4);
    event(env, kim.account_id, "Standup", starts, false, None)?;
    run_job(env, REMINDERS, json!({}))?;
    run_job(env, REMINDERS, json!({}))?;

    let messages = device.messages(&kim)?;
    let list = kim.get("/notifications")?;
    let expected = json!({
        "id": list.at("/0/id"),
        "title": "Standup",
        "body": format!("Starts at {}", clock(starts)),
        "path": list.at("/0/path"),
    });
    if messages != [expected.clone()] {
        return Err(format!("pushed {messages:?}, not {expected}"));
    }
    expect_titles(&other.messages(&kim)?, &[])?;

    let received = device.received.lock().unwrap();
    let request = &received[0];
    let ttl: i64 = request.header("ttl").parse().unwrap_or_default();
    if request.path != device.path
        || request.header("content-encoding") != "aes128gcm"
        || request.header("urgency") != "high"
        || !(1..=600).contains(&ttl)
    {
        return Err(format!("{} {:?}", request.path, request.headers));
    }
    let key = kim.get("/push/key")?;
    let key = key.at("/public_key").as_str().ok_or("no public key")?;
    signed_by(key, request.header("authorization"), &device.origin)?;
    let delivered: bool = env.scalar(
        sqlx::query_scalar(
            "SELECT last_ok_at IS NOT NULL FROM push_subscriptions WHERE user_id = $1",
        )
        .bind(kim.user_id),
    )?;
    if !delivered {
        return Err("the delivery was not recorded".into());
    }
    Ok(())
}

/// Checks a VAPID header (RFC 8292) as a push service at `origin` does.
fn signed_by(key: &str, authorization: &str, origin: &str) -> Outcome {
    let (token, sent_key) = authorization
        .strip_prefix("vapid t=")
        .and_then(|rest| rest.split_once(", k="))
        .ok_or_else(|| format!("authorization: {authorization}"))?;
    if sent_key != key {
        return Err(format!("signed with {sent_key}, not {key}"));
    }
    let bytes = |text: &str| URL_SAFE_NO_PAD.decode(text).map_err(|e| e.to_string());
    let (signed, signature) = token.rsplit_once('.').ok_or("not a token")?;
    let (header, claims) = signed.split_once('.').ok_or("not a token")?;
    let signature = Signature::from_slice(&bytes(signature)?).map_err(|e| e.to_string())?;
    VerifyingKey::from_sec1_bytes(&bytes(key)?)
        .and_then(|key| key.verify(signed.as_bytes(), &signature))
        .map_err(|_| "the signature does not match the server's key")?;
    let json = |text: &str| -> Result<Value, String> {
        serde_json::from_slice(&bytes(text)?).map_err(|e| e.to_string())
    };
    let (header, claims) = (json(header)?, json(claims)?);
    let ends_in = claims["exp"].as_i64().unwrap_or_default() - Utc::now().timestamp();
    if header["alg"] != "ES256"
        || claims["aud"] != origin
        || !claims["sub"].as_str().is_some_and(|s| s.contains(':'))
        || !(1..=86400).contains(&ends_in)
    {
        return Err(format!("{header} {claims}"));
    }
    Ok(())
}

/// A reminder that quiet hours hold is pushed only when they release it.
fn held_back(env: &Env) -> Outcome {
    let kim = env.workspace()?;
    let device = Device::new()?;
    device.subscribe(&kim)?;
    let start = now();
    prefer(
        &kim,
        json!({ "quiet_hours": true, "quiet_start": clock(start - TimeDelta::hours(1)),
            "quiet_end": clock(start + TimeDelta::hours(2)) }),
    )?;
    let starts = start + TimeDelta::minutes(3);
    event(env, kim.account_id, "Standup", starts, false, None)?;
    run_job(env, REMINDERS, json!({}))?;
    expect_titles(&device.messages(&kim)?, &[])?;
    prefer(&kim, json!({ "quiet_hours": false }))?;
    run_job(env, REMINDERS, json!({}))?;
    expect_titles(&device.messages(&kim)?, &["Standup"])
}

/// Two changes that wait for the digest come as one push, the digest's.
fn digest(env: &Env) -> Outcome {
    let kim = env.workspace()?;
    let device = Device::new()?;
    device.subscribe(&kim)?;
    prefer(
        &kim,
        json!({ "digest": true, "digest_at": clock(now() - TimeDelta::minutes(30)) }),
    )?;
    for title in ["Garden", "Mail"] {
        let id = held(&kim, title, TimeDelta::hours(3))?;
        env.exec(
            sqlx::query("UPDATE notifications SET kind = 'workflow_review' WHERE id = $1").bind(id),
        )?;
    }
    run_job(env, REMINDERS, json!({}))?;
    expect_titles(&device.messages(&kim)?, &["Digest · 2 notifications"])
}

/// A review over the interruption budget, and a kind that devices don't
/// alert for, send nothing; the review within the budget does.
fn quietened(env: &Env) -> Outcome {
    let kim = env.workspace()?;
    let device = Device::new()?;
    device.subscribe(&kim)?;
    prefer(&kim, json!({ "interruption_budget": 1 }))?;
    held(&kim, "Updated People to 1.2", TimeDelta::hours(3))?;
    for (title, ago) in [("Garden", 50), ("Mail", 40)] {
        let id = held(&kim, title, TimeDelta::minutes(ago))?;
        env.exec(
            sqlx::query("UPDATE notifications SET kind = 'workflow_review' WHERE id = $1").bind(id),
        )?;
    }
    env.exec(
        sqlx::query("UPDATE notification_holds SET release_at = $2 WHERE user_id = $1")
            .bind(kim.user_id)
            .bind(now() - TimeDelta::minutes(1)),
    )?;
    run_job(env, REMINDERS, json!({}))?;
    expect_titles(&device.messages(&kim)?, &["Garden"])
}

/// A review pushes when its run ends and not again when its number changes.
/// One held for quiet hours whose changes were decided meanwhile is never
/// pushed.
fn decided(env: &Env) -> Outcome {
    let kim = with_model(env)?;
    let device = Device::new()?;
    device.subscribe(&kim)?;
    let garden = asking(&kim, "Garden")?;
    let ids = proposes(&kim, &garden, &["Water", "Weed"])?;
    let once = ["Garden has 2 changes to review"];
    expect_titles(&device.messages(&kim)?, &once)?;
    decide(&kim, &garden, &ids[..1], "accept")?;
    quiet(&kim, true)?;
    let mail = asking(&kim, "Mail")?;
    let ids = proposes(&kim, &mail, &["Reply to Maya"])?;
    decide(&kim, &mail, &ids, "accept")?;
    quiet(&kim, false)?;
    run_job(env, REMINDERS, json!({}))?;
    expect_titles(&device.messages(&kim)?, &once)
}

/// A second title of one run alerts the device that already showed the first,
/// also while the push to another device waits to be tried again. A third
/// title brings no further alert. The late push then counts all three.
fn more(env: &Env) -> Outcome {
    let kim = with_model(env)?;
    let (phone, laptop) = (Device::new()?, Device::new()?);
    phone.status.store(503, Ordering::Relaxed);
    phone.subscribe(&kim)?;
    let other = env.session(kim.identity_id, None, None)?;
    env.call(
        "PUT",
        "/push/subscription",
        Some(&other),
        Some(&kim.account()),
        Body::Json(&laptop.subscription()),
    )?
    .status(204)?;
    let tells = |title: &str| json!([{ "id": title, "name": "notify_me", "arguments": { "title": title } }]);
    let garden = kim.create(
        "/workflows",
        json!({ "name": "Garden", "instructions": "Tell me what is due.",
            "runs_on": "device", "level": "auto" }),
    )?;
    // How many pushes were tried once and wait for their next try, which is
    // put off until the case asks for it.
    let postponed = || -> Result<i64, String> {
        env.scalar(
            sqlx::query_scalar(
                "WITH later AS (UPDATE queue_jobs SET run_at = run_at + interval '1 hour' \
                 WHERE kind = 'PushDeliveryJob' AND attempts > 0 AND claimed_at IS NULL \
                 AND args->>'notification_id' IN \
                 (SELECT id::text FROM notifications WHERE account_id = $1) RETURNING 1) \
                 SELECT count(*) FROM later",
            )
            .bind(kim.account_id),
        )
    };
    let until = |what: &str, done: &dyn Fn() -> Result<bool, String>| -> Outcome {
        let deadline = Instant::now() + Duration::from_secs(20);
        while !done()? {
            if Instant::now() > deadline {
                return Err(format!("{what} did not happen"));
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        Ok(())
    };
    let reached = |count: usize| Ok(laptop.received.lock().unwrap().len() == count);
    run(&kim, &garden, tells("Water the ferns"), || {
        until("the first push to the laptop", &|| reached(1))?;
        until("the failed push to the phone", &|| Ok(postponed()? == 1))?;
        let run: uuid::Uuid = env.scalar(
            sqlx::query_scalar("SELECT id FROM ai_runs WHERE account_id = $1").bind(kim.account_id),
        )?;
        kim.post(
            &format!("/ai/runs/{run}/tool_calls"),
            json!({ "calls": tells("Rent is due") }),
        )?
        .same("/results/0/is_error", json!(false))?;
        until("the second push to the laptop", &|| reached(2))?;
        kim.post(
            &format!("/ai/runs/{run}/tool_calls"),
            json!({ "calls": tells("Lee moved lunch") }),
        )?
        .same("/results/0/is_error", json!(false))
    })?;
    phone.status.store(201, Ordering::Relaxed);
    env.exec(
        sqlx::query(
            "UPDATE queue_jobs SET run_at = now() AT TIME ZONE 'UTC' \
             WHERE kind = 'PushDeliveryJob' AND args->>'notification_id' IN \
             (SELECT id::text FROM notifications WHERE account_id = $1)",
        )
        .bind(kim.account_id),
    )?;
    let first = "Water the ferns";
    expect_titles(
        &phone.messages(&kim)?,
        &[first, "Water the ferns and 2 more"],
    )?;
    expect_titles(
        &laptop.messages(&kim)?,
        &[first, "Water the ferns and 1 more"],
    )
}

/// Signing out ends the subscription, and so does a push service that says
/// the device is gone.
fn ends(env: &Env) -> Outcome {
    let kim = env.workspace()?;
    let device = Device::new()?;
    device.subscribe(&kim)?;
    env.call("DELETE", "/session", Some(&kim.token), None, Body::None)?
        .status(204)?;
    if subscriptions(&kim)? != 0 {
        return Err("signing out left the subscription".into());
    }

    let kim = env.workspace()?;
    device.subscribe(&kim)?;
    device.status.store(410, Ordering::Relaxed);
    let starts = now() + TimeDelta::minutes(4);
    event(env, kim.account_id, "Standup", starts, false, None)?;
    run_job(env, REMINDERS, json!({}))?;
    expect_titles(&device.messages(&kim)?, &["Standup"])?;
    if subscriptions(&kim)? != 0 {
        return Err("a device that is gone kept its subscription".into());
    }
    Ok(())
}

/// A session has one subscription and a device belongs to one session: a
/// later one takes its place, also from another workspace. `DELETE` ends it.
fn moves(env: &Env) -> Outcome {
    let kim = env.workspace()?;
    let device = Device::new()?;
    device.subscribe(&kim)?;
    let second = env.account("Second", kim.user_id)?;
    env.call(
        "PUT",
        "/push/subscription",
        Some(&kim.token),
        Some(&second.to_string()),
        Body::Json(&device.subscription()),
    )?
    .status(204)?;
    if subscriptions(&kim)? != 0 {
        return Err("the device still gets the first workspace's notifications".into());
    }
    // The same browser, signed in as somebody else.
    let lee = env.workspace()?;
    device.subscribe(&lee)?;
    let owners: i64 = env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM push_subscriptions WHERE user_id = ANY($1)")
            .bind(vec![kim.user_id, lee.user_id]),
    )?;
    if owners != 1 || subscriptions(&lee)? != 1 {
        return Err(format!("{owners} subscriptions for one device"));
    }
    lee.delete("/push/subscription")?.status(204)?;
    if subscriptions(&lee)? != 0 {
        return Err("the subscription was not deleted".into());
    }
    Ok(())
}

/// API tokens have no device, and the server sends to no address inside its
/// own network, whatever a client asks for.
fn refused(env: &Env) -> Outcome {
    let kim = env.workspace()?;
    let device = Device::new()?;
    let scoped = kim.scoped(&["read:notifications", "write:notifications"])?;
    let bound = env.session(kim.identity_id, None, Some(kim.account_id))?;
    for token in [&scoped, &bound] {
        let account = kim.account();
        let subscription = device.subscription();
        for (method, path, body) in [
            ("GET", "/push/key", Body::None),
            ("PUT", "/push/subscription", Body::Json(&subscription)),
            ("DELETE", "/push/subscription", Body::None),
        ] {
            env.call(method, path, Some(token), Some(&account), body)?
                .status(403)?;
        }
    }
    for (pointer, value) in [
        ("/endpoint", "https://10.0.0.5/push"),
        ("/endpoint", "https://169.254.169.254/latest"),
        ("/endpoint", "http://1.1.1.1/push"),
        ("/endpoint", "mailto:kim@example.com"),
        ("/endpoint", ""),
        ("/keys/p256dh", "AAAA"),
        ("/keys/auth", "AAAA"),
    ] {
        let mut subscription = device.subscription();
        *subscription.pointer_mut(pointer).ok_or("no field")? = json!(value);
        kim.put("/push/subscription", subscription)?
            .status(422)
            .map_err(|e| format!("{pointer} {value}: {e}"))?;
    }
    if subscriptions(&kim)? != 0 {
        return Err("a refused subscription was saved".into());
    }
    Ok(())
}
