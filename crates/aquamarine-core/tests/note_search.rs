//! The made-up questions of `fixtures/note_search.json` against its made-up
//! notes. The ones marked `meaning` share no word with their note, so only a
//! search by meaning could answer them.
#![cfg(feature = "dates")]
use aquamarine_core::note_search::{Query, Scan, Weights, passage};
use aquamarine_core::note_write::section;
use serde_json::{Value, json};

const FIXTURE: &str = include_str!("fixtures/note_search.json");

struct Note {
    key: String,
    title: String,
    body: String,
    daily: bool,
}

fn notes(fixture: &Value) -> Vec<Note> {
    let filler = fixture["filler"].as_array().unwrap();
    let mut notes: Vec<Note> = fixture["notes"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
        .map(|(n, note)| {
            let after = note["after"].as_u64().unwrap_or(0) as usize;
            let mut body: String = (n..n + after)
                .map(|line| format!("{}\n", filler[line % filler.len()].as_str().unwrap()))
                .collect();
            body.push_str(note["body"].as_str().unwrap());
            Note {
                key: note["key"].as_str().unwrap().into(),
                title: note["title"].as_str().unwrap().into(),
                body,
                daily: note["kind"].as_str().is_none_or(|kind| kind == "page"),
            }
        })
        .collect();
    // Newest first, as a search reads them.
    notes.reverse();
    notes
}

fn ranked<'a>(query: &Query, notes: &'a [Note]) -> (Vec<&'a Note>, Weights) {
    let mut scan = Scan::new(query);
    for note in notes {
        scan.add(note, &note.title, &note.body, note.daily);
    }
    scan.ranked()
}

#[test]
fn the_right_note_is_among_the_first_five() {
    let fixture: Value = serde_json::from_str(FIXTURE).unwrap();
    let notes = notes(&fixture);
    let (mut asked, mut first, mut missed) = (0, 0, Vec::new());
    for question in fixture["questions"].as_array().unwrap() {
        let expected = question["notes"].as_array().unwrap();
        if question["meaning"] == json!(true) || expected.is_empty() {
            continue;
        }
        let ask = question["ask"].as_str().unwrap();
        let (found, _) = ranked(&Query::new(ask, None), &notes);
        let at = found.iter().position(|n| expected.contains(&json!(n.key)));
        asked += 1;
        first += usize::from(at == Some(0));
        if at.is_none_or(|at| at >= 5) {
            missed.push(ask);
        }
    }
    assert!(missed.is_empty(), "{missed:?}");
    assert!(first * 10 >= asked * 9, "{first} of {asked} came first");
}

#[test]
fn every_heading_given_reads_the_section_with_its_passage() {
    let fixture: Value = serde_json::from_str(FIXTURE).unwrap();
    let notes = notes(&fixture);
    let mut read = 0;
    for question in fixture["questions"].as_array().unwrap() {
        let query = Query::new(question["ask"].as_str().unwrap(), None);
        let (found, weights) = ranked(&query, &notes);
        for note in found {
            let Some(passage) = passage(&query, &weights, &note.body, 400) else {
                continue;
            };
            assert!(passage.text.chars().count() <= 400);
            if let Some(heading) = passage.heading {
                let section = section(&note.body, &heading).unwrap();
                for line in passage.text.lines() {
                    assert!(section.contains(line), "{heading}: {line}");
                }
                read += 1;
            }
        }
    }
    assert!(read > 0);
}
