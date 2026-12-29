//! What of the note titled "Memory" goes with a request. A short note goes
//! whole. Of a longer one, the text above its first heading and the lines
//! that state a rule always go, and the sections that share words with the
//! request go beside it. The server picks from a note it can read, and the
//! app from an end-to-end encrypted one, through `aquamarine-wasm`.
use std::collections::HashSet;
use std::ops::Range;
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::note_search::{Query, Scan, folded};
use crate::note_write::{OUTLINE_TITLE_CHARS, code_lines, headings};
use crate::typo;

/// The most of the note that goes with every request, in characters.
pub const ALWAYS_LIMIT: usize = 2_000;
/// The most of its sections that go with one request besides.
pub const PICKED_LIMIT: usize = 2_000;
/// A section over this is picked in parts.
const PART: usize = 1_000;
/// How long a part of a paragraph is that is too long for any part.
const CHUNK: usize = 500;
/// A line over this gives only its sentences that state a rule.
const RULE_LINE: usize = 300;
/// The most headings listed as left out.
const LISTED: usize = 30;
/// Room kept for the sentence that says what did not fit.
const NOTICE: usize = 120;
/// Room kept for that list in [`fitted`].
const LIST_ROOM: usize = 500;

/// The sections of a long note that go with one request.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Picked {
    /// Each under its heading lines, in the order of the note.
    pub sections: Vec<String>,
    /// The headings of sections not sent, or sent in part. A long one is cut
    /// as the outline of `notes_get` cuts it, which that tool takes back.
    pub left_out: Vec<String>,
    /// How many more such headings there are.
    pub more: usize,
    /// Text without a heading of its own is left out too.
    pub unnamed: bool,
}

/// A record link in a note, `[label](aquamarine:<ext>/<id>)`.
static RECORD_LINK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\[([^\]\n]*)\]\(aquamarine:[a-z0-9][a-z0-9-]{1,63}/[A-Za-z0-9_-]{1,64}\)").unwrap()
});

/// `text` with record links cut to their labels, so that their addresses
/// don't use up a limit.
pub fn without_links(text: &str) -> String {
    RECORD_LINK.replace_all(text, "$1").into_owned()
}

fn length(text: &str) -> usize {
    text.chars().count()
}

/// A paragraph, list item or code block, or a part of a long paragraph.
struct Unit {
    text: String,
    /// What is between it and the unit before.
    gap: String,
    /// What it says as a rule, if it states one.
    rule: Option<Rule>,
}

struct Rule {
    text: String,
    safety: bool,
    /// The rule is all that the unit says.
    whole: bool,
}

struct Section<'a> {
    /// The headings above it and its own, as written and as text.
    lines: Vec<&'a str>,
    path: Vec<&'a str>,
    units: Vec<Unit>,
}

/// The list marker that starts `line`: its indent and its length with it.
fn marker(line: &str) -> Option<(usize, usize)> {
    let text = line.trim_start();
    let indent = line.len() - text.len();
    let digits = text.bytes().take_while(u8::is_ascii_digit).count();
    let mark = match digits {
        0 if text.starts_with(['-', '*', '+']) => 1,
        1..=9 if text[digits..].starts_with(['.', ')']) => digits + 1,
        _ => return None,
    };
    let rest = &text[mark..];
    (rest.is_empty() || rest.starts_with([' ', '\t'])).then_some((indent, indent + mark))
}

/// The line ranges of the units in `within`, and whether each is a list item.
/// A nested item is part of the one it is under.
fn blocks(lines: &[&str], code: &[bool], within: Range<usize>) -> Vec<(Range<usize>, bool)> {
    let blank = |at: usize| lines[at].trim().is_empty();
    let mut found = Vec::new();
    let mut at = within.start;
    while at < within.end {
        if blank(at) && !code[at] {
            at += 1;
            continue;
        }
        let start = at;
        at += 1;
        let item = marker(lines[start]).filter(|_| !code[start]);
        if code[start] {
            while at < within.end && code[at] {
                at += 1;
            }
        } else if let Some((indent, _)) = item {
            while at < within.end {
                let next = (at..within.end).find(|n| code[*n] || !blank(*n));
                let Some(next) = next else { break };
                let deep = lines[next].len() - lines[next].trim_start().len() > indent;
                let another = !code[next] && marker(lines[next]).is_some_and(|(i, _)| i <= indent);
                if another || (next > at || code[next]) && !deep {
                    break;
                }
                at = next + 1;
            }
        } else {
            while at < within.end && !blank(at) && !code[at] && marker(lines[at]).is_none() {
                at += 1;
            }
        }
        found.push((start..at, item.is_some()));
    }
    found
}

