//! The words that join a date or time to a title ("back by monday", "due on
//! the 5th"), which are cut out of the title with it.
use std::ops::Range;
use std::sync::LazyLock;

use regex::Regex;

use super::phrases::{DatePhrase, DayKind, OTHER_CLOCK};

/// The lead words that some rules take into the phrase.
static INNER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(?:(?:on|by|due|before|b4|until|till)[\t ]+)+").expect("a valid pattern")
});

static CLOCK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)^(?:at[\t ]|@|\d{{1,2}}(?::\d{{2}})?[\t ]?(?:am|pm|a|p)\b|\d{{1,2}}:\d{{2}}|noon|midday|midnight|(?:{OTHER_CLOCK})\b)"
    ))
    .expect("a valid pattern")
});

/// Whether `phrase` is the day that something is due: "notes by friday". In
/// "lunch by 1pm friday" the time is, and "drop by friday" and "get by friday"
/// name no deadline.
pub(super) fn is_due(text: &str, phrase: &DatePhrase) -> bool {
    static DUE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(?:^|[\s(,;:–—])(by|due|before|b4)[\t ]+(?:the[\t ]+|this[\t ]+)?$")
            .expect("a valid pattern")
    });
    let own = &text[phrase.from..phrase.to];
    let start = phrase.from + INNER.find(own).map_or(0, |m| m.end());
    let Some(word) = DUE.captures(&text[..start]).and_then(|c| c.get(1)) else {
        return false;
    };
    let clause = clause(&text[..word.start()]);
    let previous = words(&clause).last().copied().unwrap_or_default();
    phrase.date.is_some()
        && !CLOCK.is_match(&text[start..])
        && !(word.as_str().eq_ignore_ascii_case("by")
            && (previous == "get" || BY_VERBS.contains(&previous)))
}

/// What to cut out of `text` for `phrase`: the phrase, the words that only
/// lead to it, and the brackets, comma or dash that would be left behind.
/// Nothing, when a word before it needs it: "don't pay until friday".
pub(super) fn span(text: &str, phrase: &DatePhrase) -> Range<usize> {
    let (from, mut to) = (phrase.from, phrase.to);
    let own = &text[from..to];
    let mut start = from + INNER.find(own).map_or(0, |m| m.end());
    let at = At {
        clock: phrase.date.is_none() || CLOCK.is_match(&text[start..to]),
        weekday: phrase.day == Some(DayKind::Weekday),
        last: text[to..].trim().is_empty(),
    };
    let mut cut = false;
    while let Some(lead) = lead(&text[..start], &at) {
        start = lead;
        cut = true;
    }
    if waits(&text[..start]) {
        return from..from;
    }
    if text[..start].ends_with('(') && text[to..].starts_with(')') {
        (start, to) = (start - 1, to + 1);
    } else if cut && at.last {
        start = text[..start]
            .trim_end_matches([' ', '\t', ',', ';', '-', '–', '—'])
            .len();
    } else if text[to..].starts_with([',', ';', ':', '.', '!', '?']) {
        // "essay by friday, call mum" and "due tomorrow: essay".
        start = text[..start].trim_end_matches([' ', '\t']).len();
        if start == 0 {
            to = text.len()
                - text[to..]
                    .trim_start_matches([',', ';', ':', '.', '!', '?', ' ', '\t'])
                    .len();
        }
    }
    start..to
}

/// The date or time after a lead word.
struct At {
    /// It starts with a clock time.
    clock: bool,
    weekday: bool,
    /// Nothing follows it.
    last: bool,
}

/// Where the lead word that ends `before` starts, if there is one.
fn lead(before: &str, at: &At) -> Option<usize> {
    let head = before.trim_end_matches([' ', '\t']);
    let (head, colon) = head
        .strip_suffix(':')
        .map_or((head, false), |rest| (rest, true));
    if head.len() == before.len() {
        return None;
    }
    let start = word_start(head);
    let rest = &head[..start];
    if !rest
        .chars()
        .next_back()
        .is_none_or(|c| c.is_whitespace() || "(,;–—".contains(c))
    {
        return None;
    }
    let word = head[start..].to_lowercase();
    let clause = clause(rest);
    let words = words(&clause);
    let previous = words.last().copied().unwrap_or_default();
    let leads = match word.as_str() {
        "by" => !asks(&words) && !BY_VERBS.contains(&previous),
        // A typo for "by".
        "bye" => !matches!(previous, "say" | "saying" | "wave" | "good" | "bye"),
        // "Lights on 5pm": a time never follows "on".
        "on" if !colon => !at.clock && !asks(&words) && !goes_on(&words),
        // "The rent is due friday", "is the rent due friday", "what's due
        // today".
        "due" | "duee" => {
            !matches!(words.first(), Some(&("is" | "are" | "when" | "whens")))
                && !previous.ends_with("'s")
                && !matches!(
                    previous,
                    "is" | "are"
                        | "was"
                        | "were"
                        | "be"
                        | "not"
                        | "isnt"
                        | "isn't"
                        | "whats"
                        | "past"
                )
        }
        "this" if !colon => at.weekday,
        // "Timesheet for friday", but "drinks for friday's party".
        "for" if !colon => at.last && !asks(&words) && !FOR_VERBS.contains(&previous),
        // "Moved the plumber to friday". "Move the plumber to friday" is
        // still to be done, and its day is what to do.
        "to" if !colon => at.last && words.iter().any(|w| MOVED.contains(w)),
        _ => false,
    };
    leads.then_some(start)
}

