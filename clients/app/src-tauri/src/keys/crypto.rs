// The byte formats shared with app/models/collection_crypto.rb and
// clients/app/src/collection_crypto.ts. Encrypted value:
// "v1.<iv>.<ciphertext+tag>", base64url without padding, AES-256-GCM with a
// 12-byte IV, bound to associated data. A secret reaches a holder wrapped to
// its P-256 public key: ECDH with a one-time key, HKDF-SHA256 (salt: the
// one-time public key's SPKI bytes), then AES-GCM. Signatures are ECDSA
// P-256 SHA-256 in DER.
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::Aes256Gcm;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use p256::ecdsa::signature::{Signer, Verifier};
use p256::ecdsa::{DerSignature, Signature, SigningKey, VerifyingKey};
use p256::elliptic_curve::Generate;
use p256::pkcs8::{DecodePrivateKey, DecodePublicKey, EncodePrivateKey, EncodePublicKey};
use p256::{PublicKey, SecretKey};
use rand_core::{OsRng, RngCore};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

pub const KEY_BYTES: usize = 32;
const IV_BYTES: usize = 12;
const TAG_BYTES: usize = 16;
// Every wrap uses this HKDF info; the associated data says what was wrapped.
const WRAP_INFO: &str = "aquamarine collection key v1";
const TOKEN_INFO: &str = "aquamarine token private key v1";
const HELD_INFO: &str = "aquamarine held edit v1";
const RECOVERY_INFO: &str = "aquamarine recovery code v1";

pub type Result<T> = std::result::Result<T, String>;

pub fn encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn decode(text: &str) -> Result<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(text).map_err(|_| "not base64url".to_string())
}

pub fn random<const N: usize>() -> Zeroizing<[u8; N]> {
    let mut bytes = Zeroizing::new([0u8; N]);
    OsRng.fill_bytes(bytes.as_mut());
    bytes
}

pub fn encrypt(key: &[u8], plaintext: &[u8], aad: &str) -> Result<String> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "a key must be 32 bytes")?;
    let iv = random::<IV_BYTES>();
    let body = cipher
        .encrypt((&*iv).into(), Payload { msg: plaintext, aad: aad.as_bytes() })
        .map_err(|_| "could not encrypt")?;
    Ok(format!("v1.{}.{}", encode(iv.as_ref()), encode(&body)))
}

pub fn decrypt(key: &[u8], value: &str, aad: &str) -> Result<Zeroizing<Vec<u8>>> {
    let parts: Vec<&str> = value.split('.').collect();
    let [version, iv, body] = parts[..] else { return Err("unknown encryption format".into()) };
    if version != "v1" {
        return Err("unknown encryption format".into());
    }
    let iv = decode(iv)?;
    let body = decode(body)?;
    if iv.len() != IV_BYTES || body.len() < TAG_BYTES {
        return Err("malformed ciphertext".into());
    }
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "a key must be 32 bytes")?;
    cipher
        .decrypt(iv.as_slice().try_into().map_err(|_| "malformed ciphertext")?, Payload { msg: &body, aad: aad.as_bytes() })
        .map(Zeroizing::new)
        .map_err(|_| "could not decrypt".into())
}

pub fn hkdf(ikm: &[u8], salt: &[u8], info: &str) -> Zeroizing<[u8; KEY_BYTES]> {
    let mut okm = Zeroizing::new([0u8; KEY_BYTES]);
    Hkdf::<Sha256>::new(Some(salt), ikm).expand(info.as_bytes(), okm.as_mut()).expect("32 bytes is a valid HKDF length");
    okm
}

pub fn hmac(key: &[u8], message: &str) -> String {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(message.as_bytes());
    encode(&mac.finalize().into_bytes())
}

pub fn hmac_matches(key: &[u8], message: &str, expected: &str) -> bool {
    let Ok(expected) = decode(expected) else { return false };
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(message.as_bytes());
    mac.verify_slice(&expected).is_ok()
}

