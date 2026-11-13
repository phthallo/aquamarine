// The account key flows of `aquamarine_core::account_key` against a server
// that keeps keys and grants as the Rails IdentityKeysController does, and
// the trust rules that decide which of the server's keys a device believes.
mod common;

use std::cell::RefCell;
use std::collections::HashMap;

use aquamarine_core::account_key::{AccountKeys, KeyState, Secrets};
use aquamarine_core::api::keys::{
    CollectionGrant, CreateIdentityKey, GrantsRequest, IdentityGrant, IdentityIndex, KeySignature,
    Member,
};
use aquamarine_core::keys::{new_key, signed_grant};
use aquamarine_core::store::{Method, Request, Response, Store, Transport, Unreachable};
use aquamarine_core::{IdentityKey, crypto, messages, trust};
use common::{ACCOUNT, Disk, TestClock, TestKeys, block_on};
use p256::SecretKey;
use rand_core::OsRng;
use serde_json::{Value, json};
use zeroize::Zeroizing;

// Server ------------------------------------------------------------------

/// One person's keys on the server. Each bearer token is a signed-in
/// device whose session id is "s-<token>".
#[derive(Default)]
struct KeyServer {
    /// Session id and registered public key, in sign-in order.
    devices: RefCell<Vec<(String, String)>>,
    keys: RefCell<Vec<IdentityKey>>,
    /// Key id and the grant of it to a device.
    grants: RefCell<Vec<(String, IdentityGrant)>>,
    recovery: RefCell<Vec<(String, IdentityGrant)>>,
}

fn reply(status: u16, body: Value) -> Result<Response, Unreachable> {
    Ok(Response {
        status,
        body: body.to_string(),
    })
}

impl KeyServer {
    fn current(&self) -> Option<IdentityKey> {
        self.keys
            .borrow()
            .iter()
            .find(|k| k.retired_at.is_none())
            .cloned()
    }

    fn public_key(&self, session: &str) -> Option<String> {
        let devices = self.devices.borrow();
        devices.iter().find(|d| d.0 == session).map(|d| d.1.clone())
    }

    fn grant(&self, key_id: &str, session: &str) -> Option<IdentityGrant> {
        let grants = self.grants.borrow();
        grants
            .iter()
            .find(|(k, g)| k == key_id && g.session_id.as_deref() == Some(session))
            .map(|g| g.1.clone())
    }

    fn index(&self, session: &str) -> Value {
        let current = self.current();
        let key_id = current.as_ref().map(|k| k.id.clone()).unwrap_or_default();
        let devices: Vec<Value> = self
            .devices
            .borrow()
            .iter()
            .map(|(id, public_key)| {
                let grant = self.grant(&key_id, id);
                json!({
                    "id": id,
                    "kind": "device",
                    "name": format!("Desktop {id}"),
                    "user_agent": null,
                    "public_key": public_key,
                    "created_at": "2026-11-13T09:00:00Z",
                    "last_used_at": null,
                    "current": id == session,
                    "approved": grant.is_some(),
                    "signing": grant.as_ref().is_some_and(|g| g.wrapped_signing_key.is_some()),
                    "certificate": grant.and_then(|g| g.certificate),
                })
            })
            .collect();
        let recovery = self.recovery.borrow();
        json!({
            "identity_id": "me",
            "keys": *self.keys.borrow(),
            "grant": self.grant(&key_id, session),
            "recovery_grant": recovery.iter().find(|r| r.0 == key_id).map(|r| r.1.clone()),
            "devices": devices,
            "members": [],
            "collection_keys": [],
        })
    }

    fn create(&self, session: &str, body: &str) -> Result<Response, Unreachable> {
        if self.current().is_some() {
            return reply(
                422,
                json!({ "error": "an account key already exists; reset it first" }),
            );
        }
        let create: CreateIdentityKey = serde_json::from_str(body).unwrap();
        let version = self
            .keys
            .borrow()
            .iter()
            .map(|k| k.version)
            .max()
            .unwrap_or(0)
            + 1;
        let key = IdentityKey {
            id: format!("me-v{version}"),
            identity_id: "me".into(),
            version,
            encryption_public_key: create.key.encryption_public_key,
            signing_public_key: create.key.signing_public_key,
            recovery_public_key: create.key.recovery_public_key,
            self_signature: create.key.self_signature,
            rotation_signature: None,
            recovery_check: create.key.recovery_check,
            retired_at: None,
        };
        self.keys.borrow_mut().push(key.clone());
        let grant = IdentityGrant {
            session_id: Some(session.into()),
            ..create.grant
        };
        self.grants.borrow_mut().push((key.id.clone(), grant));
        self.recovery
            .borrow_mut()
            .push((key.id.clone(), create.recovery_grant));
        reply(201, json!(key))
    }

