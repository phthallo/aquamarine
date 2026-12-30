//! People a note names (G35), and the name matching Commitment catcher
//! (G23) shares. Notes are written fast, so a name may come in any case,
//! with a possessive or with one typo, as `@Maya` or as a `people/<id>`
//! link. Names that are also ordinary words ("Will", "Mark", "May") count
//! only when capitalised away from the start of a sentence.

use std::collections::HashMap;

use crate::typo;

/// Lower case, without accents, so "José" and "jose" are one name.
pub fn fold(text: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    use unicode_normalization::char::is_combining_mark;
    text.nfd()
        .filter(|c| !is_combining_mark(*c))
        .flat_map(char::to_lowercase)
        .collect()
}

/// The member `name` names: the one with that full name, or else the one
/// with that first name. A name two members share names nobody.
pub fn member_named<'a, M>(
    members: &'a [M],
    name_of: impl Fn(&M) -> &str,
    name: &str,
) -> Option<&'a M> {
    let words = |name: &str| fold(&name.split_whitespace().collect::<Vec<_>>().join(" "));
    let name = words(name);
    if name.is_empty() {
        return None;
    }
    let only = |matches: &dyn Fn(&M) -> bool| {
        let mut found = members.iter().filter(|m| matches(m));
        found.next().filter(|_| found.next().is_none())
    };
    let first = |m: &M| fold(name_of(m).split_whitespace().next().unwrap_or_default());
    only(&|m| words(name_of(m)) == name).or_else(|| only(&|m| first(m) == name))
}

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

/// People with the words of their names in lower case, split once for all
/// the words of a line.
pub(crate) struct Names {
    people: Vec<Split>,
    /// The words of the longest name.
    longest: usize,
    /// The first words of all names, by their first letters.
    firsts: HashMap<char, Vec<String>>,
}

struct Split {
    names: Vec<Vec<String>>,
    other_names: Vec<Vec<String>>,
}

impl Names {
    pub(crate) fn new(people: &[Person]) -> Self {
        let split = |names: &[String]| -> Vec<Vec<String>> {
            let words = |name: &String| name.split_whitespace().map(str::to_lowercase).collect();
            names.iter().map(words).collect()
        };
        let people: Vec<Split> = people
            .iter()
            .map(|p| Split {
                names: split(&p.names),
                other_names: split(&p.other_names),
            })
            .collect();
        let all = people
            .iter()
            .flat_map(|p| p.names.iter().chain(&p.other_names));
        let longest = all.clone().map(Vec::len).max().unwrap_or(0);
        let mut firsts: HashMap<char, Vec<String>> = HashMap::new();
        for first in all.filter_map(|name| name.first()) {
            if let Some(letter) = first.chars().next() {
                firsts.entry(letter).or_default().push(first.clone());
            }
        }
        Self {
            people,
            longest,
            firsts,
        }
    }

    /// Whether a name can start with `word`, which rules out most words of a
    /// text before each person is looked at.
    fn starts(&self, word: &Word) -> bool {
        let letter = word.text.chars().next();
        let firsts = letter.and_then(|letter| self.firsts.get(&letter));
        firsts.is_some_and(|firsts| firsts.iter().any(|first| same_name(&word.text, first)))
    }

    /// The people `window` names whole, by index.
    fn whole(&self, window: &[Word]) -> Vec<usize> {
        let one_of = |names: &[Vec<String>], same: fn(&str, &str) -> bool| {
            names.iter().any(|name| {
                name.len() == window.len()
                    && window.iter().zip(name).all(|(w, part)| same(&w.text, part))
            })
        };
        self.named_by(
            |p| one_of(&p.names, same_name),
            |names, same| one_of(names, same),
        )
    }

    /// The people that `word` names alone, by index: by a first name, or by
    /// another name of one word. `may` says whether it can stand for one.
    fn alone(&self, word: &Word, may: impl Fn(&str) -> bool) -> Vec<usize> {
        self.named_by(
            |p| {
                let mut first = p.names.iter().filter_map(|name| name.first());
                first.any(|name| same_name(&word.text, name) && may(name))
            },
            |names, same| {
                names.iter().any(|name| match &name[..] {
                    [one] => same(&word.text, one) && may(one),
                    _ => false,
                })
            },
        )
    }

