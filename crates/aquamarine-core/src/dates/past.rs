//! Days already gone that a line names: "last night", "yesterday evening",
//! and "the other night", which names no day.
use std::ops::Range;
use std::sync::LazyLock;

use chrono::{Days, NaiveDate, NaiveDateTime, NaiveTime, TimeDelta, Timelike};
use regex::Regex;

use super::phrases::{DatePhrase, is_question, possessive};
use crate::typo;

#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) enum Part {
    Day,
    Evening,
    Night,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct Past {
    pub span: Range<usize>,
    /// None for "the other night".
    pub date: Option<NaiveDate>,
    pub part: Part,
}

fn re(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a valid pattern")
}

/// `word` is `target` or one edit from it. A plural is another word.
pub(super) fn near(word: &str, target: &str) -> bool {
    !word.ends_with('s') && word.starts_with(&target[..1]) && typo::distance(word, target, 1) <= 1
}

pub(super) fn part_of_day(word: &str) -> Option<Part> {
    if matches!(word, "nite" | "nght" | "nigth") || near(word, "night") {
        Some(Part::Night)
    } else if word == "eve" || near(word, "evening") {
        Some(Part::Evening)
    } else if word == "arvo" || near(word, "morning") || near(word, "afternoon") {
        Some(Part::Day)
    } else {
        None
    }
}

/// "last night", also misspelt. "lost", "list" and "late" are other words.
fn last(word: &str, next: &str) -> Option<Part> {
    matches!(
        word,
        "last" | "lst" | "lat" | "lsat" | "lats" | "lastt" | "laast"
    )
    .then(|| part_of_day(next))
    .flatten()
    .filter(|part| *part != Part::Day)
}

pub(super) fn last_night(word: &str, next: &str) -> bool {
    last(word, next).is_some()
}

/// "lastnight", "last-night".
fn last_night_joined(word: &str) -> Option<Part> {
    word.strip_prefix("last")
        .and_then(|rest| last("last", rest.trim_start_matches('-')))
}

fn shortened(word: &str) -> bool {
    matches!(word, "yday" | "ystd" | "yest")
}

fn yesterday(word: &str) -> bool {
    shortened(word)
        || !word.ends_with('s')
            && word.starts_with('y')
            && typo::distance(word, "yesterday", 2) <= 2
}

/// One word for the day before: "yest", "lastnight".
pub(super) fn day_before(word: &str) -> bool {
    yesterday(word) || last_night_joined(word).is_some()
}

