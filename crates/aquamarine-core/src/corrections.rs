//! What a member refused, and whether a new proposal is the same thing. The
//! server asks this before it saves a proposal
//! (`routes/ai/corrections.rs`), and the client before it draws a suggestion
//! (`suggest_subject.ts`), so that a dismissal means the same everywhere and
//! outlives edits to its sentence.
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::sync::LazyLock;
use std::thread::LocalKey;

use regex::{Captures, Regex};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use unicode_normalization::UnicodeNormalization;

use crate::task_words::stem;
use crate::typo::distance;

/// What stands in a note's text for a link that the editor hides.
const MASK: char = '\u{fffc}';
/// Starts the key of a line that Capture made a task from and Undo took back.
const UNDONE_LINE: &str = "undone|task|";

/// What a proposal is about. A person, link or note: its names, and the one
/// record it is. A task or event: its title, day (YYYY-MM-DD), time (HH:MM)
/// and the sentence it was read from.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Subject {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub names: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub record: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub day: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub said: Option<String>,
}

/// The wider scope of a rule that the member said yes to.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Scope {
    /// Tasks and events with this title, on any day.
    Title,
    /// Every change of the record.
    Record,
    /// The value, for every record of the kind.
    Value,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Data {
    pub key: String,
    /// The words it covered.
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub about: Option<Subject>,
    /// The values refused, by the names of their fields.
    #[serde(skip_serializing_if = "Map::is_empty")]
    pub fields: Map<String, Value>,
    /// Which records the values are of: `task`, `event`, `note`.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub of: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule: Option<Scope>,
}

/// A refusal as it is stored. `data` is none for one that can't be read here.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Refused {
    pub kind: String,
    pub data: Option<Data>,
}

/// A proposal, as a refusal of it would be stored.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Proposed {
    pub kind: String,
    pub key: String,
    pub text: String,
    pub about: Subject,
    pub fields: Map<String, Value>,
    pub of: String,
}

/// A change to values of a record that is there, or a call of another
/// service.
pub const CHANGE: &str = "change";
const NAMES: [&str; 3] = ["person", "link", "note"];
const PLANS: [&str; 2] = ["task", "event"];

fn set(words: &str) -> HashSet<&str> {
    words.split(' ').collect()
}

type Words = LazyLock<HashSet<&'static str>>;

/// Words that say nothing about which plan a sentence is.
static FILLER: Words = LazyLock::new(|| {
    set(
        "a an the to and or for with at on in of by from about re my our i i'm im we me us it is be need needs must should have has got gotta please pls plz also then will just maybe really still don't dont forget remember some that this todo",
    )
});
static DAY_WORDS: Words = LazyLock::new(|| {
    set(
        "mon tue tues wed thur thurs thu fri sat sun monday tuesday wednesday thursday friday saturday sunday mondays tuesdays wednesdays thursdays fridays saturdays sundays jan feb mar apr jun jul aug sep sept oct nov dec january february march april may june july august september october november december today tonight tonite tomorrow tomoz tmr tmrw tmw yesterday next week weeks weekend weekday fortnight month months year years day days daily weekly monthly morning noon midday lunchtime afternoon arvo evening night midnight am pm hour hours hr hrs min mins minute minutes",
    )
});
const LONG_DAY_WORDS: [&str; 15] = [
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
    "tomorrow",
    "tonight",
    "january",
    "february",
    "september",
    "october",
    "november",
    "december",
];
/// Names that are also a filler word or a month.
const NAME_TOO: [&str; 6] = ["will", "jan", "april", "may", "june", "august"];
/// Words that a name follows.
static BEFORE_NAME: Words = LazyLock::new(|| {
    set("call ring phone text txt email message msg tell ask see meet visit invite with")
});
/// Verbs that need the words after them to say which plan it is.
static ACTIONS: Words = LazyLock::new(|| {
    let mut all = set(
        "call ring phone email text msg message ping contact pay buy pick book order send post mail finish submit renew cancel fix return schedule reschedule write reply check review clean sign file print ask tell remind follow f/u fu prep prepare update upload bring collect drop apply register ship deploy chase confirm invite organise organize research read get do make go talk start",
    );
    all.extend(BEFORE_NAME.iter());
    all
});
/// Verbs that a person's name follows. "send" and "give" need more to go by:
/// "send tim the lease", "send the lease to tim".
static CONTACT: Words = LazyLock::new(|| {
    let mut all = set("remind ping contact chase");
    all.extend(BEFORE_NAME.iter());
    all
});
const WRITES: [&str; 5] = ["text", "txt", "email", "message", "msg"];
const HANDS_OVER: [&str; 2] = ["send", "give"];
static DETERMINER: Words =
    LazyLock::new(|| set("the a an my our your his her their this that these those some"));
/// Words in a name's place that may stand for anyone, or name nobody.
static NOT_A_NAME: Words = LazyLock::new(|| {
    set(
        "him her them you everyone everybody someone anyone people team folks guys family landlord dentist doctor vet plumber electrician agent lawyer accountant teacher gp hr reception client customer school office work support insurance bank council if whether how what when where why who which back up off out over around again asap now tho though",
    )
});
const HONORIFIC: [&str; 8] = ["dr", "mr", "mrs", "ms", "mx", "miss", "prof", "professor"];
/// Relatives a person has few of, so two of them are two people.
const KIN: [&str; 8] = [
    "mother",
    "father",
    "sister",
    "brother",
    "grandmother",
    "grandfather",
    "aunt",
    "uncle",
];

