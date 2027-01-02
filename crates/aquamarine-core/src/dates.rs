//! The quick-add parser: what a line typed as a task names (its day, time,
//! length, priority, tags, project, repeat and place), and how a pasted
//! list splits into task lines. Pure: the caller supplies today, the
//! workspace's projects, and turns the wall-clock time into its own zone.
//! Days and times are read by `phrases`, which note suggestions use too.
use std::cell::OnceCell;
use std::ops::Range;
use std::sync::LazyLock;

use chrono::{Datelike, Months, NaiveDate, NaiveDateTime, NaiveTime, Timelike};
use regex::{Captures, Regex};

use crate::recurrence::{self, JoinedDays};

mod ago;
mod asked;
mod change;
pub mod filter_words;
pub mod intent;
mod lead;
pub(crate) mod past;
mod phrases;
pub mod run_line;
mod search;

pub use ago::{Ago, ago};
pub use asked::{Asked, asked};
pub(crate) use past::quoted;
pub use phrases::{DateOrder, DatePhrase, DayKind, phrases};
pub(crate) use phrases::{OTHER_CLOCK, possessive};
pub(crate) use search::may_name_a_day;
pub use search::{DayPattern, daily_title_matches, day_patterns};

/// Ruby's `\s` and `\d`, which are ASCII-only.
const S: &str = r"[\t\n\x0B\x0C\r ]";
const D: &str = "[0-9]";

struct Patterns {
    repeat: Regex,
    midnight: Regex,
    length_for: Regex,
    minutes: Regex,
    hours: Regex,
    priority_word: Regex,
    bangs: Regex,
    hashtag: Regex,
    at_project: Regex,
    place: Regex,
    bullet: Regex,
}

/// `CaptureParser`'s patterns, in the order it applies them. Ruby's `^` is
/// always a line anchor, hence `(?m)`.
static PATTERNS: LazyLock<Patterns> = LazyLock::new(|| {
    let re = |pattern: String| Regex::new(&pattern).expect("a valid pattern");
    Patterns {
        repeat: re(format!(
            r"(?mi)\b(?:every{S}+(day|week ?day|week|month)|(daily|weekdays|weekly|monthly))\b"
        )),
        midnight: re(format!(r"(?mi)\bat{S}+24:00\b")),
        length_for: re(format!(r"(?mi)(?:^|{S})for\b")),
        minutes: re(format!(
            r"(?mi)(?:^|{S})({D}{{1,3}}){S}?(m|min|mins|minutes?)\b"
        )),
        hours: re(format!(
            r"(?mi)(?:^|{S})({D}{{1,2}}(?:\.{D})?){S}?(h|hr|hrs|hours?)\b"
        )),
        priority_word: re(format!(r"(?mi)(?:^|{S})!(low|med|medium|high)\b")),
        // The run must be followed by whitespace or the end; `regex` has no
        // lookahead, so `remove` checks that.
        bangs: re(format!(r"(?m)(?:^|{S})(!{{1,3}})")),
        hashtag: re(format!(r"(?m)(?:^|{S})#([A-Za-z0-9_-]+)")),
        at_project: re(format!(r"(?m)(?:^|{S})@([A-Za-z0-9_-]+)")),
        place: re(format!(r"(?m)(?:^|{S})@{S}?([^,]+)")),
        // A checklist line's box goes with its bullet, so "- [ ] milk" is
        // "milk"; a box written twice, "- [ ] - [ ] milk", goes too.
        bullet: re(format!(
            r"(?i)\A{S}*(?:(?:[-*•]|{D}+[.)]){S}+(?:\[[ x]\]{S}+)?|\[[ x]\]{S}+)+"
        )),
    }
});

/// `String#gsub` with a block that removes each match it takes. `take`
/// answers false to pass a match over, as a failed lookahead would; the
/// search then goes on from the next character.
fn remove(text: &str, re: &Regex, mut take: impl FnMut(&Captures) -> bool) -> String {
    let mut out = String::with_capacity(text.len());
    let (mut kept, mut at) = (0, 0);
    while let Some(caps) = re.captures_at(text, at) {
        let whole = caps.get(0).expect("group 0");
        if take(&caps) {
            out.push_str(&text[kept..whole.start()]);
            kept = whole.end();
            at = whole.end();
        } else {
            at = whole.start()
                + text[whole.start()..]
                    .chars()
                    .next()
                    .map_or(1, char::len_utf8);
        }
        if at > text.len() {
            break;
        }
    }
    out.push_str(&text[kept..]);
    out
}

/// Ruby's `String#strip`.
pub fn strip(text: &str) -> &str {
    text.trim_start_matches([' ', '\t', '\n', '\x0b', '\x0c', '\r'])
        .trim_end_matches([' ', '\t', '\n', '\x0b', '\x0c', '\r', '\0'])
}

/// Ruby's `String#blank?`.
fn blank(text: &str) -> bool {
    text.chars().all(char::is_whitespace)
}

/// A project a hashtag can name.
#[derive(Debug, Clone, PartialEq)]
pub struct Project {
    pub name: String,
    pub keyword: Option<String>,
    pub other_names: Vec<String>,
}

/// What a task line names. `scheduled_at` is wall-clock time; `project` is
/// an index into the projects the line was parsed with.
#[derive(Debug, PartialEq)]
pub struct Parsed {
    pub due_on: Option<NaiveDate>,
    pub scheduled_at: Option<NaiveDateTime>,
    pub duration_minutes: Option<i64>,
    /// From the start to the end of a time range ("2-4pm").
    pub range_minutes: Option<i64>,
    pub priority: i64,
    pub tags: Vec<String>,
    pub project: Option<usize>,
    /// "daily", "weekdays", "weekly" or "monthly", or an RRULE.
    pub recurrence: Option<String>,
    pub location: Option<String>,
    pub title: String,
}

/// `CaptureParser#parse`. `order` is how the user writes numeric dates.
pub fn parse_line(
    line: &str,
    today: NaiveDate,
    order: Option<DateOrder>,
    projects: &[Project],
) -> Parsed {
    let marked = Marked::new(line, today, order, |words| {
        if let Some((rule, _)) = recurrence::every_days(words) {
            return Some(rule);
        }
        let c = PATTERNS.repeat.captures(words)?;
        let word = c.get(1).or(c.get(2))?.as_str().to_lowercase();
        recurrence::Rule::parse(repeat(&word)?)
    });
    let mut parsed = parse_rest(&marked.line, &marked, today, order, projects, false);
    if parsed.title.is_empty() {
        parsed.title = strip(line).to_string();
    }
    parsed
}

/// A line whose words that name a day but are not its date are each one
/// private character, so that no rule reads them: the end of a repeat,
/// "through friday" in "walk through friday market every week", and "mon-fri"
/// in "conference mon-fri".
struct Marked {
    line: String,
    /// The day that a range or a list of days is due. The line then has no
    /// other date.
    day: Option<NaiveDate>,
    /// The day the line says its repeat starts on, which may be none of the
    /// repeat's own days.
    start: Option<NaiveDate>,
    /// The last day of the repeat.
    until: Option<NaiveDate>,
    /// The words of each character, in order.
    words: Vec<String>,
}

impl Marked {
    /// `rule_of` answers the rule a repeat's words name, or none when the
    /// caller cannot use that repeat.
    fn new(
        line: &str,
        today: NaiveDate,
        order: Option<DateOrder>,
        rule_of: impl Fn(&str) -> Option<recurrence::Rule>,
    ) -> Self {
        static NOT_A_DATE: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(&format!(
                r"(?i)\b(?:({}|{})|(starting|starts|from|beginning)|except(?:[\t ]+for)?|excluding|but[\t ]+not)[\t ]+(?:on[\t ]+)?",
                recurrence::UNTIL,
                recurrence::ENDING
            ))
            .expect("a valid pattern")
        });
        let mut line = recurrence::days_spelled(line);
        let mut marked = Self {
            line: String::new(),
            day: None,
            start: None,
            until: None,
            words: Vec::new(),
        };
        let mut spans: Vec<(Range<usize>, String, String)> = Vec::new();
        if recurrence::title_phrase(&line, today).is_none() {
            let phrases = |text: &str| phrases::adjacent(text, today, order);
            match recurrence::joined_days(&line, today, phrases) {
                Some(JoinedDays::Repeat(every)) => line = every.into(),
                once => {
                    if let Some(JoinedDays::Once(ranges, day)) = once {
                        marked.day = day;
                        spans.extend(ranges.into_iter().map(|days| {
                            let words = line[days.clone()].to_string();
                            (days, words, String::new())
                        }));
                    }
                    marked.mark(&line, spans);
                    return marked;
                }
            }
        }
        let line = &*line;
        let first_day = recurrence::first_day(line, today).unwrap_or(today);
        let dates = OnceCell::new();
        for caps in NOT_A_DATE.captures_iter(line) {
            let word = caps.get(0).expect("group 0");
            if recurrence::in_days(line, word.start()) {
                continue;
            }
            // Some rules take the word into the phrase.
            let Some((found, date)) = dates
                .get_or_init(|| phrases::adjacent(line, today, order))
                .iter()
                .filter(|found| (word.start()..=word.end()).contains(&found.from))
                .find_map(|found| found.date.map(|date| (found, date)))
            else {
                continue;
            };
            let span = word.start()..found.to;
            let dated = matches!(found.day, Some(DayKind::MonthDay | DayKind::Iso));
            let ends_repeat = marked.until.is_none()
                && caps.get(1).is_some()
                && recurrence::repeat_ending(line, &word.range(), span.end, dated)
                    .and_then(|repeat| rule_of(&line[repeat]))
                    .is_some_and(|rule| {
                        date >= rule.aligned_day(marked.start.unwrap_or(first_day))
                    });
            let started = caps
                .get(2)
                .filter(|_| marked.start.is_none())
                .and_then(|_| recurrence::repeat_starting(line, &word.range(), span.end, dated))
                .and_then(|repeat| rule_of(&line[repeat]));
            let starts_repeat = started.is_some();
            if caps.get(2).is_some() && !starts_repeat {
                continue;
            }
            if ends_repeat || starts_repeat {
                if let Some(rule) = started {
                    // "Starting 1 dec" on 30 December is this month's.
                    let mut numbers = line[span.clone()].split(|c: char| !c.is_ascii_digit());
                    let passed = (date - today).num_days() > 300 && numbers.all(|n| n.len() != 4);
                    let first = date - Months::new(12);
                    let next = || rule.dates(first, today, date).next();
                    marked.start = Some(date).filter(|_| !passed).or_else(next).or(Some(date));
                } else {
                    marked.until = Some(date);
                }
                let time = |time: NaiveTime| time.format("%H:%M");
                let clock = match (found.time, found.end) {
                    (Some(from), Some(to)) => format!(" {}-{}", time(from), time(to)),
                    (Some(at), None) => format!(" at {}", time(at)),
                    _ => String::new(),
                };
                spans.push((span, String::new(), clock));
            } else {
                spans.push((span.clone(), line[span].to_string(), String::new()));
            }
        }
        marked.mark(line, spans);
        marked
    }

    /// Takes `line` with a character for each span, which stands for the
    /// words given and is followed by the text given.
    fn mark(&mut self, line: &str, spans: Vec<(Range<usize>, String, String)>) {
        let (mut out, mut kept) = (String::with_capacity(line.len()), 0);
        for (mark, (span, words, clock)) in ('\u{E000}'..='\u{F8FF}').zip(spans) {
            // Not found inside one before it.
            let start = span.start.max(kept);
            out.push_str(&line[kept..start]);
            if words.is_empty() {
                out.truncate(out.trim_end_matches([' ', '\t', ',']).len());
                out.push(' ');
            }
            out.push(mark);
            out.push_str(&clock);
            kept = span.end.max(kept);
            self.words.push(words);
        }
        out.push_str(&line[kept..]);
        self.line = out;
    }

    /// `text` with the words in their places again, without a repeat's first
    /// or last day.
    fn unmark(&self, text: &str) -> String {
        let marks = ('\u{E000}'..='\u{F8FF}').zip(&self.words);
        marks.fold(text.to_string(), |text, (mark, words)| {
            text.replace(mark, words)
        })
    }

    /// `unmark`, without the gaps that the words taken out leave: "gym ,
    /// except 4 jan", "gym ( )".
    fn title(&self, text: &str) -> String {
        let mut title = squeeze_spaces(&self.unmark(text));
        for (gap, closed) in [
            (" ,", ","),
            (" :", ":"),
            (" )", ")"),
            ("( ", "("),
            (" ()", ""),
            ("()", ""),
        ] {
            if !self.line.contains(gap) {
                title = title.replace(gap, closed);
            }
        }
        title
    }
}