pub(crate) fn quoted(text: &str) -> Vec<Range<usize>> {
    static QUOTED: LazyLock<Regex> =
        LazyLock::new(|| re(r#""[^"]*"|“[^”]*”|(?:^|[\s(])['‘][^'’]+['’](?:$|[\s),.:;!?])"#));
    QUOTED.find_iter(text).map(|m| m.range()).collect()
}

/// Where `text` has quotes, code, square brackets and web addresses, whose
/// words are not the line's own.
pub(crate) fn literal(text: &str) -> Vec<Range<usize>> {
    static LITERAL: LazyLock<Regex> = LazyLock::new(|| {
        re(r"`[^`]+`|\[[^\[\]]*\](?:\([^()\s]*\))?|\b(?:[a-z][a-z0-9+.-]*://|www\.)\S*[^\s,;.:!?)]")
    });
    let mut found = quoted(text);
    found.extend(LITERAL.find_iter(text).map(|m| m.range()));
    found
}

/// The words of `text` outside quotes: a quoted day is a name ("watch
/// "Yesterday" 7pm").
pub(super) fn words(text: &str) -> Vec<(Range<usize>, String)> {
    static WORD: LazyLock<Regex> = LazyLock::new(|| re(r"[\p{L}\p{N}]+"));
    let quoted = quoted(text);
    WORD.find_iter(text)
        .filter(|m| !quoted.iter().any(|q| q.contains(&m.start())))
        .map(|m| (m.range(), m.as_str().to_lowercase()))
        .collect()
}

/// Every past day in `text`. One that only describes something else ("the
/// photos from last night", "timesheet for yesterday") is left out.
fn past_days(text: &str, words: &[(Range<usize>, String)], today: NaiveDate) -> Vec<Past> {
    // The word `n` places after `i`, with only spaces or a hyphen between.
    let after = |i: usize, n: usize| -> &str {
        let joined = (i..i + n).all(|k| {
            words.get(k + 1).is_some_and(|w| {
                let gap = &text[words[k].0.end..w.0.start];
                gap == "-" || gap.trim_matches([' ', '\t']).is_empty()
            })
        });
        if joined { &words[i + n].1 } else { "" }
    };
    let day_before = today.checked_sub_days(Days::new(1));
    (0..words.len())
        .filter_map(|i| {
            let word = words[i].1.as_str();
            let (end, date, part) = if let Some(part) = last(word, after(i, 1)) {
                (i + 1, day_before, part)
            } else if let Some(part) = last_night_joined(word) {
                (i, day_before, part)
            } else if yesterday(word) {
                let part = part_of_day(after(i, 1));
                (
                    i + usize::from(part.is_some()),
                    day_before,
                    part.unwrap_or(Part::Day),
                )
            } else if matches!(word, "the" | "teh")
                && near(after(i, 1), "other")
                && (part_of_day(after(i, 2)).is_some() || after(i, 2) == "day")
            {
                (i + 2, None, Part::Day)
            } else {
                return None;
            };
            let before = i.checked_sub(1).map_or("", |k| words[k].1.as_str());
            let describes = matches!(
                before,
                "from"
                    | "about"
                    | "of"
                    | "for"
                    | "re"
                    | "regarding"
                    | "on"
                    | "before"
                    | "after"
                    | "since"
                    | "until"
                    | "till"
                    | "like"
                    | "than"
                    | "as"
                    | "the"
                    | "our"
                    | "my"
            ) || after(end, 1) == "of"
                || possessive(text, words[end].0.end);
            // "(yesterday)" and "yest." are cut out whole.
            let (mut start, mut stop) = (words[i].0.start, words[end].0.end);
            if text[..start].ends_with('(') && text[stop..].starts_with(')') {
                (start, stop) = (start - 1, stop + 1);
            } else if shortened(word) && text[stop..].starts_with('.') {
                stop += 1;
            }
            (!describes).then_some(Past {
                span: start..stop,
                date,
                part,
            })
        })
        .collect()
}

/// "tonight" and "this evening", which no date rule reads.
fn names_today(words: &[(Range<usize>, String)]) -> bool {
    words.iter().enumerate().any(|(i, (_, word))| {
        matches!(word.as_str(), "tonite" | "2nite" | "2night")
            || near(word, "tonight")
            || near(word, "today")
            || word == "this"
                && words
                    .get(i + 1)
                    .is_some_and(|next| part_of_day(&next.1).is_some())
    })
}

/// Whether the line is on today: not for "print today's slides".
pub(super) fn says_today(text: &str) -> bool {
    let mut words = words(text);
    words.retain(|(at, _)| !possessive(text, at.end));
    names_today(&words)
}

/// The past day that is the line's own: none when the line names another
/// day, and with a clock time only the one the time goes with. `found` is
/// the line's dates and times.
pub(super) fn own_day(text: &str, today: NaiveDate, found: &[DatePhrase]) -> Option<Past> {
    if found.iter().any(|p| p.date.is_some()) {
        return None;
    }
    let words = words(text);
    if names_today(&words) {
        return None;
    }
    let mut days = past_days(text, &words, today).into_iter();
    match found.iter().find(|p| p.time.is_some()) {
        Some(time) => {
            // "7 to 9pm", of which the phrase is only "9pm".
            let time = super::time_range(text)
                .map(|(range, ..)| range)
                .filter(|range| range.start < time.to && time.from < range.end)
                .unwrap_or(time.from..time.to);
            days.find(|day| goes_with(text, &day.span, &time))
        }
        None => days.next(),
    }
}

/// Whether `word` tells what was done.
pub(super) fn tells(word: &str) -> bool {
    const VERBS: &[&str] = &[
        "argued",
        "asked",
        "ate",
        "attended",
        "bought",
        "called",
        "came",
        "caught",
        "chatted",
        "checked",
        "cooked",
        "cried",
        "cycled",
        "did",
        "discussed",
        "drank",
        "drove",
        "ended",
        "enjoyed",
        "felt",
        "fixed",
        "flew",
        "forgot",
        "found",
        "gave",
        "had",
        "hated",
        "heard",
        "helped",
        "hiked",
        "learned",
        "learnt",
        "loved",
        "made",
        "managed",
        "merged",
        "messaged",
        "met",
        "missed",
        "moved",
        "ordered",
        "paid",
        "picked",
        "played",
        "ran",
        "realised",
        "realized",
        "received",
        "returned",
        "reviewed",
        "rode",
        "said",
        "saw",
        "sent",
        "shipped",
        "skipped",
        "slept",
        "sold",
        "spent",
        "spoke",
        "started",
        "stayed",
        "studied",
        "swam",
        "talked",
        "taught",
        "texted",
        "told",
        "took",
        "tried",
        "visited",
        "walked",
        "was",
        "washed",
        "watched",
        "went",
        "were",
        "woke",
        "won",
        "worked",
        "wrote",
        // The first part of "didn't", and the whole of "didnt".
        "couldn",
        "couldnt",
        "didn",
        "didnt",
        "hadn",
        "hadnt",
        "wasn",
        "wasnt",
        "weren",
        "werent",
    ];
    // Long enough that one edit does not make another word.
    const LONG: &[&str] = &[
        "attended",
        "booked",
        "cancelled",
        "canceled",
        "cleaned",
        "completed",
        "decided",
        "delivered",
        "deployed",
        "dropped",
        "emailed",
        "finished",
        "messaged",
        "noticed",
        "practiced",
        "practised",
        "presented",
        "published",
        "received",
        "released",
        "remembered",
        "reviewed",
        "shipped",
        "skipped",
        "started",
        "submitted",
        "updated",
        "visited",
        "watched",
        "wrapped",
    ];
    VERBS.contains(&word)
        // "Finish" is a plan.
        || word.ends_with(['d', 't']) && LONG.iter().any(|long| near(word, long))
}

/// Whether the line starts by telling what was done, with no past day in it:
/// "finished my weekly review", "I finally booked the dentist". With a past
/// day and no `length`, `own_day` says more. `day` and `time` are whether the line names a
/// day still ahead and a clock time, which make "booked the dentist" a plan.
/// `length` is whether it names how long something takes and nothing else that
/// a plan has, for `took_time`. Left out are past forms that also start a plan
/// ("read", "put", "cut", "left luggage", "got to call mum", "planned
/// maintenance").
pub(crate) fn told(text: &str, today: NaiveDate, day: bool, time: bool, length: bool) -> bool {
    // What was said may be a plan: "told sam lunch friday 1pm".
    const SAID: &[&str] = &[
        "asked", "decided", "emailed", "messaged", "said", "texted", "told", "wrote",
    ];
    let words = words(text);
    let Some(verb) = first_verb(&words) else {
        return false;
    };
    let done = tells(verb) || verb == "sat" && was_seated(&words, time);
    let planned = arranges(verb) && (day || time) || SAID.contains(&verb) && day && time;
    let did = done && !planned;
    (did || happened(text, &words, day, time)) && past_days(text, &words, today).is_empty()
        || length && (did || took_time(text, &words))
}

/// Past forms, besides those `tells` knows, that no plan starts with and that
/// never describe a thing, as "finished" does in "finished report".
const HAPPENED: &[&str] = &[
    "arrived",
    "began",
    "broke",
    "brought",
    "came",
    "chose",
    "dreamt",
    "drew",
    "drove",
    "dug",
    "fell",
    "flew",
    "forgave",
    "forgot",
    "fought",
    "gave",
    "grew",
    "helped",
    "kept",
    "knew",
    "laughed",
    "overslept",
    "phoned",
    "ran",
    "rang",
    "sang",
    "saw",
    "shook",
    "slept",
    "spoke",
    "stole",
    "stood",
    "stopped",
    "swam",
    "swept",
    "taught",
    "threw",
    "took",
    "visited",
    "went",
    "woke",
    "won",
    "wore",
    "wrote",
];

/// Past forms that start what was done, but that can describe a thing after
/// another word: "review posted letters friday". Left out are those that also
/// start the name of a thing: "baked beans", "painted ladies".
const DID: &[&str] = &[
    "babysat", "danced", "gardened", "hoovered", "hosted", "mowed", "napped", "planted", "popped",
    "posted", "pruned", "raked", "tidied", "vacuumed", "wandered", "weeded",
];

/// Words that start what a verb is about, so that the word before them is what
/// someone did: "left the house", "fixed our gate".
const WHAT: &[&str] = &[
    "the", "teh", "a", "an", "my", "our", "his", "her", "their", "him", "them", "me", "us", "it",
];

/// Whether `word` before `next` is what someone did. A word such as "finished"
/// or "weed" needs more after it than a name: "finished slides to sam friday".
fn did(word: &str, next: &str) -> bool {
    const LONG: &[&str] = &["arrived", "phoned", "planted"];
    // "Need the car", "shred the papers".
    const PLAIN: &[&str] = &["bed", "embed", "shed", "shred", "ted", "wed"];
    // "Brought forward the meeting" arranges it.
    HAPPENED.contains(&word) && next != "forward"
        || !arranges(word)
            && (word.ends_with('d') && LONG.iter().any(|long| near(word, long))
                || WHAT.contains(&next)
                    && (matches!(
                        word,
                        "left" | "lost" | "made" | "had" | "ate" | "paid" | "sent"
                    ) || tells(word)
                        || word.len() > 4
                            && word.ends_with("ed")
                            && !word.ends_with("eed")
                            && !PLAIN.contains(&word)))
}

/// "Kept the receipts for sam by friday".
static DEADLINE: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"(?i)\b(?:by|due|before|until|till)\s+(?:the\s+|next\s+|this\s+)?(?:(?:mon|tue|wed|thu|fri|sat|sun|tom|tmr|end|eod)|[0-9])",
    )
});

