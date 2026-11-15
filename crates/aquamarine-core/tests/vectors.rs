use aquamarine_core::{Error, crypto, messages};
use p256::SecretKey;
use rand_core::OsRng;
use serde_json::Value;

// Made by app/models/collection_crypto.rb, clients/app/test/make_crypto_vector.ts
// and the desktop's Rust key core. Rails, vitest and src-tauri read the same files.
const SHARED: &str = include_str!("../../../test/fixtures/files/collection_crypto_vectors.json");
const RUBY: &str = include_str!("../../../clients/app/src-tauri/src/keys/ruby_vectors.json");

fn vectors(json: &str) -> Value {
    serde_json::from_str(json).unwrap()
}

fn field(vector: &Value, name: &str) -> String {
    vector[name].as_str().unwrap().to_string()
}

fn version(vector: &Value) -> u32 {
    vector["key_version"].as_u64().unwrap().try_into().unwrap()
}

// A token's private key, the collection key granted to it and a record
// sealed with that key, as test/models/collection_crypto_test.rb and
// clients/app/test/collection_crypto.test.ts open them.
fn opens_token_grant_and_record(v: &Value) {
    let public_key = field(v, "public_key");
    let secret = crypto::decode(&field(v, "secret")).unwrap();
    assert_eq!(crypto::sha256_hex(&secret), field(v, "secret_digest"));

    let token_key = crypto::token_key(&secret, &public_key);
    let token_aad = messages::token_aad(&public_key);
    let encrypted = field(v, "encrypted_private_key");
    let der = crypto::decrypt(token_key.as_ref(), &encrypted, &token_aad).unwrap();
    let holder = crypto::from_pkcs8(&der).unwrap();

    let grant = &v["grant"];
    let (extension_id, collection) = (field(grant, "extension_id"), field(grant, "collection"));
    let key_version = version(grant);
    let aad = messages::collection_grant_aad(&public_key, &extension_id, &collection, key_version);
    let ephemeral = field(grant, "ephemeral_public_key");
    let wrapped = field(grant, "wrapped_key");
    let key = crypto::unwrap(&holder, &ephemeral, &wrapped, &aad).unwrap();
    assert_eq!(crypto::encode(&key), field(v, "key"));

    let record = field(v, "record");
    let record_aad = field(v, "record_aad");
    let ours = messages::record_aad("a1", &extension_id, &collection, "r1", key_version);
    assert_eq!(ours, record_aad);
    let plaintext = crypto::decrypt(&key, &record, &record_aad).unwrap();
    assert_eq!(&plaintext[..], field(v, "plaintext").as_bytes());

    let moved = record_aad.replace("|r1|", "|r2|");
    let opened = crypto::decrypt(&key, &record, &moved);
    assert_eq!(opened.unwrap_err(), Error::Decrypt);
}

#[test]
fn opens_a_token_its_grant_and_a_record_made_by_the_server() {
    opens_token_grant_and_record(&vectors(SHARED)["ruby"]);
}

#[test]
fn opens_a_token_its_grant_and_a_record_made_by_the_web_app() {
    opens_token_grant_and_record(&vectors(SHARED)["javascript"]);
}

