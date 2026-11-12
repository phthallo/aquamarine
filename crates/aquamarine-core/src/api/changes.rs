//! `GET /changes?since=`: the change feed clients sync from.
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::Tag;
use super::calendar::CalendarEvent;
use super::extensions::ExtensionRecord;
use super::focus::FocusSession;
use super::notifications::Notification;
use super::pages::Page;
use super::projects::Project;
use super::routines::{Routine, RoutineRun, RoutineStep};
use super::tasks::Task;

/// One page of changes after `since`, at most 500.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Changes {
    /// The `since` of the next request.
    pub cursor: i64,
    /// More changes wait after `cursor`.
    pub more: bool,
    /// Changes of types the token cannot read are left out, so ids skip.
    pub changes: Vec<Change>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(try_from = "ChangeWire", into = "ChangeWire")]
pub struct Change {
    pub id: i64,
    pub record_id: String,
    /// "created", "updated" or "deleted".
    pub action: String,
    pub at: String,
    pub record: ChangeRecord,
}

/// The record as it is now: `None` when it was deleted, by this change or
/// a later one.
#[derive(Clone, Debug)]
pub enum ChangeRecord {
    /// The account's name or preferences changed; read them from /me.
    Account,
    Page(Option<Page>),
    Project(Option<Project>),
    Task(Option<Task>),
    CalendarEvent(Option<CalendarEvent>),
    FocusSession(Option<FocusSession>),
    Routine(Option<Routine>),
    RoutineStep(Option<RoutineStep>),
    RoutineRun(Option<RoutineRun>),
    Tag(Option<Tag>),
    Notification(Option<Notification>),
    ExtensionRecord(Option<ExtensionRecord>),
    /// A type this version does not know, as sent.
    Other {
        kind: String,
        record: Option<Value>,
    },
}

#[derive(Serialize, Deserialize)]
struct ChangeWire {
    id: i64,
    #[serde(rename = "type")]
    kind: String,
    record_id: String,
    action: String,
    at: String,
    record: Option<Value>,
}

fn read<T: serde::de::DeserializeOwned>(record: Option<Value>) -> Result<Option<T>, String> {
    record
        .map(serde_json::from_value)
        .transpose()
        .map_err(|e| e.to_string())
}

impl TryFrom<ChangeWire> for Change {
    type Error = String;

    fn try_from(wire: ChangeWire) -> Result<Self, String> {
        let record = wire.record;
        let record = match wire.kind.as_str() {
            "Account" => ChangeRecord::Account,
            "Page" => ChangeRecord::Page(read(record)?),
            "Project" => ChangeRecord::Project(read(record)?),
            "Task" => ChangeRecord::Task(read(record)?),
            "CalendarEvent" => ChangeRecord::CalendarEvent(read(record)?),
            "FocusSession" => ChangeRecord::FocusSession(read(record)?),
            "Routine" => ChangeRecord::Routine(read(record)?),
            "RoutineStep" => ChangeRecord::RoutineStep(read(record)?),
            "RoutineRun" => ChangeRecord::RoutineRun(read(record)?),
            "Tag" => ChangeRecord::Tag(read(record)?),
            "Notification" => ChangeRecord::Notification(read(record)?),
            "ExtensionRecord" => ChangeRecord::ExtensionRecord(read(record)?),
            _ => ChangeRecord::Other {
                kind: wire.kind,
                record,
            },
        };
        Ok(Self {
            id: wire.id,
            record_id: wire.record_id,
            action: wire.action,
            at: wire.at,
            record,
        })
    }
}

fn write<T: Serialize>(kind: &str, record: Option<T>) -> (String, Option<Value>) {
    let record = record.map(|r| serde_json::to_value(r).expect("API types serialize to JSON"));
    (kind.to_string(), record)
}

impl From<Change> for ChangeWire {
    fn from(change: Change) -> Self {
        let (kind, record) = match change.record {
            ChangeRecord::Account => ("Account".to_string(), None),
            ChangeRecord::Page(r) => write("Page", r),
            ChangeRecord::Project(r) => write("Project", r),
            ChangeRecord::Task(r) => write("Task", r),
            ChangeRecord::CalendarEvent(r) => write("CalendarEvent", r),
            ChangeRecord::FocusSession(r) => write("FocusSession", r),
            ChangeRecord::Routine(r) => write("Routine", r),
            ChangeRecord::RoutineStep(r) => write("RoutineStep", r),
            ChangeRecord::RoutineRun(r) => write("RoutineRun", r),
            ChangeRecord::Tag(r) => write("Tag", r),
            ChangeRecord::Notification(r) => write("Notification", r),
            ChangeRecord::ExtensionRecord(r) => write("ExtensionRecord", r),
            ChangeRecord::Other { kind, record } => (kind, record),
        };
        Self {
            id: change.id,
            kind,
            record_id: change.record_id,
            action: change.action,
            at: change.at,
            record,
        }
    }
}