/// Whether the first statement of a line tells what happened in a way that
/// `tells` doesn't read: "rang the plumber", "tom rang at 6pm", "on saturday we
/// planted bulbs", "lunch with joan was lovely".
fn happened(text: &str, words: &[(Range<usize>, String)], day: bool, time: bool) -> bool {
    const DAYS: &[&str] = &[
        "monday",
        "mon",
        "tuesday",
        "tue",
        "tues",
        "wednesday",
        "wed",
        "thursday",
        "thu",
        "thur",
        "thurs",
        "friday",
        "fri",
        "saturday",
        "sunday",
        "sun",
    ];
    // With a day they give a plan as often: "sam said lunch friday".
    const SAID: &[&str] = &[
        "asked", "emailed", "messaged", "said", "texted", "told", "wrote",
    ];
    // What stands before "was" in a line about something else.
    const OTHER: &[&str] = &[
        "as", "because", "how", "if", "since", "than", "that", "what", "when", "where", "whether",
        "which", "while", "who", "why", "there",
    ];
    static DAY: LazyLock<Regex> =
        LazyLock::new(|| re(r"(?i)^\s*(?:on\s+)?(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*:"));
    let from = DAY.find(text).map_or(0, |day| day.end());
    let end = text
        .char_indices()
        .find(|(at, c)| {
            *at >= from
                && matches!(c, ',' | ';' | '.' | '!' | '?' | '–' | '—' | ':' | '\n')
                && !text[at + c.len_utf8()..].starts_with(|c: char| c.is_ascii_digit())
        })
        .map_or(text.len(), |(at, _)| at);
    let mut said: Vec<(&Range<usize>, &str)> = words
        .iter()
        .filter(|(at, _)| at.end <= end)
        .map(|(at, word)| (at, word.as_str()))
        .collect();
    // A plan can follow: "joan came up with a plan: dinner friday".
    if (day || time) && text[end..].starts_with(':')
        || day && (text.contains(" - ") || DEADLINE.is_match(text))
        || said.iter().any(|(_, word)| arranges(word)) && (day || time)
    {
        return false;
    }
    let lead = usize::from(said.first().is_some_and(|(_, word)| *word == "on"));
    let on_a_day = said.get(lead).is_some_and(|(_, word)| DAYS.contains(word));
    if on_a_day {
        said.drain(..=lead);
    }
    while said
        .first()
        .is_some_and(|(_, word)| LEADS.contains(word) && !matches!(*word, "i" | "we"))
    {
        said.remove(0);
    }
    let word = |i: usize| said.get(i).map_or("", |(_, word)| *word);
    let me = matches!(word(0), "i" | "we");
    let first = (usize::from(me)..said.len())
        .find(|i| !LEADS.contains(&word(*i)))
        .unwrap_or(0);
    // "Rang the plumber", "I left the house".
    if (did(word(first), word(first + 1)) || DID.contains(&word(first)))
        && !(SAID.contains(&word(first)) && day)
    {
        return true;
    }
    if to_do(text) || me {
        return false;
    }
    // "Tom rang", "the plumber came", "Dad and I painted the fence".
    let capital = |i: usize| {
        said.get(i)
            .is_some_and(|(at, _)| text[at.start..].starts_with(char::is_uppercase))
    };
    let after = match word(0) {
        "he" | "she" | "they" | "it" | "someone" | "everyone" => vec![1],
        "the" | "my" | "our" | "a" | "an" | "his" | "her" | "their" => vec![2, 3],
        _ if word(1) == "and" => vec![3, 4],
        _ if capital(0) && capital(1) => vec![1, 2],
        _ => vec![1],
    };
    if after.into_iter().any(|i| {
        did(word(i), word(i + 1)) && !(SAID.contains(&word(i)) && day) && !arranges(word(i))
    }) {
        return true;
    }
    // "Lunch with Joan was lovely", not "email what was left".
    said.iter()
        .take(8)
        .position(|(_, word)| matches!(*word, "was" | "were"))
        .is_some_and(|at| at > 0 && !said[..at].iter().any(|(_, word)| OTHER.contains(word)))
}

