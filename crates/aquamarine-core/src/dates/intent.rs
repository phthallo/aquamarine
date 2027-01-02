//! What a line typed into the composer is for, as ranked readings: a task,
//! an event, a routine, a workflow, a task filter or a move of many tasks.
//! The server's `/parse` and the device (crates/aquamarine-wasm) answer
//! from this code, so both read a line the same way; `intent_cases.json` is
//! the table both sides are tested with.
//!
//! Every reading carries a score from 0 to 100. Close readings are all
//! kept, highest first, for the composer to offer as choices; the task
//! reading is always among them. Days and times are wall-clock on the
//! member's calendar: the caller passes today in the member's zone and
//! turns times into instants itself.
use std::ops::Range;
use std::sync::LazyLock;

use chrono::{Datelike, Days, Months, NaiveDate, NaiveDateTime, NaiveTime, Weekday};
use regex::{Captures, Regex};
use serde::{Deserialize, Serialize};

use super::past;
use super::phrases::{adjacent, day_name, is_question, moves, weekday_from};
use super::{
    Candidate, DateOrder, DayKind, Parsed, candidates, change, event_line, lead, parse_candidate,
    parse_line, phrases, strip,
};
use crate::recurrence::{self, Freq};
use crate::typo;

/// A project a line can name, by its id.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Project {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub keyword: Option<String>,
    #[serde(default)]
    pub other_names: Vec<String>,
}

/// Where a line is read: today on the member's calendar, how they write
/// numeric dates, and the workspace's active projects.
#[derive(Clone, Copy)]
pub struct Settings<'a> {
    pub today: NaiveDate,
    pub order: Option<DateOrder>,
    pub projects: &'a [Project],
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Reading {
    pub score: u8,
    #[serde(flatten)]
    pub intent: Intent,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Intent {
    /// One task for each line a capture of the text would make, or for each
    /// of the `parts` of a single line that gives several tasks a day each.
    Task {
        tasks: Vec<Task>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        parts: Vec<String>,
    },
    Event(Event),
    /// One event for each of the `parts` of a single line in which every part
    /// reads as an event on a day of its own.
    Events {
        events: Vec<Event>,
        parts: Vec<String>,
    },
    Routine(Routine),
    Workflow(Workflow),
    Filter(Filter),
    BulkMove(BulkMove),
    /// A request to the assistant without a question mark, such as "summarise
    /// my week", or a line that says something existing changed.
    Ask,
    /// An event with something else written after it, for the journal, where
    /// the AI makes each thing out of it.
    Journal,
}

impl Intent {
    fn rank(&self) -> u8 {
        match self {
            Intent::Task { .. } => 0,
            Intent::Event(_) | Intent::Events { .. } => 1,
            Intent::Routine(_) => 2,
            Intent::Workflow(_) => 3,
            Intent::Filter(_) => 4,
            Intent::BulkMove(_) => 5,
            Intent::Ask => 6,
            Intent::Journal => 7,
        }
    }
}

/// A task line as quick add reads it. `scheduled_at` is wall-clock time,
/// YYYY-MM-DDTHH:MM.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Task {
    pub title: String,
    pub due_on: Option<String>,
    pub scheduled_at: Option<String>,
    pub duration_minutes: Option<i64>,
    pub priority: i64,
    pub tags: Vec<String>,
    pub project_id: Option<String>,
    pub recurrence: Option<String>,
    pub location: Option<String>,
    /// The other sentences of its line, as written.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

/// An event's title as the event editor reads it. `time` is HH:MM; an
/// event with none is all day. `repeat` is an RRULE.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Event {
    pub title: String,
    pub date: Option<String>,
    pub time: Option<String>,
    pub duration_minutes: Option<i64>,
    pub repeat: Option<String>,
    pub location: Option<String>,
    pub tags: Vec<String>,
    pub project_id: Option<String>,
    /// The other sentences of its line, as written.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

/// A routine's name, the days it is due ("daily", "weekdays" or day codes
/// such as "MO,WE"), its time and its steps.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Routine {
    pub name: String,
    pub days: Option<String>,
    pub time: Option<String>,
    pub steps: Vec<Step>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Step {
    pub name: String,
    pub minutes: Option<i64>,
}

/// A workflow's start in the fields the workflow form takes, and the rest
/// of the line as its instructions.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Workflow {
    pub start: Start,
    pub instructions: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Start {
    /// `days`: "daily", "weekdays" or day codes; `run_at`: HH:MM.
    Schedule {
        days: String,
        run_at: Option<String>,
    },
    Interval {
        every_hours: i64,
    },
    /// `on_record`: Task, CalendarEvent or Page; `on_action`: created,
    /// updated, deleted, or completed for a task.
    Change {
        on_record: &'static str,
        on_action: &'static str,
    },
}

/// Which records to show. For tasks the fields are those of the task
/// filter: `status` is open, all, inbox, planned or done; `from` and `to`
/// are YYYY-MM-DD, both inclusive; `priority` is the lowest one shown.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Filter {
    pub record: &'static str,
    pub status: &'static str,
    pub tag: Option<String>,
    pub project_id: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub priority: i64,
    pub text: Option<String>,
}

/// The tasks `filter` finds, moved to a day, a project, or by a number of
/// days.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BulkMove {
    pub filter: Filter,
    pub to_due_on: Option<String>,
    pub to_project_id: Option<String>,
    pub shift_days: Option<i64>,
}

/// The most a line scores that tells what happened: no reading of it is
/// picked over the journal.
const PROSE: u8 = 60;

/// The least that a reading picked over the journal scores.
const SURE: u8 = 70;

/// The score of an event whose day is when something is due ("meeting notes by
/// friday"): the task takes its place.
const DUE: u8 = 64;

/// The score of a reading that only the AI can act on, over every other. The
/// others keep theirs, for a member without the AI.
const FOR_AI: u8 = 90;

/// The most words of a line that is looked through for a change or for what
/// follows an event.
const LONGEST: usize = 100;

/// The most words a part of a long line has before the line reads as prose.
const LONG_PART: usize = 8;

/// The readings of `text`, highest score first. Blank text has none. A task or
/// an event of several sentences is named by the one that gives its day, and
/// has the others as its notes.
pub fn readings(text: &str, s: &Settings) -> Vec<Reading> {
    let text = strip(text);
    let mut out = whole_readings(text, s);
    if let [line] = candidates(text).as_slice()
        && let Some(cut) = Cut::of(&line.text, s)
    {
        cut.apply(&mut out, s);
    }
    out
}

/// A line of several sentences.
struct Cut<'a> {
    /// The sentence that names the task or event.
    head: &'a str,
    notes: String,
    /// The head names a day ahead.
    own_day: bool,
    /// So does another sentence, whose time and place are not the head's.
    other_day: bool,
}

impl<'a> Cut<'a> {
    fn of(text: &'a str, s: &Settings) -> Option<Self> {
        let parts = change::sentences(text, &adjacent(text, s.today, s.order));
        if parts.len() < 2 {
            return None;
        }
        let days: Vec<Option<Task>> = parts
            .iter()
            .map(|at| deadline(text[at.clone()].trim_end_matches(['.', '!']), s))
            .collect();
        // "Need to see the dentist. Friday 3pm works" is not named "works".
        let names = |(i, task): (usize, &Option<Task>)| {
            task.as_ref().is_some_and(|task| {
                let title = words(&task.title);
                i == 0 || title.len() > 1 || title.iter().any(|w| is_thing(&w.lower))
            })
        };
        let named = days.iter().enumerate().position(names);
        // Nor is "Friday. Call mum" named "Friday".
        let worded = |at: &Range<usize>| {
            let part = &text[at.clone()];
            let found = adjacent(part, s.today, s.order);
            let dated = |w: &Word| found.iter().any(|p| (p.from..p.to).contains(&w.start));
            !words(part).iter().all(dated)
        };
        let at = named.or_else(|| parts.iter().position(worded));
        let at = at.unwrap_or(0);
        let notes = [&text[..parts[at].start], &text[parts[at].end..]]
            .map(str::trim)
            .join(" ");
        Some(Self {
            head: text[parts[at].clone()].trim_end_matches(['.', '!']),
            notes: notes.trim().to_string(),
            own_day: named.is_some(),
            other_day: days.iter().flatten().count() > 1,
        })
    }

    /// Reads the head by itself where the whole line is picked as a task or an
    /// event and the head is too, with what the other sentences add to it.
    fn apply(&self, out: &mut Vec<Reading>, s: &Settings) {
        let made = |r: &Reading| matches!(r.intent, Intent::Task { .. } | Intent::Event(_));
        let sure = |all: &[Reading]| all.iter().any(|r| made(r) && r.score >= SURE);
        // As a box, so that it is one task.
        let head = (self.own_day && sure(out))
            .then(|| whole_readings(&format!("- [ ] {}", self.head), s))
            .filter(|head| sure(head));
        if let Some(mut head) = head {
            head.retain(made);
            for reading in &mut head {
                self.fill(&mut reading.intent, out);
            }
            out.retain(|r| !made(r));
            out.append(&mut head);
            sort(out);
        }
        for reading in out {
            let notes = Some(self.notes.clone());
            match &mut reading.intent {
                Intent::Task { tasks, parts } if parts.is_empty() => {
                    tasks[0].title = task(self.head, s).title;
                    tasks[0].notes = notes;
                }
                Intent::Event(event) => {
                    event.title = event_fields(self.head, s).0.title;
                    event.notes = notes;
                }
                _ => {}
            }
        }
    }

    /// What the head of the line leaves out and the whole line says.
    fn fill(&self, intent: &mut Intent, whole: &[Reading]) {
        // "Need to fast for 12 hours" is not how long the dentist takes, and
        // "45 min" is.
        let length = |timed: bool| !timed || self.notes.starts_with(|c: char| c.is_ascii_digit());
        match intent {
            Intent::Task { tasks, .. } => {
                let Some(all) = whole.iter().find_map(|r| match &r.intent {
                    Intent::Task { tasks, .. } => tasks.first(),
                    _ => None,
                }) else {
                    return;
                };
                let task = &mut tasks[0];
                task.priority = all.priority;
                task.tags.clone_from(&all.tags);
                task.project_id.clone_from(&all.project_id);
                if self.other_day {
                    return;
                }
                if length(task.scheduled_at.is_some()) {
                    task.duration_minutes = task.duration_minutes.or(all.duration_minutes);
                }
                if let (None, Some(day), Some(at)) =
                    (&task.scheduled_at, &task.due_on, &all.scheduled_at)
                {
                    task.scheduled_at = Some(format!("{day}{}", &at[10..]));
                }
                task.recurrence = task.recurrence.take().or(all.recurrence.clone());
                task.location = task.location.take().or(all.location.clone());
            }
            Intent::Event(event) => {
                let Some(all) = whole.iter().find_map(|r| match &r.intent {
                    Intent::Event(event) => Some(event),
                    _ => None,
                }) else {
                    return;
                };
                event.tags.clone_from(&all.tags);
                event.project_id.clone_from(&all.project_id);
                if self.other_day {
                    return;
                }
                if length(event.time.is_some()) {
                    event.duration_minutes = event.duration_minutes.or(all.duration_minutes);
                }
                event.time = event.time.take().or(all.time.clone());
                event.repeat = event.repeat.take().or(all.repeat.clone());
                event.location = event.location.take().or(all.location.clone());
            }
            _ => {}
        }
    }
}

fn sort(out: &mut [Reading]) {
    out.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then(a.intent.rank().cmp(&b.intent.rank()))
    });
}

/// The readings of `text` with every sentence of it in the title.
fn whole_readings(text: &str, s: &Settings) -> Vec<Reading> {
    if text.is_empty() {
        return Vec::new();
    }
    let lines = candidates(text);
    // A line written as a list item or a task box is always one task.
    let item = lines.len() == 1 && lines[0].text != text;
    let boxed = item
        && text
            .strip_suffix(lines[0].text.as_str())
            .is_some_and(|marker| marker.contains('['));
    let text = line_text(text, &lines);
    let words = words(text);
    let mut out = Vec::new();

    let bulk = if lines.len() == 1 {
        bulk_move(text, &words, s)
    } else {
        None
    };
    let filter = if lines.len() == 1 && bulk.is_none() {
        filter(text, &words, s)
    } else {
        None
    };
    let event = (lines.len() == 1).then(|| event(text, &words, s)).flatten();
    let routine = routine(text, &lines, s);
    let workflow = (lines.len() == 1)
        .then(|| workflow(text, &words, s))
        .flatten();

    let moved = bulk.is_some();

    let mut task_score: i32 = 60;
    let mut tasks = line_tasks(&lines, s);
    if lines.len() > 1 {
        task_score = 70;
    } else if let Some(task) = tasks.first() {
        if task.due_on.is_some()
            || task.scheduled_at.is_some()
            || task.duration_minutes.is_some()
            || task.priority > 0
            || !task.tags.is_empty()
            || task.project_id.is_some()
            || task.recurrence.is_some()
            || task.location.is_some()
        {
            task_score += 10;
        }
        if words.len() > 14 {
            task_score -= 25;
        }
        if is_question(text) {
            task_score -= 30;
        }
    }
    let strongest = [
        bulk.as_ref().map(|r| r.score),
        filter.as_ref().map(|r| r.score),
        routine.as_ref().map(|r| r.score),
        workflow.as_ref().map(|r| r.score),
    ]
    .into_iter()
    .flatten()
    .max()
    .unwrap_or(0);
    let mut event = event;
    if event.as_ref().is_some_and(|e| e.score == DUE) {
        task_score = task_score.max(75);
    }
    if strongest >= 80 {
        task_score -= 35;
        if let Some(e) = event.as_mut() {
            e.score = e.score.saturating_sub(20);
        }
    }
    if event.as_ref().is_some_and(|e| e.score >= 75) {
        task_score -= 10;
    }
    let mut task_score = score(task_score);
    // "Completed tasks" is a search.
    let told = lines.len() == 1 && filter.is_none() && {
        let task = &tasks[0];
        // "Moved all my errands to saturday" does not ask for a move.
        let gone = bulk.is_some() || task.due_on.as_ref().is_some_and(|due| *due < ymd(s.today));
        let day = task.due_on.is_some() && !gone;
        let time = task.scheduled_at.is_some() && !gone;
        // A length alone doesn't make "valve replaced, 1 h" a plan.
        let length = !boxed
            && task.duration_minutes.is_some()
            && task.due_on.is_none()
            && task.scheduled_at.is_none()
            && task.recurrence.is_none()
            && task.priority == 0;
        past::told(text, s.today, day, time, length)
            && (gone || !past::then_plans(text, s.today, &phrases(text, s.today, s.order)))
    };
    let parts = if lines.len() == 1 && !item && !told && strongest < 80 {
        deadlines(text, s)
    } else {
        Vec::new()
    };
    let mut names = Vec::new();
    if !parts.is_empty() {
        let events: Option<Vec<Event>> = parts.iter().map(|(p, _)| dated_event(p, s)).collect();
        // A list of deadlines is long too, but each of its parts is short.
        let prose = words.len() > 14
            && parts
                .iter()
                .any(|(part, _)| self::words(unlabelled(part, s)).len() > LONG_PART);
        task_score = if prose { 55 } else { 80 };
        if let Some(e) = event.as_mut() {
            e.score = e.score.min(PROSE);
        }
        (names, tasks) = parts.into_iter().unzip();
        if let Some(events) = events {
            let parts = names.clone();
            out.push(Reading {
                score: task_score,
                intent: Intent::Events { events, parts },
            });
            task_score = task_score.min(PROSE);
        }
    } else if lines.len() == 1 {
        out.extend(alternatives(text, &tasks[0], task_score, s));
    }
    out.insert(
        0,
        Reading {
            score: task_score,
            intent: Intent::Task {
                tasks,
                parts: names,
            },
        },
    );
    out.extend(
        [event, routine, workflow, filter, bulk]
            .into_iter()
            .flatten(),
    );
    if told {
        for reading in &mut out {
            reading.score = reading.score.min(PROSE);
        }
    }
    if !told
        && lines.len() == 1
        && !item
        && (asks_help(&words) || (out.iter().all(|r| r.score < SURE) && asks(text, &words)))
    {
        for reading in &mut out {
            reading.score = reading.score.min(SURE - 1);
        }
        out.push(Reading {
            score: 80,
            intent: Intent::Ask,
        });
    } else if lines.len() == 1
        && !boxed
        // "Moved all my errands to saturday" says it too.
        && (strongest < 80 || told && moved)
        && words.len() <= LONGEST
        && let Some(intent) = for_ai(text, &words, told, &out, s)
    {
        out.push(Reading {
            score: FOR_AI,
            intent,
        });
    }
    sort(&mut out);
    out
}