/// The relation that a word stands for.
fn relation(word: &str) -> Option<&'static str> {
    Some(match word {
        "mum" | "mom" | "mam" | "mother" => "mother",
        "dad" | "father" => "father",
        "sis" | "sister" | "sisters" => "sister",
        "bro" | "brother" | "brothers" => "brother",
        "nan" | "nana" | "gran" | "granny" | "grandma" | "grandmother" => "grandmother",
        "grandad" | "granddad" | "grandpa" | "grandfather" => "grandfather",
        "aunt" | "auntie" => "aunt",
        "uncle" => "uncle",
        "sibling" | "siblings" | "parent" | "parents" | "bf" | "boyfriend" | "gf"
        | "girlfriend" | "wife" | "husband" | "partner" | "partners" | "spouse" | "son"
        | "sons" | "daughter" | "daughters" | "kid" | "kids" | "child" | "children" | "cousin"
        | "cousins" | "niece" | "nephew" | "friend" | "friends" | "mate" | "bestie"
        | "coworker" | "coworkers" | "colleague" | "colleagues" | "workmate" | "flatmate"
        | "roommate" | "housemate" | "neighbour" | "neighbor" | "boss" | "manager" => "other",
        _ => return None,
    })
}

const NICKNAMES: [(&str, &str); 18] = [
    ("bill", "william"),
    ("will", "william"),
    ("bob", "robert"),
    ("rob", "robert"),
    ("liz", "elizabeth"),
    ("beth", "elizabeth"),
    ("kate", "katherine"),
    ("katie", "katherine"),
    ("jim", "james"),
    ("mike", "michael"),
    ("tom", "thomas"),
    ("dave", "david"),
    ("chris", "christopher"),
    ("alex", "alexander"),
    ("nick", "nicholas"),
    ("steve", "stephen"),
    ("jen", "jennifer"),
    ("sue", "susan"),
];

/// "Sam" or "Sammy" for "Samantha", but not Dan for Dana.
fn shortened(name: &str, full: &str) -> bool {
    if name == full || full.starts_with(name) && chars(full) - chars(name) < 2 {
        return false;
    }
    if NICKNAMES.contains(&(name, full)) {
        return true;
    }
    let ends = ["ie", "ey", "y"]
        .into_iter()
        .find_map(|end| name.strip_suffix(end));
    let mut stem: Vec<char> = ends.unwrap_or(name).chars().collect();
    if let [.., a, b] = stem[..]
        && a == b
    {
        stem.pop();
    }
    stem.len() >= 3 && full.starts_with(&stem.into_iter().collect::<String>())
}

fn chars(text: &str) -> usize {
    text.chars().count()
}

fn pattern(of: &str) -> Regex {
    Regex::new(of).expect("a valid pattern")
}

macro_rules! patterns {
    ($($name:ident = $of:expr;)*) => { $(static $name: LazyLock<Regex> = LazyLock::new(|| pattern($of));)* };
}

const MONTH: &str = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*";

patterns! {
    WORD = r"[\p{L}\p{N}][\p{L}\p{N}\p{M}':]*";
    WIKI = r"(!?)\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|([^\]\n]*))?\]\]";
    LINK = r"(?i)(!?)\[((?:\\.|[^\]\\\n])+)\]\(([^()\s]+)\)";
    RECORD = r"(?i)^aquamarine:[\w/-]+$";
    SCHEME = r"(?i)^[a-z][a-z\d+.-]*:";
    WEB_LINE = r"(?im)^[^\S\n]*\[((?:\\.|[^\]\\\n])+)\]\(https?:[^()\s]*\)[^\S\n]*$";
    ESCAPED = r"\\([!-/:-@\[-`{-~])";
    HIDDEN_LINK = r"\u{fffc}['’]\p{L}+";
    // Numbers that are part of a day, a time or a length of time.
    TIME_NUMBER = &format!(
        r"\d{{4}}-\d\d-\d\d(?:t[\d:]+)?|\b\d{{1,2}}[:.]\d\d\b|\b\d{{1,2}}/\d{{1,2}}(?:/\d{{2,4}})?\b|\b\d+\s*(?:am|pm|st|nd|rd|th|h|hours?|hrs?|mins?|minutes?|days?|weeks?|months?|years?)\b|\b\d{{1,2}}\s+(?:of\s+)?{MONTH}|\b{MONTH}\s+\d{{1,2}}\b|\b(?:at|by|until|till|before|from)\s+\d{{1,2}}\b|\b(?:19|20)\d\d\b"
    );
    NUMBER = r"\d+(?:\.\d+)*";
    SENTENCE_END = r#"[.!?]["')\]]?(\s+)|\n"#;
}

/// A word of a text. `capital`: written with one, and not only because it
/// starts a sentence. `gap`: what stands between the word before and it.
#[derive(Clone, Debug)]
struct Word {
    word: String,
    time: bool,
    filler: bool,
    capital: bool,
    gap: String,
}