/// Whether `word` tells what was done to a thing: "valve replaced".
fn finished(word: &str) -> bool {
    const DONE: &[&str] = &[
        "adjusted",
        "aligned",
        "assembled",
        "bled",
        "built",
        "changed",
        "cleared",
        "connected",
        "descaled",
        "done",
        "drained",
        "filled",
        "fitted",
        "flushed",
        "greased",
        "hoovered",
        "inspected",
        "installed",
        "ironed",
        "measured",
        "mended",
        "mounted",
        "mowed",
        "oiled",
        "painted",
        "patched",
        "plastered",
        "raked",
        "rebuilt",
        "refilled",
        "refitted",
        "reinstalled",
        "removed",
        "renewed",
        "repaired",
        "replaced",
        "reset",
        "resealed",
        "rewired",
        "sanded",
        "sealed",
        "sent",
        "serviced",
        "soldered",
        "swapped",
        "tested",
        "tidied",
        "tightened",
        "tiled",
        "topped",
        "trimmed",
        "unblocked",
        "upgraded",
        "vacuumed",
        "welded",
        "wired",
    ];
    DONE.contains(&word)
        || word.ends_with('d') && DONE.iter().any(|done| done.len() >= 7 && near(word, done))
        || word.ends_with("ed") && tells(word) && !arranges(word)
}