/// What a line is for that says something existing changed, or that goes on
/// about something else after its event. `out` is its other readings.
fn for_ai(text: &str, words: &[Word], told: bool, out: &[Reading], s: &Settings) -> Option<Intent> {
    let found = adjacent(text, s.today, s.order);
    let mut days = found.iter().filter_map(|p| p.date).peekable();
    let gone = days.peek().is_some() && days.all(|day| day < s.today)
        || past::own_day(text, s.today, &found).is_some();
    // Prose that no reading is sure of stays in the journal.
    let prose = words.len() > 14 && out.iter().all(|r| r.score < SURE);
    if !(gone || prose || is_question(text) || told && found.is_empty())
        && change::says_changed(text, &found)
    {
        return Some(Intent::Ask);
    }
    if told {
        return None;
    }
    let is_event = |head: &str| {
        event(head, &self::words(head), s).is_some_and(|r| match r.intent {
            Intent::Event(e) if !e.title.is_empty() => {
                r.score == DUE || !past::to_do(head) && (r.score >= 65 || e.time.is_some())
            }
            _ => false,
        })
    };
    let is_dated = |said: &str| dated_event(said, s).is_some();
    change::event_and_more(text, is_event, is_dated).then_some(Intent::Journal)
}

/// The line without its list marker or task box when `text` is one line.
fn line_text<'a>(text: &'a str, lines: &'a [Candidate]) -> &'a str {
    match lines {
        [line] => &line.text,
        _ => text,
    }
}

fn line_tasks(lines: &[Candidate], s: &Settings) -> Vec<Task> {
    lines
        .iter()
        .map(|line| task_of(&parse_candidate(line, s.today, s.order, &core(s)), s))
        .collect()
}

/// One task for each line of `text`, however many days a line names: for
/// `aq add`, which shows nothing before it saves.
pub fn tasks(text: &str, s: &Settings) -> Vec<Task> {
    line_tasks(&candidates(strip(text)), s)
}

/// The ranges of `text` between the matches of `at`, except inside quotes,
/// code, web addresses, brackets, dates and numbers ("jan 12, 2027", "1,000").
fn cut_at(text: &str, at: &Regex, s: &Settings) -> Vec<Range<usize>> {
    static BRACKETS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\([^()]*\)").expect("a valid pattern"));
    let mut kept = past::literal(text);
    kept.extend(BRACKETS.find_iter(text).map(|m| m.range()));
    let dates = adjacent(text, s.today, s.order);
    kept.extend(dates.iter().map(|date| date.from..date.to));
    let digit = |c: Option<char>| c.is_some_and(|c| c.is_ascii_digit());
    let mut out = Vec::new();
    let mut from = 0;
    for m in at.find_iter(text) {
        let number =
            digit(text[..m.start()].chars().last()) && digit(text[m.end()..].chars().next());
        if kept.iter().any(|k| k.contains(&m.start())) || m.as_str() == "," && number {
            continue;
        }
        out.push(from..m.start());
        from = m.end();
    }
    out.push(from..text.len());
    out
}

/// First words of a part that only adds to the part before it.
#[rustfmt::skip]
const TIES: &[&str] = &[
    "not", "or", "but", "if", "unless", "because", "since", "so", "which", "who", "when", "before",
    "after", "until", "till", "except", "excluding", "besides", "apart", "as", "while", "though",
    "although", "whereas", "i", "im", "you", "he", "hes", "she", "shes", "it", "its", "we", "they",
    "theyre", "that", "her", "his", "their",
];

/// Words that name no task by themselves: "starting 12 jan", "ends 12 feb",
/// "remind me thursday", "back 19 jan", "wed and fri".
#[rustfmt::skip]
const BARE: &[&str] = &[
    "start", "starts", "starting", "begin", "begins", "beginning", "end", "ends", "ending",
    "finish", "finishes", "finishing", "stop", "stops", "stopping", "skip", "skipping", "from",
    "to", "up", "through", "thru", "on", "the", "remind", "me", "reminder", "again", "also", "plus",
    "back", "return", "returning", "and", "&",
];

/// Whether a part after the first belongs to the one before it.
fn tied(part: &str, s: &Settings) -> bool {
    let first = words(part).first().is_some_and(|w| {
        let word = w.lower.split(['\'', '’']).next().unwrap_or_default();
        TIES.contains(&word)
    });
    let title = task(part, s).title;
    let title = words(&title);
    let day = |w: &Word| day_name(&w.lower).is_some();
    let bare = |w: &Word| BARE.contains(&w.lower.as_str()) || day(w);
    // "Fri 7am" of "gym mon, wed, fri 7am".
    let last_day = words(part).first().is_some_and(day) && title.first().is_some_and(day);
    first || last_day || !title.is_empty() && title.iter().all(bare)
}

/// Whether `part` goes on about the part before it, given with its title:
/// "call mum friday, sam's flight is monday", or the "fri 7am with ana" of
/// "gym mon, wed, fri 7am with ana". "Friday at gym, monday at work" are two.
fn goes_on(before: &str, done: &str, part: &str, s: &Settings) -> bool {
    let title = task(part, s).title;
    let title = words(&title);
    let on_day = |part: &str| {
        let first = words(part).into_iter().next();
        first.is_some_and(|w| day_name(&w.lower).is_some())
    };
    let says = |w: &Word| matches!(w.lower.as_str(), "is" | "are" | "was" | "were");
    let joins = |w: &Word| matches!(w.lower.as_str(), "for" | "with" | "at" | "in");
    title.last().is_some_and(says) && past::to_do(unlabelled(done, s))
        || title.first().is_some_and(joins) && on_day(part) && !on_day(before)
}

/// "Leaving monday" of "mum is coming friday and leaving monday".
fn leaves(part: &str, s: &Settings) -> bool {
    matches!(
        task(part, s).title.to_lowercase().as_str(),
        "arriving" | "coming" | "going" | "leaving"
    )
}

fn has_day_ahead(task: &Task, s: &Settings) -> bool {
    task.due_on.as_ref().is_some_and(|due| *due >= ymd(s.today))
}

/// Whether the day of a part may be no day: it is in quotes, code or a web
/// address, or in a name such as "Black Friday", "14 Monday Lane" or "Tuesday
/// Weld". So may the day of a part that goes on in another sentence.
fn unsure(part: &str, s: &Settings) -> bool {
    static SENTENCE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(\S+)[.!?]\s+\S").expect("a valid pattern"));
    static BEFORE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\b(?:black|cyber|good|easter|ash|shrove|palm|pancake|giving|super)\s+$")
            .expect("a valid pattern")
    });
    static STREET: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^\s+(?:st|street|rd|road|ln|lane|ave|avenue|drive|way|close|court|place|square|crescent|terrace)\b")
            .expect("a valid pattern")
    });
    static CAPITAL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\s+\p{Lu}").expect("a valid pattern"));
    // "Lunch Friday With Sam" names no one.
    static JOIN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^\s+(?:with|at|in|on|for|by|and|from|to|morning|afternoon|evening|night|noon|am|pm|eod)\b")
            .expect("a valid pattern")
    });
    const SHORT: &[&str] = &[
        "dr", "mr", "mrs", "ms", "st", "prof", "no", "vs", "a.m", "p.m",
    ];
    let goes_on = SENTENCE.captures_iter(part).any(|c| {
        let word = c[1].to_lowercase();
        !SHORT
            .iter()
            .any(|short| word.trim_start_matches(|c: char| c.is_ascii_digit()) == *short)
    });
    let literal = past::literal(part);
    goes_on
        || adjacent(part, s.today, s.order).iter().any(|day| {
            let after = &part[day.to..];
            let name = part[..day.to]
                .rsplit(char::is_whitespace)
                .next()
                .is_some_and(|day| day.starts_with(char::is_uppercase));
            day.date.is_some()
                && (literal.iter().any(|at| at.contains(&day.from))
                    || BEFORE.is_match(&part[..day.from])
                    || day.from > 0 && STREET.is_match(after)
                    || day.day == Some(DayKind::Weekday)
                        && day.from > 0
                        && name
                        && CAPITAL.is_match(after)
                        && !JOIN.is_match(after))
        })
}

/// The task of a part that can stand alone: it names its own day, from today
/// on, and other words that name none.
fn deadline(part: &str, s: &Settings) -> Option<Task> {
    if is_question(part) || unsure(part, s) {
        return None;
    }
    let read = task(part, s);
    // "Wednesday" and "move it to friday" keep their day in the title.
    let title = words(&read.title);
    // "Cabin fri-sun" does too, and is due on the first of them.
    let days = || {
        recurrence::names_days(&read.title) && !title.iter().all(|w| day_name(&w.lower).is_some())
    };
    let named = !title.is_empty() && (task(&read.title, s).due_on.is_none() || days());
    (has_day_ahead(&read, s)
        && named
        && !past::told(part, s.today, true, read.scheduled_at.is_some(), false))
    .then_some(read)
}

/// "quiz wed" with its last word as a day, though "wed", "mon", "sat" and
/// "sun" are also words. "SAT" is the exam.
fn short_day(part: &str) -> Option<String> {
    static LAST: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^(.*?(\S+))\s+(mon|wed|sat|sun)$").expect("a valid pattern")
    });
    let found = LAST.captures(part)?;
    let before = found[2].to_lowercase();
    (!matches!(before.as_str(), "the" | "a" | "an" | "in") && &found[3] != "SAT")
        .then(|| format!("{} on {}", &found[1], &found[3]))
}

/// The label a part starts with, up to four words before ": " that name no
/// day: "CS220" of "CS220: essay friday", and the rest. The colons of "email
/// sam re: invoice", "watch Dune: Part Two" and "essay (part 1: intro)" end
/// no label.
fn labelled<'a>(part: &'a str, s: &Settings) -> Option<(&'a str, &'a str)> {
    let (label, rest) = part.split_once(": ")?;
    let named = words(label);
    let count = |c: char| label.matches(c).count();
    let open = count('"') % 2 == 1
        || [('“', '”'), ('(', ')'), ('[', ']')]
            .iter()
            .any(|&(a, b)| count(a) > count(b))
        || past::quoted(part).iter().any(|q| q.contains(&label.len()));
    let doing = named.len() > 1
        && (past::to_do(label) || reaches(&named) || matches!(&*named[0].lower, "watch" | "read"));
    let read = task(label, s);
    let plain = read.due_on.is_none() && read.scheduled_at.is_none();
    ((1..=4).contains(&named.len())
        && named.last().is_some_and(|w| w.lower != "re")
        && !open
        && !doing
        && plain)
        .then_some((label, rest.trim_start()))
}

/// A part without the label it starts with.
fn unlabelled<'a>(part: &'a str, s: &Settings) -> &'a str {
    labelled(part, s).map_or(part, |(_, rest)| rest)
}

/// Verbs for reaching a person: in "email sam friday, ana monday" both are
/// emailed.
const REACH: &[&str] = &[
    "email", "e-mail", "call", "text", "message", "ring", "phone", "ping", "dm", "whatsapp",
    "thank", "meet", "visit",
];

/// One word that is something to do, and no one to reach.
#[rustfmt::skip]
const THINGS: &[&str] = &[
    "admin", "art", "assignment", "athletics", "badminton", "ballet", "band", "barber",
    "basketball", "bbq", "beach", "beavers", "bike", "bills", "bingo", "bins", "bio", "biology",
    "bread", "brownies", "budget", "cake", "car", "card", "cello", "chem", "chemistry", "chess",
    "choir", "chores", "church", "cinema", "circuits", "compost", "coursework", "cricket",
    "crochet", "crossfit", "cubs", "dance", "darts", "daycare", "deadline", "demo", "dishes",
    "draft", "drama", "drums", "eggs", "english", "errands", "essay", "exams", "facial", "final",
    "flowers", "football", "form", "forms", "french", "garden", "geography", "gift", "golf",
    "groceries", "guitar", "gym", "hairdresser", "hiit", "history", "hockey", "homework", "hoover",
    "invoice", "invoices", "jab", "judo", "karate", "kickoff", "kitchen", "lab", "laundry", "lawn",
    "lesson", "library", "lunchbox", "massage", "math", "maths", "meds", "milk", "mot", "mow",
    "museum", "nails", "netball", "netflix", "nursery", "optician", "oven", "paper", "parcel",
    "park", "parkrun", "passport", "payday", "payroll", "photos", "physics", "physio", "piano",
    "pilates", "poker", "pottery", "practice", "present", "presentation", "project", "pub", "qa",
    "quiz", "read", "rehearsal", "relax", "renew", "rent", "report", "rest", "retro", "revise",
    "revision", "rubbish", "rugby", "run", "sauna", "school", "scouts", "shops", "shower", "sleep",
    "slides", "soccer", "spanish", "spin", "squash", "study", "swim", "tax", "taxes", "tennis",
    "test", "tests", "theater", "theatre", "timesheet", "trash", "travel", "uni", "vacuum", "vet",
    "vets", "violin", "visa", "volleyball", "vote", "walk", "windows", "work", "workout", "write",
    "yoga", "zoo", "zumba",
];

/// Whether `word` names something to do: "laundry", "gardening", "check-in".
pub(super) fn is_thing(word: &str) -> bool {
    let lists = [THINGS, EVENT_WORDS, REACH];
    let ends = |ends: &[&str]| ends.iter().any(|end| word.ends_with(end));
    lists.iter().any(|l| l.contains(&word))
        || ends(&["-in", "-up", "-off", "-out"])
        || word.len() >= 6 && (ends(&["ing"]) || near_any(word, THINGS))
}

/// Whether `text` can be a person: "sam", "Ana Lee", "uncle bob". "The
/// dentist" is one, and "dentist" alone is an appointment.
pub(super) fn is_person(text: &str) -> bool {
    const TITLES: &[&str] = &[
        "aunt", "auntie", "aunty", "cousin", "grandma", "grandpa", "granny", "nana", "uncle", "dr",
        "miss", "mr", "mrs", "ms", "prof",
    ];
    let name = |w: &Word| {
        let letters = |c: char| c.is_alphabetic() || "-'’".contains(c);
        w.lower.chars().all(letters) && !is_thing(&w.lower)
    };
    let known = |w: &Word| matches!(w.lower.as_str(), "dentist" | "doctor" | "doctors" | "gp");
    let capital = |w: &Word| text[w.start..].starts_with(char::is_uppercase);
    match words(text).as_slice() {
        [one] => name(one),
        [the, one] if matches!(the.lower.as_str(), "the" | "my" | "your") => {
            known(one) || !is_thing(&one.lower)
        }
        [title, one] if TITLES.contains(&title.lower.as_str()) => name(one),
        // "Pay Rent" is something to do.
        [a, b] => [a, b].iter().all(|w| capital(w) && name(w)) && !past::to_do(text),
        _ => false,
    }
}

fn reaches(title: &[Word]) -> bool {
    title
        .first()
        .is_some_and(|w| REACH.contains(&w.lower.as_str()) || near(&w.lower, "email"))
}

/// What a part whose title is `title` takes from the part before it, given
/// with its task's title: its label, and its verb when the part only names
/// someone.
fn shared(before: Option<(&str, &str)>, part: &str, title: &str, s: &Settings) -> String {
    let Some((before, done)) = before else {
        return String::new();
    };
    if labelled(part, s).is_some() {
        return String::new();
    }
    let label = labelled(before, s).map_or(String::new(), |(label, _)| format!("{label}: "));
    let done = unlabelled(done, s);
    let verb = words(done);
    // "Ana lee" in "email ana lee friday" is a person too.
    let someone = match verb.as_slice() {
        // "Call dentist friday, plumber monday".
        [_, who]
            if matches!(
                who.lower.as_str(),
                "dentist" | "doctor" | "doctors" | "gp" | "vet"
            ) =>
        {
            true
        }
        [_, a, b] if !is_thing(&a.lower) && !is_thing(&b.lower) => true,
        [_, who, ..] => is_person(&done[who.start..]),
        _ => false,
    };
    if someone && reaches(&verb) && is_person(title) {
        format!("{label}{} ", &done[verb[0].start..verb[0].end])
    } else {
        label
    }
}

