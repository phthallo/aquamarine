//! Sign in with Google, by OpenID Connect, with the credentials from
//! `AQUAMARINE_GOOGLE_CLIENT_ID` and `_CLIENT_SECRET`: the authorization
//! URL, the code exchange and the checks on the ID token it returns.
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ring::signature::{RSA_PKCS1_2048_8192_SHA256, RsaPublicKeyComponents};
use serde_json::{Map, Value};

use crate::auth;
use crate::params::{blank, present, to_s};

pub const NOT_SET_UP: &str = "Google sign-in is not set up on this server.";
const FAILED: &str = "Google sign-in failed. Try again.";
const AUTHORIZE: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN: &str = "https://oauth2.googleapis.com/token";
const CERTS: &str = "https://www.googleapis.com/oauth2/v3/certs";
const SCOPE: &str = "openid email profile";
const ISSUERS: [&str; 2] = ["https://accounts.google.com", "accounts.google.com"];
/// Allowed clock difference with Google for `exp` and `iat`, in seconds.
const LEEWAY: i64 = 60;
/// A token with an unknown `kid` fetches the keys again at most this often.
const REFETCH_GAP: Duration = Duration::from_secs(60);
/// How long keys are kept when Google's answer has no `max-age`.
const DEFAULT_KEYS_AGE: Duration = Duration::from_secs(300);

/// No `Debug`: it holds the client secret.
pub struct Credentials {
    client_id: String,
    client_secret: String,
}

/// Both values set and not blank.
pub fn credentials() -> Option<Credentials> {
    let get = |key: &str| std::env::var(key).ok().filter(|v| !blank(v));
    Some(Credentials {
        client_id: get("AQUAMARINE_GOOGLE_CLIENT_ID")?,
        client_secret: get("AQUAMARINE_GOOGLE_CLIENT_SECRET")?,
    })
}

/// Always on the configured origin: Google accepts only a redirect URI
/// registered in its console, so the request's own host cannot be used.
pub fn redirect_uri() -> String {
    format!("{}/session/google", crate::site::origin())
}

/// What the browser keeps in its cookie session while it is at Google.
pub struct Request {
    pub state: String,
    pub nonce: String,
    pub verifier: String,
}

impl Request {
    pub fn new() -> Self {
        Request {
            state: auth::random_urlsafe(16),
            nonce: auth::random_urlsafe(16),
            // 43 characters, the shortest PKCE verifier.
            verifier: auth::random_urlsafe(32),
        }
    }
}

pub fn authorize_url(credentials: &Credentials, request: &Request) -> String {
    let query: String = form_urlencoded::Serializer::new(String::new())
        .append_pair("client_id", &credentials.client_id)
        .append_pair("redirect_uri", &redirect_uri())
        .append_pair("response_type", "code")
        .append_pair("scope", SCOPE)
        .append_pair("state", &request.state)
        .append_pair("nonce", &request.nonce)
        .append_pair(
            "code_challenge",
            &crate::routes::integrations::oauth::pkce_challenge(&request.verifier),
        )
        .append_pair("code_challenge_method", "S256")
        .append_pair("prompt", "select_account")
        .finish();
    format!("{AUTHORIZE}?{query}")
}

/// The Google account an ID token vouches for.
pub struct Account {
    pub sub: String,
    /// Lowercased.
    pub email: String,
    pub name: Option<String>,
    /// Whether Google is authoritative for `email`, so that it may stand
    /// for an Aquamarine account with the same address.
    pub authoritative: bool,
}

/// The callback's code exchanged for an ID token, which is then verified.
/// The error is the message the person sees.
pub async fn account(code: String, nonce: &str, verifier: String) -> Result<Account, String> {
    let credentials = credentials().ok_or(NOT_SET_UP)?;
    let token = exchange(&credentials, code, verifier).await?;
    let claims = verify_with_cached_keys(&token, &credentials.client_id, nonce).await?;
    let email = claims.email.to_lowercase();
    Ok(Account {
        authoritative: authoritative(&email, claims.hd.as_deref()),
        sub: claims.sub,
        email,
        name: claims.name.filter(|n| !blank(n)),
    })
}

/// Google's "Verify the Google ID token" guide: Google is authoritative for
/// a gmail.com address, and for a Google Workspace account (`hd` set) with a
/// verified address. Elsewhere `email_verified` may only mean the address was
/// checked when the account was made. [`verify`] has already required
/// `email_verified`.
pub fn authoritative(email: &str, hd: Option<&str>) -> bool {
    email.to_ascii_lowercase().ends_with("@gmail.com") || hd.is_some_and(|hd| !blank(hd))
}