/// Whether a line with a length and no day or time tells what was done in any
/// of its statements: "Novak: valve replaced, 1 h", "thermostat dead, fitted
/// new one, 1.5 h". One that also asks for something stays a plan: "valve
/// replaced, call Novak 10 min", "get the fan replaced 45 min".
fn took_time(text: &str, words: &[(Range<usize>, String)]) -> bool {
    static END: LazyLock<Regex> =
        LazyLock::new(|| re(r"[,;.!:–—\n](?:[^0-9]|$)|\s-\s|[#@]|(?i)\b(?:and|then|but|so)\b"));
    // Beside those `to_do` knows. "Invoice 140" and "order 608" are things.
    const ASKS: &[&str] = &[
        "add",
        "adjust",
        "arrange",
        "bill",
        "compare",
        "describe",
        "discuss",
        "document",
        "draft",
        "explain",
        "fit",
        "follow",
        "go",
        "inspect",
        "install",
        "invoice",
        "learn",
        "list",
        "log",
        "look",
        "note",
        "photograph",
        "read",
        "record",
        "remember",
        "remove",
        "repair",
        "replace",
        "report",
        "return",
        "review",
        "schedule",
        "start",
        "study",
        "swap",
        "talk",
        "test",
        "try",
        "update",
        "use",
        "wait",
        "watch",
    ];
    // Said of what isn't done yet, or not known to be.
    const AHEAD: &[&str] = &[
        "cannot", "gotta", "must", "need", "needed", "needs", "please", "should", "todo", "want",
        "wants", "will",
    ];
    const OPEN: &[&str] = &[
        "about", "after", "be", "before", "being", "for", "get", "gets", "getting", "got", "half",
        "how", "if", "is", "are", "never", "no", "not", "of", "once", "t", "that", "to", "unless",
        "until", "what", "when", "where", "whether", "which", "who", "why", "without", "yet",
    ];
    // Words that start the name of a thing as often: "fitted sheet".
    const NAMES: &[&str] = &[
        "built",
        "connected",
        "done",
        "filled",
        "fitted",
        "measured",
        "mounted",
        "painted",
        "patched",
        "sealed",
        "sent",
        "tested",
        "tiled",
        "topped",
        "wired",
        "worked",
    ];
    const NEW: &[&str] = &[
        "new", "old", "one", "both", "all", "two", "three", "another",
    ];
    // What can follow "valve replaced", which "submitted work" is not.
    const GOES_ON: &[&str] = &[
        "about",
        "again",
        "at",
        "by",
        "during",
        "for",
        "from",
        "half",
        "in",
        "inside",
        "last",
        "ok",
        "okay",
        "on",
        "outside",
        "this",
        "to",
        "today",
        "too",
        "took",
        "under",
        "up",
        "with",
        "within",
        "yesterday",
    ];
    if is_question(text)
        || DEADLINE.is_match(text)
        || words.iter().any(|(_, word)| AHEAD.contains(&word.as_str()))
    {
        return false;
    }
    let ends: Vec<usize> = END.find_iter(text).map(|end| end.start()).collect();
    let mut told = false;
    for (n, said) in words
        .chunk_by(|a, b| !ends.iter().any(|end| (a.0.end..=b.0.start).contains(end)))
        .enumerate()
    {
        let said: Vec<&str> = said
            .iter()
            .map(|(_, word)| word.as_str())
            .skip_while(|word| {
                LEADS.contains(word) && *word != "have" || matches!(*word, "then" | "but")
            })
            .collect();
        let word = |i: usize| said.get(i).copied().unwrap_or("");
        let number = |word: &str| word.starts_with(|c: char| c.is_ascii_digit());
        let thing = matches!(word(0), "bill" | "invoice" | "order" | "report")
            && !word(1).is_empty()
            && word(1).bytes().all(|b| b.is_ascii_digit());
        let asks = ASKS.contains(&word(0)) || word(0) == "to" || to_do(&said.join(" "));
        if asks && !thing {
            return false;
        }
        // "Took 45 min", "replaced valve", "fitted new one".
        told |= matches!(word(0), "took" | "spent")
            || did(word(0), word(1))
            || finished(word(0))
                && (n > 0 && (word(1).is_empty() || number(word(1)))
                    || GOES_ON.contains(&word(1))
                    || WHAT.contains(&word(1))
                    || NEW.contains(&word(1))
                    || !NAMES.contains(&word(0)) && !word(1).is_empty() && !number(word(1)))
            // "Kellerman boiler serviced", "valve has been replaced".
            || (1..said.len()).any(|i| {
                finished(said[i])
                    && (word(i + 1).is_empty()
                        || number(word(i + 1))
                        || GOES_ON.contains(&word(i + 1)))
                    && !said[..i].iter().enumerate().any(|(at, before)| {
                        OPEN.contains(before)
                            || matches!(*before, "have" | "has") && word(at + 1) != "been"
                    })
            });
    }
    told
}

