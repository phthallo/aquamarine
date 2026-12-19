//! Promises a note makes to a person (G23): a line in the first person,
//! such as "I'll send Maya the budget by Friday", read as a task for the
//! writer linked to that person. Notes are written fast, so the promise
//! word may be "ill", "i will", "gonna" or "im going to", and names come in
//! any case. A line is read only when it names exactly one known person.

use chrono::NaiveDate;

use crate::dates::{DateOrder, phrases};
use crate::typo;

/// A person the line may name: their id and the names they go by (full
/// name, nickname).
#[derive(Debug, Clone)]
pub struct Person {
    pub id: String,
    pub names: Vec<String>,
}

/// A promise found in a line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Commitment {
    /// The id of the person it is made to.
    pub person: String,
    /// The task's title: what was promised, from its verb, without the day.
    pub title: String,
    pub due: Option<NaiveDate>,
}

/// Promise words, lowercased with straight apostrophes, each as words that
/// must start a clause. The longest come first so "i will" wins over "i".
const MARKERS: &[&[&str]] = &[
    &["i", "am", "going", "to"],
    &["i'm", "going", "to"],
    &["im", "going", "to"],
    &["i'm", "gonna"],
    &["im", "gonna"],
    &["i", "am", "gonna"],
    &["i", "gonna"],
    &["i", "will"],
    &["i", "wil"],
    &["i", "wll"],
    &["i", "shall"],
    &["i", "promised", "to"],
    &["i", "promise", "to"],
    &["i", "need", "to"],
    &["i", "have", "to"],
    &["i", "should"],
    &["i", "must"],
    &["i'll"],
    &["i'l"],
    &["ill"],
    &["imma"],
    &["i'ma"],
    &["gonna"],
    &["will"],
    &["let", "me"],
];

/// Words that end a promise before it is made ("I'll not", "I will never").
const NEGATIONS: &[&str] = &["not", "never", "no"];

/// Words that start a clause before a promise word, besides the line start.
const JOINERS: &[&str] = &[
    "and", "so", "then", "but", "also", "ok", "okay", "yes", "sure",
];

/// Words after "ill" or "will" that show it is not a promise ("I was ill",
/// "will be fine", "ill again").
const NOT_A_VERB: &[&str] = &[
    "be",
    "have",
    "been",
    "again",
    "today",
    "yesterday",
    "and",
    "with",
    "for",
    "since",
    "all",
];

/// The lines of a Markdown body worth reading: not in code, not headings,
/// quotes, tables or checkbox items (those are tasks already), and not
/// questions. List markers are taken off.
pub fn lines(body: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut fence: Option<&str> = None;
    let mut in_front = false;
    for (index, raw) in body.lines().enumerate() {
        let line = raw.trim();
        if index == 0 && line == "---" {
            in_front = true;
            continue;
        }
        if in_front {
            if line == "---" {
                in_front = false;
            }
            continue;
        }
        if let Some(open) = fence {
            if line.starts_with(open) {
                fence = None;
            }
            continue;
        }
        if line.starts_with("```") || line.starts_with("~~~") {
            fence = Some(&line[..3]);
            continue;
        }
        if raw.starts_with("    ") || raw.starts_with('\t') {
            continue;
        }
        if line.is_empty() || line.starts_with(['#', '>', '|']) {
            continue;
        }
        let item = strip_marker(line);
        if item.starts_with("[ ]") || item.starts_with("[x]") || item.starts_with("[X]") {
            continue;
        }
        if item.trim_end().ends_with('?') {
            continue;
        }
        out.push(item);
    }
    out
}

fn strip_marker(line: &str) -> &str {
    for marker in ["- ", "* ", "+ "] {
        if let Some(rest) = line.strip_prefix(marker) {
            return rest.trim_start();
        }
    }
    let digits = line.chars().take_while(char::is_ascii_digit).count();
    if digits > 0 {
        let rest = &line[digits..];
        if let Some(rest) = rest.strip_prefix(". ").or_else(|| rest.strip_prefix(") ")) {
            return rest.trim_start();
        }
    }
    line
}

/// A word of the line and where it is.
struct Word {
    /// Lowercased, curly apostrophes made straight, edge punctuation off.
    text: String,
    from: usize,
    to: usize,
    /// A clause ends after it (".", ";", "!" or a comma).
    ends_clause: bool,
}