/// `parse_line` of a marked line, whose repeat may be read, and taken out,
/// already. The title is empty when the line names nothing else.
fn parse_rest(
    line: &str,
    marked: &Marked,
    today: NaiveDate,
    order: Option<DateOrder>,
    projects: &[Project],
    repeated: bool,
) -> Parsed {
    let p = &*PATTERNS;
    let mut r = Parsed {
        due_on: None,
        scheduled_at: None,
        duration_minutes: None,
        range_minutes: None,
        priority: 0,
        tags: Vec::new(),
        project: None,
        recurrence: None,
        location: None,
        title: String::new(),
    };
    let number = |text: &str| text.parse::<u32>().unwrap_or(0);

    let (mut days, title) = recurrence::every_days(line).map_or_else(
        || (None, line.to_string()),
        |(rule, rest)| (Some(rule), rest),
    );
    r.due_on = days.as_ref().map(|rule| rule.aligned_day(today));
    let source = title.clone();
    let title = remove(&title, &p.repeat, |c| {
        // "Weekly review every friday 4pm" has its repeat already.
        if repeated || days.is_some() || r.recurrence.is_some() {
            return false;
        }
        let whole = c.get(0).expect("group 0");
        if possessive(&source, whole.end()) || recurrence::part_of_name(&source, &whole.range()) {
            return false;
        }
        let word = c.get(1).or(c.get(2)).map_or("", |m| m.as_str());
        r.recurrence = repeat(&word.to_lowercase()).map(str::to_string);
        true
    });
    // A task's repeat cannot hold a number of times, so "for 10 weeks" stays
    // in the title.
    let named = r.recurrence.as_deref().and_then(recurrence::Rule::parse);
    if let (Some(rule), Some(start)) = (days.as_ref().or(named.as_ref()), marked.start) {
        r.due_on = Some(rule.aligned_day(start));
    }
    if let (Some(rule), Some(until)) = (days.clone().or(named), marked.until) {
        days = Some(recurrence::Rule {
            until: Some(until),
            ..rule
        });
    }
    // A length a task cannot have ("48 hours") stays in the title.
    let mut length = |minutes: i64| -> bool {
        let valid = (1..=1440).contains(&minutes);
        if valid {
            r.duration_minutes = Some(minutes);
        }
        valid
    };
    let source = title;
    let title = remove(&source, &p.length_for, |c| {
        let word = c.get(0).expect("group 0");
        leads_to_length(
            &source[word.end()..],
            blank(&source[..word.start()]),
            today,
            order,
        )
    });
    let title = remove(&title, &p.minutes, |c| length(number(&c[1]).into()));
    let title = remove(&title, &p.hours, |c| {
        let hours: f64 = c[1].parse().unwrap_or(0.0);
        length((hours * 60.0).round() as i64)
    });
    let title = remove(&title, &p.priority_word, |c| {
        r.priority = match c[1].to_lowercase().as_str() {
            "low" => 1,
            "high" => 3,
            _ => 2,
        };
        true
    });
    let source = title.clone();
    let title = remove(&title, &p.bangs, |c| {
        let run = c.get(1).expect("group 1");
        let next = source[run.end()..].chars().next();
        if next.is_some_and(|ch| !matches!(ch, '\t' | '\n' | '\x0B' | '\x0C' | '\r' | ' ')) {
            return false;
        }
        r.priority = run.as_str().len() as i64;
        true
    });
    let title = remove(&title, &p.hashtag, |c| {
        let word = &c[1];
        match project_named(word, projects) {
            Some(index) => r.project = Some(index),
            None => r.tags.push(word.to_string()),
        }
        true
    });
    // "at 24:00" is the end of the day, which the phrase rules do not read.
    let mut midnight = false;
    let title = remove(&title, &p.midnight, |_| {
        midnight = true;
        true
    });
    let (title, day, clock, range) = day_and_time(&title, marked.day, today, order);
    r.range_minutes = range;
    if day.is_some() {
        r.due_on = day;
    }
    // "@work" names a project when one is called that, as "#work" does.
    let title = remove(&title, &p.at_project, |c| {
        match project_named(&c[1], projects) {
            Some(index) => {
                r.project = Some(index);
                true
            }
            None => false,
        }
    });
    // Otherwise "@" starts a place, or a project's full name ("@ Home
    // Renovation"). It runs to the end of the line or a comma, so it goes
    // last.
    let title = remove(&title, &p.place, |c| {
        let place = marked.unmark(&c[1]);
        let place = strip(&place);
        let wanted = place.to_lowercase();
        let fits = projects
            .iter()
            .map(|p| Fit::of(false, &p.name, &p.other_names, |n| n == wanted));
        match one_named(fits) {
            Some(index) => r.project = Some(index),
            None => r.location = Some(place.to_string()),
        }
        true
    });

    // A time with no day is today's; a day with a time is both. 24:00 is
    // 00:00 of the next day, which the due day follows.
    let mut day = r.due_on.unwrap_or(today);
    let weekday = day.weekday();
    if midnight && clock.is_none() {
        day = day.succ_opt().unwrap_or(day);
        r.due_on = r.due_on.map(|_| day);
    }
    if let Some(rule) = days {
        r.recurrence = Some(
            // "Weekly" repeats on the due day: "bins every tue tomorrow" needs
            // the rule.
            if rule.interval == 1 && rule.days == [weekday] && rule.until.is_none() {
                "weekly".to_string()
            } else if midnight && clock.is_none() {
                rule.shifted(1).to_string()
            } else {
                rule.to_string()
            },
        );
    }
    r.scheduled_at = clock
        .or(midnight.then_some(NaiveTime::MIN))
        .map(|time| day.and_time(time));
    let closed = marked.title(&title);
    let mut trimmed = strip(&closed);
    // "Every monday: bins", without the repeat.
    if repeated || r.recurrence.is_some() {
        trimmed = trimmed.trim_matches([':', ',', ' ']);
    }
    let asked = without_reminder(trimmed);
    let trimmed = asked.as_deref().unwrap_or(trimmed);
    if !blank(trimmed) {
        r.title = trimmed.to_string();
    }
    r
}

/// Whether the "for" before `after` goes with a length that a task can have:
/// "for 45 min", "for 45 min with sam", but not "for 2 hours parking", where
/// it belongs to "parking". `first` says that it starts the line ("for 45 min
/// gym"), so it has no words to join.
fn leads_to_length(after: &str, first: bool, today: NaiveDate, order: Option<DateOrder>) -> bool {
    static NO_NOUN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)^(?:about|after|alone|and|around|at|before|by|during|each|every|for|from|in|inside|last|max|near|next|on|online|or|outside|per|then|this|to|today|together|tonight|total|until|w|while|with)\b",
        )
        .expect("a valid pattern")
    });
    // Enough for a length and a date, so that a long line is read quickly.
    let after = after
        .char_indices()
        .nth(60)
        .map_or(after, |(at, _)| &after[..at]);
    let length = |re: &Regex, unit: f64| {
        let caps = re.captures(after)?;
        let whole = caps.get(0).filter(|whole| whole.start() == 0)?;
        Some((whole.end(), caps[1].parse().unwrap_or(0.0) * unit))
    };
    let p = &*PATTERNS;
    let Some((end, minutes)) = length(&p.minutes, 1.0).or_else(|| length(&p.hours, 60.0)) else {
        return false;
    };
    let rest = after[end..].trim_start();
    let noun = !first
        && rest.starts_with(|c: char| c.is_alphabetic())
        && !NO_NOUN.is_match(rest)
        && !phrases::adjacent(rest, today, order)
            .iter()
            .any(|found| found.from == 0);
    (1.0..=1440.0).contains(&minutes) && !noun
}

/// `title` without the words that ask for a reminder, once its day and time
/// are out: "remind me to call the venue" is "call the venue". None when it
/// starts with no such words, or has nothing after them.
fn without_reminder(title: &str) -> Option<String> {
    static ASKS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?ix)^(?:(?:please|pls|plz|hey|ok|okay)[\ ,]+)?
            (?:(?:can|could|will|would)\ (?:you|u)\ |(?:i\ )?(?:need\ to|have\ to|must|gotta|should)\ )?
            (?:(?:please|pls|plz)\ )?
            (?:(?:remind|rmind|remnd|remid|reming|remimd|remined|reminf)\ (?:me|myself|us)(?:\ (?:to|2|too)\ |\ ?[:,–—-]\ ?(?:to\ )?)
            |(?:reminder|remindr|remider)(?:\ to\ |\ ?[:–—-]\ ?(?:to\ )?)
            |(?:remember|rember|remeber|remmeber|remembr|rememer)\ (?:to|2)\x20
            |(?:do\ not|don['’]?t|dnt)\ (?:forget|forgt|froget|foget)\ (?:to|2)\ )",
        )
        .expect("a valid pattern")
    });
    let rest = title[ASKS.find(title)?.end()..].trim_start();
    let first = rest.chars().next()?;
    Some(if title.starts_with(char::is_uppercase) {
        first.to_uppercase().chain(rest.chars().skip(1)).collect()
    } else {
        rest.to_string()
    })
}

/// A line typed as a calendar event's title: `parse_line`, and also the
/// repeat it names (see `recurrence::title_phrase`) as an RRULE, and a time range
/// ("10-11:30am") as the start and the length.
pub fn event_line(
    line: &str,
    today: NaiveDate,
    order: Option<DateOrder>,
    projects: &[Project],
) -> (Parsed, Option<String>) {
    let marked = Marked::new(line, today, order, |words| {
        Some(recurrence::title_phrase(words, today)?.rule)
    });
    let mut text = marked.line.clone();
    let mut repeat = None;
    // Whether `text` holds a date or time written here, not by the person.
    let mut dated = false;
    if let Some(mut phrase) = recurrence::title_phrase(&text, today) {
        phrase.rule.until = marked.until.or(phrase.rule.until);
        text = phrase.rest;
        // Read below as the event's day.
        if let Some(start) = marked.start.or(phrase.start) {
            text.push_str(&format!(" {start}"));
            dated = true;
        }
        repeat = Some(phrase.rule.to_string());
    }
    let found = phrases::adjacent(&text, today, order);
    let time = found.iter().find(|p| p.time.is_some());
    let own = match marked.day {
        Some(_) => None,
        None => past::own_day(&text, today, &found),
    };
    // "The other night" names no day, so its time stays in the title.
    let unnamed = own.as_ref().is_some_and(|day| day.date.is_none());
    let own = own.and_then(|day| Some((day.date?, day.part, day.span)));
    let range = time_range(&text).filter(|_| !unnamed);
    let length = range.as_ref().map(|(_, _, minutes)| *minutes);
    // Where the start is written, and the start when `parse_line` would not
    // read it there.
    let (clock, start) = match range {
        Some((spoken, start, _)) => (Some(spoken), Some(start)),
        None => match (time, &own) {
            (Some(time), _) => (Some(time.from..time.to), None),
            (None, Some((_, _, day))) => hour_before(&text[..day.start])
                .filter(|(at, _)| past::plain_plan(&text[..at.start], &text[day.end..]))
                .unzip(),
            (None, None) => (None, None),
        },
    };
    let typed = clock.clone().map_or("", |at| &text[at]).to_string();
    // Read below as the event's start and its day.
    let mut spoken = Vec::new();
    if let (Some(clock), Some((hour, minute))) = (clock, start) {
        spoken.push((clock, format!(" at {hour:02}:{minute:02} ")));
    }
    if let Some((date, _, span)) = &own {
        spoken.push((span.clone(), format!(" {date} ")));
    }
    dated |= !spoken.is_empty();
    spoken.sort_by_key(|(span, _)| std::cmp::Reverse(span.start));
    for (span, read) in spoken {
        text.replace_range(span, &read);
    }
    let mut parsed = parse_rest(&text, &marked, today, order, projects, repeat.is_some());
    let whole = marked.unmark(&text);
    if parsed.title.is_empty() {
        parsed.title = strip(&whole).to_string();
    }
    if let Some((date, part, _)) = own {
        if let (true, Some(at)) = (part != past::Part::Day, parsed.scheduled_at) {
            let at = past::evening_time(date, part, &typed, at.time());
            parsed.due_on = Some(at.date());
            parsed.scheduled_at = Some(at);
        }
        // "Last night: dinner with sam".
        let title = parsed.title.trim_matches([':', ',', '-', '–', '—', ' ']);
        parsed.title = title.to_string();
    }
    // Nothing but the day was typed.
    if parsed.title.is_empty() || dated && parsed.title == strip(&whole) {
        parsed.title = strip(line).to_string();
    }
    // `time_range` passes over "10-2:30", which may be anything.
    let length = length.or(parsed.duration_minutes).or(parsed.range_minutes);
    parsed.duration_minutes = length;
    parsed.recurrence = None;
    // "Every friday at 24:00" meets on Saturdays at 00:00.
    let at_midnight = parsed
        .scheduled_at
        .is_some_and(|at| at.time() == NaiveTime::MIN);
    if at_midnight && PATTERNS.midnight.is_match(&text) {
        repeat = repeat.map(|rule| {
            recurrence::Rule::parse(&rule).map_or(rule, |rule| rule.shifted(1).to_string())
        });
    }
    (parsed, repeat)
}

/// "at 7" at the end of `text`, before a past day: "dinner at 7 last night".
/// The phrase rules read it only before a day they know.
fn hour_before(text: &str) -> Option<(Range<usize>, (u32, u32))> {
    static AT_HOUR: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\bat[\t ]+([0-9]{1,2})[\t ]*$").expect("a valid pattern")
    });
    let c = AT_HOUR.captures(text)?;
    let hour = c[1].parse().ok().filter(|h| (1..=12).contains(h))?;
    Some((c.get(0)?.range(), (phrases::plan_hour(hour), 0)))
}

