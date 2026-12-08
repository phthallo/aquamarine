//! What must hold for a workflow's starts to start it: `workflows.conditions`.
//! Clock conditions hold every start back while they are false. Maker and
//! record conditions decide which of the changes a change start reads start
//! a run; a time start or an outside client's ask changed no record, so
//! they are not checked then. They read only columns that stay plain when a
//! collection is end-to-end encrypted, and a title only while it is not.
use std::collections::HashMap;

use aquamarine_core::api::ai::{WorkflowCondition, WorkflowConditionField};
use chrono::{Datelike, NaiveDate, NaiveDateTime, NaiveTime, TimeDelta, TimeZone, Timelike};
use chrono_tz::Tz;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::sealed;
use super::workflow_starts::{RECORDS, parse_clock};
use crate::{ApiError, params, tags, time};

/// Record and maker conditions; the clock conditions are not counted.
pub(crate) const MAX_CONDITIONS: usize = 8;
pub(crate) const MAX_GROUPS: usize = 4;
const DAY_NAMES: [&str; 7] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const TEXT_LIMIT: usize = 100;
const MAX_DAYS: i64 = 365;
/// The record kinds that have tags, and whose changes a maker condition is
/// checked for.
const RECORD_KINDS: &[&str] = &["Task", "CalendarEvent", "Page"];

#[derive(Clone, Copy, PartialEq)]
enum Group {
    Clock,
    Maker,
    Record,
}

#[derive(Clone, Copy)]
enum Type {
    Time,
    Days,
    Choice(&'static [&'static str]),
    Number(i64, i64),
    Bool,
    Text,
    Tag,
    Project,
    Note,
}

/// A kind of condition: what it is sent with and which changes it is
/// checked for.
struct Spec {
    kind: &'static str,
    group: Group,
    records: &'static [&'static str],
    reads_text: bool,
    /// Each field's name and type, and whether it may be left out.
    fields: &'static [(&'static str, Type, bool)],
}

const fn spec(
    kind: &'static str,
    group: Group,
    records: &'static [&'static str],
    fields: &'static [(&'static str, Type, bool)],
) -> Spec {
    Spec {
        kind,
        group,
        records,
        reads_text: false,
        fields,
    }
}

const fn text(kind: &'static str, record: &'static [&'static str]) -> Spec {
    Spec {
        kind,
        group: Group::Record,
        records: record,
        reads_text: true,
        fields: &[("text", Type::Text, false)],
    }
}

const TASK: &[&str] = &["Task"];
const EVENT: &[&str] = &["CalendarEvent"];
const NOTE: &[&str] = &["Page"];
const IS: &[(&str, Type, bool)] = &[("is", Type::Bool, false)];
const DAYS: &[(&str, Type, bool)] = &[("days", Type::Number(0, MAX_DAYS), false)];

const SPECS: &[Spec] = &[
    spec(
        "time_between",
        Group::Clock,
        &[],
        &[("from", Type::Time, false), ("to", Type::Time, false)],
    ),
    spec("day_in", Group::Clock, &[], &[("days", Type::Days, false)]),
    spec(
        "made_by",
        Group::Maker,
        RECORD_KINDS,
        &[
            ("by", Type::Choice(&["person", "client", "sync"]), false),
            ("client", Type::Text, true),
        ],
    ),
    spec(
        "tag",
        Group::Record,
        RECORD_KINDS,
        &[("tag", Type::Tag, false)],
    ),
    spec(
        "task_project",
        Group::Record,
        TASK,
        &[("project_id", Type::Project, false)],
    ),
    spec(
        "task_priority",
        Group::Record,
        TASK,
        &[("priority", Type::Number(0, 3), false)],
    ),
    spec("task_completed", Group::Record, TASK, IS),
    spec("task_has_due", Group::Record, TASK, IS),
    spec("task_due_within", Group::Record, TASK, DAYS),
    text("task_title_contains", TASK),
    spec("event_starts_within", Group::Record, EVENT, DAYS),
    spec("event_all_day", Group::Record, EVENT, IS),
    spec(
        "event_source",
        Group::Record,
        EVENT,
        &[("source", Type::Choice(&["google", "aquamarine"]), false)],
    ),
    text("event_title_contains", EVENT),
    spec(
        "note_folder",
        Group::Record,
        NOTE,
        &[("page_id", Type::Note, false)],
    ),
    spec("note_daily", Group::Record, NOTE, IS),
    spec("note_favorite", Group::Record, NOTE, IS),
    spec(
        "note_category",
        Group::Record,
        NOTE,
        &[("category", Type::Text, false)],
    ),
    text("note_title_contains", NOTE),
];

/// `workflow_blocks.conditions` of `GET /ai/settings`.
pub(crate) fn blocks() -> Vec<WorkflowCondition> {
    SPECS
        .iter()
        .map(|spec| WorkflowCondition {
            kind: spec.kind.to_string(),
            group: match spec.group {
                Group::Clock => "clock",
                Group::Maker => "maker",
                Group::Record => "record",
            }
            .to_string(),
            records: spec.records.iter().map(|kind| kind.to_string()).collect(),
            reads_text: spec.reads_text,
            fields: spec
                .fields
                .iter()
                .map(|(field, kind, optional)| {
                    let (name, values, range) = match kind {
                        Type::Time => ("time", &[][..], None),
                        Type::Days => ("days", &DAY_NAMES[..], None),
                        Type::Choice(values) => ("choice", *values, None),
                        Type::Number(min, max) => ("number", &[][..], Some((*min, *max))),
                        Type::Bool => ("bool", &[][..], None),
                        Type::Text => ("text", &[][..], None),
                        Type::Tag => ("tag", &[][..], None),
                        Type::Project => ("project", &[][..], None),
                        Type::Note => ("note", &[][..], None),
                    };
                    WorkflowConditionField {
                        field: field.to_string(),
                        kind: name.to_string(),
                        optional: *optional,
                        values: values.iter().map(|value| value.to_string()).collect(),
                        min: range.map(|(min, _)| min),
                        max: range.map(|(_, max)| max),
                    }
                })
                .collect(),
        })
        .collect()
}

/// A condition on the workspace's clock at the moment a start comes.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Clock {
    /// From `from` to `to`, both included, to the minute. Past midnight
    /// when `to` is earlier than `from`.
    Between { from: NaiveTime, to: NaiveTime },
    /// On the days marked, Monday first.
    Days([bool; 7]),
}

