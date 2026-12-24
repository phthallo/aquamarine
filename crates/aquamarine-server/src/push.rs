//! Web push: a notification sent to a member's device while the app is
//! closed. The payload is encrypted for the device (RFC 8291) and the
//! request is signed with the server's VAPID key (RFC 8292). Without
//! `AQUAMARINE_VAPID_PRIVATE_KEY` and `AQUAMARINE_VAPID_SUBJECT` push is off
//! and the server sends nothing.
use std::sync::OnceLock;
use std::time::Duration;

use aes_gcm::aead::Aead;
use aes_gcm::{Aes128Gcm, KeyInit, Nonce};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use hkdf::Hkdf;
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use p256::elliptic_curve::Generate;
use p256::elliptic_curve::sec1::ToSec1Point;
use p256::{PublicKey, SecretKey};
use serde_json::{Value, json};
use sha2::Sha256;
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use crate::outbound::{self, Unusable};
use crate::queue::{self, Failure, Job};
use crate::routes::notifications;
use crate::{encryption, jobs, site, time};

/// One record holds the whole message. Push services accept bodies up to
/// this size (RFC 8030, section 7.2).
const RECORD_SIZE: u32 = 4096;
/// The body's header (86 bytes), the padding delimiter and the tag take the
/// rest of the 4096 bytes.
const PLAINTEXT_LIMIT: usize = 3993;
pub(crate) const PUBLIC_KEY_LENGTH: usize = 65;
pub(crate) const AUTH_LENGTH: usize = 16;

/// How long a push may take to reach a device after its notification became
/// visible. A later one is dropped.
const FRESH_FOR: i64 = 600;
const ATTEMPTS: i32 = 5;
const LOOKUP: Duration = Duration::from_secs(5);
const CONNECT: Duration = Duration::from_secs(5);
const REQUEST: Duration = Duration::from_secs(10);
/// RFC 8292 allows a signature to last 24 hours at most.
const SIGNATURE_SECONDS: i64 = 12 * 3600;

/// The server's key pair and the address a push service may write to. It
/// has no `Debug`, so the key never reaches a log.
pub(crate) struct Vapid {
    key: SecretKey,
    subject: String,
}

impl Vapid {
    /// `None` when neither value is set; a message when only one is, or one
    /// is not usable.
    fn parse(key: Option<&str>, subject: Option<&str>) -> Result<Option<Self>, &'static str> {
        let given = |value: Option<&str>| {
            value
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .map(str::to_string)
        };
        let (key, subject) = match (given(key), given(subject)) {
            (None, None) => return Ok(None),
            (Some(key), Some(subject)) => (key, subject),
            (Some(_), None) => return Err("AQUAMARINE_VAPID_SUBJECT is not set"),
            (None, Some(_)) => return Err("AQUAMARINE_VAPID_PRIVATE_KEY is not set"),
        };
        let key = URL_SAFE_NO_PAD
            .decode(key.trim_end_matches('='))
            .ok()
            .filter(|bytes| bytes.len() == 32)
            .and_then(|bytes| SecretKey::from_slice(&bytes).ok())
            .ok_or("AQUAMARINE_VAPID_PRIVATE_KEY is not a P-256 private key in base64url")?;
        let addressed = ["mailto:", "https://"]
            .iter()
            .any(|scheme| subject.len() > scheme.len() && subject.starts_with(scheme));
        if !addressed {
            return Err("AQUAMARINE_VAPID_SUBJECT must start with mailto: or https://");
        }
        Ok(Some(Self { key, subject }))
    }

    fn from_env() -> Result<Option<Self>, &'static str> {
        let read = |name| std::env::var(name).ok();
        Self::parse(
            read("AQUAMARINE_VAPID_PRIVATE_KEY").as_deref(),
            read("AQUAMARINE_VAPID_SUBJECT").as_deref(),
        )
    }

    /// The key a device subscribes with.
    pub(crate) fn public_key(&self) -> String {
        URL_SAFE_NO_PAD.encode(point(&self.key.public_key()))
    }

    /// The `Authorization` header for a push to `endpoint`, or `None` when
    /// the endpoint is not a URL.
    fn authorization(&self, endpoint: &str, now: i64) -> Option<String> {
        let audience = url::Url::parse(endpoint)
            .ok()?
            .origin()
            .ascii_serialization();
        let part = |value: Value| URL_SAFE_NO_PAD.encode(value.to_string());
        let signed = format!(
            "{}.{}",
            part(json!({ "typ": "JWT", "alg": "ES256" })),
            part(json!({
                "aud": audience,
                "exp": now + SIGNATURE_SECONDS,
                "sub": self.subject,
            })),
        );
        let signature: Signature = SigningKey::from(&self.key).sign(signed.as_bytes());
        Some(format!(
            "vapid t={signed}.{}, k={}",
            URL_SAFE_NO_PAD.encode(signature.to_bytes()),
            self.public_key()
        ))
    }
}

