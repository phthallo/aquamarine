//! What must hold for a workflow's starts to start it: `workflows.conditions`.
//! Clock conditions hold every start back while they are false. Maker and
//! record conditions decide which of the changes a change start reads start
//! a run; a time start or an outside client's ask changed no record, so
//! they are not checked then. They read only columns that stay plain when a
//! collection is end-to-end encrypted, and a title only while it is not.
use std::collections::HashMap;
use std::sync::Arc;

use aquamarine_core::api::ai::{WorkflowCondition, WorkflowConditionField, WorkflowRecordField};
use aquamarine_core::api::tasks::Status;
use aquamarine_core::identity::Merges;
use chrono::{Datelike, NaiveDate, NaiveDateTime, NaiveTime, TimeDelta, TimeZone, Timelike};
use chrono_tz::Tz;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::workflow_starts::{self, RECORDS, Start, parse_clock};
use super::{identity, sealed};
use crate::changes::EXTENSION_RECORD;
use crate::{ApiError, encryption, params, recurrence, tags, time};

/// Record and maker conditions; the clock conditions are not counted.
pub(crate) const MAX_CONDITIONS: usize = 8;
pub(crate) const MAX_GROUPS: usize = 4;
const DAY_NAMES: [&str; 7] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const TEXT_LIMIT: usize = 100;
const MAX_DAYS: i64 = 365;
/// The record kinds that have tags, and whose changes a maker condition is
/// checked for.
const RECORD_KINDS: &[&str] = &["Task", "CalendarEvent", "Page", EXTENSION_RECORD];
/// How `record_field` compares a field with its value.
const FIELD_OPS: &[&str] = &["is", "contains", "lt", "gt", "within_days"];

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
    /// A member's or an agent's user id.
    Member,
    /// Text, a number or true or false.
    Value,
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
    spec("calendar_free", Group::Clock, &[], &[]),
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
        &[("tag", Type::Tag, false), ("added", Type::Bool, true)],
    ),
    spec(
        "task_project",
        Group::Record,
        TASK,
        &[("project_id", Type::Project, false)],
    ),
    spec(
        "task_assignee",
        Group::Record,
        TASK,
        &[
            ("user_id", Type::Member, false),
            ("changed", Type::Bool, true),
        ],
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
    Spec {
        kind: "event_has_link",
        group: Group::Record,
        records: EVENT,
        reads_text: true,
        fields: IS,
    },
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
    Spec {
        kind: "record_field",
        group: Group::Record,
        records: &[EXTENSION_RECORD],
        reads_text: true,
        fields: &[
            ("field", Type::Text, false),
            ("op", Type::Choice(FIELD_OPS), false),
            ("value", Type::Value, false),
        ],
    },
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
                        Type::Member => ("member", &[][..], None),
                        Type::Value => ("value", &[][..], None),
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
    /// No event that is not all day is on at the moment the start comes.
    /// Only the moment is checked ([`calendar_busy`]), so the scheduler
    /// does not plan around it.
    CalendarFree,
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
    /// A tag's name, normalized; with `added`, only when the change made
    /// the record or added a tag to it.
    Tag(String, bool),
    TaskProject(Uuid),
    /// The task is assigned to this user; with `changed`, only when the
    /// change created it so or set its assignee.
    TaskAssignee {
        user: Uuid,
        changed: bool,
    },
    TaskPriority(i64),
    TaskCompleted(bool),
    TaskHasDue(bool),
    TaskDueWithin(i64),
    TaskTitleContains(String),
    EventStartsWithin(i64),
    EventAllDay(bool),
    EventSource(String),
    EventTitleContains(String),
    /// The event has a meeting link, or a web address in its description.
    /// Never true of an end-to-end encrypted event.
    EventHasLink(bool),
    NoteFolder(Uuid),
    NoteDaily(bool),
    NoteFavorite(bool),
    NoteCategory(String),
    NoteTitleContains(String),
    /// A field of an extension record's data, by name, in whichever
    /// collection the change is to.
    RecordField(String, FieldTest),
}

/// How `record_field` tests a field.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum FieldTest {
    /// The same text, case aside, number or true or false.
    Is(Value),
    Contains(String),
    Below(f64),
    Above(f64),
    /// A date from today to this many days ahead.
    WithinDays(i64),
}

