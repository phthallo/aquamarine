//! The quick-add parser: what a line typed as a task names (its day, time,
//! length, priority, tags, project, repeat and place), and how a pasted
//! list splits into task lines. Pure: the caller supplies today, the
//! workspace's projects, and turns the wall-clock time into its own zone.
use std::ops::Range;
use std::sync::LazyLock;

use chrono::{Datelike, Days, Months, NaiveDate, NaiveDateTime, NaiveTime};
use regex::{Captures, Regex};

use crate::typo::{self, WEEKDAYS};

/// Ruby's `\s` and `\d`, which are ASCII-only.
const S: &str = r"[\t\n\x0B\x0C\r ]";
const D: &str = "[0-9]";

struct Patterns {
    every_weekday: Regex,
    repeat: Regex,
    meridiem: Regex,
    clock: Regex,
    minutes: Regex,
    hours: Regex,
    priority_word: Regex,
    bangs: Regex,
    hashtag: Regex,
    iso_date: Regex,
    relative_day: Regex,
    weekday: Regex,
    typo_day: Regex,
    next_week: Regex,
    day_of_month: Regex,
    place: Regex,
    bullet: Regex,
}

/// `CaptureParser`'s patterns, in the order it applies them. Ruby's `^` is
/// always a line anchor, hence `(?m)`.
static PATTERNS: LazyLock<Patterns> = LazyLock::new(|| {
    let days = WEEKDAYS.join("|");
    let re = |pattern: String| Regex::new(&pattern).expect("a valid pattern");
    Patterns {
        every_weekday: re(format!(r"(?mi)\bevery{S}+({days})s?\b")),
        repeat: re(format!(
            r"(?mi)\b(?:every{S}+(day|weekday|week|month)|(daily|weekdays|weekly|monthly))\b"
        )),
        meridiem: re(format!(
            r"(?mi)\b(?:at{S}+)?({D}{{1,2}})(?::({D}{{2}}))?{S}?(am|pm)\b"
        )),
        clock: re(format!(r"(?mi)\bat{S}+({D}{{1,2}}):({D}{{2}})\b")),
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
        iso_date: re(format!(r"(?m)\b({D}{{4}}-{D}{{2}}-{D}{{2}})\b")),
        relative_day: re(r"(?mi)\b(today|tomorrow|tmr|tmrw)\b".to_string()),
        weekday: re(format!(r"(?mi)\b(?:on{S}+|next{S}+)?({days})\b")),
        typo_day: re(format!(r"(?mi)\b(?:on{S}+|next{S}+)?(2?[a-z]{{3,}})\b")),
        next_week: re(r"(?mi)\bnext week\b".to_string()),
        day_of_month: re(format!(
            r"(?mi)\b(?:by|due){S}+({D}{{1,2}})(?:st|nd|rd|th)?\b"
        )),
        place: re(format!(r"(?m)(?:^|{S})@{S}?([^,]+)")),
        bullet: re(format!(r"(?i)\A{S}*(?:[-*•]|{D}+[.)]|\[ \]|\[x\]){S}+")),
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
}

/// What a task line names. `scheduled_at` is wall-clock time; `project` is
/// an index into the projects the line was parsed with.
#[derive(Debug, PartialEq)]
pub struct Parsed {
    pub due_on: Option<NaiveDate>,
    pub scheduled_at: Option<NaiveDateTime>,
    pub duration_minutes: Option<i64>,
    pub priority: i64,
    pub tags: Vec<String>,
    pub project: Option<usize>,
    pub recurrence: Option<&'static str>,
    pub location: Option<String>,
    pub title: String,
}

/// `CaptureParser#parse`.
pub fn parse_line(line: &str, today: NaiveDate, projects: &[Project]) -> Parsed {
    let p = &*PATTERNS;
    let mut r = Parsed {
        due_on: None,
        scheduled_at: None,
        duration_minutes: None,
        priority: 0,
        tags: Vec::new(),
        project: None,
        recurrence: None,
        location: None,
        title: String::new(),
    };
    let mut clock: Option<(u32, u32)> = None;
    let number = |text: &str| text.parse::<u32>().unwrap_or(0);

    let title = remove(line, &p.every_weekday, |c| {
        if possessive(line, c.get(0).expect("group 0").end()) {
            return false;
        }
        let Some(day) = next_weekday(today, &c[1].to_lowercase()) else {
            return false;
        };
        r.recurrence = Some("weekly");
        r.due_on = Some(day);
        true
    });
    let source = title.clone();
    let title = remove(&title, &p.repeat, |c| {
        if possessive(&source, c.get(0).expect("group 0").end()) {
            return false;
        }
        let word = c.get(1).or(c.get(2)).map_or("", |m| m.as_str());
        r.recurrence = repeat(&word.to_lowercase());
        true
    });
    let title = remove(&title, &p.meridiem, |c| {
        let hour = number(&c[1]) % 12;
        let pm = c[3].eq_ignore_ascii_case("pm");
        let minute = c.get(2).map_or(0, |m| number(m.as_str()));
        if minute > 59 {
            return false;
        }
        clock = Some((if pm { hour + 12 } else { hour }, minute));
        true
    });
    // "at 25:00" is not a time: it stays in the title and schedules nothing.
    let title = remove(&title, &p.clock, |c| {
        let (hour, minute) = (number(&c[1]), number(&c[2]));
        let valid = matches!((hour, minute), (24, 0) | (0..=23, 0..=59));
        if valid {
            clock = Some((hour, minute));
        }
        valid
    });
    // A length a task cannot have ("48 hours") stays in the title.
    let mut length = |minutes: i64| -> bool {
        let valid = (1..=1440).contains(&minutes);
        if valid {
            r.duration_minutes = Some(minutes);
        }
        valid
    };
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
        let lower = word.to_lowercase();
        match projects.iter().position(|project| {
            project.keyword.as_deref() == Some(lower.as_str())
                || project.name.to_lowercase().replace(' ', "-") == lower
        }) {
            Some(index) => r.project = Some(index),
            None => r.tags.push(word.to_string()),
        }
        true
    });
    let title = remove(&title, &p.iso_date, |c| {
        r.due_on = NaiveDate::parse_from_str(&c[1], "%Y-%m-%d").ok();
        true
    });
    let source = title.clone();
    let title = remove(&title, &p.relative_day, |c| {
        if possessive(&source, c.get(0).expect("group 0").end()) {
            return false;
        }
        r.due_on = Some(if c[1].to_lowercase() == "today" {
            today
        } else {
            today + Days::new(1)
        });
        true
    });
    let source = title.clone();
    let title = remove(&title, &p.weekday, |c| {
        if possessive(&source, c.get(0).expect("group 0").end()) {
            return false;
        }
        let Some(day) = next_weekday(today, &c[1].to_lowercase()) else {
            return false;
        };
        r.due_on = Some(day);
        true
    });
    // "tomorow", "fridy": only when no day was written correctly.
    let source = title.clone();
    let title = remove(&title, &p.typo_day, |c| {
        if r.due_on.is_some() || possessive(&source, c.get(0).expect("group 0").end()) {
            return false;
        }
        r.due_on = match typo::day(&c[1].to_lowercase()) {
            Some("tomorrow") => Some(today + Days::new(1)),
            Some(day) => next_weekday(today, day),
            None => return false,
        };
        true
    });
    let source = title.clone();
    let title = remove(&title, &p.next_week, |c| {
        if possessive(&source, c.get(0).expect("group 0").end()) {
            return false;
        }
        let monday = today - Days::new(today.weekday().num_days_from_monday().into());
        r.due_on = Some(monday + Days::new(7));
        true
    });
    let title = remove(&title, &p.day_of_month, |c| {
        r.due_on = Some(day_of_month(today, number(&c[1])));
        true
    });
    // The place runs to the end of the line or a comma, so it goes last.
    let title = remove(&title, &p.place, |c| {
        r.location = Some(strip(&c[1]).to_string());
        true
    });

    if let Some((hour, minute)) = clock {
        let day = r.due_on.unwrap_or(today);
        r.scheduled_at = match (hour, minute) {
            (24, 0) => day.succ_opt().map(|next| next.and_time(NaiveTime::MIN)),
            _ => day.and_hms_opt(hour, minute, 0),
        };
    }
    let squeezed = squeeze_spaces(&title);
    let trimmed = strip(&squeezed);
    r.title = if blank(trimmed) {
        strip(line).to_string()
    } else {
        trimmed.to_string()
    };
    r
}