/// `text` in parts of at most `CHUNK` characters, cut after a line, a sentence
/// or a word where one ends in the second half of the part.
fn chunks(text: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut rest = text;
    while let Some((most, _)) = rest.char_indices().nth(CHUNK) {
        let head = &rest[..most];
        let ends = ["\n", ". ", "! ", "? ", " "];
        let mut ends = ends.iter().filter_map(|end| head.rfind(end));
        let end = ends.find(|at| *at > most / 2).map_or(most, |at| at + 1);
        parts.push(&rest[..end]);
        rest = &rest[end..];
    }
    parts.push(rest);
    parts
}

fn sections(text: &str) -> Vec<Section<'_>> {
    let lines: Vec<&str> = text.lines().collect();
    let code = code_lines(&lines);
    let heads = headings(&lines);
    let mut out = Vec::new();
    let mut above: Vec<(usize, usize, &str)> = Vec::new();
    let first = heads.first().map_or(lines.len(), |(at, ..)| *at);
    let starts = std::iter::once((0, None)).chain(heads.iter().map(|h| (h.0 + 1, Some(*h))));
    let ends = std::iter::once(first).chain(heads.iter().skip(1).map(|h| h.0));
    for ((start, head), end) in starts.zip(ends.chain([lines.len()])) {
        if let Some(head) = head {
            above.retain(|(_, level, _)| *level < head.1);
            above.push(head);
        }
        let path: Vec<&str> = above.iter().map(|(_, _, title)| *title).collect();
        let ruled = path.iter().find_map(|title| heading_rules(title));
        let mut units: Vec<Unit> = Vec::new();
        let mut last = start;
        // "Never:" on a line of its own is about the items below it.
        let mut leads: Option<(String, bool)> = None;
        for (at, item) in blocks(&lines, &code, start..end) {
            let whole = lines[at.clone()].join("\n");
            let gap = "\n".repeat(at.start - last + 1);
            last = at.end;
            let mut rule = if code[at.start] {
                None
            } else {
                rule_of(&lines[at.clone()], ruled)
            };
            if let Some((lead, safety)) = leads.take().filter(|_| item) {
                let said = plain(&lines[at.clone()]);
                rule = Some(Rule {
                    text: format!("{lead} {said}"),
                    safety,
                    whole: true,
                });
                leads = Some((lead, safety));
            } else if !item
                && let Some(rule) = &rule
                && rule.text.ends_with(':')
            {
                leads = Some((rule.text.clone(), rule.safety));
            }
            if item || length(&whole) <= PICKED_LIMIT {
                units.push(Unit {
                    text: whole,
                    gap,
                    rule,
                });
                continue;
            }
            for (n, part) in chunks(&whole).into_iter().enumerate() {
                units.push(Unit {
                    text: part.into(),
                    gap: if n == 0 { gap.clone() } else { String::new() },
                    rule: rule_of(&part.lines().collect::<Vec<_>>(), ruled),
                });
            }
        }
        out.push(Section {
            lines: above.iter().map(|(at, ..)| lines[*at]).collect(),
            path,
            units,
        });
    }
    out
}

/// `lines` as one line, without the marks that start a list item or a quote.
fn plain(lines: &[&str]) -> String {
    let texts = lines.iter().map(|line| {
        let mut text = line.trim_start().trim_start_matches(['>', ' ']);
        if let Some((_, end)) = marker(text) {
            text = text[end..].trim_start();
        }
        let boxes = ["[ ] ", "[x] ", "[X] "];
        let unboxed = boxes.iter().find_map(|mark| text.strip_prefix(mark));
        unboxed.unwrap_or(text).trim()
    });
    let texts: Vec<&str> = texts.filter(|text| !text.is_empty()).collect();
    texts.join(" ")
}

/// The rule that a unit states. `ruled`: its section's heading says that all
/// of it is rules, and whether they are safety facts.
fn rule_of(lines: &[&str], ruled: Option<bool>) -> Option<Rule> {
    let whole = plain(lines);
    if let Some(safety) = ruled.filter(|_| !whole.is_empty()) {
        return Some(Rule {
            text: whole,
            safety,
            whole: true,
        });
    }
    // A nested item can be the rule, or say what its parent forbids.
    let safety = states_rule(&whole)?;
    if length(&whole) <= RULE_LINE {
        return Some(Rule {
            text: whole,
            safety,
            whole: true,
        });
    }
    let said: Vec<&str> = sentences(&whole)
        .into_iter()
        .filter(|sentence| states_rule(sentence).is_some())
        .collect();
    Some(Rule {
        text: said.join(" "),
        safety,
        whole: false,
    })
}

