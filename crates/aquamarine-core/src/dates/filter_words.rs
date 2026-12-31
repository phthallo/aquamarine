//! A typed line read as the filter of a list ("open craft fair tasks due
//! this week"), for the app's `filter_words.ts`. Unlike the reading of
//! `/parse` (`intent::selector`), it guesses at no typo and says which words
//! it did not use, with their places. Words that turn round what follows
//! ("not", "without", "to be", "before") take it with them, so the answer is
//! never the opposite of what was typed.
use std::collections::BTreeMap;
use std::ops::Range;

use chrono::{Days, NaiveDate};
use serde::{Deserialize, Serialize};

use super::intent::{PUNCTUATION, Project};
use super::phrases::adjacent;
use super::{DateOrder, DayKind};
use crate::typo;

/// The names a line can use. A folder or a choice named twice is not read.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Names {
    pub projects: Vec<Project>,
    pub tags: Vec<String>,
    pub folders: Vec<Named>,
    pub collections: Vec<Collection>,
    /// Other members have tasks here, so "my" says something.
    pub shared: bool,
}

#[derive(Debug, PartialEq, Deserialize)]
pub struct Named {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct Collection {
    /// "Contacts", "People: Contacts".
    pub names: Vec<String>,
    pub fields: Vec<Field>,
}

/// A field with choices. A checkbox has one choice, "true", by the field's
/// label, and no label of its own.
#[derive(Debug, PartialEq, Deserialize)]
pub struct Field {
    pub key: String,
    pub label: String,
    pub choices: Vec<Named>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Source {
    Tasks,
    Notes,
    /// A place in `Names::collections`.
    Records {
        collection: usize,
    },
}

#[derive(Debug, PartialEq)]
pub struct FilterWords {
    pub source: Source,
    /// The values of the filter as the app keeps them: a task filter with
    /// `status` always set (`views::TaskFilter`), or `tag`, `folder` and the
    /// choices by field. "This week" is `when`, so it moves with the week.
    pub filter: BTreeMap<String, String>,
    /// The runs of words that are not in `source` or `filter`, as byte
    /// ranges.
    pub unread: Vec<Range<usize>>,
}

struct Token {
    at: Range<usize>,
    lower: String,
}

/// The words of `text`. "!" before a word stays with it, as "!done" is not
/// "done", and marks alone are left out but for a priority's "!!!".
fn tokens(text: &str) -> Vec<Token> {
    let mut out = Vec::new();
    let mut at = 0;
    for piece in text.split_inclusive(char::is_whitespace) {
        let raw = piece.trim_end();
        let bangs = !raw.is_empty() && raw.bytes().all(|b| b == b'!');
        let head = raw.trim_start_matches(|c| c != '!' && PUNCTUATION.contains(&c));
        let start = at + raw.len() - head.len();
        let word = if bangs {
            raw
        } else {
            head.trim_end_matches(PUNCTUATION)
        };
        if !word.is_empty() {
            out.push(Token {
                at: start..start + word.len(),
                lower: word.to_lowercase().replace('’', "'"),
            });
        }
        at += piece.len();
    }
    out
}

/// Words that change nothing: a filter's parts must all match anyway.
const FILLER: &[&str] = &[
    "the", "a", "an", "please", "pls", "that", "which", "what", "what's", "whats", "is", "are",
    "of", "for", "in", "on", "with", "have", "has", "there", "still", "and", "&", "any", "only",
    "just",
];
const VERBS: &[&str] = &[
    "show", "list", "find", "see", "view", "display", "get", "give",
];
/// Whose tasks a list shows is not part of its filter.
const MINE: &[&str] = &["my", "mine", "i", "me"];
const EVERY: &[&str] = &["all", "every", "everything", "anything"];
/// "Not done" is a status of its own.
const TURNS: &[&str] = &["not", "isn't", "isnt", "aren't", "arent"];
/// Words that turn round or loosen what follows.
const AGAINST: &[&str] = &[
    "not",
    "isn't",
    "isnt",
    "aren't",
    "arent",
    "no",
    "non",
    "never",
    "without",
    "except",
    "excluding",
    "exclude",
    "excludes",
    "besides",
    "but",
    "minus",
    "don't",
    "dont",
    "doesn't",
    "doesnt",
    "hasn't",
    "hasnt",
    "haven't",
    "havent",
    "wasn't",
    "wasnt",
    "weren't",
    "werent",
    "won't",
    "wont",
    "can't",
    "cant",
    "cannot",
    "nor",
    "neither",
    "none",
    "nothing",
    "than",
    "apart",
    "unless",
    "hide",
    "skip",
    "ignore",
    "omit",
    "remove",
    "to",
    "be",
    "yet",
    "almost",
    "nearly",
    "half",
    "partly",
    "barely",
    "hardly",
    "less",
    "least",
    "longer",
    "more",
    "false",
    "beyond",
    "past",
    "didnt",
    "shouldnt",
    "aint",
    "w/o",
    "sans",
    "hiding",
    "skipping",
    "ignoring",
    "omitting",
    "removing",
    "out",
    "outside",
    "instead",
    "unlike",
    "opposite",
    "below",
    "under",
    "above",
    "over",
    "!",
    "!=",
    "≠",
];
/// "Garden not shown" turns round "garden".
const SHOWN: &[&str] = &["shown", "included", "listed", "visible", "wanted", "needed"];
const LEADS: &[&str] = &[
    "by", "before", "until", "till", "after", "since", "from", "between",
];
const TO: &[&str] = &["to", "until", "till", "through", "-", "–"];
const PRIORITY: &[&str] = &["priority", "prio", "pri"];
const CONTAINS: &[&str] = &["about", "containing", "contains", "mentioning", "matching"];

fn turns(word: &str) -> bool {
    AGAINST.contains(&word) || word.ends_with("n't")
}

fn status(word: &str) -> Option<&'static str> {
    Some(match word {
        "open" | "undone" | "unfinished" | "uncompleted" | "incomplete" | "outstanding"
        | "remaining" | "left" => "open",
        "done" | "completed" | "finished" | "ticked" => "done",
        "planned" | "scheduled" => "planned",
        "unscheduled" | "unplanned" | "inbox" => "inbox",
        _ => return None,
    })
}

fn turned(status: &str) -> &'static str {
    match status {
        "done" => "open",
        "open" => "done",
        "planned" => "inbox",
        _ => "planned",
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Kind<'n> {
    Project { own: bool },
    Tag,
    Folder,
    Choice { collection: usize, field: &'n Field },
    Source,
}

struct Name<'n> {
    /// After the first word.
    rest: Vec<String>,
    kind: Kind<'n>,
    value: &'n str,
    source: Source,
}

#[derive(Clone, PartialEq)]
enum What {
    Filler,
    /// "all": any status, unless a word names one.
    Every,
    Set(&'static str, String),
    Choice(String, String),
    /// `when`, `from`, `to`, `by`.
    Days(&'static str, String, String, &'static str),
    Source(Source),
    Unread,
}

/// Whether `next` can be one of a list that starts with `first`: both are
/// names, or values of one part.
fn alike(first: &What, next: &What) -> bool {
    let named = |what: &What| match what {
        What::Set(key, _) => ["project_id", "tag", "folder"].contains(key),
        What::Choice(..) => true,
        _ => false,
    };
    match (first, next) {
        (_, What::Unread) => true,
        (What::Set(a, _), What::Set(b, _)) if a == b => true,
        (What::Days(..), What::Days(..)) => true,
        _ => named(first) && named(next),
    }
}

/// Whether `what` narrows the list, unlike "show", "all" or "tasks".
fn narrows(what: &What) -> bool {
    matches!(what, What::Set(..) | What::Choice(..) | What::Days(..))
}

struct Unit {
    words: Range<usize>,
    what: What,
}

struct Reader<'n> {
    text: &'n str,
    words: Vec<Token>,
    names: BTreeMap<String, Vec<Name<'n>>>,
    /// The day written at a word, and how many words it takes.
    days: BTreeMap<usize, (usize, NaiveDate)>,
    shared: bool,
}

pub fn filter_words(
    text: &str,
    today: NaiveDate,
    order: Option<DateOrder>,
    names: &Names,
) -> FilterWords {
    let words = tokens(text);
    let reader = Reader {
        text,
        days: written_days(text, &words, today, order),
        words,
        names: index(names),
        shared: names.shared,
    };
    // What a name can be depends on the source, which can come after it.
    let source = (reader.units(None).iter())
        .find_map(|unit| match unit.what {
            What::Source(source) => Some(source),
            _ => None,
        })
        .unwrap_or(Source::Tasks);
    reader.apply(source, reader.units(Some(source)))
}

fn index(names: &Names) -> BTreeMap<String, Vec<Name<'_>>> {
    let mut out: BTreeMap<String, Vec<Name>> = BTreeMap::new();
    let mut add = |name: &str, kind, value, source| {
        let mut words = tokens(name).into_iter().map(|t| t.lower);
        if let Some(first) = words.next().filter(|w| w != "#") {
            let rest = words.collect();
            out.entry(first).or_default().push(Name {
                rest,
                kind,
                value,
                source,
            });
        }
    };
    let tasks = Source::Tasks;
    for p in &names.projects {
        add(&p.name, Kind::Project { own: true }, &p.id, tasks);
        for name in &p.other_names {
            add(name, Kind::Project { own: false }, &p.id, tasks);
        }
        for name in p.keyword.iter().chain([&p.name.replace(' ', "-")]) {
            add(
                &format!("#{name}"),
                Kind::Project { own: true },
                &p.id,
                tasks,
            );
        }
    }
    for tag in &names.tags {
        add(tag, Kind::Tag, tag, tasks);
    }
    for folder in &names.folders {
        add(&folder.name, Kind::Folder, &folder.id, tasks);
    }
    for (collection, c) in names.collections.iter().enumerate() {
        for name in &c.names {
            add(name, Kind::Source, "", Source::Records { collection });
        }
        for field in &c.fields {
            for choice in &field.choices {
                let kind = Kind::Choice { collection, field };
                add(&choice.name, kind, &choice.id, tasks);
            }
        }
    }
    out
}