/// The same word, or one typo apart when both have at least five letters:
/// "Tom" and "Tim" are two people.
fn near(a: &str, b: &str) -> bool {
    a == b
        || chars(a).min(chars(b)) >= 5
            && a.chars().next() == b.chars().next()
            && !a.chars().chain(b.chars()).any(|c| c.is_ascii_digit())
            && distance(a, b, 1) <= 1
}

fn is_time(word: &str) -> bool {
    word.contains(|c: char| c.is_ascii_digit())
        || DAY_WORDS.contains(word)
        || LONG_DAY_WORDS.iter().any(|day| near(word, day))
}

/// Whether `before`, the text up to a word, goes on: it doesn't end a sentence.
fn goes_on(before: &str) -> bool {
    let trimmed = before.trim_end();
    trimmed.len() < before.len()
        && trimmed
            .chars()
            .next_back()
            .is_some_and(|c| c.is_alphanumeric() || c == ',')
}

type Texts = RefCell<HashMap<String, Rc<Vec<Word>>>>;
thread_local! {
    /// The layer asks about every suggestion against every dismissal on each
    /// keystroke, so a text is read once.
    static READ: Texts = RefCell::default();
    static BARE: Texts = RefCell::default();
}
/// More than the refusals that a proposal is held against have.
const KEPT_TEXTS: usize = 10_000;

fn words(text: &str) -> Rc<Vec<Word>> {
    kept(&READ, text, read_words)
}

fn kept(
    texts: &'static LocalKey<Texts>,
    text: &str,
    read: impl Fn(&str) -> Vec<Word>,
) -> Rc<Vec<Word>> {
    if let Some(found) = texts.with_borrow(|texts| texts.get(text).cloned()) {
        return found;
    }
    let found = Rc::new(read(text));
    texts.with_borrow_mut(|texts| {
        if texts.len() >= KEPT_TEXTS {
            texts.clear();
        }
        texts.insert(text.to_string(), found.clone());
    });
    found
}

fn read_words(text: &str) -> Vec<Word> {
    let clean: String = text.nfkc().collect::<String>().replace('’', "'");
    let found: Vec<_> = WORD.find_iter(&clean).collect();
    let lower: Vec<String> = found.iter().map(|m| m.as_str().to_lowercase()).collect();
    let mut out = Vec::with_capacity(found.len());
    for (i, m) in found.iter().enumerate() {
        let word = &lower[i];
        let before = i.checked_sub(1);
        let after = found.get(i + 1).map_or("", |m| m.as_str());
        let up_to = &clean[..m.start()];
        // "call Will", "see may friday", but not "see 5 May" or "in May".
        let name = NAME_TOO.contains(&word.as_str())
            && !after.starts_with(|c: char| c.is_ascii_digit())
            && (before.is_some_and(|at| BEFORE_NAME.contains(lower[at].as_str()))
                || word == "will" && m.as_str().starts_with('W') && goes_on(up_to));
        // One sign may stand before it: "saw (Ana".
        let bare = up_to
            .chars()
            .next_back()
            .filter(|c| !c.is_whitespace())
            .map_or(up_to, |c| &up_to[..up_to.len() - c.len_utf8()]);
        out.push(Word {
            time: !name && is_time(word),
            filler: !name && FILLER.contains(word.as_str()),
            capital: m.as_str().starts_with(char::is_uppercase) && goes_on(bare),
            gap: clean[before.map_or(0, |at| found[at].end())..m.start()].to_string(),
            word: word.clone(),
        });
    }
    out
}

/// The words that say what a text is about, each once.
fn plain(text: &str) -> Vec<String> {
    let all = words(text);
    let of = |filler: bool| {
        let mut out: Vec<String> = Vec::new();
        for w in all.iter().filter(|w| !w.time && (filler || !w.filler)) {
            if !out.contains(&w.word) {
                out.push(w.word.clone());
            }
        }
        out
    };
    let kept = of(false);
    if kept.is_empty() { of(true) } else { kept }
}

/// Text with each link to a note or a record as its words alone, and so a web
/// page's on a line of its own.
fn link_words(text: &str) -> String {
    let label = |label: &str| ESCAPED.replace_all(label, "$1").into_owned();
    let text = WIKI.replace_all(text, |c: &Captures| {
        if !c[1].is_empty() {
            return c[0].to_string();
        }
        let alias = c.get(3).map(|alias| alias.as_str());
        let alias = alias.filter(|alias| !alias.trim().is_empty());
        alias.unwrap_or(&c[2]).to_string()
    });
    let text = LINK.replace_all(&text, |c: &Captures| {
        let to = &c[3];
        let note = to.to_lowercase().ends_with(".md") && !SCHEME.is_match(to);
        match c[1].is_empty() && (note || RECORD.is_match(to)) {
            true => label(&c[2]),
            false => c[0].to_string(),
        }
    });
    WEB_LINE
        .replace_all(&text, |c: &Captures| label(&c[1]))
        .into_owned()
}

/// The words of a sentence as a note's editors give it: a link is Markdown, or
/// hidden behind [`MASK`] with a "'s" left after it.
fn own_words(text: &str) -> Vec<String> {
    let text = link_words(text);
    let text = HIDDEN_LINK.replace_all(&text, " ");
    let all = words(&text);
    let own = all.iter().filter(|w| !w.time && !w.filler);
    own.map(|w| w.word.clone()).collect()
}

