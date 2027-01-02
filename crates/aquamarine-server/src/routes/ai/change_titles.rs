//! What a waiting change is called where the app's own code can't run: a
//! workflow's notification and the Android widget. The app's words for one
//! change are `oneTitle` and `changeLine` in clients/app/src/needs.ts; the
//! two read the same.
use std::borrow::Cow;
use std::sync::LazyLock;

use chrono::{Datelike, NaiveDate, NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use regex::Regex;
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::actions::with_day_labels;
use super::toolbox::{all_day_when, capitalize, quoted, quoted_heading, quoted_line};
use super::{old_instructions, workspace};
use crate::recurrence::{self, Rule};
use crate::routes::calendar;
use crate::{params, preferences, time};

pub(crate) struct Change<'a> {
    pub(crate) tool: &'a str,
    pub(crate) summary: &'a str,
    pub(crate) arguments: &'a Value,
    pub(crate) remote: bool,
    /// The service a remote change is for.
    pub(crate) server: Option<&'a str>,
    /// For a moved date of a repeating event, what moves (`moved_dates.rs`).
    pub(crate) moves: Option<&'a Value>,
}

/// The event a change moves, as it is now.
#[derive(sqlx::FromRow)]
struct Before {
    starts_at: NaiveDateTime,
    ends_at: NaiveDateTime,
    all_day: bool,
    timezone: Option<String>,
    recurrence: Option<String>,
    excluded_dates: String,
}

/// How the workspace writes days and times, and when it is now.
struct Look<'a> {
    preferences: &'a Value,
    zone: Tz,
    now: NaiveDateTime,
    /// The title is read as soon as it is written, so it can say "today".
    fresh: bool,
}

pub(crate) async fn title(
    conn: &mut PgConnection,
    account: Uuid,
    preferences: &Value,
    change: &Change<'_>,
    fresh: bool,
) -> Result<String, sqlx::Error> {
    let id = change.arguments.get("id").map(params::to_s);
    let before = match id.and_then(|id| Uuid::parse_str(id.trim()).ok()) {
        Some(id) if change.tool == "events_update" => {
            sqlx::query_as(
                "SELECT starts_at, ends_at, all_day, timezone, recurrence, excluded_dates \
                 FROM calendar_events WHERE id = $1 AND account_id = $2",
            )
            .bind(id)
            .bind(account)
            .fetch_optional(&mut *conn)
            .await?
        }
        _ => None,
    };
    let look = Look {
        preferences,
        zone: time::zone_of(preferences),
        now: time::now(),
        fresh,
    };
    Ok(words(change, before.as_ref(), &look))
}

/// "Move “Toy library swap” from today to Sun 27 Dec", with the times where
/// they change. A date that keeps its day and times is not moved but changed.
/// `moveTitle` in clients/app/src/ai_session.ts is the same.
fn move_title(moves: &Value, args: &Value, look: &Look) -> String {
    let text = |value: &Value| value.as_str().filter(|t| !t.is_empty()).map(String::from);
    let new = text(&args["title"]);
    let name = text(&moves["title"]).or_else(|| new.clone());
    let subject = name
        .as_ref()
        .map_or_else(|| "an event".into(), |name| format!("“{name}”"));
    let today = time::date_in(look.now, look.zone);
    let day = |key: &str| {
        let day = time::parse_date(moves[key].as_str()?)?;
        let is_today = look.fresh && day == today;
        Some(if is_today {
            "today".into()
        } else {
            day_text(day, look)
        })
    };
    let from = day("from").unwrap_or_default();
    let clock = |at: &Value| {
        let at = chrono::NaiveTime::parse_from_str(at.as_str()?, "%H:%M").ok()?;
        Some(at.format(clock_format(look)).to_string())
    };
    let times = clock(&moves["at"][0]).zip(clock(&moves["at"][1]));
    let times = match times {
        Some((start, end)) => Some(format!("{start}–{end}")),
        None if moves["all_day"] == json!(true) => Some("all day".into()),
        None => None,
    };
    let until = day("until")
        .map(|day| format!(" until {day}"))
        .unwrap_or_default();
    let to = if moves["from"] == moves["to"] {
        let on = if from == "today" {
            from
        } else {
            format!("on {from}")
        };
        match times {
            Some(times) => format!("Move {subject} {on} to {times}{until}"),
            None => format!("Change {subject} {on}{until}"),
        }
    } else {
        let to = day("to").unwrap_or_default();
        let times = times.map(|times| format!(", {times}")).unwrap_or_default();
        format!("Move {subject} from {from} to {to}{times}{until}")
    };
    match new.filter(|new| Some(new) != name.as_ref()) {
        Some(new) => format!("{to}, title to “{new}”"),
        None => to,
    }
}