/// The dates written out ("12 jan", "2027-01-12") by the word they start
/// at. "Friday" or "in 3 days" would be another day tomorrow, so it is none.
fn written_days(
    text: &str,
    words: &[Token],
    today: NaiveDate,
    order: Option<DateOrder>,
) -> BTreeMap<usize, (usize, NaiveDate)> {
    let mut out = BTreeMap::new();
    for p in adjacent(text, today, order) {
        let (Some(date), None, false) = (p.date, p.time, p.typo) else {
            continue;
        };
        if !matches!(p.day, Some(DayKind::Iso | DayKind::MonthDay)) {
            continue;
        }
        let from = words.partition_point(|w| w.at.start < p.from);
        let to = words.partition_point(|w| w.at.end <= p.to);
        let first = (from..to)
            .find(|&i| {
                !LEADS.contains(&&*words[i].lower) && !["on", "the"].contains(&&*words[i].lower)
            })
            .unwrap_or(to);
        if first < to {
            out.insert(first, (to - first, date));
        }
    }
    out
}

impl<'n> Reader<'n> {
    fn word(&self, at: usize) -> &str {
        self.words.get(at).map_or("", |w| &w.lower)
    }

    fn is(&self, at: usize, among: &[&str]) -> bool {
        among.contains(&self.word(at))
    }

