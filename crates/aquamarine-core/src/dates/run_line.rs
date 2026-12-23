//! Lines that name one of the member's workflows: "run my weekly review",
//! "kick off teh weekly reveiw". The names are matched on the device.
//! `run_line_cases.json` is the table this and the client are tested with.
use serde::Serialize;

use crate::typo;

/// The workflows a line names, as places in the list of names.
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Named {
    /// The line only asks to start the one workflow it names, with the name
    /// spelt right.
    pub command: bool,
    /// The line says more than the workflow to start.
    pub more: bool,
    pub found: Vec<usize>,
}

/// More matches than this say too little about which one is meant.
const MOST: usize = 3;

/// Verbs that ask for a run, and whether each also starts everyday lines
/// ("do laundry", "start gym").
const VERBS: &[(&str, bool)] = &[
    ("run", false),
    ("rerun", false),
    ("start", true),
    ("restart", true),
    ("do", true),
    ("launch", false),
    ("trigger", false),
    ("execute", false),
    ("begin", true),
    ("kickoff", false),
    ("kickstart", false),
];
/// Words one edit from a verb. Those that end in "s" or "d" ("begins",
/// "executed") are left out by their ending.
const NOT_VERBS: &[&str] = &[
    "lunch", "star", "stark", "stare", "stat", "smart", "began", "begun", "reran", "tigger",
];
const POLITE: &[&str] = &[
    "please", "pls", "plz", "ok", "okay", "hey", "hi", "now", "just", "lets", "go", "ahead",
    "thanks", "thx", "asap", "rn", "again", "quickly", "quick",
];
const FILLERS: &[&str] = &["my", "the", "teh", "our", "a", "an", "this", "that"];
const KINDS: &[&str] = &["workflow", "workflows", "automation"];

fn words(text: &str) -> Vec<String> {
    text.to_lowercase()
        .replace(['\'', '’'], "")
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_string)
        .collect()
}

/// Whether `word` is a verb that asks for a run, and if so whether it also
/// starts everyday lines. A verb may be one edit off.
fn verb(word: &str) -> Option<bool> {
    let typed = |verb: &str| {
        word == verb
            || word == "runn" && verb == "run"
            || verb.len() >= 5
                && word.is_ascii()
                && word[..1] == verb[..1]
                && !word.ends_with(['s', 'd'])
                && !NOT_VERBS.contains(&word)
                && typo::distance(word, verb, 1) <= 1
    };
    VERBS
        .iter()
        .find(|(verb, _)| word == *verb)
        .or_else(|| VERBS.iter().find(|(verb, _)| typed(verb)))
        .map(|(_, everyday)| *everyday)
}

fn kind(word: &str) -> bool {
    KINDS.iter().any(|kind| typo::distance(word, kind, 1) <= 1)
}

/// The words of `list` after the verb that starts something, and whether
/// that verb also starts everyday lines.
fn after_verb(list: &[String]) -> Option<(&[String], bool)> {
    match list {
        [kick, off, rest @ ..]
            if kick == "kick" && matches!(off.as_str(), "off" | "of")
                || kick == "fire" && matches!(off.as_str(), "off" | "up") =>
        {
            Some((rest, false))
        }
        [re, run, rest @ ..] if re == "re" && run == "run" => Some((rest, false)),
        [first, rest @ ..] => verb(first).map(|everyday| (rest, everyday)),
        [] => None,
    }
}

/// A name's words without the ones people leave out or add, or all of them
/// when no others are left.
fn telling(list: &[String]) -> Vec<&str> {
    let kept: Vec<&str> = list
        .iter()
        .map(String::as_str)
        .filter(|word| !FILLERS.contains(word) && !kind(word))
        .collect();
    if kept.is_empty() {
        list.iter().map(String::as_str).collect()
    } else {
        kept
    }
}

/// The edits between two words when one may be a typo of the other, or its
/// plural. A short word or a number must be the same.
fn edits(typed: &str, name: &str) -> Option<usize> {
    if typed == name {
        return Some(0);
    }
    let length = typed.chars().count().min(name.chars().count());
    let most = match length {
        _ if name.contains(|c: char| c.is_numeric()) => return None,
        0..=3 => return None,
        4..=7 => 1,
        _ => 2,
    };
    Some(typo::distance(typed, name, most)).filter(|edits| *edits <= most)
}

/// How many of the `typed` words are the whole `name`, from the first on,
/// and the edits between them.
fn whole(typed: &[&str], name: &[&str]) -> Option<(usize, usize)> {
    let each = (typed.len() >= name.len())
        .then(|| {
            typed
                .iter()
                .zip(name)
                .map(|(typed, name)| edits(typed, name))
                .sum::<Option<usize>>()
        })
        .flatten()
        .map(|edits| (name.len(), edits));
    // "Stand up" and "standup".
    let joined = name.concat();
    each.or_else(|| {
        (1..=typed.len())
            .find(|n| typed[..*n].concat() == joined)
            .map(|n| (n, 0))
    })
}

/// A whole name found in a line. The best has the most words, then the
/// fewest edits, then the verb its own name starts with.
struct Match {
    at: usize,
    used: usize,
    edits: usize,
    /// With the verb its name starts with, if any.
    full: bool,
    /// The line has words after the name.
    more: bool,
    /// Spelt right, by its whole name, and no everyday line.
    sure: bool,
}

