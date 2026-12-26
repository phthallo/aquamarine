//! The days and the state of tasks that a question to Ask is about: "What is
//! on Friday?", "What is overdue?". The days are read by `phrases`, `search`
//! and `intent`; this only decides which of them a question means, since
//! most questions with a word like "may" or "sun" are about no day.
use std::ops::Range;

use chrono::{Datelike, Days, Months, NaiveDate, Weekday};

use super::intent::{FILLER, Word, record_of, week_of, words};
use super::past;
use super::phrases::{DateOrder, DatePhrase, DayKind, day_name, phrases, weekday_from};
use super::search::{ALSO_WORDS, day_patterns};
use crate::typo;

#[derive(Debug, Default, PartialEq)]
pub struct Asked {
    /// Each run of days, by its first and last.
    pub days: Vec<(NaiveDate, NaiveDate)>,
    pub overdue: bool,
    /// Every open task, whatever its day.
    pub open: bool,
    /// Tasks finished on the days too: the question looks back, or says
    /// "finished".
    pub finished: bool,
    /// Whether events and tasks on the days count: not when the question
    /// names only the other kind.
    pub events: bool,
    pub tasks: bool,
    /// The question's other words that say what it is about.
    pub about: String,
}

/// Words that ask about a day in general, besides `FILLER`.
const GENERAL: &[&str] = &[
    "agenda",
    "busy",
    "calendar",
    "coming",
    "completed",
    "day",
    "doing",
    "done",
    "finish",
    "finished",
    "free",
    "happening",
    "happened",
    "like",
    "look",
    "looks",
    "need",
    "plan",
    "planned",
    "plans",
    "schedule",
    "scheduled",
    "upcoming",
];
const OPEN: &[&str] = &[
    "open",
    "outstanding",
    "pending",
    "remaining",
    "undone",
    "unfinished",
];
const TASKS: &[&str] = &["task", "tasks", "todo", "todos", "to-do", "to-dos"];
/// Words that only look back.
const TOLD: &[&str] = &[
    "ate", "came", "did", "drank", "drove", "flew", "gave", "had", "happened", "ran", "saw",
    "spoke", "took", "was", "went", "were", "wrote",
];
/// Words that look back besides those `past::tells` knows, but not in "be
/// done".
const DONE: &[&str] = &[
    "arrived",
    "been",
    "broke",
    "brought",
    "completed",
    "done",
    "eaten",
    "finished",
    "given",
    "gone",
    "held",
    "joined",
    "lost",
    "rang",
    "seen",
    "spoken",
    "taken",
    "written",
];
/// Words that look back after "I" or "who".
const MAYBE: &[&str] = &["chose", "cut", "led", "left", "put", "read"];
const AHEAD: &[&str] = &[
    "am", "are", "can", "could", "does", "gets", "im", "is", "must", "needs", "shall", "should",
    "wants", "whats", "whens", "will", "would",
];
/// Besides `past::arranges`, what was said or done then about a day that can
/// still be ahead: "What was planned for Friday?"
const PLANS: &[&str] = &[
    "agree",
    "arrange",
    "book",
    "cancel",
    "canceled",
    "cancelled",
    "coming",
    "confirm",
    "decide",
    "decided",
    "due",
    "expected",
    "going",
    "invite",
    "meant",
    "move",
    "plan",
    "planning",
    "plans",
    "postpone",
    "promise",
    "promised",
    "reschedule",
    "schedule",
    "supposed",
];
const PERSONS: &[&str] = &["he", "i", "she", "they", "we", "who", "you"];
const ASKS: &[&str] = &[
    "has", "have", "how", "what", "when", "where", "which", "who", "whom", "whose",
];
/// Words that go on after "this morning", besides `FILLER` and `GENERAL`.
const JOINS: &[&str] = &[
    "after", "at", "because", "before", "but", "did", "if", "since", "to", "until", "was", "we",
    "when", "while",
];
/// Words before a date that could also be something else.
const LEADS: &[&str] = &["after", "before", "by", "due", "for", "from", "on", "since"];

