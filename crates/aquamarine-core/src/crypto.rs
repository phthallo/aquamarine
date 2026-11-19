// The byte formats shared with app/models/collection_crypto.rb and
// clients/app/src/collection_crypto.ts. Encrypted value:
// "v1.<iv>.<ciphertext+tag>", base64url without padding, AES-256-GCM with a
// 12-byte IV, bound to associated data. A secret reaches a holder wrapped to
// its P-256 public key: ECDH with a one-time key, HKDF-SHA256 (salt: the
// one-time public key's SPKI bytes), then AES-GCM. Signatures are ECDSA
// P-256 SHA-256 in DER.
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use p256::ecdsa::signature::{Signer, Verifier};
use p256::ecdsa::{DerSignature, Signature, SigningKey, VerifyingKey};
use p256::elliptic_curve::Generate;
use p256::pkcs8::{DecodePrivateKey, DecodePublicKey, EncodePrivateKey, EncodePublicKey};
use p256::{PublicKey, SecretKey};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::{Error, Result};

pub const KEY_BYTES: usize = 32;
const VERSION: &str = "v1";
const IV_BYTES: usize = 12;
const TAG_BYTES: usize = 16;
// Every wrap uses this HKDF info; the associated data says what was wrapped.
const WRAP_INFO: &str = "aquamarine collection key v1";
const TOKEN_INFO: &str = "aquamarine token private key v1";
const RECOVERY_INFO: &str = "aquamarine recovery code v1";
const RECOVERY_CHARS: usize = 32;
const RECOVERY_ALPHABET: &[u8; 32] = b"ABCDEFGHJKMNPQRSTUVWXYZ023456789";

pub fn encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn decode(text: &str) -> Result<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(text).map_err(|_| Error::NotBase64)
}

pub fn random<const N: usize>() -> Zeroizing<[u8; N]> {
    let mut bytes = Zeroizing::new([0u8; N]);
    getrandom::fill(bytes.as_mut()).expect("the system has a random source");
    bytes
}

fn cipher(key: &[u8]) -> Result<Aes256Gcm> {
    Aes256Gcm::new_from_slice(key).map_err(|_| Error::KeyLength)
}

pub fn encrypt(key: &[u8], plaintext: &[u8], aad: &str) -> Result<String> {
    let iv = random::<IV_BYTES>();
    let payload = Payload {
        msg: plaintext,
        aad: aad.as_bytes(),
    };
    let body = cipher(key)?
        .encrypt(Nonce::from_slice(iv.as_ref()), payload)
        .map_err(|_| Error::Encrypt)?;
    Ok(format!(
        "{VERSION}.{}.{}",
        encode(iv.as_ref()),
        encode(&body)
    ))
}

// The IV and ciphertext+tag of a "v1" value, decoded.
fn split(value: &str) -> Result<(Vec<u8>, Vec<u8>)> {
    let parts: Vec<&str> = value.split('.').collect();
    let [version, iv, body] = parts[..] else {
        return Err(Error::UnknownFormat);
    };
    if version != VERSION {
        return Err(Error::UnknownFormat);
    }
    Ok((decode(iv)?, decode(body)?))
}

pub fn decrypt(key: &[u8], value: &str, aad: &str) -> Result<Zeroizing<Vec<u8>>> {
    let (iv, body) = split(value)?;
    if iv.len() != IV_BYTES || body.len() < TAG_BYTES {
        return Err(Error::Malformed);
    }
    let payload = Payload {
        msg: &body,
        aad: aad.as_bytes(),
    };
    cipher(key)?
        .decrypt(Nonce::from_slice(&iv), payload)
        .map(Zeroizing::new)
        .map_err(|_| Error::Decrypt)
}

// What the server accepts as a stored ciphertext. Unlike decrypt, it
// refuses an empty plaintext.
pub fn well_formed(value: &str) -> bool {
    let Ok((iv, body)) = split(value) else {
        return false;
    };
    iv.len() == IV_BYTES && body.len() > TAG_BYTES
}

pub fn hkdf(ikm: &[u8], salt: &[u8], info: &str) -> Zeroizing<[u8; KEY_BYTES]> {
    let mut okm = Zeroizing::new([0u8; KEY_BYTES]);
    Hkdf::<Sha256>::new(Some(salt), ikm)
        .expand(info.as_bytes(), okm.as_mut())
        .expect("32 bytes is a valid HKDF length");
    okm
}

fn mac(key: &[u8], message: &str) -> Hmac<Sha256> {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(message.as_bytes());
    mac
}

pub fn hmac(key: &[u8], message: &str) -> String {
    encode(&mac(key, message).finalize().into_bytes())
}

