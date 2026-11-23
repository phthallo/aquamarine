//! A software WebAuthn authenticator: a real P-256 key that answers
//! `navigator.credentials.create` the way a browser sends it, with
//! "packed" self attestation or "none", and `navigator.credentials.get`.
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

/// The origin and RP ID both servers have without AQUAMARINE_HOST,
/// AQUAMARINE_PORT and AQUAMARINE_SCHEME set.
pub const ORIGIN: &str = "http://localhost:3000";
pub const RP_ID: &str = "localhost";

const UP: u8 = 0x01;
const UV: u8 = 0x04;
const AT: u8 = 0x40;

pub struct Authenticator {
    key: SigningKey,
    pub id: Vec<u8>,
    pub sign_count: u32,
}

/// What one `create` call answers; each field can be set wrong.
pub struct Ceremony<'a> {
    pub challenge: &'a str,
    pub origin: &'a str,
    pub rp_id: &'a str,
    pub flags: u8,
    pub format: &'a str,
    /// Sign something other than what the statement covers.
    pub bad_signature: bool,
}

impl<'a> Ceremony<'a> {
    pub fn new(challenge: &'a str) -> Self {
        Self {
            challenge,
            origin: ORIGIN,
            rp_id: RP_ID,
            flags: UP | UV | AT,
            format: "packed",
            bad_signature: false,
        }
    }

    pub fn without_user(&mut self) {
        self.flags &= !(UP | UV);
    }

    /// A touch with no PIN or biometric.
    pub fn without_verification(&mut self) {
        self.flags &= !UV;
    }
}

impl Authenticator {
    pub fn new(sign_count: u32) -> Result<Self, String> {
        let mut secret = [0u8; 32];
        let mut id = vec![0u8; 16];
        getrandom::getrandom(&mut secret).map_err(|e| e.to_string())?;
        getrandom::getrandom(&mut id).map_err(|e| e.to_string())?;
        let key = SigningKey::from_slice(&secret).map_err(|e| e.to_string())?;
        Ok(Self {
            key,
            id,
            sign_count,
        })
    }

    pub fn credential_id(&self) -> String {
        URL_SAFE_NO_PAD.encode(&self.id)
    }

    /// The COSE key as the authenticator data carries it, which is what
    /// the server stores (base64url).
    pub fn cose_key(&self) -> Vec<u8> {
        let point = self.key.verifying_key().to_sec1_point(false);
        let mut out = Vec::new();
        map_header(&mut out, 5);
        int(&mut out, 1);
        int(&mut out, 2);
        int(&mut out, 3);
        int(&mut out, -7);
        int(&mut out, -1);
        int(&mut out, 1);
        int(&mut out, -2);
        bytes(
            &mut out,
            point.x().map(|x| x.as_slice()).unwrap_or_default(),
        );
        int(&mut out, -3);
        bytes(
            &mut out,
            point.y().map(|y| y.as_slice()).unwrap_or_default(),
        );
        out
    }

    /// The `PublicKeyCredential` JSON a browser sends after `create`.
    pub fn create(&self, ceremony: &Ceremony) -> Value {
        let client_data = json!({
            "type": "webauthn.create",
            "challenge": ceremony.challenge,
            "origin": ceremony.origin,
            "crossOrigin": false,
        })
        .to_string();
        let mut auth_data = Sha256::digest(ceremony.rp_id.as_bytes()).to_vec();
        auth_data.push(ceremony.flags);
        auth_data.extend_from_slice(&self.sign_count.to_be_bytes());
        auth_data.extend_from_slice(&[0u8; 16]);
        auth_data.extend_from_slice(&u16::try_from(self.id.len()).unwrap_or(0).to_be_bytes());
        auth_data.extend_from_slice(&self.id);
        auth_data.extend_from_slice(&self.cose_key());

        let mut object = Vec::new();
        map_header(&mut object, 3);
        text(&mut object, "fmt");
        text(&mut object, ceremony.format);
        text(&mut object, "attStmt");
        if ceremony.format == "packed" {
            let mut signed = auth_data.clone();
            signed.extend_from_slice(&Sha256::digest(client_data.as_bytes()));
            if ceremony.bad_signature {
                signed.push(0);
            }
            let signature: Signature = self.key.sign(&signed);
            map_header(&mut object, 2);
            text(&mut object, "alg");
            int(&mut object, -7);
            text(&mut object, "sig");
            bytes(&mut object, signature.to_der().as_bytes());
        } else {
            map_header(&mut object, 0);
        }
        text(&mut object, "authData");
        bytes(&mut object, &auth_data);

        json!({
            "type": "public-key",
            "id": self.credential_id(),
            "rawId": self.credential_id(),
            "authenticatorAttachment": "cross-platform",
            "clientExtensionResults": {},
            "response": {
                "clientDataJSON": URL_SAFE_NO_PAD.encode(client_data),
                "attestationObject": URL_SAFE_NO_PAD.encode(object),
                "transports": ["usb"],
            },
        })
    }

    /// The `PublicKeyCredential` JSON a browser sends after `get`; the
    /// sign count goes up by one, as a counting authenticator's does.
    pub fn get(&mut self, challenge: &str) -> Value {
        self.sign_count += 1;
        let client_data = json!({
            "type": "webauthn.get",
            "challenge": challenge,
            "origin": ORIGIN,
            "crossOrigin": false,
        })
        .to_string();
        let mut auth_data = Sha256::digest(RP_ID.as_bytes()).to_vec();
        auth_data.push(UP | UV);
        auth_data.extend_from_slice(&self.sign_count.to_be_bytes());
        let mut signed = auth_data.clone();
        signed.extend_from_slice(&Sha256::digest(client_data.as_bytes()));
        let signature: Signature = self.key.sign(&signed);
        json!({
            "type": "public-key",
            "id": self.credential_id(),
            "rawId": self.credential_id(),
            "authenticatorAttachment": "cross-platform",
            "clientExtensionResults": {},
            "response": {
                "clientDataJSON": URL_SAFE_NO_PAD.encode(client_data),
                "authenticatorData": URL_SAFE_NO_PAD.encode(auth_data),
                "signature": URL_SAFE_NO_PAD.encode(signature.to_der().as_bytes()),
                "userHandle": null,
            },
        })
    }
}

fn head(out: &mut Vec<u8>, major: u8, n: u64) {
    let major = major << 5;
    match n {
        0..=23 => out.push(major | n as u8),
        24..=0xff => out.extend_from_slice(&[major | 24, n as u8]),
        0x100..=0xffff => {
            out.push(major | 25);
            out.extend_from_slice(&(n as u16).to_be_bytes());
        }
        _ => {
            out.push(major | 26);
            out.extend_from_slice(&(n as u32).to_be_bytes());
        }
    }
}

fn int(out: &mut Vec<u8>, n: i64) {
    if n >= 0 {
        head(out, 0, n as u64);
    } else {
        head(out, 1, (-1 - n) as u64);
    }
}

fn bytes(out: &mut Vec<u8>, b: &[u8]) {
    head(out, 2, b.len() as u64);
    out.extend_from_slice(b);
}

fn text(out: &mut Vec<u8>, s: &str) {
    head(out, 3, s.len() as u64);
    out.extend_from_slice(s.as_bytes());
}

fn map_header(out: &mut Vec<u8>, entries: u64) {
    head(out, 5, entries);
}