/// The parts of a line that each give a task its own day ("essay friday,
/// quiz 12 jan") with their tasks, or none when the line is one task.
fn deadlines(text: &str, s: &Settings) -> Vec<(String, Task)> {
    static LIST: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\s*[,;]\s*(?:(?:and|&)\s+)?(?:then\s+)?").expect("a valid pattern")
    });
    static AND: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)\s+(?:and|&)\s+(?:then\s+)?").expect("a valid pattern"));
    // The full stop of a sentence, not the one of "5 p.m.".
    let text = match text.strip_suffix('.') {
        Some(rest) if !rest.ends_with(".m") => rest,
        _ => text,
    };
    // The words shared from the part before, the part's own, and the task.
    let mut out: Vec<(String, Range<usize>, Task)> = Vec::new();
    // "Wed" ends a part as a day only beside a part with a clearer one.
    let mut clear = false;
    let mut read = |part: &str| {
        let sure = deadline(part, s);
        clear |= sure.is_some();
        sure.or_else(|| deadline(&short_day(part)?, s))
    };
    let mut after = |last: Option<&(String, Range<usize>, Task)>, range: Range<usize>| {
        let part = &text[range.clone()];
        let own = read(part)?;
        let before = last.map(|(lead, at, _)| format!("{lead}{}", &text[at.clone()]));
        let before = before
            .as_deref()
            .zip(last.map(|(_, _, t)| t.title.as_str()));
        let lead = shared(before, part, &own.title, s);
        if lead.is_empty() {
            return Some((lead, range, own));
        }
        match read(&format!("{lead}{part}")) {
            Some(task) => Some((lead, range, task)),
            None => Some((String::new(), range, own)),
        }
    };
    // "Ana" in "book sam friday and ana monday" is no task.
    let alone = |two: &[(String, Range<usize>, Task)]| {
        let [a, b] = [&two[0].2.title, &two[1].2.title].map(|t| words(unlabelled(t, s)));
        let due = words(&text[two[1].1.clone()])
            .iter()
            .any(|w| w.lower == "due");
        a.len() < 2
            || b.len() > 1
            || due
            || b.iter()
                .all(|w| is_thing(&w.lower) || past::to_do(&w.lower))
    };
    // In "cancel gym friday and yoga monday" yoga is cancelled too.
    let cancelled = |two: &[(String, Range<usize>, Task)]| {
        let [a, b] = [&two[0].2.title, &two[1].2.title].map(|t| unlabelled(t, s));
        recurrence::changes_plan(a) && !past::to_do(b) && !recurrence::changes_plan(b)
    };
    for range in cut_at(text, &LIST, s) {
        let part = &text[range.clone()];
        if let Some((lead, last, task)) = out.last_mut()
            && (tied(part, s) || goes_on(&text[last.clone()], &task.title, part, s))
        {
            last.end = range.end;
            *task = self::task(&format!("{lead}{}", &text[last.clone()]), s);
            if is_question(part) || !has_day_ahead(task, s) {
                return Vec::new();
            }
            continue;
        }
        let joined = cut_at(part, &AND, s);
        let kept = out.len();
        for (i, p) in joined.iter().enumerate() {
            let at = range.start + p.start..range.start + p.end;
            let own = &text[at.clone()];
            let same = |(_, last, task): &(String, Range<usize>, Task)| {
                goes_on(&text[last.clone()], &task.title, own, s)
            };
            if i > 0 && (tied(own, s) || leaves(own, s) || out.last().is_some_and(same)) {
                break;
            }
            let Some(next) = after(out.last(), at) else {
                break;
            };
            out.push(next);
        }
        let tasks = &out[kept..];
        if tasks.len() < joined.len() || !tasks.windows(2).all(alone) {
            out.truncate(kept);
            let Some(whole) = after(out.last(), range) else {
                return Vec::new();
            };
            out.push(whole);
        }
    }
    if out.len() < 2 || !clear || !out.windows(2).all(alone) || out.windows(2).any(cancelled) {
        return Vec::new();
    }
    out.into_iter()
        .map(|(lead, range, task)| (format!("{lead}{}", &text[range]), task))
        .collect()
}

/// The first day from `from` on that a repeat with named weekdays meets on,
/// or none for any other repeat.
fn first_meeting(repeat: Option<&str>, from: NaiveDate) -> Option<NaiveDate> {
    let rule = recurrence::Rule::parse(repeat?)?;
    (!rule.days.is_empty()).then(|| rule.aligned_day(from))
}

/// The day a line's time was put on: today, or tomorrow for 24:00.
fn time_day(line: &Parsed, today: NaiveDate) -> NaiveDate {
    line.scheduled_at.map_or(today, |at| at.date())
}

/// `readings` of words typed on the page of `day`: a task or an event that
/// names no day is on that day, and one that repeats on named weekdays is on
/// the first of them from today on. On a day already gone such a line most
/// likely tells what happened, so it scores as plain prose at most.
pub fn readings_on(text: &str, s: &Settings, day: NaiveDate) -> Vec<Reading> {
    let text = strip(text);
    let mut out = readings(text, s);
    let lines = candidates(text);
    let text = line_text(text, &lines);
    let (line, repeat) = event_line(text, s.today, s.order, &core(s));
    let event_has_day =
        line.due_on.is_some() || first_meeting(repeat.as_deref(), s.today).is_some();
    let names_day = event_has_day
        || past::says_today(text)
        || out.iter().any(|r| match &r.intent {
            Intent::Task { tasks, .. } => tasks.iter().any(|t| t.due_on.is_some()),
            _ => false,
        });
    // "Tonight" and "this evening" name today, though no rule reads them.
    let day_of = |line: &str| if past::says_today(line) { s.today } else { day };
    // The time alone was put on today, or at 24:00 on the day after.
    let moved = |date: &str, to: NaiveDate| {
        NaiveDate::parse_from_str(date, "%Y-%m-%d")
            .ok()
            .and_then(|read| to.checked_add_signed(read - s.today))
            .map_or_else(|| date.to_string(), ymd)
    };
    for reading in &mut out {
        match &mut reading.intent {
            Intent::Task { tasks, .. } => {
                // The parts of a split line all have a day.
                for (task, line) in tasks.iter_mut().zip(&lines) {
                    if task.due_on.is_some() {
                        continue;
                    }
                    let (event, repeat) = event_line(&line.text, s.today, s.order, &core(s));
                    let meets = first_meeting(repeat.as_deref(), time_day(&event, s.today));
                    let due = match (meets, &task.scheduled_at) {
                        (Some(day), _) => ymd(day),
                        (None, Some(at)) => moved(&at[..10], day_of(&line.text)),
                        (None, None) => ymd(day_of(&line.text)),
                    };
                    if let Some(at) = &mut task.scheduled_at {
                        *at = format!("{due}{}", &at[10..]);
                    }
                    task.due_on = Some(due);
                }
            }
            Intent::Event(event) if !event_has_day => {
                let to = day_of(text);
                event.date = Some(match &event.date {
                    Some(date) => moved(date, to),
                    None => ymd(to),
                });
            }
            _ => {}
        }
        if day < s.today
            && !names_day
            && (reading.score == FOR_AI
                || matches!(reading.intent, Intent::Task { .. } | Intent::Event(_)))
        {
            reading.score = reading.score.min(PROSE);
        }
    }
    out.sort_by_key(|r| std::cmp::Reverse(r.score));
    out
}

/// The task reading of one line, as quick add reads it.
pub fn task(line: &str, s: &Settings) -> Task {
    task_of(&parse_line(line, s.today, s.order, &core(s)), s)
}

/// An event's title as the event editor reads it, in the fields of a
/// task line (`/parse` with `kind=event`), and the repeat it names.
pub fn event_fields(line: &str, s: &Settings) -> (Task, Option<String>) {
    let (parsed, repeat) = event_line(line, s.today, s.order, &core(s));
    (task_of(&parsed, s), repeat)
}

fn core(s: &Settings) -> Vec<super::Project> {
    s.projects
        .iter()
        .map(|p| super::Project {
            name: p.name.clone(),
            keyword: p.keyword.clone(),
            other_names: p.other_names.clone(),
        })
        .collect()
}

fn ymd(day: NaiveDate) -> String {
    day.format("%Y-%m-%d").to_string()
}

fn clock(time: NaiveTime) -> String {
    time.format("%H:%M").to_string()
}

fn stamp(at: NaiveDateTime) -> String {
    at.format("%Y-%m-%dT%H:%M").to_string()
}

fn score(value: i32) -> u8 {
    u8::try_from(value.clamp(0, 100)).unwrap_or(0)
}

fn project_id(index: Option<usize>, s: &Settings) -> Option<String> {
    index.and_then(|i| s.projects.get(i)).map(|p| p.id.clone())
}

fn task_of(p: &Parsed, s: &Settings) -> Task {
    Task {
        title: p.title.clone(),
        due_on: p.due_on.map(ymd),
        scheduled_at: p.scheduled_at.map(stamp),
        duration_minutes: p.duration_minutes.or(p.range_minutes),
        priority: p.priority,
        tags: p.tags.clone(),
        project_id: project_id(p.project, s),
        recurrence: p.recurrence.clone(),
        location: p.location.clone(),
        notes: None,
    }
}

fn event_of(p: Parsed, repeat: Option<String>, s: &Settings) -> Event {
    Event {
        date: p.due_on.or(p.scheduled_at.map(|at| at.date())).map(ymd),
        time: p.scheduled_at.map(|at| clock(at.time())),
        duration_minutes: p.duration_minutes,
        repeat,
        location: p.location,
        tags: p.tags,
        project_id: project_id(p.project, s),
        title: p.title,
        notes: None,
    }
}

/// The task read another way where the line is unclear: a weekday that is
/// not the written date's ("Fri 19 Dec" on a Saturday) gives the weekday's
/// date too, and a numeric date with no date order set ("4/5") gives both
/// orders.
fn alternatives(text: &str, task: &Task, score: u8, s: &Settings) -> Vec<Reading> {
    let mut out = Vec::new();
    let alt = |tasks: Vec<Task>, minus: u8| Reading {
        score: score.saturating_sub(minus),
        intent: Intent::Task {
            tasks,
            parts: Vec::new(),
        },
    };
    if let Some(day) = weekday_reading(text, s) {
        let mut other = task.clone();
        other.scheduled_at = other
            .scheduled_at
            .map(|at| format!("{}{}", ymd(day), &at[10..]));
        other.due_on = Some(ymd(day));
        if other != *task {
            out.push(alt(vec![other], 1));
        }
    }
    if s.order.is_none() {
        let read = |order| {
            let settings = Settings {
                order: Some(order),
                ..*s
            };
            self::task(text, &settings)
        };
        let mut both = [read(DateOrder::DayMonth), read(DateOrder::MonthDay)];
        if both[0] != both[1] && both.iter().all(|t| t != task && t.due_on.is_some()) {
            // The nearer date first.
            both.sort_by(|a, b| a.due_on.cmp(&b.due_on));
            for (minus, other) in (2..).zip(both) {
                out.push(alt(vec![other], minus));
            }
        }
    }
    out
}

/// The date of the weekday written next to a date that is another day,
/// the nearest such weekday to the written date.
fn weekday_reading(text: &str, s: &Settings) -> Option<NaiveDate> {
    let p = phrases(text, s.today, s.order)
        .into_iter()
        .find(|p| p.weekday_differs && p.date.is_some())?;
    let written = p.date?;
    let named = text[p.from..p.to]
        .split(|c: char| !c.is_ascii_alphabetic())
        .find_map(|w| day_name(&w.to_lowercase()))?;
    let want = weekday_of(named)?;
    let ahead = (i64::from(want.num_days_from_monday())
        - i64::from(written.weekday().num_days_from_monday()))
    .rem_euclid(7);
    let shift = if ahead > 3 { ahead - 7 } else { ahead };
    written.checked_add_signed(chrono::TimeDelta::days(shift))
}

fn weekday_of(name: &str) -> Option<Weekday> {
    typo::WEEKDAYS
        .iter()
        .position(|d| *d == name)
        .and_then(|i| Weekday::try_from(u8::try_from(i).ok()?).ok())
}

/// A word of the line: where it is, and its lowercase text without the
/// punctuation around it.
pub(super) struct Word {
    pub(super) start: usize,
    pub(super) end: usize,
    pub(super) lower: String,
}

pub(super) fn words(text: &str) -> Vec<Word> {
    let mut out = Vec::new();
    let mut at = 0;
    for piece in text.split_inclusive(char::is_whitespace) {
        let raw = piece.trim_end();
        let lead = raw.len() - raw.trim_start_matches(PUNCTUATION).len();
        let core = raw
            .trim_start_matches(PUNCTUATION)
            .trim_end_matches(PUNCTUATION);
        if !core.is_empty() {
            out.push(Word {
                start: at + lead,
                end: at + lead + core.len(),
                lower: core.to_lowercase(),
            });
        }
        at += piece.len();
    }
    out
}

pub(super) const PUNCTUATION: &[char] = &[
    ',', '.', ';', ':', '!', '?', '(', ')', '"', '\'', '“', '”', '‘', '’', '…',
];

/// Whether `word` is `target` or a typo of it: one edit in a word of four
/// to six letters, two from seven, with the first letter kept.
fn near(word: &str, target: &str) -> bool {
    if word == target {
        return true;
    }
    let n = target.chars().count();
    let allow = match n {
        0..=3 => return false,
        4..=6 => 1,
        _ => 2,
    };
    word.chars().next() == target.chars().next() && typo::distance(word, target, allow) <= allow
}

fn near_any(word: &str, targets: &[&str]) -> bool {
    targets.iter().any(|t| near(word, t))
}

/// Text after an intent's own words: without the punctuation and joining
/// words left at its ends, its spaces squeezed.
fn tidy(text: &str) -> String {
    let squeezed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut rest = squeezed.as_str();
    loop {
        let before = rest;
        rest = rest
            .trim_matches(|c: char| c.is_whitespace() || ",;:-–—→".contains(c))
            .trim();
        // `get`, as a cut may fall inside a character ("🥛 milk").
        for lead in ["then ", "and ", "at ", "please ", "pls "] {
            if rest.len() > lead.len()
                && rest
                    .get(..lead.len())
                    .is_some_and(|head| head.eq_ignore_ascii_case(lead))
            {
                rest = &rest[lead.len()..];
            }
        }
        for tail in [" at", " and", " then"] {
            let at = rest.len().saturating_sub(tail.len());
            if at > 0
                && rest
                    .get(at..)
                    .is_some_and(|end| end.eq_ignore_ascii_case(tail))
            {
                rest = &rest[..at];
            }
        }
        if rest == before {
            break;
        }
    }
    rest.to_string()
}

/// The text with "every" and its days written as such where they were
/// mistyped ("evry fridy"), for the repeat rules, which read only the words
/// themselves.
fn every_fixed(text: &str) -> String {
    let mut out = text.to_string();
    for w in words(text).iter().rev() {
        if w.lower != "every" && w.lower != "ever" && near(&w.lower, "every") {
            out.replace_range(w.start..w.end, "every");
        }
    }
    recurrence::days_spelled(&out).into_owned()
}

/// The text with the byte ranges `cut` taken out.
fn without(text: &str, mut cut: Vec<(usize, usize)>) -> String {
    cut.sort_unstable();
    let mut out = String::with_capacity(text.len());
    let mut kept = 0;
    for (from, to) in cut {
        if from >= kept {
            out.push_str(&text[kept..from]);
            out.push(' ');
            kept = to;
        }
    }
    out.push_str(&text[kept..]);
    out
}

// Events.

/// Words for things that happen at a time with other people or in a place.
const EVENT_WORDS: &[&str] = &[
    "meeting",
    "meet",
    "mtg",
    "lunch",
    "dinner",
    "breakfast",
    "brunch",
    "coffee",
    "drinks",
    "party",
    "birthday",
    "bday",
    "appointment",
    "appt",
    "dentist",
    "doctor",
    "doctors",
    "gp",
    "class",
    "lecture",
    "tutorial",
    "seminar",
    "workshop",
    "flight",
    "concert",
    "gig",
    "interview",
    "wedding",
    "game",
    "match",
    "standup",
    "stand-up",
    "sync",
    "catchup",
    "catch-up",
    "webinar",
    "exam",
    "haircut",
    "movie",
    "movies",
    "festival",
    "conference",
    "hackathon",
];

fn event(text: &str, words: &[Word], s: &Settings) -> Option<Reading> {
    let (mut parsed, repeat) = event_line(text, s.today, s.order, &core(s));
    parsed.due_on = parsed
        .due_on
        .or_else(|| first_meeting(repeat.as_deref(), time_day(&parsed, s.today)));
    // An event has no priority, so a line with one stays a task.
    let priority = parsed.priority > 0;
    let event = event_of(parsed, repeat, s);
    let task = task_of(&parse_line(text, s.today, s.order, &core(s)), s);
    let noun = words.iter().any(|w| {
        EVENT_WORDS.contains(&w.lower.as_str())
            || (w.lower.len() >= 6 && near_any(&w.lower, EVENT_WORDS))
    }) || event.time.is_some() && past::arranged_plan(&event.title);
    let range = super::time_range(text).is_some();
    let when = event.date.is_some() || event.time.is_some() || event.repeat.is_some();
    // "Dinner last night was so good" is more likely a diary line, so the
    // event is offered and not picked.
    let found = adjacent(text, s.today, s.order);
    let gone = past::own_day(text, s.today, &found).is_some();
    let told = event.time.is_none() && gone;
    let due = !range
        && found
            .iter()
            .find(|p| p.date.is_some() && p.date.map(ymd) == event.date)
            .is_some_and(|p| lead::is_due(text, p));
    // Its 72 is over a task's 70 and under the 75 of a line that names an
    // event, so a client can still prefer a task given to a member.
    // "Shift the review 3-4pm" is about an event that is there already, and
    // "study 45 min 2-4pm" says two lengths.
    let same = task.duration_minutes == event.duration_minutes;
    let planned = event.time.is_some()
        && range
        && same
        && !(priority || gone || moves(text) || is_question(text));
    let value = match (noun, when) {
        (true, true) if told => 65,
        (true, true) if due => i32::from(DUE),
        (true, true) => 75,
        (true, false) => 45,
        (false, true) if planned => 62,
        (false, true) if event.time.is_some() => 55,
        (false, true) => 35,
        (false, false) => return None,
    } + if range { 10 } else { 0 };
    Some(Reading {
        score: score(value),
        intent: Intent::Event(event),
    })
}

/// The event of a part of a line that `deadlines` cut, when it reads as one
/// on the day that its task has. The label in "wedding: flowers friday"
/// makes no event.
fn dated_event(part: &str, s: &Settings) -> Option<Event> {
    if past::to_do(part) || past::to_do(unlabelled(part, s)) {
        return None;
    }
    let part = match deadline(part, s) {
        Some(_) => part.to_string(),
        None => short_day(part)?,
    };
    match event(&part, &words(unlabelled(&part, s)), s)? {
        Reading {
            score: 65..,
            intent: Intent::Event(event),
        } if event.date.is_some() => Some(event),
        _ => None,
    }
}

// Routines.