/// A capture's line parsed, then given its heading's project when it names
/// none of its own, or its heading's tag.
pub fn parse_candidate(
    line: &Candidate,
    today: NaiveDate,
    order: Option<DateOrder>,
    projects: &[Project],
) -> Parsed {
    let mut parsed = parse_line(&line.text, today, order, projects);
    let normalize = |tag: &str| strip(tag).to_lowercase().replace(' ', "-");
    match line
        .heading
        .as_deref()
        .and_then(|h| heading_context(h, projects))
    {
        Some(Context::Project(index)) => {
            parsed.project.get_or_insert(index);
        }
        Some(Context::Tag(tag)) if !parsed.tags.iter().any(|t| normalize(t) == tag) => {
            parsed.tags.push(tag);
        }
        _ => {}
    }
    parsed
}

/// "10-11:30am", "from 2pm to 3.30pm", "at 9:00 - 10:30".
static TIME_RANGE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)\b(?:(?:from|at){S}+)?({D}{{1,2}})(?:[:.]({D}{{2}}))?{S}?(am|pm)?{S}*(?:-|–|—|(to)){S}*({D}{{1,2}})(?:[:.]({D}{{2}}))?{S}?(am|pm)?\b"
    ))
    .expect("a valid pattern")
});

/// The first time range in `text`: where it is, its start on the clock and
/// its length in minutes. One "am" or "pm" covers both ends when that puts
/// the end after the start ("10-11:30am", "11am-1"); without either, both
/// ends need minutes ("9:00-10:30"), so "pages 2-4" is not a range. Nor is
/// the "11-09 pm" of "2026-11-09 pm".
pub fn time_range(text: &str) -> Option<(Range<usize>, (u32, u32), i64)> {
    static ISO_DATE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(&format!(r"\b{D}{{4}}-{D}{{2}}-{D}{{2}}\b")).expect("a valid pattern")
    });
    let dates: Vec<_> = ISO_DATE.find_iter(text).map(|date| date.range()).collect();
    TIME_RANGE.captures_iter(text).find_map(|c| {
        let span = c.get(0)?.range();
        if dates
            .iter()
            .any(|date| span.start < date.end && span.end > date.start)
        {
            return None;
        }
        let number = |at: usize| c.get(at).and_then(|m| m.as_str().parse::<u32>().ok());
        let pm = |at: usize| c.get(at).map(|m| m.as_str().eq_ignore_ascii_case("pm"));
        let (from_hour, to_hour) = (number(1)?, number(5)?);
        let (from_minute, to_minute) = (number(2), number(6));
        // "Send it at 5pm to 3 clients", "move the call 3pm to 4pm".
        let from = c.get(1)?.start();
        let bare = to_minute.is_none() && pm(7).is_none();
        if c.get(4).is_some()
            && (bare && !phrases::ends_range(text, from, c.get(5)?.end())
                || phrases::moves(&text[..from]))
        {
            return None;
        }
        if from_minute.unwrap_or(0) > 59 || to_minute.unwrap_or(0) > 59 {
            return None;
        }
        let on_dial = |hour: u32| (1..=12).contains(&hour);
        let at = |hour: u32, minute: Option<u32>, pm: bool| {
            i64::from((hour % 12 + if pm { 12 } else { 0 }) * 60 + minute.unwrap_or(0))
        };
        let (start, mut end) = match (pm(3), pm(7)) {
            (None, None) => {
                // "1.50-2.50" is a price.
                let price = text[span.clone()].contains('.');
                let (first, last) = (c.get(1)?.as_str(), c.get(5)?.as_str());
                if price
                    || from_minute.is_none()
                    || to_minute.is_none()
                    || from_hour > 23
                    || to_hour > 24
                {
                    return None;
                }
                let (from_minute, to_minute) = (from_minute?, to_minute?);
                let from_hour = phrases::plan_start(first, last)?;
                let to_hour = phrases::plan_end((from_hour, from_minute), last, to_minute)?;
                (
                    i64::from(from_hour * 60 + from_minute),
                    i64::from(to_hour * 60 + to_minute),
                )
            }
            _ if !on_dial(from_hour) || !on_dial(to_hour) => return None,
            (Some(first), Some(second)) => (
                at(from_hour, from_minute, first),
                at(to_hour, to_minute, second),
            ),
            (None, Some(second)) => {
                let end = at(to_hour, to_minute, second);
                let same = at(from_hour, from_minute, second);
                let start = if same < end {
                    same
                } else {
                    at(from_hour, from_minute, !second)
                };
                (start, end)
            }
            (Some(first), None) => {
                let start = at(from_hour, from_minute, first);
                let same = at(to_hour, to_minute, first);
                let end = if same > start {
                    same
                } else {
                    at(to_hour, to_minute, !first)
                };
                (start, end)
            }
        };
        // "10pm-2am" ends the next day.
        if end <= start {
            end += 1440;
        }
        let clock = (
            u32::try_from(start / 60).ok()?,
            u32::try_from(start % 60).ok()?,
        );
        Some((span, clock, end - start))
    })
}

/// The line without the day and the time that it names, then that day, that
/// time and the minutes of a time range. Of several days the first written
/// correctly wins, and a misspelt one ("fridy") counts only when there is
/// none; the time is the day's own, or else the first one in the line.
/// `known` is the day when it is read already and only the time is left to
/// find.
fn day_and_time(
    text: &str,
    known: Option<NaiveDate>,
    today: NaiveDate,
    order: Option<DateOrder>,
) -> (String, Option<NaiveDate>, Option<NaiveTime>, Option<i64>) {
    let mut found = phrases::adjacent(text, today, order);
    if known.is_some() {
        found.retain(|f| f.date.is_none());
    }
    let day = found
        .iter()
        .filter(|f| f.date.is_some())
        .min_by_key(|f| f.typo);
    // "dinner last night 7pm": the time is not today's, and a task is not
    // planned for a day already gone.
    if day.is_none() && known.is_none() && past::own_day(text, today, &found).is_some() {
        return (text.to_string(), None, None, None);
    }
    let time = day
        .filter(|d| d.time.is_some())
        .or_else(|| found.iter().find(|f| f.time.is_some()));
    // "10pm-2am" ends the next day. Over 12 hours without am or pm at the end
    // is the other half of the day ("9:30-05:00").
    let length = time.and_then(|t| {
        let minutes = (t.end? - t.time?).num_minutes().rem_euclid(1440);
        let other = minutes > 720 && !t.exact && t.end?.hour() <= 12;
        Some(if other { minutes - 720 } else { minutes })
    });
    let length = length.filter(|minutes| *minutes > 0);
    // "Gym mon 7am and wed 8am" needs both of its days.
    let main = day.or(time.filter(|_| known.is_some()));
    if let Some(main) = main.filter(|f| recurrence::beside_day(text, f.from..f.to)) {
        return (
            text.to_string(),
            main.date.or(known),
            main.time,
            length.filter(|_| main.time.is_some()),
        );
    }
    let mut spans: Vec<Range<usize>> = day
        .iter()
        .chain(&time)
        .map(|f| lead::span(text, f))
        .collect();
    spans.sort_by_key(|span| span.start);
    spans.dedup();
    let mut rest = String::with_capacity(text.len());
    let mut kept = 0;
    for span in spans {
        rest.push_str(&text[kept..span.start.max(kept)]);
        kept = span.end;
    }
    rest.push_str(&text[kept..]);
    let (day, time) = (
        day.and_then(|d| d.date).or(known),
        time.and_then(|t| t.time),
    );
    (rest, day, time, length)
}

/// The project a "#word" or "@word" names: by keyword, or by one of its
/// names with spaces as "-".
fn project_named(word: &str, projects: &[Project]) -> Option<usize> {
    let lower = word.to_lowercase();
    one_named(projects.iter().map(|p| {
        let keyword = p.keyword.as_deref() == Some(lower.as_str());
        Fit::of(keyword, &p.name, &p.other_names, |n| {
            n.replace(' ', "-") == lower
        })
    }))
}

/// How words fit a project.
#[derive(Clone, Copy, PartialEq)]
enum Fit {
    /// Its keyword or its name.
    Own,
    OtherName,
    No,
}

impl Fit {
    /// `is` takes a name in lower case.
    fn of(keyword: bool, name: &str, other_names: &[String], is: impl Fn(&str) -> bool) -> Self {
        if keyword || is(&name.to_lowercase()) {
            Self::Own
        } else if other_names.iter().any(|n| is(&n.to_lowercase())) {
            Self::OtherName
        } else {
            Self::No
        }
    }
}

/// The project that words name: the first whose own they are, or else the
/// only one that has them as another name. The device has the same rule
/// (clients/app/src/store/shared.ts `headingContext`).
fn one_named(fits: impl Iterator<Item = Fit>) -> Option<usize> {
    let fits: Vec<Fit> = fits.collect();
    let own = fits.iter().position(|fit| *fit == Fit::Own);
    own.or_else(|| {
        let mut others = (0..fits.len()).filter(|&index| fits[index] == Fit::OtherName);
        others.next().filter(|_| others.next().is_none())
    })
}

/// `CaptureParser::REPEATS`.
fn repeat(word: &str) -> Option<&'static str> {
    match word {
        "day" | "daily" => Some("daily"),
        "weekday" | "week day" | "weekdays" => Some("weekdays"),
        "week" | "weekly" => Some("weekly"),
        "month" | "monthly" => Some("monthly"),
        _ => None,
    }
}

/// That day of this month (at most the 28th), or of next month once it has
/// passed.
fn day_of_month(today: NaiveDate, day: u32) -> NaiveDate {
    let candidate =
        NaiveDate::from_ymd_opt(today.year(), today.month(), day.min(28)).unwrap_or(today);
    if candidate < today {
        candidate + Months::new(1)
    } else {
        candidate
    }
}

/// `String#squeeze(" ")`.
fn squeeze_spaces(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        if !(ch == ' ' && out.ends_with(' ')) {
            out.push(ch);
        }
    }
    out
}

/// A line a capture makes a task of, with the heading it sits under.
#[derive(Debug, PartialEq)]
pub struct Candidate {
    pub text: String,
    pub heading: Option<String>,
}

/// `Capture#extract`: one line is one task; otherwise the bulleted lines,
/// or every line when none is bulleted. A plain line directly above
/// bulleted ones is their heading, without its leading "#"s and trailing
/// ":"; other plain lines among bulleted ones are dropped.
pub fn candidates(text: &str) -> Vec<Candidate> {
    let lines: Vec<&str> = text
        .split_inclusive('\n')
        .map(strip)
        .filter(|line| !blank(line))
        .collect();
    let bullet = &PATTERNS.bullet;
    if !lines.iter().any(|line| bullet.is_match(line)) {
        return lines
            .into_iter()
            .map(|line| Candidate {
                text: line.to_string(),
                heading: None,
            })
            .collect();
    }
    let mut picked = Vec::new();
    let mut heading: Option<String> = None;
    for (i, line) in lines.iter().enumerate() {
        if bullet.is_match(line) {
            picked.push(Candidate {
                text: bullet.replace(line, "").into_owned(),
                heading: heading.clone(),
            });
        } else if lines.get(i + 1).is_some_and(|next| bullet.is_match(next)) {
            let name = line.trim_start_matches('#').trim_end_matches([':', '：']);
            let name = strip(name);
            heading = (!blank(name)).then(|| name.to_string());
        }
    }
    picked
}

/// What a heading gives the tasks under it: the project it names, by a name
/// or its keyword (an index into `projects`), or else a tag of its words.
#[derive(Debug, PartialEq)]
pub enum Context {
    Project(usize),
    Tag(String),
}

pub fn heading_context(heading: &str, projects: &[Project]) -> Option<Context> {
    let slug = tag_slug(heading);
    let lower = heading.to_lowercase();
    let named = one_named(projects.iter().map(|p| {
        let keyword = !slug.is_empty() && p.keyword.as_deref() == Some(slug.as_str());
        Fit::of(keyword, &p.name, &p.other_names, |n| {
            n == lower || (!slug.is_empty() && tag_slug(n) == slug)
        })
    }));
    match named {
        Some(index) => Some(Context::Project(index)),
        None if slug.is_empty() => None,
        None => Some(Context::Tag(slug)),
    }
}

