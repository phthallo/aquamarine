//! Search by separate words. A note matches when it shares any word with
//! the query, as written, in another form ("budgeting", "budget"), or, for a
//! word nothing in the workspace has, spelt nearly the same. The best
//! matches come first, each with the passage that matched.
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ops::Range;

use crate::dates::{
    DateOrder, DayPattern, daily_title_matches, day_patterns, may_name_a_day, quoted,
};
use crate::note_write::{headings, section};
use crate::typo;

/// Words too common to match on.
const COMMON: &[&str] = &[
    "a", "about", "after", "again", "all", "also", "am", "an", "and", "any", "are", "as", "at",
    "be", "been", "before", "being", "but", "by", "can", "could", "did", "do", "does", "doing",
    "done", "dont", "down", "each", "for", "from", "get", "give", "go", "had", "has", "have", "he",
    "her", "here", "him", "his", "how", "i", "id", "if", "ill", "im", "in", "into", "is", "it",
    "its", "ive", "just", "let", "many", "may", "me", "more", "most", "much", "must", "my", "no",
    "not", "of", "off", "on", "or", "our", "out", "over", "she", "should", "so", "some", "such",
    "tell", "than", "that", "the", "their", "them", "then", "there", "these", "they", "this",
    "those", "to", "too", "up", "us", "very", "was", "we", "were", "what", "whats", "when",
    "where", "which", "while", "who", "whos", "why", "will", "with", "would", "you", "your",
];
/// Words that join two questions.
const JOINING: &[&str] = &[
    "also", "and", "auch", "but", "e", "en", "et", "ook", "or", "ou", "plus", "then", "und", "y",
    "а", "и",
];
/// Words a question starts with, in the languages of `JOINING`, folded.
const ASKING: &[&str] = &[
    "are",
    "can",
    "chi",
    "combien",
    "comment",
    "como",
    "cosa",
    "could",
    "cual",
    "cuando",
    "cuanto",
    "did",
    "do",
    "does",
    "donde",
    "dove",
    "has",
    "have",
    "hoe",
    "how",
    "is",
    "onde",
    "pourquoi",
    "qual",
    "quale",
    "quand",
    "quando",
    "quanto",
    "que",
    "quel",
    "quelle",
    "qui",
    "quien",
    "should",
    "waar",
    "wann",
    "wanneer",
    "warum",
    "was",
    "wat",
    "welche",
    "welke",
    "wer",
    "were",
    "what",
    "whats",
    "when",
    "where",
    "which",
    "who",
    "whos",
    "whose",
    "why",
    "wie",
    "will",
    "wo",
    "где",
    "как",
    "какой",
    "когда",
    "кто",
    "почему",
    "сколько",
    "что",
];
/// Of `ASKING`, those that don't also start a clause about the word before, as
/// "who" and "which" do.
const OPENING: &[&str] = &["how", "what", "when", "where", "why"];
/// Verbs that come before the subject only in a question: "where the key is",
/// but "where is the key?"
const VERBS: &[&str] = &[
    "are", "can", "could", "did", "do", "does", "has", "have", "is", "should", "was", "were",
    "will", "would",
];
/// Words that a named thing starts with, besides names.
const NAMING: &[&str] = &["a", "an", "my", "our", "the"];
/// Other words a subject starts with.
const SUBJECT: &[&str] = &[
    "he", "her", "his", "i", "it", "its", "she", "their", "there", "they", "this", "we", "you",
    "your",
];
/// Words that stand for something in another question: "and how long is it?"
const REFERRING: &[&str] = &[
    "he", "her", "him", "his", "it", "its", "she", "their", "them", "they",
];
const GREETING: &[&str] = &[
    "hello", "hey", "hi", "ok", "okay", "please", "thank", "thanks",
];
/// Signs that change what a word or a number means: "C#", "50%", "R&D".
const SIGNS: &[char] = &[
    '#', '$', '%', '&', '+', '<', '=', '>', '@', '^', '|', '~', '£', '¥', '€', '°',
];
/// The least share of a part's words, by how rare they are, that a record
/// must have to be found for it.
const PART_SHARE: f64 = 1.0 / 3.0;
/// How much of a query is searched for, and how many separate words of it.
const QUERY_CHARS: usize = 2_000;
const QUERY_WORDS: usize = 64;
/// How near each other, in bytes, words count as being in one passage.
const NEAR: usize = 400;
/// The most places kept for one note, to see which words are near others.
const NOTE_HITS: usize = 500;
/// Words seen in notes whose match is remembered.
const REMEMBERED: usize = 50_000;

/// How a word of a note matches a word of the query, worst first.
const SAME_START: u8 = 1;
const MISSPELT: u8 = 2;
const OTHER_FORM: u8 = 3;
/// The other form is the plural or the singular, so it is the same word.
const PLURAL: u8 = 4;
/// "2 25" for "225", which are as likely two numbers as one.
const NUMBERS_JOINED: u8 = 5;
const SAME: u8 = 6;

fn worth(quality: u8) -> f64 {
    match quality {
        SAME | NUMBERS_JOINED => 1.0,
        PLURAL | OTHER_FORM => 0.9,
        MISSPELT => 0.6,
        SAME_START => 0.3,
        _ => 0.0,
    }
}

/// `text` in lower case without accents.
pub(crate) fn folded(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if c.is_ascii() {
            out.push(c.to_ascii_lowercase());
            continue;
        }
        for c in c.to_lowercase() {
            out.push(match c {
                'à'..='å' | 'ā' | 'ă' | 'ą' => 'a',
                'ç' | 'ć' | 'č' => 'c',
                'ď' | 'đ' => 'd',
                'è'..='ë' | 'ē' | 'ė' | 'ę' | 'ě' => 'e',
                'ğ' => 'g',
                'ì'..='ï' | 'ī' | 'ı' => 'i',
                'ł' => 'l',
                'ñ' | 'ń' | 'ň' => 'n',
                'ò'..='ö' | 'ø' | 'ō' | 'ő' => 'o',
                'ř' => 'r',
                'ś' | 'š' | 'ş' | 'ș' => 's',
                'ť' | 'ţ' | 'ț' => 't',
                'ù'..='ü' | 'ū' | 'ů' | 'ű' => 'u',
                'ý' | 'ÿ' => 'y',
                'ź' | 'ż' | 'ž' => 'z',
                '’' => '\'',
                '\u{300}'..='\u{36f}' => continue,
                c => c,
            });
        }
    }
    out
}

/// Whether `c` belongs to a script written without spaces between words
/// (Chinese, Japanese, Thai, Lao, Burmese, Khmer) or, as Korean is, with
/// endings attached to them. A word of these matches anywhere in the text.
pub fn unspaced(c: char) -> bool {
    matches!(c,
        '\u{e01}'..='\u{e3a}' | '\u{e40}'..='\u{e4e}'
        | '\u{e81}'..='\u{ece}'
        | '\u{1000}'..='\u{103f}' | '\u{1050}'..='\u{108f}'
        | '\u{1780}'..='\u{17d3}'
        | '\u{3005}'..='\u{3007}'
        | '\u{3041}'..='\u{309f}' | '\u{30a1}'..='\u{30fa}' | '\u{30fc}'..='\u{30ff}'
        | '\u{31f0}'..='\u{31ff}'
        | '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}'
        | '\u{ac00}'..='\u{d7a3}'
        | '\u{f900}'..='\u{faff}'
        | '\u{ff66}'..='\u{ff9f}'
        | '\u{20000}'..='\u{323af}')
}

/// The words of folded `text`, each with where it starts. "$1,975" is
/// "1975", "489.50" stays whole, "Maya's" is "maya", and "COMP2511の" is
/// "comp2511" and "の".
fn words(text: &str, mut each: impl FnMut(usize, &str)) {
    let mut word = String::new();
    let mut start = 0;
    let mut chars = text.char_indices().peekable();
    while let Some((at, c)) = chars.next() {
        if c.is_alphanumeric() || unspaced(c) {
            if word.ends_with(|last| unspaced(last) != unspaced(c)) {
                each(start, &word);
                word.clear();
            }
            if word.is_empty() {
                start = at;
            }
            word.push(c);
            continue;
        }
        let rest = &text[at + c.len_utf8()..];
        let next = rest.chars().next();
        if !word.is_empty() && next.is_some_and(char::is_alphanumeric) {
            let after_digit = word.ends_with(|c: char| c.is_ascii_digit());
            let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
            match c {
                '\'' => {
                    let ends = |s: &str| !s.starts_with(char::is_alphanumeric);
                    if rest.strip_prefix('s').is_some_and(ends) {
                        chars.next();
                    } else {
                        continue;
                    }
                }
                ',' if after_digit && digits == 3 => continue,
                '.' if after_digit && digits > 0 => {
                    word.push('.');
                    continue;
                }
                _ => {}
            }
        }
        if !word.is_empty() {
            each(start, &word);
            word.clear();
        }
    }
    if !word.is_empty() {
        each(start, &word);
    }
}

/// The words of `text` as written, given where each starts in it folded.
fn written<'t>(text: &'t str, starts: &[usize]) -> Vec<&'t str> {
    // Where each byte of the folded text comes from.
    let mut from: Vec<usize> = Vec::new();
    for (at, c) in text.char_indices() {
        let folded = folded(c.encode_utf8(&mut [0; 4]));
        from.extend(std::iter::repeat_n(at, folded.len()));
    }
    let place = |start: usize| from.get(start).copied().unwrap_or(text.len());
    let inside = |c: char| c.is_alphanumeric() || unspaced(c) || matches!(c, '\u{300}'..='\u{36f}');
    let nexts = starts.iter().skip(1).copied().chain([usize::MAX]);
    let ranges = starts.iter().zip(nexts);
    ranges
        .map(|(start, next)| text[place(*start)..place(next)].trim_end_matches(|c| !inside(c)))
        .collect()
}

/// The words that say what `text` is about, each as the part its other forms
/// share. A script without spaces between words gives each two characters in a
/// row. Numbers are left out, as they are what is said, not about what.
pub fn telling(text: &str) -> BTreeSet<String> {
    let mut found = BTreeSet::new();
    words(&folded(text), |_, word| {
        if word.starts_with(unspaced) {
            let chars: Vec<char> = word.chars().collect();
            found.extend(chars.windows(2).map(|pair| pair.iter().collect::<String>()));
        } else if word.contains(char::is_alphabetic) && !COMMON.contains(&word) {
            found.insert(stem(word));
        }
    });
    found
}