fn is_routine_word(word: &str) -> bool {
    near(word, "routine") || near(word, "routines")
}

/// "morning routine: shower 5m, breakfast 15m, pack bag", "bedtime
/// routine weekdays 9pm - brush teeth 2 min then read 20 min", or a list
/// under a "… routine" heading.
fn routine(text: &str, lines: &[Candidate], s: &Settings) -> Option<Reading> {
    let (head, steps): (String, Vec<String>) = if lines.len() > 1 {
        let heading = lines[0].heading.clone().unwrap_or_default();
        (heading, lines.iter().map(|l| l.text.clone()).collect())
    } else {
        let line = text;
        // A colon that is not a time's ("9:30").
        let colon = line.char_indices().find(|&(at, c)| {
            c == ':'
                && !(line[..at].ends_with(|d: char| d.is_ascii_digit())
                    && line[at + 1..].starts_with(|d: char| d.is_ascii_digit()))
        });
        let split = colon.map(|(at, _)| at).or_else(|| {
            words(line)
                .iter()
                .find(|w| is_routine_word(&w.lower))
                .map(|w| w.end)
        });
        let (mut head, mut body) = match split {
            Some(at) => (&line[..at], &line[at..]),
            None => ("", line),
        };
        // "bedtime routine on weekdays at 9pm - brush teeth, read": the
        // days and time before the dash belong to the head.
        if split.is_some_and(|at| line.as_bytes().get(at) != Some(&b':'))
            && let Some(dash) = [" - ", " – ", " — "]
                .iter()
                .filter_map(|d| body.find(d))
                .min()
        {
            head = &line[..head.len() + dash];
            body = &body[dash..];
        }
        let body = body.trim_start_matches([':', ' ', '-', '–', '—']);
        (head.to_string(), split_steps(body))
    };
    let named = words(&head).iter().any(|w| is_routine_word(&w.lower));
    let steps: Vec<Step> = steps
        .iter()
        .map(|t| step(t))
        .filter(|st| !st.name.is_empty())
        .collect();
    let timed = steps.iter().filter(|st| st.minutes.is_some()).count();
    let value = if named && !steps.is_empty() {
        90
    } else if named {
        70
    } else if steps.len() >= 3 && timed >= 3 {
        75
    } else if steps.len() >= 2 && timed >= 2 {
        55
    } else {
        return None;
    };
    let (name, days, time) = routine_head(&head, s);
    Some(Reading {
        score: value,
        intent: Intent::Routine(Routine {
            name,
            days,
            time,
            steps,
        }),
    })
}

fn split_steps(body: &str) -> Vec<String> {
    let mut parts = vec![body.to_string()];
    for sep in [",", ";", "→", "->", " then ", " and ", " & ", " + "] {
        parts = parts
            .iter()
            .flat_map(|p| {
                // ASCII only, so the offsets are the line's own.
                let lower = p.to_ascii_lowercase();
                let mut out = Vec::new();
                let mut kept = 0;
                for (at, _) in lower.match_indices(sep) {
                    out.push(p[kept..at].to_string());
                    kept = at + sep.len();
                }
                out.push(p[kept..].to_string());
                out
            })
            .collect();
    }
    parts
        .into_iter()
        .map(|p| tidy(&p))
        .filter(|p| !p.is_empty())
        .collect()
}

/// "shower 5m", "5 min shower", "read for 20 minutes", "stretch (10)".
fn step(text: &str) -> Step {
    let ws = words(text);
    let unit = |w: &str| -> Option<i64> {
        match w {
            "m" | "min" | "mins" | "minute" | "minutes" | "mn" => Some(1),
            "h" | "hr" | "hrs" | "hour" | "hours" => Some(60),
            _ => None,
        }
    };
    let joined = |w: &str| -> Option<i64> {
        let digits = w.trim_end_matches(|c: char| c.is_ascii_alphabetic());
        let n: i64 = digits.parse().ok()?;
        let u = if digits.len() == w.len() {
            1
        } else {
            unit(&w[digits.len()..])?
        };
        Some(n * u)
    };
    for (i, w) in ws.iter().enumerate() {
        let found = if let Some(next) = ws.get(i + 1)
            && let Ok(n) = w.lower.parse::<i64>()
            && let Some(u) = unit(&next.lower)
        {
            Some((n * u, w.start, next.end))
        } else if w.lower.chars().next().is_some_and(|c| c.is_ascii_digit())
            && (ws.len() > 1)
            && (w.lower.chars().any(|c| c.is_ascii_alphabetic()) || text[w.end..].starts_with(')'))
        {
            joined(&w.lower).map(|m| (m, w.start, w.end))
        } else {
            None
        };
        if let Some((minutes, from, to)) = found
            && (1..=600).contains(&minutes)
        {
            let mut from = from;
            if i > 0 && ws[i - 1].lower == "for" {
                from = ws[i - 1].start;
            }
            let rest = without(text, vec![(from, to)]);
            let name = tidy(rest.trim_matches(['(', ')', ' ']));
            return Step {
                name: capitalised(name.trim_end_matches(['(', ')'])),
                minutes: Some(minutes),
            };
        }
    }
    Step {
        name: capitalised(&tidy(text)),
        minutes: None,
    }
}

fn capitalised(text: &str) -> String {
    let mut chars = text.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

/// The name, days and time in a routine's head: "my morning routine on
/// weekdays at 7am" is Morning, weekdays, 07:00.
fn routine_head(head: &str, s: &Settings) -> (String, Option<String>, Option<String>) {
    let mut rest = every_fixed(head);
    let mut days = None;
    if let Some(phrase) = recurrence::phrase(&rest, s.today) {
        days = day_codes(&phrase.rule);
        rest = phrase.rest;
    }
    let mut time = None;
    if let Some(p) = phrases(&rest, s.today, s.order)
        .into_iter()
        .find(|p| p.time.is_some())
    {
        time = p.time.map(clock);
        rest = without(&rest, vec![(p.from, p.to)]);
    }
    let lower = rest.to_lowercase();
    let mut names: Vec<&str> = Vec::new();
    for (w, word) in rest.split_whitespace().zip(lower.split_whitespace()) {
        let word = word.trim_matches(PUNCTUATION);
        if is_routine_word(word)
            || matches!(
                word,
                "my" | "a"
                    | "an"
                    | "the"
                    | "new"
                    | "make"
                    | "create"
                    | "add"
                    | "set"
                    | "up"
                    | "start"
                    | "on"
                    | "at"
                    | "every"
                    | "each"
            )
        {
            continue;
        }
        names.push(w.trim_matches(PUNCTUATION));
    }
    let name = capitalised(&tidy(&names.join(" ")));
    (
        if name.is_empty() {
            "Routine".to_string()
        } else {
            name
        },
        days,
        time,
    )
}

/// The days a repeat rule names as the workflow and routine forms write
/// them: "daily", "weekdays" or day codes. Rules those forms cannot hold
/// (fortnightly, monthly) have none.
fn day_codes(rule: &recurrence::Rule) -> Option<String> {
    const CODES: [&str; 7] = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
    if rule.interval != 1 {
        return None;
    }
    match rule.freq {
        Freq::Daily => Some("daily".into()),
        Freq::Weekly if rule.days.is_empty() => None,
        Freq::Weekly => {
            let mut days: Vec<usize> = rule
                .days
                .iter()
                .map(|d| d.num_days_from_monday() as usize)
                .collect();
            days.sort_unstable();
            days.dedup();
            if days == [0, 1, 2, 3, 4] {
                Some("weekdays".into())
            } else if days.len() == 7 {
                Some("daily".into())
            } else {
                Some(days.iter().map(|&d| CODES[d]).collect::<Vec<_>>().join(","))
            }
        }
        _ => None,
    }
}

// Workflows.

/// Words that ask for the AI's work whatever they name.
const AI_WORK: &[&str] = &[
    "summarise",
    "summarize",
    "summary",
    "recap",
    "digest",
    "brief",
    "briefing",
    "report",
    "triage",
    "compile",
    "translate",
    "draft",
];

/// Words that ask for the AI's work only on the workspace's own records
/// ("tidy my tasks"); on anything else they are a chore ("tidy my desk").
const AI_VERBS: &[&str] = &[
    "list", "send", "email", "message", "review", "check", "write", "tidy", "clean", "sort",
    "file", "organise", "organize", "collect", "gather", "prepare", "search", "find", "archive",
    "tag", "research", "tell", "give", "move", "assign", "label", "notify", "post", "add", "make",
    "create", "look", "log",
];

/// The workspace's records, which those words must name.
const WORKSPACE: &[&str] = &[
    "note",
    "notes",
    "task",
    "tasks",
    "todo",
    "todos",
    "to-do",
    "to-dos",
    "inbox",
    "calendar",
    "event",
    "events",
    "meeting",
    "meetings",
    "journal",
    "project",
    "projects",
    "tag",
    "tags",
    "page",
    "pages",
    "capture",
    "captures",
    "workspace",
    "agenda",
    "backlog",
    "overdue",
];

/// Words that send the result to the person ("send me", "email me").
const TO_ME: &[&str] = &["send", "email", "message", "tell", "give", "notify"];

fn asks_ai(text: &str) -> bool {
    let words = words(text);
    let is = |w: &str, list: &[&str]| list.contains(&w) || (w.len() >= 6 && near_any(w, list));
    if words.iter().any(|w| is(&w.lower, AI_WORK)) {
        return true;
    }
    let verb = words.iter().any(|w| is(&w.lower, AI_VERBS));
    let names = words.iter().any(|w| {
        let w = w.lower.trim_matches(PUNCTUATION);
        WORKSPACE.contains(&w) || (w.len() >= 5 && near_any(w, WORKSPACE))
    });
    let to_me = words
        .windows(2)
        .any(|p| TO_ME.contains(&p[0].lower.as_str()) && p[1].lower == "me");
    verb && (names || to_me)
}

/// The words of a request, without "please" and "can you".
fn request(words: &[Word]) -> Vec<&str> {
    let words: Vec<&str> = words
        .iter()
        .map(|w| w.lower.trim_matches(PUNCTUATION))
        .filter(|w| !matches!(*w, "please" | "pls"))
        .collect();
    match words.as_slice() {
        ["can" | "could" | "would" | "will", "you", rest @ ..] => rest.to_vec(),
        _ => words,
    }
}

/// "Help me plan a dinner on Friday": a request even when it names a day.
/// Only with work that the assistant can do, so "help me move on Saturday"
/// keeps its other reading. English only.
fn asks_help(words: &[Word]) -> bool {
    const WORK: &[&str] = &[
        "plan",
        "decide",
        "choose",
        "pick",
        "write",
        "draft",
        "prepare",
        "understand",
        "learn",
        "study",
        "revise",
        "figure",
        "think",
        "brainstorm",
        "compare",
        "prioritise",
        "prioritize",
        "organise",
        "organize",
    ];
    match request(words).as_slice() {
        ["help", "me", "to", verb, _, ..] | ["help", "me", verb, _, ..] => WORK.contains(verb),
        _ => false,
    }
}

/// Whether a line asks the assistant for something and can hardly be a chore
/// or a journal line. The request word alone is too little ("find a plumber",
/// "draft the lease", "compare prices"): what follows must show that the words
/// are for the assistant. English only.
fn asks(text: &str, words: &[Word]) -> bool {
    const QUESTION: &[&str] = &[
        "what", "whats", "what's", "how", "why", "when", "where", "who", "which", "whether", "if",
    ];
    const THESE: &[&str] = &["this", "these", "those"];
    const OWN: &[&str] = &["my", "our", "the", "all"];
    const PERIOD: &[&str] = &["day", "week", "weekend", "month", "year"];
    const LETTER: &[&str] = &["reply", "response", "answer", "email", "message", "letter"];
    const RECORD: &[&str] = &[
        "note", "notes", "page", "pages", "task", "tasks", "event", "events", "meeting",
        "meetings", "journal",
    ];
    // A label, or a second sentence, which can say that it is done.
    if text.contains([':', ';']) || text.contains(". ") || text.contains("! ") {
        return false;
    }
    let words = request(words);
    // "Explain how it works to Sam" is for the member to do. "Explain what to
    // do" is not.
    let to_someone = || {
        words.iter().rposition(|w| *w == "to").is_some_and(|at| {
            (1..=2).contains(&(words.len() - at - 1)) && !QUESTION.contains(&words[at - 1])
        })
    };
    match words.as_slice() {
        ["explain", _, .., "to", "me"] => true,
        ["explain", first, _, ..] if QUESTION.contains(first) => !to_someone(),
        ["explain", first, ..] if THESE.contains(first) => !to_someone(),
        ["tell" | "show", "me", first, _, _, ..] if QUESTION.contains(first) => true,
        ["show", "me", "step", "by", "step", "how", _, ..]
        | ["explain", "step", "by", "step", "how", _, ..] => true,
        ["give", "me", "a" | "an", what, "of", _, ..] => {
            ["summary", "overview", "recap", "list"].contains(what)
        }
        [
            "compare" | "summarise" | "summarize" | "translate",
            first,
            ..,
        ] if THESE.contains(first) => !words.contains(&"for"),
        ["summarise" | "summarize", "today" | "yesterday"] => true,
        [
            "summarise" | "summarize",
            first,
            "last" | "past" | "whole",
            what,
            ..,
        ]
        | ["summarise" | "summarize", first, what, ..] => {
            OWN.contains(first)
                && (PERIOD.contains(what) || RECORD.contains(what))
                && !words.contains(&"for")
        }
        ["draft", "a" | "an", what, next, _, ..] | ["draft", "a" | "an", _, what, next, _, ..]
            if LETTER.contains(what) =>
        {
            ["to", "about", "saying", "asking", "thanking"].contains(next)
        }
        ["find", which, what, next, _, ..] | ["find", "me", which, what, next, _, ..]
            if RECORD.contains(what) =>
        {
            (OWN.contains(which) || ["that", "any", "every"].contains(which))
                && [
                    "about", "on", "from", "with", "where", "that", "which", "i", "we",
                ]
                .contains(next)
        }
        ["search", which, what, "for", _, ..] => OWN.contains(which) && RECORD.contains(what),
        _ => false,
    }
}

/// The time that `TIME` in `part_of_repeat` matched, in the part of the day
/// `part`: without am or pm, "at 8" is 20:00 in the evening. None for a bare
/// number.
fn time_in_part(caps: &Captures, part: &str) -> Option<NaiveTime> {
    let said = |name| caps.name(name).map(|m| m.as_str().trim().to_lowercase());
    if let Some(word) = said("word") {
        return NaiveTime::from_hms_opt(if word == "midnight" { 0 } else { 12 }, 0, 0);
    }
    let half_day = said("half_day");
    if said("at").is_none() && half_day.is_none() && said("colon").is_none_or(|c| c != ":") {
        return None;
    }
    let hour: u32 = said("hour")?.parse().ok()?;
    let minute = match said("minute") {
        Some(minute) => minute.parse().ok()?,
        None if said("half").is_some() => 30,
        None => 0,
    };
    let hour = match (half_day.as_deref(), part, hour) {
        (Some(_), _, 0 | 13..) => return None,
        (None, _, 0 | 13..) | (None, "night", 1..=4) | (None, "afternoon" | "arvo", 8..=11) => hour,
        (Some("a" | "am"), ..) | (None, "morning", _) | (None, "evening" | "night", 12) => {
            hour % 12
        }
        _ => hour % 12 + 12,
    };
    NaiveTime::from_hms_opt(hour, minute, 0)
}

/// The days, the time and the rest of a text whose repeat names a part of
/// the day: "every friday afternoon", "every friday at 8 in the evening",
/// "8pm every evening", "friday afternoons". None when the part, or a time
/// beside it, may belong to the instructions.
fn part_of_repeat(text: &str, today: NaiveDate) -> Option<(String, String, String)> {
    const PART: &str = "(?P<part>morning|afternoon|arvo|evening|night)s?";
    const TIME: &str = r"(?P<at>at\s+|@\s*)?(?:(?P<word>noon|midday|midnight)|(?P<half>half\s+past\s+)?(?P<hour>\d{1,2})(?:(?P<colon>[:.])(?P<minute>\d{2}))?(?:\s?ish|(?P<half_day>\s?[ap]m|[ap]))?)\b";
    fn re(pattern: &str) -> Regex {
        Regex::new(&format!("(?i){pattern}")).expect("a valid pattern")
    }
    static DAILY: LazyLock<Regex> = LazyLock::new(|| re(&format!(r"\b(every|each)\s+{PART}\b")));
    // In "Sunday Mornings project" the words are a name.
    static PLURAL: LazyLock<Regex> = LazyLock::new(|| {
        re(
            r"\b(?:morning|afternoon|arvo|evening|night)s(?:\s*(?:$|[,;:.!–—-])|\s+(?:at\s|@|\d{1,2}(?::\d{2})?\s?[ap]m\b))",
        )
    });
    static PART_AFTER: LazyLock<Regex> = LazyLock::new(|| {
        re(&format!(
            r"^\s+(?:(?:in\s+the|at)\s+)?{PART}\b(?P<time>\s+{TIME})?"
        ))
    });
    static TIME_AFTER: LazyLock<Regex> =
        LazyLock::new(|| re(&format!(r"^\s+{TIME}\s+(?:in\s+the|at)\s+{PART}\b")));
    static TIME_BEFORE: LazyLock<Regex> =
        LazyLock::new(|| re(&format!(r"(?:^|\s)(?P<time>{TIME})\s+$")));
    // "night's", "at 6-8", a time that `TIME` doesn't read, a second part.
    static UNCLEAR: LazyLock<Regex> = LazyLock::new(|| {
        re(&format!(
            r"^(?:['’/-]\w|[.:]\d|\s*(?:[-–]|to\s)\s*\d|\s+\d[\d:.]*\s?[-–]|,?\s+(?:at\s|@)|(?:,?\s+(?:and|or)|\s*[&/])\s*(?:at\s+\d|every|each|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|{PART})\b)"
        ))
    });

    let mut text = DAILY.replace(text, "$1 day $part").into_owned();
    if recurrence::first_repeat(&text).is_none() {
        let part = PLURAL.find(&text)?.start();
        let (from, days) = recurrence::days_ending(&text[..part])?;
        if from > 0 && !text[from..].to_lowercase().starts_with("on") {
            return None;
        }
        text = format!("{}every {days} {}", &text[..from], &text[part..]);
    }
    let repeat = recurrence::first_repeat(&text)?;
    let days = day_codes(&recurrence::phrase(&text[repeat.clone()], today)?.rule)?;
    let (before, after) = (&text[..repeat.start], &text[repeat.end..]);
    let found = PART_AFTER.captures(after);
    let part_first = found.is_some();
    let caps = found.or_else(|| TIME_AFTER.captures(after))?;
    let part = caps["part"].to_lowercase();
    let time = time_in_part(&caps, &part);
    let end = match caps.name("time") {
        Some(unread) if time.is_none() => unread.start(),
        _ => caps[0].len(),
    };
    let after = &after[end..];
    if UNCLEAR.is_match(after) || !part_first && time.is_none() {
        return None;
    }
    // "8pm every evening", and not "list events after 3pm every evening".
    let led = TIME_BEFORE.captures(before).and_then(|caps| {
        let at = caps.name("time")?.start();
        let time = time_in_part(&caps, &part)?;
        (at == 0 || caps.name("at").is_some()).then_some((time, &before[..at]))
    });
    let (time, before) = match (time, led) {
        (None, Some((time, before))) => (Some(time), before),
        (time, _) => (time, before),
    };
    let run_at = time.map_or_else(
        || match part.as_str() {
            "morning" => "08:00".into(),
            "evening" => "18:00".into(),
            "night" => "21:00".into(),
            _ => "14:00".into(),
        },
        clock,
    );
    Some((
        days,
        run_at,
        format!("{before} {}", after.trim_start_matches('.')),
    ))
}

/// "every morning" or "each evening": daily, at that part of the day's
/// usual hour, with the rest of the text.
fn part_of_day(text: &str, words: &[Word]) -> Option<(&'static str, String)> {
    words.windows(2).find_map(|p| {
        let every =
            matches!(p[0].lower.as_str(), "every" | "each" | "evry") || near(&p[0].lower, "every");
        let at = match p[1].lower.trim_matches(PUNCTUATION) {
            "morning" => "08:00",
            "afternoon" => "14:00",
            "evening" => "18:00",
            "night" => "21:00",
            _ => return None,
        };
        every.then(|| (at, without(text, vec![(p[0].start, p[1].end)])))
    })
}

fn workflow(text: &str, words: &[Word], s: &Settings) -> Option<Reading> {
    if let Some((start, rest)) = change_start(text, words) {
        let instructions = tidy(&rest);
        if !instructions.is_empty() {
            return Some(workflow_reading(90, start, instructions));
        }
    }
    if let Some((hours, rest)) = interval_start(text, words) {
        let instructions = tidy(&rest);
        if !instructions.is_empty() {
            // "every 2 hours drink water" is a chore that repeats.
            return Some(workflow_reading(
                if asks_ai(&instructions) { 85 } else { 30 },
                Start::Interval { every_hours: hours },
                instructions,
            ));
        }
    }
    if let Some((days, run_at, rest)) =
        part_of_repeat(text, s.today).or_else(|| part_of_repeat(&every_fixed(text), s.today))
    {
        let instructions = tidy(&rest);
        if instructions.is_empty() {
            return None;
        }
        let value = if asks_ai(&instructions) { 80 } else { 30 };
        let run_at = Some(run_at);
        return Some(workflow_reading(
            value,
            Start::Schedule { days, run_at },
            instructions,
        ));
    }
    if let Some((run_at, rest)) = part_of_day(text, words) {
        let instructions = tidy(&rest);
        if !instructions.is_empty() {
            let value = if asks_ai(&instructions) { 80 } else { 30 };
            let run_at = Some(run_at.into());
            return Some(workflow_reading(
                value,
                Start::Schedule {
                    days: "daily".into(),
                    run_at,
                },
                instructions,
            ));
        }
    }
    let phrase = recurrence::phrase(&every_fixed(text), s.today)?;
    let days = day_codes(&phrase.rule)?;
    let mut rest = phrase.rest;
    let mut run_at = None;
    if let Some(p) = phrases(&rest, s.today, s.order)
        .into_iter()
        .find(|p| p.time.is_some() && p.date.is_none())
    {
        run_at = p.time.map(clock);
        rest = without(&rest, vec![(p.from, p.to)]);
    }
    let instructions = tidy(&rest);
    if instructions.is_empty() {
        return None;
    }
    let value = if asks_ai(&instructions) { 80 } else { 30 };
    Some(workflow_reading(
        value,
        Start::Schedule { days, run_at },
        instructions,
    ))
}

fn workflow_reading(value: u8, start: Start, instructions: String) -> Reading {
    Reading {
        score: value,
        intent: Intent::Workflow(Workflow {
            start,
            instructions,
        }),
    }
}

pub(super) fn record_of(word: &str) -> Option<&'static str> {
    const TASKS: &[&str] = &["task", "tasks", "todo", "todos", "to-do", "to-dos"];
    const EVENTS: &[&str] = &[
        "event",
        "events",
        "meeting",
        "meetings",
        "appointment",
        "appointments",
    ];
    const NOTES: &[&str] = &["note", "notes", "page", "pages"];
    if near_any(word, TASKS) {
        Some("Task")
    } else if near_any(word, EVENTS) {
        Some("CalendarEvent")
    } else if near_any(word, NOTES) {
        Some("Page")
    } else {
        None
    }
}