fn has(list: &[String], word: &str) -> bool {
    list.iter().any(|other| near(word, other))
}

/// The text without the accents of European scripts. The marks of others are
/// vowels: without them "रमा" would be "राम".
fn unmarked(text: &str) -> String {
    text.nfd()
        .filter(|c| !('\u{300}'..='\u{36f}').contains(c))
        .nfc()
        .collect()
}

/// The words of a title that say what it is about, each once.
fn bare(text: &str) -> Rc<Vec<Word>> {
    kept(&BARE, text, |text| {
        let mut out: Vec<Word> = Vec::new();
        let all = words(&unmarked(text));
        for w in all.iter().filter(|w| !w.time && !w.filler) {
            let word = w.word.trim_end_matches(':');
            if !FILLER.contains(word) && !out.iter().any(|other| other.word == word) {
                out.push(Word {
                    word: word.to_string(),
                    ..w.clone()
                });
            }
        }
        out
    })
}

/// Whether a title says the same as one that was refused somewhere else, where
/// no sentence says that it is the same thing: small words, plurals and order
/// aside, one word in five may be added or left out, but no word may stand for
/// another, and no name, day or number may be new.
pub fn says_same(old: &str, new: &str) -> bool {
    let (a, b) = (bare(old), bare(new));
    if a.is_empty() || b.is_empty() {
        let whole = |text: &str| unmarked(text).trim().to_lowercase();
        return !whole(old).is_empty() && whole(old) == whole(new);
    }
    let one = |a: &Word, b: &Word| {
        a.word == b.word || !a.capital && !b.capital && stem(&a.word) == stem(&b.word)
    };
    let apart = |of: &[Word], from: &[Word]| -> Option<usize> {
        let missing = of
            .iter()
            .filter(|w| !from.iter().any(|other| one(w, other)));
        let (count, named) = missing.fold((0, false), |(n, named), w| (n + 1, named || w.capital));
        (!named).then_some(count)
    };
    let (Some(gone), Some(added)) = (apart(&a, &b), apart(&b, &a)) else {
        return false;
    };
    (gone == 0 || added == 0) && 5 * (gone + added) <= a.len().max(b.len()) && !adds_time(new, old)
}

/// Whether two texts say the same thing: one word in five of the shorter may
/// be missing from the longer, but not the word each starts with, which is
/// the action. Added, removed, reordered and misspelt words change nothing.
fn alike(a: &str, b: &str) -> bool {
    let (mut short, mut long) = (plain(a), plain(b));
    if long.len() < short.len() {
        std::mem::swap(&mut short, &mut long);
    }
    let [first, rest @ ..] = &short[..] else {
        return false;
    };
    // One word stands for a longer text that starts with it, unless it is only
    // an action: "dentist" for "dentist about the crown", not "call" for
    // "call the bank".
    if rest.is_empty() {
        return near(first, &long[0]) && (long.len() == 1 || !ACTIONS.contains(first.as_str()));
    }
    let shared = short.iter().filter(|word| has(&long, word)).count();
    5 * shared >= 4 * short.len() && (has(&long, first) || has(&short, &long[0]))
}

/// Within a note a first name also stands for the full one, and a longer
/// name may be a typo apart. Across notes only the whole name counts.
fn same_name(a: &str, b: &str, in_note: bool) -> bool {
    let of = |name: &str| -> Vec<String> {
        words(&unmarked(name))
            .iter()
            .map(|w| w.word.clone())
            .collect()
    };
    let (mut short, mut long) = (of(a), of(b));
    if long.len() < short.len() {
        std::mem::swap(&mut short, &mut long);
    }
    if short.is_empty() || !in_note {
        return !short.is_empty() && short == long;
    }
    short.iter().all(|word| has(&long, word))
}

fn shared_name(a: &[String], b: &[String], in_note: bool) -> bool {
    a.iter()
        .any(|one| b.iter().any(|other| same_name(one, other, in_note)))
}

/// `kin` is set for "mum" and the like, which may be anyone's name.
#[derive(Default)]
struct Person {
    first: String,
    last: String,
    titled: bool,
    kin: &'static str,
}

/// The person named at `i`, and where the words after the name start.
fn person_at(all: &[Word], mut i: usize) -> Option<(Person, usize)> {
    let word = |at: usize| all.get(at).map_or("", |w| w.word.as_str());
    let titled = i < all.len() && HONORIFIC.contains(&word(i));
    if titled {
        i += 1;
    }
    let naming = |w: &&Word| {
        !w.time
            && !w.filler
            && !NOT_A_NAME.contains(w.word.as_str())
            && !ACTIONS.contains(w.word.as_str())
    };
    let w = all.get(i).filter(naming)?;
    let next = all
        .get(i + 1)
        .filter(naming)
        .filter(|next| next.gap.trim().is_empty());
    if let Some(kin) = relation(&w.word) {
        if next.is_some_and(|next| next.capital || kin == "aunt" || kin == "uncle") {
            return person_at(all, i + 1);
        }
        let person = Person {
            titled,
            kin,
            ..Person::default()
        };
        return KIN.contains(&kin).then_some((person, i + 1));
    }
    let last = next.filter(|next| next.capital || titled);
    let person = Person {
        first: w.word.clone(),
        last: last.map(|w| w.word.clone()).unwrap_or_default(),
        titled,
        kin: "",
    };
    Some((person, i + if last.is_some() { 2 } else { 1 }))
}

