//! Lines the composer leaves to the AI though they name a day: one that says
//! something existing changed ("rehearsal moved to thu 5pm"), and an event
//! with something else written after it ("dentist fri 3pm. need milk").
use std::ops::Range;
use std::sync::LazyLock;

use regex::Regex;

use super::intent::{is_person, is_thing};
use super::past;
use super::phrases::DatePhrase;
use crate::typo;

type Word = (Range<usize>, String);

/// Words that name nothing by themselves.
#[rustfmt::skip]
const EMPTY: &[&str] = &[
    "a", "an", "the", "teh", "my", "our", "your", "his", "her", "their", "this", "that", "these",
    "those", "i", "im", "ive", "we", "weve", "you", "he", "hes", "she", "shes", "it", "its", "they",
    "theyre", "them", "him", "me", "us", "one", "everything", "all", "plan", "plans", "is", "are",
    "was", "were", "be", "been", "being", "has", "have", "had", "got", "get", "gets", "getting",
    "will", "s", "ve", "ll", "re", "d", "now", "just", "also", "so", "and", "but", "then", "ok",
    "okay", "hey", "hi", "sorry", "fyi", "update", "news", "note", "finally", "already", "to",
    "at", "on", "for", "from", "of", "by", "in", "with", "back", "forward", "up", "out", "again",
    "till", "til", "until", "next", "am", "pm",
];

const ARTICLES: &[&str] = &[
    "the", "teh", "a", "an", "my", "our", "your", "his", "her", "their", "this", "that", "these",
    "those", "any", "every", "some", "no",
];

/// Before "cancelled" they make it describe what follows: "refund for
/// cancelled flight".
const BEFORE_THING: &[&str] = &[
    "for", "of", "about", "from", "with", "re", "after", "before", "in", "at", "on",
];

/// What can follow "rehearsal cancelled", which "Cancelled Show" is not.
#[rustfmt::skip]
const FOLLOWS: &[&str] = &[
    "to", "till", "til", "until", "for", "from", "by", "on", "at", "with", "w", "after", "before",
    "due", "because", "bc", "cos", "cuz", "coz", "cause", "as", "since", "so", "but", "and",
    "again", "too", "already", "now", "this", "next", "indefinitely", "sorry", "instead", "today",
    "tonight", "tonite", "yesterday", "last", "later",
];

/// A clause with one of these doesn't say that the change was made.
#[rustfmt::skip]
const UNSURE: &[&str] = &[
    "if", "unless", "whether", "when", "whenever", "once", "until", "not", "never", "t", "isnt",
    "wasnt", "hasnt", "arent", "werent", "might", "may", "could", "should", "must", "need",
    "needs", "want", "wants", "hope", "hoping", "wish", "ask", "asked",
];

/// Something to do, besides what `past::to_do` knows.
#[rustfmt::skip]
const DOING: &[&str] = &[
    "do", "go", "take", "eat", "use", "try", "watch", "read", "listen", "play", "wear", "claim",
    "refund", "review", "discuss", "replace", "add", "put", "remember", "need", "must",
];

/// Whether `text` starts with something to do. "Call with sam" and "check-in"
/// are events.
fn to_do(text: &str, words: &[Word]) -> bool {
    let word = |i: usize| words.get(i).map_or("", |(_, w)| w.as_str());
    let noun = matches!((word(0), word(1)), ("call", "with" | "w") | ("check", "in"));
    // "Rescheduled" is no typo of "reschedule".
    let first = words.iter().find(|(_, w)| !EMPTY.contains(&w.as_str()));
    let done = first.is_some_and(|(_, w)| past::arranges(w));
    !noun && !done && (past::to_do(text) || DOING.contains(&word(0)))
}

#[derive(Clone, Copy, PartialEq)]
enum Change {
    Cancelled,
    /// Postponed or rescheduled, which also describe a new event: "postponed
    /// exam thu 9am".
    Later,
    Moved,
    Pushed,
    Now,
    Instead,
}

struct Line<'a> {
    text: &'a str,
    words: Vec<Word>,
    found: &'a [DatePhrase],
}

