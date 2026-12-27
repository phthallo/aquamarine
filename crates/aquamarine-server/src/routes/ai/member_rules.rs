//! A rule the member wrote ("Never book meetings before 10"), told again when
//! the model is about to go against it. A call that makes or changes a task,
//! an event or a note is answered once with the rules it seems to break, or
//! that code can't judge, and goes through when it is made again. Rules come
//! from what the member wrote for their assistant and from nowhere else.
use std::collections::HashSet;
use std::ops::RangeInclusive;
use std::sync::LazyLock;

use aquamarine_core::memory::{self, words};
use aquamarine_core::note_search::{Query, Scan};
use chrono::{Datelike, NaiveDate, NaiveDateTime, TimeZone, Timelike};
use chrono_tz::Tz;
use regex::Regex;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use sqlx::PgConnection;
use uuid::Uuid;

use super::agent;
use crate::params;
use crate::routes::routines::moment;
use crate::routes::web_read::marked_untrusted;
use crate::time;

/// The context key with the marks of the rules a run was told, for the next
/// request of a device that drives it. It goes when the run ends.
pub(super) const TOLD: &str = "rules_told";
const ANSWER: &str = "Not done yet. The user wrote a rule that may apply to this call:";
/// Where a rule from the memory note is said to be from.
const MEMORY: &str = "Memory";
/// The most of a rule that is quoted.
const QUOTED: usize = 500;

/// The rules a run's changes are held against, and those it was told.
pub(super) struct Rules {
    rules: Vec<Rule>,
    told: HashSet<String>,
    /// Those told in answer to another call of the same turn. The model has
    /// not read them yet.
    this_turn: HashSet<String>,
}

struct Rule {
    text: String,
    /// Where the member wrote it.
    from: &'static str,
    /// Tells it apart in this run without its words.
    mark: String,
}