fn sentences(text: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut from = 0;
    for (at, c) in text.char_indices() {
        let next = text[at + c.len_utf8()..].chars().next();
        if matches!(c, '.' | '!' | '?' | ';' | '\n') && next.is_none_or(char::is_whitespace) {
            out.push(text[from..at + c.len_utf8()].trim());
            from = at + c.len_utf8();
        }
    }
    out.push(text[from..].trim());
    out.retain(|sentence| !sentence.is_empty());
    out
}

/// The words of `text` in lower case without apostrophes. A compound such as
/// "must-see" stays one word.
pub fn words(text: &str) -> Vec<String> {
    folded(text)
        .replace('\'', "")
        .split(|c: char| !(c.is_alphanumeric() || c == '-'))
        .map(|word| word.trim_matches('-').to_string())
        .filter(|word| !word.is_empty())
        .collect()
}

const NEVER: &[&str] = &[
    "never", "nver", "nevr", "neevr", "nevre", "nevver", "neverr", "nvr",
];
const DONT: &[&str] = &["dont", "dotn", "donot", "dnot", "dnt"];
const MUST: &[&str] = &["must", "msut", "muts", "mustt"];
const MUST_NOT: &[&str] = &["mustnt", "msutnt", "shouldnt", "shoudnt"];
const CANNOT: &[&str] = &["cannot", "cant", "canot", "cannnot"];
/// Conditions that a slip about them can harm. Each also matches misspelt by
/// one letter.
const SAFETY: &[&str] = &[
    "allergic",
    "allergy",
    "allergies",
    "anaphylactic",
    "anaphylaxis",
    "celiac",
    "coeliac",
    "epipen",
    "intolerance",
    "intolerant",
];
/// What makes "never" and "always" tell of the past: "I've never been".
const TELLS_BEFORE: &[&str] = &[
    "had", "has", "have", "ive", "theyve", "was", "were", "weve", "youve",
];
const TELLS_AFTER: &[&str] = &[
    "been", "came", "did", "felt", "found", "gave", "got", "had", "kept", "knew", "made", "mind",
    "said", "saw", "thought", "told", "took", "was", "went", "were",
];
/// What makes "always" say no such thing: "not always", "as always".
const NOT_QUITE: &[&str] = &[
    "almost", "as", "didnt", "doesnt", "dont", "isnt", "nearly", "not",
];
/// "I don't know" and the like forbid nothing.
const NO_ORDER: &[&str] = &[
    "care", "get", "have", "know", "live", "mind", "own", "remember", "see", "seem", "think",
];
const CONSUMES: &[&str] = &["do", "drink", "eat", "have", "take", "work"];
/// "No news from Priya yet" and the like forbid nothing.
const NO_NEWS: &[&str] = &[
    "answer", "change", "changes", "doubt", "idea", "longer", "luck", "news", "one", "problem",
    "problems", "reply", "update", "updates", "word", "worries",
];
/// What a line that starts with "Only" or "Not" orders.
const ORDERED: &[&str] = &[
    "add", "after", "before", "book", "buy", "call", "during", "email", "file", "in", "on", "plan",
    "put", "schedule", "send", "until", "use",
];

/// Whether `text` states a rule (never, always, don't, must and the like) or
/// a safety fact (an allergy), and then whether it is a safety fact. It reads
/// English only, and prefers a sentence too many to a rule too few.
pub fn states_rule(text: &str) -> Option<bool> {
    let mut found = None;
    for sentence in sentences(text) {
        if !sentence.ends_with('?')
            && let Some(safety) = sentence_rule(&words(sentence))
        {
            found = Some(safety || found == Some(true));
        }
    }
    found
}

fn is_safety(word: &str) -> bool {
    SAFETY.iter().any(|known| {
        word == *known || word.starts_with(&known[..1]) && typo::distance(word, known, 1) <= 1
    })
}

fn sentence_rule(words: &[String]) -> Option<bool> {
    if words.iter().any(|word| is_safety(word)) {
        return Some(true);
    }
    (0..words.len()).any(|n| orders(words, n)).then_some(false)
}

