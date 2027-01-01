// The crypto that only this app needs: recovery codes and edits kept for the
// device key. The formats are aquamarine-core's.
use aquamarine_core::crypto::{derived_key, ecdh, hkdf};
pub use aquamarine_core::crypto::{
    decode, decrypt, encode, encrypt, from_pkcs8, pkcs8, public_key, public_key_of, random, sha256_hex, sign, token_key, unwrap, verify, wrap, wrap_parts, KEY_BYTES,
};
use hmac::{Hmac, Mac};
use p256::SecretKey;
use sha2::Sha256;
use zeroize::Zeroizing;

const HELD_INFO: &str = "aquamarine held edit v1";
const RECOVERY_INFO: &str = "aquamarine recovery code v1";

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

// Opens an edit kept sealed to the device key (sealHeld in
// collection_crypto.ts). Its own HKDF info keeps this from opening a key
// wrapped to the device.
pub fn open_held(secret: &SecretKey, ephemeral: &str, ciphertext: &str, aad: &str) -> aquamarine_core::Result<Zeroizing<Vec<u8>>> {
    let recipient = public_key_of(secret);
    let shared = ecdh(secret, &public_key(ephemeral)?);
    let key = hkdf(shared.as_ref(), &decode(ephemeral)?, &format!("{HELD_INFO}|{recipient}"));
    decrypt(key.as_ref(), ciphertext, aad)
}

// The recovery key pair and the HMAC key for recovery_check, from a
// recovery code. Neither is stored: the code is the only copy.
pub fn recovery_keys(code: &str) -> Result<(SecretKey, Zeroizing<[u8; KEY_BYTES]>), String> {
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
    let check = derived_key(normal.as_bytes(), &format!("{RECOVERY_INFO}|check"));
    for counter in 0u8.. {
        let bytes = derived_key(normal.as_bytes(), &format!("{RECOVERY_INFO}|key|{counter}"));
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