impl Rules {
    pub(super) fn new(run: Uuid, sources: &[(&'static str, String)], told: Option<&Value>) -> Self {
        let mut rules: Vec<Rule> = Vec::new();
        for (from, text) in sources {
            for text in memory::rules(text) {
                let mark = format!("{:x}", Sha256::digest(format!("{run} {text}")));
                if !rules.iter().any(|rule| rule.mark == mark) {
                    let from = *from;
                    rules.push(Rule { text, from, mark });
                }
            }
        }
        let told = told.and_then(Value::as_array).into_iter().flatten();
        Self {
            rules,
            told: told
                .filter_map(|m| m.as_str().map(str::to_string))
                .collect(),
            this_turn: HashSet::new(),
        }
    }

    pub(super) fn is_empty(&self) -> bool {
        self.rules.is_empty()
    }

    /// The next calls are of a turn that has read every rule told so far.
    pub(super) fn next_turn(&mut self) {
        self.this_turn.clear();
    }

    /// The marks of the rules told, as [`TOLD`] keeps them.
    pub(super) fn told(&self) -> Vec<&String> {
        self.told.iter().collect()
    }

    /// What to answer `change` with in place of making it, if a rule may
    /// apply that the model has not weighed yet. `asked` is the member's own
    /// message: what it asks for wins over a rule.
    pub(super) fn answer(&mut self, change: &Change, asked: &str) -> Option<String> {
        let (mut quotes, mut again) = (Vec::new(), false);
        for rule in &self.rules {
            let known = self.told.contains(&rule.mark);
            if known && !self.this_turn.contains(&rule.mark)
                || !may_break(&rule.text, change, asked)
            {
                continue;
            }
            again |= known;
            if !known {
                let quote: String = rule.text.chars().take(QUOTED).collect();
                quotes.push(format!("- {}: {}", rule.from, Value::from(quote)));
                self.told.insert(rule.mark.clone());
                self.this_turn.insert(rule.mark.clone());
            }
        }
        if quotes.is_empty() {
            return again.then(|| {
                "Not done yet: a rule of the user's that you were just told may apply to this call \
                 too. Check it, then make the call again."
                    .to_string()
            });
        }
        Some(format!(
            "{ANSWER}\n{}\nCheck the call \
             against it and make it again, changed if the rule says so. When the user asked for \
             exactly this in their own words, their request wins: make the same call again.",
            quotes.join("\n")
        ))
    }
}

/// Takes the rules from the memory note out of an answer that told them.
pub(super) fn without_memory(answer: &mut String) {
    if answer.contains(ANSWER) {
        let from = format!("- {MEMORY}: ");
        let kept = answer.split('\n').filter(|line| !line.starts_with(&from));
        *answer = kept.collect::<Vec<_>>().join("\n");
    }
}

/// Where the member writes rules, with what each holds. `memory`: the text of
/// the memory note that the app sent, or else whether to read it whole.
pub(super) async fn sources(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    sent: Option<&str>,
    whole: bool,
) -> Result<Vec<(&'static str, String)>, sqlx::Error> {
    let mut sources = vec![
        (
            "Instructions",
            super::settings::saved_instructions(conn, user)
                .await?
                .unwrap_or_default(),
        ),
        ("About me", super::settings::about_me(conn, user).await?),
    ];
    if agent::alone(conn, account).await? {
        let text = match sent {
            Some(sent) => Some(sent.to_string()),
            None => agent::memory_note(conn, account)
                .await?
                .map(|(_, body)| body)
                // A clip's words are someone else's.
                .filter(|body| !marked_untrusted(body))
                .and_then(|body| match whole {
                    true => Some(memory::without_links(&body)),
                    false => agent::cut_memory(&body),
                }),
        };
        sources.extend(text.map(|text| (MEMORY, text)));
    }
    Ok(sources)
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Kind {
    Task,
    Event,
    Note,
}

/// What `tool` makes or, when the second is false, changes.
fn made(tool: &str) -> Option<(Kind, bool)> {
    Some(match tool {
        "tasks_create" => (Kind::Task, true),
        "tasks_update" => (Kind::Task, false),
        "events_create" => (Kind::Event, true),
        "events_update" => (Kind::Event, false),
        "notes_create" => (Kind::Note, true),
        "notes_update" | "notes_move" => (Kind::Note, false),
        _ => return None,
    })
}

/// Whether a rule can be about what `tool` does.
pub(super) fn concern(tool: &str) -> bool {
    made(tool).is_some()
}

/// What a call would make or change, as far as a rule can be about it.
pub(super) struct Change {
    kind: Kind,
    creates: bool,
    title: String,
    /// The start and end on the member's clock, of an event or a scheduled
    /// task. One on whole days has no end.
    start: Option<NaiveDateTime>,
    end: Option<NaiveDateTime>,
    whole_days: bool,
    tags: Option<Vec<String>>,
    /// The name of the folder or project it goes in.
    place: Option<String>,
    /// An event is within an hour of it.
    close: bool,
}

impl Change {
    /// None when `tool` makes no such change.
    pub(super) async fn of(
        conn: &mut PgConnection,
        account: Uuid,
        tool: &str,
        args: &Map<String, Value>,
        zone: Tz,
    ) -> Result<Option<Self>, sqlx::Error> {
        let Some((kind, creates)) = made(tool) else {
            return Ok(None);
        };
        let id = |key: &str| Uuid::parse_str(args.get(key)?.as_str()?.trim()).ok();
        let table = match kind {
            Kind::Task => "tasks",
            Kind::Event => "calendar_events",
            Kind::Note => "pages",
        };
        let mut change = Self::sent(kind, creates, args, zone);
        // A rule about "gym" needs the title of the event that is moved.
        if let Some(id) = id("id")
            && change.title.is_empty()
        {
            let sql = format!("SELECT title FROM {table} WHERE id = $1 AND account_id = $2");
            change.title = name(conn, &sql, id, account).await?.unwrap_or_default();
        }
        let place = match kind {
            Kind::Task => id("project_id").map(|id| (id, "SELECT name FROM projects")),
            Kind::Event => None,
            Kind::Note => id("parent_id").map(|id| (id, "SELECT title FROM pages")),
        };
        if let Some((id, select)) = place {
            let sql = format!("{select} WHERE id = $1 AND account_id = $2");
            change.place = Some(name(conn, &sql, id, account).await?.unwrap_or_default());
        }
        if let Some(start) = change.start {
            change.close = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM calendar_events WHERE account_id = $1 \
                 AND id IS DISTINCT FROM $2 AND starts_at < $4 + interval '1 hour' \
                 AND ends_at > $3 - interval '1 hour')",
            )
            .bind(account)
            .bind(id("id"))
            .bind(time::local(zone, start))
            .bind(time::local(zone, change.end.unwrap_or(start)))
            .fetch_one(&mut *conn)
            .await?;
        }
        Ok(Some(change))
    }

    fn sent(kind: Kind, creates: bool, args: &Map<String, Value>, zone: Tz) -> Self {
        let text = |key: &str| args.get(key).and_then(Value::as_str);
        let local = |at: &str| Some(zone.from_utc_datetime(&moment(at, zone)?).naive_local());
        let (from, to) = match kind {
            Kind::Task => (text("scheduled_at"), None),
            Kind::Event => (text("starts_at"), text("ends_at")),
            Kind::Note => (None, None),
        };
        let start = from.and_then(local);
        let whole_days = args.get("all_day").and_then(params::boolean) == Some(true)
            || from.is_some_and(|at| at.trim().parse::<NaiveDate>().is_ok());
        let minutes = args.get("duration_minutes").and_then(Value::as_i64);
        let length = minutes.and_then(chrono::TimeDelta::try_minutes);
        let end = to
            .and_then(local)
            .or_else(|| start?.checked_add_signed(length?));
        Self {
            kind,
            creates,
            title: text("title").unwrap_or_default().to_string(),
            start,
            end: end.filter(|_| !whole_days),
            whole_days,
            tags: args.get("tags").map(|tags| match tags {
                Value::Array(tags) => tags.iter().map(params::to_s).collect(),
                tags => params::to_s(tags).split(',').map(str::to_string).collect(),
            }),
            place: None,
            close: false,
        }
    }
}

async fn name(
    conn: &mut PgConnection,
    sql: &str,
    id: Uuid,
    account: Uuid,
) -> Result<Option<String>, sqlx::Error> {
    let found: Option<Option<String>> = sqlx::query_scalar(sql)
        .bind(id)
        .bind(account)
        .fetch_optional(&mut *conn)
        .await?;
    Ok(found.flatten())
}

const TASKS: &[&str] = &["chore", "chores", "task", "tasks", "todo", "todos"];
const EVENTS: &[&str] = &[
    "appointment",
    "appointments",
    "call",
    "calls",
    "event",
    "events",
    "meeting",
    "meetings",
];
const NOTES: &[&str] = &["doc", "docs", "note", "notes", "page", "pages"];
/// Words about the time between things, which code can't judge.
const GAPS: &[&str] = &[
    "back-to-back",
    "between",
    "buffer",
    "gap",
    "hour",
    "hours",
    "min",
    "mins",
    "minute",
    "minutes",
    "overlap",
    "travel",
];
const DAY_PARTS: &[(&str, (u32, u32))] = &[
    ("early", (0, 9)),
    ("late", (18, 24)),
    ("morning", (5, 12)),
    ("lunch", (12, 14)),
    ("lunchtime", (12, 14)),
    ("afternoon", (12, 17)),
    ("evening", (17, 24)),
    ("night", (18, 24)),
];
const TITLE: &[&str] = &["title", "titled", "titles"];
/// Only beside the kind of record: "my name" is no title.
const NAME: &[&str] = &["called", "name", "named", "names"];
const TAG: &[&str] = &["label", "labels", "tag", "tagged", "tags"];
const PROJECT: &[&str] = &["project", "projects"];
const FOLDER: &[&str] = &["folder", "folders"];
const FILE: &[&str] = &["file", "filed", "files", "filing"];
/// What a rule says besides its subject. The rest of its words must be in
/// what the call makes, or the rule is about something else.
const GENERIC: &[&str] = &[
    "accept",
    "add",
    "after",
    "always",
    "anything",
    "arrange",
    "back-to-back",
    "before",
    "book",
    "booked",
    "booking",
    "between",
    "buffer",
    "create",
    "day",
    "days",
    "during",
    "early",
    "everything",
    "except",
    "fit",
    "hour",
    "hours",
    "keep",
    "late",
    "leave",
    "least",
    "make",
    "midday",
    "midnight",
    "min",
    "mins",
    "minute",
    "minutes",
    "move",
    "new",
    "noon",
    "nothing",
    "only",
    "plan",
    "put",
    "schedule",
    "scheduled",
    "scheduling",
    "send",
    "set",
    "slot",
    "slots",
    "start",
    "starts",
    "sure",
    "things",
    "time",
    "times",
    "travel",
    "under",
    "until",
    "unless",
    "use",
    "week",
];

/// Whether the rule `text` may be against `change`: it is about such a
/// change, and code finds it broken or can't tell.
fn may_break(text: &str, change: &Change, asked: &str) -> bool {
    let said = words(text);
    let has = |list: &[&str]| said.iter().any(|word| list.contains(&word.as_str()));
    // "No calls before 9" is also about a task to call someone.
    let title = words(&change.title);
    let kinds = [
        (Kind::Task, TASKS),
        (Kind::Event, EVENTS),
        (Kind::Note, NOTES),
    ];
    let named: Vec<_> = kinds.iter().filter(|(_, list)| has(list)).collect();
    let about = |(kind, list): &&(Kind, &[&str])| {
        *kind == change.kind || title.iter().any(|word| list.contains(&word.as_str()))
    };
    if !named.is_empty() && !named.iter().any(about) {
        return false;
    }
    let negative = memory::forbids(&said);
    breaks_time(text, &said, negative, change, asked)
        || breaks_filing(&said, negative, change, asked)
}

/// The words of a rule that name its subject, up to where it goes on to say
/// why or what else: "Never book meetings before 10, I do the school run".
fn subject(text: &str, also: &[&[&str]]) -> String {
    static WHY: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(,|;|\(|\s[-–—]\s|\b(because|since|as i|so that|except|unless)\b)")
            .unwrap()
    });
    // Before the first word of time or place there is nothing to cut.
    let cut = WHY
        .find_iter(text)
        .map(|at| at.start())
        .find(|at| words(&text[..*at]).len() > 3);
    let text = &text[..cut.unwrap_or(text.len())];
    let known = |word: &str| {
        let lists = [GENERIC, TASKS, EVENTS, NOTES];
        lists.iter().chain(also).any(|list| list.contains(&word))
    };
    // The words that make it a rule, however misspelt, name nothing either.
    let left: Vec<String> = words(text)
        .into_iter()
        .filter(|word| !known(word) && !word.starts_with(|c: char| c.is_ascii_digit()))
        .filter(|word| memory::states_rule(&format!("{word} it")).is_none())
        .collect();
    left.join(" ")
}