/// Whether word `n` of a sentence makes a rule of it. That goes by the word
/// before it and the two after it.
fn orders(words: &[String], n: usize) -> bool {
    let at = |n: usize| words.get(n).map_or("", String::as_str);
    let before = n.checked_sub(1).map_or("", at);
    let after = at(n + 1);
    let told = || {
        TELLS_BEFORE.contains(&before)
            || TELLS_AFTER.contains(&after)
            || after.ends_with("ed") && !after.ends_with("eed")
    };
    // "do not", "must not" and the like as one word.
    let not = after == "not";
    let then = if not { at(n + 2) } else { after };
    match at(n) {
        word if NEVER.contains(&word) => !told() && before != "than",
        word if word.starts_with('a')
            && word != "aways"
            && typo::distance(word, "always", 1) <= 1 =>
        {
            !told() && !NOT_QUITE.contains(&before)
        }
        word if DONT.contains(&word) => !NO_ORDER.contains(&after),
        "do" if not => !NO_ORDER.contains(&then),
        "should" if not => then != "have",
        word if MUST_NOT.contains(&word) => after != "have",
        word if MUST.contains(&word) => {
            let guess = after == "be" && ["a", "an", "the"].contains(&at(n + 2));
            before != "a" && after != "have" && !after.is_empty() && !guess
        }
        word if CANNOT.contains(&word) => CONSUMES.contains(&after) && at(n + 2) != "been",
        "can" if not => CONSUMES.contains(&then),
        "avoid" => before != "to" && !after.is_empty(),
        "make" | "be" => after == "sure" && (n == 0 || before == "please"),
        "no" if n == 0 => !after.is_empty() && !NO_NEWS.contains(&after),
        "no" => before == "under" && after == "circumstances",
        "only" | "not" if n == 0 => ORDERED.contains(&after),
        _ => false,
    }
}

/// Whether a rule of these `words` forbids something, or else asks for it.
pub fn forbids(words: &[String]) -> bool {
    let lists = [NEVER, DONT, MUST_NOT, CANNOT, &["avoid", "no", "not"]];
    words
        .iter()
        .any(|word| lists.iter().any(|list| list.contains(&word.as_str())))
}

/// The first words of a heading that says so.
const STARTS_RULES: [&str; 4] = ["always", "donts", "never", "rules"];

/// Whether a heading says that all under it is rules, and then whether they
/// are safety facts: "Allergies", "Rules", "Never do".
fn heading_rules(title: &str) -> Option<bool> {
    let words = words(title);
    if words.iter().any(|word| is_safety(word)) {
        return Some(true);
    }
    let last = words.last().is_some_and(|word| word == "rules");
    let first = words.first();
    (last || first.is_some_and(|word| STARTS_RULES.contains(&word.as_str()))).then_some(false)
}

/// The rules that `text` states, each in its own words. One under a heading
/// that forbids, "Never" or "Don'ts", says so itself.
pub fn rules(text: &str) -> Vec<String> {
    let mut rules = Vec::new();
    for section in sections(text) {
        let banned = section.path.iter().any(|title| {
            let words = words(title);
            matches!(words.first().map(String::as_str), Some("never" | "donts"))
        });
        for rule in section.units.iter().filter_map(|unit| unit.rule.as_ref()) {
            rules.push(match banned {
                true => format!("Never: {}", rule.text),
                false => rule.text.clone(),
            });
        }
    }
    rules
}

/// What always goes of a long note, and which of its parts that covers.
struct Always {
    text: String,
    /// How many units of the opening it has.
    opening: usize,
    /// The section and unit of each rule it has in full.
    rules: HashSet<(usize, usize)>,
}

fn always_of(sections: &[Section]) -> Always {
    const LEAD: &str = "Rules and safety facts from the rest of the note:";
    let mut rules: Vec<((usize, usize), bool, String)> = Vec::new();
    for (s, section) in sections.iter().enumerate() {
        for (u, unit) in section.units.iter().enumerate() {
            if let Some(rule) = &unit.rule {
                let line = match section.path.last() {
                    Some(title) if !title.is_empty() => format!("\n- {title}: {}", rule.text),
                    _ => format!("\n- {}", rule.text),
                };
                rules.push(((s, u), rule.safety, line));
            }
        }
    }
    let opening = &sections[0].units;
    let room = ALWAYS_LIMIT - NOTICE - length(LEAD) - 2;
    // A rule gives way to nothing but another rule, so the opening gets what
    // the rules leave. One in a part of it that goes needs no line.
    let mut used: usize = rules.iter().map(|(_, _, line)| length(line)).sum();
    let mut kept = 0;
    let mut text = String::new();
    for (u, unit) in opening.iter().enumerate() {
        let own = rules.iter().find(|(at, ..)| *at == (0, u));
        let own = own.map_or(0, |(_, _, line)| length(line));
        let gap = if u == 0 { "" } else { unit.gap.as_str() };
        let more = length(gap) + length(&unit.text);
        if used - own + more > room {
            break;
        }
        used = used - own + more;
        text = text + gap + &unit.text;
        kept = u + 1;
    }
    rules.retain(|((s, u), ..)| *s > 0 || *u >= kept);
    rules.sort_by_key(|(_, safety, _)| !safety);
    let mut left = room.saturating_sub(length(&text));
    let mut lines = String::new();
    let (mut have, mut dropped) = (HashSet::new(), 0);
    for (at, _, line) in &rules {
        match left.checked_sub(length(line)) {
            Some(rest) => {
                left = rest;
                lines += line;
                let rule = sections[at.0].units[at.1].rule.as_ref();
                if rule.is_some_and(|rule| rule.whole) {
                    have.insert(*at);
                }
            }
            None => dropped += 1,
        }
    }
    if !lines.is_empty() {
        let gap = if text.is_empty() { "" } else { "\n\n" };
        text = format!("{text}{gap}{LEAD}{lines}");
    }
    let mut notes = Vec::new();
    if kept < opening.len() {
        notes.push("the rest of the note's opening text".to_string());
    }
    if dropped > 0 {
        let lines = if dropped == 1 { "line" } else { "lines" };
        notes.push(format!("{dropped} more {lines} with a rule"));
    }
    if !notes.is_empty() {
        let gap = if text.is_empty() { "" } else { "\n\n" };
        text = format!(
            "{text}{gap}[Left out for lack of room: {}.]",
            notes.join(", ")
        );
    }
    Always {
        text,
        opening: kept,
        rules: have,
    }
}

