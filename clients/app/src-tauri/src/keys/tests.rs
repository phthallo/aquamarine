use p256::elliptic_curve::Generate;
use p256::SecretKey;
use serde_json::Value;

use super::types::{CollectionGrant, CollectionIndex, IdentityIndex, IdentityKey, KeySignature, Member};
use super::*;

// Made by app/models/collection_crypto.rb (regenerate with a Rails runner
// script); the server and this module must read each other's bytes.
const RUBY: &str = include_str!("ruby_vectors.json");

fn ruby(field: &str) -> String {
    let vectors: Value = serde_json::from_str(RUBY).unwrap();
    vectors[field].as_str().unwrap().to_string()
}

#[test]
fn reads_what_the_server_side_crypto_wrote() {
    let holder = crypto::from_pkcs8(&crypto::decode(&ruby("holder_pkcs8")).unwrap()).unwrap();
    assert_eq!(crypto::public_key_of(&holder), ruby("holder_public_key"));
    let aad = messages::collection_grant_aad(&ruby("holder_public_key"), "recipes", "recipes", 2);
    let key = crypto::unwrap(&holder, &ruby("ephemeral_public_key"), &ruby("wrapped_key"), &aad).unwrap();
    assert_eq!(crypto::encode(&key), ruby("collection_key"));

    let message = messages::device("id-1", 3, "s-1", &ruby("holder_public_key"), true);
    assert_eq!(message, ruby("message"));
    assert!(crypto::verify(&ruby("signing_public_key"), &ruby("signature"), &message));
    assert!(!crypto::verify(&ruby("signing_public_key"), &ruby("signature"), &messages::device("id-1", 3, "s-1", &ruby("holder_public_key"), false)));

    let record = crypto::decrypt(&key, &ruby("record_ciphertext"), &messages::record_aad("a-1", "recipes", "recipes", "r-1", 2)).unwrap();
    assert_eq!(&record[..], br#"{"name":"bread"}"#);
    assert!(crypto::decrypt(&key, &ruby("record_ciphertext"), &messages::record_aad("a-1", "recipes", "recipes", "r-2", 2)).is_err());

    let secret = crypto::decode(&ruby("token_secret")).unwrap();
    assert_eq!(crypto::sha256_hex(&secret), ruby("token_digest"));
    assert_eq!(crypto::encode(crypto::token_key(&secret, &ruby("holder_public_key")).as_ref()), ruby("token_key"));
}

// The "rust" vector; test/models/collection_crypto_test.rb verifies its
// signature. ECDSA here is deterministic, so the bytes must not change.
const SHARED: &str = include_str!("../../../../../crates/aquamarine-core/tests/fixtures/collection_crypto_vectors.json");

#[test]
fn signs_a_grant_the_way_the_server_verifies_it() {
    let vectors: Value = serde_json::from_str(SHARED).unwrap();
    let rust = |field: &str| vectors["rust"][field].as_str().unwrap_or_default().to_string();
    let signer = crypto::from_pkcs8(&crypto::decode(&ruby("holder_pkcs8")).unwrap()).unwrap();
    let message = messages::collection_grant("a-1", "recipes", "recipes", 2, &ruby("holder_public_key"), &ruby("ephemeral_public_key"), &ruby("wrapped_key"));
    let signature = crypto::sign(&signer, &message);
    assert_eq!(crypto::public_key_of(&signer), rust("signing_public_key"));
    assert_eq!(message, rust("message"));
    assert_eq!(signature, rust("signature"));
}

struct Person {
    encryption: SecretKey,
    signing: SecretKey,
}

impl Person {
    fn new() -> Self {
        Person { encryption: SecretKey::generate(), signing: SecretKey::generate() }
    }

    fn key(&self, identity_id: &str, version: u32, previous: Option<&Person>) -> IdentityKey {
        let recovery = crypto::public_key_of(&SecretKey::generate());
        let mut key = new_key(identity_id, version, &self.encryption, &self.signing, recovery);
        key.id = format!("{identity_id}-v{version}");
        match previous {
            Some(p) => key.rotation_signature = Some(crypto::sign(&p.signing, &messages::rotation(&key))),
            None => key.recovery_check = Some("check".into()),
        }
        key
    }
}

fn ids(keys: &[&IdentityKey]) -> Vec<u32> {
    keys.iter().map(|k| k.version).collect()
}

#[test]
fn follows_signed_rotations_and_stops_at_anything_else() {
    let (a, b, c, d) = (Person::new(), Person::new(), Person::new(), Person::new());
    let v1 = a.key("me", 1, None);
    let v2 = b.key("me", 2, Some(&a));
    let keys = vec![v1.clone(), v2.clone(), c.key("me", 3, Some(&b))];
    assert_eq!(ids(&trust::chain(&keys, &v1)), vec![1, 2, 3]);

    // Signed by a key the chain never held.
    let forged = vec![v1.clone(), v2.clone(), c.key("me", 3, Some(&d))];
    assert_eq!(ids(&trust::chain(&forged, &v1)), vec![1, 2]);

    // A reset starts a new root, which only a new approval trusts.
    let reset = vec![v1.clone(), v2.clone(), c.key("me", 3, None)];
    assert_eq!(ids(&trust::chain(&reset, &v1)), vec![1, 2]);

    let mut tampered = v2.clone();
    tampered.encryption_public_key = crypto::public_key_of(&d.encryption);
    assert_eq!(ids(&trust::chain(&[v1.clone(), tampered], &v1)), vec![1]);

    let pin = trust::Pin::of(&v1);
    let index = |keys: Vec<IdentityKey>| IdentityIndex {
        identity_id: "me".into(),
        keys,
        grant: None,
        recovery_grant: None,
        devices: vec![],
        members: vec![],
        collection_keys: vec![],
    };
    assert_eq!(ids(&trust::own(&index(keys.clone()), &pin)), vec![1, 2, 3]);
    let mut swapped = keys;
    swapped[0] = d.key("me", 1, None);
    assert!(trust::own(&index(swapped), &pin).is_empty(), "a pin trusts only the key it names");
}

// A first key made from `code`, the way keys_create makes one.
fn root_from(person: &Person, code: &str) -> IdentityKey {
    let (recovery, check) = crypto::recovery_keys(code).unwrap();
    let mut key = new_key("me", 1, &person.encryption, &person.signing, crypto::public_key_of(&recovery));
    key.recovery_check = Some(crypto::hmac(check.as_ref(), &messages::identity_key(&key)));
    key.id = "me-v1".into();
    key
}

fn rotate(old: &IdentityKey, old_signing: &SecretKey, next: &Person, code: Option<&str>) -> IdentityKey {
    let mut key = rotated_key(old, old_signing, &next.encryption, &next.signing, code).unwrap();
    key.id = format!("me-v{}", key.version);
    key
}

fn recovers(keys: &[IdentityKey], code: &str) -> Result<()> {
    let (recovery, check) = crypto::recovery_keys(code).unwrap();
    check_recovery(keys, keys.last().unwrap(), &crypto::public_key_of(&recovery), check.as_ref())
}

#[test]
fn a_rotation_signed_by_the_previous_key_can_replace_the_recovery_code() {
    let (a, b, c, d) = (Person::new(), Person::new(), Person::new(), Person::new());
    let (old_code, new_code) = (crypto::recovery_code(), crypto::recovery_code());
    let v1 = root_from(&a, &old_code);
    let v2 = rotate(&v1, &a.signing, &b, None);
    let v3 = rotate(&v2, &b.signing, &c, Some(&new_code));
    let v4 = rotate(&v3, &c.signing, &d, None);
    assert_ne!(v3.recovery_public_key, v1.recovery_public_key);
    let keys = vec![v1.clone(), v2.clone(), v3.clone(), v4];
    assert_eq!(ids(&trust::chain(&keys, &v1)), vec![1, 2, 3, 4]);

    assert!(recovers(&keys[..2], &old_code).is_ok());
    assert!(recovers(&keys, &new_code).is_ok());
    assert_eq!(recovers(&keys, &old_code).unwrap_err().kind, "other", "the replaced code no longer matches");

    // The server drops the check from the version that set the new code.
    let mut stripped = keys.clone();
    stripped[2].recovery_check = None;
    assert!(recovers(&stripped, &old_code).is_err());
    assert!(recovers(&stripped, &new_code).is_err());

    // A new recovery key signed by a key the chain never held.
    let forged = vec![v1.clone(), v2.clone(), rotate(&v2, &d.signing, &c, Some(&new_code))];
    assert_eq!(ids(&trust::chain(&forged, &v1)), vec![1, 2]);
    assert_eq!(recovers(&forged, &new_code).unwrap_err().kind, "untrusted");
}

fn member(identity_id: &str, keys: Vec<IdentityKey>, signatures: Vec<KeySignature>) -> Member {
    Member { identity_id: identity_id.into(), name: None, email_address: None, keys, signatures }
}

fn signature(signer: &Person, signer_key: &IdentityKey, subject: &IdentityKey) -> KeySignature {
    KeySignature { signer_id: signer_key.id.clone(), subject_id: subject.id.clone(), signature: crypto::sign(&signer.signing, &messages::verification(subject)) }
}

#[test]
fn trusts_members_a_trusted_key_signed_and_their_rotations() {
    let (me, them, them2, stranger) = (Person::new(), Person::new(), Person::new(), Person::new());
    let mine = me.key("me", 1, None);
    let theirs = them.key("them", 1, None);
    let rotated = them2.key("them", 2, Some(&them));
    let index = |signatures| IdentityIndex {
        identity_id: "me".into(),
        keys: vec![mine.clone()],
        grant: None,
        recovery_grant: None,
        devices: vec![],
        members: vec![member("them", vec![theirs.clone(), rotated.clone()], signatures)],
        collection_keys: vec![],
    };
    let trusted = |signatures| ids(&trust::members(&index(signatures), &[&mine]));
    assert_eq!(trusted(vec![signature(&me, &mine, &theirs)]), vec![1, 2]);
    assert!(trusted(vec![]).is_empty());
    let strangers = stranger.key("stranger", 1, None);
    assert!(trusted(vec![KeySignature { signer_id: mine.id.clone(), ..signature(&stranger, &strangers, &theirs) }]).is_empty());
}

#[test]
fn accepts_only_collection_grants_a_trusted_key_signed() {
    let (me, them) = (Person::new(), Person::new());
    let mine = me.key("me", 1, None);
    let theirs = them.key("them", 1, None);
    let secret = crypto::random::<32>();
    let mut grant = signed_grant(secret.as_ref(), &mine, &them.signing, "a-1", "recipes", "recipes", 1).unwrap();
    grant.signer_id = Some(theirs.id.clone());
    assert!(trust::grant_signed(&grant, "a-1", &mine.encryption_public_key, &[&mine, &theirs]));
    assert!(!trust::grant_signed(&grant, "a-1", &mine.encryption_public_key, &[&mine]), "signer not trusted");
    assert!(!trust::grant_signed(&grant, "a-2", &mine.encryption_public_key, &[&mine, &theirs]), "moved to another workspace");
    let swapped = CollectionGrant { wrapped_key: signed_grant(secret.as_ref(), &mine, &them.signing, "a-1", "recipes", "recipes", 1).unwrap().wrapped_key, ..grant.clone() };
    assert!(!trust::grant_signed(&swapped, "a-1", &mine.encryption_public_key, &[&mine, &theirs]), "wrapped key replaced");
}

#[test]
fn opens_records_the_server_wrote_through_signed_collection_grants() {
    let (me, stranger) = (Person::new(), Person::new());
    let mine = me.key("me", 1, None);
    let collection_key = crypto::decode(&ruby("collection_key")).unwrap();
    // The stranger's grant claims to be signed by my key.
    let grant = |signer: &Person, collection: &str| CollectionGrant {
        signer_id: Some(mine.id.clone()),
        ..signed_grant(&collection_key, &mine, &signer.signing, "a-1", "recipes", collection, 2).unwrap()
    };
    // Unsigned and wrapped straight to this device, as before account keys;
    // anyone holding the device's public key can make one.
    let device = SecretKey::generate();
    let device_public_key = crypto::public_key_of(&device);
    let aad = messages::collection_grant_aad(&device_public_key, "recipes", "legacy", 2);
    let (ephemeral_public_key, wrapped_key) = crypto::wrap(&collection_key, &device_public_key, &aad).unwrap();
    let legacy = CollectionGrant {
        identity_key_id: None,
        session_id: Some("s-1".into()),
        signer_id: None,
        signature: None,
        collection: "legacy".into(),
        ephemeral_public_key,
        wrapped_key,
        ..grant(&me, "legacy")
    };
    let grants = CollectionIndex { keys: vec![grant(&me, "recipes"), grant(&stranger, "drafts"), legacy] };
    let mut inner = Inner {
        unlocked: Some(Unlocked { key: mine.clone(), encryption: me.encryption.clone(), signing: Some(me.signing.clone()) }),
        trusted: vec![mine.clone()],
        ..Inner::default()
    };
    let mut status = Status::new("approved");
    open_collection_keys(&mut inner, &mut status, "a-1", &grants, &device, &device_public_key).unwrap();
    assert_eq!(status.skipped, 2, "the grant an untrusted key signed and the unsigned one");

    let sealed = |id: &str, collection: &str| Sealed {
        id: id.into(),
        extension_id: "recipes".into(),
        collection: collection.into(),
        key_version: 2,
        ciphertext: ruby("record_ciphertext"),
    };
    let opened = open_records(&inner, "a-1", &[sealed("r-1", "recipes"), sealed("r-1", "drafts"), sealed("r-2", "recipes")]);
    assert_eq!(opened, vec![Some(r#"{"name":"bread"}"#.to_string()), None, None]);
}

#[test]
fn a_new_key_goes_only_to_tokens_a_trusted_key_signed() {
    let (me, member, server) = (Person::new(), Person::new(), Person::new());
    let (mine, theirs, its) = (me.key("me", 1, None), member.key("them", 1, None), server.key("server", 1, None));
    let token = |signer: &Person, key: &IdentityKey, certified: bool| {
        let public_key = crypto::public_key_of(&SecretKey::generate());
        TokenHolder {
            id: None,
            certificate: certified.then(|| crypto::sign(&signer.signing, &messages::key_token("a-1", &public_key))),
            signer_id: Some(key.id.clone()),
            public_key,
        }
    };
    let tokens = [token(&me, &mine, true), token(&member, &theirs, true), token(&server, &its, true), token(&me, &mine, false)];
    let inner = Inner {
        unlocked: Some(Unlocked { key: mine.clone(), encryption: me.encryption.clone(), signing: Some(me.signing.clone()) }),
        trusted: vec![mine.clone(), theirs],
        ..Inner::default()
    };
    let body = rekey(&inner, "a-1", "recipes", "recipes", None, &[], &[], &tokens).unwrap();
    let wrapped_to: Vec<_> = body.grants.iter().filter_map(|g| g.token_public_key.clone()).collect();
    assert_eq!(wrapped_to, vec![tokens[0].public_key.clone(), tokens[1].public_key.clone()]);
    assert_eq!(body.uncertified_tokens, vec![tokens[2].public_key.clone(), tokens[3].public_key.clone()]);
}

// A page sealed before titles were keeps its title plain; the re-key folds
// it in, and a field the ciphertext already holds is never overwritten.
#[test]
fn a_rekey_folds_plain_fields_into_the_sealed_ones() {
    let plain = serde_json::json!({ "title": "Old title", "body": "stale" });
    let merged = with_plain_fields(br#"{"body":"sealed body"}"#, plain.as_object().unwrap()).unwrap();
    let merged: Value = serde_json::from_slice(&merged).unwrap();
    assert_eq!(merged, serde_json::json!({ "title": "Old title", "body": "sealed body" }));
}

#[test]
fn a_device_grant_opens_only_for_its_key() {
    let (me, other) = (Person::new(), Person::new());
    let key = me.key("me", 1, None);
    let device = SecretKey::generate();
    let grant = identity_grant(&key, &me.encryption, Some(&me.signing), &me.signing, &crypto::public_key_of(&device), Some("s-1")).unwrap();
    let (encryption, signing) = open_identity_grant(&grant, &device, &key).unwrap();
    assert_eq!(crypto::public_key_of(&encryption), key.encryption_public_key);
    assert_eq!(crypto::public_key_of(&signing.unwrap()), key.signing_public_key);
    let message = messages::device("me", 1, "s-1", &crypto::public_key_of(&device), true);
    assert!(crypto::verify(&key.signing_public_key, grant.certificate.as_deref().unwrap(), &message));

    // The server offers a grant of someone else's key under this key's name.
    let theirs = identity_grant(&key, &other.encryption, None, &me.signing, &crypto::public_key_of(&device), Some("s-1")).unwrap();
    assert_eq!(open_identity_grant(&theirs, &device, &key).unwrap_err().kind, "untrusted");

    let decrypt_only = identity_grant(&key, &me.encryption, None, &me.signing, &crypto::public_key_of(&device), Some("s-1")).unwrap();
    assert!(open_identity_grant(&decrypt_only, &device, &key).unwrap().1.is_none());
}

// The server answers 422 to a runner's grant with the signing half.
#[test]
fn a_runner_is_approved_with_the_decrypting_half_only() {
    let me = Person::new();
    let key = me.key("me", 1, None);
    let machine = SecretKey::generate();
    let runner = Device {
        id: "r-1".into(), name: Some("Home server".into()), kind: "runner".into(), public_key: crypto::public_key_of(&machine),
        current: false, approved: false, signing: false, certificate: None,
    };
    assert!(signing_half(&runner, true, &me.signing).is_err());
    let half = signing_half(&runner, false, &me.signing).unwrap();
    let grant = identity_grant(&key, &me.encryption, half, &me.signing, &runner.public_key, Some(&runner.id)).unwrap();
    assert!(grant.wrapped_signing_key.is_none());
    assert!(open_identity_grant(&grant, &machine, &key).unwrap().1.is_none());

    let desktop = Device { kind: "device".into(), ..runner };
    assert!(signing_half(&desktop, true, &me.signing).unwrap().is_some());
}

#[test]
fn a_recovery_code_rebuilds_the_same_keys() {
    let code = crypto::recovery_code();
    let (secret, check) = crypto::recovery_keys(&code).unwrap();
    let (again, check_again) = crypto::recovery_keys(&code.to_lowercase().replace('-', " ")).unwrap();
    assert_eq!(crypto::public_key_of(&secret), crypto::public_key_of(&again));
    assert_eq!(check.as_ref(), check_again.as_ref());
    let mac = crypto::hmac(check.as_ref(), "identity-key|me|1");
    assert!(crypto::hmac_matches(check_again.as_ref(), "identity-key|me|1", &mac));
    assert!(!crypto::hmac_matches(check.as_ref(), "identity-key|me|2", &mac));
    assert!(crypto::recovery_keys("ABCD-EFGH").is_err());
}

#[test]
fn both_people_see_the_same_safety_number() {
    let (me, them) = (Person::new(), Person::new());
    let (mine, theirs) = (me.key("a", 1, None), them.key("b", 1, None));
    assert_eq!(trust::safety_number(&mine, &theirs), trust::safety_number(&theirs, &mine));
    assert_ne!(trust::safety_number(&mine, &theirs), trust::safety_number(&mine, &Person::new().key("b", 1, None)));
}

#[derive(Default)]
struct FlakyKeychain {
    secrets: std::cell::RefCell<HashMap<String, Vec<u8>>>,
    down: std::cell::Cell<bool>,
    missing: std::cell::Cell<bool>,
    refuse_file: std::cell::Cell<bool>,
    // As the Android store when its Keystore key is gone.
    lost: std::cell::Cell<bool>,
}

fn store_dir(test: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("aquamarine-store-{test}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

impl store::Keychain for FlakyKeychain {
    fn get(&self, name: &str) -> std::result::Result<Vec<u8>, keyring::Error> {
        if self.lost.get() {
            return Err(keyring::Error::PlatformFailure(Box::new(store::Unreadable("the Keystore key is gone".into()))));
        }
        if self.down.get() {
            return Err(keyring::Error::PlatformFailure("no reply from the secret service".into()));
        }
        self.secrets.borrow().get(name).cloned().ok_or(keyring::Error::NoEntry)
    }
    fn set(&self, name: &str, bytes: &[u8]) -> std::result::Result<(), keyring::Error> {
        if self.lost.get() {
            return Err(keyring::Error::PlatformFailure(Box::new(store::Unreadable("the Keystore key is gone".into()))));
        }
        if self.down.get() {
            return Err(keyring::Error::PlatformFailure("no reply from the secret service".into()));
        }
        self.secrets.borrow_mut().insert(name.to_string(), bytes.to_vec());
        Ok(())
    }
    fn installed(&self) -> bool {
        !self.missing.get()
    }
    fn allow_file(&self) -> store::Result<()> {
        if self.refuse_file.get() { Err(store::Error { kind: "declined", message: "cancelled".into() }) } else { Ok(()) }
    }
}

// An install from before the marker never had one written.
#[test]
fn an_installed_keychain_that_fails_does_not_read_as_no_key() {
    let dir = store_dir("installed");
    let keychain = FlakyKeychain { down: true.into(), ..Default::default() };
    assert_eq!(store::read_from(&keychain, &dir, "device_key").unwrap_err().kind, "locked");
    assert_eq!(store::write_to(&keychain, &dir, "device_key", b"other").unwrap_err().kind, "locked");
    assert!(std::fs::read_dir(&dir).unwrap().next().is_none());
    std::fs::remove_dir_all(&dir).unwrap();
}

// Trying again cannot bring the key back, so it is not "locked", and it
// never reads as no key, which would let the app trust a new account key
// without its pin.
#[test]
fn a_secret_that_can_never_be_read_again_says_so() {
    let dir = store_dir("lost");
    let keychain = FlakyKeychain { lost: true.into(), ..Default::default() };
    for error in [
        store::read_from(&keychain, &dir, "device_key").unwrap_err(),
        store::write_to(&keychain, &dir, "device_key", b"other").unwrap_err(),
    ] {
        assert_eq!(error.kind, "other");
        assert_eq!(error.message, "the Keystore key is gone");
    }
    assert!(std::fs::read_dir(&dir).unwrap().next().is_none());
    std::fs::remove_dir_all(&dir).unwrap();
}

// A Secret Service that D-Bus cannot start, such as a password manager
// that is not running, reads as not installed.
#[test]
fn a_keychain_this_install_used_does_not_read_as_no_key_once_gone() {
    let dir = store_dir("used");
    let keychain = FlakyKeychain::default();
    keychain.secrets.borrow_mut().insert("identity_pin_a".into(), b"pin".to_vec());
    store::write_to(&keychain, &dir, "device_key", b"secret").unwrap();

    keychain.down.set(true);
    keychain.missing.set(true);
    assert_eq!(store::read_from(&keychain, &dir, "device_key").unwrap_err().kind, "locked");
    assert_eq!(store::read_from(&keychain, &dir, "identity_pin_a").unwrap_err().kind, "locked");
    assert_eq!(store::write_to(&keychain, &dir, "device_key", b"other").unwrap_err().kind, "locked");

    keychain.down.set(false);
    assert_eq!(store::read_from(&keychain, &dir, "device_key").unwrap().unwrap().as_slice(), b"secret");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn without_a_keychain_secrets_go_to_the_file_and_move_in_once_there_is_one() {
    let dir = store_dir("none");
    let keychain = FlakyKeychain { down: true.into(), missing: true.into(), refuse_file: true.into(), ..Default::default() };
    assert!(store::read_from(&keychain, &dir, "device_key").unwrap().is_none());
    assert_eq!(store::write_to(&keychain, &dir, "device_key", b"secret").unwrap_err().kind, "declined");
    assert!(store::read_from(&keychain, &dir, "device_key").unwrap().is_none());
    keychain.refuse_file.set(false);
    store::write_to(&keychain, &dir, "device_key", b"secret").unwrap();
    assert_eq!(store::read_from(&keychain, &dir, "device_key").unwrap().unwrap().as_slice(), b"secret");

    keychain.down.set(false);
    keychain.missing.set(false);
    assert_eq!(store::read_from(&keychain, &dir, "device_key").unwrap().unwrap().as_slice(), b"secret");
    assert_eq!(keychain.secrets.borrow().get("device_key").unwrap(), b"secret");
    assert!(!dir.join("device_key_dev").exists() && !dir.join("device_key").exists());
    std::fs::remove_dir_all(&dir).unwrap();
}

// A locked keychain whose unlock prompt never appears.
#[test]
fn a_keychain_call_that_never_answers_reads_as_locked_and_does_not_queue_the_next() {
    use std::sync::mpsc;
    use std::time::Duration;
    let short = Duration::from_millis(50);
    let (release, released) = mpsc::channel::<()>();
    let stuck = store::within_deadline(short, move || {
        released.recv().ok();
        Ok(1)
    });
    assert!(matches!(stuck, Err(keyring::Error::NoStorageAccess(_))));
    let started = std::time::Instant::now();
    assert!(store::within_deadline(Duration::from_secs(5), || Ok(2)).is_err());
    assert!(started.elapsed() < Duration::from_secs(1), "a later call waited behind the stuck one");

    release.send(()).unwrap();
    let again = (0..50).find_map(|_| {
        std::thread::sleep(short);
        store::within_deadline(Duration::from_secs(5), || Ok(3)).ok()
    });
    assert_eq!(again, Some(3), "once unlocked, the keychain is used again");
}

// Sealed by sealHeld in collection_crypto.ts to the device key below.
const HELD_DEVICE: &str = "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgHR3onbqLCZ20C-g_89mKcVUYGysXEDHtwp3arF0RgmGhRANCAAQrEzZAv7O51Voh1pjQ-hs4nhOo1f35CWfZrI7PeQWXuKnObxlhWNLu0vAB8mL_UrCO7snsh8Ec7raMR24dMxZA";
const HELD_EPHEMERAL: &str = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEDBKaU0uqE68cBG2LJs4SHd4fMPUBzN7mQLbSElyQb1bGKStjgxD_SD7i7wbvxlXsDqdvYXTMfjtfjPTyEfPm3A";
const HELD_CIPHERTEXT: &str = "v1.ScsDrdS5ecSNXdcm.TCVtz4xV2gfBzuG6Ws4HlCEp4REb2_0tsWWFWibG56qp2s-6-HlGLC4";

#[test]
fn opens_an_edit_the_web_app_kept_for_the_device_key_and_nothing_else() {
    let device = crypto::from_pkcs8(&crypto::decode(HELD_DEVICE).unwrap()).unwrap();
    let public = crypto::public_key_of(&device);
    let aad = messages::held_aad("acct-1", "pages", "outbox-1", &public);
    let plain = crypto::open_held(&device, HELD_EPHEMERAL, HELD_CIPHERTEXT, &aad).unwrap();
    assert_eq!(&plain[..], br#"{"attrs":{"body":"kept"}}"#);

    // Bound to its workspace and id.
    let elsewhere = messages::held_aad("acct-2", "pages", "outbox-1", &public);
    assert!(crypto::open_held(&device, HELD_EPHEMERAL, HELD_CIPHERTEXT, &elsewhere).is_err());

    // A key wrapped to the device cannot be opened as a held edit.
    let grant_aad = messages::identity_grant_aad(&public, "me", 1, "encryption");
    let (ephemeral, wrapped) = crypto::wrap(b"an account key", &public, &grant_aad).unwrap();
    assert!(crypto::open_held(&device, &ephemeral, &wrapped, &grant_aad).is_err());
}

// account_keys.test.ts checks the same value.
#[test]
fn digits_match_the_web_app() {
    assert_eq!(crypto::digits(&["pair", "a", "b"], 2), "72045 75211");
    assert_eq!(trust::pairing_code("a", "b"), "18465 09117 58296 50813 08143 14387 96654 56635");
    assert_ne!(trust::pairing_code("a|x", "b"), trust::pairing_code("a", "x|b"));
}