/// Finds which of some words of [`telling`] are in many texts. A word seen
/// before isn't read again, which takes most of the time.
pub(crate) struct Finder<'w> {
    wanted: &'w BTreeSet<String>,
    seen: HashMap<String, Option<&'w String>>,
}

impl<'w> Finder<'w> {
    pub(crate) fn new(wanted: &'w BTreeSet<String>) -> Self {
        let seen = HashMap::new();
        Self { wanted, seen }
    }

    pub(crate) fn find(&mut self, text: &str) -> BTreeSet<String> {
        let mut found = BTreeSet::new();
        if self.wanted.is_empty() {
            return found;
        }
        words(&folded(text), |_, word| {
            if let Some(known) = self.seen.get(word) {
                found.extend(known.cloned());
                return;
            }
            let of: Vec<&String> = telling(word)
                .iter()
                .filter_map(|w| self.wanted.get(w))
                .collect();
            found.extend(of.iter().map(|w| (*w).clone()));
            // A script without spaces gives several for one word.
            if of.len() < 2 && self.seen.len() < REMEMBERED {
                self.seen.insert(word.to_string(), of.first().copied());
            }
        });
        found
    }
}

/// The part of `word` its other forms share: "budget" for "budgeting",
/// "renew" for "renewal", "489" for "489.50". A word with a digit and a
/// letter, such as a course code, has no other form.
fn stem(word: &str) -> String {
    if let Some((whole, _)) = word.split_once('.') {
        return whole.to_string();
    }
    if !word.is_ascii()
        || word.len() < 4
        || word.bytes().any(|b| b.is_ascii_digit())
        || NO_PLURAL.contains(&word)
    {
        return word.to_string();
    }
    let vowel = |s: &str| s.contains(['a', 'e', 'i', 'o', 'u', 'y']);
    let mut stem = word.to_string();
    if let Some(s) = stem.strip_suffix("ies").filter(|s| s.len() >= 2) {
        stem = format!("{s}y");
    } else if let Some(s) = stem
        .strip_suffix("es")
        .filter(|s| s.ends_with(['s', 'x', 'z']) || s.ends_with("ch") || s.ends_with("sh"))
    {
        stem = s.to_string();
    } else if let Some(s) = stem
        .strip_suffix('s')
        .filter(|s| !s.ends_with(['s', 'u', 'i']))
    {
        stem = s.to_string();
    }
    for ending in ["ing", "ed", "ment", "ly", "al"] {
        let least = if ending.len() == 2 && ending != "ed" {
            4
        } else {
            3
        };
        if let Some(s) = stem
            .strip_suffix(ending)
            .filter(|s| s.len() >= least && vowel(s))
        {
            stem = s.to_string();
            break;
        }
    }
    if let Some(s) = stem
        .strip_suffix("ion")
        .filter(|s| s.len() >= 4 && s.ends_with(['s', 't']))
    {
        stem = s.to_string();
    }
    if let Some(s) = stem.strip_suffix('e').filter(|s| s.len() >= 3) {
        stem = s.to_string();
    }
    let ends = stem.as_bytes();
    if ends.len() >= 4 && ends[ends.len() - 1] == ends[ends.len() - 2] {
        stem.pop();
    }
    // "sky" isn't a form of "ski".
    if let Some(s) = stem.strip_suffix('y').filter(|s| s.len() >= 3) {
        stem = format!("{s}i");
    }
    stem
}

/// Words that end in s and aren't plurals, though most look like the plural
/// of another word.
const NO_PLURAL: &[&str] = &[
    "canvas", "hers", "lens", "mars", "news", "ours", "status", "this", "thus", "yours",
];

/// The longest word, in characters, that a query with other forms can hold.
const FORMS_WORD_CHARS: usize = 100;

/// The other forms of the words of `query` that a search for each word as
/// typed misses: the singular of a plural, a word without its possessive 's,
/// and "parties" for "party". They are whole words, by the word in lower case
/// without the punctuation after it. A word in quotes has none, and only the
/// part after its last hyphen changes, which must be English letters. No word
/// has any in a query with a very long one, such as a pasted link, which is
/// slow to search for in two forms.
pub fn other_forms(query: &str) -> BTreeMap<String, Vec<String>> {
    if query
        .split_whitespace()
        .any(|word| word.chars().nth(FORMS_WORD_CHARS).is_some())
    {
        return BTreeMap::new();
    }
    let query = query.replace(['“', '”'], "\"");
    let parts: Vec<&str> = query.split('"').collect();
    let mut out = BTreeMap::new();
    for (n, part) in parts.iter().enumerate() {
        // A quote that isn't closed quotes nothing.
        if n % 2 == 1 && n + 1 < parts.len() {
            continue;
        }
        for word in part.split_whitespace() {
            let word = word
                .trim_end_matches([',', '.', ';', ':', '!', '?'])
                .to_lowercase();
            let forms = forms_of(&word);
            if !forms.is_empty() {
                out.insert(word, forms);
            }
        }
    }
    out
}

/// The other forms of `word`, which is in lower case. They go into regular
/// expressions as they are, so each is letters, digits and hyphens only.
fn forms_of(word: &str) -> Vec<String> {
    let owner = ["'s", "’s", "'", "’"]
        .iter()
        .find_map(|ending| word.strip_suffix(ending));
    let whole = owner.unwrap_or(word);
    let (head, base) = whole.split_at(whole.rfind('-').map_or(0, |at| at + 1));
    if base.len() < 3
        || !base.bytes().all(|b| b.is_ascii_lowercase())
        || head.starts_with('-')
        || !head
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Vec::new();
    }
    let mut forms = Vec::new();
    let ies: String;
    // "ups" has a singular in "follow-ups", and "gas" has none.
    let least = if head.is_empty() { 3 } else { 2 };
    let one = base
        .strip_suffix('s')
        .filter(|s| s.len() >= least && !s.ends_with('s') && !NO_PLURAL.contains(&base));
    if let Some(one) = one {
        forms.push(one);
        let short = one.strip_suffix('e').unwrap_or_default();
        if let Some(s) = short.strip_suffix('i').filter(|s| s.len() >= 2) {
            ies = format!("{s}y");
            forms.push(&ies);
        } else if short.len() >= 3
            && (short.ends_with(['s', 'x', 'z', 'o'])
                || short.ends_with("ch")
                || short.ends_with("sh"))
        {
            forms.push(short);
            if short.len() > 3 && short.ends_with("zz") {
                forms.push(&short[..short.len() - 1]);
            }
        }
    } else if let Some(s) = base
        .strip_suffix('y')
        .filter(|s| !s.ends_with(['a', 'e', 'i', 'o', 'u']))
    {
        ies = format!("{s}ies");
        forms.push(&ies);
    }
    owner
        .map(str::to_string)
        .into_iter()
        .chain(forms.into_iter().map(|form| format!("{head}{form}")))
        .collect()
}

#[derive(Debug)]
struct Word {
    text: String,
    /// As the query has it: "Harbour", "1,975", "Maya's".
    written: String,
    stem: String,
    /// Letters only, so a misspelling can be told from another code.
    letters: bool,
    unspaced: bool,
}

/// Whether `many` is `one`, which ends in u or i, with an s: "menus", "taxis".
fn plural(many: &str, one: &str) -> bool {
    one.len() >= 3
        && one.ends_with(['u', 'i'])
        && many.strip_suffix('s') == Some(one)
        && !NO_PLURAL.contains(&many)
}

/// How `seen`, a word of a note, matches `asked`; 0 when it doesn't.
fn quality(asked: &Word, seen: &str, seen_stem: &str) -> u8 {
    if asked.text == seen {
        return SAME;
    }
    // "2.50" and "2.99" are both a form of "2", and not of each other. "Harris"
    // is not left to the stem, where it would be a form of "Harry", nor "Venus",
    // of "venue".
    if asked.stem == seen_stem && !(asked.text.contains('.') && seen.contains('.'))
        || asked.letters && (plural(&asked.text, seen) || plural(seen, &asked.text))
    {
        let has = |many: &str, one: &str| forms_of(many).iter().any(|form| form == one);
        return if has(&asked.text, seen) || has(seen, &asked.text) {
            PLURAL
        } else {
            OTHER_FORM
        };
    }
    let (long, other) = (asked.text.chars().count(), seen.chars().count());
    if !asked.letters
        || long < 4
        || other < 4
        || asked.text.chars().next() != seen.chars().next()
        || !seen.chars().all(char::is_alphabetic)
    {
        return 0;
    }
    if seen.starts_with(&asked.text) {
        return MISSPELT;
    }
    if long < 5 || other < 5 {
        return 0;
    }
    let edits = if long.min(other) >= 8 { 2 } else { 1 };
    if typo::distance(&asked.text, seen, edits) <= edits {
        return MISSPELT;
    }
    let shared = asked
        .text
        .chars()
        .zip(seen.chars())
        .take_while(|(a, b)| a == b)
        .count();
    if shared >= 5 { SAME_START } else { 0 }
}

/// How well two words written as one match `whole`, or it them.
fn joining(whole: &str) -> u8 {
    if whole.contains(char::is_alphabetic) {
        SAME
    } else {
        NUMBERS_JOINED
    }
}

/// What is searched for.
#[derive(Debug)]
pub struct Query {
    phrase: String,
    /// What an exact match has as it is written, but for the marks in it: the
    /// phrases in quotes, codes of several words, such as "INV-2041/B", a
    /// one-letter word with the word next to it, and what has one of `SIGNS`.
    literal: Vec<String>,
    words: Vec<Word>,
    /// Two neighbouring words written as one, and the words they stand for.
    joined: HashMap<String, Vec<usize>>,
    /// The days the query names, and whether it says nothing else.
    days: Vec<DayPattern>,
    only_days: bool,
    /// The words that can name a day or a month, by place.
    day_words: Vec<usize>,
    /// The part that names the day.
    day: String,
    /// The times of day in it and the month "May", which a record can have as
    /// its start, and the words of these by place.
    time: String,
    time_words: Vec<usize>,
    /// The words of each part of a question, by place, when it has several.
    parts: Vec<Vec<usize>>,
    /// The words, by place, that a record must have as they are written: the
    /// numbers in codes. Only a [`Query::close`] has any.
    codes: Vec<usize>,
    /// Whether text that holds the query without a word of it matches.
    loose: bool,
}