fn people_in(all: &[Word]) -> Vec<Person> {
    let word = |at: usize| all.get(at).map_or("", |w| w.word.as_str());
    let mut out = Vec::new();
    for (i, w) in all.iter().enumerate() {
        let mut named = None;
        let after_talk =
            || w.word == "to" && i > 0 && ["talk", "speak"].contains(&all[i - 1].word.as_str());
        if HANDS_OVER.contains(&w.word.as_str()) {
            named = person_at(all, i + 1).filter(|(_, at)| DETERMINER.contains(word(*at)));
            let to = (i + 1..all.len())
                .find(|at| word(*at) == "to" || ACTIONS.contains(word(*at)))
                .filter(|at| word(*at) == "to");
            if let (None, Some(to)) = (&named, to) {
                named = person_at(all, to + 1);
            }
        } else if CONTACT.contains(w.word.as_str()) || after_talk() {
            named = person_at(all, i + 1);
            // "email invoice to sam" is not about someone called Invoice.
            let thing = |(_, at): &(Person, usize)| {
                WRITES.contains(&w.word.as_str()) && word(*at) == "to" && !all[i + 1].capital
            };
            named = named.filter(|named| !thing(named));
        }
        // "sam, tim and dana"
        while let Some((person, mut at)) = named {
            out.push(person);
            if word(at) == "and" {
                at += 1;
            } else if !all
                .get(at)
                .is_some_and(|w| w.gap.contains([',', '&', '+', '/']))
            {
                break;
            }
            named = person_at(all, at);
        }
    }
    out
}

fn named_in(text: &str) -> (Vec<Person>, Vec<String>) {
    let bare = unmarked(text);
    let mut all = words(&bare).to_vec();
    for w in &mut all {
        let short = w.word.strip_suffix("'s").or(w.word.strip_suffix('\''));
        if let Some(short) = short {
            w.word = short.to_string();
        }
    }
    let lower = bare.to_lowercase();
    let rest = TIME_NUMBER.replace_all(&lower, " ");
    let mut numbers = Vec::new();
    for m in NUMBER.find_iter(&rest) {
        let before = rest[..m.start()].chars().next_back();
        let after = rest[m.end()..].chars().next();
        let apart = |c: Option<char>| c.is_none_or(|c| !c.is_alphanumeric());
        if apart(before) && before != Some('.') && apart(after) {
            numbers.push(m.as_str().to_string());
        }
    }
    (people_in(&all), numbers)
}

/// "jhon" for "john".
fn swapped(a: &str, b: &str) -> bool {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    a.len() == b.len()
        && a.len() >= 3
        && (1..a.len()).any(|i| {
            let mut other = a.clone();
            other.swap(i - 1, i);
            other == b
        })
}

fn same_word(a: &str, b: &str) -> bool {
    !a.is_empty()
        && !b.is_empty()
        && (near(a, b) || swapped(a, b) || shortened(a, b) || shortened(b, a))
}

fn maybe_same(p: &Person, q: &Person) -> bool {
    if !p.kin.is_empty() || !q.kin.is_empty() {
        return p.kin.is_empty() || q.kin.is_empty() || p.kin == q.kin;
    }
    let (first, last) = (same_word(&p.first, &q.first), same_word(&p.last, &q.last));
    if !p.last.is_empty() && !q.last.is_empty() && !p.titled && !q.titled {
        return first && last;
    }
    first || last || same_word(&p.first, &q.last) || same_word(&p.last, &q.first)
}

/// Whether two texts are about different people or numbers, such as "call tim
/// about the lease" and "call sam about the lease". A name or number that
/// only one of them has does not count, nor does a role or a pronoun beside a
/// name: "the dentist" may be Dr Patel.
pub fn names_differ(a: &str, b: &str) -> bool {
    let ((people, numbers), (others, other_numbers)) = (named_in(a), named_in(b));
    let shares = |p: &Person| others.iter().any(|q| maybe_same(p, q));
    if !people.is_empty() && !others.is_empty() && !people.iter().any(shares) {
        return true;
    }
    numbers.iter().any(|n| !other_numbers.contains(n))
        && other_numbers.iter().any(|n| !numbers.contains(n))
}

fn time_words(text: &str) -> Vec<String> {
    let all = words(text);
    all.iter()
        .filter(|w| w.time)
        .map(|w| w.word.clone())
        .collect()
}

/// Whether `text` names a day or time. A number may count things: "2 milk".
fn names_time(text: &str) -> bool {
    let digit = |word: &String| word.contains(|c: char| c.is_ascii_digit());
    TIME_NUMBER.is_match(&text.to_lowercase()) || time_words(text).iter().any(|w| !digit(w))
}

/// Whether `text` names a day or time that `before` does not.
fn adds_time(text: &str, before: &str) -> bool {
    let before = time_words(before);
    time_words(text).iter().any(|word| !has(&before, word))
}