/// Who made a change.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Maker {
    /// A person, or an API client: no origin.
    Person,
    /// An MCP client, the one of this name when there is one.
    Client(Option<String>),
    /// A calendar provider's sync.
    Sync,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Condition {
    MadeBy(Maker),
    /// A tag's name, normalized.
    Tag(String),
    TaskProject(Uuid),
    TaskPriority(i64),
    TaskCompleted(bool),
    TaskHasDue(bool),
    TaskDueWithin(i64),
    TaskTitleContains(String),
    EventStartsWithin(i64),
    EventAllDay(bool),
    EventSource(String),
    EventTitleContains(String),
    NoteFolder(Uuid),
    NoteDaily(bool),
    NoteFavorite(bool),
    NoteCategory(String),
    NoteTitleContains(String),
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Item {
    One(Condition),
    /// Joined by the other of "all" and "any" than the top level.
    Group(Vec<Condition>),
}

#[derive(Clone, Debug, PartialEq, Default)]
pub(crate) struct Conditions {
    pub(crate) clock: Vec<Clock>,
    /// The top level is "any of" rather than "all of".
    pub(crate) any: bool,
    pub(crate) items: Vec<Item>,
}

/// A field's value, checked against its type.
enum Field {
    Time(NaiveTime),
    Days([bool; 7]),
    Text(String),
    Number(i64),
    Bool(bool),
    Id(Uuid),
}

enum Parsed {
    Clock(Clock),
    Condition(Condition),
}

const CLOCK_ONLY: &str = "Clock can hold only time_between and day_in";
const NOT_IN_CLOCK: &str = "time_between and day_in go in clock, not in items";

/// The conditions a write sends, checked. Null, and conditions with nothing
/// in them, are none. Read again from `workflows.conditions`, which holds
/// what [`Conditions::json`] wrote.
pub(crate) fn parse(sent: &Value) -> Result<Option<Conditions>, Vec<String>> {
    let object = match sent {
        Value::Null => return Ok(None),
        Value::Object(object) => object,
        _ => return Err(vec!["Conditions must be an object".to_string()]),
    };
    let mut errors: Vec<String> = Vec::new();
    let mut add = |message: String| {
        if !errors.contains(&message) {
            errors.push(message);
        }
    };
    let mut out = Conditions::default();
    for value in list(object.get("clock"), "Clock", &mut add) {
        match condition(value, &mut add) {
            Some(Parsed::Clock(clock)) => {
                let same =
                    |known: &Clock| std::mem::discriminant(known) == std::mem::discriminant(&clock);
                if out.clock.iter().any(same) {
                    add("Clock can have one time_between and one day_in".to_string());
                }
                out.clock.push(clock);
            }
            Some(Parsed::Condition(_)) => add(CLOCK_ONLY.to_string()),
            None => {}
        }
    }
    match object.get("match") {
        None | Some(Value::Null) => {}
        Some(Value::String(word)) if word == "all" => {}
        Some(Value::String(word)) if word == "any" => out.any = true,
        Some(_) => add("Match must be all or any".to_string()),
    }
    let mut count = 0;
    let mut groups = 0;
    for value in list(object.get("items"), "Items", &mut add) {
        let group = value
            .as_object()
            .filter(|item| !item.contains_key("kind"))
            .and_then(|item| item.get("items"));
        if let Some(group) = group {
            groups += 1;
            let mut members = Vec::new();
            for value in list(Some(group), "A group's items", &mut add) {
                count += 1;
                match condition(value, &mut add) {
                    Some(Parsed::Condition(condition)) => members.push(condition),
                    Some(Parsed::Clock(_)) => add(NOT_IN_CLOCK.to_string()),
                    None if value.get("items").is_some() => {
                        add("A group can't hold another group".to_string());
                    }
                    None => {}
                }
            }
            out.items.push(Item::Group(members));
            continue;
        }
        count += 1;
        match condition(value, &mut add) {
            Some(Parsed::Condition(condition)) => out.items.push(Item::One(condition)),
            Some(Parsed::Clock(_)) => add(NOT_IN_CLOCK.to_string()),
            None => {}
        }
    }
    if count > MAX_CONDITIONS || groups > MAX_GROUPS {
        add(format!(
            "A workflow can have at most {MAX_CONDITIONS} conditions in at most {MAX_GROUPS} groups"
        ));
    }
    if !errors.is_empty() {
        return Err(errors);
    }
    Ok((!out.clock.is_empty() || !out.items.is_empty()).then_some(out))
}

/// The items of a list field; nothing for a missing or null one.
fn list<'a>(value: Option<&'a Value>, name: &str, add: &mut impl FnMut(String)) -> &'a [Value] {
    match value {
        None | Some(Value::Null) => &[],
        Some(Value::Array(items)) => items,
        Some(_) => {
            add(format!("{name} must be a list"));
            &[]
        }
    }
}