/// The day that part of a longer query names: "what did I do on 10
/// November", and that part. One that names a month or a weekday alone is not
/// enough.
fn day_within(query: &str, order: Option<DateOrder>) -> (Vec<DayPattern>, String) {
    let words: Vec<&str> = query
        .split_whitespace()
        .map(|w| w.trim_matches(|c: char| !c.is_alphanumeric()))
        .filter(|w| !w.is_empty())
        .collect();
    for length in (1..=4).rev() {
        for (at, part) in words.windows(length).enumerate() {
            let part = part.join(" ");
            let days = day_patterns(&part, order);
            let full = |d: &DayPattern| d.month.is_some() && d.day.is_some();
            // "3/4" on its own is as likely an amount as a date.
            let dated = length > 1
                || days.iter().all(|d| d.year.is_some())
                || at
                    .checked_sub(1)
                    .is_some_and(|before| words[before] == "on");
            if !days.is_empty() && days.iter().all(full) && dated {
                return (days, part);
            }
        }
    }
    (Vec::new(), String::new())
}

/// The times of day in folded `text`: "9 30" and "9 am" of "9:30 or 9 am".
fn times(text: &str) -> String {
    let parts: Vec<&str> = text
        .split_whitespace()
        .map(|part| part.trim_matches(|c: char| !c.is_alphanumeric()))
        .collect();
    let mut times = String::new();
    for (n, part) in parts.iter().enumerate() {
        let half = |part: &str| matches!(part, "am" | "pm");
        let after = parts.get(n + 1).filter(|next| half(next));
        let number = part.trim_end_matches(char::is_alphabetic);
        let own = &part[number.len()..];
        let below = |digits: &str, end: u32| digits.parse::<u32>().is_ok_and(|n| n < end);
        let time = match number.split_once([':', '.']) {
            Some((hour, minute)) => {
                let marked = number.contains(':') || half(own) || after.is_some();
                marked && minute.len() == 2 && below(hour, 24) && below(minute, 60)
            }
            None => (half(own) || after.is_some()) && below(number, 13),
        };
        if time && (own.is_empty() || half(own)) {
            times += &format!("{part} {} ", after.unwrap_or(&""));
        }
    }
    times
}

/// The parts of a question, split only where both sides are clearly questions
/// of their own: after a question mark when each starts with an asking word,
/// and at a joining word, a semicolon or a line's end when each has its verb
/// before its subject. A question that names nothing of its own ("Can you help
/// me?") or refers to another one ("Is it urgent?") stays with that one. Text
/// in quotation marks stays whole.
pub fn parts(text: &str) -> Vec<&str> {
    let end = text.char_indices().nth(QUERY_CHARS);
    let text = end.map_or(text, |(end, _)| &text[..end]);
    let quoted = quoted(text);
    // Each word as written, without the marks around it.
    let mut seen: Vec<(Range<usize>, &str)> = Vec::new();
    let mut from = None;
    for (at, c) in text.char_indices().chain([(text.len(), ' ')]) {
        let inside =
            c.is_alphanumeric() || unspaced(c) || matches!(c, '\'' | '’' | '\u{300}'..='\u{36f}');
        match from {
            None if inside => from = Some(at),
            Some(start) if !inside => {
                seen.push((start..at, &text[start..at]));
                from = None;
            }
            _ => {}
        }
    }
    let lower: Vec<String> = seen
        .iter()
        .map(|(_, w)| folded(w).replace('\'', ""))
        .collect();
    let is = |n: usize, list: &[&str]| lower.get(n).is_some_and(|w| list.contains(&w.as_str()));
    let capital = |n: usize| {
        seen.get(n)
            .is_some_and(|(_, w)| w.starts_with(char::is_uppercase))
    };
    let named = |n: usize| is(n, NAMING) || capital(n) && !is(n, SUBJECT);
    let subject = |n: usize| is(n, SUBJECT) || named(n);
    // "where is the", "what's the", "how many tablets does the".
    let asks = |n: usize| {
        let short = lower.get(n).and_then(|w| w.strip_suffix('s'));
        if short.is_some_and(|w| OPENING.contains(&w)) {
            return subject(n + 1);
        }
        let between = if is(n, &["how", "what"]) { 2 } else { 0 };
        let verb =
            (n + 1..=n + 1 + between).find(|n| is(*n, VERBS) || is(*n, JOINING) || subject(*n));
        is(n, OPENING) && verb.is_some_and(|verb| is(verb, VERBS) && subject(verb + 1))
    };
    let first = |from: usize| {
        let mut words = from..seen.len();
        words.find(|n| !is(*n, JOINING) && !is(*n, GREETING))
    };
    let gap = |n: usize| &text[seen[n - 1].0.end..seen[n].0.start];
    let ends = |n: usize| gap(n).contains(['?', '!', ';', ':', '\n']) || gap(n).contains(". ");
    let refers = |mut words: Range<usize>| words.any(|n| is(n, REFERRING));
    // Whether the question of these words says what it is about: with one word
    // of a named thing, or with two words, or `least`.
    let own = |words: Range<usize>, least: usize| {
        let mut rest = words.start + 1..words.end;
        if refers(words.clone()) || is(words.start, VERBS) && !named(words.start + 1) {
            return false;
        }
        let skipped = [COMMON, JOINING, ASKING, GREETING];
        let about = rest.clone().filter(|n| !skipped.iter().any(|l| is(*n, l)));
        let about = about.count();
        about >= least || about == 1 && rest.any(named)
    };
    let mut cuts = vec![0];
    // The first word of the sentence, or of the question since the last cut.
    let mut start = 0;
    // Whether there was a question of its own since the last cut, and where a
    // later one starts that belongs to the next.
    let (mut asked, mut leads) = (false, None);
    for n in 1..seen.len() {
        let at = seen[n].0.start;
        if quoted
            .iter()
            .any(|q| q.start < at && seen[n - 1].0.end < q.end)
        {
            continue;
        }
        let (Some(left), Some(right)) = (first(start), first(n)) else {
            break;
        };
        let marked = gap(n).contains('?');
        let (question, next) = if marked {
            (is(left, ASKING), is(right, ASKING))
        } else if gap(n).contains([';', '\n']) || is(n, JOINING) {
            let begun = is(left, &["who"])
                || is(left, ASKING) && is(left + 1, VERBS)
                || is(left, VERBS) && subject(left + 1)
                || asks(left);
            // What follows "what did he say when ..." may still be what he
            // said, and "and How Are You" may be a name.
            let clause = |n| {
                (is(n, OPENING) || is(n, &["which", "who", "whose"]))
                    && !(gap(n).contains(',') && asks(n))
            };
            let title = right == n + 1 && !ends(n) && capital(right);
            let clear = left + 1 < n && !(left + 1..n).any(clause) && !title;
            (begun && clear, asks(right))
        } else {
            (false, false)
        };
        if question {
            if own(left..n, if marked { 2 } else { 1 }) {
                (asked, leads) = (true, None);
            } else if asked && !refers(left..n) {
                leads.get_or_insert(seen[start].0.start);
            }
            let end = (right + 1..seen.len()).find(|n| ends(*n));
            if asked && next && own(right..end.unwrap_or(seen.len()), 2) {
                cuts.push(leads.take().unwrap_or(at));
                (asked, start) = (false, n);
            }
        }
        if ends(n) {
            start = n;
        }
    }
    cuts.push(text.len());
    cuts.windows(2)
        .map(|cut| text[cut[0]..cut[1]].trim())
        .filter(|part| !part.is_empty())
        .collect()
}