/// A line that can be taken out or reworded by itself: no heading, code,
/// quote, table or checkbox, no part of a longer paragraph, nothing under it
/// that belongs to it, and nothing around it that makes a rule of it.
pub struct Line<'a> {
    /// As the note has it, without its line ending.
    pub text: &'a str,
    /// Without its list mark.
    pub said: String,
    /// The headings above it.
    pub path: Vec<&'a str>,
    /// The items it is nested in and the nearest text above it, or above its
    /// list, in any form and also over blank lines. The closest comes last.
    pub under: Vec<&'a str>,
    /// For a list item, the line that ended what was before its list, and the
    /// item it is nested in.
    list: Option<(Option<usize>, Option<usize>)>,
    /// Its place among the note's lines, from 0.
    pub at: usize,
}

impl Line<'_> {
    pub fn is_item(&self) -> bool {
        self.list.is_some()
    }
}

/// Whether `text`, above a line, can make a rule of it.
fn rules_below(text: &str) -> bool {
    let mut above = Above::default();
    above.add(text);
    above.rules()
}

/// Whether one of `words` is enough to make a rule of what is below them, as a
/// heading or a lead is often too short to state a rule.
fn word_rules_below(words: &[String]) -> bool {
    const WORDS: &[&str] = &[
        "avoid",
        "boundaries",
        "dont",
        "donts",
        "limits",
        "must",
        "never",
        "no",
        "not",
        "nots",
        "only",
        "rule",
        "rules",
    ];
    let mut parts = words.iter().flat_map(|word| word.split('-'));
    parts.any(|word| WORDS.contains(&word)) || words.iter().any(|word| is_safety(word))
}

/// A text that grows line by line, and whether it can make a rule of what is
/// below it. Each line is read once, however long the text gets.
#[derive(Default)]
struct Above {
    /// All of the text, while it is only marks that start an item.
    marks: String,
    /// Whether a word came.
    begun: bool,
    /// Whether a word or a sentence that has ended makes a rule. More text
    /// doesn't change that.
    ruled: bool,
    /// The words of the last sentence, if it goes on.
    open: Vec<String>,
    /// How many of them have the two words after them that [`orders`] looks
    /// at, and whether one of those makes a rule of the sentence.
    read: usize,
    orders: bool,
}

impl Above {
    /// Adds a line, after which the text is read as [`plain`] gives it.
    fn add(&mut self, said: &str) {
        if self.begun {
            return self.say(said);
        }
        self.marks = format!("{} {said}", self.marks);
        let text = plain(&[&self.marks]);
        // The next line can still make a checkbox of this.
        if !["", "[ ]", "[x]", "[X]"].contains(&text.as_str()) {
            self.say(&text);
        }
    }

    fn say(&mut self, text: &str) {
        for sentence in sentences(text) {
            let said = words(sentence);
            if let (false, Some(first)) = (self.begun, said.first()) {
                self.ruled |= STARTS_RULES.contains(&first.as_str());
                self.begun = true;
            }
            self.ruled |= word_rules_below(&said);
            self.open.extend(said);
            if sentence.ends_with(['.', '!', '?', ';']) {
                self.ruled |= !sentence.ends_with('?') && self.open_rules();
                self.open.clear();
                (self.read, self.orders) = (0, false);
            }
        }
        while self.read + 2 < self.open.len() {
            self.orders |= orders(&self.open, self.read);
            self.read += 1;
        }
    }

