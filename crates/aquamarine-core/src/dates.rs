//! The quick-add parser: what a line typed as a task names (its day, time,
//! length, priority, tags, project, repeat and place), and how a pasted
//! list splits into task lines. Pure: the caller supplies today, the
//! workspace's projects, and turns the wall-clock time into its own zone.
//! Days and times are read by `phrases`, which note suggestions use too.
use std::ops::Range;
use std::sync::LazyLock;

use chrono::{Datelike, Months, NaiveDate, NaiveDateTime, NaiveTime};
use regex::{Captures, Regex};

use crate::recurrence;
use crate::typo::WEEKDAYS;

pub mod intent;
mod lead;
mod past;
mod phrases;
pub mod run_line;
mod search;

pub use phrases::{DateOrder, DatePhrase, DayKind, phrases};
use phrases::{possessive, weekday_from};
pub use search::{DayPattern, daily_title_matches, day_patterns};

/// Ruby's `\s` and `\d`, which are ASCII-only.
const S: &str = r"[\t\n\x0B\x0C\r ]";
const D: &str = "[0-9]";

struct Patterns {
    every_weekday: Regex,
    repeat: Regex,
    midnight: Regex,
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
    let days = WEEKDAYS.join("|");
    let re = |pattern: String| Regex::new(&pattern).expect("a valid pattern");
    Patterns {
        every_weekday: re(format!(r"(?mi)\bevery{S}+({days})s?\b")),
        repeat: re(format!(
            r"(?mi)\b(?:every{S}+(day|weekday|week|month)|(daily|weekdays|weekly|monthly))\b"
        )),
        midnight: re(format!(r"(?mi)\bat{S}+24:00\b")),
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

/// `CaptureParser#parse`. `order` is how the user writes numeric dates.
pub fn parse_line(
    line: &str,
    today: NaiveDate,
    order: Option<DateOrder>,
    projects: &[Project],
) -> Parsed {
    parse_rest(line, today, order, projects, false)
}

/// `parse_line` of a line whose repeat may be read, and taken out, already.
fn parse_rest(
    line: &str,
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
        priority: 0,
        tags: Vec::new(),
        project: None,
        recurrence: None,
        location: None,
        title: String::new(),
    };
    let number = |text: &str| text.parse::<u32>().unwrap_or(0);

    let title = remove(line, &p.every_weekday, |c| {
        if possessive(line, c.get(0).expect("group 0").end()) {
            return false;
        }
        let Some(day) = weekday_from(today, &c[1].to_lowercase(), true) else {
            return false;
        };
        r.recurrence = Some("weekly");
        r.due_on = Some(day);
        true
    });
    let source = title.clone();
    let title = remove(&title, &p.repeat, |c| {
        // "Weekly review every friday 4pm" has its repeat already.
        if repeated || r.recurrence.is_some() {
            return false;
        }
        let whole = c.get(0).expect("group 0");
        if possessive(&source, whole.end()) || recurrence::part_of_name(&source, &whole.range()) {
            return false;
        }
        let word = c.get(1).or(c.get(2)).map_or("", |m| m.as_str());
        r.recurrence = repeat(&word.to_lowercase());
        true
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
    let (title, day, clock) = day_and_time(&title, today, order);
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
        let place = strip(&c[1]);
        match projects
            .iter()
            .position(|project| project.name.to_lowercase() == place.to_lowercase())
        {
            Some(index) => r.project = Some(index),
            None => r.location = Some(place.to_string()),
        }
        true
    });

    // A time with no day is today's; a day with a time is both. 24:00 is
    // 00:00 of the next day, which the due day follows.
    let mut day = r.due_on.unwrap_or(today);
    if midnight && clock.is_none() {
        day = day.succ_opt().unwrap_or(day);
        r.due_on = r.due_on.map(|_| day);
    }
    r.scheduled_at = clock
        .or(midnight.then_some(NaiveTime::MIN))
        .map(|time| day.and_time(time));
    let squeezed = squeeze_spaces(&title);
    let trimmed = strip(&squeezed);
    let asked = without_reminder(trimmed);
    let trimmed = asked.as_deref().unwrap_or(trimmed);
    r.title = if blank(trimmed) {
        strip(line).to_string()
    } else {
        trimmed.to_string()
    };
    r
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
    let mut text = line.to_string();
    let mut repeat = None;
    // Whether `text` holds a date or time written here, not by the person.
    let mut dated = false;
    if let Some(phrase) = recurrence::title_phrase(line, today) {
        text = phrase.rest;
        // Read below as the event's day.
        if let Some(start) = phrase.start {
            text.push_str(&format!(" {start}"));
            dated = true;
        }
        repeat = Some(phrase.rule.to_string());
    }
    let found = phrases::adjacent(&text, today, order);
    let time = found.iter().find(|p| p.time.is_some());
    let own = past::own_day(&text, today, &found);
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
    let mut parsed = parse_rest(&text, today, order, projects, repeat.is_some());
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
    if parsed.title.is_empty() || dated && parsed.title == strip(&text) {
        parsed.title = strip(line).to_string();
    }
    if length.is_some() {
        parsed.duration_minutes = length;
    }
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

/// The day and the time a task line names, and the line without them. Of
/// several days the first written correctly wins, and a misspelt one
/// ("fridy") counts only when there is none; the time is the day's own, or
/// else the first one in the line.
fn day_and_time(
    text: &str,
    today: NaiveDate,
    order: Option<DateOrder>,
) -> (String, Option<NaiveDate>, Option<NaiveTime>) {
    let found = phrases::adjacent(text, today, order);
    let day = found
        .iter()
        .filter(|f| f.date.is_some())
        .min_by_key(|f| f.typo);
    // "dinner last night 7pm": the time is not today's, and a task is not
    // planned for a day already gone.
    if day.is_none() && past::own_day(text, today, &found).is_some() {
        return (text.to_string(), None, None);
    }
    let time = day
        .filter(|d| d.time.is_some())
        .or_else(|| found.iter().find(|f| f.time.is_some()));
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
    (rest, day.and_then(|d| d.date), time.and_then(|t| t.time))
}

/// The project a "#word" or "@word" names: by keyword, or by its name with
/// spaces as "-".
fn project_named(word: &str, projects: &[Project]) -> Option<usize> {
    let lower = word.to_lowercase();
    projects.iter().position(|project| {
        project.keyword.as_deref() == Some(lower.as_str())
            || project.name.to_lowercase().replace(' ', "-") == lower
    })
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
            },
            Project {
                name: "Home Renovation".into(),
                keyword: None,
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

    #[test]
    fn one_line_gives_duration_priority_tags_project_and_date() {
        let r = parsed("Write the notes 45m !! #work #writing tomorrow");
        assert_eq!(r.title, "Write the notes");
        assert_eq!(r.duration_minutes, Some(45));
        assert_eq!(r.priority, 2);
        assert_eq!(r.project, Some(0));
        assert_eq!(r.tags, ["writing"]);
        assert_eq!(r.due_on, Some(date(2026, 11, 4)));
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

    /// "The other night" names no day, so none is guessed, and a task is
    /// never due on a day already gone. The words stay in the title.
    #[test]
    fn a_time_that_goes_with_a_past_day_is_not_put_today() {
        let event = |line: &str| event_line(line, TUESDAY, None, &[]).0;
        let task = |line: &str| parsed(line);
        let kept = [
            event("dinner with sam the other night 7pm"),
            event("dinner with sam teh othr nite 7-9pm"),
            task("dinner with sam the other night 7pm"),
            task("dinner with sam last night 7pm"),
            task("dinner with sam yesteday evening at 7pm"),
            task("dinner with sam last night from 7 to 9pm"),
        ];
        for r in kept {
            assert_eq!((r.due_on, r.scheduled_at), (None, None), "{}", r.title);
            assert!(r.title.contains('7'), "{}", r.title);
        }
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

    #[test]
    fn a_numeric_date_needs_the_users_order_when_either_part_could_be_the_month() {
        let read = |line: &str, order| parse_line(line, TUESDAY, order, &[]).due_on;
        assert_eq!(read("Rent 11/20", None), Some(date(2026, 11, 20)));
        assert_eq!(read("Rent 20/11", None), Some(date(2026, 11, 20)));
        assert_eq!(read("Rent 4/5", None), None);
        assert_eq!(
            read("Rent 4/5", Some(DateOrder::DayMonth)),
            Some(date(2027, 5, 4))
        );
        assert_eq!(
            read("Rent 4/5", Some(DateOrder::MonthDay)),
            Some(date(2027, 4, 5))
        );
        assert_eq!(parsed("Bake 1/2 cup").title, "Bake 1/2 cup");
    }

    #[test]
    fn clock_times_people_write() {
        let cases = [
            ("Standup at 9:30", "Standup", at(2026, 11, 3, 9, 30)),
            ("Lunch 12am", "Lunch", at(2026, 11, 3, 0, 0)),
            ("Lunch at noon", "Lunch", at(2026, 11, 3, 12, 0)),
            ("Coffee 3ish", "Coffee", at(2026, 11, 3, 15, 0)),
            ("Call at 2:30", "Call", at(2026, 11, 3, 14, 30)),
            ("Late at 24:00", "Late", at(2026, 11, 4, 0, 0)),
            ("Workshop 2-4pm", "Workshop", at(2026, 11, 3, 14, 0)),
        ];
        for (line, title, when) in cases {
            let r = parsed(line);
            assert_eq!((r.title.as_str(), r.scheduled_at), (title, when), "{line}");
        }
        for line in [
            "Late at 24:30",
            "Late at 25:00",
            "Late at 9:75",
            "Late 13pm",
        ] {
            let r = parsed(line);
            assert_eq!((r.title.as_str(), r.scheduled_at), (line, None));
        }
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

    #[test]
    fn every_weekday_name_repeats_weekly_from_the_first_such_day() {
        let r = parsed("Gym every monday");
        assert_eq!(r.title, "Gym");
        assert_eq!(r.recurrence, Some("weekly"));
        assert_eq!(r.due_on, Some(date(2026, 11, 9)));
        assert_eq!(parsed("Gym every tuesday").due_on, Some(date(2026, 11, 3)));
        assert_eq!(parsed("Stretch every day").recurrence, Some("daily"));
        assert_eq!(parsed("Standup every weekday").recurrence, Some("weekdays"));
        assert_eq!(parsed("Rent monthly").recurrence, Some("monthly"));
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
            ("weekly: water the plants", ": water the plants", "weekly"),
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
                (r.title.as_str(), r.recurrence),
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