/// Whether "sat" is what someone did ("I sat", "sat through a talk") and
/// not Saturday ("sat 5pm dentist", "sat lunch with sam").
fn was_seated(words: &[(Range<usize>, String)], time: bool) -> bool {
    let next = words
        .iter()
        .position(|(_, word)| word == "sat")
        .and_then(|at| words.get(at + 1))
        .map_or("", |(_, word)| word.as_str());
    matches!(words[0].1.as_str(), "i" | "we")
        || !time
            && matches!(
                next,
                "down" | "through" | "around" | "outside" | "beside" | "next" | "there" | "in"
            )
}

/// Whether a day still ahead comes in a second statement, after a comma or
/// the like: "forgot milk, buy tomorrow", "had to cancel dentist, rebook
/// monday 9am". The line is then a plan too. `found` is the line's dates.
pub(super) fn then_plans(text: &str, today: NaiveDate, found: &[DatePhrase]) -> bool {
    const PARTS: [char; 7] = [',', ';', '.', '!', '?', '–', '—'];
    // "Rang the plumber, he comes friday" says what someone else will do, but
    // "finished the draft, she needs it by friday" has a deadline.
    static OTHERS: LazyLock<Regex> = LazyLock::new(|| {
        re(r"(?i)^\s*(?:(?:and|but|so)\s+)?(?:he|she|they|it)(?:['’]?(?:s|ll|re|d))?\s")
    });
    static DEADLINE: LazyLock<Regex> =
        LazyLock::new(|| re(r"(?i)\b(?:by|due|before|until|till)\b"));
    let Some(second) = text.find(PARTS) else {
        return false;
    };
    found.iter().any(|phrase| {
        phrase.from > second && phrase.date.is_some_and(|date| date > today) && {
            let before = &text[..phrase.from];
            let part = &before[before.rfind(PARTS).map_or(0, |at| at + 1)..];
            let part = part.trim_start_matches(|c: char| !c.is_alphanumeric());
            !OTHERS.is_match(part) || DEADLINE.is_match(&text[phrase.from - part.len()..phrase.to])
        }
    })
}