/// "10-11:30am", "from 2pm to 3:30pm", "at 9:00 - 10:30".
static TIME_RANGE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)\b(?:(?:from|at){S}+)?({D}{{1,2}})(?::({D}{{2}}))?{S}?(am|pm)?{S}*(?:-|–|—|to){S}*({D}{{1,2}})(?::({D}{{2}}))?{S}?(am|pm)?\b"
    ))
    .expect("a valid pattern")
});

/// The first time range in `text`: where it is, its start on the clock and
/// its length in minutes. One "am" or "pm" covers both ends when that puts
/// the end after the start ("10-11:30am", "11am-1"); without either, both
/// ends need minutes ("9:00-10:30"), so "pages 2-4" is not a range.
pub fn time_range(text: &str) -> Option<(Range<usize>, (u32, u32), i64)> {
    TIME_RANGE.captures_iter(text).find_map(|c| {
        let number = |at: usize| c.get(at).and_then(|m| m.as_str().parse::<u32>().ok());
        let pm = |at: usize| c.get(at).map(|m| m.as_str().eq_ignore_ascii_case("pm"));
        let (from_hour, to_hour) = (number(1)?, number(4)?);
        let (from_minute, to_minute) = (number(2), number(5));
        if from_minute.unwrap_or(0) > 59 || to_minute.unwrap_or(0) > 59 {
            return None;
        }
        let on_dial = |hour: u32| (1..=12).contains(&hour);
        let at = |hour: u32, minute: Option<u32>, pm: bool| {
            i64::from((hour % 12 + if pm { 12 } else { 0 }) * 60 + minute.unwrap_or(0))
        };
        let (start, mut end) = match (pm(3), pm(6)) {
            (None, None) => {
                if from_minute.is_none() || to_minute.is_none() || from_hour > 23 || to_hour > 24 {
                    return None;
                }
                (
                    i64::from(from_hour * 60 + from_minute.unwrap_or(0)),
                    i64::from(to_hour * 60 + to_minute.unwrap_or(0)),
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
        Some((c.get(0)?.range(), clock, end - start))
    })
}

/// Whether the word ending at `at` goes on with an apostrophe and a letter,
/// as in "tomorrow's": part of a longer word, so not a day.
fn possessive(text: &str, at: usize) -> bool {
    let mut rest = text[at..].chars();
    matches!(rest.next(), Some('\'' | '’')) && rest.next().is_some_and(char::is_alphabetic)
}

/// `CaptureParser::REPEATS`.
fn repeat(word: &str) -> Option<&'static str> {
    match word {
        "day" | "daily" => Some("daily"),
        "weekday" | "weekdays" => Some("weekdays"),
        "week" | "weekly" => Some("weekly"),
        "month" | "monthly" => Some("monthly"),
        _ => None,
    }
}

/// The next such weekday after today, a week on when it is today.
fn next_weekday(today: NaiveDate, name: &str) -> Option<NaiveDate> {
    let target = WEEKDAYS.iter().position(|day| *day == name)? as u64;
    let from_monday = u64::from(today.weekday().num_days_from_monday());
    let ahead = (target + 7 - from_monday) % 7;
    Some(today + Days::new(if ahead == 0 { 7 } else { ahead }))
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

/// What a heading gives the tasks under it: the project it names, by name
/// or keyword (an index into `projects`), or else a tag of its words.
#[derive(Debug, PartialEq)]
pub enum Context {
    Project(usize),
    Tag(String),
}

pub fn heading_context(heading: &str, projects: &[Project]) -> Option<Context> {
    let slug = tag_slug(heading);
    let lower = heading.to_lowercase();
    let named = projects.iter().position(|project| {
        project.name.to_lowercase() == lower
            || (!slug.is_empty()
                && (project.keyword.as_deref() == Some(slug.as_str())
                    || tag_slug(&project.name) == slug))
    });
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