fn words(line: &str) -> Vec<Word> {
    let mut out = Vec::new();
    let mut start = None;
    let bytes: Vec<(usize, char)> = line.char_indices().collect();
    let mut push = |from: usize, to: usize| {
        let raw = &line[from..to];
        let trimmed_start =
            raw.len() - raw.trim_start_matches(|c: char| !c.is_alphanumeric()).len();
        let core = raw.trim_matches(|c: char| !c.is_alphanumeric() && c != '\'' && c != '\u{2019}');
        let core = core.trim_end_matches(['\'', '\u{2019}']);
        if core.is_empty() {
            return;
        }
        let ends_clause = raw.ends_with(['.', ';', '!', ',', ':']);
        out.push(Word {
            text: core.replace('\u{2019}', "'").to_lowercase(),
            from: from + trimmed_start,
            to: from + trimmed_start + core.len(),
            ends_clause,
        });
    };
    for &(i, c) in &bytes {
        if c.is_whitespace() {
            if let Some(s) = start.take() {
                push(s, i);
            }
        } else if start.is_none() {
            start = Some(i);
        }
    }
    if let Some(s) = start {
        push(s, line.len());
    }
    out
}

/// Verbs that name the person before the promise: "told Sam I'd …". After
/// these, "to" asks the person to do something ("told Sam to call").
const TOLD: &[&str] = &["told", "tell", "assured"];

/// Promise words after the person in "told Sam I'd …", besides `MARKERS`.
const REPORTED: &[&[&str]] = &[&["i", "would"], &["i'd"], &["id"], &["i", "d"]];

fn clause_start(words: &[Word], i: usize) -> bool {
    i == 0
        || words[i - 1].ends_clause
        || (JOINERS.contains(&words[i - 1].text.as_str()) && (i == 1 || words[i - 2].ends_clause))
}

/// The number of words `marker` takes at `i`, if it is there and ends no
/// clause before its last word.
fn marker_at(words: &[Word], i: usize, marker: &[&str]) -> Option<usize> {
    let fits = marker.len() + i < words.len()
        && marker.iter().enumerate().all(|(k, m)| {
            words[i + k].text == *m && (k + 1 == marker.len() || !words[i + k].ends_clause)
        });
    fits.then_some(marker.len())
}

/// The word after a promise is a verb: not "not", "be", "again" or a number.
fn verb_follows(words: &[Word], after: usize) -> bool {
    let next = words[after].text.as_str();
    !(NEGATIONS.contains(&next)
        || NOT_A_VERB.contains(&next)
        || next.chars().all(|c| c.is_ascii_digit()))
}

/// Where a promise word starts a clause, and the word after it.
fn promise_at(words: &[Word]) -> Option<usize> {
    for i in 0..words.len() {
        if !clause_start(words, i) {
            continue;
        }
        if let Some(len) = MARKERS.iter().find_map(|m| marker_at(words, i, m))
            && verb_follows(words, i + len)
        {
            return Some(i + len);
        }
    }
    None
}

/// "promised", "promise" or a typo of them: "promised Sam to …".
fn promise_verb(word: &str) -> bool {
    word.starts_with('p') && typo::distance(word, "promised", 1) <= 1
}

/// A promise made to a person named before it: "I promised Sam to review
/// his draft", "told Sam I'd send it". Returns where the promised action
/// starts and the person, by index into `people`.
fn promise_to_person(words: &[Word], people: &[Person]) -> Option<(usize, usize)> {
    for i in 0..words.len() {
        if !clause_start(words, i) {
            continue;
        }
        let verb = if words[i].text == "i" && !words[i].ends_clause {
            i + 1
        } else {
            i
        };
        if verb >= words.len() || words[verb].ends_clause {
            continue;
        }
        let promised = promise_verb(&words[verb].text);
        if !promised && !TOLD.contains(&words[verb].text.as_str()) {
            continue;
        }
        let Some((person, after_name)) = person_at(words, verb + 1, people) else {
            continue;
        };
        let mut at = after_name;
        if words.get(at).is_some_and(|w| w.text == "that") {
            at += 1;
        }
        let to: &[&str] = &["to"];
        let len = REPORTED
            .iter()
            .chain(MARKERS)
            .chain(promised.then_some(&to))
            .find_map(|m| marker_at(words, at, m));
        if let Some(len) = len
            && verb_follows(words, at + len)
        {
            return Some((at + len, person));
        }
    }
    None
}

/// The one person whose name starts at `i`, and the index after the name.
/// The longest name wins; a name that fits two people names no one.
fn person_at(words: &[Word], i: usize, people: &[Person]) -> Option<(usize, usize)> {
    for len in (1..=3).rev() {
        let Some(window) = words.get(i..i + len) else {
            continue;
        };
        if window[..len - 1].iter().any(|w| w.ends_clause) {
            continue;
        }
        let fits: Vec<usize> = people
            .iter()
            .enumerate()
            .filter(|(_, person)| {
                person.names.iter().any(|name| {
                    let parts: Vec<String> =
                        name.split_whitespace().map(str::to_lowercase).collect();
                    if len == 1 {
                        parts.first().is_some_and(|p| same_name(&window[0].text, p))
                    } else {
                        parts.len() == len
                            && window
                                .iter()
                                .zip(&parts)
                                .all(|(w, p)| same_name(&w.text, p))
                    }
                })
            })
            .map(|(index, _)| index)
            .collect();
        match fits.len() {
            0 => continue,
            1 => return Some((fits[0], i + len)),
            _ => return None,
        }
    }
    None
}