/// What `text` asks about besides its words, or none when it names no day
/// and no state. `today` is in the workspace's zone and `first` is the day
/// its weeks start on.
pub fn asked(
    text: &str,
    today: NaiveDate,
    order: Option<DateOrder>,
    first: Weekday,
) -> Option<Asked> {
    // A quoted day is a name.
    let quoted = past::quoted(text);
    let plain = without(text, &quoted);
    let words = words(&plain);
    let word = |i: usize| words.get(i).map_or("", |w| w.lower.as_str());
    let before = |i: usize| i.checked_sub(1).map_or("", word);
    let mut out = Asked::default();
    let mut used = vec![false; words.len()];
    let general = |w: &str| FILLER.contains(&w) || GENERAL.contains(&w) || record_of(w).is_some();
    // Where each date is among the words, and how often it comes when the
    // question leaves open which one it means.
    let mut dates: Vec<(Range<usize>, NaiveDate, Option<Every>)> = Vec::new();

    for (i, w) in words.iter().enumerate() {
        let (w, next) = (w.lower.as_str(), word(i + 1));
        let shift = match w {
            "last" => -1,
            "next" | "nxt" => 1,
            _ => 0,
        };
        let one = |day: NaiveDate| Some((day, day));
        let mut length = 2;
        let days = match next {
            "week" | "wk" if shift != 0 || w == "this" => Some(week_of(today, shift, first)),
            "weekend" if shift != 0 || matches!(w, "this" | "the") => {
                let (monday, sunday) = week_of(today, shift, Weekday::Mon);
                Some((monday + Days::new(5), sunday))
            }
            "month" if w == "this" => {
                let month = today - Days::new(today.day0().into());
                Some((month, month + Months::new(1) - Days::new(1)))
            }
            "night" if w == "last" => one(today - Days::new(1)),
            // Not "this morning routine".
            _ if w == "this" && past::part_of_day(next).is_some() => {
                let end = words[i + 1].end;
                let more = word(i + 2);
                (owns(&text[end..])
                    || ends(&plain[end..])
                    || general(more)
                    || JOINS.contains(&more))
                .then_some((today, today))
            }
            _ if w == "last"
                && (!ALSO_WORDS.contains(&next) || ends(&plain[words[i + 1].end..])) =>
            {
                day_name(next)
                    .and_then(|name| weekday_from(today, name, true))
                    .and_then(|day| one(day - Days::new(7)))
            }
            _ => {
                length = 1;
                match w {
                    "tonight" => one(today),
                    _ if past::day_before(w) => one(today - Days::new(1)),
                    _ => None,
                }
            }
        };
        let third = word(i + 2);
        let beside = match w {
            "day" if past::near(next, "after") && is_tomorrow(third) => Some(today + Days::new(2)),
            "day" if (past::near(next, "before") || next == "b4") && past::day_before(third) => {
                Some(today - Days::new(2))
            }
            _ => None,
        };
        if w == "overdue" {
            out.overdue = true;
            used[i] = true;
        } else if let Some(date) = beside {
            let from = i - usize::from(before(i) == "the");
            dates.push((from..i + 3, date, None));
            used[i..i + 3].fill(true);
        } else if let Some(days) = days.filter(|_| !used[i]) {
            out.days.push(days);
            used[i..i + length].fill(true);
            out.finished |= days.1 < today || look(&words, text, i..i + length) != Look::Ahead;
        }
    }

    let near = |month, day| {
        // A leap day can be some years off.
        (0..=8)
            .filter_map(|n| NaiveDate::from_ymd_opt(today.year() + n, month, day))
            .find(|date| *date >= today)
    };
    for (i, w) in words.iter().enumerate() {
        if !w.lower.contains(['/', '-']) {
            continue;
        }
        for read in day_patterns(&w.lower, order) {
            let (Some(month), Some(day)) = (read.month, read.day) else {
                continue;
            };
            let date = match read.year {
                Some(year) => NaiveDate::from_ymd_opt(year, month, day),
                // "3/4" is as likely an amount.
                None if matches!(before(i), "on" | "due") => near(month, day),
                None => None,
            };
            let every = read.year.is_none().then_some(Every::Year);
            dates.extend(date.map(|date| (i..i + 1, date, every)));
            used[i] |= date.is_some();
        }
    }
    for phrase in phrases(&plain, today, order) {
        let Some(date) = phrase.date else { continue };
        let inside: Vec<usize> = (0..words.len())
            .filter(|&i| words[i].start < phrase.to && words[i].end > phrase.from)
            .collect();
        let (Some(&at), Some(&last)) = (inside.first(), inside.last()) else {
            continue;
        };
        // "How much can I learn in 2 days?" is about no day.
        let in_days = || {
            plain[phrase.from..phrase.to]
                .to_lowercase()
                .ends_with("days")
                && (0..words.len()).filter(|i| !inside.contains(i)).all(|i| {
                    used[i]
                        || general(word(i))
                        || matches!(word(i), "am" | "be" | "time" | "we" | "will")
                })
        };
        if inside.iter().any(|i| used[*i])
            || !means_a_day(&phrase, &plain, before(at)) && !in_days()
        {
            continue;
        }
        for i in &inside {
            used[*i] = true;
        }
        let every = match phrase.day {
            Some(DayKind::Weekday) if !matches!(word(at), "next" | "nxt") => Some(Every::Week),
            Some(DayKind::MonthDay) if !has_year(&plain[phrase.from..phrase.to]) => {
                Some(Every::Year)
            }
            _ => None,
        };
        let today_too = every == Some(Every::Week) && date == today + Days::new(7);
        dates.push((at..last + 1, if today_too { today } else { date }, every));
    }
    for (at, date, every) in dates {
        let look = look(&words, text, at.clone());
        out.finished |= date < today || look != Look::Ahead;
        let last = match every {
            Some(Every::Week) if date > today => Some(date - Days::new(7)),
            Some(Every::Year) => date.with_year(date.year() - 1),
            _ => None,
        }
        .filter(|_| look != Look::Ahead);
        let up_to = [word(at.start), before(at.start)]
            .iter()
            .any(|w| matches!(*w, "by" | "before"));
        // A date without a year can be the next one also in "What was on 3
        // March?".
        if last.is_none() || look == Look::Both || every == Some(Every::Year) {
            out.days
                .push((if up_to { date.min(today) } else { date }, date));
        }
        out.days.extend(last.map(|day| (day, day)));
    }
    out.finished |= words.iter().any(|w| {
        let w = w.lower.as_str();
        w == "done" || past::near(w, "finished") || past::near(w, "completed")
    });

    for (i, w) in words.iter().enumerate() {
        if !OPEN.contains(&w.lower.as_str()) {
            continue;
        }
        let joins = |w: &str| FILLER.contains(&w) || w == "still";
        // "open tasks", "open work tasks", but not "open a task".
        let ahead =
            TASKS.contains(&word(i + 1)) || TASKS.contains(&word(i + 2)) && !joins(word(i + 1));
        // "tasks that are still open".
        let behind = (0..i)
            .rev()
            .find(|k| !joins(word(*k)))
            .is_some_and(|k| TASKS.contains(&word(k)));
        if ahead || behind {
            out.open = true;
            used[i] = true;
        }
    }
    if out.days.is_empty() && !out.overdue && !out.open {
        return None;
    }
    // "Open tasks due on Friday" are not all the open ones.
    out.open &= out.days.is_empty() && !out.overdue;

    let named = |record| words.iter().any(|w| record_of(&w.lower) == Some(record));
    let due = words.iter().any(|w| w.lower == "due") || out.overdue || named("Task");
    let event = named("CalendarEvent");
    (out.events, out.tasks) = (event || !due, due || !event);
    let about = words
        .iter()
        .zip(&used)
        .filter(|(w, used)| {
            let w = w.lower.as_str();
            !**used && !general(w)
        })
        .map(|(w, _)| w.lower.as_str())
        .chain(quoted.into_iter().map(|range| &text[range]));
    out.about = about.collect::<Vec<_>>().join(" ");
    Some(out)
}

