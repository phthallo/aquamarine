//! People a note names (G35), and the name matching Commitment catcher
//! (G23) shares. Notes are written fast, so a name may come in any case,
//! with a possessive or with one typo, as `@Maya` or as a `people/<id>`
//! link. Names that are also ordinary words ("Will", "Mark", "May") count
//! only when capitalised away from the start of a sentence.

use crate::typo;

/// A person a line may name: their id and the names they go by (full
/// name, nickname).
#[derive(Debug, Clone, serde::Deserialize)]
pub struct Person {
    pub id: String,
    pub names: Vec<String>,
    /// Names that count only whole: "The Boss" is not "the".
    #[serde(default)]
    pub other_names: Vec<String>,
}

impl Person {
    /// The words of each name, in lower case.
    fn whole(&self) -> impl Iterator<Item = Vec<String>> {
        self.names.iter().chain(&self.other_names).map(|n| parts(n))
    }

    /// The words that name them alone: first names, and other names of one
    /// word.
    fn alone(&self) -> impl Iterator<Item = String> {
        let first = self
            .names
            .iter()
            .filter_map(|n| parts(n).into_iter().next());
        let other = self.other_names.iter().filter_map(|n| match &parts(n)[..] {
            [one] => Some(one.clone()),
            _ => None,
        });
        first.chain(other)
    }
}

fn parts(name: &str) -> Vec<String> {
    name.split_whitespace().map(str::to_lowercase).collect()
}

/// The lines of a Markdown body worth reading: not in code, not headings,
/// quotes, tables or checkbox items (those are tasks already), and not
/// questions. List markers are taken off.
pub fn lines(body: &str) -> Vec<&str> {
    numbered_lines(body).into_iter().map(|(_, l)| l).collect()
}