impl FieldTest {
    fn op(&self) -> &'static str {
        match self {
            FieldTest::Is(_) => "is",
            FieldTest::Contains(_) => "contains",
            FieldTest::Below(_) => "lt",
            FieldTest::Above(_) => "gt",
            FieldTest::WithinDays(_) => "within_days",
        }
    }

    fn value(&self) -> Value {
        match self {
            FieldTest::Is(value) => value.clone(),
            FieldTest::Contains(text) => json!(text),
            FieldTest::Below(number) | FieldTest::Above(number) => json!(number),
            FieldTest::WithinDays(days) => json!(days),
        }
    }

    /// The schema type of a field it can test.
    fn fits(&self, kind: &str) -> bool {
        match self {
            FieldTest::Is(Value::String(_)) | FieldTest::Contains(_) => kind == "text",
            FieldTest::Is(Value::Bool(_)) => kind == "bool",
            FieldTest::Is(_) | FieldTest::Below(_) | FieldTest::Above(_) => kind == "number",
            FieldTest::WithinDays(_) => kind == "date",
        }
    }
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
    Json(Value),
}

enum Parsed {
    Clock(Clock),
    Condition(Condition),
}

const CLOCK_ONLY: &str = "Clock can hold only time_between, day_in and calendar_free";
const NOT_IN_CLOCK: &str = "time_between, day_in and calendar_free go in clock, not in items";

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
    // One clock condition may be sent alone, not in a list.
    let clock = match object.get("clock") {
        Some(one @ Value::Object(_)) => std::slice::from_ref(one),
        other => list(other, "Clock", &mut add),
    };
    for value in clock {
        match condition(value, &mut add) {
            Some(Parsed::Clock(clock)) => {
                let same =
                    |known: &Clock| std::mem::discriminant(known) == std::mem::discriminant(&clock);
                if out.clock.iter().any(same) {
                    add(
                        "Clock can have each of time_between, day_in and calendar_free once"
                            .to_string(),
                    );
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
        "calendar_free" => return Some(Parsed::Clock(Clock::CalendarFree)),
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
        "tag" => Condition::Tag(
            text("tag"),
            matches!(fields.get("added"), Some(Field::Bool(true))),
        ),
        "task_project" => Condition::TaskProject(id("project_id")),
        "task_assignee" => Condition::TaskAssignee {
            user: id("user_id"),
            changed: matches!(fields.get("changed"), Some(Field::Bool(true))),
        },
        "task_priority" => Condition::TaskPriority(number("priority")),
        "task_completed" => Condition::TaskCompleted(is),
        "task_has_due" => Condition::TaskHasDue(is),
        "task_due_within" => Condition::TaskDueWithin(number("days")),
        "task_title_contains" => Condition::TaskTitleContains(text("text")),
        "event_starts_within" => Condition::EventStartsWithin(number("days")),
        "event_all_day" => Condition::EventAllDay(is),
        "event_source" => Condition::EventSource(text("source")),
        "event_title_contains" => Condition::EventTitleContains(text("text")),
        "event_has_link" => Condition::EventHasLink(is),
        "note_folder" => Condition::NoteFolder(id("page_id")),
        "note_daily" => Condition::NoteDaily(is),
        "note_favorite" => Condition::NoteFavorite(is),
        "note_category" => Condition::NoteCategory(text("category")),
        "record_field" => {
            let value = match fields.get("value") {
                Some(Field::Json(value)) => value.clone(),
                _ => Value::Null,
            };
            let test = match text("op").as_str() {
                "is" => Some(FieldTest::Is(value)),
                "contains" => value
                    .as_str()
                    .map(|text| FieldTest::Contains(text.to_string())),
                "lt" => value.as_f64().map(FieldTest::Below),
                "gt" => value.as_f64().map(FieldTest::Above),
                _ => value
                    .as_i64()
                    .filter(|days| (0..=MAX_DAYS).contains(days))
                    .map(FieldTest::WithinDays),
            };
            let Some(test) = test else {
                add(format!(
                    "record_field value must be text for contains, a number for lt and gt, \
                     and a whole number from 0 to {MAX_DAYS} for within_days"
                ));
                return None;
            };
            Condition::RecordField(text("field"), test)
        }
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
        Type::Project | Type::Note | Type::Member => {
            Uuid::parse_str(value.as_str()?).ok().map(Field::Id)
        }
        Type::Value => match value {
            Value::String(_) => match field(value, Type::Text)? {
                Field::Text(text) => Some(Field::Json(json!(text))),
                _ => None,
            },
            Value::Number(number) if number.as_f64().is_some_and(f64::is_finite) => {
                Some(Field::Json(value.clone()))
            }
            Value::Bool(_) => Some(Field::Json(value.clone())),
            _ => None,
        },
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
        Type::Member => "the user id of a member or an agent".to_string(),
        Type::Value => format!("text of 1 to {TEXT_LIMIT} characters, a number, or true or false"),
    }
}

impl Condition {
    fn spec(&self) -> &'static Spec {
        let kind = match self {
            Condition::MadeBy(_) => "made_by",
            Condition::Tag(..) => "tag",
            Condition::TaskProject(_) => "task_project",
            Condition::TaskAssignee { .. } => "task_assignee",
            Condition::TaskPriority(_) => "task_priority",
            Condition::TaskCompleted(_) => "task_completed",
            Condition::TaskHasDue(_) => "task_has_due",
            Condition::TaskDueWithin(_) => "task_due_within",
            Condition::TaskTitleContains(_) => "task_title_contains",
            Condition::EventStartsWithin(_) => "event_starts_within",
            Condition::EventAllDay(_) => "event_all_day",
            Condition::EventSource(_) => "event_source",
            Condition::EventTitleContains(_) => "event_title_contains",
            Condition::EventHasLink(_) => "event_has_link",
            Condition::NoteFolder(_) => "note_folder",
            Condition::NoteDaily(_) => "note_daily",
            Condition::NoteFavorite(_) => "note_favorite",
            Condition::NoteCategory(_) => "note_category",
            Condition::NoteTitleContains(_) => "note_title_contains",
            Condition::RecordField(..) => "record_field",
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
            Condition::Tag(tag, added) => {
                let mut out = json!({ "kind": kind, "tag": tag });
                if *added {
                    out["added"] = json!(true);
                }
                out
            }
            Condition::TaskProject(id) => json!({ "kind": kind, "project_id": id.to_string() }),
            Condition::TaskAssignee { user, changed } => {
                let mut out = json!({ "kind": kind, "user_id": user.to_string() });
                if *changed {
                    out["changed"] = json!(true);
                }
                out
            }
            Condition::NoteFolder(id) => json!({ "kind": kind, "page_id": id.to_string() }),
            Condition::TaskPriority(priority) => json!({ "kind": kind, "priority": priority }),
            Condition::TaskDueWithin(days) | Condition::EventStartsWithin(days) => {
                json!({ "kind": kind, "days": days })
            }
            Condition::TaskCompleted(is)
            | Condition::TaskHasDue(is)
            | Condition::EventAllDay(is)
            | Condition::EventHasLink(is)
            | Condition::NoteDaily(is)
            | Condition::NoteFavorite(is) => json!({ "kind": kind, "is": is }),
            Condition::EventSource(source) => json!({ "kind": kind, "source": source }),
            Condition::NoteCategory(category) => json!({ "kind": kind, "category": category }),
            Condition::TaskTitleContains(text)
            | Condition::EventTitleContains(text)
            | Condition::NoteTitleContains(text) => json!({ "kind": kind, "text": text }),
            Condition::RecordField(field, test) => {
                json!({ "kind": kind, "field": field, "op": test.op(), "value": test.value() })
            }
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
            (Condition::Tag(tag, added), _) => {
                record.tags.iter().any(|name| name == tag) && (!added || change.tagged)
            }
            (Condition::TaskProject(id), Fields::Task { project_id, .. }) => {
                *project_id == Some(identity::kept_id(&record.merges, *id))
            }
            (Condition::TaskAssignee { user, changed }, Fields::Task { assignee_id, .. }) => {
                *assignee_id == Some(*user) && (!changed || change.assigned)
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
                    starts_at,
                    all_day,
                    timezone,
                    ..
                },
            ) => within(
                recurrence::first_day(*starts_at, *all_day, timezone.as_deref(), zone),
                *days,
            ),
            (Condition::EventAllDay(is), Fields::Event { all_day, .. }) => all_day == is,
            (Condition::EventSource(want), Fields::Event { source, .. }) => source == want,
            (Condition::EventHasLink(is), Fields::Event { link, .. }) => {
                link.is_some_and(|link| link == *is)
            }
            (Condition::NoteFolder(id), Fields::Note { parent_id, .. }) => *parent_id == Some(*id),
            (Condition::NoteDaily(is), Fields::Note { daily, .. }) => daily == is,
            (Condition::NoteFavorite(is), Fields::Note { favorite, .. }) => favorite == is,
            (Condition::NoteCategory(want), Fields::Note { category, .. }) => category
                .as_deref()
                .is_some_and(|category| category.to_lowercase() == want.to_lowercase()),
            (Condition::RecordField(field, test), Fields::Extension { data: Some(data) }) => {
                let Some(found) = data.get(field) else {
                    return false;
                };
                match test {
                    FieldTest::Is(Value::String(want)) => found.as_str().is_some_and(|text| {
                        text.to_lowercase() == record.merges.link(want).to_lowercase()
                    }),
                    FieldTest::Is(Value::Bool(want)) => found.as_bool() == Some(*want),
                    FieldTest::Is(want) => {
                        found.as_f64().is_some() && found.as_f64() == want.as_f64()
                    }
                    FieldTest::Contains(want) => found.as_str().is_some_and(|text| {
                        let want = record.merges.link(want).to_lowercase();
                        text.to_lowercase().contains(&want)
                    }),
                    FieldTest::Below(want) => found.as_f64().is_some_and(|number| number < *want),
                    FieldTest::Above(want) => found.as_f64().is_some_and(|number| number > *want),
                    FieldTest::WithinDays(days) => found
                        .as_str()
                        .and_then(|text| date_of(text, zone))
                        .is_some_and(|date| within(date, *days)),
                }
            }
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
                Clock::CalendarFree => json!({ "kind": "calendar_free" }),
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

    /// Where each condition sits in `items`, as `[item]` or `[group, member]`.
    fn placed(&self) -> impl Iterator<Item = (Vec<usize>, &Condition)> {
        self.items
            .iter()
            .enumerate()
            .flat_map(|(at, item)| match item {
                Item::One(condition) => vec![(vec![at], condition)],
                Item::Group(members) => members
                    .iter()
                    .enumerate()
                    .map(|(member, condition)| (vec![at, member], condition))
                    .collect(),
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

/// The conditions as stored in `workflows.conditions`. `Err` when they
/// cannot be read, for example after a release changed their form: such a
/// workflow does not start (fail closed), rather than start with no
/// conditions.
pub(crate) fn stored(value: Option<Value>) -> Result<Option<Conditions>, Unreadable> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(value) => parse(&value).map_err(|_| Unreadable),
    }
}

/// Stored conditions that do not parse.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Unreadable;

pub(crate) const UNREADABLE: &str =
    "This workflow's conditions could not be read, so it does not start. Set its conditions again.";

/// Logs a workflow whose conditions cannot be read, once per process.
pub(crate) fn log_unreadable(workflow: Uuid) {
    static LOGGED: std::sync::LazyLock<std::sync::Mutex<std::collections::HashSet<Uuid>>> =
        std::sync::LazyLock::new(Default::default);
    if LOGGED
        .lock()
        .map(|mut logged| logged.insert(workflow))
        .unwrap_or(false)
    {
        tracing::error!(%workflow, "a workflow's stored conditions could not be read");
    }
}

/// Whether the clock conditions let a start through at `at` (UTC). A time
/// window includes both its ends to the minute: 09:00 to 17:00 lets through
/// 17:00:59 and holds back 17:01.
pub(crate) fn allows(clock: &[Clock], at: NaiveDateTime, zone: Tz) -> bool {
    let local = zone.from_utc_datetime(&at).naive_local();
    let minute = NaiveTime::from_hms_opt(local.hour(), local.minute(), 0).unwrap_or(local.time());
    clock.iter().all(|clock| match clock {
        Clock::Between { from, to } if from <= to => *from <= minute && minute <= *to,
        Clock::Between { from, to } => minute >= *from || minute <= *to,
        Clock::Days(days) => days[local.weekday().num_days_from_monday() as usize],
        Clock::CalendarFree => true,
    })
}

/// Whether `clock` asks for a free calendar and the workspace has an event
/// that is not all day on at `at`. Sealed events count: their times stay
/// plain.
pub(crate) async fn calendar_busy(
    conn: &mut PgConnection,
    account: Uuid,
    clock: &[Clock],
    at: NaiveDateTime,
    zone: Tz,
) -> Result<bool, sqlx::Error> {
    if !clock.contains(&Clock::CalendarFree) {
        return Ok(false);
    }
    let on = super::calendar::occurring_json(
        conn,
        account,
        (at, at + TimeDelta::seconds(1)),
        (zone, zone),
        50,
        None,
    )
    .await?;
    Ok(on
        .iter()
        .any(|event| event.get("all_day") != Some(&Value::Bool(true))))
}

/// The places, as [`Conditions::placed`] gives them, of the conditions that
/// name a tag, project or note no longer in the workspace.
pub(crate) async fn gone(
    conn: &mut PgConnection,
    account: Uuid,
    conditions: Option<&Conditions>,
) -> Result<Vec<Vec<usize>>, sqlx::Error> {
    let Some(conditions) = conditions else {
        return Ok(Vec::new());
    };
    let mut tags = Vec::new();
    let mut projects = Vec::new();
    let mut pages = Vec::new();
    let mut people = Vec::new();
    for (_, condition) in conditions.placed() {
        match condition {
            Condition::Tag(tag, _) => tags.push(tag.clone()),
            Condition::TaskProject(id) => projects.push(*id),
            Condition::NoteFolder(id) => pages.push(*id),
            Condition::TaskAssignee { user, .. } => people.push(*user),
            _ => {}
        }
    }
    if tags.is_empty() && projects.is_empty() && pages.is_empty() && people.is_empty() {
        return Ok(Vec::new());
    }
    let (tags, projects, pages, people): (Vec<String>, Vec<Uuid>, Vec<Uuid>, Vec<Uuid>) =
        sqlx::query_as(&format!(
            "SELECT \
             ARRAY(SELECT name::text FROM tags WHERE account_id = $1 AND name = ANY($2)), \
             ARRAY(SELECT id FROM projects WHERE account_id = $1 AND id = ANY($3)), \
             ARRAY(SELECT id FROM pages WHERE account_id = $1 AND id = ANY($4)), \
             ARRAY({ASSIGNABLE} AND u.id = ANY($5))"
        ))
        .bind(account)
        .bind(&tags)
        .bind(&projects)
        .bind(&pages)
        .bind(&people)
        .fetch_one(&mut *conn)
        .await?;
    Ok(conditions
        .placed()
        .filter(|(_, condition)| match condition {
            Condition::Tag(tag, _) => !tags.contains(tag),
            Condition::TaskProject(id) => !projects.contains(id),
            Condition::NoteFolder(id) => !pages.contains(id),
            Condition::TaskAssignee { user, .. } => !people.contains(user),
            _ => false,
        })
        .map(|(at, _)| at)
        .collect())
}

/// What the workspace must hold for the conditions to be saved: the tags,
/// projects and notes they name, the plain titles they read, and for
/// `record_field` an extension collection among `starts` that declares the
/// field with a type it can test, and none that is end-to-end encrypted.
pub(crate) async fn problems(
    conn: &mut PgConnection,
    account: Uuid,
    conditions: &Conditions,
    starts: &[Start],
) -> Result<Vec<String>, ApiError> {
    let mut errors: Vec<String> = Vec::new();
    for condition in conditions.each() {
        let problem = match condition {
            Condition::RecordField(field, test) => {
                record_field_problem(conn, account, field, test, starts).await?
            }
            Condition::Tag(tag, _) => {
                let found: bool = sqlx::query_scalar(
                    "SELECT EXISTS (SELECT 1 FROM tags WHERE account_id = $1 AND name = $2)",
                )
                .bind(account)
                .bind(tag)
                .fetch_one(&mut *conn)
                .await?;
                // A tag no record has yet is made, so a workflow can wait
                // for its first use. One a saved workflow already names was
                // deleted since. Made inside the caller's transaction, so a
                // refused save leaves no tag.
                let named: bool = if found {
                    false
                } else {
                    sqlx::query_scalar(
                        "SELECT EXISTS (SELECT 1 FROM workflows WHERE account_id = $1 \
                         AND jsonb_path_exists(conditions, \
                           '$.** ? (@.kind == \"tag\" && @.tag == $t)', jsonb_build_object('t', $2::text)))",
                    )
                    .bind(account)
                    .bind(tag)
                    .fetch_one(&mut *conn)
                    .await?
                };
                if found {
                    None
                } else if !named {
                    let mut changes = crate::changes::Changes::new(account);
                    crate::tags::find_or_create(
                        conn,
                        &mut changes,
                        account,
                        std::slice::from_ref(tag),
                    )
                    .await?;
                    // A tag's change starts no webhook or provider push.
                    let _ = changes.save(&mut *conn).await?;
                    None
                } else {
                    Some(format!("There is no tag named {tag} in this workspace"))
                }
            }
            Condition::TaskProject(id) => {
                let found: bool = sqlx::query_scalar(
                    "SELECT EXISTS (SELECT 1 FROM projects WHERE account_id = $1 AND id = $2)",
                )
                .bind(account)
                .bind(id)
                .fetch_one(&mut *conn)
                .await?;
                (!found).then(|| PROJECT_GONE.to_string())
            }
            Condition::TaskAssignee { user, .. } => {
                let found: bool =
                    sqlx::query_scalar(&format!("SELECT EXISTS ({ASSIGNABLE} AND u.id = $2)"))
                        .bind(account)
                        .bind(user)
                        .fetch_one(&mut *conn)
                        .await?;
                (!found).then(|| ASSIGNEE_GONE.to_string())
            }
            Condition::NoteFolder(id) => {
                let found: bool = sqlx::query_scalar(
                    "SELECT EXISTS (SELECT 1 FROM pages WHERE account_id = $1 AND id = $2)",
                )
                .bind(account)
                .bind(id)
                .fetch_one(&mut *conn)
                .await?;
                (!found).then(|| FOLDER_GONE.to_string())
            }
            Condition::EventTitleContains(_)
            | Condition::NoteTitleContains(_)
            | Condition::EventHasLink(_) => {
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

const PROJECT_GONE: &str = "A condition names a project that no longer exists. Remove it.";
const FOLDER_GONE: &str = "A condition names a folder that no longer exists. Remove it.";
const ASSIGNEE_GONE: &str =
    "A condition names someone who is no longer in this workspace. Remove it.";

/// The ids of the users a task of workspace `$1` may be assigned to: its
/// members and its agents, as `u.id`. Add conditions with `AND`.
pub(crate) const ASSIGNABLE: &str = "SELECT u.id FROM users u WHERE \
     (u.account_id = $1 AND u.is_agent \
     OR EXISTS (SELECT 1 FROM memberships m WHERE m.account_id = $1 AND m.user_id = u.id))";

pub(crate) const FIELD_NEEDS_START: &str = "record_field needs a start on an extension collection";

async fn record_field_problem(
    conn: &mut PgConnection,
    account: Uuid,
    field: &str,
    test: &FieldTest,
    starts: &[Start],
) -> Result<Option<String>, ApiError> {
    let mut watched = Vec::new();
    for start in starts {
        let (Some(extension_id), Some(collection)) = (&start.extension_id, &start.collection)
        else {
            continue;
        };
        if let Some(found) =
            workflow_starts::declaration_of(conn, account, extension_id, collection).await?
        {
            watched.push((collection.clone(), found));
        }
    }
    if watched.is_empty() {
        return Ok(Some(FIELD_NEEDS_START.to_string()));
    }
    if let Some((collection, _)) = watched.iter().find(|(_, (_, sealed))| *sealed) {
        return Ok(Some(format!(
            "record_field can't be used for {collection}: it is end-to-end encrypted in this \
             workspace, so the server can't read its fields. Use tag instead"
        )));
    }
    let kinds: Vec<String> = watched
        .iter()
        .flat_map(|(_, (declared, _))| {
            schema_fields(declared.get("schema").unwrap_or(&Value::Null))
        })
        .filter(|declared| declared.field == field)
        .map(|declared| declared.kind)
        .collect();
    Ok(if kinds.is_empty() {
        Some(format!(
            "record_field names {field}, which no collection this workflow starts on declares"
        ))
    } else if !kinds.iter().any(|kind| test.fits(kind)) {
        Some(format!(
            "record_field can't test {field} with {}",
            test.op()
        ))
    } else {
        None
    })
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
    /// Whether the change made the record or named `assignee_id` among the
    /// fields it changed.
    pub(crate) assigned: bool,
    /// Whether the change made the record or added a tag to it.
    pub(crate) tagged: bool,
}

/// A record's state as the conditions read it: plain columns only.
#[derive(Clone, Debug)]
pub(crate) struct Record {
    /// Its tags' names, which are normalized.
    pub(crate) tags: Vec<String>,
    pub(crate) fields: Fields,
    /// The workspace's merges: a condition on a hidden record holds for what
    /// links the kept one.
    pub(crate) merges: Arc<Merges>,
}

#[derive(Clone, Debug)]
pub(crate) enum Fields {
    Task {
        project_id: Option<Uuid>,
        assignee_id: Option<Uuid>,
        priority: i32,
        completed: bool,
        due_on: Option<NaiveDate>,
        title: Option<String>,
    },
    Event {
        starts_at: NaiveDateTime,
        all_day: bool,
        timezone: Option<String>,
        source: String,
        /// `None` while the events collection is end-to-end encrypted.
        title: Option<String>,
        /// Whether it has a meeting link or a web address in its
        /// description; `None` while the collection is encrypted.
        link: Option<bool>,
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
    Extension {
        /// `None` while the record is end-to-end encrypted, or when its data
        /// is not an object.
        data: Option<serde_json::Map<String, Value>>,
    },
}

/// The date of a field's text: `YYYY-MM-DD`, or a time with an offset,
/// taken on the workspace's clock.
fn date_of(text: &str, zone: Tz) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(text, "%Y-%m-%d")
        .ok()
        .or_else(|| {
            chrono::DateTime::parse_from_rfc3339(text)
                .ok()
                .map(|at| time::date_in(at.naive_utc(), zone))
        })
}

/// The fields of an extension collection's schema that `record_field` can
/// test, by their declared type: `text` (a string), `date` (a string of
/// format `date` or `date-time`), `number` or `bool`.
pub(crate) fn schema_fields(schema: &Value) -> Vec<WorkflowRecordField> {
    let Some(properties) = schema.get("properties").and_then(Value::as_object) else {
        return Vec::new();
    };
    properties
        .iter()
        .filter_map(|(name, property)| {
            Some(WorkflowRecordField {
                field: name.clone(),
                label: property
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or(name)
                    .to_string(),
                kind: field_kind(property)?.to_string(),
            })
        })
        .collect()
}

fn field_kind(property: &Value) -> Option<&'static str> {
    let Some(kind) = property.get("type") else {
        // A list of choices with no type, such as `{"enum": ["idea", "given"]}`.
        let texts = property
            .get("enum")
            .and_then(Value::as_array)
            .is_some_and(|choices| !choices.is_empty() && choices.iter().all(Value::is_string));
        return texts.then_some("text");
    };
    let named = match kind {
        Value::String(kind) => kind.as_str(),
        // `["string", "null"]` and the like: the one type that is not null.
        Value::Array(kinds) => {
            let mut kinds = kinds
                .iter()
                .filter_map(Value::as_str)
                .filter(|k| *k != "null");
            match (kinds.next(), kinds.next()) {
                (Some(kind), None) => kind,
                _ => return None,
            }
        }
        _ => return None,
    };
    match named {
        "string" => match property.get("format").and_then(Value::as_str) {
            Some("date" | "date-time") => Some("date"),
            _ => Some("text"),
        },
        "number" | "integer" => Some("number"),
        "boolean" => Some("bool"),
        _ => None,
    }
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
        "Task" => vec!["project_id", "assignee_id", "priority", "status", "due_on"],
        "CalendarEvent" => vec!["starts_at", "all_day", "timezone", "source"],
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
        if record == "CalendarEvent" {
            columns.extend(["meeting_url", "description"]);
        }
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
    if record == EXTENSION_RECORD {
        return load_extension_records(conn, account, ids).await;
    }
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
    let merges = Arc::new(identity::standing(conn, account).await?);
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
                assignee_id: row.try_get("assignee_id")?,
                priority: row.try_get("priority")?,
                completed: Status::parse(row.try_get("status")?) == Some(Status::Done),
                due_on: row.try_get("due_on")?,
                title,
            },
            "CalendarEvent" => Fields::Event {
                starts_at: row.try_get("starts_at")?,
                all_day: row.try_get("all_day")?,
                timezone: row.try_get("timezone")?,
                source: row.try_get("source")?,
                link: if columns.contains(&"meeting_url") {
                    let url: Option<String> = row.try_get("meeting_url")?;
                    let about: Option<String> = row.try_get("description")?;
                    Some(
                        url.is_some_and(|url| !url.trim().is_empty())
                            || about.is_some_and(|about| {
                                about.contains("https://") || about.contains("http://")
                            }),
                    )
                } else {
                    None
                },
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
                merges: merges.clone(),
            },
        );
    }
    Ok(out)
}

/// [`load`] for extension records: their data decrypted at rest. A record
/// sealed end-to-end, or whose data does not decrypt, has none, so no
/// `record_field` holds for it; its tags still count.
async fn load_extension_records(
    conn: &mut PgConnection,
    account: Uuid,
    ids: &[Uuid],
) -> Result<HashMap<Uuid, Record>, ApiError> {
    /// Its id, `data`, `ciphertext` and tag names.
    type Row = (Uuid, Option<String>, Option<String>, Vec<String>);
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT r.id, r.data, r.ciphertext, ARRAY(SELECT t.name FROM taggings g \
         JOIN tags t ON t.id = g.tag_id WHERE g.taggable_type = $3 AND g.taggable_id = r.id) \
         FROM extension_records r WHERE r.account_id = $1 AND r.id = ANY($2)",
    )
    .bind(account)
    .bind(ids)
    .bind(EXTENSION_RECORD)
    .fetch_all(&mut *conn)
    .await?;
    let merges = Arc::new(identity::standing(conn, account).await?);
    let mut out = HashMap::new();
    for (id, data, ciphertext, tags) in rows {
        let sealed = ciphertext.is_some_and(|c| !c.is_empty());
        let data = data
            .filter(|stored| !sealed && !stored.is_empty())
            .and_then(|stored| encryption::decrypt(&stored).ok())
            .and_then(|clear| serde_json::from_str::<Value>(&clear).ok())
            .and_then(|mut value| {
                merges.follow(&id.to_string(), &mut value);
                match value {
                    Value::Object(map) => Some(map),
                    _ => None,
                }
            });
        out.insert(
            id,
            Record {
                tags,
                fields: Fields::Extension { data },
                merges: merges.clone(),
            },
        );
    }
    Ok(out)
}

/// The stored conditions of a workflow row's `conditions` column.
pub(crate) fn of_row(
    row: &sqlx::postgres::PgRow,
) -> Result<Result<Option<Conditions>, Unreadable>, sqlx::Error> {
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
    const AGENT: Uuid = Uuid::from_u128(9);

    fn task() -> Record {
        Record {
            tags: vec![WORK.into()],
            merges: Arc::default(),
            fields: Fields::Task {
                project_id: Some(PROJECT),
                assignee_id: Some(AGENT),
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
            merges: Arc::default(),
            fields: Fields::Event {
                starts_at: utc("2026-12-09 23:30"),
                all_day: false,
                timezone: None,
                source: "google".into(),
                title: Some("Dentist".into()),
                link: Some(false),
            },
        }
    }

    /// An all-day event of 2026-12-10 in `timezone`, which starts at `starts`.
    fn on_the_tenth(starts: &str, timezone: Option<&str>) -> Record {
        Record {
            tags: Vec::new(),
            merges: Arc::default(),
            fields: Fields::Event {
                starts_at: utc(starts),
                all_day: true,
                timezone: timezone.map(String::from),
                source: "aquamarine".into(),
                title: None,
                link: None,
            },
        }
    }

    fn note() -> Record {
        Record {
            tags: vec![WORK.into()],
            merges: Arc::default(),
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
            assigned: false,
            tagged: false,
        };
        let assigned = || Changed {
            assigned: true,
            ..person("Task")
        };
        let client = |kind, name| Changed {
            kind,
            origin: Some("mcp"),
            client: Some(name),
            assigned: false,
            tagged: false,
        };
        let sync = |kind| Changed {
            kind,
            origin: Some("sync"),
            client: None,
            assigned: false,
            tagged: false,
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
                json!({"kind": "task_assignee", "user_id": AGENT.to_string()}),
                person("Task"),
                Some(task()),
                true,
            ),
            (
                json!({"kind": "task_assignee", "user_id": PROJECT.to_string()}),
                assigned(),
                Some(task()),
                false,
            ),
            (
                json!({"kind": "task_assignee", "user_id": AGENT.to_string(), "changed": true}),
                person("Task"),
                Some(task()),
                false,
            ),
            (
                json!({"kind": "task_assignee", "user_id": AGENT.to_string(), "changed": true}),
                assigned(),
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
            // All day on the 10th, two days on, which begins on the 9th in UTC
            // and, at the edges, on another day in Sydney.
            (
                json!({"kind": "event_starts_within", "days": 1}),
                person("CalendarEvent"),
                Some(on_the_tenth("2026-12-09 13:00", None)),
                false,
            ),
            (
                json!({"kind": "event_starts_within", "days": 1}),
                person("CalendarEvent"),
                Some(on_the_tenth("2026-12-09 10:00", Some("Pacific/Kiritimati"))),
                false,
            ),
            (
                json!({"kind": "event_starts_within", "days": 2}),
                person("CalendarEvent"),
                Some(on_the_tenth("2026-12-10 12:00", Some("Etc/GMT+12"))),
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
            assigned: false,
            tagged: false,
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
            assigned: false,
            tagged: false,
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
            merges: Arc::default(),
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
                &[
                    "project_id",
                    "assignee_id",
                    "priority",
                    "status",
                    "due_on",
                    "title",
                ],
            ),
            (
                "CalendarEvent",
                &["starts_at", "all_day", "timezone", "source"],
            ),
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
                open.iter().all(|c| *c == "title"
                    || (kind == "CalendarEvent" && ["meeting_url", "description"].contains(c))
                    || allowed.contains(c)),
                "{kind}"
            );
        }
        assert!(!columns("CalendarEvent", true).contains(&"title"));
        assert!(!columns("Page", true).contains(&"title"));
    }

    #[test]
    fn stored_conditions_that_do_not_parse_are_unreadable_not_absent() {
        assert_eq!(stored(None), Ok(None));
        assert_eq!(stored(Some(Value::Null)), Ok(None));
        let kept = parsed(json!({"clock": [{"kind": "day_in", "days": ["tue"]}]}));
        assert_eq!(stored(Some(kept.json())), Ok(Some(kept)));
        for unreadable in [
            json!("night"),
            json!({"clock": [{"kind": "moon_phase", "is": "full"}]}),
            json!({"items": [{"kind": "task_priority", "priority": 4}]}),
        ] {
            assert_eq!(
                stored(Some(unreadable.clone())),
                Err(Unreadable),
                "{unreadable}"
            );
        }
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

    #[test]
    fn a_condition_on_a_hidden_record_holds_for_what_links_the_kept_one() {
        let hidden = "0b0f2a53-2f6e-4a0e-9a4e-1f2f3c4d5e6f";
        let change = Changed {
            kind: "Task",
            origin: None,
            client: None,
            assigned: false,
            tagged: false,
        };
        let now = utc("2026-12-08 01:00");
        let on_project =
            parsed(json!({ "items": [{ "kind": "task_project", "project_id": hidden }] }));
        let on_field = parsed(json!({ "items": [
            { "kind": "record_field", "field": "project", "op": "is",
                "value": format!("aquamarine/project-{hidden}") },
        ] }));
        let goal = json!({ "project": format!("aquamarine/project-{PROJECT}") });
        for merged in [false, true] {
            let merges = merged.then(|| (hidden.to_string(), PROJECT.to_string()));
            let merges = Arc::new(Merges::new(merges));
            let task = Record {
                merges: merges.clone(),
                ..task()
            };
            let goal = Record {
                tags: Vec::new(),
                fields: Fields::Extension {
                    data: goal.as_object().cloned(),
                },
                merges,
            };
            for (kind, conditions, record) in [
                ("Task", &on_project, task),
                (EXTENSION_RECORD, &on_field, goal),
            ] {
                let change = Changed { kind, ..change };
                let holds = passes(Some(conditions), &change, Some(&record), now, Tz::UTC);
                assert_eq!(holds, merged, "{kind}");
            }
        }
    }
}