/// How often a date comes that is named without its week or its year.
#[derive(Clone, Copy, PartialEq)]
enum Every {
    Week,
    Year,
}

/// Which way a question looks from today.
#[derive(Clone, Copy, PartialEq)]
enum Look {
    Back,
    Ahead,
    /// It can be either: "What was planned for Friday?"
    Both,
}

/// Which way the question looks for the day at `day` among its `words`. The
/// nearest word before the day that says so decides, else the first after
/// it: "What did I do on Monday and what do I have on Friday?"
fn look(words: &[Word], text: &str, day: Range<usize>) -> Look {
    let word = |i: usize| words.get(i).map_or("", |w| w.lower.as_str());
    // "Mr. Lee" is one sentence.
    let breaks = |i: &usize| {
        let gap = &text[words[*i].end..words[i + 1].start];
        gap.contains(['?', '!', ';', '\n']) || gap.contains('.') && word(*i).chars().count() > 3
    };
    let start = (0..day.start).rev().find(breaks).map_or(0, |i| i + 1);
    let end = (day.end - 1..words.len() - 1)
        .find(breaks)
        .map_or(words.len(), |i| i + 1);
    let says = |i: usize| says(words, text, start, day.start, i);
    let Some(look) = (start..day.start)
        .rev()
        .find_map(says)
        .or_else(|| (day.end..end).find_map(says))
    else {
        // "What did I do on Monday? And on Friday?"
        let before = |i| self::says(words, text, 0, day.start, i);
        return match (0..start).rev().find_map(before) {
            Some(Look::Back | Look::Both) => Look::Both,
            _ => Look::Ahead,
        };
    };
    let lead = (start..day.start)
        .rev()
        .map(word)
        .find(|w| !matches!(*w, "the" | "this"));
    let leads = [word(day.start), lead.unwrap_or("")];
    let deadline = leads
        .iter()
        .any(|w| matches!(*w, "b4" | "before" | "by" | "till" | "until"));
    // "What did we decide about the party on Friday?", not "What did we talk
    // about on Friday?".
    let about = (start..day.start).any(|i| word(i) == "about" && word(i + 1) != "on");
    let plan = (start..end).any(|i| planned(word(i)));
    match look {
        Look::Back if deadline || leads.contains(&"for") || about || plan => Look::Both,
        // "Are we done by Friday?"
        Look::Both if deadline => Look::Ahead,
        look => look,
    }
}