fn action_of(word: &str) -> Option<&'static str> {
    const ACTIONS: &[(&str, &[&str])] = &[
        (
            "created",
            &[
                "add", "adds", "added", "adding", "create", "creates", "created", "creating",
                "make", "makes", "made", "making", "write", "writes", "wrote", "written",
                "writing", "new",
            ],
        ),
        (
            "updated",
            &[
                "change", "changes", "changed", "changing", "update", "updates", "updated",
                "updating", "edit", "edits", "edited", "editing", "modify", "modifies", "modified",
            ],
        ),
        (
            "deleted",
            &[
                "delete", "deletes", "deleted", "deleting", "remove", "removes", "removed",
                "removing",
            ],
        ),
        (
            "completed",
            &[
                "complete",
                "completes",
                "completed",
                "completing",
                "finish",
                "finishes",
                "finished",
                "finishing",
                "done",
                "tick",
                "ticks",
                "ticked",
                "check",
                "checks",
                "checked",
            ],
        ),
    ];
    // Exact words first, so "made" is not read as a typo of "make".
    ACTIONS
        .iter()
        .find(|(_, words)| words.contains(&word))
        .or_else(|| {
            ACTIONS
                .iter()
                .find(|(_, words)| words.iter().any(|w| w.len() >= 5 && near(word, w)))
        })
        .map(|(action, _)| *action)
}

/// "when a task is completed, …", "whenever I add a note …", "every time
/// a meeting gets deleted …", "after a new task is created …".
fn change_start(text: &str, words: &[Word]) -> Option<(Start, String)> {
    const FILLER: &[&str] = &[
        "i", "someone", "anyone", "we", "you", "a", "an", "any", "the", "my", "is", "gets", "get",
        "was", "are", "has", "been", "have", "its", "it's", "off",
    ];
    for (i, w) in words.iter().enumerate() {
        let lead = match w.lower.as_str() {
            "when" | "whenever" | "once" | "after" | "if" | "wenever" | "whenevr" => 1,
            "each" | "every" | "any"
                if words.get(i + 1).is_some_and(|n| near(&n.lower, "time")) =>
            {
                2
            }
            "anytime" => 1,
            _ => continue,
        };
        let mut record = None;
        let mut action = None;
        let mut fresh = false;
        let mut end = i + lead;
        for (j, next) in words.iter().enumerate().skip(i + lead).take(6) {
            let word = next.lower.as_str();
            if FILLER.contains(&word) {
                end = j + 1;
                continue;
            }
            if word == "new" {
                fresh = true;
                end = j + 1;
                continue;
            }
            if record.is_none()
                && let Some(r) = record_of(word)
            {
                record = Some(r);
                end = j + 1;
                if action.is_some() {
                    break;
                }
                continue;
            }
            if action.is_none()
                && let Some(a) = action_of(word)
            {
                action = Some(a);
                end = j + 1;
                if record.is_some() {
                    break;
                }
                continue;
            }
            break;
        }
        let record = record?;
        let action = match action.or(fresh.then_some("created"))? {
            "completed" if record != "Task" => "updated",
            a => a,
        };
        let from = w.start;
        let to = words.get(end - 1).map_or(text.len(), |w| w.end);
        let rest = without(text, vec![(from, to)]);
        return Some((
            Start::Change {
                on_record: record,
                on_action: action,
            },
            rest,
        ));
    }
    None
}

fn number_word(word: &str) -> Option<i64> {
    Some(match word {
        "a" | "an" | "one" => 1,
        "two" => 2,
        "three" => 3,
        "four" => 4,
        "five" => 5,
        "six" => 6,
        "eight" => 8,
        "twelve" => 12,
        _ => return word.parse().ok(),
    })
}

/// "every 2 hours", "every hour", "hourly", "every 3h".
fn interval_start(text: &str, words: &[Word]) -> Option<(i64, String)> {
    let hour = |w: &str| matches!(w, "h" | "hr" | "hrs" | "hour" | "hours") || near(w, "hours");
    for (i, w) in words.iter().enumerate() {
        let found = if w.lower == "hourly" {
            Some((1, i, i))
        } else if matches!(w.lower.as_str(), "every" | "each" | "evry") {
            let next = words.get(i + 1);
            match next {
                Some(n) if hour(&n.lower) => Some((1, i, i + 1)),
                Some(n) => {
                    let digits = n.lower.trim_end_matches(|c: char| c.is_ascii_alphabetic());
                    if !digits.is_empty()
                        && digits.len() < n.lower.len()
                        && hour(&n.lower[digits.len()..])
                    {
                        digits.parse().ok().map(|h| (h, i, i + 1))
                    } else {
                        number_word(&n.lower).and_then(|h| {
                            words
                                .get(i + 2)
                                .filter(|u| hour(&u.lower))
                                .map(|_| (h, i, i + 2))
                        })
                    }
                }
                None => None,
            }
        } else {
            None
        };
        if let Some((hours, from, to)) = found
            && (1..=168).contains(&hours)
        {
            let rest = without(text, vec![(words[from].start, words[to].end)]);
            return Some((hours, rest));
        }
    }
    None
}

// Filters and moves.

/// What a run of words picks out of the member's records.
#[derive(Default)]
struct Selector {
    record: Option<&'static str>,
    status: Option<&'static str>,
    tag: Option<String>,
    project_id: Option<String>,
    from: Option<NaiveDate>,
    to: Option<NaiveDate>,
    priority: i64,
    text: Option<String>,
    /// "all", "everything".
    every: bool,
    /// The record word is plural ("tasks", "meetings").
    plural: bool,
    /// Words that are none of these.
    other: usize,
}

impl Selector {
    fn fields(&self) -> usize {
        [
            self.record.is_some(),
            self.status.is_some(),
            self.tag.is_some(),
            self.project_id.is_some(),
            self.from.is_some() || self.to.is_some(),
            self.priority > 0,
            self.text.is_some(),
        ]
        .iter()
        .filter(|f| **f)
        .count()
    }

    fn filter(self) -> Filter {
        Filter {
            record: match self.record {
                Some("CalendarEvent") => "events",
                Some("Page") => "notes",
                _ => "tasks",
            },
            status: self.status.unwrap_or("open"),
            tag: self.tag,
            project_id: self.project_id,
            from: self.from.map(ymd),
            to: self.to.map(ymd),
            priority: self.priority,
            text: self.text,
        }
    }
}

pub(super) const FILLER: &[&str] = &[
    "me",
    "my",
    "the",
    "a",
    "an",
    "any",
    "is",
    "are",
    "do",
    "i",
    "have",
    "that",
    "of",
    "for",
    "in",
    "with",
    "on",
    "up",
    "all",
    "every",
    "everything",
    "anything",
    "whats",
    "what's",
    "what",
    "which",
    "and",
    "or",
    "there",
    "got",
    "still",
    "please",
    "pls",
    "from",
    "stuff",
    "things",
    "thing",
    "items",
    "item",
    "s",
    "list",
    "show",
    "find",
    "due",
    "set",
    "it",
    "them",
    "those",
    "these",
    "rest",
    "else",
];

const DATE_LEADS: &[&str] = &[
    "due", "by", "before", "until", "till", "after", "since", "from", "on",
];

/// The first and last day of the week that `today` is in, or one `shift`
/// weeks from it, where weeks start on `first`.
pub(super) fn week_of(today: NaiveDate, shift: i64, first: Weekday) -> (NaiveDate, NaiveDate) {
    let back = Days::new(today.weekday().days_since(first).into());
    let start = (today - back)
        .checked_add_signed(chrono::TimeDelta::weeks(shift))
        .unwrap_or(today);
    (start, start + Days::new(6))
}

/// Reads `words` of `text` as a selection of records.
fn selector(text: &str, words: &[Word], s: &Settings) -> Selector {
    let mut sel = Selector::default();
    let mut used = vec![false; words.len()];
    let lower: Vec<&str> = words.iter().map(|w| w.lower.as_str()).collect();
    let set = |sel: &mut Selector, from: NaiveDate, to: NaiveDate| {
        sel.from = Some(from);
        sel.to = Some(to);
    };
    let mut i = 0;
    while i < words.len() {
        let w = lower[i];
        let next = lower.get(i + 1).copied().unwrap_or("");
        // "this week", "next month", "last week".
        if matches!(w, "this" | "next" | "nxt" | "last" | "coming")
            && (near(next, "week") || next == "wk" || near(next, "month"))
        {
            let shift: i64 = match w {
                "next" | "nxt" | "coming" => 1,
                "last" => -1,
                _ => 0,
            };
            if near(next, "month") {
                let first = s.today.with_day(1).unwrap_or(s.today);
                let first = if shift >= 0 {
                    first + Months::new(shift.unsigned_abs() as u32)
                } else {
                    first - Months::new(1)
                };
                let last = first + Months::new(1) - Days::new(1);
                set(&mut sel, first, last);
            } else {
                let (from, to) = week_of(s.today, shift, Weekday::Mon);
                set(&mut sel, from, to);
            }
            used[i] = true;
            used[i + 1] = true;
            i += 2;
            continue;
        }
        if matches!(w, "today" | "todays" | "today's" | "tonight" | "tonights") || near(w, "today")
        {
            set(&mut sel, s.today, s.today);
        } else if typo::day(w) == Some("tomorrow") || near(w, "tomorrow") || w == "tomorrow's" {
            let t = s.today + Days::new(1);
            set(&mut sel, t, t);
        } else if past::last_night(w, next) {
            let y = s.today - Days::new(1);
            set(&mut sel, y, y);
            used[i + 1] = true;
        } else if near(w, "yesterday") || past::day_before(w) {
            let y = s.today - Days::new(1);
            set(&mut sel, y, y);
        } else if near(w, "overdue") || w == "late" || w == "missed" {
            sel.status = Some("open");
            sel.to = Some(s.today - Days::new(1));
        } else if near_any(w, &["done", "completed", "finished", "ticked"]) {
            sel.status = Some("done");
        } else if near_any(w, &["unscheduled", "undated", "inbox"]) {
            sel.status = Some("inbox");
        } else if near_any(w, &["planned", "scheduled"]) {
            sel.status = Some("planned");
        } else if near_any(
            w,
            &[
                "open",
                "undone",
                "outstanding",
                "pending",
                "remaining",
                "unfinished",
                "left",
            ],
        ) {
            sel.status.get_or_insert("open");
        } else if near_any(w, &["urgent", "important"]) {
            sel.priority = 3;
        } else if matches!(w, "high" | "medium" | "med" | "low")
            && matches!(next, "priority" | "prio" | "pri")
        {
            sel.priority = match w {
                "high" => 3,
                "low" => 1,
                _ => 2,
            };
            used[i + 1] = true;
        } else if matches!(w, "priority" | "prio") && sel.priority > 0 {
            // "urgent priority": read with the word before it.
        } else if let Some(tag) = w.strip_prefix('#').filter(|t| !t.is_empty()) {
            match project_index(tag, s) {
                Some(p) => sel.project_id = Some(s.projects[p].id.clone()),
                None => {
                    sel.tag.get_or_insert_with(|| tag.to_string());
                }
            }
        } else if let Some(r) = record_of(w) {
            sel.record = Some(r);
            sel.plural |= w.ends_with('s');
        } else if matches!(
            w,
            "about"
                | "containing"
                | "mentioning"
                | "matching"
                | "called"
                | "named"
                | "titled"
                | "re"
        ) {
            let rest = words.get(i + 1).map_or("", |n| &text[n.start..]);
            let rest = tidy(rest);
            if !rest.is_empty() {
                sel.text = Some(rest);
                used.iter_mut().skip(i).for_each(|u| *u = true);
                break;
            }
        } else if matches!(
            w,
            "everything" | "all" | "every" | "anything" | "evrything" | "eveything"
        ) || near(w, "everything")
        {
            sel.every = true;
        } else if let Some(p) = project_at(&lower, i, s) {
            sel.project_id = Some(s.projects[p.0].id.clone());
            for u in used.iter_mut().skip(i).take(p.1) {
                *u = true;
            }
            i += p.1;
            continue;
        } else if day_name(w).is_some() || typo::day(w).is_some() {
            let name = day_name(w).or_else(|| typo::day(w));
            if let Some(day) = name.and_then(|n| weekday_from(s.today, n, true)) {
                place(&mut sel, i, &lower, day);
            }
        } else if FILLER.contains(&w) || DATE_LEADS.contains(&w) {
        } else {
            i += 1;
            continue;
        }
        used[i] = true;
        i += 1;
    }
    // Any other date, written as a date ("dec 12", "12/4"). One that goes on
    // after the words is where to move them ("the review 3pm to 4pm friday").
    let end = words.last().map_or(0, |w| w.end);
    for p in phrases(text, s.today, s.order) {
        let Some(day) = p.date.filter(|_| p.to <= end) else {
            continue;
        };
        let covered: Vec<usize> = (0..words.len())
            .filter(|&k| words[k].start >= p.from && words[k].end <= p.to)
            .collect();
        if covered.is_empty() || covered.iter().all(|&k| used[k]) {
            continue;
        }
        place(&mut sel, covered[0], &lower, day);
        for k in covered {
            used[k] = true;
        }
    }
    sel.other = used.iter().filter(|u| !**u).count();
    sel
}