/// Whether `text` has a word of `subject`, in any form.
fn shares(subject: &str, text: &str) -> bool {
    let query = Query::question(subject, None);
    let mut scan = Scan::new(&query);
    scan.add((), "", text, false);
    !scan.ranked().0.is_empty()
}

/// Whether `subject` names nothing.
fn general(subject: &str) -> bool {
    Query::question(subject, None).is_empty()
}

/// What a rule about time allows or forbids: the days, by their number from
/// Monday, and the hours, each as minutes of the day.
#[derive(Default, Debug, PartialEq)]
struct Times {
    days: Vec<u32>,
    hours: Vec<RangeInclusive<u32>>,
}

fn times(text: &str, said: &[String], negative: bool) -> Times {
    static CLOCK: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)\b(before|until|till|by|after|from|past|at)\s+(?:(\d{1,2})(?:[:.](\d\d))?\s*(am|pm)?\b|(noon|midday))",
        )
        .unwrap()
    });
    let mut found = Times::default();
    for clock in CLOCK.captures_iter(text) {
        let word = clock[1].to_lowercase();
        let ends = matches!(word.as_str(), "before" | "until" | "till" | "by");
        let hour: u32 = clock
            .get(2)
            .map_or(12, |h| h.as_str().parse().unwrap_or(24));
        let minute: u32 = clock.get(3).map_or(0, |m| m.as_str().parse().unwrap_or(0));
        let half = clock.get(4).map(|half| half.as_str().to_lowercase());
        let hour = match half.as_deref() {
            Some("pm") if hour < 12 => hour + 12,
            Some("am") if hour == 12 => 0,
            Some(_) => hour,
            // "No calls after 6" is the evening, and "before 10" the morning.
            None if clock.get(3).is_some() || clock.get(5).is_some() => hour,
            None => {
                let late = match (ends, negative) {
                    (true, true) => 1..=4,
                    (false, true) => 1..=10,
                    (_, false) => 1..=6,
                };
                if late.contains(&hour) {
                    hour + 12
                } else {
                    hour
                }
            }
        };
        if hour > 24 {
            continue;
        }
        let at = (hour * 60 + minute).min(24 * 60);
        found.hours.push(match word.as_str() {
            "at" => at..=at,
            _ if ends => 0..=at,
            _ => at..=24 * 60,
        });
    }
    for word in said {
        let one = word.strip_suffix('s').unwrap_or(word);
        if let Some((_, (from, to))) = DAY_PARTS.iter().find(|(part, _)| *part == one) {
            found.hours.push(from * 60..=to * 60);
        }
        match one {
            "weekend" => found.days.extend([5, 6]),
            "weekday" => found.days.extend(0..5),
            _ => found.days.extend(weekday(one)),
        }
    }
    found
}