/// Whether the word that ends `before` says nothing without the date after
/// it: "don't pay the invoice until", "move the plumber to".
fn waits(before: &str) -> bool {
    let head = before.trim_end_matches([' ', '\t']);
    let start = word_start(head);
    let clause = clause(&head[..start]);
    let words = words(&clause);
    let previous = words.last().copied().unwrap_or_default();
    match head[start..].to_lowercase().as_str() {
        // "Fix the till tomorrow".
        "till" => !matches!(previous, "the" | "a" | "my" | "our" | "this" | "that"),
        "until" | "untill" | "til" | "before" | "befor" | "befoer" | "b4" | "after" | "since"
        | "from" | "between" | "through" | "thru" | "than" | "starting" | "starts"
        | "beginning" => true,
        // "Who to talk to tomorrow" and "what to look for tomorrow" are
        // complete.
        "to" | "for" | "of" => !asks(&words),
        "by" => asks(&words) && !BY_VERBS.contains(&previous),
        _ => false,
    }
}

/// The last clause of `text`, in lower case.
fn clause(text: &str) -> String {
    text.trim_end_matches([' ', '\t'])
        .rsplit([',', ';', '(', '.', '\n'])
        .next()
        .unwrap_or(text)
        .to_lowercase()
        .replace('’', "'")
}

fn words(clause: &str) -> Vec<&str> {
    clause
        .split(|c: char| !c.is_alphanumeric() && c != '\'')
        .filter(|w| !w.is_empty())
        .collect()
}

/// "Stand by" is a whole verb.
const BY_VERBS: &[&str] = &[
    "stand", "standing", "drop", "dropping", "stop", "stopping", "swing", "swinging", "pass",
    "passing", "come", "coming", "pop", "popping", "nip", "nipping",
];

/// "Look for" lacks its object without the word.
const FOR_VERBS: &[&str] = &[
    "look",
    "looking",
    "wait",
    "waiting",
    "ask",
    "asking",
    "apply",
    "applying",
    "search",
    "searching",
    "pay",
    "paying",
    "paid",
    "care",
    "caring",
    "head",
    "heading",
    "hope",
    "hoping",
    "hunt",
    "hunting",
    "vote",
    "voting",
    "used",
];

/// Verbs that end in "on" with nothing between: "log on".
const ON_VERBS: &[&str] = &[
    "log", "logged", "logging", "hold", "hang", "carry", "hop", "turn", "switch",
];

/// Verbs that take "on" after their object: "turn the heating on".
const PUT_ON_VERBS: &[&str] = &[
    "turn",
    "turning",
    "switch",
    "switching",
    "put",
    "putting",
    "leave",
    "leaving",
    "keep",
    "keeping",
    "try",
    "trying",
    "flick",
];

/// What is on or off: "lights on".
const SWITCHED: &[&str] = &[
    "light",
    "lights",
    "lamp",
    "lamps",
    "heating",
    "heater",
    "heaters",
    "boiler",
    "immersion",
    "oven",
    "kettle",
    "tv",
    "telly",
    "radio",
    "ac",
    "aircon",
    "dishwasher",
    "wifi",
    "power",
];

const MOVED: &[&str] = &[
    "moved",
    "rescheduled",
    "pushed",
    "shifted",
    "postponed",
    "delayed",
    "changed",
    "rebooked",
    "switched",
];

/// The words name something to be found out or left open, so the last word
/// goes with them: "what to look for", "something to work on".
fn asks(words: &[&str]) -> bool {
    matches!(
        words.first(),
        Some(&("what" | "what's" | "whats" | "who" | "who's" | "whom" | "which" | "whose"))
    ) || words.windows(2).any(|pair| {
        pair[1] == "to"
            && matches!(
                pair[0],
                "what"
                    | "who"
                    | "which"
                    | "something"
                    | "anything"
                    | "nothing"
                    | "things"
                    | "stuff"
                    | "someone"
                    | "somewhere"
            )
    })
}

/// "On" ends what the words say to do: "log", "turn the heating", "lights".
fn goes_on(words: &[&str]) -> bool {
    let Some((last, before)) = words.split_last() else {
        return false;
    };
    if ON_VERBS.contains(last) || SWITCHED.contains(last) {
        return true;
    }
    // "Put the bins out on monday" and "leave for work on monday" are
    // complete.
    before
        .iter()
        .rposition(|w| PUT_ON_VERBS.contains(w))
        .is_some_and(|verb| {
            !words[verb..].iter().any(|w| {
                matches!(
                    *w,
                    "on" | "off" | "out" | "up" | "down" | "in" | "away" | "back" | "for"
                )
            })
        })
}

fn word_start(text: &str) -> usize {
    text.trim_end_matches(|c: char| c.is_alphanumeric() || matches!(c, '\'' | '’'))
        .len()
}
