//! What a paragraph says about a new person: a birthday, an email address
//! and a job, in the People extension's own fields. The model proposes them
//! and the text decides: a value whose words are not in the paragraph is
//! left out, and the person is still offered.
use aquamarine_core::dates::DateOrder;
use chrono::{Datelike, NaiveDate};
use serde_json::{Map, Value, json};

use super::suggestions::{MONTHS, TITLES, word_spans, words_of};
use crate::params;

/// What the model is asked for. `email` becomes an entry of `contacts`.
pub(super) const ASKED: [&str; 3] = ["birthday", "email", "job"];
const KEPT: [&str; 3] = ["birthday", "contacts", "job"];
/// The extension's own limits.
const MAX_JOB: usize = 120;
const MAX_EMAIL: usize = 500;

/// The details in `raw` that `text` says, as the extension keeps them. A
/// value that is no text, such as a number or a list, is left out.
pub(super) fn details(
    raw: &Value,
    text: &str,
    order: Option<DateOrder>,
    today: NaiveDate,
) -> Map<String, Value> {
    let blanks = raw.get("blanks").and_then(Value::as_array);
    let given = |field: &str| {
        let listed = blanks.is_some_and(|b| b.iter().any(|b| b == field));
        let value = raw.get(field).and_then(Value::as_str).map(params::strip)?;
        (!listed && !value.is_empty()).then_some(value)
    };
    let mut kept = Map::new();
    if let Some(day) = given("birthday").and_then(|v| birthday(v, text, order, today)) {
        kept.insert("birthday".into(), json!(day));
    }
    if let Some(email) = given("email").filter(|v| is_email(v) && emails(text, v) > 0) {
        kept.insert(
            "contacts".into(),
            json!([{ "type": "email", "value": email }]),
        );
    }
    if let Some(job) = given("job").and_then(|v| phrases(text, v).into_iter().next())
        && job.chars().count() <= MAX_JOB
    {
        kept.insert("job".into(), json!(job));
    }
    kept
}

/// Takes out of `people`, those of one paragraph, each value that the model
/// gave to several of them, unless the text says it for every one.
pub(super) fn own_only(
    people: &mut [&mut Map<String, Value>],
    text: &str,
    order: Option<DateOrder>,
) {
    for field in KEPT {
        let same = |a: &Value, b: &Value| match (a.as_str(), b.as_str()) {
            // One may have the year and the other not.
            (Some(a), Some(b)) if field == "birthday" => month_day(a) == month_day(b),
            (Some(a), Some(b)) => a.to_lowercase() == b.to_lowercase(),
            _ => a == b,
        };
        let mut shared: Vec<usize> = Vec::new();
        for (i, person) in people.iter().enumerate() {
            let Some(value) = person.get(field) else {
                continue;
            };
            let holders: Vec<Vec<String>> = people
                .iter()
                .filter(|p| p.get(field).is_some_and(|v| same(v, value)))
                .map(|p| name_words(p))
                .collect();
            let others = holders.iter().any(|name| !one_person(name, &holders[0]));
            if others && !said_for_all(field, value, &holders, text, order) {
                shared.push(i);
            }
        }
        for i in shared {
            people[i].remove(field);
        }
    }
}

fn name_words(fields: &Map<String, Value>) -> Vec<String> {
    let name = ["name", "title"]
        .iter()
        .find_map(|f| fields.get(*f)?.as_str())
        .unwrap_or("");
    words_of(name)
        .map(str::to_lowercase)
        .filter(|w| !TITLES.contains(&w.as_str()))
        .collect()
}

/// "Nadia" and "Nadia Petrov".
fn one_person(a: &[String], b: &[String]) -> bool {
    a.starts_with(b) || b.starts_with(a)
}