pub fn hmac_matches(key: &[u8], message: &str, expected: &str) -> bool {
    let Ok(expected) = decode(expected) else {
        return false;
    };
    mac(key, message).verify_slice(&expected).is_ok()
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
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

pub fn public_key(encoded: &str) -> Result<PublicKey> {
    PublicKey::from_public_key_der(&decode(encoded)?).map_err(|_| Error::NotPublicKey)
}

pub fn public_key_of(secret: &SecretKey) -> String {
    let der = secret
        .public_key()
        .to_public_key_der()
        .expect("a P-256 key encodes");
    encode(der.as_bytes())
}

pub fn pkcs8(secret: &SecretKey) -> Zeroizing<Vec<u8>> {
    let der = secret.to_pkcs8_der().expect("a P-256 key encodes");
    Zeroizing::new(der.as_bytes().to_vec())
}

pub fn from_pkcs8(der: &[u8]) -> Result<SecretKey> {
    SecretKey::from_pkcs8_der(der).map_err(|_| Error::NotPrivateKey)
}

pub fn ecdh(secret: &SecretKey, peer: &PublicKey) -> Zeroizing<[u8; 32]> {
    let shared = p256::ecdh::diffie_hellman(secret.to_nonzero_scalar(), peer.as_affine());
    let mut out = Zeroizing::new([0u8; 32]);
    out.copy_from_slice(shared.raw_secret_bytes());
    out
}

fn wrap_key(
    shared: &[u8],
    ephemeral_public_key: &str,
    recipient: &str,
) -> Result<Zeroizing<[u8; KEY_BYTES]>> {
    let salt = decode(ephemeral_public_key)?;
    let info = format!("{WRAP_INFO}|{recipient}");
    Ok(hkdf(shared, &salt, &info))
}

// Wraps each (secret, aad) in `parts` to `recipient` (SPKI, base64url) with
// one one-time key, so an identity key's two halves share an
// ephemeral_public_key. Answers the one-time public key and the values.
pub fn wrap_parts(parts: &[(&[u8], &str)], recipient: &str) -> Result<(String, Vec<String>)> {
    let ephemeral = SecretKey::generate();
    let ephemeral_public_key = public_key_of(&ephemeral);
    let shared = ecdh(&ephemeral, &public_key(recipient)?);
    let kek = wrap_key(shared.as_ref(), &ephemeral_public_key, recipient)?;
    let wrapped = parts
        .iter()
        .map(|(secret, aad)| encrypt(kek.as_ref(), secret, aad))
        .collect::<Result<Vec<_>>>()?;
    Ok((ephemeral_public_key, wrapped))
}

pub fn wrap(secret: &[u8], recipient: &str, aad: &str) -> Result<(String, String)> {
    let (ephemeral, mut wrapped) = wrap_parts(&[(secret, aad)], recipient)?;
    Ok((ephemeral, wrapped.remove(0)))
}

// Opens a value wrapped to the public key of `secret`.
pub fn unwrap(
    secret: &SecretKey,
    ephemeral: &str,
    wrapped: &str,
    aad: &str,
) -> Result<Zeroizing<Vec<u8>>> {
    let recipient = public_key_of(secret);
    let shared = ecdh(secret, &public_key(ephemeral)?);
    let kek = wrap_key(shared.as_ref(), ephemeral, &recipient)?;
    decrypt(kek.as_ref(), wrapped, aad)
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
        return Err(Error::RecoveryCodeLength);
    }
    let check = hkdf(normal.as_bytes(), b"", &format!("{RECOVERY_INFO}|check"));
    for counter in 0u8.. {
        let info = format!("{RECOVERY_INFO}|key|{counter}");
        let bytes = hkdf(normal.as_bytes(), b"", &info);
        if let Ok(secret) = SecretKey::from_slice(bytes.as_ref()) {
            return Ok((secret, check));
        }
    }
    unreachable!("a 32-byte value below the curve order turns up within a few tries")
}

// 32 characters from a 32-letter alphabet: 160 bits, in groups of four.
pub fn recovery_code() -> Zeroizing<String> {
    let bytes = random::<RECOVERY_CHARS>();
    let mut code = Zeroizing::new(String::with_capacity(RECOVERY_CHARS + RECOVERY_CHARS / 4));
    for (i, b) in bytes.iter().enumerate() {
        if i > 0 && i % 4 == 0 {
            code.push('-');
        }
        code.push(RECOVERY_ALPHABET[(b & 31) as usize] as char);
    }
    code
}

pub fn sign(key: &SecretKey, message: &str) -> String {
    let signature: Signature = SigningKey::from(key).sign(message.as_bytes());
    let der: DerSignature = signature.to_der();
    encode(der.as_bytes())
}

pub fn verify(public: &str, signature: &str, message: &str) -> bool {
    let (Ok(public), Ok(bytes)) = (public_key(public), decode(signature)) else {
        return false;
    };
    let Ok(signature) = Signature::from_der(&bytes) else {
        return false;
    };
    // A signature from OpenSSL may carry a high s; both forms are valid.
    let signature = signature.normalize_s();
    VerifyingKey::from(&public)
        .verify(message.as_bytes(), &signature)
        .is_ok()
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