/// A day the selection names, read with the word before it: "due by" and
/// "before" end the range, "after" and "since" start it, and otherwise the
/// range is that one day.
fn place(sel: &mut Selector, at: usize, lower: &[&str], day: NaiveDate) {
    let lead = at.checked_sub(1).map_or("", |k| lower[k]);
    match lead {
        "by" | "before" | "until" | "till" => sel.to = Some(day),
        "after" | "since" | "from" => sel.from = Some(day),
        _ => {
            sel.from = Some(day);
            sel.to = Some(day);
        }
    }
}

fn project_index(word: &str, s: &Settings) -> Option<usize> {
    let lower = word.to_lowercase();
    super::one_named(s.projects.iter().map(|p| {
        let keyword = p.keyword.as_deref() == Some(lower.as_str());
        super::Fit::of(keyword, &p.name, &p.other_names, |n| {
            n.replace(' ', "-") == lower
        })
    }))
}

/// A project named by its words from `lower[at]` on, longest name first:
/// its index and how many words it takes.
fn project_at(lower: &[&str], at: usize, s: &Settings) -> Option<(usize, usize)> {
    let longest = (s.projects.iter())
        .flat_map(|p| p.other_names.iter().chain([&p.name]))
        .map(|name| name.split_whitespace().count())
        .max()?;
    (1..=longest.min(lower.len() - at)).rev().find_map(|n| {
        let words: Vec<&str> = lower[at..at + n]
            .iter()
            .map(|w| w.trim_start_matches('@'))
            .collect();
        let named = super::one_named(s.projects.iter().map(|p| {
            super::Fit::of(false, &p.name, &p.other_names, |name| {
                name.split_whitespace().eq(words.iter().copied())
            })
        }));
        named.map(|index| (index, n))
    })
}

/// Words that start a request to see records.
const SHOW_VERBS: &[&str] = &[
    "show", "find", "list", "filter", "search", "view", "display", "get", "see", "what", "whats",
    "what's", "which", "open", "pull",
];

fn filter(text: &str, words: &[Word], s: &Settings) -> Option<Reading> {
    let first = words.first()?;
    let verb = SHOW_VERBS.contains(&first.lower.as_str())
        || (first.lower.len() >= 4
            && near_any(
                &first.lower,
                &["show", "find", "list", "filter", "search", "display"],
            ));
    let from = usize::from(verb);
    let rest = &words[from..];
    let sel = selector(text, rest, s);
    let due = rest
        .iter()
        .any(|w| w.lower == "due" || w.lower == "overdue");
    if sel.fields() == 0 && !due {
        return None;
    }
    let value = if verb && sel.other <= 1 {
        85
    } else if !verb && sel.other == 0 && (sel.record.is_some() || due) {
        65
    } else {
        return None;
    };
    Some(Reading {
        score: value,
        intent: Intent::Filter(sel.filter()),
    })
}

/// Words that ask to move tasks to another time or place.
pub(crate) const MOVE_VERBS: &[&str] = &[
    "move",
    "push",
    "shift",
    "reschedule",
    "postpone",
    "bump",
    "defer",
    "punt",
    "slide",
    "kick",
    "delay",
    "put",
    "roll",
    "carry",
];