    fn open_rules(&self) -> bool {
        self.orders || (self.read..self.open.len()).any(|n| orders(&self.open, n))
    }

    fn rules(&self) -> bool {
        self.ruled || self.open_rules()
    }
}

/// The lines of `note` that can be changed one by one, in its order.
pub fn lines(note: &str) -> Vec<Line<'_>> {
    let placed = placed(note, |_, _| false, true).into_iter();
    let free = placed.filter_map(|(line, alone, ruled)| (alone && !ruled).then_some(line));
    free.collect()
}

/// As [`lines`], with those that something around them makes a rule of.
/// `ends`: whether a line of a paragraph ends what it says before the next.
pub fn alone(text: &str, ends: impl Fn(&str, &str) -> bool) -> Vec<Line<'_>> {
    let placed = placed(text, ends, false).into_iter();
    placed
        .filter_map(|(line, alone, _)| alone.then_some(line))
        .collect()
}

/// The lines of `note` that say something in its own words, with where they
/// stand: no heading, code, quote, table or HTML.
pub fn said(note: &str) -> Vec<Line<'_>> {
    let mut lines = texts(note);
    lines.retain(|line| !line.text.trim_start().starts_with(['>', '|', '<', '#']));
    lines
}

/// The lines of `note` with text, quotes, tables and HTML too, but no heading
/// or code.
pub fn texts(note: &str) -> Vec<Line<'_>> {
    let placed = placed(note, |_, _| false, false).into_iter();
    placed.map(|(line, ..)| line).collect()
}

/// Each line of `note` with text that is no heading or code, whether it stands
/// by itself, and whether something around it makes a rule of it. The last is
/// looked for only with `rules`, as it takes the most time.
fn placed(
    note: &str,
    ends: impl Fn(&str, &str) -> bool,
    rules: bool,
) -> Vec<(Line<'_>, bool, bool)> {
    let lines: Vec<&str> = note.lines().collect();
    let code = code_lines(&lines);
    let heads = headings(&lines);
    let from = crate::markdown::scan::frontmatter_len(note).unwrap_or(0);
    let from = note[..from].lines().count();
    let indent = |at: usize| lines[at].len() - lines[at].trim_start().len();
    let blank = |at: usize| lines[at].trim().is_empty();
    let heading = |at: usize| heads.binary_search_by_key(&at, |(line, ..)| *line).ok();
    let head = |at: usize| heading(at).is_some();
    let plain_text =
        |at: usize| !code[at] && !blank(at) && !head(at) && marker(lines[at]).is_none();
    // Whether the text of line `at` goes on in the next one.
    let goes_on = |at: usize| {
        at + 1 < lines.len()
            && !code[at]
            && !blank(at)
            && !head(at)
            && plain_text(at + 1)
            && !ends(lines[at], lines[at + 1])
    };
    let mut out = Vec::new();
    let mut above: Vec<(usize, &str)> = Vec::new();
    // The last text that is no list item, and the last of any kind.
    let (mut lead, mut last) = (None, None);
    let mut items: Vec<usize> = Vec::new();
    let mut ended = None;
    // The paragraph or item before, and whether it or the text above the list
    // makes a rule of what follows. Blank lines don't end that.
    let mut before = Above::default();
    let (mut after_rule, mut lead_rules) = (false, false);
    for at in from..lines.len() {
        if let Some((_, level, title)) = heading(at).map(|n| heads[n]) {
            above.retain(|(other, _)| *other < level);
            above.push((level, title));
            (lead, last, items, ended) = (None, None, Vec::new(), Some(at));
            (after_rule, lead_rules) = (false, false);
            before = Above::default();
            continue;
        }
        let text = lines[at];
        let said = plain(&[text]);
        if code[at] || !said.contains(char::is_alphanumeric) {
            ended = Some(at);
            continue;
        }
        let item = marker(text).is_some();
        items.retain(|other| indent(*other) < indent(at));
        let mut under: Vec<&str> = items.iter().map(|other| lines[*other]).collect();
        let list = item.then(|| (ended, items.last().copied()));
        if item {
            under.splice(0..0, lead);
            items.push(at);
        } else {
            under.extend(last.filter(|last| under.last() != Some(last)));
            (lead, ended) = (Some(text), Some(at));
        }
        last = Some(text);
        let mut ruled = false;
        if rules {
            ruled = after_rule
                || lead_rules
                || above.iter().any(|(_, title)| rules_below(title))
                || under.iter().any(|text| rules_below(text));
            if !(at > from && goes_on(at - 1) || !item && indent(at) > 0) {
                before = Above::default();
            }
            before.add(&said);
            after_rule = before.rules();
            if !item || said.ends_with(':') {
                lead_rules = after_rule || (item || indent(at) > 0) && lead_rules;
            }
        }
        let start = text.trim_start();
        let boxes = ["[ ]", "[x]", "[X]"];
        let boxed = marker(text).is_some_and(|(_, end)| {
            boxes
                .iter()
                .any(|b| text[end..].trim_start().starts_with(b))
        });
        let below = (at + 1..lines.len()).find(|n| code[*n] || !blank(*n));
        let owns = below.is_some_and(|n| !head(n) && indent(n) > indent(at));
        let alone = !(start.starts_with(['>', '|', '<', '#'])
            || boxed
            || said.ends_with(':')
            || owns
            || goes_on(at)
            || at > from && goes_on(at - 1));
        let line = Line {
            text,
            said,
            path: above.iter().map(|(_, title)| *title).collect(),
            under,
            list,
            at,
        };
        out.push((line, alone, ruled));
    }
    out
}