impl Line<'_> {
    fn word(&self, i: usize) -> &str {
        self.words.get(i).map_or("", |(_, word)| word)
    }

    /// The text between word `i` and the next.
    fn gap(&self, i: usize) -> &str {
        match self.words.get(i + 1) {
            Some((next, _)) => &self.text[self.words[i].0.end..next.start],
            None => "",
        }
    }

    /// Whether a clause ends after word `i`.
    fn ends(&self, i: usize) -> bool {
        i + 1 >= self.words.len() || {
            // "1:1" and "5.30" are one word.
            let gap = self.gap(i);
            !matches!(gap, ":" | ".")
                && gap.contains([',', ';', '.', '!', '?', ':', '(', ')', '–', '—', '\n'])
                && !self.dated(i + 1, i)
                || gap.contains(" - ")
        }
    }

    /// Whether words `a` and `b` are in one date or time.
    fn dated(&self, a: usize, b: usize) -> bool {
        self.found.iter().any(|f| {
            [a, b]
                .iter()
                .all(|i| (f.from..f.to).contains(&self.words[*i].0.start))
        })
    }

    fn in_date(&self, i: usize) -> bool {
        i < self.words.len() && self.dated(i, i)
    }

    /// Whether a day, a time or a length of time starts at word `i`. An hour
    /// alone counts only where nothing that it could count follows: "moved to
    /// 5", not "moved to 5 rooms".
    fn when(&self, i: usize) -> bool {
        let word = self.word(i);
        if matches!(word, "the" | "this" | "next" | "about" | "around") {
            return self.in_date(i) || self.in_date(i + 1);
        }
        let hour = word.len() <= 2 && word.parse::<u8>().is_ok_and(|hour| hour <= 24);
        let length = matches!(word, "a" | "an" | "one" | "two" | "three") || hour;
        let units = ["week", "day", "hour", "hr", "min", "minute", "month"];
        let unit = self.word(i + 1).trim_end_matches('s');
        self.in_date(i)
            || matches!(word, "tonight" | "tonite" | "later" | "earlier" | "noon")
            // Alone they are also words, which `found` leaves out.
            || matches!(word, "mon" | "wed" | "sat" | "sun")
            || length && units.contains(&unit)
            || matches!(self.word(i + 1), "later" | "earlier")
            || hour && (self.ends(i) || self.in_date(i + 1) || FOLLOWS.contains(&self.word(i + 1)))
    }

    fn names(&self, at: Range<usize>) -> bool {
        at.into_iter().any(|i| self.content(i))
    }

    fn content(&self, i: usize) -> bool {
        let word = self.word(i);
        !EMPTY.contains(&word) && !self.in_date(i) && word.chars().any(char::is_alphabetic)
    }

    /// The change that word `i` tells of, and its last word.
    fn change(&self, i: usize) -> Option<(Change, usize)> {
        let like = |known: &str| {
            let word = self.word(i);
            word.ends_with('d')
                && word.starts_with(&known[..1])
                && typo::distance(word, known, 2) <= 2
        };
        let next = if self.ends(i) { "" } else { self.word(i + 1) };
        Some(match self.word(i) {
            "cxl" | "cxld" | "cxled" | "cncld" | "cnx" => (Change::Cancelled, i),
            "resched" | "reschd" => (Change::Later, i),
            "moved" | "movd" | "moevd" | "mvoed" => (Change::Moved, i),
            "called" if next == "off" => (Change::Cancelled, i + 1),
            "brought" if matches!(next, "forward" | "forwards" | "foward" | "fwd") => {
                (Change::Cancelled, i + 1)
            }
            "called" | "brought" if self.parted(i).is_some() => (Change::Cancelled, i),
            "pushed" if next == "back" => (Change::Moved, i + 1),
            "pushed" => (Change::Pushed, i),
            "now" if matches!(next, "at" | "on") => (Change::Now, i + 1),
            "instead" => (Change::Instead, i),
            _ if like("cancelled") => (Change::Cancelled, i),
            _ if like("postponed") || like("rescheduled") => (Change::Later, i),
            _ => return None,
        })
    }

    /// The "off" of "called the game off", the "forward" of "brought it
    /// forward".
    fn parted(&self, i: usize) -> Option<usize> {
        let end = if self.word(i) == "called" {
            "off"
        } else {
            "forward"
        };
        let last = self.clause_end(i);
        (i + 2..=last.min(i + 5)).find(|k| self.word(*k) == end)
    }

    fn clause_start(&self, i: usize) -> usize {
        (0..i).rev().find(|k| self.ends(*k)).map_or(0, |k| k + 1)
    }

    fn clause_end(&self, i: usize) -> usize {
        (i..self.words.len())
            .find(|k| self.ends(*k))
            .unwrap_or(self.words.len() - 1)
    }

    /// Whether the change at words `i` to `last` was made to something that
    /// the line names.
    fn changed(&self, i: usize, last: usize, change: Change) -> bool {
        let start = self.clause_start(i);
        let end = self.clause_end(last);
        let before = if i > start { self.word(i - 1) } else { "" };
        let unsure = (start..i).any(|k| {
            !self.in_date(k)
                && (UNSURE.contains(&self.word(k))
                    || self.word(k) == "be"
                        && !(k > start && matches!(self.word(k - 1), "will" | "ll")))
        });
        if unsure {
            return false;
        }
        let dated = i > 0 && self.in_date(i - 1);
        let next = last + 1;
        let over = self.ends(last);
        let follows = over || self.when(next) || FOLLOWS.contains(&self.word(next));
        // "The cancelled show", "refund for cancelled flight". In "lunch with
        // moved to fri" a member's "@name" was taken out.
        let describes = ARTICLES.contains(&before) || BEFORE_THING.contains(&before) && !follows;
        if describes && !dated && !matches!(change, Change::Now | Change::Instead) {
            return false;
        }
        let subject = self.names(start..i);
        // "Cancelled: rehearsal thu", "moved to thu 5pm - rehearsal".
        let label = |at: usize| {
            i == 0 && {
                let gap = self.gap(at);
                (gap.contains(':') || gap.contains(" - ")) && self.names(at + 1..self.words.len())
            }
        };
        let has_when = !self.found.is_empty();
        match change {
            Change::Cancelled | Change::Later => {
                if label(last) {
                    return has_when;
                }
                let object = !over && self.names(next..end + 1);
                let article = ARTICLES.contains(&self.word(next)) && !self.in_date(next);
                if let Some(off) = self
                    .parted(i)
                    .filter(|_| last == i && matches!(self.word(i), "called" | "brought"))
                {
                    return self.names(next..off);
                }
                // Someone did it: "sam cancelled lunch fri".
                let helped = matches!(
                    before,
                    "is" | "are"
                        | "was"
                        | "were"
                        | "been"
                        | "being"
                        | "got"
                        | "gets"
                        | "getting"
                        | "s"
                        | "now"
                );
                let who: Vec<&str> = (start..i)
                    .filter(|k| self.content(*k))
                    .map(|k| self.word(k))
                    .collect();
                let person = !helped && !dated && matches!(who.as_slice(), [who] if is_person(who));
                if subject && !person {
                    return follows && !article;
                }
                let day = (start..=end).any(|k| self.in_date(k));
                if person && follows && !article && day {
                    return true;
                }
                // "Its cancelled" or "cancelled" after what it is.
                if !person && follows && !article && self.names(0..start) {
                    return true;
                }
                let to = (next..end).any(|k| {
                    matches!(self.word(k), "to" | "till" | "til" | "until" | "for")
                        && self.when(k + 1)
                });
                object && day && (change == Change::Cancelled || article || to)
            }
            Change::Moved | Change::Pushed => {
                let to = (next..end).find(|k| {
                    !self.in_date(*k)
                        && self.when(k + 1)
                        && match self.word(*k) {
                            "to" | "till" | "til" | "until" | "from" => true,
                            // "Moved by an hour", not "moved by friday".
                            "by" => !self.in_date(k + 1),
                            _ => false,
                        }
                });
                // "Moved to thu 5pm: choir rehearsal".
                if to.is_some() && label(end) {
                    return true;
                }
                let it = |k: usize| matches!(self.word(k), "it" | "them" | "this" | "that");
                let known = |object: Range<usize>| {
                    if object.clone().any(it) {
                        self.names(object) || self.names(0..start)
                    } else {
                        self.names(object) || self.names(0..i)
                    }
                };
                if let Some(to) = to {
                    return known(next..to);
                }
                if change == Change::Pushed {
                    return false;
                }
                if !over && self.when(next) {
                    return self.names(0..i);
                }
                // "Choir moved to room 4", but not "sam moved to leeds".
                let on = [
                    "to", "from", "forward", "back", "again", "online", "because", "so", "and",
                ];
                (start..i).any(|k| is_thing(self.word(k)))
                    && (over || on.contains(&self.word(next)))
            }
            Change::Now => {
                let place = has_when && (start..i).any(|k| is_thing(self.word(k)));
                subject && !over && (self.when(next) || place && self.word(last) == "at")
            }
            Change::Instead => {
                let mut of = next + 1;
                while matches!(self.word(of), "the" | "usual" | "on" | "at") && !self.in_date(of) {
                    of += 1;
                }
                let than = !over && self.word(next) == "of" && self.when(of);
                let hour = i > start + 1 && self.word(i - 2) == "at" && self.when(i - 1);
                subject && (than || over && (dated || hour))
            }
        }
    }
}