/// The server's VAPID settings, or `None` when push is off.
pub(crate) fn configured() -> Option<&'static Vapid> {
    static VAPID: OnceLock<Option<Vapid>> = OnceLock::new();
    VAPID
        .get_or_init(|| match Vapid::from_env() {
            Ok(vapid) => vapid,
            Err(problem) => {
                tracing::warn!("push notifications are off: {problem}");
                None
            }
        })
        .as_ref()
}

/// Reads the settings at start, so that a wrong one is logged then.
pub fn warn_of_settings() {
    configured();
}

fn point(key: &PublicKey) -> Vec<u8> {
    key.to_sec1_point(false).as_bytes().to_vec()
}

/// A device's public key, sent as an uncompressed point.
pub(crate) fn device_key(bytes: &[u8]) -> Option<PublicKey> {
    (bytes.len() == PUBLIC_KEY_LENGTH)
        .then(|| PublicKey::from_sec1_bytes(bytes).ok())
        .flatten()
}

/// The request body for `plaintext` in the aes128gcm coding (RFC 8188) with
/// the keys of RFC 8291. `sender` and `salt` must be new for every message.
/// `None` when the plaintext does not fit.
fn encrypt(
    plaintext: &[u8],
    device: &PublicKey,
    auth: &[u8],
    sender: &SecretKey,
    salt: &[u8; 16],
) -> Option<Vec<u8>> {
    if plaintext.len() > PLAINTEXT_LIMIT {
        return None;
    }
    let sender_public = point(&sender.public_key());
    let shared = p256::ecdh::diffie_hellman(sender.to_nonzero_scalar(), device.as_affine());
    let info = [
        b"WebPush: info\0".as_slice(),
        &point(device),
        &sender_public,
    ]
    .concat();
    let mut input = [0u8; 32];
    Hkdf::<Sha256>::new(Some(auth), shared.raw_secret_bytes())
        .expand(&info, &mut input)
        .ok()?;
    let derived = Hkdf::<Sha256>::new(Some(salt), &input);
    let mut key = [0u8; 16];
    derived
        .expand(b"Content-Encoding: aes128gcm\0", &mut key)
        .ok()?;
    let mut nonce = [0u8; 12];
    derived
        .expand(b"Content-Encoding: nonce\0", &mut nonce)
        .ok()?;
    // 2 marks the last record.
    let padded = [plaintext, &[2]].concat();
    let sealed = Aes128Gcm::new_from_slice(&key)
        .ok()?
        .encrypt(Nonce::from_slice(&nonce), padded.as_slice())
        .ok()?;
    let mut body = salt.to_vec();
    body.extend(RECORD_SIZE.to_be_bytes());
    body.push(u8::try_from(sender_public.len()).ok()?);
    body.extend(sender_public);
    body.extend(sealed);
    Some(body)
}

/// Queues a push of `notification` to each device subscribed by a member it
/// is for, or by `user` alone, leaving out members it is held back from. A
/// device whose push has not gone out yet gets the current text with that one.
/// Call it in the transaction that made or released the notification.
pub(crate) async fn enqueue(
    conn: &mut PgConnection,
    notification: Uuid,
    user: Option<Uuid>,
) -> Result<(), sqlx::Error> {
    if configured().is_none() {
        return Ok(());
    }
    let subscriptions: Vec<Uuid> = sqlx::query_scalar(
        "SELECT p.id FROM push_subscriptions p JOIN notifications n \
         ON n.account_id = p.account_id AND (n.user_id IS NULL OR n.user_id = p.user_id) \
         WHERE n.id = $1 AND ($2::uuid IS NULL OR p.user_id = $2) AND n.kind = ANY($3) \
         AND NOT EXISTS (SELECT 1 FROM notification_holds h WHERE h.notification_id = n.id \
         AND h.user_id = p.user_id AND h.released_at IS NULL) \
         AND NOT EXISTS (SELECT 1 FROM queue_jobs q WHERE q.kind = $4 \
         AND q.args ->> 'notification_id' = n.id::text \
         AND q.args ->> 'subscription_id' = p.id::text \
         AND q.claimed_at IS NULL AND q.failed_at IS NULL)",
    )
    .bind(notification)
    .bind(user)
    .bind(notifications::ALERTED)
    .bind(jobs::PUSH_NOTIFICATION)
    .fetch_all(&mut *conn)
    .await?;
    for subscription in subscriptions {
        let args = json!({ "notification_id": notification, "subscription_id": subscription });
        let job = Job::new(jobs::PUSH_NOTIFICATION, args).attempts(ATTEMPTS);
        queue::enqueue(conn, job).await?;
    }
    Ok(())
}

