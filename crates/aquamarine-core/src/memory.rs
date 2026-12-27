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
    let at = |n: usize| words.get(n).map_or("", String::as_str);
    let told = |n: usize| {
        let after = at(n + 1);
        TELLS_BEFORE.contains(&n.checked_sub(1).map_or("", at))
            || TELLS_AFTER.contains(&after)
            || after.ends_with("ed") && !after.ends_with("eed")
    };
    let states = |n: usize| {
        let before = n.checked_sub(1).map_or("", at);
        let after = at(n + 1);
        // "do not", "must not" and the like as one word.
        let not = after == "not";
        let then = if not { at(n + 2) } else { after };
        match at(n) {
            word if NEVER.contains(&word) => !told(n) && before != "than",
            word if word.starts_with('a')
                && word != "aways"
                && typo::distance(word, "always", 1) <= 1 =>
            {
                !told(n) && !NOT_QUITE.contains(&before)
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
    };
    (0..words.len()).any(states).then_some(false)
}

/// Whether a rule of these `words` forbids something, or else asks for it.
pub fn forbids(words: &[String]) -> bool {
    let lists = [NEVER, DONT, MUST_NOT, CANNOT, &["avoid", "no", "not"]];
    words
        .iter()
        .any(|word| lists.iter().any(|list| list.contains(&word.as_str())))
}

/// Whether a heading says that all under it is rules, and then whether they
/// are safety facts: "Allergies", "Rules", "Never do".
fn heading_rules(title: &str) -> Option<bool> {
    let words = words(title);
    if words.iter().any(|word| is_safety(word)) {
        return Some(true);
    }
    let starts = ["always", "donts", "never", "rules"];
    let last = words.last().is_some_and(|word| word == "rules");
    let first = words.first();
    (last || first.is_some_and(|word| starts.contains(&word.as_str()))).then_some(false)
}

/// The rules that `text` states, each in its own words.
pub fn rules(text: &str) -> Vec<String> {
    let sections = sections(text);
    let units = sections.iter().flat_map(|section| &section.units);
    units
        .filter_map(|unit| unit.rule.as_ref())
        .map(|rule| rule.text.clone())
        .collect()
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

#[cfg(test)]
mod tests {
    use super::*;

    const RULE: &str = "Never book anything on a Sunday.";

    /// A note of about `size` characters in sections of plain facts, with
    /// `last` at its end.
    fn long(size: usize, last: &str) -> String {
        let topics = ["Garden", "Boat", "Kitchen", "Choir", "Bicycle", "Library"];
        let mut note = String::from("I run a small nursery.\n");
        let mut n = 0;
        while length(&note) + length(last) + 260 < size {
            let topic = topics[n % topics.len()];
            note += &format!("\n## {topic} {n}\n");
            for item in 0..4 {
                note += &format!("- {topic} entry {n}.{item}, written on a quiet afternoon\n");
            }
            n += 1;
        }
        note + "\n" + last
    }

    #[test]
    fn lines_that_state_a_rule_are_told_from_plain_ones() {
        let safety = [
            "I'm allergic to penicillin",
            "Alergic to nuts",
            "allergc to bee stings",
            "Priya has a peanut alergy",
            "Allergies: shellfish",
            "Sam is lactose intollerant",
            "EpiPen is in the blue bag",
        ];
        for line in safety {
            assert_eq!(states_rule(line), Some(true), "{line}");
        }
        let rules = [
            RULE,
            "nver call before 9",
            "Nevr share my address",
            "Always leave 15 minutes between meetings",
            "alwyas ask before you move a meeting",
            "Allways use metric units",
            "Aisle seat, always.",
            "Don't schedule calls over lunch",
            "Don’t email clients on weekends",
            "dont book mornings",
            "do not file anything under Work",
            "Do'nt use the red folder",
            "Tablets must be taken with food",
            "Rent msut be paid by the 3rd",
            "I can't eat gluten",
            "Cannot drink grapefruit juice",
            "You shouldn't move school runs",
            "Avoid meetings after 16:00",
            "No meetings on Fridays",
            "Only book the early train",
            "Make sure invoices have a due date",
            "Under no circumstances post for me",
            "I like tea. Never buy decaf.",
        ];
        for line in rules {
            assert_eq!(states_rule(line), Some(false), "{line}");
        }
        let plain = [
            "I've never been to Norway",
            "We never found the spare key",
            "Better late than never",
            "Never mind the old list",
            "She was always early",
            "As always, dinner is at Mum's",
            "The train is not always on time",
            "I don't know the door code",
            "The key must have fallen out",
            "It must be the valve",
            "That film is a must",
            "Must-see places in Porto",
            "I can't wait for summer",
            "No news from Priya yet",
            "I take the bus to avoid traffic",
            "Should I always bring cash?",
            "The fever and a clever nerve lever",
            "A newer kettle and the severe weather",
            "The hallways are long",
            "There are only two left",
            "I work on Tuesdays and Thursdays",
            "The rules of chess are old",
            "[Left out for lack of room: the rest of the note's opening text, 3 more lines with a rule.]",
            "Rules and safety facts from the rest of the note:",
        ];
        for line in plain {
            assert_eq!(states_rule(line), None, "{line}");
        }
    }

    #[test]
    fn a_short_note_goes_whole_as_it_is() {
        for note in [
            "  likes tea\n\n",
            "# A\n\nb \n- never c\n",
            &"é".repeat(2_000),
        ] {
            assert_eq!(always(note), note);
            assert_eq!(picked(note, "tea", |_| false), None);
        }
        let linked = format!(
            "[Sam](aquamarine:people/0b5e-91) {}",
            "x".repeat(ALWAYS_LIMIT - 4)
        );
        assert!(always(&linked).starts_with("Sam x"));
        assert_eq!(picked(&linked, "Sam", |_| false), None);
    }

    #[test]
    fn rules_go_with_every_request_wherever_they_are() {
        let note = long(6_000, &format!("## Later\n- {RULE}\n"));
        assert!(length(&note) > 5_500, "{}", length(&note));
        let sent = always(&note);
        assert!(
            sent.starts_with("I run a small nursery.\n\nRules"),
            "{sent}"
        );
        assert!(sent.contains(&format!("\n- Later: {RULE}")), "{sent}");
        assert!(!sent.contains("Garden"), "{sent}");

        // Without headings: the opening goes as far as it fits beside them.
        let facts: String = (0..120)
            .map(|n| format!("- Fact number {n} about the shed and its many old tools\n"))
            .collect();
        let note = format!("{facts}- {RULE}\n- I'm allergic to nuts\n");
        let sent = always(&note);
        assert!(sent.starts_with("- Fact number 0 "), "{sent}");
        let tail = format!(
            "\n- I'm allergic to nuts\n- {RULE}\n\n[Left out for lack of room: the rest of the note's opening text.]"
        );
        assert!(sent.ends_with(&tail), "{sent}");
        assert!(length(&sent) <= ALWAYS_LIMIT && length(&sent) > 1_700);

        // A heading can say that what is under it is rules.
        let sent = always(&long(
            6_000,
            "## Allergies\n- Walnuts\n\n## Food\nNever:\n- shellfish\n  or squid\n- offal\n",
        ));
        for line in [
            "- Allergies: Walnuts",
            "- Food: Never: shellfish or squid",
            "- Food: Never: offal",
        ] {
            assert!(sent.contains(line), "{line} in {sent}");
        }
    }

    #[test]
    fn rules_that_do_not_fit_are_counted_and_safety_goes_first() {
        let rules: String = (0..90)
            .map(|n| format!("- Never lend out tool number {n} from the shed\n"))
            .collect();
        let note = format!("Hello.\n\n## Shed\n{rules}- Sam is allergic to bees\n");
        let sent = always(&note);
        assert!(length(&sent) <= ALWAYS_LIMIT, "{}", length(&sent));
        assert!(sent.contains("note:\n- Shed: Sam is allergic to bees\n- Shed: Never lend"));
        let said = sent.matches("Never lend").count();
        let dropped = format!("opening text, {} more lines with a rule.]", 90 - said);
        assert!(sent.ends_with(&dropped), "{sent}");

        // Only the sentence that states the rule goes of a long line.
        let line = format!("{} {RULE} {}", "The shed is old. ".repeat(20), "It is red.");
        let sent = always(&long(6_000, &format!("## Shed\n{line}\n")));
        assert!(sent.ends_with(&format!("- Shed: {RULE}")), "{sent}");
    }

    #[test]
    fn the_sections_that_match_go_and_the_others_are_named() {
        let note = long(
            6_000,
            "## Dentist\n- Dr Okafor, on Mill Street\n\n## Trips\n### Porto\nStayed near the river.\n",
        );
        let sent = picked(&note, "When is my next dentists appointment?", |_| false).unwrap();
        assert_eq!(sent.sections, ["## Dentist\n- Dr Okafor, on Mill Street"]);
        assert!(sent.left_out.contains(&"Porto".to_string()));
        assert!(sent.left_out.contains(&"Garden 0".to_string()));
        assert!(!sent.left_out.contains(&"Dentist".to_string()));
        // Nothing is under "Trips" itself.
        assert!(!sent.left_out.contains(&"Trips".to_string()));

        let sent = picked(&note, "Where did I stay in Porto", |_| false).unwrap();
        assert_eq!(
            sent.sections,
            ["## Trips\n### Porto\nStayed near the river."]
        );

        // A section the model has already is neither sent nor listed.
        let have = "## Dentist\n- Dr Okafor, on Mill Street";
        let sent = picked(&note, "dentist", |text| text == have).unwrap();
        assert!(sent.sections.is_empty());
        assert!(!sent.left_out.contains(&"Dentist".to_string()));

        let sent = picked(&note, "hello there", |_| false).unwrap();
        assert!(sent.sections.is_empty() && !sent.left_out.is_empty());
    }

    #[test]
    fn at_an_equal_match_the_section_nearer_the_end_comes_first() {
        let body = "word ".repeat(180);
        let note: String = (0..6)
            .map(|n| format!("## Plan {n}\nmarathon {body}\n\n"))
            .collect();
        let sent = picked(&note, "marathon", |_| false).unwrap();
        let heads: Vec<&str> = sent.sections.iter().map(|s| &s[..9]).collect();
        assert_eq!(heads, ["## Plan 4", "## Plan 5"]);
    }

    #[test]
    fn a_long_section_goes_in_parts_and_no_list_item_is_cut() {
        let item = |n: usize| format!("- Item {n} {}\n  and its second line", "words ".repeat(40));
        let items: Vec<String> = (0..20).map(item).collect();
        let note = format!(
            "## Log\n{}\n\n- The zebra enclosure\n  opens at ten\n",
            items.join("\n")
        );
        let sent = picked(&note, "zebra", |_| false).unwrap();
        assert_eq!(sent.sections.len(), 1);
        let part = &sent.sections[0];
        assert!(part.starts_with("## Log\n- Item "), "{part}");
        assert!(part.ends_with("- The zebra enclosure\n  opens at ten"));
        assert!(length(part) <= PART + 10);
        assert_eq!(sent.left_out, ["Log"]);
        for line in part.lines().skip(1).filter(|line| !line.is_empty()) {
            assert!(line.starts_with("- ") || line.starts_with("  "), "{line}");
        }

        // An item too long for the limit is left out, not cut.
        let note = format!("## Log\n- zebra {}\n", "word ".repeat(600));
        let sent = picked(&note, "zebra", |_| false).unwrap();
        assert!(sent.sections.is_empty());
        assert_eq!(sent.left_out, ["Log"]);
        // A paragraph has sentences to cut at.
        let note = format!(
            "## Log\n{}The zebra ran.\n",
            "It rained all day. ".repeat(200)
        );
        let sent = picked(&note, "zebra", |_| false).unwrap();
        assert!(sent.sections[0].ends_with("It rained all day. The zebra ran."));
    }

    #[test]
    fn the_list_of_headings_is_capped_and_says_how_many_more() {
        let note: String = (0..45)
            .map(|n| format!("## {n} {}\nSome plain text here.\n", "h".repeat(100)))
            .collect();
        let sent = picked(&note, "nothing", |_| false).unwrap();
        assert_eq!((sent.left_out.len(), sent.more), (LISTED, 15));
        assert!(sent.left_out[29].starts_with("44 h"));
        for title in &sent.left_out {
            assert_eq!(length(title), OUTLINE_TITLE_CHARS + 1);
            assert!(crate::note_write::section(&note, title).is_ok(), "{title}");
        }
        assert!(sent.missing().unwrap().ends_with("…\", 15 more headings."));
        assert_eq!(sent.clone().within_limits(), sent);
        let sent = Picked {
            sections: vec!["x".repeat(1_500), "y".repeat(1_500)],
            left_out: vec!["z".repeat(300); 40],
            ..Picked::default()
        }
        .within_limits();
        assert_eq!(sent.sections.len(), 1);
        assert_eq!((sent.left_out.len(), sent.more), (LISTED, 10));
        assert_eq!(length(&sent.left_out[0]), OUTLINE_TITLE_CHARS + 1);
        assert_eq!(Picked::default().missing(), None);
    }

    #[test]
    fn a_note_fitted_to_a_larger_limit_keeps_rules_matches_and_the_newest() {
        assert_eq!(fitted("  a\n", "a", 8_000), "  a\n");
        let last = format!("## Learned\n- {RULE}\n\n## Newest\nThe gate is blue.\n");
        let note = long(20_000, &last).replacen("Garden entry 0.0", "Heron entry", 1);
        let sent = fitted(&note, "herons", 8_000);
        assert!(length(&sent) <= 8_000 && length(&sent) > 6_500);
        for text in [RULE, "Heron entry", "The gate is blue.", " more headings"] {
            assert!(sent.contains(text), "{text} in {sent}");
        }
        assert!(!sent.contains("Boat entry 1.0"));
    }

    #[test]
    fn every_split_of_a_note_keeps_its_text() {
        for note in [
            "",
            "\n\n",
            "---\ntags: a\n---\nHi\n",
            "a\n\n\n- b\n\n  c\n- d\ne\n\n```\n# x\n\n- y\n```\n1. z\n",
            "#\nx\n# \n## a\n# b",
        ] {
            let lines: Vec<&str> = note.lines().collect();
            let code = code_lines(&lines);
            let mut seen = vec![false; lines.len()];
            for (at, _) in blocks(&lines, &code, 0..lines.len()) {
                seen[at].fill(true);
            }
            for (line, seen) in lines.iter().zip(seen) {
                assert!(seen || line.trim().is_empty(), "{line:?} of {note:?}");
            }
        }
        let long = "One. Two three\n".repeat(90) + &"é".repeat(1_300);
        assert_eq!(chunks(&long).concat(), long);
        assert_eq!(chunks(&format!("a {}", "b".repeat(600)))[0].len(), CHUNK);
    }
}
