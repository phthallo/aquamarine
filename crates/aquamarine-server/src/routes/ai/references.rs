//! Note suggestions that name something the user already has, or the same
//! thing twice: the records the app sends as candidates, the decision over
//! them, and the groups of suggestions about one thing.
use std::collections::HashSet;

use chrono::NaiveDate;
use serde_json::{Value, json};

use crate::ApiError;
use crate::params::{self, Params};

pub(super) const MAX_CANDIDATES: usize = 20;
const MAX_ID: usize = 100;
const MAX_TITLE: usize = 200;
const MAX_DATE: usize = 40;
const MAX_COLLECTION: usize = 60;
/// A candidate kind for an entry in one of the user's collections, such as
/// a recipe; its `collection` names which.
pub(super) const RECORD: &str = "record";
/// The choice that means "not any of the candidates".
pub(super) const NEW: &str = "new";
/// A suggestion is that record when its candidate scores at least this.
const SAME_AS_AT: f64 = 0.5;

/// A record the app already has, as it sent it.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Candidate {
    pub(super) id: String,
    pub(super) kind: &'static str,
    pub(super) title: String,
    pub(super) start: Option<String>,
    pub(super) end: Option<String>,
    pub(super) due: Option<String>,
    pub(super) collection: Option<String>,
}

impl Candidate {
    pub(super) fn json(&self) -> Value {
        let mut out = json!({ "id": self.id, "kind": self.kind, "title": self.title });
        for (key, value) in [
            ("start", &self.start),
            ("end", &self.end),
            ("due", &self.due),
            ("collection", &self.collection),
        ] {
            if let Some(value) = value {
                out[key] = json!(value);
            }
        }
        out
    }

    /// Whether a suggestion of `kind` can be this record: the same kind, or
    /// a link to an existing note or collection entry.
    pub(super) fn fits(&self, kind: &str) -> bool {
        self.kind == kind || (kind == "link" && (self.kind == "note" || self.kind == RECORD))
    }
}

/// `candidates`: at most 20, each with a unique id, a kind and a title; a
/// `record` also names its collection.
pub(super) fn candidates(
    params: &Params,
    kinds: &[&'static str],
) -> Result<Vec<Candidate>, ApiError> {
    let sent = match params.get("candidates") {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(sent)) => sent,
        Some(_) => return Err(params::invalid(&["Candidates must be a list".into()])),
    };
    if sent.len() > MAX_CANDIDATES {
        return Err(params::invalid(&[format!(
            "Candidates are too many (maximum is {MAX_CANDIDATES})"
        )]));
    }
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(sent.len());
    for c in sent {
        let text = |key: &str| c.get(key).map(params::to_s).unwrap_or_default();
        let id = params::strip(&text("id")).to_string();
        if id.is_empty() {
            return Err(params::invalid(&["Candidate id can't be blank".into()]));
        }
        if id.chars().count() > MAX_ID || !seen.insert(id.clone()) {
            return Err(params::invalid(&["Candidate id is invalid".into()]));
        }
        let Some(&kind) = kinds.iter().find(|k| **k == text("kind")) else {
            return Err(params::invalid(&[
                "Candidate kind is not included in the list".into(),
            ]));
        };
        let title = params::strip(&text("title")).to_string();
        if title.is_empty() {
            return Err(params::invalid(&["Candidate title can't be blank".into()]));
        }
        if title.chars().count() > MAX_TITLE {
            return Err(params::invalid(&[format!(
                "Candidate title is too long (maximum is {MAX_TITLE} characters)"
            )]));
        }
        let date = |key: &str| -> Result<Option<String>, ApiError> {
            let value = params::strip(&text(key)).to_string();
            if value.chars().count() > MAX_DATE {
                return Err(params::invalid(&[format!("Candidate {key} is invalid")]));
            }
            Ok((!value.is_empty()).then_some(value))
        };
        let (start, end, due) = (date("start")?, date("end")?, date("due")?);
        let collection = params::strip(&text("collection")).to_string();
        if collection.chars().count() > MAX_COLLECTION {
            return Err(params::invalid(&[format!(
                "Candidate collection is too long (maximum is {MAX_COLLECTION} characters)"
            )]));
        }
        if kind == RECORD && collection.is_empty() {
            return Err(params::invalid(&[
                "Candidate collection can't be blank".into()
            ]));
        }
        out.push(Candidate {
            id,
            kind,
            title,
            start,
            end,
            due,
            collection: (!collection.is_empty()).then_some(collection),
        });
    }
    Ok(out)
}