/// What became of one request to a push service.
enum Sent {
    Status(u16),
    Retry(&'static str),
    Fail(&'static str),
}

/// The job: sends one notification to one device. Everything is read again,
/// so a notification that was read, or a device that signed out, since the
/// job was queued sends nothing.
pub(crate) async fn deliver(pool: &PgPool, args: &Value) -> Result<(), Failure> {
    let uuid = |key: &str| args[key].as_str().and_then(|s| Uuid::parse_str(s).ok());
    let (Some(notification), Some(subscription)) =
        (uuid("notification_id"), uuid("subscription_id"))
    else {
        return Err(Failure::Fail("bad arguments".into()));
    };
    let Some(vapid) = configured() else {
        return Ok(());
    };
    let now = time::now();
    let mut conn = pool.acquire().await?;
    let Some(row) = sqlx::query(
        "SELECT p.account_id, p.user_id, p.endpoint, p.endpoint_digest, p.p256dh, p.auth \
         FROM push_subscriptions p JOIN sessions s ON s.id = p.session_id \
         WHERE p.id = $1 AND (s.expires_at IS NULL OR s.expires_at > $2) \
         AND (s.kind <> 'browser' OR s.created_at >= $3)",
    )
    .bind(subscription)
    .bind(now)
    .bind(now - crate::auth::BROWSER_LIFETIME)
    .fetch_optional(&mut *conn)
    .await?
    else {
        return Ok(());
    };
    let Some((payload, visible_at)) = notifications::alert(
        &mut conn,
        row.try_get("account_id")?,
        row.try_get("user_id")?,
        notification,
    )
    .await?
    else {
        return Ok(());
    };
    drop(conn);
    let left = FRESH_FOR - (now - visible_at).num_seconds().max(0);
    if left <= 0 {
        return Ok(());
    }

    let unreadable = || Failure::Fail("a stored subscription does not open".into());
    let clear = |column: &str| -> Result<String, Failure> {
        encryption::decrypt(&row.try_get::<String, _>(column)?).map_err(|_| unreadable())
    };
    let endpoint = clear("endpoint")?;
    let auth = URL_SAFE_NO_PAD
        .decode(clear("auth")?)
        .map_err(|_| unreadable())?;
    let device = URL_SAFE_NO_PAD
        .decode(row.try_get::<String, _>("p256dh")?)
        .ok()
        .and_then(|bytes| device_key(&bytes))
        .ok_or_else(unreadable)?;
    let mut salt = [0u8; 16];
    getrandom::getrandom(&mut salt).map_err(|_| Failure::Retry("no system randomness".into()))?;
    let body = encrypt(
        payload.to_string().as_bytes(),
        &device,
        &auth,
        &SecretKey::generate(),
        &salt,
    )
    .ok_or_else(|| Failure::Fail("the notification does not fit in a push".into()))?;
    let authorization = vapid
        .authorization(&endpoint, chrono::Utc::now().timestamp())
        .ok_or_else(unreadable)?;

    let sent = tokio::task::spawn_blocking(move || post(&endpoint, &authorization, left, &body))
        .await
        .unwrap_or(Sent::Fail("sender panicked"));
    // The digest is compared in case the device subscribed again meanwhile.
    let digest: String = row.try_get("endpoint_digest")?;
    match sent {
        Sent::Status(200..=299) => {
            sqlx::query(
                "UPDATE push_subscriptions SET last_ok_at = $3 \
                 WHERE id = $1 AND endpoint_digest = $2",
            )
            .bind(subscription)
            .bind(digest)
            .bind(time::now())
            .execute(pool)
            .await?;
            Ok(())
        }
        Sent::Status(404 | 410) => {
            sqlx::query("DELETE FROM push_subscriptions WHERE id = $1 AND endpoint_digest = $2")
                .bind(subscription)
                .bind(digest)
                .execute(pool)
                .await?;
            Ok(())
        }
        Sent::Status(status @ (429 | 500..=599)) => Err(Failure::Retry(format!(
            "the push service answered {status}"
        ))),
        Sent::Status(status) => Err(Failure::Fail(format!("the push service answered {status}"))),
        Sent::Retry(reason) => Err(Failure::Retry(reason.into())),
        Sent::Fail(reason) => Err(Failure::Fail(reason.into())),
    }
}

/// Where to send a push for `endpoint`, a URL a client chose: https to a
/// public address only, except loopback in the contract suite. Blocks on
/// DNS.
pub(crate) fn addresses(endpoint: &str) -> Result<Vec<std::net::IpAddr>, Unusable> {
    outbound::chosen(endpoint, site::test(), LOOKUP)
}

/// Sends one push. Blocks. The reasons never name the endpoint: anyone who
/// has it can address the device.
fn post(endpoint: &str, authorization: &str, ttl: i64, body: &[u8]) -> Sent {
    let addresses = match addresses(endpoint) {
        Ok(addresses) => addresses,
        Err(Unusable::Url(_)) => return Sent::Fail("bad push address"),
        Err(Unusable::Host) => return Sent::Retry("the push service's host is not usable"),
    };
    let config = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .max_redirects(0)
        .max_redirects_will_error(false)
        .proxy(None)
        .user_agent("Aquamarine")
        .timeout_connect(Some(CONNECT))
        .timeout_global(Some(REQUEST))
        .build();
    let result = outbound::pinned(config, addresses)
        .post(endpoint)
        .header("Authorization", authorization)
        .header("Content-Encoding", "aes128gcm")
        .header("Content-Type", "application/octet-stream")
        .header("TTL", ttl.to_string())
        .header("Urgency", "high")
        .send(body);
    match result {
        Ok(response) => Sent::Status(response.status().as_u16()),
        Err(ureq::Error::BadUri(_) | ureq::Error::Http(_)) => Sent::Fail("bad push address"),
        Err(ureq::Error::Timeout(_)) => Sent::Retry("timeout"),
        Err(_) => Sent::Retry("connection failed"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bytes(text: &str) -> Vec<u8> {
        URL_SAFE_NO_PAD.decode(text).unwrap()
    }

    const SENDER: &str = "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw";

    // The example of RFC 8291, section 5 and Appendix A.
    #[test]
    fn a_message_encrypts_as_the_rfc_example() {
        let device = device_key(&bytes(
            "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
        ))
        .unwrap();
        let body = encrypt(
            b"When I grow up, I want to be a watermelon",
            &device,
            &bytes("BTBZMqHH6r4Tts7J_aSIgg"),
            &SecretKey::from_slice(&bytes(SENDER)).unwrap(),
            &bytes("DGv6ra1nlYgDCS1FRnbzlw").try_into().unwrap(),
        )
        .unwrap();
        assert_eq!(
            URL_SAFE_NO_PAD.encode(body),
            "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLoc\
             InmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLV\
             WGNWQexSgSxsj_Qulcy4a-fN"
        );
    }

    // Half-set or wrong values must turn push off, never half on.
    #[test]
    fn push_is_on_only_with_a_key_and_a_contact() {
        let on = |key, subject| Vapid::parse(key, subject).map(|v| v.is_some());
        let mail = Some("mailto:ops@example.com");
        assert_eq!(on(None, None), Ok(false));
        assert_eq!(on(Some(""), Some(" ")), Ok(false));
        assert_eq!(on(Some(SENDER), mail), Ok(true));
        assert_eq!(on(Some(SENDER), Some("https://example.com")), Ok(true));
        for (key, subject) in [
            (Some(SENDER), None),
            (None, mail),
            (Some("not a key"), mail),
            (Some("AAAA"), mail),
            (Some(SENDER), Some("ops@example.com")),
            (Some(SENDER), Some("mailto:")),
        ] {
            assert!(on(key, subject).is_err(), "{key:?} {subject:?}");
        }
    }
}