/// One condition, or `None` when it has a problem, which is added.
fn condition(value: &Value, add: &mut impl FnMut(String)) -> Option<Parsed> {
    let Some(object) = value.as_object() else {
        add("A condition must be an object".to_string());
        return None;
    };
    let kind = object.get("kind").and_then(Value::as_str);
    let Some(spec) = SPECS.iter().find(|spec| Some(spec.kind) == kind) else {
        if !object.contains_key("items") {
            add(format!(
                "Condition kind must be one of {}",
                SPECS
                    .iter()
                    .map(|spec| spec.kind)
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }
        return None;
    };
    let mut fields: HashMap<&str, Field> = HashMap::new();
    let mut ok = true;
    for (name, kind, optional) in spec.fields {
        match object.get(*name).filter(|value| !value.is_null()) {
            None if *optional => {}
            None => {
                add(format!("{} needs {name}", spec.kind));
                ok = false;
            }
            Some(value) => match field(value, *kind) {
                Some(value) => {
                    fields.insert(name, value);
                }
                None => {
                    add(format!("{} {name} must be {}", spec.kind, expected(*kind)));
                    ok = false;
                }
            },
        }
    }
    if !ok {
        return None;
    }
    let text = |name: &str| match fields.get(name) {
        Some(Field::Text(text)) => text.clone(),
        _ => String::new(),
    };
    let number = |name: &str| match fields.get(name) {
        Some(Field::Number(number)) => *number,
        _ => 0,
    };
    let is = matches!(fields.get("is"), Some(Field::Bool(true)));
    let id = |name: &str| match fields.get(name) {
        Some(Field::Id(id)) => *id,
        _ => Uuid::nil(),
    };
    let condition = match spec.kind {
        "time_between" => {
            let (Some(Field::Time(from)), Some(Field::Time(to))) =
                (fields.get("from"), fields.get("to"))
            else {
                return None;
            };
            if from == to {
                add("time_between needs two different times".to_string());
                return None;
            }
            return Some(Parsed::Clock(Clock::Between {
                from: *from,
                to: *to,
            }));
        }
        "day_in" => {
            let Some(Field::Days(days)) = fields.get("days") else {
                return None;
            };
            return Some(Parsed::Clock(Clock::Days(*days)));
        }
        "made_by" => {
            let client = fields.contains_key("client").then(|| text("client"));
            match text("by").as_str() {
                "client" => Condition::MadeBy(Maker::Client(client)),
                _ if client.is_some() => {
                    add("made_by names a client only when by is client".to_string());
                    return None;
                }
                "sync" => Condition::MadeBy(Maker::Sync),
                _ => Condition::MadeBy(Maker::Person),
            }
        }
        "tag" => Condition::Tag(text("tag")),
        "task_project" => Condition::TaskProject(id("project_id")),
        "task_priority" => Condition::TaskPriority(number("priority")),
        "task_completed" => Condition::TaskCompleted(is),
        "task_has_due" => Condition::TaskHasDue(is),
        "task_due_within" => Condition::TaskDueWithin(number("days")),
        "task_title_contains" => Condition::TaskTitleContains(text("text")),
        "event_starts_within" => Condition::EventStartsWithin(number("days")),
        "event_all_day" => Condition::EventAllDay(is),
        "event_source" => Condition::EventSource(text("source")),
        "event_title_contains" => Condition::EventTitleContains(text("text")),
        "note_folder" => Condition::NoteFolder(id("page_id")),
        "note_daily" => Condition::NoteDaily(is),
        "note_favorite" => Condition::NoteFavorite(is),
        "note_category" => Condition::NoteCategory(text("category")),
        _ => Condition::NoteTitleContains(text("text")),
    };
    Some(Parsed::Condition(condition))
}

fn field(value: &Value, kind: Type) -> Option<Field> {
    match kind {
        Type::Time => parse_clock(value.as_str()?).map(Field::Time),
        Type::Days => {
            let mut days = [false; 7];
            let items = value.as_array().filter(|items| !items.is_empty())?;
            for item in items {
                let day = DAY_NAMES
                    .iter()
                    .position(|name| Some(*name) == item.as_str())?;
                if days[day] {
                    return None;
                }
                days[day] = true;
            }
            Some(Field::Days(days))
        }
        Type::Choice(values) => {
            let text = value.as_str().filter(|text| values.contains(text))?;
            Some(Field::Text(text.to_string()))
        }
        Type::Number(min, max) => value
            .as_i64()
            .filter(|number| (min..=max).contains(number))
            .map(Field::Number),
        Type::Bool => value.as_bool().map(Field::Bool),
        Type::Text => {
            let text = params::strip(value.as_str()?);
            let size = text.chars().count();
            (1..=TEXT_LIMIT)
                .contains(&size)
                .then(|| Field::Text(text.to_string()))
        }
        Type::Tag => {
            let name = tags::normalize(value.as_str()?);
            (!name.is_empty() && name.chars().count() <= 40).then_some(Field::Text(name))
        }
        Type::Project | Type::Note => Uuid::parse_str(value.as_str()?).ok().map(Field::Id),
    }
}

fn expected(kind: Type) -> String {
    match kind {
        Type::Time => "a time such as 09:00".to_string(),
        Type::Days => "a list of days from mon to sun".to_string(),
        Type::Choice(values) => format!("one of {}", values.join(", ")),
        Type::Number(min, max) => format!("a whole number from {min} to {max}"),
        Type::Bool => "true or false".to_string(),
        Type::Text => format!("text of 1 to {TEXT_LIMIT} characters"),
        Type::Tag => "a tag's name".to_string(),
        Type::Project => "a project's id".to_string(),
        Type::Note => "a note's id".to_string(),
    }
}

impl Condition {
    fn spec(&self) -> &'static Spec {
        let kind = match self {
            Condition::MadeBy(_) => "made_by",
            Condition::Tag(_) => "tag",
            Condition::TaskProject(_) => "task_project",
            Condition::TaskPriority(_) => "task_priority",
            Condition::TaskCompleted(_) => "task_completed",
            Condition::TaskHasDue(_) => "task_has_due",
            Condition::TaskDueWithin(_) => "task_due_within",
            Condition::TaskTitleContains(_) => "task_title_contains",
            Condition::EventStartsWithin(_) => "event_starts_within",
            Condition::EventAllDay(_) => "event_all_day",
            Condition::EventSource(_) => "event_source",
            Condition::EventTitleContains(_) => "event_title_contains",
            Condition::NoteFolder(_) => "note_folder",
            Condition::NoteDaily(_) => "note_daily",
            Condition::NoteFavorite(_) => "note_favorite",
            Condition::NoteCategory(_) => "note_category",
            Condition::NoteTitleContains(_) => "note_title_contains",
        };
        SPECS
            .iter()
            .find(|spec| spec.kind == kind)
            .unwrap_or(&SPECS[0])
    }

    /// Whether it is checked for a change to this kind of record.
    fn applies_to(&self, record: &str) -> bool {
        self.spec().records.contains(&record)
    }

    fn json(&self) -> Value {
        let kind = self.spec().kind;
        match self {
            Condition::MadeBy(Maker::Person) => json!({ "kind": kind, "by": "person" }),
            Condition::MadeBy(Maker::Sync) => json!({ "kind": kind, "by": "sync" }),
            Condition::MadeBy(Maker::Client(client)) => {
                let mut out = json!({ "kind": kind, "by": "client" });
                if let Some(client) = client {
                    out["client"] = json!(client);
                }
                out
            }
            Condition::Tag(tag) => json!({ "kind": kind, "tag": tag }),
            Condition::TaskProject(id) => json!({ "kind": kind, "project_id": id.to_string() }),
            Condition::NoteFolder(id) => json!({ "kind": kind, "page_id": id.to_string() }),
            Condition::TaskPriority(priority) => json!({ "kind": kind, "priority": priority }),
            Condition::TaskDueWithin(days) | Condition::EventStartsWithin(days) => {
                json!({ "kind": kind, "days": days })
            }
            Condition::TaskCompleted(is)
            | Condition::TaskHasDue(is)
            | Condition::EventAllDay(is)
            | Condition::NoteDaily(is)
            | Condition::NoteFavorite(is) => json!({ "kind": kind, "is": is }),
            Condition::EventSource(source) => json!({ "kind": kind, "source": source }),
            Condition::NoteCategory(category) => json!({ "kind": kind, "category": category }),
            Condition::TaskTitleContains(text)
            | Condition::EventTitleContains(text)
            | Condition::NoteTitleContains(text) => json!({ "kind": kind, "text": text }),
        }
    }

    /// Whether it holds for the change and the record's state now. A
    /// deleted record, `None`, passes no record condition.
    fn holds(
        &self,
        change: &Changed,
        record: Option<&Record>,
        now: NaiveDateTime,
        zone: Tz,
    ) -> bool {
        if let Condition::MadeBy(maker) = self {
            return match maker {
                Maker::Person => change.origin.is_none(),
                Maker::Sync => change.origin == Some("sync"),
                Maker::Client(name) => {
                    change.origin == Some("mcp")
                        && name.as_deref().is_none_or(|name| {
                            change
                                .client
                                .is_some_and(|client| client.to_lowercase() == name.to_lowercase())
                        })
                }
            };
        }
        let Some(record) = record else {
            return false;
        };
        let today = time::date_in(now, zone);
        let within =
            |date: NaiveDate, days: i64| date >= today && date <= today + TimeDelta::days(days);
        let contains = |title: &Option<String>, text: &str| {
            title
                .as_deref()
                .is_some_and(|title| title.to_lowercase().contains(&text.to_lowercase()))
        };
        match (self, &record.fields) {
            (Condition::Tag(tag), _) => record.tags.iter().any(|name| name == tag),
            (Condition::TaskProject(id), Fields::Task { project_id, .. }) => {
                *project_id == Some(*id)
            }
            (Condition::TaskPriority(want), Fields::Task { priority, .. }) => {
                i64::from(*priority) == *want
            }
            (Condition::TaskCompleted(is), Fields::Task { completed, .. }) => completed == is,
            (Condition::TaskHasDue(is), Fields::Task { due_on, .. }) => due_on.is_some() == *is,
            (Condition::TaskDueWithin(days), Fields::Task { due_on, .. }) => {
                due_on.is_some_and(|due| within(due, *days))
            }
            (Condition::TaskTitleContains(text), Fields::Task { title, .. })
            | (Condition::EventTitleContains(text), Fields::Event { title, .. })
            | (Condition::NoteTitleContains(text), Fields::Note { title, .. }) => {
                contains(title, text)
            }
            (
                Condition::EventStartsWithin(days),
                Fields::Event {
                    starts_at, all_day, ..
                },
            ) => {
                // An all-day event is stored at midnight UTC of its date.
                let date = if *all_day {
                    starts_at.date()
                } else {
                    time::date_in(*starts_at, zone)
                };
                within(date, *days)
            }
            (Condition::EventAllDay(is), Fields::Event { all_day, .. }) => all_day == is,
            (Condition::EventSource(want), Fields::Event { source, .. }) => source == want,
            (Condition::NoteFolder(id), Fields::Note { parent_id, .. }) => *parent_id == Some(*id),
            (Condition::NoteDaily(is), Fields::Note { daily, .. }) => daily == is,
            (Condition::NoteFavorite(is), Fields::Note { favorite, .. }) => favorite == is,
            (Condition::NoteCategory(want), Fields::Note { category, .. }) => category
                .as_deref()
                .is_some_and(|category| category.to_lowercase() == want.to_lowercase()),
            _ => false,
        }
    }
}

impl Conditions {
    /// As a workflow's JSON and `workflows.conditions` hold them.
    pub(crate) fn json(&self) -> Value {
        let clock: Vec<Value> = self
            .clock
            .iter()
            .map(|clock| match clock {
                Clock::Between { from, to } => json!({
                    "kind": "time_between",
                    "from": from.format("%H:%M").to_string(),
                    "to": to.format("%H:%M").to_string(),
                }),
                Clock::Days(days) => json!({
                    "kind": "day_in",
                    "days": DAY_NAMES
                        .iter()
                        .zip(days)
                        .filter_map(|(name, on)| on.then_some(*name))
                        .collect::<Vec<_>>(),
                }),
            })
            .collect();
        let items: Vec<Value> = self
            .items
            .iter()
            .map(|item| match item {
                Item::One(condition) => condition.json(),
                Item::Group(members) => {
                    json!({ "items": members.iter().map(Condition::json).collect::<Vec<_>>() })
                }
            })
            .collect();
        json!({
            "clock": clock,
            "match": if self.any { "any" } else { "all" },
            "items": items,
        })
    }

    /// Every maker and record condition, those in groups too.
    fn each(&self) -> impl Iterator<Item = &Condition> {
        self.items.iter().flat_map(|item| match item {
            Item::One(condition) => std::slice::from_ref(condition),
            Item::Group(members) => members.as_slice(),
        })
    }

    /// Whether it has a maker or record condition, which the changes a
    /// change start reads must pass.
    pub(crate) fn filters(&self) -> bool {
        !self.items.is_empty()
    }
}

/// The conditions as stored in `workflows.conditions`.
pub(crate) fn stored(value: Option<Value>) -> Option<Conditions> {
    parse(&value?).ok().flatten()
}

/// Whether the clock conditions let a start through at `at` (UTC).
pub(crate) fn allows(clock: &[Clock], at: NaiveDateTime, zone: Tz) -> bool {
    let local = zone.from_utc_datetime(&at).naive_local();
    let minute = NaiveTime::from_hms_opt(local.hour(), local.minute(), 0).unwrap_or(local.time());
    clock.iter().all(|clock| match clock {
        Clock::Between { from, to } if from <= to => *from <= minute && minute <= *to,
        Clock::Between { from, to } => minute >= *from || minute <= *to,
        Clock::Days(days) => days[local.weekday().num_days_from_monday() as usize],
    })
}

/// What the workspace must hold for the conditions to be saved: the tags,
/// projects and notes they name, and the plain titles they read.
pub(crate) async fn problems(
    conn: &mut PgConnection,
    account: Uuid,
    conditions: &Conditions,
) -> Result<Vec<String>, ApiError> {
    let mut errors: Vec<String> = Vec::new();
    for condition in conditions.each() {
        let problem = match condition {
            Condition::Tag(tag) => {
                let found: bool = sqlx::query_scalar(
                    "SELECT EXISTS (SELECT 1 FROM tags WHERE account_id = $1 AND name = $2)",
                )
                .bind(account)
                .bind(tag)
                .fetch_one(&mut *conn)
                .await?;
                (!found).then(|| format!("There is no tag named {tag} in this workspace"))
            }
            Condition::TaskProject(id) => {
                let found: bool = sqlx::query_scalar(
                    "SELECT EXISTS (SELECT 1 FROM projects WHERE account_id = $1 AND id = $2)",
                )
                .bind(account)
                .bind(id)
                .fetch_one(&mut *conn)
                .await?;
                (!found).then(|| "task_project must name a project in this workspace".to_string())
            }
            Condition::NoteFolder(id) => {
                let found: bool = sqlx::query_scalar(
                    "SELECT EXISTS (SELECT 1 FROM pages WHERE account_id = $1 AND id = $2)",
                )
                .bind(account)
                .bind(id)
                .fetch_one(&mut *conn)
                .await?;
                (!found).then(|| "note_folder must name a note in this workspace".to_string())
            }
            Condition::EventTitleContains(_) | Condition::NoteTitleContains(_) => {
                let spec = condition.spec();
                let mut problem = None;
                for record in spec.records {
                    if sealed_kind(conn, account, record).await? {
                        problem = Some(sealed_title(record));
                    }
                }
                problem
            }
            _ => None,
        };
        if let Some(problem) = problem.filter(|problem| !errors.contains(problem)) {
            errors.push(problem);
        }
    }
    Ok(errors)
}

/// Why a title condition is refused for a record kind whose collection is
/// end-to-end encrypted.
fn sealed_title(record: &str) -> String {
    let label = RECORDS
        .iter()
        .find(|(kind, ..)| *kind == record)
        .map_or("record", |(_, _, label, _)| label);
    format!(
        "Title contains can't be used for a {label}: they are end-to-end encrypted in this \
         workspace, so the server can't read their titles"
    )
}

/// Whether the collection of a record kind is end-to-end encrypted in the
/// workspace. Tasks never are.
pub(crate) async fn sealed_kind(
    conn: &mut PgConnection,
    account: Uuid,
    record: &str,
) -> Result<bool, ApiError> {
    let Some((_, _, _, collection)) = RECORDS
        .iter()
        .find(|(kind, ..)| *kind == record && *kind != "Task")
    else {
        return Ok(false);
    };
    Ok(sealed::current_version(conn, account, collection)
        .await?
        .is_some())
}

/// The change a maker condition is checked against.
pub(crate) struct Changed<'a> {
    /// `changes.record_type`.
    pub(crate) kind: &'a str,
    /// `changes.origin`.
    pub(crate) origin: Option<&'a str>,
    /// `changes.client`.
    pub(crate) client: Option<&'a str>,
}