/// Whether each of `holders` is named in a sentence that says the value for
/// everyone it names: once for each, or with a word such as "both".
fn said_for_all(
    field: &str,
    value: &Value,
    holders: &[Vec<String>],
    text: &str,
    order: Option<DateOrder>,
) -> bool {
    let mut names: Vec<&str> = holders
        .iter()
        .filter_map(|h| h.first())
        .map(String::as_str)
        .collect();
    names.sort_unstable();
    names.dedup();
    let sentences: Vec<(Vec<&str>, bool)> = text
        .split('\n')
        .flat_map(|line| line.split_inclusive(['.', '!', '?']).collect::<Vec<_>>())
        .fold(Vec::<String>::new(), |mut out, part| {
            // A full stop ends a sentence only before a space, so an address
            // stays whole.
            match out.last_mut() {
                Some(last) if !part.starts_with(char::is_whitespace) => last.push_str(part),
                _ => out.push(part.to_string()),
            }
            out
        })
        .iter()
        .map(|sentence| {
            let words: Vec<String> = words_of(sentence).map(str::to_lowercase).collect();
            let has = |word: &str| words.iter().any(|w| w == word);
            let named: Vec<&str> = names.iter().copied().filter(|n| has(n)).collect();
            let times = match field {
                "birthday" => value.as_str().map_or(0, |v| {
                    let day = month_day(v);
                    days(sentence, order)
                        .iter()
                        .filter(|d| format!("{:02}-{:02}", d.month, d.day) == day)
                        .count()
                }),
                "contacts" => value
                    .pointer("/0/value")
                    .and_then(Value::as_str)
                    .map_or(0, |v| emails(sentence, v)),
                _ => value.as_str().map_or(0, |v| phrases(sentence, v).len()),
            };
            let together = ["both", "each", "share", "twins"].iter().any(|w| has(w));
            let said = times > 0 && (times >= named.len() || together);
            (named, said)
        })
        .collect();
    // Two people of one first name can't be told apart in the text.
    names.len() == holders.len()
        && names.iter().all(|n| {
            sentences
                .iter()
                .any(|(named, said)| *said && named.contains(n))
        })
}

/// The "05-03" of a kept birthday.
fn month_day(birthday: &str) -> &str {
    birthday
        .get(birthday.len().saturating_sub(5)..)
        .unwrap_or("")
}

/// A birthday given as YYYY-MM-DD or --MM-DD, when the text says its day and
/// month. The year stays only when the text has it with that day.
fn birthday(given: &str, text: &str, order: Option<DateOrder>, today: NaiveDate) -> Option<String> {
    let (year, rest) = match given.strip_prefix("--") {
        Some(rest) => (None, rest),
        None => {
            let (year, rest) = given.split_once('-')?;
            (Some(year.parse::<i32>().ok()?), rest)
        }
    };
    let (month, day) = rest.split_once('-')?;
    let (month, day) = (month.parse::<u32>().ok()?, day.parse::<u32>().ok()?);
    let said: Vec<Said> = days(text, order)
        .into_iter()
        .filter(|d| (d.month, d.day) == (month, day))
        .collect();
    if said.is_empty() {
        return None;
    }
    let born = year
        .filter(|y| said.iter().any(|d| d.year == Some(*y)))
        .and_then(|y| NaiveDate::from_ymd_opt(y, month, day))
        .filter(|d| d.year() > 1000 && *d <= today);
    Some(born.map_or_else(
        || format!("--{month:02}-{day:02}"),
        |d| d.format("%Y-%m-%d").to_string(),
    ))
}

/// A day and month that a text says, with the year written beside them.
#[derive(Debug, PartialEq)]
struct Said {
    month: u32,
    day: u32,
    year: Option<i32>,
}