/// The people a word span names, by index into `people`: a whole name, or
/// one of its words (a first name), matched in any case, possessive "'s"
/// taken off. A name of 5 or more letters also matches with one typo.
fn named(words: &[Word], people: &[Person]) -> Vec<usize> {
    let mut found = Vec::new();
    for (index, person) in people.iter().enumerate() {
        let hit = person.names.iter().any(|name| {
            let parts: Vec<String> = name.split_whitespace().map(str::to_lowercase).collect();
            if parts.is_empty() {
                return false;
            }
            let full = words.windows(parts.len()).any(|w| {
                w.iter()
                    .zip(&parts)
                    .all(|(word, part)| same_name(&word.text, part))
            });
            full || words.iter().any(|w| same_name(&w.text, &parts[0]))
        });
        if hit {
            found.push(index);
        }
    }
    found
}

fn same_name(word: &str, name: &str) -> bool {
    let word = word.strip_suffix("'s").unwrap_or(word);
    if word == name {
        return true;
    }
    name.chars().count() >= 5
        && typo::distance(word, name, 1) <= 1
        && word.chars().next() == name.chars().next()
}

/// The promise in `line`, if it makes one to exactly one of `people`.
pub fn find(
    line: &str,
    people: &[Person],
    today: NaiveDate,
    order: Option<DateOrder>,
) -> Option<Commitment> {
    let words = words(line);
    let (start, told) = match promise_to_person(&words, people) {
        Some((start, person)) => (start, Some(person)),
        None => (promise_at(&words)?, None),
    };
    // The promise runs to the end of its clause.
    let end = words[start..]
        .iter()
        .position(|w| w.ends_clause && !w.text.is_empty())
        .map_or(words.len(), |k| start + k + 1);
    let span = &words[start..end];
    let mut who = named(span, people);
    // "Will Maya send it" asks about someone else's promise.
    if !named(&span[..1], people).is_empty() {
        return None;
    }
    if let Some(person) = told {
        // "Told Sam I'd send Maya the deck" is not clear about whom it is for.
        if who.iter().any(|&w| w != person) {
            return None;
        }
        who = vec![person];
    }
    if who.len() != 1 {
        return None;
    }
    let from = span.first()?.from;
    let to = span.last()?.to;
    let text = &line[from..to];
    let found = phrases(text, today, order);
    let dated = found.iter().find(|p| p.date.is_some());
    let due = dated.and_then(|p| p.date);
    let mut title = match dated {
        Some(p) => format!("{} {}", &text[..p.from], &text[p.to..]),
        None => text.to_string(),
    };
    title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    for tail in [
        " by", " on", " before", " until", " till", " this", " next", " due",
    ] {
        if let Some(cut) = title.strip_suffix(tail) {
            title = cut.to_string();
        }
    }
    let title = title.trim_end_matches(|c: char| !c.is_alphanumeric() && c != ')' && c != '\'');
    if title.split_whitespace().count() < 2 {
        return None;
    }
    let mut chars = title.chars();
    let first = chars.next()?;
    Some(Commitment {
        person: people[who[0]].id.clone(),
        title: first.to_uppercase().chain(chars).collect(),
        due,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn people() -> Vec<Person> {
        vec![
            Person {
                id: "maya".into(),
                names: vec!["Maya Lopez".into()],
            },
            Person {
                id: "sam".into(),
                names: vec!["Sam Ito".into(), "Sammy".into()],
            },
            Person {
                id: "jordan".into(),
                names: vec!["Jordan Blake".into()],
            },
            Person {
                id: "sam2".into(),
                names: vec!["Sam Ng".into()],
            },
            Person {
                id: "jo".into(),
                names: vec!["Jo".into()],
            },
            Person {
                id: "ana".into(),
                names: vec!["Ana Silva".into()],
            },
        ]
    }

    /// Saturday.
    fn today() -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 12, 19).unwrap()
    }

    #[test]
    fn promises_to_a_person_are_read_however_they_are_written() {
        let friday = NaiveDate::from_ymd_opt(2026, 12, 25);
        let cases: &[(&str, &str, &str, Option<NaiveDate>)] = &[
            (
                "I'll send Maya the budget",
                "maya",
                "Send Maya the budget",
                None,
            ),
            (
                "ill send maya the budget",
                "maya",
                "Send maya the budget",
                None,
            ),
            (
                "I\u{2019}ll send MAYA the budget by Friday",
                "maya",
                "Send MAYA the budget",
                friday,
            ),
            ("I will call Jordan friday", "jordan", "Call Jordan", friday),
            (
                "i wil email jordan the slides",
                "jordan",
                "Email jordan the slides",
                None,
            ),
            (
                "gonna ping Maya about the venue",
                "maya",
                "Ping Maya about the venue",
                None,
            ),
            (
                "Im gonna review Jordan's draft",
                "jordan",
                "Review Jordan's draft",
                None,
            ),
            (
                "I'm going to book a table for Maya",
                "maya",
                "Book a table for Maya",
                None,
            ),
            (
                "i am going to send jordan blake the notes",
                "jordan",
                "Send jordan blake the notes",
                None,
            ),
            (
                "Let me get back to maya on the quote",
                "maya",
                "Get back to maya on the quote",
                None,
            ),
            (
                "Good call. I'll draft the brief for Jordan",
                "jordan",
                "Draft the brief for Jordan",
                None,
            ),
            (
                "Venue looks fine, and I'll tell Jordan",
                "jordan",
                "Tell Jordan",
                None,
            ),
            (
                "- I promised to lend Sammy my tent",
                "sam",
                "Lend Sammy my tent",
                None,
            ),
            (
                "1. will send maya lopez the invoice",
                "maya",
                "Send maya lopez the invoice",
                None,
            ),
            (
                "I need to send Jordon the contract",
                "jordan",
                "Send Jordon the contract",
                None,
            ),
            (
                "i promised jordan to review his draft",
                "jordan",
                "Review his draft",
                None,
            ),
            (
                "promised Sam Ito to look over the lease",
                "sam",
                "Look over the lease",
                None,
            ),
            (
                "i promsied maya to proofread the deck",
                "maya",
                "Proofread the deck",
                None,
            ),
            (
                "told Maya I'd send the photos by friday",
                "maya",
                "Send the photos",
                friday,
            ),
            (
                "Told jordan that I would book the room",
                "jordan",
                "Book the room",
                None,
            ),
            (
                "I told Sammy id call him back",
                "sam",
                "Call him back",
                None,
            ),
            (
                "will send Jo the deck by fri",
                "jo",
                "Send Jo the deck",
                friday,
            ),
            (
                "i'll get back to ana re budget",
                "ana",
                "Get back to ana re budget",
                None,
            ),
            (
                "Ill call Jo tmrw",
                "jo",
                "Call Jo",
                NaiveDate::from_ymd_opt(2026, 12, 20),
            ),
            (
                "imma send ana the invoice",
                "ana",
                "Send ana the invoice",
                None,
            ),
        ];
        for (line, person, title, due) in cases {
            let found = lines(line)
                .first()
                .and_then(|l| find(l, &people(), today(), None))
                .unwrap_or_else(|| panic!("no promise read in {line:?}"));
            assert_eq!(
                (found.person.as_str(), found.title.as_str(), found.due),
                (*person, *title, *due),
                "{line:?}"
            );
        }
    }

    #[test]
    fn lines_that_promise_nothing_to_one_person_are_left() {
        let cases = [
            "I was ill so Maya ran the meeting",
            "Maya said she'll send the budget",
            "She will call Jordan",
            "We'll send Maya the budget",
            "Will Maya send the budget?",
            "Should I send Maya the budget?",
            "I'll send the budget",
            "I'll not send Maya anything",
            "I will never ask Jordan again",
            "I'll be with Maya all day",
            "I'll send Sam the photos",
            "I'll send Maya and Jordan the plan",
            "Talked to Maya about the budget",
            "Jordan will send me the slides",
            "Still ill, Maya covering",
            "Willow and Maya",
            "Will Maya send the budget",
            "I'll see you in may",
            "i promised sam to review his draft",
            "Maya promised Jordan to send it",
            "told Maya I'd send Jordan the notes",
            "told Jordan I won't make it",
            "I told Maya about the venue",
            "Jo told Ana I'd call",
            "told Maya to send the photos by friday",
            "tell Jordan to book the room",
            "I told Sammy to call me back",
        ];
        for line in cases {
            let found = lines(line)
                .first()
                .and_then(|l| find(l, &people(), today(), None));
            assert_eq!(found, None, "{line:?}");
        }
    }

    #[test]
    fn code_headings_quotes_and_tasks_are_not_read() {
        let body = "---\ntitle: x\n---\n# I'll send Maya the budget\n> I'll send Maya the budget\n\
            - [ ] I'll send Maya the budget\n```\nI'll send Maya the budget\n```\n    I'll send Maya the budget\n\
            I'll send Maya the budget\n";
        assert_eq!(lines(body), ["I'll send Maya the budget"]);
    }
}