fn clock_format(look: &Look) -> &'static str {
    match preferences::get(look.preferences, "time_format") == json!("12h") {
        true => "%-I:%M %P",
        false => "%H:%M",
    }
}

fn regex(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a valid pattern")
}

/// The arguments of change `a` that `with_plain_lines` and `with_schedule`
/// read.
pub(crate) const LINES_SQL: &str = "jsonb_build_object('text', a.arguments -> 'text', \
    'line', a.arguments -> 'line', 'by', a.arguments -> 'by', \
    'heading', a.arguments -> 'heading', 'section', a.arguments -> 'section', \
    'due_on', a.arguments -> 'due_on', 'scheduled_at', a.arguments -> 'scheduled_at')";

/// A stored summary with the words of a note that it quotes as the note shows
/// them. Older ones quote the Markdown. Only what is exactly the Markdown of
/// an argument is replaced, so that no words are read twice: "2. Call Sam",
/// from "**2.** Call Sam", is no list item. The app does the same for changes
/// that only it can read (`summaryOf` in clients/app/src/ai_session.ts).
pub(crate) fn with_plain_lines<'a>(tool: &str, summary: &'a str, args: &Value) -> Cow<'a, str> {
    let mut summary = Cow::Borrowed(summary);
    if tool == old_instructions::TOOL
        && let Some(line) = args["line"].as_str()
    {
        return Cow::Owned(old_instructions::summary(line));
    }
    if !(tool.starts_with("notes_") || tool.starts_with("facts_")) {
        return summary;
    }
    for key in ["text", "line", "by", "heading", "section"] {
        let Some(text) = args[key].as_str().map(str::trim) else {
            continue;
        };
        let first = text.lines().next().unwrap_or_default();
        // The nightly check quotes a whole line, however long.
        let was = [
            (quoted(text), text),
            (quoted(first), first),
            (format!("“{text}”"), text),
        ];
        if let Some((was, text)) = was.iter().find(|(was, _)| summary.contains(was)) {
            let plain = match key {
                "heading" | "section" => quoted_heading(text),
                _ => quoted_line(text),
            };
            summary = Cow::Owned(summary.replacen(was, &plain, 1));
        }
    }
    summary
}

/// The summary of a change that gives a task a day or a time and does nothing
/// else, as "Schedule task …". Taking a day or time away is still a change.
/// The app does the same (`schedules` in clients/app/src/ai_session.ts).
pub(crate) fn with_schedule<'a>(tool: &str, summary: Cow<'a, str>, args: &Value) -> Cow<'a, str> {
    static TIMES: LazyLock<Regex> = LazyLock::new(|| {
        regex(r"(?s)^Change (task “.*”: (?:due on|scheduled at|due on, scheduled at))$")
    });
    let Some(found) = TIMES.captures(&summary).filter(|_| tool == "tasks_update") else {
        return summary;
    };
    let fields = found[1].rsplit("”: ").next().unwrap_or_default();
    let sets = |key: &str| {
        args[key]
            .as_str()
            .is_some_and(|at| time::parse_date(at).is_some())
    };
    if fields
        .split(", ")
        .all(|field| sets(&field.replace(' ', "_")))
    {
        return Cow::Owned(format!("Schedule {}", &found[1]));
    }
    summary
}

