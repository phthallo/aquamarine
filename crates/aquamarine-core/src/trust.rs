//! Which of its person's account keys a device trusts: the one it pinned
//! when its pairing code was compared, and the rotations signed forward
//! from it. Must match `chain` and `pairingCode` in
//! `clients/app/src/account_keys.ts`.
use serde::{Deserialize, Serialize};

use crate::{IdentityKey, crypto, messages};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Pin {
    pub identity_id: String,
    pub version: u32,
    pub signing_public_key: String,
}

impl Pin {
    pub fn of(key: &IdentityKey) -> Self {
        Pin {
            identity_id: key.identity_id.clone(),
            version: key.version,
            signing_public_key: key.signing_public_key.clone(),
        }
    }
}

fn self_signed(key: &IdentityKey) -> bool {
    crypto::verify(
        &key.signing_public_key,
        &key.self_signature,
        &messages::identity_key(key),
    )
}

/// The keys from the pinned one to the newest a rotation signature leads
/// to, in version order. Stops at a version that is missing, not
/// self-signed, or not signed by the version before; a new root (a reset)
/// is never followed. A rotation may set a new recovery key: the rotation
/// signature covers `recovery_public_key`. Empty when the pinned key is not
/// among `keys`.
pub fn chain<'a>(keys: &'a [IdentityKey], pin: &Pin) -> Vec<&'a IdentityKey> {
    let mut sorted: Vec<&IdentityKey> = keys
        .iter()
        .filter(|k| k.identity_id == pin.identity_id)
        .collect();
    sorted.sort_by_key(|k| k.version);
    let Some(first) = sorted
        .iter()
        .find(|k| k.version == pin.version && k.signing_public_key == pin.signing_public_key)
    else {
        return vec![];
    };
    if !self_signed(first) {
        return vec![];
    }
    let mut out = vec![*first];
    for next in sorted.iter().filter(|k| k.version > pin.version) {
        let previous = out.last().expect("chain starts with one key");
        let Some(signature) = next.rotation_signature.as_deref() else {
            break;
        };
        if next.version != previous.version + 1 || !self_signed(next) {
            break;
        }
        if !crypto::verify(
            &previous.signing_public_key,
            signature,
            &messages::rotation(next),
        ) {
            break;
        }
        out.push(next);
    }
    out
}

/// Digits a device and the desktop that approves it compare. The server
/// hands each device one of the two keys, so it can search for a pair of
/// false keys whose codes agree: the code is the eight groups that put that
/// search out of reach. The length keeps a key that holds a `|` from reading
/// as a different pair with the same bytes.
pub fn pairing_code(signing_public_key: &str, device_public_key: &str) -> String {
    crypto::digits(
        &[
            "pair",
            &signing_public_key.len().to_string(),
            signing_public_key,
            device_public_key,
        ],
        8,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn digits_match_the_desktop_and_the_web_app() {
        assert_eq!(crypto::digits(&["pair", "a", "b"], 2), "72045 75211");
        assert_eq!(
            pairing_code("a", "b"),
            "18465 09117 58296 50813 08143 14387 96654 56635"
        );
        assert_ne!(pairing_code("a|x", "b"), pairing_code("a", "x|b"));
    }
}