/// The words of `text` outside quotes, code, brackets and addresses.
fn own_words(text: &str) -> Vec<Word> {
    let literal = past::literal(text);
    let mut words = past::words(text);
    words.retain(|(at, _)| !literal.iter().any(|l| l.contains(&at.start)));
    words
}

/// Whether the line says that something existing was moved, cancelled or the
/// like, and names it: "choir rehearsal moved to thu 7 jan 5pm". A line that
/// asks for the change ("cancel gym friday") does not. `found` is the line's
/// dates and times.
pub(super) fn says_changed(text: &str, found: &[DatePhrase]) -> bool {
    let line = Line {
        text,
        words: own_words(text),
        found,
    };
    !to_do(text, &line.words)
        && (0..line.words.len()).any(|i| {
            line.change(i)
                .is_some_and(|(change, last)| line.changed(i, last, change))
        })
}

/// What somebody owes or promised: "nora owes me the forms", "piet said hed
/// bring the keys". Where each starts.
fn promises(text: &str) -> Vec<usize> {
    static OWES: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)([\p{L}'’]+)\s+(?:still\s+|also\s+)?(?:owes?|owed|promised|promises)\b")
            .expect("a valid pattern")
    });
    static SAID: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)[\p{L}'’]+\s+(?:said|says)\s+(?:that\s+)?(?:(?:he|she|they|i)['’]?(?:ll|d)|we['’](?:ll|d)|(?:he|she|they|i|we)\s+(?:will|would))\s+(\p{L}+)",
        )
        .expect("a valid pattern")
    });
    // "Sam said he'll be late" is about the event.
    const THERE: &[&str] = &[
        "be", "come", "join", "arrive", "meet", "drive", "make", "try", "host",
    ];
    let literal = past::literal(text);
    let owes = OWES
        .captures_iter(text)
        .filter(|c| !c[1].eq_ignore_ascii_case("as"));
    let said = SAID
        .captures_iter(text)
        .filter(|c| !THERE.contains(&c[1].to_lowercase().as_str()));
    owes.chain(said)
        .filter_map(|c| c.get(0))
        .map(|m| m.start())
        .filter(|at| !literal.iter().any(|l| l.contains(at)))
        .collect()
}