fn words(change: &Change, before: Option<&Before>, look: &Look) -> String {
    static TUNED: LazyLock<Regex> =
        LazyLock::new(|| regex(r"^(.+?)(?: ·|,) dismissed \d+ times in \d+ days$"));
    if let Some(moves) = change.moves.filter(|moves| moves.is_object()) {
        return move_title(moves, change.arguments, look);
    }
    let summary = with_plain_lines(change.tool, change.summary, change.arguments);
    let summary = with_schedule(change.tool, summary, change.arguments);
    let change = &Change {
        summary: &summary,
        ..*change
    };
    if change.remote {
        let named = change.server.and_then(|server| {
            let text = change.summary.strip_prefix(server)?.strip_prefix(": ")?;
            Some(format!("{} in {server}", capitalize(text)))
        });
        return named.unwrap_or_else(|| shown(change.summary, look));
    }
    if change.tool == super::self_tuning::TOOL
        && let Some(found) = TUNED.captures(change.summary)
    {
        return format!("Change the instructions of “{}”", &found[1]);
    }
    // People pages writes the person and the topic, with no verb.
    if change.tool == "people_log_interaction" && change.summary.contains(" last talked about: ") {
        return shown(change.summary, look);
    }
    if !workspace::tools().iter().any(|t| t.name == change.tool)
        && let Some(title) = extension_title(change.summary, look)
    {
        return title;
    }
    change_line(change, before, look)
}

/// A field's name in the app's words (`fieldWord` in
/// clients/app/src/field_labels.ts). An extension's own keeps its words.
fn field_word(key: &str) -> String {
    match key {
        "assignee_id" => "assignee",
        "blocked_by" => "blockers",
        "color" => "colour",
        "due_on" => "due date",
        "duration_minutes" => "duration",
        "ends_at" => "end",
        "excluded_dates" => "skipped dates",
        "meeting_url" => "meeting link",
        "page_id" => "linked note",
        "parent_id" => "parent task",
        "project_id" => "project",
        "record_refs" => "links",
        "recurrence" => "repeat",
        "reminder_minutes" => "reminder",
        "scheduled_at" => "scheduled time",
        "other_times" => "times",
        "scheduled_on" => "scheduled date",
        "series_id" => "repeating event",
        "snoozed_until" => "snooze",
        "source_anchor" => "journal entry",
        "starts_at" => "start",
        "timezone" => "time zone",
        key => return key.replace('_', " "),
    }
    .into()
}

/// An update's summary, which lists its fields by their codes ("project id"),
/// in the app's words.
pub(crate) fn with_field_words(summary: &str) -> Cow<'_, str> {
    static UPDATE: LazyLock<Regex> = LazyLock::new(|| {
        regex(
            r"(?s)^((?:Change|Schedule) (?:task|event|project) “.*?”: )([^“”:]+?)(, title to “.*)?$",
        )
    });
    UPDATE.replace(summary, |found: &regex::Captures| {
        let words = |field: &str| field_word(&field.replace(' ', "_"));
        let fields: Vec<String> = found[2].split(", ").map(words).collect();
        let title = found.get(3).map_or("", |title| title.as_str());
        format!("{}{}{title}", &found[1], fields.join(", "))
    })
}

/// A summary with "a task" for a record the server didn't find, and its days
/// and an update's fields as the app shows them.
fn shown(summary: &str, look: &Look) -> String {
    static UNKNOWN: LazyLock<Regex> =
        LazyLock::new(|| regex(r"(?:(?:task|event|project) )?“unknown (task|event|project|page)”"));
    let summary = with_field_words(summary);
    let known = UNKNOWN.replace_all(&summary, |found: &regex::Captures| match &found[1] {
        "page" => "a note".to_string(),
        kind => format!("a {kind}"),
    });
    with_day_labels(&known, look.preferences, time::date_in(look.now, look.zone))
}

/// "Add “Dune” to Reading list" for "Reading list: add “Dune”".
fn extension_title(summary: &str, look: &Look) -> Option<String> {
    static ACT: LazyLock<Regex> = LazyLock::new(|| regex(r"^([^:“]+):\s*([^“(]*)"));
    let found = ACT.captures(summary)?;
    let (name, act) = (&found[1], found[2].trim().to_lowercase());
    let mut act: Vec<&str> = act.split_whitespace().collect();
    let known = |word: &str| {
        Some(match word {
            "create" | "add" | "new" => "Add",
            "update" | "edit" => "Change",
            "delete" => "Delete",
            "remove" => "Remove",
            _ => return None,
        })
    };
    let at = act.iter().position(|w| known(w).is_some()).unwrap_or(0);
    if act.is_empty() {
        return None;
    }
    let verb = act.remove(at);
    let verb = known(verb).map_or_else(|| capitalize(verb), String::from);
    let named = if act.is_empty() {
        name.to_lowercase()
    } else {
        act.join(" ")
    };
    let kind = match singular(&named) {
        _ if named.contains(" and ") => "record".into(),
        Some(one) => one,
        None if act.is_empty() => "record".into(),
        None => named,
    };
    let rest = summary.find('“').map(|at| &summary[at..]);
    // An act that names what it is on needs no extension: "Change person “Wren”".
    if let Some(rest) =
        rest.filter(|_| kind != "record" && summary[found[0].len()..].starts_with('“'))
    {
        return Some(shown(&format!("{verb} {kind} {rest}"), look));
    }
    let what = match rest {
        Some(rest) => shown(rest, look),
        None if summary.ends_with("(end-to-end encrypted record)") => "an encrypted record".into(),
        None if kind.starts_with(['a', 'e', 'i', 'o', 'u']) => format!("an {kind}"),
        None => format!("a {kind}"),
    };
    let joined = match verb.as_str() {
        "Add" => "to",
        "Delete" | "Remove" => "from",
        _ => "in",
    };
    Some(format!("{verb} {what} {joined} {name}"))
}

