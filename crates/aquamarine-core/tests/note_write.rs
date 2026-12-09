//! The note write helpers against the client's. `note_write/client.json`
//! was written from `note_write/cases.json` by `make_client_fixtures.mjs`
//! running the client's own functions; regenerate it when either changes.

use aquamarine_core::note_write::{appended, derived_fields, render_template, with_section};
use serde_json::{Value, json};

fn pairs(group: &str) -> Vec<(Value, Value)> {
    let cases: Value = serde_json::from_str(include_str!("note_write/cases.json")).unwrap();
    let client: Value = serde_json::from_str(include_str!("note_write/client.json")).unwrap();
    let (cases, client) = (
        cases[group].as_array().unwrap(),
        client[group].as_array().unwrap(),
    );
    assert_eq!(
        cases.len(),
        client.len(),
        "{group}: client.json is out of date"
    );
    cases
        .iter()
        .zip(client)
        .map(|(c, out)| {
            assert_eq!(
                c["name"], out["name"],
                "{group}: client.json is out of date"
            );
            (c.clone(), out.clone())
        })
        .collect()
}

fn s<'a>(case: &'a Value, key: &str) -> &'a str {
    case[key].as_str().unwrap()
}

#[test]
fn section_edits_match_the_client() {
    for (case, client) in pairs("with_section") {
        let got = with_section(s(&case, "body"), s(&case, "heading"), s(&case, "text")).ok();
        assert_eq!(json!(got), client["out"], "{}", case["name"]);
    }
}

#[test]
fn appends_match_the_client() {
    for (case, client) in pairs("appended") {
        let got = appended(s(&case, "body"), s(&case, "text"));
        assert_eq!(json!(got), client["out"], "{}", case["name"]);
    }
}

#[test]
fn derived_fields_match_the_client() {
    for (case, client) in pairs("derived") {
        let got = derived_fields(s(&case, "body"));
        let got = json!({ "category": got.category, "date": got.date, "tags": got.tags });
        let want = json!({ "category": client["category"], "date": client["date"], "tags": client["tags"] });
        assert_eq!(got, want, "{}", case["name"]);
    }
}

#[test]
fn templates_match_the_client() {
    for (case, client) in pairs("template") {
        let got = render_template(s(&case, "body"), s(&case, "title"), s(&case, "date"));
        assert_eq!(json!(got), client["out"], "{}", case["name"]);
    }
}