/// Lead-ins, such as "I finally".
const LEADS: &[&str] = &[
    "i", "we", "ive", "weve", "ve", "have", "just", "finally", "already", "also", "so", "and",
    "ok", "okay", "yay", "actually", "only",
];

/// The first word that is not a lead-in.
fn first_verb(words: &[(Range<usize>, String)]) -> Option<&str> {
    words
        .iter()
        .map(|(_, word)| word.as_str())
        .find(|word| !LEADS.contains(word))
}

/// "booked", "rescheduled": what it arranges can still be ahead.
pub(super) fn arranges(word: &str) -> bool {
    const LONG: &[&str] = &[
        "arranged",
        "booked",
        "confirmed",
        "organised",
        "organized",
        "postponed",
        "rebooked",
        "rescheduled",
        "reserved",
        "scheduled",
    ];
    matches!(word, "agreed" | "invited" | "moved" | "planned")
        || word.ends_with('d') && LONG.iter().any(|long| near(word, long))
}

const TO_DO: &[&str] = &[
    "ask", "bring", "buy", "call", "cancel", "change", "chase", "check", "clean", "collect",
    "confirm", "email", "ensure", "find", "fix", "get", "give", "make", "message", "pack", "pay",
    "pick", "prepare", "print", "remind", "ring", "see", "send", "show", "sort", "tell", "text",
    "tidy", "verify", "write",
];

/// Whether a part of a line starts with something to do about an event:
/// "revise for chem exam", "book dentist". "Book club dinner" is an event.
pub(super) fn to_do(part: &str) -> bool {
    const MORE: &[&str] = &[
        "book",
        "cook",
        "finish",
        "order",
        "organise",
        "organize",
        "plan",
        "practise",
        "register",
        "reschedule",
        "revise",
        "study",
    ];
    let words = words(part);
    let Some(verb) = first_verb(&words) else {
        return false;
    };
    let noun = words
        .iter()
        .skip_while(|(_, word)| word != verb)
        .nth(1)
        .is_some_and(|(_, next)| matches!(next.as_str(), "club" | "group" | "session"));
    let misspelt = |known: &&str| known.len() >= 5 && near(verb, known);
    !noun && (TO_DO.contains(&verb) || MORE.contains(&verb) || MORE.iter().any(misspelt))
}

/// Whether a line, given without its day and time, starts or ends with what
/// was arranged: "booked plumber", "plumber booked for". A line that starts
/// with something to do is a task about it: "check the hotel is booked".
pub(super) fn arranged_plan(title: &str) -> bool {
    let words = words(title);
    if first_verb(&words).is_some_and(|verb| TO_DO.contains(&verb)) {
        return false;
    }
    let last = words
        .iter()
        .rev()
        .map(|(_, word)| word.as_str())
        .find(|word| !matches!(*word, "for" | "at" | "on" | "to"));
    first_verb(&words).is_some_and(arranges) || last.is_some_and(arranges)
}

static WHO_OR_WHERE: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)^[\t ]*(?:(?:with|w|at|in)\b|@)"));

/// Whether `text` says that something was arranged or told: "booked dentist",
/// "sam said lunch". The day may then be when that was done.
fn arranged(text: &str) -> bool {
    static VERB: LazyLock<Regex> = LazyLock::new(|| {
        re(
            r"(?i)\b(?:re)?(?:bookd|boked|booked|moved|shifted|pushed|changed|planned|agreed|decided|invited|asked|said|says|told|texted|messaged|emailed|wrote)\b",
        )
    });
    // Long enough that one edit does not make another word.
    const LONG: &[&str] = &[
        "scheduled",
        "rescheduled",
        "cancelled",
        "canceled",
        "confirmed",
        "arranged",
        "organised",
        "organized",
        "postponed",
        "mentioned",
        "reminded",
        "suggested",
        "promised",
    ];
    VERB.is_match(text)
        || words(text)
            .iter()
            .any(|(_, word)| LONG.iter().any(|verb| near(word, verb)))
}

/// Whether "at 7" between `before` and `after`, with the day, is when the
/// plan was: not in "dinner at 7 last night was amazing".
pub(super) fn plain_plan(before: &str, after: &str) -> bool {
    !arranged(before) && (!after.contains(char::is_alphanumeric) || WHO_OR_WHERE.is_match(after))
}