/// One suggestion to decide on: what the model proposed and where.
pub(super) struct Reference<'a> {
    pub(super) kind: &'static str,
    pub(super) title: Option<&'a str>,
    pub(super) quote: &'a str,
    pub(super) paragraph: &'a str,
    /// The candidates its kind fits; never empty.
    pub(super) choices: Vec<&'a Candidate>,
}

/// Whether a suggestion is one of a fixed list of records: for each
/// reference, a probability per choice, each choice a candidate id or
/// [`NEW`]. Free of any provider's shape, like the paragraph classifier.
pub(super) trait ReferenceResolver {
    fn resolve(&self, references: &[Reference]) -> Result<Vec<Vec<(String, f64)>>, String>;
}

/// The default: what the user's model answered in the same request that
/// proposed the records, so it costs no call of its own.
pub(super) struct ProposedReferences {
    /// Per reference, the id the model named (or "new") and its probability.
    pub(super) answers: Vec<(String, f64)>,
}

impl ReferenceResolver for ProposedReferences {
    fn resolve(&self, references: &[Reference]) -> Result<Vec<Vec<(String, f64)>>, String> {
        Ok(references
            .iter()
            .zip(&self.answers)
            .map(|(_, (id, p))| {
                if id == NEW {
                    vec![(NEW.to_string(), 1.0)]
                } else {
                    vec![(id.clone(), *p), (NEW.to_string(), 1.0 - p)]
                }
            })
            .collect())
    }
}

/// The record a reference is, from its probabilities: the likeliest
/// candidate it fits, when that scores at least 0.5. An id that is not one
/// of its choices is dropped.
pub(super) fn pick(
    reference: &Reference,
    probabilities: &[(String, f64)],
) -> Option<(String, f64)> {
    probabilities
        .iter()
        .filter(|(id, p)| {
            id != NEW && p.is_finite() && reference.choices.iter().any(|c| &c.id == id)
        })
        .map(|(id, p)| (id.clone(), p.clamp(0.0, 1.0)))
        .max_by(|a, b| a.1.total_cmp(&b.1))
        .filter(|(_, p)| *p >= SAME_AS_AT)
}

/// What grouping reads of one suggestion.
pub(super) struct Grouped<'a> {
    pub(super) kind: &'a str,
    /// Its title, or a person's name.
    pub(super) words: &'a str,
    pub(super) day: Option<NaiveDate>,
    pub(super) same_as: Option<&'a str>,
}

/// Words too common to tie two titles together.
const COMMON: [&str; 16] = [
    "the",
    "and",
    "for",
    "with",
    "about",
    "from",
    "this",
    "that",
    "last",
    "next",
    "week",
    "today",
    "tomorrow",
    "yesterday",
    "our",
    "my",
];

fn words(text: &str) -> HashSet<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() >= 3 && !COMMON.contains(w))
        .map(str::to_string)
        .collect()
}

/// Whether two suggestions are about the same thing: the same existing
/// record, or the same kind with no two different days and more than half
/// of the shorter title's words in common.
fn same(a: &Grouped, b: &Grouped, a_words: &HashSet<String>, b_words: &HashSet<String>) -> bool {
    if let (Some(x), Some(y)) = (a.same_as, b.same_as) {
        return x == y;
    }
    if a.kind != b.kind {
        return false;
    }
    if let (Some(x), Some(y)) = (a.day, b.day)
        && x != y
    {
        return false;
    }
    let shared = a_words.intersection(b_words).count();
    let shorter = a_words.len().min(b_words.len());
    shared > 0 && shared * 2 > shorter
}