/// Which way the word at `i` looks, in the sentence from `start` about the
/// day at `day`.
fn says(words: &[Word], text: &str, start: usize, day: usize, i: usize) -> Option<Look> {
    let word = |i: usize| words.get(i).map_or("", |w| w.lower.as_str());
    let before = |i: usize| if i > start { word(i - 1) } else { "" };
    let sure = |i: usize| {
        let w = word(i);
        let bare = ["n't", "n’t", "nt"]
            .iter()
            .find_map(|not| w.strip_suffix(not))
            .unwrap_or(w);
        let is = |list: &[&str]| list.contains(&w) || list.contains(&bare);
        // A person: "Who met Will on Friday?"
        let name = w == "will"
            && (i > start && text[words[i].start..].starts_with("Will")
                || i + 1 == day
                || TOLD.contains(&before(i)));
        if is(TOLD) || past::near(w, "happened") {
            Some(Look::Back)
        } else if is(AHEAD) && !name
            || bare == "do" && PERSONS.contains(&word(i + 1))
            || ["'ll", "’ll", "'re", "’re", "'m", "’m"]
                .iter()
                .any(|end| w.ends_with(end))
            || (ASKS.contains(&w) || matches!(w, "it" | "that" | "there"))
                && owns(&text[words[i].end..])
        {
            Some(Look::Ahead)
        } else {
            None
        }
    };
    if let Some(look) = sure(i) {
        return Some(look);
    }
    let w = word(i);
    // "What have I planned for Friday?" looks ahead, "Who cancelled on
    // Friday?" need not.
    if planned(w) {
        return (before(i) == "who" && w.ends_with("ed")).then_some(Look::Both);
    }
    let known = DONE.contains(&w) || past::tells(w);
    // "guided" and "left" can also say which one.
    let maybe = MAYBE.contains(&w) || w.len() > 4 && w.ends_with("ed") && !w.ends_with("eed");
    if !known && !maybe {
        return None;
    }
    // "I met", "have you seen", but not "are we done".
    if PERSONS.contains(&before(i)) && (i < start + 2 || sure(i - 2) != Some(Look::Ahead)) {
        return Some(Look::Back);
    }
    let asked = (start..i).any(|i| ASKS.contains(&word(i)));
    // "Things to get done on Friday", "What had to be done on Friday?"
    let to_do = before(i) == "be" || before(i) == "get" && before(i - 1) == "to";
    match (start..i).rev().find_map(sure) {
        Some(Look::Back) if to_do => Some(Look::Both),
        Some(Look::Back) => Some(Look::Back),
        _ if to_do => Some(Look::Ahead),
        Some(_) => known.then_some(Look::Both),
        None if !known => asked.then_some(Look::Both),
        None if asked || DONE.contains(&w) => Some(Look::Back),
        // "Found objects class on Friday".
        None => Some(Look::Both),
    }
}