/// Whether a past day and a clock time are one plan: side by side, one of
/// them starting a plain line ("yesterday: lunch with sam 1pm", "7pm dinner
/// with sam last night"), or only who or where between them ("dinner last
/// night with sam 7pm"). They are not in "call mum 5pm, missed her
/// yesterday" or "yesterday booked dentist 3pm". An unclear line is no.
fn goes_with(text: &str, day: &Range<usize>, time: &Range<usize>) -> bool {
    static TOGETHER: LazyLock<Regex> = LazyLock::new(|| {
        re(
            r"(?i)^[\t ]*(?:[,:–—-][\t ]*)?(?:(?:was|were)[\t ]+)?(?:at|on|around|about|from|@)?[\t ]*$",
        )
    });
    // A second statement starts here.
    static BREAK: LazyLock<Regex> = LazyLock::new(|| {
        re(
            r"(?i)[.!?;,\n]|\b(?:then|or|but|so|since|because|cause|cos|cuz|coz|bc|as|after|before|if|was|were|is)\b",
        )
    });
    // What did not happen that day.
    static MISSED: LazyLock<Regex> = LazyLock::new(|| {
        re(r"(?i)\b(?:miss|missed|forgot|forget|skip|skipped|(?:did|could|was)n['’]?t|can['’]?t)\b")
    });
    // After the time, a day in one of these belongs to what is said there
    // ("3pm meeting to discuss yesterday", "3pm return jacket bought
    // yesterday").
    static ABOUT_THEN: LazyLock<Regex> = LazyLock::new(|| {
        re(
            r"(?i)\b(?:to|i|we|he|she|they|you|that|what|who|which|saw|met|spoke|talked|called|rang|bought|ordered|got|made|sent|left|found|lost|broke)\b",
        )
    });
    let day_first = day.start < time.start;
    let (first, second) = if day_first { (day, time) } else { (time, day) };
    let Some(gap) = text.get(first.end..second.start) else {
        return false;
    };
    if arranged(&text[..second.start]) {
        return false;
    }
    let leads = !text[..first.start].contains(char::is_alphanumeric);
    let more = text[second.end..]
        .trim_start_matches([' ', '\t', ',', ':', '-', '–', '—'])
        .starts_with(char::is_alphanumeric);
    if TOGETHER.is_match(gap) {
        // "gym 7pm, yesterday was a mess", "was sick yesterday, 3pm doctor".
        let parted = gap.contains([',', ':', '-', '–', '—']) || text[..first.end].ends_with('.');
        let apart = if day_first {
            !leads && more || MISSED.is_match(&text[..day.start])
        } else {
            more
        };
        return !(parted && apart);
    }
    // "Yesterday, dinner with sam 7pm", "last night dinner with sam, 7pm".
    let gap = if day_first && leads && !more {
        gap.trim_matches([' ', '\t', ','])
    } else {
        gap
    };
    if BREAK.is_match(gap) || MISSED.is_match(gap) || !day_first && ABOUT_THEN.is_match(gap) {
        return false;
    }
    let between = gap
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .count();
    between <= 6 && (leads || WHO_OR_WHERE.is_match(gap))
}

/// A clock time after "last night" or "yesterday evening", from the time as
/// it was `typed`: a plan's guess at am or pm is no use there. "At 9" is
/// 21:00, and "2:30" and "5am" are after midnight.
pub(super) fn evening_time(
    day: NaiveDate,
    part: Part,
    typed: &str,
    time: NaiveTime,
) -> NaiveDateTime {
    static HOUR: LazyLock<Regex> = LazyLock::new(|| re(r"[0-9]{1,2}"));
    static MERIDIEM: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)[0-9][\t ]?[ap]m?\b"));
    let at = day.and_time(time);
    let next = TimeDelta::days(1);
    let half = TimeDelta::hours(12);
    let hour = HOUR
        .find(typed)
        .and_then(|m| m.as_str().parse::<u32>().ok())
        .filter(|_| !MERIDIEM.is_match(typed));
    let Some(hour) = hour else {
        // Midnight and "1am" come after the evening; "12pm" is as written.
        return if time.hour() < 12 { at + next } else { at };
    };
    let written = at - TimeDelta::hours(i64::from(time.hour())) + TimeDelta::hours(i64::from(hour));
    match hour {
        0 => written + next,
        1..=4 if part == Part::Night => written + next,
        // "At 12" is midnight.
        1..=12 => written + half,
        _ => written,
    }
}