/// A group name per suggestion, shared by those about the same thing:
/// "g1", "g2" and so on in order of first appearance. A suggestion about
/// nothing else has none.
pub(super) fn groups(items: &[Grouped]) -> Vec<Option<String>> {
    let sets: Vec<HashSet<String>> = items.iter().map(|i| words(i.words)).collect();
    let mut root: Vec<usize> = (0..items.len()).collect();
    fn find(root: &mut [usize], mut i: usize) -> usize {
        while root[i] != i {
            root[i] = root[root[i]];
            i = root[i];
        }
        i
    }
    for a in 0..items.len() {
        for b in a + 1..items.len() {
            if same(&items[a], &items[b], &sets[a], &sets[b]) {
                let (x, y) = (find(&mut root, a), find(&mut root, b));
                root[y.max(x)] = y.min(x);
            }
        }
    }
    let tops: Vec<usize> = (0..items.len()).map(|i| find(&mut root, i)).collect();
    let mut names: Vec<(usize, String)> = Vec::new();
    tops.iter()
        .map(|&top| {
            if tops.iter().filter(|&&t| t == top).count() < 2 {
                return None;
            }
            if let Some((_, name)) = names.iter().find(|(t, _)| *t == top) {
                return Some(name.clone());
            }
            let name = format!("g{}", names.len() + 1);
            names.push((top, name.clone()));
            Some(name)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item<'a>(
        kind: &'a str,
        words: &'a str,
        day: Option<u32>,
        same_as: Option<&'a str>,
    ) -> Grouped<'a> {
        Grouped {
            kind,
            words,
            day: day.map(|d| NaiveDate::from_ymd_opt(2026, 11, d).unwrap()),
            same_as,
        }
    }

    #[test]
    fn suggestions_about_one_thing_share_a_group() {
        let items = [
            item("event", "Meeting", Some(10), None),
            item("task", "Call Sam", None, None),
            item("event", "Budget meeting with Ana", Some(10), None),
            item("task", "Call Ana", None, None),
            item("event", "Budget meeting", Some(12), None),
            item("note", "Lease", None, Some("n1")),
            item("link", "The flat", None, Some("n1")),
        ];
        // The meeting on the 12th is another day. Two calls to different
        // people stay apart.
        assert_eq!(
            groups(&items),
            [
                Some("g1"),
                None,
                Some("g1"),
                None,
                None,
                Some("g2"),
                Some("g2")
            ]
            .map(|g| g.map(str::to_string))
        );
    }

    #[test]
    fn a_reference_is_only_a_candidate_its_kind_fits() {
        let event = Candidate {
            id: "e1".into(),
            kind: "event",
            title: "Standup".into(),
            start: None,
            end: None,
            due: None,
            collection: None,
        };
        let reference = Reference {
            kind: "event",
            title: Some("Standup"),
            quote: "standup",
            paragraph: "standup at 9",
            choices: vec![&event],
        };
        let p = |list: &[(&str, f64)]| -> Vec<(String, f64)> {
            list.iter().map(|(id, p)| (id.to_string(), *p)).collect()
        };
        assert_eq!(
            pick(&reference, &p(&[("e1", 0.8), (NEW, 0.2)])),
            Some(("e1".into(), 0.8))
        );
        assert_eq!(pick(&reference, &p(&[("e1", 0.4), (NEW, 0.6)])), None);
        assert_eq!(pick(&reference, &p(&[("x9", 0.9)])), None);
    }

    #[test]
    fn a_collection_entry_is_only_a_link() {
        let recipe = Candidate {
            id: "recipes/r1".into(),
            kind: RECORD,
            title: "Hot wings".into(),
            start: None,
            end: None,
            due: None,
            collection: Some("Recipes".into()),
        };
        let fits: Vec<&str> = ["task", "event", "note", "person", "link"]
            .into_iter()
            .filter(|k| recipe.fits(k))
            .collect();
        assert_eq!(fits, ["link"]);
    }
}