impl Query {
    /// Only the first `QUERY_CHARS` characters of `text` are searched for.
    /// `order` says how a date such as "3/4" in it is read.
    pub fn new(text: &str, order: Option<DateOrder>) -> Self {
        let end = text.char_indices().nth(QUERY_CHARS);
        let asked = end.map_or(text, |(end, _)| &text[..end]);
        let text = folded(asked);
        let mut days = day_patterns(&text, order);
        let only_days = !days.is_empty();
        let mut day = text.clone();
        if !only_days {
            (days, day) = day_within(&text, order);
        }
        let whole = text.trim();
        let phrase = whole
            .trim_end_matches(['?', '!', '.'])
            .trim_matches('"')
            .trim();
        let phrase = if phrase.is_empty() { whole } else { phrase };
        let mut all: Vec<String> = Vec::new();
        let mut starts: Vec<usize> = Vec::new();
        words(&text, |at, word| {
            all.push(word.to_string());
            starts.push(at);
        });
        let written = written(asked, &starts);
        let mut found: Vec<Word> = Vec::new();
        let mut places: Vec<Option<usize>> = Vec::new();
        for (word, written) in all.iter().zip(&written) {
            let place = found.iter().position(|w| w.text == *word);
            places.push(place.or_else(|| {
                if COMMON.contains(&word.as_str()) || found.len() == QUERY_WORDS {
                    return None;
                }
                found.push(Word {
                    text: word.clone(),
                    written: written.to_string(),
                    stem: stem(word),
                    letters: word.chars().all(char::is_alphabetic),
                    unspaced: word.starts_with(unspaced),
                });
                Some(found.len() - 1)
            }));
        }
        let joined = all
            .windows(2)
            .zip(places.windows(2))
            .map(|(pair, places)| (pair.concat(), places.iter().copied().flatten().collect()))
            .filter(|(_, stands): &(String, Vec<usize>)| !stands.is_empty())
            .collect();
        let codes = text
            .split(|c: char| c.is_whitespace() || unspaced(c))
            .filter(|part| {
                let mut count = 0;
                words(part, |_, _| count += 1);
                count > 1 && part.contains(|c: char| c.is_ascii_digit())
            });
        let quotes = quoted(&text).into_iter().map(|range| &text[range]);
        let mut literal: Vec<String> = quotes.chain(codes).map(unmarked).collect();
        if found.is_empty() {
            // Common words only, as in "to be or not to be".
            literal.push(unmarked(phrase));
        }
        // `words` leaves out the "A" of "vitamin A" and the sign of "C#". The "a"
        // of "find a plumber" and the "I" of "what did I say" aren't needed.
        let small = |n: usize| match written[n] {
            "a" | "I" | "i" => n + 1 < all.len(),
            "A" => n == 0,
            _ => false,
        };
        for (n, _) in all.iter().enumerate().filter(|(_, word)| word.len() == 1) {
            if places[n].is_none() && !small(n) {
                literal.push(all[n.saturating_sub(1)..all.len().min(n.max(1) + 1)].join(" "));
            }
        }
        // Nor has it a common word that is a name as written, or that changes
        // what is asked, as in "US visa", "May invoice", "not paid" and "9 am".
        let lower = asked.contains(char::is_lowercase);
        let common = |n: usize| all.get(n).is_some_and(|w| COMMON.contains(&w.as_str()));
        let needed = |n: usize| match written[n].split(['\'', '’']).next() {
            Some("US" | "IT" | "ID") => lower,
            Some("May" | "Will") => n > 0 || !common(1),
            _ => matches!(all[n].as_str(), "not" | "no"),
        };
        let mut time = times(&text);
        for (n, word) in all.iter().enumerate() {
            if word == "am" && n > 0 && all[n - 1].bytes().all(|b| b.is_ascii_digit()) {
                literal.push(format!("{} am", all[n - 1]));
            } else if needed(n) {
                literal.push(word.clone());
                if word == "may" {
                    time += "may ";
                }
            }
        }
        // "#garden" is the tag, which a record has without its sign.
        let sign = |part: &&str| part.trim_start_matches('#').contains(SIGNS);
        let signed = text.split_whitespace().filter(sign);
        let ends = |c: char| !c.is_alphanumeric() && !SIGNS.contains(&c);
        literal.extend(signed.map(|part| part.trim_matches(ends).to_string()));
        let mut day_words = Vec::new();
        words(&day, |_, word| {
            day_words.extend(found.iter().position(|w| w.text == word));
        });
        let alone = |place: &usize| may_name_a_day(&found[*place].text, order);
        day_words.extend((0..found.len()).filter(alone));
        let mut time_words = Vec::new();
        words(&time, |_, word| {
            time_words.extend(found.iter().position(|w| w.text == word));
        });
        Self {
            phrase: phrase.to_string(),
            literal,
            words: found,
            joined,
            days,
            only_days,
            day_words,
            day: unmarked(&day),
            time: unmarked(&time),
            time_words,
            parts: Vec::new(),
            codes: Vec::new(),
            loose: true,
        }
    }

    /// What someone asked in full. It matches by words and dates only, so
    /// "hi" doesn't find every note with "this" in it.
    pub fn question(text: &str, order: Option<DateOrder>) -> Self {
        Self {
            loose: false,
            ..Self::new(text, order)
        }
    }

    /// What someone typed in a search box that no record holds as it is, to look
    /// for what comes close. A record without a code of it, such as "COMP2511",
    /// "INV-2041" or "2.50", doesn't. None for what is not worth a look: less
    /// than two letters, common words alone, a link, or a word of more than
    /// `FORMS_WORD_CHARS`.
    pub fn close(text: &str, order: Option<DateOrder>) -> Option<Self> {
        let long =
            |word: &str| word.contains("://") || word.chars().nth(FORMS_WORD_CHARS).is_some();
        let letters = text.chars().filter(|c| c.is_alphanumeric() || unspaced(*c));
        if letters.take(2).count() < 2 || text.split_whitespace().any(long) {
            return None;
        }
        let mut query = Self::new(text, order);
        for part in folded(text).split(|c: char| c.is_whitespace() || unspaced(c)) {
            let mut of: Vec<String> = Vec::new();
            words(part, |_, word| of.push(word.to_string()));
            let digit = |word: &str| word.contains(|c: char| c.is_ascii_digit());
            let several = of.len() > 1;
            let code = |word: &&String| {
                digit(word) && (several || word.contains(|c: char| !c.is_ascii_digit()))
            };
            for word in of.iter().filter(code) {
                let place = query.words.iter().position(|w| w.text == *word);
                let code = place.filter(|n| !query.names_day(*n) && !query.names_time(*n));
                query.codes.extend(code);
            }
        }
        (!query.is_empty()).then_some(query)
    }

    /// Has a scan also find the best records for each of `parts`, texts from
    /// this question. One without a word to search for is left out.
    pub fn with_parts<'t>(mut self, parts: impl IntoIterator<Item = &'t str>) -> Self {
        for part in parts {
            let mut places = Vec::new();
            words(&folded(part), |_, word| {
                // They say nothing about the subject, and `COMMON` has only
                // the English ones.
                let skipped = [JOINING, ASKING, GREETING];
                let place = self.words.iter().position(|w| w.text == word);
                places.extend(place.filter(|_| !skipped.iter().any(|l| l.contains(&word))));
            });
            places.sort_unstable();
            places.dedup();
            if !places.is_empty() {
                self.parts.push(places);
            }
        }
        if self.parts.len() < 2 {
            self.parts.clear();
        }
        self
    }

    /// Whether it has no word to search for.
    pub fn is_empty(&self) -> bool {
        self.words.is_empty()
    }

    /// Its words that `text` doesn't match, as [`Scan::absent`] has them.
    pub fn absent_in(&self, text: &str) -> Vec<String> {
        let mut scan = Scan::new(self);
        scan.add((), "", text, false);
        scan.absent()
    }

    /// Whether `text` has all that a record `lacks`, as [`Scan::lacks`] has it.
    /// What names a day or a time counts as there, since a record can have it as
    /// its date.
    pub fn completes(&self, lacks: &[usize], text: &str) -> bool {
        let mut scan = Scan::new(self);
        scan.add((), "", text, false);
        let dated = |place| self.names_day(place) || self.names_time(place);
        let mut lacks = lacks.iter().filter(|place| !dated(**place));
        match scan.seen.first() {
            Some(seen) => lacks.all(|place| !seen.lacks.contains(place)),
            None => lacks.next().is_none(),
        }
    }

    /// Whether the word, or the literal after the words, at `place` is a day.
    fn names_day(&self, place: usize) -> bool {
        match place.checked_sub(self.words.len()) {
            Some(literal) => has_whole(&self.day, &self.literal[literal]),
            None => self.day_words.contains(&place),
        }
    }

    /// Whether the word or the literal at `place` is a time of day, or "May".
    fn names_time(&self, place: usize) -> bool {
        match place.checked_sub(self.words.len()) {
            Some(literal) => has_whole(&self.time, &self.literal[literal]),
            None => self.time_words.contains(&place),
        }
    }

    /// The places of the words, and after them of the literals, that a record
    /// lacks. `best` is how well it matches each word.
    fn lacks(&self, texts: [&str; 2], best: &[u8]) -> Vec<usize> {
        let words = self.words.iter().zip(best).map(|(word, quality)| {
            let digit = word.text.contains(|c: char| c.is_ascii_digit());
            *quality >= if digit { SAME } else { PLURAL }
        });
        let plain = texts.map(|text| {
            let may_have = |part: &String| part.split(' ').all(|word| text.contains(word));
            if self.literal.iter().any(may_have) {
                unmarked(text)
            } else {
                String::new()
            }
        });
        let literal = self.literal.iter();
        let literal = literal.map(|part| {
            let signed = part.contains(SIGNS);
            (0..2).any(|n| has_whole(if signed { texts[n] } else { &plain[n] }, part))
        });
        let places = words.chain(literal).enumerate();
        places.filter(|(_, has)| !has).map(|(n, _)| n).collect()
    }

    /// The query's words that `seen` matches, by place, and how well.
    fn matches(&self, seen: &str) -> Vec<(u8, u8)> {
        let seen_stem = stem(seen);
        let mut out: Vec<(u8, u8)> = Vec::new();
        if let Some(stands) = self.joined.get(seen) {
            out.extend(stands.iter().map(|w| (*w as u8, joining(seen))));
        }
        let spaced = |(_, word): &(usize, &Word)| !word.unspaced;
        for (n, word) in self.words.iter().enumerate().filter(spaced) {
            let quality = quality(word, seen, &seen_stem);
            if quality > 0 {
                out.push((n as u8, quality));
            }
        }
        out
    }
}

/// One matched word: where it is, which word of the query, how well.
type Hit = (u32, u8, u8);

/// Matches words of notes, remembering each distinct word's answer.
struct Matcher<'q> {
    query: &'q Query,
    seen: HashMap<String, Vec<(u8, u8)>>,
}

impl<'q> Matcher<'q> {
    fn new(query: &'q Query) -> Self {
        Self {
            query,
            seen: HashMap::new(),
        }
    }

    /// The words of folded `text` that match, in order.
    fn hits(&mut self, text: &str) -> Vec<Hit> {
        let mut out: Vec<Hit> = Vec::new();
        if self.query.words.is_empty() {
            return out;
        }
        let mut last: (usize, String) = (0, String::new());
        words(text, |at, word| {
            // "off site" for "offsite", "COMP 2511" for "COMP2511".
            if at == last.0 + last.1.len() + 1 {
                for (n, asked) in self.query.words.iter().enumerate() {
                    if asked.text.len() == last.1.len() + word.len()
                        && asked.text.starts_with(&last.1)
                        && asked.text.ends_with(word)
                    {
                        out.push((last.0 as u32, n as u8, joining(&asked.text)));
                    }
                }
            }
            last.0 = at;
            let at = at as u32;
            last.1.clear();
            last.1.push_str(word);
            if let Some(found) = self.seen.get(word) {
                out.extend(found.iter().map(|(n, q)| (at, *n, *q)));
                return;
            }
            let found = self.query.matches(word);
            out.extend(found.iter().map(|(n, q)| (at, *n, *q)));
            if self.seen.len() < REMEMBERED {
                self.seen.insert(word.to_string(), found);
            }
        });
        let before = out.len();
        for (n, asked) in self.query.words.iter().enumerate() {
            if asked.unspaced {
                let places = text.match_indices(&asked.text);
                out.extend(places.map(|(at, _)| (at as u32, n as u8, SAME)));
            }
        }
        if out.len() > before {
            out.sort_by_key(|(at, _, _)| *at);
        }
        out
    }
}

