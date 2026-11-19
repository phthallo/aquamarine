use aquamarine_core::Error;
use aquamarine_core::crypto;
use aquamarine_core::sealed::{CollectionKey, EventText, PageText, SealedEvent, SealedPage};
use serde_json::Value;

// Made by tests/make_sealed_records.ts with the web client's crypto.
const WEB: &str = include_str!("sealed_records.json");

fn row<T: serde::de::DeserializeOwned>(value: &Value) -> T {
    serde_json::from_value(value.clone()).unwrap()
}

#[test]
fn opens_pages_and_events_sealed_by_the_web_client() {
    let v: Value = serde_json::from_str(WEB).unwrap();
    let account_id = v["account_id"].as_str().unwrap();
    let bytes = |name: &str| crypto::decode(v[name].as_str().unwrap()).unwrap();
    let pages = CollectionKey::<PageText>::new(account_id, 3, &bytes("pages_key")).unwrap();
    let events =
        CollectionKey::<EventText>::new(account_id, 1, &bytes("calendar_events_key")).unwrap();

    let page: SealedPage = row(&v["page"]);
    let text = page.open(&pages, "p1").unwrap();
    assert_eq!(text.title.as_deref(), Some("Café <notes> \"q\""));
    assert_eq!(text.body, "# Hi\n\n[[Other]] 🦋");

    let untitled: SealedPage = row(&v["untitled_page"]);
    let text = untitled.open(&pages, "p2").unwrap();
    assert_eq!(text.title, None);
    assert_eq!(text.body, "sealed before titles were");

    let event: SealedEvent = row(&v["event"]);
    let text = event.open(&events, "e1").unwrap();
    assert_eq!(text.title, "Lunch");
    assert_eq!(text.location, "Main St");
    assert_eq!(text.meeting_url, "");
    // Sealed before events had descriptions.
    assert_eq!(text.description, "");
    assert_eq!(
        text.record_refs,
        Some(vec!["people/abc".to_string(), "recipes/r1".to_string()])
    );
}

#[test]
fn sealed_text_survives_the_wire_and_opens_unchanged() {
    let bytes = crypto::random::<{ crypto::KEY_BYTES }>();
    let key = CollectionKey::<PageText>::new("a1", 2, bytes.as_ref()).unwrap();
    let events = CollectionKey::<EventText>::new("a1", 2, bytes.as_ref()).unwrap();

    let page = PageText {
        title: Some("Plan".into()),
        body: "line, with \"quotes\"\n".into(),
    };
    let sealed = SealedPage::seal(&key, "p1", &page).unwrap();
    let wire = serde_json::to_value(&sealed).unwrap();
    let names: Vec<&str> = wire
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(names, ["ciphertext", "key_version"]);
    assert_eq!(wire["key_version"], 2);
    assert!(crypto::well_formed(wire["ciphertext"].as_str().unwrap()));
    let received: SealedPage = serde_json::from_value(wire).unwrap();
    assert!(received.open(&key, "p1").unwrap() == page);

    for refs in [
        vec![],
        vec!["people/abc".to_string(), "recipes/r1".to_string()],
    ] {
        let event = EventText {
            title: "Call".into(),
            location: "".into(),
            meeting_url: "https://meet.example/x".into(),
            description: "Bring the **lease**".into(),
            record_refs: Some(refs),
        };
        let sealed = SealedEvent::seal(&events, "e1", &event).unwrap();
        assert!(sealed.open(&events, "e1").unwrap() == event);
    }
}

#[test]
fn a_sealed_page_opens_only_as_the_record_it_was_sealed_for() {
    let bytes = crypto::random::<{ crypto::KEY_BYTES }>();
    let key = CollectionKey::<PageText>::new("a1", 2, bytes.as_ref()).unwrap();
    let page = PageText {
        title: Some("Plan".into()),
        body: "private".into(),
    };
    let sealed = SealedPage::seal(&key, "p1", &page).unwrap();
    assert!(sealed.open(&key, "p1").is_ok());

    assert_eq!(sealed.open(&key, "p2").err(), Some(Error::Decrypt));

    let other_account = CollectionKey::<PageText>::new("a2", 2, bytes.as_ref()).unwrap();
    assert_eq!(
        sealed.open(&other_account, "p1").err(),
        Some(Error::Decrypt)
    );

    let other_version = CollectionKey::<PageText>::new("a1", 3, bytes.as_ref()).unwrap();
    assert_eq!(
        sealed.open(&other_version, "p1").err(),
        Some(Error::Decrypt)
    );

    let as_event: SealedEvent =
        serde_json::from_value(serde_json::to_value(&sealed).unwrap()).unwrap();
    let events = CollectionKey::<EventText>::new("a1", 2, bytes.as_ref()).unwrap();
    assert_eq!(as_event.open(&events, "p1").err(), Some(Error::Decrypt));
}

#[test]
fn plain_text_in_the_ciphertext_field_is_refused_on_read() {
    let wire = serde_json::json!({ "ciphertext": "my private note", "key_version": 1 });
    assert!(serde_json::from_value::<SealedPage>(wire).is_err());
}