async fn exchange(
    credentials: &Credentials,
    code: String,
    verifier: String,
) -> Result<String, String> {
    let form = [
        ("client_id", credentials.client_id.clone()),
        ("client_secret", credentials.client_secret.clone()),
        ("code", code),
        ("code_verifier", verifier),
        ("grant_type", "authorization_code".to_string()),
        ("redirect_uri", redirect_uri()),
    ];
    let (status, text) = tokio::task::spawn_blocking(move || {
        let mut response = agent()
            .post(TOKEN)
            .header("Accept", "application/json")
            .send_form(form.iter().map(|(k, v)| (*k, v.as_str())))?;
        let status = response.status().as_u16();
        response
            .body_mut()
            .read_to_string()
            .map(|text| (status, text))
    })
    .await
    .map_err(|e| unreachable_google(&e))?
    .map_err(|e| unreachable_google(&e))?;
    let body = match serde_json::from_str(&text) {
        Ok(Value::Object(map)) => map,
        _ => Map::new(),
    };
    match body.get("id_token").filter(|v| present(v)) {
        Some(token) => Ok(to_s(token)),
        None => {
            // Google's error code only; its description could quote the request.
            let error = body.get("error").map(to_s).unwrap_or_default();
            tracing::warn!(
                status,
                error,
                "google sign-in: the code exchange was refused"
            );
            Err(FAILED.into())
        }
    }
}

/// [`verify`] with Google's keys, fetched when the cached ones have expired,
/// and again for a `kid` they don't have.
async fn verify_with_cached_keys(
    token: &str,
    client_id: &str,
    nonce: &str,
) -> Result<Claims, String> {
    let now = chrono::Utc::now().timestamp();
    let (keys, fetched) = match cached_keys() {
        Some(keys) => (keys, false),
        None => (fetch_keys().await?, true),
    };
    let mut verified = verify(token, &keys, client_id, nonce, now);
    if verified.as_ref().err() == Some(&Refusal::UnknownKey) && !fetched && may_refetch() {
        verified = verify(token, &fetch_keys().await?, client_id, nonce, now);
    }
    verified.map_err(|refusal| {
        tracing::warn!(?refusal, "google sign-in: the ID token was refused");
        FAILED.to_string()
    })
}

struct KeyCache {
    keys: Vec<Key>,
    fetched: Instant,
    expires: Instant,
}

static KEYS: Mutex<Option<KeyCache>> = Mutex::new(None);

fn cached_keys() -> Option<Vec<Key>> {
    let cache = KEYS.lock().unwrap_or_else(|e| e.into_inner());
    cache
        .as_ref()
        .filter(|c| c.expires > Instant::now())
        .map(|c| c.keys.clone())
}

fn may_refetch() -> bool {
    let cache = KEYS.lock().unwrap_or_else(|e| e.into_inner());
    cache
        .as_ref()
        .is_none_or(|c| c.fetched.elapsed() >= REFETCH_GAP)
}

async fn fetch_keys() -> Result<Vec<Key>, String> {
    let (ok, cache_control, text) = tokio::task::spawn_blocking(|| {
        let mut response = agent().get(CERTS).call()?;
        let ok = response.status().is_success();
        let cache_control = response
            .headers()
            .get("cache-control")
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_string();
        response
            .body_mut()
            .read_to_string()
            .map(|text| (ok, cache_control, text))
    })
    .await
    .map_err(|e| unreachable_google(&e))?
    .map_err(|e| unreachable_google(&e))?;
    let keys = if ok { parse_keys(&text) } else { Vec::new() };
    if keys.is_empty() {
        tracing::warn!("google sign-in: Google's signing keys could not be read");
        return Err(FAILED.into());
    }
    let now = Instant::now();
    let age = max_age(&cache_control).unwrap_or(DEFAULT_KEYS_AGE);
    *KEYS.lock().unwrap_or_else(|e| e.into_inner()) = Some(KeyCache {
        keys: keys.clone(),
        fetched: now,
        expires: now + age,
    });
    Ok(keys)
}

fn max_age(cache_control: &str) -> Option<Duration> {
    cache_control
        .split(',')
        .filter_map(|directive| directive.trim().strip_prefix("max-age="))
        .find_map(|seconds| seconds.trim().parse().ok())
        .map(Duration::from_secs)
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .max_redirects(0)
        .max_redirects_will_error(false)
        .timeout_connect(Some(Duration::from_secs(5)))
        .timeout_global(Some(Duration::from_secs(15)))
        .build()
        .into()
}