/// Whether `word` says that something was arranged, which can still be ahead.
fn planned(word: &str) -> bool {
    PLANS.contains(&word) || past::arranges(word)
}

fn is_tomorrow(word: &str) -> bool {
    matches!(word, "tomorrow" | "tmr" | "tmrw") || typo::day(word) == Some("tomorrow")
}

/// Whether `rest` starts with a "'s" that ends a word.
fn owns(rest: &str) -> bool {
    rest.strip_prefix(['\'', '’'])
        .and_then(|rest| rest.strip_prefix('s'))
        .is_some_and(|after| !after.starts_with(char::is_alphanumeric))
}

/// `text` with its `quoted` parts and each possessive "'s" as spaces, so
/// that "Friday's" is a Friday and places stay the same.
fn without(text: &str, quoted: &[Range<usize>]) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        let at = text.len() - rest.len();
        let owner = ["'s", "’s"]
            .into_iter()
            .find(|s| rest.starts_with(s) && owns(rest));
        let length = match (quoted.iter().find(|q| q.start == at), owner) {
            (Some(range), _) => range.len(),
            (None, Some(owner)) => owner.len(),
            _ => {
                out.push(c);
                rest = &rest[c.len_utf8()..];
                continue;
            }
        };
        out.push_str(&" ".repeat(length));
        rest = &rest[length..];
    }
    out
}

/// Whether a date `phrases` reads is one in a question, where "in a week",
/// "by 5 people", "the sun." and "how may 3rd graders" are not. `before` is
/// the word before it.
fn means_a_day(phrase: &DatePhrase, text: &str, before: &str) -> bool {
    let said = text[phrase.from..phrase.to].to_lowercase();
    let ends = ends(&text[phrase.to..]);
    let has = |names: &[&str]| {
        said.split(|c: char| !c.is_alphanumeric())
            .any(|w| names.contains(&w))
    };
    match phrase.day {
        Some(DayKind::Today) => true,
        Some(DayKind::Relative) => phrase.typo || has(&["tomorrow", "tmr", "tmrw"]),
        Some(DayKind::Weekday) if has(&ALSO_WORDS) => {
            ends && !ALSO_WORDS.iter().any(|w| said.starts_with(w))
        }
        Some(DayKind::Weekday) => true,
        Some(DayKind::Iso) => said.matches('/').count() != 1,
        Some(DayKind::MonthDay) if said.starts_with("by") || said.starts_with("due") => {
            ends && said.ends_with(['t', 'd', 'h'])
        }
        Some(DayKind::MonthDay) if has(&ALSO_WORDS) => {
            ends || has_year(&said)
                || said.contains(" of ")
                || LEADS.contains(&before)
                || text[phrase.from..phrase.to].contains(" M")
        }
        Some(DayKind::MonthDay) => true,
        Some(DayKind::Week) | None => false,
    }
}

/// Whether a clause ends where `rest` starts.
fn ends(rest: &str) -> bool {
    let rest = rest.trim_start();
    !rest.starts_with(char::is_alphanumeric) || rest.starts_with("and ") || rest.starts_with("or ")
}