/// A record's state as the conditions read it: plain columns only.
#[derive(Clone, Debug)]
pub(crate) struct Record {
    /// Its tags' names, which are normalized.
    pub(crate) tags: Vec<String>,
    pub(crate) fields: Fields,
}

#[derive(Clone, Debug)]
pub(crate) enum Fields {
    Task {
        project_id: Option<Uuid>,
        priority: i32,
        completed: bool,
        due_on: Option<NaiveDate>,
        title: Option<String>,
    },
    Event {
        starts_at: NaiveDateTime,
        all_day: bool,
        source: String,
        /// `None` while the events collection is end-to-end encrypted.
        title: Option<String>,
    },
    Note {
        parent_id: Option<Uuid>,
        daily: bool,
        favorite: bool,
        category: Option<String>,
        template: bool,
        archived: bool,
        /// `None` while the notes collection is end-to-end encrypted.
        title: Option<String>,
    },
}

/// Whether a change starts the workflow: never for a template or an archived
/// note; otherwise when the maker and record conditions that apply to the
/// change's record kind pass. A condition for another kind is left out, and
/// so is a group with nothing left in it; with nothing left at all, the
/// change passes. `record` is `None` for a record that no longer exists.
pub(crate) fn passes(
    conditions: Option<&Conditions>,
    change: &Changed,
    record: Option<&Record>,
    now: NaiveDateTime,
    zone: Tz,
) -> bool {
    if let Some(Record {
        fields: Fields::Note {
            template, archived, ..
        },
        ..
    }) = record
        && (*template || *archived)
    {
        return false;
    }
    let Some(conditions) = conditions else {
        return true;
    };
    let holds = |condition: &Condition| condition.holds(change, record, now, zone);
    let results: Vec<bool> = conditions
        .items
        .iter()
        .filter_map(|item| match item {
            Item::One(condition) => condition.applies_to(change.kind).then(|| holds(condition)),
            Item::Group(members) => {
                let members: Vec<&Condition> = members
                    .iter()
                    .filter(|condition| condition.applies_to(change.kind))
                    .collect();
                match (members.is_empty(), conditions.any) {
                    (true, _) => None,
                    (false, true) => Some(members.into_iter().all(holds)),
                    (false, false) => Some(members.into_iter().any(holds)),
                }
            }
        })
        .collect();
    match (results.is_empty(), conditions.any) {
        (true, _) => true,
        (false, true) => results.contains(&true),
        (false, false) => !results.contains(&false),
    }
}