fn unreachable_google(error: &dyn std::fmt::Display) -> String {
    tracing::warn!(%error, "google sign-in: Google could not be reached");
    "Could not reach Google. Try again, or sign in another way.".into()
}

/// One RSA key from Google's JWKS.
#[derive(Clone)]
pub struct Key {
    kid: String,
    n: Vec<u8>,
    e: Vec<u8>,
}

/// The RS256 signing keys in a JWKS document; anything else is skipped.
pub fn parse_keys(jwks: &str) -> Vec<Key> {
    let Ok(document) = serde_json::from_str::<Value>(jwks) else {
        return Vec::new();
    };
    let field = |key: &Value, name: &str| key.get(name).and_then(Value::as_str).map(str::to_owned);
    let bytes = |key: &Value, name: &str| {
        field(key, name).and_then(|value| URL_SAFE_NO_PAD.decode(value).ok())
    };
    document
        .get("keys")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|key| field(key, "kty").as_deref() == Some("RSA"))
        .filter(|key| field(key, "alg").is_none_or(|alg| alg == "RS256"))
        .filter(|key| field(key, "use").is_none_or(|u| u == "sig"))
        .filter_map(|key| {
            Some(Key {
                kid: field(key, "kid")?,
                n: bytes(key, "n")?,
                e: bytes(key, "e")?,
            })
        })
        .collect()
}

/// Why an ID token was refused; only logged.
#[derive(Debug, PartialEq)]
pub enum Refusal {
    Malformed,
    Algorithm,
    UnknownKey,
    Signature,
    Issuer,
    Audience,
    Expired,
    IssuedInFuture,
    Nonce,
    EmailUnverified,
}

/// The claims sign-in uses from a verified ID token.
#[derive(Debug)]
pub struct Claims {
    pub sub: String,
    pub email: String,
    pub hd: Option<String>,
    pub name: Option<String>,
}

/// Checks an ID token against Google's keys: RS256 only, then its
/// signature, `iss`, `aud`, `azp`, `exp`, `iat` (`now` in Unix seconds),
/// `nonce`, and a verified `email`.
pub fn verify(
    token: &str,
    keys: &[Key],
    client_id: &str,
    nonce: &str,
    now: i64,
) -> Result<Claims, Refusal> {
    let mut parts = token.split('.');
    let (Some(header), Some(payload), Some(signature), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(Refusal::Malformed);
    };
    let json = |part: &str| -> Result<Map<String, Value>, Refusal> {
        let bytes = URL_SAFE_NO_PAD
            .decode(part)
            .map_err(|_| Refusal::Malformed)?;
        match serde_json::from_slice(&bytes) {
            Ok(Value::Object(map)) => Ok(map),
            _ => Err(Refusal::Malformed),
        }
    };
    let header = json(header)?;
    if header.get("alg").and_then(Value::as_str) != Some("RS256") {
        return Err(Refusal::Algorithm);
    }
    let kid = header.get("kid").and_then(Value::as_str);
    let key = keys
        .iter()
        .find(|key| Some(key.kid.as_str()) == kid)
        .ok_or(Refusal::UnknownKey)?;
    let signature = URL_SAFE_NO_PAD
        .decode(signature)
        .map_err(|_| Refusal::Malformed)?;
    let signed = &token[..token.rfind('.').unwrap_or_default()];
    RsaPublicKeyComponents {
        n: &key.n,
        e: &key.e,
    }
    .verify(&RSA_PKCS1_2048_8192_SHA256, signed.as_bytes(), &signature)
    .map_err(|_| Refusal::Signature)?;

    let claims = json(payload)?;
    let text = |name: &str| {
        claims
            .get(name)
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty())
    };
    if !text("iss").is_some_and(|iss| ISSUERS.contains(&iss)) {
        return Err(Refusal::Issuer);
    }
    if text("aud") != Some(client_id) || text("azp").is_some_and(|azp| azp != client_id) {
        return Err(Refusal::Audience);
    }
    let time = |name: &str| claims.get(name).and_then(Value::as_i64);
    // A token without `exp` or `iat` is refused.
    if time("exp").is_none_or(|exp| now > exp + LEEWAY) {
        return Err(Refusal::Expired);
    }
    if time("iat").is_none_or(|iat| iat > now + LEEWAY) {
        return Err(Refusal::IssuedInFuture);
    }
    let nonce_matches = !nonce.is_empty()
        && text("nonce")
            .is_some_and(|sent| auth::constant_time_eq(sent.as_bytes(), nonce.as_bytes()));
    if !nonce_matches {
        return Err(Refusal::Nonce);
    }
    let sub = text("sub").ok_or(Refusal::Malformed)?.to_owned();
    let email = text("email")
        .filter(|_| claims.get("email_verified") == Some(&Value::Bool(true)))
        .ok_or(Refusal::EmailUnverified)?
        .to_owned();
    Ok(Claims {
        sub,
        email,
        hd: text("hd").map(str::to_owned),
        name: text("name").map(str::to_owned),
    })
}

