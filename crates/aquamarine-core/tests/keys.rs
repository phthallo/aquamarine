use aquamarine_core::keys::{identity_grant, new_key, open_identity_grant, signed_grant};
use aquamarine_core::{Error, IdentityKey, crypto, messages, trust};
use p256::SecretKey;
use p256::elliptic_curve::Generate;

struct Person {
    encryption: SecretKey,
    signing: SecretKey,
}

impl Person {
    fn new() -> Self {
        Person {
            encryption: SecretKey::generate(),
            signing: SecretKey::generate(),
        }
    }

    fn key(&self, identity_id: &str, version: u32) -> IdentityKey {
        let recovery = crypto::public_key_of(&SecretKey::generate());
        let mut key = new_key(
            identity_id,
            version,
            &self.encryption,
            &self.signing,
            recovery,
        );
        key.id = format!("{identity_id}-v{version}");
        key.recovery_check = Some("check".into());
        key
    }
}

#[test]
fn a_device_grant_opens_only_for_its_key() {
    let (me, other) = (Person::new(), Person::new());
    let key = me.key("me", 1);
    let device = SecretKey::generate();
    let device_public = crypto::public_key_of(&device);
    let grant = identity_grant(
        &key,
        &me.encryption,
        Some(&me.signing),
        &me.signing,
        &device_public,
        Some("s-1"),
    )
    .unwrap();
    let (encryption, signing) = open_identity_grant(&grant, &device, &key).unwrap();
    assert_eq!(
        crypto::public_key_of(&encryption),
        key.encryption_public_key
    );
    assert_eq!(
        crypto::public_key_of(&signing.unwrap()),
        key.signing_public_key
    );
    let message = messages::device("me", 1, "s-1", &device_public, true);
    assert!(crypto::verify(
        &key.signing_public_key,
        grant.certificate.as_deref().unwrap(),
        &message
    ));

    // The server offers a grant of someone else's key under this key's name.
    let theirs = identity_grant(
        &key,
        &other.encryption,
        None,
        &me.signing,
        &device_public,
        Some("s-1"),
    )
    .unwrap();
    assert_eq!(
        open_identity_grant(&theirs, &device, &key).unwrap_err(),
        Error::Untrusted
    );

    let decrypt_only = identity_grant(
        &key,
        &me.encryption,
        None,
        &me.signing,
        &device_public,
        Some("s-1"),
    )
    .unwrap();
    assert!(
        open_identity_grant(&decrypt_only, &device, &key)
            .unwrap()
            .1
            .is_none()
    );
}

#[test]
fn a_collection_grant_opens_for_its_holder_and_carries_the_signers_signature() {
    let (holder, signer) = (Person::new(), Person::new());
    let holder_key = holder.key("them", 1);
    let signer_key = signer.key("me", 1);
    let secret = crypto::random::<32>();
    let grant = signed_grant(
        secret.as_ref(),
        &holder_key,
        &signer.signing,
        "a-1",
        "recipes",
        "recipes",
        2,
    )
    .unwrap();

    let message = trust::grant_message(&grant, "a-1", &holder_key.encryption_public_key);
    assert!(crypto::verify(
        &signer_key.signing_public_key,
        grant.signature.as_deref().unwrap(),
        &message
    ));
    let elsewhere = trust::grant_message(&grant, "a-2", &holder_key.encryption_public_key);
    assert!(!crypto::verify(
        &signer_key.signing_public_key,
        grant.signature.as_deref().unwrap(),
        &elsewhere
    ));

    let aad =
        messages::collection_grant_aad(&holder_key.encryption_public_key, "recipes", "recipes", 2);
    let opened = crypto::unwrap(
        &holder.encryption,
        &grant.ephemeral_public_key,
        &grant.wrapped_key,
        &aad,
    )
    .unwrap();
    assert_eq!(opened.as_slice(), secret.as_ref());
}

#[test]
fn both_people_see_the_same_safety_number() {
    let (me, them) = (Person::new(), Person::new());
    let (mine, theirs) = (me.key("a", 1), them.key("b", 1));
    assert_eq!(
        trust::safety_number(&mine, &theirs),
        trust::safety_number(&theirs, &mine)
    );
    // Each person's key has its own six groups, so another key for "b"
    // changes only the second half.
    let number = trust::safety_number(&mine, &theirs);
    let other = trust::safety_number(&mine, &Person::new().key("b", 1));
    assert_eq!(number.len(), 71);
    assert_eq!(number[..35], other[..35]);
    assert_ne!(number[36..], other[36..]);
}

// account_keys.test.ts checks the same value.
#[test]
fn pairing_codes_match_the_web_app() {
    assert_eq!(
        trust::pairing_code("a", "b"),
        "18465 09117 58296 50813 08143 14387 96654 56635"
    );
    // A `|` in a key does not make another pair's code.
    assert_ne!(
        trust::pairing_code("a|x", "b"),
        trust::pairing_code("a", "x|b")
    );
}