fn bulk_move(text: &str, words: &[Word], s: &Settings) -> Option<Reading> {
    let lead = usize::from(
        words
            .first()
            .is_some_and(|w| matches!(w.lower.as_str(), "please" | "pls")),
    );
    let verb = words.get(lead)?;
    if !(MOVE_VERBS.contains(&verb.lower.as_str())
        || (verb.lower.len() >= 4 && near_any(&verb.lower, MOVE_VERBS)))
    {
        return None;
    }
    let body = &words[lead + 1..];
    // A shift: "back a day", "by 2 days", "out a week".
    let unit_days = |w: &str| -> Option<i64> {
        if near(w, "days") || w == "day" {
            Some(1)
        } else if near(w, "weeks") || w == "week" || w == "wk" || w == "wks" {
            Some(7)
        } else {
            None
        }
    };
    let mut shift = None;
    let mut cut = body.len();
    for (k, w) in body.iter().enumerate() {
        // Later only: "forward" means earlier to some and later to others.
        if matches!(w.lower.as_str(), "back" | "by" | "out") {
            let n = body.get(k + 1).and_then(|n| number_word(&n.lower));
            let u = body.get(k + 2).and_then(|u| unit_days(&u.lower));
            if let (Some(n), Some(u)) = (n, u) {
                shift = Some(n * u);
                cut = k;
                break;
            }
            if let Some(u) = body.get(k + 1).and_then(|u| unit_days(&u.lower)) {
                shift = Some(u);
                cut = k;
                break;
            }
        }
    }
    let mut to_due_on = None;
    let mut to_project_id = None;
    if shift.is_none() {
        let marker = body.iter().rposition(|w| {
            matches!(
                w.lower.as_str(),
                "to" | "until" | "till" | "til" | "onto" | "into" | "->" | "→"
            )
        })?;
        cut = marker;
        let target = body.get(marker + 1)?;
        let target_text = &text[target.start..];
        let target_words: Vec<&str> = body[marker + 1..]
            .iter()
            .map(|w| w.lower.as_str())
            .collect();
        if let Some(tag) = target_words[0].strip_prefix(['#', '@'])
            && let Some(p) = project_index(tag, s)
        {
            to_project_id = Some(s.projects[p].id.clone());
        } else if let Some((p, _)) = project_at(&target_words, 0, s).or_else(|| {
            (target_words[0] == "project")
                .then(|| project_at(&target_words, 1, s))
                .flatten()
        }) {
            to_project_id = Some(s.projects[p].id.clone());
        } else {
            let day = phrases(target_text, s.today, s.order)
                .into_iter()
                .find_map(|p| p.date)?;
            to_due_on = Some(ymd(day));
        }
    }
    let sel = selector(text, &body[..cut], s);
    // One record ("move the meeting to friday") is a task, not a move of
    // many: it needs "all", a plural or something besides the record kind.
    if !sel.every && !sel.plural && sel.fields() <= usize::from(sel.record.is_some()) {
        return None;
    }
    if sel.other > 1 {
        return None;
    }
    Some(Reading {
        score: 90,
        intent: Intent::BulkMove(BulkMove {
            filter: sel.filter(),
            to_due_on,
            to_project_id,
            shift_days: shift,
        }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    /// The cases the server and the device are tested with too.
    #[test]
    fn every_case_in_the_shared_table_reads_as_recorded() {
        let table: Value =
            serde_json::from_str(include_str!("intent_cases.json")).expect("cases are JSON");
        let projects: Vec<Project> =
            serde_json::from_value(table["projects"].clone()).expect("projects");
        let mut failures = Vec::new();
        for case in table["cases"].as_array().expect("cases") {
            let text = case["text"].as_str().expect("text");
            let today = NaiveDate::parse_from_str(
                case["today"]
                    .as_str()
                    .unwrap_or(table["today"].as_str().expect("today")),
                "%Y-%m-%d",
            )
            .expect("a date");
            let order = DateOrder::of_format(case["order"].as_str().unwrap_or(""));
            let s = Settings {
                today,
                order,
                projects: &projects,
            };
            let got = serde_json::to_value(readings(text, &s)).expect("JSON");
            if got != case["readings"] {
                failures.push(format!(
                    "{text:?}\n  want {}\n  got  {got}",
                    case["readings"]
                ));
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn a_request_names_a_project_by_another_name() {
        let project = |id: &str, name: &str, others: &[&str]| Project {
            id: id.into(),
            name: name.into(),
            keyword: None,
            other_names: others.iter().map(|n| n.to_string()).collect(),
        };
        let projects = [
            project("a", "Home Renovation", &["The Loft", "Shed"]),
            project("b", "Garden", &["Shed"]),
            project("c", "Allotment", &["Garden"]),
        ];
        let s = Settings {
            today: NaiveDate::from_ymd_opt(2026, 11, 3).expect("a date"),
            order: None,
            projects: &projects,
        };
        for (text, wanted) in [
            ("show tasks in the loft", Some("a")),
            ("show tasks #the-loft", Some("a")),
            ("show tasks in shed", None),
            ("show tasks #shed", None),
            ("show tasks in garden", Some("b")),
            ("show tasks #garden", Some("b")),
        ] {
            let read = serde_json::to_value(readings(text, &s)).expect("JSON");
            let filter = (read.as_array().into_iter().flatten()).find(|r| r["kind"] == "filter");
            let project = filter.and_then(|r| r["project_id"].as_str());
            assert_eq!(project, wanted, "{text}: {read}");
        }
    }

    /// Words typed on another day's page. Today is Tuesday 3 November.
    #[test]
    fn a_line_that_names_no_day_is_on_the_day_of_its_page() {
        let date = |day| NaiveDate::from_ymd_opt(2026, 11, day).expect("a date");
        let s = Settings {
            today: date(3),
            order: None,
            projects: &[],
        };
        // The line, the page's day, and the due day and time of the task.
        let tasks = [
            ("gym at 5pm", 4, 4, Some("2026-11-04T17:00")),
            ("5pm gym", 4, 4, Some("2026-11-04T17:00")),
            ("gym 17:30", 2, 2, Some("2026-11-02T17:30")),
            ("gym", 4, 4, None),
            ("gym at 24:00", 4, 5, Some("2026-11-05T00:00")),
            (
                "take pills every day at 8am",
                4,
                4,
                Some("2026-11-04T08:00"),
            ),
            ("gym today at 5pm", 4, 3, Some("2026-11-03T17:00")),
            ("gym tdy 5pm", 4, 3, Some("2026-11-03T17:00")),
            ("gym tomorrow at 5pm", 6, 4, Some("2026-11-04T17:00")),
            ("gym tomorow 5pm", 2, 4, Some("2026-11-04T17:00")),
            ("gym friday 5pm", 4, 6, Some("2026-11-06T17:00")),
            ("gym tonight 7pm", 4, 3, Some("2026-11-03T19:00")),
            ("gym tonite 7pm", 4, 3, Some("2026-11-03T19:00")),
            ("gym this evening 7pm", 4, 3, Some("2026-11-03T19:00")),
            ("gym tonight", 4, 3, None),
            ("print today's slides", 4, 4, None),
            ("print todays slides", 4, 4, None),
            (
                "review today’s notes at 5pm",
                4,
                4,
                Some("2026-11-04T17:00"),
            ),
            ("watch tonight's game 7pm", 4, 4, Some("2026-11-04T19:00")),
            (
                "submit this morning's worksheet at 5pm",
                4,
                4,
                Some("2026-11-04T17:00"),
            ),
            ("print today's slides tonight", 4, 3, None),
            ("gym every friday 5pm", 10, 6, Some("2026-11-06T17:00")),
            // A past page and a Saturday's.
            ("gym every weekday 9am", 2, 3, Some("2026-11-03T09:00")),
            ("gym every weekday 9am", 7, 3, Some("2026-11-03T09:00")),
            ("gym weekdays", 7, 3, None),
            ("gym every mon and wed 5pm", 2, 4, Some("2026-11-04T17:00")),
            ("gym every mon and wed 5pm", 7, 4, Some("2026-11-04T17:00")),
            ("gym every tuesday 5pm", 10, 3, Some("2026-11-03T17:00")),
            // 24:00 is the start of the next day.
            ("gym friday at 24:00", 4, 7, Some("2026-11-07T00:00")),
            ("gym at 24:00 on fridy", 4, 7, Some("2026-11-07T00:00")),
            ("gym every friday at 24:00", 10, 7, Some("2026-11-07T00:00")),
            ("gym every weekday at 24:00", 2, 4, Some("2026-11-04T00:00")),
        ];
        for (line, page, due, at) in tasks {
            let read = readings_on(line, &s, date(page));
            let task = read.iter().find_map(|r| match &r.intent {
                Intent::Task { tasks, .. } => tasks.first(),
                _ => None,
            });
            let task = task.expect("a task reading");
            let want = (Some(ymd(date(due))), at.map(str::to_string));
            assert_eq!(
                (task.due_on.clone(), task.scheduled_at.clone()),
                want,
                "{line}"
            );
        }
        let events = [
            ("dinner with sam 7pm", 4, 4, Some("19:00")),
            ("dinner with sam 7-9pm", 2, 2, Some("19:00")),
            ("dinner with sam", 4, 4, None),
            ("dinner with sam at 24:00", 4, 5, Some("00:00")),
            ("dinner with sam today 7pm", 4, 3, Some("19:00")),
            ("dinner with sam tonight", 4, 3, None),
            ("dinner with sam last night 7pm", 4, 2, Some("19:00")),
            ("dinner with sam friday 7pm", 4, 6, Some("19:00")),
            ("watch tonight's game 7pm", 4, 4, Some("19:00")),
            ("gym every friday 5pm", 10, 6, Some("17:00")),
            ("gym every friday", 10, 6, None),
            ("gym every weekday 9am", 2, 3, Some("09:00")),
            ("gym every weekday 9am", 7, 3, Some("09:00")),
            ("gym every mon and wed 5pm", 7, 4, Some("17:00")),
            ("gym every day 5pm", 10, 10, Some("17:00")),
            ("gym every tuesday 5pm", 10, 3, Some("17:00")),
            ("gym friday at 24:00", 4, 7, Some("00:00")),
            ("gym at 24:00 on fridy", 4, 7, Some("00:00")),
            ("gym every friday at 24:00", 10, 7, Some("00:00")),
            ("gym every weekday at 24:00", 2, 4, Some("00:00")),
        ];
        for (line, page, day, time) in events {
            let read = readings_on(line, &s, date(page));
            let event = read.iter().find_map(|r| match &r.intent {
                Intent::Event(event) => Some(event),
                _ => None,
            });
            let event = event.expect("an event reading");
            let want = (Some(ymd(date(day))), time.map(str::to_string));
            assert_eq!((event.date.clone(), event.time.clone()), want, "{line}");
        }
        // On a day already gone, only a line that names a day is as sure to
        // be a task or an event as on today's page.
        let best = |line, day| {
            let read = readings_on(line, &s, date(day));
            read.iter().map(|r| r.score).max()
        };
        for line in [
            "gym at 5pm",
            "dinner with sam 7pm",
            "read 30m #study",
            "print today's slides at 5pm",
        ] {
            assert_eq!(best(line, 2), Some(60), "{line}");
            assert!(best(line, 4) >= Some(70), "{line}");
        }
        for line in [
            "gym tomorrow at 5pm",
            "gym tonight 7pm",
            "gym every friday 5pm",
            "dinner with sam last night 7pm",
        ] {
            assert!(best(line, 2) >= Some(70), "{line}");
        }
        // Each line of a list on its own, and no chip picked that today's
        // page would not pick.
        let list = "gym at 5pm\ncall mum tonight 7pm\nbuy milk";
        let read = readings_on(list, &s, date(4));
        let Intent::Task { tasks, .. } = &read[0].intent else {
            panic!("a list reads as tasks");
        };
        let due: Vec<_> = tasks.iter().map(|t| t.due_on.as_deref()).collect();
        assert_eq!(
            due,
            [Some("2026-11-04"), Some("2026-11-03"), Some("2026-11-04")]
        );
        assert_eq!(readings_on("buy milk", &s, date(4))[0].score, 60);
    }

    /// A repeated chore stays a task or a routine, and a workflow is at most
    /// a weak second reading; repeated work on the workspace's own records
    /// reads first as a workflow. Typed the way people type.
    #[test]
    fn a_repeated_chore_is_not_read_first_as_a_workflow() {
        let chores = [
            "clean the bathroom every saturday",
            "water plants every 3 days",
            "remind me to call mum sundays",
            "take out the bins every tuesday 7pm",
            "tidy my desk every friday",
            "evry sunday clean teh kitchen",
            "make the bed every day",
            "email the landlord every friday 5pm",
            "check the mail every day",
            "plan meals every sunday",
            "every 2 hours drink water",
            "review my goals each monday 9am",
            "water the plants every friday",
            "sort the recycling every thursday night",
            "every weekday send the kids to school at 8",
        ];
        let asks = [
            "every friday 4pm summarise my week",
            "each morning sort my inbox notes",
            "evry monday tidy my tasks",
            "every weekday at 9am send me a digest of overdue tasks",
            "evry friday sumarise the notes i wrote",
            "every fridy summarise the notes i wrote",
            "every sunday review my projects and draft next week's plan",
            "every 6 hours tidy my inbox notes",
            "every monday give me a list of tasks without a project",
            "each friday file my captures into folders",
            "every day at 8am brief me on today's meetings",
            "every wednesday check my calender for clashes",
        ];
        let s = Settings {
            today: NaiveDate::from_ymd_opt(2026, 12, 19).expect("a date"),
            order: DateOrder::of_format(""),
            projects: &[],
        };
        let mut failures = Vec::new();
        for text in chores {
            let got = readings(text, &s);
            let workflow = got
                .iter()
                .find(|r| matches!(r.intent, Intent::Workflow(_)))
                .map(|r| r.score);
            if matches!(got[0].intent, Intent::Workflow(_)) || workflow.is_some_and(|v| v >= 70) {
                failures.push(format!("chore {text:?} read as a workflow ({workflow:?})"));
            }
        }
        for text in asks {
            let got = readings(text, &s);
            if !matches!(got[0].intent, Intent::Workflow(_)) || got[0].score < 70 {
                failures.push(format!(
                    "ask {text:?} first read as {:?}",
                    got[0].intent.rank()
                ));
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn a_part_of_the_day_after_a_repeat_sets_the_workflows_time() {
        // The days, the time and the rest of the text.
        let cases = [
            (
                "every fridy afternoon, list my tasks",
                "FR",
                Some("14:00"),
                "list my tasks",
            ),
            (
                "monday and wednesday nights, list my tasks",
                "MO,WE",
                Some("21:00"),
                "list my tasks",
            ),
            (
                "weekday mornings, list my tasks",
                "weekdays",
                Some("08:00"),
                "list my tasks",
            ),
            (
                "list my tasks on friday afternoons",
                "FR",
                Some("14:00"),
                "list my tasks",
            ),
            (
                "every friday in the evening, list my tasks",
                "FR",
                Some("18:00"),
                "list my tasks",
            ),
            (
                "every friday afternoon at 4pm, list my tasks",
                "FR",
                Some("16:00"),
                "list my tasks",
            ),
            (
                "every friday evening at 8, list my tasks",
                "FR",
                Some("20:00"),
                "list my tasks",
            ),
            (
                "every evening at 8, list my tasks",
                "daily",
                Some("20:00"),
                "list my tasks",
            ),
            (
                "every morning at 7, list my tasks",
                "daily",
                Some("07:00"),
                "list my tasks",
            ),
            (
                "every friday at 6:30 in the morning, list my tasks",
                "FR",
                Some("06:30"),
                "list my tasks",
            ),
            (
                "every day at 7 in the morning, list my tasks",
                "daily",
                Some("07:00"),
                "list my tasks",
            ),
            (
                "every morning at 7pm, list my tasks",
                "daily",
                Some("19:00"),
                "list my tasks",
            ),
            (
                "every morning at 13:00, list my tasks",
                "daily",
                Some("13:00"),
                "list my tasks",
            ),
            (
                "every night at 12, list my tasks",
                "daily",
                Some("00:00"),
                "list my tasks",
            ),
            (
                "every night at 12pm, list my tasks",
                "daily",
                Some("12:00"),
                "list my tasks",
            ),
            (
                "every night at noon, list my tasks",
                "daily",
                Some("12:00"),
                "list my tasks",
            ),
            (
                "friday nights at 1, list my tasks",
                "FR",
                Some("01:00"),
                "list my tasks",
            ),
            (
                "every night at 4:30, list my tasks",
                "daily",
                Some("04:30"),
                "list my tasks",
            ),
            (
                "every night at 1p, list my tasks",
                "daily",
                Some("13:00"),
                "list my tasks",
            ),
            (
                "every night at 7, list my tasks",
                "daily",
                Some("19:00"),
                "list my tasks",
            ),
            (
                "every afternoon at 1, list my tasks",
                "daily",
                Some("13:00"),
                "list my tasks",
            ),
            (
                "every evening at 6:30, list my tasks",
                "daily",
                Some("18:30"),
                "list my tasks",
            ),
            (
                "every friday, list my top 3 in the morning",
                "FR",
                None,
                "list my top 3 in the morning",
            ),
            (
                "every morning, list events after 3pm",
                "daily",
                Some("08:00"),
                "list events after 3pm",
            ),
            (
                "every friday, list my monday afternoons tasks",
                "FR",
                None,
                "list my monday afternoons tasks",
            ),
            (
                "every friday, afternoon tasks need a review",
                "FR",
                None,
                "afternoon tasks need a review",
            ),
            (
                "send me a daily morning briefing",
                "daily",
                None,
                "send me a morning briefing",
            ),
            (
                "every weekday at 8, list events from 6:30 in the evening",
                "weekdays",
                Some("08:00"),
                "list events from 6:30 in the evening",
            ),
            (
                "every friday afternoon, list events from 6:30 in the evening",
                "FR",
                Some("14:00"),
                "list events from 6:30 in the evening",
            ),
            (
                "every friday evening, list my tasks at 8pm",
                "FR",
                Some("18:00"),
                "list my tasks at 8pm",
            ),
            (
                "every friday at 8 in the evening list my tasks",
                "FR",
                Some("20:00"),
                "list my tasks",
            ),
            (
                "every friday at 8 list my tasks",
                "FR",
                None,
                "8 list my tasks",
            ),
            (
                "8pm every evening, list my tasks",
                "daily",
                Some("20:00"),
                "list my tasks",
            ),
            (
                "list my tasks at 8 every evening",
                "daily",
                Some("20:00"),
                "list my tasks",
            ),
            (
                "list events after 3pm every evening",
                "daily",
                Some("18:00"),
                "list events after 3pm",
            ),
            (
                "every friday evening at 8.30, list my tasks",
                "FR",
                Some("20:30"),
                "list my tasks",
            ),
            (
                "every friday evening at half past 8 list my tasks",
                "FR",
                Some("20:30"),
                "list my tasks",
            ),
            (
                "every friday at 8.30, list my tasks",
                "FR",
                None,
                "8.30, list my tasks",
            ),
            (
                "every friday at half past 8, list my tasks",
                "FR",
                Some("08:30"),
                "list my tasks",
            ),
            (
                "every friday evening at quarter past 8, list my tasks",
                "FR",
                None,
                "evening at quarter past 8, list my tasks",
            ),
            (
                "every friday evening at 6 to 8, list my tasks",
                "FR",
                None,
                "evening at 6 to 8, list my tasks",
            ),
            (
                "every friday at 12 in the morning, list my tasks",
                "FR",
                Some("00:00"),
                "list my tasks",
            ),
            (
                "every friday at 12, list my tasks",
                "FR",
                Some("12:00"),
                "list my tasks",
            ),
            (
                "every monday morning and friday afternoon, list my tasks",
                "MO",
                None,
                "morning and friday afternoon, list my tasks",
            ),
            (
                "every monday and friday afternoon, list my tasks",
                "MO,FR",
                Some("14:00"),
                "list my tasks",
            ),
            (
                "every friday morning, summarise notes about Evert",
                "FR",
                Some("08:00"),
                "summarise notes about Evert",
            ),
        ];
        let s = Settings {
            today: NaiveDate::from_ymd_opt(2026, 11, 3).expect("a date"),
            order: DateOrder::of_format(""),
            projects: &[],
        };
        for (text, days, run_at, instructions) in cases {
            let got = readings(text, &s)
                .into_iter()
                .find_map(|r| match r.intent {
                    Intent::Workflow(w) => Some(w),
                    _ => None,
                })
                .unwrap_or_else(|| panic!("{text:?} names no workflow"));
            let start = Start::Schedule {
                days: days.into(),
                run_at: run_at.map(String::from),
            };
            assert_eq!(
                (got.start, got.instructions.as_str()),
                (start, instructions),
                "{text}"
            );
        }
        for name in [
            "add milk to Sunday Mornings project",
            "add milk to Sunday Mornings",
            "Sunday Mornings project, add milk",
            "summarise notes on Sunday Mornings project",
        ] {
            let got = readings(name, &s);
            assert!(matches!(got[0].intent, Intent::Task { .. }), "{name}");
            assert!(
                !got.iter().any(|r| matches!(r.intent, Intent::Workflow(_))),
                "{name}"
            );
        }
    }

    /// Today is Thursday 24 December 2026.
    #[test]
    fn a_line_is_several_events_when_each_part_is_an_event_on_a_day_of_its_own() {
        let s = Settings {
            today: NaiveDate::from_ymd_opt(2026, 12, 24).expect("a date"),
            order: DateOrder::of_format("dmy"),
            projects: &[],
        };
        // The line, then the title, date and time of each event it is picked
        // as; none for a line that is not picked as several events.
        type Row<'a> = (&'a str, &'a [(&'a str, &'a str, &'a str)]);
        let rows: &[Row] = &[
            (
                "physics exam 12 jan, chem exam 14 jan",
                &[
                    ("physics exam", "2027-01-12", ""),
                    ("chem exam", "2027-01-14", ""),
                ],
            ),
            (
                "physics exam 12 jan 9am and chem exam 14 jan 2pm",
                &[
                    ("physics exam", "2027-01-12", "09:00"),
                    ("chem exam", "2027-01-14", "14:00"),
                ],
            ),
            (
                "lunch with sam friday; dinner with ana sat",
                &[
                    ("lunch with sam", "2026-12-25", ""),
                    ("dinner with ana", "2026-12-26", ""),
                ],
            ),
            (
                "yoga class every tuesday 6pm, until 12 feb, dentist friday",
                &[
                    ("yoga class", "2026-12-29", "18:00"),
                    ("dentist", "2026-12-25", ""),
                ],
            ),
            // "Mon", "sat" and "wed" are days here, as for the tasks.
            (
                "lunch with sam friday, dentist 3pm mon",
                &[
                    ("lunch with sam", "2026-12-25", ""),
                    ("dentist", "2026-12-28", "15:00"),
                ],
            ),
            (
                "dinner with ana 7pm sat, chem class at 3 wed, lunch friday",
                &[
                    ("dinner with ana", "2026-12-26", "19:00"),
                    ("chem class", "2026-12-30", "15:00"),
                    ("lunch", "2026-12-25", ""),
                ],
            ),
            // Something to do about an event is a task.
            (
                "study for physics exam friday, revise for chem exam monday",
                &[],
            ),
            ("book dentist friday, buy birthday card monday", &[]),
            ("dinner with ana friday, prepare for interview monday", &[]),
            ("studdy for physics exam friday, chem exam monday", &[]),
            ("CS220: study for exam friday, quiz prep class monday", &[]),
            // A label's own words make no event, and can be the to-do verb.
            ("physics exam: flashcards friday, notes monday", &[]),
            ("wedding: flowers friday, cake monday", &[]),
            ("revise: chem exam friday, physics exam monday", &[]),
            (
                "CS220: midterm exam friday, final exam 12 jan",
                &[
                    ("CS220: midterm exam", "2026-12-25", ""),
                    ("CS220: final exam", "2027-01-12", ""),
                ],
            ),
            (
                "book club dinner friday, chem exam monday",
                &[
                    ("book club dinner", "2026-12-25", ""),
                    ("chem exam", "2026-12-28", ""),
                ],
            ),
            ("essay friday, physics exam 12 jan", &[]),
            ("physics exam 12 jan, chem", &[]),
            ("physics exam 12 jan, chem exam", &[]),
            ("physics exam 12 jan", &[]),
            ("dinner with sam friday, back monday", &[]),
            ("- physics exam 12 jan, chem exam 14 jan", &[]),
            ("is the exam friday, and the party monday?", &[]),
            ("had lunch with sam friday, dinner with ana saturday", &[]),
            (
                "lunch friday with the whole family from out of town again, and dinner on monday with ana",
                &[],
            ),
        ];
        let mut wrong = Vec::new();
        for (text, want) in rows {
            let read = serde_json::to_value(readings(text, &s)).expect("readings");
            let best = &read[0];
            let picked = best["score"].as_u64() > Some(PROSE.into());
            let field = |event: &serde_json::Value, name: &str| {
                event[name].as_str().unwrap_or_default().to_string()
            };
            let got: Vec<_> = best["events"]
                .as_array()
                .filter(|_| picked)
                .into_iter()
                .flatten()
                .map(|e| (field(e, "title"), field(e, "date"), field(e, "time")))
                .collect();
            let want: Vec<_> = want
                .iter()
                .map(|(title, date, time)| (title.to_string(), date.to_string(), time.to_string()))
                .collect();
            // The other choice is the same parts as tasks, on the same days.
            let tasks: Vec<_> = read
                .as_array()
                .into_iter()
                .flatten()
                .find_map(|r| r["tasks"].as_array())
                .into_iter()
                .flatten()
                .map(|t| field(t, "due_on"))
                .collect();
            let days: Vec<_> = got.iter().map(|(_, date, _)| date.clone()).collect();
            if got != want || !got.is_empty() && days != tasks {
                wrong.push(format!("{text}: {got:?}, tasks on {tasks:?}"));
            }
        }
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    }

    /// Today is Thursday 24 December 2026.
    #[test]
    fn a_line_is_several_tasks_only_when_each_part_has_a_day_of_its_own() {
        let s = Settings {
            today: NaiveDate::from_ymd_opt(2026, 12, 24).expect("a date"),
            order: DateOrder::of_format("dmy"),
            projects: &[],
        };
        let split = |text: &str| -> Vec<(String, String)> {
            let read = readings(text, &s);
            let task = read.into_iter().find_map(|r| match r.intent {
                Intent::Task { tasks, .. } => Some(tasks),
                _ => None,
            });
            task.expect("a task reading")
                .into_iter()
                .map(|t| (t.title, t.due_on.unwrap_or_default()))
                .collect()
        };
        // The line, then each task's title and due day.
        let several: &[(&str, &[(&str, &str)])] = &[
            (
                "essay on tides due next friday, stats quiz 12 jan, library books back by monday",
                &[
                    ("essay on tides", "2026-12-25"),
                    ("stats quiz", "2027-01-12"),
                    ("library books back", "2026-12-28"),
                ],
            ),
            (
                "quiz friday and essay monday",
                &[("quiz", "2026-12-25"), ("essay", "2026-12-28")],
            ),
            (
                "essay due fri; quiz 12 jan.",
                &[("essay", "2026-12-25"), ("quiz", "2027-01-12")],
            ),
            (
                "pay rent friday, and call the plumber monday",
                &[
                    ("pay rent", "2026-12-25"),
                    ("call the plumber", "2026-12-28"),
                ],
            ),
            (
                "gym every monday, swim every friday",
                &[("gym", "2026-12-28"), ("swim", "2026-12-25")],
            ),
            (
                "bread and milk friday, pay $1,000 bond monday",
                &[
                    ("bread and milk", "2026-12-25"),
                    ("pay $1,000 bond", "2026-12-28"),
                ],
            ),
            // Offered beside the two events.
            (
                "lunch with sam friday, dinner with ana saturday",
                &[
                    ("lunch with sam", "2026-12-25"),
                    ("dinner with ana", "2026-12-26"),
                ],
            ),
            (
                "physics exam 12 jan, chem exam 14 jan",
                &[("physics exam", "2027-01-12"), ("chem exam", "2027-01-14")],
            ),
            (
                "essay jan 12, 2027 and quiz feb 3",
                &[("essay", "2027-01-12"), ("quiz", "2027-02-03")],
            ),
            (
                "essay fri, quiz wed",
                &[("essay", "2026-12-25"), ("quiz", "2026-12-30")],
            ),
            (
                "swim sat and essay due mon",
                &[("swim", "2026-12-26"), ("essay", "2026-12-28")],
            ),
            (
                "call mum friday, then book flights monday",
                &[("call mum", "2026-12-25"), ("book flights", "2026-12-28")],
            ),
            (
                "call mum friday and then book flights monday",
                &[("call mum", "2026-12-25"), ("book flights", "2026-12-28")],
            ),
            (
                "essay friday, starting the new job 12 jan",
                &[
                    ("essay", "2026-12-25"),
                    ("starting the new job", "2027-01-12"),
                ],
            ),
            // A part that belongs to the one before it stays with it.
            (
                "yoga every tuesday, until 12 feb, essay friday",
                &[("yoga", "2026-12-29"), ("essay", "2026-12-25")],
            ),
            (
                "essay (draft and notes) friday, quiz monday",
                &[
                    ("essay (draft and notes)", "2026-12-25"),
                    ("quiz", "2026-12-28"),
                ],
            ),
            (
                "gym every mon, wed and fri, essay due 12 jan",
                &[("gym", "2026-12-25"), ("essay", "2027-01-12")],
            ),
            (
                "essay friday, back up the laptop monday",
                &[
                    ("essay", "2026-12-25"),
                    ("back up the laptop", "2026-12-28"),
                ],
            ),
            // The label belongs to each part, up to the next label.
            (
                "CS220: essay friday, quiz monday",
                &[
                    ("CS220: essay", "2026-12-25"),
                    ("CS220: quiz", "2026-12-28"),
                ],
            ),
            (
                "CS220: essay friday and quiz monday",
                &[
                    ("CS220: essay", "2026-12-25"),
                    ("CS220: quiz", "2026-12-28"),
                ],
            ),
            (
                "CS220: essay friday, MA101: quiz monday, lab report 12 jan",
                &[
                    ("CS220: essay", "2026-12-25"),
                    ("MA101: quiz", "2026-12-28"),
                    ("MA101: lab report", "2027-01-12"),
                ],
            ),
            // "Email" is for each person named.
            (
                "email sam friday, ana monday",
                &[("email sam", "2026-12-25"), ("email ana", "2026-12-28")],
            ),
            (
                "email sam friday and ana monday",
                &[("email sam", "2026-12-25"), ("email ana", "2026-12-28")],
            ),
            (
                "home: call mum friday, dad sunday and the plumber monday",
                &[
                    ("home: call mum", "2026-12-25"),
                    ("home: call dad", "2026-12-27"),
                    ("home: call the plumber", "2026-12-28"),
                ],
            ),
            (
                "call the dentist friday, ana monday, my doctor 12 jan",
                &[
                    ("call the dentist", "2026-12-25"),
                    ("call ana", "2026-12-28"),
                    ("call my doctor", "2027-01-12"),
                ],
            ),
            (
                "call mum friday, anne-marie monday",
                &[
                    ("call mum", "2026-12-25"),
                    ("call anne-marie", "2026-12-28"),
                ],
            ),
            (
                "call o'brien friday, sam monday",
                &[("call o'brien", "2026-12-25"), ("call sam", "2026-12-28")],
            ),
            (
                "call mum friday, check-in monday",
                &[("call mum", "2026-12-25"), ("check-in", "2026-12-28")],
            ),
            (
                "call mum friday, Ana Lee monday, uncle bob 12 jan",
                &[
                    ("call mum", "2026-12-25"),
                    ("call Ana Lee", "2026-12-28"),
                    ("call uncle bob", "2027-01-12"),
                ],
            ),
            (
                "Call mum friday, Pay Rent monday",
                &[("Call mum", "2026-12-25"), ("Pay Rent", "2026-12-28")],
            ),
            (
                "call mum friday, gardening monday, physio 12 jan",
                &[
                    ("call mum", "2026-12-25"),
                    ("gardening", "2026-12-28"),
                    ("physio", "2027-01-12"),
                ],
            ),
            (
                "pay rent friday and laundry monday",
                &[("pay rent", "2026-12-25"), ("laundry", "2026-12-28")],
            ),
            (
                "cabin fri-sun, pay rent monday",
                &[("cabin fri-sun", "2026-12-25"), ("pay rent", "2026-12-28")],
            ),
            (
                "gym tuesday and thursday, essay friday",
                &[
                    ("gym tuesday and thursday", "2026-12-29"),
                    ("essay", "2026-12-25"),
                ],
            ),
            (
                "gym mon, wed, fri 7am, essay thursday",
                &[("gym", "2026-12-25"), ("essay", "2026-12-31")],
            ),
            (
                "friday at gym, monday at work",
                &[("at gym", "2026-12-25"), ("at work", "2026-12-28")],
            ),
            (
                "essay draft friday, final monday",
                &[("essay draft", "2026-12-25"), ("final", "2026-12-28")],
            ),
            (
                "order cake friday, collect saturday",
                &[("order cake", "2026-12-25"), ("collect", "2026-12-26")],
            ),
            (
                "pay rent friday, poster due monday",
                &[("pay rent", "2026-12-25"), ("poster", "2026-12-28")],
            ),
            (
                "call mum friday, parkrun monday",
                &[("call mum", "2026-12-25"), ("parkrun", "2026-12-28")],
            ),
            (
                "call dentist friday, plumber monday",
                &[
                    ("call dentist", "2026-12-25"),
                    ("call plumber", "2026-12-28"),
                ],
            ),
            (
                "friday drive to york, monday work",
                &[("drive to york", "2026-12-25"), ("work", "2026-12-28")],
            ),
            (
                "Essay Friday With Sam, Gym Monday",
                &[("Essay With Sam", "2026-12-25"), ("Gym", "2026-12-28")],
            ),
            (
                "essay friday Room 4, gym monday",
                &[("essay Room 4", "2026-12-25"), ("gym", "2026-12-28")],
            ),
            (
                "the essay is friday, the quiz is monday",
                &[
                    ("the essay is", "2026-12-25"),
                    ("the quiz is", "2026-12-28"),
                ],
            ),
            // These colons end no label.
            (
                "email sam re: invoice friday, pay rent monday",
                &[
                    ("email sam re: invoice", "2026-12-25"),
                    ("pay rent", "2026-12-28"),
                ],
            ),
            (
                "watch Dune: Part Two friday, gym saturday",
                &[
                    ("watch Dune: Part Two", "2026-12-25"),
                    ("gym", "2026-12-26"),
                ],
            ),
            (
                "call mum: ask about flights friday, pay rent monday",
                &[
                    ("call mum: ask about flights", "2026-12-25"),
                    ("pay rent", "2026-12-28"),
                ],
            ),
            (
                "essay (part 1: intro) friday, gym saturday",
                &[
                    ("essay (part 1: intro)", "2026-12-25"),
                    ("gym", "2026-12-26"),
                ],
            ),
            (
                "call mum friday, dentist monday",
                &[("call mum", "2026-12-25"), ("dentist", "2026-12-28")],
            ),
            (
                "call mum friday, laundry monday",
                &[("call mum", "2026-12-25"), ("laundry", "2026-12-28")],
            ),
            (
                "call mum friday and laundry monday",
                &[("call mum", "2026-12-25"), ("laundry", "2026-12-28")],
            ),
            (
                "call mum friday, pay rent monday",
                &[("call mum", "2026-12-25"), ("pay rent", "2026-12-28")],
            ),
            (
                "stats quiz friday, essay monday",
                &[("stats quiz", "2026-12-25"), ("essay", "2026-12-28")],
            ),
        ];
        let mut wrong = Vec::new();
        for (text, want) in several {
            let want: Vec<_> = want
                .iter()
                .map(|(title, due)| (title.to_string(), due.to_string()))
                .collect();
            let got = split(text);
            if got != want {
                wrong.push(format!("{text}: {got:?}"));
            }
        }
        let one = [
            "gym every monday, except 4 jan",
            "gym every monday, starting 12 jan",
            "gym every monday, from 12 jan",
            "yoga every tuesday, ends 12 feb",
            "gym every monday, skip 4 jan",
            "call mum friday, she flies out monday",
            "call mum friday, she's back monday",
            "call mum friday, as she flies out monday",
            "call mum friday, while sam is away until monday",
            "call the dentist friday, remind me thursday",
            "call mum friday, then monday",
            "essay jan 12, 2027",
            "essay (draft friday, final monday)",
            "essay (draft friday and final monday)",
            "read [[Essay friday, quiz monday]]",
            "essay fri, lie in the sun",
            "gym fri, wed",
            "essay mon, quiz wed",
            "gym monday and wednesday",
            "gym mon, wed and fri",
            "gym every mon, wed and fri",
            "gym every mon, wed & fri",
            "gym every tue, thu and sat",
            "flight to perth 12 jan, back 19 jan",
            "call sam friday, returning monday",
            "call mum friday, her flight is monday",
            "call ana friday, his train is monday",
            "essay due friday, study for SAT",
            "read [essay friday, quiz monday]",
            "print [essay friday, quiz](https://example.com) monday",
            "trip 12 jan and 14 jan",
            "book flights for 12 jan and 19 jan",
            "dentist friday, 12 jan",
            "call mum friday, 5pm",
            "gym 5pm, dinner 7pm",
            "milk and eggs friday",
            "essay on tides, 2000 words, due friday",
            "due friday, stats essay, due monday, quiz",
            "meeting friday about the budget and monday's plan",
            "essay due friday, not monday",
            "essay due friday, or monday if sam is late",
            "call mum friday, if she is back by sunday",
            "book sam friday and ana monday",
            "book sam friday, ana monday",
            "cancel gym friday and yoga monday",
            "need to cancel gym friday, yoga class monday",
            "call mum friday, sam's flight is monday",
            "gym mon, wed, fri 7am with ana",
            "gym mon, wed and fri with ana",
            "mum is coming friday and leaving monday",
            "`essay friday, quiz monday`",
            "run `git log friday`, quiz monday",
            "read https://example.com/friday, quiz monday",
            "send parcel to 14 Monday Lane, Leeds friday",
            "buy Black Friday deals, book cyber monday flights",
            "talk to Tuesday Weld, call ana friday",
            "finish the essay friday, email ana monday. Sam said hi.",
            "CS220: essay friday, not monday",
            "saw sam friday and went to the gym saturday",
            "finished the essay monday, quiz went badly tuesday",
            "is the essay due friday, and the quiz monday?",
            "is the essay due friday, and the quiz monday? https://example.com/essay",
            "show tasks due friday and tasks due monday",
            "move errands from friday to monday, and essay to tuesday",
            "read \"Friday, Monday\" by monday",
            "read \"essay friday, quiz monday\" by monday",
            "- [ ] quiz friday and essay monday",
            "- quiz friday and essay monday",
        ];
        for text in one {
            let got = split(text);
            if got.len() != 1 {
                wrong.push(format!("{text}: {got:?}"));
            }
        }
        for (text, picked) in [
            ("physics exam 12 jan, chem exam 14 jan", true),
            ("quiz friday, lunch with sam saturday 1-2pm", true),
            (
                "essay on tides due next friday, stats quiz 12 jan, library books back by monday",
                true,
            ),
            ("lunch with sam friday, dinner with ana saturday", true),
            (
                "CS220 final project: draft the intro friday, print the slides for the whole team monday, practise the talk 12 jan",
                true,
            ),
            (
                "mum is flying in on friday for a week, and dad is driving up on monday with the dog",
                false,
            ),
        ] {
            let best = readings(text, &s)[0].score;
            if (best > PROSE) != picked {
                wrong.push(format!("{text}: scores {best}"));
            }
        }
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
        for (text, rule) in [
            (
                "yoga every tuesday, ends 12 feb",
                "FREQ=WEEKLY;BYDAY=TU;UNTIL=20270212",
            ),
            ("gym every mon, wed and fri", "FREQ=WEEKLY;BYDAY=MO,WE,FR"),
            ("gym every tue, thu and sat", "FREQ=WEEKLY;BYDAY=TU,TH,SA"),
        ] {
            assert_eq!(task(text, &s).recurrence.as_deref(), Some(rule), "{text}");
        }
        // On another day's page, each keeps the day it names.
        let page = NaiveDate::from_ymd_opt(2026, 12, 20).expect("a date");
        assert_eq!(
            readings_on("quiz friday and essay monday", &s, page),
            readings("quiz friday and essay monday", &s)
        );
    }

    /// Whether any reading of `text` is sure enough for the composer to pick
    /// it over the journal.
    fn is_picked(text: &str) -> bool {
        readings(text, &december())[0].score >= 70
    }

    fn december() -> Settings<'static> {
        Settings {
            today: NaiveDate::from_ymd_opt(2026, 12, 19).expect("a date"),
            order: DateOrder::of_format(""),
            projects: &[],
        }
    }

    #[test]
    fn a_line_that_tells_what_was_done_is_not_read_as_a_plan() {
        let told = [
            "finished my weekly review, felt good",
            "Finished the report at 5pm",
            "finishd the report at 5pm",
            "finsihed the report 45m",
            "just finished my daily run 5k in 30 min",
            "I finally booked the dentist",
            "moved house, so tired",
            "texted sam at 5pm",
            "had lunch with sam at 1pm",
            "we had a meeting at 3pm",
            "went to the gym at 6",
            "met sam at 10am #work",
            "did 30 min of yoga",
            "didn't sleep, up at 3am",
            "submited the grant application 2pm",
            "I've paid rent monthly since may",
            "sat through a long talk",
            "sat down with a coffee",
            "I sat with mum at 5pm",
            "finished the report, sent it at 5pm",
            "Rang the plumber, he comes Friday at 9.",
            "Tom rang at 6pm about the car.",
            "plantd bulbs with joan on saturday",
            "On Saturday we planted bulbs",
            "Dad and I painted the fence on Saturday",
            "lunch with joan on saturday was lovely",
            "Left the house at 7am",
            "Novak: valve replaced, 1 h",
            "NOVAK: VALVE REPLACED, 1 H",
            "fan replaced, took 45 min",
            "fan repalced 45 min",
            "thermostat dead, fitted new one, 1.5 h, invoice 140",
            "Kellerman boiler serviced 1h 20",
            "spent 2 h on the attic pump",
            "changed the filter at Dubois's, half an hour",
            "valve replaced yesterday, 1h",
        ];
        let plans = [
            "finish my report at 5pm",
            "book dentist friday 3pm",
            "lunch with sam friday 1pm",
            "feed the cat 5pm",
            "need milk tomorrow",
            "read chapter 3 tomorrow",
            "put bins out tomorrow 7pm",
            "cut the grass saturday",
            "meet sam at 10am",
            "planned maintenance friday 2pm",
            "wed 5pm dentist",
            "send the finished report tomorrow",
            "visit gran sunday",
            "forgot milk, buy tomorrow",
            "did sam reply? chase friday",
            "had to cancel dentist, rebook monday 9am",
            "Ring the plumber Friday at 9",
            "read chapter 3 by monday",
            "put bins out tuesday",
            "finished the draft, she needs it by friday",
            "finished the draft – call mum friday",
            "check the plumber came friday",
            "ask Tom what was wrong with the car friday",
            "review submitted work friday",
            "standup was moved to monday 10am",
            "Tom said lunch friday 1pm",
            "baked beans friday",
            "replace the valve at Novak 1 h",
            "order fan bearing 608 45 min",
            "read chapter 3 1h",
            "need valve replaced friday",
            "get the fan replaced 45 min",
            "have the boiler serviced 1h",
            "check whether the valve was replaced 30m",
            "fitted sheet: buy 20 min",
            "write up what was replaced 1h",
            "review submitted work 1h",
            "valve replaced, call Novak 10 min",
            "- [ ] valve replaced, 1 h",
        ];
        for text in told {
            assert!(!is_picked(text), "{text}");
        }
        for text in plans {
            assert!(is_picked(text), "{text}");
        }
        // Arranged already, and still ahead.
        let arranged = [
            ("booked dentist friday 3pm", "event"),
            ("bookd dentist fri 3pm", "event"),
            ("I finally booked the dentist friday 3pm", "event"),
            ("dentist booked for friday 3pm", "event"),
            ("friday 3pm booked dentist", "event"),
            ("booked dentist 3pm", "event"),
            ("booked plumber friday 3pm", "event"),
            ("plumber booked for friday 3pm", "event"),
            ("plumber friday 3pm booked", "event"),
            ("friday 3pm plumber booked", "event"),
            ("moved standup to monday 10am", "ask"),
            ("standup moved to monday 10am", "ask"),
            ("moved the plumber to monday 10am", "ask"),
            ("rescheduled the plumber for monday 10am", "ask"),
            ("plumber rescheduled to monday 10am", "ask"),
            ("cancelled gym on monday", "ask"),
            ("moved all my errands to saturday", "ask"),
            ("scheduled the boiler check tomorrow 9am", "event"),
            ("invited sam over saturday 7pm", "event"),
            ("told sam lunch friday 1pm", "event"),
            ("booked plumber friday", "task"),
            ("plumber booked for friday", "task"),
            ("moved the errands to saturday", "ask"),
            ("sat 5pm dentist", "event"),
            ("sat lunch with sam 1pm", "event"),
            ("sun 5pm dentist", "event"),
            ("check the hotel is booked tomorrow 5pm", "task"),
            ("pay for the van sam booked friday 5pm", "task"),
            // Due that day, whatever it is for.
            ("meeting notes by friday", "task"),
            ("slides for the meeting by wendesday", "task"),
            ("order party food by tomorrow", "task"),
            ("get by friday without coffee", "event"),
            ("drop by friday for coffee", "event"),
            ("lunch by 1pm friday", "event"),
        ];
        for (text, kind) in arranged {
            assert!(is_picked(text), "{text}");
            let first = &readings(text, &december())[0].intent;
            let read = match first {
                Intent::Event(_) => "event",
                Intent::Task { .. } => "task",
                Intent::Ask => "ask",
                _ => "other",
            };
            assert_eq!(read, kind, "{text}");
        }
        // A search for what was done stays one.
        assert!(matches!(
            readings("completed tasks", &december())[0].intent,
            Intent::Filter(_)
        ));
    }
}