/// Whether the sentence `said`, after the event `event`, is about something
/// else: "need milk", "call mum", "the car needs a wash". Only one that
/// clearly is counts, so an address, a name or "bring the forms" does not.
fn elsewhere(event: &[Word], said: &str) -> bool {
    /// First words, or words anywhere, that point back to the event.
    #[rustfmt::skip]
    const BACK: &[&str] = &[
        "it", "its", "this", "that", "there", "theres", "here", "them", "they", "theyre", "he",
        "hes", "she", "shes", "we", "if", "late", "early", "before", "after", "then", "everyone",
        "everybody", "someone", "nobody", "anyone", "address", "room", "floor", "zoom", "link",
        "ticket", "tickets", "door", "doors", "parking", "venue", "entrance", "entry", "gate",
        "hall", "dress", "code", "menu", "table", "seat", "seats", "agenda", "invite", "food",
        "theme", "cost", "costs", "price", "deposit", "gift", "present", "presents", "outside",
        "reception", "bring", "arrive", "leave", "park", "wear", "first", "slides",
    ];
    /// Something to do that is as often for the event.
    const FOR_IT: &[&str] = &[
        "ask", "check", "confirm", "pack", "prepare", "print", "ring", "show", "see", "tell",
    ];
    #[rustfmt::skip]
    const SAYS: &[&str] = &[
        "is", "are", "was", "were", "has", "have", "had", "will", "wont", "needs", "need", "wants",
        "isnt", "cant", "says", "said",
    ];
    let all = own_words(said);
    let words: Vec<&str> = all
        .iter()
        .map(|(_, word)| word.as_str())
        .skip_while(|word| matches!(*word, "also" | "and" | "btw" | "oh" | "i" | "ps"))
        .collect();
    let word = |i: usize| words.get(i).copied().unwrap_or("");
    let same = |word: &&str| {
        word.len() > 2 && !EMPTY.contains(word) && event.iter().any(|(_, known)| known == *word)
    };
    let number = word(0).starts_with(|c: char| c.is_ascii_digit());
    if words.len() < 2 || number || words.iter().any(|w| BACK.contains(w)) || words.iter().any(same)
    {
        return false;
    }
    let first = word(0);
    let wants = matches!(first, "need" | "gotta" | "must" | "should") && word(1) != "be";
    let doing = past::to_do(said) && !FOR_IT.contains(&first);
    let subject = usize::from(ARTICLES.contains(&first)) + 1;
    let tells = !BEFORE_THING.contains(&first)
        && (subject..subject + 2)
            .any(|i| SAYS.contains(&word(i)) || i == subject && past::tells(word(i)));
    wants || doing || tells || past::tells(first)
}