/// A tag name from free text: lowercase letters, digits and "_" joined by
/// "-", within a tag's 40 characters.
fn tag_slug(text: &str) -> String {
    let mut slug = String::new();
    for word in text
        .to_lowercase()
        .split(|ch: char| !(ch.is_alphanumeric() || ch == '_'))
        .filter(|word| !word.is_empty())
    {
        if !slug.is_empty() {
            slug.push('-');
        }
        slug.push_str(word);
    }
    slug.chars()
        .take(40)
        .collect::<String>()
        .trim_end_matches('-')
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    const TUESDAY: NaiveDate = NaiveDate::from_ymd_opt(2026, 11, 3).unwrap();

    /// Work (keyword "work") is project 0, Home Renovation (no keyword) 1.
    fn projects() -> Vec<Project> {
        vec![
            Project {
                name: "Work".into(),
                keyword: Some("work".into()),
                other_names: vec![],
            },
            Project {
                name: "Home Renovation".into(),
                keyword: None,
                other_names: vec![],
            },
        ]
    }

    fn parsed(line: &str) -> Parsed {
        parse_line(line, TUESDAY, None, &projects())
    }

    fn date(y: i32, m: u32, d: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, d).unwrap()
    }

    fn at(y: i32, m: u32, d: u32, h: u32, min: u32) -> Option<NaiveDateTime> {
        date(y, m, d).and_hms_opt(h, min, 0)
    }

    /// A time with no day schedules today and sets no due date; a day and
    /// a time set both, however they are written.
    #[test]
    fn a_time_alone_schedules_today_and_a_day_with_a_time_is_also_due() {
        let today_only = [
            "call mum 7pm",
            "call mum at 7pm",
            "call mum 7 pm",
            "call mum 7p",
            "call mum at 19:00",
            "call mum @ 7",
            "7pm call mum",
            "call mum tonight at 7pm",
        ];
        for line in today_only {
            let r = parsed(line);
            assert_eq!(
                (r.due_on, r.scheduled_at),
                (None, at(2026, 11, 3, 19, 0)),
                "{line}"
            );
        }
        let tomorrow = [
            "call mum tomorrow 7pm",
            "call mum tomorrow at 7pm",
            "call mum 7pm tomorrow",
            "call mum tmrw 7p",
            "call mum tomorow at 7pm",
            "call mum at 7pm tomorrow",
            "7pm: call mum, tomorrow",
            "tomorrow call mum at 19:00",
        ];
        for line in tomorrow {
            let r = parsed(line);
            assert_eq!(
                (r.due_on, r.scheduled_at),
                (Some(date(2026, 11, 4)), at(2026, 11, 4, 19, 0)),
                "{line}"
            );
        }
    }

    /// Typed on Tuesday 3 November; the evening before is the 2nd.
    #[test]
    fn an_event_last_night_is_dated_the_evening_before() {
        let monday = date(2026, 11, 2);
        let cases = [
            ("dinner with sam last night 7pm", at(2026, 11, 2, 19, 0)),
            ("dinner with sam last nite at 7", at(2026, 11, 2, 19, 0)),
            ("last night: dinner with sam 7pm", at(2026, 11, 2, 19, 0)),
            ("dinner with sam lst night 7pm", at(2026, 11, 2, 19, 0)),
            ("dinner with sam last nigth 7pm", at(2026, 11, 2, 19, 0)),
            ("dinner with sam last night 9:30", at(2026, 11, 2, 21, 30)),
            ("dinner with sam last night 1am", at(2026, 11, 3, 1, 0)),
            ("dinner with sam last night 2:30", at(2026, 11, 3, 2, 30)),
            ("dinner with sam last night at 12", at(2026, 11, 3, 0, 0)),
            ("dinner with sam last night 5am", at(2026, 11, 3, 5, 0)),
            (
                "dinner with sam last night at midnight",
                at(2026, 11, 3, 0, 0),
            ),
            ("dinner with sam at 7 last night", at(2026, 11, 2, 19, 0)),
            ("dinner with sam at 2 last night", at(2026, 11, 3, 2, 0)),
            ("dinner with sam yesterday at 2", at(2026, 11, 2, 14, 0)),
            ("dinner with sam, last night 7pm", at(2026, 11, 2, 19, 0)),
            ("dinner with sam – last night – 7pm", at(2026, 11, 2, 19, 0)),
            ("last night dinner with sam 7pm", at(2026, 11, 2, 19, 0)),
            ("dinner last night with sam 7pm", at(2026, 11, 2, 19, 0)),
            ("7pm dinner with sam last night", at(2026, 11, 2, 19, 0)),
            ("dinner 7pm with sam last night", at(2026, 11, 2, 19, 0)),
            ("dinner with sam lastnite 7pm", at(2026, 11, 2, 19, 0)),
            ("dinner with sam yest 7pm", at(2026, 11, 2, 19, 0)),
            (
                "dinner with sam yesterday evening 7pm",
                at(2026, 11, 2, 19, 0),
            ),
            (
                "dinner with sam yesteday evning 7pm",
                at(2026, 11, 2, 19, 0),
            ),
            ("dinner with sam yday 7pm", at(2026, 11, 2, 19, 0)),
            ("dinner with sam 7pm yesterday", at(2026, 11, 2, 19, 0)),
            (
                "dinner with sam yesterday morning 9am",
                at(2026, 11, 2, 9, 0),
            ),
        ];
        for (line, start) in cases {
            let (r, _) = event_line(line, TUESDAY, None, &[]);
            assert_eq!(r.scheduled_at, start, "{line}");
            assert_eq!(r.title, "dinner with sam", "{line}");
        }
        for line in ["dinner with sam last night", "dinner with sam yesterday"] {
            let (r, _) = event_line(line, TUESDAY, None, &[]);
            assert_eq!((r.due_on, r.scheduled_at), (Some(monday), None), "{line}");
        }
        let (r, _) = event_line("dinner with sam last night 7-9:30pm", TUESDAY, None, &[]);
        assert_eq!(
            (r.scheduled_at, r.duration_minutes),
            (at(2026, 11, 2, 19, 0), Some(150))
        );
        assert_eq!(
            event_line("last night", TUESDAY, None, &[]).0.title,
            "last night"
        );
    }

    /// Words that look like a past day, a past day that only describes
    /// something, or one in another part of the line than the time: the
    /// time stays today's.
    #[test]
    fn a_time_beside_words_that_name_no_past_day_stays_today() {
        let lines = [
            "send the photos from last night 7pm",
            "answer yesterday's email 7pm",
            "plan the last night of the trip 7pm",
            "late night gym 7pm",
            "read the lost night 7pm",
            "take the pill every other night 7pm",
            "email sam re yesterday 7pm",
            "apologise to ana for last night 7pm",
            "write up the day before yesterday 7pm",
            "call mum 7pm missed her yesterday",
            "call mum 7pm with ana i missed yesterday",
            "7pm meeting to discuss yesterday",
            "skipped the gym yesterday, 7pm gym",
            "gym 7pm, yesterday was a mess",
            "slept badly last night gym 7pm",
            "yesterday was bad gym 7pm",
            "gym this evening 7pm, missed last night",
        ];
        for line in lines {
            let (event, _) = event_line(line, TUESDAY, None, &[]);
            assert_eq!(parsed(line).scheduled_at, at(2026, 11, 3, 19, 0), "{line}");
            assert_eq!(event.scheduled_at, at(2026, 11, 3, 19, 0), "{line}");
        }
        let r = parsed("pay sam tomorrow for dinner last night");
        assert_eq!(r.due_on, Some(date(2026, 11, 4)));
    }

    /// Lines people write, and the title without the words that led to the
    /// date.
    #[test]
    fn the_words_that_lead_to_a_date_leave_the_title_with_it() {
        let cases = [
            ("library books back by monday", "library books back"),
            ("library books back by mondy", "library books back"),
            ("library books back by mon", "library books back"),
            ("library books back by tomorrow", "library books back"),
            ("library books back by next friday", "library books back"),
            ("library books back by this friday", "library books back"),
            (
                "library books by monday to the desk",
                "library books to the desk",
            ),
            ("library books due friday", "library books"),
            ("library books due by friday 5pm", "library books"),
            ("library books due on the 5th of december", "library books"),
            ("library books due: friday", "library books"),
            ("library books, due friday", "library books"),
            ("library books - due friday", "library books"),
            ("library books (due friday)", "library books"),
            ("library books (friday)", "library books"),
            ("Library books DUE Friday", "Library books"),
            ("dentist on 12 may", "dentist"),
            ("dentist on 2026-12-01", "dentist"),
            ("dentist on tomorrow", "dentist"),
            ("dentist 12 May at 9", "dentist"),
            ("essay due friday!", "essay!"),
            ("fix the till tomorrow", "fix the till"),
            // What stays would not be complete without the word.
            ("turn the heating on tomorrow", "turn the heating on"),
            ("lights on tomorrow", "lights on"),
            ("put the bins out on monday", "put the bins out"),
            ("leave for perth on friday", "leave for perth"),
            ("what to look for tomorrow", "what to look for"),
            ("something to work on tomorrow", "something to work on"),
            ("look for the keys tomorrow", "look for the keys"),
            ("who to talk to tomorrow", "who to talk to"),
            ("moved the plumber to friday 3pm", "moved the plumber"),
            ("essay by 5pm", "essay"),
            ("essay by 5pm friday", "essay"),
            ("timesheet for friday", "timesheet"),
            ("by monday library books", "library books"),
            ("library books back bye monday", "library books back"),
            ("essay by friday, call mum", "essay, call mum"),
            ("due tomorrow: essay", "essay"),
            // The word belongs to the title.
            ("stand by friday", "stand by"),
            ("stand by by friday", "stand by"),
            ("stand by tomorrow", "stand by"),
            ("stand-by tomorrow", "stand-by"),
            ("drop by monday 5pm", "drop by"),
            ("say bye friday", "say bye"),
            ("log on friday", "log on"),
            ("log on tomorrow 5pm", "log on"),
            ("lights on 5pm", "lights on"),
            ("lights on 5pm friday", "lights on"),
            ("rent is due friday", "rent is due"),
            ("rent is due by friday", "rent is due"),
            ("is the rent due friday", "is the rent due"),
            ("is the rent due by friday?", "is the rent due?"),
            ("when is the essay due friday", "when is the essay due"),
            ("nip by tomorrow", "nip by"),
            ("monthly report due friday", "monthly report"),
            ("rent's due mon", "rent's due"),
            ("sort hobby tomorrow", "sort hobby"),
            ("pack salmon tomorrow", "pack salmon"),
            // Nothing else was typed.
            ("due friday", "due friday"),
        ];
        for (line, title) in cases {
            assert_eq!(parsed(line).title, title, "{line}");
        }
    }

    #[test]
    fn a_date_stays_in_the_title_after_a_word_that_needs_it() {
        let friday = date(2026, 11, 6);
        let tomorrow = date(2026, 11, 4);
        let cases = [
            ("don't pay the invoice until friday", friday),
            ("don't pay the invoice untill fridy", friday),
            ("don't call until friday at 3pm", friday),
            ("don't call until 3pm friday", friday),
            ("until friday no coffee", friday),
            ("sam away till friday", friday),
            ("sam away until this friday", friday),
            ("essay before friday", friday),
            ("essay befor friday", friday),
            ("before friday call mum", friday),
            ("hand in form no later than friday", friday),
            ("start diet from monday", date(2026, 11, 9)),
            ("away from monday to friday", date(2026, 11, 9)),
            ("call the venue after friday", friday),
            ("move milk to tomorrow", tomorrow),
            ("move the plumber to friday 3pm", friday),
            ("postpone gym to friday", friday),
            ("bring forward the meeting to friday", friday),
            ("wait for friday", friday),
            ("what to finish by friday", friday),
            ("cakes for friday party", friday),
            ("course starting friday", friday),
            (
                "water plants every other day starting 12 jan",
                date(2027, 1, 12),
            ),
            ("water plants every 3 days starting fri", friday),
        ];
        for (line, due) in cases {
            let r = parsed(line);
            assert_eq!((r.title.as_str(), r.due_on), (line, Some(due)));
        }
    }

    #[test]
    fn days_are_read_as_notes_read_them() {
        let cases = [
            ("Gym on friday", "Gym", date(2026, 11, 6)),
            ("Gym on tuesday", "Gym", date(2026, 11, 10)),
            ("Gym fri", "Gym", date(2026, 11, 6)),
            (
                "finish draft of chapter 3 tomorow",
                "finish draft of chapter 3",
                date(2026, 11, 4),
            ),
            ("call mum 2moro", "call mum", date(2026, 11, 4)),
            ("Gym on fridy", "Gym", date(2026, 11, 6)),
            ("pay rent thrusday", "pay rent", date(2026, 11, 5)),
            ("Pay 2026-12-01", "Pay", date(2026, 12, 1)),
            ("Rent due 1st", "Rent", date(2026, 12, 1)),
            ("Rent by 31", "Rent", date(2026, 11, 28)),
            ("Plan next week", "Plan", date(2026, 11, 9)),
            ("Send report by eod", "Send report", TUESDAY),
            ("Send report eow", "Send report", date(2026, 11, 6)),
            ("Follow up in 3 days", "Follow up", date(2026, 11, 6)),
            ("Follow up in two weeks", "Follow up", date(2026, 11, 17)),
            ("Party dec 4th", "Party", date(2026, 12, 4)),
            ("Party the 4th of december", "Party", date(2026, 12, 4)),
        ];
        for (line, title, due) in cases {
            let r = parsed(line);
            assert_eq!((r.title.as_str(), r.due_on), (title, Some(due)), "{line}");
        }
        assert_eq!(parsed("sundae on fridays").due_on, None);
        // A misspelt day counts only when no day is written correctly.
        assert_eq!(
            parsed("Gym friday not tuesdy").due_on,
            Some(date(2026, 11, 6))
        );
    }

    /// An event at 24:00 is on the next day at 00:00, and so is its repeat.
    #[test]
    fn a_repeat_at_24_00_meets_on_the_next_days() {
        let cases = [
            ("gym every friday at 24:00", "FREQ=WEEKLY;BYDAY=SA"),
            (
                "gym every weekday at 24:00",
                "FREQ=WEEKLY;BYDAY=TU,WE,TH,FR,SA",
            ),
            ("gym every sunday at 24:00", "FREQ=WEEKLY;BYDAY=MO"),
            ("gym every day at 24:00", "FREQ=DAILY"),
            ("gym every friday at midnight", "FREQ=WEEKLY;BYDAY=FR"),
        ];
        for (line, rule) in cases {
            let (event, repeat) = event_line(line, TUESDAY, None, &[]);
            assert_eq!(
                (event.title.as_str(), repeat.as_deref()),
                ("gym", Some(rule)),
                "{line}"
            );
        }
    }

    /// The same days an event's title reads, from the first of them on.
    #[test]
    fn a_task_title_reads_short_day_names_and_lists_of_days() {
        let mon_wed = "FREQ=WEEKLY;BYDAY=MO,WE";
        let cases = [
            ("bins every tue", "weekly", 3, None),
            ("bins every tues 7pm", "weekly", 3, Some((19, 0))),
            ("bins every wednsday", "weekly", 4, None),
            ("every sun bins", "weekly", 8, None),
            ("bins each fri", "weekly", 6, None),
            ("bins every monday and wednesday", mon_wed, 4, None),
            ("bins every mon, wed 7am", mon_wed, 4, Some((7, 0))),
            ("every mon & wed: bins", mon_wed, 4, None),
            (
                "bins every other thursday",
                "FREQ=WEEKLY;INTERVAL=2;BYDAY=TH",
                5,
                None,
            ),
            (
                "bins every tuesday until dec 12",
                "FREQ=WEEKLY;BYDAY=TU;UNTIL=20261212",
                3,
                None,
            ),
            (
                "bins every mon and wed at 24:00",
                "FREQ=WEEKLY;BYDAY=TU,TH",
                5,
                Some((0, 0)),
            ),
        ];
        for (line, repeat, day, clock) in cases {
            let r = parsed(line);
            assert_eq!(r.title, "bins", "{line}");
            assert_eq!(r.recurrence.as_deref(), Some(repeat), "{line}");
            assert_eq!(r.due_on, Some(date(2026, 11, day)), "{line}");
            let at = clock.and_then(|(h, m)| date(2026, 11, day).and_hms_opt(h, m, 0));
            assert_eq!(r.scheduled_at, at, "{line}");
        }
        for line in ["Prep every tue's standup", "Buy a sun hat for every trip"] {
            assert_eq!(parsed(line).recurrence, None, "{line}");
        }
    }

    #[test]
    fn a_repeat_until_a_day_ends_then_and_is_not_due_then() {
        let cases = [
            ("bins every day until dec 12", "FREQ=DAILY;UNTIL=20261212"),
            ("bins daily until friday", "FREQ=DAILY;UNTIL=20261106"),
            ("every day until 25/12: bins", "FREQ=DAILY;UNTIL=20261225"),
            (
                "bins every weekday till dec 12",
                "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;UNTIL=20261212",
            ),
            (
                "bins every week, until 12 dec",
                "FREQ=WEEKLY;UNTIL=20261212",
            ),
            (
                "bins every month ending on 2027-05-01",
                "FREQ=MONTHLY;UNTIL=20270501",
            ),
        ];
        for (line, repeat) in cases {
            let r = parsed(line);
            assert_eq!(r.title, "bins", "{line}");
            assert_eq!(r.recurrence.as_deref(), Some(repeat), "{line}");
            assert_eq!((r.due_on, r.scheduled_at), (None, None), "{line}");
        }
        let timed = parsed("meds every day until friday 7am");
        assert_eq!(timed.title, "meds");
        assert_eq!(
            timed.recurrence.as_deref(),
            Some("FREQ=DAILY;UNTIL=20261106")
        );
        assert_eq!(timed.scheduled_at, TUESDAY.and_hms_opt(7, 0, 0));
    }

    /// Each line with the title and repeat of a task, then of an event. Only
    /// the end of the repeat is read, and no other end is a due date.
    #[test]
    fn a_line_reads_only_the_end_of_its_repeat() {
        let work_week = "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR";
        let ended = |rule: &str, until: &str| Some(format!("{rule};UNTIL={until}"));
        let rule = |rule: &str| Some(rule.to_string());
        let cases = [
            (
                "standup every weekday until friday",
                ("standup", ended(work_week, "20261106")),
                ("standup", ended(work_week, "20261106")),
            ),
            (
                "standup every weekday 9:30-9:45am until tomorrow",
                ("standup", ended(work_week, "20261104")),
                ("standup", ended(work_week, "20261104")),
            ),
            (
                "standup every day until today",
                ("standup", ended("FREQ=DAILY", "20261103")),
                ("standup", ended("FREQ=DAILY", "20261103")),
            ),
            (
                "standup every day until 25/12",
                ("standup", ended("FREQ=DAILY", "20261225")),
                ("standup", ended("FREQ=DAILY", "20261225")),
            ),
            (
                "daily until friday meds",
                ("meds", ended("FREQ=DAILY", "20261106")),
                ("meds", ended("FREQ=DAILY", "20261106")),
            ),
            (
                "bins every mon until fri",
                ("bins until fri", rule("weekly")),
                ("bins until fri", rule("FREQ=WEEKLY;BYDAY=MO")),
            ),
            (
                "gym every wed until tomorrow",
                ("gym", ended("FREQ=WEEKLY;BYDAY=WE", "20261104")),
                ("gym", ended("FREQ=WEEKLY;BYDAY=WE", "20261104")),
            ),
            (
                "gym every thu until tomorrow",
                ("gym until tomorrow", rule("weekly")),
                ("gym until tomorrow", rule("FREQ=WEEKLY;BYDAY=TH")),
            ),
            // A task cannot read these repeats, so it keeps the words.
            (
                "water plants every other day until 12 jun",
                ("water plants every other day until 12 jun", None),
                ("water plants", ended("FREQ=DAILY;INTERVAL=2", "20270612")),
            ),
            (
                "stretch everyday until friday",
                ("stretch everyday until friday", None),
                ("stretch", ended("FREQ=DAILY", "20261106")),
            ),
            (
                "stretch each day until friday",
                ("stretch each day until friday", None),
                ("stretch", ended("FREQ=DAILY", "20261106")),
            ),
            (
                "clean fridge every 3 weeks until 12 jan",
                ("clean fridge every 3 weeks until 12 jan", None),
                ("clean fridge", ended("FREQ=WEEKLY;INTERVAL=3", "20270112")),
            ),
            (
                "walk through friday market every week",
                ("walk through friday market", rule("weekly")),
                ("walk through friday market", rule("FREQ=WEEKLY")),
            ),
            (
                "sale ends friday check every day",
                ("sale ends friday check", rule("daily")),
                ("sale ends friday check", rule("FREQ=DAILY")),
            ),
            (
                "bins every monday except jan 4",
                ("bins except jan 4", rule("weekly")),
                ("bins except jan 4", rule("FREQ=WEEKLY;BYDAY=MO")),
            ),
            (
                "gym every tuesdy until friday",
                ("gym", ended("FREQ=WEEKLY;BYDAY=TU", "20261106")),
                ("gym", ended("FREQ=WEEKLY;BYDAY=TU", "20261106")),
            ),
        ];
        for (line, task, event) in cases {
            let r = parsed(line);
            assert_eq!((r.title.as_str(), r.recurrence.clone()), task, "{line}");
            let meets = r.recurrence.as_deref().and_then(recurrence::Rule::parse);
            assert!(
                r.due_on.is_none() || meets.is_some() && r.due_on < Some(date(2026, 11, 10)),
                "{line}: due {:?}",
                r.due_on
            );
            let (r, repeat) = event_line(line, TUESDAY, None, &projects());
            assert_eq!((r.title.as_str(), repeat), event, "{line} as an event");
            assert_eq!(r.due_on, None, "{line} as an event");
        }
    }

    /// Each line with its end and without it: the end only ends the repeat,
    /// and nothing else that the line names changes.
    #[test]
    fn a_repeat_ends_after_its_details_and_at_the_end_of_the_line() {
        let cases = [
            (
                "CS101 every mon and wed 10-11:30am @ Room 204 until dec 12 #uni",
                "CS101 every mon and wed 10-11:30am @ Room 204 #uni",
                "20261212",
            ),
            (
                "CS101 every mon and wed 10-11:30am @ Room 204, until dec 12 #uni",
                "CS101 every mon and wed 10-11:30am @ Room 204 #uni",
                "20261212",
            ),
            (
                "gym every tue 7pm for 45 min until 12 jan",
                "gym every tue 7pm for 45 min",
                "20270112",
            ),
            (
                "gym every tue #fit through friday",
                "gym every tue #fit",
                "20261106",
            ),
            (
                "gym every tue #fit until 12 jan !high",
                "gym every tue #fit !high",
                "20270112",
            ),
            (
                "gym every tue evening until 12 jan",
                "gym every tue evening",
                "20270112",
            ),
            (
                "gym every tue at 7 until 12 jan",
                "gym every tue at 7",
                "20270112",
            ),
            ("gym until 12 jan every tue", "gym every tue", "20270112"),
            (
                "every tue gym with sam until friday",
                "every tue gym with sam",
                "20261106",
            ),
            (
                "every tue gym with sam through 12 jan 7pm",
                "every tue gym with sam 7pm",
                "20270112",
            ),
            ("gym every tue untill 12 jan", "gym every tue", "20270112"),
            ("gym every tue unitl friday", "gym every tue", "20261106"),
            ("gym every tue up to 12 jan", "gym every tue", "20270112"),
            (
                "gym every tue finishing friday",
                "gym every tue",
                "20261106",
            ),
            (
                "meds every week day until 12 jan",
                "meds every weekday",
                "20270112",
            ),
        ];
        let ended = |repeat: Option<String>, until: &str| {
            let rule = recurrence::Rule::parse(&repeat?)?;
            let until = NaiveDate::parse_from_str(until, "%Y%m%d").ok();
            Some(recurrence::Rule { until, ..rule })
        };
        for (line, plain, until) in cases {
            let (mut task, mut bare) = (parsed(line), parsed(plain));
            let repeat = task.recurrence.take();
            // "weekly" is the weekday of the first Tuesday, today.
            let mut rule = ended(bare.recurrence.take(), until).expect("a repeat");
            if rule.days.is_empty() {
                rule.days = vec![chrono::Weekday::Tue];
            }
            assert_eq!(repeat, Some(rule.to_string()), "{line}");
            assert_eq!(task, bare, "{line}");
            let event = |line: &str| event_line(line, TUESDAY, None, &projects());
            let ((task, repeat), (bare, plain)) = (event(line), event(plain));
            let rule = ended(plain, until).map(|rule| rule.to_string());
            assert_eq!((task, repeat), (bare, rule), "{line} as an event");
        }
    }

    #[test]
    fn a_range_of_days_repeats_on_each_of_them() {
        let cases = [
            ("bins every mon-fri", "MO,TU,WE,TH,FR", 3),
            ("bins every tue - thu", "TU,WE,TH", 3),
            ("bins every tue to fri 7am", "TU,WE,TH,FR", 3),
            ("bins every mon through fri", "MO,TU,WE,TH,FR", 3),
            ("bins every fri-mon", "MO,FR,SA,SU", 6),
            ("bins every mon-wed-fri", "MO,WE,FR", 4),
            ("bins every mon, wed-fri", "MO,WE,TH,FR", 4),
        ];
        for (line, days, day) in cases {
            let r = parsed(line);
            let rule = format!("FREQ=WEEKLY;BYDAY={days}");
            assert_eq!(
                (r.title.as_str(), r.recurrence.as_deref(), r.due_on),
                ("bins", Some(rule.as_str()), Some(date(2026, 11, day))),
                "{line}"
            );
            let (r, repeat) = event_line(line, TUESDAY, None, &[]);
            assert_eq!((r.title.as_str(), repeat), ("bins", Some(rule)), "{line}");
        }
    }

    #[test]
    fn a_day_range_with_a_time_repeats_and_any_other_stays_whole() {
        let mut wrong = Vec::new();
        for (line, title, days, day, hour) in [
            ("standup mon-fri 9am", "standup", "MO,TU,WE,TH,FR", 3, 9),
            ("standup mon to fri 9am", "standup", "MO,TU,WE,TH,FR", 3, 9),
            ("9am standup mon – fri", "standup", "MO,TU,WE,TH,FR", 3, 9),
            ("Standup on Mon-Thurs at 9", "Standup", "MO,TU,WE,TH", 3, 9),
            (
                "bar work from tue to sat 10am",
                "bar work",
                "TU,WE,TH,FR,SA",
                3,
                10,
            ),
            ("meds mon-sun 8am", "meds", "MO,TU,WE,TH,FR,SA,SU", 3, 8),
            ("gym mon-wed-fri 7am", "gym", "MO,WE,FR", 4, 7),
            (
                "2 hours study mon-fri 7pm",
                "study",
                "MO,TU,WE,TH,FR",
                3,
                19,
            ),
            (
                "study for two hours mon-fri 7pm",
                "study for two hours",
                "MO,TU,WE,TH,FR",
                3,
                19,
            ),
            (
                "class mon-thu 9am, 3rd floor",
                "class, 3rd floor",
                "MO,TU,WE,TH",
                3,
                9,
            ),
            (
                "drop kids off mon-fri 8:00",
                "drop kids off",
                "MO,TU,WE,TH,FR",
                3,
                8,
            ),
            ("gym mon-fri 3p", "gym", "MO,TU,WE,TH,FR", 3, 15),
            ("gym mon-fri @ 5", "gym", "MO,TU,WE,TH,FR", 3, 17),
            // Not a change to a plan.
            ("shift mon-fri 9am", "shift", "MO,TU,WE,TH,FR", 3, 9),
            (
                "shift at cafe mon-fri 9am",
                "shift at cafe",
                "MO,TU,WE,TH,FR",
                3,
                9,
            ),
            ("push ups mon-fri 7am", "push ups", "MO,TU,WE,TH,FR", 3, 7),
            ("book club mon-wed 7pm", "book club", "MO,TU,WE", 3, 19),
            (
                "put bins out mon-fri 7am",
                "put bins out",
                "MO,TU,WE,TH,FR",
                3,
                7,
            ),
        ] {
            let rule = format!("FREQ=WEEKLY;BYDAY={days}");
            let when = at(2026, 11, day, hour, 0);
            let r = parsed(line);
            let (event, repeat) = event_line(line, TUESDAY, None, &[]);
            if (r.title.as_str(), r.recurrence.as_deref(), r.scheduled_at)
                != (title, Some(&*rule), when)
            {
                wrong.push(format!("{line}: {r:?}"));
            }
            if (event.title.as_str(), repeat.as_deref()) != (title, Some(&*rule)) {
                wrong.push(format!("{line} as an event: {event:?} {repeat:?}"));
            }
        }
        // Midnight at the end of Tuesday, so on Wednesday.
        let r = parsed("gym mon-fri at 24:00");
        assert_eq!(
            (r.recurrence.as_deref(), r.scheduled_at),
            (
                Some("FREQ=WEEKLY;BYDAY=TU,WE,TH,FR,SA"),
                at(2026, 11, 4, 0, 0)
            )
        );
        let ended = "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;UNTIL=20261218";
        let r = parsed("standup mon-fri 9am until 18 dec");
        assert_eq!(
            (r.title.as_str(), r.recurrence.as_deref()),
            ("standup", Some(ended))
        );

        for (line, title, due) in [
            (
                "conference mon-fri",
                "conference mon-fri",
                date(2026, 11, 9),
            ),
            (
                "conference mon-fri 9am",
                "conference mon-fri",
                date(2026, 11, 9),
            ),
            ("cabin thu-sun 5pm", "cabin thu-sun", date(2026, 11, 5)),
            ("gym sat-sun 9am", "gym sat-sun", date(2026, 11, 7)),
            ("flight mon-fri 9am", "flight mon-fri", date(2026, 11, 9)),
            ("worked mon-fri 9am", "worked mon-fri", date(2026, 11, 9)),
            (
                "office next mon-fri 9am",
                "office next mon-fri",
                date(2026, 11, 9),
            ),
            (
                "office mon-wed, home thu-fri",
                "office mon-wed, home thu-fri",
                date(2026, 11, 9),
            ),
            ("camp mon-fri 12 jan", "camp mon-fri", date(2027, 1, 12)),
            (
                "annual leave mon-fri 9am",
                "annual leave mon-fri",
                date(2026, 11, 9),
            ),
            ("on call mon-sun 9am", "on call mon-sun", date(2026, 11, 9)),
            (
                "finish essay between friday and tuesday",
                "finish essay between friday and tuesday",
                date(2026, 11, 6),
            ),
            (
                "finish essay between monday and friday",
                "finish essay between monday and friday",
                date(2026, 11, 9),
            ),
            (
                "standup mon-fri 9am except wed",
                "standup mon-fri except wed",
                date(2026, 11, 9),
            ),
            (
                "standup mon-fri 9am next week",
                "standup mon-fri",
                date(2026, 11, 9),
            ),
            ("offsite mon-wed 9am", "offsite mon-wed", date(2026, 11, 9)),
            (
                "training mon-fri 9am",
                "training mon-fri",
                date(2026, 11, 9),
            ),
            (
                "bootcamp mon-fri 9am",
                "bootcamp mon-fri",
                date(2026, 11, 9),
            ),
            ("summit mon-wed 9am", "summit mon-wed", date(2026, 11, 9)),
            ("seminar mon-wed 9am", "seminar mon-wed", date(2026, 11, 9)),
            (
                "library hours mon-fri 9am",
                "library hours mon-fri",
                date(2026, 11, 9),
            ),
            (
                "induction mon-fri, 3rd floor",
                "induction mon-fri, 3rd floor",
                date(2026, 11, 9),
            ),
            (
                "conference (mon-fri)",
                "conference (mon-fri)",
                date(2026, 11, 9),
            ),
            (
                "conference (mon-fri 9am)",
                "conference (mon-fri)",
                date(2026, 11, 9),
            ),
            (
                "office mon-wed 9-5pm, home thu-fri",
                "office mon-wed, home thu-fri",
                date(2026, 11, 9),
            ),
            (
                "clinic mon-wed 9am this month",
                "clinic mon-wed this month",
                date(2026, 11, 9),
            ),
            (
                "standup mon-fri 9am this wk",
                "standup mon-fri this wk",
                date(2026, 11, 3),
            ),
            ("day off mon-fri 9am", "day off mon-fri", date(2026, 11, 9)),
            (
                "off work mon-fri 9am",
                "off work mon-fri",
                date(2026, 11, 9),
            ),
            ("clinic mon-wed pm", "clinic mon-wed pm", date(2026, 11, 9)),
            (
                "move standup mon-fri to 9am",
                "move standup mon-fri to 9am",
                date(2026, 11, 9),
            ),
            // A change to a plan, a booking, or what is over.
            (
                "cancel gym mon-fri 7am",
                "cancel gym mon-fri",
                date(2026, 11, 9),
            ),
            (
                "Please skip gym mon-fri 7am",
                "Please skip gym mon-fri",
                date(2026, 11, 9),
            ),
            (
                "i need to book court mon-wed 6pm",
                "i need to book court mon-wed",
                date(2026, 11, 9),
            ),
            (
                "move gym mon-fri 7am",
                "move gym mon-fri",
                date(2026, 11, 9),
            ),
            ("no gym mon-fri 7am", "no gym mon-fri", date(2026, 11, 9)),
            (
                "gym cancelled mon-fri 7am",
                "gym cancelled mon-fri",
                date(2026, 11, 9),
            ),
            ("ran mon-fri 7am", "ran mon-fri", date(2026, 11, 9)),
            (
                "booked court mon-wed 6pm",
                "booked court mon-wed",
                date(2026, 11, 9),
            ),
            // Read as before.
            (
                "move standup mon to fri 9am",
                "move standup mon to fri 9am",
                date(2026, 11, 6),
            ),
        ] {
            let r = parsed(line);
            let (event, repeat) = event_line(line, TUESDAY, None, &[]);
            if (r.title.as_str(), r.recurrence.as_deref(), r.due_on) != (title, None, Some(due)) {
                wrong.push(format!("{line}: {r:?}"));
            }
            if (event.title.as_str(), repeat, event.due_on) != (title, None, Some(due)) {
                wrong.push(format!("{line} as an event: {event:?}"));
            }
        }
        for line in [
            "standup mon-fri 9am last week",
            "gym mon-fri 7am past month",
        ] {
            let r = parsed(line);
            let (event, repeat) = event_line(line, TUESDAY, None, &[]);
            if !r.title.contains("mon-fri") || r.recurrence.is_some() || repeat.is_some() {
                wrong.push(format!("{line}: {r:?}, as an event: {event:?} {repeat:?}"));
            }
        }
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    }

    #[test]
    fn a_day_range_starts_on_the_first_of_its_days_still_to_come() {
        let work_week = Some("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR");
        let (mon, tue, wed, fri, sat) = (2, 3, 4, 6, 7);
        let mut wrong = Vec::new();
        for (today, line, title, rule, due) in [
            (wed, "standup mon-fri 9am", "standup", work_week, 4),
            (fri, "standup mon-fri 9am", "standup", work_week, 6),
            (sat, "standup mon-fri 9am", "standup", work_week, 9),
            (wed, "conference mon-fri", "conference mon-fri", None, 9),
            (fri, "conference mon-fri", "conference mon-fri", None, 9),
            (fri, "cabin fri-sun 5pm", "cabin fri-sun", None, 6),
            // One week only, from the first day left in it.
            (
                tue,
                "standup mon-fri 9am this week",
                "standup mon-fri this week",
                None,
                3,
            ),
            (
                wed,
                "this week standup mon-fri 9am",
                "this week standup mon-fri",
                None,
                4,
            ),
            (
                fri,
                "standup mon-fri 9am this week",
                "standup mon-fri this week",
                None,
                6,
            ),
            (
                wed,
                "standup thu-fri this week",
                "standup thu-fri this week",
                None,
                5,
            ),
            (
                mon,
                "cabin fri-mon this week",
                "cabin fri-mon this week",
                None,
                6,
            ),
        ] {
            let (today, due) = (date(2026, 11, today), date(2026, 11, due));
            let r = parse_line(line, today, None, &[]);
            if (r.title.as_str(), r.recurrence.as_deref(), r.due_on) != (title, rule, Some(due)) {
                wrong.push(format!("{line} on {today}: {r:?}"));
            }
            let (event, repeat) = event_line(line, today, None, &[]);
            let day = rule.is_none().then_some(due);
            if (event.title.as_str(), repeat.as_deref(), event.due_on) != (title, rule, day) {
                wrong.push(format!("{line} on {today} as an event: {event:?}"));
            }
        }
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    }

    #[test]
    fn a_repeat_reads_misspelt_days() {
        let cases = [
            ("gym every tuesdy", "TU", 3),
            ("gym every tuesdy and thursday", "TU,TH", 3),
            ("gym every tuesday and thurdsay", "TU,TH", 3),
            ("gym every mon and tuesdy 7am", "MO,TU", 3),
            ("Every Wensday, Fridy gym", "WE,FR", 4),
            ("gym every wed-saterday", "WE,TH,FR,SA", 4),
            ("gym every mon tuesdy", "MO,TU", 3),
            ("gym each thursdys", "TH", 5),
        ];
        for (line, days, day) in cases {
            let rule = format!("FREQ=WEEKLY;BYDAY={days}");
            let r = parsed(line);
            let task = if days.len() == 2 { "weekly" } else { &rule };
            assert_eq!(
                (r.title.as_str(), r.recurrence.as_deref(), r.due_on),
                ("gym", Some(task), Some(date(2026, 11, day))),
                "{line}"
            );
            let (r, repeat) = event_line(line, TUESDAY, None, &[]);
            assert_eq!((r.title.as_str(), repeat), ("gym", Some(rule)), "{line}");
        }
        for line in [
            "enjoy every sundae",
            "thank every monk",
            "prep every tuesdy's class",
        ] {
            let r = parsed(line);
            assert_eq!((r.title.as_str(), r.recurrence), (line, None), "{line}");
        }
    }

    /// Each line with its title, repeat and due day as a task, and with the
    /// first day it names as an event's day.
    #[test]
    fn a_repeat_with_a_first_day_is_due_on_the_first_of_its_days_from_then() {
        let jan = |day| date(2027, 1, day);
        let mut wrong = Vec::new();
        for (line, title, rule, due, day) in [
            // 12 Jan is a Tuesday.
            (
                "gym every monday starting 12 jan",
                "gym",
                "weekly",
                jan(18),
                jan(12),
            ),
            (
                "gym every monday, starting 12 jan 7pm",
                "gym",
                "weekly",
                jan(18),
                jan(12),
            ),
            (
                "gym every monday from 12 jan",
                "gym",
                "weekly",
                jan(18),
                jan(12),
            ),
            (
                "starting 12 jan gym every monday",
                "gym",
                "weekly",
                jan(18),
                jan(12),
            ),
            (
                "every monday starting 12 jan: gym",
                "gym",
                "weekly",
                jan(18),
                jan(12),
            ),
            (
                "gym every monday starting 12 jan until 30 mar",
                "gym",
                "FREQ=WEEKLY;BYDAY=MO;UNTIL=20270330",
                jan(18),
                jan(12),
            ),
            (
                "gym every weekday starting 9 jan",
                "gym",
                "weekdays",
                jan(11),
                jan(9),
            ),
            (
                "gym weekly starting 12 jan",
                "gym",
                "weekly",
                jan(12),
                jan(12),
            ),
            // 4 May is a Tuesday, and 3 March a Wednesday.
            (
                "gym every monday starting 4 may",
                "gym",
                "weekly",
                date(2027, 5, 10),
                date(2027, 5, 4),
            ),
            (
                "gym every monday from march 3",
                "gym",
                "weekly",
                date(2027, 3, 8),
                date(2027, 3, 3),
            ),
            (
                "gym every day starting tomorrow",
                "gym",
                "daily",
                date(2026, 11, 4),
                date(2026, 11, 4),
            ),
            (
                "gym daily from friday",
                "gym",
                "daily",
                date(2026, 11, 6),
                date(2026, 11, 6),
            ),
            (
                "gym every day starting mon",
                "gym",
                "daily",
                date(2026, 11, 9),
                date(2026, 11, 9),
            ),
            (
                "gym every mon and wed from sat",
                "gym",
                "FREQ=WEEKLY;BYDAY=MO,WE",
                date(2026, 11, 9),
                date(2026, 11, 7),
            ),
            (
                "gym every wed starting next week",
                "gym",
                "weekly",
                date(2026, 11, 11),
                date(2026, 11, 9),
            ),
            (
                "standup mon-fri 9am starting 9 jan",
                "standup",
                "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
                jan(11),
                jan(9),
            ),
            // Already started, as today is Tuesday 3 November.
            (
                "gym mon-fri 9am starting 26 oct",
                "gym",
                "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
                TUESDAY,
                TUESDAY,
            ),
            (
                "rent every month starting 26 oct",
                "rent",
                "monthly",
                date(2026, 11, 26),
                date(2026, 11, 26),
            ),
            // Not where the repeat starts.
            (
                "print from friday notes every week",
                "print from friday notes",
                "weekly",
                date(2026, 11, 6),
                date(2026, 11, 6),
            ),
        ] {
            let r = parsed(line);
            if (r.title.as_str(), r.recurrence.as_deref(), r.due_on)
                != (title, Some(rule), Some(due))
            {
                wrong.push(format!("{line}: {r:?}"));
            }
            let (event, repeat) = event_line(line, TUESDAY, None, &projects());
            if (event.title.as_str(), event.due_on) != (title, Some(day)) || repeat.is_none() {
                wrong.push(format!("{line} as an event: {event:?} {repeat:?}"));
            }
        }
        let r = parsed("gym every monday starting 12 jan 7pm");
        assert_eq!(r.scheduled_at, at(2027, 1, 18, 19, 0));
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    }

    #[test]
    fn a_repeat_or_length_taken_out_leaves_no_mark_in_the_title() {
        let mut wrong = Vec::new();
        for (line, title) in [
            ("gym every monday, except 4 jan", "gym, except 4 jan"),
            ("gym every day, with sam", "gym, with sam"),
            ("yoga every tue, thu: bring mat", "yoga: bring mat"),
            ("gym (every monday)", "gym"),
            ("gym (with sam every monday)", "gym (with sam)"),
            ("Every Wednesday, Friday: gym", "gym"),
            ("every monday, gym", "gym"),
            ("daily: meds", "meds"),
            ("gym every tue 7pm for 45 min", "gym"),
            ("study mon-fri 7pm for 2 hours", "study"),
            (
                "protect plants every day from sun",
                "protect plants from sun",
            ),
        ] {
            let r = parsed(line);
            if r.title != title || r.recurrence.is_none() {
                wrong.push(format!("{line}: {r:?}"));
            }
            let (event, repeat) = event_line(line, TUESDAY, None, &[]);
            if event.title != title || repeat.is_none() {
                wrong.push(format!("{line} as an event: {event:?} {repeat:?}"));
            }
        }
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    }

    /// Each line on a Tuesday, with its title, repeat and due day.
    #[test]
    fn a_list_of_days_with_a_time_repeats_and_any_other_stays_whole() {
        let mon_wed_fri = Some("FREQ=WEEKLY;BYDAY=MO,WE,FR");
        let mut wrong = Vec::new();
        for (line, title, rule, due) in [
            ("gym mon wed fri 7am", "gym", mon_wed_fri, Some(4)),
            ("gym mon, wed and fri 7am", "gym", mon_wed_fri, Some(4)),
            (
                "gym on monday, wednesday, friday at 6:30",
                "gym",
                mon_wed_fri,
                Some(4),
            ),
            ("7am gym mon/wed/fri", "gym", mon_wed_fri, Some(4)),
            (
                "gym mon, wed-fri 7am",
                "gym",
                Some("FREQ=WEEKLY;BYDAY=MO,WE,TH,FR"),
                Some(4),
            ),
            // No time, or two days.
            (
                "gym mon, wed and fri",
                "gym mon, wed and fri",
                None,
                Some(4),
            ),
            ("gym tues and thurs", "gym tues and thurs", None, Some(5)),
            ("gym mon and wed 7am", "gym mon and wed", None, Some(4)),
            ("gym tue/thu 7am", "gym tue/thu", None, Some(5)),
            ("gym fri, wed", "gym fri, wed", None, Some(4)),
            (
                "mon, wed and fri: gym",
                "mon, wed and fri: gym",
                None,
                Some(4),
            ),
            ("call ana mon or tue", "call ana mon or tue", None, Some(9)),
            (
                "call ana mon, wed or fri 7am",
                "call ana mon, wed or fri",
                None,
                Some(4),
            ),
            (
                "exams mon, wed and fri 9am",
                "exams mon, wed and fri",
                None,
                Some(4),
            ),
            (
                "gym mon, wed and fri 9am this week",
                "gym mon, wed and fri this week",
                None,
                Some(4),
            ),
            (
                "camp fri and sat 20 nov",
                "camp fri and sat",
                None,
                Some(20),
            ),
            (
                "gym mon and wed starting 20 nov",
                "gym mon and wed starting 20 nov",
                None,
                Some(23),
            ),
            (
                "saw ana last mon and tue",
                "saw ana last mon and tue",
                None,
                None,
            ),
            ("gym mon and fri?", "gym mon and fri?", None, Some(6)),
            (
                "move gym mon and wed to 9am",
                "move gym mon and wed to 9am",
                None,
                Some(4),
            ),
            // Days with a time each.
            (
                "gym mon 7am and wed 8am",
                "gym mon 7am and wed 8am",
                None,
                Some(9),
            ),
            (
                "gym mon at 7 and wed at 8",
                "gym mon at 7 and wed at 8",
                None,
                Some(9),
            ),
            (
                "gym mon-fri 7am and sat 9am",
                "gym mon-fri 7am and sat 9am",
                None,
                Some(7),
            ),
            (
                "gym mon-fri 7 and sat 9",
                "gym mon-fri 7 and sat 9",
                None,
                Some(9),
            ),
            (
                "gym mon-fri 7am, sat 9am",
                "gym mon-fri 7am, sat 9am",
                None,
                Some(7),
            ),
            (
                "gym sat 9am, mon-fri 7am",
                "gym sat 9am, mon-fri 7am",
                None,
                Some(7),
            ),
            (
                "gym mon and wed 7am, fri 9am",
                "gym mon and wed 7am, fri 9am",
                None,
                Some(6),
            ),
            // Days in a name, a quote, code or an address.
            ("read mon-fri.pdf 9am", "read mon-fri.pdf", None, None),
            (
                "read \"mon, tue and wed\" 9am",
                "read \"mon, tue and wed\"",
                None,
                None,
            ),
            (
                "open https://example.com/mon-fri 9am",
                "open https://example.com/mon-fri",
                None,
                None,
            ),
            // A first day, which none of the days is.
            (
                "starting 12 nov gym mon and wed",
                "starting 12 nov gym mon and wed",
                None,
                Some(16),
            ),
            (
                "gym mon and wed starting 12 nov 7pm",
                "gym mon and wed starting 12 nov",
                None,
                Some(16),
            ),
            (
                "swim tue and thu from next week",
                "swim tue and thu from next week",
                None,
                Some(10),
            ),
            (
                "gym mon and wed starting friday",
                "gym mon and wed starting friday",
                None,
                Some(9),
            ),
            // From the day that "next mon" or "next tue" is.
            (
                "conference next tue-thu",
                "conference next tue-thu",
                None,
                Some(10),
            ),
            (
                "gym next mon and wed",
                "gym next mon and wed",
                None,
                Some(9),
            ),
            // A change to a plan, a booking, or what is over.
            (
                "cancel gym mon, wed and fri 7am",
                "cancel gym mon, wed and fri",
                None,
                Some(4),
            ),
            (
                "book court mon, tue and thu 6pm",
                "book court mon, tue and thu",
                None,
                Some(5),
            ),
            (
                "move gym mon, wed, fri 7am",
                "move gym mon, wed, fri",
                None,
                Some(4),
            ),
            ("ran mon wed fri 7am", "ran mon wed fri", None, Some(4)),
            (
                "finals mon, wed and thu 9am",
                "finals mon, wed and thu",
                None,
                Some(4),
            ),
            (
                "interviews mon, tue and thu 9am",
                "interviews mon, tue and thu",
                None,
                Some(5),
            ),
            // Words that may be days, and are here.
            ("gym wed sat 9am", "gym wed sat", None, Some(4)),
            ("gym sat mon at noon", "gym sat mon", None, Some(7)),
            ("gym wed sun 6-8pm", "gym wed sun", None, Some(4)),
            // Not a list of days.
            ("gym wed sat", "gym wed sat", None, None),
            ("we sat wed 3pm", "we sat", None, Some(4)),
            ("the sun sat 3pm", "the sun", None, Some(7)),
            ("April wed sat 3pm", "April wed", None, Some(7)),
            (
                "call Sat Singh wed sat 9am",
                "call Sat Singh wed",
                None,
                Some(7),
            ),
            ("the sun sat low", "the sun sat low", None, None),
            (
                "read from 3 may be hard",
                "read from 3 may be hard",
                None,
                None,
            ),
            (
                "notes from march 3 meeting",
                "notes from march 3 meeting",
                None,
                None,
            ),
            (
                "sam and priya wed saturday 2pm",
                "sam and priya wed",
                None,
                Some(7),
            ),
            (
                "report due friday, monday call bank",
                "report, monday call bank",
                None,
                Some(6),
            ),
        ] {
            let due = due.map(|day| date(2026, 11, day));
            let r = parsed(line);
            if (r.title.as_str(), r.recurrence.as_deref(), r.due_on) != (title, rule, due) {
                wrong.push(format!("{line}: {r:?}"));
            }
            let (event, repeat) = event_line(line, TUESDAY, None, &[]);
            let day = due.filter(|_| rule.is_none());
            if (event.title.as_str(), repeat.as_deref(), event.due_on) != (title, rule, day) {
                wrong.push(format!("{line} as an event: {event:?} {repeat:?}"));
            }
        }
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    }

    #[test]
    fn a_repeat_with_another_due_day_keeps_its_weekday() {
        let r = parsed("bins every tue tomorrow");
        assert_eq!(r.due_on, Some(date(2026, 11, 4)));
        assert_eq!(r.recurrence.as_deref(), Some("FREQ=WEEKLY;BYDAY=TU"));
    }

    #[test]
    fn an_at_sign_names_a_project_before_it_names_a_place() {
        let cases: [(&str, &str, Option<usize>, Option<&str>); 8] = [
            ("Email Bob @work", "Email Bob", Some(0), None),
            (
                "Email Bob @Work about the invoice",
                "Email Bob about the invoice",
                Some(0),
                None,
            ),
            ("Buy tiles @home-renovation", "Buy tiles", Some(1), None),
            ("Buy tiles @ Home Renovation", "Buy tiles", Some(1), None),
            (
                "Meet Sam @ the office tomorrow #work",
                "Meet Sam",
                Some(0),
                Some("the office"),
            ),
            (
                "Tidy @home, then rest",
                "Tidy, then rest",
                None,
                Some("home"),
            ),
            (
                "Coffee @ Workshop Cafe",
                "Coffee",
                None,
                Some("Workshop Cafe"),
            ),
            (
                "Email sam@aquamarine.test",
                "Email sam@aquamarine.test",
                None,
                None,
            ),
        ];
        for (line, title, project, place) in cases {
            let r = parsed(line);
            assert_eq!(
                (r.title.as_str(), r.project, r.location.as_deref()),
                (title, project, place),
                "{line}"
            );
        }
    }

    #[test]
    fn another_name_names_a_project_only_when_it_is_no_other_projects() {
        let project = |name: &str, keyword: Option<&str>, others: &[&str]| Project {
            name: name.into(),
            keyword: keyword.map(String::from),
            other_names: others.iter().map(|n| n.to_string()).collect(),
        };
        let projects = [
            project("Home Renovation", None, &["The Loft", "Кухня", "Shed"]),
            project("Garden", None, &["shed", "Plot"]),
            project("Allotment", Some("plot"), &[]),
            project("Loft Club", None, &["Garden"]),
        ];
        for (line, wanted) in [
            ("Buy tiles #the-loft", Some(0)),
            ("Buy tiles @THE-LOFT", Some(0)),
            ("Buy tiles @ the loft", Some(0)),
            ("Buy tiles @ кухня", Some(0)),
            ("Buy tiles #loft", None),
            ("Buy tiles #shed", None),
            ("Buy tiles @ Shed", None),
            ("Buy tiles #garden", Some(1)),
            ("Buy tiles @ garden", Some(1)),
            ("Buy tiles #plot", Some(2)),
        ] {
            let parsed = parse_line(line, TUESDAY, None, &projects);
            assert_eq!(parsed.project, wanted, "{line}");
        }
        for (heading, wanted) in [
            ("The loft!", Context::Project(0)),
            ("Кухня", Context::Project(0)),
            ("Shed", Context::Tag("shed".into())),
            ("Plot", Context::Project(2)),
            ("Garden", Context::Project(1)),
        ] {
            assert_eq!(
                heading_context(heading, &projects),
                Some(wanted),
                "{heading}"
            );
        }
        // store.test.js has the same rows.
        let garden = project("Garden", None, &[]);
        let allotment = project("Allotment", Some("garden"), &["Garden"]);
        let plain = project("Allotment", None, &["Garden"]);
        for (projects, wanted) in [
            ([garden.clone(), allotment.clone()], 0),
            ([allotment, garden.clone()], 0),
            ([plain, garden], 1),
        ] {
            let named = heading_context("Garden", &projects);
            assert_eq!(named, Some(Context::Project(wanted)), "{projects:?}");
        }
    }

    #[test]
    fn priority_words_bangs_and_tags() {
        let r = parsed("Fix the build !high #ci");
        assert_eq!(r.title, "Fix the build");
        assert_eq!(r.priority, 3);
        assert_eq!(r.tags, ["ci"]);
        assert_eq!(parsed("Read !low").priority, 1);
        assert_eq!(parsed("Plan !medium").priority, 2);
        let r = parsed("Run 5k every monday 7am 30m !2 #health");
        assert_eq!((r.title.as_str(), r.priority), ("Run 5k !2", 0));
        assert_eq!(r.scheduled_at, at(2026, 11, 9, 7, 0));
        assert_eq!(parsed("Ship !!!! now").priority, 0);
        let r = parsed("x !!!x !");
        assert_eq!((r.title.as_str(), r.priority), ("x !!!x", 1));
    }

    #[test]
    fn hours_become_minutes_and_the_title_survives() {
        let r = parsed("Deep work 1.5h");
        assert_eq!(r.duration_minutes, Some(90));
        assert_eq!(r.title, "Deep work");
        for line in ["Renovate kitchen 48 hours", "Wait 0 min", "Flight 30h"] {
            let r = parsed(line);
            assert_eq!((r.title.as_str(), r.duration_minutes), (line, None));
        }
        assert_eq!(parsed("tomorrow").title, "tomorrow");
    }

    #[test]
    fn a_for_before_a_length_stays_only_for_the_words_after_it() {
        let mut wrong = Vec::new();
        for (line, title, minutes) in [
            ("pay for 2 hours parking", "pay for parking", 120),
            ("wait for 45 min bus", "wait for bus", 45),
            ("gym for 45 min", "gym", 45),
            ("gym for 45 min #fit", "gym", 45),
            ("gym for 45 min with sam", "gym with sam", 45),
            ("gym for 45 min, bring mat", "gym, bring mat", 45),
            ("gym for 45 min friday 7am", "gym", 45),
            ("gym for 45 min tomorrow", "gym", 45),
            ("gym for 45 min every monday", "gym", 45),
            ("gym for 45 min @ PureGym", "gym", 45),
            ("for 45 min gym", "gym", 45),
            (
                "book room for 2 hours for party",
                "book room for party",
                120,
            ),
        ] {
            let r = parsed(line);
            if (r.title.as_str(), r.duration_minutes) != (title, Some(minutes)) {
                wrong.push(format!("{line}: {r:?}"));
            }
        }
        let r = parsed("rent van for 48 hours");
        if (r.title.as_str(), r.duration_minutes) != ("rent van for 48 hours", None) {
            wrong.push(format!("{r:?}"));
        }
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    }

    #[test]
    fn a_day_word_inside_a_longer_word_stays_in_the_title() {
        let kept = [
            "Review tomorrow's plan",
            "Review tomorrow’s plan",
            "Fix today's build",
            "Prep Friday's standup",
            "Read next week's agenda",
            "Prep every Friday's standup",
            "Pay every month's rent",
            "Ask about TODAY'S list",
            "Pay 2026-02-30",
        ];
        for line in kept {
            let r = parsed(line);
            assert_eq!(
                (r.title.as_str(), r.due_on, r.recurrence),
                (line, None, None),
                "{line}"
            );
        }
        let tomorrow = Some(date(2026, 11, 4));
        let read = [
            ("Call mum tomorrow.", tomorrow),
            ("tomorrow, call mum", tomorrow),
            ("Call mum (tomorrow)", tomorrow),
            ("'call mum tomorrow'", tomorrow),
            ("Call mum TODAY", Some(TUESDAY)),
            ("Call mum tmrw", tomorrow),
            ("Call mum tomorrow at 9:00", tomorrow),
            ("Gym friday", Some(date(2026, 11, 6))),
            ("'gym on friday' she said", Some(date(2026, 11, 6))),
        ];
        for (line, due_on) in read {
            assert_eq!(parsed(line).due_on, due_on, "{line}");
        }
    }

    #[test]
    fn time_ranges_give_a_start_and_a_length() {
        let cases = [
            ("Tutorial 10-11:30am", Some(((10, 0), 90))),
            ("Tutorial 10am-12pm", Some(((10, 0), 120))),
            ("Tutorial 11-1pm", Some(((11, 0), 120))),
            ("Tutorial 11am-1", Some(((11, 0), 120))),
            ("Tutorial from 2pm to 3:30pm", Some(((14, 0), 90))),
            ("Tutorial at 9:00 – 10:30", Some(((9, 0), 90))),
            ("Tutorial 13:15-14:00", Some(((13, 15), 45))),
            ("Tutorial 2:15-3:30", Some(((14, 15), 75))),
            ("Tutorial 12:30-1:30", Some(((12, 30), 60))),
            ("Tutorial 6:00-14:00", Some(((6, 0), 480))),
            ("Night shift 22:00-6:00", Some(((22, 0), 480))),
            ("Tutorial 2 PM - 4 PM", Some(((14, 0), 120))),
            ("Night shift 10pm-2am", Some(((22, 0), 240))),
            ("Read pages 2-4", None),
            ("Call 555-1234", None),
            ("Due 2026-12-01", None),
            ("Tutorial 14-15pm", None),
            ("Tutorial 3pm", None),
        ];
        for (line, expected) in cases {
            let read = time_range(line).map(|(_, clock, minutes)| (clock, minutes));
            assert_eq!(read, expected, "{line}");
        }
    }

    fn texts(text: &str) -> Vec<String> {
        candidates(text).into_iter().map(|c| c.text).collect()
    }

    #[test]
    fn a_paste_becomes_one_task_per_bullet_or_else_per_line() {
        assert_eq!(
            texts("Shopping\n- milk\n- eggs 10m\n* bread #home"),
            ["milk", "eggs 10m", "bread #home"]
        );
        assert_eq!(
            texts("Call mum\n\nBook the car in\n"),
            ["Call mum", "Book the car in"]
        );
        assert_eq!(texts("  - one thing  "), ["one thing"]);
        assert_eq!(texts("a\nb\nc\nd\ne\nf"), ["a", "b", "c", "d", "e", "f"]);
    }

    /// "Weekly" before the thing it describes is part of its name, in a task
    /// and in an event; anywhere else it is the repeat.
    #[test]
    fn a_repeat_word_that_describes_a_noun_stays_in_the_title() {
        let names = [
            "run my weekly review",
            "write the weekly report",
            "wriet teh weekly reprot",
            "weekly review",
            "Monthly invoice to Sam",
            "prep for the monthly all hands",
            "daily standup notes",
            "daily check in",
            "daily call with sam",
            "add a line to my daily note",
            "book the bi-weekly sync",
            "fix the daily-digest email",
            "yearly checkup",
            "daily walk",
            "daily morning walk",
            "daily run 5k",
        ];
        for line in names {
            let task = parsed(line);
            let (event, repeat) = event_line(line, TUESDAY, None, &projects());
            assert_eq!(
                (
                    task.title.as_str(),
                    task.recurrence,
                    event.title.as_str(),
                    repeat
                ),
                (line, None, line, None)
            );
        }
        let repeats = [
            ("rent monthly", "rent", "monthly"),
            ("rent monthly on the 1st", "rent on the 1st", "monthly"),
            ("weekly: water the plants", "water the plants", "weekly"),
            ("take pills daily at 8am", "take pills", "daily"),
            ("daily take vitamins 8am", "take vitamins", "daily"),
            ("weekly clean the bathroom", "clean the bathroom", "weekly"),
            ("weekly water plants", "water plants", "weekly"),
            (
                "water plants weekly please",
                "water plants please",
                "weekly",
            ),
            ("take meds daily morning", "take meds morning", "daily"),
            ("yoga daily evening", "yoga evening", "daily"),
            ("pay rent monthly online", "pay rent online", "monthly"),
            ("daily meds 8am", "meds", "daily"),
            ("8am daily meds", "meds", "daily"),
            ("daily walk 7am", "walk", "daily"),
            ("weekly review every week", "weekly review", "weekly"),
            ("weekly review every friday", "weekly review", "weekly"),
            ("weekly review every friday 4pm", "weekly review", "weekly"),
            ("weekly review every week 4pm", "weekly review", "weekly"),
        ];
        for (line, title, repeat) in repeats {
            let r = parsed(line);
            assert_eq!(
                (r.title.as_str(), r.recurrence.as_deref()),
                (title, Some(repeat)),
                "{line}"
            );
        }
        let once = [
            ("weekly review friday 4pm", "weekly review"),
            ("weekly therapy 4pm thursday", "weekly therapy"),
            ("weekly review 12 dec 4pm", "weekly review"),
            ("weekly review tomorow 4pm", "weekly review"),
            ("monthly report friday", "monthly report"),
            ("monthly rent due 1st", "monthly rent"),
            ("daily mail article friday", "daily mail article"),
            ("friday 4pm weekly review", "weekly review"),
        ];
        for (line, title) in once {
            let r = parsed(line);
            assert_eq!(
                (r.title.as_str(), r.recurrence, r.due_on.is_some()),
                (title, None, true),
                "{line}"
            );
        }
        let (event, repeat) = event_line("weekly review fridays 4pm", TUESDAY, None, &projects());
        assert_eq!(event.title, "weekly review");
        assert_eq!(repeat.as_deref(), Some("FREQ=WEEKLY;BYDAY=FR"));
    }

    #[test]
    fn words_that_ask_for_a_reminder_are_not_in_the_title() {
        let cases = [
            ("remind me to call the venue", "call the venue"),
            ("remind me tomorrow to call the venue", "call the venue"),
            ("Remind me to call the venue tomorrow", "Call the venue"),
            ("tomorrow remind me to call the venue", "call the venue"),
            (
                "remind me on friday at 3pm to call the venue",
                "call the venue",
            ),
            ("pls remind me to call the venue", "call the venue"),
            ("can you remind me to call the venue", "call the venue"),
            ("remind me 2 call the venue", "call the venue"),
            ("remnd me to call the venue", "call the venue"),
            ("remind me: call the venue", "call the venue"),
            ("reminder to call the venue", "call the venue"),
            ("Reminder: call the venue", "Call the venue"),
            ("remember to call the venue", "call the venue"),
            ("i need to remember to call the venue", "call the venue"),
            ("remeber to call the venue", "call the venue"),
            ("don't forget to call the venue", "call the venue"),
            ("dont forget to call the venue", "call the venue"),
            ("Don’t forget to call the venue", "Call the venue"),
            ("do not forget tomorrow to call the venue", "call the venue"),
            ("remind me to call mum sundays", "call mum sundays"),
            // What to do is not said, or is the remembering.
            ("remind me to", "remind me to"),
            ("remember the milk", "remember the milk"),
            ("don't forget the milk", "don't forget the milk"),
            ("remind me that sam is away", "remind me that sam is away"),
            (
                "remind sam to call the venue",
                "remind sam to call the venue",
            ),
            (
                "set a reminder to call the venue",
                "set a reminder to call the venue",
            ),
        ];
        for (line, title) in cases {
            assert_eq!(parsed(line).title, title, "{line}");
        }
        assert_eq!(
            parsed("remind me tomorrow to call the venue").due_on,
            Some(date(2026, 11, 4))
        );
    }

    #[test]
    fn a_checklist_line_gives_its_words_without_the_box() {
        let cases = [
            ("- [ ] check the bundle", "check the bundle"),
            ("* [x] check the bundle", "check the bundle"),
            ("1. [ ] check the bundle", "check the bundle"),
            ("  - [ ] ask Sam", "ask Sam"),
            ("\t- [ ] ask Sam", "ask Sam"),
            ("[ ] ask Sam", "ask Sam"),
            ("- [ ] - [ ] ask Sam", "ask Sam"),
            ("- [ ] [ ] ask Sam", "ask Sam"),
            ("- see [ ] later", "see [ ] later"),
            (
                "- [link](https://example.com) docs",
                "[link](https://example.com) docs",
            ),
        ];
        for (line, title) in cases {
            assert_eq!(texts(&format!("Release\n{line}")), [title], "{line:?}");
        }
    }
}