#[cfg(test)]
mod tests {
    use ring::rand::SystemRandom;
    use ring::signature::{RSA_PKCS1_SHA256, RsaKeyPair};
    use serde_json::json;

    use super::*;

    const CLIENT_ID: &str = "client-1.apps.googleusercontent.com";
    const NONCE: &str = "nonce-1";
    const NOW: i64 = 1_800_000_000;

    fn keys() -> Vec<Key> {
        parse_keys(include_str!("../tests/fixtures/google/jwks.json"))
    }

    fn sign(header: &Value, claims: &Value) -> String {
        // The private half of jwks.json's key, PKCS#1 DER, for tests only.
        let b64 = include_str!("../tests/fixtures/google/test_signing_key.rsa.b64");
        let der = base64::engine::general_purpose::STANDARD
            .decode(b64.split_whitespace().collect::<String>())
            .unwrap();
        let pair = RsaKeyPair::from_der(&der).unwrap();
        let signed = format!(
            "{}.{}",
            URL_SAFE_NO_PAD.encode(header.to_string()),
            URL_SAFE_NO_PAD.encode(claims.to_string())
        );
        let mut signature = vec![0; pair.public().modulus_len()];
        pair.sign(
            &RSA_PKCS1_SHA256,
            &SystemRandom::new(),
            signed.as_bytes(),
            &mut signature,
        )
        .unwrap();
        format!("{signed}.{}", URL_SAFE_NO_PAD.encode(signature))
    }

    fn header() -> Value {
        json!({ "alg": "RS256", "kid": "test-key-1", "typ": "JWT" })
    }

    fn claims() -> Value {
        json!({
            "iss": "https://accounts.google.com",
            "azp": CLIENT_ID,
            "aud": CLIENT_ID,
            "sub": "110000000000000000001",
            "email": "Kim@Example.com",
            "email_verified": true,
            "hd": "example.com",
            "name": "Kim",
            "nonce": NONCE,
            "iat": NOW - 10,
            "exp": NOW + 3600,
        })
    }

    fn with(changes: Value) -> Value {
        let mut claims = claims();
        for (key, value) in changes.as_object().unwrap() {
            if value.is_null() {
                claims.as_object_mut().unwrap().remove(key);
            } else {
                claims[key] = value.clone();
            }
        }
        claims
    }

    fn check(token: &str) -> Result<Claims, Refusal> {
        verify(token, &keys(), CLIENT_ID, NONCE, NOW)
    }

    #[test]
    fn a_valid_token_gives_its_claims() {
        let claims = check(&sign(&header(), &claims())).unwrap();
        assert_eq!(claims.sub, "110000000000000000001");
        assert_eq!(claims.email, "Kim@Example.com");
        assert_eq!(claims.hd.as_deref(), Some("example.com"));
        assert_eq!(claims.name.as_deref(), Some("Kim"));
        let short_issuer = with(json!({ "iss": "accounts.google.com", "azp": null }));
        assert!(check(&sign(&header(), &short_issuer)).is_ok());
    }

    #[test]
    fn each_claim_is_checked() {
        let cases = [
            (json!({ "iss": "https://evil.example" }), Refusal::Issuer),
            (json!({ "iss": null }), Refusal::Issuer),
            (json!({ "aud": "someone-else" }), Refusal::Audience),
            (json!({ "aud": [CLIENT_ID] }), Refusal::Audience),
            (json!({ "azp": "someone-else" }), Refusal::Audience),
            (json!({ "exp": NOW - LEEWAY - 1 }), Refusal::Expired),
            (json!({ "exp": null }), Refusal::Expired),
            (json!({ "iat": NOW + LEEWAY + 1 }), Refusal::IssuedInFuture),
            (json!({ "iat": null }), Refusal::IssuedInFuture),
            (json!({ "nonce": "other" }), Refusal::Nonce),
            (json!({ "nonce": null }), Refusal::Nonce),
            (json!({ "email_verified": false }), Refusal::EmailUnverified),
            (
                json!({ "email_verified": "true" }),
                Refusal::EmailUnverified,
            ),
            (json!({ "email": null }), Refusal::EmailUnverified),
            (json!({ "sub": null }), Refusal::Malformed),
        ];
        for (changes, refusal) in cases {
            let result = check(&sign(&header(), &with(changes.clone())));
            assert_eq!(result.err(), Some(refusal), "{changes}");
        }
        let within_leeway = with(json!({ "exp": NOW - LEEWAY, "iat": NOW + LEEWAY }));
        assert!(check(&sign(&header(), &within_leeway)).is_ok());
    }