    fn answer(&self, request: &Request) -> Result<Response, Unreachable> {
        let session = format!("s-{}", request.token);
        let body = request.body.as_deref().unwrap_or("{}");
        let public_key = self.public_key(&session);
        match (&request.method, request.path.as_str()) {
            (Method::Get, "/extensions") => reply(200, json!([])),
            (Method::Get, "/collection_keys") => reply(
                200,
                json!({
                    "public_key": public_key,
                    "identity_key_id": self.current().map(|k| k.id),
                    "keys": [],
                    "holders": [],
                    "people": [],
                    "member_tokens": [],
                    "collections_to_rekey": [],
                }),
            ),
            (Method::Put, "/collection_keys/device") => {
                let sent: Value = serde_json::from_str(body).unwrap();
                let key = sent["public_key"].as_str().unwrap().to_string();
                self.devices
                    .borrow_mut()
                    .push((session.clone(), key.clone()));
                reply(
                    200,
                    json!({
                        "id": session,
                        "kind": "device",
                        "created_at": "2026-11-13T09:00:00Z",
                        "current": true,
                        "public_key": key,
                        "carries_keys": false,
                        "collection_keys": [],
                    }),
                )
            }
            (Method::Get, "/identity_key") => reply(200, self.index(&session)),
            (Method::Post, "/identity_key") => self.create(&session, body),
            (Method::Post, "/identity_key/grants") => {
                let key_id = self.current().map(|k| k.id).unwrap_or_default();
                let sent: GrantsRequest = serde_json::from_str(body).unwrap();
                for grant in &sent.grants {
                    self.grants
                        .borrow_mut()
                        .push((key_id.clone(), grant.clone()));
                }
                reply(201, json!(sent.grants))
            }
            _ => reply(404, json!({ "error": "Not found" })),
        }
    }
}

impl Transport for &KeyServer {
    async fn send(&self, request: Request) -> Result<Response, Unreachable> {
        self.answer(&request)
    }
}

// Devices -----------------------------------------------------------------

/// The system keychain of one device.
#[derive(Default)]
struct Keychain(RefCell<HashMap<String, Vec<u8>>>);

impl Secrets for Keychain {
    async fn read(&self, name: &str) -> Result<Option<Zeroizing<Vec<u8>>>, String> {
        Ok(self.0.borrow().get(name).cloned().map(Zeroizing::new))
    }

    async fn write(&self, name: &str, secret: &[u8]) -> Result<(), String> {
        self.0.borrow_mut().insert(name.into(), secret.to_vec());
        Ok(())
    }
}

struct Device {
    token: &'static str,
    disk: Disk,
    keys: TestKeys,
    clock: TestClock,
    keychain: Keychain,
    ring: AccountKeys,
}

type DeviceStore<'a> = Store<&'a Disk, &'a KeyServer, &'a TestKeys, &'a TestClock>;

impl Device {
    fn new(token: &'static str) -> Self {
        Device {
            token,
            disk: Disk::default(),
            keys: TestKeys::default(),
            clock: TestClock(std::cell::Cell::new(1_794_474_716_463)),
            keychain: Keychain::default(),
            ring: AccountKeys::default(),
        }
    }

    fn store<'a>(&'a self, server: &'a KeyServer) -> DeviceStore<'a> {
        let store = Store::new(&self.disk, server, &self.keys, &self.clock);
        store.sign_in(self.token);
        store.choose_workspace(ACCOUNT, None).unwrap();
        store
    }

    fn state(&self) -> KeyState {
        self.ring.status().expect("loaded").state
    }
}

#[test]
fn a_new_account_key_opens_on_another_device_only_with_its_recovery_code() {
    let server = KeyServer::default();
    let (laptop, desktop) = (Device::new("laptop"), Device::new("desktop"));
    let (at_laptop, at_desktop) = (laptop.store(&server), desktop.store(&server));

    block_on(laptop.ring.load(&at_laptop, &laptop.keychain, true)).unwrap();
    assert_eq!(laptop.state(), KeyState::None);
    let code = block_on(laptop.ring.set_up(&at_laptop, &laptop.keychain)).unwrap();
    assert_eq!(laptop.state(), KeyState::Approved);
    assert!(laptop.ring.status().unwrap().full);

    block_on(desktop.ring.load(&at_desktop, &desktop.keychain, true)).unwrap();
    assert_eq!(desktop.state(), KeyState::Unapproved);
    let other_code = crypto::recovery_code();
    assert!(
        block_on(
            desktop
                .ring
                .recover(&at_desktop, &desktop.keychain, &other_code)
        )
        .is_err()
    );
    assert_eq!(desktop.state(), KeyState::Unapproved);
    assert_eq!(
        server.grants.borrow().len(),
        1,
        "a wrong code grants nothing"
    );

    // Typed in lower case without the dashes, as people do.
    let typed = code.replace('-', "").to_lowercase();
    block_on(desktop.ring.recover(&at_desktop, &desktop.keychain, &typed)).unwrap();
    assert_eq!(desktop.state(), KeyState::Approved);
    assert!(desktop.ring.status().unwrap().full);
    assert_eq!(server.keys.borrow().len(), 1, "the same key, not a new one");
}