pub(super) fn singular(word: &str) -> Option<String> {
    match word {
        "people" => Some("person".into()),
        "syllabi" => Some("syllabus".into()),
        _ if word.ends_with("ss") => None,
        _ => match word.strip_suffix("ies") {
            Some(stem) => Some(format!("{stem}y")),
            None => word.strip_suffix('s').map(String::from),
        },
    }
}

/// The server's summary of an update names its fields only, "Change task
/// “Pay rent”: due on". This gives their new values, and "Move “Pay rent” to
/// Mon 21 Dec" for a change of the date alone.
fn change_line(change: &Change, before: Option<&Before>, look: &Look) -> String {
    let text = shown(change.summary, look);
    let none = Map::new();
    let args = change.arguments.as_object().unwrap_or(&none);
    if change.tool == "events_create" {
        return with_days(&text, args, look).unwrap_or(text);
    }
    let mut keys: Vec<&str> = args.keys().map(String::as_str).collect();
    keys.retain(|key| *key != "id");
    keys.sort_unstable();
    let updates = ["tasks_update", "events_update", "projects_update"];
    if keys.is_empty() || !updates.contains(&change.tool) {
        return text;
    }
    let value = |key: &str| params::to_s(&args[key]);
    let named: Vec<String> = keys
        .iter()
        .map(|key| match *key {
            "title" => format!("title to “{}”", value(key)),
            key => field_word(key),
        })
        .collect();
    let Some(subject) = text
        .strip_suffix(&named.join(", "))
        .and_then(|text| text.strip_suffix(": "))
    else {
        return text;
    };
    let event = (change.tool == "events_update").then(|| Moved::of(args, before, look));
    let repeat = event
        .as_ref()
        .filter(|_| keys.contains(&"starts_at") || keys.contains(&"ends_at"))
        .and_then(|event| event.repeat.clone());
    if repeat.is_some() {
        keys.retain(|key| *key != "recurrence");
    }
    let day = match &event {
        Some(event) if keys == ["ends_at", "starts_at"] => event.day(before, look),
        None if change.tool == "tasks_update" && keys == ["due_on"] => {
            time::parse_date(&value("due_on"))
        }
        _ => None,
    };
    if let Some(day) = day {
        let subject = ["Change ", "Schedule "]
            .iter()
            .find_map(|verb| subject.strip_prefix(verb))
            .unwrap_or(subject);
        let subject = ["task ", "event "]
            .iter()
            .find_map(|kind| subject.strip_prefix(kind))
            .unwrap_or(subject);
        let repeat = repeat.map(|words| format!(", {words}")).unwrap_or_default();
        return format!("Move {subject} to {}{repeat}", day_text(day, look));
    }
    // An event's start reads before its end, and its repeat after both.
    let mut said: Vec<(&str, String)> = keys
        .iter()
        .map(|key| {
            let place = match *key {
                "starts_at" => "ends_at",
                "ends_at" => "ends_at_",
                key => key,
            };
            let words = match *key {
                "title" => format!("title to “{}”", value(key)),
                "due_on" | "scheduled_on" => {
                    let name = if *key == "due_on" { "due" } else { "scheduled" };
                    match time::parse_date(&value(key)) {
                        Some(day) => format!("{name} {}", day_text(day, look)),
                        None if args[*key].is_null() => format!("no {name} date"),
                        None => field_word(key),
                    }
                }
                "starts_at" | "ends_at" => event
                    .as_ref()
                    // An empty value changes nothing, so its time is no news.
                    .filter(|_| args[*key].is_string() && params::present(&args[*key]))
                    .and_then(|event| event.at(*key == "starts_at", look))
                    .unwrap_or_else(|| field_word(key)),
                key => field_word(key),
            };
            (place, words)
        })
        .collect();
    said.extend(repeat.map(|words| ("ends_at__", words)));
    said.sort_by_key(|(place, _)| *place);
    let said: Vec<String> = said.into_iter().map(|(_, words)| words).collect();
    format!("{subject}: {}", said.join(", "))
}