/// Whether the plan is now for another day or time. A day taken away is no
/// change, nor is a relative day that a sentence names, read on a later date.
fn new_time(old: Option<&Subject>, old_text: &str, p: &Proposed) -> bool {
    let (day, time) = (&p.about.day, &p.about.time);
    let same =
        |old: &Subject| (day.is_none() || *day == old.day) && (time.is_none() || *time == old.time);
    if old.is_some_and(same) || day.is_none() && time.is_none() {
        return false;
    }
    // Read from no sentence, its day is the one it says.
    if old.is_some() && p.about.said.is_none() {
        return true;
    }
    // An older dismissal's sentence lacks its inline code, which can hold a
    // number ("v2"); its title or its words have it.
    let known = [
        old.and_then(|o| o.said.as_deref()),
        old.and_then(|o| o.title.as_deref()),
    ];
    let known: Vec<&str> = known.into_iter().flatten().chain([old_text]).collect();
    // One kept without its day can't tell that day from the day of another plan
    // in the sentence, but the words of the suggestion can when they name it.
    let undated = old.is_some_and(|o| o.day.is_none() && o.time.is_none());
    let now = p.about.said.as_ref();
    let now = now.filter(|_| old.is_some() && !(undated && names_time(&p.text)));
    adds_time(now.unwrap_or(&p.text), &known.join("\n"))
}

fn sentences(text: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut from = 0;
    for c in SENTENCE_END.captures_iter(text) {
        let whole = c.get(0).map_or(0..0, |m| m.range());
        let gap = c.get(1).map_or(whole, |m| m.range());
        out.push(&text[from..gap.start]);
        from = gap.end;
    }
    out.push(&text[from..]);
    out
}

/// How many words one text has and the other does not.
fn apart(a: &str, b: &str) -> usize {
    let (a, b) = (plain(a), plain(b));
    a.iter().filter(|w| !has(&b, w)).count() + b.iter().filter(|w| !has(&a, w)).count()
}

/// Whether another sentence of the note is the dismissed one, as it was or
/// since edited, so that `now` is a plan of its own: the one closer in words
/// to what was dismissed.
fn stands_elsewhere(said: &str, now: &str, others: &[String]) -> bool {
    let far = apart(said, now);
    let closer = |s: &&str| alike(s, said) && !adds_time(s, said) && apart(said, s) < far;
    far > 0 && others.iter().any(|text| sentences(text).iter().any(closer))
}

/// Whether `now` has only words of the undone `line`, and is not a line of its
/// own beside it. A link hides words, so a sentence with one can't be told
/// apart.
fn in_undone_line(line: &str, now: &str, others: &[String]) -> bool {
    let own = own_words(now);
    let all: Vec<String> = words(line).iter().map(|w| w.word.clone()).collect();
    if own.is_empty() || !own.iter().all(|word| has(&all, word)) {
        return false;
    }
    if now.contains(MASK) || link_words(now) != now {
        return true;
    }
    let far = apart(line, now);
    let closer = |s: &&str| {
        let has_all = own_words(s);
        own.iter().all(|word| has(&has_all, word)) && apart(line, s) < far
    };
    !others.iter().any(|text| sentences(text).iter().any(closer))
}

/// Whether two values say the same: text by its words, and the rest as it is.
pub fn same_value(a: &Value, b: &Value) -> bool {
    let of = |value: &Value| match value {
        Value::String(text) => text.split_whitespace().collect::<Vec<_>>().join(" "),
        other => other.to_string(),
    };
    let (one, other) = (of(a), of(b));
    one.to_lowercase() == other.to_lowercase()
        || bare(&one).len().min(bare(&other).len()) > 2
            && says_same(&one, &other)
            && !adds_time(&one, &other)
}

/// Whether all values of `few` are in `all`.
fn within(few: &Map<String, Value>, all: &Map<String, Value>) -> bool {
    !few.is_empty()
        && few
            .iter()
            .all(|(key, value)| all.get(key).is_some_and(|other| same_value(value, other)))
}

fn same_title(a: &Subject, b: &Subject) -> bool {
    matches!((&a.title, &b.title), (Some(a), Some(b)) if says_same(a, b))
}

fn same_record(a: &Subject, b: &Subject) -> bool {
    a.record.is_some() && a.record == b.record
}

fn rule_covers(rule: Scope, kind: &str, data: &Data, p: &Proposed) -> bool {
    let Some(about) = &data.about else {
        return rule == Scope::Value && data.of == p.of && within(&data.fields, &p.fields);
    };
    match rule {
        Scope::Title => kind == p.kind && same_title(about, &p.about),
        Scope::Record => data.of == p.of && same_record(about, &p.about),
        Scope::Value => data.of == p.of && within(&data.fields, &p.fields),
    }
}

/// A suggestion of a note with the values that a change of its record would
/// have, so that a refused value is known in both.
fn filled(p: &Proposed) -> Proposed {
    let mut p = p.clone();
    if !PLANS.contains(&p.kind.as_str()) || !p.fields.is_empty() {
        return p;
    }
    p.of.clone_from(&p.kind);
    let at = match (&p.about.day, &p.about.time) {
        (Some(day), Some(time)) => Some(format!("{day}T{time}")),
        _ => None,
    };
    let event = p.kind == "event";
    let values = [
        ("title", p.about.title.clone()),
        ("due_on", p.about.day.clone().filter(|_| !event)),
        (if event { "starts_at" } else { "scheduled_at" }, at),
    ];
    let values = values
        .into_iter()
        .filter_map(|(key, value)| Some((key.to_string(), Value::String(value?))));
    p.fields = values.collect();
    p
}