/// `lines`, each with its index in `body.lines()`.
pub fn numbered_lines(body: &str) -> Vec<(usize, &str)> {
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
        out.push((index, item));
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
pub(crate) struct Word {
    /// Lowercased, curly apostrophes made straight, edge punctuation off.
    pub(crate) text: String,
    pub(crate) from: usize,
    pub(crate) to: usize,
    /// A clause ends after it (".", ";", "!" or a comma).
    pub(crate) ends_clause: bool,
}

pub(crate) fn words(line: &str) -> Vec<Word> {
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

/// The one person whose name starts at `i`, and the index after the name.
/// The longest name wins; a name that fits two people names no one.
pub(crate) fn person_at(words: &[Word], i: usize, people: &[Person]) -> Option<(usize, usize)> {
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
                if len == 1 {
                    person.alone().any(|p| same_name(&window[0].text, &p))
                } else {
                    full_name(person, window)
                }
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
pub(crate) fn named(words: &[Word], people: &[Person]) -> Vec<usize> {
    let mut found = Vec::new();
    for (index, person) in people.iter().enumerate() {
        let full = person.whole().any(|parts| {
            !parts.is_empty()
                && words.windows(parts.len()).any(|w| {
                    w.iter()
                        .zip(&parts)
                        .all(|(word, part)| same_name(&word.text, part))
                })
        });
        let hit = full
            || person
                .alone()
                .any(|name| words.iter().any(|w| same_name(&w.text, &name)));
        if hit {
            found.push(index);
        }
    }
    found
}

pub(crate) fn same_name(word: &str, name: &str) -> bool {
    let word = word.strip_suffix("'s").unwrap_or(word);
    if word == name {
        return true;
    }
    name.chars().count() >= 5
        && typo::distance(word, name, 1) <= 1
        && word.chars().next() == name.chars().next()
}

/// First names that are also everyday words. Alone, they name someone only
/// when capitalised and not at the start of a sentence.
pub const EVERYDAY: &[&str] = &[
    "will", "mark", "may", "june", "april", "august", "bill", "rose", "grace", "hope", "joy",
    "faith", "pat", "rich", "frank", "art", "sue", "dawn", "eve", "ray", "jack", "guy", "max",
    "sky", "summer", "rob", "sandy", "penny", "holly", "ivy", "iris", "lily", "daisy", "amber",
    "ruby", "chase", "hunter", "drew", "gene", "jean", "don", "earl", "glen", "harry", "miles",
    "patience", "carol", "nick", "matt", "bob", "sage", "reed", "wade", "page", "an", "my", "long",
    "young", "king", "love", "star", "sun",
];

/// Day and month names, which a name never matches by a typo: "Friday" is
/// not Frida.
const CALENDAR_WORDS: &[&str] = &[
    "january",
    "february",
    "march",
    "april",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
];

/// First names that are also months: "in May", "May 3" name no one.
const MONTHS: &[&str] = &["may", "june", "april", "august"];
const BEFORE_MONTH: &[&str] = &[
    "in", "of", "since", "until", "till", "by", "from", "early", "late", "mid", "last", "next",
    "this", "every", "before", "after", "through",
];

/// Whether the single word at `i` may stand for the first name `name`.
fn alone_names(line: &str, words: &[Word], i: usize, name: &str) -> bool {
    let word = &words[i];
    if line[..word.from].ends_with('@') {
        return true;
    }
    let written = word.text.as_str();
    let written = written.strip_suffix("'s").unwrap_or(written);
    let capital = line[word.from..].starts_with(|c: char| c.is_uppercase());
    let before = line[..word.from].trim_end();
    let sentence_start = before.is_empty() || before.ends_with(['.', '!', '?', ':']);
    // A typo counts only as a capitalised word inside a sentence, and never
    // for a day or month: "party" is not Patty, nor "Friday" Frida.
    if written != name
        && (!capital
            || sentence_start
            || typo::WEEKDAYS.contains(&written)
            || CALENDAR_WORDS.contains(&written))
    {
        return false;
    }
    // "Mark" may also be a typo of "Marky".
    if !EVERYDAY.contains(&name) && !EVERYDAY.contains(&written) {
        return true;
    }
    if !capital || sentence_start {
        return false;
    }
    if MONTHS.contains(&name) || MONTHS.contains(&written) {
        let after_number = words
            .get(i + 1)
            .is_some_and(|w| w.text.starts_with(|c: char| c.is_ascii_digit()));
        let lead = i > 0 && BEFORE_MONTH.contains(&words[i - 1].text.as_str());
        if after_number || lead {
            return false;
        }
    }
    true
}

/// The ids `people/<id>` links in `line` name.
fn linked(line: &str, people: &[Person]) -> Vec<String> {
    let mut out = Vec::new();
    for (at, _) in line.match_indices("people/") {
        if at > 0
            && line[..at]
                .chars()
                .next_back()
                .is_some_and(|c| c.is_alphanumeric() || c == '-' || c == '_')
        {
            continue;
        }
        let rest = &line[at + "people/".len()..];
        let id: String = rest
            .chars()
            .take_while(|c| c.is_alphanumeric() || *c == '-' || *c == '_')
            .collect();
        if people.iter().any(|p| p.id == id) && !out.contains(&id) {
            out.push(id);
        }
    }
    out
}

/// `line` with inline code and link addresses blanked, so neither names
/// anyone by its words.
fn prose(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut code = false;
    let mut address = false;
    let mut last = ' ';
    for c in line.chars() {
        let blank = if code {
            code = c != '`';
            true
        } else if address {
            address = c != ')';
            true
        } else if c == '`' {
            code = true;
            true
        } else if last == ']' && c == '(' {
            address = true;
            true
        } else {
            false
        };
        last = c;
        if blank {
            // As many spaces as the character's bytes, so offsets hold.
            out.extend(std::iter::repeat_n(' ', c.len_utf8()));
        } else {
            out.push(c);
        }
    }
    out
}

/// The ids of the people `line` mentions, in the order it names them: by a
/// `people/<id>` link, a full name, or a first name or nickname only one
/// of `people` has. A first name two people share names neither.
pub fn mentions(line: &str, people: &[Person]) -> Vec<String> {
    let mut found = linked(line, people);
    let text = prose(line);
    let words = words(&text);
    let mut used = vec![false; words.len()];
    let add = |id: &str, found: &mut Vec<String>| {
        if !found.iter().any(|f| f == id) {
            found.push(id.to_string());
        }
    };
    // Whole names of two or three words first: they settle a shared first
    // name.
    for i in 0..words.len() {
        let Some(len) = (2..=3).rev().find(|&len| {
            words.get(i..i + len).is_some_and(|window| {
                !window[..len - 1].iter().any(|w| w.ends_clause)
                    && people.iter().any(|p| full_name(p, window))
            })
        }) else {
            continue;
        };
        let window = &words[i..i + len];
        let fits: Vec<&Person> = people.iter().filter(|p| full_name(p, window)).collect();
        if let [person] = fits[..] {
            add(&person.id, &mut found);
        }
        used[i..i + len].iter_mut().for_each(|u| *u = true);
    }
    for i in 0..words.len() {
        if used[i] {
            continue;
        }
        let fits: Vec<&Person> = people
            .iter()
            .filter(|p| {
                p.alone().any(|name| {
                    same_name(&words[i].text, &name) && alone_names(&text, &words, i, &name)
                })
            })
            .collect();
        if let [person] = fits[..] {
            add(&person.id, &mut found);
        }
    }
    found
}

/// Whether `window` is one of `person`'s names of as many words.
fn full_name(person: &Person, window: &[Word]) -> bool {
    person.whole().any(|parts| {
        parts.len() == window.len()
            && window
                .iter()
                .zip(&parts)
                .all(|(w, p)| same_name(&w.text, p))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn people() -> Vec<Person> {
        let person = |id: &str, names: &[&str]| Person {
            id: id.into(),
            names: names.iter().map(|n| n.to_string()).collect(),
            other_names: vec![],
        };
        let mut people = vec![
            person("maya", &["Maya Chen"]),
            person("sam", &["Sam Ito", "Sammy"]),
            person("sam2", &["Sam Ng"]),
            person("jordan", &["Jordan Blake"]),
            person("will", &["Will Turner"]),
            person("mark", &["Mark Diaz", "Marky"]),
            person("may", &["May Park"]),
            person("bea", &["Beatrice Moss", "Bea"]),
            person("frida", &["Frida Holm"]),
            person("marco", &["Marco Rossi"]),
            person("patty", &["Patty Lane"]),
            person("an", &["An Tran"]),
        ];
        people[3].other_names = ["The Boss", "JB", "Анна Белл"].map(String::from).into();
        people
    }

    fn read(body: &str) -> Vec<String> {
        lines(body)
            .into_iter()
            .flat_map(|line| mentions(line, &people()))
            .collect()
    }

    #[test]
    fn people_are_found_however_their_names_are_written() {
        let cases: &[(&str, &[&str])] = &[
            ("Lunch with Maya", &["maya"]),
            ("lunch with maya", &["maya"]),
            ("LUNCH WITH MAYA", &["maya"]),
            ("Talked budget with Maya Chen", &["maya"]),
            ("talked budget with maya chen", &["maya"]),
            ("Coffee with Sammy", &["sam"]),
            ("coffee with sammy", &["sam"]),
            ("Beatrice and I went climbing", &["bea"]),
            ("Bea says hi", &["bea"]),
            ("Reviewed Maya's draft", &["maya"]),
            ("Reviewed Maya\u{2019}s draft", &["maya"]),
            ("Reviewed maya's draft", &["maya"]),
            ("Call with Jordon about the lease", &["jordan"]),
            ("call with Jordna about the lease", &["jordan"]),
            ("Lunch with Jordan's team", &["jordan"]),
            ("Dinner with Frida on Friday", &["frida"]),
            ("Walk with Marco in March", &["marco"]),
            ("Lunch with @Maya", &["maya"]),
            ("lunch with @maya", &["maya"]),
            ("Lunch with [@Maya](aquamarine:people/maya)", &["maya"]),
            ("see people/maya for the notes", &["maya"]),
            ("Lunch with [@M](aquamarine:people/sam2)", &["sam2"]),
            ("Met Sam Ito about the venue", &["sam"]),
            ("Met sam ng about the venue", &["sam2"]),
            ("Met Sam Ito and Sam Ng", &["sam", "sam2"]),
            ("Lunch with Maya, then Jordan", &["maya", "jordan"]),
            ("Talked to Will about the move", &["will"]),
            ("Asked Mark for the keys", &["mark"]),
            ("Lunch with Marky", &["mark"]),
            ("Long call with May today", &["may"]),
            ("Will Turner called", &["will"]),
            ("will turner called", &["will"]),
            ("Coffee with @will", &["will"]),
            ("Lunch with An and Patty", &["an", "patty"]),
            ("Asked the boss for the keys", &["jordan"]),
            ("lunch with jb", &["jordan"]),
            ("Обед: Анна Белл", &["jordan"]),
        ];
        for (line, want) in cases {
            assert_eq!(read(line), *want, "{line:?}");
        }
    }

    #[test]
    fn words_that_only_look_like_names_name_no_one() {
        let cases = [
            "Sam called about the venue",
            "Asked the team about boss fights",
            "Обед: Анна",
            "sam called about the venue",
            "Will call the bank tomorrow",
            "I will call the bank tomorrow",
            "will call the bank",
            "Mark the invoice as paid",
            "mark it done",
            "We may move the launch",
            "May was a busy month",
            "Back in May we moved",
            "Due May 3",
            "Budget review in may",
            "Mayan ruins documentary",
            "the people/unknown page",
            "call with jordna about the lease",
            "Jordna called about the lease",
            "Booked it for Friday",
            "Notes from the March offsite",
            "Big party tonight",
            "Party tonight at mine",
            "An idea for the launch",
            "Planned an offsite",
            "`Maya` is the code name",
            "see [the plan](aquamarine:pages/maya)",
        ];
        for line in cases {
            assert_eq!(read(line), Vec::<String>::new(), "{line:?}");
        }
    }

    #[test]
    fn code_quotes_and_headings_are_not_read() {
        let body = "# Lunch with Maya\n> Lunch with Maya\n```\nLunch with Maya\n```\n    Lunch with Maya\n\
            ## Notes\nLunch with Jordan\n";
        assert_eq!(read(body), ["jordan"]);
    }
}