/// Where the phrase is in folded `text`: `Some(true)` at the start of a
/// word, `Some(false)` only inside one. In a script without spaces it can't
/// be told, and counts as the start.
fn holds(text: &str, phrase: &str) -> Option<bool> {
    let mut inside = None;
    let anywhere = phrase.starts_with(unspaced);
    for (at, _) in text.match_indices(phrase) {
        if anywhere || !text[..at].ends_with(|c: char| c.is_alphanumeric() && !unspaced(c)) {
            return Some(true);
        }
        inside = Some(false);
    }
    inside
}

/// `text` with one space for whatever marks and spaces are between its words, so
/// that "annual **budget**" has "annual budget". "5,000" and "2.50" stay whole.
fn unmarked(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for (at, c) in text.char_indices() {
        let within = |c: char| c.is_ascii_digit();
        let number = matches!(c, '.' | ',') && text[..at].ends_with(within);
        if c.is_alphanumeric() || unspaced(c) || number && text[at + 1..].starts_with(within) {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with(' ') {
            out.push(' ');
        }
    }
    out.truncate(out.trim_end().len());
    out
}

/// Whether `text` has `part` without cutting a word or a number at either end.
fn has_whole(text: &str, part: &str) -> bool {
    let inside = |c: char| c.is_alphanumeric() && !unspaced(c);
    let digit = |c: char| c.is_ascii_digit();
    text.match_indices(part).any(|(at, _)| {
        let (before, after) = (&text[..at], &text[at + part.len()..]);
        let left = before.strip_suffix(['.', ',']);
        let right = after.strip_prefix(['.', ',']);
        !(part.starts_with(inside) && before.ends_with(inside)
            || part.ends_with(inside) && after.starts_with(inside)
            || part.starts_with(digit) && left.is_some_and(|text| text.ends_with(digit))
            || part.ends_with(digit) && right.is_some_and(|text| text.starts_with(digit)))
    })
}

/// Groups of matches, best first. Within one, the score orders them.
const TITLE_IS: u8 = 0;
const TITLE_STARTS: u8 = 1;
const TITLE_HOLDS: u8 = 2;
const TEXT_HOLDS: u8 = 3;
const TITLE_WORDS: u8 = 4;
const WORDS: u8 = 5;
const INSIDE_A_WORD: u8 = 6;

struct Seen<T> {
    item: T,
    group: u8,
    /// How well each word of the query matches in the title, and at all.
    title: Vec<u8>,
    best: Vec<u8>,
    hits: Vec<Hit>,
    lacks: Vec<usize>,
}

fn raise(best: &mut [u8], hits: &[Hit]) {
    for (_, word, quality) in hits {
        let word = usize::from(*word);
        best[word] = best[word].max(*quality);
    }
}

/// A search under way: add every note, newest first, then rank them.
pub struct Scan<'q, T> {
    matcher: Matcher<'q>,
    all: usize,
    seen: Vec<Seen<T>>,
    /// Whether a record that was found has the whole query.
    whole: bool,
}

impl<'q, T> Scan<'q, T> {
    pub fn new(query: &'q Query) -> Self {
        Self {
            matcher: Matcher::new(query),
            all: 0,
            seen: Vec::new(),
            whole: false,
        }
    }

    /// `daily` says that a title that is a date makes this a daily note.
    pub fn add(&mut self, item: T, title: &str, text: &str, daily: bool) {
        self.all += 1;
        let query = self.matcher.query;
        let phrase = &query.phrase;
        let named = daily && !query.days.is_empty() && daily_title_matches(title, &query.days);
        let (title, text) = (folded(title.trim()), folded(text));
        let in_title = holds(&title, phrase);
        let mut group = if title == *phrase {
            TITLE_IS
        } else if title.starts_with(phrase.as_str()) {
            TITLE_STARTS
        } else if in_title == Some(true) {
            TITLE_HOLDS
        } else {
            match holds(&text, phrase) {
                Some(true) => TEXT_HOLDS,
                inside if inside.or(in_title).is_some() => INSIDE_A_WORD,
                _ => WORDS,
            }
        };
        let whole = group != WORDS;
        if named {
            group = group.min(if query.only_days {
                TITLE_STARTS
            } else {
                TEXT_HOLDS
            });
        }
        let mut in_title = vec![0; query.words.len()];
        raise(&mut in_title, &self.matcher.hits(&title));
        let mut hits = self.matcher.hits(&text);
        let mut best = in_title.clone();
        raise(&mut best, &hits);
        if (group == WORDS || !(query.loose || named)) && best.iter().all(|q| *q == 0) {
            return;
        }
        if query.codes.iter().any(|code| best[*code] < NUMBERS_JOINED) {
            return;
        }
        self.whole |= whole;
        let mut lacks = query.lacks([&title, &text], &best);
        lacks.retain(|place| !(named && query.names_day(*place)));
        hits.truncate(NOTE_HITS);
        hits.shrink_to_fit();
        self.seen.push(Seen {
            item,
            group,
            title: in_title,
            best,
            hits,
            lacks,
        });
    }

    /// The query's words, as written there, that no record added so far has.
    /// Whatever finds a record counts: a near spelling, and part of a word when
    /// that is the whole query. Left out are words that name a day or a time,
    /// which a record can have as its date, and those of a script without
    /// spaces, where a whole clause is one word.
    pub fn absent(&self) -> Vec<String> {
        let query = self.matcher.query;
        if self.whole {
            return Vec::new();
        }
        let absent = |place: &usize| {
            !query.day_words.contains(place)
                && !query.time_words.contains(place)
                && !query.words[*place].unspaced
                && self.seen.iter().all(|note| note.best[*place] == 0)
        };
        let places = (0..query.words.len()).filter(absent);
        places.map(|n| query.words[n].written.clone()).collect()
    }

    fn weights(&self) -> Weights {
        let mut weights = Weights::default();
        for word in 0..self.matcher.query.words.len() {
            let qualities = || self.seen.iter().map(|note| note.best[word]);
            // A near spelling counts only when no note has the word itself.
            let least = qualities().max().unwrap_or(0).clamp(1, OTHER_FORM);
            let having = qualities().filter(|q| *q >= least).count() as f64;
            let rarity = (1.0 + (self.all as f64 - having + 0.5) / (having + 0.5)).ln();
            weights.0.push((least, rarity));
        }
        weights
    }

    /// The records that have at least half as much of the query's words, by
    /// how rare they are, as the one that has the most.
    pub fn strong(&self) -> Vec<&T> {
        let weights = self.weights();
        let had = |note: &Seen<T>| -> f64 {
            let each = note.best.iter().enumerate();
            each.map(|(word, q)| weights.of(word, *q)).sum()
        };
        let most = self.seen.iter().map(had).fold(0.0, f64::max);
        let strong = self.seen.iter().filter(|note| had(note) * 2.0 >= most);
        strong.map(|note| &note.item).collect()
    }

    /// Each record found, with what it lacks of the query: nothing when it has
    /// every word, and each code, number and quoted phrase as it is written. A
    /// daily note has the day it is for.
    pub fn lacks(&self) -> impl Iterator<Item = (&T, &[usize])> {
        self.seen.iter().map(|note| (&note.item, &note.lacks[..]))
    }

    /// For each part of the query, the records that match it best, all of one
    /// score, in the order they were added. None when even those have few of
    /// its words.
    pub fn best_of_parts(&self) -> Vec<Vec<&T>> {
        let weights = self.weights();
        let best = |words: &Vec<usize>| {
            let sum = |qualities: &[u8]| -> f64 {
                let each = words.iter().map(|word| weights.of(*word, qualities[*word]));
                each.sum()
            };
            let (mut most, mut found) = (0.0, Vec::new());
            for note in &self.seen {
                let had = sum(&note.best);
                if had == 0.0 {
                    continue;
                }
                let hits = note.hits.iter().copied();
                let hits: Vec<Hit> = hits
                    .filter(|(_, word, _)| words.contains(&usize::from(*word)))
                    .collect();
                let score = had + sum(&note.title) + weights.nearest(&hits);
                if score > most {
                    (most, found) = (score, Vec::new());
                }
                if score == most {
                    found.push((had, &note.item));
                }
            }
            let all: f64 = words.iter().map(|word| weights.0[*word].1).sum();
            found.retain(|(had, _)| *had >= all * PART_SHARE);
            found.into_iter().map(|(_, item)| item).collect()
        };
        self.matcher.query.parts.iter().map(best).collect()
    }

    /// The notes that match, best first: the phrase as written, then titles
    /// with every word, then by how many of the words a note has and how
    /// rare those are, a word in the title counting twice and so does one
    /// near the others. Equal ones stay in the order they were added.
    pub fn ranked(self) -> (Vec<T>, Weights) {
        let count = self.matcher.query.words.len();
        let weights = self.weights();
        let mut order: Vec<(u8, f64, T)> = self
            .seen
            .into_iter()
            .filter_map(|note| {
                let sum = |qualities: &[u8]| -> f64 {
                    let each = qualities.iter().enumerate();
                    each.map(|(word, q)| weights.of(word, *q)).sum()
                };
                let score = sum(&note.best) + sum(&note.title) + weights.nearest(&note.hits);
                let every = count > 0 && (0..count).all(|w| weights.of(w, note.title[w]) > 0.0);
                let group = match note.group {
                    WORDS | INSIDE_A_WORD if every => TITLE_WORDS,
                    WORDS if score == 0.0 => return None,
                    INSIDE_A_WORD if score > 0.0 => WORDS,
                    group => group,
                };
                Some((group, score, note.item))
            })
            .collect();
        order.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.total_cmp(&a.1)));
        let items = order.into_iter().map(|(_, _, item)| item).collect();
        (items, weights)
    }
}

/// For each word of a query, the worst match that counts and how rare the
/// word is in the notes searched.
#[derive(Debug, Default)]
pub struct Weights(Vec<(u8, f64)>);

impl Weights {
    fn of(&self, word: usize, quality: u8) -> f64 {
        let (least, rarity) = self.0[word];
        if quality >= least {
            rarity * worth(quality)
        } else {
            0.0
        }
    }

    fn sum(&self, hits: impl Iterator<Item = Hit>) -> f64 {
        let mut best = vec![0.0_f64; self.0.len()];
        for (_, word, quality) in hits {
            let word = usize::from(word);
            best[word] = best[word].max(self.of(word, quality));
        }
        best.iter().sum()
    }