/// Whether the values of a change were refused: all that it sets, or all of
/// those that were refused together.
fn change_covers(data: &Data, p: &Proposed) -> bool {
    let known = data.about.as_ref();
    let nobody = |about: &Subject| about.record.is_none() && about.title.is_none();
    let same = match known.filter(|about| !nobody(about)) {
        Some(about) if about.record.is_some() && p.about.record.is_some() => {
            same_record(about, &p.about)
        }
        // The words that a member put a record's title in are for that record.
        Some(about) => {
            let own = |key: &String| key == "title" || key == "name";
            let titled = p.kind != CHANGE && data.fields.keys().all(own);
            data.of == p.of && same_title(about, &p.about) && !(titled && about.record.is_some())
        }
        None => nobody(&p.about) && data.key == p.key && p.kind == CHANGE,
    };
    // A call of a service is refused as a whole.
    let part = known.is_some_and(|about| !nobody(about));
    same && (within(&p.fields, &data.fields) || part && within(&data.fields, &p.fields))
}

fn covers(kind: &str, data: &Data, p: &Proposed, others: &[String]) -> bool {
    if let Some(rule) = data.rule {
        return rule_covers(rule, kind, data, p);
    }
    if kind == CHANGE {
        return change_covers(data, p);
    }
    let old = data.about.as_ref();
    let is = |of: &[&str], kind: &str| of.contains(&kind);
    if is(&NAMES, kind) && is(&NAMES, &p.kind) {
        if data.key == p.key {
            return true;
        }
        if let (Some(a), Some(b)) = (old.and_then(|o| o.record.as_ref()), &p.about.record) {
            return a == b;
        }
        let text = [data.text.clone()];
        let names = old.and_then(|o| o.names.as_deref()).unwrap_or(&text);
        // Only a person is known by part of their name: a note "Trip" is not
        // the note "Trip budget".
        let part = kind == "person" || p.kind == "person";
        return shared_name(names, p.about.names.as_deref().unwrap_or_default(), part);
    }
    if !is(&PLANS, kind) || !is(&PLANS, &p.kind) {
        return data.key == p.key && p.kind != CHANGE;
    }
    if new_time(old, &data.text, p) {
        return false;
    }
    let said = p.about.said.as_deref();
    // Every plan in an undone line: "gym friday, lunch saturday" is two.
    if data.key.starts_with(UNDONE_LINE)
        && in_undone_line(&data.text, said.unwrap_or_default(), others)
    {
        return true;
    }
    // The device's match covers only the day, which two plans can share.
    let bare = |text: &str| words(text).iter().all(|w| w.time || w.filler);
    let title = |about: Option<&Subject>| {
        about
            .and_then(|a| a.title.clone())
            .filter(|title| !title.is_empty())
    };
    let (old_title, new_title) = (title(old), title(Some(&p.about)));
    if data.key == p.key && !(bare(&p.text) && old_title.is_some()) {
        return true;
    }
    let titles = matches!((&old_title, &new_title), (Some(a), Some(b)) if alike(a, b));
    let best = |text: &str, title: Option<String>| match title {
        Some(title) if bare(text) => title,
        _ => text.to_string(),
    };
    let (one, other) = (best(&data.text, old_title), best(&p.text, new_title));
    // A note's own sentence has the names beside its words.
    let same = (titles || alike(&one, &other)) && (said.is_some() || !names_differ(&one, &other));
    let was = old.and_then(|o| o.said.as_deref()).unwrap_or(&data.text);
    same && !stands_elsewhere(was, said.unwrap_or(&p.text), others)
}

/// Whether a task or event that was refused somewhere else is `p`: its title or
/// the words it was read from say the same, for the same day and time.
fn plan_covers(data: &Data, p: &Proposed) -> bool {
    let about = data.about.as_ref();
    let old = about.and_then(|about| about.title.as_deref());
    let Some(title) = p.about.title.as_deref() else {
        return false;
    };
    !new_time(about, &data.text, p)
        && [old, Some(data.text.as_str())]
            .into_iter()
            .flatten()
            .any(|old| says_same(old, title))
}