#[test]
fn an_approved_device_opens_the_key_once_the_pairing_codes_match() {
    let server = KeyServer::default();
    let (laptop, phone) = (Device::new("laptop"), Device::new("phone"));
    let (at_laptop, at_phone) = (laptop.store(&server), phone.store(&server));
    block_on(laptop.ring.set_up(&at_laptop, &laptop.keychain)).unwrap();

    block_on(phone.ring.load(&at_phone, &phone.keychain, true)).unwrap();
    assert_eq!(phone.state(), KeyState::Unapproved);
    let shown_on_phone = phone.ring.status().unwrap().pairing_code.unwrap();

    block_on(laptop.ring.load(&at_laptop, &laptop.keychain, false)).unwrap();
    let (_, shown_on_laptop) = laptop.ring.approval("s-phone").unwrap();
    assert_eq!(shown_on_laptop, shown_on_phone);
    block_on(
        laptop
            .ring
            .approve(&at_laptop, &laptop.keychain, "s-phone", false),
    )
    .unwrap();

    // Held but not trusted: the server alone could have made this grant.
    block_on(phone.ring.load(&at_phone, &phone.keychain, false)).unwrap();
    assert_eq!(phone.state(), KeyState::Confirm);
    assert_eq!(
        phone.ring.status().unwrap().pairing_code.unwrap(),
        shown_on_phone
    );

    block_on(phone.ring.trust_approval(&at_phone, &phone.keychain)).unwrap();
    assert_eq!(phone.state(), KeyState::Approved);
    assert!(
        !phone.ring.status().unwrap().full,
        "approved to read and write only"
    );

    // The trust outlives this run: a fresh start reads the stored pin.
    let restarted = AccountKeys::default();
    block_on(restarted.load(&at_phone, &phone.keychain, false)).unwrap();
    assert_eq!(restarted.status().unwrap().state, KeyState::Approved);
}

#[test]
fn a_key_the_server_swaps_in_is_not_trusted_without_a_new_approval() {
    let server = KeyServer::default();
    let laptop = Device::new("laptop");
    let at_laptop = laptop.store(&server);
    block_on(laptop.ring.set_up(&at_laptop, &laptop.keychain)).unwrap();
    let device_public_key = laptop.ring.status().unwrap().device_public_key;

    // A new root key, granted to the laptop's device key by someone else.
    let (encryption, signing) = (SecretKey::random(&mut OsRng), SecretKey::random(&mut OsRng));
    let recovery = crypto::public_key_of(&SecretKey::random(&mut OsRng));
    let mut swapped = new_key("me", 2, &encryption, &signing, recovery);
    swapped.id = "me-v2".into();
    swapped.recovery_check = Some("check".into());
    let grant = aquamarine_core::keys::identity_grant(
        &swapped,
        &encryption,
        Some(&signing),
        &signing,
        &device_public_key,
        Some("s-laptop"),
    )
    .unwrap();
    server.keys.borrow_mut()[0].retired_at = Some("2026-11-13T10:00:00Z".into());
    server.keys.borrow_mut().push(swapped);
    server.grants.borrow_mut().push(("me-v2".into(), grant));

    block_on(laptop.ring.load(&at_laptop, &laptop.keychain, false)).unwrap();
    assert_eq!(laptop.state(), KeyState::Reset);
    assert!(!laptop.ring.status().unwrap().full);
}

// Trust rules ---------------------------------------------------------------

struct Person {
    encryption: SecretKey,
    signing: SecretKey,
}

impl Person {
    fn new() -> Self {
        Person {
            encryption: SecretKey::random(&mut OsRng),
            signing: SecretKey::random(&mut OsRng),
        }
    }

    /// Version `version` of `identity_id`'s key: a rotation `previous`
    /// signed, or a new root.
    fn key(&self, identity_id: &str, version: u32, previous: Option<&Person>) -> IdentityKey {
        let recovery = crypto::public_key_of(&SecretKey::random(&mut OsRng));
        let mut key = new_key(
            identity_id,
            version,
            &self.encryption,
            &self.signing,
            recovery,
        );
        key.id = format!("{identity_id}-v{version}");
        match previous {
            Some(p) => {
                key.rotation_signature = Some(crypto::sign(&p.signing, &messages::rotation(&key)))
            }
            None => key.recovery_check = Some("check".into()),
        }
        key
    }
}