    #[test]
    fn only_rs256_with_a_known_key_and_its_signature_passes() {
        let token = sign(&header(), &claims());
        let (signed, _) = token.rsplit_once('.').unwrap();
        // Any other alg, including none and HS256, is refused before a key
        // is looked up, so no key can be misused as a shared secret.
        for alg in ["none", "HS256", "RS512"] {
            let header = json!({ "alg": alg, "kid": "test-key-1" });
            let token = sign(&header, &claims());
            let (unsigned, _) = token.rsplit_once('.').unwrap();
            assert_eq!(
                check(&format!("{unsigned}.")).err(),
                Some(Refusal::Algorithm)
            );
        }
        let unknown = sign(&json!({ "alg": "RS256", "kid": "rotated" }), &claims());
        assert_eq!(check(&unknown).err(), Some(Refusal::UnknownKey));
        // The signature of one payload does not carry over to another.
        let forged_claims = URL_SAFE_NO_PAD.encode(with(json!({ "sub": "1" })).to_string());
        let (forged_header, _) = signed.split_once('.').unwrap();
        let signature = token.rsplit('.').next().unwrap();
        let forged = format!("{forged_header}.{forged_claims}.{signature}");
        assert_eq!(check(&forged).err(), Some(Refusal::Signature));
        assert_eq!(check("a.b").err(), Some(Refusal::Malformed));
        assert_eq!(check(&format!("{token}.x")).err(), Some(Refusal::Malformed));
    }

    #[test]
    fn google_is_authoritative_for_gmail_and_workspace_addresses() {
        assert!(authoritative("kim@gmail.com", None));
        assert!(authoritative("Kim@GMail.com", None));
        assert!(authoritative("kim@example.com", Some("example.com")));
        assert!(!authoritative("kim@example.com", None));
        assert!(!authoritative("kim@example.com", Some("")));
        assert!(!authoritative("kim@gmail.com.example.com", None));
    }

    #[test]
    fn the_authorization_request_asks_for_sign_in_only() {
        let credentials = Credentials {
            client_id: CLIENT_ID.into(),
            client_secret: "not-sent".into(),
        };
        let request = Request {
            state: "state-1".into(),
            nonce: "nonce-1".into(),
            verifier: "v".repeat(43),
        };
        let url = url::Url::parse(&authorize_url(&credentials, &request)).unwrap();
        assert_eq!(url.as_str().split('?').next(), Some(AUTHORIZE));
        let query: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        let challenge =
            URL_SAFE_NO_PAD.encode(<sha2::Sha256 as sha2::Digest>::digest("v".repeat(43)));
        let expected = [
            ("client_id", CLIENT_ID),
            ("redirect_uri", &redirect_uri()),
            ("response_type", "code"),
            ("scope", "openid email profile"),
            ("state", "state-1"),
            ("nonce", "nonce-1"),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
            ("prompt", "select_account"),
        ];
        assert_eq!(query.len(), expected.len(), "{query:?}");
        for (key, value) in expected {
            assert_eq!(query.get(key).map(String::as_str), Some(value), "{key}");
        }
        assert!(redirect_uri().ends_with("/session/google"));
    }

    #[test]
    fn keys_are_read_from_google_s_jwks_shape() {
        assert_eq!(keys().len(), 1);
        let mixed = r#"{"keys":[
            {"kty":"EC","kid":"ec","crv":"P-256","x":"AA","y":"AA"},
            {"kty":"RSA","kid":"enc","use":"enc","n":"AQAB","e":"AQAB"},
            {"kty":"RSA","kid":"ps","alg":"PS256","n":"AQAB","e":"AQAB"},
            {"kty":"RSA","kid":"ok","alg":"RS256","use":"sig","n":"AQAB","e":"AQAB"}
        ]}"#;
        let kids: Vec<_> = parse_keys(mixed).into_iter().map(|k| k.kid).collect();
        assert_eq!(kids, ["ok"]);
        assert!(parse_keys("not json").is_empty());
        assert_eq!(
            max_age("public, max-age=19742, must-revalidate, no-transform"),
            Some(Duration::from_secs(19742))
        );
        assert_eq!(max_age("no-store"), None);
    }
}