/// The summary of a new all-day event, "Create event “Fair” on Mon 4 Jan", with
/// its days as titles write them. One stored when it still gave a time has
/// " at Mon 4 Jan 00:00" there.
fn with_days(text: &str, args: &Map<String, Value>, look: &Look) -> Option<String> {
    static WHEN: LazyLock<Regex> =
        LazyLock::new(|| regex(r"(?s)^(.*”) (?:at|on|from) [^”,]*([^”]*)$"));
    let found = WHEN.captures(text)?;
    let when = all_day_when(args, look.zone, |day| day_text(day, look))?;
    Some(format!("{}{when}{}", &found[1], &found[2]))
}

/// "Mon 21 Dec" in the workspace's date format, with a year that isn't this
/// one.
fn day_text(day: NaiveDate, look: &Look) -> String {
    let format = params::to_s(&preferences::get(look.preferences, "date_format"));
    let label = aquamarine_core::markdown::day_label(&day.to_string(), &format)
        .unwrap_or_else(|| day.to_string());
    let this_year = format!(" {}", time::date_in(look.now, look.zone).year());
    let label = label.strip_suffix(&this_year).unwrap_or(&label);
    format!("{} {label}", day.format("%a"))
}

/// The times an event has once its change is accepted.
struct Moved {
    /// The event's own, which for a repeating one are its first.
    first: (Option<NaiveDateTime>, Option<NaiveDateTime>),
    /// Those of the occurrence that comes next.
    next: (Option<NaiveDateTime>, Option<NaiveDateTime>),
    all_day: bool,
    zone: Tz,
    repeat: Option<String>,
}

impl Moved {
    fn of(args: &Map<String, Value>, before: Option<&Before>, look: &Look) -> Self {
        let own = match args.get("timezone") {
            Some(sent) => sent.as_str(),
            None => before.and_then(|b| b.timezone.as_deref()),
        };
        let zone = recurrence::zone(own, look.zone);
        let all_day = match args.get("all_day") {
            Some(sent) => params::boolean(sent) == Some(true),
            None => before.is_some_and(|b| b.all_day),
        };
        let mut args = args.clone();
        if all_day {
            // As accepting it does (`agent::keep_days`).
            super::agent::write_days(&mut args);
        }
        let sent = |key: &str| args.get(key).filter(|at| params::present(at));
        let read = |at: &Value| time::parse_time(&params::to_s(at), zone);
        let start = match sent("starts_at") {
            Some(at) => read(at),
            None => before.map(|b| b.starts_at),
        };
        let end = match sent("ends_at") {
            Some(at) => read(at),
            None => start.zip(before).map(|(start, b)| {
                calendar::moved_end((b.starts_at, b.ends_at), start, all_day, zone)
            }),
        };
        let rule = match args.get("recurrence") {
            Some(sent) => sent.as_str(),
            None => before.and_then(|b| b.recurrence.as_deref()),
        };
        let parsed = rule.and_then(Rule::parse);
        let skipped = match args.get("excluded_dates") {
            Some(Value::Array(days)) => {
                let days: Vec<String> = days.iter().map(params::to_s).collect();
                days.join(",")
            }
            Some(Value::String(days)) => days.clone(),
            _ => before.map(|b| b.excluded_dates.clone()).unwrap_or_default(),
        };
        // The app looks no further than the year 9999.
        let last = time::parse_time("9999-12-31T23:59:59", zone);
        let next = match (start, end, &parsed, last) {
            (Some(start), Some(end), Some(_), Some(last)) => {
                let year = look.now.max(start) + TimeDelta::days(366);
                [year.min(last), last].iter().find_map(|to| {
                    let range = (look.now, *to);
                    recurrence::occurrences(rule, &skipped, (start, end), all_day, range, zone)
                        .first()
                        .map(|(start, end)| (Some(*start), Some(*end)))
                })
            }
            _ => None,
        };
        Self {
            first: (start, end),
            next: next.unwrap_or((start, end)),
            all_day,
            zone,
            repeat: parsed.map(|rule| rule.describe()),
        }
    }