/// The days in `text`: "3 May", "May 3rd, 1990", "1990-05-03", "3/5" in the
/// member's order and "3.5.", which is always day first. The reader of plans
/// in `dates::phrases` is not used: it leaves out "3/5" and "may 3", which in
/// a plan are more often a fraction and a verb.
fn days(text: &str, order: Option<DateOrder>) -> Vec<Said> {
    let words = word_spans(text);
    let word = |i: usize| words.get(i).map(|(_, w)| *w);
    let gap = |i: usize| {
        let (at, before) = words[i];
        words
            .get(i + 1)
            .map_or("", |(next, _)| &text[at + before.len()..*next])
    };
    // A space, "3-May" or "Dec. 4", and a comma before a year.
    let beside = |i: usize, marks: &[char]| {
        let gap = gap(i);
        !gap.is_empty()
            && gap
                .chars()
                .all(|c| matches!(c, ' ' | '\t' | '\u{a0}') || marks.contains(&c))
    };
    let year = |i: usize| {
        word(i)
            .filter(|w| w.len() == 4)
            .and_then(|w| w.parse::<i32>().ok())
    };
    let mut out = Vec::new();
    let mut add = |month: u32, day: u32, year: Option<i32>| {
        // 2000 has a 29 February.
        if NaiveDate::from_ymd_opt(2000, month, day).is_some() {
            out.push(Said { month, day, year });
        }
    };
    for i in 0..words.len() {
        // "3 May", "the 3rd of May", "May 3", "May the 3rd".
        let filler =
            word(i + 1).is_some_and(|w| ["of", "the"].contains(&w.to_lowercase().as_str()));
        let next = if filler { i + 2 } else { i + 1 };
        if let (Some(a), Some(b)) = (word(i), word(next))
            && (i..next).all(|g| beside(g, &['-', '.']))
        {
            let named = match (ordinal(a), month_named(b)) {
                (Some(day), Some(month)) => Some((month, day)),
                _ => month_named(a).zip(ordinal(b)),
            };
            if let Some((month, day)) = named {
                let year = year(next + 1).filter(|_| beside(next, &[',', '.', '-']));
                add(month, day, year);
            }
        }
        let (Some(a), Some(b)) = (number(word(i)), number(word(i + 1))) else {
            continue;
        };
        let mark = gap(i);
        let first = (i > 0 && gap(i - 1) == mark).then(|| year(i - 1)).flatten();
        let last = (gap(i + 1) == mark).then(|| year(i + 2)).flatten();
        match mark {
            "/" | "-" | "." if first.is_some() => add(a, b, first),
            "/" | "-" => {
                // "3-5" is a range, and the end of "1/2/3" no day.
                let goes_on = i > 0 && gap(i - 1) == mark && number(word(i - 1)).is_some();
                if goes_on || (mark == "-" && last.is_none()) {
                    continue;
                }
                match order {
                    Some(DateOrder::MonthDay) => add(a, b, last),
                    Some(DateOrder::DayMonth) => add(b, a, last),
                    None if a > 12 || a == b => add(b, a, last),
                    None if b > 12 => add(a, b, last),
                    None => {}
                }
            }
            "." => add(b, a, last),
            _ => {}
        }
    }
    out
}

/// A one or two digit number.
fn number(word: Option<&str>) -> Option<u32> {
    word.filter(|w| w.len() <= 2)?.parse().ok()
}

/// "3" or "3rd".
fn ordinal(word: &str) -> Option<u32> {
    let lower = word.to_lowercase();
    let digits = ["st", "nd", "rd", "th"]
        .iter()
        .find_map(|end| lower.strip_suffix(end))
        .unwrap_or(&lower);
    number(Some(digits))
}

/// A month by its English name or a short form of three letters or more.
fn month_named(word: &str) -> Option<u32> {
    const ENDS: [&str; 12] = [
        "uary", "ruary", "ch", "il", "", "e", "y", "ust", "tember", "ober", "ember", "ember",
    ];
    let lower = word.to_lowercase();
    let at = MONTHS.iter().position(|m| lower.starts_with(m))?;
    ENDS[at].starts_with(&lower[3..]).then_some(at as u32 + 1)
}

/// Whether `a` and `b` side by side are one word. Scripts from Thai on write
/// words without spaces, so there any two letters may be a word's end.
fn joined(a: Option<char>, b: Option<char>) -> bool {
    let letter = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() && c < '\u{0e00}');
    letter(a) && letter(b)
}