/// Whether `p` was refused. `rows` are those of its note, which the text of a
/// sentence there tells apart. Of `elsewhere`, a person or a new note holds by
/// the whole name, a task or event by [`says_same`], and the rest as they say.
/// `others`: the note's text without the suggestion's own sentence.
pub fn refused(rows: &[Refused], elsewhere: &[Refused], p: &Proposed, others: &[String]) -> bool {
    let p = &filled(p);
    let of = |row: &Refused| {
        row.data
            .as_ref()
            .is_some_and(|data| covers(&row.kind, data, p, others))
    };
    rows.iter().any(of)
        || elsewhere.iter().any(|row| match row.kind.as_str() {
            "person" if row.data.as_ref().is_some_and(|d| d.rule.is_none()) => {
                let names = |of: Option<&Subject>| of.and_then(|a| a.names.clone());
                let theirs = names(row.data.as_ref().and_then(|d| d.about.as_ref()));
                p.kind == "person"
                    && p.about.record.is_none()
                    && shared_name(
                        &theirs.unwrap_or_default(),
                        &names(Some(&p.about)).unwrap_or_default(),
                        false,
                    )
            }
            // A link was refused in its note. A new note that was refused says
            // nothing about a link to one that is there.
            "link" => false,
            "note" => {
                let names = |of: Option<&Subject>| of.and_then(|a| a.names.clone());
                let theirs = names(row.data.as_ref().and_then(|d| d.about.as_ref()));
                p.kind == "note"
                    && p.about.record.is_none()
                    && shared_name(
                        &theirs.unwrap_or_default(),
                        &names(Some(&p.about)).unwrap_or_default(),
                        false,
                    )
            }
            "task" | "event" if row.data.as_ref().is_some_and(|d| d.rule.is_none()) => {
                PLANS.contains(&p.kind.as_str())
                    && row.data.as_ref().is_some_and(|data| plan_covers(data, p))
            }
            _ => of(row),
        })
}

/// Whether the member's own words `typed` name what a proposal is about, or say
/// what it writes, so that they ask for it now.
pub fn asks_for(typed: &str, p: &Proposed) -> bool {
    let whole = typed;
    let typed: Vec<String> = words(typed).iter().map(|w| w.word.clone()).collect();
    // "Add weeding" asks for the task "Weed".
    let stems: Vec<String> = typed.iter().map(|word| stem(word)).collect();
    // Such as "milk" for "Buy milk", on a line of its own.
    let lines: Vec<Vec<String>> = sentences(whole).into_iter().map(plain).collect();
    let short = |own: &[String]| {
        lines.iter().any(|line| {
            line.iter().all(|word| has(own, word))
                && line
                    .iter()
                    .any(|word| !ACTIONS.contains(word.as_str()) && !is_time(word))
        })
    };
    let lower = whole.to_lowercase();
    let says = |text: &str| {
        let own = plain(text);
        // Also in a script that puts nothing between words.
        let text = text.trim().to_lowercase();
        let spaced = text.contains(|c: char| c.is_ascii_alphabetic());
        if !spaced && text.chars().count() > 1 && lower.contains(&text) || short(&own) {
            return true;
        }
        let said = |word: &&String| has(&typed, word) || stems.contains(&stem(word));
        let there = own.iter().filter(said).count();
        !own.is_empty() && 5 * there >= 4 * own.len()
    };
    let title = p.about.title.as_deref();
    let names = p.about.names.iter().flatten().map(String::as_str);
    if title.into_iter().chain(names).any(says) {
        return true;
    }
    let mut texts = p.fields.values().filter_map(Value::as_str);
    texts.any(|text| plain(text).len() > 2 && says(text))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A refused title, and one that is proposed somewhere else.
    #[test]
    fn another_thing_with_like_words_is_not_refused() {
        let same = [
            ("Call Sam about the lease", "Call Sam re: lease"),
            ("Paint the fence", "PAINT FENCE"),
            ("Water the ferns", "Water the fern"),
            ("Book a table at the café", "Book table at the cafe"),
            ("🎉", "🎉"),
            (
                "Call Sam about the lease tomorrow",
                "Call Sam about the lease",
            ),
        ];
        let other = [
            ("Call Sam", "Call Sam about the lease"),
            ("Call Sam about the lease", "Call Sam"),
            ("Dentist", "Dentist about the crown"),
            ("Buy milk", "Buy milk and eggs"),
            ("Report", "Write the report"),
            ("Email Marta about the lease", "Email Maria about the lease"),
            ("Email Ana Ruiz the lease", "Email Ana Lopez the lease"),
            (
                "Book a return flight to Rome",
                "Book a return flight to Paris",
            ),
            (
                "Write the quarterly sales report for Acme",
                "Write the quarterly sales report for Globex",
            ),
            ("Prepare the January report", "Prepare the February report"),
            ("Read chapter 3", "Read chapter 4"),
            ("Turn on the heating", "Turn off the heating"),
            ("给李明打电话", "给李强打电话"),
            ("राम को फोन", "रमा को फोन"),
            ("🎉", "🎂"),
            ("", ""),
        ];
        for (old, new) in same {
            assert!(says_same(old, new), "{old} | {new}");
        }
        for (old, new) in other {
            assert!(!says_same(old, new), "{old} | {new}");
        }
    }

    /// What the member typed, the title that is proposed for it, and whether
    /// they ask for it.
    #[test]
    fn what_is_asked_for_by_name_is_done() {
        for (typed, title, asks) in [
            ("Add a task to paint the fence", "Paint the fence", true),
            ("Lovely day today.\nmilk", "Buy milk", true),
            ("请帮我买牛奶", "买牛奶", true),
            ("Do it", "Do the dishes", false),
            ("What did I drink with the milk?", "Buy milk", false),
        ] {
            let about = Subject {
                title: Some(title.into()),
                ..Subject::default()
            };
            let p = Proposed {
                about,
                ..Proposed::default()
            };
            assert_eq!(asks_for(typed, &p), asks, "{typed}");
        }
    }
}
