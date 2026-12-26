//! Promises a note makes to a person (G23): a line in the first person,
//! such as "I'll send Maya the budget by Friday", read as a task for the
//! writer linked to that person. Notes are written fast, so the promise
//! word may be "ill", "i will", "gonna" or "im going to", and names come in
//! any case. A line is read only when it names exactly one known person.

use chrono::NaiveDate;

use crate::dates::{DateOrder, phrases};
use crate::meetings::TASK_LINK;
use crate::note_agents::inline::{plain, whole_marks};
use crate::people::{Names, Word, named, person_at, words};
pub use crate::people::{Person, lines};
use crate::typo;

/// A promise found in a line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Commitment {
    /// The id of the person it is made to.
    pub person: String,
    /// The task's title: what was promised, from its verb, without the day.
    pub title: String,
    pub due: Option<NaiveDate>,
    /// The promise as the line has it, from its first word to its day. It
    /// cuts no link or pair of marks, so it can be the whole line.
    pub quote: String,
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

/// Where a promise word starts a clause, from the word `first` on, and the
/// word after it.
fn promise_at(words: &[Word], first: usize) -> Option<(usize, usize)> {
    for i in first..words.len() {
        if !clause_start(words, i) {
            continue;
        }
        if let Some(len) = MARKERS.iter().find_map(|m| marker_at(words, i, m))
            && verb_follows(words, i + len)
        {
            return Some((i, i + len));
        }
    }
    None
}

/// "promised", "promise" or a typo of them: "promised Sam to …".
fn promise_verb(word: &str) -> bool {
    word.starts_with('p') && typo::distance(word, "promised", 1) <= 1
}

/// A promise made to a person named before it: "I promised Sam to review
/// his draft", "told Sam I'd send it". Returns where the promise starts,
/// where its action starts, and the person, by index into `people`.
fn promise_to_person(
    words: &[Word],
    first: usize,
    people: &Names,
) -> Option<(usize, usize, usize)> {
    for i in first..words.len() {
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
            return Some((i, at + len, person));
        }
    }
    None
}

/// The promise in `line`, if it makes one to exactly one of `people`. A
/// promise that has its task already is left: only the text after the line's
/// last link to a task is read, because the link stands in the promise or
/// after it.
pub fn find(
    line: &str,
    people: &[Person],
    today: NaiveDate,
    order: Option<DateOrder>,
) -> Option<Commitment> {
    let words = words(line);
    let names = Names::new(people);
    let unread = line.rfind(TASK_LINK).map_or(0, |at| {
        let link = at + line[at..].find(')').unwrap_or(line.len() - at);
        words.iter().take_while(|w| w.from <= link).count()
    });
    let (first, start, told) = match promise_to_person(&words, unread, &names) {
        Some((first, start, person)) => (first, start, Some(person)),
        None => {
            let (first, start) = promise_at(&words, unread)?;
            (first, start, None)
        }
    };
    // The promise runs to the end of its clause.
    let end = words[start..]
        .iter()
        .position(|w| w.ends_clause && !w.text.is_empty())
        .map_or(words.len(), |k| start + k + 1);
    let span = &words[start..end];
    let mut who = named(span, &names);
    // "Will Maya send it" asks about someone else's promise.
    if !named(&span[..1], &names).is_empty() {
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
    let to = span.last()?.to;
    let quote = whole_marks(line, words[first].from..to);
    let end = quote.as_ref().map_or(to, |q| q.end);
    let text = plain(line, span.first()?.from..end);
    let found = phrases(&text, today, order);
    let dated = found.iter().find(|p| p.date.is_some());
    let due = dated.and_then(|p| p.date);
    let mut title = match dated {
        Some(p) => format!("{} {}", &text[..p.from], &text[p.to..]),
        None => text.clone(),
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
    let initial = chars.next()?;
    Some(Commitment {
        person: people[who[0]].id.clone(),
        title: initial.to_uppercase().chain(chars).collect(),
        due,
        quote: quote.map_or(line, |q| &line[q]).trim().to_string(),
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
                other_names: vec![],
            },
            Person {
                id: "sam".into(),
                names: vec!["Sam Ito".into(), "Sammy".into()],
                other_names: vec![],
            },
            Person {
                id: "jordan".into(),
                names: vec!["Jordan Blake".into()],
                other_names: vec![],
            },
            Person {
                id: "sam2".into(),
                names: vec!["Sam Ng".into()],
                other_names: vec![],
            },
            Person {
                id: "jo".into(),
                names: vec!["Jo".into()],
                other_names: vec![],
            },
            Person {
                id: "ana".into(),
                names: vec!["Ana Silva".into()],
                other_names: vec!["Jo".into(), "The Old Boss Lady".into()],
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
                "promised the old boss lady to look over the lease",
                "ana",
                "Look over the lease",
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
    fn the_quote_is_the_promise_and_cuts_no_markdown() {
        for (line, quote, title) in [
            (
                "Good call. I'll draft the brief for Jordan by friday. Lunch?!",
                "I'll draft the brief for Jordan by friday",
                "Draft the brief for Jordan",
            ),
            (
                "Venue is fine, I told Maya I'd send the photos",
                "I told Maya I'd send the photos",
                "Send the photos",
            ),
            (
                "Ok. I'll send the budget to **Maya**. Lunch",
                "I'll send the budget to **Maya**",
                "Send the budget to Maya",
            ),
            (
                "Ok. I'll ask ***[Maya Lopez](aquamarine:people/maya)***",
                "I'll ask ***[Maya Lopez](aquamarine:people/maya)***",
                "Ask Maya Lopez",
            ),
            (
                "Ok, **I'll send Maya the budget** by friday",
                "**I'll send Maya the budget** by friday",
                "Send Maya the budget",
            ),
            (
                "Ok, I'll send Maya the _budget. And the_ slides",
                "Ok, I'll send Maya the _budget. And the_ slides",
                "Send Maya the budget",
            ),
            (
                "Ok, I'll book Maya a 5* hotel",
                "I'll book Maya a 5* hotel",
                "Book Maya a 5* hotel",
            ),
        ] {
            let found = find(line, &people(), today(), None).unwrap();
            assert_eq!(
                (found.quote.as_str(), found.title.as_str()),
                (quote, title),
                "{line:?}"
            );
        }
    }

    #[test]
    fn a_promise_with_a_link_to_its_task_is_not_read_again() {
        const LINK: &str = "[Send maya the budget](aquamarine:aquamarine/task-1)";
        for (line, title) in [
            (format!("ill {LINK} by friday"), None),
            (format!("ill send maya on friday the budget {LINK}"), None),
            (
                format!("ill {LINK} by friday, and i'll call jordan"),
                Some("Call jordan"),
            ),
        ] {
            let found = find(&line, &people(), today(), None).map(|c| c.title);
            assert_eq!(found.as_deref(), title, "{line:?}");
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