fn weekday(word: &str) -> Option<u32> {
    let days = aquamarine_core::typo::WEEKDAYS;
    let day = days.iter().position(|day| *day == word);
    let meant = || {
        let meant = aquamarine_core::typo::day(word)?;
        days.iter().position(|day| *day == meant)
    };
    day.or_else(meant).map(|day| day as u32)
}

fn breaks_time(text: &str, said: &[String], negative: bool, change: &Change, asked: &str) -> bool {
    let Some(start) = change.start else {
        return false;
    };
    let times = times(text, said, negative);
    // Only another event nearby can leave too little time between.
    let gap = change.close && said.iter().any(|word| GAPS.contains(&word.as_str()));
    if times == Times::default() && !gap {
        return false;
    }
    let parts: Vec<String> = DAY_PARTS
        .iter()
        .map(|(part, _)| *part)
        .chain(["weekend", "weekday"])
        .chain(aquamarine_core::typo::WEEKDAYS)
        .flat_map(|word| [word.to_string(), format!("{word}s")])
        .collect();
    let parts: Vec<&str> = parts.iter().map(String::as_str).collect();
    let subject = subject(text, &[&parts, GAPS]);
    if !general(&subject) && !shares(&subject, &change.title) {
        return false;
    }
    let unsaid = |word: &String| matches!(word.as_str(), "except" | "unless");
    let known = !gap && !said.iter().any(unsaid);
    if known && change.whole_days && times.days.is_empty() {
        return false;
    }
    let day = start.date().weekday().num_days_from_monday();
    let on_day = times.days.is_empty() || times.days.contains(&day);
    let from = start.hour() * 60 + start.minute();
    let to = match change.end {
        Some(end) if end.date() == start.date() => end.hour() * 60 + end.minute(),
        Some(_) => 24 * 60,
        None => from + 1,
    };
    // One that ends as the hours begin is outside them.
    let within = |hours: &RangeInclusive<u32>| from < *hours.end() && to > *hours.start();
    let inside = |hours: &RangeInclusive<u32>| from >= *hours.start() && from < *hours.end();
    let broken = if change.whole_days || times.hours.is_empty() {
        on_day == negative
    } else if negative {
        on_day && times.hours.iter().any(within)
    } else {
        !on_day || !times.hours.iter().all(inside)
    };
    if known && !broken {
        return false;
    }
    let (day_asked, hour_asked) = (names_day(asked, start), names_hour(asked, from));
    let needs_hour = !change.whole_days && (times.hours.len() + usize::from(gap) > 0);
    let own_words = (day_asked || times.days.is_empty())
        && (hour_asked || !needs_hour)
        && (day_asked || hour_asked);
    !own_words
}

