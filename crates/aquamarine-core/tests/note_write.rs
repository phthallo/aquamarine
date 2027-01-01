//! The note write helpers against the client's. `note_write/client.json`
//! was written from `note_write/cases.json` by `make_client_fixtures.mjs`
//! running the client's own functions; regenerate it when either changes.
#![cfg(feature = "dates")]

use aquamarine_core::note_write::{derived_fields, journal, render_template, with_section};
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

#[test]
fn journal_entries_match_the_client() {
    let written = pairs("journal").into_iter().map(|pair| (pair, false));
    let by_stamp = pairs("journal_by_stamp")
        .into_iter()
        .map(|pair| (pair, true));
    for ((case, client), by_stamp) in written.chain(by_stamp) {
        let at: Vec<u32> = case["at"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| u32::try_from(n.as_u64().unwrap()).unwrap())
            .collect();
        let clock = journal::Clock {
            hour: at[0],
            minute: at[1],
            second: at[2],
        };
        let body = s(&case, "body");
        let entry = journal::entry(clock, s(&case, "text"), body, case["author"].as_str());
        let got = if by_stamp {
            journal::with_entry_by_stamp(body, &entry, s(&case, "day"))
        } else {
            journal::with_entry(body, &entry)
        };
        assert_eq!(json!(got), client["out"], "{}", case["name"]);
    }
    for (case, client) in pairs("without_journal") {
        let got = journal::without_entry(s(&case, "body"), s(&case, "entry"));
        assert_eq!(json!(got), client["out"], "{}", case["name"]);
    }
}

/// `note_write/log_cases.json`, which the client's wasm build is checked
/// against too.
#[cfg(any(feature = "agent", feature = "dates"))]
mod log {
    use aquamarine_core::note_write::log::{Context, append, tidy, upsert};
    use chrono::NaiveDate;
    use serde_json::{Value, json};

    fn cases(group: &str) -> Vec<Value> {
        let all: Value = serde_json::from_str(include_str!("note_write/log_cases.json")).unwrap();
        all[group].as_array().unwrap().clone()
    }

    fn s<'a>(case: &'a Value, key: &str) -> &'a str {
        case[key].as_str().unwrap_or_default()
    }

    fn context(case: &Value) -> Context<'_> {
        Context {
            today: NaiveDate::from_ymd_opt(2026, 12, 17).unwrap(),
            month_first: Some(case["month_first"].as_bool().unwrap_or(false)),
            title: s(case, "title"),
        }
    }

    #[test]
    fn entries_are_added_once() {
        for case in cases("upsert") {
            let entries: Vec<String> = case["entries"]
                .as_array()
                .unwrap()
                .iter()
                .map(|e| e.as_str().unwrap().to_string())
                .collect();
            let got = upsert(
                s(&case, "body"),
                s(&case, "section"),
                &entries,
                &context(&case),
            );
            assert_eq!(got.body, s(&case, "out"), "{}", case["name"]);
            assert_eq!(json!(got.results), case["results"], "{}", case["name"]);
            assert_eq!(
                got.repeated_section,
                case["repeated_section"].as_bool().unwrap_or(false),
                "{}",
                case["name"]
            );
        }
    }

    /// Agents may upsert into a note they have not read because of this.
    #[test]
    fn an_upsert_never_changes_moves_or_removes_a_line_of_the_note() {
        let cases = cases("upsert");
        for note in &cases {
            let body = s(note, "body");
            for sent in &cases {
                let entries: Vec<String> = sent["entries"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|e| e.as_str().unwrap().to_string())
                    .collect();
                let got = upsert(body, s(sent, "section"), &entries, &context(note)).body;
                let mut after = got.lines();
                for line in body.lines().filter(|l| !l.trim().is_empty()) {
                    assert!(
                        after.any(|l| l == line),
                        "{line:?} of {} after the entries of {}",
                        note["name"],
                        sent["name"]
                    );
                }
            }
        }
    }

    #[test]
    fn an_append_under_a_known_heading_adds_only_what_is_missing() {
        for case in cases("append") {
            let got = append(s(&case, "body"), s(&case, "text"), &context(&case));
            assert_eq!(got.body, s(&case, "out"), "{}", case["name"]);
            assert_eq!(json!(got.results), case["results"], "{}", case["name"]);
        }
    }

    #[test]
    fn repeated_sections_are_merged_without_rewording_lines() {
        for case in cases("tidy") {
            let got = tidy(s(&case, "body"), &context(&case));
            assert_eq!(got.body, s(&case, "out"), "{}", case["name"]);
            assert_eq!(json!(got.merged), case["merged"], "{}", case["name"]);
            assert_eq!(json!(got.kept_both), case["kept_both"], "{}", case["name"]);
            assert_eq!(json!(got.left), case["left"], "{}", case["name"]);
        }
    }
}