    fn units(&self, source: Option<Source>) -> Vec<Unit> {
        let mut out: Vec<Unit> = Vec::new();
        let mut at = 0;
        while at < self.words.len() {
            let (len, what) = self.unit(at, source);
            if what == What::Unread
                && self.turns_back(at, len)
                && let Some(before) = (out.iter_mut()).rfind(|u| narrows(&u.what))
            {
                before.what = What::Unread;
            }
            out.push(Unit {
                words: at..at + len,
                what,
            });
            at += len;
        }
        out
    }

    /// "Tasks done: no", "garden excluded": whether these words turn round
    /// what is before them.
    fn turns_back(&self, at: usize, len: usize) -> bool {
        let last = at + len == self.words.len();
        self.is(at, &["excluded", "omitted", "hidden", "ignored", "skipped"])
            || (last
                && turns(self.word(at))
                && (at..at + len)
                    .all(|i| turns(self.word(i)) || self.is(i, FILLER) || self.is(i, SHOWN)))
    }

    /// What the words from `at` on are, and how many.
    fn unit(&self, at: usize, source: Option<Source>) -> (usize, What) {
        let tasks = !matches!(source, Some(Source::Notes | Source::Records { .. }));
        let name = self.name(at, source);
        let known = self.known(at, source, tasks);
        // Of a name and other words, the longer is meant ("Open day", "No
        // 10"). A project "List" is not the "list" that starts a line.
        match (name, known) {
            (Some(name), Some((_, What::Unread))) if name.0 > 1 => name,
            (Some(name), Some((_, What::Filler))) if at > 0 && self.is(at, VERBS) => name,
            (Some(name), Some(known)) if name.0 <= known.0 => known,
            (Some(name), _) => name,
            (None, Some(known)) => known,
            (None, None) => (1, What::Unread),
        }
    }