    /// The most that words within `NEAR` of each other come to.
    fn nearest(&self, hits: &[Hit]) -> f64 {
        let mut most = 0.0_f64;
        let mut end = 0;
        for (n, (from, _, _)) in hits.iter().enumerate() {
            let before = end;
            while end < hits.len() && hits[end].0 - from <= NEAR as u32 {
                end += 1;
            }
            // Nothing new came in, so this is part of the one before.
            if end > before {
                most = most.max(self.sum(hits[n..end].iter().copied()));
            }
        }
        most
    }
}

/// Part of a note that matched, and the heading it is under, in the form
/// `note_write::section` takes.
#[derive(Debug, PartialEq, Eq)]
pub struct Passage {
    pub text: String,
    pub heading: Option<String>,
}

/// A line of a note, or a sentence of a long one.
struct Piece {
    range: Range<usize>,
    /// Whether blank lines come before it, which are shown as one.
    apart: bool,
    /// Its length, with the blank line.
    chars: usize,
    /// The piece that is the heading this one is under, or is.
    heading: Option<usize>,
    hits: Vec<Hit>,
}

/// The lines of `text` as pieces of at most `limit` characters.
fn pieces(matcher: &mut Matcher, text: &str, limit: usize) -> (Vec<Piece>, Vec<(usize, String)>) {
    let lines: Vec<&str> = text.lines().collect();
    let titles: HashMap<usize, &str> = headings(&lines)
        .into_iter()
        .map(|(line, _, title)| (line, title))
        .collect();
    let mut out: Vec<Piece> = Vec::new();
    let mut named: Vec<(usize, String)> = Vec::new();
    let mut heading = None;
    let mut from = 0;
    let mut apart = false;
    for (n, line) in text.split_inclusive('\n').enumerate() {
        let title = titles.get(&n);
        if let Some(title) = title {
            heading = Some(out.len());
            named.push((out.len(), (*title).to_string()));
        }
        // Room for the blank line that may come before it.
        for part in sentences(line, limit.saturating_sub(1)) {
            let shown = line[part.clone()].trim();
            if shown.is_empty() {
                apart = true;
                continue;
            }
            out.push(Piece {
                range: from + part.start..from + part.end,
                apart,
                chars: line[part].chars().count() + usize::from(apart),
                heading,
                hits: matcher.hits(&folded(shown)),
            });
            apart = false;
        }
        from += line.len();
    }
    (out, named)
}

/// `line` cut into sentences when it is over half of `limit`, and those
/// at a space when they are still over it.
fn sentences(line: &str, limit: usize) -> Vec<Range<usize>> {
    let long = line.chars().count() > limit / 2;
    let mut out = Vec::new();
    let (mut from, mut chars, mut space) = (0, 0, None);
    let mut ended = false;
    for (at, c) in line.char_indices().filter(|_| long) {
        chars += 1;
        if c.is_whitespace() {
            let next = at + c.len_utf8();
            if ended || chars >= limit {
                out.push(from..next);
                (from, chars, space) = (next, 0, None);
            } else {
                space = Some((next, chars));
            }
        } else if chars >= limit {
            let (next, taken) = space.unwrap_or((at, chars - 1));
            out.push(from..next);
            (from, chars, space) = (next, chars - taken, None);
        }
        ended = matches!(c, '.' | '!' | '?');
    }
    out.push(from..line.len());
    out
}

/// The run of unused pieces under one heading, starting with a match, whose
/// words come to the most in at most `limit` characters.
fn best_run(
    pieces: &[Piece],
    used: &[bool],
    weights: &Weights,
    limit: usize,
) -> Option<Range<usize>> {
    let mut best: Option<(f64, Range<usize>)> = None;
    for from in (0..pieces.len()).filter(|n| !used[*n]) {
        if weights.sum(pieces[from].hits.iter().copied()) == 0.0 {
            continue;
        }
        let (mut to, mut chars) = (from, 0);
        while to < pieces.len()
            && !used[to]
            && pieces[to].heading == pieces[from].heading
            && chars + pieces[to].chars <= limit
        {
            chars += pieces[to].chars;
            to += 1;
        }
        let score = weights.sum(pieces[from..to].iter().flat_map(|p| p.hits.iter().copied()));
        if to > from && best.as_ref().is_none_or(|(most, _)| score > *most) {
            best = Some((score, from..to));
        }
    }
    // Room left at the end of a section goes to the lines before the match.
    best.map(|(_, mut run)| {
        let mut chars: usize = pieces[run.clone()].iter().map(|p| p.chars).sum();
        while let Some(before) = run.start.checked_sub(1) {
            if used[before]
                || pieces[before].heading != pieces[run.start].heading
                || chars + pieces[before].chars > limit
            {
                break;
            }
            chars += pieces[before].chars;
            run.start = before;
        }
        run
    })
}

/// The pieces of `run` as text.
fn shown(text: &str, pieces: &[Piece]) -> String {
    let mut out = String::new();
    for piece in pieces {
        if piece.apart && !out.is_empty() {
            out.push('\n');
        }
        out.push_str(&text[piece.range.clone()]);
    }
    out
}

/// The part of `text` that matches `query` best, at most `limit`
/// characters, cut at the ends of lines or sentences; the note's start when
/// only its title matched. None for a note without text.
pub fn passage(query: &Query, weights: &Weights, text: &str, limit: usize) -> Option<Passage> {
    let mut matcher = Matcher::new(query);
    let (pieces, named) = pieces(&mut matcher, text, limit);
    let used = vec![false; pieces.len()];
    let skipped = crate::markdown::scan::frontmatter_len(text).unwrap_or(0);
    let best = best_run(&pieces, &used, weights, limit).map(|mut run| {
        // Frontmatter shows only from a line that matched.
        while run.len() > 1
            && pieces[run.start].range.start < skipped
            && pieces[run.start].hits.is_empty()
        {
            run.start += 1;
        }
        run
    });
    let run = best.or_else(|| {
        // Matched by part of a word, by common words or by its title.
        let holding = |p: &Piece| folded(&text[p.range.clone()]).contains(&query.phrase);
        let from = pieces
            .iter()
            .position(holding)
            .filter(|_| !query.phrase.is_empty())
            .or_else(|| pieces.iter().position(|p| p.range.start >= skipped))?;
        let mut chars = 0;
        let more = pieces[from..].iter().take_while(|p| {
            chars += p.chars;
            chars <= limit && p.heading == pieces[from].heading
        });
        Some(from..from + more.count())
    })?;
    if run.is_empty() {
        return None;
    }
    let shown = shown(text, &pieces[run.clone()]);
    let shown = shown.trim();
    let heading = pieces[run.start]
        .heading
        .and_then(|at| named.iter().find(|(piece, _)| *piece == at))
        // Another section with the same heading, earlier in the note, is
        // the one that a read by heading would answer.
        .filter(|(at, title)| {
            let mut same = named.iter().filter(|(_, t)| t.eq_ignore_ascii_case(title));
            same.next().is_some_and(|(first, _)| first == at) && section(text, title).is_ok()
        })
        .map(|(_, title)| title.clone());
    Some(Passage {
        text: shown.to_string(),
        heading,
    })
}

/// The words of `text`, as they are written there, that make a record with this
/// `title` match `query`, each once. None when the title matches as much of it.
pub fn matched(query: &Query, weights: &Weights, title: &str, text: &str) -> Vec<String> {
    let mut matcher = Matcher::new(query);
    let mut counted = |folded: &str| -> Vec<Hit> {
        let hits = matcher.hits(folded).into_iter();
        hits.filter(|(_, word, quality)| weights.of(usize::from(*word), *quality) > 0.0)
            .collect()
    };
    let in_title = counted(&folded(title));
    let lower = folded(text);
    let hits = counted(&lower);
    let named = |hit: &Hit| in_title.iter().any(|(_, word, _)| *word == hit.1);
    if hits.iter().all(named) {
        return Vec::new();
    }
    let mut starts = Vec::new();
    words(&lower, |at, _| starts.push(at));
    let written = written(text, &starts);
    let mut out: Vec<String> = Vec::new();
    for (at, word, _) in hits {
        let asked = &query.words[usize::from(word)];
        let word = match starts.binary_search(&(at as usize)) {
            Ok(n) if !asked.unspaced => written[n],
            _ => asked.text.as_str(),
        };
        if !out.iter().any(|seen| seen == word) {
            out.push(word.to_string());
        }
    }
    out
}

/// `text` cut to the one passage of at most `limit` characters that matches
/// `query` best, or its start, with "…" where something was left out.
pub fn shortened(query: &Query, text: &str, limit: usize) -> String {
    let mut scan = Scan::new(query);
    scan.add((), "", text, false);
    let (_, weights) = scan.ranked();
    let found = passage(query, &weights, text, limit).map_or(String::new(), |p| p.text);
    let before = if text.trim_start().starts_with(&found) {
        ""
    } else {
        "…"
    };
    let after = if text.trim_end().ends_with(&found) {
        ""
    } else {
        "…"
    };
    format!("{before}{found}{after}")
}