/// Whether the message `asked` names the weekday of `at`.
fn names_day(asked: &str, at: NaiveDateTime) -> bool {
    let day = at.date().weekday().num_days_from_monday();
    let short = |word: &str| {
        let days = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
        days.iter()
            .position(|day| *day == word || word == format!("{day}s"))
    };
    words(asked).iter().any(|word| {
        let one = word.strip_suffix('s').unwrap_or(word);
        weekday(one) == Some(day) || short(word).is_some_and(|n| n as u32 == day)
    })
}

/// Whether the message `asked` names the time of day `at`, in minutes.
fn names_hour(asked: &str, at: u32) -> bool {
    static TIME: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)(\bat\s+|@\s*|\bfrom\s+)?\b(\d{1,2})(?:[:.](\d\d))?\s*(am|pm|a\.m|p\.m)?\b",
        )
        .unwrap()
    });
    let hour = |text: &str| text.parse::<u32>().unwrap_or(99);
    TIME.captures_iter(asked).any(|time| {
        let minutes = hour(&time[2]) * 60 + time.get(3).map_or(0, |m| hour(m.as_str()));
        match time.get(4).map(|half| half.as_str().to_lowercase()) {
            Some(half) => minutes % 720 + if half.starts_with('p') { 720 } else { 0 } == at,
            None if time.get(3).is_some() || time.get(1).is_some() => {
                minutes == at || minutes + 720 == at
            }
            None => false,
        }
    })
}