    fn known(&self, at: usize, source: Option<Source>, tasks: bool) -> Option<(usize, What)> {
        let word = self.word(at);
        if tasks && let Some(found) = self.task_part(at, source) {
            return Some(found);
        }
        if turns(word) || (word.starts_with('!') && word.len() > 1) || self.is(at, LEADS) {
            return Some((self.against(at, source), What::Unread));
        }
        let what = match word {
            "task" | "tasks" | "todo" | "todos" | "to-do" | "to-dos" => What::Source(Source::Tasks),
            "note" | "notes" | "page" | "pages" => What::Source(Source::Notes),
            _ if EVERY.contains(&word) => What::Every,
            "me" if at > 0 && self.is(at - 1, &["show", "give", "find", "get"]) => What::Filler,
            _ if MINE.contains(&word) && !self.shared => What::Filler,
            _ if FILLER.contains(&word) || VERBS.contains(&word) => What::Filler,
            _ => return None,
        };
        Some((1, what))
    }

    /// How many words a word that turns round what follows takes with it.
    fn against(&self, at: usize, source: Option<Source>) -> usize {
        if self.word(at).starts_with('!') && self.word(at).len() > 1 && !turns(self.word(at)) {
            return 1;
        }
        let mut end = at + 1;
        while turns(self.word(end))
            || self.is(end, LEADS)
            || self.word(end) == "due"
            || (self.is(end, FILLER) && self.name(end, source).is_none())
            || self.is(end, VERBS)
        {
            end += 1;
        }
        // "Not really done": up to a word that is read, and the others of
        // its list: "except craft fair, garden and kitchen".
        let mut first = None;
        while end < self.words.len() {
            let joined = usize::from(self.is(end, &["and", "&", "or", "nor"]));
            if end + joined == self.words.len() {
                break;
            }
            let (len, what) = self.unit(end + joined, source);
            match &first {
                None => {}
                Some(first) if self.listed(end, joined) && alike(first, &what) => {}
                Some(_) => break,
            }
            end += joined + len;
            if narrows(&what) {
                first = Some(what);
            }
        }
        if self.is(at, &["between"]) && self.is(end, &["and"]) && end + 1 < self.words.len() {
            end += 1 + self.unit(end + 1, source).0;
        }
        end - at
    }

    /// Whether the word at `at` goes on with a list.
    fn listed(&self, at: usize, joined: usize) -> bool {
        joined > 0 || self.text[self.words[at - 1].at.end..self.words[at].at.start].contains(',')
    }

    fn task_part(&self, at: usize, source: Option<Source>) -> Option<(usize, What)> {
        let word = self.word(at);
        if word == "to" && self.is(at + 1, &["do", "dos"]) {
            return Some((2, What::Source(Source::Tasks)));
        }
        if self.is(at, TURNS) {
            let next = at + 1 + usize::from(self.is(at + 1, &["yet"]));
            if let Some(status) = status(self.word(next)) {
                let end = next + 1 + usize::from(self.is(next + 1, &["yet"]));
                return Some((end - at, What::Set("status", turned(status).into())));
            }
        }
        let left_out = word == "left" && self.is(at + 1, &["out"]);
        if let Some(status) = status(word).filter(|_| !left_out) {
            return Some((1, What::Set("status", status.into())));
        }
        if self.is(at, &["any", "all"]) && self.word(at + 1) == "status" {
            return Some((2, What::Set("status", "all".into())));
        }
        self.days_at(at, source)
            .or_else(|| self.priority(at))
            .or_else(|| self.agents(at))
            .or_else(|| self.contains(at))
    }

    /// The days that move, at `at`, unless a longer name starts there.
    fn moving(&self, at: usize, source: Option<Source>) -> Option<(usize, &'static str)> {
        let word = self.word(at);
        let word = word.strip_suffix("'s").unwrap_or(word);
        let next = self.word(at + 1);
        let next = next.strip_suffix("'s").unwrap_or(next);
        let found = match (word, next) {
            ("overdue", _) => (1, "overdue"),
            ("today", _) => (1, "today"),
            ("tomorrow", _) => (1, "tomorrow"),
            ("this", "week") => (2, "this_week"),
            ("next", "week") => (2, "next_week"),
            ("this", "month") => (2, "this_month"),
            ("next", "month") => (2, "next_month"),
            _ if typo::day(word) == Some("tomorrow") => (1, "tomorrow"),
            _ => return None,
        };
        (self.name(at, source).is_none_or(|name| name.0 <= found.0)).then_some(found)
    }

