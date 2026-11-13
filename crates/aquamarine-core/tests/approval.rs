// Approving a device: what reaches `POST /identity_key/grants` for each kind
// of approval, and the approvals refused before anything is sent.
mod common;

use std::cell::RefCell;

use aquamarine_core::api::keys::{Device, GrantsRequest};
use aquamarine_core::approval::{Access, WholeKey};
use aquamarine_core::keys::{new_key, open_identity_grant};
use aquamarine_core::store::{Method, Request, Response, Store, Transport, Unreachable};
use aquamarine_core::{crypto, messages};
use p256::SecretKey;
use rand_core::OsRng;

use common::{ACCOUNT, Disk, TestClock, TestKeys, block_on};

/// Answers every request with its own body, and keeps what was sent.
#[derive(Default)]
struct Echo(RefCell<Vec<Request>>);

impl Transport for &Echo {
    async fn send(&self, request: Request) -> Result<Response, Unreachable> {
        self.0.borrow_mut().push(request.clone());
        let sent: GrantsRequest = serde_json::from_str(request.body.as_deref().unwrap()).unwrap();
        Ok(Response {
            status: 201,
            body: serde_json::to_string(&sent.grants).unwrap(),
        })
    }
}

fn whole_key() -> WholeKey {
    let encryption = SecretKey::random(&mut OsRng);
    let signing = SecretKey::random(&mut OsRng);
    let recovery = crypto::public_key_of(&SecretKey::random(&mut OsRng));
    let mut key = new_key("me", 1, &encryption, &signing, recovery);
    key.id = "key-1".into();
    WholeKey {
        key,
        encryption,
        signing,
    }
}

fn device(kind: &str, public_key: &str) -> Device {
    Device {
        id: format!("{kind}-session"),
        kind: kind.into(),
        name: Some("Laptop".into()),
        user_agent: None,
        public_key: public_key.into(),
        created_at: "2026-11-12T09:11:53.652Z".into(),
        last_used_at: None,
        current: false,
        approved: false,
        signing: false,
        certificate: None,
    }
}

#[test]
fn an_approval_sends_a_grant_the_device_opens_with_the_access_its_certificate_names() {
    let whole = whole_key();
    let (disk, keys, clock, echo) = (
        Disk::default(),
        TestKeys::default(),
        TestClock(Default::default()),
        Echo::default(),
    );
    let store = Store::new(&disk, &echo, &keys, &clock);
    store.sign_in("token");
    store.choose_workspace(ACCOUNT, None).unwrap();

    for (kind, access, full) in [
        ("device", Access::Full, true),
        ("browser", Access::ReadWrite, false),
    ] {
        let secret = SecretKey::random(&mut OsRng);
        let public = crypto::public_key_of(&secret);
        let target = device(kind, &public);
        let answered = block_on(store.approve_device(&whole, &target, access)).unwrap();
        let sent = echo.0.borrow().last().cloned().unwrap();
        assert_eq!(
            (sent.method, sent.path.as_str()),
            (Method::Post, "/identity_key/grants")
        );
        let grant = &answered[0];
        assert_eq!(grant.session_id.as_deref(), Some(target.id.as_str()));
        let message = messages::device("me", 1, &target.id, &public, full);
        assert!(crypto::verify(
            &whole.key.signing_public_key,
            grant.certificate.as_deref().unwrap(),
            &message
        ));
        let (_, signing) = open_identity_grant(grant, &secret, &whole.key).unwrap();
        assert_eq!(signing.is_some(), full, "{kind} got the wrong halves");
    }
}

#[test]
fn the_whole_key_for_a_browser_and_approving_this_device_are_refused_unsent() {
    let whole = whole_key();
    let (disk, keys, clock, echo) = (
        Disk::default(),
        TestKeys::default(),
        TestClock(Default::default()),
        Echo::default(),
    );
    let store = Store::new(&disk, &echo, &keys, &clock);
    store.sign_in("token");
    store.choose_workspace(ACCOUNT, None).unwrap();
    let public = crypto::public_key_of(&SecretKey::random(&mut OsRng));

    let browser = device("browser", &public);
    assert!(block_on(store.approve_device(&whole, &browser, Access::Full)).is_err());
    let mut this_one = device("device", &public);
    this_one.current = true;
    assert!(block_on(store.approve_device(&whole, &this_one, Access::ReadWrite)).is_err());
    let not_a_key = device("device", "not-a-key");
    assert!(block_on(store.approve_device(&whole, &not_a_key, Access::Full)).is_err());
    assert!(echo.0.borrow().is_empty());
}