pub fn sha256(parts: &[&str]) -> [u8; 32] {
    let mut hash = Sha256::new();
    for part in parts {
        hash.update(part.as_bytes());
        hash.update(b"|");
    }
    hash.finalize().into()
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

pub fn public_key(encoded: &str) -> Result<PublicKey> {
    PublicKey::from_public_key_der(&decode(encoded)?).map_err(|_| "not a P-256 public key".into())
}

pub fn public_key_of(secret: &SecretKey) -> String {
    encode(secret.public_key().to_public_key_der().expect("a P-256 key encodes").as_bytes())
}

pub fn pkcs8(secret: &SecretKey) -> Zeroizing<Vec<u8>> {
    Zeroizing::new(secret.to_pkcs8_der().expect("a P-256 key encodes").as_bytes().to_vec())
}

pub fn from_pkcs8(der: &[u8]) -> Result<SecretKey> {
    SecretKey::from_pkcs8_der(der).map_err(|_| "not a P-256 private key".into())
}

pub fn ecdh(secret: &SecretKey, peer: &PublicKey) -> Zeroizing<[u8; 32]> {
    let shared = p256::ecdh::diffie_hellman(secret.to_nonzero_scalar(), peer.as_affine());
    let mut out = Zeroizing::new([0u8; 32]);
    out.copy_from_slice(shared.raw_secret_bytes());
    out
}

// Wraps each (secret, aad) in `parts` to `recipient` (SPKI, base64url) with
// one one-time key, so an identity key's two halves share an
// ephemeral_public_key. Answers the one-time public key and the values.
pub fn wrap_parts(parts: &[(&[u8], &str)], recipient: &str) -> Result<(String, Vec<String>)> {
    let ephemeral = SecretKey::generate();
    let ephemeral_public_key = public_key_of(&ephemeral);
    let shared = ecdh(&ephemeral, &public_key(recipient)?);
    let kek = hkdf(shared.as_ref(), &decode(&ephemeral_public_key)?, &format!("{WRAP_INFO}|{recipient}"));
    let wrapped = parts.iter().map(|(secret, aad)| encrypt(kek.as_ref(), secret, aad)).collect::<Result<Vec<_>>>()?;
    Ok((ephemeral_public_key, wrapped))
}

pub fn wrap(secret: &[u8], recipient: &str, aad: &str) -> Result<(String, String)> {
    let (ephemeral, mut wrapped) = wrap_parts(&[(secret, aad)], recipient)?;
    Ok((ephemeral, wrapped.remove(0)))
}

// Opens a value wrapped to the public key of `secret`.
pub fn unwrap(secret: &SecretKey, ephemeral: &str, wrapped: &str, aad: &str) -> Result<Zeroizing<Vec<u8>>> {
    let recipient = public_key_of(secret);
    let shared = ecdh(secret, &public_key(ephemeral)?);
    let kek = hkdf(shared.as_ref(), &decode(ephemeral)?, &format!("{WRAP_INFO}|{recipient}"));
    decrypt(kek.as_ref(), wrapped, aad)
}

// Opens an edit kept sealed to the device key (sealHeld in
// collection_crypto.ts). Its own HKDF info keeps this from opening a key
// wrapped to the device.
pub fn open_held(secret: &SecretKey, ephemeral: &str, ciphertext: &str, aad: &str) -> Result<Zeroizing<Vec<u8>>> {
    let recipient = public_key_of(secret);
    let shared = ecdh(secret, &public_key(ephemeral)?);
    let key = hkdf(shared.as_ref(), &decode(ephemeral)?, &format!("{HELD_INFO}|{recipient}"));
    decrypt(key.as_ref(), ciphertext, aad)
}

// The key a token's private key is stored under, from the token's secret.
pub fn token_key(secret: &[u8], public_key: &str) -> Zeroizing<[u8; KEY_BYTES]> {
    hkdf(secret, public_key.as_bytes(), TOKEN_INFO)
}

// The recovery key pair and the HMAC key for recovery_check, from a
// recovery code. Neither is stored: the code is the only copy.
pub fn recovery_keys(code: &str) -> Result<(SecretKey, Zeroizing<[u8; KEY_BYTES]>)> {
    // The alphabet has no O, so a typed O can only mean 0.
    let normal: Zeroizing<String> = Zeroizing::new(
        code.chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .map(|c| match c.to_ascii_uppercase() {
                'O' => '0',
                c => c,
            })
            .collect(),
    );
    if normal.len() != RECOVERY_CHARS {
        return Err("a recovery code has 32 letters and digits".into());
    }
    let check = hkdf(normal.as_bytes(), b"", &format!("{RECOVERY_INFO}|check"));
    for counter in 0u8.. {
        let bytes = hkdf(normal.as_bytes(), b"", &format!("{RECOVERY_INFO}|key|{counter}"));
        if let Ok(secret) = SecretKey::from_slice(bytes.as_ref()) {
            return Ok((secret, check));
        }
    }
    unreachable!("a 32-byte value below the curve order turns up within a few tries")
}

const RECOVERY_CHARS: usize = 32;
const RECOVERY_ALPHABET: &[u8; 32] = b"ABCDEFGHJKMNPQRSTUVWXYZ023456789";

// 32 characters from a 32-letter alphabet: 160 bits, in groups of four.
pub fn recovery_code() -> Zeroizing<String> {
    let bytes = random::<RECOVERY_CHARS>();
    let chars: Vec<char> = bytes.iter().map(|b| RECOVERY_ALPHABET[(b & 31) as usize] as char).collect();
    Zeroizing::new(chars.chunks(4).map(|c| c.iter().collect::<String>()).collect::<Vec<_>>().join("-"))
}

pub fn sign(key: &SecretKey, message: &str) -> String {
    let signature: Signature = SigningKey::from(key).sign(message.as_bytes());
    let der: DerSignature = signature.to_der();
    encode(der.as_bytes())
}

pub fn verify(public: &str, signature: &str, message: &str) -> bool {
    let (Ok(public), Ok(bytes)) = (public_key(public), decode(signature)) else { return false };
    let Ok(signature) = Signature::from_der(&bytes) else { return false };
    // A signature from OpenSSL may carry a high s; both forms are valid.
    let signature = signature.normalize_s();
    VerifyingKey::from(&public).verify(message.as_bytes(), &signature).is_ok()
}

// Digits from a hash of `parts`, in up to eight groups of five, for people
// to compare.
pub fn digits(parts: &[&str], groups: usize) -> String {
    let hash = sha256(parts);
    (0..groups.min(8))
        .map(|i| {
            let n = u32::from_be_bytes(hash[i * 4..i * 4 + 4].try_into().expect("4 bytes"));
            format!("{:05}", n % 100_000)
        })
        .collect::<Vec<_>>()
        .join(" ")
}