/// The table a record kind is stored in.
fn table(record: &str) -> Option<&'static str> {
    match record {
        "Task" => Some("tasks"),
        "CalendarEvent" => Some("calendar_events"),
        "Page" => Some("pages"),
        _ => None,
    }
}

/// The columns the conditions read of a record kind. Each is plain whether
/// or not the kind's collection is end-to-end encrypted, except the title,
/// read only while it is not.
pub(crate) fn columns(record: &str, sealed: bool) -> Vec<&'static str> {
    let mut columns = match record {
        "Task" => vec!["project_id", "priority", "status", "due_on"],
        "CalendarEvent" => vec!["starts_at", "all_day", "source"],
        "Page" => vec![
            "parent_id",
            "note_date",
            "favorite",
            "category",
            "template",
            "archived_at",
        ],
        _ => return Vec::new(),
    };
    if !sealed {
        columns.push("title");
    }
    columns
}

/// The state of these records of one kind, in one query. A record that no
/// longer exists is missing.
pub(crate) async fn load(
    conn: &mut PgConnection,
    account: Uuid,
    record: &str,
    ids: &[Uuid],
) -> Result<HashMap<Uuid, Record>, ApiError> {
    let Some(table) = table(record) else {
        return Ok(HashMap::new());
    };
    let sealed = sealed_kind(conn, account, record).await?;
    let columns = columns(record, sealed);
    let list: Vec<String> = columns.iter().map(|column| format!("r.{column}")).collect();
    let rows = sqlx::query(&format!(
        "SELECT r.id, {}, ARRAY(SELECT t.name FROM taggings g JOIN tags t ON t.id = g.tag_id \
         WHERE g.taggable_type = $3 AND g.taggable_id = r.id) AS tag_names \
         FROM {table} r WHERE r.account_id = $1 AND r.id = ANY($2)",
        list.join(", ")
    ))
    .bind(account)
    .bind(ids)
    .bind(record)
    .fetch_all(&mut *conn)
    .await?;
    let mut out = HashMap::new();
    for row in rows {
        let title: Option<String> = if columns.contains(&"title") {
            row.try_get("title")?
        } else {
            None
        };
        let fields = match record {
            "Task" => Fields::Task {
                project_id: row.try_get("project_id")?,
                priority: row.try_get("priority")?,
                completed: row.try_get::<String, _>("status")? == "done",
                due_on: row.try_get("due_on")?,
                title,
            },
            "CalendarEvent" => Fields::Event {
                starts_at: row.try_get("starts_at")?,
                all_day: row.try_get("all_day")?,
                source: row.try_get("source")?,
                title,
            },
            _ => Fields::Note {
                parent_id: row.try_get("parent_id")?,
                daily: row.try_get::<Option<String>, _>("note_date")?.is_some(),
                favorite: row.try_get("favorite")?,
                category: row.try_get("category")?,
                template: row.try_get("template")?,
                archived: row
                    .try_get::<Option<NaiveDateTime>, _>("archived_at")?
                    .is_some(),
                title,
            },
        };
        out.insert(
            row.try_get("id")?,
            Record {
                tags: row.try_get("tag_names")?,
                fields,
            },
        );
    }
    Ok(out)
}