fn breaks_filing(said: &[String], negative: bool, change: &Change, asked: &str) -> bool {
    let has = |list: &[&str]| said.iter().any(|word| list.contains(&word.as_str()));
    let place = match change.kind {
        Kind::Task => has(PROJECT) || has(FILE),
        Kind::Event => false,
        Kind::Note => has(FOLDER) || has(FILE),
    };
    let tag = has(TAG);
    let kind = [TASKS, EVENTS, NOTES].iter().any(|list| has(list));
    let title = (has(TITLE) || kind && has(NAME)) && !tag && !place;
    // A change that leaves the field alone can't break a rule about it.
    let sent = |given: bool| given || change.creates;
    if !(tag && sent(change.tags.is_some())
        || place && sent(change.place.is_some())
        || title && !change.title.is_empty())
    {
        return false;
    }
    let subject = subject(&said.join(" "), &[TITLE, NAME, TAG, PROJECT, FOLDER, FILE]);
    let tags = change.tags.as_deref().unwrap_or_default().join(" ");
    let goes = match (tag, place) {
        (true, true) => format!("{tags} {}", change.place.as_deref().unwrap_or_default()),
        (true, false) => tags,
        _ => change.place.clone().unwrap_or_default(),
    };
    let filed = !general(&subject) && shares(&subject, &goes);
    let broken = if title {
        // Whether a title is as the member wants it is not for code to say.
        general(&subject) || shares(&subject, &change.title) || change.creates
    } else if general(&subject) {
        // "Always give a task a project" would hold up most new tasks.
        negative && !goes.trim().is_empty()
    } else if negative {
        filed
    } else {
        // Code can tell that a rule for invoices is about "Send invoice", but
        // not that one for work is.
        !filed && shares(&subject, &change.title)
    };
    let own_words = !general(&goes) && shares(&goes, asked);
    broken && !own_words
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// `place`: the name of the folder or project that the ids stand for.
    fn change(tool: &str, args: Value, place: Option<&str>) -> Change {
        let (kind, creates) = match tool.split_once('_').unwrap() {
            ("tasks", did) => (Kind::Task, did == "create"),
            ("events", did) => (Kind::Event, did == "create"),
            (_, did) => (Kind::Note, did == "create"),
        };
        let zone = chrono_tz::Australia::Sydney;
        let mut change = Change::sent(kind, creates, args.as_object().unwrap(), zone);
        change.place = place.map(str::to_string);
        change
    }

    fn event(title: &str, from: &str, to: &str) -> Change {
        let args = json!({ "title": title, "starts_at": from, "ends_at": to });
        change("events_create", args, None)
    }

    #[test]
    fn a_rule_about_time_is_held_against_the_hours_and_the_day() {
        // 2027-03-01 is a Monday, the 5th a Friday and the 7th a Sunday.
        let at = |from: &str, to: &str| event("Budget review", from, to);
        let early = at("2027-03-01T08:30", "2027-03-01T09:30");
        let ten = at("2027-03-01T10:00", "2027-03-01T11:00");
        let noon = at("2027-03-01T12:30", "2027-03-01T13:00");
        let late = at("2027-03-01T17:30", "2027-03-01T18:30");
        let friday = at("2027-03-05T10:00", "2027-03-05T11:00");
        let sunday = at("2027-03-07T10:00", "2027-03-07T11:00");
        let whole = event("Offsite", "2027-03-07", "2027-03-08");
        for (rule, broken, kept) in [
            (
                "Never book meetings before 10",
                vec![&early],
                vec![&ten, &noon, &late, &whole],
            ),
            ("nver book meetings before 10am", vec![&early], vec![&ten]),
            (
                "Never book meetings before 10, I do the school run",
                vec![&early],
                vec![&ten],
            ),
            ("No meetings after 6", vec![&late], vec![&ten, &noon]),
            ("No meetings after 17:45", vec![&late], vec![&noon]),
            (
                "Don't schedule anything over lunch",
                vec![&noon],
                vec![&ten, &late],
            ),
            (
                "Only book meetings in the morning",
                vec![&noon, &late],
                vec![&early, &ten],
            ),
            (
                "Always schedule meetings after 10 am",
                vec![&early],
                vec![&ten, &late],
            ),
            ("No meetings on Fridays", vec![&friday], vec![&ten, &sunday]),
            (
                "Never plan anything on weekends",
                vec![&sunday, &whole],
                vec![&friday],
            ),
            (
                "No meetings before 11 on Fridays",
                vec![&friday],
                vec![&ten, &early],
            ),
            // About something else.
            ("Never go to the gym on Mondays", vec![], vec![&ten]),
            ("Never schedule tasks before 10", vec![], vec![&early]),
            ("Never lend out the red ladder", vec![], vec![&early]),
            ("Sam is allergic to nuts", vec![], vec![&early]),
            ("No early meetings", vec![&early], vec![&ten]),
            // Not for code to judge.
            (
                "No meetings on Fridays unless I say so",
                vec![&friday, &ten],
                vec![],
            ),
        ] {
            assert!(memory::states_rule(rule).is_some(), "{rule}");
            for change in broken {
                assert!(may_break(rule, change, ""), "{rule}: {:?}", change.start);
            }
            for change in kept {
                assert!(!may_break(rule, change, ""), "{rule}: {:?}", change.start);
            }
        }
        let rule = "Always leave 15 minutes between meetings";
        assert!(!may_break(rule, &ten, ""));
        let next = Change { close: true, ..ten };
        assert!(may_break(rule, &next, ""));
        assert!(!may_break(rule, &next, "review at 10"));
        let gym = event("Gym with Lee", "2027-03-01T10:00", "2027-03-01T11:00");
        assert!(may_break("Never go to the gym on Mondays", &gym, ""));
        let call = json!({ "title": "Call Priya", "scheduled_at": "2027-03-01T08:00" });
        assert!(may_break(
            "No calls before 9",
            &change("tasks_create", call, None),
            ""
        ));
        // A task without a time breaks no rule about one.
        let task = change("tasks_create", json!({ "title": "Call Priya" }), None);
        assert!(!may_break("No calls before 9", &task, ""));
    }

    #[test]
    fn what_the_member_asks_for_in_their_own_words_wins() {
        let early = event("Budget review", "2027-03-01T08:30", "2027-03-01T09:30");
        let rule = "Never book meetings before 10";
        for asked in [
            "Budget review Monday 8:30",
            "budget review at 8.30 am please",
            "put it at 8:30-9:30",
        ] {
            assert!(!may_break(rule, &early, asked), "{asked}");
        }
        for asked in [
            "Budget review on Monday",
            "room 8 at 9:30",
            "8 people, 30 minutes",
        ] {
            assert!(may_break(rule, &early, asked), "{asked}");
        }
        let sunday = event("Lunch", "2027-03-07T12:00", "2027-03-07T13:00");
        let rule = "Never plan anything on weekends";
        assert!(!may_break(rule, &sunday, "lunch with Bo on sunday"));
        assert!(may_break(rule, &sunday, "lunch with Bo at 12"));
    }

    #[test]
    fn a_rule_about_filing_is_held_against_tags_folders_projects_and_titles() {
        let task = |args: Value, place| change("tasks_create", args, place);
        let note = |args: Value, place| change("notes_create", args, place);
        let invoice = || json!({ "title": "Send invoice to Ana" });
        let tagged = json!({ "title": "Send invoice to Ana", "tags": ["money"] });
        let rule = "Always tag invoices #money";
        assert!(may_break(rule, &task(invoice(), None), ""));
        assert!(!may_break(rule, &task(tagged, None), ""));
        assert!(!may_break(
            rule,
            &task(json!({ "title": "Weed the beds" }), None),
            ""
        ));

        let rule = "Always give a task a project";
        assert!(!may_break(rule, &task(invoice(), None), ""));

        let recipe = || json!({ "title": "Recipe for soup" });
        let rule = "Always file recipes in the folder Cooking";
        assert!(may_break(rule, &note(recipe(), Some("Inbox")), ""));
        assert!(may_break(rule, &note(recipe(), None), ""));
        assert!(!may_break(rule, &note(recipe(), Some("Cooking")), ""));
        assert!(!may_break(
            rule,
            &note(recipe(), Some("Inbox")),
            "put it in the inbox"
        ));

        let rule = "Never put notes in the folder Archive";
        assert!(may_break(rule, &note(recipe(), Some("Archive")), ""));
        assert!(!may_break(rule, &note(recipe(), Some("Cooking")), ""));

        let rule = "Always start note titles with the date";
        assert!(may_break(rule, &note(recipe(), None), ""));
        assert!(!may_break(rule, &task(invoice(), None), ""));
        let moved = change("notes_update", json!({ "id": "x", "body": "New" }), None);
        assert!(!may_break(rule, &moved, ""));
        assert!(!may_break(
            "Never use my full name",
            &note(recipe(), None),
            ""
        ));
    }

    /// Told too often, a rule costs a turn for nothing.
    #[test]
    fn ordinary_changes_are_seldom_held_up() {
        let rules = [
            "Never book meetings before 10:00",
            "No meetings on Fridays",
            "Always leave 15 minutes between meetings",
            "Don't schedule anything over lunch",
            "Always tag invoices #money",
            "Always file recipes in the folder Cooking",
            "Always give a task a project",
            "Never put notes in the folder Archive",
            "I'm allergic to nuts",
        ];
        let task = |args: Value| change("tasks_create", args, None);
        let ordinary = [
            task(json!({ "title": "Book the venue" })),
            task(json!({ "title": "Water the plants" })),
            task(json!({ "title": "Pay rent", "due_on": "2027-03-05" })),
            task(json!({ "title": "Call Ana", "tags": ["family"] })),
            task(json!({ "title": "Send the invoice" })),
            change(
                "tasks_create",
                json!({ "title": "Buy soil" }),
                Some("Garden"),
            ),
            change("notes_create", json!({ "title": "Trip ideas" }), None),
            change("notes_create", json!({ "title": "Party" }), Some("Home")),
            event("Dentist", "2027-03-02T15:00", "2027-03-02T15:30"),
            event("Budget review", "2027-03-04T12:30", "2027-03-04T13:00"),
        ];
        let held = |change: &&Change| rules.iter().any(|rule| may_break(rule, change, ""));
        // The invoice without its tag and the meeting over lunch.
        assert_eq!(ordinary.iter().filter(held).count(), 2);
    }

    #[test]
    fn a_rule_is_told_once_in_a_run_and_the_next_call_goes_through() {
        let rule = "Never book meetings before 10";
        let sources = [
            (
                "Instructions",
                format!("Be brief.\n- {rule}\n- No meetings on Mondays"),
            ),
            ("Memory", format!("## Work\n- {rule}\n")),
        ];
        let run = Uuid::from_u128(7);
        let early = || event("Budget review", "2027-03-01T08:30", "2027-03-01T09:30");
        let mut rules = Rules::new(run, &sources, None);
        let first = rules.answer(&early(), "").unwrap();
        assert_eq!(first.matches(rule).count(), 1, "{first}");
        assert!(first.contains(&format!(
            "- Instructions: \"{rule}\"\n- Instructions: \"No meet"
        )));
        // Another call of that turn was made without it, but is not told twice.
        let second = rules.answer(&early(), "").unwrap();
        assert!(!second.contains(rule), "{second}");
        rules.next_turn();
        assert_eq!(rules.answer(&early(), ""), None);

        // A device's next request starts from the run's row.
        let told = json!(rules.told());
        assert!(!told.to_string().contains("meetings"));
        let mut rules = Rules::new(run, &sources, Some(&told));
        assert_eq!(rules.answer(&early(), ""), None);
        assert!(
            Rules::new(Uuid::from_u128(8), &sources, Some(&told))
                .answer(&early(), "")
                .is_some()
        );
    }
}