/// The workflows of `names` that `line` names. With a verb such as "run" in
/// front, a part of a name is enough ("run my review"); without one, only a
/// line that is nothing but the name counts. Only a line that can hardly
/// mean anything else is a command: starting a workflow nobody asked for is
/// worse than leaving its chip to be picked.
pub fn named<S: AsRef<str>>(line: &str, names: &[S]) -> Named {
    if line.trim().contains('\n') {
        return Named::default();
    }
    let all = words(line);
    let mut line_words = &all[..];
    let mut can_you = false;
    loop {
        line_words = match line_words {
            [can, you, rest @ ..]
                if matches!(can.as_str(), "can" | "could" | "will" | "would")
                    && matches!(you.as_str(), "you" | "u") =>
            {
                can_you = true;
                rest
            }
            [first, rest @ ..] if POLITE.contains(&first.as_str()) => rest,
            _ => break,
        };
    }
    // "For me" at the end.
    if let [rest @ .., before, me] = line_words
        && before == "for"
        && me == "me"
    {
        line_words = rest;
    }
    while let [rest @ .., last] = line_words
        && POLITE.contains(&last.as_str())
        && !rest.is_empty()
    {
        line_words = rest;
    }
    let (asked, everyday) = match after_verb(line_words) {
        Some((rest, everyday)) => (Some(rest), everyday),
        None => (None, false),
    };
    let says_workflow = line_words.iter().any(|word| kind(word));
    let bullet = line.trim_start().starts_with(['-', '*', '+', '•']);
    let asks = asked.is_some() && !bullet && (can_you || !line.trim_end().ends_with('?'));
    let typed = telling(asked.unwrap_or(line_words));
    let with_verb = telling(line_words);
    let names: Vec<Vec<String>> = names.iter().map(|name| words(name.as_ref())).collect();

    let mut found: Vec<Match> = Vec::new();
    for (at, name) in names
        .iter()
        .enumerate()
        .filter(|(_, name)| !name.is_empty())
    {
        let full = telling(name);
        let mut add = |typed: &[&str], name: &[&str], full: bool, everyday: bool| {
            if let Some((used, edits)) = whole(typed, name) {
                let more = used < typed.len();
                let sure = full && !everyday && edits == 0 && !more;
                // Without a verb, only the name alone.
                if asked.is_some() || !more {
                    found.push(Match {
                        at,
                        used,
                        edits,
                        full,
                        more,
                        sure,
                    });
                }
            }
        };
        let one_word = full.len() == 1 && !says_workflow;
        add(&typed, &full, true, everyday && one_word);
        // "Start my day" typed as it is, and "run my day" for it, which
        // may not mean that one.
        if asked.is_some()
            && let Some((rest, _)) = after_verb(name)
            && !rest.is_empty()
        {
            add(&with_verb, &full, true, false);
            add(&typed, &telling(rest), false, false);
        }
    }
    let rank = |m: &Match| (std::cmp::Reverse(m.used), m.edits, !m.full);
    if let Some(best) = found.iter().map(rank).min() {
        found.retain(|m| rank(m) == best);
        let sure = found.iter().any(|m| m.sure);
        let more = found.iter().any(|m| m.more);
        found.dedup_by_key(|m| m.at);
        return Named {
            command: asks && sure && found.len() == 1,
            more,
            found: few(found.iter().map(|m| m.at).collect()),
        };
    }

    // A part of a name. "Run workflow" names none.
    if asked.is_none()
        || typed
            .iter()
            .all(|word| kind(word) || FILLERS.contains(word))
        || !typed.iter().any(|word| word.chars().count() >= 4)
    {
        return Named::default();
    }
    let part: Vec<usize> = names
        .iter()
        .enumerate()
        .filter(|(_, name)| {
            typed
                .iter()
                .all(|word| name.iter().any(|other| edits(word, other).is_some()))
        })
        .map(|(at, _)| at)
        .collect();
    Named {
        command: false,
        more: false,
        found: few(part),
    }
}

fn few(found: Vec<usize>) -> Vec<usize> {
    if found.len() > MOST {
        Vec::new()
    } else {
        found
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(serde::Deserialize)]
    struct Table {
        names: Vec<String>,
        cases: Vec<Case>,
    }

    #[derive(serde::Deserialize)]
    struct Case {
        text: String,
        command: bool,
        more: bool,
        found: Vec<String>,
    }

    #[test]
    fn lines_name_workflows_as_the_shared_table_says() {
        let tables: Vec<Table> = serde_json::from_str(include_str!("run_line_cases.json")).unwrap();
        for table in &tables {
            for case in &table.cases {
                let got = named(&case.text, &table.names);
                let found: Vec<&String> = got.found.iter().map(|at| &table.names[*at]).collect();
                assert_eq!(
                    (got.command, got.more, found),
                    (case.command, case.more, case.found.iter().collect()),
                    "{:?} with {:?}",
                    case.text,
                    table.names
                );
            }
        }
    }

    #[test]
    fn two_workflows_of_one_name_are_both_offered() {
        let got = named("run my weekly review", &["Weekly review", "weekly review"]);
        assert_eq!((got.command, got.found), (false, vec![0, 1]));
        assert_eq!(named("run it", &[] as &[&str]), Named::default());
    }
}