#[test]
fn reads_what_the_server_side_crypto_wrote() {
    let v = vectors(RUBY);
    let ruby = |name: &str| field(&v, name);
    let holder_public_key = ruby("holder_public_key");
    let holder = crypto::from_pkcs8(&crypto::decode(&ruby("holder_pkcs8")).unwrap()).unwrap();
    assert_eq!(crypto::public_key_of(&holder), holder_public_key);

    let aad = messages::collection_grant_aad(&holder_public_key, "recipes", "recipes", 2);
    let (ephemeral, wrapped) = (ruby("ephemeral_public_key"), ruby("wrapped_key"));
    let key = crypto::unwrap(&holder, &ephemeral, &wrapped, &aad).unwrap();
    assert_eq!(crypto::encode(&key), ruby("collection_key"));

    let (signing_public_key, signature) = (ruby("signing_public_key"), ruby("signature"));
    let message = messages::device("id-1", 3, "s-1", &holder_public_key, true);
    assert_eq!(message, ruby("message"));
    assert!(crypto::verify(&signing_public_key, &signature, &message));
    let decrypt_only = messages::device("id-1", 3, "s-1", &holder_public_key, false);
    assert!(!crypto::verify(
        &signing_public_key,
        &signature,
        &decrypt_only
    ));

    let record_aad = messages::record_aad("a-1", "recipes", "recipes", "r-1", 2);
    let record = crypto::decrypt(&key, &ruby("record_ciphertext"), &record_aad).unwrap();
    assert_eq!(&record[..], br#"{"name":"bread"}"#);

    let secret = crypto::decode(&ruby("token_secret")).unwrap();
    assert_eq!(crypto::sha256_hex(&secret), ruby("token_digest"));
    let token_key = crypto::token_key(&secret, &holder_public_key);
    assert_eq!(crypto::encode(token_key.as_ref()), ruby("token_key"));
}

// test/models/collection_crypto_test.rb verifies this signature. ECDSA here
// is deterministic (RFC 6979), so the bytes must not change.
#[test]
fn signs_a_grant_the_way_the_server_verifies_it() {
    let shared = vectors(SHARED);
    let rust = &shared["rust"];
    let pkcs8 = crypto::decode(&field(&vectors(RUBY), "holder_pkcs8")).unwrap();
    let signer = crypto::from_pkcs8(&pkcs8).unwrap();
    let message = messages::collection_grant(
        &field(rust, "account_id"),
        &field(rust, "extension_id"),
        &field(rust, "collection"),
        version(rust),
        &field(rust, "public_key"),
        &field(rust, "ephemeral_public_key"),
        &field(rust, "wrapped_key"),
    );
    assert_eq!(message, field(rust, "message"));
    assert_eq!(
        crypto::public_key_of(&signer),
        field(rust, "signing_public_key")
    );
    assert_eq!(crypto::sign(&signer, &message), field(rust, "signature"));
}

#[test]
fn a_sealed_value_opens_only_for_its_holder_and_only_untouched() {
    let holder = SecretKey::random(&mut OsRng);
    let holder_public_key = crypto::public_key_of(&holder);
    let key = crypto::random::<{ crypto::KEY_BYTES }>();
    let grant_aad = messages::collection_grant_aad(&holder_public_key, "recipes", "recipes", 1);
    let (ephemeral, wrapped) = crypto::wrap(key.as_ref(), &holder_public_key, &grant_aad).unwrap();
    let opened = crypto::unwrap(&holder, &ephemeral, &wrapped, &grant_aad).unwrap();
    assert_eq!(&opened[..], key.as_ref());

    let stranger = SecretKey::random(&mut OsRng);
    let wrong = crypto::unwrap(&stranger, &ephemeral, &wrapped, &grant_aad);
    assert_eq!(wrong.unwrap_err(), Error::Decrypt);

    let aad = messages::record_aad("a1", "recipes", "recipes", "r1", 1);
    let sealed = crypto::encrypt(key.as_ref(), b"Banana nut bread", &aad).unwrap();
    assert!(crypto::well_formed(&sealed));
    let opened = crypto::decrypt(key.as_ref(), &sealed, &aad).unwrap();
    assert_eq!(&opened[..], b"Banana nut bread");

    let other_key = crypto::random::<{ crypto::KEY_BYTES }>();
    let wrong = crypto::decrypt(other_key.as_ref(), &sealed, &aad);
    assert_eq!(wrong.unwrap_err(), Error::Decrypt);

    let (prefix, body) = sealed.rsplit_once('.').unwrap();
    let mut body = crypto::decode(body).unwrap();
    body[0] ^= 1;
    let tampered = format!("{prefix}.{}", crypto::encode(&body));
    assert!(crypto::well_formed(&tampered));
    let opened = crypto::decrypt(key.as_ref(), &tampered, &aad);
    assert_eq!(opened.unwrap_err(), Error::Decrypt);

    // The server refuses an empty sealed value even though it decrypts.
    let empty = crypto::encrypt(key.as_ref(), b"", &aad).unwrap();
    assert!(!crypto::well_formed(&empty));
    assert!(
        crypto::decrypt(key.as_ref(), &empty, &aad)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn a_recovery_code_rebuilds_the_same_keys() {
    let code = crypto::recovery_code();
    let (secret, check) = crypto::recovery_keys(&code).unwrap();
    let retyped = code.to_lowercase().replace('-', " ").replace('0', "o");
    let (again, check_again) = crypto::recovery_keys(&retyped).unwrap();
    assert_eq!(
        crypto::public_key_of(&secret),
        crypto::public_key_of(&again)
    );

    let mac = crypto::hmac(check.as_ref(), "identity-key|me|1");
    assert!(crypto::hmac_matches(
        check_again.as_ref(),
        "identity-key|me|1",
        &mac
    ));
    assert!(!crypto::hmac_matches(
        check.as_ref(),
        "identity-key|me|2",
        &mac
    ));

    let short = crypto::recovery_keys("ABCD-EFGH");
    assert_eq!(short.unwrap_err(), Error::RecoveryCodeLength);
}

// Written by this crate on p256 0.13. A recovery code made before a RustCrypto
// upgrade must rebuild the same key after it, and private keys must encode
// to the bytes the server and the other clients read.
const P256_0_13: &str = include_str!("p256_0_13_vectors.json");

#[test]
fn recovery_keys_and_pkcs8_match_p256_0_13() {
    let old = vectors(P256_0_13);
    let (ruby, old) = (vectors(RUBY), |name: &str| field(&old, name));

    let (recovery, check) = crypto::recovery_keys(&old("recovery_code")).unwrap();
    assert_eq!(crypto::public_key_of(&recovery), old("recovery_public_key"));
    assert!(crypto::hmac_matches(
        check.as_ref(),
        &old("recovery_check_message"),
        &old("recovery_check_mac")
    ));

    let pkcs8 = crypto::decode(&field(&ruby, "holder_pkcs8")).unwrap();
    let holder = crypto::from_pkcs8(&pkcs8).unwrap();
    assert_eq!(&crypto::pkcs8(&holder)[..], &pkcs8[..]);
}

// clients/app/test/account_keys.test.ts checks the same value.
#[test]
fn digits_match_the_web_app() {
    assert_eq!(crypto::digits(&["pair", "a", "b"], 2), "72045 75211");
}