    fn days_at(&self, at: usize, source: Option<Source>) -> Option<(usize, What)> {
        let days = |to: usize, from: Option<NaiveDate>, until: Option<NaiveDate>, by| {
            let text = |day: Option<NaiveDate>| day.map_or(String::new(), |d| d.to_string());
            let backwards = matches!((from, until), (Some(a), Some(b)) if a > b);
            let what = if backwards {
                What::Unread
            } else {
                What::Days("", text(from), text(until), by)
            };
            Some((to - at, what))
        };
        let due = self.word(at) == "due";
        let by = if due { "due" } else { "" };
        let mut i = at + usize::from(due);
        while due && self.is(i, &["on", "in", "date", "is", "the"]) {
            i += 1;
        }
        if let Some((len, when)) = self.moving(i, source) {
            let what = What::Days(when, String::new(), String::new(), by);
            return Some((i + len - at, what));
        }
        if let Some(&(len, day)) = self.days.get(&i) {
            let end = i + len;
            return match self.days.get(&(end + 1)).filter(|_| self.is(end, TO)) {
                Some(&(more, last)) => days(end + 1 + more, Some(day), Some(last), by),
                None => days(end, Some(day), Some(day), by),
            };
        }
        if self.is(i, LEADS) {
            let lead = self.word(i);
            let first = i + 1 + usize::from(self.word(i + 1) == "the");
            let Some(&(len, day)) = self.days.get(&first) else {
                return due.then(|| (i + self.against(i, source) - at, What::Unread));
            };
            let end = first + len;
            let last = (self.days.get(&(end + 1))).filter(|_| match lead {
                "from" | "since" => self.is(end, TO),
                "between" => self.is(end, &["and"]),
                _ => false,
            });
            return match (lead, last) {
                (_, Some(&(more, last))) => days(end + 1 + more, Some(day), Some(last), by),
                ("before", _) => days(end, None, day.checked_sub_days(Days::new(1)), by),
                ("after", _) => days(end, day.checked_add_days(Days::new(1)), None, by),
                ("from" | "since", _) => days(end, Some(day), None, by),
                ("between", _) => Some((end - at, What::Unread)),
                _ => days(end, None, Some(day), by),
            };
        }
        due.then_some((1, What::Unread))
    }

    /// "High priority", and "medium" or "low" only with "and up", as the
    /// filter shows a priority and those above it.
    fn priority(&self, at: usize) -> Option<(usize, What)> {
        let high = What::Set("priority", "3".into());
        if self.is(at, &["urgent", "important", "!!!", "!high"]) {
            return Some((1, high));
        }
        let level = |i: usize| match self.word(i) {
            "high" => Some("3"),
            "medium" | "med" => Some("2"),
            "low" => Some("1"),
            _ => None,
        };
        let first = self.is(at, PRIORITY);
        let value = level(at + usize::from(first))?;
        let mut end = at + 1 + usize::from(first || self.is(at + 1, PRIORITY));
        let named = end > at + 1;
        let mut up = false;
        if self.is(end, &["and", "or"]) {
            up = self.is(end + 1, &["up", "above", "higher"]);
            if up || self.is(end + 1, &["down", "below", "lower"]) {
                end += 2;
                if !up {
                    return Some((end - at, What::Unread));
                }
            }
        }
        let read = up || (named && value == "3");
        let what = if read {
            What::Set("priority", value.into())
        } else {
            What::Unread
        };
        Some((end - at, what))
    }

    /// "Made by agents", "tasks by agents", but not "done by agents".
    fn agents(&self, at: usize) -> Option<(usize, What)> {
        let made = self.is(at, &["made", "created", "added"]);
        let mut i = at + usize::from(made);
        if self.word(i) != "by" || !(made || at == 0 || self.is(at - 1, &["task", "tasks"])) {
            return None;
        }
        i += 1 + usize::from(self.is(i + 1, &["an", "the", "my"]));
        self.is(i, &["agent", "agents"])
            .then(|| (i + 1 - at, What::Set("made_by", "agents".into())))
    }