/// The stored conditions of a workflow row's `conditions` column.
pub(crate) fn of_row(row: &sqlx::postgres::PgRow) -> Result<Option<Conditions>, sqlx::Error> {
    Ok(stored(row.try_get::<Option<Value>, _>("conditions")?))
}

/// The JSON a write stores: null for none.
pub(crate) fn column(conditions: Option<&Conditions>) -> Option<Value> {
    conditions.map(Conditions::json)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utc(text: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap()
    }

    fn parsed(sent: Value) -> Conditions {
        parse(&sent).unwrap().unwrap()
    }

    const WORK: &str = "work";
    const PROJECT: Uuid = Uuid::from_u128(7);
    const FOLDER: Uuid = Uuid::from_u128(8);

    fn task() -> Record {
        Record {
            tags: vec![WORK.into()],
            fields: Fields::Task {
                project_id: Some(PROJECT),
                priority: 2,
                completed: false,
                // 2026-12-08 is "today" below.
                due_on: NaiveDate::from_ymd_opt(2026, 12, 10),
                title: Some("Call the Bank".into()),
            },
        }
    }

    fn event() -> Record {
        Record {
            tags: Vec::new(),
            fields: Fields::Event {
                starts_at: utc("2026-12-09 23:30"),
                all_day: false,
                source: "google".into(),
                title: Some("Dentist".into()),
            },
        }
    }

    fn note() -> Record {
        Record {
            tags: vec![WORK.into()],
            fields: Fields::Note {
                parent_id: Some(FOLDER),
                daily: true,
                favorite: false,
                category: Some("Journal".into()),
                template: false,
                archived: false,
                title: None,
            },
        }
    }

    #[test]
    fn each_condition_checks_the_record_state_and_the_change_maker() {
        // Midday on 2026-12-08 in Sydney.
        let now = utc("2026-12-08 01:00");
        let zone = Tz::Australia__Sydney;
        let person = |kind| Changed {
            kind,
            origin: None,
            client: None,
        };
        let client = |kind, name| Changed {
            kind,
            origin: Some("mcp"),
            client: Some(name),
        };
        let sync = |kind| Changed {
            kind,
            origin: Some("sync"),
            client: None,
        };
        let cases: Vec<(Value, Changed, Option<Record>, bool)> = vec![
            (
                json!({"kind": "made_by", "by": "person"}),
                person("Task"),
                Some(task()),
                true,
            ),
            (
                json!({"kind": "made_by", "by": "person"}),
                sync("Task"),
                Some(task()),
                false,
            ),
            (
                json!({"kind": "made_by", "by": "client"}),
                client("Page", "Claude"),
                None,
                true,
            ),
            (
                json!({"kind": "made_by", "by": "client", "client": "claude"}),
                client("Task", "Claude"),
                Some(task()),
                true,
            ),
            (
                json!({"kind": "made_by", "by": "client", "client": "Cursor"}),
                client("Task", "Claude"),
                Some(task()),
                false,
            ),
            (
                json!({"kind": "made_by", "by": "sync"}),
                sync("CalendarEvent"),
                Some(event()),
                true,
            ),
            (
                json!({"kind": "tag", "tag": "Work"}),
                person("Task"),
                Some(task()),
                true,
            ),
            (
                json!({"kind": "tag", "tag": "home"}),
                person("Page"),
                Some(note()),
                false,
            ),
            (
                json!({"kind": "task_project", "project_id": PROJECT.to_string()}),
                person("Task"),
                Some(task()),
                true,
            ),
            (
                json!({"kind": "task_priority", "priority": 1}),
                person("Task"),
                Some(task()),
                false,
            ),
            (
                json!({"kind": "task_completed", "is": false}),
                person("Task"),
                Some(task()),
                true,
            ),
            (
                json!({"kind": "task_has_due", "is": true}),
                person("Task"),
                Some(task()),
                true,
            ),
            (
                json!({"kind": "task_due_within", "days": 2}),
                person("Task"),
                Some(task()),
                true,
            ),
            (
                json!({"kind": "task_due_within", "days": 1}),
                person("Task"),
                Some(task()),
                false,
            ),
            (
                json!({"kind": "task_title_contains", "text": "bank"}),
                person("Task"),
                Some(task()),
                true,
            ),
            // 23:30 UTC on the 9th is the 10th in Sydney: two days on.
            (
                json!({"kind": "event_starts_within", "days": 1}),
                person("CalendarEvent"),
                Some(event()),
                false,
            ),
            (
                json!({"kind": "event_starts_within", "days": 2}),
                person("CalendarEvent"),
                Some(event()),
                true,
            ),
            (
                json!({"kind": "event_all_day", "is": true}),
                person("CalendarEvent"),
                Some(event()),
                false,
            ),
            (
                json!({"kind": "event_source", "source": "google"}),
                person("CalendarEvent"),
                Some(event()),
                true,
            ),
            (
                json!({"kind": "event_title_contains", "text": "dent"}),
                person("CalendarEvent"),
                Some(event()),
                true,
            ),
            (
                json!({"kind": "note_folder", "page_id": FOLDER.to_string()}),
                person("Page"),
                Some(note()),
                true,
            ),
            (
                json!({"kind": "note_daily", "is": true}),
                person("Page"),
                Some(note()),
                true,
            ),
            (
                json!({"kind": "note_favorite", "is": true}),
                person("Page"),
                Some(note()),
                false,
            ),
            (
                json!({"kind": "note_category", "category": "journal"}),
                person("Page"),
                Some(note()),
                true,
            ),
            // The notes collection is sealed: no title was read.
            (
                json!({"kind": "note_title_contains", "text": "a"}),
                person("Page"),
                Some(note()),
                false,
            ),
            // A deleted record passes no record condition, but a maker one.
            (
                json!({"kind": "tag", "tag": "work"}),
                person("Task"),
                None,
                false,
            ),
            (
                json!({"kind": "made_by", "by": "person"}),
                person("Task"),
                None,
                true,
            ),
            // A condition for another record kind is left out.
            (
                json!({"kind": "note_daily", "is": false}),
                person("Task"),
                Some(task()),
                true,
            ),
        ];
        for (condition, change, record, want) in cases {
            let conditions = parsed(json!({ "items": [condition.clone()] }));
            let got = passes(Some(&conditions), &change, record.as_ref(), now, zone);
            assert_eq!(got, want, "{condition}");
        }
    }

    #[test]
    fn all_any_and_groups_join_the_conditions_that_apply() {
        let now = utc("2026-12-08 01:00");
        let change = Changed {
            kind: "Task",
            origin: None,
            client: None,
        };
        let check = |sent: Value| passes(Some(&parsed(sent)), &change, Some(&task()), now, Tz::UTC);
        let yes = json!({"kind": "tag", "tag": "work"});
        let no = json!({"kind": "task_priority", "priority": 0});
        let other = json!({"kind": "note_daily", "is": true});
        assert!(!check(json!({"match": "all", "items": [yes, no]})));
        assert!(check(json!({"match": "any", "items": [yes, no]})));
        // A group is joined by the other word: "all of (any of ...)".
        assert!(check(
            json!({"match": "all", "items": [yes, {"items": [no, yes]}]})
        ));
        assert!(!check(
            json!({"match": "any", "items": [no, {"items": [no, yes]}]})
        ));
        // A group of another kind's conditions only is left out, in "any"
        // too, where passing it would let every change through.
        assert!(!check(
            json!({"match": "any", "items": [no, {"items": [other]}]})
        ));
        assert!(check(
            json!({"match": "all", "items": [yes, {"items": [other]}]})
        ));
        // Nothing that applies: the change passes.
        assert!(check(json!({"match": "any", "items": [other]})));
        assert!(check(json!({"items": [{"items": []}]})));
    }

    #[test]
    fn templates_and_archived_notes_start_nothing() {
        let change = Changed {
            kind: "Page",
            origin: None,
            client: None,
        };
        let now = utc("2026-12-08 01:00");
        let with = |template, archived| Record {
            fields: Fields::Note {
                parent_id: None,
                daily: false,
                favorite: false,
                category: None,
                template,
                archived,
                title: None,
            },
            tags: Vec::new(),
        };
        assert!(passes(
            None,
            &change,
            Some(&with(false, false)),
            now,
            Tz::UTC
        ));
        assert!(!passes(
            None,
            &change,
            Some(&with(true, false)),
            now,
            Tz::UTC
        ));
        assert!(!passes(
            None,
            &change,
            Some(&with(false, true)),
            now,
            Tz::UTC
        ));
    }

    #[test]
    fn the_loader_reads_plain_columns_and_a_title_only_while_its_collection_is_not_sealed() {
        // The columns `docs/privacy-model.md` lists as plain for a sealed
        // record of each kind.
        let plain: [(&str, &[&str]); 3] = [
            (
                "Task",
                &["project_id", "priority", "status", "due_on", "title"],
            ),
            ("CalendarEvent", &["starts_at", "all_day", "source"]),
            (
                "Page",
                &[
                    "parent_id",
                    "note_date",
                    "favorite",
                    "category",
                    "template",
                    "archived_at",
                ],
            ),
        ];
        for (kind, allowed) in plain {
            let sealed = columns(kind, true);
            assert!(
                sealed.iter().all(|column| allowed.contains(column)),
                "{kind}"
            );
            let open = columns(kind, false);
            assert!(open.contains(&"title"), "{kind}");
            assert!(
                open.iter().all(|c| *c == "title" || allowed.contains(c)),
                "{kind}"
            );
        }
        assert!(!columns("CalendarEvent", true).contains(&"title"));
        assert!(!columns("Page", true).contains(&"title"));
    }

    #[test]
    fn the_clock_conditions_hold_a_start_back_outside_their_time_and_days() {
        let clock = parsed(json!({"clock": [
            {"kind": "time_between", "from": "22:00", "to": "06:00"},
            {"kind": "day_in", "days": ["tue", "wed"]},
        ]}))
        .clock;
        // 2026-12-08 is a Tuesday.
        let zone = Tz::UTC;
        assert!(allows(&clock, utc("2026-12-08 23:15"), zone));
        assert!(allows(&clock, utc("2026-12-09 06:00"), zone));
        assert!(!allows(&clock, utc("2026-12-09 06:01"), zone));
        assert!(!allows(&clock, utc("2026-12-08 12:00"), zone));
        assert!(!allows(&clock, utc("2026-12-10 23:15"), zone));
        // The workspace clock: 23:15 UTC on Tuesday is Wednesday 10:15 in Sydney.
        assert!(!allows(
            &clock,
            utc("2026-12-08 23:15"),
            Tz::Australia__Sydney
        ));
    }

    #[test]
    fn conditions_are_checked_on_save_and_written_back_as_sent() {
        let sent = json!({
            "clock": [{"kind": "day_in", "days": ["mon", "fri"]}],
            "match": "any",
            "items": [
                {"kind": "tag", "tag": "Work"},
                {"items": [
                    {"kind": "made_by", "by": "client", "client": "Claude"},
                    {"kind": "task_due_within", "days": 7},
                ]},
            ],
        });
        let mut want = sent.clone();
        want["items"][0]["tag"] = json!("work");
        assert_eq!(parsed(sent).json(), want);
        assert_eq!(parse(&json!({"clock": [], "items": []})), Ok(None));
        let refused = |sent: Value| parse(&sent).unwrap_err();
        let nine: Vec<Value> = (0..9)
            .map(|_| json!({"kind": "task_has_due", "is": true}))
            .collect();
        assert_eq!(
            refused(json!({"items": nine})),
            ["A workflow can have at most 8 conditions in at most 4 groups"]
        );
        assert_eq!(
            refused(json!({"items": [{"kind": "day_in", "days": ["mon"]}]})),
            [NOT_IN_CLOCK]
        );
        assert_eq!(
            refused(json!({"items": [{"kind": "task_priority", "priority": 4}]})),
            ["task_priority priority must be a whole number from 0 to 3"]
        );
        assert_eq!(
            refused(json!({"items": [{"items": [{"items": []}]}]})),
            ["A group can't hold another group"]
        );
        assert_eq!(
            refused(json!({"items": [{"kind": "made_by", "by": "person", "client": "x"}]})),
            ["made_by names a client only when by is client"]
        );
    }
}