/// The places in `text` that say `words`, whole words in any case, each as
/// the text writes it on one line.
fn phrases(text: &str, words: &str) -> Vec<String> {
    let want: Vec<char> = folded(words).collect();
    if !want.iter().any(|c| c.is_alphabetic()) {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut before = None;
    for (at, first) in text.char_indices() {
        let rest = &text[at..];
        if !joined(before, Some(first))
            && let Some(len) = starts(rest, &want)
            && !joined(rest[..len].chars().next_back(), rest[len..].chars().next())
        {
            out.push(rest[..len].split_whitespace().collect::<Vec<_>>().join(" "));
        }
        before = Some(first);
    }
    out
}

fn folded(text: &str) -> impl Iterator<Item = char> {
    text.chars()
        .flat_map(char::to_lowercase)
        .map(|c| if c.is_whitespace() { ' ' } else { c })
}

/// The bytes of `text` that read as `want`, when it starts so.
fn starts(text: &str, want: &[char]) -> Option<usize> {
    let mut read = 0;
    for (at, c) in text.char_indices() {
        if read == want.len() {
            return Some(at);
        }
        for c in folded(c.encode_utf8(&mut [0; 4])) {
            if want.get(read) != Some(&c) {
                return None;
            }
            read += 1;
        }
    }
    (read == want.len()).then_some(text.len())
}

fn is_email(value: &str) -> bool {
    let plain = |c: char| c.is_alphanumeric() || ".-".contains(c);
    value.len() <= MAX_EMAIL
        && value.split_once('@').is_some_and(|(name, host)| {
            !name.is_empty()
                && name
                    .chars()
                    .all(|c| c.is_alphanumeric() || "!#$%&'*+/=?^_`{|}~.-".contains(c))
                && host.contains('.')
                && host.chars().all(plain)
                && host.split('.').all(|part| !part.is_empty())
        })
}

/// How often `text` has the whole address, letter for letter. One inside a
/// web address ("https://omar@example.org/") is part of that, and one after
/// "mailto:" counts.
fn emails(text: &str, address: &str) -> usize {
    text.match_indices(address)
        .filter(|(at, _)| {
            let (before, after) = (&text[..*at], &text[at + address.len()..]);
            let mut next = after.chars();
            let (one, two) = (next.next(), next.next());
            let goes_on = joined(Some('a'), one)
                || one.is_some_and(|c| "@_".contains(c))
                || one.is_some_and(|c| ".-".contains(c)) && joined(Some('a'), two);
            let last = before.chars().next_back();
            let started = joined(last, Some('a')) || last.is_some_and(|c| ".%+-_".contains(c));
            let token = before
                .rsplit(|c: char| c.is_whitespace() || "<>()[]\"".contains(c))
                .next()
                .unwrap_or("");
            !goes_on && !started && !token.contains("://")
        })
        .count()
}

#[cfg(test)]
mod tests {
    use super::*;

    const DMY: Option<DateOrder> = Some(DateOrder::DayMonth);
    const MDY: Option<DateOrder> = Some(DateOrder::MonthDay);

    fn read(text: &str, order: Option<DateOrder>, raw: Value) -> Value {
        let today = NaiveDate::from_ymd_opt(2026, 11, 16).unwrap();
        Value::Object(details(&raw, text, order, today))
    }

    #[test]
    fn a_detail_is_kept_only_when_the_paragraph_says_it() {
        for (text, order, given, kept) in [
            ("her birthday is 3 May", None, "--05-03", Some("--05-03")),
            ("her birthday is may 3rd.", None, "--05-03", Some("--05-03")),
            // A year that the text doesn't give with the day is never kept.
            ("turns 30 on 3 May", None, "1996-05-03", Some("--05-03")),
            (
                "joined in 1996, birthday 3 May",
                None,
                "1996-05-03",
                Some("--05-03"),
            ),
            ("born May 3, 1996", None, "1996-05-03", Some("1996-05-03")),
            ("born 1996-05-03", None, "1996-05-03", Some("1996-05-03")),
            ("party on 3 May 2027", None, "2027-05-03", Some("--05-03")),
            ("born 29 February", None, "--02-29", Some("--02-29")),
            ("birthday 3/5", DMY, "--05-03", Some("--05-03")),
            ("birthday 3/5", DMY, "--03-05", None),
            ("birthday 3/5", MDY, "--03-05", Some("--03-05")),
            ("birthday 3/5", MDY, "--05-03", None),
            ("birthday 3/5", None, "--05-03", None),
            ("birthday 20/5/90", None, "1990-05-20", Some("--05-20")),
            ("Geburtstag 3.5.", None, "--05-03", Some("--05-03")),
            ("her birthday is in May", None, "--05-01", None),
            ("her birthday is tomorrow", None, "--11-17", None),
            ("her birthday is 3 May", None, "3 May", None),
        ] {
            let found = read(text, order, json!({ "birthday": given }));
            assert_eq!(found["birthday"].as_str(), kept, "{text}, {given}");
        }
        let mail = "omar@example.org";
        for (text, kept) in [
            ("write to omar@example.org.", true),
            ("[mail](mailto:omar@example.org)", true),
            ("メールはomar@example.orgです", true),
            ("write to Omar@example.org", false),
            ("write to tomar@example.org", false),
            ("write to omar@example.org.uk", false),
            ("see https://omar@example.org/files", false),
        ] {
            let found = read(text, None, json!({ "email": mail }));
            let want = kept.then(|| json!([{ "type": "email", "value": mail }]));
            assert_eq!(found.get("contacts"), want.as_ref(), "{text}");
        }
        let long = "a very long job ".repeat(10);
        for (text, given, kept) in [
            ("is a Potter from Leeds", "potter", Some("Potter")),
            ("they are potters", "potter", None),
            ("ist Töpferin in Köln", "Töpferin", Some("Töpferin")),
            ("ナディアは陶芸家です", "陶芸家", Some("陶芸家")),
            ("teaches physics", "Physics teacher", None),
            (long.as_str(), long.as_str(), None),
        ] {
            let found = read(text, None, json!({ "job": given }));
            assert_eq!(found["job"].as_str(), kept, "{text}");
        }
        let odd = json!({ "birthday": 503, "email": [mail], "job": 7 });
        assert_eq!(read("7 503 omar@example.org", None, odd), json!({}));
    }

    #[test]
    fn a_detail_given_to_two_people_is_kept_only_when_the_text_says_it_for_both() {
        for (text, kept) in [
            ("Nadia is a potter. Omar called.", false),
            ("Nadia and Omar came, one is a potter.", false),
            ("Nadia is a potter and Omar is a potter.", true),
            ("Nadia is a potter. Omar is a potter too.", true),
            ("Nadia and Omar both work as a potter.", true),
            ("Nadia is a potter. Both like tea, Omar said.", false),
        ] {
            let of = |name: &str| {
                let fields = json!({ "name": name, "job": "potter" });
                fields.as_object().unwrap().clone()
            };
            let (mut nadia, mut omar) = (of("Nadia Petrov"), of("Omar Petrov"));
            own_only(&mut [&mut nadia, &mut omar], text, None);
            assert_eq!(nadia.contains_key("job"), kept, "{text}");
            assert_eq!(omar.contains_key("job"), kept, "{text}");
        }
        let text = "Nadia was born 3 May 1990. Omar came.";
        let born = |name: &str, day: &str| {
            let fields = json!({ "name": name, "birthday": day });
            fields.as_object().unwrap().clone()
        };
        let (mut nadia, mut omar) = (born("Nadia", "1990-05-03"), born("Omar", "--05-03"));
        own_only(&mut [&mut nadia, &mut omar], text, None);
        assert!(!nadia.contains_key("birthday") && !omar.contains_key("birthday"));
        let person = |name: &str, field: &str, value: Value| {
            let fields = json!({ "name": name, field: value });
            fields.as_object().unwrap().clone()
        };
        let mail = json!([{ "type": "email", "value": "o@example.org" }]);
        let text = "Nadia and Omar came on 3 May, his email is o@example.org.";
        for (field, value) in [("contacts", mail), ("birthday", json!("--05-03"))] {
            let mut nadia = person("Nadia", field, value.clone());
            let mut omar = person("Omar", field, value.clone());
            own_only(&mut [&mut nadia, &mut omar], text, None);
            assert!(!nadia.contains_key(field) && !omar.contains_key(field));
            // One person offered by two names keeps it.
            let mut short = person("Omar", field, value.clone());
            let mut full = person("Omar Petrov", field, value);
            own_only(&mut [&mut short, &mut full], text, None);
            assert!(short.contains_key(field) && full.contains_key(field));
        }
    }
}