/// The last copy of each list item that says the same as an earlier one of the
/// same unbroken list and parent, apart from case and list marks. A copy that
/// states a rule the rest of the note doesn't is none.
pub fn repeats(note: &str) -> Vec<Line<'_>> {
    let mut all = lines(note);
    let key = |line: &Line| {
        let words: Vec<&str> = line.said.split_whitespace().collect();
        words.join(" ").to_lowercase()
    };
    let mut found = Vec::new();
    let mut seen = HashSet::new();
    while let Some(line) = all.pop() {
        let again = |other: &Line| {
            line.list.is_some() && other.list == line.list && key(other) == key(&line)
        };
        let last = note.lines().enumerate().filter(|(_, l)| *l == line.text);
        if !seen.contains(&key(&line))
            && all.iter().any(again)
            && last.last().is_some_and(|(at, _)| at == line.at)
            && without_last(note, line.text).is_some_and(|rest| same_rules(note, &rest))
        {
            seen.insert(key(&line));
            found.push(line);
        }
    }
    found.reverse();
    found
}

/// `note` without the last line that reads `line`, and nothing else changed.
pub fn without_last(note: &str, line: &str) -> Option<String> {
    let mut start = 0;
    let mut last = None;
    for piece in note.split_inclusive('\n') {
        let end = start + piece.len();
        if piece.lines().next() == Some(line) {
            last = Some(start..end);
        }
        start = end;
    }
    let gone = last?;
    Some([&note[..gone.start], &note[gone.end..]].concat())
}

/// Whether two versions of a note state the same rules and safety facts.
pub fn same_rules(before: &str, after: &str) -> bool {
    let all = |note| -> HashSet<String> {
        let rules = rules(note).into_iter();
        rules.map(|rule| words(&rule).join(" ")).collect()
    };
    all(before) == all(after)
}

/// Whether the note is too long to go whole.
pub fn is_long(note: &str) -> bool {
    length(&without_links(note)) > ALWAYS_LIMIT
}

/// The part of the note that goes with every request, the same for each: the
/// whole of a short note, or of a longer one the text above its first heading
/// and its rules. At most [`ALWAYS_LIMIT`] characters.
pub fn always(note: &str) -> String {
    let text = without_links(note);
    if length(&text) <= ALWAYS_LIMIT {
        return text;
    }
    always_of(&sections(&text)).text
}

/// The sections of a long note that go with a request of these words, and
/// what is left out; none for a note that goes whole. `held` tells which
/// sections the model has already.
pub fn picked(note: &str, words: &str, held: impl Fn(&str) -> bool) -> Option<Picked> {
    let text = without_links(note);
    if length(&text) <= ALWAYS_LIMIT {
        return None;
    }
    let sections = sections(&text);
    let always = always_of(&sections);
    Some(pick(&sections, &always, words, PICKED_LIMIT, false, held))
}