    /// The zone its days are read in.
    fn days_in(&self, look: &Look) -> Tz {
        if self.all_day { self.zone } else { look.zone }
    }

    /// The day it moves to, when it keeps its clock times and length.
    fn day(&self, before: Option<&Before>, look: &Look) -> Option<NaiveDate> {
        let before = before?;
        let (start, end) = (self.first.0?, self.first.1?);
        let zone = self.days_in(look);
        let (to, from) = (time::wall(start, zone), time::wall(before.starts_at, zone));
        let was = (before.starts_at, before.ends_at);
        let same_length = if self.all_day {
            let days = |times| {
                let (first, last) = recurrence::all_day_days(times, zone);
                last - first
            };
            days((start, end)) == days(was)
        } else {
            end - start == was.1 - was.0
        };
        let same_clock = self.all_day || to.time() == from.time();
        (self.all_day == before.all_day && same_length && same_clock && to.date() != from.date())
            .then(|| time::date_in(self.next.0.unwrap_or(start), zone))
    }

    /// "starts Tue 22 Dec 10:00", or its last day for the end of an all-day
    /// event, which is the midnight after it.
    fn at(&self, starts: bool, look: &Look) -> Option<String> {
        let (word, at) = if starts {
            ("starts", self.next.0?)
        } else {
            ("ends", self.next.1?)
        };
        let zone = self.days_in(look);
        if self.all_day {
            let day = if starts {
                time::date_in(at, zone)
            } else {
                let last = time::date_in(at - TimeDelta::microseconds(1), zone);
                self.next
                    .0
                    .map_or(last, |start| last.max(time::date_in(start, zone)))
            };
            return Some(format!("{word} {}", day_text(day, look)));
        }
        let wall = time::wall(at, zone);
        Some(format!(
            "{word} {} {}",
            day_text(wall.date(), look),
            wall.format(clock_format(look))
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The app's own test reads the same table (clients/app/test/needs_you.test.tsx).
    #[test]
    fn a_change_is_called_what_the_app_calls_it() {
        let table: Value = serde_json::from_str(include_str!(
            "../../../../../clients/app/test/change_titles.json"
        ))
        .unwrap();
        let zone = table["timezone"].as_str().unwrap().parse().unwrap();
        let at = |value: &Value| time::parse_time(value.as_str().unwrap(), Tz::UTC).unwrap();
        let mut wrong = Vec::new();
        for case in table["cases"].as_array().unwrap() {
            let before = case["event"].as_str().map(|name| {
                let event = &table["events"][name];
                let skipped = event["excluded_dates"].as_array().into_iter().flatten();
                // How many days in a row are skipped from each date.
                let run = event["days_skipped"].as_u64().unwrap_or(1);
                let skipped = skipped.flat_map(|day| {
                    let day = time::parse_date(&params::to_s(day)).unwrap();
                    (0..run).map(move |n| (day + chrono::Days::new(n)).to_string())
                });
                let skipped = skipped.collect::<Vec<_>>().join(",");
                let times = event["times_skipped"].as_u64().unwrap_or(1);
                Before {
                    starts_at: at(&event["starts_at"]),
                    ends_at: at(&event["ends_at"]),
                    all_day: event["all_day"] == json!(true),
                    timezone: event["timezone"].as_str().map(String::from),
                    recurrence: event["recurrence"].as_str().map(String::from),
                    excluded_dates: vec![skipped; usize::try_from(times).unwrap()].join(","),
                }
            });
            let change = Change {
                tool: case["tool"].as_str().unwrap(),
                summary: case["summary"].as_str().unwrap(),
                arguments: &case["arguments"],
                remote: case["server"].is_string(),
                server: case["server"].as_str(),
                moves: case.get("moves"),
            };
            let look = Look {
                preferences: case,
                zone,
                now: at(case.get("now").unwrap_or(&table["now"])),
                fresh: true,
            };
            let title = words(&change, before.as_ref(), &look);
            if case["title"] != title.as_str() {
                wrong.push(format!("{title}, not {}", case["title"]));
            }
        }
        assert!(wrong.is_empty(), "{wrong:#?}");
    }
}