/// `text` cut to `limit` characters: its best passages first, then its
/// start, shown in the note's order under their headings, with "…" where
/// something was left out.
pub fn excerpt(query: &Query, weights: &Weights, text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    let mut matcher = Matcher::new(query);
    let (pieces, _) = pieces(&mut matcher, text, NEAR.min(limit));
    let mut used = vec![false; pieces.len()];
    // Room for the last "…" line; the others count with what they surround.
    let mut left = limit.saturating_sub(2);
    let cost = |used: &[bool], n: usize| if used[n] { 0 } else { pieces[n].chars };
    while let Some(run) = best_run(&pieces, &used, weights, NEAR.min(left)) {
        let chars: usize = pieces[run.clone()].iter().map(|p| p.chars).sum();
        // Its heading, and a "…" line before each.
        let heading = pieces[run.start].heading.filter(|h| !run.contains(h));
        let needed = chars + heading.map_or(0, |h| cost(&used, h)) + 6;
        if needed > left {
            break;
        }
        left -= needed;
        used[run].fill(true);
        if let Some(heading) = heading {
            used[heading] = true;
        }
    }
    for n in 0..pieces.len() {
        let chars = cost(&used, n);
        if chars > left {
            break;
        }
        left -= chars;
        used[n] = true;
    }
    let mut out = String::new();
    let mut last = None;
    for (n, piece) in pieces.iter().enumerate().filter(|(n, _)| used[*n]) {
        if last != n.checked_sub(1) {
            out.truncate(out.trim_end().len());
            out.push_str(if out.is_empty() { "…\n" } else { "\n…\n" });
        } else if piece.apart && !out.is_empty() {
            out.push('\n');
        }
        out.push_str(&text[piece.range.clone()]);
        last = Some(n);
    }
    out.truncate(out.trim_end().len());
    if last.is_some_and(|n| n + 1 < pieces.len()) {
        out.push_str("\n…");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_plural_or_possessive_finds_the_word_and_no_other() {
        for (asked, forms) in [
            ("stickers", vec!["sticker"]),
            ("boxes", vec!["boxe", "box"]),
            ("cases", vec!["case", "cas"]),
            ("quizzes", vec!["quizze", "quizz", "quiz"]),
            ("potatoes", vec!["potatoe", "potato"]),
            ("movies", vec!["movie", "movy"]),
            ("parties", vec!["partie", "party"]),
            ("party", vec!["parties"]),
            ("skies", vec!["skie", "sky"]),
            ("days", vec!["day"]),
            ("day", vec![]),
            ("printer's", vec!["printer"]),
            ("printer’s", vec!["printer"]),
            ("party's", vec!["party", "parties"]),
            ("printers'", vec!["printers", "printer"]),
            ("menus", vec!["menu"]),
            ("apis", vec!["api"]),
            ("lenses", vec!["lense", "lens"]),
            ("follow-ups", vec!["follow-up"]),
            ("check-ins'", vec!["check-ins", "check-in"]),
            ("to-dos", vec!["to-do"]),
            ("side-parties", vec!["side-partie", "side-party"]),
        ] {
            assert_eq!(
                other_forms(asked).remove(asked).unwrap_or_default(),
                forms,
                "{asked}"
            );
        }
        for word in [
            "bus",
            "gas",
            "is",
            "as",
            "class",
            "status",
            "this",
            "news",
            "canvas",
            "thus",
            "good-news",
            "it's",
            "1990s",
            "a4s",
            "cafés",
            "книги",
            "node.js",
            "c++",
            "-ups",
            "(pop-ups",
        ] {
            assert!(other_forms(word).is_empty(), "{word}");
        }
    }

    #[test]
    fn quoted_words_have_no_other_forms() {
        let forms = |query: &str| -> Vec<String> { other_forms(query).into_keys().collect() };
        assert_eq!(forms("Stickers, printers?"), ["printers", "stickers"]);
        assert_eq!(forms("\"old stickers here\" printers"), ["printers"]);
        assert_eq!(forms("“old stickers here” printers"), ["printers"]);
        assert_eq!(forms("12\" stickers"), ["stickers"]);
    }

    /// `other_forms` is for searches that need every word, so that they and
    /// this one find the same plurals.
    #[test]
    fn another_form_of_a_word_is_told_from_a_near_spelling() {
        let form = |asked: &str, written: &str| {
            let query = Query::new(asked, None);
            quality(&query.words[0], written, &stem(written))
        };
        for (asked, written) in [
            ("stickers", "sticker"),
            ("boxes", "box"),
            ("cases", "case"),
            ("quizzes", "quiz"),
            ("potatoes", "potato"),
            ("movies", "movie"),
            ("parties", "party"),
            ("party", "parties"),
            ("skies", "sky"),
            ("days", "day"),
            ("eggs", "egg"),
            ("fees", "fee"),
            ("printer's", "printer"),
            ("menus", "menu"),
            ("menu", "menus"),
            ("apis", "api"),
            ("skis", "ski"),
            ("tries", "try"),
            ("lenses", "lens"),
            ("statuses", "status"),
        ] {
            assert!(form(asked, written) >= PLURAL, "{asked}, {written}");
        }
        assert_eq!(form("evening", "even"), OTHER_FORM);
        for (asked, written) in [
            ("news", "new"),
            ("mars", "mar"),
            ("thus", "thu"),
            ("ski", "sky"),
            ("skis", "skies"),
            ("tri", "try"),
            ("status", "statue"),
            ("harris", "harry"),
            ("venus", "venue"),
        ] {
            assert!(form(asked, written) < OTHER_FORM, "{asked}, {written}");
            assert!(form(written, asked) < OTHER_FORM, "{written}, {asked}");
        }
    }

    /// The notes `ask` finds among `(title, text)`, by title.
    fn found<'a>(ask: &str, notes: &[(&'a str, &str)]) -> Vec<&'a str> {
        let query = Query::new(ask, None);
        let mut scan = Scan::new(&query);
        for (title, text) in notes {
            scan.add(*title, title, text, true);
        }
        scan.ranked().0
    }

    fn weights(query: &Query, text: &str) -> Weights {
        let mut scan = Scan::new(query);
        scan.add((), "", text, false);
        scan.ranked().1
    }

    #[test]
    fn the_phrase_comes_before_titles_and_titles_before_more_words() {
        let notes = [
            ("Newest", "a harbour with one lantern"),
            ("Harbour lantern", "nothing else"),
            ("Old", "the lantern harbour in full"),
            ("The lantern harbour walk", ""),
            ("Lantern harbour", ""),
            ("Weather", "rain"),
        ];
        assert_eq!(
            found("lantern harbour", &notes),
            [
                "Lantern harbour",
                "The lantern harbour walk",
                "Old",
                "Harbour lantern",
                "Newest"
            ]
        );
    }

    #[test]
    fn a_rare_word_counts_for_more_than_a_common_one() {
        let notes = [
            ("One", "team lunch"),
            ("Two", "team lunch again"),
            ("Three", "team lunch once more"),
            ("Four", "the glacier"),
        ];
        assert_eq!(found("team glacier", &notes)[0], "Four");
    }

    #[test]
    fn codes_and_amounts_match_however_they_are_written() {
        for (ask, text) in [
            ("COMP2511", "Room for comp 2511"),
            ("comp-2511 room", "COMP2511 is in the Quad"),
            ("$1,975", "a levy of 1975"),
            ("1975", "a levy of $1,975."),
            ("489", "paid $489.50"),
            ("off site", "the offsite"),
            ("cafe", "Café"),
        ] {
            assert_eq!(found(ask, &[("Note", text)]), ["Note"], "{ask}");
        }
        for (ask, text) in [
            ("COMP2511", "COMP2521"),
            ("1975", "1976"),
            ("ZX9000", "ZX9001 and 9000"),
            ("2.50", "2.99"),
            ("%", "100"),
            ("f_rn", "ferns"),
            // As short as "cat" and "car", though longer in bytes.
            ("мама", "папа"),
            ("кот", "код"),
            ("東京", "東北"),
        ] {
            assert!(found(ask, &[("Note", text)]).is_empty(), "{ask}");
        }
    }

    #[test]
    fn a_word_matches_inside_text_written_without_spaces() {
        let notes = [("New", "来週東京へ行く"), ("Old", "東京 まで")];
        assert_eq!(found("東京", &notes), ["New", "Old"]);
        for (ask, text) in [
            ("東京 旅行", "来週東京へ行く"),
            ("comp2511 lecture", "COMP2511の講義"),
            ("서울 여행", "서울에서 만나요"),
            ("น้ำ ปลา", "ดื่มน้ำเยอะ"),
        ] {
            let notes = [("Other", "雨 นานา 부산"), ("Note", text)];
            assert_eq!(found(ask, &notes), ["Note"], "{ask}");
        }
        let notes = [("New", "her parents"), ("Old", "the rent")];
        assert_eq!(found("rent", &notes), ["Old", "New"]);
    }

    #[test]
    fn a_date_finds_its_daily_note_inside_a_sentence_too() {
        let notes = [
            ("Run plan", "10 laps in November"),
            ("2026-11-10", "Rain."),
            ("2026-11-11", "Sun."),
        ];
        for ask in ["10 november", "What did I do on 10 November?", "2026-11-10"] {
            assert_eq!(found(ask, &notes)[0], "2026-11-10", "{ask}");
        }
        // A month alone names no day, and "1/2" is an amount here.
        let notes = [("Dough", "1/2 cup of milk"), ("2026-02-01", "Rain.")];
        assert_eq!(found("1/2 cup of milk or water", &notes), ["Dough"]);
        assert_eq!(found("how was February", &notes), Vec::<&str>::new());
    }

    #[test]
    fn part_of_a_word_matches_a_search_but_not_a_question() {
        let matches = |query: Query| {
            let mut scan = Scan::new(&query);
            scan.add((), "Ferns", "Water this.", false);
            !scan.ranked().0.is_empty()
        };
        assert!(matches(Query::new("hi", None)));
        assert!(!matches(Query::question("hi", None)));
        assert!(!matches(Query::question("", None)));
        assert!(matches(Query::question("Which ferns?", None)));
    }

    #[test]
    fn a_near_spelling_counts_only_when_no_note_has_the_word() {
        let notes = [("Paint", "quite dry"), ("Plumber", "his quote")];
        assert_eq!(found("quote", &notes), ["Plumber"]);
        assert_eq!(found("qoute", &notes), ["Plumber"]);
    }

    #[test]
    fn a_question_is_split_only_where_each_side_asks_something() {
        for (question, want) in [
            (
                "When is the dentist, and what did we decide about the garden fence?",
                &[
                    "When is the dentist,",
                    "and what did we decide about the garden fence?",
                ][..],
            ),
            (
                "Is the dentist on Friday? Who has the key? Thanks.",
                &["Is the dentist on Friday?", "Who has the key? Thanks."],
            ),
            (
                "Who paid the plumber, and what is the wifi password?",
                &["Who paid the plumber,", "and what is the wifi password?"],
            ),
            (
                "Hi Bo. what is overdue and how many tablets does the cat take?",
                &[
                    "Hi Bo. what is overdue",
                    "and how many tablets does the cat take?",
                ],
            ),
            (
                "- what is the wifi password\n- where's the boiler key",
                &["- what is the wifi password\n-", "where's the boiler key"],
            ),
            (
                "Wo ist der Schlüssel? Und wann kommt Ida?",
                &["Wo ist der Schlüssel?", "Und wann kommt Ida?"],
            ),
            (
                "Where is the spare key? When is the dentist?",
                &["Where is the spare key?", "When is the dentist?"],
            ),
            (
                "Which tasks are overdue? Who tunes the piano?",
                &["Which tasks are overdue?", "Who tunes the piano?"],
            ),
            (
                "Did Ada pay the rent? What is the wifi password?",
                &["Did Ada pay the rent?", "What is the wifi password?"],
            ),
            (
                "What did Oswin quote for the roof, and when does the choir sing?",
                &[
                    "What did Oswin quote for the roof,",
                    "and when does the choir sing?",
                ],
            ),
            (
                "How much is the rent and where is my passport?",
                &["How much is the rent", "and where is my passport?"],
            ),
            (
                "What is overdue, where is the drill, and when is the quiz?",
                &[
                    "What is overdue, where is the drill,",
                    "and when is the quiz?",
                ],
            ),
            (
                "Where is the drill; when is the quiz?",
                &["Where is the drill;", "when is the quiz?"],
            ),
            (
                "Who has the ladder, but where are the keys?",
                &["Who has the ladder,", "but where are the keys?"],
            ),
            (
                "What did Dr Vance say about Ilse? What did we decide about the fence? When is the quiz?",
                &[
                    "What did Dr Vance say about Ilse?",
                    "What did we decide about the fence?",
                    "When is the quiz?",
                ],
            ),
            // A lead-in goes with the question after it, one that refers with
            // the one before it.
            (
                "Can you help me? Where is the spare key? When is the dentist?",
                &[
                    "Can you help me? Where is the spare key?",
                    "When is the dentist?",
                ],
            ),
            (
                "Where is the spare key? Can you look it up? When is the dentist?",
                &[
                    "Where is the spare key? Can you look it up?",
                    "When is the dentist?",
                ],
            ),
            (
                "Where is the spare key? Do you remember? When is the dentist?",
                &[
                    "Where is the spare key?",
                    "Do you remember? When is the dentist?",
                ],
            ),
            (
                "Where is the spare key? Is it urgent? When is the dentist? Do you know?",
                &[
                    "Where is the spare key? Is it urgent?",
                    "When is the dentist? Do you know?",
                ],
            ),
            (
                "Could you check my notes? When is the dentist, and where is the spare key?",
                &[
                    "Could you check my notes? When is the dentist,",
                    "and where is the spare key?",
                ],
            ),
            ("", &[]),
        ] {
            assert_eq!(parts(question), want, "{question}");
        }
        for question in [
            "When is the dentist?",
            "What did Prof. Lee recommend for the thesis?",
            "What did Prof. Will say?",
            "How long is the walk between the river and the mill?",
            "What did Ada say and do about the roof?",
            "When did Ada, my sister, move to Ghent?",
            "Where can I watch harry potter and the goblet of fire?",
            "Did the plumber and the electrician agree on the date?",
            "What are the pros and the cons of the heat pump?",
            "Is Ada, who is the best cook, at home?",
            "Did Ada say what Ben paid and when he gets the key?",
            "When Ada has the car, where is the key?",
            "How and why did the pump break?",
            "When did Ada and Will move?",
            "Where is the key? The blue one?",
            "Who sang in What's Up, Doc? with Ada?",
            "Do you know\nwhere the key is",
            "What did Prof. Will say? Will he call?",
            "Can you help me? Where is the spare key?",
            "Could you check my notes? Where is the spare key?",
            "Do you remember? Where is the spare key?",
            "Can you look it up? Where is the spare key?",
            "Did you know? Where is the spare key?",
            "Is it urgent? Where is the spare key?",
            "What was the reason, why did the pump break?",
            "Where is the spare key? Do you remember?",
            "Where is the spare key? Can you check my notes?",
            "Where is the spare key? Is it urgent?",
            "Where is the spare key? Who knows?",
            "Where is the spare key and do you remember?",
            "Did Ada ask, where is the key?",
            "Who wrote the book, What Is the What?",
            "Who sang Hello, How Are You?",
            "Who sang Hello and How Are You?",
            "What did Ada answer when Ben asked her where and when is the party?",
            "What did Ada say when Ben asked who paid and when is the party?",
            "Do you know where and when is the party?",
            "Hi! Can you help? Do you remember? Where is the spare key?",
            "Can you help me, and where is the spare key?",
            "Can you help me\nwhere is the spare key",
            "Would you mind having a look? When is the dentist?",
            "Have you seen my notes? When is the dentist?",
            "Will you look for me? Who has the ladder?",
            "How are you? Where is the spare key?",
            "What do you think? Where is the spare key?",
            "Can I ask something? Where is the spare key?",
            "Did I tell you? Where is the spare key?",
            "Is there news? When is the dentist?",
            "Is that right? When is the dentist?",
            "Is anyone there? When is the dentist?",
            "What happened? Why did the pump break?",
            "What is wrong? Why did the pump break?",
            "What colour is it? Where is the spare key?",
            "Where did she put it? Where is the spare key?",
            "¿Cómo estás? ¿Dónde está la llave?",
            "When is Ada, my sister, back from Ghent?",
            "Where is the drill, the big one?",
            "In May, when is the dentist?",
            "Before the trip, what is there to pack?",
            "What did Ada, Ben and Cy bring to the picnic?",
            "When does Will, the plumber, come?",
            "Who is Ada, and who is Ben?",
            "What did Ben say, is the roof done?",
            "Ben, where is the ladder?",
            "What is the plan if Ada is late, or if the train is?",
            "Is Ada, or is Ben, the owner of the drill?",
            "Who sang What's Up and Where Is the Love?",
            "Is there jam, bread and oil?",
            "Florence and the Machine",
            "What did Mr. Lee pay on Friday, 5 March?",
            "Who sang \"When is it? And what is the plan\" and “Who; what”",
        ] {
            assert_eq!(parts(question), [question]);
        }
    }

    #[test]
    fn a_part_finds_its_own_best_records() {
        let notes = [
            ("Dentist", "A visit for Ilse."),
            ("Dentist again", "The dentist saw Ilse."),
            ("Fence", "Cedar."),
            ("Fence", "Pine."),
            ("Milk", "Two pints."),
        ];
        let found = |ask: &str| {
            let query = Query::question(ask, None).with_parts(parts(ask));
            let mut scan = Scan::new(&query);
            for (at, (title, text)) in notes.iter().enumerate() {
                scan.add(at, title, text, true);
            }
            let found = scan.best_of_parts();
            found
                .iter()
                .map(|part| part.iter().map(|at| **at).collect::<Vec<_>>())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            found("When does Ilse see the dentist and where is the fence? What about a submarine?"),
            [vec![1], vec![2, 3], vec![]]
        );
        // One part, however many sentences.
        for ask in ["When is the dentist?", "Hi! When is the dentist? Thanks."] {
            assert!(found(ask).is_empty(), "{ask}");
        }
        assert!(found("Where is the dentist and how do I pay Ilse for it?").is_empty());
    }

    #[test]
    fn a_passage_names_a_section_that_holds_it() {
        let text = format!(
            "---\nkind: log\n---\n# Log\n{}\n## Sink\nThe plumber came.\nHe moved the sink.\n\n## Paint\nWhite.\n",
            "Nothing to report today.\n".repeat(80)
        );
        let query = Query::new("plumber sink", None);
        let found = passage(&query, &weights(&query, &text), &text, 400).unwrap();
        assert_eq!(found.heading.as_deref(), Some("Sink"));
        assert_eq!(found.text, "## Sink\nThe plumber came.\nHe moved the sink.");
        assert!(section(&text, "Sink").unwrap().contains(&found.text));

        // The second "Day" can't be read by its heading.
        let text = "## Day\nRain.\n## Day\nThe plumber came.\n";
        let found = passage(&query, &weights(&query, text), text, 400).unwrap();
        assert_eq!(found.heading, None);
        assert!(found.text.contains("plumber"));

        // Only the title matched: the note's start, after its frontmatter.
        // It stays out of a short note's match too.
        for line in ["White walls.", "The plumber came."] {
            let text = format!("---\nkind: log\n---\n{line}\n");
            let found = passage(&query, &weights(&query, &text), &text, 400).unwrap();
            assert_eq!(found.text, line);
        }
    }

    #[test]
    fn a_long_line_is_cut_at_sentences() {
        let line = format!(
            "{}The plumber quoted for the sink. {}",
            "It was a long and quiet day. ".repeat(40),
            "Then it rained. ".repeat(40)
        );
        let query = Query::new("plumber quote", None);
        let found = passage(&query, &weights(&query, &line), &line, 100).unwrap();
        assert!(found.text.starts_with("The plumber quoted for the sink."));
        assert!(found.text.ends_with('.'), "{}", found.text);
        assert!(found.text.chars().count() <= 100);

        // Cut at a space exactly at the limit, after a blank line.
        let line = format!("Walls.\n\nplumber {}", "abc ".repeat(60));
        let query = Query::new("plumber", None);
        let found = passage(&query, &weights(&query, &line), &line, 100).unwrap();
        assert!(found.text.starts_with("plumber abc"));

        // No sentence and no space to cut at.
        let line = "é".repeat(1_000);
        let found = passage(&query, &weights(&query, &line), &line, 100).unwrap();
        assert!(found.text.chars().count() <= 100);
    }

    #[test]
    fn an_excerpt_keeps_the_match_deep_in_a_long_note() {
        let text = format!(
            "First line.\n{}## Sink\nThe plumber quoted $2,350.\n{}",
            "Nothing to report today.\n".repeat(200),
            "More of the same.\n".repeat(200)
        );
        let query = Query::new("plumber quote", None);
        let cut = excerpt(&query, &weights(&query, &text), &text, 1_500);
        assert!(cut.starts_with("First line.\n"), "{cut}");
        assert!(cut.contains("…\n## Sink\nThe plumber quoted $2,350.\n"));
        assert!(cut.ends_with("\n…"));
        assert!(cut.chars().count() <= 1_500);
        assert_eq!(
            excerpt(&query, &weights(&query, "x"), "Short.\n", 1_500),
            "Short.\n"
        );
    }
}