/// `fill`: once the sections that match are in, the others follow from the
/// end of the note while there is room.
fn pick(
    sections: &[Section],
    always: &Always,
    words: &str,
    limit: usize,
    fill: bool,
    held: impl Fn(&str) -> bool,
) -> Picked {
    // Each part that isn't sent already: its section and its text.
    let mut parts: Vec<(usize, String)> = Vec::new();
    for (s, section) in sections.iter().enumerate() {
        let from = if s == 0 { always.opening } else { 0 };
        let units = &section.units[from..];
        if (from..section.units.len()).all(|u| always.rules.contains(&(s, u))) {
            continue;
        }
        let size = |unit: &Unit| length(&unit.gap) + length(&unit.text);
        let whole = units.iter().map(size).sum::<usize>() <= PART;
        let mut filled = 0;
        for (n, unit) in units.iter().enumerate() {
            match parts.last_mut() {
                Some((_, text)) if n > 0 && (whole || filled + size(unit) <= PART) => {
                    filled += size(unit);
                    *text = std::mem::take(text) + &unit.gap + &unit.text;
                }
                _ => {
                    filled = size(unit);
                    parts.push((s, unit.text.clone()));
                }
            }
        }
    }
    let query = Query::question(words, None);
    let mut scan = Scan::new(&query);
    // Equal matches keep this order, and new facts are added at the end.
    for (n, (s, text)) in parts.iter().enumerate().rev() {
        scan.add(n, &sections[*s].path.join(" "), text, false);
    }
    let (mut order, _) = scan.ranked();
    if fill {
        let rest = (0..parts.len()).rev().filter(|n| !order.contains(n));
        order.extend(rest.collect::<Vec<_>>());
    }
    let shown = |n: usize| {
        let (s, text) = &parts[n];
        let mut lines = sections[*s].lines.clone();
        lines.push(text);
        lines.join("\n")
    };
    let (mut left, mut sent, mut had) = (limit, Vec::new(), HashSet::new());
    for n in order {
        let text = shown(n);
        if held(&text) {
            had.insert(n);
        } else if let Some(rest) = left.checked_sub(length(&text) + 2) {
            left = rest;
            sent.push((n, text));
            had.insert(n);
        }
    }
    sent.sort_by_key(|(n, _)| *n);
    let mut out = Picked {
        sections: sent.into_iter().map(|(_, text)| text).collect(),
        ..Picked::default()
    };
    let mut named = HashSet::new();
    for (n, (s, _)) in parts.iter().enumerate() {
        if had.contains(&n) {
            continue;
        }
        match sections[*s].path.last() {
            Some(title) if !title.is_empty() => {
                if named.insert(title.to_lowercase()) {
                    out.left_out.push(cut_heading(title));
                }
            }
            _ => out.unnamed = true,
        }
    }
    out.more = out.left_out.len().saturating_sub(LISTED);
    out.left_out.drain(..out.more);
    out
}

fn cut_heading(title: &str) -> String {
    match title.char_indices().nth(OUTLINE_TITLE_CHARS) {
        Some((end, _)) => format!("{}…", &title[..end]),
        None => title.to_string(),
    }
}

impl Picked {
    /// The sentence that names what is not sent, if anything is.
    pub fn missing(&self) -> Option<String> {
        let mut names: Vec<String> = self
            .left_out
            .iter()
            .map(|title| serde_json::Value::from(title.as_str()).to_string())
            .collect();
        if self.more > 0 {
            names.push(format!("{} more headings", self.more));
        }
        if self.unnamed {
            names.push("text above the first heading".into());
        }
        (!names.is_empty()).then(|| {
            format!(
                "Not sent, in whole or in part, from the note: {}.",
                names.join(", ")
            )
        })
    }

    /// The same within the limits of what [`picked`] makes, for one that a
    /// client sent.
    pub fn within_limits(mut self) -> Self {
        let mut left = PICKED_LIMIT;
        self.sections.retain(|text| {
            let fits = left.checked_sub(length(text));
            left = fits.unwrap_or(left);
            fits.is_some() && !text.trim().is_empty()
        });
        self.more += self.left_out.len().saturating_sub(LISTED);
        self.left_out.truncate(LISTED);
        for title in &mut self.left_out {
            // One that the client cut already ends in "…".
            if length(title) > OUTLINE_TITLE_CHARS + 1 {
                *title = cut_heading(title);
            }
        }
        self
    }
}

/// The note in at most `limit` characters, which is over [`ALWAYS_LIMIT`]:
/// whole when it fits, or what always goes, the sections that match `words`
/// best, then the others nearest its end, and the headings left out.
pub fn fitted(note: &str, words: &str, limit: usize) -> String {
    if length(note) <= limit {
        return note.to_string();
    }
    let text = without_links(note);
    if length(&text) <= limit {
        return text;
    }
    let sections = sections(&text);
    let always = always_of(&sections);
    let room = limit.saturating_sub(length(&always.text) + LIST_ROOM + 4);
    let mut picked = pick(&sections, &always, words, room, true, |_| false);
    let mut out = always.text;
    for section in &picked.sections {
        out = out + "\n\n" + section;
    }
    let left = limit.saturating_sub(length(&out) + 2);
    let mut missing = picked.missing();
    while missing.as_ref().is_some_and(|text| length(text) > left) && !picked.left_out.is_empty() {
        picked.left_out.remove(0);
        picked.more += 1;
        missing = picked.missing();
    }
    match missing {
        Some(missing) => out + "\n\n" + &missing,
        None => out.trim().to_string(),
    }
}