    /// The words after "about", in quotes or to the end of the line.
    fn contains(&self, at: usize) -> Option<(usize, What)> {
        let next = self.words.get(at + 1).filter(|_| self.is(at, CONTAINS))?;
        let after = self.words[at].at.end;
        let gap = &self.text[after..next.at.start];
        let from = after + gap.len() - gap.trim_start().len();
        let rest = &self.text[from..];
        let quoted = [('"', '"'), ('“', '”')].into_iter().find_map(|(a, z)| {
            let inner = rest.strip_prefix(a)?;
            Some(&inner[..inner.find(z)?])
        });
        let (words, text) = match quoted {
            Some(inner) => {
                let end = from + 1 + inner.len();
                let to = self.words.partition_point(|w| w.at.start < end);
                (to - at, inner)
            }
            None => (self.words.len() - at, rest),
        };
        let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
        (!text.is_empty()).then_some((words, What::Set("text", text)))
    }

    /// The longest name at `at`, with a word before or after it that says
    /// what it names: "project craft fair", "the garden tag".
    fn name(&self, at: usize, source: Option<Source>) -> Option<(usize, What)> {
        let word = self.word(at);
        if let Some(tag) = word.strip_prefix('#') {
            return self.hashed(at, tag, source);
        }
        type Says = (&'static [&'static str], fn(Kind) -> bool);
        let kinds: [Says; 3] = [
            (&["project"], |k| matches!(k, Kind::Project { .. })),
            (&["tag", "tagged"], |k| k == Kind::Tag),
            (&["folder"], |k| k == Kind::Folder),
        ];
        if let Some((_, of)) = kinds.iter().find(|(said, _)| said.contains(&word)) {
            let from = at + 1 + usize::from(self.is(at + 1, &["with", "as"]));
            if let Some(tag) = self.word(from).strip_prefix('#')
                && of(Kind::Tag)
                && let Some(found) = self.named(from, tag, source, of)
            {
                return Some((from + found.0 - at, found.1));
            }
            if let Some(found) = self.named(from, self.word(from), source, of) {
                return Some((from + found.0 - at, found.1));
            }
        }
        if let Some(found) = self.labelled(at, source) {
            return Some(found);
        }
        for (said, of) in kinds {
            if let Some(found) = self.named(at, word, source, of)
                && self.is(at + found.0, said)
            {
                return Some((found.0 + 1, found.1));
            }
        }
        self.named(at, word, source, |_| true)
    }

    /// "#garden": the tag, else the project with that keyword or name.
    fn hashed(&self, at: usize, tag: &str, source: Option<Source>) -> Option<(usize, What)> {
        self.named(at, tag, source, |k| k == Kind::Tag).or_else(|| {
            let project = |k| matches!(k, Kind::Project { .. });
            self.named(at, self.word(at), source, project)
        })
    }

    /// "Format: disc", a choice after the label of its field.
    fn labelled(&self, at: usize, source: Option<Source>) -> Option<(usize, What)> {
        let Some(Source::Records { .. }) = source else {
            return None;
        };
        let fields = self.names.values().flatten().filter_map(|n| match n.kind {
            Kind::Choice { field, .. } if Self::fits(n, source) => Some(field),
            _ => None,
        });
        let mut found = None;
        for field in fields {
            let label = tokens(&field.label);
            let here = (label.iter().enumerate()).all(|(i, w)| w.lower == self.word(at + i));
            if label.is_empty() || !here {
                continue;
            }
            let from = at + label.len();
            let of = |k| matches!(k, Kind::Choice { field: f, .. } if f.key == field.key);
            if let Some((len, what)) = self.named(from, self.word(from), source, of) {
                let len = label.len() + len;
                if found.as_ref().is_none_or(|&(best, _)| len > best) {
                    found = Some((len, what));
                }
            }
        }
        found
    }

    fn fits(name: &Name, source: Option<Source>) -> bool {
        match (name.kind, source) {
            (Kind::Source | Kind::Tag, _) | (_, None) => true,
            (Kind::Project { .. }, Some(s)) => s == Source::Tasks,
            (Kind::Folder, Some(s)) => s == Source::Notes,
            (Kind::Choice { collection, .. }, Some(s)) => s == Source::Records { collection },
        }
    }

    /// The longest name of these kinds at `at`, whose first word is read as
    /// `first`. Of names as long, a project or folder is before a tag; two
    /// of one kind are not told apart, and are not read.
    fn named(
        &self,
        at: usize,
        first: &str,
        source: Option<Source>,
        of: impl Fn(Kind<'n>) -> bool,
    ) -> Option<(usize, What)> {
        let fits: Vec<&Name> = (self.names.get(first)?.iter())
            .filter(|n| of(n.kind) && Self::fits(n, source))
            .filter(|n| (n.rest.iter().enumerate()).all(|(i, w)| w == self.word(at + 1 + i)))
            .collect();
        let longest = fits.iter().map(|n| n.rest.len()).max()?;
        let rank = |n: &&Name| match n.kind {
            Kind::Source => 0,
            Kind::Project { own: true } | Kind::Folder => 1,
            Kind::Project { own: false } => 2,
            Kind::Tag => 3,
            Kind::Choice { .. } => 4,
        };
        let mut found: Vec<What> = Vec::new();
        let best = (fits.iter().filter(|n| n.rest.len() == longest))
            .map(rank)
            .min()?;
        for n in fits
            .iter()
            .filter(|n| n.rest.len() == longest && rank(n) == best)
        {
            let value = n.value.to_string();
            let what = match n.kind {
                Kind::Source => What::Source(n.source),
                Kind::Project { .. } => What::Set("project_id", value),
                Kind::Folder => What::Set("folder", value),
                Kind::Tag => What::Set("tag", value),
                Kind::Choice { field, .. } => What::Choice(field.key.clone(), value),
            };
            if !found.contains(&what) {
                found.push(what);
            }
        }
        let what = found.pop().filter(|_| found.is_empty());
        Some((longest + 1, what.unwrap_or(What::Unread)))
    }

    /// The filter of `units`. A part has one value: a second one is unread.
    fn apply(&self, source: Source, units: Vec<Unit>) -> FilterWords {
        let mut filter: BTreeMap<String, String> = BTreeMap::new();
        let mut days = None;
        let mut every = false;
        let mut unread: Vec<Range<usize>> = Vec::new();
        // No word that was used is between the last run and this one.
        let mut joins = false;
        for unit in units {
            let mut set = |key: &str, value: String| {
                *filter.entry(key.to_string()).or_insert(value.clone()) == value
            };
            let used = match unit.what {
                What::Filler => continue,
                What::Every => {
                    every = true;
                    true
                }
                What::Set(key, value) => set(key, value),
                What::Choice(key, value) => set(&key, value),
                What::Days(..) => *days.get_or_insert(unit.what.clone()) == unit.what,
                What::Source(named) => named == source,
                What::Unread => false,
            };
            if !used {
                let at =
                    self.words[unit.words.start].at.start..self.words[unit.words.end - 1].at.end;
                match unread.last_mut().filter(|_| joins) {
                    Some(last) => last.end = at.end,
                    None => unread.push(at),
                }
            }
            joins = !used;
        }
        if source == Source::Tasks {
            let status = if every { "all" } else { "open" };
            filter.entry("status".into()).or_insert(status.into());
        }
        if let Some(What::Days(when, from, to, by)) = days {
            for (key, value) in [("when", when), ("from", &from), ("to", &to), ("by", by)] {
                if !value.is_empty() {
                    filter.insert(key.into(), value.into());
                }
            }
        }
        FilterWords {
            source,
            filter,
            unread,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names() -> Names {
        serde_json::from_str(
            r#"{
            "projects": [
                {"id": "fair", "name": "Craft fair"}, {"id": "craft", "name": "Craft"},
                {"id": "fair27", "name": "Craft fair 2027"}, {"id": "garden", "name": "Garden"},
                {"id": "open", "name": "Open day", "other_names": ["Visitors"]},
                {"id": "blank", "name": ""}, {"id": "dots", "name": "..."},
                {"id": "list", "name": "List"}, {"id": "notes", "name": "Field notes"},
                {"id": "twin1", "name": "Shed"}, {"id": "twin2", "name": "shed"}
            ],
            "tags": ["garden", "kitchen", "Élan", "done", ""],
            "folders": [{"id": "f1", "name": "Trips"}, {"id": "f2", "name": "Garden"}],
            "collections": [{"names": ["Records", "Music: Records"], "fields": [
                {"key": "format", "label": "Format", "choices": [{"id": "cd", "name": "Disc"}, {"id": "hi", "name": "High"}]},
                {"key": "sound", "label": "Sound", "choices": [{"id": "h", "name": "High"}]},
                {"key": "owned", "label": "", "choices": [{"id": "true", "name": "Owned"}]}
            ]}]
        }"#,
        )
        .unwrap()
    }

    /// "source key=value … | unread | unread", on Wednesday 30 Dec 2026.
    fn read(text: &str) -> String {
        let today = NaiveDate::from_ymd_opt(2026, 12, 30).unwrap();
        let got = filter_words(text, today, None, &names());
        let mut out = format!("{:?}", got.source).to_lowercase();
        for (key, value) in got.filter {
            out += &format!(" {key}={value}");
        }
        for run in got.unread {
            out += &format!(" | {}", &text[run]);
        }
        out
    }

    #[test]
    fn names_every_word_it_does_not_use() {
        for (text, expected) in [
            ("show tasks not done", "tasks status=open"),
            ("isn't done yet", "tasks status=open"),
            ("not planned", "tasks status=inbox"),
            (
                "open craft fair tasks due this week lanturn",
                "tasks by=due project_id=fair status=open when=this_week | lanturn",
            ),
            (
                "lanturn tasks today donr",
                "tasks status=open when=today | lanturn | donr",
            ),
            (
                "garden or kitchen",
                "tasks project_id=garden status=open tag=kitchen | or",
            ),
            (
                "today or tomorrow",
                "tasks status=open when=today | or tomorrow",
            ),
            // The longest name, whatever its capitals, and what it is of.
            ("CRAFT FAIR 2027", "tasks project_id=fair27 status=open"),
            (
                "craft, overdue",
                "tasks project_id=craft status=open when=overdue",
            ),
            ("tasks in open day", "tasks project_id=open status=open"),
            ("field notes tasks", "tasks project_id=notes status=open"),
            ("list tasks in list", "tasks project_id=list status=open"),
            ("Shed tasks", "tasks status=open | Shed"),
            ("#garden", "tasks status=open tag=garden"),
            (
                "#craft-fair #work",
                "tasks project_id=fair status=open | #work",
            ),
            ("élan tag done", "tasks status=done tag=Élan"),
            ("notes garden", "notes folder=f2"),
            (
                "records format: disc high",
                "records { collection: 0 } format=cd | high",
            ),
            // Never the opposite.
            (
                "tasks not in craft fair due today",
                "tasks by=due status=open when=today | not in craft fair",
            ),
            (
                "except craft fair, garden and kitchen today",
                "tasks status=open when=today | except craft fair, garden and kitchen",
            ),
            ("to be done", "tasks status=open | to be done"),
            ("no longer open", "tasks status=open | no longer open"),
            ("not not done", "tasks status=open | not not done"),
            ("done: no", "tasks status=open | done: no"),
            ("!done", "tasks status=open | !done"),
            ("garden excluded", "tasks status=open | garden excluded"),
            (
                "don't show done tasks",
                "tasks status=open | don't show done",
            ),
            (
                "not my done tasks, today",
                "tasks status=open when=today | not my done",
            ),
            ("not all done", "tasks status=open | not all done"),
            ("I didn't get done", "tasks status=open | didn't get done"),
            ("hiding done", "tasks status=open | hiding done"),
            ("done left out", "tasks status=open | done left out"),
            (
                "garden tasks not shown",
                "tasks status=open | garden | not shown",
            ),
            ("low priority", "tasks status=open | low priority"),
            ("low priority and up", "tasks priority=1 status=open"),
            (
                "due before this week",
                "tasks status=open | due before this week",
            ),
            ("after 12 jan", "tasks from=2027-01-13 status=open"),
            (
                "due 12 jan to 20 jan",
                "tasks by=due from=2027-01-12 status=open to=2027-01-20",
            ),
            // Another day tomorrow.
            ("due friday", "tasks status=open | due friday"),
            ("last week", "tasks status=open | last week"),
            ("12 jan 5pm", "tasks status=open | 12 jan 5pm"),
            (
                "tasks about \"not wet\" today",
                "tasks status=open text=not wet when=today",
            ),
            ("notes about lanterns", "notes | about lanterns"),
            ("#", "tasks status=open | #"),
            ("", "tasks status=open"),
        ] {
            assert_eq!(read(text), expected, "{text}");
        }
        let long = "no craft é lanturn due by ".repeat(80);
        assert_eq!(read(&long), format!("tasks status=open | {}", long.trim()));
        let mut shared = names();
        shared.shared = true;
        let today = NaiveDate::from_ymd_opt(2026, 12, 30).unwrap();
        let my = filter_words("my tasks", today, None, &shared).unread;
        assert_eq!((my.len(), &my[0]), (1, &(0..2)));
    }
}