/// Where a sentence of `text` ends and another follows: the marks between them
/// and the space after.
fn ends(text: &str) -> Vec<Range<usize>> {
    static END: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"[.!?]+\s+").expect("a valid pattern"));
    const SHORT: &[&str] = &[
        "dr", "mr", "mrs", "ms", "st", "prof", "no", "vs", "w", "approx", "apt", "rm", "tel",
        "incl", "ave", "rd", "ext", "mt",
    ];
    let literal = past::literal(text);
    END.find_iter(text)
        .map(|m| m.range())
        .filter(|at| !literal.iter().any(|l| l.contains(&at.start)))
        .filter(|at| {
            let last = text[..at.start]
                .rsplit(|c: char| !c.is_alphanumeric())
                .next();
            !last.is_some_and(|word| SHORT.contains(&word.to_lowercase().as_str()))
        })
        .collect()
}

/// The sentences of `text`, each with a word of its own. `found` is the line's
/// dates and times. The dots of "5 p.m. at the gym", "J. Smith" and "tues. 3pm"
/// end none, and neither does the priority in "call mum !! friday".
pub(super) fn sentences(text: &str, found: &[DatePhrase]) -> Vec<Range<usize>> {
    let worded = |at: &Range<usize>| text[at.clone()].contains(char::is_alphabetic);
    let mut out = Vec::new();
    let mut from = 0;
    for end in ends(text) {
        let before = &text[from..end.start];
        let mut last = before.chars().rev();
        let one = last.next().filter(|c| c.is_alphabetic() && *c != 'I');
        let initial = one.is_some() && last.next().is_none_or(|c| !c.is_alphanumeric());
        let half = [".m", ".M"].iter().any(|m| before.ends_with(m));
        let new = text[end.end..].starts_with(char::is_uppercase);
        // "Tues" is short for the day, and "tuesday" ends the sentence.
        let day = before
            .rsplit(|c: char| !c.is_alphanumeric())
            .next()
            .unwrap_or_default();
        let short = day.len() <= 5 && !day.ends_with("day");
        let dated = found.iter().any(|p| {
            p.from < end.start && end.end < p.to
                || p.from == end.end
                    && (half
                        || short
                            && (past::day_before(&day.to_lowercase())
                                || found.iter().any(|d| d.to == end.start)))
        });
        let mark = before.ends_with(char::is_whitespace);
        let open = before.matches('(').count() > before.matches(')').count();
        let (own, rest) = (from..end.end, end.end..text.len());
        if initial && !(half && new) || dated || open || mark || !worded(&own) || !worded(&rest) {
            continue;
        }
        out.push(from..end.start + text[end.clone()].trim_end().len());
        from = end.end;
    }
    out.push(from..text.len());
    out
}

/// Whether the line gives an event and then goes on about something else, or
/// with what somebody owes or promised. `is_event` is whether words before
/// that read as an event, and `is_dated` whether a sentence reads as another
/// event or task on a day of its own.
pub(super) fn event_and_more(
    text: &str,
    is_event: impl Fn(&str) -> bool,
    is_dated: impl Fn(&str) -> bool,
) -> bool {
    let clean = |head: &str| {
        let head = head.trim_end_matches(|c: char| !c.is_alphanumeric());
        ["and", "but", "also"]
            .iter()
            .find_map(|word| head.strip_suffix(word).filter(|h| h.ends_with(' ')))
            .unwrap_or(head)
            .trim_end()
            .to_string()
    };
    if promises(text)
        .iter()
        .any(|at| is_event(&clean(&text[..*at])))
    {
        return true;
    }
    let ends = ends(text);
    let Some(first) = ends.iter().position(|at| is_event(&text[..at.start])) else {
        return false;
    };
    let event = own_words(&text[..ends[first].start]);
    (first..ends.len()).any(|i| {
        let to = ends.get(i + 1).map_or(text.len(), |next| next.start);
        let said = &text[ends[i].end..to];
        elsewhere(&event, said) || is_dated(said)
    })
}