fn versions(keys: &[&IdentityKey]) -> Vec<u32> {
    keys.iter().map(|k| k.version).collect()
}

fn index(keys: Vec<IdentityKey>, members: Vec<Member>) -> IdentityIndex {
    IdentityIndex {
        identity_id: "me".into(),
        keys,
        grant: None,
        recovery_grant: None,
        devices: vec![],
        members,
        collection_keys: vec![],
    }
}

#[test]
fn follows_signed_rotations_and_stops_at_anything_else() {
    let (a, b, c, d) = (Person::new(), Person::new(), Person::new(), Person::new());
    let v1 = a.key("me", 1, None);
    let v2 = b.key("me", 2, Some(&a));
    let keys = vec![v1.clone(), v2.clone(), c.key("me", 3, Some(&b))];
    assert_eq!(versions(&trust::chain(&keys, &v1)), vec![1, 2, 3]);

    let forged = vec![v1.clone(), v2.clone(), c.key("me", 3, Some(&d))];
    assert_eq!(
        versions(&trust::chain(&forged, &v1)),
        vec![1, 2],
        "signed by a key the chain never held"
    );

    let reset = vec![v1.clone(), v2.clone(), c.key("me", 3, None)];
    assert_eq!(
        versions(&trust::chain(&reset, &v1)),
        vec![1, 2],
        "a new root needs a new approval"
    );

    let mut tampered = v2.clone();
    tampered.encryption_public_key = crypto::public_key_of(&d.encryption);
    assert_eq!(
        versions(&trust::chain(&[v1.clone(), tampered], &v1)),
        vec![1]
    );

    let pin = trust::Pin::of(&v1);
    assert_eq!(
        versions(&trust::own(&index(keys.clone(), vec![]), &pin)),
        vec![1, 2, 3]
    );
    let mut swapped = keys;
    swapped[0] = d.key("me", 1, None);
    assert!(
        trust::own(&index(swapped, vec![]), &pin).is_empty(),
        "a pin trusts only the key it names"
    );
}

fn signature(signer: &Person, signer_key: &IdentityKey, subject: &IdentityKey) -> KeySignature {
    KeySignature {
        id: None,
        signer_id: signer_key.id.clone(),
        subject_id: subject.id.clone(),
        signature: crypto::sign(&signer.signing, &messages::verification(subject)),
    }
}

#[test]
fn trusts_members_a_trusted_key_signed_and_their_rotations() {
    let (me, them, them2, stranger) = (Person::new(), Person::new(), Person::new(), Person::new());
    let mine = me.key("me", 1, None);
    let theirs = them.key("them", 1, None);
    let rotated = them2.key("them", 2, Some(&them));
    let trusted = |signatures: Vec<KeySignature>| {
        let member = Member {
            identity_id: "them".into(),
            name: None,
            email_address: None,
            keys: vec![theirs.clone(), rotated.clone()],
            signatures,
        };
        let index = index(vec![mine.clone()], vec![member]);
        versions(&trust::members(&index, &[&mine]))
    };
    assert_eq!(trusted(vec![signature(&me, &mine, &theirs)]), vec![1, 2]);
    assert!(trusted(vec![]).is_empty());
    let strangers = stranger.key("stranger", 1, None);
    let forged = KeySignature {
        signer_id: mine.id.clone(),
        ..signature(&stranger, &strangers, &theirs)
    };
    assert!(trusted(vec![forged]).is_empty());
}

#[test]
fn accepts_only_collection_grants_a_trusted_key_signed() {
    let (me, them) = (Person::new(), Person::new());
    let mine = me.key("me", 1, None);
    let theirs = them.key("them", 1, None);
    let secret = crypto::random::<32>();
    let grant = CollectionGrant {
        signer_id: Some(theirs.id.clone()),
        ..signed_grant(
            secret.as_ref(),
            &mine,
            &them.signing,
            "a-1",
            "recipes",
            "recipes",
            1,
        )
        .unwrap()
    };
    let holder = &mine.encryption_public_key;
    assert!(trust::grant_signed(
        &grant,
        "a-1",
        holder,
        &[&mine, &theirs]
    ));
    assert!(
        !trust::grant_signed(&grant, "a-1", holder, &[&mine]),
        "signer not trusted"
    );
    assert!(
        !trust::grant_signed(&grant, "a-2", holder, &[&mine, &theirs]),
        "moved to another workspace"
    );
    let rewrapped = signed_grant(
        secret.as_ref(),
        &mine,
        &them.signing,
        "a-1",
        "recipes",
        "recipes",
        1,
    )
    .unwrap();
    let swapped = CollectionGrant {
        wrapped_key: rewrapped.wrapped_key,
        ..grant.clone()
    };
    assert!(
        !trust::grant_signed(&swapped, "a-1", holder, &[&mine, &theirs]),
        "wrapped key replaced"
    );
}