    /// The people `own` accepts and those with an other name that `one_of`
    /// finds. Other names don't count when the words are somebody's whole
    /// own name to the letter.
    fn named_by(
        &self,
        own: impl Fn(&Split) -> bool,
        one_of: impl Fn(&[Vec<String>], fn(&str, &str) -> bool) -> bool,
    ) -> Vec<usize> {
        let taken = self.people.iter().any(|p| one_of(&p.names, exactly));
        let named = |p: &Split| own(p) || (!taken && one_of(&p.other_names, same_name));
        (0..self.people.len())
            .filter(|&index| named(&self.people[index]))
            .collect()
    }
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
pub(crate) fn person_at(words: &[Word], i: usize, people: &Names) -> Option<(usize, usize)> {
    let (fits, len) = (2..=people.longest)
        .rev()
        .filter_map(|len| Some((people.whole(window(words, i, len)?), len)))
        .find(|(fits, _)| !fits.is_empty())
        .or_else(|| Some((people.alone(words.get(i)?, |_| true), 1)))?;
    match fits[..] {
        [person] => Some((person, i + len)),
        _ => None,
    }
}

/// The `len` words from `i` on, if no clause ends between them.
fn window(words: &[Word], i: usize, len: usize) -> Option<&[Word]> {
    let window = words.get(i..i + len)?;
    (!window[..len - 1].iter().any(|w| w.ends_clause)).then_some(window)
}

/// The people a word span names, by index into `people`: a whole name, or
/// one of its words (a first name), matched in any case, possessive "'s"
/// taken off. A name of 5 or more letters also matches with one typo.
pub(crate) fn named(words: &[Word], people: &Names) -> Vec<usize> {
    let mut found: Vec<usize> = (2..=people.longest)
        .flat_map(|len| words.windows(len))
        .flat_map(|window| people.whole(window))
        .chain(words.iter().flat_map(|word| people.alone(word, |_| true)))
        .collect();
    found.sort_unstable();
    found.dedup();
    found
}

fn exactly(word: &str, name: &str) -> bool {
    word.strip_suffix("'s").unwrap_or(word) == name
}

pub(crate) fn same_name(word: &str, name: &str) -> bool {
    if exactly(word, name) {
        return true;
    }
    let word = word.strip_suffix("'s").unwrap_or(word);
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

/// Words of a text that may name people, by index: more than one where the name
/// fits several.
pub(crate) struct Place {
    pub(crate) from: usize,
    pub(crate) to: usize,
    pub(crate) fits: Vec<usize>,
}

/// The names in `text`, whole ones first.
pub(crate) fn placed(text: &str, names: &Names) -> Vec<Place> {
    let words = words(text);
    let mut used = vec![false; words.len()];
    let mut found = Vec::new();
    let starts: Vec<bool> = words.iter().map(|word| names.starts(word)).collect();
    // Names of several words first: they settle a shared first name.
    for i in (0..words.len()).filter(|&i| starts[i]) {
        let longest = (2..=names.longest).rev().find_map(|len| {
            let fits = names.whole(window(&words, i, len)?);
            (!fits.is_empty()).then_some((fits, len))
        });
        if let Some((fits, len)) = longest {
            used[i..i + len].iter_mut().for_each(|u| *u = true);
            let (from, to) = (words[i].from, words[i + len - 1].to);
            found.push(Place { from, to, fits });
        }
    }
    for i in (0..words.len()).filter(|&i| starts[i] && !used[i]) {
        let fits = names.alone(&words[i], |name| alone_names(text, &words, i, name));
        if !fits.is_empty() {
            let (from, to) = (words[i].from, words[i].to);
            found.push(Place { from, to, fits });
        }
    }
    found
}

/// The ids of the people `line` mentions, in the order it names them: by a
/// `people/<id>` link, a whole name, or a first name or nickname only one
/// of `people` has. A first name two people share names neither, and a whole
/// name of one is not another's other name.
pub fn mentions(line: &str, people: &[Person]) -> Vec<String> {
    let mut found = linked(line, people);
    for place in placed(&prose(line), &Names::new(people)) {
        if let [person] = place.fits[..]
            && !found.contains(&people[person].id)
        {
            found.push(people[person].id.clone());
        }
    }
    found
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
            person("noor", &["Noor Aziz"]),
        ];
        people[3].other_names = ["The Boss", "JB", "Анна Белл", "The Old Boss Lady"]
            .map(String::from)
            .into();
        // The own names of others here, and Patty's with a typo.
        people[4].other_names = ["Maya Chen", "Sammy", "Patti Lane", "Noor"]
            .map(String::from)
            .into();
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
            ("Met the old boss lady today", &["jordan"]),
            ("Lunch with Maya Chen", &["maya"]),
            ("Lunch with sammy", &["sam"]),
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
            "Asked the old boss about it",
            // Part of one's own name and another's whole other name, and one
            // that is one's own only with a typo.
            "Lunch with Noor",
            "Lunch with Patti Lane",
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