fn has_year(date: &str) -> bool {
    date.split(|c: char| !c.is_ascii_digit())
        .any(|digits| digits.len() == 4)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The question, its days as "from" or "from..to", its state and what
    /// else it is about, on Wednesday 30 December 2026.
    #[test]
    fn a_question_names_days_and_states_but_not_by_words_that_only_look_like_them() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 30).unwrap();
        let read = |text: &str, order, first| {
            asked(text, today, order, first).map(|asked| {
                let days: Vec<String> = asked
                    .days
                    .iter()
                    .map(|(from, to)| match from == to {
                        true => from.to_string(),
                        false => format!("{from}..{to}"),
                    })
                    .collect();
                let mut said = days.join(" ");
                for (state, word) in [(asked.overdue, "overdue"), (asked.open, "open")] {
                    if state {
                        said = format!("{said} {word}").trim().to_string();
                    }
                }
                if !(asked.events && asked.tasks) {
                    said += if asked.events { ", events" } else { ", tasks" };
                }
                (said, asked.about)
            })
        };
        let some = |said: &str, about: &str| Some((said.to_string(), about.to_string()));
        let dmy = Some(DateOrder::DayMonth);
        for (text, said, about) in [
            ("What do I have today?", "2026-12-30", ""),
            ("What's on tonight?", "2026-12-30", ""),
            ("What is on today's agenda?", "2026-12-30", ""),
            ("Anything tomorrow", "2026-12-31", ""),
            ("What did I do yesterday?", "2026-12-29", "did"),
            ("What was on last night?", "2026-12-29", "was"),
            ("What is on Friday?", "2027-01-01", ""),
            ("dentist on friday", "2027-01-01", "dentist"),
            ("Am I free on Wednesday?", "2026-12-30", "am"),
            ("Am I free next Wednesday?", "2027-01-06", "am"),
            ("What was on last Wednesday?", "2026-12-23", "was"),
            ("What was on last Monday?", "2026-12-28", "was"),
            ("What's on Sat?", "2027-01-02", ""),
            ("What is on 1 January 2027?", "2027-01-01", ""),
            ("What's on January 1st?", "2027-01-01", ""),
            ("What's on 2027-01-01?", "2027-01-01", ""),
            ("What's on Friday, 1 January?", "2027-01-01", ""),
            ("What's on 2/1?", "2027-01-02", ""),
            ("What's on 2/1/2027?", "2027-01-02", ""),
            ("What's on 3 May?", "2027-05-03", ""),
            ("What was on 3 November?", "2027-11-03 2026-11-03", "was"),
            ("What is on this week?", "2026-12-28..2027-01-03", ""),
            (
                "What events do I have next week?",
                "2027-01-04..2027-01-10, events",
                "",
            ),
            ("Plans for this weekend?", "2027-01-02..2027-01-03", ""),
            (
                "What is due by Friday?",
                "2026-12-30..2027-01-01, tasks",
                "by",
            ),
            ("What is overdue?", "overdue, tasks", ""),
            ("What are my open tasks?", "open, tasks", ""),
            ("Which tasks are still open?", "open, tasks", ""),
            (
                "Which open tasks are due tomorrow?",
                "2026-12-31, tasks",
                "",
            ),
            // The last such day, today's included.
            ("What did I do on Friday?", "2026-12-25", "did"),
            ("WHAT DID I DO ON FRIDAY", "2026-12-25", "did"),
            ("what happend on fridy", "2026-12-25", "happend"),
            ("Who came on Friday?", "2026-12-25", "who came"),
            (
                "Which meetings took place on Friday?",
                "2026-12-25, events",
                "took place",
            ),
            ("Have I seen Omar on Sat?", "2026-12-26", "seen omar"),
            ("Who met Will on Friday?", "2026-12-25", "who met will"),
            (
                "Didn't Ana call on Friday?",
                "2026-12-25",
                "didn't ana call",
            ),
            ("What have I done on Friday?", "2026-12-25", ""),
            ("On Friday, who arrived?", "2026-12-25", "who arrived"),
            ("Did May come on Friday?", "2026-12-25", "did may come"),
            ("What was on Wednesday?", "2026-12-30", "was"),
            ("What was on next Friday?", "2027-01-01", "was"),
            // Each day by its own words.
            (
                "What did I do on Monday and what's on Friday?",
                "2026-12-28 2027-01-01",
                "did",
            ),
            (
                "What do I have on Monday, and who came on Friday?",
                "2027-01-04 2026-12-25",
                "who came",
            ),
            (
                "What did I do on Monday and Tuesday?",
                "2026-12-28 2026-12-29",
                "did",
            ),
            // Still ahead.
            ("Have I got anything on Friday?", "2027-01-01", ""),
            ("Is lunch booked for Friday?", "2027-01-01", "lunch booked"),
            ("Who's coming on Friday?", "2027-01-01", "who"),
            ("Is the guided walk on Friday?", "2027-01-01", "guided walk"),
            (
                "What needs to be done on Friday?",
                "2027-01-01",
                "needs to be",
            ),
            ("Things to get done on Friday", "2027-01-01", "to get"),
            ("Are we done by Friday?", "2026-12-30..2027-01-01", "we by"),
            // Either.
            (
                "What was planned for Friday?",
                "2027-01-01 2026-12-25",
                "was",
            ),
            (
                "What did we decide about lunch on Friday?",
                "2027-01-01 2026-12-25",
                "did we decide about lunch",
            ),
            (
                "Which tasks are done on Friday?",
                "2027-01-01 2026-12-25, tasks",
                "",
            ),
            (
                "What did I do on Monday? And on Friday?",
                "2026-12-28 2027-01-01 2026-12-25",
                "did",
            ),
            ("Anything the day after tomorrow?", "2027-01-01", ""),
            ("Anything The Day After Tommorow", "2027-01-01", ""),
            (
                "What is due by the day after tomorrow?",
                "2026-12-30..2027-01-01, tasks",
                "by",
            ),
            (
                "What did I do the day before yesterday?",
                "2026-12-28",
                "did",
            ),
            (
                "What do I have tomorrow and the day after tomorrow?",
                "2027-01-01 2026-12-31",
                "",
            ),
            ("What do I have this morning?", "2026-12-30", ""),
            ("Whats on this afternon", "2026-12-30", ""),
            ("Am I free this evening?", "2026-12-30", "am"),
            (
                "What was this morning's meeting?",
                "2026-12-30, events",
                "was",
            ),
            ("What is on this month?", "2026-12-01..2026-12-31", ""),
            ("What do I have in 2 days?", "2027-01-01", ""),
            ("Is anything due in two days?", "2027-01-01, tasks", ""),
        ] {
            assert_eq!(read(text, dmy, Weekday::Mon), some(said, about), "{text}");
        }
        for text in [
            "How may I help Omar?",
            "What may 3 people share?",
            "How may 3rd graders apply?",
            "How far is the sun?",
            "Tell me about the sun.",
            "Where is the sun at 5pm?",
            "Is this sun cream vegan?",
            "Who sat on the mat?",
            "Who march in the parade?",
            "What was said by 5 people?",
            "How much can I learn in a week?",
            "At the end of the day, who decides?",
            "How much flour is 3/4 cup?",
            "What does \"Friday\" mean?",
            "When does the shop open?",
            "How do I open a task?",
            "What did we decide about pricing?",
            "What do I do each week?",
            "How much can I learn in 2 days?",
            "What do I do in a day?",
            "How long does this morning routine take?",
            "Who wrote \"This Evening\"?",
            "What did May say?",
            "What did I do the day before the exam?",
        ] {
            assert_eq!(read(text, dmy, Weekday::Mon), None, "{text}");
        }
        for (text, finished) in [
            ("What did I do yesterday?", true),
            ("Anything last week?", true),
            ("What happened today?", true),
            ("What did I do on Friday?", true),
            ("Tasks finished this week", true),
            ("Tasks completd today", true),
            ("Which tasks are done today?", true),
            ("What do I have today?", false),
            ("What do I need to finish on Friday?", false),
        ] {
            let asked = asked(text, today, dmy, Weekday::Mon).unwrap();
            assert_eq!(asked.finished, finished, "{text}");
        }
        let month_first = Some(DateOrder::MonthDay);
        assert_eq!(
            read("What's on 2/1?", month_first, Weekday::Mon),
            some("2027-02-01", "")
        );
        assert_eq!(
            read("What's on 2/1?", None, Weekday::Mon),
            some("2027-01-02 2027-02-01", "")
        );
        assert_eq!(
            read("What is on this week?", dmy, Weekday::Sun),
            some("2026-12-27..2027-01-02", "")
        );
        // On a Sunday the weekend is the one that is ending.
        let sunday = NaiveDate::from_ymd_opt(2027, 1, 3).unwrap();
        let days = asked("this weekend", sunday, dmy, Weekday::Sun)
            .unwrap()
            .days;
        assert_eq!(days, [(sunday - Days::new(1), sunday)]);
    }
}
